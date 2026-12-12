import {
  ANGEL_BSE_TOKENS,
  fetchAngelOneQuotesByExchange,
  getLastAngelStatus,
  isAngelOneConfigured,
  NSE_EQUITY_UNIVERSE_COUNT,
  resolveAngelIndiaToken,
  searchAngelNseEquities,
  type AngelOneQuote,
} from "@/lib/angelOne";
import {
  getIndiaProviderHealthReport,
  recordProviderRequestOutcome,
  selectBestIndiaQuote,
  type IndiaProviderHealthReport,
  type IndiaProviderId,
  type ProviderCandidateQuote,
} from "@/lib/india/providerSelector";
import {
  hydrateIndiaFundamentals,
  type IndiaStaticFundamental,
} from "@/lib/india/fundamentals";
import {
  ALL_INDIA_INDICES,
  BSE_STOCKS,
  NSE_STOCKS,
} from "@/lib/india/universe";
import { getYahooAuth } from "@/lib/quantModel";
import {
  fetchUpstoxPrivateMarketQuotes,
  getLastUpstoxStatus,
  isUpstoxPrivateModeEnabled,
  type UpstoxQuote,
} from "@/lib/upstox";
import { SECURITY_RATE_LIMIT_POLICIES } from "@/lib/security/rateLimit";
import {
  applyRateLimitHeaders,
  buildSanitizedErrorResponse,
  checkAdminAuth,
  guardEndpointRateLimit,
} from "@/lib/security/routeGuard";
import { NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const CACHE_DURATION = 3 * 1000; // 3s coalesced live market cache

export type IndiaIndex = {
  symbol: string;
  chartSymbol: string;
  name: string;
  exchange?: "NSE" | "BSE";
  price: number;
  change: number;
  percentChange: number;
  dayHigh: number | null;
  dayLow: number | null;
  marketState?: string;
  sourceProvider?: IndiaProviderId;
  sourceTimestamp?: string | null;
};

export type IndiaStock = {
  symbol: string;
  yahooSymbol: string;
  chartSymbol: string;
  exchange?: "NSE" | "BSE";
  name: string;
  sector: string;
  price: number;
  change: number;
  percentChange: number;
  marketState?: string;
  dayHigh: number | null;
  dayLow: number | null;
  marketCapCr: number | null;
  pe: number | null;
  pb: number | null;
  eps: number | null;
  divYieldPct: number | null;
  rocePct?: number | null;
  roePct: number | null;
  debtToEquity: number | null;
  fiftyDayAvg: number | null;
  twoHundredDayAvg: number | null;
  fiftyTwoWeekHigh: number | null;
  fiftyTwoWeekLow: number | null;
  above50Dma: boolean;
  above200Dma: boolean;
  sourceProvider?: IndiaProviderId;
  sourceTimestamp?: string | null;
};

type IndiaMarketPayload = {
  indices: IndiaIndex[];
  stocks: IndiaStock[];
  updatedAt: string;
  marketState: string;
  provider: "upstox" | "angel_one" | "yahoo";
  angelStatus: string;
  upstoxStatus?: string;
  dataFreshness?:
    | "live_stream"
    | "initial_feed"
    | "rest_snapshot"
    | "cached"
    | "fallback";
  liveStreamConnected?: boolean;
  cached?: boolean;
  providerHealth?: IndiaProviderHealthReport;
  source: string;
  marketLensPortal: string;
  totalUniverse: number;
};

let cachedPayload: { data: IndiaMarketPayload; expiresAt: number } | null = null;
let pendingFetch: Promise<IndiaMarketPayload> | null = null;

function toNum(v: unknown): number | null {
  if (v === null || v === undefined) return null;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : null;
}

function getNseMarketState(): "REGULAR" | "CLOSED" {
  // IST is UTC + 5h30m; NSE regular session runs Mon-Fri 09:15-15:30 IST
  const ist = new Date(Date.now() + 330 * 60_000);
  const day = ist.getUTCDay();
  if (day === 0 || day === 6) return "CLOSED";
  const mins = ist.getUTCHours() * 60 + ist.getUTCMinutes();
  return mins >= 9 * 60 + 15 && mins <= 15 * 60 + 30 ? "REGULAR" : "CLOSED";
}

async function fetchChartQuote(symbol: string) {
  try {
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(
      symbol
    )}?interval=1m&range=1d`;
    const res = await fetch(url, {
      headers: { "User-Agent": "Mozilla/5.0 (compatible; MARKTICKR/1.0)" },
      cache: "no-store",
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return null;
    const json = await res.json();
    const meta = json?.chart?.result?.[0]?.meta;
    const price = toNum(meta?.regularMarketPrice);
    const prevClose = toNum(meta?.chartPreviousClose);
    if (price === null) return null;
    const change = prevClose !== null ? price - prevClose : 0;
    const percentChange =
      prevClose !== null && prevClose > 0 ? (change / prevClose) * 100 : 0;
    return {
      price,
      change,
      percentChange,
      open: toNum(meta?.regularMarketOpen),
      dayHigh: toNum(meta?.regularMarketDayHigh),
      dayLow: toNum(meta?.regularMarketDayLow),
      prevClose,
      volume: toNum(meta?.regularMarketVolume),
      fiftyTwoWeekHigh: toNum(meta?.fiftyTwoWeekHigh),
      fiftyTwoWeekLow: toNum(meta?.fiftyTwoWeekLow),
      sourceTimestampMs: (() => {
        const t = toNum(meta?.regularMarketTime);
        return t !== null && t > 0 ? t * 1000 : null;
      })(),
      marketState:
        typeof meta?.marketState === "string" ? meta.marketState : undefined,
    };
  } catch {
    return null;
  }
}

async function fetchBatchV7Quotes(
  symbols: string[]
): Promise<Map<string, Record<string, unknown>>> {
  const resultMap = new Map<string, Record<string, unknown>>();
  try {
    let auth = await getYahooAuth(false);
    if (!auth) return resultMap;

    const runBatch = async (cookie: string, crumb: string) => {
      const url = `https://query1.finance.yahoo.com/v7/finance/quote?symbols=${encodeURIComponent(
        symbols.join(",")
      )}&crumb=${encodeURIComponent(crumb)}`;
      return fetch(url, {
        headers: {
          "User-Agent": "Mozilla/5.0",
          ...(cookie ? { Cookie: cookie } : {}),
        },
        cache: "no-store",
        signal: AbortSignal.timeout(8000),
      });
    };

    let res = await runBatch(auth.cookie, auth.crumb);
    if (res.status === 401) {
      auth = await getYahooAuth(true);
      if (!auth) return resultMap;
      res = await runBatch(auth.cookie, auth.crumb);
    }

    if (!res.ok) return resultMap;
    const json = await res.json();
    const items = json?.quoteResponse?.result;
    if (Array.isArray(items)) {
      for (const item of items) {
        if (item && typeof item.symbol === "string") {
          resultMap.set(item.symbol.toUpperCase(), item as Record<string, unknown>);
        }
      }
    }
  } catch {
    // Fallback handled cleanly per-symbol via fetchChartQuote
  }
  return resultMap;
}

async function resolveIndiaStockRow(
  item: {
    yahooSymbol: string;
    symbol: string;
    name: string;
    fallbackSector: string;
    exchange?: "NSE" | "BSE";
  },
  angelQuotes: Map<string, AngelOneQuote>,
  batchQuotes: Map<string, Record<string, unknown>>,
  upstoxQuotes: Map<string, UpstoxQuote>,
  screenerMap: Map<string, IndiaStaticFundamental>,
  latencies: {
    upstoxMs: number | null;
    angelMs: number | null;
    yahooMs: number | null;
  }
): Promise<{
  stock: IndiaStock | null;
  selectedProvider: IndiaProviderId | null;
  sourceTimestampMs: number | null;
}> {
  const exchange: "NSE" | "BSE" =
    item.exchange ??
    (item.yahooSymbol.toUpperCase().endsWith(".BO") ? "BSE" : "NSE");
  const angelResolved = resolveAngelIndiaToken(item.yahooSymbol);
  const token = angelResolved?.token ?? null;
  const uq =
    upstoxQuotes.get(item.yahooSymbol.toUpperCase()) ??
    (exchange === "NSE" ? upstoxQuotes.get(item.symbol.toUpperCase()) : undefined);
  const aq = token ? angelQuotes.get(token) : undefined;
  const q = batchQuotes.get(item.yahooSymbol.toUpperCase());
  const sf =
    screenerMap.get(item.yahooSymbol.toUpperCase()) ??
    screenerMap.get(`${item.symbol.toUpperCase()}.NS`);

  const candidates: ProviderCandidateQuote[] = [];
  const expectedByProvider: Partial<Record<IndiaProviderId, string[]>> = {};

  if (uq) {
    const uqTs = Date.parse(uq.timestamp);
    const providerId: IndiaProviderId =
      uq.freshness === "live_stream" || uq.freshness === "initial_feed"
        ? "upstox_ws"
        : "upstox_rest";
    expectedByProvider[providerId] = [uq.instrumentKey];
    candidates.push({
      provider: providerId,
      sourceType:
        providerId === "upstox_ws" ? "websocket_tick" : "rest_snapshot",
      symbol: item.symbol,
      instrumentId: uq.instrumentKey,
      ltp: uq.ltp,
      open: uq.open,
      high: uq.high,
      low: uq.low,
      prevClose: uq.prevClose,
      netChange: uq.netChange,
      percentChange: uq.percentChange,
      volume: uq.volume,
      week52High: uq.week52High,
      week52Low: uq.week52Low,
      sourceTimestampMs: Number.isFinite(uqTs) && uqTs > 0 ? uqTs : null,
      marketState:
        typeof q?.marketState === "string"
          ? q.marketState
          : getNseMarketState(),
      latencyMs: latencies.upstoxMs,
    });
  }

  if (aq) {
    if (token) expectedByProvider.angel_one = [token];
    candidates.push({
      provider: "angel_one",
      sourceType: "exchange_rest",
      symbol: item.symbol,
      instrumentId: aq.symbolToken,
      ltp: aq.ltp,
      open: aq.open,
      high: aq.high,
      low: aq.low,
      prevClose: aq.close,
      netChange: aq.netChange,
      percentChange: aq.percentChange,
      volume: aq.volume,
      week52High: aq.week52High,
      week52Low: aq.week52Low,
      sourceTimestampMs: aq.sourceTimestampMs ?? null,
      marketState:
        typeof q?.marketState === "string"
          ? q.marketState
          : getNseMarketState(),
      latencyMs: latencies.angelMs,
    });
  }

  const yahooLtp = toNum(q?.regularMarketPrice);
  if (yahooLtp !== null) {
    const yahooTsRaw = toNum(q?.regularMarketTime);
    expectedByProvider.yahoo = [item.yahooSymbol];
    candidates.push({
      provider: "yahoo",
      sourceType: "delayed_poll",
      symbol: item.symbol,
      instrumentId: item.yahooSymbol,
      ltp: yahooLtp,
      open: toNum(q?.regularMarketOpen),
      high: toNum(q?.regularMarketDayHigh),
      low: toNum(q?.regularMarketDayLow),
      prevClose: toNum(q?.regularMarketPreviousClose),
      netChange: toNum(q?.regularMarketChange) ?? 0,
      percentChange: toNum(q?.regularMarketChangePercent) ?? 0,
      volume: toNum(q?.regularMarketVolume),
      week52High: toNum(q?.fiftyTwoWeekHigh),
      week52Low: toNum(q?.fiftyTwoWeekLow),
      sourceTimestampMs:
        yahooTsRaw !== null && yahooTsRaw > 0 ? yahooTsRaw * 1000 : null,
      marketState: typeof q?.marketState === "string" ? q.marketState : undefined,
      latencyMs: latencies.yahooMs,
    });
  }

  let selected = selectBestIndiaQuote(item.symbol, candidates, {
    expectedInstrumentIdsByProvider: expectedByProvider,
  }).quote;

  if (!selected) {
    const fbStart = Date.now();
    const fb = await fetchChartQuote(item.yahooSymbol);
    const fbLatency = Date.now() - fbStart;
    recordProviderRequestOutcome({
      provider: "yahoo",
      ok: Boolean(fb),
      latencyMs: fbLatency,
      errorCode: fb ? undefined : "yahoo_chart_unavailable",
    });
    if (!fb) {
      return { stock: null, selectedProvider: null, sourceTimestampMs: null };
    }
    selected = selectBestIndiaQuote(
      item.symbol,
      [
        {
          provider: "yahoo",
          sourceType: "delayed_poll",
          symbol: item.symbol,
          instrumentId: item.yahooSymbol,
          ltp: fb.price,
          open: fb.open,
          high: fb.dayHigh,
          low: fb.dayLow,
          prevClose: fb.prevClose,
          netChange: fb.change,
          percentChange: fb.percentChange,
          volume: fb.volume,
          week52High: fb.fiftyTwoWeekHigh,
          week52Low: fb.fiftyTwoWeekLow,
          sourceTimestampMs: fb.sourceTimestampMs,
          marketState: fb.marketState,
          latencyMs: fbLatency,
        },
      ],
      { expectedInstrumentIdsByProvider: { yahoo: [item.yahooSymbol] } }
    ).quote;
    if (!selected) {
      return { stock: null, selectedProvider: null, sourceTimestampMs: null };
    }
  }

  const price = selected.ltp;
  const change = selected.netChange;
  const percentChange = selected.percentChange;
  const dayHigh = selected.high;
  const dayLow = selected.low;
  const fiftyTwoWeekHigh =
    selected.week52High ?? toNum(q?.fiftyTwoWeekHigh) ?? sf?.week52High ?? null;
  const fiftyTwoWeekLow =
    selected.week52Low ?? toNum(q?.fiftyTwoWeekLow) ?? sf?.week52Low ?? null;
  const marketState = selected.marketState;

  const mktCapRaw = toNum(q?.marketCap);
  const marketCapCr =
    sf?.marketCapCr ?? (mktCapRaw !== null ? Math.round(mktCapRaw / 1e7) : null);
  const pe = sf?.pe ?? toNum(q?.trailingPE);
  const livePbFromBook =
    sf?.bookValue !== null && sf?.bookValue !== undefined && sf.bookValue > 0 && price > 0
      ? Number((price / sf.bookValue).toFixed(2))
      : null;
  const pb = livePbFromBook ?? toNum(q?.priceToBook);
  const eps =
    toNum(q?.epsTrailingTwelveMonths) ??
    (pe !== null && pe > 0 && price > 0 ? Number((price / pe).toFixed(2)) : null);
  const fiftyDayAvg = sf?.fiftyDayAvg ?? toNum(q?.fiftyDayAverage);
  const twoHundredDayAvg = sf?.twoHundredDayAvg ?? toNum(q?.twoHundredDayAverage);

  const trailDivRaw = toNum(q?.trailingAnnualDividendYield);
  const v7DivYield =
    trailDivRaw !== null && trailDivRaw > 0
      ? Number((trailDivRaw * 100).toFixed(2))
      : null;
  const divYieldPct = sf?.divYieldPct ?? v7DivYield;

  const derivedRoe =
    eps !== null && pb !== null && price > 0
      ? Number((((eps * pb) / price) * 100).toFixed(1))
      : null;
  const roePct = sf?.roePct ?? derivedRoe;
  const rocePct = sf?.rocePct ?? null;

  return {
    stock: {
      symbol: item.symbol,
      yahooSymbol: item.yahooSymbol,
      chartSymbol: `${exchange}:${item.symbol}`,
      exchange,
      name:
        typeof q?.shortName === "string" && q.shortName.trim()
          ? q.shortName.replace(/\s+(LIMITED|LTD\.?)$/i, "").trim()
          : item.name,
      sector: item.fallbackSector,
      price,
      change,
      percentChange,
      marketState,
      dayHigh,
      dayLow,
      marketCapCr,
      pe: pe !== null ? Number(pe.toFixed(1)) : null,
      pb: pb !== null ? Number(pb.toFixed(2)) : null,
      eps: eps !== null ? Number(eps.toFixed(2)) : null,
      divYieldPct,
      rocePct,
      roePct,
      debtToEquity: sf?.debtToEquity ?? null,
      fiftyDayAvg,
      twoHundredDayAvg,
      fiftyTwoWeekHigh,
      fiftyTwoWeekLow,
      above50Dma: fiftyDayAvg !== null ? price >= fiftyDayAvg : false,
      above200Dma: twoHundredDayAvg !== null ? price >= twoHundredDayAvg : false,
      sourceProvider: selected.provider,
      sourceTimestamp:
        selected.sourceTimestampMs !== null
          ? new Date(selected.sourceTimestampMs).toISOString()
          : null,
    },
    selectedProvider: selected.provider,
    sourceTimestampMs: selected.sourceTimestampMs,
  };
}

function findUncoveredAfterUpstox(
  symbols: string[],
  upstoxQuotes: Map<string, UpstoxQuote>
): string[] {
  return symbols.filter((sym) => {
    const upper = sym.toUpperCase();
    if (upstoxQuotes.has(upper)) return false;
    if (upper.endsWith(".NS")) {
      return !upstoxQuotes.has(upper.slice(0, -3));
    }
    return true;
  });
}

function findUncoveredIndiaSymbols(
  symbols: string[],
  upstoxQuotes: Map<string, UpstoxQuote>,
  angelQuotes: Map<string, AngelOneQuote>
): string[] {
  return symbols.filter((sym) => {
    const upper = sym.toUpperCase();
    const hasUpstox =
      upstoxQuotes.has(upper) ||
      (upper.endsWith(".NS") && upstoxQuotes.has(upper.slice(0, -3)));
    const resolved = resolveAngelIndiaToken(sym);
    const hasAngel = Boolean(resolved && angelQuotes.has(resolved.token));
    return !hasUpstox && !hasAngel;
  });
}

async function fetchAllIndiaMarketData(
  forceRefresh = false
): Promise<IndiaMarketPayload> {
  const allStocksUniverse = [...NSE_STOCKS, ...BSE_STOCKS];
  const allSymbols = [
    ...ALL_INDIA_INDICES.map((i) => i.symbol),
    ...allStocksUniverse.map((s) => s.yahooSymbol),
  ];

  // Deduplicate Screener fundamental lookups by base company ticker (.NS covers shared BSE peers cleanly)
  const uniqueScreenerSymbols: string[] = [];
  const seenBaseSlugs = new Set<string>();
  for (const s of allStocksUniverse) {
    const bare = s.symbol.toUpperCase();
    if (!seenBaseSlugs.has(bare)) {
      seenBaseSlugs.add(bare);
      uniqueScreenerSymbols.push(s.yahooSymbol);
    }
  }

  const upstoxPrivateEnabled = isUpstoxPrivateModeEnabled();
  const upstoxStart = Date.now();
  const screenerFundamentalsPromise = hydrateIndiaFundamentals(
    uniqueScreenerSymbols,
    { priorityCount: 16, syncBudgetMs: 2400 }
  );

  let yahooMs: number | null = null;
  let upstoxMs: number | null = null;
  let angelMs: number | null = null;

  const upstoxResult = upstoxPrivateEnabled
    ? await fetchUpstoxPrivateMarketQuotes(allSymbols, {
        preferStream: true,
        forceRestRefresh: forceRefresh,
      }).then((res) => {
        upstoxMs = Date.now() - upstoxStart;
        const wsHit =
          res.freshness === "live_stream" || res.freshness === "initial_feed";
        if (res.streamConnected || wsHit) {
          recordProviderRequestOutcome({
            provider: "upstox_ws",
            ok: wsHit || res.streamConnected,
            latencyMs: upstoxMs,
            connected: res.streamConnected,
          });
        }
        if (res.freshness === "rest_snapshot" || !res.streamConnected) {
          recordProviderRequestOutcome({
            provider: "upstox_rest",
            ok: res.quotesBySymbol.size > 0,
            latencyMs: upstoxMs,
            errorCode: res.quotesBySymbol.size > 0 ? undefined : res.status,
          });
        }
        return res;
      })
    : {
        enabled: false,
        quotesBySymbol: new Map<string, UpstoxQuote>(),
        freshness: "unavailable" as const,
        streamConnected: false,
        status: getLastUpstoxStatus(),
      };

  const upstoxQuotes = upstoxResult.quotesBySymbol;

  // Call Angel One only when Upstox is disabled (production) or left symbols uncovered
  const missingAfterUpstox = findUncoveredAfterUpstox(allSymbols, upstoxQuotes);
  const missingNseTokens: string[] = [];
  const missingBseTokens: string[] = [];
  for (const s of missingAfterUpstox) {
    const resolved = resolveAngelIndiaToken(s);
    if (!resolved) continue;
    if (resolved.exchange === "BSE") {
      missingBseTokens.push(resolved.token);
    } else {
      missingNseTokens.push(resolved.token);
    }
  }

  let angelQuotes = new Map<string, AngelOneQuote>();
  if (
    (missingNseTokens.length > 0 || missingBseTokens.length > 0) &&
    isAngelOneConfigured()
  ) {
    const angelStart = Date.now();
    angelQuotes = await fetchAngelOneQuotesByExchange({
      NSE: missingNseTokens,
      BSE: missingBseTokens,
    });
    angelMs = Date.now() - angelStart;
    recordProviderRequestOutcome({
      provider: "angel_one",
      ok: angelQuotes.size > 0,
      latencyMs: angelMs,
      errorCode: angelQuotes.size > 0 ? undefined : getLastAngelStatus(),
    });
  }

  // Skip Yahoo Finance quotes whenever Upstox or Angel One already cover the symbol
  const missingYahooSymbols = findUncoveredIndiaSymbols(
    allSymbols,
    upstoxQuotes,
    angelQuotes
  );
  let batchQuotes = new Map<string, Record<string, unknown>>();
  if (missingYahooSymbols.length > 0) {
    const yahooStart = Date.now();
    batchQuotes = await fetchBatchV7Quotes(missingYahooSymbols);
    yahooMs = Date.now() - yahooStart;
    recordProviderRequestOutcome({
      provider: "yahoo",
      ok: batchQuotes.size > 0,
      latencyMs: yahooMs,
      errorCode: batchQuotes.size > 0 ? undefined : "yahoo_batch_empty",
    });
  }

  const screenerMap = await screenerFundamentalsPromise;

  const selectedProviderCounts: Record<IndiaProviderId, number> = {
    upstox_ws: 0,
    upstox_rest: 0,
    angel_one: 0,
    yahoo: 0,
  };
  let newestSourceTimestampMs: number | null = null;

  const indexResults = await Promise.all(
    ALL_INDIA_INDICES.map(async (idx): Promise<IndiaIndex | null> => {
      const angelResolved = resolveAngelIndiaToken(idx.symbol);
      const token = angelResolved?.token ?? null;
      const uq = upstoxQuotes.get(idx.symbol.toUpperCase());
      const aq = token ? angelQuotes.get(token) : undefined;
      const q = batchQuotes.get(idx.symbol.toUpperCase());

      const idxCandidates: ProviderCandidateQuote[] = [];
      const expectedByProvider: Partial<Record<IndiaProviderId, string[]>> = {};

      if (uq) {
        const uqTs = Date.parse(uq.timestamp);
        const providerId: IndiaProviderId =
          uq.freshness === "live_stream" || uq.freshness === "initial_feed"
            ? "upstox_ws"
            : "upstox_rest";
        expectedByProvider[providerId] = [uq.instrumentKey];
        idxCandidates.push({
          provider: providerId,
          sourceType:
            providerId === "upstox_ws" ? "websocket_tick" : "rest_snapshot",
          symbol: idx.symbol,
          instrumentId: uq.instrumentKey,
          ltp: uq.ltp,
          open: uq.open,
          high: uq.high,
          low: uq.low,
          prevClose: uq.prevClose,
          netChange: uq.netChange,
          percentChange: uq.percentChange,
          volume: uq.volume,
          sourceTimestampMs: Number.isFinite(uqTs) && uqTs > 0 ? uqTs : null,
          marketState:
            typeof q?.marketState === "string"
              ? q.marketState
              : getNseMarketState(),
          latencyMs: upstoxMs,
        });
      }

      if (aq) {
        if (token) expectedByProvider.angel_one = [token];
        idxCandidates.push({
          provider: "angel_one",
          sourceType: "exchange_rest",
          symbol: idx.symbol,
          instrumentId: aq.symbolToken,
          ltp: aq.ltp,
          open: aq.open,
          high: aq.high,
          low: aq.low,
          prevClose: aq.close,
          netChange: aq.netChange,
          percentChange: aq.percentChange,
          volume: aq.volume,
          sourceTimestampMs: aq.sourceTimestampMs ?? null,
          marketState:
            typeof q?.marketState === "string"
              ? q.marketState
              : getNseMarketState(),
          latencyMs: angelMs,
        });
      }

      const qPrice = toNum(q?.regularMarketPrice);
      if (qPrice !== null) {
        const yahooTsRaw = toNum(q?.regularMarketTime);
        expectedByProvider.yahoo = [idx.symbol];
        idxCandidates.push({
          provider: "yahoo",
          sourceType: "delayed_poll",
          symbol: idx.symbol,
          instrumentId: idx.symbol,
          ltp: qPrice,
          open: toNum(q?.regularMarketOpen),
          high: toNum(q?.regularMarketDayHigh),
          low: toNum(q?.regularMarketDayLow),
          prevClose: toNum(q?.regularMarketPreviousClose),
          netChange: toNum(q?.regularMarketChange) ?? 0,
          percentChange: toNum(q?.regularMarketChangePercent) ?? 0,
          volume: toNum(q?.regularMarketVolume),
          sourceTimestampMs:
            yahooTsRaw !== null && yahooTsRaw > 0 ? yahooTsRaw * 1000 : null,
          marketState:
            typeof q?.marketState === "string" ? q.marketState : undefined,
          latencyMs: yahooMs,
        });
      }

      let chosen = selectBestIndiaQuote(idx.symbol, idxCandidates, {
        expectedInstrumentIdsByProvider: expectedByProvider,
      }).quote;

      if (!chosen) {
        const fbStart = Date.now();
        const fb = await fetchChartQuote(idx.symbol);
        if (!fb) return null;
        chosen = selectBestIndiaQuote(
          idx.symbol,
          [
            {
              provider: "yahoo",
              sourceType: "delayed_poll",
              symbol: idx.symbol,
              instrumentId: idx.symbol,
              ltp: fb.price,
              open: fb.open,
              high: fb.dayHigh,
              low: fb.dayLow,
              prevClose: fb.prevClose,
              netChange: fb.change,
              percentChange: fb.percentChange,
              volume: fb.volume,
              sourceTimestampMs: fb.sourceTimestampMs,
              marketState: fb.marketState,
              latencyMs: Date.now() - fbStart,
            },
          ],
          { expectedInstrumentIdsByProvider: { yahoo: [idx.symbol] } }
        ).quote;
        if (!chosen) return null;
      }

      selectedProviderCounts[chosen.provider] += 1;
      if (
        chosen.sourceTimestampMs !== null &&
        (newestSourceTimestampMs === null ||
          chosen.sourceTimestampMs > newestSourceTimestampMs)
      ) {
        newestSourceTimestampMs = chosen.sourceTimestampMs;
      }

      return {
        symbol: idx.symbol,
        chartSymbol: idx.chartSymbol,
        name: idx.name,
        exchange: idx.exchange ?? "NSE",
        price: chosen.ltp,
        change: chosen.netChange,
        percentChange: chosen.percentChange,
        dayHigh: chosen.high,
        dayLow: chosen.low,
        marketState: chosen.marketState,
        sourceProvider: chosen.provider,
        sourceTimestamp:
          chosen.sourceTimestampMs !== null
            ? new Date(chosen.sourceTimestampMs).toISOString()
            : null,
      };
    })
  );
  const indices = indexResults.filter((x): x is IndiaIndex => x !== null);

  const stockOutcomes = await Promise.all(
    allStocksUniverse.map((item) =>
      resolveIndiaStockRow(
        item,
        angelQuotes,
        batchQuotes,
        upstoxQuotes,
        screenerMap,
        {
          upstoxMs,
          angelMs,
          yahooMs,
        }
      )
    )
  );
  const stocks: IndiaStock[] = [];
  for (const outcome of stockOutcomes) {
    if (outcome.stock) {
      stocks.push(outcome.stock);
      if (outcome.selectedProvider) {
        selectedProviderCounts[outcome.selectedProvider] += 1;
      }
      if (
        outcome.sourceTimestampMs !== null &&
        (newestSourceTimestampMs === null ||
          outcome.sourceTimestampMs > newestSourceTimestampMs)
      ) {
        newestSourceTimestampMs = outcome.sourceTimestampMs;
      }
    }
  }

  const overallState =
    indices[0]?.marketState || stocks[0]?.marketState || "LIVE";

  const activeDetailedProvider: IndiaProviderId | "none" =
    (Object.entries(selectedProviderCounts) as Array<[IndiaProviderId, number]>)
      .sort((a, b) => b[1] - a[1])
      .find(([, count]) => count > 0)?.[0] ?? "none";

  const provider: IndiaMarketPayload["provider"] =
    activeDetailedProvider === "upstox_ws" ||
    activeDetailedProvider === "upstox_rest"
      ? "upstox"
      : activeDetailedProvider === "angel_one"
        ? "angel_one"
        : "yahoo";

  const dataFreshness: IndiaMarketPayload["dataFreshness"] =
    activeDetailedProvider === "upstox_ws"
      ? upstoxResult.freshness === "live_stream"
        ? "live_stream"
        : "initial_feed"
      : activeDetailedProvider === "upstox_rest"
        ? "rest_snapshot"
        : "fallback";

  const providerHealth = getIndiaProviderHealthReport(activeDetailedProvider);

  return {
    indices,
    stocks,
    updatedAt:
      newestSourceTimestampMs !== null
        ? new Date(newestSourceTimestampMs).toISOString()
        : new Date().toISOString(),
    marketState: overallState,
    provider,
    angelStatus: getLastAngelStatus(),
    ...(upstoxPrivateEnabled
      ? {
          upstoxStatus: upstoxResult.status,
          dataFreshness,
          liveStreamConnected: upstoxResult.streamConnected,
        }
      : { dataFreshness }),
    cached: false,
    providerHealth,
    source:
      activeDetailedProvider === "upstox_ws"
        ? "Upstox Feed V3 WebSocket (Private Dev) · NSE & BSE"
        : activeDetailedProvider === "upstox_rest"
          ? "Upstox V3 REST Snapshot (Private Dev) · NSE & BSE"
          : provider === "angel_one"
            ? "Angel One SmartAPI (Live NSE & BSE Exchange Feed)"
            : "Indian Market Feed (NSE & BSE)",
    marketLensPortal: "https://marketlens.nseindia.com",
    totalUniverse: NSE_EQUITY_UNIVERSE_COUNT,
  };
}

async function searchAllIndiaStocks(rawQuery: string) {
  const normalizedQ = rawQuery.trim().toUpperCase();
  const explicitBse = normalizedQ.startsWith("BSE:") || normalizedQ.endsWith(".BO");
  const explicitNse = normalizedQ.startsWith("NSE:") || normalizedQ.endsWith(".NS");
  const bareQuery = normalizedQ
    .replace(/^(NSE|BSE):/, "")
    .replace(/\.(NS|BO)$/, "");

  const nseMatches = explicitBse ? [] : searchAngelNseEquities(bareQuery, 10);
  const bseMatches = explicitNse
    ? []
    : Object.entries(ANGEL_BSE_TOKENS)
        .filter(([k]) => !k.startsWith("^") && !k.startsWith("BSE:") && k.includes(bareQuery))
        .slice(0, 6)
        .map(([ticker, token]) => ({ ticker, token }));

  const searchItems: Array<{
    yahooSymbol: string;
    symbol: string;
    name: string;
    fallbackSector: string;
    exchange: "NSE" | "BSE";
  }> = [
    ...nseMatches.map((m) => ({
      yahooSymbol: `${m.ticker}.NS`,
      symbol: m.ticker,
      name: m.ticker,
      fallbackSector: "NSE Equity",
      exchange: "NSE" as const,
    })),
    ...bseMatches.map((m) => ({
      yahooSymbol: `${m.ticker}.BO`,
      symbol: m.ticker,
      name: m.ticker,
      fallbackSector: "BSE Equity",
      exchange: "BSE" as const,
    })),
  ].slice(0, 14);

  if (searchItems.length === 0) {
    return {
      results: [] as IndiaStock[],
      totalUniverse: NSE_EQUITY_UNIVERSE_COUNT,
      provider: isUpstoxPrivateModeEnabled()
        ? "upstox"
        : isAngelOneConfigured()
          ? "angel_one"
          : "yahoo",
    };
  }

  const yahooSymbols = searchItems.map((m) => m.yahooSymbol);

  const upstoxSearchResult = isUpstoxPrivateModeEnabled()
    ? await fetchUpstoxPrivateMarketQuotes(yahooSymbols, { preferStream: false })
    : {
        enabled: false,
        quotesBySymbol: new Map<string, UpstoxQuote>(),
        freshness: "unavailable" as const,
        streamConnected: false,
        status: getLastUpstoxStatus(),
      };

  const uniqueSearchScreenerSymbols = Array.from(
    new Set(searchItems.map((m) => `${m.symbol}.NS`))
  );
  const searchScreenerPromise = hydrateIndiaFundamentals(
    uniqueSearchScreenerSymbols,
    {
      priorityCount: Math.min(uniqueSearchScreenerSymbols.length, 10),
      syncBudgetMs: 1800,
    }
  );

  const missingSearchAfterUpstox = findUncoveredAfterUpstox(
    yahooSymbols,
    upstoxSearchResult.quotesBySymbol
  );
  const missingSearchNse: string[] = [];
  const missingSearchBse: string[] = [];
  for (const sym of missingSearchAfterUpstox) {
    const resolved = resolveAngelIndiaToken(sym);
    if (!resolved) continue;
    if (resolved.exchange === "BSE") missingSearchBse.push(resolved.token);
    else missingSearchNse.push(resolved.token);
  }

  const angelQuotes =
    (missingSearchNse.length > 0 || missingSearchBse.length > 0) &&
    isAngelOneConfigured()
      ? await fetchAngelOneQuotesByExchange({
          NSE: missingSearchNse,
          BSE: missingSearchBse,
        })
      : new Map<string, AngelOneQuote>();

  const missingSearchSymbols = findUncoveredIndiaSymbols(
    yahooSymbols,
    upstoxSearchResult.quotesBySymbol,
    angelQuotes
  );
  const [batchQuotes, searchScreenerMap] = await Promise.all([
    missingSearchSymbols.length > 0
      ? fetchBatchV7Quotes(missingSearchSymbols)
      : Promise.resolve(new Map<string, Record<string, unknown>>()),
    searchScreenerPromise,
  ]);

  const rows = await Promise.all(
    searchItems.map((item) =>
      resolveIndiaStockRow(
        item,
        angelQuotes,
        batchQuotes,
        upstoxSearchResult.quotesBySymbol,
        searchScreenerMap,
        { upstoxMs: null, angelMs: null, yahooMs: null }
      )
    )
  );

  const stocks: IndiaStock[] = [];
  const counts: Record<IndiaProviderId, number> = {
    upstox_ws: 0,
    upstox_rest: 0,
    angel_one: 0,
    yahoo: 0,
  };
  for (const r of rows) {
    if (r.stock) {
      stocks.push(r.stock);
      if (r.selectedProvider) counts[r.selectedProvider] += 1;
    }
  }

  const provider =
    counts.upstox_ws + counts.upstox_rest > 0
      ? "upstox"
      : counts.angel_one > 0
        ? "angel_one"
        : "yahoo";

  return {
    results: stocks,
    totalUniverse: NSE_EQUITY_UNIVERSE_COUNT,
    provider,
  };
}

export async function GET(request: Request) {
  let rlHeaders: HeadersInit | undefined;
  try {
    const { searchParams } = new URL(request.url);
    const searchQuery = (searchParams.get("q") || "").trim();
    const forceRefresh = searchParams.get("refresh") === "1";

    const isAdmin = forceRefresh && checkAdminAuth(request).authenticated;
    const rl = await guardEndpointRateLimit(request, {
      rules:
        forceRefresh && !isAdmin
          ? SECURITY_RATE_LIMIT_POLICIES.refreshIndia
          : SECURITY_RATE_LIMIT_POLICIES.marketPublic,
      customMessage: forceRefresh
        ? "Indian market refresh rate limit exceeded. Please retry shortly."
        : "Indian market data rate limit exceeded. Please retry shortly.",
    });
    if (!rl.ok) return rl.response;
    rlHeaders = rl.headers;

    if (searchQuery.length >= 2) {
      const searchResult = await searchAllIndiaStocks(searchQuery);
      return applyRateLimitHeaders(NextResponse.json(searchResult), rl.headers);
    }

    if (!forceRefresh && cachedPayload && Date.now() < cachedPayload.expiresAt) {
      return applyRateLimitHeaders(
        NextResponse.json({
          ...cachedPayload.data,
          cached: true,
          dataFreshness: "cached",
        }),
        rl.headers
      );
    }

    if (!pendingFetch) {
      pendingFetch = fetchAllIndiaMarketData(forceRefresh).finally(() => {
        pendingFetch = null;
      });
    }

    const payload = await pendingFetch;
    if (payload.stocks.length > 0 || payload.indices.length > 0) {
      cachedPayload = {
        data: payload,
        expiresAt: Date.now() + CACHE_DURATION,
      };
    }

    return applyRateLimitHeaders(NextResponse.json(payload), rl.headers);
  } catch (error) {
    return buildSanitizedErrorResponse(error, {
      fallbackMessage: "Failed to fetch NSE India market data.",
      status: 500,
      headers: rlHeaders,
      logEvent: "api.india.error",
    });
  }
}
