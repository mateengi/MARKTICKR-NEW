import {
  ANGEL_NSE_TOKENS,
  fetchAngelOneCandles,
  isAngelOneConfigured,
} from "@/lib/angelOne";
import { NextResponse } from "next/server";

export const runtime = "nodejs";

const CACHE_DURATION = 15 * 60 * 1000;
const ANGEL_CACHE_DURATION = 60 * 1000;
const MAX_CACHE_ENTRIES = 100;

type Candle = {
  time: string;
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
  };
  expiresAt: number;
};

const VALID_RANGES = new Set(["1mo", "3mo", "6mo", "1y"]);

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
  range: string
): Promise<CacheEntry["data"]> {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(
    yahooSymbol
  )}?interval=1d&range=${encodeURIComponent(range)}`;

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

  const byDate = new Map<string, Candle>();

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

    const time = new Date(ts * 1000).toISOString().slice(0, 10);
    byDate.set(time, { time, open, high, low, close });
  }

  const candles = Array.from(byDate.values()).sort((a, b) =>
    a.time.localeCompare(b.time)
  );

  if (candles.length === 0) {
    throw new Error("No historical chart data was returned.");
  }

  return {
    symbol: rawSymbol,
    yahooSymbol,
    candles,
    source: "Yahoo Finance",
  };
}

export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const symbol = (searchParams.get("symbol") || "NASDAQ:AAPL").toUpperCase();
    const rawRange = (searchParams.get("range") || "6mo").toLowerCase();
    const range = VALID_RANGES.has(rawRange) ? rawRange : "6mo";

    if (!/^[A-Z0-9._:&-]{1,30}$/.test(symbol)) {
      return NextResponse.json(
        { error: "Invalid chart symbol." },
        { status: 400 }
      );
    }

    const cacheKey = `${symbol}|${range}`;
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
        const angelCandles = await fetchAngelOneCandles(yahooSymbol, range);
        if (angelCandles && angelCandles.length > 0) {
          return {
            symbol,
            yahooSymbol,
            candles: angelCandles,
            source: "Angel One SmartAPI",
          };
        }
      }
      return fetchYahooCandles(symbol, yahooSymbol, range);
    })();

    pendingRequests.set(cacheKey, requestPromise);

    try {
      const result = await requestPromise;

      if (cache.size >= MAX_CACHE_ENTRIES) {
        const oldestKey = cache.keys().next().value;
        if (oldestKey) cache.delete(oldestKey);
      }

      cache.set(cacheKey, {
        data: result,
        expiresAt:
          Date.now() +
          (result.source === "Angel One SmartAPI"
            ? ANGEL_CACHE_DURATION
            : CACHE_DURATION),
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
