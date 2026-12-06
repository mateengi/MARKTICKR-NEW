
"use client";

import StockChart from "@/components/StockChart";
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

export default function Home() {
  const [stocks, setStocks] = useState<Stock[]>([]);
  const [crypto, setCrypto] = useState<Crypto[]>([]);
  const [marketLoading, setMarketLoading] = useState(true);
  const [cryptoLoading, setCryptoLoading] = useState(true);
  const [marketError, setMarketError] = useState("");
  const [cryptoError, setCryptoError] = useState("");
  const [selectedSymbol, setSelectedSymbol] = useState("NASDAQ:AAPL");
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

    loadMarkets();
    loadCrypto();
  }, []);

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
      setError(err instanceof Error ? err.message : "Something went wrong");
    } finally {
      setLoading(false);
    }
  }

  const cryptoNames: Record<string, string> = {
    BTC: "Bitcoin",
    ETH: "Ethereum",
    SOL: "Solana",
    XRP: "XRP",
    DOGE: "Dogecoin",
  };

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
            <a href="#watchlist">Watchlist</a>
            <a href="#analyst">AI Analyst</a>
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

        <section id="markets" className="mb-12">
          <h2 className="mb-5 text-2xl font-semibold">US Market Watch</h2>

          {marketLoading && (
            <p className="text-slate-400">Loading market data...</p>
          )}

          {marketError && (
            <p className="text-red-400">{marketError}</p>
          )}

          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
            {stocks.map((stock) => (
              <div
                key={stock.symbol}
                className="rounded-xl border border-slate-800 bg-[#101e30] p-5"
              >
                <p className="text-sm text-slate-400">{stock.symbol}</p>

                <h3 className="mt-2 font-semibold">
                  {stock.name || stock.symbol}
                </h3>

                {stock.error ? (
                  <p className="mt-3 text-sm text-red-400">{stock.error}</p>
                ) : (
                  <>
                    <p className="mt-3 text-2xl font-bold">
                      {stock.price
                        ? `$${Number(stock.price).toFixed(2)}`
                        : "—"}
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
                  </>
                )}
              </div>
            ))}
          </div>
        </section>

        <section id="crypto" className="mb-12">
          <h2 className="mb-2 text-2xl font-semibold">Crypto Market</h2>

          <p className="mb-5 text-sm text-slate-400">
            Cryptocurrency prices and 24-hour market movements.
            Prices shown in USDT.
          </p>

          {cryptoLoading && (
            <p className="text-slate-400">Loading crypto market...</p>
          )}

          {cryptoError && (
            <p className="text-red-400">{cryptoError}</p>
          )}

          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
            {crypto.map((coin) => (
              <div
                key={coin.symbol}
                className="rounded-xl border border-slate-800 bg-[#101e30] p-5"
              >
                <p className="text-sm text-slate-400">{coin.symbol}</p>

                <h3 className="mt-2 font-semibold">
                  {cryptoNames[coin.symbol] || coin.symbol}
                </h3>

                <p className="mt-3 text-2xl font-bold">
                  ${Number(coin.price).toLocaleString("en-US", {
                    maximumFractionDigits: 6,
                  })}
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
              </div>
            ))}
          </div>
        </section>

        <section id="charts" className="mb-12">
          <h2 className="mb-5 text-2xl font-semibold">
            Interactive Stock Chart
          </h2>

          <p className="mb-4 text-sm text-slate-400">
            Explore stock price movements and technical charts powered by
            TradingView.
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

          <StockChart symbol={selectedSymbol} />
        </section>

        <section id="watchlist" className="mb-12">
          <h2 className="mb-4 text-2xl font-semibold">My Watchlist</h2>

          <p className="text-slate-400">
            Your personal market watchlist is coming next.
          </p>
        </section>

        <section
          id="analyst"
          className="rounded-2xl border border-slate-800 bg-[#101e30] p-6"
        >
          <p className="mb-2 text-sm font-semibold text-cyan-400">
            POWERED BY NVIDIA NEMOTRON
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

          <button
            onClick={askAnalyst}
            disabled={loading || !question.trim()}
            className="mt-4 rounded-lg bg-cyan-400 px-6 py-3 font-semibold text-slate-950 disabled:opacity-50"
          >
            {loading ? "Analysing..." : "Ask MARKTICKR AI"}
          </button>

          {error && <p className="mt-4 text-red-400">{error}</p>}

          {answer && (
            <div className="mt-6 whitespace-pre-wrap rounded-lg border border-slate-700 bg-[#07111f] p-5 leading-7 text-slate-200">
              {answer}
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
