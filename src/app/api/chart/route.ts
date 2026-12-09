import {
  ANGEL_NSE_TOKENS,
  fetchAngelOneCandles,
  isAngelOneConfigured,
} from "@/lib/angelOne";
import { NextResponse } from "next/server";

export const runtime = "nodejs";

const CACHE_DURATION = 15 * 60 * 1000;
const ANGEL_CACHE_DURATION = 60 * 1000;
const INTRADAY_CACHE_DURATION = 30 * 1000;
const MAX_CACHE_ENTRIES = 160;

type Candle = {
  time: string | number;
  open: number;
  high: number;
  low: number;
  close: number;
};

type CacheEntry = {
  data: {
    symbol: string;
    yahooSymbol: string;
    candles: Candle[];
    source: string;
    interval: string;
  };
  expiresAt: number;
};

const VALID_RANGES = new Set(["1mo", "3mo", "6mo", "1y"]);
const VALID_INTERVALS = new Set([
  "1m",
  "3m",
  "5m",
  "15m",
  "30m",
  "1h",
  "1d",
  "1wk",
]);
const INTRADAY_INTERVALS = new Set(["1m", "3m", "5m", "15m", "30m", "1h"]);

const SYMBOL_MAP: Record<string, string> = {
  "TVC:GOLD": "GC=F",
  "TVC:SILVER": "SI=F",
  "OANDA:XCUUSD": "HG=F",
  "TVC:PLATINUM": "PL=F",
  "TVC:PALLADIUM": "PA=F",
  "CAPITALCOM:ALUMINUM": "ALI=F",
  "TVC:USOIL": "CL=F",
  "TVC:UKOIL": "BZ=F",
  "OANDA:NATGASUSD": "NG=F",
  "NSE:NIFTY": "^NSEI",
  "NSE:NIFTY50": "^NSEI",
  "NSE:BANKNIFTY": "^NSEBANK",
  "NSE:CNXIT": "^CNXIT",
  "NSE:CNXAUTO": "^CNXAUTO",
  "NSE:CNXPHARMA": "^CNXPHARMA",
};

const cache = new Map<string, CacheEntry>();
const pendingRequests = new Map<string, Promise<CacheEntry["data"]>>();

function resolveYahooSymbol(rawSymbol: string): string {
  const upper = rawSymbol.trim().toUpperCase();
  if (SYMBOL_MAP[upper]) return SYMBOL_MAP[upper];

  if (upper.startsWith("NSE:")) {
    const ticker = upper.slice("NSE:".length);
    return ticker.endsWith(".NS") ? ticker : `${ticker.replace(".", "-")}.NS`;
  }

  if (upper.startsWith("FX:") || upper.startsWith("FX_IDC:")) {
    const pair = upper.split(":").pop() || upper;
    return `${pair}=X`;
  }

  if (upper.startsWith("BINANCE:") && upper.endsWith("USDT")) {
    const coin = upper.slice("BINANCE:".length, -4);
    return `${coin}-USD`;
  }

  if (upper.includes(":")) {
    const ticker = upper.split(":").pop() || upper;
    return ticker.replace(".", "-");
  }

  return upper.replace(".", "-");
}

async function fetchYahooCandles(
  rawSymbol: string,
  yahooSymbol: string,
  range: string,
  interval: string
): Promise<CacheEntry["data"]> {
  const isIntraday = INTRADAY_INTERVALS.has(interval);
  const yahooInterval = interval === "3m" ? "5m" : interval;
  const yahooRange =
    interval === "1m" || interval === "3m"
      ? "5d"
      : interval === "5m" || interval === "15m" || interval === "30m"
        ? "1mo"
        : interval === "1h"
          ? "3mo"
          : interval === "1wk"
            ? range === "1y"
              ? "1y"
              : "2y"
            : range;

  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(
    yahooSymbol
  )}?interval=${encodeURIComponent(yahooInterval)}&range=${encodeURIComponent(
    yahooRange
  )}`;

  const response = await fetch(url, {
    headers: {
      "User-Agent": "Mozilla/5.0 (compatible; MARKTICKR/1.0)",
    },
    cache: "no-store",
    signal: AbortSignal.timeout(15000),
  });

  if (!response.ok) {
    throw new Error(`Chart provider HTTP ${response.status}`);
  }

  const data = await response.json();
  const result = data?.chart?.result?.[0];
  const timestamps: unknown[] = Array.isArray(result?.timestamp)
    ? result.timestamp
    : [];
  const quote = result?.indicators?.quote?.[0] || {};
  const opens: unknown[] = Array.isArray(quote.open) ? quote.open : [];
  const highs: unknown[] = Array.isArray(quote.high) ? quote.high : [];
  const lows: unknown[] = Array.isArray(quote.low) ? quote.low : [];
  const closes: unknown[] = Array.isArray(quote.close) ? quote.close : [];

  const byKey = new Map<string | number, Candle>();

  for (let i = 0; i < timestamps.length; i++) {
    const ts = Number(timestamps[i]);
    const open = Number(opens[i]);
    const high = Number(highs[i]);
    const low = Number(lows[i]);
    const close = Number(closes[i]);

    if (
      !Number.isFinite(ts) ||
      !Number.isFinite(open) ||
      !Number.isFinite(high) ||
      !Number.isFinite(low) ||
      !Number.isFinite(close)
    ) {
      continue;
    }

    if (isIntraday) {
      const unixSec = Math.floor(ts);
      byKey.set(unixSec, { time: unixSec, open, high, low, close });
    } else {
      const time = new Date(ts * 1000).toISOString().slice(0, 10);
      byKey.set(time, { time, open, high, low, close });
    }
  }

  const candles = Array.from(byKey.values()).sort((a, b) =>
    isIntraday
      ? Number(a.time) - Number(b.time)
      : String(a.time).localeCompare(String(b.time))
  );

  if (candles.length === 0) {
    throw new Error("No historical chart data was returned.");
  }

  return {
    symbol: rawSymbol,
    yahooSymbol,
    candles,
    source: "Yahoo Finance",
    interval,
  };
}

export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const symbol = (searchParams.get("symbol") || "NASDAQ:AAPL").toUpperCase();
    const rawRange = (searchParams.get("range") || "6mo").toLowerCase();
    const range = VALID_RANGES.has(rawRange) ? rawRange : "6mo";
    const rawInterval = (searchParams.get("interval") || "1d").toLowerCase();
    const interval = VALID_INTERVALS.has(rawInterval) ? rawInterval : "1d";

    if (!/^[A-Z0-9._:&-]{1,30}$/.test(symbol)) {
      return NextResponse.json(
        { error: "Invalid chart symbol." },
        { status: 400 }
      );
    }

    const cacheKey = `${symbol}|${range}|${interval}`;
    const cached = cache.get(cacheKey);

    if (cached && cached.expiresAt > Date.now()) {
      return NextResponse.json(cached.data);
    }

    if (pendingRequests.has(cacheKey)) {
      const data = await pendingRequests.get(cacheKey);
      return NextResponse.json(data);
    }

    const yahooSymbol = resolveYahooSymbol(symbol);
    const requestPromise = (async (): Promise<CacheEntry["data"]> => {
      if (ANGEL_NSE_TOKENS[yahooSymbol] && isAngelOneConfigured()) {
        const angelCandles = await fetchAngelOneCandles(
          yahooSymbol,
          range,
          interval
        );
        if (angelCandles && angelCandles.length > 0) {
          return {
            symbol,
            yahooSymbol,
            candles: angelCandles,
            source: "Angel One SmartAPI",
            interval,
          };
        }
      }
      return fetchYahooCandles(symbol, yahooSymbol, range, interval);
    })();

    pendingRequests.set(cacheKey, requestPromise);

    try {
      const result = await requestPromise;

      if (cache.size >= MAX_CACHE_ENTRIES) {
        const oldestKey = cache.keys().next().value;
        if (oldestKey) cache.delete(oldestKey);
      }

      const ttl = INTRADAY_INTERVALS.has(interval)
        ? INTRADAY_CACHE_DURATION
        : result.source === "Angel One SmartAPI"
          ? ANGEL_CACHE_DURATION
          : CACHE_DURATION;

      cache.set(cacheKey, {
        data: result,
        expiresAt: Date.now() + ttl,
      });

      return NextResponse.json(result);
    } finally {
      pendingRequests.delete(cacheKey);
    }
  } catch (error) {
    return NextResponse.json(
      {
        error:
          error instanceof Error
            ? error.message
            : "Unable to load historical chart data.",
      },
      { status: 502 }
    );
  }
}
