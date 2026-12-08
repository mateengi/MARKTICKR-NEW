import { getYahooAuth } from "@/lib/quantModel";
import { NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const CACHE_DURATION = 5 * 60 * 1000;
const CHUNK_SIZE = 5;

export type IndiaIndex = {
  symbol: string;
  chartSymbol: string;
  name: string;
  price: number;
  change: number;
  percentChange: number;
  dayHigh: number | null;
  dayLow: number | null;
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
  source: string;
  marketLensPortal: string;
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
];

let cachedPayload: { data: IndiaMarketPayload; expiresAt: number } | null = null;
let pendingFetch: Promise<IndiaMarketPayload> | null = null;

function toNum(v: unknown): number | null {
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : null;
}

async function fetchChartFallback(symbol: string) {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(
    symbol
  )}?interval=1d&range=2d`;
  const res = await fetch(url, {
    headers: { "User-Agent": "Mozilla/5.0 (compatible; MARKTICKR/1.0)" },
    cache: "no-store",
    signal: AbortSignal.timeout(10000),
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
  };
}

async function fetchQuoteSummary(
  symbol: string,
  auth: { cookie: string; crumb: string } | null
) {
  if (!auth) return null;
  try {
    const url = `https://query2.finance.yahoo.com/v10/finance/quoteSummary/${encodeURIComponent(
      symbol
    )}?modules=price,summaryDetail,defaultKeyStatistics,financialData,assetProfile&crumb=${encodeURIComponent(
      auth.crumb
    )}`;
    const res = await fetch(url, {
      headers: {
        "User-Agent": "Mozilla/5.0",
        ...(auth.cookie ? { Cookie: auth.cookie } : {}),
      },
      cache: "no-store",
      signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) return null;
    const json = await res.json();
    return json?.quoteSummary?.result?.[0] ?? null;
  } catch {
    return null;
  }
}

async function fetchIndiaIndex(
  item: (typeof NSE_INDICES)[number],
  auth: { cookie: string; crumb: string } | null
): Promise<IndiaIndex | null> {
  const qs = await fetchQuoteSummary(item.symbol, auth);
  const priceObj = qs?.price;
  const sumObj = qs?.summaryDetail;

  const qsPrice = toNum(priceObj?.regularMarketPrice?.raw);
  if (qsPrice !== null) {
    const qsChange = toNum(priceObj?.regularMarketChange?.raw) ?? 0;
    const qsPctRaw = toNum(priceObj?.regularMarketChangePercent?.raw);
    return {
      symbol: item.symbol,
      chartSymbol: item.chartSymbol,
      name: item.name,
      price: qsPrice,
      change: qsChange,
      percentChange: qsPctRaw !== null ? qsPctRaw * 100 : 0,
      dayHigh: toNum(sumObj?.dayHigh?.raw),
      dayLow: toNum(sumObj?.dayLow?.raw),
    };
  }

  const fb = await fetchChartFallback(item.symbol);
  if (!fb) return null;
  return {
    symbol: item.symbol,
    chartSymbol: item.chartSymbol,
    name: item.name,
    price: fb.price,
    change: fb.change,
    percentChange: fb.percentChange,
    dayHigh: fb.dayHigh,
    dayLow: fb.dayLow,
  };
}

async function fetchIndiaStock(
  item: (typeof NSE_STOCKS)[number],
  auth: { cookie: string; crumb: string } | null
): Promise<IndiaStock | null> {
  const qs = await fetchQuoteSummary(item.yahooSymbol, auth);
  const p = qs?.price;
  const sd = qs?.summaryDetail;
  const ks = qs?.defaultKeyStatistics;
  const fd = qs?.financialData;
  const ap = qs?.assetProfile;

  let price = toNum(p?.regularMarketPrice?.raw);
  let change = toNum(p?.regularMarketChange?.raw) ?? 0;
  const pctRaw = toNum(p?.regularMarketChangePercent?.raw);
  let percentChange = pctRaw !== null ? pctRaw * 100 : 0;
  let fiftyTwoWeekHigh = toNum(sd?.fiftyTwoWeekHigh?.raw);
  let fiftyTwoWeekLow = toNum(sd?.fiftyTwoWeekLow?.raw);

  if (price === null) {
    const fb = await fetchChartFallback(item.yahooSymbol);
    if (!fb) return null;
    price = fb.price;
    change = fb.change;
    percentChange = fb.percentChange;
    fiftyTwoWeekHigh = fiftyTwoWeekHigh ?? fb.fiftyTwoWeekHigh;
    fiftyTwoWeekLow = fiftyTwoWeekLow ?? fb.fiftyTwoWeekLow;
  }

  const mktCapInr = toNum(p?.marketCap?.raw);
  const marketCapCr = mktCapInr !== null ? Math.round(mktCapInr / 1e7) : null;
  const pe = toNum(sd?.trailingPE?.raw);
  const pb = toNum(ks?.priceToBook?.raw);
  const eps = toNum(ks?.trailingEps?.raw);
  const divYieldRaw = toNum(sd?.dividendYield?.raw);
  const divYieldPct =
    divYieldRaw !== null ? Number((divYieldRaw * 100).toFixed(2)) : null;
  const roeRaw = toNum(fd?.returnOnEquity?.raw);
  const roePct = roeRaw !== null ? Number((roeRaw * 100).toFixed(1)) : null;
  const debtToEquity = toNum(fd?.debtToEquity?.raw);
  const fiftyDayAvg = toNum(sd?.fiftyDayAverage?.raw);
  const twoHundredDayAvg = toNum(sd?.twoHundredDayAverage?.raw);

  return {
    symbol: item.symbol,
    yahooSymbol: item.yahooSymbol,
    chartSymbol: `NSE:${item.symbol}`,
    name:
      typeof p?.shortName === "string" && p.shortName.trim()
        ? p.shortName.replace(/\s+LIMITED$/i, "").trim()
        : item.name,
    sector:
      typeof ap?.sector === "string" && ap.sector.trim()
        ? ap.sector.trim()
        : item.fallbackSector,
    price,
    change,
    percentChange,
    marketCapCr,
    pe: pe !== null ? Number(pe.toFixed(1)) : null,
    pb: pb !== null ? Number(pb.toFixed(2)) : null,
    eps: eps !== null ? Number(eps.toFixed(2)) : null,
    divYieldPct,
    roePct,
    debtToEquity:
      debtToEquity !== null ? Number(debtToEquity.toFixed(1)) : null,
    fiftyDayAvg,
    twoHundredDayAvg,
    fiftyTwoWeekHigh,
    fiftyTwoWeekLow,
    above50Dma: fiftyDayAvg !== null ? price >= fiftyDayAvg : false,
    above200Dma: twoHundredDayAvg !== null ? price >= twoHundredDayAvg : false,
  };
}

async function fetchAllIndiaMarketData(): Promise<IndiaMarketPayload> {
  const auth = await getYahooAuth(false);

  const indexResults = await Promise.all(
    NSE_INDICES.map((idx) => fetchIndiaIndex(idx, auth))
  );
  const indices = indexResults.filter((x): x is IndiaIndex => x !== null);

  const stocks: IndiaStock[] = [];
  for (let i = 0; i < NSE_STOCKS.length; i += CHUNK_SIZE) {
    const chunk = NSE_STOCKS.slice(i, i + CHUNK_SIZE);
    const results = await Promise.all(
      chunk.map((item) => fetchIndiaStock(item, auth))
    );
    for (const r of results) {
      if (r) stocks.push(r);
    }
  }

  return {
    indices,
    stocks,
    updatedAt: new Date().toISOString(),
    source: "NSE India Market Lens Screener (Live .NS Exchange Feed)",
    marketLensPortal: "https://marketlens.nseindia.com",
  };
}

export async function GET() {
  try {
    if (cachedPayload && Date.now() < cachedPayload.expiresAt) {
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
