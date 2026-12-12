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

export type CommodityTheme =
  | "gold"
  | "silver"
  | "platinum"
  | "palladium"
  | "copper"
  | "oil"
  | "gas";

export type CommodityAsset = {
  symbol: string;
  yahooSymbol: string;
  chartSymbol: string;
  name: string;
  category: "Precious Metal" | "Industrial Metal" | "Energy";
  unit: string;
  theme: CommodityTheme;
  price?: string;
  change?: string;
  percent_change?: string;
  currency?: string;
  error?: string;
};

type CommoditySpec = Omit<
  CommodityAsset,
  "price" | "change" | "percent_change" | "currency" | "error"
>;

const COMMODITIES: CommoditySpec[] = [
  {
    symbol: "XAU",
    yahooSymbol: "GC=F",
    chartSymbol: "TVC:GOLD",
    name: "Gold",
    category: "Precious Metal",
    unit: "oz",
    theme: "gold",
  },
  {
    symbol: "XAG",
    yahooSymbol: "SI=F",
    chartSymbol: "TVC:SILVER",
    name: "Silver",
    category: "Precious Metal",
    unit: "oz",
    theme: "silver",
  },
  {
    symbol: "HG",
    yahooSymbol: "HG=F",
    chartSymbol: "OANDA:XCUUSD",
    name: "Copper",
    category: "Industrial Metal",
    unit: "lb",
    theme: "copper",
  },
  {
    symbol: "XPT",
    yahooSymbol: "PL=F",
    chartSymbol: "TVC:PLATINUM",
    name: "Platinum",
    category: "Precious Metal",
    unit: "oz",
    theme: "platinum",
  },
  {
    symbol: "XPD",
    yahooSymbol: "PA=F",
    chartSymbol: "TVC:PALLADIUM",
    name: "Palladium",
    category: "Precious Metal",
    unit: "oz",
    theme: "palladium",
  },
  {
    symbol: "ALI",
    yahooSymbol: "ALI=F",
    chartSymbol: "CAPITALCOM:ALUMINUM",
    name: "Aluminum",
    category: "Industrial Metal",
    unit: "mt",
    theme: "silver",
  },
  {
    symbol: "WTI",
    yahooSymbol: "CL=F",
    chartSymbol: "TVC:USOIL",
    name: "Crude Oil (WTI)",
    category: "Energy",
    unit: "bbl",
    theme: "oil",
  },
  {
    symbol: "BRENT",
    yahooSymbol: "BZ=F",
    chartSymbol: "TVC:UKOIL",
    name: "Brent Crude",
    category: "Energy",
    unit: "bbl",
    theme: "oil",
  },
  {
    symbol: "NG",
    yahooSymbol: "NG=F",
    chartSymbol: "OANDA:NATGASUSD",
    name: "Natural Gas",
    category: "Energy",
    unit: "MMBtu",
    theme: "gas",
  },
];

let cachedCommodities: CommodityAsset[] | null = null;
let cachedSource = "TradingView";
let lastUpdated = 0;
let pendingRequest: Promise<{
  commodities: CommodityAsset[];
  source: string;
}> | null = null;

async function fetchCommodityQuote(
  spec: CommoditySpec
): Promise<CommodityAsset> {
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
        error: "Commodity data unavailable",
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
      currency: typeof meta.currency === "string" ? meta.currency : "USD",
    };
  } catch {
    return {
      ...spec,
      error: "Unable to fetch commodity data",
    };
  }
}

async function fetchCommodities(): Promise<{
  commodities: CommodityAsset[];
  source: string;
}> {
  const tvMap = await fetchTradingViewQuotes(
    COMMODITIES.map((spec) => spec.chartSymbol)
  );
  let tvHits = 0;

  const commodities = await Promise.all(
    COMMODITIES.map(async (spec): Promise<CommodityAsset> => {
      const tv = tvMap.get(spec.chartSymbol);
      if (tv) {
        tvHits++;
        return {
          ...spec,
          price: String(tv.close),
          change: String(tv.change),
          percent_change: String(tv.percentChange),
          currency: tv.currency || "USD",
        };
      }
      return fetchCommodityQuote(spec);
    })
  );

  return {
    commodities,
    source:
      tvHits === COMMODITIES.length
        ? "TradingView"
        : tvHits > 0
          ? "TradingView / Yahoo Fallback"
          : "Yahoo Finance",
  };
}

export async function GET(request: Request) {
  const rl = await guardEndpointRateLimit(request, {
    rules: SECURITY_RATE_LIMIT_POLICIES.marketPublic,
    customMessage: "Commodities feed rate limit exceeded. Please retry shortly.",
  });
  if (!rl.ok) return rl.response;

  try {
    const now = Date.now();

    if (cachedCommodities && now - lastUpdated < CACHE_DURATION) {
      return applyRateLimitHeaders(
        NextResponse.json({
          commodities: cachedCommodities,
          cached: true,
          source: cachedSource,
        }),
        rl.headers
      );
    }

    if (!pendingRequest) {
      pendingRequest = fetchCommodities();
    }

    try {
      const { commodities, source } = await pendingRequest;
      const successful = commodities.filter((item) => !item.error);

      if (successful.length > 0) {
        cachedCommodities = commodities;
        cachedSource = source;
        lastUpdated = Date.now();
      }

      return applyRateLimitHeaders(
        NextResponse.json({
          commodities,
          cached: false,
          source,
        }),
        rl.headers
      );
    } finally {
      pendingRequest = null;
    }
  } catch (error) {
    if (cachedCommodities) {
      return applyRateLimitHeaders(
        NextResponse.json({
          commodities: cachedCommodities,
          cached: true,
          stale: true,
          source: cachedSource,
        }),
        rl.headers
      );
    }

    return buildSanitizedErrorResponse(error, {
      fallbackMessage: "Unable to load commodity data.",
      status: 502,
      headers: rl.headers,
      logEvent: "api.commodities.error",
    });
  }
}
