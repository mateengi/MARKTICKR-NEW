import {
  fetchAngelOneNseQuotes,
  getLastAngelStatus,
  isAngelOneConfigured,
  NSE_EQUITY_UNIVERSE_COUNT,
  resolveAngelNseToken,
  searchAngelNseEquities,
  type AngelOneQuote,
} from "@/lib/angelOne";
import { getYahooAuth } from "@/lib/quantModel";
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
};

type IndiaMarketPayload = {
  indices: IndiaIndex[];
  stocks: IndiaStock[];
  updatedAt: string;
  marketState: string;
  provider: "angel_one" | "yahoo";
  angelStatus: string;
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
      dayHigh: toNum(meta?.regularMarketDayHigh),
      dayLow: toNum(meta?.regularMarketDayLow),
      fiftyTwoWeekHigh: toNum(meta?.fiftyTwoWeekHigh),
      fiftyTwoWeekLow: toNum(meta?.fiftyTwoWeekLow),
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
  batchQuotes: Map<string, Record<string, unknown>>
): Promise<IndiaStock | null> {
  const token = resolveAngelNseToken(item.yahooSymbol);
  const aq = token ? angelQuotes.get(token) : undefined;
  const q = batchQuotes.get(item.yahooSymbol.toUpperCase());
  const fund = fundamentalsCache.get(item.yahooSymbol);

  let price = aq?.ltp ?? toNum(q?.regularMarketPrice);
  let change = aq ? aq.netChange : (toNum(q?.regularMarketChange) ?? 0);
  let percentChange = aq
    ? aq.percentChange
    : (toNum(q?.regularMarketChangePercent) ?? 0);
  let dayHigh = aq?.high ?? toNum(q?.regularMarketDayHigh);
  let dayLow = aq?.low ?? toNum(q?.regularMarketDayLow);
  let fiftyTwoWeekHigh = aq?.week52High ?? toNum(q?.fiftyTwoWeekHigh);
  let fiftyTwoWeekLow = aq?.week52Low ?? toNum(q?.fiftyTwoWeekLow);
  let marketState =
    typeof q?.marketState === "string"
      ? q.marketState
      : aq
        ? "REGULAR"
        : undefined;

  if (price === null) {
    const fb = await fetchChartQuote(item.yahooSymbol);
    if (!fb) return null;
    price = fb.price;
    change = fb.change;
    percentChange = fb.percentChange;
    dayHigh = dayHigh ?? fb.dayHigh;
    dayLow = dayLow ?? fb.dayLow;
    fiftyTwoWeekHigh = fiftyTwoWeekHigh ?? fb.fiftyTwoWeekHigh;
    fiftyTwoWeekLow = fiftyTwoWeekLow ?? fb.fiftyTwoWeekLow;
    marketState = marketState ?? fb.marketState;
  }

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
  };
}

async function fetchAllIndiaMarketData(): Promise<IndiaMarketPayload> {
  const allSymbols = [
    ...NSE_INDICES.map((i) => i.symbol),
    ...NSE_STOCKS.map((s) => s.yahooSymbol),
  ];

  const allTokens = allSymbols
    .map((s) => resolveAngelNseToken(s))
    .filter((t): t is string => Boolean(t));

  const [auth, batchQuotes, angelQuotes] = await Promise.all([
    getYahooAuth(false),
    fetchBatchV7Quotes(allSymbols),
    isAngelOneConfigured()
      ? fetchAngelOneNseQuotes(allTokens)
      : Promise.resolve(new Map()),
  ]);

  const usingAngel = angelQuotes.size > 0;

  await warmStaticFundamentals(
    NSE_STOCKS.map((s) => s.yahooSymbol),
    auth
  );

  const indexResults = await Promise.all(
    NSE_INDICES.map(async (idx): Promise<IndiaIndex | null> => {
      const token = resolveAngelNseToken(idx.symbol);
      const aq = token ? angelQuotes.get(token) : undefined;
      const q = batchQuotes.get(idx.symbol.toUpperCase());

      if (aq) {
        return {
          symbol: idx.symbol,
          chartSymbol: idx.chartSymbol,
          name: idx.name,
          price: aq.ltp,
          change: aq.netChange,
          percentChange: aq.percentChange,
          dayHigh: aq.high ?? toNum(q?.regularMarketDayHigh),
          dayLow: aq.low ?? toNum(q?.regularMarketDayLow),
          marketState:
            typeof q?.marketState === "string" ? q.marketState : "REGULAR",
        };
      }

      const qPrice = toNum(q?.regularMarketPrice);
      if (qPrice !== null) {
        return {
          symbol: idx.symbol,
          chartSymbol: idx.chartSymbol,
          name: idx.name,
          price: qPrice,
          change: toNum(q?.regularMarketChange) ?? 0,
          percentChange: toNum(q?.regularMarketChangePercent) ?? 0,
          dayHigh: toNum(q?.regularMarketDayHigh),
          dayLow: toNum(q?.regularMarketDayLow),
          marketState:
            typeof q?.marketState === "string" ? q.marketState : undefined,
        };
      }
      const fb = await fetchChartQuote(idx.symbol);
      if (!fb) return null;
      return {
        symbol: idx.symbol,
        chartSymbol: idx.chartSymbol,
        name: idx.name,
        price: fb.price,
        change: fb.change,
        percentChange: fb.percentChange,
        dayHigh: fb.dayHigh,
        dayLow: fb.dayLow,
        marketState: fb.marketState,
      };
    })
  );
  const indices = indexResults.filter((x): x is IndiaIndex => x !== null);

  const stockResults = await Promise.all(
    NSE_STOCKS.map((item) =>
      resolveIndiaStockRow(item, angelQuotes, batchQuotes)
    )
  );
  const stocks = stockResults.filter((x): x is IndiaStock => x !== null);

  const overallState =
    indices[0]?.marketState || stocks[0]?.marketState || "LIVE";

  return {
    indices,
    stocks,
    updatedAt: new Date().toISOString(),
    marketState: overallState,
    provider: usingAngel ? "angel_one" : "yahoo",
    angelStatus: getLastAngelStatus(),
    source: usingAngel
      ? "Angel One SmartAPI (Live NSE Exchange Feed) + Market Lens"
      : "NSE India Live Feed (Yahoo Finance Batch + Market Lens)",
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
      provider: isAngelOneConfigured() ? "angel_one" : "yahoo",
    };
  }

  const yahooSymbols = matches.map((m) => `${m.ticker}.NS`);
  const tokens = matches.map((m) => m.token);

  const [batchQuotes, angelQuotes] = await Promise.all([
    fetchBatchV7Quotes(yahooSymbols),
    isAngelOneConfigured()
      ? fetchAngelOneNseQuotes(tokens)
      : Promise.resolve(new Map()),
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
        batchQuotes
      )
    )
  );

  return {
    results: rows.filter((x): x is IndiaStock => x !== null),
    totalUniverse: NSE_EQUITY_UNIVERSE_COUNT,
    provider: angelQuotes.size > 0 ? "angel_one" : "yahoo",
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
      return NextResponse.json(cachedPayload.data);
    }

    if (!pendingFetch) {
      pendingFetch = fetchAllIndiaMarketData().finally(() => {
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
