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

type MoneyDrop = {
  id: number;
  kind: "bill" | "coin";
  label: string;
  tone: "emerald" | "amber" | "cyan";
  leftPct: number;
  duration: number;
  delay: number;
  sway: number;
  tilt: number;
  scale: number;
  opacity: number;
};

const MONEY_TOKENS: Array<{
  kind: "bill" | "coin";
  label: string;
  tone: "emerald" | "amber" | "cyan";
}> = [
  { kind: "bill", label: "$100", tone: "emerald" },
  { kind: "coin", label: "$", tone: "emerald" },
  { kind: "bill", label: "₹500", tone: "amber" },
  { kind: "coin", label: "₹", tone: "amber" },
  { kind: "bill", label: "$500", tone: "emerald" },
  { kind: "coin", label: "₿", tone: "cyan" },
  { kind: "bill", label: "€100", tone: "emerald" },
  { kind: "coin", label: "£", tone: "amber" },
  { kind: "bill", label: "₹2000", tone: "amber" },
  { kind: "coin", label: "¥", tone: "cyan" },
  { kind: "bill", label: "£50", tone: "cyan" },
  { kind: "coin", label: "€", tone: "emerald" },
];

const MONEY_RAIN_DROPS: MoneyDrop[] = Array.from({ length: 72 }, (_, i) => {
  const token = MONEY_TOKENS[i % MONEY_TOKENS.length];
  return {
    id: i,
    kind: token.kind,
    label: token.label,
    tone: token.tone,
    leftPct: ((i * 23 + 5) % 96) + 1,
    duration: 6.2 + (i % 7) * 1.15,
    delay: -((i * 0.92) % 13),
    sway: (i % 2 === 0 ? 1 : -1) * (18 + (i % 5) * 6),
    tilt: ((i * 19) % 44) - 22,
    scale: 0.78 + (i % 5) * 0.13,
    opacity: 0.34 + (i % 4) * 0.08,
  };
});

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

export function AmbientMoneyBackdrop({ moneyRain }: { moneyRain: boolean }) {
  const reduceMotion = useReducedMotion();

  return (
    <div
      aria-hidden="true"
      className="pointer-events-none fixed inset-0 z-0 overflow-hidden"
    >
      <motion.div
        animate={
          reduceMotion
            ? undefined
            : {
                scale: [1, 1.08, 1],
                opacity: [0.3, 0.46, 0.3],
              }
        }
        transition={{ duration: 10, repeat: Infinity, ease: "easeInOut" }}
        className="absolute -top-44 left-1/2 h-[520px] w-[960px] -translate-x-1/2 rounded-full bg-[radial-gradient(ellipse_at_center,rgba(41,98,255,0.24),rgba(6,182,212,0.1)_45%,transparent_72%)] blur-3xl"
      />
      <div
        className="absolute inset-0 opacity-[0.11]"
        style={{
          backgroundImage:
            "linear-gradient(to right, rgba(148,163,184,0.16) 1px, transparent 1px), linear-gradient(to bottom, rgba(148,163,184,0.16) 1px, transparent 1px)",
          backgroundSize: "64px 64px",
          maskImage:
            "radial-gradient(ellipse 80% 55% at 50% 15%, black 35%, transparent 100%)",
        }}
      />

      {moneyRain && !reduceMotion && (
        <div className="absolute inset-0 overflow-hidden">
          {MONEY_RAIN_DROPS.map((drop) => {
            const toneClass =
              drop.tone === "emerald"
                ? "border-emerald-400/60 bg-emerald-500/20 text-emerald-200 shadow-[0_0_16px_rgba(16,185,129,0.32)]"
                : drop.tone === "amber"
                  ? "border-amber-400/60 bg-amber-500/20 text-amber-200 shadow-[0_0_16px_rgba(245,158,11,0.32)]"
                  : "border-cyan-400/60 bg-cyan-500/20 text-cyan-200 shadow-[0_0_16px_rgba(34,211,238,0.32)]";

            return (
              <motion.div
                key={drop.id}
                initial={{
                  y: "-14vh",
                  x: 0,
                  rotate: drop.tilt,
                  opacity: 0,
                }}
                animate={{
                  y: "114vh",
                  x: [0, drop.sway, -drop.sway * 0.7, 0],
                  rotate: [
                    drop.tilt,
                    drop.tilt + 24,
                    drop.tilt - 18,
                    drop.tilt + 12,
                  ],
                  opacity: [0, drop.opacity, drop.opacity, 0],
                }}
                transition={{
                  duration: drop.duration,
                  delay: drop.delay,
                  repeat: Infinity,
                  ease: "linear",
                }}
                style={{
                  left: `${drop.leftPct}%`,
                  scale: drop.scale,
                }}
                className="absolute top-0 select-none will-change-transform"
              >
                {drop.kind === "bill" ? (
                  <div
                    className={`flex h-7 w-14 items-center justify-center rounded-md border px-2 font-mono text-[11px] font-extrabold tracking-tight backdrop-blur-[1px] ${toneClass}`}
                  >
                    <span className="rounded border border-current/40 px-1 py-0.5 leading-none">
                      {drop.label}
                    </span>
                  </div>
                ) : (
                  <div
                    className={`flex h-8 w-8 items-center justify-center rounded-full border text-sm font-black backdrop-blur-[1px] ${toneClass}`}
                  >
                    {drop.label}
                  </div>
                )}
              </motion.div>
            );
          })}
        </div>
      )}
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
  const reduceMotion = useReducedMotion();
  const doubled = useMemo(() => [...items, ...items], [items]);

  if (items.length === 0) return null;

  return (
    <div className="relative overflow-hidden border-t border-slate-800/70 bg-black/40 py-1.5">
      <motion.div
        animate={reduceMotion ? undefined : { x: ["0%", "-50%"] }}
        transition={{ duration: 36, repeat: Infinity, ease: "linear" }}
        className="flex w-max items-center gap-4 px-4"
      >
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
      </motion.div>
    </div>
  );
}

type TradingViewHeroStageProps = {
  tickerItems: TickerItem[];
  selectedSymbol: string;
  onSelectSymbol: (chartSymbol: string) => void;
  chartStocks: Array<{ symbol: string; label: string }>;
  displayCurrency: string;
  onChangeCurrency: (code: string) => void;
  currencyOptions: string[];
  currencySymbols: Record<string, string>;
  currencyLabels: Record<string, string>;
  displayPrefix: string;
  displayRate: number;
  displaySymbol: string;
  theme: "oled" | "navy";
  stocksCount: number;
  indiaCount: number;
  cryptoCount: number;
  metalsCount: number;
  energyCount: number;
  forexCount: number;
  onAskAi: (promptText: string) => void;
};

export default function TradingViewHeroStage({
  tickerItems,
  selectedSymbol,
  onSelectSymbol,
  chartStocks,
  displayCurrency,
  onChangeCurrency,
  currencyOptions,
  currencySymbols,
  currencyLabels,
  displayPrefix,
  displayRate,
  displaySymbol,
  theme,
  stocksCount,
  indiaCount,
  cryptoCount,
  metalsCount,
  energyCount,
  forexCount,
  onAskAi,
}: TradingViewHeroStageProps) {
  const reduceMotion = useReducedMotion();
  const [activeTool, setActiveTool] = useState<string>("crosshair");
  const [watchlistFilter, setWatchlistFilter] = useState("");

  const activeRow = useMemo(
    () =>
      tickerItems.find((item) => item.chartSymbol === selectedSymbol) ?? null,
    [tickerItems, selectedSymbol]
  );

  const filteredWatchlist = useMemo(() => {
    const q = watchlistFilter.trim().toLowerCase();
    if (!q) return tickerItems;
    return tickerItems.filter(
      (item) =>
        item.symbol.toLowerCase().includes(q) ||
        item.name.toLowerCase().includes(q) ||
        item.market.toLowerCase().includes(q)
    );
  }, [tickerItems, watchlistFilter]);

  const cleanSym = selectedSymbol.split(":").pop() || selectedSymbol;

  return (
    <section className="mb-12">
      {/* TradingView Editorial Hero */}
      <div className="mx-auto max-w-4xl pt-2 text-center">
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
          Look first.
          <span className="mt-1 block bg-gradient-to-r from-[#4f8dff] via-cyan-300 to-emerald-300 bg-clip-text text-transparent">
            Then leap.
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
            India NSE ({indiaCount})
          </a>
          <a
            href="#ipo"
            className="rounded-full border border-orange-500/40 bg-[var(--mtk-card)] px-3.5 py-1.5 text-xs font-semibold text-orange-300 transition hover:-translate-y-0.5 hover:border-orange-400"
          >
            India IPOs
          </a>
          <a
            href="#heatmaps"
            className="rounded-full border border-emerald-500/40 bg-[var(--mtk-card)] px-3.5 py-1.5 text-xs font-semibold text-emerald-300 transition hover:-translate-y-0.5 hover:border-emerald-400"
          >
            Heatmaps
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
            href="#analyst"
            className="flex items-center gap-1.5 rounded-full border border-blue-500/50 bg-[var(--mtk-card)] px-3.5 py-1.5 text-xs font-semibold text-sky-200 transition hover:-translate-y-0.5 hover:border-blue-400 hover:shadow-[0_0_16px_rgba(66,133,244,0.35)]"
          >
            <GeminiSparkle className="h-3.5 w-3.5" />
            <span>Ask Gemini AI</span>
          </a>
        </motion.div>
      </div>

      {/* Global Display Currency Strip */}
      <div className="mt-8 flex flex-wrap items-center justify-between gap-4 rounded-xl border border-emerald-500/30 bg-[var(--mtk-control)]/90 px-4 py-3 backdrop-blur-md">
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

      {/* Centerpiece TradingView 3-Column Superchart Workbench */}
      <motion.div
        id="charts"
        initial={reduceMotion ? false : { opacity: 0, y: 20 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.55, delay: 0.22 }}
        className="mt-6 scroll-mt-28"
      >
        <RgbCard
          hoverable={false}
          interactiveSpotlight={false}
          variant="gemini"
          className="overflow-hidden bg-[#0a0e17] p-0"
        >
          {/* Workbench Top Bar */}
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800/90 bg-[#0d121d] px-4 py-2.5">
            <div className="flex flex-wrap items-center gap-2.5">
              <span className="hidden items-center gap-1.5 sm:inline-flex">
                <span className="h-2.5 w-2.5 rounded-full bg-rose-500/80" />
                <span className="h-2.5 w-2.5 rounded-full bg-amber-400/80" />
                <span className="h-2.5 w-2.5 rounded-full bg-emerald-400/80" />
              </span>
              <span className="text-sm font-bold text-white">{cleanSym}</span>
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
                className="rounded-lg border border-slate-700 bg-[var(--mtk-inset)] px-3 py-1.5 text-xs font-semibold text-white outline-none focus:border-cyan-400"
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

          {/* 3-Column Workbench: Left Tool Rail | Live Superchart | Live Multi-Asset Watchlist */}
          <div className="grid grid-cols-1 lg:grid-cols-[46px_1fr_260px]">
            <div className="hidden flex-col items-center gap-2 border-r border-slate-800/80 bg-[#0b1019] py-3 lg:flex">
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

            <aside className="flex flex-col border-t border-slate-800/80 bg-[#0b1019] lg:border-l lg:border-t-0">
              <div className="border-b border-slate-800/80 p-3">
                <div className="mb-2 flex items-center justify-between">
                  <span className="text-[11px] font-bold uppercase tracking-wider text-slate-300">
                    Quick Market Feed
                  </span>
                  <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-300">
                    {tickerItems.length} Live
                  </span>
                </div>
                <input
                  type="text"
                  value={watchlistFilter}
                  onChange={(e) => setWatchlistFilter(e.target.value)}
                  placeholder="Filter symbol..."
                  className="w-full rounded-lg border border-slate-800 bg-[#06090f] px-2.5 py-1.5 text-xs text-white placeholder-slate-500 outline-none focus:border-[#2962FF]"
                />
              </div>

              <div className="max-h-[430px] flex-1 space-y-1 overflow-y-auto p-2">
                {filteredWatchlist.map((row) => {
                  const isSelected = row.chartSymbol === selectedSymbol;
                  return (
                    <button
                      key={row.id}
                      type="button"
                      onClick={() => onSelectSymbol(row.chartSymbol)}
                      className={`relative flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-left transition ${
                        isSelected
                          ? "text-white"
                          : "text-slate-300 hover:bg-slate-800/60"
                      }`}
                    >
                      {isSelected && (
                        <motion.span
                          layoutId="home-tv-watchlist-active"
                          transition={{
                            type: "spring",
                            stiffness: 380,
                            damping: 30,
                          }}
                          className="absolute inset-0 rounded-lg border border-[#2962FF]/60 bg-[#2962FF]/15"
                        />
                      )}
                      <div className="relative z-10 min-w-0 pr-2">
                        <div className="flex items-center gap-1.5">
                          <span className="text-xs font-bold">
                            {row.symbol}
                          </span>
                          <span className="rounded bg-slate-800 px-1 py-0.5 text-[9px] text-slate-400">
                            {row.market}
                          </span>
                        </div>
                        <p className="truncate text-[10px] text-slate-400">
                          {row.name}
                        </p>
                      </div>
                      <div className="relative z-10 text-right tabular-nums">
                        <p className="text-xs font-semibold text-white">
                          {row.priceText}
                        </p>
                        <p
                          className={`text-[10px] font-bold ${
                            row.pct >= 0 ? "text-emerald-400" : "text-rose-400"
                          }`}
                        >
                          {row.pct >= 0 ? "+" : ""}
                          {row.pct.toFixed(2)}%
                        </p>
                      </div>
                    </button>
                  );
                })}
              </div>
            </aside>
          </div>
        </RgbCard>
      </motion.div>
    </section>
  );
}
