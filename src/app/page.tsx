
"use client";

import Image from "next/image";
import StockChart from "@/components/StockChart";
import Reveal from "@/components/Reveal";
import AnimatedNumber from "@/components/AnimatedNumber";
import LoadingSkeleton from "@/components/LoadingSkeleton";
import RgbCard, { type RgbCardVariant } from "@/components/RgbCard";
import RgbButton from "@/components/RgbButton";
import MarkdownRenderer from "@/components/MarkdownRenderer";
import GeminiSparkle from "@/components/GeminiSparkle";
import EnergyCardSurface from "@/components/EnergyCardSurface";
import MarktickrLogo from "@/components/MarktickrLogo";
import AnalystQuantSuite from "@/components/AnalystQuantSuite";
import IndiaNseSection from "@/components/IndiaNseSection";
import IndianIpoSection from "@/components/IndianIpoSection";
import MarketHeatmapSection from "@/components/MarketHeatmapSection";
import type { IndiaIndex, IndiaStock } from "@/app/api/india/route";
import type { IndianIpoItem, IndianIpoStatus } from "@/app/api/ipo/route";
import type { QuantAnalysis } from "@/lib/quantModel";
import { AnimatePresence, motion } from "framer-motion";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

type Stock = {
  symbol: string;
  name?: string;
  exchange?: string;
  price?: string;
  change?: string;
  percent_change?: string;
  sector?: string;
  marketCap?: number | null;
  error?: string;
};

type Crypto = {
  symbol: string;
  price: string;
  change: string;
  percent_change: string;
  volume: string;
};

type CommodityTheme = Extract<
  RgbCardVariant,
  "gold" | "silver" | "platinum" | "palladium" | "copper" | "oil" | "gas"
>;

type Commodity = {
  symbol: string;
  chartSymbol: string;
  name: string;
  category: string;
  unit: string;
  theme: CommodityTheme;
  price?: string;
  change?: string;
  percent_change?: string;
  error?: string;
};

type ForexPair = {
  symbol: string;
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

type NewsArticle = {
  title: string;
  description: string | null;
  url: string;
  source: { name: string };
  publishedAt: string;
  urlToImage: string | null;
};

type WatchlistItem = {
  symbol: string;
  type: "stock" | "india" | "crypto" | "commodity" | "forex";
};

const WATCHLIST_STORAGE_KEY = "marktickr-watchlist";
const WATCHLIST_CHANGE_EVENT = "marktickr-watchlist-change";
const EMPTY_WATCHLIST: WatchlistItem[] = [];

let cachedWatchlistRaw: string | null = null;
let cachedWatchlistParsed: WatchlistItem[] = EMPTY_WATCHLIST;

function isValidWatchlistItem(item: unknown): item is WatchlistItem {
  if (!item || typeof item !== "object") return false;
  const candidate = item as Record<string, unknown>;
  return (
    typeof candidate.symbol === "string" &&
    (candidate.type === "stock" ||
      candidate.type === "india" ||
      candidate.type === "crypto" ||
      candidate.type === "commodity" ||
      candidate.type === "forex")
  );
}

function getWatchlistSnapshot(): WatchlistItem[] {
  if (typeof window === "undefined") return EMPTY_WATCHLIST;

  try {
    const raw = localStorage.getItem(WATCHLIST_STORAGE_KEY);
    if (raw === cachedWatchlistRaw) return cachedWatchlistParsed;

    cachedWatchlistRaw = raw;
    if (!raw) {
      cachedWatchlistParsed = EMPTY_WATCHLIST;
      return cachedWatchlistParsed;
    }

    const parsed: unknown = JSON.parse(raw);
    cachedWatchlistParsed = Array.isArray(parsed)
      ? parsed.filter(isValidWatchlistItem)
      : EMPTY_WATCHLIST;
    return cachedWatchlistParsed;
  } catch (err) {
    console.error("Unable to load saved Watchlist:", err);
    return EMPTY_WATCHLIST;
  }
}

function getWatchlistServerSnapshot(): WatchlistItem[] {
  return EMPTY_WATCHLIST;
}

function subscribeWatchlist(callback: () => void) {
  if (typeof window === "undefined") return () => {};

  const onStorage = (event: StorageEvent) => {
    if (event.key === null || event.key === WATCHLIST_STORAGE_KEY) {
      callback();
    }
  };

  window.addEventListener("storage", onStorage);
  window.addEventListener(WATCHLIST_CHANGE_EVENT, callback);

  return () => {
    window.removeEventListener("storage", onStorage);
    window.removeEventListener(WATCHLIST_CHANGE_EVENT, callback);
  };
}

function saveWatchlist(items: WatchlistItem[]) {
  try {
    const serialized = JSON.stringify(items);
    cachedWatchlistRaw = serialized;
    cachedWatchlistParsed = items;
    localStorage.setItem(WATCHLIST_STORAGE_KEY, serialized);
    window.dispatchEvent(new Event(WATCHLIST_CHANGE_EVENT));
  } catch (err) {
    console.error("Unable to save Watchlist:", err);
  }
}

type AppTheme = "oled" | "navy";
const THEME_STORAGE_KEY = "marktickr-bg-theme";
const THEME_CHANGE_EVENT = "marktickr-bg-theme-change";

function getThemeSnapshot(): AppTheme {
  if (typeof window === "undefined") return "oled";
  try {
    const saved = localStorage.getItem(THEME_STORAGE_KEY);
    return saved === "navy" ? "navy" : "oled";
  } catch {
    return "oled";
  }
}

function getThemeServerSnapshot(): AppTheme {
  return "oled";
}

function subscribeTheme(callback: () => void) {
  if (typeof window === "undefined") return () => {};
  const onStorage = (event: StorageEvent) => {
    if (event.key === null || event.key === THEME_STORAGE_KEY) {
      callback();
    }
  };
  window.addEventListener("storage", onStorage);
  window.addEventListener(THEME_CHANGE_EVENT, callback);
  return () => {
    window.removeEventListener("storage", onStorage);
    window.removeEventListener(THEME_CHANGE_EVENT, callback);
  };
}

function saveTheme(nextTheme: AppTheme) {
  try {
    localStorage.setItem(THEME_STORAGE_KEY, nextTheme);
    document.documentElement.dataset.theme = nextTheme;
    window.dispatchEvent(new Event(THEME_CHANGE_EVENT));
  } catch {
    // Ignore storage errors
  }
}

const DEFAULT_CHART_STOCKS = [
  { label: "Apple (AAPL)", symbol: "NASDAQ:AAPL" },
  { label: "Microsoft (MSFT)", symbol: "NASDAQ:MSFT" },
  { label: "NVIDIA (NVDA)", symbol: "NASDAQ:NVDA" },
  { label: "Amazon (AMZN)", symbol: "NASDAQ:AMZN" },
  { label: "Tesla (TSLA)", symbol: "NASDAQ:TSLA" },
];

const STOCK_EXCHANGE_FALLBACK: Record<string, string> = {
  "BRK.B": "NYSE",
  JPM: "NYSE",
};

function getStockChartSymbol(symbol: string, exchange?: string): string {
  if (symbol.includes(":")) return symbol;
  const upperExchange = exchange?.toUpperCase() || "";
  if (upperExchange.includes("NYSE")) return `NYSE:${symbol}`;
  if (upperExchange.includes("NASDAQ")) return `NASDAQ:${symbol}`;
  const fallbackExchange = STOCK_EXCHANGE_FALLBACK[symbol] || "NASDAQ";
  return `${fallbackExchange}:${symbol}`;
}

function getCryptoDecimals(value: number): number {
  const abs = Math.abs(value);
  if (abs === 0) return 2;
  if (abs < 1) return 4;
  if (abs < 10) return 3;
  return 2;
}

function isSafeHttpUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

const COMMODITY_THEME_ACCENTS: Record<
  CommodityTheme,
  { badge: string; cardSelected: string; button: string; chartFallback: string }
> = {
  gold: {
    badge: "text-amber-300",
    cardSelected: "bg-[#241c0d]",
    button: "text-amber-300",
    chartFallback: "TVC:GOLD",
  },
  silver: {
    badge: "text-slate-200",
    cardSelected: "bg-[#1a2230]",
    button: "text-slate-200",
    chartFallback: "TVC:SILVER",
  },
  platinum: {
    badge: "text-sky-200",
    cardSelected: "bg-[#142232]",
    button: "text-sky-200",
    chartFallback: "TVC:PLATINUM",
  },
  palladium: {
    badge: "text-indigo-300",
    cardSelected: "bg-[#1b1c36]",
    button: "text-indigo-300",
    chartFallback: "TVC:PALLADIUM",
  },
  copper: {
    badge: "text-orange-300",
    cardSelected: "bg-[#261810]",
    button: "text-orange-300",
    chartFallback: "OANDA:XCUUSD",
  },
  oil: {
    badge: "text-amber-300",
    cardSelected: "bg-[#1e1b12]",
    button: "text-amber-300",
    chartFallback: "TVC:USOIL",
  },
  gas: {
    badge: "text-sky-300",
    cardSelected: "bg-[#102138]",
    button: "text-sky-300",
    chartFallback: "OANDA:NATGASUSD",
  },
};

const CURRENCY_SYMBOLS: Record<string, string> = {
  USD: "$",
  EUR: "€",
  GBP: "£",
  INR: "₹",
  JPY: "¥",
  CAD: "C$",
  AUD: "A$",
  CHF: "Fr.",
  CNY: "¥",
  AED: "د.إ",
  SGD: "S$",
};

const CURRENCY_LABELS: Record<string, string> = {
  USD: "$ USD — US Dollar",
  EUR: "€ EUR — Euro",
  GBP: "£ GBP — British Pound",
  INR: "₹ INR — Indian Rupee",
  JPY: "¥ JPY — Japanese Yen",
  CAD: "C$ CAD — Canadian Dollar",
  AUD: "A$ AUD — Australian Dollar",
  CHF: "Fr. CHF — Swiss Franc",
  CNY: "¥ CNY — Chinese Yuan",
  AED: "د.إ AED — UAE Dirham",
  SGD: "S$ SGD — Singapore Dollar",
};

export default function Home() {
  const [stocks, setStocks] = useState<Stock[]>([]);
  const [indiaIndices, setIndiaIndices] = useState<IndiaIndex[]>([]);
  const [indiaStocks, setIndiaStocks] = useState<IndiaStock[]>([]);
  const [indiaUpdatedAt, setIndiaUpdatedAt] = useState("");
  const [indiaMarketState, setIndiaMarketState] = useState("");
  const [indiaProvider, setIndiaProvider] = useState<"angel_one" | "yahoo">(
    "yahoo"
  );
  const [indianIpos, setIndianIpos] = useState<IndianIpoItem[]>([]);
  const [indianIpoCounts, setIndianIpoCounts] = useState<
    Record<IndianIpoStatus, number>
  >({
    open: 0,
    pre_apply: 0,
    upcoming: 0,
    closed: 0,
    listed: 0,
  });
  const [indianIpoUpdatedAt, setIndianIpoUpdatedAt] = useState("");
  const [indianIpoSource, setIndianIpoSource] = useState("");
  const [crypto, setCrypto] = useState<Crypto[]>([]);
  const [commodities, setCommodities] = useState<Commodity[]>([]);
  const [metalWeight, setMetalWeight] = useState<
    "1g" | "10g" | "100g" | "1kg" | null
  >(null);
  const [metalCardUnits, setMetalCardUnits] = useState<
    Record<string, "base" | "gm" | undefined>
  >({});
  const [forexPairs, setForexPairs] = useState<ForexPair[]>([]);
  const [usdRates, setUsdRates] = useState<Record<string, number>>({ USD: 1 });
  const [news, setNews] = useState<NewsArticle[]>([]);
  const watchlist = useSyncExternalStore(
    subscribeWatchlist,
    getWatchlistSnapshot,
    getWatchlistServerSnapshot
  );
  const bgTheme = useSyncExternalStore(
    subscribeTheme,
    getThemeSnapshot,
    getThemeServerSnapshot
  );

  useEffect(() => {
    document.documentElement.dataset.theme = bgTheme;
  }, [bgTheme]);

  const [showAllStocks, setShowAllStocks] = useState(false);
  const [stocksMenuOpen, setStocksMenuOpen] = useState(false);
  const stocksMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    function handleOutside(event: MouseEvent) {
      if (
        stocksMenuRef.current &&
        !stocksMenuRef.current.contains(event.target as Node)
      ) {
        setStocksMenuOpen(false);
      }
    }
    function handleEscape(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setStocksMenuOpen(false);
      }
    }
    document.addEventListener("mousedown", handleOutside);
    document.addEventListener("keydown", handleEscape);
    return () => {
      document.removeEventListener("mousedown", handleOutside);
      document.removeEventListener("keydown", handleEscape);
    };
  }, []);
  const [showAllCrypto, setShowAllCrypto] = useState(false);
  const [showAllCommodities, setShowAllCommodities] = useState(false);
  const [showAllForex, setShowAllForex] = useState(false);
  const [showAllNews, setShowAllNews] = useState(false);

  const [stockSearch, setStockSearch] = useState("");
  const [cryptoSearch, setCryptoSearch] = useState("");
  const [forexSearch, setForexSearch] = useState("");
  const [newsSearch, setNewsSearch] = useState("");
  const [watchlistFilter, setWatchlistFilter] = useState<
    "all" | "stock" | "india" | "crypto" | "commodity" | "forex"
  >("all");

  const [newsLoading, setNewsLoading] = useState(true);
  const [newsError, setNewsError] = useState("");
  const [newsAnalyses, setNewsAnalyses] = useState<Record<string, string>>({});
  const [analyzingNews, setAnalyzingNews] = useState("");
  const [newsAnalysisErrors, setNewsAnalysisErrors] = useState<
    Record<string, string>
  >({});
  const [brokenImages, setBrokenImages] = useState<Record<string, boolean>>({});

  const [marketLoading, setMarketLoading] = useState(true);
  const [indiaLoading, setIndiaLoading] = useState(true);
  const [indianIpoLoading, setIndianIpoLoading] = useState(true);
  const [cryptoLoading, setCryptoLoading] = useState(true);
  const [commoditiesLoading, setCommoditiesLoading] = useState(true);
  const [forexLoading, setForexLoading] = useState(true);
  const [marketError, setMarketError] = useState("");
  const [indiaError, setIndiaError] = useState("");
  const [indianIpoError, setIndianIpoError] = useState("");
  const [cryptoError, setCryptoError] = useState("");
  const [commoditiesError, setCommoditiesError] = useState("");
  const [forexError, setForexError] = useState("");

  const [selectedSymbol, setSelectedSymbol] = useState("NASDAQ:AAPL");
  const [selectedIndiaSymbol, setSelectedIndiaSymbol] =
    useState("NSE:RELIANCE");
  const [selectedCryptoSymbol, setSelectedCryptoSymbol] =
    useState("BINANCE:BTCUSDT");
  const [selectedMetalSymbol, setSelectedMetalSymbol] =
    useState("TVC:GOLD");
  const [selectedEnergySymbol, setSelectedEnergySymbol] =
    useState("TVC:USOIL");
  const [selectedForexSymbol, setSelectedForexSymbol] =
    useState("FX:EURUSD");

  const [fxAmount, setFxAmount] = useState("100");
  const [fxFrom, setFxFrom] = useState("USD");
  const [fxTo, setFxTo] = useState("INR");
  const [displayCurrency, setDisplayCurrency] = useState("USD");

  const [analystTicker, setAnalystTicker] = useState("AUTO");
  const [question, setQuestion] = useState("");
  const [answer, setAnswer] = useState("");
  const [quantResult, setQuantResult] = useState<QuantAnalysis | null>(null);
  const [analysisRunId, setAnalysisRunId] = useState(0);
  const [analystTiming, setAnalystTiming] = useState<{
    elapsedMs: number;
    cached: boolean;
    streaming: boolean;
  } | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  // Temporary meme sound + toast when adding any asset to Watchlist
  const [faaaahToast, setFaaaahToast] = useState<{
    id: number;
    symbol: string;
  } | null>(null);
  const faaaahAudioRef = useRef<HTMLAudioElement | null>(null);
  const faaaahTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const cryptoNames: Record<string, string> = {
    BTC: "Bitcoin",
    ETH: "Ethereum",
    SOL: "Solana",
    XRP: "XRP",
    DOGE: "Dogecoin",
    BNB: "BNB",
    ADA: "Cardano",
    AVAX: "Avalanche",
    LINK: "Chainlink",
    TRX: "TRON",
    LTC: "Litecoin",
    SUI: "Sui",
    TON: "Toncoin",
    DOT: "Polkadot",
    XLM: "Stellar",
  };

  const workingStocks = stocks.filter(
    (stock) =>
      !stock.error &&
      stock.price !== undefined &&
      stock.price !== "" &&
      Number.isFinite(Number(stock.price))
  );

  const workingCrypto = crypto.filter(
    (coin) =>
      coin.price !== undefined &&
      coin.price !== "" &&
      Number.isFinite(Number(coin.price))
  );

  const workingCommodities = commodities.filter(
    (item) =>
      !item.error &&
      item.price !== undefined &&
      item.price !== "" &&
      Number.isFinite(Number(item.price))
  );

  const workingMetals = workingCommodities.filter(
    (item) => item.category !== "Energy"
  );

  const workingEnergy = workingCommodities.filter(
    (item) => item.category === "Energy"
  );

  const workingForex = forexPairs.filter(
    (pair) =>
      !pair.error &&
      pair.price !== undefined &&
      pair.price !== "" &&
      Number.isFinite(Number(pair.price))
  );

  const filteredForex = workingForex.filter((pair) => {
    const q = forexSearch.trim().toLowerCase();
    if (!q) return true;
    return (
      pair.symbol.toLowerCase().includes(q) ||
      pair.name.toLowerCase().includes(q)
    );
  });

  const availableCurrencies = Object.keys(CURRENCY_LABELS).filter(
    (code) => usdRates[code] !== undefined
  );
  const currencyOptions =
    availableCurrencies.length > 0
      ? availableCurrencies
      : Object.keys(CURRENCY_LABELS);

  const displayRate = usdRates[displayCurrency] ?? 1;
  const displaySymbol = CURRENCY_SYMBOLS[displayCurrency] || "$";
  const displayPrefix =
    displaySymbol.length > 2 ? `${displaySymbol} ` : displaySymbol;

  function convertUsd(amount: number): number {
    return amount * displayRate;
  }

  function getMetalWeightFactor(
    baseUnit: string,
    mode: "base" | "gm" | "1g" | "10g" | "100g" | "1kg"
  ): number {
    if (mode === "base") return 1;
    const targetGrams =
      mode === "gm" || mode === "1g"
        ? 1
        : mode === "10g"
          ? 10
          : mode === "100g"
            ? 100
            : 1000;
    const baseGrams =
      baseUnit === "oz"
        ? 31.1034768
        : baseUnit === "lb"
          ? 453.59237
          : baseUnit === "mt"
            ? 1_000_000
            : 1;
    return targetGrams / baseGrams;
  }

  function getConvertedDecimals(convertedValue: number, baseDecimals = 2): number {
    const abs = Math.abs(convertedValue);
    if (abs === 0) return baseDecimals;
    if (abs < 1) return 4;
    if (abs < 20) return Math.max(baseDecimals, 3);
    if (displayCurrency === "JPY" && abs >= 100) return 0;
    return baseDecimals;
  }

  const parsedFxAmount = Number(fxAmount);
  const fromRate = usdRates[fxFrom];
  const toRate = usdRates[fxTo];
  const convertedAmount =
    Number.isFinite(parsedFxAmount) &&
    parsedFxAmount >= 0 &&
    fromRate &&
    toRate
      ? parsedFxAmount * (toRate / fromRate)
      : null;
  const unitExchangeRate = fromRate && toRate ? toRate / fromRate : null;

  const filteredStocks = workingStocks.filter((stock) => {
    const q = stockSearch.trim().toLowerCase();
    if (!q) return true;
    return (
      stock.symbol.toLowerCase().includes(q) ||
      (stock.name || "").toLowerCase().includes(q)
    );
  });

  const filteredCrypto = workingCrypto.filter((coin) => {
    const q = cryptoSearch.trim().toLowerCase();
    if (!q) return true;
    const coinName = cryptoNames[coin.symbol] || "";
    return (
      coin.symbol.toLowerCase().includes(q) ||
      coinName.toLowerCase().includes(q)
    );
  });

  const filteredNews = news.filter((article) => {
    const q = newsSearch.trim().toLowerCase();
    if (!q) return true;
    return (
      article.title.toLowerCase().includes(q) ||
      (article.description || "").toLowerCase().includes(q) ||
      (article.source?.name || "").toLowerCase().includes(q)
    );
  });

  const filteredWatchlist = watchlist.filter((item) =>
    watchlistFilter === "all" ? true : item.type === watchlistFilter
  );

  const baseChartStocks =
    workingStocks.length > 0
      ? workingStocks.map((stock) => ({
          label: `${stock.name || stock.symbol} (${stock.symbol})`,
          symbol: getStockChartSymbol(stock.symbol, stock.exchange),
        }))
      : DEFAULT_CHART_STOCKS;

  const chartStocks = baseChartStocks.some(
    (stock) => stock.symbol === selectedSymbol
  )
    ? baseChartStocks
    : [
        ...baseChartStocks,
        {
          label: selectedSymbol.split(":").pop() || selectedSymbol,
          symbol: selectedSymbol,
        },
      ];

  const baseChartCrypto =
    workingCrypto.length > 0
      ? workingCrypto.map((coin) => ({
          label: `${cryptoNames[coin.symbol] || coin.symbol} (${coin.symbol})`,
          symbol: `BINANCE:${coin.symbol}USDT`,
        }))
      : [{ label: "Bitcoin (BTC)", symbol: "BINANCE:BTCUSDT" }];

  const chartCrypto = baseChartCrypto.some(
    (coin) => coin.symbol === selectedCryptoSymbol
  )
    ? baseChartCrypto
    : [
        ...baseChartCrypto,
        {
          label: selectedCryptoSymbol.split(":").pop() || selectedCryptoSymbol,
          symbol: selectedCryptoSymbol,
        },
      ];

  const loadMarkets = useCallback(async () => {
    setMarketLoading(true);
    setMarketError("");

    try {
      const response = await fetch("/api/markets");
      const data = await response.json();

      if (!response.ok) {
        throw new Error(data.error || "Market data unavailable");
      }

      setStocks(data.markets || []);
    } catch (err) {
      setMarketError(
        err instanceof Error ? err.message : "Unable to load markets"
      );
    } finally {
      setMarketLoading(false);
    }
  }, []);

  const loadCrypto = useCallback(async () => {
    setCryptoLoading(true);
    setCryptoError("");

    try {
      const response = await fetch("/api/crypto");
      const data = await response.json();

      if (!response.ok) {
        throw new Error(data.error || "Crypto data unavailable");
      }

      setCrypto(data.crypto || []);
    } catch (err) {
      setCryptoError(
        err instanceof Error ? err.message : "Unable to load crypto"
      );
    } finally {
      setCryptoLoading(false);
    }
  }, []);

  const loadCommodities = useCallback(async () => {
    setCommoditiesLoading(true);
    setCommoditiesError("");

    try {
      const response = await fetch("/api/commodities");
      const data = await response.json();

      if (!response.ok) {
        throw new Error(data.error || "Commodity data unavailable");
      }

      setCommodities(data.commodities || []);
    } catch (err) {
      setCommoditiesError(
        err instanceof Error ? err.message : "Unable to load commodities"
      );
    } finally {
      setCommoditiesLoading(false);
    }
  }, []);

  const loadForex = useCallback(async () => {
    setForexLoading(true);
    setForexError("");

    try {
      const response = await fetch("/api/forex");
      const data = await response.json();

      if (!response.ok) {
        throw new Error(data.error || "Currency exchange rates unavailable");
      }

      setForexPairs(data.pairs || []);
      if (data.usdRates && typeof data.usdRates === "object") {
        setUsdRates(data.usdRates);
      }
    } catch (err) {
      setForexError(
        err instanceof Error ? err.message : "Unable to load currency exchange"
      );
    } finally {
      setForexLoading(false);
    }
  }, []);

  const loadNews = useCallback(async (forceRefresh = false) => {
    setNewsLoading(true);
    setNewsError("");

    try {
      const response = await fetch(
        forceRefresh ? "/api/news?refresh=1" : "/api/news"
      );
      const data = await response.json();

      if (!response.ok) {
        throw new Error(data.error || "News unavailable");
      }

      setNews(data.articles || []);
    } catch (err) {
      setNewsError(
        err instanceof Error ? err.message : "Unable to load news"
      );
    } finally {
      setNewsLoading(false);
    }
  }, []);

  const loadIndiaMarkets = useCallback(
    async (silent = false, forceRefresh = false) => {
      if (!silent) {
        setIndiaLoading(true);
        setIndiaError("");
      }

      try {
        const response = await fetch(
          forceRefresh ? "/api/india?refresh=1" : "/api/india"
        );
        const data = await response.json();

        if (!response.ok) {
          throw new Error(data.error || "NSE India data unavailable");
        }

        setIndiaIndices(Array.isArray(data.indices) ? data.indices : []);
        setIndiaStocks(Array.isArray(data.stocks) ? data.stocks : []);
        setIndiaUpdatedAt(
          typeof data.updatedAt === "string" ? data.updatedAt : ""
        );
        setIndiaMarketState(
          typeof data.marketState === "string" ? data.marketState : ""
        );
        if (data.provider === "angel_one" || data.provider === "yahoo") {
          setIndiaProvider(data.provider);
        }
      } catch (err) {
        if (!silent) {
          setIndiaError(
            err instanceof Error
              ? err.message
              : "Unable to load NSE India market data"
          );
        }
      } finally {
        if (!silent) {
          setIndiaLoading(false);
        }
      }
    },
    []
  );

  const loadIndianIpos = useCallback(async (forceRefresh = false) => {
    setIndianIpoLoading(true);
    setIndianIpoError("");

    try {
      const res = await fetch(forceRefresh ? "/api/ipo?refresh=1" : "/api/ipo", {
        cache: "no-store",
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Unable to load Indian IPO data");
      }
      setIndianIpos(Array.isArray(data.ipos) ? data.ipos : []);
      if (data.counts) {
        setIndianIpoCounts(data.counts);
      }
      setIndianIpoUpdatedAt(
        typeof data.updatedAt === "string" ? data.updatedAt : ""
      );
      setIndianIpoSource(typeof data.source === "string" ? data.source : "");
    } catch (err) {
      setIndianIpoError(
        err instanceof Error ? err.message : "Unable to load Indian IPO data"
      );
    } finally {
      setIndianIpoLoading(false);
    }
  }, []);

  useEffect(() => {
    loadMarkets();
    loadIndiaMarkets();
    loadIndianIpos();
    loadCrypto();
    loadCommodities();
    loadForex();
    loadNews();
  }, [
    loadMarkets,
    loadIndiaMarkets,
    loadIndianIpos,
    loadCrypto,
    loadCommodities,
    loadForex,
    loadNews,
  ]);

  // Poll live NSE prices every 15s while page is visible
  useEffect(() => {
    const id = setInterval(() => {
      if (document.visibilityState === "visible") {
        void loadIndiaMarkets(true, false);
      }
    }, 15000);
    return () => clearInterval(id);
  }, [loadIndiaMarkets]);

  function triggerFaaaahMeme(symbol: string) {
    try {
      if (!faaaahAudioRef.current) {
        faaaahAudioRef.current = new Audio("/faaaah.mp3");
      }
      faaaahAudioRef.current.currentTime = 0;
      faaaahAudioRef.current.volume = 0.9;
      void faaaahAudioRef.current.play().catch(() => {});
    } catch {
      // Ignore audio playback errors in restricted environments
    }

    if (faaaahTimerRef.current) {
      clearTimeout(faaaahTimerRef.current);
    }
    setFaaaahToast({ id: Date.now(), symbol });
    faaaahTimerRef.current = setTimeout(() => {
      setFaaaahToast(null);
    }, 2200);
  }

  function addToWatchlist(
    symbol: string,
    type: WatchlistItem["type"]
  ) {
    const alreadyAdded = watchlist.some(
      (item) => item.symbol === symbol && item.type === type
    );

    if (alreadyAdded) return;

    saveWatchlist([...watchlist, { symbol, type }]);
    triggerFaaaahMeme(symbol);
  }

  function removeFromWatchlist(
    symbol: string,
    type: WatchlistItem["type"]
  ) {
    saveWatchlist(
      watchlist.filter(
        (item) => !(item.symbol === symbol && item.type === type)
      )
    );
  }

  function isInWatchlist(
    symbol: string,
    type: WatchlistItem["type"]
  ) {
    return watchlist.some(
      (item) => item.symbol === symbol && item.type === type
    );
  }

  function openWatchlistChart(
    symbol: string,
    type: WatchlistItem["type"]
  ) {
    if (type === "india") {
      setSelectedIndiaSymbol(`NSE:${symbol}`);
      document.getElementById("india-nse-chart")?.scrollIntoView({
        behavior: "smooth",
      });
    } else if (type === "crypto") {
      setSelectedCryptoSymbol(`BINANCE:${symbol}USDT`);
      document.getElementById("crypto-chart")?.scrollIntoView({
        behavior: "smooth",
      });
    } else if (type === "forex") {
      const matchedPair = workingForex.find(
        (entry) => entry.symbol === symbol
      );
      setSelectedForexSymbol(matchedPair?.chartSymbol || "FX:EURUSD");
      document.getElementById("forex-chart")?.scrollIntoView({
        behavior: "smooth",
      });
    } else if (type === "commodity") {
      const matchedCommodity = workingCommodities.find(
        (entry) => entry.symbol === symbol
      );
      if (matchedCommodity?.category === "Energy") {
        setSelectedEnergySymbol(matchedCommodity.chartSymbol || "TVC:USOIL");
        document.getElementById("energy-chart")?.scrollIntoView({
          behavior: "smooth",
        });
      } else {
        setSelectedMetalSymbol(matchedCommodity?.chartSymbol || "TVC:GOLD");
        document.getElementById("metal-chart")?.scrollIntoView({
          behavior: "smooth",
        });
      }
    } else {
      const matchedStock = workingStocks.find(
        (entry) => entry.symbol === symbol
      );
      const chartSymbol = getStockChartSymbol(
        symbol,
        matchedStock?.exchange
      );

      setSelectedSymbol(chartSymbol);
      document.getElementById("charts")?.scrollIntoView({
        behavior: "smooth",
      });
    }
  }

  async function askAnalyst(
    overrideQuestion?: string,
    overrideTicker?: string,
    mode?: "default" | "ipo"
  ) {
    const promptText = (overrideQuestion ?? question).trim();
    if (!promptText || loading) return;

    const effectiveMode =
      mode ?? (/\bipo\b/i.test(promptText) ? "ipo" : "default");

    if (overrideQuestion !== undefined) {
      setQuestion(overrideQuestion);
    }
    if (overrideTicker !== undefined) {
      setAnalystTicker(overrideTicker === "NONE" ? "AUTO" : overrideTicker);
    }

    setLoading(true);
    setAnswer("");
    setQuantResult(null);
    setError("");
    setAnalysisRunId((prev) => prev + 1);
    setAnalystTiming({ elapsedMs: 0, cached: false, streaming: true });

    try {
      const response = await fetch("/api/analyst", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          question: promptText,
          ticker:
            effectiveMode === "ipo"
              ? "NONE"
              : (overrideTicker ?? analystTicker),
          mode: effectiveMode,
          stream: true,
        }),
      });

      const contentType = response.headers.get("content-type") || "";
      if (contentType.includes("application/x-ndjson") && response.body) {
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";

        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });

          const lines = buffer.split("\n");
          buffer = lines.pop() ?? "";

          for (const line of lines) {
            const trimmed = line.trim();
            if (!trimmed) continue;
            let event: {
              type?: string;
              quant?: QuantAnalysis | null;
              text?: string;
              cached?: boolean;
              elapsedMs?: number;
              error?: string;
            };
            try {
              event = JSON.parse(trimmed);
            } catch {
              continue;
            }
            if (event.type === "quant") {
              setQuantResult(event.quant ?? null);
            } else if (event.type === "delta" && typeof event.text === "string") {
              setAnswer((prev) => prev + event.text);
            } else if (event.type === "done") {
              setAnalystTiming({
                elapsedMs: Number(event.elapsedMs) || 0,
                cached: Boolean(event.cached),
                streaming: false,
              });
            } else if (event.type === "error") {
              throw new Error(event.error || "AI request failed");
            }
          }
        }
      } else {
        const data = await response.json();

        if (!response.ok) {
          throw new Error(data.error || "AI request failed");
        }

        setAnswer(data.answer);
        setQuantResult(data.quant || null);
        setAnalystTiming({
          elapsedMs: Number(data.elapsedMs) || 0,
          cached: Boolean(data.cached),
          streaming: false,
        });
      }
    } catch (err) {
      setAnalystTiming(null);
      setError(
        err instanceof Error ? err.message : "Something went wrong"
      );
    } finally {
      setLoading(false);
    }
  }

  function askAboutAsset(
    promptText: string,
    explicitSymbol?: string,
    mode?: "default" | "ipo"
  ) {
    document.getElementById("analyst")?.scrollIntoView({
      behavior: "smooth",
    });
    void askAnalyst(promptText, explicitSymbol ?? "AUTO", mode);
  }

  async function analyzeNews(article: NewsArticle) {
    if (analyzingNews) return;

    const articleKey = article.url;
    setAnalyzingNews(articleKey);
    setNewsAnalysisErrors((prev) => {
      const next = { ...prev };
      delete next[articleKey];
      return next;
    });

    try {
      const response = await fetch("/api/news/analyze", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: article.title,
          description: article.description || "",
        }),
      });

      const data = await response.json();

      if (!response.ok) {
        throw new Error(data.error || "News analysis failed");
      }

      setNewsAnalyses((prev) => ({
        ...prev,
        [articleKey]: data.analysis,
      }));
    } catch (err) {
      setNewsAnalysisErrors((prev) => ({
        ...prev,
        [articleKey]:
          err instanceof Error ? err.message : "Unable to analyze news",
      }));
    } finally {
      setAnalyzingNews("");
    }
  }

  function renderNewsArticle(article: NewsArticle, index: number) {
    const analysis = newsAnalyses[article.url];
    const analysisError = newsAnalysisErrors[article.url];
    const showImage =
      Boolean(article.urlToImage) &&
      isSafeHttpUrl(article.urlToImage as string) &&
      !brokenImages[article.url];
    const hasSafeArticleUrl = isSafeHttpUrl(article.url);

    return (
      <RgbCard
        key={`${article.url}-${index}`}
        outerClassName="h-full"
        className="h-full bg-[var(--mtk-card)] p-5"
      >
        <article className="h-full">
          {showImage && article.urlToImage && (
            <Image
              src={article.urlToImage}
              alt=""
              width={600}
              height={320}
              unoptimized
              onError={() =>
                setBrokenImages((prev) => ({
                  ...prev,
                  [article.url]: true,
                }))
              }
              className="mb-4 h-40 w-full rounded-lg object-cover"
            />
          )}

          <p className="mb-2 text-xs text-cyan-400">
            {article.source?.name || "Financial News"}
          </p>

          <h3 className="mb-3 font-semibold leading-6">
            {article.title}
          </h3>

          <p className="mb-4 text-sm leading-6 text-slate-400">
            {article.description ||
              "Read the full article for more details."}
          </p>

          <div className="flex items-center justify-between gap-3">
            <span className="text-xs text-slate-500">
              {article.publishedAt
                ? new Date(article.publishedAt).toLocaleDateString()
                : ""}
            </span>

            {hasSafeArticleUrl && (
              <a
                href={article.url}
                target="_blank"
                rel="noopener noreferrer"
                className="text-sm font-semibold text-cyan-400 hover:underline"
              >
                Read More →
              </a>
            )}
          </div>

          <RgbCard
            hoverable={false}
            interactiveSpotlight={false}
            variant="gemini"
            outerClassName="mt-4"
            className="bg-[var(--mtk-inset)] p-[1px]"
          >
            <button
              type="button"
              onClick={() => analyzeNews(article)}
              disabled={analyzingNews !== ""}
              className="flex w-full items-center justify-center gap-2 rounded-[10px] bg-[var(--mtk-inset)] px-4 py-3 font-semibold text-cyan-200 transition hover:bg-[var(--mtk-active)] disabled:opacity-50"
            >
              <GeminiSparkle className="h-4 w-4" />
              <span>
                {analyzingNews === article.url
                  ? "Analysing with Gemini..."
                  : "Analyze with AI"}
              </span>
            </button>
          </RgbCard>

          {analysis && (
            <RgbCard
              hoverable={false}
              variant="gemini"
              outerClassName="mt-4"
              className="bg-[var(--mtk-inset)] p-4 text-sm text-slate-200"
            >
              <p className="mb-2 flex items-center gap-2 font-semibold">
                <GeminiSparkle className="h-4 w-4" />
                <span className="bg-gradient-to-r from-sky-400 via-blue-400 to-purple-400 bg-clip-text text-transparent drop-shadow-[0_0_10px_rgba(66,133,244,0.6)]">
                  GEMINI AI ANALYSIS
                </span>
              </p>
              <MarkdownRenderer content={analysis} />
            </RgbCard>
          )}

          {analysisError && (
            <p className="mt-3 text-sm text-red-400">
              {analysisError}
            </p>
          )}
        </article>
      </RgbCard>
    );
  }

  return (
    <main className="min-h-screen bg-[var(--mtk-bg)] text-white transition-colors duration-300">
      <header className="sticky top-0 z-40 border-b border-slate-800/70 bg-[var(--mtk-header)] px-6 py-2.5 backdrop-blur-md transition-colors duration-300">
        <div className="mx-auto max-w-7xl space-y-1.5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <a
              href="#"
              aria-label="MARKTICKR Home"
              className="transition hover:opacity-95"
            >
              <MarktickrLogo />
            </a>

            <div className="flex flex-wrap items-center gap-2.5">
              <label htmlFor="theme-select-header" className="sr-only">
                Select background theme
              </label>
              <select
                id="theme-select-header"
                value={bgTheme}
                onChange={(e) => saveTheme(e.target.value as AppTheme)}
                aria-label="Background theme"
                className="rounded-lg border border-cyan-500/40 bg-[var(--mtk-control)] px-3 py-1.5 text-xs font-semibold text-slate-200 outline-none transition hover:border-cyan-400 focus:border-cyan-400"
              >
                <option value="oled">● Black Theme (OLED)</option>
                <option value="navy">◆ Navy Theme</option>
              </select>

              <label htmlFor="global-currency-header" className="sr-only">
                Display currency
              </label>
              <select
                id="global-currency-header"
                value={displayCurrency}
                onChange={(e) => setDisplayCurrency(e.target.value)}
                aria-label="Global display currency"
                className="rounded-lg border border-emerald-500/50 bg-[var(--mtk-control)] px-3 py-1.5 text-xs font-semibold text-emerald-300 outline-none transition hover:border-emerald-400 focus:border-emerald-400"
              >
                {currencyOptions.map((code) => (
                  <option key={code} value={code}>
                    {CURRENCY_SYMBOLS[code] || ""} {code}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <nav className="flex flex-wrap items-center gap-1 border-t border-slate-800/60 pt-1.5 text-xs text-slate-300 sm:text-sm">
            <div
              ref={stocksMenuRef}
              onMouseEnter={() => setStocksMenuOpen(true)}
              onMouseLeave={() => setStocksMenuOpen(false)}
              className="relative"
            >
              <button
                type="button"
                onClick={() => setStocksMenuOpen((prev) => !prev)}
                aria-expanded={stocksMenuOpen}
                aria-haspopup="menu"
                className="flex items-center gap-1 rounded-lg px-2.5 py-1 transition hover:bg-slate-800/80 hover:text-cyan-300 focus:outline-none"
              >
                <span>Stocks</span>
                <svg
                  viewBox="0 0 16 16"
                  fill="none"
                  className={`h-3 w-3 transition-transform duration-150 ${
                    stocksMenuOpen
                      ? "rotate-180 text-cyan-300"
                      : "text-slate-400"
                  }`}
                  aria-hidden="true"
                >
                  <path
                    d="M4 6l4 4 4-4"
                    stroke="currentColor"
                    strokeWidth="1.6"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              </button>

              {stocksMenuOpen && (
                <div
                  role="menu"
                  className="absolute left-0 top-full z-50 pt-1.5"
                >
                  <div className="w-52 rounded-xl border border-slate-700/80 bg-[var(--mtk-panel)] p-1.5 shadow-2xl backdrop-blur-md">
                    <a
                      role="menuitem"
                      href="#india-nse"
                      onClick={() => setStocksMenuOpen(false)}
                      className="flex items-center justify-between rounded-lg px-3 py-2 text-xs font-semibold text-slate-200 transition hover:bg-slate-800/90 hover:text-amber-300"
                    >
                      <span>Indian (NSE)</span>
                      <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-bold text-amber-300">
                        INR
                      </span>
                    </a>
                    <a
                      role="menuitem"
                      href="#markets"
                      onClick={() => setStocksMenuOpen(false)}
                      className="mt-0.5 flex items-center justify-between rounded-lg px-3 py-2 text-xs font-semibold text-slate-200 transition hover:bg-slate-800/90 hover:text-cyan-300"
                    >
                      <span>US Market</span>
                      <span className="rounded bg-cyan-500/15 px-1.5 py-0.5 text-[10px] font-bold text-cyan-300">
                        USD
                      </span>
                    </a>
                  </div>
                </div>
              )}
            </div>
            <a
              href="#ipo"
              className="rounded-lg px-2.5 py-1 transition hover:bg-slate-800/80 hover:text-amber-300"
            >
              IPO
            </a>
            <a
              href="#heatmaps"
              className="rounded-lg px-2.5 py-1 transition hover:bg-slate-800/80 hover:text-emerald-300"
            >
              Heatmaps
            </a>
            <a
              href="#crypto"
              className="rounded-lg px-2.5 py-1 transition hover:bg-slate-800/80 hover:text-purple-300"
            >
              Crypto
            </a>
            <a
              href="#metals"
              className="rounded-lg px-2.5 py-1 transition hover:bg-slate-800/80 hover:text-amber-300"
            >
              Metals
            </a>
            <a
              href="#energy"
              className="rounded-lg px-2.5 py-1 transition hover:bg-slate-800/80 hover:text-sky-300"
            >
              Energy
            </a>
            <a
              href="#forex"
              className="rounded-lg px-2.5 py-1 transition hover:bg-slate-800/80 hover:text-emerald-300"
            >
              Forex
            </a>
            <a
              href="#charts"
              className="rounded-lg px-2.5 py-1 transition hover:bg-slate-800/80 hover:text-cyan-300"
            >
              Charts
            </a>
            <a
              href="#analyst"
              className="rounded-lg px-2.5 py-1 transition hover:bg-slate-800/80 hover:text-sky-300"
            >
              AI Analyst
            </a>
            <a
              href="#watchlist"
              className="rounded-lg px-2.5 py-1 transition hover:bg-slate-800/80 hover:text-cyan-300"
            >
              Watchlist
            </a>
            <a
              href="#news"
              className="rounded-lg px-2.5 py-1 transition hover:bg-slate-800/80 hover:text-cyan-300"
            >
              News
            </a>
          </nav>
        </div>
      </header>

      <div className="mx-auto max-w-7xl px-6 py-10">
        <section className="mb-12">
          <div className="mb-4 inline-flex items-center gap-2 rounded-full border border-cyan-500/30 bg-[var(--mtk-control)] px-3.5 py-1.5 text-xs font-semibold uppercase tracking-[0.18em] text-cyan-300">
            <span className="h-2 w-2 animate-pulse rounded-full bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.9)]" />
            <span>Multi-Asset Financial Intelligence Terminal</span>
          </div>

          <h1 className="text-4xl font-bold tracking-tight text-white sm:text-5xl">
            Real-Time Market Intelligence.
            <span className="mt-1 block bg-gradient-to-r from-cyan-300 via-sky-400 to-blue-400 bg-clip-text text-transparent">
              Built for Decisive Research.
            </span>
          </h1>

          <p className="mt-4 max-w-2xl text-base leading-7 text-slate-300">
            Track live pricing across US equities, digital assets, precious metals,
            energy benchmarks, and global forex—paired with interactive TradingView
            charts, curated market news, and Gemini-powered financial analysis.
          </p>

          <div className="mt-6 flex flex-wrap gap-3">
            <a
              href="#markets"
              className="rounded-full border border-cyan-500/40 bg-[var(--mtk-card)] px-4 py-2 text-xs font-semibold text-cyan-300 transition hover:-translate-y-0.5 hover:border-cyan-400 hover:shadow-[0_0_14px_rgba(34,211,238,0.25)]"
            >
              Stocks ({workingStocks.length})
            </a>
            <a
              href="#crypto"
              className="rounded-full border border-purple-500/40 bg-[var(--mtk-card)] px-4 py-2 text-xs font-semibold text-purple-300 transition hover:-translate-y-0.5 hover:border-purple-400 hover:shadow-[0_0_14px_rgba(192,132,252,0.25)]"
            >
              Crypto ({workingCrypto.length})
            </a>
            <a
              href="#metals"
              className="rounded-full border border-amber-500/40 bg-[var(--mtk-card)] px-4 py-2 text-xs font-semibold text-amber-300 transition hover:-translate-y-0.5 hover:border-amber-400 hover:shadow-[0_0_14px_rgba(245,158,11,0.25)]"
            >
              Metals ({workingMetals.length})
            </a>
            <a
              href="#energy"
              className="rounded-full border border-sky-500/40 bg-[var(--mtk-card)] px-4 py-2 text-xs font-semibold text-sky-300 transition hover:-translate-y-0.5 hover:border-sky-400 hover:shadow-[0_0_14px_rgba(56,189,248,0.25)]"
            >
              Energy ({workingEnergy.length})
            </a>
            <a
              href="#forex"
              className="rounded-full border border-emerald-500/40 bg-[var(--mtk-card)] px-4 py-2 text-xs font-semibold text-emerald-300 transition hover:-translate-y-0.5 hover:border-emerald-400 hover:shadow-[0_0_14px_rgba(16,185,129,0.25)]"
            >
              Forex ({workingForex.length})
            </a>
            <a
              href="#analyst"
              className="flex items-center gap-1.5 rounded-full border border-blue-500/40 bg-[var(--mtk-card)] px-4 py-2 text-xs font-semibold text-sky-200 transition hover:-translate-y-0.5 hover:border-blue-400 hover:shadow-[0_0_16px_rgba(66,133,244,0.3)]"
            >
              <GeminiSparkle className="h-3.5 w-3.5" />
              <span>Ask Gemini AI</span>
            </a>
          </div>

          <div className="mt-6 flex flex-wrap items-center justify-between gap-4 rounded-xl border border-emerald-500/30 bg-[var(--mtk-control)] px-4 py-3">
            <div className="flex flex-wrap items-center gap-3">
              <span className="text-xs font-semibold uppercase tracking-wider text-emerald-300">
                View Currency
              </span>
              <div className="flex flex-wrap gap-1.5">
                {["USD", "EUR", "GBP", "INR", "JPY", "AED"].map((code) => (
                  <button
                    key={code}
                    type="button"
                    onClick={() => setDisplayCurrency(code)}
                    className={`rounded-md px-2.5 py-1 text-xs font-semibold transition ${
                      displayCurrency === code
                        ? "bg-emerald-400 text-slate-950"
                        : "border border-slate-700 bg-[var(--mtk-inset)] text-slate-300 hover:border-emerald-400/60"
                    }`}
                  >
                    {CURRENCY_SYMBOLS[code]} {code}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-3">
              {displayCurrency !== "USD" && (
                <span className="text-xs text-slate-400">
                  1 USD = {displayPrefix}
                  {displayRate.toFixed(displayCurrency === "JPY" ? 2 : 4)}{" "}
                  {displayCurrency}
                </span>
              )}
              <label htmlFor="global-currency-select" className="sr-only">
                Select currency to view entire dashboard
              </label>
              <select
                id="global-currency-select"
                value={displayCurrency}
                onChange={(e) => setDisplayCurrency(e.target.value)}
                className="rounded-lg border border-emerald-500/50 bg-[var(--mtk-inset)] px-3 py-2 text-sm font-medium text-white outline-none focus:border-emerald-400"
              >
                {currencyOptions.map((code) => (
                  <option key={code} value={code}>
                    {CURRENCY_LABELS[code] || code}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </section>

        <Reveal delay={0.1}>
          <section id="markets" className="mb-12">
            <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
              <h2 className="text-2xl font-semibold">
                US Market Watch
              </h2>

              <div className="flex flex-wrap items-center gap-2">
                <label htmlFor="stock-search" className="sr-only">
                  Search US stocks
                </label>
                <input
                  id="stock-search"
                  type="search"
                  value={stockSearch}
                  onChange={(e) => setStockSearch(e.target.value)}
                  placeholder="Search stocks..."
                  className="rounded-lg border border-slate-700 bg-[var(--mtk-card)] px-3 py-2 text-sm text-white placeholder-slate-400 outline-none transition focus:border-cyan-400"
                />
                <button
                  type="button"
                  onClick={() => void loadMarkets()}
                  disabled={marketLoading}
                  className="rounded-lg border border-cyan-500/50 bg-[var(--mtk-card)] px-3 py-2 text-sm font-medium text-cyan-300 transition hover:bg-cyan-400 hover:text-slate-950 disabled:opacity-50"
                >
                  {marketLoading ? "Refreshing..." : "Refresh"}
                </button>
              </div>
            </div>

            {marketLoading && (
              <LoadingSkeleton type="market" count={4} />
            )}

            {marketError && (
              <p className="text-red-400">{marketError}</p>
            )}

            {!marketLoading && !marketError && filteredStocks.length === 0 && (
              <p className="text-slate-400">
                {stockSearch.trim()
                  ? `No stocks matching "${stockSearch.trim()}".`
                  : "No working stock data available right now."}
              </p>
            )}

            {!marketLoading && !marketError && filteredStocks.length > 0 && (
              <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
                {filteredStocks
                  .slice(
                    0,
                    showAllStocks || stockSearch.trim()
                      ? filteredStocks.length
                      : 4
                  )
                  .map((stock) => {
                    const stockChartSymbol = getStockChartSymbol(
                      stock.symbol,
                      stock.exchange
                    );

                    const added = isInWatchlist(stock.symbol, "stock");

                    return (
                      <RgbCard
                        key={stock.symbol}
                        outerClassName="h-full"
                        className={`relative h-full p-5 ${
                          selectedSymbol === stockChartSymbol
                            ? "bg-[var(--mtk-active)]"
                            : "bg-[var(--mtk-card)]"
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => setSelectedSymbol(stockChartSymbol)}
                          className="w-full pr-9 text-left"
                        >
                          <p className="text-sm text-slate-400">
                            {stock.symbol}
                          </p>

                          <h3 className="mt-2 font-semibold">
                            {stock.name || stock.symbol}
                          </h3>

                          <p className="mt-3 text-2xl font-bold">
                            <AnimatedNumber
                              value={convertUsd(Number(stock.price))}
                              prefix={displayPrefix}
                              decimals={getConvertedDecimals(
                                convertUsd(Number(stock.price)),
                                2
                              )}
                            />
                          </p>

                          <p
                            className={`mt-2 text-sm ${
                              Number(stock.change) >= 0
                                ? "text-green-400"
                                : "text-red-400"
                            }`}
                          >
                            {stock.change
                              ? `${Number(stock.change) >= 0 ? "+" : ""}${convertUsd(
                                  Number(stock.change)
                                ).toFixed(
                                  getConvertedDecimals(
                                    convertUsd(Number(stock.price)),
                                    2
                                  )
                                )}`
                              : "—"}
                            {" ("}
                            {stock.percent_change
                              ? `${Number(stock.percent_change) >= 0 ? "+" : ""}${Number(stock.percent_change).toFixed(2)}%`
                              : "—"}
                            {")"}
                          </p>
                        </button>

                        <div className="absolute right-4 top-4">
                          <RgbButton
                            title={
                              added
                                ? "Remove from Watchlist"
                                : "Add to Watchlist"
                            }
                            className={`h-8 w-8 rounded-full text-xl font-semibold ${
                              added
                                ? "bg-green-950 text-green-400"
                                : "bg-[var(--mtk-card)] text-cyan-400"
                            }`}
                            onClick={() =>
                              added
                                ? removeFromWatchlist(stock.symbol, "stock")
                                : addToWatchlist(stock.symbol, "stock")
                            }
                          >
                            {added ? "✓" : "+"}
                          </RgbButton>
                        </div>
                      </RgbCard>
                    );
                  })}
              </div>
            )}

            {filteredStocks.length > 4 && !stockSearch.trim() && (
              <div className="mt-6 text-center">
                <button
                  type="button"
                  onClick={() => setShowAllStocks(!showAllStocks)}
                  className="rounded-lg border border-cyan-500 px-6 py-3 font-semibold text-cyan-400 transition hover:bg-cyan-400 hover:text-slate-950"
                >
                  {showAllStocks ? "Show Less ↑" : "View More Stocks ↓"}
                </button>
              </div>
            )}

            <div id="charts" className="mt-8">
              <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h3 className="mb-1 text-xl font-semibold">
                    {selectedSymbol.split(":").pop()} Stock Chart
                  </h3>

                  <p className="text-sm text-slate-400">
                    Click a stock card or use the selector to change the chart.
                  </p>
                </div>

                <button
                  type="button"
                  onClick={() =>
                    askAboutAsset(
                      `Analyze ${selectedSymbol.split(":").pop()} stock outlook, fundamentals, and key risks.`
                    )
                  }
                  className="flex items-center gap-2 rounded-lg border border-blue-500/50 bg-[var(--mtk-card)] px-4 py-2 text-sm font-semibold text-sky-200 transition hover:border-blue-400 hover:shadow-[0_0_16px_rgba(66,133,244,0.3)]"
                >
                  <GeminiSparkle className="h-3.5 w-3.5" />
                  <span>Ask AI about {selectedSymbol.split(":").pop()}</span>
                </button>
              </div>

              <div className="mb-4">
                <label
                  htmlFor="stock-chart-select"
                  className="mb-2 block text-sm text-slate-400"
                >
                  Select a stock
                </label>

                <select
                  id="stock-chart-select"
                  value={selectedSymbol}
                  onChange={(e) => setSelectedSymbol(e.target.value)}
                  className="rounded-lg border border-slate-700 bg-[var(--mtk-card)] px-4 py-3 text-white outline-none focus:border-cyan-400"
                >
                  {chartStocks.map((stock) => (
                    <option key={stock.symbol} value={stock.symbol}>
                      {stock.label}
                    </option>
                  ))}
                </select>
              </div>

              <StockChart
                key={selectedSymbol}
                symbol={selectedSymbol}
                displayCurrency={displayCurrency}
                currencyRate={displayRate}
                currencySymbol={displaySymbol}
                theme={bgTheme}
              />
            </div>
          </section>
        </Reveal>

        <IndiaNseSection
          indices={indiaIndices}
          stocks={indiaStocks}
          loading={indiaLoading}
          error={indiaError}
          updatedAt={indiaUpdatedAt}
          marketState={indiaMarketState}
          provider={indiaProvider}
          onRefresh={() => void loadIndiaMarkets(false, true)}
          displayCurrency={displayCurrency}
          displayRate={displayRate}
          displaySymbol={displaySymbol}
          inrPerUsd={usdRates.INR || 85}
          selectedChartSymbol={selectedIndiaSymbol}
          onSelectChartSymbol={setSelectedIndiaSymbol}
          theme={bgTheme}
          isInWatchlist={(sym) => isInWatchlist(sym, "india")}
          onToggleWatchlist={(sym) =>
            isInWatchlist(sym, "india")
              ? removeFromWatchlist(sym, "india")
              : addToWatchlist(sym, "india")
          }
          onAskAi={(prompt, yahooSymbol) => askAboutAsset(prompt, yahooSymbol)}
        />

        <IndianIpoSection
          ipos={indianIpos}
          counts={indianIpoCounts}
          loading={indianIpoLoading}
          error={indianIpoError}
          updatedAt={indianIpoUpdatedAt}
          source={indianIpoSource}
          onRefresh={() => void loadIndianIpos(true)}
          displayCurrency={displayCurrency}
          displayRate={displayRate}
          displaySymbol={displaySymbol}
          inrPerUsd={usdRates.INR || 85}
          onAskAi={(prompt) => askAboutAsset(prompt, "NONE", "ipo")}
        />

        <MarketHeatmapSection
          usStocks={workingStocks}
          indiaStocks={indiaStocks}
          usLoading={marketLoading}
          indiaLoading={indiaLoading}
          displayCurrency={displayCurrency}
          displayRate={displayRate}
          displaySymbol={displaySymbol}
          inrPerUsd={usdRates.INR || 85}
          onSelectUsStock={(chartSym) => {
            setSelectedSymbol(chartSym);
            document
              .getElementById("charts")
              ?.scrollIntoView({ behavior: "smooth" });
          }}
          onSelectIndiaStock={(chartSym) => {
            setSelectedIndiaSymbol(chartSym);
            document
              .getElementById("india-nse-chart")
              ?.scrollIntoView({ behavior: "smooth" });
          }}
        />

        <section id="crypto" className="mb-12">
          <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="mb-1 text-2xl font-semibold">
                Crypto Market
              </h2>

              <p className="text-sm text-slate-400">
                Cryptocurrency prices and 24-hour market movements.
                Prices shown in {displayCurrency}.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <label htmlFor="crypto-search" className="sr-only">
                Search cryptocurrencies
              </label>
              <input
                id="crypto-search"
                type="search"
                value={cryptoSearch}
                onChange={(e) => setCryptoSearch(e.target.value)}
                placeholder="Search crypto..."
                className="rounded-lg border border-slate-700 bg-[var(--mtk-card)] px-3 py-2 text-sm text-white placeholder-slate-400 outline-none transition focus:border-purple-400"
              />
              <button
                type="button"
                onClick={() => void loadCrypto()}
                disabled={cryptoLoading}
                className="rounded-lg border border-purple-500/50 bg-[var(--mtk-card)] px-3 py-2 text-sm font-medium text-purple-300 transition hover:bg-purple-400 hover:text-slate-950 disabled:opacity-50"
              >
                {cryptoLoading ? "Refreshing..." : "Refresh"}
              </button>
            </div>
          </div>

          {cryptoLoading && (
            <LoadingSkeleton type="market" count={4} />
          )}

          {cryptoError && (
            <p className="text-red-400">{cryptoError}</p>
          )}

          {!cryptoLoading && !cryptoError && filteredCrypto.length === 0 && (
            <p className="text-slate-400">
              {cryptoSearch.trim()
                ? `No cryptocurrencies matching "${cryptoSearch.trim()}".`
                : "No working cryptocurrency data available right now."}
            </p>
          )}

          {!cryptoLoading && !cryptoError && filteredCrypto.length > 0 && (
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              {filteredCrypto
                .slice(
                  0,
                  showAllCrypto || cryptoSearch.trim()
                    ? filteredCrypto.length
                    : 4
                )
                .map((coin) => {
                  const tradingSymbol = `BINANCE:${coin.symbol}USDT`;
                  const added = isInWatchlist(coin.symbol, "crypto");

                  return (
                    <RgbCard
                      key={coin.symbol}
                      outerClassName="h-full"
                      className={`relative h-full p-5 ${
                        selectedCryptoSymbol === tradingSymbol
                          ? "bg-[#1c1b38]"
                          : "bg-[var(--mtk-card)]"
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() =>
                          setSelectedCryptoSymbol(tradingSymbol)
                        }
                        className="w-full pr-9 text-left"
                      >
                        <p className="text-sm text-slate-400">
                          {coin.symbol}
                        </p>

                        <h3 className="mt-2 font-semibold">
                          {cryptoNames[coin.symbol] || coin.symbol}
                        </h3>

                        <p className="mt-3 text-2xl font-bold">
                          <AnimatedNumber
                            value={convertUsd(Number(coin.price))}
                            prefix={displayPrefix}
                            decimals={getConvertedDecimals(
                              convertUsd(Number(coin.price)),
                              getCryptoDecimals(Number(coin.price))
                            )}
                          />
                        </p>

                        <p
                          className={`mt-2 text-sm ${
                            Number(coin.change) >= 0
                              ? "text-green-400"
                              : "text-red-400"
                          }`}
                        >
                          {Number(coin.change) >= 0 ? "+" : ""}
                          {convertUsd(Number(coin.change)).toFixed(
                            getConvertedDecimals(
                              convertUsd(Number(coin.change)),
                              getCryptoDecimals(Number(coin.change))
                            )
                          )}
                          {" ("}
                          {Number(coin.percent_change) >= 0 ? "+" : ""}
                          {Number(coin.percent_change).toFixed(2)}%
                          {")"}
                        </p>

                        <p className="mt-3 text-xs text-slate-500">
                          24h volume: {displayPrefix}
                          {convertUsd(Number(coin.volume)).toLocaleString(
                            "en-US",
                            {
                              maximumFractionDigits: 0,
                            }
                          )}
                        </p>
                      </button>

                      <div className="absolute right-4 top-4">
                        <RgbButton
                          title={
                            added
                              ? "Remove from Watchlist"
                              : "Add to Watchlist"
                          }
                          className={`h-8 w-8 rounded-full text-xl font-semibold ${
                            added
                              ? "bg-green-950 text-green-400"
                              : "bg-[var(--mtk-card)] text-purple-400"
                          }`}
                          onClick={() =>
                            added
                              ? removeFromWatchlist(coin.symbol, "crypto")
                              : addToWatchlist(coin.symbol, "crypto")
                          }
                        >
                          {added ? "✓" : "+"}
                        </RgbButton>
                      </div>
                    </RgbCard>
                  );
                })}
            </div>
          )}

          {filteredCrypto.length > 4 && !cryptoSearch.trim() && (
            <div className="mt-6 text-center">
              <button
                type="button"
                onClick={() => setShowAllCrypto(!showAllCrypto)}
                className="rounded-lg border border-purple-500 px-6 py-3 font-semibold text-purple-400 transition hover:bg-purple-400 hover:text-slate-950"
              >
                {showAllCrypto ? "Show Less ↑" : "View More Crypto ↓"}
              </button>
            </div>
          )}

          <div id="crypto-chart" className="mt-8">
            <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="mb-1 text-xl font-semibold">
                  {selectedCryptoSymbol.split(":").pop()} Crypto Chart
                </h3>

                <p className="text-sm text-slate-400">
                  Click a cryptocurrency card or use the selector to change the chart.
                </p>
              </div>

              <button
                type="button"
                onClick={() =>
                  askAboutAsset(
                    `Analyze ${selectedCryptoSymbol.split(":").pop()} cryptocurrency trend, adoption catalysts, and key risks.`
                  )
                }
                className="flex items-center gap-2 rounded-lg border border-blue-500/50 bg-[var(--mtk-card)] px-4 py-2 text-sm font-semibold text-sky-200 transition hover:border-blue-400 hover:shadow-[0_0_16px_rgba(66,133,244,0.3)]"
              >
                <GeminiSparkle className="h-3.5 w-3.5" />
                <span>
                  Ask AI about {selectedCryptoSymbol.split(":").pop()}
                </span>
              </button>
            </div>

            <div className="mb-4">
              <label
                htmlFor="crypto-chart-select"
                className="mb-2 block text-sm text-slate-400"
              >
                Select a cryptocurrency
              </label>

              <select
                id="crypto-chart-select"
                value={selectedCryptoSymbol}
                onChange={(e) => setSelectedCryptoSymbol(e.target.value)}
                className="rounded-lg border border-slate-700 bg-[var(--mtk-card)] px-4 py-3 text-white outline-none focus:border-purple-400"
              >
                {chartCrypto.map((coin) => (
                  <option key={coin.symbol} value={coin.symbol}>
                    {coin.label}
                  </option>
                ))}
              </select>
            </div>

            <StockChart
              key={selectedCryptoSymbol}
              symbol={selectedCryptoSymbol}
              displayCurrency={displayCurrency}
              currencyRate={displayRate}
              currencySymbol={displaySymbol}
              theme={bgTheme}
            />
          </div>
        </section>

        {/* METALS COMMODITIES */}
        <section id="metals" className="mb-12">
          <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
            <div>
              <p className="mb-1 bg-gradient-to-r from-amber-300 via-yellow-200 to-orange-400 bg-clip-text text-sm font-semibold tracking-widest text-transparent drop-shadow-[0_0_10px_rgba(245,158,11,0.55)]">
                PRECIOUS &amp; INDUSTRIAL METALS
              </p>

              <h2 className="text-2xl font-semibold">
                Metals Market
              </h2>

              <p className="mt-2 text-sm text-slate-400">
                Gold, Silver, Copper, Platinum, and more metal benchmarks in{" "}
                {displayCurrency}.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div
                role="group"
                aria-label="Metal weight unit"
                className="inline-flex flex-wrap items-center gap-1 rounded-lg border border-amber-500/30 bg-[var(--mtk-control)] p-1 text-xs font-semibold"
              >
                {(
                  [
                    { id: "1g", label: "1 gm" },
                    { id: "10g", label: "10 gm" },
                    { id: "100g", label: "100 gm" },
                    { id: "1kg", label: "1 kg" },
                  ] as const
                ).map((w) => (
                  <button
                    key={w.id}
                    type="button"
                    onClick={() => {
                      setMetalCardUnits({});
                      setMetalWeight((prev) => (prev === w.id ? null : w.id));
                    }}
                    aria-pressed={metalWeight === w.id}
                    className={`rounded-md px-2.5 py-1 transition ${
                      metalWeight === w.id
                        ? "bg-amber-400 text-slate-950 shadow-sm"
                        : "text-slate-300 hover:text-amber-300"
                    }`}
                  >
                    {w.label}
                  </button>
                ))}
              </div>

              <button
                type="button"
                onClick={() => void loadCommodities()}
                disabled={commoditiesLoading}
                className="rounded-lg border border-amber-400/50 bg-[var(--mtk-control)] px-3 py-2 text-sm font-medium text-amber-300 transition hover:bg-amber-400 hover:text-slate-950 disabled:opacity-50"
              >
                {commoditiesLoading ? "Refreshing..." : "Refresh Metals"}
              </button>
            </div>
          </div>

          {commoditiesLoading && (
            <LoadingSkeleton type="market" count={4} />
          )}

          {commoditiesError && (
            <p className="text-red-400">{commoditiesError}</p>
          )}

          {!commoditiesLoading &&
            !commoditiesError &&
            workingMetals.length === 0 && (
              <p className="text-slate-400">
                No working metal data available right now.
              </p>
            )}

          {!commoditiesLoading &&
            !commoditiesError &&
            workingMetals.length > 0 && (
              <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
                {workingMetals
                  .slice(0, showAllCommodities ? workingMetals.length : 4)
                  .map((commodity) => {
                    const accent =
                      COMMODITY_THEME_ACCENTS[commodity.theme] ||
                      COMMODITY_THEME_ACCENTS.gold;
                    const added = isInWatchlist(
                      commodity.symbol,
                      "commodity"
                    );
                    const cardOverride = metalCardUnits[commodity.symbol];
                    const effectiveMode:
                      | "base"
                      | "gm"
                      | "1g"
                      | "10g"
                      | "100g"
                      | "1kg" =
                      cardOverride !== undefined
                        ? cardOverride
                        : metalWeight !== null
                          ? metalWeight
                          : "base";
                    const factor = getMetalWeightFactor(
                      commodity.unit,
                      effectiveMode
                    );
                    const gmButtonLabel =
                      effectiveMode === "10g"
                        ? "10 gm"
                        : effectiveMode === "100g"
                          ? "100 gm"
                          : effectiveMode === "1kg"
                            ? "1 kg"
                            : "gm";
                    const convertedPrice = convertUsd(
                      Number(commodity.price) * factor
                    );
                    const convertedChange = convertUsd(
                      Number(commodity.change) * factor
                    );
                    const decimals = getConvertedDecimals(
                      convertedPrice,
                      convertedPrice < 0.1
                        ? 4
                        : convertedPrice < 20
                          ? 3
                          : 2
                    );

                    return (
                      <RgbCard
                        key={commodity.symbol}
                        variant={commodity.theme}
                        outerClassName="h-full"
                        className={`relative h-full p-5 ${
                          selectedMetalSymbol === commodity.chartSymbol
                            ? accent.cardSelected
                            : "bg-[var(--mtk-card)]"
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() =>
                            setSelectedMetalSymbol(commodity.chartSymbol)
                          }
                          className="w-full pr-9 text-left"
                        >
                          <p
                            className={`text-xs font-semibold uppercase tracking-wider ${accent.badge}`}
                          >
                            {commodity.category} · {commodity.symbol}
                          </p>

                          <h3 className="mt-2 text-lg font-semibold">
                            {commodity.name}
                          </h3>
                        </button>

                        <div className="mt-3 flex flex-wrap items-baseline gap-2">
                          <button
                            type="button"
                            onClick={() =>
                              setSelectedMetalSymbol(commodity.chartSymbol)
                            }
                            className="text-left text-2xl font-bold"
                          >
                            <AnimatedNumber
                              value={convertedPrice}
                              prefix={displayPrefix}
                              decimals={decimals}
                            />
                          </button>

                          <div
                            role="group"
                            aria-label={`${commodity.name} unit selector`}
                            className="inline-flex items-center overflow-hidden rounded-md border border-slate-700/70 bg-[var(--mtk-control)] text-[11px] font-semibold"
                          >
                            <button
                              type="button"
                              onClick={() =>
                                setMetalCardUnits((prev) => ({
                                  ...prev,
                                  [commodity.symbol]: "base",
                                }))
                              }
                              aria-pressed={effectiveMode === "base"}
                              className={`px-1.5 py-0.5 transition ${
                                effectiveMode === "base"
                                  ? "bg-amber-400/20 text-amber-300"
                                  : "text-slate-400 hover:text-white"
                              }`}
                            >
                              / {commodity.unit}
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                setMetalCardUnits((prev) => ({
                                  ...prev,
                                  [commodity.symbol]: "gm",
                                }))
                              }
                              aria-pressed={effectiveMode !== "base"}
                              className={`border-l border-slate-700/70 px-1.5 py-0.5 transition ${
                                effectiveMode !== "base"
                                  ? "bg-amber-400/20 text-amber-300"
                                  : "text-slate-400 hover:text-white"
                              }`}
                            >
                              {gmButtonLabel}
                            </button>
                          </div>
                        </div>

                        <button
                          type="button"
                          onClick={() =>
                            setSelectedMetalSymbol(commodity.chartSymbol)
                          }
                          className={`mt-2 block w-full text-left text-sm ${
                            Number(commodity.change) >= 0
                              ? "text-green-400"
                              : "text-red-400"
                          }`}
                        >
                          {convertedChange >= 0 ? "+" : ""}
                          {convertedChange.toFixed(decimals)}
                          {" ("}
                          {Number(commodity.percent_change) >= 0 ? "+" : ""}
                          {Number(commodity.percent_change).toFixed(2)}%
                          {")"}
                        </button>

                        <div className="absolute right-4 top-4">
                          <RgbButton
                            title={
                              added
                                ? "Remove from Watchlist"
                                : "Add to Watchlist"
                            }
                            className={`h-8 w-8 rounded-full text-xl font-semibold ${
                              added
                                ? "bg-green-950 text-green-400"
                                : `bg-[#101926] ${accent.button}`
                            }`}
                            onClick={() =>
                              added
                                ? removeFromWatchlist(
                                    commodity.symbol,
                                    "commodity"
                                  )
                                : addToWatchlist(
                                    commodity.symbol,
                                    "commodity"
                                  )
                            }
                          >
                            {added ? "✓" : "+"}
                          </RgbButton>
                        </div>
                      </RgbCard>
                    );
                  })}
              </div>
            )}

          {workingMetals.length > 4 && (
            <div className="mt-6 text-center">
              <button
                type="button"
                onClick={() =>
                  setShowAllCommodities(!showAllCommodities)
                }
                className="rounded-lg border border-amber-400/70 px-6 py-3 font-semibold text-amber-300 shadow-[0_0_16px_rgba(245,158,11,0.2)] transition hover:bg-amber-400 hover:text-slate-950"
              >
                {showAllCommodities
                  ? "Show Less ↑"
                  : "View More Metals ↓"}
              </button>
            </div>
          )}

          <div id="metal-chart" className="mt-8">
            <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="mb-1 text-xl font-semibold">
                  {selectedMetalSymbol.split(":").pop()} Metal Chart
                </h3>

                <p className="text-sm text-slate-400">
                  Click Gold, Silver, Copper, Platinum, or other metals to change the chart.
                </p>
              </div>

              <button
                type="button"
                onClick={() =>
                  askAboutAsset(
                    `Analyze ${selectedMetalSymbol.split(":").pop()} commodity price drivers, macro outlook, and risks.`
                  )
                }
                className="flex items-center gap-2 rounded-lg border border-blue-500/50 bg-[var(--mtk-card)] px-4 py-2 text-sm font-semibold text-sky-200 transition hover:border-blue-400 hover:shadow-[0_0_16px_rgba(66,133,244,0.3)]"
              >
                <GeminiSparkle className="h-3.5 w-3.5" />
                <span>
                  Ask AI about {selectedMetalSymbol.split(":").pop()}
                </span>
              </button>
            </div>

            <StockChart
              key={selectedMetalSymbol}
              symbol={selectedMetalSymbol}
              displayCurrency={displayCurrency}
              currencyRate={displayRate}
              currencySymbol={displaySymbol}
              theme={bgTheme}
            />
          </div>
        </section>

        {/* ENERGY: CRUDE OIL & NATURAL GAS */}
        <section id="energy" className="mb-12">
          <div className="mb-5">
            <p className="mb-1 bg-gradient-to-r from-amber-300 via-slate-200 to-sky-300 bg-clip-text text-sm font-semibold tracking-widest text-transparent drop-shadow-[0_0_10px_rgba(56,189,248,0.45)]">
              CRUDE OIL &amp; NATURAL GAS
            </p>

            <h2 className="text-2xl font-semibold">
              Energy Commodities
            </h2>

            <p className="mt-2 text-sm text-slate-400">
              Interactive black-oil crude benchmarks and cloud-glow natural gas futures.
            </p>
          </div>

          {commoditiesLoading && (
            <LoadingSkeleton type="market" count={3} />
          )}

          {commoditiesError && (
            <p className="text-red-400">{commoditiesError}</p>
          )}

          {!commoditiesLoading &&
            !commoditiesError &&
            workingEnergy.length === 0 && (
              <p className="text-slate-400">
                No working energy data available right now.
              </p>
            )}

          {!commoditiesLoading &&
            !commoditiesError &&
            workingEnergy.length > 0 && (
              <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
                {workingEnergy.map((commodity) => {
                  const accent =
                    COMMODITY_THEME_ACCENTS[commodity.theme] ||
                    COMMODITY_THEME_ACCENTS.oil;
                  const added = isInWatchlist(commodity.symbol, "commodity");
                  const isSelected =
                    selectedEnergySymbol === commodity.chartSymbol;
                  const convertedPrice = convertUsd(Number(commodity.price));
                  const decimals = getConvertedDecimals(
                    convertedPrice,
                    Number(commodity.price) < 20 ? 3 : 2
                  );
                  const surfaceTheme =
                    commodity.theme === "gas" ? "gas" : "oil";

                  return (
                    <RgbCard
                      key={commodity.symbol}
                      variant={commodity.theme}
                      interactiveSpotlight={false}
                      outerClassName="h-full"
                      className="relative h-full bg-transparent"
                    >
                      <EnergyCardSurface
                        theme={surfaceTheme}
                        selected={isSelected}
                      >
                        <button
                          type="button"
                          onClick={() =>
                            setSelectedEnergySymbol(commodity.chartSymbol)
                          }
                          className="w-full pr-9 text-left"
                        >
                          <p
                            className={`text-xs font-semibold uppercase tracking-wider ${accent.badge}`}
                          >
                            {surfaceTheme === "gas"
                              ? "Vapor · Natural Gas"
                              : "Crude · Black Oil"}{" "}
                            · {commodity.symbol}
                          </p>

                          <h3 className="mt-2 text-lg font-semibold">
                            {commodity.name}
                          </h3>

                          <p className="mt-3 flex items-baseline gap-1.5 text-2xl font-bold">
                            <AnimatedNumber
                              value={convertedPrice}
                              prefix={displayPrefix}
                              decimals={decimals}
                            />
                            <span className="text-xs font-normal text-slate-300">
                              / {commodity.unit}
                            </span>
                          </p>

                          <p
                            className={`mt-2 text-sm ${
                              Number(commodity.change) >= 0
                                ? "text-green-400"
                                : "text-red-400"
                            }`}
                          >
                            {Number(commodity.change) >= 0 ? "+" : ""}
                            {convertUsd(Number(commodity.change)).toFixed(
                              decimals
                            )}
                            {" ("}
                            {Number(commodity.percent_change) >= 0
                              ? "+"
                              : ""}
                            {Number(commodity.percent_change).toFixed(2)}%
                            {")"}
                          </p>
                        </button>

                        <div className="absolute right-4 top-4 z-20">
                          <RgbButton
                            title={
                              added
                                ? "Remove from Watchlist"
                                : "Add to Watchlist"
                            }
                            className={`h-8 w-8 rounded-full text-xl font-semibold ${
                              added
                                ? "bg-green-950 text-green-400"
                                : surfaceTheme === "gas"
                                  ? "bg-[#0d223c] text-sky-200"
                                  : "bg-[#090b10] text-amber-300"
                            }`}
                            onClick={() =>
                              added
                                ? removeFromWatchlist(
                                    commodity.symbol,
                                    "commodity"
                                  )
                                : addToWatchlist(
                                    commodity.symbol,
                                    "commodity"
                                  )
                            }
                          >
                            {added ? "✓" : "+"}
                          </RgbButton>
                        </div>
                      </EnergyCardSurface>
                    </RgbCard>
                  );
                })}
              </div>
            )}

          <div id="energy-chart" className="mt-8">
            <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="mb-1 text-xl font-semibold">
                  {selectedEnergySymbol.split(":").pop()} Energy Chart
                </h3>

                <p className="text-sm text-slate-400">
                  Hover and click Crude Oil or Natural Gas cards to interact and switch the chart.
                </p>
              </div>

              <button
                type="button"
                onClick={() =>
                  askAboutAsset(
                    `Analyze ${selectedEnergySymbol.split(":").pop()} energy market supply, demand, and key catalysts.`
                  )
                }
                className="flex items-center gap-2 rounded-lg border border-blue-500/50 bg-[var(--mtk-card)] px-4 py-2 text-sm font-semibold text-sky-200 transition hover:border-blue-400 hover:shadow-[0_0_16px_rgba(66,133,244,0.3)]"
              >
                <GeminiSparkle className="h-3.5 w-3.5" />
                <span>
                  Ask AI about {selectedEnergySymbol.split(":").pop()}
                </span>
              </button>
            </div>

            <StockChart
              key={selectedEnergySymbol}
              symbol={selectedEnergySymbol}
              displayCurrency={displayCurrency}
              currencyRate={displayRate}
              currencySymbol={displaySymbol}
              theme={bgTheme}
            />
          </div>
        </section>

        {/* CURRENCY EXCHANGE / FOREX */}
        <section id="forex" className="mb-12">
          <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
            <div>
              <p className="mb-1 bg-gradient-to-r from-emerald-300 via-teal-200 to-cyan-400 bg-clip-text text-sm font-semibold tracking-widest text-transparent drop-shadow-[0_0_10px_rgba(16,185,129,0.5)]">
                GLOBAL CURRENCY EXCHANGE
              </p>

              <h2 className="text-2xl font-semibold">
                Forex &amp; Currency Converter
              </h2>

              <p className="mt-2 text-sm text-slate-400">
                Live foreign exchange rates and instant multi-currency conversion.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <label htmlFor="forex-search" className="sr-only">
                Search currency pairs
              </label>
              <input
                id="forex-search"
                type="search"
                value={forexSearch}
                onChange={(e) => setForexSearch(e.target.value)}
                placeholder="Search pairs (e.g. INR)..."
                className="rounded-lg border border-slate-700 bg-[var(--mtk-card)] px-3 py-2 text-sm text-white placeholder-slate-400 outline-none transition focus:border-emerald-400"
              />
              <button
                type="button"
                onClick={() => void loadForex()}
                disabled={forexLoading}
                className="rounded-lg border border-emerald-500/50 bg-[var(--mtk-card)] px-3 py-2 text-sm font-medium text-emerald-300 transition hover:bg-emerald-400 hover:text-slate-950 disabled:opacity-50"
              >
                {forexLoading ? "Refreshing..." : "Refresh Rates"}
              </button>
            </div>
          </div>

          {/* Interactive Currency Converter */}
          <RgbCard
            hoverable={false}
            variant="forex"
            outerClassName="mb-6"
            className="bg-[#0c1d24] p-5"
          >
            <div className="grid gap-4 md:grid-cols-[1fr_1fr_auto_1fr] md:items-end">
              <div>
                <label
                  htmlFor="fx-amount"
                  className="mb-1.5 block text-xs font-semibold uppercase tracking-wider text-emerald-300"
                >
                  Amount ({CURRENCY_SYMBOLS[fxFrom] || fxFrom})
                </label>
                <div className="flex items-center rounded-lg border border-slate-700 bg-[var(--mtk-inset)] focus-within:border-emerald-400">
                  <span className="pl-3.5 text-sm font-semibold text-emerald-300">
                    {CURRENCY_SYMBOLS[fxFrom] || fxFrom}
                  </span>
                  <input
                    id="fx-amount"
                    type="number"
                    min="0"
                    step="any"
                    value={fxAmount}
                    onChange={(e) => setFxAmount(e.target.value)}
                    className="w-full bg-transparent px-3 py-3 text-white outline-none"
                  />
                </div>
              </div>

              <div>
                <label
                  htmlFor="fx-from"
                  className="mb-1.5 block text-xs font-semibold uppercase tracking-wider text-emerald-300"
                >
                  From
                </label>
                <select
                  id="fx-from"
                  value={fxFrom}
                  onChange={(e) => setFxFrom(e.target.value)}
                  className="w-full rounded-lg border border-slate-700 bg-[var(--mtk-inset)] px-4 py-3 text-white outline-none focus:border-emerald-400"
                >
                  {(availableCurrencies.length > 0
                    ? availableCurrencies
                    : Object.keys(CURRENCY_LABELS)
                  ).map((code) => (
                    <option key={code} value={code}>
                      {CURRENCY_LABELS[code] || code}
                    </option>
                  ))}
                </select>
              </div>

              <button
                type="button"
                title="Swap currencies"
                aria-label="Swap source and target currencies"
                onClick={() => {
                  setFxFrom(fxTo);
                  setFxTo(fxFrom);
                }}
                className="flex h-[46px] items-center justify-center rounded-lg border border-emerald-500/50 bg-[var(--mtk-inset)] px-4 text-lg font-semibold text-emerald-300 transition hover:bg-emerald-400 hover:text-slate-950"
              >
                ⇄
              </button>

              <div>
                <label
                  htmlFor="fx-to"
                  className="mb-1.5 block text-xs font-semibold uppercase tracking-wider text-emerald-300"
                >
                  To
                </label>
                <select
                  id="fx-to"
                  value={fxTo}
                  onChange={(e) => setFxTo(e.target.value)}
                  className="w-full rounded-lg border border-slate-700 bg-[var(--mtk-inset)] px-4 py-3 text-white outline-none focus:border-emerald-400"
                >
                  {(availableCurrencies.length > 0
                    ? availableCurrencies
                    : Object.keys(CURRENCY_LABELS)
                  ).map((code) => (
                    <option key={code} value={code}>
                      {CURRENCY_LABELS[code] || code}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="mt-5 flex flex-wrap items-center justify-between gap-3 border-t border-slate-800 pt-4">
              <div>
                <p className="text-2xl font-bold text-white">
                  {convertedAmount !== null
                    ? `${CURRENCY_SYMBOLS[fxFrom] || ""}${Number(
                        fxAmount || 0
                      ).toLocaleString("en-US", {
                        maximumFractionDigits: 4,
                      })} ${fxFrom} = ${CURRENCY_SYMBOLS[fxTo] || ""}${convertedAmount.toLocaleString(
                        "en-US",
                        {
                          minimumFractionDigits: 2,
                          maximumFractionDigits: 4,
                        }
                      )} ${fxTo}`
                    : forexLoading
                      ? "Loading live exchange rates..."
                      : "Conversion unavailable"}
                </p>
                {unitExchangeRate !== null && (
                  <p className="mt-1 text-xs text-slate-400">
                    1 {fxFrom} ({CURRENCY_SYMBOLS[fxFrom] || fxFrom}) ={" "}
                    {CURRENCY_SYMBOLS[fxTo] || ""}
                    {unitExchangeRate.toFixed(4)} {fxTo}
                  </p>
                )}
              </div>

              <button
                type="button"
                onClick={() =>
                  askAboutAsset(
                    `Analyze the ${fxFrom}/${fxTo} currency exchange rate outlook, central bank interest rate drivers, and key risks.`
                  )
                }
                className="flex items-center gap-2 rounded-lg border border-blue-500/50 bg-[var(--mtk-inset)] px-4 py-2 text-sm font-semibold text-sky-200 transition hover:border-blue-400 hover:shadow-[0_0_16px_rgba(66,133,244,0.3)]"
              >
                <GeminiSparkle className="h-3.5 w-3.5" />
                <span>
                  Ask AI about {fxFrom}/{fxTo}
                </span>
              </button>
            </div>
          </RgbCard>

          {forexLoading && (
            <LoadingSkeleton type="market" count={4} />
          )}

          {forexError && (
            <p className="text-red-400">{forexError}</p>
          )}

          {!forexLoading && !forexError && filteredForex.length === 0 && (
            <p className="text-slate-400">
              {forexSearch.trim()
                ? `No currency pairs matching "${forexSearch.trim()}".`
                : "No working currency exchange data available right now."}
            </p>
          )}

          {!forexLoading && !forexError && filteredForex.length > 0 && (
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              {filteredForex
                .slice(
                  0,
                  showAllForex || forexSearch.trim()
                    ? filteredForex.length
                    : 4
                )
                .map((pair) => {
                  const added = isInWatchlist(pair.symbol, "forex");
                  const baseSym = CURRENCY_SYMBOLS[pair.base] || pair.base;
                  const quoteSym = CURRENCY_SYMBOLS[pair.quote] || "";
                  const prefixSym =
                    quoteSym && quoteSym.length > 2
                      ? `${quoteSym} `
                      : quoteSym;

                  return (
                    <RgbCard
                      key={pair.symbol}
                      variant="forex"
                      outerClassName="h-full"
                      className={`relative h-full p-5 ${
                        selectedForexSymbol === pair.chartSymbol
                          ? "bg-[#112a2e]"
                          : "bg-[#0d1d24]"
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() =>
                          setSelectedForexSymbol(pair.chartSymbol)
                        }
                        className="w-full pr-9 text-left"
                      >
                        <p className="text-xs font-semibold uppercase tracking-wider text-emerald-300">
                          {baseSym} → {quoteSym || pair.quote} · {pair.symbol}
                        </p>

                        <h3 className="mt-2 font-semibold">
                          {pair.name}
                        </h3>

                        <p className="mt-3 text-2xl font-bold">
                          <AnimatedNumber
                            value={Number(pair.price)}
                            prefix={prefixSym}
                            decimals={pair.decimals}
                          />
                        </p>

                        <p
                          className={`mt-2 text-sm ${
                            Number(pair.change) >= 0
                              ? "text-green-400"
                              : "text-red-400"
                          }`}
                        >
                          {Number(pair.change) >= 0 ? "+" : ""}
                          {Number(pair.change).toFixed(pair.decimals)}
                          {" ("}
                          {Number(pair.percent_change) >= 0 ? "+" : ""}
                          {Number(pair.percent_change).toFixed(2)}%
                          {")"}
                        </p>
                      </button>

                      <div className="absolute right-4 top-4">
                        <RgbButton
                          title={
                            added
                              ? "Remove from Watchlist"
                              : "Add to Watchlist"
                          }
                          className={`h-8 w-8 rounded-full text-xl font-semibold ${
                            added
                              ? "bg-green-950 text-green-400"
                              : "bg-[#0d1d24] text-emerald-300"
                          }`}
                          onClick={() =>
                            added
                              ? removeFromWatchlist(pair.symbol, "forex")
                              : addToWatchlist(pair.symbol, "forex")
                          }
                        >
                          {added ? "✓" : "+"}
                        </RgbButton>
                      </div>
                    </RgbCard>
                  );
                })}
            </div>
          )}

          {filteredForex.length > 4 && !forexSearch.trim() && (
            <div className="mt-6 text-center">
              <button
                type="button"
                onClick={() => setShowAllForex(!showAllForex)}
                className="rounded-lg border border-emerald-500 px-6 py-3 font-semibold text-emerald-300 shadow-[0_0_16px_rgba(16,185,129,0.2)] transition hover:bg-emerald-400 hover:text-slate-950"
              >
                {showAllForex ? "Show Less ↑" : "View More Currencies ↓"}
              </button>
            </div>
          )}

          <div id="forex-chart" className="mt-8">
            <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="mb-1 text-xl font-semibold">
                  {selectedForexSymbol.split(":").pop()} Forex Chart
                </h3>

                <p className="text-sm text-slate-400">
                  Click any currency pair card to switch the TradingView chart.
                </p>
              </div>

              <button
                type="button"
                onClick={() =>
                  askAboutAsset(
                    `Analyze ${selectedForexSymbol.split(":").pop()} forex trend, interest rate differentials, and macro catalysts.`
                  )
                }
                className="flex items-center gap-2 rounded-lg border border-blue-500/50 bg-[var(--mtk-card)] px-4 py-2 text-sm font-semibold text-sky-200 transition hover:border-blue-400 hover:shadow-[0_0_16px_rgba(66,133,244,0.3)]"
              >
                <GeminiSparkle className="h-3.5 w-3.5" />
                <span>
                  Ask AI about {selectedForexSymbol.split(":").pop()}
                </span>
              </button>
            </div>

            <StockChart
              key={selectedForexSymbol}
              symbol={selectedForexSymbol}
              currencySymbol=""
              convertible={false}
              theme={bgTheme}
            />
          </div>
        </section>

        {/* AI ANALYST */}
        <RgbCard
          hoverable={false}
          variant="gemini"
          outerClassName="mb-12"
          className="bg-[var(--mtk-card)] p-6"
        >
          <section id="analyst">
            <p className="mb-2 flex items-center gap-2 text-sm font-semibold">
              <GeminiSparkle className="h-4 w-4" />
              <span className="bg-gradient-to-r from-sky-400 via-indigo-400 to-rose-400 bg-clip-text text-transparent drop-shadow-[0_0_12px_rgba(66,133,244,0.75)]">
                POWERED BY GEMINI AI
              </span>
            </p>

            <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-2xl font-bold">
                  MARKTICKR AI Quantitative &amp; Research Analyst
                </h2>
                <p className="mt-1 text-xs text-slate-400">
                  Bullish / Bearish Verdict · Prediction of the Day · Wall Street Giants Buy/Sell Consensus · 3-Statement DCF · Fat-Tail Monte Carlo &amp; Credit Risk
                </p>
              </div>

              <div className="flex items-center gap-2">
                <label
                  htmlFor="analyst-ticker-select"
                  className="text-xs font-semibold uppercase tracking-wider text-sky-300"
                >
                  Model Ticker
                </label>
                <select
                  id="analyst-ticker-select"
                  value={analystTicker}
                  onChange={(e) => setAnalystTicker(e.target.value)}
                  className="rounded-lg border border-blue-500/40 bg-[var(--mtk-inset)] px-3 py-2 text-xs font-semibold text-white outline-none focus:border-blue-400"
                >
                  <option value="AUTO">Auto-detect from prompt</option>
                  <option value="AAPL">Apple (AAPL)</option>
                  <option value="MSFT">Microsoft (MSFT)</option>
                  <option value="NVDA">NVIDIA (NVDA)</option>
                  <option value="AMZN">Amazon (AMZN)</option>
                  <option value="TSLA">Tesla (TSLA)</option>
                  <option value="META">Meta (META)</option>
                  <option value="GOOGL">Alphabet (GOOGL)</option>
                  <option value="AMD">AMD (AMD)</option>
                  <option value="JPM">JPMorgan (JPM)</option>
                  <option value="^NSEI">NIFTY 50 (NSE)</option>
                  <option value="RELIANCE.NS">Reliance Ind. (NSE)</option>
                  <option value="TCS.NS">TCS (NSE)</option>
                  <option value="HDFCBANK.NS">HDFC Bank (NSE)</option>
                  <option value="INFY.NS">Infosys (NSE)</option>
                  <option value="BTC-USD">Bitcoin (BTC)</option>
                  <option value="ETH-USD">Ethereum (ETH)</option>
                  <option value="GC=F">Gold (XAU)</option>
                  <option value="SI=F">Silver (XAG)</option>
                  <option value="CL=F">Crude Oil (WTI)</option>
                </select>
              </div>
            </div>

            <div className="mb-4 flex flex-wrap gap-2">
              {[
                "Full DCF, fat-tail Monte Carlo & credit risk for NVDA",
                "Three-Statement + DCF valuation & tail risk for AAPL",
                "Gold fat-tail Monte Carlo & macro risk assessment",
                "Bitcoin VaR, CVaR & credit risk score analysis",
              ].map((preset) => (
                <button
                  key={preset}
                  type="button"
                  onClick={() => void askAnalyst(preset)}
                  disabled={loading}
                  className="rounded-full border border-blue-500/40 bg-[var(--mtk-inset)] px-3.5 py-1.5 text-xs font-medium text-sky-200 transition hover:border-blue-400 hover:bg-[var(--mtk-active)] disabled:opacity-50"
                >
                  {preset}
                </button>
              ))}
            </div>

            <label htmlFor="ai-analyst-question" className="sr-only">
              Ask MARKTICKR AI Analyst a question
            </label>
            <textarea
              id="ai-analyst-question"
              value={question}
              maxLength={4000}
              onChange={(e) => setQuestion(e.target.value)}
              onKeyDown={(e) => {
                if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
                  e.preventDefault();
                  void askAnalyst();
                }
              }}
              placeholder="Ask about a company, stock, market or financial concept... (Ctrl+Enter to submit)"
              className="min-h-28 w-full rounded-lg border border-slate-700 bg-[var(--mtk-inset)] p-4 text-white outline-none focus:border-blue-400 focus:shadow-[0_0_16px_rgba(66,133,244,0.3)]"
            />

            <div className="mt-2 flex items-center justify-between text-xs text-slate-400">
              <span>Tip: Press Ctrl+Enter to ask</span>
              <span>{question.length} / 4000</span>
            </div>

            <div className="mt-4 flex flex-wrap items-center gap-3">
              <RgbCard
                hoverable={false}
                interactiveSpotlight={false}
                variant="gemini"
                className="bg-[var(--mtk-inset)] p-[1px]"
              >
                <button
                  type="button"
                  onClick={() => void askAnalyst()}
                  disabled={loading || !question.trim()}
                  className="flex items-center gap-2 rounded-[10px] bg-[var(--mtk-inset)] px-6 py-3 font-semibold text-sky-200 transition hover:bg-[var(--mtk-active)] disabled:opacity-50"
                >
                  <GeminiSparkle className="h-4 w-4" />
                  <span>{loading ? "Analysing..." : "Ask MARKTICKR AI"}</span>
                </button>
              </RgbCard>

              {(question || answer || quantResult || error) && (
                <button
                  type="button"
                  onClick={() => {
                    setQuestion("");
                    setAnswer("");
                    setQuantResult(null);
                    setAnalystTiming(null);
                    setError("");
                  }}
                  className="rounded-lg border border-slate-700 px-4 py-3 text-sm text-slate-300 transition hover:border-slate-500 hover:text-white"
                >
                  Clear
                </button>
              )}
            </div>

            {error && (
              <p className="mt-4 text-red-400">{error}</p>
            )}

            {quantResult && (
              <AnalystQuantSuite
                key={`${quantResult.symbol}-${quantResult.generatedAt}`}
                quant={quantResult}
                displayCurrency={displayCurrency}
                currencyRate={displayRate}
                currencySymbol={displaySymbol}
                inrPerUsd={usdRates.INR || 85}
              />
            )}

            {answer && (
              <Reveal key={analysisRunId} delay={0.08}>
                <RgbCard
                  hoverable={false}
                  variant="gemini"
                  outerClassName="mt-6"
                  className="bg-[var(--mtk-inset)] p-5 text-slate-200"
                >
                  <div className="mb-3 flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 pb-2.5">
                    <span className="text-xs font-semibold uppercase tracking-wider text-sky-300">
                      {!quantResult && /\bipo\b/i.test(question)
                        ? "IPO AI Research Report · Plain-English Breakdown"
                        : "Full AI Analyst Report · Plain-English Breakdown"}
                    </span>
                    <div className="flex flex-wrap items-center gap-2">
                      {analystTiming && (
                        <span
                          className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[10px] font-semibold ${
                            analystTiming.streaming
                              ? "border-cyan-400/40 bg-cyan-500/10 text-cyan-300"
                              : "border-emerald-400/40 bg-emerald-500/10 text-emerald-300"
                          }`}
                        >
                          <span
                            className={`h-1.5 w-1.5 rounded-full ${
                              analystTiming.streaming
                                ? "animate-pulse bg-cyan-300"
                                : "bg-emerald-400"
                            }`}
                          />
                          {analystTiming.streaming
                            ? "Streaming Live"
                            : `${analystTiming.cached ? "Instant Cache · " : ""}${(analystTiming.elapsedMs / 1000).toFixed(2)}s`}
                        </span>
                      )}
                      <span className="rounded-full border border-blue-500/30 bg-[var(--mtk-panel)] px-2.5 py-0.5 text-[10px] font-medium text-slate-300">
                        Beginner-Friendly Summary Included
                      </span>
                    </div>
                  </div>
                  <MarkdownRenderer content={answer} />
                </RgbCard>
              </Reveal>
            )}
          </section>
        </RgbCard>

        {/* WATCHLIST */}
        <section id="watchlist" className="mb-12">
          <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
            <div>
              <p className="mb-1 text-sm font-semibold tracking-widest text-cyan-400">
                YOUR SELECTED ASSETS
              </p>

              <h2 className="text-2xl font-semibold">
                My Watchlist
              </h2>
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <RgbCard
                hoverable={false}
                interactiveSpotlight={false}
                outerClassName="rounded-full"
                className="rounded-full bg-[var(--mtk-inset)] px-4 py-2 text-sm text-slate-300"
              >
                {watchlist.length} {watchlist.length === 1 ? "Asset" : "Assets"}
              </RgbCard>

              {watchlist.length > 0 && (
                <button
                  type="button"
                  onClick={() => saveWatchlist([])}
                  className="rounded-full border border-red-500/40 px-4 py-2 text-xs font-semibold text-red-300 transition hover:bg-red-500/15"
                >
                  Clear All
                </button>
              )}
            </div>
          </div>

          {watchlist.length > 0 && (
            <div className="mb-5 flex flex-wrap gap-2">
              {(
                [
                  { id: "all", label: "All" },
                  { id: "stock", label: "Stocks" },
                  { id: "india", label: "India (NSE)" },
                  { id: "crypto", label: "Crypto" },
                  { id: "commodity", label: "Commodities" },
                  { id: "forex", label: "Forex" },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setWatchlistFilter(tab.id)}
                  className={`rounded-full px-4 py-1.5 text-xs font-semibold transition ${
                    watchlistFilter === tab.id
                      ? "bg-cyan-400 text-slate-950"
                      : "border border-slate-700 bg-[var(--mtk-card)] text-slate-300 hover:border-cyan-500/60"
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          )}

          {watchlist.length === 0 ? (
            <RgbCard hoverable={false} className="bg-[var(--mtk-card)] p-8 text-center">
              <div className="border border-dashed border-slate-700 rounded-[10px] p-2">
                <p className="text-3xl text-cyan-400">＋</p>

                <h3 className="mt-3 font-semibold">
                  Your watchlist is empty
                </h3>

                <p className="mt-2 text-sm text-slate-400">
                  Press the plus button on any stock, crypto, or commodity card to add it here.
                </p>
              </div>
            </RgbCard>
          ) : filteredWatchlist.length === 0 ? (
            <p className="text-sm text-slate-400">
              No saved assets in this category.
            </p>
          ) : (
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {filteredWatchlist.map((item) => {
                const isStock = item.type === "stock";
                const isIndia = item.type === "india";
                const isCommodity = item.type === "commodity";
                const isForex = item.type === "forex";

                const stock = isStock
                  ? workingStocks.find(
                      (entry) => entry.symbol === item.symbol
                    )
                  : undefined;

                const indiaStock = isIndia
                  ? indiaStocks.find(
                      (entry) => entry.symbol === item.symbol
                    )
                  : undefined;

                const coin =
                  item.type === "crypto"
                    ? workingCrypto.find(
                        (entry) => entry.symbol === item.symbol
                      )
                    : undefined;

                const commodity = isCommodity
                  ? workingCommodities.find(
                      (entry) => entry.symbol === item.symbol
                    )
                  : undefined;

                const fx = isForex
                  ? workingForex.find(
                      (entry) => entry.symbol === item.symbol
                    )
                  : undefined;

                const name = stock
                  ? stock.name || stock.symbol
                  : indiaStock
                    ? indiaStock.name
                    : commodity
                      ? commodity.name
                      : fx
                        ? fx.name
                        : cryptoNames[item.symbol] || item.symbol;

                const inrPerUsdRate = Math.max(1, usdRates.INR || 85);
                const convertInrToDisplay = (inrVal: number) =>
                  displayCurrency === "INR"
                    ? inrVal
                    : (inrVal / inrPerUsdRate) * displayRate;

                const rawPrice =
                  stock?.price ??
                  coin?.price ??
                  commodity?.price ??
                  fx?.price ??
                  indiaStock?.price;
                const rawChange =
                  stock?.change ??
                  coin?.change ??
                  commodity?.change ??
                  fx?.change ??
                  indiaStock?.change;
                const percentChange =
                  stock?.percent_change ??
                  coin?.percent_change ??
                  commodity?.percent_change ??
                  fx?.percent_change ??
                  indiaStock?.percentChange;
                const displayValue =
                  rawPrice !== undefined
                    ? isForex
                      ? Number(rawPrice)
                      : isIndia
                        ? convertInrToDisplay(Number(rawPrice))
                        : convertUsd(Number(rawPrice))
                    : undefined;
                const displayChange =
                  rawChange !== undefined
                    ? isForex
                      ? Number(rawChange)
                      : isIndia
                        ? convertInrToDisplay(Number(rawChange))
                        : convertUsd(Number(rawChange))
                    : undefined;
                const itemLoading = isStock
                  ? marketLoading
                  : isIndia
                    ? indiaLoading
                    : isCommodity
                      ? commoditiesLoading
                      : isForex
                        ? forexLoading
                        : cryptoLoading;
                const changeDecimals =
                  isStock || isIndia
                    ? getConvertedDecimals(displayValue ?? 100, 2)
                    : isForex
                      ? fx?.decimals ?? 4
                      : isCommodity
                        ? getConvertedDecimals(
                            displayValue ?? 100,
                            Number(rawPrice) < 20 ? 3 : 2
                          )
                        : displayChange !== undefined
                          ? getCryptoDecimals(displayChange)
                          : 2;
                const priceDecimals =
                  isStock || isIndia
                    ? getConvertedDecimals(displayValue ?? 100, 2)
                    : isForex
                      ? fx?.decimals ?? 4
                      : isCommodity
                        ? getConvertedDecimals(
                            displayValue ?? 100,
                            Number(rawPrice) < 20 ? 3 : 2
                          )
                        : displayValue !== undefined
                          ? getCryptoDecimals(displayValue)
                          : 2;

                return (
                  <RgbCard
                    key={`${item.type}-${item.symbol}`}
                    variant={
                      isForex
                        ? "forex"
                        : isIndia
                          ? "india"
                          : commodity?.theme || "rgb"
                    }
                    className="bg-[var(--mtk-card)] p-5"
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div>
                        <p className="text-xs uppercase tracking-wider text-slate-500">
                          {isStock
                            ? "Stock"
                            : isIndia
                              ? "NSE India"
                              : isCommodity
                                ? "Commodity"
                                : isForex
                                  ? "Currency Pair"
                                  : "Cryptocurrency"}
                        </p>

                        <h3 className="mt-1 font-semibold">
                          {name}
                        </h3>

                        <p className="text-sm text-slate-400">
                          {item.symbol}
                        </p>
                      </div>

                      <button
                        type="button"
                        onClick={() =>
                          removeFromWatchlist(item.symbol, item.type)
                        }
                        title="Remove from Watchlist"
                        aria-label={`Remove ${item.symbol} from Watchlist`}
                        className="flex h-8 w-8 items-center justify-center rounded-full border border-red-500/40 text-red-400 transition hover:bg-red-500 hover:text-white"
                      >
                        ×
                      </button>
                    </div>

                    <p className="mt-4 text-2xl font-bold">
                      {displayValue !== undefined
                        ? `${
                            isForex
                              ? CURRENCY_SYMBOLS[fx?.quote || ""]
                                ? `${CURRENCY_SYMBOLS[fx?.quote || ""]}${
                                    (CURRENCY_SYMBOLS[fx?.quote || ""] || "")
                                      .length > 2
                                      ? " "
                                      : ""
                                  }`
                                : ""
                              : displayPrefix
                          }${displayValue.toLocaleString("en-US", {
                            minimumFractionDigits: priceDecimals,
                            maximumFractionDigits: priceDecimals,
                          })}`
                        : itemLoading
                          ? "Loading..."
                          : "Price unavailable"}
                    </p>

                    {displayChange !== undefined && (
                      <p
                        className={`mt-2 text-sm ${
                          displayChange >= 0
                            ? "text-green-400"
                            : "text-red-400"
                        }`}
                      >
                        {displayChange >= 0 ? "+" : ""}
                        {displayChange.toFixed(changeDecimals)}
                        {percentChange !== undefined &&
                          ` (${Number(percentChange) >= 0 ? "+" : ""}${Number(percentChange).toFixed(2)}%)`}
                      </p>
                    )}

                    <div className="mt-4 flex gap-2">
                      <button
                        type="button"
                        onClick={() =>
                          openWatchlistChart(item.symbol, item.type)
                        }
                        className="flex-1 rounded-lg border border-cyan-500/50 px-3 py-2 text-sm font-semibold text-cyan-400 transition hover:bg-cyan-400 hover:text-slate-950"
                      >
                        View Chart →
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          askAboutAsset(
                            `Analyze ${name} (${item.symbol}) market outlook, key drivers, and risks.`,
                            isIndia ? `${item.symbol}.NS` : undefined
                          )
                        }
                        className="flex items-center justify-center gap-1.5 rounded-lg border border-blue-500/50 px-3 py-2 text-sm font-semibold text-sky-200 transition hover:border-blue-400 hover:bg-blue-500/15"
                      >
                        <GeminiSparkle className="h-3.5 w-3.5" />
                        <span>AI</span>
                      </button>
                    </div>
                  </RgbCard>
                );
              })}
            </div>
          )}
        </section>

        {/* FINANCIAL NEWS */}
        <section id="news" className="mb-12">
          <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
            <div>
              <p className="mb-1 text-sm font-semibold tracking-widest text-cyan-400">
                MARKET UPDATES
              </p>

              <h2 className="text-2xl font-semibold">
                Top Trending Financial News
              </h2>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <label htmlFor="news-search" className="sr-only">
                Filter financial news
              </label>
              <input
                id="news-search"
                type="search"
                value={newsSearch}
                onChange={(e) => setNewsSearch(e.target.value)}
                placeholder="Filter news..."
                className="rounded-lg border border-slate-700 bg-[var(--mtk-card)] px-3 py-2 text-sm text-white placeholder-slate-400 outline-none transition focus:border-cyan-400"
              />
              <RgbCard
                hoverable={false}
                interactiveSpotlight={false}
                className="bg-[var(--mtk-inset)] p-[1px]"
              >
                <button
                  type="button"
                  onClick={() => loadNews(true)}
                  disabled={newsLoading}
                  className="rounded-[10px] bg-[var(--mtk-inset)] px-4 py-2 text-sm text-cyan-300 transition hover:bg-[var(--mtk-active)] disabled:opacity-50"
                >
                  {newsLoading ? "Refreshing..." : "Refresh News"}
                </button>
              </RgbCard>
            </div>
          </div>

          {newsLoading && (
            <LoadingSkeleton type="news" count={4} />
          )}

          {newsError && (
            <p className="text-red-400">{newsError}</p>
          )}

          {!newsLoading && !newsError && filteredNews.length === 0 && (
            <p className="text-slate-400">
              {newsSearch.trim()
                ? `No news matching "${newsSearch.trim()}".`
                : "No news articles available right now."}
            </p>
          )}

          {!newsLoading && filteredNews.length > 0 && (
            <div className="mx-auto grid w-full max-w-4xl grid-cols-1 justify-center gap-5 sm:grid-cols-2">
              {filteredNews
                .slice(0, newsSearch.trim() ? filteredNews.length : 4)
                .map((article, index) =>
                  renderNewsArticle(article, index)
                )}
            </div>
          )}

          {!newsLoading && filteredNews.length > 4 && !newsSearch.trim() && (
            <div className="mt-7 text-center">
              <button
                type="button"
                onClick={() => setShowAllNews(!showAllNews)}
                className="rounded-lg border border-cyan-500 px-8 py-3 font-semibold text-cyan-400 transition-all duration-200 hover:bg-cyan-400 hover:text-slate-950"
              >
                {showAllNews ? "Show Less ↑" : "Read More News ↓"}
              </button>
            </div>
          )}

          {showAllNews && filteredNews.length > 4 && !newsSearch.trim() && (
            <div className="mt-10 border-t border-slate-800 pt-8">
              <div className="mb-6 text-center">
                <p className="mb-1 text-sm font-semibold tracking-widest text-cyan-400">
                  MORE MARKET UPDATES
                </p>

                <h2 className="text-2xl font-semibold">
                  More Financial News
                </h2>

                <p className="mt-2 text-sm text-slate-400">
                  Explore the remaining financial news articles.
                </p>
              </div>

              <div className="mx-auto grid w-full max-w-4xl grid-cols-1 justify-center gap-5 sm:grid-cols-2">
                {filteredNews.slice(4).map((article, index) =>
                  renderNewsArticle(article, index + 4)
                )}
              </div>
            </div>
          )}
        </section>

        <footer className="mt-12 border-t border-slate-800 pt-6 text-sm text-slate-500">
          MARKTICKR — Financial Intelligence Platform
        </footer>
      </div>

      {/* Temporary FAAAAH meme popup on Watchlist add */}
      <AnimatePresence>
        {faaaahToast && (
          <motion.div
            key={faaaahToast.id}
            initial={{ opacity: 0, scale: 0.75, y: 24, rotate: -4 }}
            animate={{
              opacity: 1,
              scale: [0.85, 1.08, 0.98, 1.03, 1],
              y: 0,
              rotate: [-3, 3, -2, 1, 0],
            }}
            exit={{ opacity: 0, scale: 0.85, y: 16 }}
            transition={{ duration: 0.45 }}
            className="fixed bottom-5 right-5 z-50 flex items-center gap-3 rounded-2xl border-2 border-amber-400 bg-gradient-to-r from-rose-950 via-[#15182b] to-amber-950 px-5 py-3.5 text-white shadow-[0_0_32px_rgba(251,191,36,0.55),0_0_60px_rgba(244,63,94,0.4)]"
          >
            <span className="text-2xl" aria-hidden="true">
              😱
            </span>
            <div>
              <p className="text-base font-black tracking-widest text-amber-300">
                FAAAAAH!!
              </p>
              <p className="text-xs font-semibold text-slate-200">
                Added <span className="text-cyan-300">{faaaahToast.symbol}</span>{" "}
                to Watchlist!
              </p>
            </div>
            <button
              type="button"
              onClick={() => setFaaaahToast(null)}
              aria-label="Close popup"
              className="ml-2 rounded-full px-1.5 py-0.5 text-xs text-slate-400 hover:bg-slate-800 hover:text-white"
            >
              ✕
            </button>
          </motion.div>
        )}
      </AnimatePresence>
    </main>
  );
}
