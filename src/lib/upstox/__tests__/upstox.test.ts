import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, it } from "node:test";
import type WebSocket from "ws";
import { GET as indiaGet } from "../../../app/api/india/route";
import {
  getLastUpstoxStatus,
  getUpstoxAnalyticsToken,
  getUpstoxConfigStatus,
  isUpstoxPrivateModeEnabled,
  resetUpstoxConfigStateForTests,
} from "../config";
import {
  authorizeUpstoxFeedV3,
  buildUpstoxSubscriptionBuffer,
  decodeUpstoxFeedMessage,
  encodeUpstoxFeedMessageForTests,
  getSharedUpstoxFeedClient,
  resetUpstoxFeedSingletonForTests,
  UpstoxFeedV3Client,
} from "../feed";
import { fetchUpstoxPrivateMarketQuotes } from "../index";
import {
  resetUpstoxInstrumentsForTests,
  resolveSymbolFromUpstoxKey,
  resolveUpstoxInstrumentKeys,
  seedUpstoxInstrumentsForTests,
} from "../instruments";
import { NSE_EQUITY_TOKENS } from "../../../data/nseScripTokens";
import { GET as indiaStreamGet } from "../../../app/api/india/stream/route";
import { resetIndiaProviderSelectorForTests } from "../../india/providerSelector";
import { BSE_STOCKS } from "../../india/universe";
import { resetRateLimitStateForTests } from "../../security/rateLimit";
import { resetRedisClientForTests } from "../../security/redis";
import { resetIpHashStateForTests } from "../../security/requestIp";
import { fetchUpstoxRestQuotes } from "../rest";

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
    delete ENV_BACKUP[key];
  }
}

class MockSocket extends EventEmitter {
  readyState = 0; // CONNECTING
  sentFrames: Buffer[] = [];
  closedCodes: number[] = [];

  open() {
    this.readyState = 1; // OPEN
    this.emit("open");
  }

  send(data: Buffer) {
    this.sentFrames.push(Buffer.from(data));
  }

  ping() {
    this.emit("ping");
  }

  close(code = 1000) {
    this.readyState = 3; // CLOSED
    this.closedCodes.push(code);
    this.emit("close", code);
  }
}

beforeEach(() => {
  setTestEnv({
    NODE_ENV: "development",
    VERCEL: undefined,
    VERCEL_ENV: undefined,
    UPSTOX_PRIVATE_MODE: "true",
    UPSTOX_ANALYTICS_TOKEN: "mock-upstox-analytics-token-secret-xyz",
  });
  resetUpstoxConfigStateForTests();
  resetUpstoxInstrumentsForTests();
  resetUpstoxFeedSingletonForTests();
  resetIndiaProviderSelectorForTests();
  seedUpstoxInstrumentsForTests([
    { tradingSymbol: "RELIANCE", instrumentKey: "NSE_EQ|INE002A01018", name: "Reliance Industries" },
    { tradingSymbol: "TCS", instrumentKey: "NSE_EQ|INE467B01029", name: "Tata Consultancy Services" },
    { tradingSymbol: "M&M", instrumentKey: "NSE_EQ|INE101A01026", name: "Mahindra & Mahindra" },
    { tradingSymbol: "BAJAJ-AUTO", instrumentKey: "NSE_EQ|INE917I01010", name: "Bajaj Auto" },
  ]);
});

afterEach(() => {
  globalThis.fetch = ORIG_FETCH;
  restoreTestEnv();
  resetUpstoxConfigStateForTests();
  resetUpstoxInstrumentsForTests();
  resetUpstoxFeedSingletonForTests();
  resetIndiaProviderSelectorForTests();
  resetRateLimitStateForTests();
  resetRedisClientForTests();
  resetIpHashStateForTests();
});

describe("Phase Upstox — Private Mode Guard, Token Validation & Production Block", () => {
  it("refuses Upstox unconditionally in production even when token and flag are configured", async () => {
    let fetchCalled = false;
    globalThis.fetch = async () => {
      fetchCalled = true;
      throw new Error("Should not hit Upstox in production");
    };

    for (const prodOverrides of [
      { NODE_ENV: "production", VERCEL: undefined },
      { NODE_ENV: "development", VERCEL: "1" },
      { NODE_ENV: "development", VERCEL: undefined, VERCEL_ENV: "preview" },
    ]) {
      setTestEnv({
        ...prodOverrides,
        UPSTOX_PRIVATE_MODE: "true",
        UPSTOX_ANALYTICS_TOKEN: "prod-should-not-use-token-xyz",
      });
      const cfg = getUpstoxConfigStatus();
      assert.equal(cfg.enabled, false);
      assert.equal(cfg.reason, "disabled_in_production");
      assert.equal(isUpstoxPrivateModeEnabled(), false);
      assert.equal(getUpstoxAnalyticsToken(), null);
      assert.equal(getSharedUpstoxFeedClient(), null);

      const restRes = await fetchUpstoxRestQuotes(["NSE_EQ|INE002A01018"]);
      assert.equal(restRes.ok, false);
      assert.equal(restRes.errorCode, "disabled_in_production");

      const authRes = await authorizeUpstoxFeedV3();
      assert.equal(authRes.ok, false);
      assert.equal(authRes.errorCode, "disabled_in_production");
    }

    assert.equal(fetchCalled, false);
  });

  it("reports missing token and invalid token safely without exposing credentials", async () => {
    const secretToken = "very-secret-analytics-token-value-12345";

    // 1. Missing token
    setTestEnv({ UPSTOX_ANALYTICS_TOKEN: undefined });
    const missingCfg = getUpstoxConfigStatus();
    assert.equal(missingCfg.enabled, false);
    assert.equal(missingCfg.reason, "missing_analytics_token");
    const missingRest = await fetchUpstoxRestQuotes(["NSE_EQ|INE002A01018"]);
    assert.equal(missingRest.ok, false);
    assert.equal(missingRest.errorCode, "missing_analytics_token");

    // 2. Private flag off
    setTestEnv({ UPSTOX_ANALYTICS_TOKEN: secretToken, UPSTOX_PRIVATE_MODE: "false" });
    assert.equal(getUpstoxConfigStatus().reason, "private_flag_disabled");

    // 3. Invalid 401 token response
    setTestEnv({ UPSTOX_ANALYTICS_TOKEN: secretToken, UPSTOX_PRIVATE_MODE: "true" });
    globalThis.fetch = async () =>
      new Response(JSON.stringify({ status: "error", message: "Unauthorized" }), {
        status: 401,
      });

    const unauthRest = await fetchUpstoxRestQuotes(["NSE_EQ|INE002A01018"]);
    assert.equal(unauthRest.ok, false);
    assert.equal(unauthRest.errorCode, "UPSTOX_UNAUTHORIZED");
    assert.equal(getLastUpstoxStatus(), "invalid_or_unauthorized_token");
    assert.equal((unauthRest.errorMessage || "").includes(secretToken), false);

    const unauthWs = await authorizeUpstoxFeedV3();
    assert.equal(unauthWs.ok, false);
    assert.equal(unauthWs.errorCode, "UPSTOX_UNAUTHORIZED");
    assert.equal((unauthWs.errorMessage || "").includes(secretToken), false);
  });
});

describe("Phase Upstox — Instrument Mapping, V3 REST Quotes & Price Validation", () => {
  it("maps NSE indices and equities uniquely and reverses instrument keys accurately", async () => {
    const { symbolToKey, keyToSymbol, uniqueKeys } =
      await resolveUpstoxInstrumentKeys([
        "^NSEI",
        "NSE:NIFTY",
        "RELIANCE.NS",
        "RELIANCE",
        "M&M.NS",
        "BAJAJ-AUTO.NS",
      ]);

    assert.equal(symbolToKey.get("^NSEI"), "NSE_INDEX|Nifty 50");
    assert.equal(symbolToKey.get("RELIANCE"), "NSE_EQ|INE002A01018");
    assert.equal(symbolToKey.get("RELIANCE.NS"), "NSE_EQ|INE002A01018");
    assert.equal(symbolToKey.get("M&M"), "NSE_EQ|INE101A01026");
    assert.equal(symbolToKey.get("BAJAJ-AUTO"), "NSE_EQ|INE917I01010");
    assert.equal(uniqueKeys.length, 4); // Deduplicated ^NSEI/NSE:NIFTY and RELIANCE/RELIANCE.NS
    assert.equal(keyToSymbol.get("NSE_EQ|INE002A01018"), "RELIANCE");
    assert.equal(resolveSymbolFromUpstoxKey("NSE_INDEX|Nifty 50"), "^NSEI");
  });

  it("retrieves V3 Full Market Quotes cleanly and rejects zero, negative, or NaN prices", async () => {
    let seenAuthHeader = "";
    globalThis.fetch = async (_input, init) => {
      const headers = new Headers(init?.headers);
      seenAuthHeader = headers.get("authorization") || "";
      return new Response(
        JSON.stringify({
          status: "success",
          data: {
            "NSE_EQ:RELIANCE": {
              instrument_token: "NSE_EQ|INE002A01018",
              last_price: 2950.5,
              prev_close_price: 2900.0,
              net_change: 50.5,
              volume: 5120400,
              year_high: 3217.9,
              year_low: 2220.3,
              ohlc: { open: 2910, high: 2962, low: 2905, close: 2900, ts: 1733900000000 },
            },
            "NSE_EQ:TCS": {
              instrument_token: "NSE_EQ|INE467B01029",
              last_price: 0, // Invalid zero price -> MUST reject
              prev_close_price: 4100,
            },
            "NSE_EQ:M&M": {
              instrument_token: "NSE_EQ|INE101A01026",
              last_price: -12, // Invalid negative price -> MUST reject
            },
            "NSE_INDEX:Nifty 50": {
              instrument_token: "NSE_INDEX|Nifty 50",
              last_price: 24500.25,
              prev_close_price: 24400.0,
              net_change: 100.25,
              ohlc: { open: 24420, high: 24540, low: 24390, close: 24400 },
            },
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    };

    const { keyToSymbol, uniqueKeys } = await resolveUpstoxInstrumentKeys([
      "^NSEI",
      "RELIANCE.NS",
      "TCS.NS",
      "M&M.NS",
    ]);
    const restRes = await fetchUpstoxRestQuotes(uniqueKeys, keyToSymbol);
    assert.equal(restRes.ok, true);
    assert.equal(seenAuthHeader, "Bearer mock-upstox-analytics-token-secret-xyz");
    assert.equal(restRes.quotes.size, 2); // TCS (0) & M&M (-12) rejected

    const rel = restRes.quotes.get("NSE_EQ|INE002A01018")!;
    assert.equal(rel.ltp, 2950.5);
    assert.equal(rel.prevClose, 2900);
    assert.equal(rel.high, 2962);
    assert.equal(rel.low, 2905);
    assert.equal(rel.week52High, 3217.9);
    assert.equal(rel.freshness, "rest_snapshot");
    assert.ok(Math.abs(rel.percentChange - (50.5 / 2900) * 100) < 0.001);
  });
});

describe("Phase Upstox — Market Data Feed V3 Protobuf, Stream, Reconnect & API Integration", () => {
  it("authorizes V3 feed URL, builds valid binary sub frame, and decodes V3 Protobuf packets accurately", async () => {
    globalThis.fetch = async () =>
      new Response(
        JSON.stringify({
          status: "success",
          data: {
            authorized_redirect_uri:
              "wss://api.upstox.com/v3/feed/market-data-feed?requestId=req1&code=oneTime",
          },
        }),
        { status: 200 }
      );

    const auth = await authorizeUpstoxFeedV3();
    assert.equal(auth.ok, true);
    assert.ok(auth.authorizedUrl?.startsWith("wss://api.upstox.com/v3/feed/market-data-feed"));

    const subBuf = buildUpstoxSubscriptionBuffer(
      ["NSE_EQ|INE002A01018", "NSE_EQ|INE002A01018", "NSE_INDEX|Nifty 50"],
      "sub",
      "full"
    );
    const subJson = JSON.parse(subBuf.toString("utf8")) as {
      guid: string;
      method: string;
      data: { instrumentKeys: string[]; mode: string };
    };
    assert.equal(subJson.method, "sub");
    assert.equal(subJson.data.mode, "full");
    assert.equal(subJson.data.instrumentKeys.length, 2);

    // Encode genuine Protobuf V3 FeedResponse (MarketFullFeed + IndexFullFeed + invalid 0 LTP filter)
    const binaryFrame = encodeUpstoxFeedMessageForTests({
      type: 1, // live_feed
      currentTs: 1733901122000,
      feeds: {
        "NSE_EQ|INE002A01018": {
          fullFeed: {
            marketFF: {
              ltpc: { ltp: 2988.4, ltt: 1733901122000, ltq: 50, cp: 2940.0 },
              marketOHLC: {
                ohlc: [{ interval: "1d", open: 2945, high: 2995, low: 2938, close: 2940, vol: 9800123 }],
              },
              vtt: 9800123,
            },
          },
          requestMode: 1,
        },
        "NSE_INDEX|Nifty 50": {
          fullFeed: {
            indexFF: {
              ltpc: { ltp: 24610.5, ltt: 1733901122000, cp: 24500.0 },
              marketOHLC: {
                ohlc: [{ interval: "1d", open: 24510, high: 24625, low: 24480, close: 24500 }],
              },
            },
          },
        },
        "NSE_EQ|INVALID0": {
          ltpc: { ltp: 0, cp: 100 }, // Invalid zero price must be dropped
        },
      },
    });

    const decoded = decodeUpstoxFeedMessage(binaryFrame);
    assert.equal(decoded.feedType, "live_feed");
    assert.equal(decoded.ticks.length, 2);
    const relTick = decoded.ticks.find((t) => t.instrumentKey === "NSE_EQ|INE002A01018")!;
    assert.equal(relTick.ltp, 2988.4);
    assert.equal(relTick.prevClose, 2940);
    assert.equal(relTick.high, 2995);
    assert.equal(relTick.volume, 9800123);
    assert.equal(relTick.freshness, "live_stream");
  });

  it("deduplicates sockets, updates live ticks, reconnects with subscription restoration, and falls back to REST", async () => {
    const sockets: MockSocket[] = [];
    const client = new UpstoxFeedV3Client({
      mode: "full",
      authorizeFn: async () => ({
        ok: true,
        authorizedUrl: "wss://mock-upstox.test/v3/feed",
      }),
      createSocketFn: () => {
        const s = new MockSocket();
        sockets.push(s);
        return s as unknown as WebSocket;
      },
      restFallbackFn: async () =>
        new Map([
          [
            "NSE_EQ|INE002A01018",
            {
              instrumentKey: "NSE_EQ|INE002A01018",
              ltp: 2910.0,
              open: 2900,
              high: 2920,
              low: 2895,
              prevClose: 2900,
              netChange: 10,
              percentChange: 0.34,
              volume: 1000,
              week52High: 3200,
              week52Low: 2200,
              timestamp: new Date().toISOString(),
              freshness: "rest_snapshot",
            },
          ],
        ]),
    });

    try {
      // Subscribe triggers single socket + REST seed
      await client.subscribeInstruments(["NSE_EQ|INE002A01018"]);
      await client.subscribeInstruments(["NSE_EQ|INE002A01018"]);
      assert.equal(sockets.length, 1);

      // REST seed available immediately before socket opens
      assert.equal(client.getFreshQuotes().get("NSE_EQ|INE002A01018")?.ltp, 2910.0);

      sockets[0].open();
      assert.equal(client.isConnected(), true);
      assert.equal(sockets[0].sentFrames.length, 1);

      // Incoming Protobuf live tick updates price & freshness
      const liveFrame = encodeUpstoxFeedMessageForTests({
        type: 1,
        currentTs: Date.now(),
        feeds: {
          "NSE_EQ|INE002A01018": {
            fullFeed: {
              marketFF: {
                ltpc: { ltp: 2999.9, ltt: Date.now(), cp: 2900 },
              },
            },
          },
        },
      });
      sockets[0].emit("message", Buffer.from(liveFrame));
      const updated = client.getFreshQuotes().get("NSE_EQ|INE002A01018")!;
      assert.equal(updated.ltp, 2999.9);
      assert.equal(updated.freshness, "live_stream");
      assert.equal(updated.week52High, 3200); // Preserved from snapshot metadata

      // Unexpected drop triggers reconnect and restores subscriptions
      sockets[0].close(1006);
      await new Promise((resolve) => setTimeout(resolve, 1150));
      assert.equal(sockets.length, 2);
      sockets[1].open();
      assert.equal(sockets[1].sentFrames.length, 1);
      const restoredSub = JSON.parse(sockets[1].sentFrames[0].toString("utf8")) as {
        data: { instrumentKeys: string[] };
      };
      assert.deepEqual(restoredSub.data.instrumentKeys, ["NSE_EQ|INE002A01018"]);

      // Also verify engine wrapper falls back to REST when stream has no live ticks
      globalThis.fetch = async () =>
        new Response(
          JSON.stringify({
            status: "success",
            data: {
              "NSE_EQ:TCS": {
                instrument_token: "NSE_EQ|INE467B01029",
                last_price: 4125.0,
                prev_close_price: 4100.0,
                net_change: 25.0,
              },
            },
          }),
          { status: 200 }
        );
      const restOnly = await fetchUpstoxPrivateMarketQuotes(["TCS.NS"], {
        preferStream: false,
      });
      assert.equal(restOnly.freshness, "rest_snapshot");
      assert.equal(restOnly.quotesBySymbol.get("TCS")?.ltp, 4125.0);
    } finally {
      client.disconnect();
    }
  });

  it("integrates into /api/india cleanly in private dev without exposing token, and preserves fallback in production", async () => {
    const secretToken = "private-token-must-never-leak-to-client-999";
    setTestEnv({ UPSTOX_ANALYTICS_TOKEN: secretToken });

    // Seed all equities from NSE_EQUITY_TOKENS so Upstox serves the full dashboard universe
    const fullUniverse = Object.keys(NSE_EQUITY_TOKENS).map((sym) => ({
      tradingSymbol: sym,
      instrumentKey:
        sym === "RELIANCE"
          ? "NSE_EQ|INE002A01018"
          : sym === "TCS"
            ? "NSE_EQ|INE467B01029"
            : `NSE_EQ|TEST_${sym}`,
      name: sym,
    }));
    seedUpstoxInstrumentsForTests(fullUniverse, "NSE");
    seedUpstoxInstrumentsForTests(
      BSE_STOCKS.map((s) => ({
        tradingSymbol: s.symbol,
        instrumentKey:
          s.symbol === "RELIANCE"
            ? "BSE_EQ|INE002A01018"
            : `BSE_EQ|TEST_${s.symbol}`,
        name: s.name,
      })),
      "BSE"
    );

    let yahooCallsDuringDev = 0;
    globalThis.fetch = async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("yahoo.com")) {
        yahooCallsDuringDev += 1;
      }
      if (url.includes("api.upstox.com/v3/market-quote/quotes")) {
        const parsed = new URL(url);
        const requested = (parsed.searchParams.get("instrument_key") || "")
          .split(",")
          .map((k) => k.trim())
          .filter(Boolean);
        const data: Record<string, unknown> = {};
        for (const key of requested) {
          if (key === "NSE_EQ|INE002A01018") {
            data["NSE_EQ:RELIANCE"] = {
              instrument_token: key,
              last_price: 2975.0,
              prev_close_price: 2950.0,
              net_change: 25.0,
              ohlc: { open: 2955, high: 2980, low: 2948, close: 2950 },
              timestamp: Date.now(),
            };
          } else if (key === "NSE_INDEX|Nifty 50") {
            data["NSE_INDEX:Nifty 50"] = {
              instrument_token: key,
              last_price: 24777.0,
              prev_close_price: 24700.0,
              net_change: 77.0,
              timestamp: Date.now(),
            };
          } else if (key === "BSE_INDEX|SENSEX") {
            data["BSE_INDEX:SENSEX"] = {
              instrument_token: key,
              last_price: 81520.0,
              prev_close_price: 81200.0,
              net_change: 320.0,
              timestamp: Date.now(),
            };
          } else if (key === "BSE_EQ|INE002A01018") {
            data["BSE_EQ:RELIANCE"] = {
              instrument_token: key,
              last_price: 2976.5,
              prev_close_price: 2951.0,
              net_change: 25.5,
              ohlc: { open: 2956, high: 2982, low: 2949, close: 2951 },
              timestamp: Date.now(),
            };
          } else {
            const label = key.replace("|", ":");
            const isIdx = key.startsWith("NSE_INDEX|") || key.startsWith("BSE_INDEX|");
            data[label] = {
              instrument_token: key,
              last_price: isIdx ? 22500.0 : 1500.0,
              prev_close_price: isIdx ? 22400.0 : 1485.0,
              net_change: isIdx ? 100.0 : 15.0,
              timestamp: Date.now(),
            };
          }
        }
        return new Response(
          JSON.stringify({
            status: "success",
            data,
          }),
          { status: 200 }
        );
      }
      if (url.includes("api.upstox.com/v3/feed/market-data-feed/authorize")) {
        return new Response(JSON.stringify({ status: "error" }), { status: 503 });
      }
      if (url.includes("query1.finance.yahoo.com/v8/finance/chart/")) {
        return new Response(
          JSON.stringify({
            chart: {
              result: [
                {
                  meta: {
                    regularMarketPrice: 1000,
                    chartPreviousClose: 990,
                    marketState: "REGULAR",
                  },
                },
              ],
            },
          }),
          { status: 200 }
        );
      }
      return new Response(JSON.stringify({}), { status: 404 });
    };

    setTestEnv({
      MARKTICKR_ADMIN_TOKEN: "owner-admin-secret-token-32-chars-minimum!",
      MARKTICKR_IP_HASH_SALT: "prod-ip-hash-salt-32-chars-minimum-ok!",
      UPSTASH_REDIS_REST_URL: undefined,
      UPSTASH_REDIS_REST_TOKEN: undefined,
    });

    const devRes = await indiaGet(
      new Request("https://marktickr.test/api/india?refresh=1", {
        headers: {
          Authorization: "Bearer owner-admin-secret-token-32-chars-minimum!",
        },
      })
    );
    assert.equal(devRes.status, 200);
    assert.equal(yahooCallsDuringDev, 0);
    const rawBody = await devRes.text();
    assert.equal(rawBody.includes(secretToken), false);

    const devJson = JSON.parse(rawBody) as {
      provider: string;
      dataFreshness: string;
      indices: Array<{ symbol: string; price: number; exchange?: string; sourceProvider?: string }>;
      stocks: Array<{ symbol: string; yahooSymbol?: string; exchange?: string; price: number; sourceProvider?: string }>;
    };
    assert.equal(devJson.provider, "upstox");
    assert.equal(devJson.dataFreshness, "rest_snapshot");
    assert.equal(devJson.indices.find((i) => i.symbol === "^NSEI")?.price, 24777.0);
    assert.equal(devJson.indices.find((i) => i.symbol === "^BSESN")?.price, 81520.0);
    const devRel = devJson.stocks.find((s) => s.symbol === "RELIANCE" && s.exchange !== "BSE");
    assert.equal(devRel?.price, 2975.0);
    assert.equal(devRel?.sourceProvider, "upstox_rest");
    const devBseRel = devJson.stocks.find((s) => s.yahooSymbol === "RELIANCE.BO");
    assert.equal(devBseRel?.exchange, "BSE");
    assert.equal(devBseRel?.price, 2976.5);
    assert.equal(devBseRel?.sourceProvider, "upstox_rest");

    // Production mode MUST block Upstox and fall back to Yahoo (or Angel One if configured)
    setTestEnv({
      NODE_ENV: "production",
      UPSTOX_ANALYTICS_TOKEN: secretToken,
      MARKTICKR_ADMIN_TOKEN: "owner-admin-secret-token-32-chars-minimum!",
      MARKTICKR_IP_HASH_SALT: "prod-ip-hash-salt-32-chars-minimum-ok!",
    });
    const prodRes = await indiaGet(
      new Request("https://marktickr.test/api/india?refresh=1", {
        headers: {
          "x-vercel-forwarded-for": "203.0.113.88",
          Authorization: "Bearer owner-admin-secret-token-32-chars-minimum!",
        },
      })
    );
    assert.equal(prodRes.status, 200);
    const prodJson = (await prodRes.json()) as {
      provider: string;
      upstoxStatus?: string;
      stocks: Array<{ symbol: string; price: number; sourceProvider?: string }>;
    };
    assert.equal(prodJson.provider, "yahoo");
    assert.equal(prodJson.upstoxStatus, undefined);
    const prodRel = prodJson.stocks.find((s) => s.symbol === "RELIANCE");
    assert.equal(prodRel?.price, 1000);
    assert.equal(prodRel?.sourceProvider, "yahoo");

    // SSE stream endpoint must fail closed with 403 in production
    const streamProdRes = await indiaStreamGet(
      new Request("http://localhost:3000/api/india/stream", {
        headers: { host: "localhost:3000" },
      })
    );
    assert.equal(streamProdRes.status, 403);
  });

  it("blocks /api/india/stream on non-loopback hosts even in dev", async () => {
    setTestEnv({ NODE_ENV: "development", UPSTOX_ANALYTICS_TOKEN: "dev-tok" });
    const res = await indiaStreamGet(
      new Request("https://public.example.com/api/india/stream", {
        headers: { host: "public.example.com" },
      })
    );
    assert.equal(res.status, 403);
  });
});
