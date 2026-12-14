import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { isAdminConfigured, verifyAdminRequest } from "../adminAuth";
import {
  estimateGeminiMicroUsd,
  estimateWorstCaseAiTokens,
  getAiBudgetKeys,
  getAiBudgetStatus,
  isKillSwitchFlagActive,
  issueVerifiedCacheProof,
  isVerifiedCacheHit,
  reconcileAiBudget,
  reserveAiBudget,
  resetAiBudgetForTests,
  type BudgetLuaEvaluator,
} from "../aiBudget";
import {
  buildRateLimitResponse,
  checkEndpointRateLimits,
  checkRateLimit,
  getEmergencyBucketCountForTests,
  getRateLimitStatus,
  resetRateLimitStateForTests,
  resolveRateLimitBasePrefix,
  type RateLimitRule,
} from "../rateLimit";
import {
  getRedisConfigSignature,
  getRedisConfigStatus,
  getRedisHealthReport,
  getUpstashRedis,
  resetRedisClientForTests,
} from "../redis";
import {
  getIpHashSaltStatus,
  getTrustedClientIp,
  hashClientIp,
  IpHashSaltConfigError,
  isIpHashSaltValid,
  normalizeIpForRateLimit,
  resetIpHashStateForTests,
} from "../requestIp";

const ENV_BACKUP: Record<string, string | undefined> = {};

function setTestEnv(overrides: Record<string, string | undefined>) {
  for (const [key, val] of Object.entries(overrides)) {
    if (!(key in ENV_BACKUP)) {
      ENV_BACKUP[key] = process.env[key];
    }
    if (val === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = val;
    }
  }
}

function restoreTestEnv() {
  for (const [key, val] of Object.entries(ENV_BACKUP)) {
    if (val === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = val;
    }
    delete ENV_BACKUP[key];
  }
}

/**
 * Simulates an atomic Redis store executing RESERVE_BUDGET_LUA / RECONCILE_BUDGET_LUA
 * including realistic Upstash JSON deserialization of numeric/boolean kill-switch values.
 */
function createAtomicBudgetStoreSimulator(initial?: {
  killSwitch?: unknown;
  reqs?: number;
  tokens?: number;
  microUsd?: number;
}) {
  const store = {
    kill: initial?.killSwitch ?? null,
    reqs: initial?.reqs ?? 0,
    tokens: initial?.tokens ?? 0,
    microUsd: initial?.microUsd ?? 0,
    overReqs: 0,
    overTokens: 0,
    overMicroUsd: 0,
  };

  const applyCeiling = (
    curKey: "reqs" | "tokens" | "microUsd",
    overKey: "overReqs" | "overTokens" | "overMicroUsd",
    delta: number,
    maxCap: number
  ) => {
    const d = Math.trunc(delta);
    if (d === 0) {
      if (maxCap > 0 && store[curKey] > maxCap) {
        store[overKey] += store[curKey] - maxCap;
        store[curKey] = maxCap;
      }
      return;
    }
    const total = Math.max(0, Math.trunc(store[curKey] + store[overKey] + d));
    if (total > maxCap) {
      store[curKey] = maxCap;
      store[overKey] = total - maxCap;
    } else {
      store[curKey] = total;
      store[overKey] = 0;
    }
  };

  const evaluator: BudgetLuaEvaluator = async (script, _keys, args) => {
    if (script.includes("kill_switch_active")) {
      const killNormalized =
        store.kill === true || store.kill === 1
          ? String(store.kill)
          : String(store.kill ?? "");
      const lowerKill = killNormalized.trim().toLowerCase();
      if (lowerKill === "1" || lowerKill === "true") {
        return [0, "kill_switch_active", store.reqs, store.tokens, store.microUsd];
      }

      const [maxReqs, maxToks, maxUsd, estToks, estUsd] = args.map((v) =>
        Math.floor(Number(v) || 0)
      );
      if (store.reqs >= maxReqs || store.reqs + 1 > maxReqs) {
        return [
          0,
          "daily_request_budget_exceeded",
          store.reqs,
          store.tokens,
          store.microUsd,
        ];
      }
      if (store.tokens >= maxToks || store.tokens + estToks > maxToks) {
        return [
          0,
          "daily_token_budget_exceeded",
          store.reqs,
          store.tokens,
          store.microUsd,
        ];
      }
      if (store.microUsd >= maxUsd || store.microUsd + estUsd > maxUsd) {
        return [
          0,
          "daily_cost_budget_exceeded",
          store.reqs,
          store.tokens,
          store.microUsd,
        ];
      }

      store.reqs += 1;
      store.tokens += estToks;
      store.microUsd += estUsd;
      return [1, "ok", store.reqs, store.tokens, store.microUsd];
    }

    // RECONCILE_BUDGET_LUA with atomic ceilings & overflow debt tracking
    const reconciledArgs = args.map((v) => Math.floor(Number(v) || 0));
    const [deltaReqs, deltaToks, deltaUsd] = reconciledArgs;
    const [, , , , maxReqs, maxToks, maxUsd] = reconciledArgs;
    applyCeiling("reqs", "overReqs", deltaReqs, maxReqs);
    applyCeiling("tokens", "overTokens", deltaToks, maxToks);
    applyCeiling("microUsd", "overMicroUsd", deltaUsd, maxUsd);
    return [
      store.reqs,
      store.tokens,
      store.microUsd,
      store.overReqs,
      store.overTokens,
      store.overMicroUsd,
    ];
  };

  return { store, evaluator };
}

afterEach(() => {
  restoreTestEnv();
  resetRedisClientForTests();
  resetRateLimitStateForTests();
  resetAiBudgetForTests();
  resetIpHashStateForTests();
});

describe("Phase 1.1 Security — Upstash Redis config", () => {
  it("fails safely on missing or non-HTTPS production URLs without leaking secrets", () => {
    const logged: string[] = [];
    const origWarn = console.warn;
    console.warn = (...args: unknown[]) => {
      logged.push(args.map((a) => String(a)).join(" "));
    };

    try {
      setTestEnv({
        UPSTASH_REDIS_REST_URL: undefined,
        UPSTASH_REDIS_REST_TOKEN: undefined,
      });
      assert.equal(getRedisConfigStatus().reason, "missing_url");
      assert.equal(getUpstashRedis(), null);

      setTestEnv({
        NODE_ENV: "production",
        UPSTASH_REDIS_REST_URL: "http://insecure.example.com",
        UPSTASH_REDIS_REST_TOKEN: "secret-redis-token-should-not-log",
      });
      const status = getRedisConfigStatus();
      assert.equal(status.valid, false);
      assert.equal(status.reason, "insecure_protocol");
      assert.equal(getUpstashRedis(), null);
      assert.equal(
        logged.some((m) => m.includes("secret-redis-token-should-not-log")),
        false
      );
    } finally {
      console.warn = origWarn;
    }
  });

  it("updates config signature cleanly when Redis env changes", () => {
    setTestEnv({
      UPSTASH_REDIS_REST_URL: "https://one.upstash.io",
      UPSTASH_REDIS_REST_TOKEN: "token-aaa-111",
    });
    const sig1 = getRedisConfigSignature();
    assert.ok(getUpstashRedis() !== null);

    setTestEnv({
      UPSTASH_REDIS_REST_URL: "https://two-longer.upstash.io",
      UPSTASH_REDIS_REST_TOKEN: "token-bbbbbb-222222",
    });
    const sig2 = getRedisConfigSignature();
    assert.notEqual(sig1, sig2);
  });
});

describe("Phase 1.1 Security — Trusted IP, IPv6 /64 normalization & Salt", () => {
  it("normalizes IPv6 addresses to /64 prefixes to defeat host-bit rotation", () => {
    const netA = normalizeIpForRateLimit("2001:db8:85a3:1::1");
    const netB = normalizeIpForRateLimit("2001:db8:85a3:0001:abcd::9999");
    const netOther = normalizeIpForRateLimit("2001:db8:85a3:2::1");
    assert.equal(netA, "2001:0db8:85a3:0001::/64");
    assert.equal(netA, netB);
    assert.equal(hashClientIp(netA), hashClientIp(netB));
    assert.notEqual(hashClientIp(netA), hashClientIp(netOther));
  });

  it("handles bracketed IPv6, ::ffff: IPv4, spoofed headers & malformed values safely", () => {
    setTestEnv({
      VERCEL: "1",
      NODE_ENV: "production",
      MARKTICKR_IP_HASH_SALT: "prod-salt-with-32-chars-minimum-ok!",
    });

    const reqBracketed = new Request("https://marktickr.test/api/analyst", {
      headers: {
        "x-vercel-forwarded-for": "[2001:db8:85a3:1::42]:443",
        "x-client-ip": "1.1.1.1",
        "cf-connecting-ip": "8.8.8.8",
      },
    });
    const v6 = getTrustedClientIp(reqBracketed);
    assert.equal(v6.ip, "2001:0db8:85a3:0001::/64");
    assert.equal(v6.isTrusted, true);

    const reqMalformed = new Request("https://marktickr.test/api/analyst", {
      headers: {
        "x-vercel-forwarded-for": "not-a-valid-ip",
        "x-real-ip": "::ffff:198.51.100.77",
      },
    });
    const fallbackReal = getTrustedClientIp(reqMalformed);
    assert.equal(fallbackReal.ip, "198.51.100.77");
    assert.equal(fallbackReal.source, "x-real-ip");
    assert.equal(fallbackReal.isTrusted, true);

    const reqSpoofedOnly = new Request("https://marktickr.test/api/analyst", {
      headers: {
        "x-forwarded-for": "198.51.100.25",
        "x-client-ip": "203.0.113.10",
      },
    });
    const untrusted = getTrustedClientIp(reqSpoofedOnly);
    assert.equal(untrusted.ip, "unknown");
    assert.equal(untrusted.isTrusted, false);
  });

  it("requires >= 32 char MARKTICKR_IP_HASH_SALT in production, fails closed when missing/short, and allows dev fallback", async () => {
    const logged: string[] = [];
    const origError = console.error;
    console.error = (...args: unknown[]) => {
      logged.push(args.map((a) => String(a)).join(" "));
    };

    try {
      // 1. Missing salt in production -> fail closed
      setTestEnv({
        VERCEL: "1",
        NODE_ENV: "production",
        MARKTICKR_IP_HASH_SALT: undefined,
      });
      const missingStatus = getIpHashSaltStatus();
      assert.equal(missingStatus.configured, false);
      assert.equal(missingStatus.strong, false);
      assert.equal(missingStatus.valid, false);
      assert.equal(missingStatus.reason, "missing_salt");
      assert.equal(isIpHashSaltValid(), false);
      assert.throws(() => hashClientIp("203.0.113.1"), IpHashSaltConfigError);
      assert.throws(
        () =>
          getTrustedClientIp(
            new Request("https://marktickr.test/api/analyst", {
              headers: { "x-vercel-forwarded-for": "203.0.113.1" },
            })
          ),
        IpHashSaltConfigError
      );

      const failClosedRl = await checkRateLimit(
        { id: "test:salt-missing", limit: 10, window: "1 m", kind: "market_data" },
        "anon"
      );
      assert.equal(failClosedRl.allowed, false);
      assert.equal(failClosedRl.status, 503);
      assert.equal(failClosedRl.reason, "security_config_invalid");
      const res503 = buildRateLimitResponse(failClosedRl);
      assert.equal(res503.status, 503);
      const body503 = (await res503.json()) as { code: string };
      assert.equal(body503.code, "SECURITY_CONFIG_INVALID");

      // 2. Short salt (< 32 chars) in production -> fail closed without logging secret
      resetIpHashStateForTests();
      const short16 = "short-salt-16chr";
      const short31 = "salt-that-is-only-31-chars-long";
      assert.equal(short16.length, 16);
      assert.equal(short31.length, 31);

      for (const weakSalt of [short16, short31]) {
        setTestEnv({
          VERCEL: "1",
          NODE_ENV: "production",
          MARKTICKR_IP_HASH_SALT: weakSalt,
        });
        const weakStatus = getIpHashSaltStatus();
        assert.equal(weakStatus.configured, true);
        assert.equal(weakStatus.strong, false);
        assert.equal(weakStatus.valid, false);
        assert.equal(weakStatus.reason, "weak_salt");
        assert.throws(() => hashClientIp("203.0.113.1"), IpHashSaltConfigError);
        assert.equal(
          logged.some((m) => m.includes(weakSalt)),
          false
        );
      }

      // 3. Valid >= 32 char shared salt in production -> deterministic across instances
      const validSalt = "stable-prod-salt-with-32-plus-characters!";
      assert.ok(validSalt.length >= 32);
      setTestEnv({
        VERCEL: "1",
        NODE_ENV: "production",
        MARKTICKR_IP_HASH_SALT: validSalt,
      });
      const validStatus = getIpHashSaltStatus();
      assert.equal(validStatus.configured, true);
      assert.equal(validStatus.strong, true);
      assert.equal(validStatus.valid, true);
      assert.equal(validStatus.reason, undefined);

      const h1 = hashClientIp("203.0.113.1");
      resetIpHashStateForTests();
      const h2 = hashClientIp("203.0.113.1");
      assert.equal(h1, h2);
      assert.equal(h1.length, 24);

      // 4. Local development retains dev fallback when salt is absent
      setTestEnv({
        VERCEL: undefined,
        NODE_ENV: "development",
        MARKTICKR_IP_HASH_SALT: undefined,
      });
      assert.equal(isIpHashSaltValid(), true);
      assert.equal(hashClientIp("127.0.0.1").length, 24);
    } finally {
      console.error = origError;
    }
  });
});

describe("Phase 1.1 Security — Admin auth", () => {
  it("requires >= 32 char MARKTICKR_ADMIN_TOKEN, rejects CRON_SECRET, validates Bearer & custom header", () => {
    setTestEnv({
      MARKTICKR_ADMIN_TOKEN: "short-token",
      CRON_SECRET: "cron-only-secret-that-must-fail-32chars!",
    });
    assert.equal(isAdminConfigured(), false);
    assert.equal(
      verifyAdminRequest(new Request("https://marktickr.test")).reason,
      "missing_config"
    );

    setTestEnv({
      MARKTICKR_ADMIN_TOKEN: "marktickr-admin-prod-token-32chars-min!",
    });
    assert.equal(isAdminConfigured(), true);
    assert.equal(
      verifyAdminRequest(
        new Request("https://marktickr.test", {
          headers: { Authorization: "Bearer cron-only-secret-that-must-fail-32chars!" },
        })
      ).reason,
      "invalid_token"
    );
    assert.equal(
      verifyAdminRequest(
        new Request("https://marktickr.test", {
          headers: { "x-marktickr-admin": "marktickr-admin-prod-token-32chars-min!" },
        })
      ).authenticated,
      true
    );
  });
});

describe("Phase 1.1 Security — AI Kill Switch, Verified Cache Proof & Atomic Lua Budget", () => {
  it("handles Upstash deserialized numeric 1 and boolean true kill switches cleanly", async () => {
    assert.equal(isKillSwitchFlagActive(1), true);
    assert.equal(isKillSwitchFlagActive("1"), true);
    assert.equal(isKillSwitchFlagActive(true), true);
    assert.equal(isKillSwitchFlagActive("TRUE"), true);
    assert.equal(isKillSwitchFlagActive(0), false);
    assert.equal(isKillSwitchFlagActive("0"), false);
    assert.equal(isKillSwitchFlagActive(false), false);
    assert.equal(isKillSwitchFlagActive(null), false);

    // Reproduce exact audit finding: Upstash deserializes "1" as numeric 1
    const simNumericKill = createAtomicBudgetStoreSimulator({ killSwitch: 1 });
    const blocked = await reserveAiBudget({
      evalBudgetScript: simNumericKill.evaluator,
    });
    assert.equal(blocked.allowed, false);
    assert.equal(blocked.reason, "kill_switch_active");
    assert.equal(blocked.reservation, null);

    // Forged raw cache object must fail WeakSet proof verification
    const forgedProof = {
      kind: "marktickr-cache-hit" as const,
      cacheKey: "spoofed",
      expiresAt: Date.now() + 60_000,
    };
    assert.equal(isVerifiedCacheHit(forgedProof, "spoofed"), false);
    const rejectedSpoof = await reserveAiBudget({
      cacheProof: forgedProof,
      expectedCacheKey: "spoofed",
      evalBudgetScript: simNumericKill.evaluator,
    });
    assert.equal(rejectedSpoof.allowed, false);

    // Genuine cache proof issued by server cache lookup requires explicit non-empty matching expectedCacheKey
    const realProof = issueVerifiedCacheProof("analyst:aapl", Date.now() + 60_000);
    assert.equal(isVerifiedCacheHit(realProof, undefined as unknown as string), false);
    assert.equal(isVerifiedCacheHit(realProof, ""), false);
    assert.equal(isVerifiedCacheHit(realProof, "   "), false);
    assert.equal(isVerifiedCacheHit(realProof, "analyst:aapl"), true);
    assert.equal(isVerifiedCacheHit(realProof, "analyst:msft"), false);

    // Omitting expectedCacheKey in reserveAiBudget must fail closed under kill switch
    const rejectedMissingKey = await reserveAiBudget({
      cacheProof: realProof,
      evalBudgetScript: simNumericKill.evaluator,
    });
    assert.equal(rejectedMissingKey.allowed, false);
    assert.equal(rejectedMissingKey.reason, "kill_switch_active");

    // Cross-key proof must be rejected under kill switch
    const rejectedCrossKey = await reserveAiBudget({
      cacheProof: realProof,
      expectedCacheKey: "analyst:msft",
      evalBudgetScript: simNumericKill.evaluator,
    });
    assert.equal(rejectedCrossKey.allowed, false);
    assert.equal(rejectedCrossKey.reason, "kill_switch_active");

    const allowedCache = await reserveAiBudget({
      cacheProof: realProof,
      expectedCacheKey: "analyst:aapl",
      evalBudgetScript: simNumericKill.evaluator,
    });
    assert.equal(allowedCache.allowed, true);
    assert.equal(allowedCache.cachedAllowed, true);
    assert.equal(allowedCache.reason, "cached_allowed_under_restriction");

    // Expired proof must be rejected
    assert.equal(issueVerifiedCacheProof("analyst:aapl", Date.now() - 1000), null);
    const shortProof = issueVerifiedCacheProof("analyst:short", Date.now() + 20);
    assert.equal(isVerifiedCacheHit(shortProof, "analyst:short"), true);
    await new Promise((resolve) => setTimeout(resolve, 35));
    assert.equal(isVerifiedCacheHit(shortProof, "analyst:short"), false);
  });

  it("enforces hard daily request, token, and USD ceilings when reconciliation exceeds reservations", async () => {
    const warnings: string[] = [];
    const origWarn = console.warn;
    console.warn = (...args: unknown[]) => {
      warnings.push(args.map((a) => String(a)).join(" "));
    };

    try {
      // 1. Token ceiling enforcement + overflow debt accounting + cancellation repayment
      setTestEnv({
        MARKTICKR_AI_DAILY_MAX_REQUESTS: "10",
        MARKTICKR_AI_DAILY_MAX_TOKENS: "2000",
        MARKTICKR_AI_DAILY_MAX_USD: "5.00",
      });
      const tokSim = createAtomicBudgetStoreSimulator();

      const reqA = await reserveAiBudget({
        estimatedInputTokens: 500,
        estimatedOutputTokens: 500,
        evalBudgetScript: tokSim.evaluator,
      });
      const reqB = await reserveAiBudget({
        estimatedInputTokens: 500,
        estimatedOutputTokens: 500,
        evalBudgetScript: tokSim.evaluator,
      });
      assert.equal(reqA.allowed, true);
      assert.equal(reqB.allowed, true);
      assert.equal(tokSim.store.tokens, 2000);

      // reqA consumes 1800 tokens (800 over its 1000 reservation) -> capped at 2000, overflow 800
      assert.equal(
        await reconcileAiBudget(reqA.reservation, {
          outcome: "completed",
          actualInputTokens: 1000,
          actualOutputTokens: 800,
        }),
        true
      );
      assert.equal(tokSim.store.tokens, 2000);
      assert.equal(tokSim.store.overTokens, 800);
      assert.ok(
        warnings.some((w) => w.includes("ai_budget_ceiling_exceeded_on_reconcile"))
      );

      // Subsequent reservations (even 0-token estimate) remain blocked at hard token ceiling
      const blockedAfterCap = await reserveAiBudget({
        estimatedInputTokens: 0,
        estimatedOutputTokens: 0,
        evalBudgetScript: tokSim.evaluator,
      });
      assert.equal(blockedAfterCap.allowed, false);
      assert.equal(blockedAfterCap.reason, "daily_token_budget_exceeded");

      // Cancelling concurrent reqB (-1000 tokens) pays down 800 overflow first, leaving 1800 active tokens
      assert.equal(
        await reconcileAiBudget(reqB.reservation, { outcome: "cancelled" }),
        true
      );
      assert.equal(tokSim.store.tokens, 1800);
      assert.equal(tokSim.store.overTokens, 0);
      assert.equal(tokSim.store.reqs, 1);

      // 2. USD cost ceiling enforcement
      setTestEnv({
        MARKTICKR_AI_DAILY_MAX_REQUESTS: "10",
        MARKTICKR_AI_DAILY_MAX_TOKENS: "1000000",
        MARKTICKR_AI_DAILY_MAX_USD: "0.01", // 10,000 microUSD hard ceiling
      });
      const usdSim = createAtomicBudgetStoreSimulator();
      const cheapRes = await reserveAiBudget({
        estimatedInputTokens: 1000,
        estimatedOutputTokens: 1000, // 150 + 600 = 750 microUSD
        evalBudgetScript: usdSim.evaluator,
      });
      assert.equal(cheapRes.allowed, true);
      // Actual high output pushes cost far above 10,000 microUSD ($0.01)
      assert.equal(
        await reconcileAiBudget(cheapRes.reservation, {
          outcome: "completed",
          actualInputTokens: 20_000, // 3,000 microUSD
          actualOutputTokens: 20_000, // 12,000 microUSD -> total 15,000 microUSD
        }),
        true
      );
      assert.equal(usdSim.store.microUsd, 10_000);
      assert.equal(usdSim.store.overMicroUsd, 5_000);

      const blockedUsd = await reserveAiBudget({
        estimatedInputTokens: 100,
        estimatedOutputTokens: 100,
        evalBudgetScript: usdSim.evaluator,
      });
      assert.equal(blockedUsd.allowed, false);
      assert.equal(blockedUsd.reason, "daily_cost_budget_exceeded");

      // 3. Request ceiling enforcement
      setTestEnv({
        MARKTICKR_AI_DAILY_MAX_REQUESTS: "2",
        MARKTICKR_AI_DAILY_MAX_TOKENS: "1000000",
        MARKTICKR_AI_DAILY_MAX_USD: "10.00",
      });
      const reqSim = createAtomicBudgetStoreSimulator();
      const r1 = await reserveAiBudget({ evalBudgetScript: reqSim.evaluator });
      const r2 = await reserveAiBudget({ evalBudgetScript: reqSim.evaluator });
      const r3 = await reserveAiBudget({ evalBudgetScript: reqSim.evaluator });
      assert.equal(r1.allowed, true);
      assert.equal(r2.allowed, true);
      assert.equal(r3.allowed, false);
      assert.equal(r3.reason, "daily_request_budget_exceeded");
      assert.equal(reqSim.store.reqs, 2);
    } finally {
      console.warn = origWarn;
    }
  });

  it("prevents concurrent budget overshoot via atomic reservation and reconciles outcomes idempotently", async () => {
    setTestEnv({
      MARKTICKR_AI_DAILY_MAX_REQUESTS: "5",
      MARKTICKR_AI_DAILY_MAX_TOKENS: "100000",
      MARKTICKR_AI_DAILY_MAX_USD: "5.00",
    });
    const sim = createAtomicBudgetStoreSimulator();

    // Launch 20 concurrent reservation requests against cap of 5
    const results = await Promise.all(
      Array.from({ length: 20 }, () =>
        reserveAiBudget({
          estimatedInputTokens: 500,
          estimatedOutputTokens: 500,
          evalBudgetScript: sim.evaluator,
        })
      )
    );

    const allowed = results.filter((r) => r.allowed);
    const denied = results.filter((r) => !r.allowed);
    assert.equal(allowed.length, 5);
    assert.equal(denied.length, 15);
    assert.equal(sim.store.reqs, 5);
    assert.equal(sim.store.tokens, 5000);

    // Reconcile 1st reservation with lower actual usage (200 in + 300 out = 500 total vs 1000 reserved)
    const settledOk = await reconcileAiBudget(allowed[0].reservation, {
      outcome: "completed",
      actualInputTokens: 200,
      actualOutputTokens: 300,
    });
    assert.equal(settledOk, true);
    assert.equal(sim.store.reqs, 5);
    assert.equal(sim.store.tokens, 4500);

    // Idempotent second call must not double-adjust
    const settledDup = await reconcileAiBudget(allowed[0].reservation, {
      outcome: "failed",
    });
    assert.equal(settledDup, false);
    assert.equal(sim.store.reqs, 5);

    // Failed upstream call with 0 tokens releases request + reserved tokens cleanly
    const settledFail = await reconcileAiBudget(allowed[1].reservation, {
      outcome: "timeout",
    });
    assert.equal(settledFail, true);
    assert.equal(sim.store.reqs, 4);
    assert.equal(sim.store.tokens, 3500);

    // Over-estimated actual usage adjusts counters upward and preserves request slot
    const prevUsd = sim.store.microUsd;
    const settledOver = await reconcileAiBudget(allowed[2].reservation, {
      outcome: "completed",
      actualInputTokens: 1500,
      actualOutputTokens: 1000,
    });
    assert.equal(settledOver, true);
    assert.equal(sim.store.reqs, 4);
    assert.equal(sim.store.tokens, 5000); // 3500 + (2500 - 1000)
    assert.ok(sim.store.microUsd > prevUsd);
  });

  it("preserves original reservation on completed requests with missing, null, NaN, Infinity or negative usage", async () => {
    const sim = createAtomicBudgetStoreSimulator();
    const cases: Array<{
      actualInputTokens?: number | null;
      actualOutputTokens?: number | null;
    }> = [
      {},
      { actualInputTokens: null, actualOutputTokens: null },
      { actualInputTokens: undefined, actualOutputTokens: 100 },
      { actualInputTokens: Number.NaN, actualOutputTokens: 200 },
      { actualInputTokens: Number.POSITIVE_INFINITY, actualOutputTokens: -10 },
    ];

    for (const meta of cases) {
      const beforeReqs = sim.store.reqs;
      const beforeTokens = sim.store.tokens;
      const beforeUsd = sim.store.microUsd;

      const res = await reserveAiBudget({
        estimatedInputTokens: 400,
        estimatedOutputTokens: 400,
        evalBudgetScript: sim.evaluator,
      });
      assert.equal(res.allowed, true);
      assert.equal(sim.store.tokens, beforeTokens + 800);

      const settled = await reconcileAiBudget(res.reservation, {
        outcome: "completed",
        ...meta,
      });
      assert.equal(settled, true);
      assert.equal(sim.store.reqs, beforeReqs + 1);
      assert.equal(sim.store.tokens, beforeTokens + 800);
      assert.ok(sim.store.microUsd > beforeUsd);
    }

    // Duplicate reconciliation on a preserved settlement remains idempotent
    const extraRes = await reserveAiBudget({
      estimatedInputTokens: 300,
      estimatedOutputTokens: 300,
      evalBudgetScript: sim.evaluator,
    });
    assert.equal(extraRes.allowed, true);
    const snapTokens = sim.store.tokens;
    assert.equal(
      await reconcileAiBudget(extraRes.reservation, {
        outcome: "completed",
        actualInputTokens: null,
        actualOutputTokens: null,
      }),
      true
    );
    assert.equal(
      await reconcileAiBudget(extraRes.reservation, { outcome: "failed" }),
      false
    );
    assert.equal(sim.store.tokens, snapTokens);

    // Failed request with explicitly invalid usage metadata preserves slot (does not free-refund)
    const badFailRes = await reserveAiBudget({
      estimatedInputTokens: 250,
      estimatedOutputTokens: 250,
      evalBudgetScript: sim.evaluator,
    });
    assert.equal(badFailRes.allowed, true);
    const reqsBeforeBadFail = sim.store.reqs;
    const toksBeforeBadFail = sim.store.tokens;
    assert.equal(
      await reconcileAiBudget(badFailRes.reservation, {
        outcome: "failed",
        actualInputTokens: Number.NaN,
      }),
      true
    );
    assert.equal(sim.store.reqs, reqsBeforeBadFail);
    assert.equal(sim.store.tokens, toksBeforeBadFail);
  });

  it("rejects NaN, Infinity and negative reserve inputs and validates estimation helpers", async () => {
    const sim = createAtomicBudgetStoreSimulator();
    const badRes = await reserveAiBudget({
      estimatedInputTokens: Number.NaN,
      estimatedOutputTokens: 500,
      evalBudgetScript: sim.evaluator,
    });
    assert.equal(badRes.allowed, false);
    assert.equal(badRes.reason, "invalid_budget_estimate");

    const okRes = await reserveAiBudget({
      estimatedInputTokens: 400,
      estimatedOutputTokens: 400,
      evalBudgetScript: sim.evaluator,
    });
    assert.equal(okRes.allowed, true);
    await reconcileAiBudget(okRes.reservation, {
      outcome: "completed",
      actualInputTokens: Number.POSITIVE_INFINITY,
      actualOutputTokens: -10,
    });
    assert.equal(sim.store.tokens, 800);
    assert.equal(Number.isFinite(sim.store.tokens), true);
    assert.equal(Number.isFinite(sim.store.microUsd), true);

    const est = estimateWorstCaseAiTokens({ promptText: "Analyze AAPL" });
    assert.ok(est.totalTokens > 800);
    assert.throws(() => estimateGeminiMicroUsd(Number.NaN, 100), RangeError);
  });
});

describe("Phase 1.1 Security — Rate limiting, Degraded LRU & Global Emergency Cap", () => {
  it("handles Redis timeouts cleanly, bounds memory under 2,050 rotating IDs, and enforces global cap", async () => {
    const marketRule: RateLimitRule = {
      id: "test:mkt-rot",
      limit: 60,
      window: "1 m",
      kind: "market_data",
      degradedLimit: 3,
    };

    // Simulate Redis timeout -> must NOT silently allow via Upstash fail-open; enters degraded mode
    const timeoutRes = await checkRateLimit(marketRule, "ip-1", {
      evaluateDistributed: async () => ({
        success: true,
        limit: 0,
        remaining: 0,
        reset: 0,
        reason: "timeout",
      }),
    });
    assert.equal(timeoutRes.degraded, true);
    assert.equal(timeoutRes.allowed, true);

    // Exhaust ip-1 (calls 2 & 3 allowed, call 4 blocked)
    await checkRateLimit(marketRule, "ip-1");
    await checkRateLimit(marketRule, "ip-1");
    const blockedIp1 = await checkRateLimit(marketRule, "ip-1");
    assert.equal(blockedIp1.allowed, false);
    assert.equal(blockedIp1.status, 429);

    // Rotate 2,050 distinct attacker keys: global market_data cap (120/min) blocks flood
    // AND emergencyWindows map never exceeds 2000 buckets
    let globalBlockedSeen = false;
    for (let i = 0; i < 2050; i++) {
      const r = await checkRateLimit(marketRule, `rot-${i}`);
      if (!r.allowed && r.reason === "degraded_global_limited") {
        globalBlockedSeen = true;
      }
    }
    assert.equal(globalBlockedSeen, true);
    assert.ok(getEmergencyBucketCountForTests() <= 2000);
  });

  it("blocks untrusted client IPs for uncached AI in production, validates cache-key proofs, and builds 403/429 responses", async () => {
    setTestEnv({
      VERCEL: "1",
      NODE_ENV: "production",
      MARKTICKR_IP_HASH_SALT: "prod-salt-with-32-chars-minimum-ok!",
    });
    const aiRule: RateLimitRule = {
      id: "test:ai-prod",
      limit: 6,
      window: "1 m",
      kind: "ai_generation",
    };

    const untrustedIp = getTrustedClientIp(new Request("https://marktickr.test"));
    const blocked = await checkEndpointRateLimits([aiRule], untrustedIp.ipHash, {
      clientIp: untrustedIp,
    });
    assert.equal(blocked.allowed, false);
    assert.equal(blocked.status, 403);
    assert.equal(blocked.reason, "untrusted_client_ip");

    const res403 = buildRateLimitResponse(blocked);
    assert.equal(res403.status, 403);
    const body = (await res403.json()) as { code: string };
    assert.equal(body.code, "UNTRUSTED_CLIENT_IP");

    // Cross-key and omitted-key cache proofs must not bypass degraded AI restriction
    const keyAProof = issueVerifiedCacheProof("news:NVDA", Date.now() + 60_000);
    const missingKeyDenied = await checkRateLimit(aiRule, "valid-ip-hash", {
      cacheProof: keyAProof,
    });
    assert.equal(missingKeyDenied.allowed, false);
    assert.equal(missingKeyDenied.reason, "degraded_ai_restricted");

    const crossKeyDenied = await checkRateLimit(aiRule, "valid-ip-hash", {
      cacheProof: keyAProof,
      expectedCacheKey: "news:AAPL",
    });
    assert.equal(crossKeyDenied.allowed, false);
    assert.equal(crossKeyDenied.reason, "degraded_ai_restricted");

    const matchingKeyAllowed = await checkRateLimit(aiRule, "valid-ip-hash", {
      cacheProof: keyAProof,
      expectedCacheKey: "news:NVDA",
    });
    assert.equal(matchingKeyAllowed.allowed, true);
    assert.equal(matchingKeyAllowed.reason, "degraded_cached_allowed");
  });

  it("ignores arbitrary or test keyPrefix overrides in production while restricting test mode to mtk:it:/mtk:test:", () => {
    // Non-production rejects arbitrary prefixes and allows only mtk:it:/mtk:test:
    setTestEnv({ VERCEL: undefined, NODE_ENV: "test" });
    assert.equal(
      getAiBudgetKeys("2026-12-11", "evil:bypass").killKey,
      "mtk:ai:disabled"
    );
    assert.equal(resolveRateLimitBasePrefix("evil:bypass"), "mtk:rl");
    assert.equal(
      getAiBudgetKeys("2026-12-11", "mtk:it:run1").killKey,
      "mtk:it:run1:ai:disabled"
    );
    assert.equal(resolveRateLimitBasePrefix("mtk:it:run1"), "mtk:it:run1");

    // Production ignores ALL keyPrefix overrides, even valid test prefixes
    setTestEnv({ VERCEL: "1", NODE_ENV: "production" });
    assert.equal(
      getAiBudgetKeys("2026-12-11", "mtk:it:run1").killKey,
      "mtk:ai:disabled"
    );
    assert.equal(
      getAiBudgetKeys("2026-12-11", "mtk:it:run1").reqKey,
      "mtk:budget:2026-12-11:reqs"
    );
    assert.equal(resolveRateLimitBasePrefix("mtk:it:run1"), "mtk:rl");
  });
});

describe("Security telemetry — kill switch, Redis health, and rate-limit status", () => {
  it("reports enabled, disabled, unavailable, and fail-closed unknown kill-switch states without exposing secrets", async () => {
    const origFetch = globalThis.fetch;
    const secretUrl = "https://secret-telemetry-host.upstash.io";
    const secretToken = "super-secret-upstash-rest-token-value";

    try {
      // 1. Unavailable (Redis unconfigured): must fail closed on killSwitch and never claim inactive
      setTestEnv({
        NODE_ENV: "production",
        VERCEL: "1",
        UPSTASH_REDIS_REST_URL: undefined,
        UPSTASH_REDIS_REST_TOKEN: undefined,
        MARKTICKR_AI_DISABLED: undefined,
      });
      resetRedisClientForTests();
      const unavailableStatus = await getAiBudgetStatus();
      assert.deepEqual(unavailableStatus, {
        state: "cached_only",
        killSwitch: true,
        envKillSwitch: false,
        redisAvailable: false,
        runtimeKillSwitch: "unavailable",
      });
      assert.notEqual(unavailableStatus.killSwitch, false);
      assert.notEqual(unavailableStatus.runtimeKillSwitch, "inactive");
      assert.equal(getRedisHealthReport().status, "unavailable");
      assert.equal(getRateLimitStatus().distributedEnabled, false);

      // 1b. Environment kill switch active while Redis is unavailable
      setTestEnv({ MARKTICKR_AI_DISABLED: "true" });
      const envOnlyDisabledStatus = await getAiBudgetStatus();
      assert.deepEqual(envOnlyDisabledStatus, {
        state: "disabled",
        killSwitch: true,
        envKillSwitch: true,
        redisAvailable: false,
        runtimeKillSwitch: "unavailable",
      });

      // 2. Enabled (Redis healthy, mtk:ai:disabled unset/null)
      setTestEnv({
        NODE_ENV: "production",
        VERCEL: "1",
        UPSTASH_REDIS_REST_URL: secretUrl,
        UPSTASH_REDIS_REST_TOKEN: secretToken,
        MARKTICKR_AI_DISABLED: undefined,
      });
      resetRedisClientForTests();
      let remoteKillValue: unknown = null;
      let shouldThrowRedis = false;
      let shouldTimeoutRedis = false;
      const requestedKeys: string[] = [];

      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        if (shouldThrowRedis) {
          throw new Error("Simulated Upstash network failure");
        }
        if (shouldTimeoutRedis) {
          return await new Promise<Response>(() => {
            // Never resolves so withTimeout(BUDGET_OP_TIMEOUT_MS) triggers timeout
          });
        }
        const url =
          typeof input === "string"
            ? input
            : input instanceof URL
              ? input.toString()
              : input.url;
        const parsed = JSON.parse(String(init?.body ?? "[]")) as unknown;

        const handleCmd = (cmdArr: unknown[]) => {
          const cmd = String(cmdArr[0] ?? "").toUpperCase();
          if (cmd === "GET") {
            requestedKeys.push(String(cmdArr[1] ?? ""));
            return { result: remoteKillValue };
          }
          return { result: null };
        };

        if (url.endsWith("/pipeline") && Array.isArray(parsed)) {
          return new Response(
            JSON.stringify(parsed.map((cmd) => handleCmd(cmd as unknown[]))),
            { status: 200, headers: { "Content-Type": "application/json" } }
          );
        }

        return new Response(
          JSON.stringify(handleCmd(Array.isArray(parsed) ? parsed : [])),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }) as typeof fetch;

      const enabledStatus = await getAiBudgetStatus();
      assert.deepEqual(enabledStatus, {
        state: "full",
        killSwitch: false,
        envKillSwitch: false,
        redisAvailable: true,
        runtimeKillSwitch: "inactive",
      });
      assert.deepEqual(requestedKeys, ["mtk:ai:disabled"]);
      assert.equal(getRedisHealthReport().status, "healthy");
      assert.equal(getRateLimitStatus().distributedEnabled, true);

      // 3a. Disabled via runtime Redis kill switch ("1" and boolean true)
      remoteKillValue = "1";
      const redisDisabledStr = await getAiBudgetStatus();
      assert.deepEqual(redisDisabledStr, {
        state: "disabled",
        killSwitch: true,
        envKillSwitch: false,
        redisAvailable: true,
        runtimeKillSwitch: "active",
      });

      remoteKillValue = true;
      const redisDisabledBool = await getAiBudgetStatus();
      assert.equal(redisDisabledBool.state, "disabled");
      assert.equal(redisDisabledBool.killSwitch, true);
      assert.equal(redisDisabledBool.envKillSwitch, false);
      assert.equal(redisDisabledBool.runtimeKillSwitch, "active");

      // 3b. Disabled via MARKTICKR_AI_DISABLED env override while Redis runtime kill switch is inactive
      remoteKillValue = null;
      setTestEnv({ MARKTICKR_AI_DISABLED: "true" });
      const envDisabledStatus = await getAiBudgetStatus();
      assert.deepEqual(envDisabledStatus, {
        state: "disabled",
        killSwitch: true,
        envKillSwitch: true,
        redisAvailable: true,
        runtimeKillSwitch: "inactive",
      });

      // 4a. Unknown on Redis network error -> fail closed and distinguishable from unavailable
      setTestEnv({ MARKTICKR_AI_DISABLED: undefined });
      shouldThrowRedis = true;
      const unknownErrorStatus = await getAiBudgetStatus();
      assert.deepEqual(unknownErrorStatus, {
        state: "unknown",
        killSwitch: true,
        envKillSwitch: false,
        redisAvailable: false,
        runtimeKillSwitch: "unknown",
      });
      assert.notEqual(unknownErrorStatus.runtimeKillSwitch, unavailableStatus.runtimeKillSwitch);

      // 4b. Unknown on Redis query timeout -> fail closed
      shouldThrowRedis = false;
      shouldTimeoutRedis = true;
      const unknownTimeoutStatus = await getAiBudgetStatus();
      assert.deepEqual(unknownTimeoutStatus, {
        state: "unknown",
        killSwitch: true,
        envKillSwitch: false,
        redisAvailable: false,
        runtimeKillSwitch: "unknown",
      });

      // Verify zero secret or internal-key leakage across all telemetry helpers
      const serialized = JSON.stringify({
        aiBudget: unknownTimeoutStatus,
        redis: getRedisHealthReport(),
        rateLimit: getRateLimitStatus(),
      });
      assert.equal(serialized.includes(secretUrl), false);
      assert.equal(serialized.includes(secretToken), false);
      assert.equal(serialized.includes("mtk:ai:disabled"), false);
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});
