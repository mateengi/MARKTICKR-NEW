import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import path from "node:path";
import { after, describe, it } from "node:test";
import {
  getAiBudgetKeys,
  isRemoteKillSwitchActive,
  issueVerifiedCacheProof,
  reconcileAiBudget,
  reserveAiBudget,
  resetAiBudgetForTests,
  setRuntimeAiKillSwitch,
} from "../aiBudget";
import {
  checkEndpointRateLimits,
  checkRateLimit,
  resetRateLimitStateForTests,
  type RateLimitRule,
} from "../rateLimit";
import {
  getRedisConfigStatus,
  getUpstashRedis,
  resetRedisClientForTests,
} from "../redis";
import {
  hashClientIp,
  isIpHashSaltValid,
  resetIpHashStateForTests,
} from "../requestIp";

const RUN_ID = crypto.randomBytes(6).toString("hex");
const TEST_NS = `mtk:it:${RUN_ID}`;
const RL_PREFIX = `${TEST_NS}:rl`;
const CREATED_KEY_PREFIXES = [`${TEST_NS}:`];

function getUtcDateKey(): string {
  return new Date().toISOString().slice(0, 10);
}

function assertLiveEnvConfigured(): {
  urlPresent: boolean;
  tokenPresent: boolean;
  saltValid: boolean;
} {
  const status = getRedisConfigStatus();
  const hasUrl = Boolean(process.env.UPSTASH_REDIS_REST_URL?.trim());
  const hasToken = Boolean(process.env.UPSTASH_REDIS_REST_TOKEN?.trim());

  assert.ok(
    hasUrl && hasToken,
    "Missing live Upstash credentials: set UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN in environment variables."
  );
  assert.equal(
    status.valid,
    true,
    `Invalid Upstash Redis configuration: ${status.reason ?? "unknown"}`
  );

  return {
    urlPresent: hasUrl,
    tokenPresent: hasToken,
    saltValid: isIpHashSaltValid(),
  };
}

async function cleanupNamespaceKeys(): Promise<number> {
  const redis = getUpstashRedis();
  if (!redis) return 0;

  let deleted = 0;
  for (const prefix of CREATED_KEY_PREFIXES) {
    if (!prefix.startsWith("mtk:it:") || prefix.length < 12) {
      throw new Error("Refusing cleanup outside isolated mtk:it:<runId>: namespace.");
    }

    let cursor = "0";
    do {
      const result = await redis.scan(cursor, {
        match: `${prefix}*`,
        count: 100,
      });
      cursor = String(result[0] ?? "0");
      const rawKeys = Array.isArray(result[1]) ? result[1] : [];
      const safeKeys = rawKeys.filter(
        (k): k is string => typeof k === "string" && k.startsWith(prefix)
      );
      if (safeKeys.length > 0) {
        await redis.del(...safeKeys);
        deleted += safeKeys.length;
      }
    } while (cursor !== "0");
  }
  return deleted;
}

describe("Phase 1.3 Live Integration — Upstash Redis, Lua Scripts, RateLimit & Cross-Process", () => {
  after(async () => {
    resetRedisClientForTests();
    resetRateLimitStateForTests();
    resetAiBudgetForTests();
    resetIpHashStateForTests();
    await cleanupNamespaceKeys();
  });

  it("verifies live Upstash REST connectivity (PING) using environment credentials only", async () => {
    assertLiveEnvConfigured();
    const redis = getUpstashRedis();
    assert.ok(redis !== null, "Upstash Redis client should initialize");
    const pong = await redis.ping();
    assert.equal(pong, "PONG");
  });

  it("executes real RESERVE_BUDGET_LUA & RECONCILE_BUDGET_LUA atomically against Redis (concurrent + idempotent)", async () => {
    assertLiveEnvConfigured();
    const redis = getUpstashRedis();
    assert.ok(redis);

    const origReqs = process.env.MARKTICKR_AI_DAILY_MAX_REQUESTS;
    const origToks = process.env.MARKTICKR_AI_DAILY_MAX_TOKENS;
    const origUsd = process.env.MARKTICKR_AI_DAILY_MAX_USD;
    const ns = `${TEST_NS}:atomic`;
    const dateKey = getUtcDateKey();
    const keys = getAiBudgetKeys(dateKey, ns);

    try {
      process.env.MARKTICKR_AI_DAILY_MAX_REQUESTS = "3";
      process.env.MARKTICKR_AI_DAILY_MAX_TOKENS = "50000";
      process.env.MARKTICKR_AI_DAILY_MAX_USD = "5.00";

      const attempts = await Promise.all(
        Array.from({ length: 8 }, () =>
          reserveAiBudget({
            keyPrefix: ns,
            estimatedInputTokens: 400,
            estimatedOutputTokens: 400,
          })
        )
      );

      const allowed = attempts.filter((r) => r.allowed);
      const denied = attempts.filter((r) => !r.allowed);
      assert.equal(allowed.length, 3);
      assert.equal(denied.length, 5);
      assert.ok(
        denied.every((r) => r.reason === "daily_request_budget_exceeded")
      );

      const storedReqs = Number(await redis.get(keys.reqKey));
      const storedTokens = Number(await redis.get(keys.tokKey));
      assert.equal(storedReqs, 3);
      assert.equal(storedTokens, 2400);

      // Reconcile lower actual usage + verify idempotency
      assert.equal(
        await reconcileAiBudget(allowed[0].reservation, {
          outcome: "completed",
          actualInputTokens: 150,
          actualOutputTokens: 150,
        }),
        true
      );
      assert.equal(
        await reconcileAiBudget(allowed[0].reservation, {
          outcome: "failed",
        }),
        false
      );
      assert.equal(Number(await redis.get(keys.tokKey)), 1900);

      // Cancel 2nd reservation with 0 usage -> frees 1 request slot & 800 tokens
      assert.equal(
        await reconcileAiBudget(allowed[1].reservation, { outcome: "cancelled" }),
        true
      );
      assert.equal(Number(await redis.get(keys.reqKey)), 2);
      assert.equal(Number(await redis.get(keys.tokKey)), 1100);
    } finally {
      if (origReqs === undefined) delete process.env.MARKTICKR_AI_DAILY_MAX_REQUESTS;
      else process.env.MARKTICKR_AI_DAILY_MAX_REQUESTS = origReqs;
      if (origToks === undefined) delete process.env.MARKTICKR_AI_DAILY_MAX_TOKENS;
      else process.env.MARKTICKR_AI_DAILY_MAX_TOKENS = origToks;
      if (origUsd === undefined) delete process.env.MARKTICKR_AI_DAILY_MAX_USD;
      else process.env.MARKTICKR_AI_DAILY_MAX_USD = origUsd;
    }
  });

  it("enforces daily token/USD ceilings and overflow-debt accounting in live Redis", async () => {
    assertLiveEnvConfigured();
    const redis = getUpstashRedis();
    assert.ok(redis);

    const origReqs = process.env.MARKTICKR_AI_DAILY_MAX_REQUESTS;
    const origToks = process.env.MARKTICKR_AI_DAILY_MAX_TOKENS;
    const origUsd = process.env.MARKTICKR_AI_DAILY_MAX_USD;
    const ns = `${TEST_NS}:ceiling`;
    const keys = getAiBudgetKeys(getUtcDateKey(), ns);

    try {
      process.env.MARKTICKR_AI_DAILY_MAX_REQUESTS = "10";
      process.env.MARKTICKR_AI_DAILY_MAX_TOKENS = "1500";
      process.env.MARKTICKR_AI_DAILY_MAX_USD = "0.02"; // 20,000 microUSD

      const r1 = await reserveAiBudget({
        keyPrefix: ns,
        estimatedInputTokens: 400,
        estimatedOutputTokens: 400,
      });
      const r2 = await reserveAiBudget({
        keyPrefix: ns,
        estimatedInputTokens: 350,
        estimatedOutputTokens: 350,
      });
      assert.equal(r1.allowed, true);
      assert.equal(r2.allowed, true);

      // Actual usage exceeds reservation + pushes past 1500 token ceiling -> caps at 1500, records overflow debt
      assert.equal(
        await reconcileAiBudget(r1.reservation, {
          outcome: "completed",
          actualInputTokens: 800,
          actualOutputTokens: 500,
        }),
        true
      );
      assert.equal(Number(await redis.get(keys.tokKey)), 1500);
      assert.equal(Number(await redis.get(keys.overTokKey)), 500);

      // Next request blocked by token ceiling
      const blocked = await reserveAiBudget({
        keyPrefix: ns,
        estimatedInputTokens: 0,
        estimatedOutputTokens: 0,
      });
      assert.equal(blocked.allowed, false);
      assert.equal(blocked.reason, "daily_token_budget_exceeded");

      // Cancelling concurrent r2 (-700) pays down 500 overflow first, leaving 1300 active tokens
      assert.equal(
        await reconcileAiBudget(r2.reservation, { outcome: "cancelled" }),
        true
      );
      assert.equal(Number(await redis.get(keys.tokKey)), 1300);
      assert.equal(Number(await redis.get(keys.overTokKey)), 0);

      // Verify USD ceiling + overflow-debt accounting in isolated USD namespace
      const usdNs = `${ns}:usd`;
      const usdKeys = getAiBudgetKeys(getUtcDateKey(), usdNs);
      process.env.MARKTICKR_AI_DAILY_MAX_TOKENS = "1000000";
      process.env.MARKTICKR_AI_DAILY_MAX_USD = "0.002"; // 2,000 microUSD hard ceiling
      const usdRes = await reserveAiBudget({
        keyPrefix: usdNs,
        estimatedInputTokens: 1000,
        estimatedOutputTokens: 1000, // 750 microUSD
      });
      assert.equal(usdRes.allowed, true);
      assert.equal(
        await reconcileAiBudget(usdRes.reservation, {
          outcome: "completed",
          actualInputTokens: 5000,
          actualOutputTokens: 5000, // 3,750 microUSD
        }),
        true
      );
      assert.equal(Number(await redis.get(usdKeys.usdKey)), 2000);
      assert.equal(Number(await redis.get(usdKeys.overUsdKey)), 1750);

      const blockedUsd = await reserveAiBudget({
        keyPrefix: usdNs,
        estimatedInputTokens: 100,
        estimatedOutputTokens: 100,
      });
      assert.equal(blockedUsd.allowed, false);
      assert.equal(blockedUsd.reason, "daily_cost_budget_exceeded");
    } finally {
      if (origReqs === undefined) delete process.env.MARKTICKR_AI_DAILY_MAX_REQUESTS;
      else process.env.MARKTICKR_AI_DAILY_MAX_REQUESTS = origReqs;
      if (origToks === undefined) delete process.env.MARKTICKR_AI_DAILY_MAX_TOKENS;
      else process.env.MARKTICKR_AI_DAILY_MAX_TOKENS = origToks;
      if (origUsd === undefined) delete process.env.MARKTICKR_AI_DAILY_MAX_USD;
      else process.env.MARKTICKR_AI_DAILY_MAX_USD = origUsd;
    }
  });

  it("enforces distributed sliding-window rate limiting and isolated kill switch in live Redis", async () => {
    assertLiveEnvConfigured();
    const ns = `${TEST_NS}:rlks`;

    // Kill switch activation & deactivation in isolated namespace
    assert.equal(await isRemoteKillSwitchActive(ns), false);
    assert.equal(await setRuntimeAiKillSwitch(true, ns), true);
    assert.equal(await isRemoteKillSwitchActive(ns), true);

    const blockedUncached = await reserveAiBudget({ keyPrefix: ns });
    assert.equal(blockedUncached.allowed, false);
    assert.equal(blockedUncached.reason, "kill_switch_active");

    const proof = issueVerifiedCacheProof("it:analyst:AAPL", Date.now() + 60_000);
    const allowedCached = await reserveAiBudget({
      keyPrefix: ns,
      cacheProof: proof,
      expectedCacheKey: "it:analyst:AAPL",
    });
    assert.equal(allowedCached.allowed, true);
    assert.equal(allowedCached.cachedAllowed, true);

    assert.equal(await setRuntimeAiKillSwitch(false, ns), true);
    assert.equal(await isRemoteKillSwitchActive(ns), false);

    // Distributed rate limiting across sliding window
    const rule: RateLimitRule = {
      id: `it-dist-${RUN_ID}`,
      limit: 2,
      window: "1 m",
      kind: "market_data",
    };

    const hit1 = await checkEndpointRateLimits([rule], `client-${RUN_ID}`, {
      keyPrefix: RL_PREFIX,
    });
    const hit2 = await checkEndpointRateLimits([rule], `client-${RUN_ID}`, {
      keyPrefix: RL_PREFIX,
    });
    const hit3 = await checkEndpointRateLimits([rule], `client-${RUN_ID}`, {
      keyPrefix: RL_PREFIX,
    });

    assert.equal(hit1.allowed, true);
    assert.equal(hit1.degraded, false);
    assert.equal(hit2.allowed, true);
    assert.equal(hit2.degraded, false);
    assert.equal(hit3.allowed, false);
    assert.equal(hit3.status, 429);
    assert.equal(hit3.degraded, false);
  });

  it("shares Redis budget state and deterministic production IP hashing across separate OS processes", async () => {
    assertLiveEnvConfigured();
    const origSalt = process.env.MARKTICKR_IP_HASH_SALT;
    const origVercel = process.env.VERCEL;
    const origNodeEnv = process.env.NODE_ENV;

    const salt =
      origSalt && origSalt.trim().length >= 32
        ? origSalt.trim()
        : "live-integration-test-salt-with-32-chars-minimum!";
    const ns = `${TEST_NS}:xproc`;
    const compiledHelperDir = path.resolve(__dirname, "..");

    try {
      // 1. Cross-process Redis state sharing (in test mode so isolated mtk:it:* namespace applies)
      Object.assign(process.env, { NODE_ENV: "test" });
      delete process.env.VERCEL;

      const p1Res = await reserveAiBudget({
        keyPrefix: ns,
        estimatedInputTokens: 300,
        estimatedOutputTokens: 300,
      });
      assert.equal(p1Res.allowed, true);

      const budgetChildScript = [
        `const { reserveAiBudget } = require(${JSON.stringify(path.join(compiledHelperDir, "aiBudget.js"))});`,
        `(async () => {`,
        `  const r = await reserveAiBudget({ keyPrefix: ${JSON.stringify(ns)}, estimatedInputTokens: 300, estimatedOutputTokens: 300 });`,
        `  console.log(JSON.stringify({ allowed: r.allowed, reqs: r.usage.requests, tokens: r.usage.tokens }));`,
        `})();`,
      ].join(" ");

      const budgetChild = spawnSync(process.execPath, ["-e", budgetChildScript], {
        env: {
          ...process.env,
          NODE_ENV: "test",
        },
        encoding: "utf8",
      });
      assert.equal(budgetChild.status, 0, budgetChild.stderr || "Budget child failed");

      const budgetParsed = JSON.parse(budgetChild.stdout.trim()) as {
        allowed: boolean;
        reqs: number;
        tokens: number;
      };
      assert.equal(budgetParsed.allowed, true);
      assert.equal(budgetParsed.reqs, 2);
      assert.equal(budgetParsed.tokens, 1200);

      // 2. Cross-process deterministic IP hashing in production mode without exposing salt
      process.env.MARKTICKR_IP_HASH_SALT = salt;
      process.env.VERCEL = "1";
      Object.assign(process.env, { NODE_ENV: "production" });

      const p1Hash = hashClientIp("203.0.113.50");
      const hashChildScript = [
        `const { hashClientIp } = require(${JSON.stringify(path.join(compiledHelperDir, "requestIp.js"))});`,
        `console.log(JSON.stringify({ ipHash: hashClientIp("203.0.113.50") }));`,
      ].join(" ");

      const hashChild = spawnSync(process.execPath, ["-e", hashChildScript], {
        env: {
          ...process.env,
          MARKTICKR_IP_HASH_SALT: salt,
          VERCEL: "1",
          NODE_ENV: "production",
        },
        encoding: "utf8",
      });
      assert.equal(hashChild.status, 0, hashChild.stderr || "Hash child failed");
      assert.equal(hashChild.stdout.includes(salt), false);

      const hashParsed = JSON.parse(hashChild.stdout.trim()) as {
        ipHash: string;
      };
      assert.equal(hashParsed.ipHash, p1Hash);
    } finally {
      if (origSalt === undefined) delete process.env.MARKTICKR_IP_HASH_SALT;
      else process.env.MARKTICKR_IP_HASH_SALT = origSalt;
      if (origVercel === undefined) delete process.env.VERCEL;
      else process.env.VERCEL = origVercel;
      if (origNodeEnv === undefined) Reflect.deleteProperty(process.env, "NODE_ENV");
      else Object.assign(process.env, { NODE_ENV: origNodeEnv });
    }
  });

  it("handles Redis timeouts and unavailable service safely without failing open for AI", async () => {
    const origUrl = process.env.UPSTASH_REDIS_REST_URL;
    const origToken = process.env.UPSTASH_REDIS_REST_TOKEN;
    const origWarn = console.warn;
    console.warn = () => {};

    try {
      // Point Redis at an unreachable port on localhost (non-prod allows http://127.0.0.1 for timeout testing)
      process.env.UPSTASH_REDIS_REST_URL = "http://127.0.0.1:1";
      process.env.UPSTASH_REDIS_REST_TOKEN = "unreachable-test-token";
      resetRedisClientForTests();
      resetRateLimitStateForTests();

      const budgetUnavailable = await reserveAiBudget({
        keyPrefix: `${TEST_NS}:unavail`,
      });
      assert.equal(budgetUnavailable.allowed, false);
      assert.equal(budgetUnavailable.degraded, true);
      assert.equal(
        budgetUnavailable.reason,
        "redis_unavailable_uncached_restricted"
      );

      const aiRule: RateLimitRule = {
        id: `it-unavail-${RUN_ID}`,
        limit: 5,
        window: "1 m",
        kind: "ai_generation",
      };
      const rlUnavailable = await checkRateLimit(aiRule, "ip-unavail", {
        keyPrefix: RL_PREFIX,
      });
      assert.equal(rlUnavailable.allowed, false);
      assert.equal(rlUnavailable.degraded, true);
      assert.equal(rlUnavailable.status, 503);
      assert.equal(rlUnavailable.reason, "degraded_ai_restricted");
    } finally {
      console.warn = origWarn;
      if (origUrl === undefined) delete process.env.UPSTASH_REDIS_REST_URL;
      else process.env.UPSTASH_REDIS_REST_URL = origUrl;
      if (origToken === undefined) delete process.env.UPSTASH_REDIS_REST_TOKEN;
      else process.env.UPSTASH_REDIS_REST_TOKEN = origToken;
      resetRedisClientForTests();
      resetRateLimitStateForTests();
    }
  });
});
