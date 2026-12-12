import {
  fetchAngelOneCandles,
  fetchAngelOneQuotesByExchange,
  isAngelOneConfigured,
  resolveAngelIndiaToken,
} from "@/lib/angelOne";
import { SECURITY_RATE_LIMIT_POLICIES } from "@/lib/security/rateLimit";
import {
  applyRateLimitHeaders,
  buildSanitizedErrorResponse,
  guardEndpointRateLimit,
} from "@/lib/security/routeGuard";
import { fetchTradingViewQuotes } from "@/lib/tradingView";
import { NextResponse } from "next/server";

export const runtime = "nodejs";

const CACHE_DURATION = 15 * 60 * 1000;
const ANGEL_CACHE_DURATION = 60 * 1000;
const INTRADAY_CACHE_DURATION = 30 * 1000;
const PERF_CACHE_DURATION = 4 * 1000;
const MAX_CACHE_ENTRIES = 160;

export type ChartPerformance = {
  currentPrice: number | null;
  todayLow: number | null;
  todayHigh: number | null;
  week52Low: number | null;
  week52High: number | null;
  open: number | null;
  prevClose: number | null;
  volume: number | null;
  lowerCircuit: number | null;
  upperCircuit: number | null;
  vwap: number | null;
  vwapIsOfficial: boolean;
  source: string;
};

type Candle = {
  time: string | number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume?: number;
};

type CacheEntry = {
  data: {
    symbol: string;
    yahooSymbol: string;
    candles: Candle[];
    source: string;
    interval: string;
    performance?: ChartPerformance | null;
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

function toNum(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : null;
}

const perfCache = new Map<
  string,
  { data: ChartPerformance; expiresAt: number }
>();
const pendingPerf = new Map<string, Promise<ChartPerformance | null>>();

const SYMBOL_MAP: Record<string, string> = {
  "TVC:GOLD": "GC=F",
  "TVC:SILVER": "SI=F",
  "OANDA:XCUUSD": "HG=F",
  "TVC:PLATINUM": "PL=F",
  "TVC:PALLADIUM": "PA=F",
  "CAPITALCOM:ALUMINUM": "ALI=F",
  "COMEX:ALI1!": "ALI=F",
  "TVC:USOIL": "CL=F",
  "FX:USOIL": "CL=F",
  "TVC:UKOIL": "BZ=F",
  "FX:UKOIL": "BZ=F",
  "OANDA:NATGASUSD": "NG=F",
  "COINBASE:TONUSD": "TON11419-USD",
  "NSE:NIFTY": "^NSEI",
  "NSE:NIFTY50": "^NSEI",
  "NSE:BANKNIFTY": "^NSEBANK",
  "NSE:CNXIT": "^CNXIT",
  "NSE:CNXAUTO": "^CNXAUTO",
  "NSE:CNXPHARMA": "^CNXPHARMA",
  "BSE:SENSEX": "^BSESN",
  "BSE:BANKEX": "^BSEBANK",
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

  if (upper.startsWith("BSE:")) {
    const ticker = upper.slice("BSE:".length);
    return ticker.endsWith(".BO") ? ticker : `${ticker.replace(".", "-")}.BO`;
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
  const volumes: unknown[] = Array.isArray(quote.volume) ? quote.volume : [];

  const byKey = new Map<string | number, Candle>();

  for (let i = 0; i < timestamps.length; i++) {
    const ts = toNum(timestamps[i]);
    const open = toNum(opens[i]);
    const high = toNum(highs[i]);
    const low = toNum(lows[i]);
    const close = toNum(closes[i]);
    const volume = toNum(volumes[i]) ?? 0;

    if (
      ts === null ||
      open === null ||
      high === null ||
      low === null ||
      close === null
    ) {
      continue;
    }

    if (isIntraday) {
      const unixSec = Math.floor(ts);
      byKey.set(unixSec, { time: unixSec, open, high, low, close, volume });
    } else {
      const time = new Date(ts * 1000).toISOString().slice(0, 10);
      byKey.set(time, { time, open, high, low, close, volume });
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

async function fetchYahooPerformance(
  yahooSymbol: string
): Promise<ChartPerformance | null> {
  try {
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(
      yahooSymbol
    )}?interval=1d&range=5d`;
    const response = await fetch(url, {
      headers: {
        "User-Agent": "Mozilla/5.0 (compatible; MARKTICKR/1.0)",
      },
      cache: "no-store",
      signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) return null;

    const json = await response.json();
    const result = json?.chart?.result?.[0];
    const meta = result?.meta || {};
    const quote = result?.indicators?.quote?.[0] || {};
    const opens: unknown[] = Array.isArray(quote.open) ? quote.open : [];
    const highs: unknown[] = Array.isArray(quote.high) ? quote.high : [];
    const lows: unknown[] = Array.isArray(quote.low) ? quote.low : [];
    const closes: unknown[] = Array.isArray(quote.close) ? quote.close : [];

    const validBars: {
      open: number;
      high: number;
      low: number;
      close: number;
    }[] = [];

    for (let i = 0; i < closes.length; i++) {
      const o = toNum(opens[i]);
      const h = toNum(highs[i]);
      const l = toNum(lows[i]);
      const c = toNum(closes[i]);
      if (o !== null && h !== null && l !== null && c !== null) {
        validBars.push({ open: o, high: h, low: l, close: c });
      }
    }

    const lastBar =
      validBars.length > 0 ? validBars[validBars.length - 1] : null;
    const prevBar =
      validBars.length > 1 ? validBars[validBars.length - 2] : null;

    const currentPrice =
      toNum(meta.regularMarketPrice) ?? lastBar?.close ?? null;
    const todayLow = toNum(meta.regularMarketDayLow) ?? lastBar?.low ?? null;
    const todayHigh = toNum(meta.regularMarketDayHigh) ?? lastBar?.high ?? null;
    const week52Low = toNum(meta.fiftyTwoWeekLow);
    const week52High = toNum(meta.fiftyTwoWeekHigh);
    const open = lastBar?.open ?? toNum(meta.regularMarketOpen) ?? null;
    const prevClose =
      prevBar?.close ??
      toNum(meta.regularMarketPreviousClose) ??
      toNum(meta.chartPreviousClose) ??
      null;
    const rawVol = toNum(meta.regularMarketVolume);
    const volume = rawVol !== null && rawVol > 0 ? rawVol : null;
    const typicalAvg =
      todayLow !== null && todayHigh !== null && currentPrice !== null
        ? (todayLow + todayHigh + currentPrice) / 3
        : null;

    if (currentPrice === null && todayLow === null && todayHigh === null) {
      return null;
    }

    return {
      currentPrice,
      todayLow,
      todayHigh,
      week52Low,
      week52High,
      open,
      prevClose,
      volume,
      lowerCircuit: null,
      upperCircuit: null,
      vwap: typicalAvg,
      vwapIsOfficial: false,
      source: "Yahoo Finance",
    };
  } catch {
    return null;
  }
}

async function getChartPerformance(
  symbol: string,
  yahooSymbol: string,
  preferYahoo = false
): Promise<ChartPerformance | null> {
  const perfKey = preferYahoo ? `${symbol}|yahoo` : symbol;
  const cached = perfCache.get(perfKey);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.data;
  }

  if (pendingPerf.has(perfKey)) {
    return (await pendingPerf.get(perfKey)) ?? null;
  }

  const job = (async (): Promise<ChartPerformance | null> => {
    const resolved =
      resolveAngelIndiaToken(symbol) ?? resolveAngelIndiaToken(yahooSymbol);
    let angelPerf: ChartPerformance | null = null;

    if (!preferYahoo && resolved && isAngelOneConfigured()) {
      const quotes = await fetchAngelOneQuotesByExchange(
        resolved.exchange === "BSE"
          ? { BSE: [resolved.token] }
          : { NSE: [resolved.token] }
      );
      const q = quotes.get(resolved.token);
      if (q) {
        angelPerf = {
          currentPrice: q.ltp,
          todayLow: q.low,
          todayHigh: q.high,
          week52Low: q.week52Low,
          week52High: q.week52High,
          open: q.open,
          prevClose: q.close,
          volume: q.volume,
          lowerCircuit: q.lowerCircuit,
          upperCircuit: q.upperCircuit,
          vwap: q.vwap,
          vwapIsOfficial: q.vwap !== null && q.vwap > 0,
          source: "Angel One SmartAPI",
        };
      }
    }

    if (angelPerf) {
      // Fill missing 52W range (e.g. NSE indices) via Yahoo meta
      if (angelPerf.week52Low === null || angelPerf.week52High === null) {
        const yahooMeta = await fetchYahooPerformance(yahooSymbol);
        if (yahooMeta) {
          angelPerf.week52Low = angelPerf.week52Low ?? yahooMeta.week52Low;
          angelPerf.week52High = angelPerf.week52High ?? yahooMeta.week52High;
        }
      }
      return angelPerf;
    }

    if (!preferYahoo) {
      // External summary fallback uses TradingView scanner if explicitly requested
      const tvQuotes = await fetchTradingViewQuotes([symbol]);
      const tv = tvQuotes.get(symbol);
      if (tv) {
        const typicalAvg =
          tv.low !== null && tv.high !== null
            ? (tv.low + tv.high + tv.close) / 3
            : null;
        return {
          currentPrice: tv.close,
          todayLow: tv.low,
          todayHigh: tv.high,
          week52Low: tv.week52Low,
          week52High: tv.week52High,
          open: tv.open,
          prevClose: tv.prevClose,
          volume: tv.volume,
          lowerCircuit: null,
          upperCircuit: null,
          vwap: tv.vwap ?? typicalAvg,
          vwapIsOfficial: tv.vwap !== null && tv.vwap > 0,
          source: "TradingView",
        };
      }
    }

    return fetchYahooPerformance(yahooSymbol);
  })();

  pendingPerf.set(perfKey, job);
  try {
    const perf = await job;
    if (perf) {
      if (perfCache.size >= MAX_CACHE_ENTRIES) {
        const oldest = perfCache.keys().next().value;
        if (oldest) perfCache.delete(oldest);
      }
      perfCache.set(perfKey, {
        data: perf,
        expiresAt: Date.now() + PERF_CACHE_DURATION,
      });
    }
    return perf;
  } finally {
    pendingPerf.delete(perfKey);
  }
}

export async function GET(request: Request) {
  let rlHeaders: HeadersInit | undefined;
  try {
    const { searchParams } = new URL(request.url);
    const symbol = (searchParams.get("symbol") || "NASDAQ:AAPL").toUpperCase();
    const rawRange = (searchParams.get("range") || "6mo").toLowerCase();
    const range = VALID_RANGES.has(rawRange) ? rawRange : "6mo";
    const rawInterval = (searchParams.get("interval") || "1d").toLowerCase();
    const interval = VALID_INTERVALS.has(rawInterval) ? rawInterval : "1d";
    const statsOnly = searchParams.get("statsOnly") === "1";
    const preferYahoo = searchParams.get("preferYahoo") === "1";

    if (!/^[A-Z0-9._:&!-]{1,30}$/.test(symbol)) {
      return NextResponse.json(
        { error: "Invalid chart symbol." },
        { status: 400 }
      );
    }

    const rl = await guardEndpointRateLimit(request, {
      rules: SECURITY_RATE_LIMIT_POLICIES.marketPublic,
      customMessage: "Chart data rate limit exceeded. Please retry shortly.",
    });
    if (!rl.ok) return rl.response;
    rlHeaders = rl.headers;

    const yahooSymbol = resolveYahooSymbol(symbol);

    if (statsOnly) {
      const performance = await getChartPerformance(
        symbol,
        yahooSymbol,
        preferYahoo
      );
      return applyRateLimitHeaders(
        NextResponse.json({
          symbol,
          yahooSymbol,
          performance,
          source: performance?.source || "",
        }),
        rl.headers
      );
    }

    const cacheKey = `${symbol}|${range}|${interval}`;
    const cached = cache.get(cacheKey);

    if (cached && cached.expiresAt > Date.now()) {
      const performance = await getChartPerformance(
        symbol,
        yahooSymbol,
        cached.data.source === "Yahoo Finance"
      );
      return applyRateLimitHeaders(
        NextResponse.json({ ...cached.data, performance }),
        rl.headers
      );
    }

    const requestPromise = pendingRequests.has(cacheKey)
      ? pendingRequests.get(cacheKey)!
      : (async (): Promise<CacheEntry["data"]> => {
          if (
            (resolveAngelIndiaToken(symbol) ??
              resolveAngelIndiaToken(yahooSymbol)) &&
            isAngelOneConfigured()
          ) {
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

    const isOwner = !pendingRequests.has(cacheKey);
    if (isOwner) {
      pendingRequests.set(cacheKey, requestPromise);
    }

    try {
      const result = await requestPromise;
      const performance = await getChartPerformance(
        symbol,
        yahooSymbol,
        result.source === "Yahoo Finance"
      );

      const enriched: CacheEntry["data"] = {
        ...result,
        performance,
      };

      if (isOwner) {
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
          data: enriched,
          expiresAt: Date.now() + ttl,
        });
      }

      return applyRateLimitHeaders(NextResponse.json(enriched), rl.headers);
    } finally {
      if (isOwner) {
        pendingRequests.delete(cacheKey);
      }
    }
  } catch (error) {
    return buildSanitizedErrorResponse(error, {
      fallbackMessage: "Unable to load historical chart data.",
      status: 502,
      headers: rlHeaders,
      logEvent: "api.chart.error",
    });
  }
}
