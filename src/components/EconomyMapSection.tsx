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
  { label: "0%", color: "#64748b" },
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
  "ARE",
  "BRA",
];

function getCountryFill(
  metric: CountryMacroMetric | undefined,
  mode: EconomyMetricMode,
): string {
  if (!metric) return "#162033";

  if (mode === "inflation") {
    const val = metric.inflationPct;
    if (val === null || !Number.isFinite(val)) return "#162033";
    if (val < 0) return INFLATION_LEGEND[0].color;
    if (val < 3) return INFLATION_LEGEND[1].color;
    if (val < 7) return INFLATION_LEGEND[2].color;
    if (val < 12) return INFLATION_LEGEND[3].color;
    if (val < 25) return INFLATION_LEGEND[4].color;
    return INFLATION_LEGEND[5].color;
  }

  if (mode === "gdp") {
    const val = metric.gdpUsd;
    if (val === null || !Number.isFinite(val)) return "#162033";
    const billions = val / 1e9;
    if (billions < 50) return GDP_LEGEND[0].color;
    if (billions < 250) return GDP_LEGEND[1].color;
    if (billions < 1000) return GDP_LEGEND[2].color;
    if (billions < 4000) return GDP_LEGEND[3].color;
    if (billions < 15000) return GDP_LEGEND[4].color;
    return GDP_LEGEND[5].color;
  }

  const val = metric.gdpGrowthPct;
  if (val === null || !Number.isFinite(val)) return "#162033";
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

  const outerGlowClass =
    mode === "inflation"
      ? "shadow-[0_0_50px_rgba(56,189,248,0.22),0_0_95px_rgba(139,92,246,0.16)]"
      : mode === "gdp"
        ? "shadow-[0_0_50px_rgba(16,185,129,0.22),0_0_95px_rgba(6,182,212,0.16)]"
        : "shadow-[0_0_50px_rgba(34,211,238,0.22),0_0_95px_rgba(168,85,247,0.16)]";

  const surfaceGlowGradient =
    mode === "inflation"
      ? "radial-gradient(ellipse 68% 58% at 15% 12%, rgba(56, 189, 248, 0.28), transparent 62%), radial-gradient(ellipse 65% 58% at 88% 82%, rgba(139, 92, 246, 0.24), transparent 62%), radial-gradient(ellipse 55% 45% at 50% 50%, rgba(14, 165, 233, 0.14), transparent 72%)"
      : mode === "gdp"
        ? "radial-gradient(ellipse 68% 58% at 15% 12%, rgba(16, 185, 129, 0.26), transparent 62%), radial-gradient(ellipse 65% 58% at 88% 82%, rgba(6, 182, 212, 0.24), transparent 62%), radial-gradient(ellipse 55% 45% at 50% 50%, rgba(20, 184, 166, 0.14), transparent 72%)"
        : "radial-gradient(ellipse 68% 58% at 15% 12%, rgba(34, 211, 238, 0.26), transparent 62%), radial-gradient(ellipse 65% 58% at 88% 82%, rgba(168, 85, 247, 0.24), transparent 62%), radial-gradient(ellipse 55% 45% at 50% 50%, rgba(16, 185, 129, 0.13), transparent 72%)";

  const updateTooltipCoords = (clientX: number, clientY: number) => {
    if (!mapContainerRef.current) return;
    const rect = mapContainerRef.current.getBoundingClientRect();
    const tooltipW = 224;
    const tooltipH = 118;
    const gap = 18;
    const relX = clientX - rect.left;
    const relY = clientY - rect.top;

    // Flip horizontally: cursor on right -> tooltip on left; cursor on left -> tooltip on right
    const rawX =
      relX > rect.width * 0.5 ? relX - tooltipW - gap : relX + gap;
    // Flip vertically near bottom so legend bar & southern nations stay uncovered
    const rawY =
      relY > rect.height * 0.62 ? relY - tooltipH - 14 : relY + 14;

    const x = Math.min(Math.max(rawX, 12), Math.max(12, rect.width - tooltipW - 12));
    const y = Math.min(Math.max(rawY, 12), Math.max(12, rect.height - tooltipH - 12));
    mouseX.set(x);
    mouseY.set(y);
  };

  const handleMapPointerMove = (e: React.MouseEvent<HTMLDivElement>) => {
    updateTooltipCoords(e.clientX, e.clientY);
  };

  return (
    <section id="economy" className="mb-12 scroll-mt-24">
      <RgbCard
        variant={cardVariant}
        hoverable={false}
        interactiveSpotlight={true}
        outerClassName={outerGlowClass}
        className="bg-[var(--mtk-panel)]"
      >
        {/* Rich Luminous Neon Aura Background (edge-to-edge inside RgbCard) */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0"
          style={{ backgroundImage: surfaceGlowGradient }}
        />

        <div className="relative z-10 p-4 sm:p-6">
          {/* Single-Row Responsive Header Bar */}
          <div className="flex flex-col gap-3 border-b border-sky-500/20 pb-4 md:flex-row md:items-center md:justify-between">
            <div>
              <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-sky-400">
                <span>Economy &rsaquo;</span>
                <span className="rounded-full border border-sky-400/35 bg-sky-500/15 px-2.5 py-0.5 text-[10px] text-sky-200 shadow-[0_0_12px_rgba(56,189,248,0.25)]">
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
                <span className="text-sky-400/70">&rsaquo;</span>
              </h2>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {/* Mode Switcher */}
              <div className="flex items-center rounded-xl border border-sky-500/25 bg-[#040916]/80 p-1 backdrop-blur-md">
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
                      className={`relative whitespace-nowrap rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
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
                              ? "border-sky-400/60 bg-sky-500/25 shadow-[0_0_16px_rgba(56,189,248,0.28)]"
                              : tab.id === "gdp"
                                ? "border-emerald-400/60 bg-emerald-500/25 shadow-[0_0_16px_rgba(16,185,129,0.28)]"
                                : "border-cyan-400/60 bg-cyan-500/25 shadow-[0_0_16px_rgba(34,211,238,0.28)]"
                          }`}
                        />
                      )}
                      <span className="relative z-10">{tab.label}</span>
                    </button>
                  );
                })}
              </div>

              <button
                type="button"
                onClick={() => void loadEconomy(true)}
                disabled={loading}
                className="whitespace-nowrap rounded-xl border border-sky-500/30 bg-[#050b1a]/80 px-3 py-2 text-xs font-semibold text-sky-100 backdrop-blur-md transition hover:border-sky-400/60 hover:shadow-[0_0_14px_rgba(56,189,248,0.25)] disabled:opacity-50"
              >
                {loading ? "Syncing..." : "Refresh Macro"}
              </button>
            </div>
          </div>

          {/* Crisp 3-Card Global Telemetry Strip */}
          <div className="mt-3.5 grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div className="rounded-xl border border-cyan-400/25 bg-[#040917]/65 px-4 py-2.5 shadow-[inset_0_1px_0_rgba(255,255,255,0.06),0_0_24px_rgba(34,211,238,0.1)] backdrop-blur-md">
              <div className="flex items-center justify-between gap-2">
                <p className="truncate text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                  World Nominal GDP
                </p>
                <span className="text-[10px] font-mono text-cyan-400/80">
                  {data?.worldSummary?.worldGdpYear ?? ""}
                </span>
              </div>
              <div className="mt-0.5 flex items-baseline gap-2">
                <p className="text-lg font-extrabold text-cyan-300">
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
                  <span className="text-[11px] text-slate-400">
                    ({formatCompactMoney(data.worldSummary.worldGdpUsd, 1, "$")})
                  </span>
                )}
              </div>
            </div>

            <div className="rounded-xl border border-sky-400/25 bg-[#040917]/65 px-4 py-2.5 shadow-[inset_0_1px_0_rgba(255,255,255,0.06),0_0_24px_rgba(56,189,248,0.1)] backdrop-blur-md">
              <div className="flex items-center justify-between gap-2">
                <p className="truncate text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                  World CPI Inflation
                </p>
                <span className="text-[10px] font-mono text-sky-400/80">
                  {data?.worldSummary?.worldInflationYear ?? ""}
                </span>
              </div>
              <div className="mt-0.5 flex items-baseline gap-2">
                <p className="text-lg font-extrabold text-orange-400">
                  {formatPct(data?.worldSummary?.worldInflationPct ?? null)}
                </p>
                <span className="truncate text-[11px] text-slate-400">
                  Global median CPI
                </span>
              </div>
            </div>

            <div className="rounded-xl border border-emerald-400/25 bg-[#040917]/65 px-4 py-2.5 shadow-[inset_0_1px_0_rgba(255,255,255,0.06),0_0_24px_rgba(16,185,129,0.1)] backdrop-blur-md">
              <div className="flex items-center justify-between gap-2">
                <p className="truncate text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                  Global GDP Growth
                </p>
                <span className="text-[10px] font-mono text-emerald-400/80">
                  {coveredCount}/{WORLD_MAP_PATHS.length} nations
                </span>
              </div>
              <div className="mt-0.5 flex items-baseline gap-2">
                <p className="text-lg font-extrabold text-emerald-400">
                  {formatPct(data?.worldSummary?.worldGdpGrowthPct ?? null)}
                </p>
                <span className="truncate text-[11px] text-slate-400">
                  Real annual pace
                </span>
              </div>
            </div>
          </div>

          {/* Major Economies Strip (zero horizontal scrollbar) */}
          <div className="mt-3 flex flex-wrap items-center gap-1.5">
            <span className="shrink-0 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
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
                  className={`shrink-0 whitespace-nowrap rounded-lg border px-2.5 py-1 text-[11px] font-semibold transition ${
                    isSelected
                      ? "border-sky-400/75 bg-sky-500/25 text-white shadow-[0_0_14px_rgba(56,189,248,0.28)]"
                      : "border-slate-700/70 bg-[#050b1a]/70 text-slate-300 hover:border-sky-400/40 hover:text-white"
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

          {/* Main Map + Side Telemetry */}
          <div className="mt-3.5 grid grid-cols-1 gap-4 lg:grid-cols-12">
            {/* Hero Choropleth World Map */}
            <div
              ref={mapContainerRef}
              onMouseMove={handleMapPointerMove}
              onMouseLeave={() => setHoveredIso3(null)}
              className="relative overflow-hidden rounded-2xl border border-sky-400/25 bg-[#030816]/65 p-3 shadow-[inset_0_1px_0_rgba(255,255,255,0.06),0_0_36px_rgba(56,189,248,0.14)] backdrop-blur-md lg:col-span-8 xl:col-span-9"
            >
              <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-0"
                style={{
                  background:
                    mode === "inflation"
                      ? "radial-gradient(ellipse at 50% 45%, rgba(56,189,248,0.2), rgba(99,102,241,0.1) 50%, transparent 78%)"
                      : mode === "gdp"
                        ? "radial-gradient(ellipse at 50% 45%, rgba(16,185,129,0.2), rgba(6,182,212,0.1) 50%, transparent 78%)"
                        : "radial-gradient(ellipse at 50% 45%, rgba(34,211,238,0.2), rgba(168,85,247,0.1) 50%, transparent 78%)",
                }}
              />

              <svg
                viewBox="0 0 960 480"
                className="relative z-10 h-auto w-full select-none"
                role="img"
                aria-label="Global Inflation and GDP Choropleth Map"
              >
                <g>
                  {WORLD_MAP_PATHS.map((country, idx) => {
                    const metric = data?.countries?.[country.iso3];
                    const fill = getCountryFill(metric, mode);
                    const isHighlighted = activeIso3 === country.iso3;

                    return (
                      <path
                        key={`${country.iso3}-${country.name}-${idx}`}
                        d={country.d}
                        fill={fill}
                        stroke={isHighlighted ? "#ffffff" : "#070e1d"}
                        strokeWidth={isHighlighted ? 1.5 : 0.45}
                        strokeLinejoin="round"
                        className="cursor-pointer transition-opacity duration-150 hover:opacity-90"
                        style={{
                          filter: isHighlighted
                            ? "drop-shadow(0 0 7px rgba(255, 255, 255, 0.55))"
                            : undefined,
                        }}
                        onMouseEnter={(e) => {
                          setHoveredIso3(country.iso3);
                          updateTooltipCoords(e.clientX, e.clientY);
                        }}
                        onClick={() => setPinnedIso3(country.iso3)}
                      />
                    );
                  })}
                </g>
              </svg>

              {/* Floating Spring Hover Tooltip */}
              {hoveredIso3 && hoveredPath && (
                <motion.div
                  style={{ x: springX, y: springY }}
                  className="pointer-events-none absolute left-0 top-0 z-20 hidden w-56 rounded-xl border border-sky-400/40 bg-[#040918]/95 p-3 shadow-[0_0_24px_rgba(56,189,248,0.25)] backdrop-blur-md sm:block"
                >
                  <div className="flex items-center justify-between gap-2 border-b border-slate-800 pb-1.5">
                    <span className="truncate text-xs font-bold text-white">
                      {hoveredMetric?.name ?? hoveredPath.name}
                    </span>
                    <span className="rounded bg-sky-500/20 px-1.5 py-0.5 font-mono text-[10px] text-sky-300">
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

              {/* TradingView-Style Scale Bar */}
              <div className="relative z-10 mt-3 flex flex-col items-center justify-center gap-1.5 pb-1">
                <div className="grid w-full max-w-2xl grid-cols-6 text-center text-[11px] font-semibold text-slate-200">
                  {activeLegend.map((bucket) => (
                    <span key={bucket.label}>{bucket.label}</span>
                  ))}
                </div>
                <div className="grid h-2.5 w-full max-w-2xl grid-cols-6 gap-1 overflow-hidden rounded-full shadow-[0_0_16px_rgba(15,23,42,0.8)]">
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

            {/* Right Country Search, Inspector & Leaderboard */}
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:col-span-4 lg:grid-cols-1 xl:col-span-3">
              {/* Search + Active Country Card */}
              <div className="rounded-2xl border border-sky-400/25 bg-[#040917]/70 p-4 shadow-[inset_0_1px_0_rgba(255,255,255,0.06),0_0_28px_rgba(56,189,248,0.1)] backdrop-blur-md">
                <div className="relative mb-3">
                  <input
                    id="economy-country-search"
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Search country (India, USA, Japan)..."
                    className="w-full rounded-xl border border-sky-500/25 bg-[#030712]/85 px-3 py-2 text-xs text-slate-100 placeholder-slate-400 outline-none focus:border-sky-400/75"
                  />
                  {searchMatches.length > 0 && (
                    <div className="absolute left-0 right-0 top-[calc(100%+4px)] z-30 rounded-xl border border-sky-500/35 bg-[#050b1c] p-1 shadow-2xl">
                      {searchMatches.map((match) => (
                        <button
                          key={`${match.iso3}-${match.name}`}
                          type="button"
                          onClick={() => {
                            setPinnedIso3(match.iso3);
                            setSearchQuery("");
                          }}
                          className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-xs text-slate-200 transition hover:bg-sky-500/15"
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

                <div className="flex items-center justify-between">
                  <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                    {hoveredIso3 ? "Live Hover" : "Selected Country"}
                  </span>
                  <span className="rounded-md border border-sky-400/35 bg-sky-500/15 px-2 py-0.5 font-mono text-[10px] font-bold text-sky-300">
                    {activeIso3}
                  </span>
                </div>
                <h3 className="mt-1 truncate text-lg font-extrabold text-white">
                  {activeMetric?.name ?? activeCountryPath?.name ?? activeIso3}
                </h3>

                <div className="mt-3 space-y-2">
                  <div className="rounded-xl border border-slate-700/60 bg-[#050c1f]/75 px-3 py-2">
                    <div className="flex items-center justify-between text-[11px] text-slate-400">
                      <span>CPI Inflation</span>
                      <span>{activeMetric?.inflationYear ?? ""}</span>
                    </div>
                    <p className="mt-0.5 text-base font-extrabold text-orange-400">
                      {formatPct(activeMetric?.inflationPct ?? null)}
                    </p>
                  </div>

                  <div className="rounded-xl border border-slate-700/60 bg-[#050c1f]/75 px-3 py-2">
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
                      <p className="text-[10px] text-slate-400">
                        USD: {formatCompactMoney(activeMetric.gdpUsd, 1, "$")}
                      </p>
                    )}
                  </div>

                  <div className="rounded-xl border border-slate-700/60 bg-[#050c1f]/75 px-3 py-2">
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

              {/* Top 5 Leaderboard */}
              <div className="flex flex-col rounded-2xl border border-indigo-400/25 bg-[#040917]/70 p-4 shadow-[inset_0_1px_0_rgba(255,255,255,0.06),0_0_28px_rgba(99,102,241,0.1)] backdrop-blur-md">
                <p className="text-[11px] font-bold uppercase tracking-wider text-slate-300">
                  {mode === "inflation"
                    ? "Highest Inflation (Mapped)"
                    : mode === "gdp"
                      ? "Largest Economies (GDP)"
                      : "Fastest Growing GDP"}
                </p>
                <div className="mt-2.5 space-y-1.5">
                  {topEconomies.map(({ path, metric }, idx) => (
                    <button
                      key={`${path.iso3}-${path.name}`}
                      type="button"
                      onClick={() => setPinnedIso3(path.iso3)}
                      className={`flex w-full items-center justify-between rounded-lg border px-2.5 py-1.5 text-left text-xs transition ${
                        activeIso3 === path.iso3
                          ? "border-sky-400/60 bg-sky-500/20 text-white shadow-[0_0_12px_rgba(56,189,248,0.2)]"
                          : "border-slate-700/60 bg-[#050c1f]/75 text-slate-300 hover:border-sky-400/35"
                      }`}
                    >
                      <span className="flex items-center gap-2 truncate">
                        <span className="font-mono text-[10px] text-slate-400">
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
