
import { NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const CACHE_DURATION = 60 * 1000;

type Coin = {
  id: string;
  symbol: string;
  current_price: number;
  price_change_24h: number;
  price_change_percentage_24h: number;
  total_volume: number;
};

let cachedCrypto: object[] | null = null;
let lastUpdated = 0;

export async function GET() {
  try {
    const now = Date.now();

    if (cachedCrypto && now - lastUpdated < CACHE_DURATION) {
      return NextResponse.json({
        crypto: cachedCrypto,
        cached: true,
      });
    }

    const url = new URL(
      "https://api.coingecko.com/api/v3/coins/markets"
    );

    url.searchParams.set("vs_currency", "usd");
    url.searchParams.set(
      "ids",
      "bitcoin,ethereum,solana,ripple,dogecoin"
    );
    url.searchParams.set("price_change_percentage", "24h");

    const response = await fetch(url.toString(), {
      cache: "no-store",
      signal: AbortSignal.timeout(15000),
    });

    if (!response.ok) {
      const details = await response.text();
      throw new Error(
        `CoinGecko HTTP ${response.status}: ${details}`
      );
    }

    const data = (await response.json()) as Coin[];

    const crypto = data.map((coin) => ({
      symbol: coin.symbol.toUpperCase(),
      price: String(coin.current_price),
      change: String(coin.price_change_24h),
      percent_change: String(
        coin.price_change_percentage_24h
      ),
      volume: String(coin.total_volume),
      change_period: "24 hours",
    }));

    cachedCrypto = crypto;
    lastUpdated = Date.now();

    return NextResponse.json({
      crypto,
      cached: false,
      source: "CoinGecko",
    });
  } catch (error) {
    console.error("CoinGecko Crypto API error:", error);

    return NextResponse.json(
      { error: "Unable to load cryptocurrency data." },
      { status: 500 }
    );
  }
}
