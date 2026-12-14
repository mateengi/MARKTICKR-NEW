import { Redis } from "@upstash/redis";

if (typeof window !== "undefined") {
  throw new Error("src/lib/security/redis.ts is server-only.");
}

export type RedisConfigStatus = {
  configured: boolean;
  valid: boolean;
  reason?:
    | "missing_url"
    | "missing_token"
    | "invalid_url"
    | "insecure_protocol";
};

type CachedRedisEntry = {
  signature: string;
  redis: Redis | null;
  status: RedisConfigStatus;
};

let cachedEntry: CachedRedisEntry | null = null;
let lastWarnSignature = "";

function isValidUpstashUrl(rawUrl: string): {
  valid: boolean;
  reason?: "invalid_url" | "insecure_protocol";
} {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol === "https:") {
      return { valid: true };
    }
    if (
      parsed.protocol === "http:" &&
      process.env.NODE_ENV !== "production" &&
      (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1")
    ) {
      return { valid: true };
    }
    return { valid: false, reason: "insecure_protocol" };
  } catch {
    return { valid: false, reason: "invalid_url" };
  }
}

function logConfigWarningOnce(signature: string, status: RedisConfigStatus) {
  if (lastWarnSignature === signature) return;
  lastWarnSignature = signature;
  console.warn(
    JSON.stringify({
      ts: new Date().toISOString(),
      event: "redis_config_unavailable",
      configured: status.configured,
      valid: status.valid,
      reason: status.reason ?? "unknown",
    })
  );
}

function evaluateRedisConfig(): CachedRedisEntry {
  const url = process.env.UPSTASH_REDIS_REST_URL?.trim() || "";
  const token = process.env.UPSTASH_REDIS_REST_TOKEN?.trim() || "";
  // Safe config-change fingerprint — excludes actual URL and token values
  const signature = `${url ? "u1" : "u0"}:${url.length}:${token ? "t1" : "t0"}:${token.length}:${process.env.NODE_ENV || ""}`;

  if (cachedEntry && cachedEntry.signature === signature) {
    return cachedEntry;
  }

  if (!url) {
    const status: RedisConfigStatus = {
      configured: false,
      valid: false,
      reason: "missing_url",
    };
    cachedEntry = { signature, redis: null, status };
    logConfigWarningOnce(signature, status);
    return cachedEntry;
  }

  if (!token) {
    const status: RedisConfigStatus = {
      configured: false,
      valid: false,
      reason: "missing_token",
    };
    cachedEntry = { signature, redis: null, status };
    logConfigWarningOnce(signature, status);
    return cachedEntry;
  }

  const urlCheck = isValidUpstashUrl(url);
  if (!urlCheck.valid) {
    const status: RedisConfigStatus = {
      configured: true,
      valid: false,
      reason: urlCheck.reason,
    };
    cachedEntry = { signature, redis: null, status };
    logConfigWarningOnce(signature, status);
    return cachedEntry;
  }

  const redis = new Redis({ url, token });
  const status: RedisConfigStatus = { configured: true, valid: true };
  cachedEntry = { signature, redis, status };
  return cachedEntry;
}

/**
 * Validates Upstash REST configuration without exposing URL or token values.
 */
export function getRedisConfigStatus(): RedisConfigStatus {
  return evaluateRedisConfig().status;
}

/**
 * Returns a non-secret signature identifying the active Redis configuration.
 */
export function getRedisConfigSignature(): string {
  return evaluateRedisConfig().signature;
}

/**
 * Returns the shared server-side Upstash Redis client, or null if missing/invalid.
 */
export function getUpstashRedis(): Redis | null {
  return evaluateRedisConfig().redis;
}

/**
 * Returns Redis connectivity and configuration health info.
 * Never exposes URL, token, or connection details.
 */
export function getRedisHealthReport(): {
  status: "healthy" | "unavailable" | "misconfigured" | "unknown";
  reason?:
    | "missing_url"
    | "missing_token"
    | "invalid_url"
    | "insecure_protocol";
} {
  const status = evaluateRedisConfig().status;
  if (!status.configured) {
    return {
      status: status.reason === "missing_url" ? "unavailable" : "misconfigured",
      reason: status.reason,
    };
  }
  if (status.valid) {
    return { status: "healthy" };
  }
  return { status: "misconfigured", reason: status.reason };
}

/**
 * Resets cached Redis client state (intended for unit tests).
 */
export function resetRedisClientForTests(): void {
  cachedEntry = null;
  lastWarnSignature = "";
}
