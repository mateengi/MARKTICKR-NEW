
"use client";

import StockChart from "@/components/StockChart";
import Reveal from "@/components/Reveal";
import AnimatedNumber from "@/components/AnimatedNumber";
import LoadingSkeleton from "@/components/LoadingSkeleton";
import RgbCard from "@/components/RgbCard";
import RgbButton from "@/components/RgbButton";
import { useEffect, useState } from "react";

type Stock = {
  symbol: string;
  name?: string;
  price?: string;
  change?: string;
  percent_change?: string;
  error?: string;
};

type Crypto = {
  symbol: string;
  price: string;
  change: string;
  percent_change: string;
  volume: string;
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
  type: "stock" | "crypto";
};

const WATCHLIST_STORAGE_KEY = "marktickr-watchlist";

export default function Home() {
  const [stocks, setStocks] = useState<Stock[]>([]);
  const [crypto, setCrypto] = useState<Crypto[]>([]);
  const [news, setNews] = useState<NewsArticle[]>([]);
  const [watchlist, setWatchlist] = useState<WatchlistItem[]>([]);
  const [watchlistLoaded, setWatchlistLoaded] = useState(false);

  const [showAllStocks, setShowAllStocks] = useState(false);
  const [showAllCrypto, setShowAllCrypto] = useState(false);
  const [showAllNews, setShowAllNews] = useState(false);

  const [newsLoading, setNewsLoading] = useState(true);
  const [newsError, setNewsError] = useState("");
  const [newsAnalysis, setNewsAnalysis] = useState("");
  const [analyzedNewsUrl, setAnalyzedNewsUrl] = useState("");
  const [analyzingNews, setAnalyzingNews] = useState("");
  const [newsAnalysisError, setNewsAnalysisError] = useState("");

  const [marketLoading, setMarketLoading] = useState(true);
  const [cryptoLoading, setCryptoLoading] = useState(true);
  const [marketError, setMarketError] = useState("");
  const [cryptoError, setCryptoError] = useState("");

  const [selectedSymbol, setSelectedSymbol] = useState("NASDAQ:AAPL");
  const [selectedCryptoSymbol, setSelectedCryptoSymbol] =
    useState("BINANCE:BTCUSDT");

  const [question, setQuestion] = useState("");
  const [answer, setAnswer] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  const chartStocks = [
    { label: "Apple (AAPL)", symbol: "NASDAQ:AAPL" },
    { label: "Microsoft (MSFT)", symbol: "NASDAQ:MSFT" },
    { label: "NVIDIA (NVDA)", symbol: "NASDAQ:NVDA" },
    { label: "Amazon (AMZN)", symbol: "NASDAQ:AMZN" },
    { label: "Tesla (TSLA)", symbol: "NASDAQ:TSLA" },
  ];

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

  useEffect(() => {
    try {
      const savedWatchlist = localStorage.getItem(
        WATCHLIST_STORAGE_KEY
      );

      if (savedWatchlist) {
        const parsed: unknown = JSON.parse(savedWatchlist);

        if (Array.isArray(parsed)) {
          const validItems = parsed.filter(
            (item): item is WatchlistItem =>
              item !== null &&
              typeof item === "object" &&
              typeof item.symbol === "string" &&
              (item.type === "stock" || item.type === "crypto")
          );

          setWatchlist(validItems);
        }
      }
    } catch (err) {
      console.error("Unable to load saved Watchlist:", err);
    } finally {
      setWatchlistLoaded(true);
    }
  }, []);

  useEffect(() => {
    if (!watchlistLoaded) return;

    try {
      localStorage.setItem(
        WATCHLIST_STORAGE_KEY,
        JSON.stringify(watchlist)
      );
    } catch (err) {
      console.error("Unable to save Watchlist:", err);
    }
  }, [watchlist, watchlistLoaded]);

  useEffect(() => {
    async function loadMarkets() {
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
    }

    async function loadCrypto() {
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
    }

    async function loadNews() {
      try {
        const response = await fetch("/api/news");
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
    }

    loadMarkets();
    loadCrypto();
    loadNews();
  }, []);

  function addToWatchlist(symbol: string, type: "stock" | "crypto") {
    setWatchlist((current) => {
      const alreadyAdded = current.some(
        (item) => item.symbol === symbol && item.type === type
      );

      if (alreadyAdded) return current;

      return [...current, { symbol, type }];
    });
  }

  function removeFromWatchlist(
    symbol: string,
    type: "stock" | "crypto"
  ) {
    setWatchlist((current) =>
      current.filter(
        (item) => !(item.symbol === symbol && item.type === type)
      )
    );
  }

  function isInWatchlist(symbol: string, type: "stock" | "crypto") {
    return watchlist.some(
      (item) => item.symbol === symbol && item.type === type
    );
  }

  function openWatchlistChart(symbol: string, type: "stock" | "crypto") {
    if (type === "crypto") {
      setSelectedCryptoSymbol(`BINANCE:${symbol}USDT`);
      document.getElementById("crypto-chart")?.scrollIntoView({
        behavior: "smooth",
      });
    } else {
      const chartSymbol = symbol.includes(":")
        ? symbol
        : `NASDAQ:${symbol}`;

      setSelectedSymbol(chartSymbol);
      document.getElementById("charts")?.scrollIntoView({
        behavior: "smooth",
      });
    }
  }

  async function askAnalyst() {
    if (!question.trim() || loading) return;

    setLoading(true);
    setAnswer("");
    setError("");

    try {
      const response = await fetch("/api/analyst", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ question }),
      });

      const data = await response.json();

      if (!response.ok) {
        throw new Error(data.error || "AI request failed");
      }

      setAnswer(data.answer);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Something went wrong"
      );
    } finally {
      setLoading(false);
    }
  }

  async function analyzeNews(article: NewsArticle) {
    if (analyzingNews) return;

    setAnalyzingNews(article.url);
    setNewsAnalysis("");
    setNewsAnalysisError("");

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

      setNewsAnalysis(data.analysis);
      setAnalyzedNewsUrl(article.url);
    } catch (err) {
      setNewsAnalysisError(
        err instanceof Error ? err.message : "Unable to analyze news"
      );
    } finally {
      setAnalyzingNews("");
    }
  }

  function renderNewsArticle(article: NewsArticle, index: number) {
    return (
      <RgbCard
        key={`${article.url}-${index}`}
        className="h-full bg-[#101e30] p-5"
      >
        <article className="h-full">
          {article.urlToImage && (
            <img
              src={article.urlToImage}
              alt=""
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

            <a
              href={article.url}
              target="_blank"
              rel="noopener noreferrer"
              className="text-sm font-semibold text-cyan-400 hover:underline"
            >
              Read More →
            </a>
          </div>

          <RgbCard className="mt-4 bg-[#07111f] p-[1px]">
            <button
              onClick={() => analyzeNews(article)}
              disabled={analyzingNews !== ""}
              className="w-full rounded-[10px] bg-[#07111f] px-4 py-3 font-semibold text-cyan-300 transition hover:bg-[#14283d] disabled:opacity-50"
            >
              {analyzingNews === article.url
                ? "Analysing with Gemini..."
                : "✦ Analyze with AI"}
            </button>
          </RgbCard>

          {analyzedNewsUrl === article.url && newsAnalysis && (
            <div className="mt-4 whitespace-pre-wrap rounded-lg border border-cyan-800 bg-[#07111f] p-4 text-sm leading-7 text-slate-200">
              <p className="mb-3 font-semibold text-cyan-400">
                GEMINI AI ANALYSIS
              </p>
              {newsAnalysis}
            </div>
          )}

          {analyzedNewsUrl === article.url && newsAnalysisError && (
            <p className="mt-3 text-sm text-red-400">
              {newsAnalysisError}
            </p>
          )}
        </article>
      </RgbCard>
    );
  }

  return (
    <main className="min-h-screen bg-[#07111f] text-white">
      <header className="border-b border-slate-800 px-6 py-5">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-4">
          <h1 className="text-2xl font-bold tracking-wider text-cyan-400">
            MARKTICKR
          </h1>

          <nav className="flex flex-wrap gap-5 text-sm text-slate-300">
            <a href="#markets">Stocks</a>
            <a href="#crypto">Crypto</a>
            <a href="#charts">Charts</a>
            <a href="#analyst">AI Analyst</a>
            <a href="#watchlist">Watchlist</a>
            <a href="#news">News</a>
          </nav>
        </div>
      </header>

      <div className="mx-auto max-w-7xl px-6 py-10">
        <section className="mb-10">
          <p className="mb-2 text-sm uppercase tracking-widest text-cyan-400">
            Financial Intelligence Platform
          </p>

          <h2 className="text-4xl font-bold">
            Understand Markets.
            <span className="block text-cyan-400">Think Ahead.</span>
          </h2>

          <p className="mt-3 text-slate-400">
            Market data and AI-powered financial research in one place.
          </p>
        </section>

        <Reveal delay={0.1}>
          <section id="markets" className="mb-12">
            <h2 className="mb-5 text-2xl font-semibold">
              US Market Watch
            </h2>

            {marketLoading && (
              <LoadingSkeleton type="market" count={4} />
            )}

            {marketError && (
              <p className="text-red-400">{marketError}</p>
            )}

            {!marketLoading && !marketError && workingStocks.length === 0 && (
              <p className="text-slate-400">
                No working stock data available right now.
              </p>
            )}

            {!marketLoading && !marketError && workingStocks.length > 0 && (
              <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
                {workingStocks
                  .slice(0, showAllStocks ? workingStocks.length : 4)
                  .map((stock) => {
                    const stockChartSymbol = stock.symbol.includes(":")
                      ? stock.symbol
                      : `NASDAQ:${stock.symbol}`;

                    const added = isInWatchlist(stock.symbol, "stock");

                    return (
                      <RgbCard
                        key={stock.symbol}
                        className={`relative h-full p-5 ${
                          selectedSymbol === stockChartSymbol
                            ? "bg-[#14283d]"
                            : "bg-[#101e30]"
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
                              value={Number(stock.price)}
                              prefix="$"
                              decimals={1}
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
                              ? `${Number(stock.change) >= 0 ? "+" : ""}${Number(stock.change).toFixed(2)}`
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
                                : "bg-[#101e30] text-cyan-400"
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

            {workingStocks.length > 4 && (
              <div className="mt-6 text-center">
                <button
                  onClick={() => setShowAllStocks(!showAllStocks)}
                  className="rounded-lg border border-cyan-500 px-6 py-3 font-semibold text-cyan-400 transition hover:bg-cyan-400 hover:text-slate-950"
                >
                  {showAllStocks ? "Show Less ↑" : "View More Stocks ↓"}
                </button>
              </div>
            )}

            <div id="charts" className="mt-8">
              <h3 className="mb-2 text-xl font-semibold">
                {selectedSymbol.split(":").pop()} Stock Chart
              </h3>

              <p className="mb-4 text-sm text-slate-400">
                Click a stock card or use the selector to change the chart.
              </p>

              <div className="mb-4">
                <label className="mb-2 block text-sm text-slate-400">
                  Select a stock
                </label>

                <select
                  value={selectedSymbol}
                  onChange={(e) => setSelectedSymbol(e.target.value)}
                  className="rounded-lg border border-slate-700 bg-[#101e30] px-4 py-3 text-white outline-none focus:border-cyan-400"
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
              />
            </div>
          </section>
        </Reveal>

        <section id="crypto" className="mb-12">
          <h2 className="mb-2 text-2xl font-semibold">
            Crypto Market
          </h2>

          <p className="mb-5 text-sm text-slate-400">
            Cryptocurrency prices and 24-hour market movements.
            Prices shown in USDT.
          </p>

          {cryptoLoading && (
            <LoadingSkeleton type="market" count={4} />
          )}

          {cryptoError && (
            <p className="text-red-400">{cryptoError}</p>
          )}

          {!cryptoLoading && !cryptoError && workingCrypto.length === 0 && (
            <p className="text-slate-400">
              No working cryptocurrency data available right now.
            </p>
          )}

          {!cryptoLoading && !cryptoError && workingCrypto.length > 0 && (
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              {workingCrypto
                .slice(0, showAllCrypto ? workingCrypto.length : 4)
                .map((coin) => {
                  const tradingSymbol = `BINANCE:${coin.symbol}USDT`;
                  const added = isInWatchlist(coin.symbol, "crypto");

                  return (
                    <RgbCard
                      key={coin.symbol}
                      className={`relative h-full p-5 ${
                        selectedCryptoSymbol === tradingSymbol
                          ? "bg-[#1c1b38]"
                          : "bg-[#101e30]"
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
                            value={Number(coin.price)}
                            prefix="$"
                            decimals={1}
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
                          {Number(coin.change).toFixed(4)}
                          {" ("}
                          {Number(coin.percent_change) >= 0 ? "+" : ""}
                          {Number(coin.percent_change).toFixed(2)}%
                          {")"}
                        </p>

                        <p className="mt-3 text-xs text-slate-500">
                          24h volume: $
                          {Number(coin.volume).toLocaleString("en-US", {
                            maximumFractionDigits: 0,
                          })}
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
                              : "bg-[#101e30] text-purple-400"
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

          {workingCrypto.length > 4 && (
            <div className="mt-6 text-center">
              <button
                onClick={() => setShowAllCrypto(!showAllCrypto)}
                className="rounded-lg border border-purple-500 px-6 py-3 font-semibold text-purple-400 transition hover:bg-purple-400 hover:text-slate-950"
              >
                {showAllCrypto ? "Show Less ↑" : "View More Crypto ↓"}
              </button>
            </div>
          )}

          <div id="crypto-chart" className="mt-8">
            <h3 className="mb-2 text-xl font-semibold">
              {selectedCryptoSymbol.split(":").pop()} Crypto Chart
            </h3>

            <p className="mb-4 text-sm text-slate-400">
              Click a cryptocurrency card to change the TradingView chart.
            </p>

            <StockChart
              key={selectedCryptoSymbol}
              symbol={selectedCryptoSymbol}
            />
          </div>
        </section>

        {/* AI ANALYST */}
        <RgbCard className="mb-12 bg-[#101e30] p-6">
          <section id="analyst">
            <p className="mb-2 text-sm font-semibold text-cyan-400">
              POWERED BY GEMINI AI
            </p>

            <h2 className="mb-4 text-2xl font-bold">
              MARKTICKR AI Analyst
            </h2>

            <textarea
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              placeholder="Ask about a company, stock, market or financial concept..."
              className="min-h-28 w-full rounded-lg border border-slate-700 bg-[#07111f] p-4 text-white outline-none focus:border-cyan-400"
            />

            <RgbCard className="mt-4 w-fit bg-[#07111f] p-[1px]">
              <button
                onClick={askAnalyst}
                disabled={loading || !question.trim()}
                className="rounded-[10px] bg-[#07111f] px-6 py-3 font-semibold text-cyan-300 transition hover:bg-[#14283d] disabled:opacity-50"
              >
                {loading ? "Analysing..." : "Ask MARKTICKR AI"}
              </button>
            </RgbCard>

            {error && (
              <p className="mt-4 text-red-400">{error}</p>
            )}

            {answer && (
              <div className="mt-6 whitespace-pre-wrap rounded-lg border border-slate-700 bg-[#07111f] p-5 leading-7 text-slate-200">
                {answer}
              </div>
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

            <RgbCard className="rounded-full bg-[#07111f] px-4 py-2 text-sm text-slate-300">
              {watchlist.length} {watchlist.length === 1 ? "Asset" : "Assets"}
            </RgbCard>
          </div>

          {watchlist.length === 0 ? (
            <RgbCard className="bg-[#101e30] p-8 text-center">
              <div className="border border-dashed border-slate-700 rounded-[10px] p-2">
                <p className="text-3xl text-cyan-400">＋</p>

                <h3 className="mt-3 font-semibold">
                  Your watchlist is empty
                </h3>

                <p className="mt-2 text-sm text-slate-400">
                  Press the plus button on any stock or crypto card to add it here.
                </p>
              </div>
            </RgbCard>
          ) : (
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {watchlist.map((item) => {
                const isStock = item.type === "stock";

                const stock = isStock
                  ? workingStocks.find(
                      (entry) => entry.symbol === item.symbol
                    )
                  : undefined;

                const coin = !isStock
                  ? workingCrypto.find(
                      (entry) => entry.symbol === item.symbol
                    )
                  : undefined;

                const name = stock
                  ? stock.name || stock.symbol
                  : cryptoNames[item.symbol] || item.symbol;

                const price = stock?.price ?? coin?.price;
                const change = stock?.change ?? coin?.change;
                const percentChange =
                  stock?.percent_change ?? coin?.percent_change;

                return (
                  <RgbCard
                    key={`${item.type}-${item.symbol}`}
                    className="bg-[#101e30] p-5"
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div>
                        <p className="text-xs uppercase tracking-wider text-slate-500">
                          {isStock ? "Stock" : "Cryptocurrency"}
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
                      {price !== undefined
                        ? `$${Number(price).toLocaleString("en-US", {
                            maximumFractionDigits: 6,
                          })}`
                        : "Price unavailable"}
                    </p>

                    {change !== undefined && (
                      <p
                        className={`mt-2 text-sm ${
                          Number(change) >= 0
                            ? "text-green-400"
                            : "text-red-400"
                        }`}
                      >
                        {Number(change) >= 0 ? "+" : ""}
                        {Number(change).toFixed(4)}
                        {percentChange !== undefined &&
                          ` (${Number(percentChange) >= 0 ? "+" : ""}${Number(percentChange).toFixed(2)}%)`}
                      </p>
                    )}

                    <button
                      type="button"
                      onClick={() =>
                        openWatchlistChart(item.symbol, item.type)
                      }
                      className="mt-4 w-full rounded-lg border border-cyan-500/50 px-4 py-2 text-sm font-semibold text-cyan-400 transition hover:bg-cyan-400 hover:text-slate-950"
                    >
                      View Chart →
                    </button>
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

            <RgbCard className="bg-[#07111f] p-[1px]">
              <button
                onClick={() => window.location.reload()}
                className="rounded-[10px] bg-[#07111f] px-4 py-2 text-sm text-cyan-300 transition hover:bg-[#14283d]"
              >
                Refresh News
              </button>
            </RgbCard>
          </div>

          {newsLoading && (
            <LoadingSkeleton type="news" count={4} />
          )}

          {newsError && (
            <p className="text-red-400">{newsError}</p>
          )}

          {!newsLoading && !newsError && news.length === 0 && (
            <p className="text-slate-400">
              No news articles available right now.
            </p>
          )}

          {!newsLoading && news.length > 0 && (
            <div className="mx-auto grid w-full max-w-4xl grid-cols-1 justify-center gap-5 sm:grid-cols-2">
              {news.slice(0, 4).map((article, index) =>
                renderNewsArticle(article, index)
              )}
            </div>
          )}

          {!newsLoading && news.length > 4 && (
            <div className="mt-7 text-center">
              <button
                onClick={() => setShowAllNews(!showAllNews)}
                className="rounded-lg border border-cyan-500 px-8 py-3 font-semibold text-cyan-400 transition-all duration-200 hover:bg-cyan-400 hover:text-slate-950"
              >
                {showAllNews ? "Show Less ↑" : "Read More News ↓"}
              </button>
            </div>
          )}

          {showAllNews && news.length > 4 && (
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
                {news.slice(4).map((article, index) =>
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
    </main>
  );
}
