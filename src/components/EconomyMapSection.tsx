"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { motion, useMotionValue, useSpring } from "framer-motion";
import RgbCard from "@/components/RgbCard";
import { WORLD_MAP_PATHS, type WorldCountryPath } from "@/data/worldMapPaths";
import type { CountryMacroMetric } from "@/app/api/economy/route";

type EconomyMetricMode = "inflation" | "gdp" | "growth";

type EconomyApiPayload = {
  countries: Record<string, CountryMacroMetric>;
  worldSummary: {
    worldGdpUsd: number | null;
    worldGdpYear: string | null;
    worldInflationPct: number | null;
    worldInflationYear: string | null;
    worldGdpGrowthPct: number | null;
  };
  updatedAt: string;
  source: string;
};

type LegendBucket = {
  label: string;
  color: string;
};

const INFLATION_LEGEND: LegendBucket[] = [
  { label: "< 0%", color: "#38bdf8" },
  { label: "0%", color: "#0d9488" },
  { label: "3%", color: "#f59e0b" },
  { label: "7%", color: "#f97316" },
  { label: "12%", color: "#ef4444" },
  { label: "25%+", color: "#be123c" },
];

const GDP_LEGEND: LegendBucket[] = [
  { label: "< $50B", color: "#1e293b" },
  { label: "$50B", color: "#1d4ed8" },
  { label: "$250B", color: "#0284c7" },
  { label: "$1T", color: "#0891b2" },
  { label: "$4T", color: "#10b981" },
  { label: "$15T+", color: "#34d399" },
];

const GROWTH_LEGEND: LegendBucket[] = [
  { label: "< 0%", color: "#e11d48" },
  { label: "0%", color: "#94a3b8" },
  { label: "1.5%", color: "#0284c7" },
  { label: "3%", color: "#06b6d4" },
  { label: "5%", color: "#10b981" },
  { label: "7%+", color: "#34d399" },
];

const FEATURED_ISOS = [
  "USA",
  "IND",
  "CHN",
  "DEU",
  "JPN",
  "GBR",
  "FRA",
  "BRA",
  "ARE",
  "SAU",
  "TUR",
  "ARG",
];

function getCountryFill(
  metric: CountryMacroMetric | undefined,
  mode: EconomyMetricMode,
): string {
  if (!metric) return "#111827";

  if (mode === "inflation") {
    const val = metric.inflationPct;
    if (val === null || !Number.isFinite(val)) return "#131b2c";
    if (val < 0) return INFLATION_LEGEND[0].color;
    if (val < 3) return INFLATION_LEGEND[1].color;
    if (val < 7) return INFLATION_LEGEND[2].color;
    if (val < 12) return INFLATION_LEGEND[3].color;
    if (val < 25) return INFLATION_LEGEND[4].color;
    return INFLATION_LEGEND[5].color;
  }

  if (mode === "gdp") {
    const val = metric.gdpUsd;
    if (val === null || !Number.isFinite(val)) return "#131b2c";
    const billions = val / 1e9;
    if (billions < 50) return GDP_LEGEND[0].color;
    if (billions < 250) return GDP_LEGEND[1].color;
    if (billions < 1000) return GDP_LEGEND[2].color;
    if (billions < 4000) return GDP_LEGEND[3].color;
    if (billions < 15000) return GDP_LEGEND[4].color;
    return GDP_LEGEND[5].color;
  }

  const val = metric.gdpGrowthPct;
  if (val === null || !Number.isFinite(val)) return "#131b2c";
  if (val < 0) return GROWTH_LEGEND[0].color;
  if (val < 1.5) return GROWTH_LEGEND[1].color;
  if (val < 3) return GROWTH_LEGEND[2].color;
  if (val < 5) return GROWTH_LEGEND[3].color;
  if (val < 7) return GROWTH_LEGEND[4].color;
  return GROWTH_LEGEND[5].color;
}

function formatCompactMoney(
  usdValue: number | null,
  rate = 1,
  symbol = "$",
): string {
  if (usdValue === null || !Number.isFinite(usdValue)) return "N/A";
  const converted = usdValue * rate;
  if (converted >= 1e12) return `${symbol}${(converted / 1e12).toFixed(2)}T`;
  if (converted >= 1e9) return `${symbol}${(converted / 1e9).toFixed(1)}B`;
  if (converted >= 1e6) return `${symbol}${(converted / 1e6).toFixed(0)}M`;
  return `${symbol}${converted.toLocaleString()}`;
}

function formatPct(val: number | null): string {
  if (val === null || !Number.isFinite(val)) return "N/A";
  return `${val >= 0 ? "" : "-"}${Math.abs(val).toFixed(2)}%`;
}

type EconomyMapSectionProps = {
  displayCurrency?: string;
  displayRate?: number;
  displaySymbol?: string;
};

export default function EconomyMapSection({
  displayCurrency = "USD",
  displayRate = 1,
  displaySymbol = "$",
}: EconomyMapSectionProps) {
  const [data, setData] = useState<EconomyApiPayload | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string>("");
  const [mode, setMode] = useState<EconomyMetricMode>("inflation");
  const [hoveredIso3, setHoveredIso3] = useState<string | null>(null);
  const [pinnedIso3, setPinnedIso3] = useState<string>("IND");
  const [searchQuery, setSearchQuery] = useState<string>("");

  const mapContainerRef = useRef<HTMLDivElement | null>(null);
  const mouseX = useMotionValue(0);
  const mouseY = useMotionValue(0);
  const springX = useSpring(mouseX, { stiffness: 360, damping: 32, mass: 0.5 });
  const springY = useSpring(mouseY, { stiffness: 360, damping: 32, mass: 0.5 });

  const loadEconomy = useCallback(async (forceRefresh = false) => {
    setLoading(true);
    setError("");
    try {
      const res = await fetch(
        forceRefresh ? "/api/economy?refresh=1" : "/api/economy",
        { cache: "no-store" },
      );
      if (!res.ok) {
        throw new Error(`Economy API returned ${res.status}`);
      }
      const payload = (await res.json()) as EconomyApiPayload;
      setData(payload);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to load global macro data",
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void loadEconomy(false);
    }, 0);
    return () => window.clearTimeout(timer);
  }, [loadEconomy]);

  const activeIso3 = hoveredIso3 ?? pinnedIso3;
  const activeCountryPath: WorldCountryPath | undefined = useMemo(
    () => WORLD_MAP_PATHS.find((c) => c.iso3 === activeIso3),
    [activeIso3],
  );
  const activeMetric = activeIso3 ? data?.countries?.[activeIso3] : undefined;

  const hoveredMetric = hoveredIso3 ? data?.countries?.[hoveredIso3] : undefined;
  const hoveredPath = useMemo(
    () =>
      hoveredIso3
        ? WORLD_MAP_PATHS.find((c) => c.iso3 === hoveredIso3)
        : undefined,
    [hoveredIso3],
  );

  const searchMatches = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return [];
    return WORLD_MAP_PATHS.filter(
      (c) =>
        c.name.toLowerCase().includes(q) || c.iso3.toLowerCase().includes(q),
    ).slice(0, 6);
  }, [searchQuery]);

  const topEconomies = useMemo(() => {
    if (!data?.countries) return [];
    const mapped = WORLD_MAP_PATHS.map((p) => ({
      path: p,
      metric: data.countries[p.iso3],
    })).filter((entry) => entry.metric);

    if (mode === "inflation") {
      return [...mapped]
        .filter((e) => e.metric.inflationPct !== null)
        .sort(
          (a, b) =>
            (b.metric.inflationPct ?? -999) - (a.metric.inflationPct ?? -999),
        )
        .slice(0, 5);
    }
    if (mode === "gdp") {
      return [...mapped]
        .filter((e) => e.metric.gdpUsd !== null)
        .sort((a, b) => (b.metric.gdpUsd ?? 0) - (a.metric.gdpUsd ?? 0))
        .slice(0, 5);
    }
    return [...mapped]
      .filter((e) => e.metric.gdpGrowthPct !== null)
      .sort(
        (a, b) =>
          (b.metric.gdpGrowthPct ?? -999) - (a.metric.gdpGrowthPct ?? -999),
      )
      .slice(0, 5);
  }, [data, mode]);

  const coveredCount = useMemo(() => {
    if (!data?.countries) return 0;
    return WORLD_MAP_PATHS.filter((c) => {
      const m = data.countries[c.iso3];
      if (!m) return false;
      if (mode === "inflation") return m.inflationPct !== null;
      if (mode === "gdp") return m.gdpUsd !== null;
      return m.gdpGrowthPct !== null;
    }).length;
  }, [data, mode]);

  const activeLegend =
    mode === "inflation"
      ? INFLATION_LEGEND
      : mode === "gdp"
        ? GDP_LEGEND
        : GROWTH_LEGEND;

  const cardVariant =
    mode === "inflation" ? "gemini" : mode === "gdp" ? "forex" : "platinum";

  const handleMapPointerMove = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!mapContainerRef.current) return;
    const rect = mapContainerRef.current.getBoundingClientRect();
    const x = Math.min(Math.max(e.clientX - rect.left + 16, 12), rect.width - 230);
    const y = Math.min(Math.max(e.clientY - rect.top - 14, 12), rect.height - 110);
    mouseX.set(x);
    mouseY.set(y);
  };

  return (
    <section id="economy" className="mb-12 scroll-mt-24">
      <RgbCard
        variant={cardVariant}
        hoverable={false}
        interactiveSpotlight={true}
        className="relative overflow-hidden bg-[var(--mtk-panel)] p-5 sm:p-6"
      >
        {/* Ambient Glowy Cyber-Aurora Backdrop */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 overflow-hidden"
        >
          <div
            className={`absolute -left-24 -top-28 h-80 w-80 rounded-full blur-[110px] transition-colors duration-500 ${
              mode === "inflation"
                ? "bg-sky-500/25"
                : mode === "gdp"
                  ? "bg-emerald-500/25"
                  : "bg-cyan-500/25"
            }`}
          />
          <div
            className={`absolute right-[-5%] top-1/4 h-96 w-96 rounded-full blur-[125px] transition-colors duration-500 ${
              mode === "inflation"
                ? "bg-indigo-600/22"
                : mode === "gdp"
                  ? "bg-cyan-500/20"
                  : "bg-violet-500/22"
            }`}
          />
          <div
            className={`absolute -bottom-28 left-1/3 h-80 w-[32rem] rounded-full blur-[120px] transition-colors duration-500 ${
              mode === "inflation"
                ? "bg-cyan-500/18"
                : mode === "gdp"
                  ? "bg-teal-400/18"
                  : "bg-emerald-500/18"
            }`}
          />
          <div
            className="absolute inset-0 opacity-75"
            style={{
              backgroundImage:
                mode === "inflation"
                  ? "radial-gradient(circle at 20% 18%, rgba(56,189,248,0.14), transparent 46%), radial-gradient(circle at 82% 72%, rgba(139,92,246,0.13), transparent 52%)"
                  : mode === "gdp"
                    ? "radial-gradient(circle at 20% 18%, rgba(16,185,129,0.15), transparent 46%), radial-gradient(circle at 82% 72%, rgba(6,182,212,0.14), transparent 52%)"
                    : "radial-gradient(circle at 20% 18%, rgba(34,211,238,0.15), transparent 46%), radial-gradient(circle at 82% 72%, rgba(168,85,247,0.13), transparent 52%)",
            }}
          />
        </div>

        <div className="relative z-10">
        {/* Header Bar */}
        <div className="flex flex-col gap-4 border-b border-slate-800/80 pb-4 lg:flex-row lg:items-center lg:justify-between">
          <div>
            <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-sky-400">
              <span>Economy &rsaquo;</span>
              <span className="rounded-full border border-sky-500/30 bg-sky-500/10 px-2 py-0.5 text-[10px] text-sky-300">
                World Bank Live Macro
              </span>
            </div>
            <h2 className="mt-1 flex items-center gap-2 text-xl font-extrabold tracking-tight text-white sm:text-2xl">
              <span>
                {mode === "inflation"
                  ? "Global inflation map"
                  : mode === "gdp"
                    ? "Global Nominal GDP map"
                    : "Global Real GDP growth map"}
              </span>
              <span className="text-slate-500">&rsaquo;</span>
            </h2>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Mode Switcher */}
            <div className="flex items-center rounded-xl border border-slate-800 bg-[var(--mtk-inset)] p-1">
              {(
                [
                  { id: "inflation", label: "Inflation (%)" },
                  { id: "gdp", label: "Nominal GDP" },
                  { id: "growth", label: "GDP Growth (%)" },
                ] as const
              ).map((tab) => {
                const isActive = mode === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setMode(tab.id)}
                    className={`relative rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                      isActive
                        ? "text-white"
                        : "text-slate-400 hover:text-slate-200"
                    }`}
                  >
                    {isActive && (
                      <motion.span
                        layoutId="economyModePill"
                        transition={{
                          type: "spring",
                          stiffness: 420,
                          damping: 34,
                        }}
                        className={`absolute inset-0 rounded-lg border ${
                          tab.id === "inflation"
                            ? "border-sky-400/50 bg-sky-500/20"
                            : tab.id === "gdp"
                              ? "border-cyan-500/50 bg-cyan-500/20"
                              : "border-emerald-500/50 bg-emerald-500/20"
                        }`}
                      />
                    )}
                    <span className="relative z-10">{tab.label}</span>
                  </button>
                );
              })}
            </div>

            {/* Refresh Button */}
            <button
              type="button"
              onClick={() => void loadEconomy(true)}
              disabled={loading}
              className="rounded-xl border border-slate-700/80 bg-[var(--mtk-control)] px-3 py-1.5 text-xs font-semibold text-slate-200 transition hover:border-sky-400/50 hover:text-sky-300 disabled:opacity-50"
            >
              {loading ? "Syncing..." : "Refresh Macro"}
            </button>
          </div>
        </div>

        {/* Global KPI Summary + Country Search */}
        <div className="mt-4 grid grid-cols-1 gap-3 md:grid-cols-4">
          <div className="rounded-xl border border-cyan-500/20 bg-[var(--mtk-inset)]/75 px-3.5 py-2.5 shadow-[inset_0_1px_0_rgba(255,255,255,0.05),0_0_24px_rgba(34,211,238,0.08)] backdrop-blur-md">
            <p className="text-[11px] font-medium uppercase tracking-wider text-slate-400">
              World Nominal GDP{" "}
              {data?.worldSummary?.worldGdpYear
                ? `(${data.worldSummary.worldGdpYear})`
                : ""}
            </p>
            <p className="mt-0.5 text-lg font-extrabold text-cyan-300">
              {data?.worldSummary?.worldGdpUsd
                ? formatCompactMoney(
                    data.worldSummary.worldGdpUsd,
                    displayRate,
                    displaySymbol,
                  )
                : loading
                  ? "Loading..."
                  : "—"}
            </p>
            {displayCurrency !== "USD" && data?.worldSummary?.worldGdpUsd && (
              <p className="text-[10px] text-slate-500">
                USD: {formatCompactMoney(data.worldSummary.worldGdpUsd, 1, "$")}
              </p>
            )}
          </div>

          <div className="rounded-xl border border-sky-500/20 bg-[var(--mtk-inset)]/75 px-3.5 py-2.5 shadow-[inset_0_1px_0_rgba(255,255,255,0.05),0_0_24px_rgba(56,189,248,0.08)] backdrop-blur-md">
            <p className="text-[11px] font-medium uppercase tracking-wider text-slate-400">
              World CPI Inflation{" "}
              {data?.worldSummary?.worldInflationYear
                ? `(${data.worldSummary.worldInflationYear})`
                : ""}
            </p>
            <p className="mt-0.5 text-lg font-extrabold text-orange-400">
              {formatPct(data?.worldSummary?.worldInflationPct ?? null)}
            </p>
            <p className="text-[10px] text-slate-500">Median global headline CPI</p>
          </div>

          <div className="rounded-xl border border-emerald-500/20 bg-[var(--mtk-inset)]/75 px-3.5 py-2.5 shadow-[inset_0_1px_0_rgba(255,255,255,0.05),0_0_24px_rgba(16,185,129,0.08)] backdrop-blur-md">
            <p className="text-[11px] font-medium uppercase tracking-wider text-slate-400">
              Global GDP Growth
            </p>
            <p className="mt-0.5 text-lg font-extrabold text-emerald-400">
              {formatPct(data?.worldSummary?.worldGdpGrowthPct ?? null)}
            </p>
            <p className="text-[10px] text-slate-500">
              {coveredCount} / {WORLD_MAP_PATHS.length} nations mapped
            </p>
          </div>

          <div className="relative rounded-xl border border-indigo-500/20 bg-[var(--mtk-inset)]/75 px-3.5 py-2.5 shadow-[inset_0_1px_0_rgba(255,255,255,0.05),0_0_24px_rgba(99,102,241,0.08)] backdrop-blur-md">
            <label
              htmlFor="economy-country-search"
              className="block text-[11px] font-medium uppercase tracking-wider text-slate-400"
            >
              Inspect Country
            </label>
            <input
              id="economy-country-search"
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search India, USA, Japan..."
              className="mt-1 w-full rounded-lg border border-slate-700/70 bg-[var(--mtk-control)] px-2.5 py-1 text-xs text-slate-100 placeholder-slate-500 outline-none focus:border-sky-400/70"
            />
            {searchMatches.length > 0 && (
              <div className="absolute left-2 right-2 top-[calc(100%+4px)] z-30 rounded-xl border border-slate-700 bg-[#050914] p-1 shadow-2xl">
                {searchMatches.map((match) => (
                  <button
                    key={match.iso3}
                    type="button"
                    onClick={() => {
                      setPinnedIso3(match.iso3);
                      setSearchQuery("");
                    }}
                    className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-xs text-slate-200 transition hover:bg-slate-800"
                  >
                    <span className="truncate">{match.name}</span>
                    <span className="ml-2 font-mono text-[10px] text-sky-400">
                      {match.iso3}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* Major Economies Quick Pills */}
        <div className="mt-3 flex flex-wrap items-center gap-1.5">
          <span className="mr-1 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
            Focus:
          </span>
          {FEATURED_ISOS.map((iso) => {
            const m = data?.countries?.[iso];
            const isSelected = activeIso3 === iso;
            return (
              <button
                key={iso}
                type="button"
                onClick={() => setPinnedIso3(iso)}
                className={`rounded-lg border px-2 py-1 text-[11px] font-semibold transition ${
                  isSelected
                    ? "border-sky-400/70 bg-sky-500/20 text-sky-200"
                    : "border-slate-800 bg-[var(--mtk-control)] text-slate-400 hover:border-slate-700 hover:text-slate-200"
                }`}
              >
                {iso}
                {m && mode === "inflation" && m.inflationPct !== null
                  ? ` ${m.inflationPct.toFixed(1)}%`
                  : m && mode === "gdp" && m.gdpUsd !== null
                    ? ` ${formatCompactMoney(m.gdpUsd, 1, "$")}`
                    : m && mode === "growth" && m.gdpGrowthPct !== null
                      ? ` ${m.gdpGrowthPct >= 0 ? "+" : ""}${m.gdpGrowthPct.toFixed(1)}%`
                      : ""}
              </button>
            );
          })}
        </div>

        {error && (
          <div className="mt-3 rounded-xl border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
            {error}
          </div>
        )}

        {/* Map Canvas + Side Telemetry */}
        <div className="mt-4 grid grid-cols-1 gap-4 xl:grid-cols-12">
          {/* Interactive Choropleth Container */}
          <div
            ref={mapContainerRef}
            onMouseMove={handleMapPointerMove}
            onMouseLeave={() => setHoveredIso3(null)}
            className="relative overflow-hidden rounded-2xl border border-sky-500/20 bg-[var(--mtk-inset)]/75 p-3 shadow-[inset_0_1px_0_rgba(255,255,255,0.05),0_0_32px_rgba(14,165,233,0.1)] backdrop-blur-md xl:col-span-9"
          >
            {/* Subtle Radial Map Glow */}
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-0"
              style={{
                background:
                  mode === "inflation"
                    ? "radial-gradient(ellipse at 50% 45%, rgba(56,189,248,0.14), rgba(99,102,241,0.06) 48%, transparent 76%)"
                    : mode === "gdp"
                      ? "radial-gradient(ellipse at 50% 45%, rgba(16,185,129,0.15), rgba(6,182,212,0.06) 48%, transparent 76%)"
                      : "radial-gradient(ellipse at 50% 45%, rgba(34,211,238,0.14), rgba(168,85,247,0.06) 48%, transparent 76%)",
              }}
            />
            <svg
              viewBox="0 0 960 480"
              className="relative z-10 h-auto w-full select-none"
              role="img"
              aria-label="Global Inflation and GDP Choropleth Map"
            >
              <g>
                {WORLD_MAP_PATHS.map((country) => {
                  const metric = data?.countries?.[country.iso3];
                  const fill = getCountryFill(metric, mode);
                  const isHighlighted = activeIso3 === country.iso3;

                  return (
                    <path
                      key={country.iso3}
                      d={country.d}
                      fill={fill}
                      stroke={isHighlighted ? "#ffffff" : "#02040a"}
                      strokeWidth={isHighlighted ? 1.4 : 0.45}
                      strokeLinejoin="round"
                      className="cursor-pointer transition-opacity duration-150 hover:opacity-90"
                      style={{
                        filter: isHighlighted
                          ? "drop-shadow(0 0 6px rgba(255, 255, 255, 0.45))"
                          : undefined,
                      }}
                      onMouseEnter={() => setHoveredIso3(country.iso3)}
                      onClick={() => setPinnedIso3(country.iso3)}
                    />
                  );
                })}
              </g>
            </svg>

            {/* Zero-rerender Floating Spring Tooltip */}
            {hoveredIso3 && hoveredPath && (
              <motion.div
                style={{ x: springX, y: springY }}
                className="pointer-events-none absolute left-0 top-0 z-20 hidden w-56 rounded-xl border border-slate-700/90 bg-[#04070f]/95 p-3 shadow-2xl backdrop-blur-md sm:block"
              >
                <div className="flex items-center justify-between gap-2 border-b border-slate-800 pb-1.5">
                  <span className="truncate text-xs font-bold text-white">
                    {hoveredMetric?.name ?? hoveredPath.name}
                  </span>
                  <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] text-sky-300">
                    {hoveredIso3}
                  </span>
                </div>
                <div className="mt-2 space-y-1 text-[11px]">
                  <div className="flex items-center justify-between">
                    <span className="text-slate-400">Inflation (CPI)</span>
                    <span className="font-bold text-orange-400">
                      {formatPct(hoveredMetric?.inflationPct ?? null)}
                    </span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-slate-400">Nominal GDP</span>
                    <span className="font-bold text-cyan-300">
                      {formatCompactMoney(
                        hoveredMetric?.gdpUsd ?? null,
                        displayRate,
                        displaySymbol,
                      )}
                    </span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-slate-400">GDP Growth</span>
                    <span
                      className={`font-bold ${
                        (hoveredMetric?.gdpGrowthPct ?? 0) >= 0
                          ? "text-emerald-400"
                          : "text-rose-400"
                      }`}
                    >
                      {formatPct(hoveredMetric?.gdpGrowthPct ?? null)}
                    </span>
                  </div>
                </div>
              </motion.div>
            )}

            {/* TradingView-style Segmented Scale Bar */}
            <div className="mt-3 flex flex-col items-center justify-center gap-1.5 pb-1">
              <div className="grid w-full max-w-2xl grid-cols-6 text-center text-[11px] font-semibold text-slate-300">
                {activeLegend.map((bucket) => (
                  <span key={bucket.label}>{bucket.label}</span>
                ))}
              </div>
              <div className="grid h-2.5 w-full max-w-2xl grid-cols-6 gap-1 overflow-hidden rounded-full">
                {activeLegend.map((bucket, idx) => (
                  <div
                    key={bucket.label}
                    className={`h-full ${
                      idx === 0
                        ? "rounded-l-full"
                        : idx === activeLegend.length - 1
                          ? "rounded-r-full"
                          : ""
                    }`}
                    style={{ backgroundColor: bucket.color }}
                  />
                ))}
              </div>
            </div>
          </div>

          {/* Right Country Inspector & Leaderboard */}
          <div className="flex flex-col gap-3 xl:col-span-3">
            {/* Active Country Card */}
            <div className="rounded-2xl border border-sky-500/20 bg-[var(--mtk-inset)]/75 p-4 shadow-[inset_0_1px_0_rgba(255,255,255,0.05),0_0_24px_rgba(56,189,248,0.08)] backdrop-blur-md">
              <div className="flex items-center justify-between">
                <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500">
                  {hoveredIso3 ? "Live Hover" : "Selected Country"}
                </span>
                <span className="rounded-md border border-sky-500/30 bg-sky-500/10 px-2 py-0.5 font-mono text-[10px] font-bold text-sky-300">
                  {activeIso3}
                </span>
              </div>
              <h3 className="mt-1 truncate text-lg font-extrabold text-white">
                {activeMetric?.name ?? activeCountryPath?.name ?? activeIso3}
              </h3>

              <div className="mt-3 space-y-2.5">
                <div className="rounded-xl border border-slate-800/80 bg-[var(--mtk-control)] px-3 py-2">
                  <div className="flex items-center justify-between text-[11px] text-slate-400">
                    <span>CPI Inflation</span>
                    <span>{activeMetric?.inflationYear ?? ""}</span>
                  </div>
                  <p className="mt-0.5 text-base font-extrabold text-orange-400">
                    {formatPct(activeMetric?.inflationPct ?? null)}
                  </p>
                </div>

                <div className="rounded-xl border border-slate-800/80 bg-[var(--mtk-control)] px-3 py-2">
                  <div className="flex items-center justify-between text-[11px] text-slate-400">
                    <span>Nominal GDP ({displayCurrency})</span>
                    <span>{activeMetric?.gdpYear ?? ""}</span>
                  </div>
                  <p className="mt-0.5 text-base font-extrabold text-cyan-300">
                    {formatCompactMoney(
                      activeMetric?.gdpUsd ?? null,
                      displayRate,
                      displaySymbol,
                    )}
                  </p>
                  {displayCurrency !== "USD" && activeMetric?.gdpUsd && (
                    <p className="text-[10px] text-slate-500">
                      USD: {formatCompactMoney(activeMetric.gdpUsd, 1, "$")}
                    </p>
                  )}
                </div>

                <div className="rounded-xl border border-slate-800/80 bg-[var(--mtk-control)] px-3 py-2">
                  <div className="flex items-center justify-between text-[11px] text-slate-400">
                    <span>Real GDP Growth</span>
                    <span>{activeMetric?.gdpGrowthYear ?? ""}</span>
                  </div>
                  <p
                    className={`mt-0.5 text-base font-extrabold ${
                      (activeMetric?.gdpGrowthPct ?? 0) >= 0
                        ? "text-emerald-400"
                        : "text-rose-400"
                    }`}
                  >
                    {formatPct(activeMetric?.gdpGrowthPct ?? null)}
                  </p>
                </div>
              </div>
            </div>

            {/* Top 5 Leaderboard for Active Mode */}
            <div className="flex-1 rounded-2xl border border-indigo-500/20 bg-[var(--mtk-inset)]/75 p-4 shadow-[inset_0_1px_0_rgba(255,255,255,0.05),0_0_24px_rgba(99,102,241,0.08)] backdrop-blur-md">
              <p className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
                {mode === "inflation"
                  ? "Highest Inflation (Mapped)"
                  : mode === "gdp"
                    ? "Largest Economies (GDP)"
                    : "Fastest Growing GDP"}
              </p>
              <div className="mt-2.5 space-y-1.5">
                {topEconomies.map(({ path, metric }, idx) => (
                  <button
                    key={path.iso3}
                    type="button"
                    onClick={() => setPinnedIso3(path.iso3)}
                    className={`flex w-full items-center justify-between rounded-lg border px-2.5 py-1.5 text-left text-xs transition ${
                      activeIso3 === path.iso3
                        ? "border-sky-500/50 bg-sky-500/10 text-white"
                        : "border-slate-800/70 bg-[var(--mtk-control)] text-slate-300 hover:border-slate-700"
                    }`}
                  >
                    <span className="flex items-center gap-2 truncate">
                      <span className="font-mono text-[10px] text-slate-500">
                        {idx + 1}.
                      </span>
                      <span className="truncate font-medium">
                        {metric.name}
                      </span>
                    </span>
                    <span
                      className={`ml-2 shrink-0 font-mono text-[11px] font-bold ${
                        mode === "inflation"
                          ? "text-orange-400"
                          : mode === "gdp"
                            ? "text-cyan-300"
                            : "text-emerald-400"
                      }`}
                    >
                      {mode === "inflation"
                        ? formatPct(metric.inflationPct)
                        : mode === "gdp"
                          ? formatCompactMoney(
                              metric.gdpUsd,
                              displayRate,
                              displaySymbol,
                            )
                          : formatPct(metric.gdpGrowthPct)}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          </div>
        </div>
        </div>
      </RgbCard>
    </section>
  );
}
