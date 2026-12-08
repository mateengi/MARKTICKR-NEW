
import { NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Cache crypto data for 2 minutes
const CACHE_DURATION = 2 * 60 * 1000;

type Coin = {
  id: string;
  symbol: string;
  current_price: number;
  price_change_24h: number;
  price_change_percentage_24h: number;
  total_volume: number;
};

type CryptoAsset = {
  symbol: string;
  price: string;
  change: string;
  percent_change: string;
  volume: string;
  change_period: string;
};

let cachedCrypto: CryptoAsset[] | null = null;
let lastUpdated = 0;
let pendingRequest: Promise<CryptoAsset[]> | null = null;

async function fetchCrypto(): Promise<CryptoAsset[]> {
  const url = new URL(
    "https://api.coingecko.com/api/v3/coins/markets"
  );

  url.searchParams.set("vs_currency", "usd");

  url.searchParams.set(
    "ids",
    [
      "bitcoin",
      "ethereum",
      "solana",
      "ripple",
      "dogecoin",
      "binancecoin",
      "cardano",
      "avalanche-2",
      "chainlink",
      "tron",
      "litecoin",
      "sui",
      "the-open-network",
      "polkadot",
      "stellar",
    ].join(",")
  );

  url.searchParams.set("price_change_percentage", "24h");

  const response = await fetch(url.toString(), {
    cache: "no-store",
    signal: AbortSignal.timeout(15000),
  });

  if (!response.ok) {
    throw new Error(`CoinGecko HTTP ${response.status}`);
  }

  const data = (await response.json()) as Coin[];

  return data.map((coin) => ({
    symbol: coin.symbol.toUpperCase(),
    price: String(coin.current_price),
    change: String(coin.price_change_24h),
    percent_change: String(
      coin.price_change_percentage_24h
    ),
    volume: String(coin.total_volume),
    change_period: "24 hours",
  }));
}

export async function GET() {
  try {
    const now = Date.now();

    // Return fresh cached data
    if (cachedCrypto && now - lastUpdated < CACHE_DURATION) {
      return NextResponse.json({
        crypto: cachedCrypto,
        cached: true,
        source: "CoinGecko",
      });
    }

    // Prevent duplicate simultaneous API requests
    if (!pendingRequest) {
      pendingRequest = fetchCrypto();
    }

    try {
      const crypto = await pendingRequest;

      cachedCrypto = crypto;
      lastUpdated = Date.now();

      return NextResponse.json({
        crypto,
        cached: false,
        source: "CoinGecko",
      });
    } finally {
      pendingRequest = null;
    }
  } catch (error) {
    console.error("CoinGecko Crypto API error:", error);

    // Serve previously cached data if API temporarily fails
    if (cachedCrypto) {
      return NextResponse.json({
        crypto: cachedCrypto,
        cached: true,
        stale: true,
        source: "CoinGecko",
      });
    }

    return NextResponse.json(
      { error: "Unable to load cryptocurrency data." },
      { status: 502 }
    );
  }
}
