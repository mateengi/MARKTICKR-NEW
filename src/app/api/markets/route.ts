
import { SECURITY_RATE_LIMIT_POLICIES } from "@/lib/security/rateLimit";
import {
  applyRateLimitHeaders,
  buildSanitizedErrorResponse,
  guardEndpointRateLimit,
} from "@/lib/security/routeGuard";
import { fetchTradingViewQuotes } from "@/lib/tradingView";
import { NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const CACHE_DURATION = 30 * 1000;
const CHUNK_SIZE = 4;

type Stock = {
  symbol: string;
  name?: string;
  exchange?: string;
  price?: string;
  change?: string;
  percent_change?: string;
  currency?: string;
  sector?: string;
  marketCap?: number | null;
  error?: string;
};

type CachedStockEntry = {
  stock: Stock;
  expiresAt: number;
};

const SYMBOLS = [
  "AAPL",
  "MSFT",
  "NVDA",
  "AMZN",
  "TSLA",
  "META",
  "GOOGL",
  "AMD",
  "NFLX",
  "AVGO",
  "PLTR",
  "BRK.B",
  "JPM",
  "WMT",
  "COIN",
  "LLY",
  "V",
  "MA",
  "UNH",
  "XOM",
  "COST",
  "HD",
  "PG",
  "JNJ",
  "ORCL",
  "BAC",
  "KO",
  "PEP",
  "CSCO",
  "ADBE",
  "CRM",
  "INTC",
  "QCOM",
  "TXN",
  "MU",
  "AMAT",
  "INTU",
  "PANW",
  "CRWD",
  "ABNB",
  "UBER",
  "DIS",
  "NKE",
  "BA",
  "CAT",
  "GS",
  "MS",
  "CVX",
  "MCD",
  "PYPL",
];

const TV_TICKER_BY_SYMBOL: Record<string, string> = {
  AAPL: "NASDAQ:AAPL",
  MSFT: "NASDAQ:MSFT",
  NVDA: "NASDAQ:NVDA",
  AMZN: "NASDAQ:AMZN",
  TSLA: "NASDAQ:TSLA",
  META: "NASDAQ:META",
  GOOGL: "NASDAQ:GOOGL",
  AMD: "NASDAQ:AMD",
  NFLX: "NASDAQ:NFLX",
  AVGO: "NASDAQ:AVGO",
  PLTR: "NASDAQ:PLTR",
  "BRK.B": "NYSE:BRK.B",
  JPM: "NYSE:JPM",
  WMT: "NASDAQ:WMT",
  COIN: "NASDAQ:COIN",
  LLY: "NYSE:LLY",
  V: "NYSE:V",
  MA: "NYSE:MA",
  UNH: "NYSE:UNH",
  XOM: "NYSE:XOM",
  COST: "NASDAQ:COST",
  HD: "NYSE:HD",
  PG: "NYSE:PG",
  JNJ: "NYSE:JNJ",
  ORCL: "NYSE:ORCL",
  BAC: "NYSE:BAC",
  KO: "NYSE:KO",
  PEP: "NASDAQ:PEP",
  CSCO: "NASDAQ:CSCO",
  ADBE: "NASDAQ:ADBE",
  CRM: "NYSE:CRM",
  INTC: "NASDAQ:INTC",
  QCOM: "NASDAQ:QCOM",
  TXN: "NASDAQ:TXN",
  MU: "NASDAQ:MU",
  AMAT: "NASDAQ:AMAT",
  INTU: "NASDAQ:INTU",
  PANW: "NASDAQ:PANW",
  CRWD: "NASDAQ:CRWD",
  ABNB: "NASDAQ:ABNB",
  UBER: "NYSE:UBER",
  DIS: "NYSE:DIS",
  NKE: "NYSE:NKE",
  BA: "NYSE:BA",
  CAT: "NYSE:CAT",
  GS: "NYSE:GS",
  MS: "NYSE:MS",
  CVX: "NYSE:CVX",
  MCD: "NYSE:MCD",
  PYPL: "NASDAQ:PYPL",
};

const symbolCache = new Map<string, CachedStockEntry>();
let pendingRequest: Promise<Stock[]> | null = null;

async function fetchQuote(symbol: string, apiKey: string): Promise<Stock> {
  try {
    const url = new URL("https://api.twelvedata.com/quote");
    url.searchParams.set("symbol", symbol);
    url.searchParams.set("apikey", apiKey);

    const response = await fetch(url.toString(), {
      cache: "no-store",
      signal: AbortSignal.timeout(15000),
    });

    if (!response.ok) {
      return {
        symbol,
        error: `Data provider HTTP ${response.status}`,
      };
    }

    const data = await response.json();

    if (data.status === "error") {
      return {
        symbol,
        error: data.message || "Data unavailable",
      };
    }

    return {
      symbol,
      name: data.name,
      exchange: typeof data.exchange === "string" ? data.exchange : undefined,
      price: data.close,
      change: data.change,
      percent_change: data.percent_change,
      currency: data.currency,
    };
  } catch {
    return {
      symbol,
      error: "Unable to fetch stock data",
    };
  }
}

async function fetchYahooQuote(symbol: string): Promise<Stock> {
  try {
    const yahooSymbol = symbol.replace(".", "-");
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(
      yahooSymbol
    )}?interval=1d&range=2d`;

    const response = await fetch(url, {
      headers: {
        "User-Agent": "Mozilla/5.0 (compatible; MARKTICKR/1.0)",
      },
      cache: "no-store",
      signal: AbortSignal.timeout(15000),
    });

    if (!response.ok) {
      return {
        symbol,
        error: `Yahoo Finance HTTP ${response.status}`,
      };
    }

    const data = await response.json();
    const meta = data?.chart?.result?.[0]?.meta;
    const price = Number(meta?.regularMarketPrice);
    const prevClose = Number(meta?.chartPreviousClose);

    if (!meta || !Number.isFinite(price)) {
      return {
        symbol,
        error: "Data unavailable",
      };
    }

    const hasPrevClose = Number.isFinite(prevClose) && prevClose !== 0;
    const change = hasPrevClose ? price - prevClose : 0;
    const percentChange = hasPrevClose ? (change / prevClose) * 100 : 0;

    return {
      symbol,
      name:
        typeof meta.shortName === "string" && meta.shortName.trim()
          ? meta.shortName.trim()
          : symbol,
      exchange:
        typeof meta.fullExchangeName === "string"
          ? meta.fullExchangeName
          : typeof meta.exchangeName === "string"
            ? meta.exchangeName
            : undefined,
      price: String(price),
      change: String(change),
      percent_change: String(percentChange),
      currency: typeof meta.currency === "string" ? meta.currency : "USD",
    };
  } catch {
    return {
      symbol,
      error: "Unable to fetch stock data",
    };
  }
}

async function fetchQuoteWithFallback(
  symbol: string,
  twelveDataKey?: string
): Promise<Stock> {
  if (twelveDataKey) {
    const tdResult = await fetchQuote(symbol, twelveDataKey);
    if (!tdResult.error && tdResult.price) {
      return tdResult;
    }
  }

  return fetchYahooQuote(symbol);
}

async function fetchMarkets(): Promise<Stock[]> {
  const apiKey = process.env.TWELVE_DATA_API_KEY;

  const now = Date.now();
  const staleOrMissing = SYMBOLS.filter((symbol) => {
    const cached = symbolCache.get(symbol);
    return !cached || cached.expiresAt <= now;
  });

  if (staleOrMissing.length > 0) {
    const tvTickers = staleOrMissing.map(
      (s) => TV_TICKER_BY_SYMBOL[s] || `NASDAQ:${s}`
    );
    const tvMap = await fetchTradingViewQuotes(tvTickers);
    const remaining: string[] = [];
    const fetchedAt = Date.now();

    for (const symbol of staleOrMissing) {
      const tvTicker = TV_TICKER_BY_SYMBOL[symbol] || `NASDAQ:${symbol}`;
      const tv = tvMap.get(tvTicker);
      if (tv) {
        symbolCache.set(symbol, {
          stock: {
            symbol,
            name: tv.description || symbol,
            exchange: tv.exchange || tvTicker.split(":")[0],
            price: String(tv.close),
            change: String(tv.change),
            percent_change: String(tv.percentChange),
            currency: tv.currency || "USD",
            sector: tv.sector || undefined,
            marketCap: tv.marketCap,
          },
          expiresAt: fetchedAt + CACHE_DURATION,
        });
      } else {
        remaining.push(symbol);
      }
    }

    // Fallback only for any symbols not returned by TradingView (skip TwelveData on large batches to avoid free-tier rate limits)
    const fallbackApiKey = remaining.length <= 6 ? apiKey : undefined;
    for (let i = 0; i < remaining.length; i += CHUNK_SIZE) {
      const chunk = remaining.slice(i, i + CHUNK_SIZE);
      const chunkResults = await Promise.all(
        chunk.map((symbol) => fetchQuoteWithFallback(symbol, fallbackApiKey))
      );

      for (const stock of chunkResults) {
        if (!stock.error && stock.price) {
          symbolCache.set(stock.symbol, {
            stock,
            expiresAt: Date.now() + CACHE_DURATION,
          });
        }
      }
    }
  }

  return SYMBOLS.map((symbol) => {
    const cached = symbolCache.get(symbol);
    if (cached) {
      return cached.stock;
    }

    return {
      symbol,
      error: "Data unavailable",
    };
  });
}

export async function GET(request: Request) {
  const rl = await guardEndpointRateLimit(request, {
    rules: SECURITY_RATE_LIMIT_POLICIES.marketPublic,
    customMessage: "Market feed rate limit exceeded. Please retry shortly.",
  });
  if (!rl.ok) return rl.response;

  try {
    const now = Date.now();
    const allFresh = SYMBOLS.every((symbol) => {
      const cached = symbolCache.get(symbol);
      return cached && cached.expiresAt > now;
    });

    if (allFresh) {
      return applyRateLimitHeaders(
        NextResponse.json({
          markets: SYMBOLS.map((symbol) => symbolCache.get(symbol)!.stock),
          cached: true,
        }),
        rl.headers
      );
    }

    if (!pendingRequest) {
      pendingRequest = fetchMarkets();
    }

    try {
      const markets = await pendingRequest;

      return applyRateLimitHeaders(
        NextResponse.json({
          markets,
          cached: false,
        }),
        rl.headers
      );
    } finally {
      pendingRequest = null;
    }
  } catch (error) {
    if (symbolCache.size > 0) {
      return applyRateLimitHeaders(
        NextResponse.json({
          markets: SYMBOLS.map(
            (symbol) =>
              symbolCache.get(symbol)?.stock ?? {
                symbol,
                error: "Data unavailable",
              }
          ),
          cached: true,
          stale: true,
        }),
        rl.headers
      );
    }

    return buildSanitizedErrorResponse(error, {
      fallbackMessage: "Unable to fetch market data.",
      status: 500,
      headers: rl.headers,
      logEvent: "api.markets.error",
    });
  }
}
