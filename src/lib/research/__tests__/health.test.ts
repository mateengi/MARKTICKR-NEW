import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { GET as researchHealthGet } from "../../../app/api/research/health/route";
import { resetRateLimitStateForTests } from "../../security/rateLimit";
import { resetRedisClientForTests } from "../../security/redis";
import { resetIpHashStateForTests } from "../../security/requestIp";
import { resetResearchDbForTests } from "../db/client";
import { handleResearchHealthGet } from "../db/healthHandler";

const ADMIN_TOKEN = "owner-admin-secret-token-32-chars-minimum!";
const IP_SALT = "prod-ip-hash-salt-32-chars-minimum-ok!";
const ENV_BACKUP: Record<string, string | undefined> = {};

function setEnv(overrides: Record<string, string | undefined>) {
  for (const [k, v] of Object.entries(overrides)) {
    if (!(k in ENV_BACKUP)) ENV_BACKUP[k] = process.env[k];
    if (v === undefined) {
      Reflect.deleteProperty(process.env, k);
    } else {
      Object.assign(process.env, { [k]: v });
    }
  }
}

function restoreEnv() {
  for (const [k, v] of Object.entries(ENV_BACKUP)) {
    if (v === undefined) {
      Reflect.deleteProperty(process.env, k);
    } else {
      Object.assign(process.env, { [k]: v });
    }
    delete ENV_BACKUP[k];
  }
}

afterEach(() => {
  restoreEnv();
  resetRateLimitStateForTests();
  resetRedisClientForTests();
  resetIpHashStateForTests();
  resetResearchDbForTests();
});

describe("Phase 1.1 — GET /api/research/health", () => {
  it("returns HTTP 401 for unauthenticated requests, 403 for invalid/CRON tokens, and 503 when admin config is missing", async () => {
    setEnv({
      NODE_ENV: "production",
      MARKTICKR_ADMIN_TOKEN: undefined,
      MARKTICKR_IP_HASH_SALT: IP_SALT,
      CRON_SECRET: "cron-secret-distinct-32-chars-minimum!",
    });

    const missingCfg = await researchHealthGet(
      new Request("https://marktickr.app/api/research/health", {
        headers: { "x-vercel-forwarded-for": "203.0.113.10" },
      })
    );
    assert.equal(missingCfg.status, 503);

    setEnv({ MARKTICKR_ADMIN_TOKEN: ADMIN_TOKEN });

    const unauth = await researchHealthGet(
      new Request("https://marktickr.app/api/research/health", {
        headers: { "x-vercel-forwarded-for": "203.0.113.10" },
      })
    );
    assert.equal(unauth.status, 401);

    const cronAttempt = await researchHealthGet(
      new Request("https://marktickr.app/api/research/health", {
        headers: {
          "x-vercel-forwarded-for": "203.0.113.10",
          Authorization: "Bearer cron-secret-distinct-32-chars-minimum!",
        },
      })
    );
    assert.equal(cronAttempt.status, 403);
  });

  it("handles missing or invalid DATABASE_URL cleanly with HTTP 503 and zero credential exposure", async () => {
    setEnv({
      NODE_ENV: "production",
      MARKTICKR_ADMIN_TOKEN: ADMIN_TOKEN,
      MARKTICKR_IP_HASH_SALT: IP_SALT,
      UPSTASH_REDIS_REST_URL: undefined,
      UPSTASH_REDIS_REST_TOKEN: undefined,
      DATABASE_URL: undefined,
    });

    const missingRes = await researchHealthGet(
      new Request("https://marktickr.app/api/research/health", {
        headers: {
          "x-vercel-forwarded-for": "203.0.113.20",
          Authorization: `Bearer ${ADMIN_TOKEN}`,
        },
      })
    );
    assert.equal(missingRes.status, 503);
    assert.equal(missingRes.headers.get("Cache-Control"), "no-store");
    const missingBody = (await missingRes.json()) as Record<string, unknown>;
    assert.equal(missingBody.ok, false);
    assert.equal(missingBody.configured, false);
    assert.equal(missingBody.status, "unconfigured");
    assert.equal(JSON.stringify(missingBody).includes(ADMIN_TOKEN), false);

    setEnv({ DATABASE_URL: "http://secretuser:secretpass@bad-host.invalid/db" });
    const invalidRes = await researchHealthGet(
      new Request("https://marktickr.app/api/research/health", {
        headers: {
          "x-vercel-forwarded-for": "203.0.113.20",
          Authorization: `Bearer ${ADMIN_TOKEN}`,
        },
      })
    );
    assert.equal(invalidRes.status, 503);
    const invalidText = await invalidRes.text();
    assert.equal(invalidText.includes("secretpass"), false);
    assert.equal(invalidText.includes("bad-host"), false);
    const invalidBody = JSON.parse(invalidText) as Record<string, unknown>;
    assert.equal(invalidBody.status, "invalid_config");
  });

  it("returns sanitized HTTP 200 connected payload when runNeonHealthCheck succeeds", async () => {
    setEnv({
      NODE_ENV: "production",
      MARKTICKR_ADMIN_TOKEN: ADMIN_TOKEN,
      MARKTICKR_IP_HASH_SALT: IP_SALT,
      UPSTASH_REDIS_REST_URL: undefined,
      UPSTASH_REDIS_REST_TOKEN: undefined,
      DATABASE_URL: "postgresql://neondb_owner:hidden@ep-test.aws.neon.tech/neondb?sslmode=require",
    });

    const res = await handleResearchHealthGet(
      new Request("https://marktickr.app/api/research/health", {
        headers: {
          "x-vercel-forwarded-for": "203.0.113.30",
          "x-marktickr-admin": ADMIN_TOKEN,
        },
      }),
      {
        checkHealth: async () => ({ ok: true, latencyMs: 42 }),
      }
    );

    assert.equal(res.status, 200);
    assert.equal(res.headers.get("Cache-Control"), "no-store");
    assert.ok(res.headers.get("X-RateLimit-Limit"));
    const bodyText = await res.text();
    assert.equal(bodyText.includes("ep-test.aws.neon.tech"), false);
    assert.equal(bodyText.includes("hidden"), false);
    assert.equal(bodyText.includes(ADMIN_TOKEN), false);

    const json = JSON.parse(bodyText) as {
      ok: boolean;
      configured: boolean;
      status: string;
      latencyMs: number;
      checkedAt: string;
    };
    assert.equal(json.ok, true);
    assert.equal(json.configured, true);
    assert.equal(json.status, "connected");
    assert.equal(json.latencyMs, 42);
    assert.ok(Date.parse(json.checkedAt) > 0);
  });

  it("handles database query failure with HTTP 503 and strips SQL/connection details from client response", async () => {
    setEnv({
      NODE_ENV: "production",
      MARKTICKR_ADMIN_TOKEN: ADMIN_TOKEN,
      MARKTICKR_IP_HASH_SALT: IP_SALT,
      UPSTASH_REDIS_REST_URL: undefined,
      UPSTASH_REDIS_REST_TOKEN: undefined,
      DATABASE_URL: "postgresql://neondb_owner:secretpw@ep-prod.aws.neon.tech/neondb?sslmode=require",
    });

    const res = await handleResearchHealthGet(
      new Request("https://marktickr.app/api/research/health", {
        headers: {
          "x-vercel-forwarded-for": "203.0.113.40",
          Authorization: `Bearer ${ADMIN_TOKEN}`,
        },
      }),
      {
        checkHealth: async () => ({
          ok: false,
          latencyMs: 185,
          error:
            "password authentication failed for postgresql://neondb_owner:secretpw@ep-prod.aws.neon.tech/neondb SELECT * FROM research_snapshots",
        }),
      }
    );

    assert.equal(res.status, 503);
    const bodyText = await res.text();
    assert.equal(bodyText.includes("secretpw"), false);
    assert.equal(bodyText.includes("ep-prod.aws.neon.tech"), false);
    assert.equal(bodyText.includes("password authentication"), false);
    assert.equal(bodyText.includes("research_snapshots"), false);

    const json = JSON.parse(bodyText) as {
      ok: boolean;
      configured: boolean;
      status: string;
      latencyMs: number;
    };
    assert.equal(json.ok, false);
    assert.equal(json.configured, true);
    assert.equal(json.status, "unavailable");
    assert.equal(json.latencyMs, 185);
  });

  it("enforces rate limiting and fails closed on missing production IP salt", async () => {
    setEnv({
      NODE_ENV: "production",
      MARKTICKR_ADMIN_TOKEN: ADMIN_TOKEN,
      MARKTICKR_IP_HASH_SALT: undefined,
      DATABASE_URL: "postgresql://u:p@ep-test.neon.tech/db?sslmode=require",
    });

    const badSaltRes = await handleResearchHealthGet(
      new Request("https://marktickr.app/api/research/health", {
        headers: {
          "x-vercel-forwarded-for": "203.0.113.50",
          Authorization: `Bearer ${ADMIN_TOKEN}`,
        },
      }),
      { checkHealth: async () => ({ ok: true, latencyMs: 10 }) }
    );
    assert.equal(badSaltRes.status, 503);

    setEnv({
      MARKTICKR_IP_HASH_SALT: IP_SALT,
      UPSTASH_REDIS_REST_URL: undefined,
      UPSTASH_REDIS_REST_TOKEN: undefined,
    });

    let got429 = false;
    for (let i = 0; i < 22; i++) {
      const res = await handleResearchHealthGet(
        new Request("https://marktickr.app/api/research/health", {
          headers: {
            "x-vercel-forwarded-for": "203.0.113.60",
            Authorization: `Bearer ${ADMIN_TOKEN}`,
          },
        }),
        { checkHealth: async () => ({ ok: true, latencyMs: 5 }) }
      );
      if (res.status === 429) {
        got429 = true;
        assert.ok(res.headers.get("Retry-After"));
        break;
      }
    }
    assert.equal(got429, true);
  });

  it("attaches sanitized infrastructure telemetry via route GET only after auth and rate limit pass", async () => {
    const origFetch = globalThis.fetch;
    const secretRedisUrl = "https://telemetry-secret.upstash.io";
    const secretRedisToken = "upstash-secret-token-never-expose";

    try {
      // Pre-auth 503 (missing admin token) must NOT trigger Redis or leak telemetry
      let redisQueries = 0;
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        redisQueries += 1;
        const url =
          typeof input === "string"
            ? input
            : input instanceof URL
              ? input.toString()
              : input.url;
        const parsed = JSON.parse(String(init?.body ?? "[]")) as unknown;
        const handleCmd = (cmdArr: unknown[]) => {
          const cmd = String(cmdArr[0] ?? "").toUpperCase();
          if (cmd === "GET") return { result: "1" };
          if (cmd === "EVALSHA") return { error: "NOSCRIPT" };
          if (cmd === "EVAL") return { result: [59, 60] };
          return { result: null };
        };
        if (url.endsWith("/pipeline") && Array.isArray(parsed)) {
          return new Response(
            JSON.stringify(parsed.map((c) => handleCmd(c as unknown[]))),
            { status: 200, headers: { "Content-Type": "application/json" } }
          );
        }
        return new Response(
          JSON.stringify(handleCmd(Array.isArray(parsed) ? parsed : [])),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }) as typeof fetch;

      setEnv({
        NODE_ENV: "production",
        MARKTICKR_ADMIN_TOKEN: undefined,
        MARKTICKR_IP_HASH_SALT: IP_SALT,
        UPSTASH_REDIS_REST_URL: secretRedisUrl,
        UPSTASH_REDIS_REST_TOKEN: secretRedisToken,
        DATABASE_URL: undefined,
      });

      const unconfiguredAdminRes = await researchHealthGet(
        new Request("https://marktickr.app/api/research/health", {
          headers: { "x-vercel-forwarded-for": "203.0.113.70" },
        })
      );
      assert.equal(unconfiguredAdminRes.status, 503);
      assert.equal(unconfiguredAdminRes.headers.get("Cache-Control"), "no-store");
      const preAuthText = await unconfiguredAdminRes.text();
      assert.equal(preAuthText.includes("infrastructure"), false);
      assert.equal(redisQueries, 0);

      // Authenticated DB-unconfigured 503 passes auth & rate limit -> includes infrastructure
      // and accurately reports runtime Redis kill switch from mtk:ai:disabled
      setEnv({
        MARKTICKR_ADMIN_TOKEN: ADMIN_TOKEN,
      });

      const authedRes = await researchHealthGet(
        new Request("https://marktickr.app/api/research/health", {
          headers: {
            "x-vercel-forwarded-for": "203.0.113.71",
            Authorization: `Bearer ${ADMIN_TOKEN}`,
          },
        })
      );
      assert.equal(authedRes.status, 503);
      assert.equal(authedRes.headers.get("Cache-Control"), "no-store");
      assert.ok(authedRes.headers.get("X-RateLimit-Limit"));
      assert.ok(redisQueries >= 1);

      const authedText = await authedRes.text();
      assert.equal(authedText.includes(secretRedisUrl), false);
      assert.equal(authedText.includes(secretRedisToken), false);
      assert.equal(authedText.includes(ADMIN_TOKEN), false);
      assert.equal(authedText.includes("mtk:ai:disabled"), false);

      const authedJson = JSON.parse(authedText) as {
        ok: boolean;
        configured: boolean;
        status: string;
        infrastructure: {
          redis: { status: string };
          aiBudget: {
            state: string;
            killSwitch: boolean;
            envKillSwitch: boolean;
            runtimeKillSwitch: string;
          };
          rateLimit: { distributedEnabled: boolean };
        };
      };
      assert.equal(authedJson.ok, false);
      assert.equal(authedJson.configured, false);
      assert.equal(authedJson.status, "unconfigured");
      assert.equal(authedJson.infrastructure.redis.status, "healthy");
      assert.equal(authedJson.infrastructure.aiBudget.state, "disabled");
      assert.equal(authedJson.infrastructure.aiBudget.killSwitch, true);
      assert.equal(authedJson.infrastructure.aiBudget.envKillSwitch, false);
      assert.equal(authedJson.infrastructure.aiBudget.runtimeKillSwitch, "active");
      assert.equal(authedJson.infrastructure.rateLimit.distributedEnabled, true);
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});
