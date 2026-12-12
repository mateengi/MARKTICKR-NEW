"use client";

import type { IndiaIndex, IndiaStock } from "@/app/api/india/route";
import AnimatedNumber from "@/components/AnimatedNumber";
import FinancialStatementEngineSection from "@/components/FinancialStatementEngineSection";
import GeminiSparkle from "@/components/GeminiSparkle";
import RgbButton from "@/components/RgbButton";
import RgbCard from "@/components/RgbCard";
import StockChart from "@/components/StockChart";
import TopMoversStrip, {
  type TopMoverItem,
} from "@/components/TopMoversStrip";
import { useEffect, useMemo, useState } from "react";

type IndiaNseSectionProps = {
  indices: IndiaIndex[];
  stocks: IndiaStock[];
  loading: boolean;
  error: string;
  updatedAt?: string;
  onRefresh: () => void;
  displayCurrency: string;
  displayRate: number;
  displaySymbol: string;
  inrPerUsd: number;
  selectedChartSymbol: string;
  onSelectChartSymbol: (symbol: string) => void;
  isInWatchlist: (symbol: string) => boolean;
  onToggleWatchlist: (symbol: string) => void;
  onAskAi: (prompt: string, yahooSymbol?: string) => void;
  onOpenFinancialIntel?: (symbol: string) => void;
  theme?: "oled" | "navy";
};

type LensPreset =
  | "all"
  | "growth_discount"
  | "momentum_breakout"
  | "income_safety"
  | "top_gainers"
  | "top_losers";

const LENS_PRESETS: Array<{ id: LensPreset; label: string; hint: string }> = [
  { id: "all", label: "All Leaders", hint: "NSE & BSE Flagships" },
  {
    id: "growth_discount",
    label: "Growth at a Discount",
    hint: "P/E < 22 & ROE ≥ 14%",
  },
  {
    id: "momentum_breakout",
    label: "Momentum + Breakout",
    hint: "Above 50 & 200 DMA",
  },
  {
    id: "income_safety",
    label: "Income + Safety",
    hint: "Div ≥ 1.4% & Low D/E",
  },
  { id: "top_gainers", label: "Top Gainers", hint: "Strongest % Today" },
  { id: "top_losers", label: "Top Losers", hint: "Biggest Dip Today" },
];

function formatCrores(cr: number | null): string {
  if (cr === null) return "—";
  return `₹${cr.toLocaleString("en-IN")} Cr`;
}

function formatConvertedInrPrice(
  inrValue: number,
  displayCurrency: string,
  displayRate: number,
  displaySymbol: string,
  inrPerUsd: number
): string {
  const rate =
    displayCurrency === "INR" ? 1 : displayRate / Math.max(1, inrPerUsd);
  const converted = inrValue * rate;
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

export default function IndiaNseSection({
  indices,
  stocks,
  loading,
  error,
  updatedAt,
  onRefresh,
  displayCurrency,
  displayRate,
  displaySymbol,
  inrPerUsd,
  selectedChartSymbol,
  onSelectChartSymbol,
  isInWatchlist,
  onToggleWatchlist,
  onAskAi,
  onOpenFinancialIntel,
  theme = "oled",
}: IndiaNseSectionProps) {
  const [selectedPreset, setSelectedPreset] = useState<LensPreset>("all");
  const [selectedExchange, setSelectedExchange] = useState<"ALL" | "NSE" | "BSE">("ALL");
  const [selectedSector, setSelectedSector] = useState("ALL");
  const [lensQuery, setLensQuery] = useState("");
  const [remoteSearchState, setRemoteSearchState] = useState<{
    query: string;
    results: IndiaStock[];
  }>({ query: "", results: [] });
  const [remoteSearchLoading, setRemoteSearchLoading] = useState(false);
  const [pinnedRemoteStocks, setPinnedRemoteStocks] = useState<IndiaStock[]>(
    []
  );
  const [viewMode, setViewMode] = useState<"cards" | "table">("cards");
  const [showAllIndia, setShowAllIndia] = useState(false);
  const [indiaCurrencyMode, setIndiaCurrencyMode] = useState<"inr" | "global">(
    "inr"
  );

  const effectiveCurrency =
    indiaCurrencyMode === "inr" ? "INR" : displayCurrency;
  const effectiveRate = indiaCurrencyMode === "inr" ? 1 : displayRate;
  const effectiveSymbol = indiaCurrencyMode === "inr" ? "₹" : displaySymbol;

  const trimmedQuery = lensQuery.trim();
  const lowerQuery = trimmedQuery.toLowerCase();
  const isLensKeyword =
    lowerQuery.includes("high roe") ||
    lowerQuery.includes("low pe") ||
    lowerQuery.includes("breakout") ||
    lowerQuery.includes("dma") ||
    lowerQuery.includes("low debt") ||
    lowerQuery.includes("dividend") ||
    lowerQuery.includes("income");
  const canRemoteSearch = trimmedQuery.length >= 2 && !isLensKeyword;

  // Live debounced search across all 2,826 NSE equities (Angel One Scrip Master)
  useEffect(() => {
    if (!canRemoteSearch) return;

    const controller = new AbortController();
    let cancelled = false;

    const timer = window.setTimeout(async () => {
      setRemoteSearchLoading(true);
      try {
        const res = await fetch(
          `/api/india?q=${encodeURIComponent(trimmedQuery)}`,
          { signal: controller.signal }
        );
        if (!res.ok) return;
        const data = await res.json();
        if (!cancelled && Array.isArray(data?.results)) {
          setRemoteSearchState({
            query: trimmedQuery,
            results: data.results as IndiaStock[],
          });
        }
      } catch {
        // Ignore aborts or transient search failures
      } finally {
        if (!cancelled) {
          setRemoteSearchLoading(false);
        }
      }
    }, 280);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [canRemoteSearch, trimmedQuery]);

  const remoteSearchResults = useMemo(
    () =>
      canRemoteSearch && remoteSearchState.query === trimmedQuery
        ? remoteSearchState.results
        : [],
    [canRemoteSearch, remoteSearchState, trimmedQuery]
  );

  const combinedStocks = useMemo(() => {
    const byChart = new Map<string, IndiaStock>();
    for (const s of stocks) {
      byChart.set(s.chartSymbol, s);
    }
    if (trimmedQuery) {
      for (const r of remoteSearchResults) {
        if (!byChart.has(r.chartSymbol)) {
          byChart.set(r.chartSymbol, r);
        }
      }
    }
    return Array.from(byChart.values());
  }, [stocks, remoteSearchResults, trimmedQuery]);

  const sectors = useMemo(() => {
    const set = new Set<string>();
    for (const s of stocks) {
      if (s.sector) set.add(s.sector);
    }
    return ["ALL", ...Array.from(set).sort()];
  }, [stocks]);

  const advances = stocks.filter((s) => s.percentChange >= 0).length;
  const declines = stocks.length - advances;

  const screenedStocks = useMemo(() => {
    const q = lensQuery.trim().toLowerCase();

    let list = combinedStocks.filter((stock) => {
      const stockExchange =
        stock.exchange || (stock.chartSymbol.startsWith("BSE:") ? "BSE" : "NSE");
      if (selectedExchange !== "ALL" && stockExchange !== selectedExchange) {
        return false;
      }
      if (selectedSector !== "ALL" && stock.sector !== selectedSector) {
        return false;
      }

      if (selectedPreset === "growth_discount") {
        const peOk = stock.pe !== null && stock.pe > 0 && stock.pe <= 24;
        const roeOk = stock.roePct === null || stock.roePct >= 14;
        if (!peOk || !roeOk) return false;
      } else if (selectedPreset === "momentum_breakout") {
        if (!stock.above50Dma || !stock.above200Dma) return false;
      } else if (selectedPreset === "income_safety") {
        const divOk = stock.divYieldPct !== null && stock.divYieldPct >= 1.4;
        const deOk = stock.debtToEquity === null || stock.debtToEquity <= 75;
        if (!divOk || !deOk) return false;
      }

      if (!q) return true;

      // Support NSE Market Lens style smart English queries too
      if (q.includes("high roe") && (stock.roePct === null || stock.roePct < 15)) {
        return false;
      }
      if (q.includes("low pe") && (stock.pe === null || stock.pe > 22)) {
        return false;
      }
      if (
        (q.includes("breakout") || q.includes("dma")) &&
        (!stock.above50Dma || !stock.above200Dma)
      ) {
        return false;
      }
      if (
        q.includes("low debt") &&
        stock.debtToEquity !== null &&
        stock.debtToEquity > 50
      ) {
        return false;
      }
      if (
        (q.includes("dividend") || q.includes("income")) &&
        (stock.divYieldPct === null || stock.divYieldPct < 1.5)
      ) {
        return false;
      }

      if (
        q.includes("high roe") ||
        q.includes("low pe") ||
        q.includes("breakout") ||
        q.includes("dma") ||
        q.includes("low debt") ||
        q.includes("dividend") ||
        q.includes("income")
      ) {
        return true;
      }

      return (
        stock.symbol.toLowerCase().includes(q) ||
        stock.name.toLowerCase().includes(q) ||
        stock.sector.toLowerCase().includes(q)
      );
    });

    if (selectedPreset === "top_gainers") {
      list = [...list].sort((a, b) => b.percentChange - a.percentChange);
    } else if (selectedPreset === "top_losers") {
      list = [...list].sort((a, b) => a.percentChange - b.percentChange);
    } else if (selectedPreset === "momentum_breakout") {
      list = [...list].sort((a, b) => b.percentChange - a.percentChange);
    }

    return list;
  }, [combinedStocks, selectedPreset, selectedExchange, selectedSector, lensQuery]);

  const displayedStocks =
    showAllIndia ||
    viewMode === "table" ||
    lensQuery.trim() ||
    selectedPreset !== "all" ||
    selectedSector !== "ALL"
      ? screenedStocks
      : screenedStocks.slice(0, 4);

  const isIndexChart =
    selectedChartSymbol.includes("NIFTY") ||
    selectedChartSymbol.includes("CNX") ||
    selectedChartSymbol.includes("SENSEX") ||
    selectedChartSymbol.includes("BANKEX");

  const chartEffectiveRate = isIndexChart
    ? 1
    : effectiveCurrency === "INR"
      ? 1
      : effectiveRate / Math.max(1, inrPerUsd);

  const activeStockMeta =
    combinedStocks.find((s) => s.chartSymbol === selectedChartSymbol) ||
    pinnedRemoteStocks.find((s) => s.chartSymbol === selectedChartSymbol);
  const activeIndexMeta = indices.find(
    (i) => i.chartSymbol === selectedChartSymbol
  );
  const activeLabel =
    activeStockMeta?.name ||
    activeIndexMeta?.name ||
    selectedChartSymbol.split(":").pop() ||
    "RELIANCE";

  const chartSelectOptions = useMemo(() => {
    const seen = new Set<string>();
    const opts: Array<{ symbol: string; label: string }> = [];
    for (const i of indices) {
      if (!seen.has(i.chartSymbol)) {
        seen.add(i.chartSymbol);
        opts.push({
          symbol: i.chartSymbol,
          label: `${i.name} Index (${i.symbol})`,
        });
      }
    }
    for (const s of [...stocks, ...pinnedRemoteStocks, ...remoteSearchResults]) {
      if (!seen.has(s.chartSymbol)) {
        seen.add(s.chartSymbol);
        const exLabel = s.exchange || (s.chartSymbol.startsWith("BSE:") ? "BSE" : "NSE");
        opts.push({
          symbol: s.chartSymbol,
          label: `${s.name} (${exLabel}:${s.symbol})`,
        });
      }
    }
    if (opts.length === 0) {
      return [
        { symbol: "NSE:RELIANCE", label: "Reliance Industries (NSE:RELIANCE)" },
        { symbol: "NSE:TCS", label: "TCS (NSE:TCS)" },
        { symbol: "NSE:NIFTY", label: "NIFTY 50 Index" },
      ];
    }
    return opts;
  }, [indices, stocks, pinnedRemoteStocks, remoteSearchResults]);

  function handleSelectChart(chartSym: string) {
    const matchedRemote = remoteSearchResults.find(
      (s) => s.chartSymbol === chartSym
    );
    if (
      matchedRemote &&
      !stocks.some((s) => s.chartSymbol === chartSym) &&
      !pinnedRemoteStocks.some((s) => s.chartSymbol === chartSym)
    ) {
      setPinnedRemoteStocks((prev) => [...prev, matchedRemote]);
    }
    onSelectChartSymbol(chartSym);
    document
      .getElementById("india-nse-chart")
      ?.scrollIntoView({ behavior: "smooth" });
  }

  return (
    <section id="india-nse" className="mb-8 scroll-mt-28">
      {/* Header Banner */}
      <div className="mb-5 flex flex-wrap items-start justify-between gap-4">
        <div>
          <div className="mb-1.5 flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-500/40 bg-amber-500/10 px-2.5 py-0.5 text-[11px] font-bold uppercase tracking-widest text-amber-300">
              🇮🇳 INDIAN MARKET · NSE &amp; BSE
            </span>
            {stocks.length > 0 && (
              <span className="rounded-full border border-slate-700 bg-[var(--mtk-control)] px-2.5 py-0.5 text-[11px] font-medium text-slate-300">
                Breadth:{" "}
                <span className="font-bold text-emerald-400">
                  {advances} Adv
                </span>{" "}
                /{" "}
                <span className="font-bold text-rose-400">{declines} Dec</span>
              </span>
            )}
            {updatedAt && (
              <span className="text-[11px] text-slate-400">
                Updated{" "}
                {new Date(updatedAt).toLocaleTimeString([], {
                  hour: "2-digit",
                  minute: "2-digit",
                  second: "2-digit",
                })}
              </span>
            )}
          </div>

          <h2 className="text-2xl font-semibold text-white">
            Indian Stock Market
          </h2>
          <p className="mt-0.5 text-sm text-slate-400">
            Live NIFTY &amp; SENSEX indices, P/E, P/B, ROE, ROCE &amp; 50/200 DMA
            screener for NSE &amp; BSE equities.{" "}
            {effectiveCurrency === "INR" ? (
              <>
                Shown strictly in native{" "}
                <span className="font-semibold text-amber-300">INR (₹)</span>.
              </>
            ) : (
              <>
                Displayed in {effectiveCurrency} with native{" "}
                <span className="text-amber-300">INR (₹)</span> reference.
              </>
            )}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1 rounded-lg border border-amber-500/35 bg-[var(--mtk-inset)] p-1 text-xs font-semibold">
            <button
              type="button"
              onClick={() => setIndiaCurrencyMode("inr")}
              className={`rounded-md px-2.5 py-1 transition ${
                indiaCurrencyMode === "inr"
                  ? "bg-amber-400 text-slate-950"
                  : "text-slate-300 hover:text-white"
              }`}
            >
              ₹ INR Only
            </button>
            <button
              type="button"
              onClick={() => setIndiaCurrencyMode("global")}
              className={`rounded-md px-2.5 py-1 transition ${
                indiaCurrencyMode === "global"
                  ? "bg-cyan-400 text-slate-950"
                  : "text-slate-300 hover:text-white"
              }`}
            >
              {displayCurrency === "INR"
                ? "Global Currency"
                : `Convert (${displayCurrency})`}
            </button>
          </div>

          <button
            type="button"
            onClick={onRefresh}
            className="rounded-lg border border-emerald-500/40 bg-[var(--mtk-control)] px-4 py-2 text-xs font-semibold text-emerald-300 transition hover:bg-emerald-400 hover:text-slate-950"
          >
            Refresh Market
          </button>
        </div>
      </div>

      {/* Live NSE Indices Strip */}
      {indices.length > 0 && (
        <div className="mb-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
          {indices.map((idx) => {
            const isPositive = idx.percentChange >= 0;
            const isSelected = selectedChartSymbol === idx.chartSymbol;
            return (
              <button
                key={idx.symbol}
                type="button"
                onClick={() => handleSelectChart(idx.chartSymbol)}
                className={`rounded-xl border p-3.5 text-left transition ${
                  isSelected
                    ? "border-amber-400 bg-[var(--mtk-active)] shadow-[0_0_16px_rgba(245,158,11,0.22)]"
                    : "border-slate-800 bg-[var(--mtk-panel)] hover:border-amber-500/50"
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-bold tracking-wider text-amber-300">
                    {idx.name}
                  </span>
                  <span
                    className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${
                      isPositive
                        ? "bg-emerald-500/15 text-emerald-400"
                        : "bg-rose-500/15 text-rose-400"
                    }`}
                  >
                    {isPositive ? "+" : ""}
                    {idx.percentChange.toFixed(2)}%
                  </span>
                </div>
                <p className="mt-1.5 text-lg font-extrabold text-white">
                  <AnimatedNumber value={idx.price} decimals={2} />
                </p>
                <p
                  className={`text-xs ${
                    isPositive ? "text-emerald-400" : "text-rose-400"
                  }`}
                >
                  {isPositive ? "+" : ""}
                  {idx.change.toFixed(2)} pts
                </p>
              </button>
            );
          })}
        </div>
      )}

      {/* Market Lens Screener Controls */}
      <div className="mb-5 space-y-3 rounded-xl border border-slate-800 bg-[var(--mtk-well)] p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex-1 min-w-[240px]">
            <label htmlFor="nse-lens-search" className="sr-only">
              Search NSE stocks or enter Market Lens query
            </label>
            <input
              id="nse-lens-search"
              type="search"
              value={lensQuery}
              onChange={(e) => setLensQuery(e.target.value)}
              placeholder='Search NSE & BSE stocks (e.g. HAL, BHEL, DMART) or try "high roe", "low pe", "breakout"...'
              className="w-full rounded-lg border border-slate-700 bg-[var(--mtk-inset)] px-3.5 py-2 text-sm text-white placeholder-slate-400 outline-none focus:border-amber-400"
            />
            {lensQuery.trim().length >= 2 && (
              <p className="mt-1 text-[11px] text-slate-400">
                {remoteSearchLoading
                  ? "Searching NSE & BSE equities via Angel One SmartAPI..."
                  : remoteSearchResults.length > 0
                    ? `Showing Indian Market + ${remoteSearchResults.filter((r) => !stocks.some((s) => s.chartSymbol === r.chartSymbol)).length} additional NSE & BSE matches`
                    : "Searching NSE & BSE leaders"}
              </p>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-1 rounded-lg border border-slate-800 bg-[var(--mtk-inset)] p-1">
              {(["ALL", "NSE", "BSE"] as const).map((ex) => (
                <button
                  key={ex}
                  type="button"
                  onClick={() => {
                    setSelectedExchange(ex);
                    setShowAllIndia(false);
                  }}
                  className={`rounded-md px-2.5 py-1.5 text-xs font-semibold transition ${
                    selectedExchange === ex
                      ? ex === "BSE"
                        ? "bg-cyan-400 text-slate-950"
                        : "bg-amber-400 text-slate-950"
                      : "text-slate-300 hover:text-white"
                  }`}
                >
                  {ex === "ALL" ? "All (NSE+BSE)" : ex}
                </button>
              ))}
            </div>

            <div className="flex items-center gap-1.5 rounded-lg border border-slate-800 bg-[var(--mtk-inset)] p-1">
            <button
              type="button"
              onClick={() => setViewMode("cards")}
              className={`rounded-md px-3 py-1.5 text-xs font-semibold transition ${
                viewMode === "cards"
                  ? "bg-amber-400 text-slate-950"
                  : "text-slate-300 hover:text-white"
              }`}
            >
              Lens Cards
            </button>
            <button
              type="button"
              onClick={() => setViewMode("table")}
              className={`rounded-md px-3 py-1.5 text-xs font-semibold transition ${
                viewMode === "table"
                  ? "bg-amber-400 text-slate-950"
                  : "text-slate-300 hover:text-white"
              }`}
            >
              Screener Table
            </button>
          </div>
          </div>
        </div>

        {/* Ready-Made Market Screens */}
        <div className="flex flex-wrap gap-2">
          {LENS_PRESETS.map((preset) => (
            <button
              key={preset.id}
              type="button"
              onClick={() => setSelectedPreset(preset.id)}
              title={preset.hint}
              className={`rounded-full px-3 py-1 text-xs font-semibold transition ${
                selectedPreset === preset.id
                  ? "bg-gradient-to-r from-amber-400 to-emerald-400 text-slate-950"
                  : "border border-slate-700 bg-[var(--mtk-control)] text-slate-300 hover:border-amber-400/60"
              }`}
            >
              {preset.label}
              <span className="ml-1.5 text-[10px] opacity-75">
                ({preset.hint})
              </span>
            </button>
          ))}
        </div>

        {/* Sector Chips */}
        <div className="flex flex-wrap items-center gap-1.5 pt-1">
          <span className="mr-1 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
            Sector:
          </span>
          {sectors.map((sec) => (
            <button
              key={sec}
              type="button"
              onClick={() => setSelectedSector(sec)}
              className={`rounded-md px-2.5 py-1 text-[11px] font-medium transition ${
                selectedSector === sec
                  ? "bg-emerald-500/20 text-emerald-300 ring-1 ring-emerald-400/50"
                  : "bg-[var(--mtk-control)] text-slate-400 hover:text-slate-200"
              }`}
            >
              {sec === "ALL" ? "All Sectors" : sec}
            </button>
          ))}
        </div>
      </div>

      {/* Loading / Error / Empty */}
      {loading && stocks.length === 0 && (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {Array.from({ length: 4 }).map((_, idx) => (
            <div
              key={idx}
              className="h-44 animate-pulse rounded-xl border border-slate-800 bg-[var(--mtk-card)] p-5"
            />
          ))}
        </div>
      )}

      {error && stocks.length === 0 && (
        <p className="text-sm text-rose-400">{error}</p>
      )}

      {!loading && !error && screenedStocks.length === 0 && (
        <div className="rounded-xl border border-slate-800 bg-[var(--mtk-panel)] p-6 text-center text-sm text-slate-400">
          No NSE stocks matched this Market Lens screen.{" "}
          <button
            type="button"
            onClick={() => {
              setSelectedPreset("all");
              setSelectedSector("ALL");
              setLensQuery("");
            }}
            className="font-semibold text-amber-300 underline"
          >
            Reset Filters
          </button>
        </div>
      )}

      {/* Screened NSE Equities: Card View or Table View */}
      {displayedStocks.length > 0 && viewMode === "cards" && (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {displayedStocks.map((stock) => {
            const isPositive = stock.percentChange >= 0;
            const added = isInWatchlist(stock.symbol);
            const selected = selectedChartSymbol === stock.chartSymbol;

            return (
              <RgbCard
                key={stock.chartSymbol}
                variant={stock.exchange === "BSE" ? "gemini" : "india"}
                className={`flex h-full flex-col justify-between bg-[var(--mtk-card)] p-4 ${
                  selected ? "ring-1 ring-amber-400/70" : ""
                }`}
              >
                <button
                  type="button"
                  onClick={() => handleSelectChart(stock.chartSymbol)}
                  className="text-left"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p
                        className={`text-[10px] font-bold uppercase tracking-wider ${
                          stock.exchange === "BSE"
                            ? "text-cyan-300"
                            : "text-amber-300"
                        }`}
                      >
                        {stock.exchange || "NSE"} · {stock.sector}
                      </p>
                      <h3 className="mt-0.5 truncate text-base font-bold text-white">
                        {stock.symbol}
                      </h3>
                      <p className="truncate text-xs text-slate-400">
                        {stock.name}
                      </p>
                    </div>
                    <span
                      className={`shrink-0 rounded px-2 py-0.5 text-xs font-bold ${
                        isPositive
                          ? "bg-emerald-500/15 text-emerald-400"
                          : "bg-rose-500/15 text-rose-400"
                      }`}
                    >
                      {isPositive ? "+" : ""}
                      {stock.percentChange.toFixed(2)}%
                    </span>
                  </div>

                  <div className="mt-3 flex items-baseline justify-between gap-2">
                    <p className="text-xl font-extrabold text-white">
                      <AnimatedNumber
                        value={stock.price}
                        prefix="₹"
                        decimals={2}
                      />
                    </p>
                    <span
                      className={`text-xs font-semibold ${
                        isPositive ? "text-emerald-400" : "text-rose-400"
                      }`}
                    >
                      {isPositive ? "+" : ""}
                      ₹{stock.change.toFixed(2)}
                    </span>
                  </div>
                  {effectiveCurrency !== "INR" && (
                    <p className="text-[11px] text-slate-400">
                      ≈{" "}
                      {formatConvertedInrPrice(
                        stock.price,
                        effectiveCurrency,
                        effectiveRate,
                        effectiveSymbol,
                        inrPerUsd
                      )}{" "}
                      {effectiveCurrency}
                    </p>
                  )}
                  {stock.dayLow !== null && stock.dayHigh !== null && (
                    <p className="mt-0.5 text-[10px] text-slate-500">
                      Day L: ₹{stock.dayLow.toFixed(2)} · H: ₹
                      {stock.dayHigh.toFixed(2)}
                    </p>
                  )}

                  {/* Market Lens Fundamental Snapshot */}
                  <div className="mt-3 grid grid-cols-4 gap-1.5 rounded-lg border border-blue-400/15 bg-[var(--mtk-inset)] p-2 text-[11px]">
                    <div>
                      <span className="block text-[9px] text-slate-500">
                        P/E
                      </span>
                      <span className="font-semibold text-slate-200">
                        {stock.pe !== null ? `${stock.pe}x` : "—"}
                      </span>
                    </div>
                    <div>
                      <span className="block text-[9px] text-slate-500">
                        ROE
                      </span>
                      <span className="font-semibold text-emerald-300">
                        {stock.roePct !== null ? `${stock.roePct}%` : "—"}
                      </span>
                    </div>
                    <div>
                      <span className="block text-[9px] text-slate-500">
                        ROCE
                      </span>
                      <span className="font-semibold text-cyan-300">
                        {stock.rocePct !== null && stock.rocePct !== undefined
                          ? `${stock.rocePct}%`
                          : "—"}
                      </span>
                    </div>
                    <div>
                      <span className="block text-[9px] text-slate-500">
                        Trend
                      </span>
                      {stock.fiftyDayAvg === null &&
                      stock.twoHundredDayAvg === null ? (
                        <span className="font-semibold text-slate-400">—</span>
                      ) : (
                        <span
                          className={`font-semibold ${
                            stock.above50Dma && stock.above200Dma
                              ? "text-emerald-300"
                              : !stock.above50Dma && !stock.above200Dma
                                ? "text-rose-300"
                                : "text-amber-300"
                          }`}
                        >
                          {stock.above50Dma && stock.above200Dma
                            ? "↑ 50/200"
                            : !stock.above50Dma && !stock.above200Dma
                              ? "↓ DMA"
                              : "~ Mixed"}
                        </span>
                      )}
                    </div>
                  </div>
                </button>

                <div className="mt-3 flex items-center justify-between gap-2 border-t border-slate-800/80 pt-2.5">
                  <button
                    type="button"
                    onClick={() =>
                      onAskAi(
                        `Analyze Indian NSE stock ${stock.name} (${stock.yahooSymbol}) with Bullish/Bearish verdict, day prediction, fundamentals, and risks.`,
                        stock.yahooSymbol
                      )
                    }
                    className="inline-flex items-center gap-1 rounded-md border border-blue-500/40 bg-[var(--mtk-panel)] px-2.5 py-1 text-[11px] font-semibold text-sky-300 transition hover:border-blue-400"
                  >
                    <GeminiSparkle className="h-3 w-3" />
                    <span>Ask AI</span>
                  </button>

                  <RgbButton
                    aria-label={
                      added
                        ? `Remove ${stock.symbol} from Watchlist`
                        : `Add ${stock.symbol} to Watchlist`
                    }
                    className={`h-8 w-8 text-xs font-bold ${
                      added
                        ? "border-emerald-400 text-emerald-400"
                        : "border-slate-700 text-slate-300 hover:border-emerald-400"
                    }`}
                    onClick={() => onToggleWatchlist(stock.symbol)}
                  >
                    {added ? "✓" : "+"}
                  </RgbButton>
                </div>
              </RgbCard>
            );
          })}
        </div>
      )}

      {displayedStocks.length > 0 && viewMode === "table" && (
        <div className="overflow-x-auto rounded-xl border border-slate-800 bg-[var(--mtk-well)]">
          <table className="w-full min-w-[820px] text-left text-xs">
            <thead className="border-b border-slate-800 bg-[var(--mtk-control)] text-[11px] uppercase tracking-wider text-slate-400">
              <tr>
                <th className="px-3.5 py-3">NSE Stock</th>
                <th className="px-3 py-3">Sector</th>
                <th className="px-3 py-3 text-right">Live Price (₹)</th>
                <th className="px-3 py-3 text-right">Day %</th>
                <th className="px-3 py-3 text-right">M.Cap (₹ Cr)</th>
                <th className="px-3 py-3 text-right">P/E</th>
                <th className="px-3 py-3 text-right">P/B</th>
                <th className="px-3 py-3 text-right">ROE</th>
                <th className="px-3 py-3 text-right">ROCE</th>
                <th className="px-3 py-3 text-right">D/E</th>
                <th className="px-3 py-3 text-center">50 / 200 DMA</th>
                <th className="px-3 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/80">
              {displayedStocks.map((s) => {
                const pos = s.percentChange >= 0;
                const added = isInWatchlist(s.symbol);
                return (
                  <tr
                    key={s.chartSymbol}
                    className="transition hover:bg-[var(--mtk-active)]"
                  >
                    <td className="px-3.5 py-2.5">
                      <button
                        type="button"
                        onClick={() => handleSelectChart(s.chartSymbol)}
                        className="text-left font-bold text-white hover:text-amber-300"
                      >
                        {s.symbol}
                        <span
                          className={`ml-1.5 rounded px-1 py-0.5 text-[9px] font-bold ${
                            s.exchange === "BSE"
                              ? "bg-cyan-500/20 text-cyan-300"
                              : "bg-amber-500/20 text-amber-300"
                          }`}
                        >
                          {s.exchange || "NSE"}
                        </span>
                        <span className="block text-[11px] font-normal text-slate-400">
                          {s.name}
                        </span>
                      </button>
                    </td>
                    <td className="px-3 py-2.5 text-slate-300">{s.sector}</td>
                    <td className="px-3 py-2.5 text-right font-semibold text-white">
                      ₹
                      {s.price.toLocaleString("en-IN", {
                        minimumFractionDigits: 2,
                        maximumFractionDigits: 2,
                      })}
                      {effectiveCurrency !== "INR" && (
                        <span className="block text-[10px] font-normal text-slate-400">
                          ≈{" "}
                          {formatConvertedInrPrice(
                            s.price,
                            effectiveCurrency,
                            effectiveRate,
                            effectiveSymbol,
                            inrPerUsd
                          )}
                        </span>
                      )}
                    </td>
                    <td
                      className={`px-3 py-2.5 text-right font-bold ${
                        pos ? "text-emerald-400" : "text-rose-400"
                      }`}
                    >
                      {pos ? "+" : ""}
                      {s.percentChange.toFixed(2)}%
                    </td>
                    <td className="px-3 py-2.5 text-right text-slate-300">
                      {formatCrores(s.marketCapCr)}
                    </td>
                    <td className="px-3 py-2.5 text-right text-slate-200">
                      {s.pe !== null ? `${s.pe}x` : "—"}
                    </td>
                    <td className="px-3 py-2.5 text-right text-slate-300">
                      {s.pb !== null ? `${s.pb}x` : "—"}
                    </td>
                    <td className="px-3 py-2.5 text-right font-semibold text-emerald-300">
                      {s.roePct !== null ? `${s.roePct}%` : "—"}
                    </td>
                    <td className="px-3 py-2.5 text-right font-semibold text-cyan-300">
                      {s.rocePct !== null && s.rocePct !== undefined
                        ? `${s.rocePct}%`
                        : "—"}
                    </td>
                    <td className="px-3 py-2.5 text-right text-slate-300">
                      {s.debtToEquity !== null ? s.debtToEquity : "—"}
                    </td>
                    <td className="px-3 py-2.5 text-center">
                      {s.fiftyDayAvg === null && s.twoHundredDayAvg === null ? (
                        <span className="rounded bg-slate-800/70 px-2 py-0.5 text-[10px] font-bold text-slate-400">
                          —
                        </span>
                      ) : (
                        <span
                          className={`rounded px-2 py-0.5 text-[10px] font-bold ${
                            s.above50Dma && s.above200Dma
                              ? "bg-emerald-500/15 text-emerald-300"
                              : !s.above50Dma && !s.above200Dma
                                ? "bg-rose-500/15 text-rose-300"
                                : "bg-amber-500/15 text-amber-300"
                          }`}
                        >
                          {s.above50Dma && s.above200Dma
                            ? "Above Both"
                            : !s.above50Dma && !s.above200Dma
                              ? "Below Both"
                              : s.above200Dma
                                ? "Above 200"
                                : "Above 50"}
                        </span>
                      )}
                    </td>
                    <td className="px-3 py-2.5 text-right">
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() =>
                            onAskAi(
                              `Analyze Indian NSE stock ${s.name} (${s.yahooSymbol}) with Bullish/Bearish verdict, day prediction, fundamentals, and risks.`,
                              s.yahooSymbol
                            )
                          }
                          className="rounded border border-blue-500/40 bg-[var(--mtk-panel)] px-2 py-1 text-[10px] font-semibold text-sky-300 hover:border-blue-400"
                        >
                          AI
                        </button>
                        <button
                          type="button"
                          onClick={() => onToggleWatchlist(s.symbol)}
                          className={`rounded border px-2 py-1 text-[10px] font-bold ${
                            added
                              ? "border-emerald-400 text-emerald-300"
                              : "border-slate-700 text-slate-300 hover:border-emerald-400"
                          }`}
                        >
                          {added ? "✓" : "+"}
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {viewMode === "cards" &&
        screenedStocks.length > 4 &&
        !lensQuery.trim() &&
        selectedPreset === "all" &&
        selectedSector === "ALL" && (
          <div className="mt-5 text-center">
            <button
              type="button"
              onClick={() => setShowAllIndia(!showAllIndia)}
              className="rounded-lg border border-amber-500/60 px-6 py-2.5 text-sm font-semibold text-amber-300 transition hover:bg-amber-400 hover:text-slate-950"
            >
              {showAllIndia
                ? "Show Less ↑"
                : `View All ${screenedStocks.length} ${
                    selectedExchange === "ALL"
                      ? "Indian"
                      : selectedExchange
                  } Stocks ↓`}
            </button>
          </div>
        )}

      {/* Dedicated Indian Market Chart */}
      <div id="india-nse-chart" className="mt-8">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="mb-1 text-xl font-semibold text-white">
              {activeLabel} ({selectedChartSymbol}) Chart
            </h3>
            <p className="text-sm text-slate-400">
              Click any NIFTY, SENSEX, NSE, or BSE equity above, or switch tickers below.
            </p>
          </div>

          <button
            type="button"
            onClick={() =>
              onAskAi(
                `Analyze Indian stock ${activeLabel} (${selectedChartSymbol}) with Bullish/Bearish verdict, day prediction, fundamentals, and risks.`,
                activeStockMeta?.yahooSymbol || activeIndexMeta?.symbol
              )
            }
            className="flex items-center gap-2 rounded-lg border border-blue-500/50 bg-[var(--mtk-card)] px-4 py-2 text-sm font-semibold text-sky-200 transition hover:border-blue-400 hover:shadow-[0_0_16px_rgba(66,133,244,0.3)]"
          >
            <GeminiSparkle className="h-3.5 w-3.5" />
            <span>Ask AI about {selectedChartSymbol.split(":").pop()}</span>
          </button>
        </div>

        <div className="mb-4">
          <label
            htmlFor="india-nse-chart-select"
            className="mb-2 block text-sm text-slate-400"
          >
            Select an NSE or BSE stock / index
          </label>
          <div className="flex flex-wrap items-center gap-2">
            <select
              id="india-nse-chart-select"
              value={selectedChartSymbol}
              onChange={(e) => onSelectChartSymbol(e.target.value)}
              className="w-44 truncate rounded-lg border border-slate-700 bg-[var(--mtk-card)] px-3 py-2 text-xs font-semibold text-white outline-none focus:border-amber-400 sm:w-52"
            >
              {chartSelectOptions.map((opt) => (
                <option key={opt.symbol} value={opt.symbol}>
                  {opt.label}
                </option>
              ))}
            </select>
            {onOpenFinancialIntel && (
              <button
                type="button"
                onClick={() => {
                  const defaultSuffix = selectedChartSymbol.startsWith("BSE:")
                    ? "BO"
                    : "NS";
                  const rawSym = !isIndexChart
                    ? activeStockMeta?.yahooSymbol ||
                      `${(selectedChartSymbol.split(":").pop() || "RELIANCE").replace(/\.(NS|BO)$/i, "")}.${defaultSuffix}`
                    : "RELIANCE.NS";
                  onOpenFinancialIntel(rawSym);
                }}
                className="rounded-lg border border-amber-500/45 bg-amber-500/10 px-3 py-2 text-xs font-semibold text-amber-200 transition hover:border-amber-400 hover:bg-amber-400/20"
              >
                Financial Intel
              </button>
            )}
          </div>
        </div>

        <StockChart
          key={selectedChartSymbol}
          symbol={selectedChartSymbol}
          defaultMode="converted"
          hideTradingView
          convertible={!isIndexChart}
          displayCurrency={isIndexChart ? "PTS" : effectiveCurrency}
          currencyRate={chartEffectiveRate}
          currencySymbol={isIndexChart ? "" : effectiveSymbol}
          theme={theme}
        />
      </div>

      {stocks.length > 0 && (
        <TopMoversStrip
          marketLabel={
            selectedExchange === "ALL"
              ? "Indian Market (NSE & BSE)"
              : `${selectedExchange} India`
          }
          items={(() => {
            const seen = new Set<string>();
            const list: TopMoverItem[] = [];
            for (const s of stocks) {
              const ex = s.exchange || (s.chartSymbol.startsWith("BSE:") ? "BSE" : "NSE");
              if (selectedExchange !== "ALL" && ex !== selectedExchange) continue;
              if (seen.has(s.symbol)) continue;
              seen.add(s.symbol);
              list.push({
                symbol: s.symbol,
                name: `${s.name} · ${ex}`,
                priceText: `₹${s.price.toLocaleString("en-IN", {
                  minimumFractionDigits: 2,
                  maximumFractionDigits: 2,
                })}`,
                percentChange: Number(s.percentChange),
                chartSymbol: s.chartSymbol,
              });
            }
            return list;
          })()}
          selectedChartSymbol={selectedChartSymbol}
          onSelectChartSymbol={(chartSym) => handleSelectChart(chartSym)}
        />
      )}

      <FinancialStatementEngineSection
        scope="india"
        title="Indian Equities (NSE & BSE) Statement & Red-Flag Analyzer"
        defaultTickers={["RELIANCE.NS", "TCS.NS", "INFY.NS", "ITC.NS"]}
        syncedSymbol={
          !isIndexChart
            ? activeStockMeta?.yahooSymbol ||
              `${(selectedChartSymbol.split(":").pop() || "RELIANCE").replace(/\.(NS|BO)$/i, "")}.${
                selectedChartSymbol.startsWith("BSE:") ? "BO" : "NS"
              }`
            : undefined
        }
        onAskAi={onAskAi}
      />
    </section>
  );
}
