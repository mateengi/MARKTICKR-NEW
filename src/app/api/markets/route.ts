
import { NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const CACHE_DURATION = 5 * 60 * 1000;

type Stock = {
  symbol: string;
  name?: string;
  price?: string;
  change?: string;
  percent_change?: string;
  currency?: string;
  error?: string;
};

let cachedMarkets: Stock[] | null = null;
let lastUpdated = 0;
let pendingRequest: Promise<Stock[]> | null = null;

async function fetchMarkets(): Promise<Stock[]> {
  const apiKey = process.env.TWELVE_DATA_API_KEY;

  if (!apiKey) {
    throw new Error("Twelve Data API key is missing.");
  }

  const symbols = [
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
  ];

  const results = await Promise.all(
    symbols.map(async (symbol) => {
      try {
        const url = new URL("https://api.twelvedata.com/quote");
        url.searchParams.set("symbol", symbol);
        url.searchParams.set("apikey", apiKey);

        const response = await fetch(url.toString(), {
          cache: "no-store",
        });

        const data = await response.json();

        if (!response.ok || data.status === "error") {
          return {
            symbol,
            error: data.message || "Data unavailable",
          };
        }

        return {
          symbol,
          name: data.name,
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
    })
  );

  return results;
}

export async function GET() {
  try {
    const now = Date.now();

    if (cachedMarkets && now - lastUpdated < CACHE_DURATION) {
      return NextResponse.json({
        markets: cachedMarkets,
        cached: true,
      });
    }

    if (!pendingRequest) {
      pendingRequest = fetchMarkets();
    }

    try {
      const markets = await pendingRequest;

      const successful = markets.filter((stock) => !stock.error);

      if (successful.length > 0) {
        cachedMarkets = markets;
        lastUpdated = Date.now();
      }

      return NextResponse.json({
        markets,
        cached: false,
      });
    } finally {
      pendingRequest = null;
    }
  } catch (error) {
    console.error("Market data error:", error);

    return NextResponse.json(
      { error: "Unable to fetch market data." },
      { status: 500 }
    );
  }
}
