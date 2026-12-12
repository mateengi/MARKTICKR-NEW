"use client";

import type { IndiaStock } from "@/app/api/india/route";
import GeminiSparkle from "@/components/GeminiSparkle";
import RgbCard from "@/components/RgbCard";
import StockChart from "@/components/StockChart";
import { motion, useReducedMotion } from "framer-motion";
import { useMemo, useState } from "react";

export type HeroUsStock = {
  symbol: string;
  name?: string;
  exchange?: string;
  price?: string;
  percent_change?: string;
};

export type HeroCryptoItem = {
  symbol: string;
  price: string;
  percent_change: string;
};

export type TickerItem = {
  id: string;
  symbol: string;
  name: string;
  chartSymbol: string;
  priceText: string;
  pct: number;
  market: "US" | "INDIA" | "CRYPTO";
};

const DRAWING_TOOLS = [
  { id: "crosshair", label: "Crosshair", icon: "+" },
  { id: "trend", label: "Trend Line", icon: "╱" },
  { id: "fib", label: "Fib Retracement", icon: "☰" },
  { id: "brush", label: "Brush", icon: "✎" },
  { id: "text", label: "Annotation", icon: "T" },
  { id: "measure", label: "Price Range", icon: "⇅" },
  { id: "magnet", label: "Weak Magnet", icon: "🧲" },
] as const;

function formatPriceWithCurrency(
  rawValue: number,
  sourceCurrency: "USD" | "INR",
  displayCurrency: string,
  displayRate: number,
  displaySymbol: string,
  inrPerUsd: number
): string {
  const rate =
    sourceCurrency === "USD"
      ? displayRate
      : displayCurrency === "INR"
        ? 1
        : displayRate / Math.max(1, inrPerUsd);
  const converted = rawValue * rate;
  const prefix = displaySymbol.length > 2 ? `${displaySymbol} ` : displaySymbol;
  const decimals =
    displayCurrency === "JPY" && Math.abs(converted) >= 100
      ? 0
      : Math.abs(converted) < 1
        ? 4
        : 2;
  return `${prefix}${converted.toLocaleString("en-US", {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  })}`;
}

export function buildLiveTickerItems({
  usStocks,
  indiaStocks,
  cryptoList,
  displayCurrency,
  displayRate,
  displaySymbol,
  inrPerUsd,
}: {
  usStocks: HeroUsStock[];
  indiaStocks: IndiaStock[];
  cryptoList: HeroCryptoItem[];
  displayCurrency: string;
  displayRate: number;
  displaySymbol: string;
  inrPerUsd: number;
}): TickerItem[] {
  const items: TickerItem[] = [];

  for (const s of usStocks.slice(0, 8)) {
    const p = Number(s.price);
    const pct = Number(s.percent_change);
    if (!Number.isFinite(p)) continue;
    const sym = String(s.symbol || "");
    const ex = String(s.exchange || "").toUpperCase().includes("NYSE")
      ? "NYSE"
      : "NASDAQ";
    items.push({
      id: `us-${sym}`,
      symbol: sym,
      name: s.name || sym,
      chartSymbol: sym.includes(":") ? sym : `${ex}:${sym}`,
      priceText: formatPriceWithCurrency(
        p,
        "USD",
        displayCurrency,
        displayRate,
        displaySymbol,
        inrPerUsd
      ),
      pct: Number.isFinite(pct) ? pct : 0,
      market: "US",
    });
  }

  for (const s of indiaStocks.slice(0, 6)) {
    if (!Number.isFinite(s.price)) continue;
    items.push({
      id: `in-${s.symbol}`,
      symbol: s.symbol,
      name: s.name,
      chartSymbol: s.chartSymbol || `NSE:${s.symbol}`,
      priceText: formatPriceWithCurrency(
        s.price,
        "INR",
        displayCurrency,
        displayRate,
        displaySymbol,
        inrPerUsd
      ),
      pct: Number.isFinite(s.percentChange) ? s.percentChange : 0,
      market: "INDIA",
    });
  }

  for (const c of cryptoList.slice(0, 4)) {
    const p = Number(c.price);
    const pct = Number(c.percent_change);
    if (!Number.isFinite(p)) continue;
    items.push({
      id: `cr-${c.symbol}`,
      symbol: c.symbol,
      name: `${c.symbol} / USDT`,
      chartSymbol: `BINANCE:${c.symbol}USDT`,
      priceText: formatPriceWithCurrency(
        p,
        "USD",
        displayCurrency,
        displayRate,
        displaySymbol,
        inrPerUsd
      ),
      pct: Number.isFinite(pct) ? pct : 0,
      market: "CRYPTO",
    });
  }

  return items;
}

export function AmbientTerminalBackdrop() {
  return (
    <div
      aria-hidden="true"
      className="pointer-events-none fixed inset-0 z-0 overflow-hidden"
    >
      <div className="absolute -top-44 left-1/4 h-[520px] w-[860px] -translate-x-1/2 rounded-full bg-[radial-gradient(ellipse_at_center,rgba(37,99,235,0.24),rgba(6,182,212,0.1)_48%,transparent_72%)]" />
      <div className="absolute right-[-120px] top-16 h-[460px] w-[620px] rounded-full bg-[radial-gradient(ellipse_at_center,rgba(139,92,246,0.16),rgba(59,130,246,0.06)_52%,transparent_74%)]" />
      <div
        className="absolute inset-0 opacity-[0.09]"
        style={{
          backgroundImage:
            "linear-gradient(to right, rgba(56,189,248,0.16) 1px, transparent 1px), linear-gradient(to bottom, rgba(56,189,248,0.16) 1px, transparent 1px)",
          backgroundSize: "64px 64px",
          maskImage:
            "radial-gradient(ellipse 85% 60% at 50% 12%, black 35%, transparent 100%)",
        }}
      />
    </div>
  );
}

export function HeaderTickerTape({
  items,
  onSelectSymbol,
}: {
  items: TickerItem[];
  onSelectSymbol: (item: TickerItem) => void;
}) {
  const doubled = useMemo(() => [...items, ...items], [items]);

  if (items.length === 0) return null;

  return (
    <div className="group/tape relative overflow-hidden border-t border-blue-400/15 bg-[var(--mtk-well)]/80 py-1.5">
      <div className="mtk-marquee-track flex w-max items-center gap-4 px-4 group-hover/tape:[animation-play-state:paused]">
        {doubled.map((row, idx) => (
          <button
            key={`${row.id}-${idx}`}
            type="button"
            onClick={() => onSelectSymbol(row)}
            className="flex items-center gap-2 rounded-full border border-slate-800/80 bg-[var(--mtk-panel)] px-3 py-1 text-xs transition hover:border-cyan-400/60"
          >
            <span className="text-[10px] font-bold text-slate-400">
              {row.market}
            </span>
            <span className="font-bold text-white">{row.symbol}</span>
            <span className="tabular-nums text-slate-200">{row.priceText}</span>
            <span
              className={`font-bold tabular-nums ${
                row.pct >= 0 ? "text-emerald-400" : "text-rose-400"
              }`}
            >
              {row.pct >= 0 ? "+" : ""}
              {row.pct.toFixed(2)}%
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}

type TradingViewHeroStageProps = {
  displayCurrency: string;
  onChangeCurrency: (code: string) => void;
  currencyOptions: string[];
  currencySymbols: Record<string, string>;
  currencyLabels: Record<string, string>;
  displayPrefix: string;
  displayRate: number;
  stocksCount: number;
  indiaCount: number;
  cryptoCount: number;
  metalsCount: number;
  energyCount: number;
  forexCount: number;
};

export default function TradingViewHeroStage({
  displayCurrency,
  onChangeCurrency,
  currencyOptions,
  currencySymbols,
  currencyLabels,
  displayPrefix,
  displayRate,
  stocksCount,
  indiaCount,
  cryptoCount,
  metalsCount,
  energyCount,
  forexCount,
}: TradingViewHeroStageProps) {
  const reduceMotion = useReducedMotion();

  return (
    <section className="mb-6">
      {/* TradingView Editorial Hero */}
      <div className="mx-auto max-w-4xl pt-1 text-center">
        <motion.div
          initial={reduceMotion ? false : { opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.4 }}
          className="inline-flex items-center gap-2 rounded-full border border-cyan-500/35 bg-[var(--mtk-control)] px-4 py-1.5 text-xs font-semibold uppercase tracking-[0.16em] text-cyan-300"
        >
          <span className="h-2 w-2 animate-pulse rounded-full bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.9)]" />
          <span>Multi-Asset Financial Intelligence Terminal</span>
        </motion.div>

        <motion.h1
          initial={reduceMotion ? false : { opacity: 0, y: 16 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.5, delay: 0.06 }}
          className="mt-5 text-4xl font-extrabold tracking-tight text-white sm:text-6xl"
        >
          The future of
          <span className="mt-1 block bg-gradient-to-r from-[#4f8dff] via-cyan-300 to-emerald-300 bg-clip-text pb-1 text-transparent">
            global markets
          </span>
        </motion.h1>

        <motion.p
          initial={reduceMotion ? false : { opacity: 0, y: 16 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.5, delay: 0.12 }}
          className="mx-auto mt-4 max-w-2xl text-sm leading-7 text-slate-300 sm:text-base"
        >
          Live US equities, India NIFTY 50 &amp; 2,826+ NSE stocks via Angel One
          SmartAPI, Indian IPO tracker, sector heatmaps, crypto, metals, forex,
          interactive Supercharts, and streaming Gemini 3.5 AI Quant research.
        </motion.p>

        {/* Quick Section Navigation Chips */}
        <motion.div
          initial={reduceMotion ? false : { opacity: 0, y: 14 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.5, delay: 0.18 }}
          className="mt-6 flex flex-wrap justify-center gap-2.5"
        >
          <a
            href="#markets"
            className="rounded-full border border-cyan-500/40 bg-[var(--mtk-card)] px-3.5 py-1.5 text-xs font-semibold text-cyan-300 transition hover:-translate-y-0.5 hover:border-cyan-400"
          >
            US Stocks ({stocksCount})
          </a>
          <a
            href="#india-nse"
            className="rounded-full border border-amber-500/40 bg-[var(--mtk-card)] px-3.5 py-1.5 text-xs font-semibold text-amber-300 transition hover:-translate-y-0.5 hover:border-amber-400"
          >
            Indian Market ({indiaCount})
          </a>
          <a
            href="#ipo"
            className="rounded-full border border-orange-500/40 bg-[var(--mtk-card)] px-3.5 py-1.5 text-xs font-semibold text-orange-300 transition hover:-translate-y-0.5 hover:border-orange-400"
          >
            India IPOs
          </a>
          <a
            href="#crypto"
            className="rounded-full border border-purple-500/40 bg-[var(--mtk-card)] px-3.5 py-1.5 text-xs font-semibold text-purple-300 transition hover:-translate-y-0.5 hover:border-purple-400"
          >
            Crypto ({cryptoCount})
          </a>
          <a
            href="#metals"
            className="rounded-full border border-amber-400/40 bg-[var(--mtk-card)] px-3.5 py-1.5 text-xs font-semibold text-yellow-300 transition hover:-translate-y-0.5 hover:border-yellow-400"
          >
            Metals ({metalsCount})
          </a>
          <a
            href="#heatmaps"
            className="rounded-full border border-emerald-500/40 bg-[var(--mtk-card)] px-3.5 py-1.5 text-xs font-semibold text-emerald-300 transition hover:-translate-y-0.5 hover:border-emerald-400"
          >
            Heatmaps
          </a>
          <a
            href="#economy"
            className="rounded-full border border-sky-500/40 bg-[var(--mtk-card)] px-3.5 py-1.5 text-xs font-semibold text-sky-300 transition hover:-translate-y-0.5 hover:border-sky-400"
          >
            Economy &amp; GDP
          </a>
          <a
            href="#energy"
            className="rounded-full border border-sky-500/40 bg-[var(--mtk-card)] px-3.5 py-1.5 text-xs font-semibold text-sky-300 transition hover:-translate-y-0.5 hover:border-sky-400"
          >
            Energy ({energyCount})
          </a>
          <a
            href="#forex"
            className="rounded-full border border-teal-500/40 bg-[var(--mtk-card)] px-3.5 py-1.5 text-xs font-semibold text-teal-300 transition hover:-translate-y-0.5 hover:border-teal-400"
          >
            Forex ({forexCount})
          </a>
          <a
            href="#financial-intelligence"
            className="mtk-tab-glow rounded-full border border-blue-400/60 px-3.5 py-1.5 text-xs font-semibold text-white transition hover:-translate-y-0.5"
          >
            Financial Intelligence
          </a>
          <a
            href="#analyst"
            className="flex items-center gap-1.5 rounded-full border border-purple-400/50 bg-[var(--mtk-card)] px-3.5 py-1.5 text-xs font-semibold text-sky-200 transition hover:-translate-y-0.5 hover:border-purple-400 hover:shadow-[0_0_16px_rgba(168,85,247,0.35)]"
          >
            <GeminiSparkle className="h-3.5 w-3.5" />
            <span>Ask Gemini AI</span>
          </a>
        </motion.div>
      </div>

      {/* Global Display Currency Strip */}
      <div className="mtk-surface-card mt-5 flex flex-wrap items-center justify-between gap-4 rounded-xl border border-blue-400/25 bg-[var(--mtk-control)]/90 px-4 py-2.5 backdrop-blur-md">
        <div className="flex flex-wrap items-center gap-3">
          <span className="text-xs font-semibold uppercase tracking-wider text-emerald-300">
            View Currency
          </span>
          <div className="flex flex-wrap gap-1.5">
            {["USD", "EUR", "GBP", "INR", "JPY", "AED"].map((code) => (
              <button
                key={code}
                type="button"
                onClick={() => onChangeCurrency(code)}
                className={`rounded-md px-2.5 py-1 text-xs font-semibold transition ${
                  displayCurrency === code
                    ? "bg-emerald-400 text-slate-950"
                    : "border border-slate-700 bg-[var(--mtk-inset)] text-slate-300 hover:border-emerald-400/60"
                }`}
              >
                {currencySymbols[code]} {code}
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
            onChange={(e) => onChangeCurrency(e.target.value)}
            className="rounded-lg border border-emerald-500/50 bg-[var(--mtk-inset)] px-3 py-2 text-sm font-medium text-white outline-none focus:border-emerald-400"
          >
            {currencyOptions.map((code) => (
              <option key={code} value={code}>
                {currencyLabels[code] || code}
              </option>
            ))}
          </select>
        </div>
      </div>
    </section>
  );
}

type TradingViewSuperchartWorkbenchProps = {
  tickerItems: TickerItem[];
  selectedSymbol: string;
  onSelectSymbol: (chartSymbol: string) => void;
  chartStocks: Array<{ symbol: string; label: string }>;
  displayCurrency: string;
  displayRate: number;
  displaySymbol: string;
  theme: "oled" | "navy";
  onAskAi: (promptText: string) => void;
  onOpenFinancialIntel?: (symbol: string) => void;
};

export function TradingViewSuperchartWorkbench({
  tickerItems,
  selectedSymbol,
  onSelectSymbol,
  chartStocks,
  displayCurrency,
  displayRate,
  displaySymbol,
  theme,
  onAskAi,
  onOpenFinancialIntel,
}: TradingViewSuperchartWorkbenchProps) {
  const reduceMotion = useReducedMotion();
  const [activeTool, setActiveTool] = useState<string>("crosshair");

  const activeRow = useMemo(
    () =>
      tickerItems.find((item) => item.chartSymbol === selectedSymbol) ?? null,
    [tickerItems, selectedSymbol]
  );

  const cleanSym = selectedSymbol.split(":").pop() || selectedSymbol;

  return (
    <motion.section
      id="charts"
      initial={reduceMotion ? false : { opacity: 0, y: 18 }}
      whileInView={{ opacity: 1, y: 0 }}
      viewport={{ once: true, amount: 0.1 }}
      transition={{ duration: 0.45 }}
      className="mb-8 scroll-mt-28"
    >
      <RgbCard
        hoverable={false}
        interactiveSpotlight={false}
        variant="gemini"
        className="overflow-hidden bg-[var(--mtk-panel)] p-0"
      >
        {/* Workbench Top Bar */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-blue-400/20 bg-[var(--mtk-control)] px-4 py-2.5">
          <div className="flex flex-wrap items-center gap-2.5">
            <span className="hidden items-center gap-1.5 sm:inline-flex">
              <span className="h-2.5 w-2.5 rounded-full bg-rose-500/80" />
              <span className="h-2.5 w-2.5 rounded-full bg-amber-400/80" />
              <span className="h-2.5 w-2.5 rounded-full bg-emerald-400/80" />
            </span>
            <span className="text-sm font-bold text-white">
              {cleanSym} Stock Chart
            </span>
            {activeRow && (
              <>
                <span className="hidden text-xs text-slate-400 sm:inline">
                  {activeRow.name}
                </span>
                <span
                  className={`rounded-full px-2 py-0.5 text-[11px] font-bold tabular-nums ${
                    activeRow.pct >= 0
                      ? "bg-emerald-500/15 text-emerald-300"
                      : "bg-rose-500/15 text-rose-300"
                  }`}
                >
                  {activeRow.priceText} ({activeRow.pct >= 0 ? "+" : ""}
                  {activeRow.pct.toFixed(2)}%)
                </span>
              </>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <label htmlFor="stock-chart-select" className="sr-only">
              Select a stock chart
            </label>
            <select
              id="stock-chart-select"
              value={selectedSymbol}
              onChange={(e) => onSelectSymbol(e.target.value)}
              className="w-36 truncate rounded-lg border border-slate-700 bg-[var(--mtk-inset)] px-2.5 py-1.5 text-[11px] font-semibold text-white outline-none focus:border-cyan-400 sm:w-40"
            >
              {chartStocks.map((stock) => (
                <option key={stock.symbol} value={stock.symbol}>
                  {stock.label}
                </option>
              ))}
              {!chartStocks.some((s) => s.symbol === selectedSymbol) && (
                <option value={selectedSymbol}>{selectedSymbol}</option>
              )}
            </select>

            <button
              type="button"
              onClick={() => {
                if (onOpenFinancialIntel) {
                  onOpenFinancialIntel(cleanSym);
                } else {
                  document
                    .getElementById("financial-intelligence")
                    ?.scrollIntoView({ behavior: "smooth" });
                }
              }}
              className="flex items-center gap-1 rounded-lg border border-cyan-500/45 bg-cyan-500/10 px-2.5 py-1.5 text-[11px] font-semibold text-cyan-200 transition hover:border-cyan-400 hover:bg-cyan-400/20"
            >
              <span>Financial Intel</span>
            </button>

            <button
              type="button"
              onClick={() =>
                onAskAi(
                  `Analyze ${cleanSym} outlook, fundamentals, and key risks.`
                )
              }
              className="flex items-center gap-1.5 rounded-lg border border-blue-500/50 bg-[var(--mtk-card)] px-3 py-1.5 text-xs font-semibold text-sky-200 transition hover:border-blue-400 hover:shadow-[0_0_16px_rgba(66,133,244,0.3)]"
            >
              <GeminiSparkle className="h-3.5 w-3.5" />
              <span>Ask AI about {cleanSym}</span>
            </button>
          </div>
        </div>

        {/* Workbench: Left Tool Rail | Live Superchart */}
        <div className="grid grid-cols-1 lg:grid-cols-[46px_1fr]">
          <div className="hidden flex-col items-center gap-2 border-r border-blue-400/15 bg-[var(--mtk-well)] py-3 lg:flex">
            {DRAWING_TOOLS.map((tool) => {
              const active = activeTool === tool.id;
              return (
                <button
                  key={tool.id}
                  type="button"
                  onClick={() => setActiveTool(tool.id)}
                  aria-label={tool.label}
                  className={`relative flex h-8 w-8 items-center justify-center rounded-lg text-sm font-bold transition ${
                    active
                      ? "text-white"
                      : "text-slate-400 hover:bg-slate-800/80 hover:text-slate-200"
                  }`}
                >
                  {active && (
                    <motion.span
                      layoutId="home-tv-tool-pill"
                      transition={{
                        type: "spring",
                        stiffness: 420,
                        damping: 30,
                      }}
                      className="absolute inset-0 rounded-lg bg-[#2962FF]/25 ring-1 ring-[#2962FF]/60"
                    />
                  )}
                  <span className="relative z-10">{tool.icon}</span>
                </button>
              );
            })}
          </div>

          <div className="min-w-0 bg-[var(--mtk-inset)] p-3">
            <StockChart
              key={selectedSymbol}
              symbol={selectedSymbol}
              displayCurrency={displayCurrency}
              currencyRate={displayRate}
              currencySymbol={displaySymbol}
              theme={theme}
            />
          </div>
        </div>
      </RgbCard>
    </motion.section>
  );
}
