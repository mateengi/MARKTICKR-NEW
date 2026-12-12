import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { GET as indiaGet } from "../../../app/api/india/route";
import { resetRateLimitStateForTests } from "../../security/rateLimit";
import { resetRedisClientForTests } from "../../security/redis";
import { resetIpHashStateForTests } from "../../security/requestIp";
import { resetUpstoxConfigStateForTests } from "../../upstox/config";
import { resetUpstoxFeedSingletonForTests } from "../../upstox/feed";
import {
  resetUpstoxInstrumentsForTests,
  seedUpstoxInstrumentsForTests,
} from "../../upstox/instruments";
import {
  computeQuoteCompleteness,
  getIndiaProviderHealthReport,
  isProviderCircuitHealthy,
  type ProviderCandidateQuote,
  recordProviderRequestOutcome,
  resetIndiaProviderSelectorForTests,
  selectBestIndiaQuote,
  validateCandidateQuote,
} from "../providerSelector";

const ENV_BACKUP: Record<string, string | undefined> = {};
const ORIG_FETCH = globalThis.fetch;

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
  }
  for (const key of Object.keys(ENV_BACKUP)) {
    delete ENV_BACKUP[key];
  }
}

function makeCandidate(
  overrides: Partial<ProviderCandidateQuote> = {}
): ProviderCandidateQuote {
  return {
    provider: "angel_one",
    sourceType: "exchange_rest",
    symbol: "RELIANCE",
    instrumentId: "2885",
    ltp: 2950.5,
    open: 2930,
    high: 2960,
    low: 2925,
    prevClose: 2920,
    netChange: 30.5,
    percentChange: 1.04,
    volume: 4200000,
    sourceTimestampMs: 1_790_000_000_000,
    marketState: "REGULAR",
    latencyMs: 42,
    ...overrides,
  };
}

beforeEach(() => {
  setTestEnv({
    NODE_ENV: "development",
    VERCEL: undefined,
    VERCEL_ENV: undefined,
    UPSTOX_PRIVATE_MODE: "true",
    UPSTOX_ANALYTICS_TOKEN: "test-analytics-token",
    ANGEL_API_KEY: undefined,
    ANGEL_CLIENT_CODE: undefined,
    ANGEL_PIN: undefined,
    ANGEL_TOTP_SECRET: undefined,
  });
  resetIndiaProviderSelectorForTests();
  resetUpstoxConfigStateForTests();
  resetUpstoxInstrumentsForTests();
  resetUpstoxFeedSingletonForTests();
  seedUpstoxInstrumentsForTests([
    {
      tradingSymbol: "RELIANCE",
      instrumentKey: "NSE_EQ|INE002A01018",
      name: "Reliance Industries",
    },
    {
      tradingSymbol: "TCS",
      instrumentKey: "NSE_EQ|INE467B01029",
      name: "Tata Consultancy Services",
    },
  ]);
});

afterEach(() => {
  globalThis.fetch = ORIG_FETCH;
  restoreTestEnv();
  resetIndiaProviderSelectorForTests();
  resetUpstoxConfigStateForTests();
  resetUpstoxInstrumentsForTests();
  resetUpstoxFeedSingletonForTests();
  resetRateLimitStateForTests();
  resetRedisClientForTests();
  resetIpHashStateForTests();
});

describe("India Provider Selection & Health Engine", () => {
  it("blocks Upstox unconditionally in production/Vercel and never reuses held dev Upstox quotes", () => {
    const now = 1_790_000_100_000;
    const devSelected = selectBestIndiaQuote(
      "RELIANCE",
      [
        makeCandidate({
          provider: "upstox_ws",
          sourceType: "websocket_tick",
          instrumentId: "NSE_EQ|INE002A01018",
          ltp: 2999.95,
          sourceTimestampMs: now - 100,
        }),
      ],
      { nowMs: now }
    );
    assert.equal(devSelected.quote?.provider, "upstox_ws");

    // Switch to production mode
    setTestEnv({ NODE_ENV: "production", VERCEL: "1" });
    resetUpstoxConfigStateForTests();

    const prodSelected = selectBestIndiaQuote(
      "RELIANCE",
      [
        makeCandidate({
          provider: "upstox_ws",
          sourceType: "websocket_tick",
          instrumentId: "NSE_EQ|INE002A01018",
          ltp: 3001,
          sourceTimestampMs: now + 5000,
        }),
        makeCandidate({
          provider: "upstox_rest",
          sourceType: "rest_snapshot",
          instrumentId: "NSE_EQ|INE002A01018",
          ltp: 3000,
          sourceTimestampMs: now + 4000,
        }),
        makeCandidate({
          provider: "angel_one",
          sourceType: "exchange_rest",
          instrumentId: "2885",
          ltp: 2955,
          sourceTimestampMs: now - 5000,
        }),
      ],
      { nowMs: now + 5000 }
    );

    assert.equal(prodSelected.quote?.provider, "angel_one");
    assert.equal(prodSelected.quote?.ltp, 2955);
    assert.ok(
      prodSelected.rejectedReasons.includes("upstox_ws:disabled_in_production")
    );
    assert.ok(
      prodSelected.rejectedReasons.includes("upstox_rest:disabled_in_production")
    );

    const report = getIndiaProviderHealthReport("angel_one", now + 5000);
    assert.equal(report.upstoxAllowedInEnvironment, false);
    const wsSummary = report.providers.find((p) => p.provider === "upstox_ws");
    const restSummary = report.providers.find(
      (p) => p.provider === "upstox_rest"
    );
    assert.equal(wsSummary?.connectionStatus, "disabled_in_production");
    assert.equal(restSummary?.connectionStatus, "disabled_in_production");
  });

  it("rejects invalid prices, contradictory OHLC, wrong symbols/instruments, and tracks invalidQuoteCount", () => {
    const cases: Array<{
      candidate: ProviderCandidateQuote;
      expectedReason: string;
    }> = [
      {
        candidate: makeCandidate({ ltp: 0 }),
        expectedReason: "invalid_ltp",
      },
      {
        candidate: makeCandidate({ ltp: -120 }),
        expectedReason: "invalid_ltp",
      },
      {
        candidate: makeCandidate({ ltp: Number.NaN }),
        expectedReason: "invalid_ltp",
      },
      {
        candidate: makeCandidate({ ltp: 50_000_000 }),
        expectedReason: "invalid_ltp",
      },
      {
        candidate: makeCandidate({ high: 2900, low: 2950 }),
        expectedReason: "ohlc_high_below_low",
      },
      {
        candidate: makeCandidate({ volume: -10 }),
        expectedReason: "invalid_volume",
      },
      {
        candidate: makeCandidate({ prevClose: 0 }),
        expectedReason: "invalid_prev_close",
      },
      {
        candidate: makeCandidate({ percentChange: -100 }),
        expectedReason: "invalid_change",
      },
      {
        candidate: makeCandidate({ symbol: "INFY" }),
        expectedReason: "symbol_mismatch",
      },
      {
        candidate: makeCandidate({ instrumentId: "999999" }),
        expectedReason: "instrument_id_mismatch",
      },
      {
        candidate: makeCandidate({ sourceTimestampMs: -5 }),
        expectedReason: "invalid_timestamp",
      },
    ];

    for (const c of cases) {
      const check = validateCandidateQuote(c.candidate, {
        symbol: "RELIANCE",
        expectedInstrumentIds: ["2885"],
      });
      assert.equal(check.valid, false, `Expected failure for ${c.expectedReason}`);
      assert.equal(check.reason, c.expectedReason);
    }

    const result = selectBestIndiaQuote(
      "RELIANCE",
      cases.map((c) => c.candidate),
      {
        expectedInstrumentIdsByProvider: {
          angel_one: ["2885"],
        },
      }
    );
    assert.equal(result.quote, null);
    assert.equal(result.rejectedReasons.length, cases.length);

    const health = getIndiaProviderHealthReport();
    const angel = health.providers.find((p) => p.provider === "angel_one");
    assert.equal(angel?.invalidQuoteCount, cases.length);
  });

  it("prefers newer exchange timestamps, refuses older downgrades, and keeps REST distinct from WS", () => {
    const baseTs = 1_790_000_000_000;

    // Older WS tick (> 2s older than fresh REST snapshot) loses on freshness even though WS ranks higher
    const first = selectBestIndiaQuote(
      "RELIANCE",
      [
        makeCandidate({
          provider: "upstox_ws",
          sourceType: "websocket_tick",
          instrumentId: "NSE_EQ|INE002A01018",
          ltp: 2940,
          sourceTimestampMs: baseTs - 15_000,
        }),
        makeCandidate({
          provider: "upstox_rest",
          sourceType: "rest_snapshot",
          instrumentId: "NSE_EQ|INE002A01018",
          ltp: 2948,
          sourceTimestampMs: baseTs,
        }),
      ],
      { nowMs: baseTs + 500 }
    );
    assert.equal(first.quote?.provider, "upstox_rest");
    assert.equal(first.quote?.sourceType, "rest_snapshot");

    // Subsequent poll returns an older timestamp -> must NOT downgrade held fresher quote
    const second = selectBestIndiaQuote(
      "RELIANCE",
      [
        makeCandidate({
          provider: "yahoo",
          sourceType: "delayed_poll",
          instrumentId: "RELIANCE.NS",
          ltp: 2910,
          sourceTimestampMs: baseTs - 30_000,
        }),
      ],
      { nowMs: baseTs + 1000 }
    );
    assert.equal(second.quote?.ltp, 2948);
    assert.equal(second.quote?.provider, "upstox_rest");
    assert.ok(second.rejectedReasons.includes("yahoo:older_than_held_quote"));

    // Within 2s jitter tolerance, upstox_ws beats upstox_rest
    const third = selectBestIndiaQuote(
      "RELIANCE",
      [
        makeCandidate({
          provider: "upstox_rest",
          sourceType: "rest_snapshot",
          instrumentId: "NSE_EQ|INE002A01018",
          ltp: 2950,
          sourceTimestampMs: baseTs + 6000,
        }),
        makeCandidate({
          provider: "upstox_ws",
          sourceType: "websocket_tick",
          instrumentId: "NSE_EQ|INE002A01018",
          ltp: 2952,
          sourceTimestampMs: baseTs + 5000,
        }),
      ],
      { nowMs: baseTs + 6500 }
    );
    assert.equal(third.quote?.provider, "upstox_ws");
    assert.equal(third.quote?.sourceType, "websocket_tick");

    // Outside market hours (CLOSED), Upstox retains priority over same-session Angel One settlement timestamps
    const closedFourth = selectBestIndiaQuote(
      "RELIANCE",
      [
        makeCandidate({
          provider: "angel_one",
          sourceType: "exchange_rest",
          instrumentId: "2885",
          ltp: 2952,
          sourceTimestampMs: baseTs + 8 * 60_000 + 20_000,
          marketState: "CLOSED",
        }),
        makeCandidate({
          provider: "upstox_ws",
          sourceType: "websocket_tick",
          instrumentId: "NSE_EQ|INE002A01018",
          ltp: 2952,
          sourceTimestampMs: baseTs + 20_000,
          marketState: "CLOSED",
        }),
      ],
      { nowMs: baseTs + 3600_000 }
    );
    assert.equal(closedFourth.quote?.provider, "upstox_ws");
  });

  it("detects stale WS ticks during market hours, triggers fallback, and flags >= 1% discrepancies", () => {
    const now = 1_790_000_200_000;
    const staleWs = makeCandidate({
      provider: "upstox_ws",
      sourceType: "websocket_tick",
      instrumentId: "NSE_EQ|INE002A01018",
      ltp: 2900,
      sourceTimestampMs: now - 90_000, // 90s old > 60s threshold during REGULAR
      marketState: "REGULAR",
    });
    const freshAngel = makeCandidate({
      provider: "angel_one",
      sourceType: "exchange_rest",
      instrumentId: "2885",
      ltp: 2950,
      sourceTimestampMs: now - 1000,
    });
    const divergentYahoo = makeCandidate({
      provider: "yahoo",
      sourceType: "delayed_poll",
      instrumentId: "RELIANCE.NS",
      ltp: 2995, // ~1.53% above 2950
      open: null,
      high: null,
      low: null,
      volume: null,
      sourceTimestampMs: now - 2000,
    });

    assert.equal(computeQuoteCompleteness(freshAngel), 5);
    assert.equal(computeQuoteCompleteness(divergentYahoo), 3);

    const res = selectBestIndiaQuote(
      "RELIANCE",
      [staleWs, freshAngel, divergentYahoo],
      { nowMs: now }
    );

    assert.equal(res.quote?.provider, "angel_one");
    assert.equal(res.completenessScore, 5);
    assert.ok(res.rejectedReasons.includes("upstox_ws:stale_stream_tick"));

    const health = getIndiaProviderHealthReport("angel_one", now);
    assert.equal(health.discrepancies.length, 1);
    assert.equal(health.discrepancies[0].symbol, "RELIANCE");
    assert.equal(health.discrepancies[0].primaryProvider, "angel_one");
    assert.equal(health.discrepancies[0].secondaryProvider, "yahoo");
    assert.ok(health.discrepancies[0].diffPct >= 1.0);
    assert.equal(health.recentFallbacks.length, 1);
    assert.equal(health.recentFallbacks[0].fromProvider, "upstox_ws");
    assert.equal(health.recentFallbacks[0].toProvider, "angel_one");
    assert.equal(health.recentFallbacks[0].reason, "stale_stream_tick");
  });

  it("opens circuit breaker after repeated failures and recovers once healthy", () => {
    const t0 = 1_790_000_000_000;
    for (let i = 0; i < 3; i += 1) {
      recordProviderRequestOutcome({
        provider: "upstox_rest",
        ok: false,
        latencyMs: 250,
        errorCode: "HTTP_503",
      });
    }

    assert.equal(isProviderCircuitHealthy("upstox_rest", Date.now()), false);

    const whileOpen = selectBestIndiaQuote(
      "TCS",
      [
        makeCandidate({
          provider: "upstox_rest",
          sourceType: "rest_snapshot",
          symbol: "TCS",
          instrumentId: "NSE_EQ|INE467B01029",
          ltp: 3900,
          sourceTimestampMs: t0,
        }),
        makeCandidate({
          provider: "angel_one",
          sourceType: "exchange_rest",
          symbol: "TCS",
          instrumentId: "11536",
          ltp: 3901,
          sourceTimestampMs: t0,
        }),
      ],
      { nowMs: Date.now() }
    );

    assert.equal(whileOpen.quote?.provider, "angel_one");
    assert.ok(whileOpen.rejectedReasons.includes("upstox_rest:circuit_open"));

    recordProviderRequestOutcome({
      provider: "upstox_rest",
      ok: true,
      latencyMs: 65,
      connected: true,
    });
    assert.equal(isProviderCircuitHealthy("upstox_rest", Date.now()), true);
  });

  it("routes /api/india cleanly through selector in both dev fallback and production modes", async () => {
    // 1. Private dev mode: Upstox REST fails with HTTP 500 -> route falls back to Yahoo & exposes providerHealth
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("api.upstox.com")) {
        return new Response(JSON.stringify({ status: "error" }), { status: 500 });
      }
      if (url.includes("query1.finance.yahoo.com")) {
        return new Response(
          JSON.stringify({
            chart: {
              result: [
                {
                  meta: {
                    regularMarketPrice: 2980,
                    chartPreviousClose: 2950,
                    regularMarketOpen: 2955,
                    regularMarketDayHigh: 2990,
                    regularMarketDayLow: 2945,
                    regularMarketVolume: 1200000,
                    regularMarketTime: 1790000000,
                    marketState: "REGULAR",
                  },
                },
              ],
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      return new Response("Not Found", { status: 404 });
    }) as typeof fetch;

    setTestEnv({
      MARKTICKR_ADMIN_TOKEN: "owner-admin-secret-token-32-chars-minimum!",
      MARKTICKR_IP_HASH_SALT: "prod-ip-hash-salt-32-chars-minimum-ok!",
      UPSTASH_REDIS_REST_URL: undefined,
      UPSTASH_REDIS_REST_TOKEN: undefined,
    });

    const devRes = await indiaGet(
      new Request("http://localhost/api/india?refresh=1", {
        headers: {
          Authorization: "Bearer owner-admin-secret-token-32-chars-minimum!",
        },
      })
    );
    assert.equal(devRes.status, 200);
    const devBody = (await devRes.json()) as {
      provider: string;
      source: string;
      dataFreshness: string;
      stocks: Array<{ symbol: string; price: number }>;
      providerHealth?: {
        upstoxAllowedInEnvironment: boolean;
        providers: Array<{
          provider: string;
          connectionStatus: string;
          averageLatencyMs: number | null;
          lastSuccessfulUpdate: string | null;
          dataAgeMs: number | null;
        }>;
      };
    };

    assert.equal(devBody.provider, "yahoo");
    assert.ok(devBody.stocks.length > 0);
    assert.equal(devBody.providerHealth?.upstoxAllowedInEnvironment, true);
    const yahooHealth = devBody.providerHealth?.providers.find(
      (p) => p.provider === "yahoo"
    );
    assert.equal(yahooHealth?.connectionStatus, "healthy");
    assert.ok(typeof yahooHealth?.averageLatencyMs === "number");
    assert.ok(typeof yahooHealth?.lastSuccessfulUpdate === "string");

    // 2. Switch to production: Upstox endpoints must NEVER be fetched
    setTestEnv({
      NODE_ENV: "production",
      VERCEL: "1",
      MARKTICKR_ADMIN_TOKEN: "owner-admin-secret-token-32-chars-minimum!",
      MARKTICKR_IP_HASH_SALT: "prod-ip-hash-salt-32-chars-minimum-ok!",
    });
    resetUpstoxConfigStateForTests();
    let upstoxCalledInProd = false;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("upstox.com")) {
        upstoxCalledInProd = true;
        throw new Error("Upstox must never run in production");
      }
      if (url.includes("query1.finance.yahoo.com")) {
        return new Response(
          JSON.stringify({
            chart: {
              result: [
                {
                  meta: {
                    regularMarketPrice: 2990,
                    chartPreviousClose: 2950,
                    regularMarketTime: 1790000100,
                    marketState: "CLOSED",
                  },
                },
              ],
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      return new Response("Not Found", { status: 404 });
    }) as typeof fetch;

    const prodRes = await indiaGet(
      new Request("http://localhost/api/india?refresh=1", {
        headers: {
          "x-vercel-forwarded-for": "203.0.113.77",
          Authorization: "Bearer owner-admin-secret-token-32-chars-minimum!",
        },
      })
    );
    assert.equal(prodRes.status, 200);
    assert.equal(upstoxCalledInProd, false);
    const prodBody = (await prodRes.json()) as {
      provider: string;
      providerHealth?: {
        upstoxAllowedInEnvironment: boolean;
        providers: Array<{ provider: string; connectionStatus: string }>;
      };
    };
    assert.equal(prodBody.providerHealth?.upstoxAllowedInEnvironment, false);
    assert.equal(
      prodBody.providerHealth?.providers.find((p) => p.provider === "upstox_ws")
        ?.connectionStatus,
      "disabled_in_production"
    );
  });
});
