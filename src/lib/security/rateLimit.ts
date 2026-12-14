import { Ratelimit, type Duration } from "@upstash/ratelimit";
import { NextResponse } from "next/server";
import { isVerifiedCacheHit, type VerifiedCacheProof } from "./aiBudget";
import { getRedisConfigSignature, getUpstashRedis } from "./redis";
import { isIpHashSaltValid, type TrustedClientIpInfo } from "./requestIp";

if (typeof window !== "undefined") {
  throw new Error("src/lib/security/rateLimit.ts is server-only.");
}

export type EndpointLimitKind = "ai_generation" | "refresh" | "market_data";

export type RateLimitRule = {
  id: string;
  limit: number;
  window: Duration;
  kind: EndpointLimitKind;
  /** Per-instance bounded limit used ONLY when Redis is unavailable */
  degradedLimit?: number;
  /** Fail closed (503) in degraded mode when Redis protection is unavailable */
  failClosedWhenDegraded?: boolean;
};

export type RateLimitCheckOptions = {
  /** Verified server-side cache proof (cannot be spoofed via raw booleans) */
  cacheProof?: VerifiedCacheProof | null;
  /** Optional expected cache key to bind cacheProof to this specific lookup */
  expectedCacheKey?: string;
  /** Extracted client IP metadata to enforce trusted-IP rules cleanly */
  clientIp?: TrustedClientIpInfo;
  /** Optional custom Redis prefix for isolated integration tests */
  keyPrefix?: string;
  /** Optional custom distributed evaluator for unit tests */
  evaluateDistributed?: (
    rule: RateLimitRule,
    identifier: string
  ) => Promise<{
    success: boolean;
    limit: number;
    remaining: number;
    reset: number;
    reason?: string;
  }>;
};

export type RateLimitResult = {
  allowed: boolean;
  endpointId: string;
  limit: number;
  remaining: number;
  resetAt: number;
  retryAfterSec: number;
  degraded: boolean;
  status: 200 | 403 | 429 | 503;
  reason?:
    | "ok"
    | "rate_limited"
    | "untrusted_client_ip"
    | "security_config_invalid"
    | "degraded_cached_allowed"
    | "degraded_emergency_allowed"
    | "degraded_emergency_limited"
    | "degraded_global_limited"
    | "degraded_ai_restricted"
    | "degraded_refresh_restricted";
};

const RATELIMIT_PREFIX = "mtk:rl";
const DISTRIBUTED_TIMEOUT_MS = 800;
const MAX_EMERGENCY_BUCKETS = 2000;
const GLOBAL_EMERGENCY_WINDOW_MS = 60_000;

const GLOBAL_EMERGENCY_CAPS: Record<EndpointLimitKind, number> = {
  ai_generation: 30, // Cached AI only in degraded mode
  refresh: 20,
  market_data: 120,
};

const limiterCache = new Map<string, Ratelimit>();
const emergencyWindows = new Map<string, { windowMs: number; timestamps: number[] }>();
let lastDegradedLogMs = 0;

/**
 * Parses Upstash Duration strings (e.g. "1 m", "30 s", "1 h") into milliseconds.
 */
export function parseDurationMs(window: Duration): number {
  const match = /^\s*(\d+)\s*(ms|s|m|h|d)\s*$/i.exec(String(window));
  if (!match) return 60_000;
  const amount = Number(match[1]);
  const unit = match[2].toLowerCase();
  const multiplier =
    unit === "ms"
      ? 1
      : unit === "s"
        ? 1000
        : unit === "m"
          ? 60_000
          : unit === "h"
            ? 3_600_000
            : 86_400_000;
  return Math.max(1000, amount * multiplier);
}

export function resolveRateLimitBasePrefix(customPrefix?: string): string {
  // Production callers can never override the shared rate-limit namespace.
  if (isProductionRuntime()) return RATELIMIT_PREFIX;
  const trimmed = customPrefix?.trim().replace(/^:+|:+$/g, "") || "";
  if (/^mtk:(it|test):[A-Za-z0-9:_-]{1,48}$/.test(trimmed)) {
    return trimmed;
  }
  return RATELIMIT_PREFIX;
}

function getOrCreateLimiter(
  rule: RateLimitRule,
  customPrefix?: string
): Ratelimit | null {
  const redis = getUpstashRedis();
  if (!redis) return null;

  const basePrefix = resolveRateLimitBasePrefix(customPrefix);

  const redisSig = getRedisConfigSignature();
  const cacheKey = `${redisSig}:${basePrefix}:${rule.id}:${rule.limit}:${String(rule.window)}`;
  const existing = limiterCache.get(cacheKey);
  if (existing) return existing;

  const limiter = new Ratelimit({
    redis,
    limiter: Ratelimit.slidingWindow(rule.limit, rule.window),
    prefix: `${basePrefix}:${rule.id}`,
    timeout: DISTRIBUTED_TIMEOUT_MS,
    analytics: false,
  });
  limiterCache.set(cacheKey, limiter);
  return limiter;
}

function pruneExpiredEmergencyEntries(now: number): void {
  for (const [key, entry] of emergencyWindows.entries()) {
    const cutoff = now - entry.windowMs;
    const active = entry.timestamps.filter((ts) => ts > cutoff);
    if (active.length === 0) {
      emergencyWindows.delete(key);
    } else if (active.length !== entry.timestamps.length) {
      entry.timestamps = active;
    }
  }
}

/**
 * Genuine LRU + expired-pruning sliding window for degraded-mode emergency limits.
 * Prevents rotating high-cardinality IDs from resetting or evicting active blocked buckets before expiry.
 */
function consumeEmergencyWindow(
  bucketKey: string,
  limit: number,
  windowMs: number
): { allowed: boolean; remaining: number; resetAt: number } {
  const now = Date.now();
  const cutoff = now - windowMs;

  if (
    emergencyWindows.size >= MAX_EMERGENCY_BUCKETS &&
    !emergencyWindows.has(bucketKey)
  ) {
    pruneExpiredEmergencyEntries(now);
    if (emergencyWindows.size >= MAX_EMERGENCY_BUCKETS) {
      const lruKey = emergencyWindows.keys().next().value;
      if (lruKey) emergencyWindows.delete(lruKey);
    }
  }

  const existing = emergencyWindows.get(bucketKey);
  const active = (existing?.timestamps || []).filter((ts) => ts > cutoff);

  if (active.length >= limit) {
    const oldestActive = active[0] ?? now;
    // Refresh LRU order while preserving active blocked timestamps
    emergencyWindows.delete(bucketKey);
    emergencyWindows.set(bucketKey, { windowMs, timestamps: active });
    return {
      allowed: false,
      remaining: 0,
      resetAt: oldestActive + windowMs,
    };
  }

  active.push(now);
  emergencyWindows.delete(bucketKey);
  emergencyWindows.set(bucketKey, { windowMs, timestamps: active });
  return {
    allowed: true,
    remaining: Math.max(0, limit - active.length),
    resetAt: now + windowMs,
  };
}

function logDegradedOnce(endpointId: string, reason: string) {
  const now = Date.now();
  if (now - lastDegradedLogMs < 15_000) return;
  lastDegradedLogMs = now;
  console.warn(
    JSON.stringify({
      ts: new Date().toISOString(),
      event: "ratelimit_degraded_mode",
      endpointId,
      reason,
    })
  );
}

function computeRetryAfterSec(resetAtMs: number): number {
  return Math.max(1, Math.ceil((resetAtMs - Date.now()) / 1000));
}

function isProductionRuntime(): boolean {
  return process.env.VERCEL === "1" || process.env.NODE_ENV === "production";
}

/**
 * Evaluates a single distributed sliding-window rule with safe degraded-mode fallbacks.
 */
export async function checkRateLimit(
  rule: RateLimitRule,
  identifier: string,
  options: RateLimitCheckOptions = {}
): Promise<RateLimitResult> {
  if (isProductionRuntime() && !isIpHashSaltValid()) {
    return {
      allowed: false,
      endpointId: rule.id,
      limit: 0,
      remaining: 0,
      resetAt: Date.now() + 60_000,
      retryAfterSec: 60,
      degraded: true,
      status: 503,
      reason: "security_config_invalid",
    };
  }

  const verifiedCached = isVerifiedCacheHit(
    options.cacheProof,
    options.expectedCacheKey ?? ""
  );
  const windowMs = parseDurationMs(rule.window);

  // Reject uncached AI requests if client IP cannot be verified in production
  if (
    isProductionRuntime() &&
    options.clientIp &&
    !options.clientIp.isTrusted &&
    rule.kind === "ai_generation" &&
    !verifiedCached
  ) {
    return {
      allowed: false,
      endpointId: rule.id,
      limit: 0,
      remaining: 0,
      resetAt: Date.now() + 60_000,
      retryAfterSec: 60,
      degraded: false,
      status: 403,
      reason: "untrusted_client_ip",
    };
  }

  // Isolate untrusted callers into an explicit restricted bucket key
  const effectiveIdentifier =
    options.clientIp && !options.clientIp.isTrusted
      ? "untrusted-anon"
      : identifier;

  try {
    let distributed: {
      success: boolean;
      limit: number;
      remaining: number;
      reset: number;
      reason?: string;
    } | null = null;

    if (options.evaluateDistributed) {
      distributed = await options.evaluateDistributed(rule, effectiveIdentifier);
    } else {
      const limiter = getOrCreateLimiter(rule, options.keyPrefix);
      if (limiter) {
        const res = await limiter.limit(effectiveIdentifier);
        Promise.resolve(res.pending).catch(() => {});
        distributed = {
          success: res.success,
          limit: res.limit,
          remaining: res.remaining,
          reset: res.reset,
          reason: res.reason,
        };
      }
    }

    if (distributed && distributed.reason !== "timeout") {
      const resetAt =
        distributed.reset > Date.now()
          ? distributed.reset
          : Date.now() + windowMs;
      return {
        allowed: distributed.success,
        endpointId: rule.id,
        limit: distributed.limit,
        remaining: Math.max(0, distributed.remaining),
        resetAt,
        retryAfterSec: distributed.success ? 0 : computeRetryAfterSec(resetAt),
        degraded: false,
        status: distributed.success ? 200 : 429,
        reason: distributed.success ? "ok" : "rate_limited",
      };
    }

    logDegradedOnce(
      rule.id,
      distributed?.reason === "timeout" ? "redis_timeout" : "redis_unconfigured"
    );
  } catch {
    logDegradedOnce(rule.id, "redis_error");
  }

  // Degraded mode fail-closed gates
  if (rule.kind === "ai_generation" && !verifiedCached) {
    return {
      allowed: false,
      endpointId: rule.id,
      limit: 0,
      remaining: 0,
      resetAt: Date.now() + 30_000,
      retryAfterSec: 30,
      degraded: true,
      status: 503,
      reason: "degraded_ai_restricted",
    };
  }

  if (rule.failClosedWhenDegraded) {
    return {
      allowed: false,
      endpointId: rule.id,
      limit: 0,
      remaining: 0,
      resetAt: Date.now() + 30_000,
      retryAfterSec: 30,
      degraded: true,
      status: 503,
      reason: "degraded_refresh_restricted",
    };
  }

  // Enforce global per-instance emergency cap first to defeat IP-rotation floods
  const globalCap = GLOBAL_EMERGENCY_CAPS[rule.kind];
  const globalBucket = consumeEmergencyWindow(
    `global:${rule.kind}`,
    globalCap,
    GLOBAL_EMERGENCY_WINDOW_MS
  );
  if (!globalBucket.allowed) {
    return {
      allowed: false,
      endpointId: rule.id,
      limit: globalCap,
      remaining: 0,
      resetAt: globalBucket.resetAt,
      retryAfterSec: computeRetryAfterSec(globalBucket.resetAt),
      degraded: true,
      status: 429,
      reason: "degraded_global_limited",
    };
  }

  const emergencyLimit =
    rule.degradedLimit ??
    (rule.kind === "refresh"
      ? Math.max(1, Math.min(3, rule.limit))
      : Math.max(2, Math.min(15, Math.ceil(rule.limit / 2))));

  const emergency = consumeEmergencyWindow(
    `emg:${rule.id}:${effectiveIdentifier}`,
    emergencyLimit,
    windowMs
  );

  if (!emergency.allowed) {
    return {
      allowed: false,
      endpointId: rule.id,
      limit: emergencyLimit,
      remaining: 0,
      resetAt: emergency.resetAt,
      retryAfterSec: computeRetryAfterSec(emergency.resetAt),
      degraded: true,
      status: 429,
      reason: "degraded_emergency_limited",
    };
  }

  return {
    allowed: true,
    endpointId: rule.id,
    limit: emergencyLimit,
    remaining: emergency.remaining,
    resetAt: emergency.resetAt,
    retryAfterSec: 0,
    degraded: true,
    status: 200,
    reason:
      rule.kind === "ai_generation" && verifiedCached
        ? "degraded_cached_allowed"
        : "degraded_emergency_allowed",
  };
}

/**
 * Evaluates multiple rules (e.g., 1-minute burst + 1-hour sustained quota) for an endpoint.
 */
export async function checkEndpointRateLimits(
  rules: RateLimitRule[],
  identifier: string,
  options: RateLimitCheckOptions = {}
): Promise<RateLimitResult> {
  let strictestAllowed: RateLimitResult | null = null;

  for (const rule of rules) {
    const result = await checkRateLimit(rule, identifier, options);
    if (!result.allowed) {
      return result;
    }
    if (!strictestAllowed || result.remaining < strictestAllowed.remaining) {
      strictestAllowed = result;
    }
  }

  return (
    strictestAllowed ?? {
      allowed: true,
      endpointId: "none",
      limit: 0,
      remaining: 0,
      resetAt: Date.now(),
      retryAfterSec: 0,
      degraded: false,
      status: 200,
      reason: "ok",
    }
  );
}

/**
 * Attaches standard X-RateLimit headers to any NextResponse.
 */
export function buildRateLimitHeaders(result: RateLimitResult): HeadersInit {
  return {
    "X-RateLimit-Limit": String(result.limit),
    "X-RateLimit-Remaining": String(result.remaining),
    "X-RateLimit-Reset": String(Math.ceil(result.resetAt / 1000)),
    ...(result.retryAfterSec > 0
      ? { "Retry-After": String(result.retryAfterSec) }
      : {}),
  };
}

/**
 * Builds a consistent JSON 403 / 429 / 503 response.
 */
export function buildRateLimitResponse(
  result: RateLimitResult,
  customMessage?: string
): NextResponse {
  const status = result.status === 403 ? 403 : result.status === 503 ? 503 : 429;
  const code =
    result.reason === "security_config_invalid"
      ? "SECURITY_CONFIG_INVALID"
      : status === 403
        ? "UNTRUSTED_CLIENT_IP"
        : status === 503
          ? "RATE_LIMIT_DEGRADED"
          : "RATE_LIMITED";

  const message =
    customMessage ||
    (result.reason === "security_config_invalid"
      ? "Server security configuration is incomplete. Please try again later."
      : status === 403
        ? "Client request origin could not be verified."
        : status === 503
          ? `Service protection is temporarily strict. Please retry in ${result.retryAfterSec}s.`
          : `Rate limit exceeded. Please wait ${result.retryAfterSec}s before trying again.`);

  return NextResponse.json(
    {
      error: message,
      code,
      retryAfterSec: result.retryAfterSec,
    },
    {
      status,
      headers: {
        ...buildRateLimitHeaders(result),
        "Cache-Control": "no-store",
      },
    }
  );
}

/**
 * Recommended endpoint presets prepared for Phase 2 & Phase 3 wiring.
 */
export const SECURITY_RATE_LIMIT_POLICIES = {
  analystUncached: [
    { id: "analyst:burst", limit: 6, window: "1 m", kind: "ai_generation" },
    { id: "analyst:hourly", limit: 35, window: "1 h", kind: "ai_generation" },
  ] satisfies RateLimitRule[],
  analystCached: [
    {
      id: "analyst:cache",
      limit: 30,
      window: "1 m",
      kind: "market_data",
      degradedLimit: 12,
    },
  ] satisfies RateLimitRule[],
  researchUncached: [
    { id: "research:burst", limit: 4, window: "1 m", kind: "ai_generation" },
    { id: "research:hourly", limit: 25, window: "1 h", kind: "ai_generation" },
  ] satisfies RateLimitRule[],
  researchCached: [
    {
      id: "research:cache",
      limit: 30,
      window: "1 m",
      kind: "market_data",
      degradedLimit: 12,
    },
  ] satisfies RateLimitRule[],
  newsAnalyzeUncached: [
    {
      id: "news_analyze:burst",
      limit: 10,
      window: "1 m",
      kind: "ai_generation",
    },
    {
      id: "news_analyze:hourly",
      limit: 60,
      window: "1 h",
      kind: "ai_generation",
    },
  ] satisfies RateLimitRule[],
  newsAnalyzeCached: [
    {
      id: "news_analyze:cache",
      limit: 40,
      window: "1 m",
      kind: "market_data",
      degradedLimit: 15,
    },
  ] satisfies RateLimitRule[],
  refreshIndia: [
    {
      id: "refresh:india",
      limit: 6,
      window: "1 m",
      kind: "refresh",
      failClosedWhenDegraded: true,
    },
  ] satisfies RateLimitRule[],
  refreshIpo: [
    {
      id: "refresh:ipo",
      limit: 4,
      window: "1 m",
      kind: "refresh",
      failClosedWhenDegraded: true,
    },
  ] satisfies RateLimitRule[],
  refreshEconomy: [
    {
      id: "refresh:economy",
      limit: 3,
      window: "10 m",
      kind: "refresh",
      failClosedWhenDegraded: true,
    },
  ] satisfies RateLimitRule[],
  refreshNews: [
    {
      id: "refresh:news",
      limit: 20,
      window: "1 m",
      kind: "refresh",
      degradedLimit: 6,
    },
  ] satisfies RateLimitRule[],
  marketPublic: [
    {
      id: "market:public",
      limit: 60,
      window: "1 m",
      kind: "market_data",
      degradedLimit: 20,
    },
  ] satisfies RateLimitRule[],
} as const;

/**
 * Inspects current in-memory emergency bucket count (for tests & diagnostics).
 */
export function getEmergencyBucketCountForTests(): number {
  return emergencyWindows.size;
}

/**
 * Returns rate-limit enforcement status distinguishing distributed from fallback.
 * Never reveals bucket keys, identifiers, or internal timestamps.
 */
export function getRateLimitStatus(): {
  distributedEnabled: boolean;
  emergencyBucketCount: number;
  globalEmergencyCaps: Record<EndpointLimitKind, number>;
} {
  const redis = getUpstashRedis();
  const distributedEnabled = redis !== null;
  return {
    distributedEnabled,
    emergencyBucketCount: emergencyWindows.size,
    globalEmergencyCaps: { ...GLOBAL_EMERGENCY_CAPS },
  };
}

/**
 * Clears in-memory limiter caches (intended for unit tests).
 */
export function resetRateLimitStateForTests(): void {
  limiterCache.clear();
  emergencyWindows.clear();
  lastDegradedLogMs = 0;
}
