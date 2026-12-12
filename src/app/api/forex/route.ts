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

export type ForexPair = {
  symbol: string;
  yahooSymbol: string;
  chartSymbol: string;
  name: string;
  base: string;
  quote: string;
  decimals: number;
  price?: string;
  change?: string;
  percent_change?: string;
  error?: string;
};

type ForexSpec = Omit<
  ForexPair,
  "price" | "change" | "percent_change" | "error"
>;

const FOREX_PAIRS: ForexSpec[] = [
  {
    symbol: "EUR/USD",
    yahooSymbol: "EURUSD=X",
    chartSymbol: "FX:EURUSD",
    name: "Euro / US Dollar",
    base: "EUR",
    quote: "USD",
    decimals: 4,
  },
  {
    symbol: "GBP/USD",
    yahooSymbol: "GBPUSD=X",
    chartSymbol: "FX:GBPUSD",
    name: "British Pound / US Dollar",
    base: "GBP",
    quote: "USD",
    decimals: 4,
  },
  {
    symbol: "USD/INR",
    yahooSymbol: "USDINR=X",
    chartSymbol: "FX_IDC:USDINR",
    name: "US Dollar / Indian Rupee",
    base: "USD",
    quote: "INR",
    decimals: 3,
  },
  {
    symbol: "USD/JPY",
    yahooSymbol: "USDJPY=X",
    chartSymbol: "FX:USDJPY",
    name: "US Dollar / Japanese Yen",
    base: "USD",
    quote: "JPY",
    decimals: 3,
  },
  {
    symbol: "USD/CAD",
    yahooSymbol: "USDCAD=X",
    chartSymbol: "FX:USDCAD",
    name: "US Dollar / Canadian Dollar",
    base: "USD",
    quote: "CAD",
    decimals: 4,
  },
  {
    symbol: "AUD/USD",
    yahooSymbol: "AUDUSD=X",
    chartSymbol: "FX:AUDUSD",
    name: "Australian Dollar / US Dollar",
    base: "AUD",
    quote: "USD",
    decimals: 4,
  },
  {
    symbol: "USD/CHF",
    yahooSymbol: "USDCHF=X",
    chartSymbol: "FX:USDCHF",
    name: "US Dollar / Swiss Franc",
    base: "USD",
    quote: "CHF",
    decimals: 4,
  },
  {
    symbol: "USD/CNY",
    yahooSymbol: "USDCNY=X",
    chartSymbol: "FX:USDCNY",
    name: "US Dollar / Chinese Yuan",
    base: "USD",
    quote: "CNY",
    decimals: 4,
  },
  {
    symbol: "USD/AED",
    yahooSymbol: "USDAED=X",
    chartSymbol: "FX_IDC:USDAED",
    name: "US Dollar / UAE Dirham",
    base: "USD",
    quote: "AED",
    decimals: 4,
  },
  {
    symbol: "USD/SGD",
    yahooSymbol: "USDSGD=X",
    chartSymbol: "FX:USDSGD",
    name: "US Dollar / Singapore Dollar",
    base: "USD",
    quote: "SGD",
    decimals: 4,
  },
];

type CachedForex = {
  pairs: ForexPair[];
  usdRates: Record<string, number>;
  source: string;
};

let cachedForex: CachedForex | null = null;
let lastUpdated = 0;
let pendingRequest: Promise<CachedForex> | null = null;

async function fetchForexPair(spec: ForexSpec): Promise<ForexPair> {
  try {
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(
      spec.yahooSymbol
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
        ...spec,
        error: `Data provider HTTP ${response.status}`,
      };
    }

    const data = await response.json();
    const meta = data?.chart?.result?.[0]?.meta;
    const price = Number(meta?.regularMarketPrice);
    const prevClose = Number(meta?.chartPreviousClose);

    if (!meta || !Number.isFinite(price)) {
      return {
        ...spec,
        error: "Exchange rate unavailable",
      };
    }

    const hasPrevClose = Number.isFinite(prevClose) && prevClose !== 0;
    const change = hasPrevClose ? price - prevClose : 0;
    const percentChange = hasPrevClose ? (change / prevClose) * 100 : 0;

    return {
      ...spec,
      price: String(price),
      change: String(change),
      percent_change: String(percentChange),
    };
  } catch {
    return {
      ...spec,
      error: "Unable to fetch exchange rate",
    };
  }
}

function buildUsdRates(pairs: ForexPair[]): Record<string, number> {
  const rates: Record<string, number> = { USD: 1 };

  for (const pair of pairs) {
    const rate = Number(pair.price);
    if (pair.error || !Number.isFinite(rate) || rate <= 0) continue;

    if (pair.base === "USD") {
      rates[pair.quote] = rate;
    } else if (pair.quote === "USD") {
      rates[pair.base] = 1 / rate;
    }
  }

  return rates;
}

async function fetchForex(): Promise<CachedForex> {
  const tvMap = await fetchTradingViewQuotes(
    FOREX_PAIRS.map((spec) => spec.chartSymbol)
  );
  let tvHits = 0;

  const pairs = await Promise.all(
    FOREX_PAIRS.map(async (spec): Promise<ForexPair> => {
      const tv = tvMap.get(spec.chartSymbol);
      if (tv) {
        tvHits++;
        return {
          ...spec,
          price: String(tv.close),
          change: String(tv.change),
          percent_change: String(tv.percentChange),
        };
      }
      return fetchForexPair(spec);
    })
  );

  return {
    pairs,
    usdRates: buildUsdRates(pairs),
    source:
      tvHits === FOREX_PAIRS.length
        ? "TradingView"
        : tvHits > 0
          ? "TradingView / Yahoo Fallback"
          : "Yahoo Finance",
  };
}

export async function GET(request: Request) {
  const rl = await guardEndpointRateLimit(request, {
    rules: SECURITY_RATE_LIMIT_POLICIES.marketPublic,
    customMessage: "Forex feed rate limit exceeded. Please retry shortly.",
  });
  if (!rl.ok) return rl.response;

  try {
    const now = Date.now();

    if (cachedForex && now - lastUpdated < CACHE_DURATION) {
      return applyRateLimitHeaders(
        NextResponse.json({
          pairs: cachedForex.pairs,
          usdRates: cachedForex.usdRates,
          cached: true,
          source: cachedForex.source,
        }),
        rl.headers
      );
    }

    if (!pendingRequest) {
      pendingRequest = fetchForex();
    }

    try {
      const result = await pendingRequest;
      const successful = result.pairs.filter((item) => !item.error);

      if (successful.length > 0) {
        cachedForex = result;
        lastUpdated = Date.now();
      }

      return applyRateLimitHeaders(
        NextResponse.json({
          pairs: result.pairs,
          usdRates: result.usdRates,
          cached: false,
          source: result.source,
        }),
        rl.headers
      );
    } finally {
      pendingRequest = null;
    }
  } catch (error) {
    if (cachedForex) {
      return applyRateLimitHeaders(
        NextResponse.json({
          pairs: cachedForex.pairs,
          usdRates: cachedForex.usdRates,
          cached: true,
          stale: true,
          source: cachedForex.source,
        }),
        rl.headers
      );
    }

    return buildSanitizedErrorResponse(error, {
      fallbackMessage: "Unable to load currency exchange rates.",
      status: 502,
      headers: rl.headers,
      logEvent: "api.forex.error",
    });
  }
}
