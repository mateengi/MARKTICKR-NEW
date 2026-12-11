import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { issueVerifiedCacheProof } from "../aiBudget";
import { resetRateLimitStateForTests, type RateLimitRule } from "../rateLimit";
import { resetRedisClientForTests } from "../redis";
import { resetIpHashStateForTests } from "../requestIp";
import {
  applyRateLimitHeaders,
  buildSanitizedErrorResponse,
  checkAdminAuth,
  extractTrustedClientIp,
  guardEndpointRateLimit,
  redactSensitiveText,
  requireAdminAuth,
  sanitizePublicErrorMessage,
} from "../routeGuard";

const ENV_BACKUP: Record<string, string | undefined> = {};

function setTestEnv(overrides: Record<string, string | undefined>) {
  for (const [key, val] of Object.entries(overrides)) {
    if (!(key in ENV_BACKUP)) {
      ENV_BACKUP[key] = process.env[key];
    }
    if (val === undefined) {
      Reflect.deleteProperty(process.env, key);
    } else {
      Object.assign(process.env, { [key]: val });
    }
  }
}

function restoreTestEnv() {
  for (const [key, val] of Object.entries(ENV_BACKUP)) {
    if (val === undefined) {
      Reflect.deleteProperty(process.env, key);
    } else {
      Object.assign(process.env, { [key]: val });
    }
    delete ENV_BACKUP[key];
  }
}

afterEach(() => {
  restoreTestEnv();
  resetRedisClientForTests();
  resetRateLimitStateForTests();
  resetIpHashStateForTests();
});

describe("Phase 2 Step 1 — RouteGuard IP extraction & production salt validation", () => {
  it("extracts valid trusted client IP cleanly when production salt is configured", () => {
    setTestEnv({
      VERCEL: "1",
      NODE_ENV: "production",
      MARKTICKR_IP_HASH_SALT: "route-guard-valid-prod-salt-32-chars!",
    });

    const req = new Request("https://marktickr.test/api/markets", {
      headers: {
        "x-vercel-forwarded-for": "198.51.100.42",
        "x-forwarded-for": "1.2.3.4",
      },
    });

    const res = extractTrustedClientIp(req);
    assert.equal(res.ok, true);
    if (res.ok) {
      assert.equal(res.clientIp.ip, "198.51.100.42");
      assert.equal(res.clientIp.source, "x-vercel-forwarded-for");
      assert.equal(res.clientIp.isTrusted, true);
      assert.equal(res.clientIp.ipHash.length, 24);
    }
  });

  it("returns HTTP 503 SECURITY_CONFIG_INVALID on missing or invalid production salt without exposing secret", async () => {
    const origError = console.error;
    const logs: string[] = [];
    console.error = (...args: unknown[]) => logs.push(args.map(String).join(" "));

    try {
      // Missing salt
      setTestEnv({
        VERCEL: "1",
        NODE_ENV: "production",
        MARKTICKR_IP_HASH_SALT: undefined,
      });

      const missingRes = extractTrustedClientIp(
        new Request("https://marktickr.test/api/analyst", {
          headers: { "x-vercel-forwarded-for": "198.51.100.1" },
        })
      );
      assert.equal(missingRes.ok, false);
      if (!missingRes.ok) {
        assert.equal(missingRes.response.status, 503);
        assert.equal(missingRes.response.headers.get("Retry-After"), "60");
        const body = (await missingRes.response.json()) as { code: string };
        assert.equal(body.code, "SECURITY_CONFIG_INVALID");
      }

      // Weak short salt (< 32 chars)
      resetIpHashStateForTests();
      const shortSecret = "too-short-salt-16ch";
      setTestEnv({
        VERCEL: "1",
        NODE_ENV: "production",
        MARKTICKR_IP_HASH_SALT: shortSecret,
      });

      const weakRes = extractTrustedClientIp(
        new Request("https://marktickr.test/api/analyst", {
          headers: { "x-vercel-forwarded-for": "198.51.100.1" },
        })
      );
      assert.equal(weakRes.ok, false);
      if (!weakRes.ok) {
        assert.equal(weakRes.response.status, 503);
        const rawText = await weakRes.response.text();
        assert.equal(rawText.includes(shortSecret), false);
      }
      assert.equal(
        logs.some((line) => line.includes(shortSecret)),
        false
      );
    } finally {
      console.error = origError;
    }
  });
});

describe("Phase 2 Step 1 — RouteGuard Admin Authorization", () => {
  it("delegates to verifyAdminRequest() and returns 503/401/403 on unauthorized requests", async () => {
    setTestEnv({
      MARKTICKR_ADMIN_TOKEN: undefined,
      CRON_SECRET: "cron-secret-that-must-never-authorize-admin-32!",
    });

    assert.equal(checkAdminAuth(new Request("https://marktickr.test")).authenticated, false);
    const unconfigured = requireAdminAuth(new Request("https://marktickr.test"));
    assert.equal(unconfigured.ok, false);
    if (!unconfigured.ok) {
      assert.equal(unconfigured.response.status, 503);
      const body = (await unconfigured.response.json()) as { code: string };
      assert.equal(body.code, "ADMIN_NOT_CONFIGURED");
    }

    const adminSecret = "owner-admin-secret-token-with-32-chars-min!";
    setTestEnv({ MARKTICKR_ADMIN_TOKEN: adminSecret });

    // Missing header -> 401
    const missingHeader = requireAdminAuth(new Request("https://marktickr.test"));
    assert.equal(missingHeader.ok, false);
    if (!missingHeader.ok) {
      assert.equal(missingHeader.response.status, 401);
    }

    // CRON_SECRET rejected -> 403
    const cronAttempt = requireAdminAuth(
      new Request("https://marktickr.test", {
        headers: {
          Authorization: "Bearer cron-secret-that-must-never-authorize-admin-32!",
        },
      })
    );
    assert.equal(cronAttempt.ok, false);
    if (!cronAttempt.ok) {
      assert.equal(cronAttempt.response.status, 403);
      const body = (await cronAttempt.response.json()) as { code: string };
      assert.equal(body.code, "ADMIN_UNAUTHORIZED");
    }

    // Valid Bearer / x-marktickr-admin -> allowed
    const valid = requireAdminAuth(
      new Request("https://marktickr.test", {
        headers: { "x-marktickr-admin": adminSecret },
      })
    );
    assert.equal(valid.ok, true);
  });
});

describe("Phase 2 Step 1 — RouteGuard Distributed Rate Limits, Headers & Redis Degradation", () => {
  it("attaches X-RateLimit-* headers on allow and returns HTTP 429 + Retry-After on denial", async () => {
    setTestEnv({
      VERCEL: "1",
      NODE_ENV: "production",
      MARKTICKR_IP_HASH_SALT: "route-guard-valid-prod-salt-32-chars!",
    });

    const rule: RateLimitRule = {
      id: "rg:test",
      limit: 5,
      window: "1 m",
      kind: "market_data",
    };
    const req = new Request("https://marktickr.test/api/markets", {
      headers: { "x-vercel-forwarded-for": "203.0.113.10" },
    });

    const allowed = await guardEndpointRateLimit(req, {
      rules: [rule],
      evaluateDistributed: async () => ({
        success: true,
        limit: 5,
        remaining: 4,
        reset: Date.now() + 30_000,
      }),
    });
    assert.equal(allowed.ok, true);
    if (allowed.ok) {
      const response = applyRateLimitHeaders(
        new Response(JSON.stringify({ ok: true }), { status: 200 }),
        allowed.headers
      );
      assert.equal(response.headers.get("X-RateLimit-Limit"), "5");
      assert.equal(response.headers.get("X-RateLimit-Remaining"), "4");
      assert.ok(Number(response.headers.get("X-RateLimit-Reset")) > 0);
    }

    const denied = await guardEndpointRateLimit(req, {
      rules: [rule],
      evaluateDistributed: async () => ({
        success: false,
        limit: 5,
        remaining: 0,
        reset: Date.now() + 25_000,
      }),
    });
    assert.equal(denied.ok, false);
    if (!denied.ok) {
      assert.equal(denied.response.status, 429);
      assert.ok(Number(denied.response.headers.get("Retry-After")) >= 1);
      assert.equal(denied.response.headers.get("X-RateLimit-Remaining"), "0");
    }
  });

  it("fails closed under Redis degradation for uncached AI while allowing matching verified cache proofs", async () => {
    const origWarn = console.warn;
    console.warn = () => {};

    try {
      setTestEnv({
        VERCEL: "1",
        NODE_ENV: "production",
        MARKTICKR_IP_HASH_SALT: "route-guard-valid-prod-salt-32-chars!",
        UPSTASH_REDIS_REST_URL: undefined,
        UPSTASH_REDIS_REST_TOKEN: undefined,
      });

      const aiRule: RateLimitRule = {
        id: "rg:ai",
        limit: 6,
        window: "1 m",
        kind: "ai_generation",
      };
      const req = new Request("https://marktickr.test/api/analyst", {
        headers: { "x-vercel-forwarded-for": "203.0.113.20" },
      });

      // Uncached under Redis outage -> HTTP 503 fail closed
      const uncached = await guardEndpointRateLimit(req, { rules: [aiRule] });
      assert.equal(uncached.ok, false);
      if (!uncached.ok) {
        assert.equal(uncached.response.status, 503);
        const body = (await uncached.response.json()) as { code: string };
        assert.equal(body.code, "RATE_LIMIT_DEGRADED");
      }

      // Matching verified cache proof under outage -> allowed
      const proof = issueVerifiedCacheProof("std::AAPL::price", Date.now() + 30_000);
      const cached = await guardEndpointRateLimit(req, {
        rules: [aiRule],
        cacheProof: proof,
        expectedCacheKey: "std::AAPL::price",
      });
      assert.equal(cached.ok, true);
    } finally {
      console.warn = origWarn;
    }
  });
});

describe("Phase 2 Step 1 — RouteGuard Error Sanitization", () => {
  it("redacts secrets/tokens/URL credentials from logs and never leaks internal error messages to clients", async () => {
    const origError = console.error;
    const logs: string[] = [];
    console.error = (...args: unknown[]) => logs.push(args.map(String).join(" "));

    const fakeRedisToken = "super-secret-upstash-token-99999";
    const fakeAdmin = "super-secret-admin-token-88888888";
    setTestEnv({
      UPSTASH_REDIS_REST_TOKEN: fakeRedisToken,
      MARKTICKR_ADMIN_TOKEN: fakeAdmin,
    });

    try {
      const internalErr = new Error(
        `NOPERM failed calling https://user:pw123@api.vendor.com/v1?apikey=abc123token with Bearer my-jwt-xyz ${fakeRedisToken} ${fakeAdmin}`
      );

      assert.equal(
        sanitizePublicErrorMessage(internalErr, "Unable to load market data."),
        "Unable to load market data."
      );

      const scrubbed = redactSensitiveText(internalErr.message);
      assert.equal(scrubbed.includes(fakeRedisToken), false);
      assert.equal(scrubbed.includes(fakeAdmin), false);
      assert.equal(scrubbed.includes("abc123token"), false);
      assert.equal(scrubbed.includes("my-jwt-xyz"), false);
      assert.equal(scrubbed.includes("pw123"), false);

      const res = buildSanitizedErrorResponse(internalErr, {
        fallbackMessage: "Unable to load market data.",
        status: 502,
        code: "UPSTREAM_FAILED",
        logEvent: "market_upstream_error",
      });

      assert.equal(res.status, 502);
      const body = (await res.json()) as { error: string; code: string };
      assert.equal(body.error, "Unable to load market data.");
      assert.equal(body.code, "UPSTREAM_FAILED");
      assert.equal(logs.length, 1);
      assert.equal(logs[0].includes(fakeRedisToken), false);
      assert.equal(logs[0].includes(fakeAdmin), false);
    } finally {
      console.error = origError;
    }
  });
});
