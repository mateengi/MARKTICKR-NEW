
import { NextResponse } from "next/server";

export const runtime = "nodejs";

const API_KEY = process.env.ALPHA_VANTAGE_API_KEY;
const CACHE_DURATION = 15 * 60 * 1000;

type CacheEntry = {
  data: unknown;
  expiresAt: number;
};

const cache = new Map<string, CacheEntry>();
const pendingRequests = new Map<string, Promise<unknown>>();

export async function GET(request: Request) {
  try {
    if (!API_KEY) {
      return NextResponse.json(
        { error: "Alpha Vantage API key is not configured." },
        { status: 500 }
      );
    }

    const { searchParams } = new URL(request.url);
    const symbol = (searchParams.get("symbol") || "AAPL").toUpperCase();

    if (!/^[A-Z0-9.-]{1,15}$/.test(symbol)) {
      return NextResponse.json(
        { error: "Invalid stock symbol." },
        { status: 400 }
      );
    }

    const cached = cache.get(symbol);

    if (cached && cached.expiresAt > Date.now()) {
      return NextResponse.json(cached.data);
    }

    if (pendingRequests.has(symbol)) {
      const data = await pendingRequests.get(symbol);
      return NextResponse.json(data);
    }

    const requestPromise = (async () => {
      const url = new URL("https://www.alphavantage.co/query");
      url.searchParams.set("function", "TIME_SERIES_DAILY");
      url.searchParams.set("symbol", symbol);
      url.searchParams.set("outputsize", "compact");
      url.searchParams.set("apikey", API_KEY);

      const response = await fetch(url.toString(), {
        cache: "no-store",
      });

      if (!response.ok) {
        throw new Error("Market data provider request failed.");
      }

      const data = await response.json();

      if (data["Error Message"] || data.Note || data.Information) {
        throw new Error(
          data.Note ||
            data.Information ||
            data["Error Message"] ||
            "Unable to retrieve stock data."
        );
      }

      const timeSeries = data["Time Series (Daily)"];

      if (!timeSeries) {
        throw new Error("No historical stock data was returned.");
      }

      const candles = Object.entries(timeSeries)
        .map(([date, values]: [string, any]) => ({
          time: date,
          open: Number(values["1. open"]),
          high: Number(values["2. high"]),
          low: Number(values["3. low"]),
          close: Number(values["4. close"]),
          volume: Number(values["5. volume"]),
        }))
        .filter(
          (candle) =>
            Number.isFinite(candle.open) &&
            Number.isFinite(candle.high) &&
            Number.isFinite(candle.low) &&
            Number.isFinite(candle.close) &&
            Number.isFinite(candle.volume)
        )
        .sort((a, b) => a.time.localeCompare(b.time));

      const result = {
        symbol,
        candles,
        source: "Alpha Vantage",
      };

      cache.set(symbol, {
        data: result,
        expiresAt: Date.now() + CACHE_DURATION,
      });

      return result;
    })();

    pendingRequests.set(symbol, requestPromise);

    try {
      const data = await requestPromise;
      return NextResponse.json(data);
    } finally {
      pendingRequests.delete(symbol);
    }
  } catch (error) {
    return NextResponse.json(
      {
        error:
          error instanceof Error
            ? error.message
            : "Unable to load historical stock data.",
      },
      { status: 502 }
    );
  }
}
