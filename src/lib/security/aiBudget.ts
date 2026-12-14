import { getUpstashRedis } from "./redis";

if (typeof window !== "undefined") {
  throw new Error("src/lib/security/aiBudget.ts is server-only.");
}

/**
 * Unforgeable marker issued strictly when an actual server-side cache entry is matched.
 * Prevents callers from claiming cached-response bypasses via raw booleans.
 */
export type VerifiedCacheProof = {
  readonly kind: "marktickr-cache-hit";
  readonly cacheKey: string;
  readonly expiresAt: number;
};

const VALID_CACHE_PROOFS = new WeakSet<VerifiedCacheProof>();

export function issueVerifiedCacheProof(
  cacheKey: string,
  expiresAtMs: number
): VerifiedCacheProof | null {
  if (!cacheKey || !Number.isFinite(expiresAtMs) || expiresAtMs <= Date.now()) {
    return null;
  }
  const proof: VerifiedCacheProof = Object.freeze({
    kind: "marktickr-cache-hit",
    cacheKey,
    expiresAt: expiresAtMs,
  });
  VALID_CACHE_PROOFS.add(proof);
  return proof;
}

export function isVerifiedCacheHit(
  proof: VerifiedCacheProof | null | undefined,
  expectedCacheKey: string
): boolean {
  if (!proof || !VALID_CACHE_PROOFS.has(proof)) return false;
  if (
    typeof expectedCacheKey !== "string" ||
    expectedCacheKey.trim().length === 0
  ) {
    return false;
  }
  if (!Number.isFinite(proof.expiresAt) || proof.expiresAt <= Date.now()) {
    return false;
  }
  return proof.cacheKey === expectedCacheKey;
}

export type AiBudgetConfig = {
  disabled: boolean;
  dailyMaxRequests: number;
  dailyMaxTokens: number;
  dailyMaxMicroUsd: number;
};

export type AiBudgetReservation = {
  id: string;
  dateKey: string;
  keyPrefix?: string;
  reserved: boolean;
  reservedTokens: number;
  reservedMicroUsd: number;
  limits: {
    maxRequests: number;
    maxTokens: number;
    maxMicroUsd: number;
  };
  settled: boolean;
  evalBudget?: BudgetLuaEvaluator;
};

export type AiBudgetCheckResult = {
  allowed: boolean;
  cachedAllowed: boolean;
  degraded: boolean;
  reason?:
    | "ok"
    | "cached_allowed_under_restriction"
    | "kill_switch_active"
    | "daily_request_budget_exceeded"
    | "daily_token_budget_exceeded"
    | "daily_cost_budget_exceeded"
    | "redis_unavailable_uncached_restricted"
    | "invalid_budget_estimate";
  reservation: AiBudgetReservation | null;
  usage: {
    dateKey: string;
    requests: number;
    tokens: number;
    estimatedUsd: number;
  };
  limits: {
    dailyMaxRequests: number;
    dailyMaxTokens: number;
    dailyMaxUsd: number;
  };
};

export type BudgetLuaEvaluator = (
  script: string,
  keys: string[],
  args: Array<string | number>
) => Promise<unknown>;

const BUDGET_KEY_PREFIX = "mtk:budget";
const KILL_SWITCH_KEY = "mtk:ai:disabled";
const DAILY_TTL_SECONDS = 48 * 60 * 60;
const BUDGET_OP_TIMEOUT_MS = 800;
const MAX_SINGLE_REQ_TOKENS = 500_000;
const DEFAULT_SYSTEM_OVERHEAD_TOKENS = 700;

// Conservative pricing baseline ($0.15 / 1M input, $0.60 / 1M output) with margin for thinking tokens
const INPUT_MICRO_USD_PER_1K = 150;
const OUTPUT_MICRO_USD_PER_1K = 600;

/**
 * Atomic reservation Lua script: checks kill switch + daily request, token, and micro-USD limits,
 * and increments counters BEFORE the AI provider call runs.
 */
export const RESERVE_BUDGET_LUA = `
local killVal = tostring(redis.call("GET", KEYS[1]) or "")
local lowerKill = string.lower(killVal)
if lowerKill == "1" or lowerKill == "true" then
  local r = math.floor(tonumber(redis.call("GET", KEYS[2]) or "0") or 0)
  local t = math.floor(tonumber(redis.call("GET", KEYS[3]) or "0") or 0)
  local u = math.floor(tonumber(redis.call("GET", KEYS[4]) or "0") or 0)
  return {0, "kill_switch_active", r, t, u}
end

local maxReqs = math.floor(tonumber(ARGV[1]) or 0)
local maxToks = math.floor(tonumber(ARGV[2]) or 0)
local maxUsd  = math.floor(tonumber(ARGV[3]) or 0)
local estToks = math.floor(tonumber(ARGV[4]) or 0)
local estUsd  = math.floor(tonumber(ARGV[5]) or 0)
local ttlSec  = math.floor(tonumber(ARGV[6]) or 172800)

local curReqs = math.floor(tonumber(redis.call("GET", KEYS[2]) or "0") or 0)
local curToks = math.floor(tonumber(redis.call("GET", KEYS[3]) or "0") or 0)
local curUsd  = math.floor(tonumber(redis.call("GET", KEYS[4]) or "0") or 0)

if curReqs >= maxReqs or curReqs + 1 > maxReqs then
  return {0, "daily_request_budget_exceeded", curReqs, curToks, curUsd}
end
if curToks >= maxToks or curToks + estToks > maxToks then
  return {0, "daily_token_budget_exceeded", curReqs, curToks, curUsd}
end
if curUsd >= maxUsd or curUsd + estUsd > maxUsd then
  return {0, "daily_cost_budget_exceeded", curReqs, curToks, curUsd}
end

local newReqs = math.floor(redis.call("INCR", KEYS[2]))
redis.call("EXPIRE", KEYS[2], ttlSec)
local newToks = math.floor(redis.call("INCRBY", KEYS[3], estToks))
redis.call("EXPIRE", KEYS[3], ttlSec)
local newUsd  = math.floor(redis.call("INCRBY", KEYS[4], estUsd))
redis.call("EXPIRE", KEYS[4], ttlSec)

return {1, "ok", newReqs, newToks, newUsd}
`;

/**
 * Atomic reconciliation Lua script:
 * - Enforces hard daily ceilings (reqs <= maxReqs, tokens <= maxToks, microUsd <= maxUsd).
 * - Preserves accurate accounting by storing any uncapped overrun in companion overflow debt keys
 *   so subsequent cancellations pay down overflow debt before freeing ceiling headroom.
 * - Keeps all arithmetic integer-safe and floored >= 0.
 */
export const RECONCILE_BUDGET_LUA = `
local deltaReqs = math.floor(tonumber(ARGV[1]) or 0)
local deltaToks = math.floor(tonumber(ARGV[2]) or 0)
local deltaUsd  = math.floor(tonumber(ARGV[3]) or 0)
local ttlSec    = math.floor(tonumber(ARGV[4]) or 172800)
local maxReqs   = math.floor(tonumber(ARGV[5]) or 0)
local maxToks   = math.floor(tonumber(ARGV[6]) or 0)
local maxUsd    = math.floor(tonumber(ARGV[7]) or 0)

local function applyDeltaWithCeiling(key, overKey, delta, maxCap)
  local cur = math.floor(tonumber(redis.call("GET", key) or "0") or 0)
  local over = math.floor(tonumber(redis.call("GET", overKey) or "0") or 0)
  if cur < 0 then cur = 0 end
  if over < 0 then over = 0 end

  if delta == 0 then
    if maxCap > 0 and cur > maxCap then
      local extra = cur - maxCap
      over = over + extra
      cur = maxCap
      redis.call("SET", key, tostring(cur), "EX", ttlSec)
      redis.call("SET", overKey, tostring(over), "EX", ttlSec)
    end
    return cur, over
  end

  local total = math.floor(cur + over + delta)
  if total < 0 then
    total = 0
  end

  local nextCur = total
  local nextOver = 0
  if total > maxCap then
    nextCur = maxCap
    nextOver = total - maxCap
  end

  redis.call("SET", key, tostring(nextCur), "EX", ttlSec)
  if nextOver > 0 or over > 0 then
    redis.call("SET", overKey, tostring(nextOver), "EX", ttlSec)
  end
  return nextCur, nextOver
end

local r, overR = applyDeltaWithCeiling(KEYS[1], KEYS[4], deltaReqs, maxReqs)
local t, overT = applyDeltaWithCeiling(KEYS[2], KEYS[5], deltaToks, maxToks)
local u, overU = applyDeltaWithCeiling(KEYS[3], KEYS[6], deltaUsd, maxUsd)
return {r, t, u, overR, overT, overU}
`;

let emergencyLocalUsage = {
  dateKey: "",
  requests: 0,
  tokens: 0,
  microUsd: 0,
};
let reservationSeq = 0;

function getUtcDateKey(): string {
  return new Date().toISOString().slice(0, 10);
}

/**
 * Safely interprets kill-switch flags across Upstash deserialized types
 * ("1", 1, "true", true -> true; anything else -> false).
 */
export function isKillSwitchFlagActive(raw: unknown): boolean {
  if (raw === true || raw === 1) return true;
  if (typeof raw !== "string") return false;
  const normalized = raw.trim().toLowerCase();
  return normalized === "1" || normalized === "true";
}

function parsePositiveIntEnv(
  rawValue: string | undefined,
  fallback: number
): number {
  const num = Number(rawValue?.trim());
  if (!Number.isFinite(num) || num <= 0) return fallback;
  return Math.floor(num);
}

function parsePositiveFloatEnv(
  rawValue: string | undefined,
  fallback: number
): number {
  const num = Number(rawValue?.trim());
  if (!Number.isFinite(num) || num <= 0) return fallback;
  return num;
}

function validateNonNegativeInt(
  value: unknown,
  maxCap = MAX_SINGLE_REQ_TOKENS
): number | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    return null;
  }
  return Math.min(maxCap, Math.floor(value));
}

export function getAiBudgetConfig(): AiBudgetConfig {
  const disabledFlag = (process.env.MARKTICKR_AI_DISABLED || "").trim().toLowerCase();
  const dailyMaxRequests = parsePositiveIntEnv(
    process.env.MARKTICKR_AI_DAILY_MAX_REQUESTS,
    1500
  );
  const dailyMaxTokens = parsePositiveIntEnv(
    process.env.MARKTICKR_AI_DAILY_MAX_TOKENS,
    2_000_000
  );
  const dailyMaxUsd = parsePositiveFloatEnv(
    process.env.MARKTICKR_AI_DAILY_MAX_USD,
    5.0
  );

  return {
    disabled: disabledFlag === "true" || disabledFlag === "1",
    dailyMaxRequests,
    dailyMaxTokens,
    dailyMaxMicroUsd: Math.round(dailyMaxUsd * 1_000_000),
  };
}

export function estimateTokensFromText(text: string): number {
  const trimmedLen = text.trim().length;
  return Math.max(1, Math.ceil(trimmedLen / 4));
}

/**
 * Estimates realistic worst-case pre-flight total tokens (prompt + overhead + max output).
 */
export function estimateWorstCaseAiTokens(params: {
  promptText?: string;
  maxOutputTokens?: number;
  systemOverheadTokens?: number;
}): { inputTokens: number; outputTokens: number; totalTokens: number } {
  const promptTokens = params.promptText
    ? estimateTokensFromText(params.promptText)
    : 250;
  const overhead = validateNonNegativeInt(
    params.systemOverheadTokens ?? DEFAULT_SYSTEM_OVERHEAD_TOKENS
  ) ?? DEFAULT_SYSTEM_OVERHEAD_TOKENS;
  const maxOut = validateNonNegativeInt(params.maxOutputTokens ?? 950) ?? 950;
  const inputTokens = Math.min(MAX_SINGLE_REQ_TOKENS, promptTokens + overhead);
  const outputTokens = Math.min(MAX_SINGLE_REQ_TOKENS, maxOut);
  return {
    inputTokens,
    outputTokens,
    totalTokens: Math.min(MAX_SINGLE_REQ_TOKENS, inputTokens + outputTokens),
  };
}

export function estimateGeminiMicroUsd(
  inputTokens: number,
  outputTokens: number
): number {
  const safeIn = validateNonNegativeInt(inputTokens);
  const safeOut = validateNonNegativeInt(outputTokens);
  if (safeIn === null || safeOut === null) {
    throw new RangeError("Token counts must be finite non-negative numbers.");
  }
  return Math.round(
    (safeIn / 1000) * INPUT_MICRO_USD_PER_1K +
      (safeOut / 1000) * OUTPUT_MICRO_USD_PER_1K
  );
}

function getEmergencyLocalUsage(dateKey: string) {
  if (emergencyLocalUsage.dateKey !== dateKey) {
    emergencyLocalUsage = { dateKey, requests: 0, tokens: 0, microUsd: 0 };
  }
  return emergencyLocalUsage;
}

async function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timerId: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timerId = setTimeout(() => reject(new Error("Budget operation timed out")), ms);
      }),
    ]);
  } finally {
    if (timerId !== undefined) {
      clearTimeout(timerId);
    }
  }
}

function buildResult(
  partial: Omit<AiBudgetCheckResult, "usage" | "limits">,
  dateKey: string,
  requests: number,
  tokens: number,
  microUsd: number,
  config: AiBudgetConfig
): AiBudgetCheckResult {
  return {
    ...partial,
    usage: {
      dateKey,
      requests: Math.max(0, requests),
      tokens: Math.max(0, tokens),
      estimatedUsd: Number((Math.max(0, microUsd) / 1_000_000).toFixed(4)),
    },
    limits: {
      dailyMaxRequests: config.dailyMaxRequests,
      dailyMaxTokens: config.dailyMaxTokens,
      dailyMaxUsd: Number((config.dailyMaxMicroUsd / 1_000_000).toFixed(2)),
    },
  };
}

function isProductionRuntime(): boolean {
  return process.env.VERCEL === "1" || process.env.NODE_ENV === "production";
}

function normalizeKeyPrefix(keyPrefix?: string): string | null {
  // Production callers can never override the shared AI budget / kill-switch namespace.
  if (isProductionRuntime()) return null;
  if (!keyPrefix) return null;
  const trimmed = keyPrefix.trim().replace(/^:+|:+$/g, "");
  if (!/^mtk:(it|test):[A-Za-z0-9:_-]{1,48}$/.test(trimmed)) {
    return null;
  }
  return trimmed;
}

export function getAiBudgetKeys(dateKey: string, keyPrefix?: string) {
  const custom = normalizeKeyPrefix(keyPrefix);
  const budgetRoot = custom ? `${custom}:budget` : BUDGET_KEY_PREFIX;
  const killKey = custom ? `${custom}:ai:disabled` : KILL_SWITCH_KEY;
  return {
    killKey,
    reqKey: `${budgetRoot}:${dateKey}:reqs`,
    tokKey: `${budgetRoot}:${dateKey}:tokens`,
    usdKey: `${budgetRoot}:${dateKey}:microusd`,
    overReqKey: `${budgetRoot}:${dateKey}:overflow:reqs`,
    overTokKey: `${budgetRoot}:${dateKey}:overflow:tokens`,
    overUsdKey: `${budgetRoot}:${dateKey}:overflow:microusd`,
  };
}

function getLuaExecutor(
  customEval?: BudgetLuaEvaluator
): BudgetLuaEvaluator | null {
  if (customEval) return customEval;
  const redis = getUpstashRedis();
  if (!redis) return null;
  return (script, keys, args) => redis.eval(script, keys, args);
}

/**
 * Atomically verifies kill switch + budgets and reserves capacity BEFORE calling Gemini.
 * Genuine cached hits (validated via VerifiedCacheProof) remain allowed when restricted.
 */
export async function reserveAiBudget(params: {
  cacheProof?: VerifiedCacheProof | null;
  expectedCacheKey?: string;
  keyPrefix?: string;
  estimatedInputTokens?: number;
  estimatedOutputTokens?: number;
  evalBudgetScript?: BudgetLuaEvaluator;
} = {}): Promise<AiBudgetCheckResult> {
  const verifiedCached = isVerifiedCacheHit(
    params.cacheProof,
    params.expectedCacheKey ?? ""
  );
  const config = getAiBudgetConfig();
  const dateKey = getUtcDateKey();
  const safePrefix = normalizeKeyPrefix(params.keyPrefix) ?? undefined;
  const local = getEmergencyLocalUsage(dateKey);

  const rawIn = params.estimatedInputTokens ?? 950;
  const rawOut = params.estimatedOutputTokens ?? 950;
  const estIn = validateNonNegativeInt(rawIn);
  const estOut = validateNonNegativeInt(rawOut);

  if (estIn === null || estOut === null) {
    return buildResult(
      {
        allowed: false,
        cachedAllowed: verifiedCached,
        degraded: false,
        reason: "invalid_budget_estimate",
        reservation: null,
      },
      dateKey,
      local.requests,
      local.tokens,
      local.microUsd,
      config
    );
  }

  const estTokens = Math.min(MAX_SINGLE_REQ_TOKENS, estIn + estOut);
  const estMicroUsd = estimateGeminiMicroUsd(estIn, estOut);

  // Genuine cache hit skips Gemini entirely and checks read-only env/remote kill switch policy
  if (verifiedCached) {
    return buildResult(
      {
        allowed: true,
        cachedAllowed: true,
        degraded: false,
        reason: "cached_allowed_under_restriction",
        reservation: null,
      },
      dateKey,
      local.requests,
      local.tokens,
      local.microUsd,
      config
    );
  }

  if (config.disabled) {
    return buildResult(
      {
        allowed: false,
        cachedAllowed: true,
        degraded: false,
        reason: "kill_switch_active",
        reservation: null,
      },
      dateKey,
      local.requests,
      local.tokens,
      local.microUsd,
      config
    );
  }

  const evalLua = getLuaExecutor(params.evalBudgetScript);
  if (!evalLua) {
    return buildResult(
      {
        allowed: false,
        cachedAllowed: true,
        degraded: true,
        reason: "redis_unavailable_uncached_restricted",
        reservation: null,
      },
      dateKey,
      local.requests,
      local.tokens,
      local.microUsd,
      config
    );
  }

  const keys = getAiBudgetKeys(dateKey, safePrefix);
  try {
    const rawResult = await withTimeout(
      evalLua(
        RESERVE_BUDGET_LUA,
        [keys.killKey, keys.reqKey, keys.tokKey, keys.usdKey],
        [
          config.dailyMaxRequests,
          config.dailyMaxTokens,
          config.dailyMaxMicroUsd,
          estTokens,
          estMicroUsd,
          DAILY_TTL_SECONDS,
        ]
      ),
      BUDGET_OP_TIMEOUT_MS
    );

    const arr = Array.isArray(rawResult) ? rawResult : [];
    const okFlag = isKillSwitchFlagActive(arr[0]) || Number(arr[0]) === 1;
    const reasonRaw = typeof arr[1] === "string" ? arr[1] : "kill_switch_active";
    const curReqs = Number(arr[2]) || 0;
    const curToks = Number(arr[3]) || 0;
    const curUsd = Number(arr[4]) || 0;

    if (!okFlag) {
      const safeReason =
        reasonRaw === "daily_request_budget_exceeded" ||
        reasonRaw === "daily_token_budget_exceeded" ||
        reasonRaw === "daily_cost_budget_exceeded"
          ? reasonRaw
          : "kill_switch_active";
      return buildResult(
        {
          allowed: false,
          cachedAllowed: true,
          degraded: false,
          reason: safeReason,
          reservation: null,
        },
        dateKey,
        curReqs,
        curToks,
        curUsd,
        config
      );
    }

    reservationSeq += 1;
    const reservation: AiBudgetReservation = {
      id: `${dateKey}:${reservationSeq}`,
      dateKey,
      ...(safePrefix ? { keyPrefix: safePrefix } : {}),
      reserved: true,
      reservedTokens: estTokens,
      reservedMicroUsd: estMicroUsd,
      limits: {
        maxRequests: config.dailyMaxRequests,
        maxTokens: config.dailyMaxTokens,
        maxMicroUsd: config.dailyMaxMicroUsd,
      },
      settled: false,
      evalBudget: params.evalBudgetScript,
    };

    return buildResult(
      {
        allowed: true,
        cachedAllowed: true,
        degraded: false,
        reason: "ok",
        reservation,
      },
      dateKey,
      curReqs,
      curToks,
      curUsd,
      config
    );
  } catch {
    return buildResult(
      {
        allowed: false,
        cachedAllowed: true,
        degraded: true,
        reason: "redis_unavailable_uncached_restricted",
        reservation: null,
      },
      dateKey,
      local.requests,
      local.tokens,
      local.microUsd,
      config
    );
  }
}

/**
 * Reconciles a pre-flight reservation after Gemini finishes, fails, cancels, or times out.
 * Idempotent: multiple calls on the same reservation settle only once.
 */
export async function reconcileAiBudget(
  reservation: AiBudgetReservation | null,
  params: {
    outcome: "completed" | "failed" | "cancelled" | "timeout";
    actualInputTokens?: number | null;
    actualOutputTokens?: number | null;
  }
): Promise<boolean> {
  if (!reservation || !reservation.reserved || reservation.settled) {
    return false;
  }
  reservation.settled = true;

  const hasIn =
    params.actualInputTokens !== undefined && params.actualInputTokens !== null;
  const hasOut =
    params.actualOutputTokens !== undefined &&
    params.actualOutputTokens !== null;

  const parsedIn = hasIn ? validateNonNegativeInt(params.actualInputTokens) : null;
  const parsedOut = hasOut
    ? validateNonNegativeInt(params.actualOutputTokens)
    : null;

  if (params.outcome === "completed") {
    // Missing, null, NaN, Infinity, negative, or malformed metadata: preserve original reservation.
    // Never refund reserved tokens or cost simply because actual usage metadata is unavailable.
    if (!hasIn || !hasOut || parsedIn === null || parsedOut === null) {
      return await applyReconciliationDelta(reservation, 0, 0, 0);
    }

    const actualTokens = Math.min(
      MAX_SINGLE_REQ_TOKENS,
      Math.trunc(parsedIn + parsedOut)
    );
    const actualMicroUsd = Math.trunc(estimateGeminiMicroUsd(parsedIn, parsedOut));
    const deltaTokens = Math.trunc(actualTokens - reservation.reservedTokens);
    const deltaUsd = Math.trunc(actualMicroUsd - reservation.reservedMicroUsd);

    return await applyReconciliationDelta(reservation, 0, deltaTokens, deltaUsd);
  }

  // Non-completed outcome ("failed" | "cancelled" | "timeout"):
  // Guard against malformed numeric metadata poisoning counters or triggering false refunds.
  if ((hasIn && parsedIn === null) || (hasOut && parsedOut === null)) {
    return await applyReconciliationDelta(reservation, 0, 0, 0);
  }

  const effectiveIn = parsedIn ?? 0;
  const effectiveOut = parsedOut ?? 0;

  if (effectiveIn === 0 && effectiveOut === 0) {
    // Release request slot and reserved estimates only for unbilled failed/aborted calls
    return await applyReconciliationDelta(
      reservation,
      -1,
      -Math.trunc(reservation.reservedTokens),
      -Math.trunc(reservation.reservedMicroUsd)
    );
  }

  // Partially billed failure/timeout: keep request slot consumed, reconcile actual usage
  const actualTokens = Math.min(
    MAX_SINGLE_REQ_TOKENS,
    Math.trunc(effectiveIn + effectiveOut)
  );
  const actualMicroUsd = Math.trunc(
    estimateGeminiMicroUsd(effectiveIn, effectiveOut)
  );
  const deltaTokens = Math.trunc(actualTokens - reservation.reservedTokens);
  const deltaUsd = Math.trunc(actualMicroUsd - reservation.reservedMicroUsd);

  return await applyReconciliationDelta(reservation, 0, deltaTokens, deltaUsd);
}

async function applyReconciliationDelta(
  reservation: AiBudgetReservation,
  deltaReqs: number,
  deltaTokens: number,
  deltaUsd: number
): Promise<boolean> {
  const evalLua = getLuaExecutor(reservation.evalBudget);
  if (!evalLua) return false;

  const keys = getAiBudgetKeys(reservation.dateKey, reservation.keyPrefix);
  try {
    const rawResult = await withTimeout(
      evalLua(
        RECONCILE_BUDGET_LUA,
        [
          keys.reqKey,
          keys.tokKey,
          keys.usdKey,
          keys.overReqKey,
          keys.overTokKey,
          keys.overUsdKey,
        ],
        [
          deltaReqs,
          deltaTokens,
          deltaUsd,
          DAILY_TTL_SECONDS,
          reservation.limits.maxRequests,
          reservation.limits.maxTokens,
          reservation.limits.maxMicroUsd,
        ]
      ),
      BUDGET_OP_TIMEOUT_MS
    );

    if (Array.isArray(rawResult)) {
      const overReqs = Number(rawResult[3]) || 0;
      const overTokens = Number(rawResult[4]) || 0;
      const overUsd = Number(rawResult[5]) || 0;
      if (overReqs > 0 || overTokens > 0 || overUsd > 0) {
        console.warn(
          JSON.stringify({
            ts: new Date().toISOString(),
            event: "ai_budget_ceiling_exceeded_on_reconcile",
            dateKey: reservation.dateKey,
            cappedReqs: Number(rawResult[0]) || 0,
            cappedTokens: Number(rawResult[1]) || 0,
            cappedMicroUsd: Number(rawResult[2]) || 0,
            overflowReqs: overReqs,
            overflowTokens: overTokens,
            overflowMicroUsd: overUsd,
          })
        );
      }
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Checks whether the remote or env kill switch is active, handling Upstash auto-deserialization
 * ("1", 1, "true", true).
 */
type RuntimeKillSwitchState = "active" | "inactive" | "unavailable" | "unknown";

type RuntimeKillSwitchInspection = {
  runtimeKillSwitch: RuntimeKillSwitchState;
  redisAvailable: boolean;
};

async function inspectRuntimeKillSwitch(
  keyPrefix?: string
): Promise<RuntimeKillSwitchInspection> {
  const redis = getUpstashRedis();
  if (!redis) {
    return { runtimeKillSwitch: "unavailable", redisAvailable: false };
  }
  const { killKey } = getAiBudgetKeys(getUtcDateKey(), keyPrefix);
  try {
    const val = await withTimeout(
      redis.get<unknown>(killKey),
      BUDGET_OP_TIMEOUT_MS
    );
    return isKillSwitchFlagActive(val)
      ? { runtimeKillSwitch: "active", redisAvailable: true }
      : { runtimeKillSwitch: "inactive", redisAvailable: true };
  } catch {
    return { runtimeKillSwitch: "unknown", redisAvailable: false };
  }
}

export async function isRemoteKillSwitchActive(
  keyPrefix?: string
): Promise<boolean> {
  if (getAiBudgetConfig().disabled) return true;
  const inspection = await inspectRuntimeKillSwitch(keyPrefix);
  return inspection.runtimeKillSwitch === "active";
}

/**
 * Toggles the shared Redis emergency AI kill switch (admin-only).
 */
export async function setRuntimeAiKillSwitch(
  disabled: boolean,
  keyPrefix?: string
): Promise<boolean> {
  const redis = getUpstashRedis();
  if (!redis) return false;
  const { killKey } = getAiBudgetKeys(getUtcDateKey(), keyPrefix);
  try {
    if (disabled) {
      await withTimeout(redis.set(killKey, "1"), BUDGET_OP_TIMEOUT_MS);
    } else {
      await withTimeout(redis.del(killKey), BUDGET_OP_TIMEOUT_MS);
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Resets local state (intended for unit tests).
 */
export function resetAiBudgetForTests(): void {
  emergencyLocalUsage = { dateKey: "", requests: 0, tokens: 0, microUsd: 0 };
  reservationSeq = 0;
}

/**
 * Returns AI budget enforcement state without exposing sensitive values.
 * Distinguishes full enforcement, cached-only mode (Redis unavailable),
 * disabled state (kill switch), and unknown state.
 *
 * Important: cached_only means Redis is unavailable and only verified
 * cache proofs are allowed. Uncached AI requests will have reduced
 * emergency limits enforced in-memory (not globally).
 */
export type AiBudgetStatusReport = {
  state: "full" | "cached_only" | "disabled" | "unknown";
  /**
   * Fail-closed kill-switch summary: false ONLY when BOTH the env kill switch is
   * disabled AND the runtime Redis kill switch (`mtk:ai:disabled`) was verified inactive.
   * True whenever either kill switch is active or Redis state is unavailable/unknown.
   */
  killSwitch: boolean;
  envKillSwitch: boolean;
  redisAvailable: boolean;
  runtimeKillSwitch: RuntimeKillSwitchState;
};

/**
 * Returns the operational status of the AI budget engine without exposing secrets or Redis keys.
 * Reports environment kill-switch status (`envKillSwitch`) separately from the runtime Redis
 * kill switch (`runtimeKillSwitch`), and fails closed (`killSwitch: true`) when Redis is
 * unavailable or its kill-switch query fails/times out so unavailable is never conflated
 * with verified-inactive.
 */
export async function getAiBudgetStatus(
  keyPrefix?: string
): Promise<AiBudgetStatusReport> {
  const envKillSwitch = getAiBudgetConfig().disabled;
  const inspection = await inspectRuntimeKillSwitch(keyPrefix);

  if (envKillSwitch || inspection.runtimeKillSwitch === "active") {
    return {
      state: "disabled",
      killSwitch: true,
      envKillSwitch,
      redisAvailable: inspection.redisAvailable,
      runtimeKillSwitch: inspection.runtimeKillSwitch,
    };
  }

  if (inspection.runtimeKillSwitch === "unknown") {
    return {
      state: "unknown",
      killSwitch: true,
      envKillSwitch: false,
      redisAvailable: false,
      runtimeKillSwitch: "unknown",
    };
  }

  if (inspection.runtimeKillSwitch === "unavailable") {
    return {
      state: "cached_only",
      killSwitch: true,
      envKillSwitch: false,
      redisAvailable: false,
      runtimeKillSwitch: "unavailable",
    };
  }

  return {
    state: "full",
    killSwitch: false,
    envKillSwitch: false,
    redisAvailable: true,
    runtimeKillSwitch: "inactive",
  };
}
