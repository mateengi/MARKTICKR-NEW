import {
  fetchAngelOneNseQuotes,
  getLastAngelStatus,
  isAngelOneConfigured,
  NSE_EQUITY_UNIVERSE_COUNT,
  resolveAngelNseToken,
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
import { getYahooAuth } from "@/lib/quantModel";
import {
  fetchUpstoxPrivateMarketQuotes,
  getLastUpstoxStatus,
  isUpstoxPrivateModeEnabled,
  type UpstoxQuote,
} from "@/lib/upstox";
import { NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const CACHE_DURATION = 15 * 1000; // 15s live market cache
const FUNDAMENTALS_TTL = 30 * 60 * 1000; // 30m cache for static debt/equity & exact ROE

export type IndiaIndex = {
  symbol: string;
  chartSymbol: string;
  name: string;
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

const NSE_INDICES: Array<{ symbol: string; chartSymbol: string; name: string }> = [
  { symbol: "^NSEI", chartSymbol: "NSE:NIFTY", name: "NIFTY 50" },
  { symbol: "^NSEBANK", chartSymbol: "NSE:BANKNIFTY", name: "NIFTY BANK" },
  { symbol: "^CNXIT", chartSymbol: "NSE:CNXIT", name: "NIFTY IT" },
  { symbol: "^CNXAUTO", chartSymbol: "NSE:CNXAUTO", name: "NIFTY AUTO" },
  { symbol: "^CNXPHARMA", chartSymbol: "NSE:CNXPHARMA", name: "NIFTY PHARMA" },
];

const NSE_STOCKS: Array<{
  yahooSymbol: string;
  symbol: string;
  name: string;
  fallbackSector: string;
}> = [
  { yahooSymbol: "RELIANCE.NS", symbol: "RELIANCE", name: "Reliance Industries", fallbackSector: "Energy" },
  { yahooSymbol: "TCS.NS", symbol: "TCS", name: "Tata Consultancy Services", fallbackSector: "Technology" },
  { yahooSymbol: "HDFCBANK.NS", symbol: "HDFCBANK", name: "HDFC Bank", fallbackSector: "Financial Services" },
  { yahooSymbol: "ICICIBANK.NS", symbol: "ICICIBANK", name: "ICICI Bank", fallbackSector: "Financial Services" },
  { yahooSymbol: "INFY.NS", symbol: "INFY", name: "Infosys", fallbackSector: "Technology" },
  { yahooSymbol: "BHARTIARTL.NS", symbol: "BHARTIARTL", name: "Bharti Airtel", fallbackSector: "Communication Services" },
  { yahooSymbol: "SBIN.NS", symbol: "SBIN", name: "State Bank of India", fallbackSector: "Financial Services" },
  { yahooSymbol: "ITC.NS", symbol: "ITC", name: "ITC Limited", fallbackSector: "Consumer Defensive" },
  { yahooSymbol: "LT.NS", symbol: "LT", name: "Larsen & Toubro", fallbackSector: "Industrials" },
  { yahooSymbol: "HINDUNILVR.NS", symbol: "HINDUNILVR", name: "Hindustan Unilever", fallbackSector: "Consumer Defensive" },
  { yahooSymbol: "BAJFINANCE.NS", symbol: "BAJFINANCE", name: "Bajaj Finance", fallbackSector: "Financial Services" },
  { yahooSymbol: "SUNPHARMA.NS", symbol: "SUNPHARMA", name: "Sun Pharma", fallbackSector: "Healthcare" },
  { yahooSymbol: "MARUTI.NS", symbol: "MARUTI", name: "Maruti Suzuki", fallbackSector: "Consumer Cyclical" },
  { yahooSymbol: "AXISBANK.NS", symbol: "AXISBANK", name: "Axis Bank", fallbackSector: "Financial Services" },
  { yahooSymbol: "WIPRO.NS", symbol: "WIPRO", name: "Wipro Limited", fallbackSector: "Technology" },
  { yahooSymbol: "TATASTEEL.NS", symbol: "TATASTEEL", name: "Tata Steel", fallbackSector: "Basic Materials" },
  { yahooSymbol: "ONGC.NS", symbol: "ONGC", name: "Oil & Natural Gas Corp", fallbackSector: "Energy" },
  { yahooSymbol: "NTPC.NS", symbol: "NTPC", name: "NTPC Limited", fallbackSector: "Utilities" },
  { yahooSymbol: "M&M.NS", symbol: "M&M", name: "Mahindra & Mahindra", fallbackSector: "Consumer Cyclical" },
  { yahooSymbol: "HCLTECH.NS", symbol: "HCLTECH", name: "HCL Technologies", fallbackSector: "Technology" },
  { yahooSymbol: "KOTAKBANK.NS", symbol: "KOTAKBANK", name: "Kotak Mahindra Bank", fallbackSector: "Financial Services" },
  { yahooSymbol: "TITAN.NS", symbol: "TITAN", name: "Titan Company", fallbackSector: "Consumer Cyclical" },
  { yahooSymbol: "ULTRACEMCO.NS", symbol: "ULTRACEMCO", name: "UltraTech Cement", fallbackSector: "Basic Materials" },
  { yahooSymbol: "ASIANPAINT.NS", symbol: "ASIANPAINT", name: "Asian Paints", fallbackSector: "Basic Materials" },
  { yahooSymbol: "POWERGRID.NS", symbol: "POWERGRID", name: "Power Grid Corp", fallbackSector: "Utilities" },
  { yahooSymbol: "BAJAJFINSV.NS", symbol: "BAJAJFINSV", name: "Bajaj Finserv", fallbackSector: "Financial Services" },
  { yahooSymbol: "COALINDIA.NS", symbol: "COALINDIA", name: "Coal India", fallbackSector: "Energy" },
  { yahooSymbol: "ADANIENT.NS", symbol: "ADANIENT", name: "Adani Enterprises", fallbackSector: "Industrials" },
  { yahooSymbol: "ADANIPORTS.NS", symbol: "ADANIPORTS", name: "Adani Ports & SEZ", fallbackSector: "Industrials" },
  { yahooSymbol: "JSWSTEEL.NS", symbol: "JSWSTEEL", name: "JSW Steel", fallbackSector: "Basic Materials" },
  { yahooSymbol: "GRASIM.NS", symbol: "GRASIM", name: "Grasim Industries", fallbackSector: "Basic Materials" },
  { yahooSymbol: "TECHM.NS", symbol: "TECHM", name: "Tech Mahindra", fallbackSector: "Technology" },
  { yahooSymbol: "HINDALCO.NS", symbol: "HINDALCO", name: "Hindalco Industries", fallbackSector: "Basic Materials" },
  { yahooSymbol: "NESTLEIND.NS", symbol: "NESTLEIND", name: "Nestle India", fallbackSector: "Consumer Defensive" },
  { yahooSymbol: "TRENT.NS", symbol: "TRENT", name: "Trent Limited", fallbackSector: "Consumer Cyclical" },
  { yahooSymbol: "BEL.NS", symbol: "BEL", name: "Bharat Electronics", fallbackSector: "Industrials" },
  { yahooSymbol: "INDIGO.NS", symbol: "INDIGO", name: "InterGlobe Aviation", fallbackSector: "Industrials" },
  { yahooSymbol: "ETERNAL.NS", symbol: "ETERNAL", name: "Eternal Limited", fallbackSector: "Consumer Cyclical" },
  { yahooSymbol: "JIOFIN.NS", symbol: "JIOFIN", name: "Jio Financial Services", fallbackSector: "Financial Services" },
  { yahooSymbol: "CIPLA.NS", symbol: "CIPLA", name: "Cipla Limited", fallbackSector: "Healthcare" },
  { yahooSymbol: "DRREDDY.NS", symbol: "DRREDDY", name: "Dr. Reddy's Labs", fallbackSector: "Healthcare" },
  { yahooSymbol: "EICHERMOT.NS", symbol: "EICHERMOT", name: "Eicher Motors", fallbackSector: "Consumer Cyclical" },
  { yahooSymbol: "APOLLOHOSP.NS", symbol: "APOLLOHOSP", name: "Apollo Hospitals", fallbackSector: "Healthcare" },
  { yahooSymbol: "SBILIFE.NS", symbol: "SBILIFE", name: "SBI Life Insurance", fallbackSector: "Financial Services" },
  { yahooSymbol: "HDFCLIFE.NS", symbol: "HDFCLIFE", name: "HDFC Life Insurance", fallbackSector: "Financial Services" },
  { yahooSymbol: "SHRIRAMFIN.NS", symbol: "SHRIRAMFIN", name: "Shriram Finance", fallbackSector: "Financial Services" },
  { yahooSymbol: "TATACONSUM.NS", symbol: "TATACONSUM", name: "Tata Consumer Products", fallbackSector: "Consumer Defensive" },
  { yahooSymbol: "TMPV.NS", symbol: "TMPV", name: "Tata Motors PV", fallbackSector: "Consumer Cyclical" },
  { yahooSymbol: "BAJAJ-AUTO.NS", symbol: "BAJAJ-AUTO", name: "Bajaj Auto", fallbackSector: "Consumer Cyclical" },
  { yahooSymbol: "MAXHEALTH.NS", symbol: "MAXHEALTH", name: "Max Healthcare", fallbackSector: "Healthcare" },
];

type StaticFundamental = {
  sector?: string;
  roePct?: number | null;
  debtToEquity?: number | null;
  divYieldPct?: number | null;
  expiresAt: number;
};

let cachedPayload: { data: IndiaMarketPayload; expiresAt: number } | null = null;
let pendingFetch: Promise<IndiaMarketPayload> | null = null;
const fundamentalsCache = new Map<string, StaticFundamental>();

function toNum(v: unknown): number | null {
  if (v === null || v === undefined) return null;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : null;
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

async function warmStaticFundamentals(
  symbolsToWarm: string[],
  auth: { cookie: string; crumb: string } | null
) {
  if (!auth || symbolsToWarm.length === 0) return;
  const now = Date.now();
  const stale = symbolsToWarm.filter((s) => {
    const cached = fundamentalsCache.get(s);
    return !cached || now >= cached.expiresAt;
  });
  if (stale.length === 0) return;

  // Warm up to 10 symbols per batch to avoid Yahoo throttling on 50-stock cold start
  for (let i = 0; i < stale.length; i += 10) {
    const chunk = stale.slice(i, i + 10);
    await Promise.all(
      chunk.map(async (sym) => {
        try {
          const url = `https://query2.finance.yahoo.com/v10/finance/quoteSummary/${encodeURIComponent(
            sym
          )}?modules=summaryDetail,financialData,assetProfile&crumb=${encodeURIComponent(
            auth.crumb
          )}`;
          const res = await fetch(url, {
            headers: {
              "User-Agent": "Mozilla/5.0",
              ...(auth.cookie ? { Cookie: auth.cookie } : {}),
            },
            cache: "no-store",
            signal: AbortSignal.timeout(4500),
          });
          if (!res.ok) return;
          const json = await res.json();
          const r = json?.quoteSummary?.result?.[0];
          if (!r) return;
          const roeRaw = toNum(r?.financialData?.returnOnEquity?.raw);
          const deRaw = toNum(r?.financialData?.debtToEquity?.raw);
          const divRaw = toNum(r?.summaryDetail?.dividendYield?.raw);
          const sector =
            typeof r?.assetProfile?.sector === "string"
              ? r.assetProfile.sector.trim()
              : undefined;
          fundamentalsCache.set(sym, {
            sector,
            roePct: roeRaw !== null ? Number((roeRaw * 100).toFixed(1)) : null,
            debtToEquity: deRaw !== null ? Number(deRaw.toFixed(1)) : null,
            divYieldPct:
              divRaw !== null ? Number((divRaw * 100).toFixed(2)) : null,
            expiresAt: Date.now() + FUNDAMENTALS_TTL,
          });
        } catch {
          // Non-blocking enrichment
        }
      })
    );
  }
}

async function resolveIndiaStockRow(
  item: {
    yahooSymbol: string;
    symbol: string;
    name: string;
    fallbackSector: string;
  },
  angelQuotes: Map<string, AngelOneQuote>,
  batchQuotes: Map<string, Record<string, unknown>>,
  upstoxQuotes: Map<string, UpstoxQuote>,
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
  const token = resolveAngelNseToken(item.yahooSymbol);
  const uq =
    upstoxQuotes.get(item.symbol.toUpperCase()) ??
    upstoxQuotes.get(item.yahooSymbol.toUpperCase());
  const aq = token ? angelQuotes.get(token) : undefined;
  const q = batchQuotes.get(item.yahooSymbol.toUpperCase());
  const fund = fundamentalsCache.get(item.yahooSymbol);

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
      marketState: typeof q?.marketState === "string" ? q.marketState : "REGULAR",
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
      marketState: typeof q?.marketState === "string" ? q.marketState : "REGULAR",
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
    selected.week52High ?? toNum(q?.fiftyTwoWeekHigh);
  const fiftyTwoWeekLow = selected.week52Low ?? toNum(q?.fiftyTwoWeekLow);
  const marketState = selected.marketState;

  const mktCapRaw = toNum(q?.marketCap);
  const marketCapCr =
    mktCapRaw !== null ? Math.round(mktCapRaw / 1e7) : null;
  const pe = toNum(q?.trailingPE);
  const pb = toNum(q?.priceToBook);
  const eps = toNum(q?.epsTrailingTwelveMonths);
  const fiftyDayAvg = toNum(q?.fiftyDayAverage);
  const twoHundredDayAvg = toNum(q?.twoHundredDayAverage);

  const trailDivRaw = toNum(q?.trailingAnnualDividendYield);
  const v7DivYield =
    trailDivRaw !== null && trailDivRaw > 0
      ? Number((trailDivRaw * 100).toFixed(2))
      : null;
  const divYieldPct = fund?.divYieldPct ?? v7DivYield;

  const derivedRoe =
    eps !== null && pb !== null && price > 0
      ? Number((((eps * pb) / price) * 100).toFixed(1))
      : null;
  const roePct = fund?.roePct ?? derivedRoe;

  return {
    stock: {
      symbol: item.symbol,
      yahooSymbol: item.yahooSymbol,
      chartSymbol: `NSE:${item.symbol}`,
      name:
        typeof q?.shortName === "string" && q.shortName.trim()
          ? q.shortName.replace(/\s+(LIMITED|LTD\.?)$/i, "").trim()
          : item.name,
      sector: fund?.sector || item.fallbackSector,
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
      roePct,
      debtToEquity: fund?.debtToEquity ?? null,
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

async function fetchAllIndiaMarketData(
  forceRefresh = false
): Promise<IndiaMarketPayload> {
  const allSymbols = [
    ...NSE_INDICES.map((i) => i.symbol),
    ...NSE_STOCKS.map((s) => s.yahooSymbol),
  ];

  const allTokens = allSymbols
    .map((s) => resolveAngelNseToken(s))
    .filter((t): t is string => Boolean(t));

  const upstoxPrivateEnabled = isUpstoxPrivateModeEnabled();
  const yahooStart = Date.now();
  const upstoxStart = Date.now();
  const angelStart = Date.now();

  let yahooMs: number | null = null;
  let upstoxMs: number | null = null;
  let angelMs: number | null = null;

  const [auth, batchQuotes, upstoxResult, angelQuotes] = await Promise.all([
    getYahooAuth(false),
    fetchBatchV7Quotes(allSymbols).then((m) => {
      yahooMs = Date.now() - yahooStart;
      recordProviderRequestOutcome({
        provider: "yahoo",
        ok: m.size > 0,
        latencyMs: yahooMs,
        errorCode: m.size > 0 ? undefined : "yahoo_batch_empty",
      });
      return m;
    }),
    upstoxPrivateEnabled
      ? fetchUpstoxPrivateMarketQuotes(allSymbols, {
          preferStream: true,
          forceRestRefresh: forceRefresh,
        }).then((res) => {
          upstoxMs = Date.now() - upstoxStart;
          const wsHit = res.freshness === "live_stream" || res.freshness === "initial_feed";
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
      : Promise.resolve({
          enabled: false,
          quotesBySymbol: new Map<string, UpstoxQuote>(),
          freshness: "unavailable" as const,
          streamConnected: false,
          status: getLastUpstoxStatus(),
        }),
    isAngelOneConfigured()
      ? fetchAngelOneNseQuotes(allTokens).then((m) => {
          angelMs = Date.now() - angelStart;
          recordProviderRequestOutcome({
            provider: "angel_one",
            ok: m.size > 0,
            latencyMs: angelMs,
            errorCode: m.size > 0 ? undefined : getLastAngelStatus(),
          });
          return m;
        })
      : Promise.resolve(new Map<string, AngelOneQuote>()),
  ]);

  const upstoxQuotes = upstoxResult.quotesBySymbol;

  await warmStaticFundamentals(
    NSE_STOCKS.map((s) => s.yahooSymbol),
    auth
  );

  const selectedProviderCounts: Record<IndiaProviderId, number> = {
    upstox_ws: 0,
    upstox_rest: 0,
    angel_one: 0,
    yahoo: 0,
  };
  let newestSourceTimestampMs: number | null = null;

  const indexResults = await Promise.all(
    NSE_INDICES.map(async (idx): Promise<IndiaIndex | null> => {
      const token = resolveAngelNseToken(idx.symbol);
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
            typeof q?.marketState === "string" ? q.marketState : "REGULAR",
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
            typeof q?.marketState === "string" ? q.marketState : "REGULAR",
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
    NSE_STOCKS.map((item) =>
      resolveIndiaStockRow(item, angelQuotes, batchQuotes, upstoxQuotes, {
        upstoxMs,
        angelMs,
        yahooMs,
      })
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
        ? "Upstox Feed V3 WebSocket (Private Dev) + Market Lens"
        : activeDetailedProvider === "upstox_rest"
          ? "Upstox V3 REST Snapshot (Private Dev) + Market Lens"
          : provider === "angel_one"
            ? "Angel One SmartAPI (Live NSE Exchange Feed) + Market Lens"
            : "NSE India Feed (Yahoo Finance + Market Lens)",
    marketLensPortal: "https://marketlens.nseindia.com",
    totalUniverse: NSE_EQUITY_UNIVERSE_COUNT,
  };
}

async function searchAllNseStocks(rawQuery: string) {
  const matches = searchAngelNseEquities(rawQuery, 12);
  if (matches.length === 0) {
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

  const yahooSymbols = matches.map((m) => `${m.ticker}.NS`);
  const tokens = matches.map((m) => m.token);

  const [batchQuotes, upstoxSearchResult, angelQuotes] = await Promise.all([
    fetchBatchV7Quotes(yahooSymbols),
    isUpstoxPrivateModeEnabled()
      ? fetchUpstoxPrivateMarketQuotes(yahooSymbols, { preferStream: false })
      : Promise.resolve({
          enabled: false,
          quotesBySymbol: new Map<string, UpstoxQuote>(),
          freshness: "unavailable" as const,
          streamConnected: false,
          status: getLastUpstoxStatus(),
        }),
    isAngelOneConfigured()
      ? fetchAngelOneNseQuotes(tokens)
      : Promise.resolve(new Map<string, AngelOneQuote>()),
  ]);

  const rows = await Promise.all(
    matches.map((m) =>
      resolveIndiaStockRow(
        {
          yahooSymbol: `${m.ticker}.NS`,
          symbol: m.ticker,
          name: m.ticker,
          fallbackSector: "NSE Equity",
        },
        angelQuotes,
        batchQuotes,
        upstoxSearchResult.quotesBySymbol,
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
  try {
    const { searchParams } = new URL(request.url);
    const searchQuery = (searchParams.get("q") || "").trim();
    if (searchQuery.length >= 2) {
      const searchResult = await searchAllNseStocks(searchQuery);
      return NextResponse.json(searchResult);
    }

    const forceRefresh = searchParams.get("refresh") === "1";

    if (!forceRefresh && cachedPayload && Date.now() < cachedPayload.expiresAt) {
      return NextResponse.json({
        ...cachedPayload.data,
        cached: true,
        dataFreshness: "cached",
      });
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

    return NextResponse.json(payload);
  } catch {
    return NextResponse.json(
      { error: "Failed to fetch NSE India market data." },
      { status: 500 }
    );
  }
}
