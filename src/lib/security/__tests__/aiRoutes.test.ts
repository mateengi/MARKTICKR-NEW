import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { POST as analystPost } from "../../../app/api/analyst/route";
import { POST as newsAnalyzePost } from "../../../app/api/news/analyze/route";
import { resetAiBudgetForTests } from "../aiBudget";
import { resetRateLimitStateForTests } from "../rateLimit";
import { resetRedisClientForTests } from "../redis";
import { resetIpHashStateForTests } from "../requestIp";

const ENV_BACKUP: Record<string, string | undefined> = {};
const ORIG_FETCH = globalThis.fetch;
const ORIG_DATE_NOW = Date.now;
const ADMIN_TOKEN = "owner-admin-secret-token-32-chars-minimum!";
const IP_SALT = "prod-ip-hash-salt-32-chars-minimum-ok!";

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

type MockGeminiBehavior =
  | {
      mode: "json";
      text: string;
      usageMetadata?: {
        promptTokenCount?: number;
        candidatesTokenCount?: number;
        thoughtsTokenCount?: number;
        totalTokenCount?: number;
      };
    }
  | {
      mode: "stream";
      chunks: Array<{
        text: string;
        usageMetadata?: {
          promptTokenCount?: number;
          candidatesTokenCount?: number;
          thoughtsTokenCount?: number;
          totalTokenCount?: number;
        };
      }>;
      delayBetweenChunksMs?: number;
    }
  | { mode: "http_error"; status: number }
  | { mode: "timeout_wait" };

function createMockPlatformHarness() {
  const state = {
    redisUnavailable: false,
    killSwitch: "" as string | number | boolean,
    reqs: 0,
    tokens: 0,
    microUsd: 0,
    overReqs: 0,
    overTokens: 0,
    overMicroUsd: 0,
    rateCounters: new Map<string, number>(),
    luaReserveCalls: 0,
    luaReconcileCalls: 0,
    geminiCalls: 0,
    yahooCalls: 0,
    rateLimitForceDeny: false,
    geminiBehavior: {
      mode: "json",
      text: "Default Gemini Analysis",
      usageMetadata: {
        promptTokenCount: 180,
        candidatesTokenCount: 120,
        thoughtsTokenCount: 10,
        totalTokenCount: 310,
      },
    } as MockGeminiBehavior,
  };

  function handleRedisCommand(cmdArr: unknown[]): unknown {
    if (state.redisUnavailable) {
      throw new Error("Simulated Redis network outage");
    }

    const cmd = String(cmdArr[0] || "").toUpperCase();

    if (cmd === "GET") {
      const key = String(cmdArr[1] || "");
      if (key.endsWith(":ai:disabled") || key === "mtk:ai:disabled") {
        return state.killSwitch === "" ? null : state.killSwitch;
      }
      if (key.endsWith(":reqs")) return String(state.reqs);
      if (key.endsWith(":tokens")) return String(state.tokens);
      if (key.endsWith(":microusd")) return String(state.microUsd);
      return null;
    }

    if (cmd === "SET") {
      const key = String(cmdArr[1] || "");
      const val = String(cmdArr[2] || "");
      if (key.endsWith(":ai:disabled")) {
        state.killSwitch = val;
      }
      return "OK";
    }

    if (cmd === "DEL") {
      const key = String(cmdArr[1] || "");
      if (key.endsWith(":ai:disabled")) {
        state.killSwitch = "";
      }
      return 1;
    }

    if (cmd === "EVALSHA") {
      return { error: "NOSCRIPT No matching script. Please use EVAL." };
    }

    if (cmd === "EVAL") {
      const script = String(cmdArr[1] || "");
      const numKeys = Number(cmdArr[2] || 0);
      const keys = cmdArr.slice(3, 3 + numKeys).map(String);
      const args = cmdArr.slice(3 + numKeys);

      // AI budget reserve Lua
      if (script.includes("kill_switch_active")) {
        state.luaReserveCalls += 1;
        const k = String(state.killSwitch ?? "").toLowerCase();
        if (k === "1" || k === "true") {
          return [0, "kill_switch_active", state.reqs, state.tokens, state.microUsd];
        }
        const [maxReqs, maxToks, maxUsd, estToks, estUsd] = args.map((v) =>
          Math.floor(Number(v) || 0)
        );
        if (state.reqs >= maxReqs || state.reqs + 1 > maxReqs) {
          return [0, "daily_request_budget_exceeded", state.reqs, state.tokens, state.microUsd];
        }
        if (state.tokens >= maxToks || state.tokens + estToks > maxToks) {
          return [0, "daily_token_budget_exceeded", state.reqs, state.tokens, state.microUsd];
        }
        if (state.microUsd >= maxUsd || state.microUsd + estUsd > maxUsd) {
          return [0, "daily_cost_budget_exceeded", state.reqs, state.tokens, state.microUsd];
        }
        state.reqs += 1;
        state.tokens += estToks;
        state.microUsd += estUsd;
        return [1, "ok", state.reqs, state.tokens, state.microUsd];
      }

      // AI budget reconcile Lua
      if (script.includes("applyDeltaWithCeiling")) {
        state.luaReconcileCalls += 1;
        const parsed = args.map((v) => Math.floor(Number(v) || 0));
        const [dR, dT, dU, , mR, mT, mU] = parsed;

        const apply = (
          cur: number,
          over: number,
          delta: number,
          maxCap: number
        ): [number, number] => {
          if (delta === 0) return [Math.min(cur, maxCap), over];
          const total = Math.max(0, cur + over + delta);
          return total > maxCap ? [maxCap, total - maxCap] : [total, 0];
        };

        [state.reqs, state.overReqs] = apply(state.reqs, state.overReqs, dR, mR);
        [state.tokens, state.overTokens] = apply(state.tokens, state.overTokens, dT, mT);
        [state.microUsd, state.overMicroUsd] = apply(state.microUsd, state.overMicroUsd, dU, mU);
        return [
          state.reqs,
          state.tokens,
          state.microUsd,
          state.overReqs,
          state.overTokens,
          state.overMicroUsd,
        ];
      }

      // @upstash/ratelimit sliding window Lua script returns [remainingTokens, effectiveLimit]
      const bucketKey = keys[0] || "rl";
      const maxTokens = Number(args[0] || 60);
      const used = (state.rateCounters.get(bucketKey) ?? 0) + 1;
      state.rateCounters.set(bucketKey, used);
      if (state.rateLimitForceDeny) {
        return [-1, maxTokens];
      }
      const remaining = maxTokens - used;
      return [remaining >= 0 ? remaining : -1, maxTokens];
    }

    return null;
  }

  globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;

    // 1. Upstash REST endpoint
    if (url.startsWith("https://mock-upstash.test")) {
      if (state.redisUnavailable) {
        throw new Error("Simulated Redis network outage");
      }
      const rawBody = typeof init?.body === "string" ? init.body : "[]";
      const parsed = JSON.parse(rawBody) as unknown;

      if (url.endsWith("/pipeline") && Array.isArray(parsed)) {
        const results = parsed.map((cmd) => {
          const out = handleRedisCommand(cmd as unknown[]);
          if (out && typeof out === "object" && "error" in (out as object)) {
            return out;
          }
          return { result: out };
        });
        return new Response(JSON.stringify(results), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }

      const out = handleRedisCommand(Array.isArray(parsed) ? parsed : []);
      if (out && typeof out === "object" && "error" in (out as object)) {
        return new Response(JSON.stringify(out), {
          status: 400,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response(JSON.stringify({ result: out }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }

    // 2. Gemini REST endpoint
    if (url.includes("generativelanguage.googleapis.com")) {
      state.geminiCalls += 1;
      const behavior = state.geminiBehavior;

      if (behavior.mode === "timeout_wait") {
        await new Promise((_resolve, reject) => {
          const signal = init?.signal;
          if (signal?.aborted) {
            reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
            return;
          }
          signal?.addEventListener(
            "abort",
            () => reject(signal.reason ?? new DOMException("Aborted", "AbortError")),
            { once: true }
          );
        });
      }

      if (behavior.mode === "http_error") {
        return new Response(
          JSON.stringify({ error: { code: behavior.status, message: "Upstream Gemini secret details" } }),
          {
            status: behavior.status,
            headers: { "Content-Type": "application/json" },
          }
        );
      }

      if (behavior.mode === "stream") {
        const encoder = new TextEncoder();
        const stream = new ReadableStream({
          async start(controller) {
            try {
              for (const chunk of behavior.chunks) {
                if (init?.signal?.aborted) {
                  controller.error(
                    init.signal.reason ?? new DOMException("Aborted", "AbortError")
                  );
                  return;
                }
                if (behavior.delayBetweenChunksMs) {
                  await new Promise((r) => setTimeout(r, behavior.delayBetweenChunksMs));
                }
                const payload = {
                  candidates: [
                    {
                      content: {
                        role: "model",
                        parts: [{ text: chunk.text }],
                      },
                    },
                  ],
                  ...(chunk.usageMetadata
                    ? { usageMetadata: chunk.usageMetadata }
                    : {}),
                };
                controller.enqueue(
                  encoder.encode(`data: ${JSON.stringify(payload)}\n\n`)
                );
              }
              controller.close();
            } catch (e) {
              controller.error(e);
            }
          },
        });
        return new Response(stream, {
          status: 200,
          headers: { "Content-Type": "text/event-stream" },
        });
      }

      if (behavior.mode === "json") {
        return new Response(
          JSON.stringify({
            candidates: [
              {
                content: {
                  role: "model",
                  parts: [{ text: behavior.text }],
                },
                finishReason: "STOP",
              },
            ],
            ...(behavior.usageMetadata
              ? { usageMetadata: behavior.usageMetadata }
              : {}),
          }),
          {
            status: 200,
            headers: { "Content-Type": "application/json" },
          }
        );
      }

      throw new Error(`Unhandled mock Gemini mode`);
    }

    // 3. Yahoo fallback for quant calls (blocked cleanly or fast fail)
    if (url.includes("finance.yahoo.com")) {
      state.yahooCalls += 1;
      return new Response(JSON.stringify({}), { status: 404 });
    }

    throw new Error(`Unexpected external fetch in route test: ${url}`);
  };

  return state;
}

function makeReq(
  url: string,
  body: unknown,
  options?: {
    ip?: string | null;
    adminToken?: string;
    signal?: AbortSignal;
    rawBody?: string;
  }
): Request {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (options?.ip !== null) {
    headers["x-vercel-forwarded-for"] = options?.ip ?? "203.0.113.55";
  }
  if (options?.adminToken) {
    headers["x-marktickr-admin"] = options.adminToken;
  }
  return new Request(url, {
    method: "POST",
    headers,
    body: options?.rawBody ?? JSON.stringify(body),
    signal: options?.signal,
  });
}

let harness: ReturnType<typeof createMockPlatformHarness>;

beforeEach(() => {
  setTestEnv({
    VERCEL: "1",
    NODE_ENV: "production",
    MARKTICKR_IP_HASH_SALT: IP_SALT,
    MARKTICKR_ADMIN_TOKEN: ADMIN_TOKEN,
    UPSTASH_REDIS_REST_URL: "https://mock-upstash.test",
    UPSTASH_REDIS_REST_TOKEN: "mock-upstash-token-32-chars-minimum",
    GEMINI_API_KEY: "test-gemini-api-key",
    MARKTICKR_AI_DISABLED: undefined,
    MARKTICKR_AI_DAILY_MAX_REQUESTS: "100",
    MARKTICKR_AI_DAILY_MAX_TOKENS: "500000",
    MARKTICKR_AI_DAILY_MAX_USD: "5.00",
  });
  resetRedisClientForTests();
  resetRateLimitStateForTests();
  resetAiBudgetForTests();
  resetIpHashStateForTests();
  harness = createMockPlatformHarness();
});

afterEach(() => {
  globalThis.fetch = ORIG_FETCH;
  Date.now = ORIG_DATE_NOW;
  restoreTestEnv();
  resetRedisClientForTests();
  resetRateLimitStateForTests();
  resetAiBudgetForTests();
  resetIpHashStateForTests();
});

describe("Phase 2 Step 2 — /api/analyst & /api/news/analyze Security Integration", () => {
  it("validates bad JSON and empty prompts cleanly before rate limits or Gemini", async () => {
    const badJson = await analystPost(
      makeReq("https://marktickr.test/api/analyst", null, { rawBody: "{bad" })
    );
    assert.equal(badJson.status, 400);

    const emptyQ = await analystPost(
      makeReq("https://marktickr.test/api/analyst", { question: "   " })
    );
    assert.equal(emptyQ.status, 400);

    const badNews = await newsAnalyzePost(
      makeReq("https://marktickr.test/api/news/analyze", { title: "" })
    );
    assert.equal(badNews.status, 400);
    assert.equal(harness.geminiCalls, 0);
    assert.equal(harness.luaReserveCalls, 0);
  });

  it("fails closed with 503 SECURITY_CONFIG_INVALID when production IP salt is missing or short", async () => {
    const origError = console.error;
    console.error = () => {};
    try {
      setTestEnv({ MARKTICKR_IP_HASH_SALT: "too-short" });

      const r1 = await analystPost(
        makeReq("https://marktickr.test/api/analyst", { question: "Salt test q1" })
      );
      assert.equal(r1.status, 503);
      const b1 = (await r1.json()) as { code: string };
      assert.equal(b1.code, "SECURITY_CONFIG_INVALID");

      const r2 = await newsAnalyzePost(
        makeReq("https://marktickr.test/api/news/analyze", { title: "Salt test news" })
      );
      assert.equal(r2.status, 503);
      assert.equal(harness.geminiCalls, 0);
    } finally {
      console.error = origError;
    }
  });

  it("requires admin authorization for refresh: true and still enforces AI budget", async () => {
    // 1. Missing admin token -> 401
    const deniedAnalyst = await analystPost(
      makeReq("https://marktickr.test/api/analyst", {
        question: "Admin refresh uniqueness 1",
        refresh: true,
      })
    );
    assert.equal(deniedAnalyst.status, 401);

    const deniedNews = await newsAnalyzePost(
      makeReq("https://marktickr.test/api/news/analyze", {
        title: "Admin refresh news uniqueness 1",
        refresh: true,
      })
    );
    assert.equal(deniedNews.status, 401);
    assert.equal(harness.geminiCalls, 0);

    // 2. Populate cache cleanly first
    const warm1 = await newsAnalyzePost(
      makeReq("https://marktickr.test/api/news/analyze", {
        title: "Admin refresh news uniqueness 2",
      })
    );
    assert.equal(warm1.status, 200);
    const warmJson = (await warm1.json()) as { cached: boolean };
    assert.equal(warmJson.cached, false);
    assert.equal(harness.geminiCalls, 1);
    assert.equal(harness.luaReserveCalls, 1);
    assert.equal(harness.luaReconcileCalls, 1);

    // 3. Valid admin refresh bypasses cache AND still goes through reserve + reconcile
    const adminRefresh = await newsAnalyzePost(
      makeReq(
        "https://marktickr.test/api/news/analyze",
        { title: "Admin refresh news uniqueness 2", refresh: true },
        { adminToken: ADMIN_TOKEN }
      )
    );
    assert.equal(adminRefresh.status, 200);
    const refreshJson = (await adminRefresh.json()) as {
      success: boolean;
      cached: boolean;
    };
    assert.equal(refreshJson.success, true);
    assert.equal(refreshJson.cached, false);
    assert.equal(harness.geminiCalls, 2);
    assert.equal(harness.luaReserveCalls, 2);
    assert.equal(harness.luaReconcileCalls, 2);
  });

  it("serves fresh exact-key cache hits even under kill switch/outage, expires old entries, and isolates mismatched cache keys", async () => {
    const t0 = 1_800_000_000_000;
    Date.now = () => t0;

    // Seed standard analyst cache for question A (mode: general, ticker: AUTO -> std mode)
    harness.geminiBehavior = {
      mode: "json",
      text: "Cached General Analysis",
      usageMetadata: { promptTokenCount: 120, candidatesTokenCount: 80 },
    };
    const seed = await analystPost(
      makeReq("https://marktickr.test/api/analyst", {
        question: "What is the outlook for cacheproof-uniq-a?",
        ticker: "AUTO",
        mode: "general",
      })
    );
    assert.equal(seed.status, 200);
    assert.equal(harness.geminiCalls, 1);

    // Activate remote kill switch AND Redis outage: fresh exact-key hit STILL allowed!
    harness.killSwitch = 1;
    harness.redisUnavailable = true;
    const hitDuringOutage = await analystPost(
      makeReq("https://marktickr.test/api/analyst", {
        question: "What is the outlook for cacheproof-uniq-a?",
        ticker: "AUTO",
        mode: "general",
      })
    );
    assert.equal(hitDuringOutage.status, 200);
    const hitBody = (await hitDuringOutage.json()) as {
      answer: string;
      cached: boolean;
    };
    assert.equal(hitBody.cached, true);
    assert.equal(hitBody.answer, "Cached General Analysis");
    assert.equal(harness.geminiCalls, 1);

    // Different mode (ipo vs std) or different question does NOT reuse cache proof -> blocked (503)
    const diffMode = await analystPost(
      makeReq("https://marktickr.test/api/analyst", {
        question: "What is the outlook for cacheproof-uniq-a?",
        ticker: "NONE",
        mode: "ipo",
      })
    );
    assert.equal(diffMode.status, 503);

    // Advance clock past 90s TTL -> expired cache entry cannot be served under kill switch / outage
    Date.now = () => t0 + 95_000;
    const expiredBlocked = await analystPost(
      makeReq("https://marktickr.test/api/analyst", {
        question: "What is the outlook for cacheproof-uniq-a?",
        ticker: "AUTO",
        mode: "general",
      })
    );
    assert.equal(expiredBlocked.status, 503);
    assert.equal(harness.geminiCalls, 1);
  });

  it("enforces rate-limit 429, untrusted IP 403, kill switch 503, Redis outage 503, and daily budget ceilings 429", async () => {
    const origWarn = console.warn;
    console.warn = () => {};
    try {
      // Untrusted IP (missing x-vercel-forwarded-for / x-real-ip) -> 403
      const untrusted = await analystPost(
        makeReq(
          "https://marktickr.test/api/analyst",
          { question: "Untrusted IP q" },
          { ip: null }
        )
      );
      assert.equal(untrusted.status, 403);

      // Rate-limit denial -> 429 + Retry-After (use dedicated IP so Ratelimit ephemeral cacheBlock does not bleed)
      harness.rateLimitForceDeny = true;
      const rlDenied = await newsAnalyzePost(
        makeReq(
          "https://marktickr.test/api/news/analyze",
          { title: "Rate limit denied news" },
          { ip: "203.0.113.71" }
        )
      );
      assert.equal(rlDenied.status, 429);
      assert.ok(Number(rlDenied.headers.get("Retry-After")) >= 1);
      harness.rateLimitForceDeny = false;

      // Redis outage for uncached AI -> 503
      harness.redisUnavailable = true;
      const redisDown = await analystPost(
        makeReq(
          "https://marktickr.test/api/analyst",
          { question: "Redis down uncached q" },
          { ip: "203.0.113.72" }
        )
      );
      assert.equal(redisDown.status, 503);
      harness.redisUnavailable = false;

      // Kill switch active -> 503 AI_DISABLED
      harness.killSwitch = "true";
      const ksBlocked = await newsAnalyzePost(
        makeReq(
          "https://marktickr.test/api/news/analyze",
          { title: "Kill switch news" },
          { ip: "203.0.113.73" }
        )
      );
      assert.equal(ksBlocked.status, 503);
      const ksBody = (await ksBlocked.json()) as { code: string };
      assert.equal(ksBody.code, "AI_DISABLED");
      harness.killSwitch = "";

      // Daily budget ceiling reached -> 429 AI_DAILY_BUDGET_EXCEEDED
      setTestEnv({ MARKTICKR_AI_DAILY_MAX_REQUESTS: "1" });
      const firstOk = await newsAnalyzePost(
        makeReq("https://marktickr.test/api/news/analyze", {
          title: "Ceiling news 1",
        })
      );
      assert.equal(firstOk.status, 200);

      const secondBlocked = await newsAnalyzePost(
        makeReq("https://marktickr.test/api/news/analyze", {
          title: "Ceiling news 2",
        })
      );
      assert.equal(secondBlocked.status, 429);
      const capBody = (await secondBlocked.json()) as { code: string };
      assert.equal(capBody.code, "AI_DAILY_BUDGET_EXCEEDED");
      assert.equal(harness.geminiCalls, 1);
      assert.equal(harness.yahooCalls, 0);
    } finally {
      console.warn = origWarn;
    }
  });

  it("reconciles exact Gemini usageMetadata (including thoughtsTokenCount) and preserves reservation when usageMetadata is missing", async () => {
    // 1. Exact usage reconciliation on /api/analyst JSON
    harness.geminiBehavior = {
      mode: "json",
      text: "Bullish outlook.",
      usageMetadata: {
        promptTokenCount: 300,
        candidatesTokenCount: 140,
        thoughtsTokenCount: 25,
      },
    };
    const ok = await analystPost(
      makeReq("https://marktickr.test/api/analyst", {
        question: "Usage test exact tokens",
        ticker: "NONE",
      })
    );
    assert.equal(ok.status, 200);
    const okJson = (await ok.json()) as {
      answer: string;
      cached: boolean;
      elapsedMs: number;
    };
    assert.equal(okJson.answer, "Bullish outlook.");
    assert.equal(okJson.cached, false);
    assert.equal(typeof okJson.elapsedMs, "number");
    assert.equal(harness.reqs, 1);
    assert.equal(harness.tokens, 300 + 140 + 25);
    assert.equal(harness.luaReconcileCalls, 1);

    // 2. Missing usageMetadata on completed /api/news/analyze preserves pre-flight reservation (never refunds to 0)
    harness.geminiBehavior = {
      mode: "json",
      text: "Concise news summary.",
      usageMetadata: undefined,
    };
    const tokensBeforeMissing = harness.tokens;
    const noMetaRes = await newsAnalyzePost(
      makeReq("https://marktickr.test/api/news/analyze", {
        title: "Missing usage metadata headline",
        description: "Body content",
      })
    );
    assert.equal(noMetaRes.status, 200);
    const noMetaJson = (await noMetaRes.json()) as {
      success: boolean;
      analysis: string;
    };
    assert.equal(noMetaJson.success, true);
    assert.equal(noMetaJson.analysis, "Concise news summary.");
    assert.ok(harness.tokens > tokensBeforeMissing);
    assert.equal(harness.reqs, 2);
    assert.equal(harness.luaReconcileCalls, 2);
  });

  it("releases budget cleanly on Gemini provider errors/aborts without leaking secrets and preserves NDJSON stream contract", async () => {
    const origError = console.error;
    console.error = () => {};
    try {
      // 1. Upstream Gemini failure (500) -> releases slot & sanitizes error response
      harness.geminiBehavior = { mode: "http_error", status: 500 };
      const failed = await newsAnalyzePost(
        makeReq("https://marktickr.test/api/news/analyze", {
          title: "Upstream 500 failure news",
        })
      );
      assert.equal(failed.status, 500);
      const errBody = (await failed.json()) as { error: string };
      assert.equal(errBody.error.includes("secret"), false);
      assert.equal(harness.reqs, 0);
      assert.equal(harness.tokens, 0);
      assert.equal(harness.luaReconcileCalls, 1);

      // 2. Pre-call / immediate abort on non-stream analyst -> reconciles once cleanly
      const abortCtrl = new AbortController();
      harness.geminiBehavior = { mode: "timeout_wait" };
      const abortedPromise = analystPost(
        makeReq(
          "https://marktickr.test/api/analyst",
          { question: "Abort test nonstream", ticker: "NONE" },
          { signal: abortCtrl.signal }
        )
      );
      setTimeout(() => abortCtrl.abort(new DOMException("Client gone", "AbortError")), 20);
      const abortedRes = await abortedPromise;
      assert.equal(abortedRes.status, 499);
      assert.equal(harness.reqs, 0);
      assert.equal(harness.tokens, 0);
      assert.equal(harness.luaReconcileCalls, 2);

      // 3. Streaming NDJSON full completion contract (`quant`, `delta`, `done`) + single reconciliation
      harness.geminiBehavior = {
        mode: "stream",
        chunks: [
          { text: "Part 1. " },
          {
            text: "Part 2.",
            usageMetadata: { promptTokenCount: 250, candidatesTokenCount: 90, thoughtsTokenCount: 10 },
          },
        ],
      };
      const streamRes = await analystPost(
        makeReq("https://marktickr.test/api/analyst", {
          question: "Stream contract test full",
          ticker: "NONE",
          stream: true,
        })
      );
      assert.equal(streamRes.status, 200);
      assert.match(streamRes.headers.get("Content-Type") || "", /application\/x-ndjson/);
      const rawNdjson = await streamRes.text();
      const events = rawNdjson
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as { type: string; text?: string });
      assert.equal(events[0].type, "quant");
      assert.equal(events[1].type, "delta");
      assert.equal(events[1].text, "Part 1. ");
      assert.equal(events[2].type, "delta");
      assert.equal(events[2].text, "Part 2.");
      assert.equal(events[3].type, "done");
      assert.equal(harness.reqs, 1);
      assert.equal(harness.tokens, 350);
      assert.equal(harness.luaReconcileCalls, 3);

      // 4. Mid-stream client cancel after partial chunk -> does NOT refund generated output, reconciles exactly once!
      harness.geminiBehavior = {
        mode: "stream",
        chunks: [
          { text: "Generated first valuable insight chunk for investor. " },
          { text: "Second chunk should be interrupted." },
          { text: "Third chunk." },
        ],
        delayBetweenChunksMs: 35,
      };
      const cancelStreamRes = await analystPost(
        makeReq("https://marktickr.test/api/analyst", {
          question: "Stream mid cancel uniqueness",
          ticker: "NONE",
          stream: true,
        })
      );
      assert.equal(cancelStreamRes.status, 200);
      const reader = cancelStreamRes.body!.getReader();
      // Read quant + 1st delta chunk, then cancel stream mid-flight
      await reader.read();
      await reader.read();
      await reader.cancel("User navigated away");

      // Reservation slot must NOT be refunded after partial output was emitted; reconciled exactly once
      assert.equal(harness.reqs, 2);
      assert.ok(harness.tokens > 350);
      assert.equal(harness.luaReconcileCalls, 4);
    } finally {
      console.error = origError;
    }
  });
});
