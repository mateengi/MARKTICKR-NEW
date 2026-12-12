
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

// Cache crypto data for 30 seconds for live TradingView parity
const CACHE_DURATION = 30 * 1000;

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

const CRYPTO_LIST: { symbol: string; id: string; tvTicker: string }[] = [
  { symbol: "BTC", id: "bitcoin", tvTicker: "BINANCE:BTCUSDT" },
  { symbol: "ETH", id: "ethereum", tvTicker: "BINANCE:ETHUSDT" },
  { symbol: "SOL", id: "solana", tvTicker: "BINANCE:SOLUSDT" },
  { symbol: "XRP", id: "ripple", tvTicker: "BINANCE:XRPUSDT" },
  { symbol: "DOGE", id: "dogecoin", tvTicker: "BINANCE:DOGEUSDT" },
  { symbol: "BNB", id: "binancecoin", tvTicker: "BINANCE:BNBUSDT" },
  { symbol: "ADA", id: "cardano", tvTicker: "BINANCE:ADAUSDT" },
  { symbol: "AVAX", id: "avalanche-2", tvTicker: "BINANCE:AVAXUSDT" },
  { symbol: "LINK", id: "chainlink", tvTicker: "BINANCE:LINKUSDT" },
  { symbol: "TRX", id: "tron", tvTicker: "BINANCE:TRXUSDT" },
  { symbol: "LTC", id: "litecoin", tvTicker: "BINANCE:LTCUSDT" },
  { symbol: "SUI", id: "sui", tvTicker: "BINANCE:SUIUSDT" },
  { symbol: "TON", id: "the-open-network", tvTicker: "COINBASE:TONUSD" },
  { symbol: "DOT", id: "polkadot", tvTicker: "BINANCE:DOTUSDT" },
  { symbol: "XLM", id: "stellar", tvTicker: "BINANCE:XLMUSDT" },
];

let cachedCrypto: CryptoAsset[] | null = null;
let cachedSource = "TradingView";
let lastUpdated = 0;
let pendingRequest: Promise<{ crypto: CryptoAsset[]; source: string }> | null =
  null;

async function fetchCoinGeckoFallback(): Promise<CryptoAsset[]> {
  const url = new URL(
    "https://api.coingecko.com/api/v3/coins/markets"
  );

  url.searchParams.set("vs_currency", "usd");
  url.searchParams.set("ids", CRYPTO_LIST.map((c) => c.id).join(","));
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
    percent_change: String(coin.price_change_percentage_24h),
    volume: String(coin.total_volume),
    change_period: "24 hours",
  }));
}

async function fetchCrypto(): Promise<{
  crypto: CryptoAsset[];
  source: string;
}> {
  const tvMap = await fetchTradingViewQuotes(
    CRYPTO_LIST.map((c) => c.tvTicker)
  );

  const assets: CryptoAsset[] = [];
  for (const item of CRYPTO_LIST) {
    const tv = tvMap.get(item.tvTicker);
    if (!tv) continue;
    const usdVolume = tv.volume !== null ? tv.volume * tv.close : 0;
    assets.push({
      symbol: item.symbol,
      price: String(tv.close),
      change: String(tv.change),
      percent_change: String(tv.percentChange),
      volume: String(usdVolume),
      change_period: "24 hours",
    });
  }

  if (assets.length >= 10) {
    return { crypto: assets, source: "TradingView" };
  }

  const cg = await fetchCoinGeckoFallback();
  return { crypto: cg, source: "CoinGecko" };
}

export async function GET(request: Request) {
  const rl = await guardEndpointRateLimit(request, {
    rules: SECURITY_RATE_LIMIT_POLICIES.marketPublic,
    customMessage: "Crypto feed rate limit exceeded. Please retry shortly.",
  });
  if (!rl.ok) return rl.response;

  try {
    const now = Date.now();

    if (cachedCrypto && now - lastUpdated < CACHE_DURATION) {
      return applyRateLimitHeaders(
        NextResponse.json({
          crypto: cachedCrypto,
          cached: true,
          source: cachedSource,
        }),
        rl.headers
      );
    }

    if (!pendingRequest) {
      pendingRequest = fetchCrypto();
    }

    try {
      const { crypto, source } = await pendingRequest;

      cachedCrypto = crypto;
      cachedSource = source;
      lastUpdated = Date.now();

      return applyRateLimitHeaders(
        NextResponse.json({
          crypto,
          cached: false,
          source,
        }),
        rl.headers
      );
    } finally {
      pendingRequest = null;
    }
  } catch (error) {
    if (cachedCrypto) {
      return applyRateLimitHeaders(
        NextResponse.json({
          crypto: cachedCrypto,
          cached: true,
          stale: true,
          source: cachedSource,
        }),
        rl.headers
      );
    }

    return buildSanitizedErrorResponse(error, {
      fallbackMessage: "Unable to load cryptocurrency data.",
      status: 502,
      headers: rl.headers,
      logEvent: "api.crypto.error",
    });
  }
}
