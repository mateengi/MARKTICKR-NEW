import crypto from "node:crypto";
import protobuf from "protobufjs";
import WebSocket, { type RawData } from "ws";
import {
  getUpstoxAnalyticsToken,
  getUpstoxConfigStatus,
  isUpstoxPrivateModeEnabled,
  setLastUpstoxStatus,
} from "./config";
import { fetchUpstoxRestQuotes, type UpstoxQuote } from "./rest";

if (typeof window !== "undefined") {
  throw new Error("src/lib/upstox/feed.ts is server-only.");
}

const UPSTOX_FEED_AUTHORIZE_V3_URL =
  "https://api.upstox.com/v3/feed/market-data-feed/authorize";
const MAX_BACKOFF_MS = 30_000;
const HEARTBEAT_INTERVAL_MS = 25_000;
const STALE_STREAM_MS = 45_000;
const MAX_CACHED_TICKS = 500;

/**
 * Canonical V3 schema matching src/lib/upstox/MarketDataFeedV3.proto
 * with inline google.protobuf.DoubleValue so bundled runtimes decode without disk lookup failures.
 */
const WRAPPERS_PROTO_SOURCE = `
syntax = "proto3";
package google.protobuf;
message DoubleValue {
  double value = 1;
}
`;

const MARKET_DATA_FEED_V3_PROTO_SOURCE = `
syntax = "proto3";
package com.upstox.marketdatafeederv3udapi.rpc.proto;

message LTPC {
  double ltp = 1;
  int64 ltt = 2;
  int64 ltq = 3;
  double cp = 4;
  google.protobuf.DoubleValue iep = 5;
  google.protobuf.DoubleValue ctsVwap = 6;
}

message MarketLevel {
  repeated Quote bidAskQuote = 1;
}

message MarketOHLC {
  repeated OHLC ohlc = 1;
}

message Quote {
  int64 bidQ = 1;
  double bidP = 2;
  int64 askQ = 3;
  double askP = 4;
}

message OptionGreeks {
  double delta = 1;
  double theta = 2;
  double gamma = 3;
  double vega = 4;
  double rho = 5;
}

message OHLC {
  string interval = 1;
  double open = 2;
  double high = 3;
  double low = 4;
  double close = 5;
  int64 vol = 6;
  int64 ts = 7;
}

enum Type {
  initial_feed = 0;
  live_feed = 1;
  market_info = 2;
}

message MarketFullFeed {
  LTPC ltpc = 1;
  MarketLevel marketLevel = 2;
  OptionGreeks optionGreeks = 3;
  MarketOHLC marketOHLC = 4;
  double atp = 5;
  int64 vtt = 6;
  double oi = 7;
  double iv = 8;
  double tbq = 9;
  double tsq = 10;
  double iep = 11;
  double rp = 12;
  int64 ieq = 13;
  int64 iiqTotal = 14;
  int64 iiqM = 15;
  bool casEligible = 16;
}

message IndexFullFeed {
  LTPC ltpc = 1;
  MarketOHLC marketOHLC = 2;
}

message FullFeed {
  oneof FullFeedUnion {
    MarketFullFeed marketFF = 1;
    IndexFullFeed indexFF = 2;
  }
}

message FirstLevelWithGreeks {
  LTPC ltpc = 1;
  Quote firstDepth = 2;
  OptionGreeks optionGreeks = 3;
  int64 vtt = 4;
  double oi = 5;
  double iv = 6;
}

message Feed {
  oneof FeedUnion {
    LTPC ltpc = 1;
    FullFeed fullFeed = 2;
    FirstLevelWithGreeks firstLevelWithGreeks = 3;
  }
  RequestMode requestMode = 4;
}

enum RequestMode {
  ltpc = 0;
  full_d5 = 1;
  option_greeks = 2;
  full_d30 = 3;
}

enum MarketStatus {
  PRE_OPEN_START = 0;
  PRE_OPEN_END = 1;
  NORMAL_OPEN = 2;
  NORMAL_CLOSE = 3;
  CLOSING_START = 4;
  CLOSING_END = 5;
}

message StatusInfo {
  string status = 1;
  int64 updatedTime = 2;
}

message MarketInfo {
  map<string, MarketStatus> segmentStatus = 1;
  map<string, StatusInfo> casMarketStatus = 2;
  map<string, StatusInfo> preOpenSessionStatus = 3;
  map<string, StatusInfo> expiringIndexStatus = 4;
}

message FeedResponse {
  Type type = 1;
  map<string, Feed> feeds = 2;
  int64 currentTs = 3;
  MarketInfo marketInfo = 4;
}
`;

export type UpstoxFeedMode = "ltpc" | "full" | "option_greeks" | "full_d30";

type CachedFeedEntry = UpstoxQuote & {
  receivedAtMs: number;
};

let cachedFeedResponseType: protobuf.Type | null = null;

function getFeedResponseType(): protobuf.Type {
  if (!cachedFeedResponseType) {
    const root = new protobuf.Root();
    protobuf.parse(WRAPPERS_PROTO_SOURCE, root, { keepCase: true });
    protobuf.parse(MARKET_DATA_FEED_V3_PROTO_SOURCE, root, { keepCase: true });
    cachedFeedResponseType = root.lookupType(
      "com.upstox.marketdatafeederv3udapi.rpc.proto.FeedResponse"
    );
  }
  return cachedFeedResponseType;
}

function toFinite(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  if (
    typeof v === "object" &&
    v !== null &&
    "toNumber" in v &&
    typeof (v as { toNumber: () => number }).toNumber === "function"
  ) {
    const num = (v as { toNumber: () => number }).toNumber();
    return Number.isFinite(num) ? num : null;
  }
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : null;
}

function toPositiveFinite(v: unknown): number | null {
  const n = toFinite(v);
  return n !== null && n > 0 ? n : null;
}

function rawDataToUint8Array(data: RawData | Uint8Array): Uint8Array {
  if (data instanceof Uint8Array) return data;
  if (Array.isArray(data)) return Buffer.concat(data);
  return new Uint8Array(data);
}

/**
 * Builds the official Upstox Feed V3 binary JSON subscription frame.
 */
export function buildUpstoxSubscriptionBuffer(
  instrumentKeys: string[],
  method: "sub" | "unsub" | "change_mode" = "sub",
  mode: UpstoxFeedMode = "full"
): Buffer {
  const unique = Array.from(new Set(instrumentKeys.filter(Boolean)));
  const payload: {
    guid: string;
    method: string;
    data: { instrumentKeys: string[]; mode?: string };
  } = {
    guid: crypto.randomUUID(),
    method,
    data: { instrumentKeys: unique },
  };
  if (method !== "unsub") {
    payload.data.mode = mode;
  }
  return Buffer.from(JSON.stringify(payload));
}

/**
 * Decodes an Upstox V3 Protobuf binary FeedResponse packet and normalizes valid instrument ticks.
 */
export function decodeUpstoxFeedMessage(data: RawData | Uint8Array): {
  feedType: "initial_feed" | "live_feed" | "market_info";
  ticks: UpstoxQuote[];
  currentTs: number | null;
} {
  const FeedResponse = getFeedResponseType();
  const decodedMsg = FeedResponse.decode(rawDataToUint8Array(data));
  const plain = FeedResponse.toObject(decodedMsg, {
    longs: Number,
    enums: Number,
    defaults: false,
  }) as {
    type?: number;
    currentTs?: number;
    feeds?: Record<string, Record<string, unknown>>;
  };

  const feedType =
    plain.type === 1
      ? "live_feed"
      : plain.type === 2
        ? "market_info"
        : "initial_feed";
  const currentTs = toPositiveFinite(plain.currentTs);
  const ticks: UpstoxQuote[] = [];

  const feedsObj = plain.feeds;
  if (!feedsObj || typeof feedsObj !== "object") {
    return { feedType, ticks, currentTs };
  }

  for (const [instrumentKey, rawFeed] of Object.entries(feedsObj)) {
    if (!rawFeed || typeof rawFeed !== "object") continue;

    const fullFeed = rawFeed.fullFeed as Record<string, unknown> | undefined;
    const marketFF = fullFeed?.marketFF as Record<string, unknown> | undefined;
    const indexFF = fullFeed?.indexFF as Record<string, unknown> | undefined;
    const firstLevel = rawFeed.firstLevelWithGreeks as
      | Record<string, unknown>
      | undefined;

    const ltpc = (rawFeed.ltpc ??
      marketFF?.ltpc ??
      indexFF?.ltpc ??
      firstLevel?.ltpc) as Record<string, unknown> | undefined;

    const ltp = toPositiveFinite(ltpc?.ltp);
    if (ltp === null) continue;

    const prevClose = toPositiveFinite(ltpc?.cp);
    const ohlcContainer = (marketFF?.marketOHLC ??
      indexFF?.marketOHLC) as { ohlc?: Array<Record<string, unknown>> } | undefined;
    const ohlcBars = Array.isArray(ohlcContainer?.ohlc)
      ? ohlcContainer.ohlc
      : [];
    const dailyBar =
      ohlcBars.find((b) => String(b?.interval || "").toLowerCase() === "1d") ??
      ohlcBars[0];

    const open = toPositiveFinite(dailyBar?.open);
    const high = toPositiveFinite(dailyBar?.high);
    const low = toPositiveFinite(dailyBar?.low);
    const barClose = toPositiveFinite(dailyBar?.close);
    const effectivePrevClose = prevClose ?? barClose;

    const netChange =
      effectivePrevClose !== null ? ltp - effectivePrevClose : 0;
    const percentChange =
      effectivePrevClose !== null && effectivePrevClose > 0
        ? (netChange / effectivePrevClose) * 100
        : 0;

    const volume =
      toPositiveFinite(marketFF?.vtt) ??
      toPositiveFinite(firstLevel?.vtt) ??
      toPositiveFinite(dailyBar?.vol);

    const lttMs =
      toPositiveFinite(ltpc?.ltt) ?? currentTs ?? Date.now();

    ticks.push({
      instrumentKey,
      ltp,
      open,
      high,
      low,
      prevClose: effectivePrevClose,
      netChange,
      percentChange,
      volume,
      week52High: null,
      week52Low: null,
      timestamp: new Date(lttMs).toISOString(),
      freshness: feedType === "live_feed" ? "live_stream" : "initial_feed",
    });
  }

  return { feedType, ticks, currentTs };
}

/**
 * Encodes a FeedResponse object to binary Protobuf (useful for testing real V3 decoding).
 */
export function encodeUpstoxFeedMessageForTests(payload: {
  type?: 0 | 1 | 2;
  currentTs?: number;
  feeds?: Record<string, unknown>;
}): Uint8Array {
  const FeedResponse = getFeedResponseType();
  const err = FeedResponse.verify(payload);
  if (err) {
    throw new Error(`Invalid test FeedResponse payload: ${err}`);
  }
  return FeedResponse.encode(FeedResponse.create(payload)).finish();
}

/**
 * Authorizes a one-time V3 WebSocket URL via Upstox REST API. Never returns credentials to clients.
 */
export async function authorizeUpstoxFeedV3(): Promise<{
  ok: boolean;
  authorizedUrl?: string;
  errorCode?: string;
  errorMessage?: string;
}> {
  const cfg = getUpstoxConfigStatus();
  const token = getUpstoxAnalyticsToken();
  if (!cfg.enabled || !token) {
    return {
      ok: false,
      errorCode: cfg.reason,
      errorMessage:
        cfg.reason === "disabled_in_production"
          ? "Upstox WebSocket feed is disabled in production."
          : "Upstox Analytics Token or private mode is not configured.",
    };
  }

  try {
    const res = await fetch(UPSTOX_FEED_AUTHORIZE_V3_URL, {
      method: "GET",
      headers: {
        Accept: "application/json",
        Authorization: `Bearer ${token}`,
      },
      cache: "no-store",
      signal: AbortSignal.timeout(8000),
    });

    if (res.status === 401 || res.status === 403) {
      setLastUpstoxStatus("ws_auth_unauthorized");
      return {
        ok: false,
        errorCode: "UPSTOX_UNAUTHORIZED",
        errorMessage: "Upstox Analytics Token is invalid or unauthorized for Feed V3.",
      };
    }

    if (!res.ok) {
      setLastUpstoxStatus(`ws_auth_http_${res.status}`);
      return {
        ok: false,
        errorCode: "UPSTOX_UPSTREAM_ERROR",
        errorMessage: `Upstox Feed V3 authorization failed (HTTP ${res.status}).`,
      };
    }

    const json = (await res.json()) as {
      status?: string;
      data?: { authorized_redirect_uri?: string; authorizedRedirectUri?: string };
    };
    const uri =
      json?.data?.authorized_redirect_uri || json?.data?.authorizedRedirectUri;

    if (typeof uri !== "string" || !uri.startsWith("wss://")) {
      setLastUpstoxStatus("ws_auth_invalid_uri");
      return {
        ok: false,
        errorCode: "UPSTOX_UPSTREAM_ERROR",
        errorMessage: "Upstox Feed V3 authorization did not return a valid WSS URI.",
      };
    }

    return { ok: true, authorizedUrl: uri };
  } catch {
    setLastUpstoxStatus("ws_auth_network_error");
    return {
      ok: false,
      errorCode: "UPSTOX_UPSTREAM_ERROR",
      errorMessage: "Unable to authorize Upstox Feed V3 connection.",
    };
  }
}

export type UpstoxFeedClientOptions = {
  mode?: UpstoxFeedMode;
  authorizeFn?: typeof authorizeUpstoxFeedV3;
  createSocketFn?: (url: string) => WebSocket;
  restFallbackFn?: (keys: string[]) => Promise<Map<string, UpstoxQuote>>;
};

export class UpstoxFeedV3Client {
  private ws: WebSocket | null = null;
  private subscribedKeys = new Set<string>();
  private tickStore = new Map<string, CachedFeedEntry>();
  private mode: UpstoxFeedMode;
  private isConnecting = false;
  private intentionallyClosed = false;
  private unauthorized = false;
  private reconnectAttempts = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private lastMessageAtMs = 0;
  private readonly tickListeners = new Set<(ticks: UpstoxQuote[]) => void>();
  private readonly authorizeFn: typeof authorizeUpstoxFeedV3;
  private readonly createSocketFn?: (url: string) => WebSocket;
  private readonly restFallbackFn?: (
    keys: string[]
  ) => Promise<Map<string, UpstoxQuote>>;

  constructor(options: UpstoxFeedClientOptions = {}) {
    this.mode = options.mode ?? "full";
    this.authorizeFn = options.authorizeFn ?? authorizeUpstoxFeedV3;
    this.createSocketFn = options.createSocketFn;
    this.restFallbackFn = options.restFallbackFn;
  }

  public isConnected(): boolean {
    return this.ws !== null && this.ws.readyState === WebSocket.OPEN;
  }

  public getSubscribedCount(): number {
    return this.subscribedKeys.size;
  }

  public getLastMessageAgeMs(): number | null {
    if (this.lastMessageAtMs <= 0) return null;
    return Math.max(0, Date.now() - this.lastMessageAtMs);
  }

  public isFeedStale(maxAgeMs = STALE_STREAM_MS): boolean {
    if (this.lastMessageAtMs <= 0) return true;
    return Date.now() - this.lastMessageAtMs > maxAgeMs;
  }

  public subscribeTickUpdates(
    listener: (ticks: UpstoxQuote[]) => void
  ): () => void {
    this.tickListeners.add(listener);
    return () => {
      this.tickListeners.delete(listener);
    };
  }

  public getFreshQuotes(maxAgeMs = STALE_STREAM_MS): Map<string, UpstoxQuote> {
    if (!isUpstoxPrivateModeEnabled()) {
      return new Map();
    }
    const now = Date.now();
    const out = new Map<string, UpstoxQuote>();
    for (const [k, entry] of this.tickStore.entries()) {
      if (now - entry.receivedAtMs <= maxAgeMs) {
        out.set(k, entry);
      }
    }
    return out;
  }

  public async subscribeInstruments(keys: string[]): Promise<void> {
    if (!isUpstoxPrivateModeEnabled()) return;

    const newKeys: string[] = [];
    for (const raw of keys) {
      const k = raw.trim();
      if (k && !this.subscribedKeys.has(k)) {
        this.subscribedKeys.add(k);
        newKeys.push(k);
      }
    }

    if (!this.isConnected() && !this.isConnecting && !this.unauthorized) {
      await this.connect();
    } else if (newKeys.length > 0 && this.isConnected() && this.ws) {
      this.ws.send(buildUpstoxSubscriptionBuffer(newKeys, "sub", this.mode));
    }
  }

  public async connect(): Promise<boolean> {
    if (!isUpstoxPrivateModeEnabled()) {
      this.disconnect();
      return false;
    }

    if (
      this.unauthorized ||
      this.isConnecting ||
      (this.ws &&
        (this.ws.readyState === WebSocket.CONNECTING ||
          this.ws.readyState === WebSocket.OPEN))
    ) {
      return this.isConnected();
    }

    this.intentionallyClosed = false;
    this.isConnecting = true;

    try {
      // Seed initial snapshot first so data exists immediately before stream ticks arrive
      if (this.subscribedKeys.size > 0 && this.tickStore.size === 0) {
        await this.refreshRestFallback();
      }

      const auth = await this.authorizeFn();
      if (!auth.ok || !auth.authorizedUrl) {
        if (auth.errorCode === "UPSTOX_UNAUTHORIZED") {
          this.unauthorized = true;
        } else {
          this.scheduleReconnect();
        }
        return false;
      }

      const socket = this.createSocketFn
        ? this.createSocketFn(auth.authorizedUrl)
        : new WebSocket(auth.authorizedUrl, { followRedirects: true });

      this.ws = socket;
      this.attachSocketListeners(socket);
      return true;
    } catch {
      this.scheduleReconnect();
      return false;
    } finally {
      this.isConnecting = false;
    }
  }

  private attachSocketListeners(socket: WebSocket): void {
    socket.on("open", () => {
      if (!isUpstoxPrivateModeEnabled() || this.intentionallyClosed) {
        socket.close(1000);
        return;
      }
      this.reconnectAttempts = 0;
      setLastUpstoxStatus("stream_connected");
      if (this.subscribedKeys.size > 0) {
        socket.send(
          buildUpstoxSubscriptionBuffer(
            Array.from(this.subscribedKeys),
            "sub",
            this.mode
          )
        );
      }
      this.startHeartbeat();
    });

    socket.on("message", (data: RawData) => {
      if (!isUpstoxPrivateModeEnabled()) {
        this.disconnect();
        return;
      }
      try {
        const decoded = decodeUpstoxFeedMessage(data);
        const now = Date.now();
        this.lastMessageAtMs = now;

        const emittedTicks: UpstoxQuote[] = [];
        for (const tick of decoded.ticks) {
          if (
            this.tickStore.size >= MAX_CACHED_TICKS &&
            !this.tickStore.has(tick.instrumentKey)
          ) {
            const oldestKey = this.tickStore.keys().next().value;
            if (oldestKey) this.tickStore.delete(oldestKey);
          }
          const prev = this.tickStore.get(tick.instrumentKey);
          const merged: CachedFeedEntry = {
            ...tick,
            open: tick.open ?? prev?.open ?? null,
            high: tick.high ?? prev?.high ?? null,
            low: tick.low ?? prev?.low ?? null,
            prevClose: tick.prevClose ?? prev?.prevClose ?? null,
            volume: tick.volume ?? prev?.volume ?? null,
            week52High: tick.week52High ?? prev?.week52High ?? null,
            week52Low: tick.week52Low ?? prev?.week52Low ?? null,
            receivedAtMs: now,
          };
          this.tickStore.delete(tick.instrumentKey);
          this.tickStore.set(tick.instrumentKey, merged);
          emittedTicks.push(merged);
        }
        if (decoded.ticks.length > 0) {
          setLastUpstoxStatus(
            decoded.feedType === "live_feed"
              ? "stream_live_ticks"
              : "stream_initial_feed"
          );
          if (emittedTicks.length > 0 && this.tickListeners.size > 0) {
            for (const listener of this.tickListeners) {
              try {
                listener(emittedTicks);
              } catch {
                // Keep stream healthy if a downstream subscriber fails
              }
            }
          }
        }
      } catch {
        setLastUpstoxStatus("stream_decode_error");
      }
    });

    socket.on("error", () => {
      setLastUpstoxStatus("stream_error");
    });

    socket.on("close", (code: number) => {
      this.stopHeartbeat();
      if (this.ws === socket) {
        this.ws = null;
      }
      if (!this.intentionallyClosed && code !== 1000 && !this.unauthorized) {
        setLastUpstoxStatus("stream_disconnected_reconnecting");
        this.scheduleReconnect();
      }
    });
  }

  private startHeartbeat(): void {
    this.stopHeartbeat();
    this.heartbeatTimer = setInterval(() => {
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
      if (!isUpstoxPrivateModeEnabled()) {
        this.disconnect();
        return;
      }
      try {
        this.ws.ping();
      } catch {
        // Reconnect handles dropped sockets cleanly
      }
    }, HEARTBEAT_INTERVAL_MS);
    if (typeof this.heartbeatTimer.unref === "function") {
      this.heartbeatTimer.unref();
    }
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  private scheduleReconnect(): void {
    if (
      this.intentionallyClosed ||
      this.unauthorized ||
      !isUpstoxPrivateModeEnabled()
    ) {
      return;
    }
    if (this.reconnectTimer) return;

    const delayMs = Math.min(
      MAX_BACKOFF_MS,
      1000 * Math.pow(2, this.reconnectAttempts)
    );
    this.reconnectAttempts = Math.min(this.reconnectAttempts + 1, 6);

    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.connect();
    }, delayMs);

    if (typeof this.reconnectTimer.unref === "function") {
      this.reconnectTimer.unref();
    }
  }

  public async refreshRestFallback(): Promise<Map<string, UpstoxQuote>> {
    if (!isUpstoxPrivateModeEnabled() || this.subscribedKeys.size === 0) {
      return new Map();
    }

    const keys = Array.from(this.subscribedKeys);
    let quotes: Map<string, UpstoxQuote>;
    if (this.restFallbackFn) {
      quotes = await this.restFallbackFn(keys);
    } else {
      const restRes = await fetchUpstoxRestQuotes(keys);
      if (restRes.errorCode === "UPSTOX_UNAUTHORIZED") {
        this.unauthorized = true;
      }
      quotes = restRes.quotes;
    }

    const now = Date.now();
    for (const [k, q] of quotes.entries()) {
      const existing = this.tickStore.get(k);
      // Do not overwrite newer live_stream tick with an older rest snapshot
      if (
        existing &&
        existing.freshness === "live_stream" &&
        now - existing.receivedAtMs < 5_000
      ) {
        continue;
      }
      this.tickStore.set(k, {
        ...q,
        receivedAtMs: now,
      });
    }
    return quotes;
  }

  public disconnect(): void {
    this.intentionallyClosed = true;
    this.tickListeners.clear();
    this.stopHeartbeat();
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      try {
        this.ws.close(1000);
      } catch {
        // Ignore socket close error
      }
      this.ws = null;
    }
  }
}

declare global {
  var __mtkUpstoxFeedSingleton: UpstoxFeedV3Client | undefined;
}

export function getSharedUpstoxFeedClient(): UpstoxFeedV3Client | null {
  if (!isUpstoxPrivateModeEnabled()) {
    if (globalThis.__mtkUpstoxFeedSingleton) {
      globalThis.__mtkUpstoxFeedSingleton.disconnect();
      globalThis.__mtkUpstoxFeedSingleton = undefined;
    }
    return null;
  }
  if (
    globalThis.__mtkUpstoxFeedSingleton &&
    typeof globalThis.__mtkUpstoxFeedSingleton.subscribeTickUpdates !== "function"
  ) {
    try {
      globalThis.__mtkUpstoxFeedSingleton.disconnect();
    } catch {
      // Ignore disconnect errors on stale HMR instances
    }
    globalThis.__mtkUpstoxFeedSingleton = undefined;
  }
  if (!globalThis.__mtkUpstoxFeedSingleton) {
    globalThis.__mtkUpstoxFeedSingleton = new UpstoxFeedV3Client({
      mode: "full",
    });
  }
  return globalThis.__mtkUpstoxFeedSingleton;
}

export function resetUpstoxFeedSingletonForTests(): void {
  if (globalThis.__mtkUpstoxFeedSingleton) {
    globalThis.__mtkUpstoxFeedSingleton.disconnect();
    globalThis.__mtkUpstoxFeedSingleton = undefined;
  }
}
