"use client";

import type { IndiaStock } from "@/app/api/india/route";
import RgbCard, { type RgbCardVariant } from "@/components/RgbCard";
import {
  AnimatePresence,
  motion,
  useMotionValue,
  useReducedMotion,
  useSpring,
  useTransform,
} from "framer-motion";
import { useMemo, useRef, useState } from "react";

export type UsHeatmapStock = {
  symbol: string;
  name?: string;
  exchange?: string;
  price?: string;
  change?: string;
  percent_change?: string;
  sector?: string;
  marketCap?: number | null;
};

type HeatmapTileInput = {
  id: string;
  symbol: string;
  name: string;
  sector: string;
  priceDisplay: string;
  percentChange: number;
  marketCapLabel: string;
  weight: number;
  chartSymbol: string;
  market: "us" | "india";
};

type Rect = {
  x: number;
  y: number;
  w: number;
  h: number;
};

type PlacedItem<T> = Rect & { item: T };

type MarketHeatmapSectionProps = {
  usStocks: UsHeatmapStock[];
  indiaStocks: IndiaStock[];
  usLoading: boolean;
  indiaLoading: boolean;
  displayCurrency: string;
  displayRate: number;
  displaySymbol: string;
  inrPerUsd: number;
  onSelectUsStock: (chartSymbol: string) => void;
  onSelectIndiaStock: (chartSymbol: string) => void;
};

type DirectionFilter = "all" | "gainers" | "losers";

const CANVAS_W = 1000;
const CANVAS_H = 520;

const US_SECTOR_FALLBACK: Record<string, string> = {
  AAPL: "Technology",
  MSFT: "Technology",
  NVDA: "Semiconductors",
  AMZN: "Retail Trade",
  TSLA: "Consumer Cyclical",
  META: "Technology Services",
  GOOGL: "Technology Services",
  AMD: "Semiconductors",
  NFLX: "Communication",
  AVGO: "Semiconductors",
  PLTR: "Technology Services",
  "BRK.B": "Finance",
  JPM: "Finance",
  WMT: "Retail Trade",
  COIN: "Finance",
  LLY: "Healthcare",
  V: "Finance",
  MA: "Finance",
  UNH: "Healthcare",
  XOM: "Energy",
  COST: "Retail Trade",
  HD: "Retail Trade",
  PG: "Consumer Staples",
  JNJ: "Healthcare",
  ORCL: "Technology Services",
  BAC: "Finance",
  KO: "Consumer Staples",
  PEP: "Consumer Staples",
  CSCO: "Technology",
  ADBE: "Technology Services",
  CRM: "Technology Services",
  INTC: "Semiconductors",
  QCOM: "Semiconductors",
  TXN: "Semiconductors",
  MU: "Semiconductors",
  AMAT: "Semiconductors",
  INTU: "Technology Services",
  PANW: "Technology Services",
  CRWD: "Technology Services",
  ABNB: "Consumer Cyclical",
  UBER: "Technology Services",
  DIS: "Communication",
  NKE: "Consumer Cyclical",
  BA: "Industrials",
  CAT: "Industrials",
  GS: "Finance",
  MS: "Finance",
  CVX: "Energy",
  MCD: "Consumer Cyclical",
  PYPL: "Finance",
};

const US_NYSE_EXCHANGE_SET = new Set([
  "BRK.B",
  "JPM",
  "LLY",
  "V",
  "MA",
  "UNH",
  "XOM",
  "HD",
  "PG",
  "JNJ",
  "ORCL",
  "BAC",
  "KO",
  "CRM",
  "UBER",
  "DIS",
  "NKE",
  "BA",
  "CAT",
  "GS",
  "MS",
  "CVX",
  "MCD",
]);

function getUsChartSymbol(symbol: string, exchange?: string): string {
  if (symbol.includes(":")) return symbol;
  const upperEx = (exchange || "").toUpperCase();
  if (upperEx.includes("NYSE")) return `NYSE:${symbol}`;
  if (upperEx.includes("NASDAQ")) return `NASDAQ:${symbol}`;
  if (US_NYSE_EXCHANGE_SET.has(symbol)) return `NYSE:${symbol}`;
  return `NASDAQ:${symbol}`;
}

function worstAspectRatio(row: number[], sideLen: number): number {
  if (row.length === 0 || sideLen <= 0) return Infinity;
  let sum = 0;
  let minVal = Infinity;
  let maxVal = -Infinity;
  for (const r of row) {
    sum += r;
    if (r < minVal) minVal = r;
    if (r > maxVal) maxVal = r;
  }
  const sideSq = sideLen * sideLen;
  const sumSq = sum * sum;
  return Math.max((sideSq * maxVal) / sumSq, sumSq / (sideSq * minVal));
}

function layoutTreemap<T extends { weight: number }>(
  items: T[],
  bounds: Rect
): Array<PlacedItem<T>> {
  if (items.length === 0 || bounds.w <= 0 || bounds.h <= 0) return [];

  const sorted = [...items].sort((a, b) => b.weight - a.weight);
  const totalWeight = sorted.reduce(
    (acc, item) => acc + Math.max(1e-6, item.weight),
    0
  );
  const totalArea = bounds.w * bounds.h;
  const scaled = sorted.map((item) => ({
    item,
    area: (Math.max(1e-6, item.weight) / totalWeight) * totalArea,
  }));

  const placed: Array<PlacedItem<T>> = [];
  let cursor: Rect = { ...bounds };
  let idx = 0;

  while (idx < scaled.length) {
    const rowItems: typeof scaled = [];
    const rowAreas: number[] = [];
    const shorter = Math.min(cursor.w, cursor.h);

    while (idx < scaled.length) {
      const next = scaled[idx];
      if (rowAreas.length === 0) {
        rowItems.push(next);
        rowAreas.push(next.area);
        idx++;
        continue;
      }
      const currentWorst = worstAspectRatio(rowAreas, shorter);
      const nextWorst = worstAspectRatio([...rowAreas, next.area], shorter);
      if (nextWorst <= currentWorst) {
        rowItems.push(next);
        rowAreas.push(next.area);
        idx++;
      } else {
        break;
      }
    }

    const rowAreaSum = rowAreas.reduce((a, b) => a + b, 0);
    if (cursor.w >= cursor.h) {
      const stripW = cursor.h > 0 ? rowAreaSum / cursor.h : 0;
      let yOffset = cursor.y;
      for (let i = 0; i < rowItems.length; i++) {
        const cellH = stripW > 0 ? rowAreas[i] / stripW : 0;
        placed.push({
          x: cursor.x,
          y: yOffset,
          w: stripW,
          h: cellH,
          item: rowItems[i].item,
        });
        yOffset += cellH;
      }
      cursor = {
        x: cursor.x + stripW,
        y: cursor.y,
        w: Math.max(0, cursor.w - stripW),
        h: cursor.h,
      };
    } else {
      const stripH = cursor.w > 0 ? rowAreaSum / cursor.w : 0;
      let xOffset = cursor.x;
      for (let i = 0; i < rowItems.length; i++) {
        const cellW = stripH > 0 ? rowAreas[i] / stripH : 0;
        placed.push({
          x: xOffset,
          y: cursor.y,
          w: cellW,
          h: stripH,
          item: rowItems[i].item,
        });
        xOffset += cellW;
      }
      cursor = {
        x: cursor.x,
        y: cursor.y + stripH,
        w: cursor.w,
        h: Math.max(0, cursor.h - stripH),
      };
    }
  }

  return placed;
}

function getHeatStyle(pct: number): {
  bg: string;
  border: string;
  glow: string;
  isHotMover: boolean;
} {
  if (pct >= 3) {
    return {
      bg: "bg-gradient-to-br from-emerald-400/95 via-emerald-500/90 to-emerald-700/95",
      border: "border-emerald-200/75",
      glow: "shadow-[inset_0_1px_0_rgba(255,255,255,0.35),0_0_18px_rgba(16,185,129,0.45)]",
      isHotMover: true,
    };
  }
  if (pct >= 1.5) {
    return {
      bg: "bg-gradient-to-br from-emerald-500/90 via-emerald-600/85 to-emerald-800/95",
      border: "border-emerald-300/55",
      glow: "shadow-[inset_0_1px_0_rgba(255,255,255,0.22)]",
      isHotMover: false,
    };
  }
  if (pct >= 0.4) {
    return {
      bg: "bg-gradient-to-br from-emerald-600/85 via-emerald-700/85 to-emerald-900/95",
      border: "border-emerald-400/40",
      glow: "shadow-[inset_0_1px_0_rgba(255,255,255,0.16)]",
      isHotMover: false,
    };
  }
  if (pct > 0.02) {
    return {
      bg: "bg-gradient-to-br from-emerald-800/85 to-emerald-950/95",
      border: "border-emerald-600/45",
      glow: "shadow-[inset_0_1px_0_rgba(255,255,255,0.1)]",
      isHotMover: false,
    };
  }
  if (pct <= -3) {
    return {
      bg: "bg-gradient-to-br from-rose-500/95 via-rose-600/90 to-rose-800/95",
      border: "border-rose-200/75",
      glow: "shadow-[inset_0_1px_0_rgba(255,255,255,0.3),0_0_18px_rgba(244,63,94,0.45)]",
      isHotMover: true,
    };
  }
  if (pct <= -1.5) {
    return {
      bg: "bg-gradient-to-br from-rose-600/90 via-rose-700/85 to-rose-900/95",
      border: "border-rose-300/55",
      glow: "shadow-[inset_0_1px_0_rgba(255,255,255,0.2)]",
      isHotMover: false,
    };
  }
  if (pct <= -0.4) {
    return {
      bg: "bg-gradient-to-br from-rose-700/85 via-rose-800/85 to-rose-950/95",
      border: "border-rose-500/40",
      glow: "shadow-[inset_0_1px_0_rgba(255,255,255,0.14)]",
      isHotMover: false,
    };
  }
  if (pct < -0.02) {
    return {
      bg: "bg-gradient-to-br from-rose-900/85 to-rose-950/95",
      border: "border-rose-700/45",
      glow: "shadow-[inset_0_1px_0_rgba(255,255,255,0.08)]",
      isHotMover: false,
    };
  }
  return {
    bg: "bg-gradient-to-br from-slate-700/85 to-slate-800/95",
    border: "border-slate-500/45",
    glow: "shadow-[inset_0_1px_0_rgba(255,255,255,0.1)]",
    isHotMover: false,
  };
}

function formatConvertedPrice(
  usdOrInr: number,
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
  const converted = usdOrInr * rate;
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

function HeatmapBoard({
  title,
  badge,
  cardVariant,
  tiles,
  loading,
  searchQuery,
  directionFilter,
  heightClass = "h-[430px] sm:h-[500px]",
  onSelectTile,
}: {
  title: string;
  badge: string;
  cardVariant: RgbCardVariant;
  tiles: HeatmapTileInput[];
  loading: boolean;
  searchQuery: string;
  directionFilter: DirectionFilter;
  heightClass?: string;
  onSelectTile: (tile: HeatmapTileInput) => void;
}) {
  const reduceMotion = useReducedMotion();
  const canvasRef = useRef<HTMLDivElement | null>(null);
  const [hovered, setHovered] = useState<HeatmapTileInput | null>(null);
  const [focusedSector, setFocusedSector] = useState<string | null>(null);
  const rawX = useMotionValue(50);
  const rawY = useMotionValue(50);
  const hudXSpring = useSpring(rawX, { stiffness: 460, damping: 34, mass: 0.45 });
  const hudYSpring = useSpring(rawY, { stiffness: 460, damping: 34, mass: 0.45 });
  const hudLeft = useTransform(hudXSpring, (v) =>
    `${v > 64 ? Math.max(2, v - 28) : Math.min(72, v + 2.5)}%`
  );
  const hudTop = useTransform(hudYSpring, (v) =>
    `${v > 66 ? Math.max(4, v - 28) : Math.min(72, v + 3)}%`
  );

  const normalizedQuery = searchQuery.trim().toLowerCase();

  // Stats across full market tiles before local zoom
  const { gainersCount, losersCount, flatCount, topGainer, topLoser } =
    useMemo(() => {
      let g = 0;
      let l = 0;
      let f = 0;
      let best: HeatmapTileInput | null = null;
      let worst: HeatmapTileInput | null = null;
      for (const t of tiles) {
        if (t.percentChange > 0.02) g++;
        else if (t.percentChange < -0.02) l++;
        else f++;
        if (!best || t.percentChange > best.percentChange) best = t;
        if (!worst || t.percentChange < worst.percentChange) worst = t;
      }
      return {
        gainersCount: g,
        losersCount: l,
        flatCount: f,
        topGainer: best,
        topLoser: worst,
      };
    }, [tiles]);

  const activeSector = useMemo(() => {
    if (!focusedSector) return null;
    const stillExists = tiles.some((t) => t.sector === focusedSector);
    return stillExists ? focusedSector : null;
  }, [focusedSector, tiles]);

  const visibleTiles = useMemo(() => {
    return tiles.filter((t) => {
      if (activeSector && t.sector !== activeSector) return false;
      if (directionFilter === "gainers" && t.percentChange <= 0.02)
        return false;
      if (directionFilter === "losers" && t.percentChange >= -0.02)
        return false;
      return true;
    });
  }, [tiles, activeSector, directionFilter]);

  const totalVisibleWeight = useMemo(
    () =>
      visibleTiles.reduce((sum, item) => sum + Math.max(1e-6, item.weight), 0),
    [visibleTiles]
  );

  const sectorGroups = useMemo(() => {
    const bySec = new Map<string, HeatmapTileInput[]>();
    for (const t of visibleTiles) {
      const arr = bySec.get(t.sector) || [];
      arr.push(t);
      bySec.set(t.sector, arr);
    }

    const groups = Array.from(bySec.entries()).map(([sector, items]) => {
      const weight = items.reduce((sum, x) => sum + x.weight, 0);
      const weightedPct =
        weight > 0
          ? items.reduce((sum, x) => sum + x.percentChange * x.weight, 0) /
            weight
          : 0;
      return { sector, items, weight, avgPct: weightedPct };
    });

    const outerRects = layoutTreemap(groups, {
      x: 0,
      y: 0,
      w: CANVAS_W,
      h: CANVAS_H,
    });

    return outerRects.map((outer) => {
      const headerPx = Math.min(26, Math.max(20, outer.h * 0.12));
      const innerRect: Rect = {
        x: 0,
        y: headerPx,
        w: outer.w,
        h: Math.max(1, outer.h - headerPx),
      };
      const placedChildren = layoutTreemap(outer.item.items, innerRect);
      return {
        sector: outer.item.sector,
        avgPct: outer.item.avgPct,
        rect: outer,
        headerPx,
        children: placedChildren,
      };
    });
  }, [visibleTiles]);

  const totalCount = Math.max(1, tiles.length);
  const gainerPctWidth = (gainersCount / totalCount) * 100;
  const flatPctWidth = (flatCount / totalCount) * 100;
  const loserPctWidth = (losersCount / totalCount) * 100;

  function handleCanvasMouseMove(e: React.MouseEvent<HTMLDivElement>) {
    const rect = canvasRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) return;
    const xPct = Math.max(
      0,
      Math.min(100, ((e.clientX - rect.left) / rect.width) * 100)
    );
    const yPct = Math.max(
      0,
      Math.min(100, ((e.clientY - rect.top) / rect.height) * 100)
    );
    rawX.set(xPct);
    rawY.set(yPct);
  }

  const morphTransition = reduceMotion
    ? { duration: 0 }
    : { duration: 0.42, ease: [0.22, 1, 0.36, 1] as const };

  return (
    <motion.div
      initial={reduceMotion ? false : { opacity: 0, y: 14 }}
      animate={{ opacity: 1, y: 0 }}
      exit={reduceMotion ? undefined : { opacity: 0, y: -10 }}
      transition={{ duration: 0.3, ease: "easeOut" }}
    >
      <RgbCard
        hoverable={false}
        interactiveSpotlight={false}
        variant={cardVariant}
        className="bg-[var(--mtk-panel)] p-4 sm:p-5"
      >
        {/* Board Header */}
        <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-base font-bold text-white sm:text-lg">
              {title}
            </h3>
            <span className="rounded-full border border-slate-700/80 bg-[var(--mtk-control)] px-2.5 py-0.5 text-[10px] font-semibold text-slate-300">
              {badge}
            </span>
            {activeSector && (
              <button
                type="button"
                onClick={() => setFocusedSector(null)}
                className="inline-flex items-center gap-1 rounded-full border border-cyan-400/60 bg-cyan-500/15 px-2.5 py-0.5 text-[11px] font-semibold text-cyan-200 transition hover:bg-cyan-500/25"
              >
                ← All Sectors · {activeSector}
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs font-semibold">
            {topGainer && topGainer.percentChange > 0 && (
              <button
                type="button"
                onMouseEnter={() => setHovered(topGainer)}
                onMouseLeave={() => setHovered(null)}
                onClick={() => onSelectTile(topGainer)}
                className="inline-flex items-center gap-1 rounded-full border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-0.5 text-[11px] text-emerald-300 transition hover:border-emerald-400 hover:bg-emerald-500/20"
              >
                <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-400" />
                Top: {topGainer.symbol} +{topGainer.percentChange.toFixed(2)}%
              </button>
            )}
            {topLoser && topLoser.percentChange < 0 && (
              <button
                type="button"
                onMouseEnter={() => setHovered(topLoser)}
                onMouseLeave={() => setHovered(null)}
                onClick={() => onSelectTile(topLoser)}
                className="inline-flex items-center gap-1 rounded-full border border-rose-500/40 bg-rose-500/10 px-2.5 py-0.5 text-[11px] text-rose-300 transition hover:border-rose-400 hover:bg-rose-500/20"
              >
                Low: {topLoser.symbol} {topLoser.percentChange.toFixed(2)}%
              </button>
            )}
          </div>
        </div>

        {/* Animated Advance / Decline Breadth Meter */}
        <div className="mb-3 rounded-xl border border-slate-800/80 bg-[var(--mtk-inset)]/70 px-3 py-2">
          <div className="mb-1.5 flex items-center justify-between text-[11px] font-semibold tabular-nums">
            <span className="text-emerald-400">
              ▲ {gainersCount} Advancing (
              {((gainersCount / totalCount) * 100).toFixed(0)}%)
            </span>
            <span className="hidden text-slate-400 sm:inline">
              Market Breadth · {visibleTiles.length}/{tiles.length} shown
            </span>
            <span className="text-rose-400">
              ▼ {losersCount} Declining (
              {((losersCount / totalCount) * 100).toFixed(0)}%)
            </span>
          </div>
          <div className="flex h-2 w-full overflow-hidden rounded-full bg-slate-900">
            <motion.div
              initial={false}
              animate={{ width: `${gainerPctWidth}%` }}
              transition={morphTransition}
              className="h-full bg-gradient-to-r from-emerald-500 to-emerald-400"
            />
            <motion.div
              initial={false}
              animate={{ width: `${flatPctWidth}%` }}
              transition={morphTransition}
              className="h-full bg-slate-600"
            />
            <motion.div
              initial={false}
              animate={{ width: `${loserPctWidth}%` }}
              transition={morphTransition}
              className="h-full bg-gradient-to-r from-rose-500 to-rose-600"
            />
          </div>
        </div>

        {/* Live Inspector Strip */}
        <div className="mb-3 flex min-h-[38px] flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-800 bg-[var(--mtk-inset)] px-3 py-1.5 text-xs">
          <AnimatePresence mode="wait">
            {hovered ? (
              <motion.div
                key={hovered.id}
                initial={reduceMotion ? false : { opacity: 0, y: 3 }}
                animate={{ opacity: 1, y: 0 }}
                exit={reduceMotion ? undefined : { opacity: 0, y: -3 }}
                transition={{ duration: 0.14 }}
                className="flex w-full flex-wrap items-center justify-between gap-2"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-extrabold text-white">
                    {hovered.symbol}
                  </span>
                  <span className="text-slate-300">{hovered.name}</span>
                  <span className="rounded-md border border-slate-700 bg-slate-800/80 px-1.5 py-0.5 text-[10px] font-medium text-cyan-200">
                    {hovered.sector}
                  </span>
                </div>
                <div className="flex flex-wrap items-center gap-3 tabular-nums">
                  <span className="font-bold text-white">
                    {hovered.priceDisplay}
                  </span>
                  <span
                    className={`rounded-md px-1.5 py-0.5 font-bold ${
                      hovered.percentChange >= 0
                        ? "bg-emerald-500/15 text-emerald-300"
                        : "bg-rose-500/15 text-rose-300"
                    }`}
                  >
                    {hovered.percentChange >= 0 ? "+" : ""}
                    {hovered.percentChange.toFixed(2)}%
                  </span>
                  {hovered.marketCapLabel && (
                    <span className="text-slate-400">
                      MCap: {hovered.marketCapLabel}
                    </span>
                  )}
                  <span className="hidden text-slate-400 sm:inline">
                    Weight:{" "}
                    {((hovered.weight / Math.max(1e-6, totalVisibleWeight)) * 100).toFixed(1)}
                    %
                  </span>
                  <span className="hidden text-[10px] font-semibold text-cyan-300 md:inline">
                    Click to open chart →
                  </span>
                </div>
              </motion.div>
            ) : (
              <motion.div
                key="idle-hint"
                initial={reduceMotion ? false : { opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={reduceMotion ? undefined : { opacity: 0 }}
                transition={{ duration: 0.14 }}
                className="flex w-full flex-wrap items-center justify-between gap-2 text-slate-400"
              >
                <span>
                  Hover any block for floating telemetry · Click a sector bar to
                  zoom in · Click a stock tile to chart
                </span>
                {activeSector && (
                  <span className="text-[11px] font-semibold text-cyan-300">
                    Zoomed: {activeSector}
                  </span>
                )}
              </motion.div>
            )}
          </AnimatePresence>
        </div>

        {/* Treemap Canvas */}
        {loading && tiles.length === 0 ? (
          <div
            className={`${heightClass} relative w-full overflow-hidden rounded-xl border border-slate-800 bg-[var(--mtk-inset)] p-2`}
          >
            <div className="grid h-full grid-cols-4 grid-rows-3 gap-1.5">
              <div className="col-span-2 row-span-2 animate-pulse rounded-lg bg-slate-800/70" />
              <div className="animate-pulse rounded-lg bg-slate-800/50" />
              <div className="animate-pulse rounded-lg bg-slate-800/60" />
              <div className="col-span-2 animate-pulse rounded-lg bg-slate-800/55" />
              <div className="animate-pulse rounded-lg bg-slate-800/60" />
              <div className="animate-pulse rounded-lg bg-slate-800/45" />
              <div className="col-span-2 animate-pulse rounded-lg bg-slate-800/65" />
            </div>
          </div>
        ) : visibleTiles.length === 0 ? (
          <div
            className={`flex ${heightClass} w-full flex-col items-center justify-center gap-2 rounded-xl border border-slate-800 bg-[var(--mtk-inset)] text-sm text-slate-400`}
          >
            <span>No stocks matched the current filter.</span>
            {activeSector && (
              <button
                type="button"
                onClick={() => setFocusedSector(null)}
                className="rounded-lg border border-cyan-400/50 bg-cyan-500/10 px-3 py-1 text-xs font-semibold text-cyan-200 hover:bg-cyan-500/20"
              >
                Reset Sector Zoom
              </button>
            )}
          </div>
        ) : (
          <div
            ref={canvasRef}
            onMouseMove={handleCanvasMouseMove}
            onMouseLeave={() => {
              setHovered(null);
            }}
            className={`relative ${heightClass} w-full overflow-hidden rounded-xl border border-slate-800/90 bg-[#03060c] shadow-[inset_0_0_40px_rgba(0,0,0,0.65)]`}
          >
            {sectorGroups.map((group) => {
              const gLeft = (group.rect.x / CANVAS_W) * 100;
              const gTop = (group.rect.y / CANVAS_H) * 100;
              const gW = (group.rect.w / CANVAS_W) * 100;
              const gH = (group.rect.h / CANVAS_H) * 100;
              const headerH = (group.headerPx / group.rect.h) * 100;
              const isZoomed = activeSector === group.sector;

              return (
                <motion.div
                  key={group.sector}
                  initial={false}
                  animate={{
                    left: `${gLeft}%`,
                    top: `${gTop}%`,
                    width: `${gW}%`,
                    height: `${gH}%`,
                  }}
                  transition={morphTransition}
                  className="absolute border border-slate-900/95 bg-slate-950/90"
                >
                  {/* Interactive Sector Header (click to zoom/unzoom) */}
                  <button
                    type="button"
                    onClick={() =>
                      setFocusedSector((prev) =>
                        prev === group.sector ? null : group.sector
                      )
                    }
                    title={
                      isZoomed
                        ? "Click to return to all sectors"
                        : `Click to zoom into ${group.sector}`
                    }
                    style={{ height: `${headerH}%` }}
                    className={`flex w-full items-center justify-between overflow-hidden border-b px-1.5 text-left text-[10px] font-bold transition ${
                      isZoomed
                        ? "border-cyan-400/60 bg-cyan-950/80 text-cyan-200"
                        : "border-slate-800/90 bg-slate-900/95 text-slate-200 hover:bg-slate-800/95"
                    }`}
                  >
                    <span className="flex items-center gap-1 truncate">
                      <span className="truncate">{group.sector}</span>
                      {gW > 18 && (
                        <span className="text-[9px] font-normal text-slate-400">
                          ({group.children.length})
                        </span>
                      )}
                    </span>
                    {gW > 13 && (
                      <span
                        className={`ml-1 shrink-0 tabular-nums ${
                          group.avgPct >= 0
                            ? "text-emerald-400"
                            : "text-rose-400"
                        }`}
                      >
                        {group.avgPct >= 0 ? "+" : ""}
                        {group.avgPct.toFixed(1)}%
                      </span>
                    )}
                  </button>

                  {/* Inner Stock Tiles */}
                  {group.children.map((cell) => {
                    const t = cell.item;
                    const cLeft = (cell.x / group.rect.w) * 100;
                    const cTop = (cell.y / group.rect.h) * 100;
                    const cW = (cell.w / group.rect.w) * 100;
                    const cH = (cell.h / group.rect.h) * 100;

                    const absW = (cell.w / CANVAS_W) * 100;
                    const absH = (cell.h / CANVAS_H) * 100;
                    const showSymbol = absW >= 3.8 && absH >= 5.2;
                    const showPct = absW >= 5.0 && absH >= 8.5;
                    const showPrice = absW >= 9.2 && absH >= 14.5;
                    const { bg, border, glow, isHotMover } = getHeatStyle(
                      t.percentChange
                    );

                    const matchesSearch =
                      !normalizedQuery ||
                      t.symbol.toLowerCase().includes(normalizedQuery) ||
                      t.name.toLowerCase().includes(normalizedQuery) ||
                      t.sector.toLowerCase().includes(normalizedQuery);
                    const isHighlightedBySearch =
                      Boolean(normalizedQuery) && matchesSearch;
                    const isDimmedBySearch =
                      Boolean(normalizedQuery) && !matchesSearch;
                    const isHoveredTile = hovered?.id === t.id;

                    return (
                      <motion.button
                        key={t.id}
                        type="button"
                        initial={false}
                        animate={{
                          left: `${cLeft}%`,
                          top: `${cTop}%`,
                          width: `${cW}%`,
                          height: `${cH}%`,
                          opacity: isDimmedBySearch ? 0.24 : 1,
                        }}
                        transition={morphTransition}
                        onMouseEnter={() => setHovered(t)}
                        onFocus={() => setHovered(t)}
                        onClick={() => onSelectTile(t)}
                        aria-label={`${t.symbol} (${t.name}): ${t.priceDisplay} (${
                          t.percentChange >= 0 ? "+" : ""
                        }${t.percentChange.toFixed(2)}%)`}
                        className={`group absolute p-[1.5px] transition-transform duration-150 hover:scale-[1.015] active:scale-[0.985] focus:z-30 focus:outline-none ${
                          isHoveredTile || isHighlightedBySearch ? "z-20" : "z-10"
                        }`}
                      >
                        <div
                          className={`relative flex h-full w-full flex-col items-center justify-center overflow-hidden rounded-[4px] border px-1 text-center transition-all duration-150 ${bg} ${border} ${glow} ${
                            isHighlightedBySearch
                              ? "ring-2 ring-cyan-300 brightness-125"
                              : "group-hover:brightness-125 group-hover:ring-1 group-hover:ring-white/85"
                          }`}
                        >
                          {isHotMover && !reduceMotion && (
                            <span
                              aria-hidden="true"
                              className="pointer-events-none absolute inset-0 animate-pulse bg-gradient-to-tr from-white/0 via-white/10 to-white/0"
                            />
                          )}
                          {showSymbol && (
                            <span
                              className={`relative z-10 max-w-full truncate font-extrabold leading-tight tracking-tight text-white drop-shadow-[0_1px_2px_rgba(0,0,0,0.65)] ${
                                absW >= 13 && absH >= 16
                                  ? "text-sm sm:text-base"
                                  : absW >= 7.2
                                    ? "text-xs"
                                    : "text-[10px]"
                              }`}
                            >
                              {t.symbol}
                            </span>
                          )}
                          {showPct && (
                            <span
                              className={`relative z-10 font-bold tabular-nums leading-tight text-white/95 drop-shadow-[0_1px_2px_rgba(0,0,0,0.6)] ${
                                absW >= 13 && absH >= 16
                                  ? "text-xs sm:text-sm"
                                  : "text-[10px]"
                              }`}
                            >
                              {t.percentChange >= 0 ? "+" : ""}
                              {t.percentChange.toFixed(2)}%
                            </span>
                          )}
                          {showPrice && (
                            <span className="relative z-10 mt-0.5 max-w-full truncate text-[10px] font-medium tabular-nums text-white/85">
                              {t.priceDisplay}
                            </span>
                          )}
                        </div>
                      </motion.button>
                    );
                  })}
                </motion.div>
              );
            })}

            {/* Floating Glass HUD Tooltip (zero-rerender MotionValue spring tracking) */}
            <AnimatePresence>
              {hovered && (
                <motion.div
                  key="hud-tooltip"
                  initial={reduceMotion ? false : { opacity: 0, scale: 0.92 }}
                  animate={{ opacity: 1, scale: 1 }}
                  exit={reduceMotion ? undefined : { opacity: 0, scale: 0.94 }}
                  transition={
                    reduceMotion
                      ? { duration: 0 }
                      : { opacity: { duration: 0.14 }, scale: { duration: 0.14 } }
                  }
                  style={{ left: hudLeft, top: hudTop }}
                  className="pointer-events-none absolute z-40 hidden w-60 max-w-[calc(100%-24px)] rounded-xl border border-cyan-400/45 bg-[#060f23]/95 p-3 text-left shadow-[0_14px_36px_rgba(2,6,23,0.8)] backdrop-blur-md sm:block"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="truncate text-xs font-extrabold text-white">
                        {hovered.symbol}
                      </p>
                      <p className="truncate text-[10px] text-slate-300">
                        {hovered.name}
                      </p>
                    </div>
                    <span
                      className={`shrink-0 rounded-md px-1.5 py-0.5 text-[10px] font-bold tabular-nums ${
                        hovered.percentChange >= 0
                          ? "bg-emerald-500/20 text-emerald-300"
                          : "bg-rose-500/20 text-rose-300"
                      }`}
                    >
                      {hovered.percentChange >= 0 ? "+" : ""}
                      {hovered.percentChange.toFixed(2)}%
                    </span>
                  </div>
                  <div className="mt-2 flex items-center justify-between border-t border-slate-800/80 pt-1.5 text-[11px] tabular-nums">
                    <span className="font-bold text-white">
                      {hovered.priceDisplay}
                    </span>
                    <span className="text-[10px] text-slate-400">
                      {hovered.marketCapLabel || hovered.sector}
                    </span>
                  </div>
                  <div className="mt-1 flex items-center justify-between text-[9px] text-slate-400">
                    <span className="truncate text-cyan-300/90">
                      {hovered.sector}
                    </span>
                    <span className="shrink-0 text-slate-400">Click to chart →</span>
                  </div>
                </motion.div>
              )}
            </AnimatePresence>
          </div>
        )}
      </RgbCard>
    </motion.div>
  );
}

export default function MarketHeatmapSection({
  usStocks,
  indiaStocks,
  usLoading,
  indiaLoading,
  displayCurrency,
  displayRate,
  displaySymbol,
  inrPerUsd,
  onSelectUsStock,
  onSelectIndiaStock,
}: MarketHeatmapSectionProps) {
  const [marketView, setMarketView] = useState<"both" | "india" | "us">("both");
  const [sizingMode, setSizingMode] = useState<"mcap" | "equal">("mcap");
  const [directionFilter, setDirectionFilter] =
    useState<DirectionFilter>("all");
  const [searchQuery, setSearchQuery] = useState("");

  const usTiles = useMemo<HeatmapTileInput[]>(() => {
    return usStocks
      .map((s): HeatmapTileInput | null => {
        const priceNum = Number(s.price);
        const pctNum = Number(s.percent_change);
        if (!Number.isFinite(priceNum)) return null;
        const mcapUsd =
          typeof s.marketCap === "number" && s.marketCap > 0
            ? s.marketCap
            : null;
        const mcapLabel =
          mcapUsd !== null
            ? mcapUsd >= 1e12
              ? `$${(mcapUsd / 1e12).toFixed(2)}T`
              : `$${(mcapUsd / 1e9).toFixed(0)}B`
            : "";
        return {
          id: `us:${s.symbol}`,
          symbol: s.symbol,
          name: s.name || s.symbol,
          sector: s.sector || US_SECTOR_FALLBACK[s.symbol] || "US Equities",
          priceDisplay: formatConvertedPrice(
            priceNum,
            "USD",
            displayCurrency,
            displayRate,
            displaySymbol,
            inrPerUsd
          ),
          percentChange: Number.isFinite(pctNum) ? pctNum : 0,
          marketCapLabel: mcapLabel,
          weight:
            sizingMode === "mcap" && mcapUsd !== null
              ? Math.pow(mcapUsd / 1e9, 0.72)
              : 1,
          chartSymbol: getUsChartSymbol(s.symbol, s.exchange),
          market: "us" as const,
        };
      })
      .filter((x): x is HeatmapTileInput => x !== null);
  }, [usStocks, sizingMode, displayCurrency, displayRate, displaySymbol, inrPerUsd]);

  const indiaTiles = useMemo<HeatmapTileInput[]>(() => {
    const seen = new Set<string>();
    const list: HeatmapTileInput[] = [];
    for (const s of indiaStocks) {
      if (seen.has(s.symbol)) continue;
      seen.add(s.symbol);
      const mcapCr =
        s.marketCapCr !== null && s.marketCapCr > 0 ? s.marketCapCr : null;
      const mcapLabel =
        mcapCr !== null ? `₹${mcapCr.toLocaleString("en-IN")} Cr` : "";
      list.push({
        id: `india:${s.chartSymbol}`,
        symbol: s.symbol,
        name: s.name,
        sector: s.sector || "Indian Leaders",
        priceDisplay: formatConvertedPrice(
          s.price,
          "INR",
          displayCurrency,
          displayRate,
          displaySymbol,
          inrPerUsd
        ),
        percentChange: Number.isFinite(s.percentChange) ? s.percentChange : 0,
        marketCapLabel: mcapLabel,
        weight:
          sizingMode === "mcap" && mcapCr !== null
            ? Math.pow(mcapCr / 1000, 0.72)
            : 1,
        chartSymbol: s.chartSymbol,
        market: "india" as const,
      });
    }
    return list;
  }, [
    indiaStocks,
    sizingMode,
    displayCurrency,
    displayRate,
    displaySymbol,
    inrPerUsd,
  ]);

  function handleSelectTile(tile: HeatmapTileInput) {
    if (tile.market === "us") {
      onSelectUsStock(tile.chartSymbol);
    } else {
      onSelectIndiaStock(tile.chartSymbol);
    }
  }

  return (
    <section id="heatmaps" className="mb-8 scroll-mt-28">
      <div className="mb-5 flex flex-wrap items-end justify-between gap-4">
        <div>
          <span className="inline-flex items-center gap-1.5 rounded-full border border-cyan-500/40 bg-cyan-500/10 px-3 py-0.5 text-[11px] font-bold uppercase tracking-wider text-cyan-300">
            <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-cyan-300" />
            US (TradingView) + India NIFTY 50 (Angel One)
          </span>
          <h2 className="mt-1.5 text-2xl font-bold text-white sm:text-3xl">
            Market Heatmaps — US &amp; India
          </h2>
          <p className="mt-1 text-sm text-slate-400">
            Animated sector-grouped treemap. Switch sizing, filter gainers or
            losers, search tickers, or click any sector header to zoom.
          </p>
        </div>

        {/* Continuous Color Scale Legend */}
        <div className="flex items-center gap-1.5 rounded-xl border border-slate-800 bg-[var(--mtk-control)] px-3 py-1.5 text-[10px] font-bold text-slate-200 shadow-sm">
          <span className="text-slate-400">Scale:</span>
          <span className="rounded bg-gradient-to-br from-rose-500 to-rose-700 px-1.5 py-0.5">
            -3%+
          </span>
          <span className="rounded bg-gradient-to-br from-rose-700 to-rose-900 px-1.5 py-0.5">
            -1%
          </span>
          <span className="rounded bg-slate-700 px-1.5 py-0.5">0%</span>
          <span className="rounded bg-gradient-to-br from-emerald-700 to-emerald-900 px-1.5 py-0.5">
            +1%
          </span>
          <span className="rounded bg-gradient-to-br from-emerald-400 to-emerald-600 px-1.5 py-0.5 text-slate-950">
            +3%+
          </span>
        </div>
      </div>

      {/* Controls Strip with Spring Active Pills */}
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-800 bg-[var(--mtk-well)] p-3">
        {/* Market Switcher */}
        <div className="flex flex-wrap items-center gap-1 rounded-xl border border-slate-800 bg-[var(--mtk-inset)] p-1">
          {(
            [
              { id: "both", label: "Both Markets" },
              { id: "india", label: `India NIFTY 50 (${indiaTiles.length})` },
              { id: "us", label: `US Market (${usTiles.length})` },
            ] as const
          ).map((tab) => {
            const active = marketView === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setMarketView(tab.id)}
                className={`relative rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors ${
                  active ? "text-slate-950" : "text-slate-300 hover:text-white"
                }`}
              >
                {active && (
                  <motion.span
                    layoutId="heatmap-market-pill"
                    transition={{ type: "spring", stiffness: 380, damping: 32 }}
                    className="absolute inset-0 rounded-lg bg-gradient-to-r from-cyan-400 to-emerald-400 shadow-sm"
                  />
                )}
                <span className="relative z-10">{tab.label}</span>
              </button>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {/* Ticker / Sector Highlight Search */}
          <div className="relative">
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Highlight ticker or sector..."
              className="w-44 rounded-lg border border-slate-700 bg-[var(--mtk-inset)] px-2.5 py-1.5 pr-6 text-xs text-white placeholder-slate-500 outline-none transition focus:border-cyan-400 sm:w-52"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery("")}
                aria-label="Clear heatmap search"
                className="absolute right-1.5 top-1/2 -translate-y-1/2 text-xs text-slate-400 hover:text-white"
              >
                ✕
              </button>
            )}
          </div>

          {/* Direction Filter */}
          <div className="flex items-center gap-1 rounded-lg border border-slate-800 bg-[var(--mtk-inset)] p-1">
            {(
              [
                { id: "all", label: "All" },
                { id: "gainers", label: "▲ Gainers" },
                { id: "losers", label: "▼ Losers" },
              ] as const
            ).map((f) => {
              const active = directionFilter === f.id;
              return (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setDirectionFilter(f.id)}
                  className={`relative rounded-md px-2.5 py-1 text-xs font-semibold transition-colors ${
                    active ? "text-slate-950" : "text-slate-300 hover:text-white"
                  }`}
                >
                  {active && (
                    <motion.span
                      layoutId="heatmap-dir-pill"
                      transition={{
                        type: "spring",
                        stiffness: 400,
                        damping: 32,
                      }}
                      className={`absolute inset-0 rounded-md ${
                        f.id === "gainers"
                          ? "bg-emerald-400"
                          : f.id === "losers"
                            ? "bg-rose-400"
                            : "bg-slate-200"
                      }`}
                    />
                  )}
                  <span className="relative z-10">{f.label}</span>
                </button>
              );
            })}
          </div>

          {/* Box Sizing Mode */}
          <div className="flex items-center gap-1 rounded-lg border border-slate-800 bg-[var(--mtk-inset)] p-1">
            <span className="px-1.5 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
              Size:
            </span>
            {(
              [
                { id: "mcap", label: "Market Cap" },
                { id: "equal", label: "Equal" },
              ] as const
            ).map((mode) => {
              const active = sizingMode === mode.id;
              return (
                <button
                  key={mode.id}
                  type="button"
                  onClick={() => setSizingMode(mode.id)}
                  className={`relative rounded-md px-2.5 py-1 text-xs font-semibold transition-colors ${
                    active ? "text-slate-950" : "text-slate-300 hover:text-white"
                  }`}
                >
                  {active && (
                    <motion.span
                      layoutId="heatmap-size-pill"
                      transition={{
                        type: "spring",
                        stiffness: 400,
                        damping: 32,
                      }}
                      className="absolute inset-0 rounded-md bg-cyan-400"
                    />
                  )}
                  <span className="relative z-10">{mode.label}</span>
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* Treemap Boards */}
      <div className="space-y-6">
        <AnimatePresence mode="popLayout">
          {(marketView === "both" || marketView === "india") && (
            <HeatmapBoard
              key="india-board"
              title="India Market Heatmap (NIFTY 50)"
              badge="Angel One SmartAPI · NSE"
              cardVariant="india"
              tiles={indiaTiles}
              loading={indiaLoading}
              searchQuery={searchQuery}
              directionFilter={directionFilter}
              heightClass="h-[460px] sm:h-[540px]"
              onSelectTile={handleSelectTile}
            />
          )}

          {(marketView === "both" || marketView === "us") && (
            <HeatmapBoard
              key="us-board"
              title="US Market Heatmap (NASDAQ & NYSE)"
              badge="TradingView Live Quotes"
              cardVariant="rgb"
              tiles={usTiles}
              loading={usLoading}
              searchQuery={searchQuery}
              directionFilter={directionFilter}
              heightClass="h-[380px] sm:h-[440px]"
              onSelectTile={handleSelectTile}
            />
          )}
        </AnimatePresence>
      </div>
    </section>
  );
}
