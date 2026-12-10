"use client";

import type { IndiaStock } from "@/app/api/india/route";
import { useMemo, useState } from "react";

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
};

function getUsChartSymbol(symbol: string, exchange?: string): string {
  if (symbol.includes(":")) return symbol;
  const upperEx = (exchange || "").toUpperCase();
  if (upperEx.includes("NYSE")) return `NYSE:${symbol}`;
  if (upperEx.includes("NASDAQ")) return `NASDAQ:${symbol}`;
  if (symbol === "BRK.B" || symbol === "JPM") return `NYSE:${symbol}`;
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

function getHeatStyle(pct: number): { bg: string; border: string } {
  if (pct >= 3) {
    return { bg: "bg-emerald-500/85", border: "border-emerald-300/60" };
  }
  if (pct >= 1.5) {
    return { bg: "bg-emerald-600/80", border: "border-emerald-400/50" };
  }
  if (pct >= 0.4) {
    return { bg: "bg-emerald-700/75", border: "border-emerald-500/40" };
  }
  if (pct > 0.02) {
    return { bg: "bg-emerald-900/75", border: "border-emerald-700/50" };
  }
  if (pct <= -3) {
    return { bg: "bg-rose-600/85", border: "border-rose-300/60" };
  }
  if (pct <= -1.5) {
    return { bg: "bg-rose-700/80", border: "border-rose-400/50" };
  }
  if (pct <= -0.4) {
    return { bg: "bg-rose-800/75", border: "border-rose-500/40" };
  }
  if (pct < -0.02) {
    return { bg: "bg-rose-950/85", border: "border-rose-800/50" };
  }
  return { bg: "bg-slate-700/80", border: "border-slate-500/40" };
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
  tiles,
  loading,
  heightClass = "h-[430px] sm:h-[500px]",
  onSelectTile,
}: {
  title: string;
  badge: string;
  tiles: HeatmapTileInput[];
  loading: boolean;
  heightClass?: string;
  onSelectTile: (tile: HeatmapTileInput) => void;
}) {
  const [hovered, setHovered] = useState<HeatmapTileInput | null>(null);

  const sectorGroups = useMemo(() => {
    const bySec = new Map<string, HeatmapTileInput[]>();
    for (const t of tiles) {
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
      const headerPx = Math.min(24, Math.max(18, outer.h * 0.14));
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
  }, [tiles]);

  const gainers = tiles.filter((t) => t.percentChange > 0).length;
  const losers = tiles.filter((t) => t.percentChange < 0).length;

  return (
    <div className="rounded-2xl border border-slate-800 bg-[var(--mtk-panel)] p-4">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="text-base font-bold text-white sm:text-lg">{title}</h3>
          <span className="rounded-full border border-slate-700 bg-[var(--mtk-control)] px-2.5 py-0.5 text-[10px] font-semibold text-slate-300">
            {badge}
          </span>
        </div>

        <div className="flex items-center gap-3 text-xs font-semibold">
          <span className="text-emerald-400">▲ {gainers} Adv</span>
          <span className="text-rose-400">▼ {losers} Dec</span>
        </div>
      </div>

      {/* Live Hover Inspector Bar */}
      <div className="mb-3 flex min-h-[34px] flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-800 bg-[var(--mtk-inset)] px-3 py-1.5 text-xs">
        {hovered ? (
          <>
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-bold text-white">{hovered.symbol}</span>
              <span className="text-slate-400">{hovered.name}</span>
              <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-300">
                {hovered.sector}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-3 tabular-nums">
              <span className="font-bold text-white">
                {hovered.priceDisplay}
              </span>
              <span
                className={`font-bold ${
                  hovered.percentChange >= 0
                    ? "text-emerald-400"
                    : "text-rose-400"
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
              <span className="hidden text-[10px] text-cyan-300 sm:inline">
                Click to open chart →
              </span>
            </div>
          </>
        ) : (
          <span className="text-slate-400">
            Hover any block for full details · Click any stock tile to open its
            live chart
          </span>
        )}
      </div>

      {/* Treemap Canvas */}
      {loading && tiles.length === 0 ? (
        <div
          className={`${heightClass} w-full animate-pulse rounded-xl border border-slate-800 bg-[var(--mtk-inset)]`}
        />
      ) : tiles.length === 0 ? (
        <div
          className={`flex ${heightClass} w-full items-center justify-center rounded-xl border border-slate-800 bg-[var(--mtk-inset)] text-sm text-slate-400`}
        >
          No heatmap data matched the selected filter.
        </div>
      ) : (
        <div
          onMouseLeave={() => setHovered(null)}
          className={`relative ${heightClass} w-full overflow-hidden rounded-xl border border-slate-800 bg-[#04070d]`}
        >
          {sectorGroups.map((group) => {
            const gLeft = (group.rect.x / CANVAS_W) * 100;
            const gTop = (group.rect.y / CANVAS_H) * 100;
            const gW = (group.rect.w / CANVAS_W) * 100;
            const gH = (group.rect.h / CANVAS_H) * 100;
            const headerH = (group.headerPx / group.rect.h) * 100;

            return (
              <div
                key={group.sector}
                style={{
                  left: `${gLeft}%`,
                  top: `${gTop}%`,
                  width: `${gW}%`,
                  height: `${gH}%`,
                }}
                className="absolute border border-slate-900/95 bg-slate-950/90"
              >
                {/* Sector Header */}
                <div
                  style={{ height: `${headerH}%` }}
                  className="flex items-center justify-between overflow-hidden border-b border-slate-800/80 bg-slate-900/95 px-1.5 text-[10px] font-bold"
                >
                  <span className="truncate text-slate-200">{group.sector}</span>
                  {gW > 14 && (
                    <span
                      className={`ml-1 shrink-0 tabular-nums ${
                        group.avgPct >= 0 ? "text-emerald-400" : "text-rose-400"
                      }`}
                    >
                      {group.avgPct >= 0 ? "+" : ""}
                      {group.avgPct.toFixed(1)}%
                    </span>
                  )}
                </div>

                {/* Inner Stock Tiles */}
                {group.children.map((cell) => {
                  const t = cell.item;
                  const cLeft = (cell.x / group.rect.w) * 100;
                  const cTop = (cell.y / group.rect.h) * 100;
                  const cW = (cell.w / group.rect.w) * 100;
                  const cH = (cell.h / group.rect.h) * 100;

                  // Canvas percentage size thresholds for crisp text density
                  const absW = (cell.w / CANVAS_W) * 100;
                  const absH = (cell.h / CANVAS_H) * 100;
                  const showSymbol = absW >= 4.2 && absH >= 5.5;
                  const showPct = absW >= 5.5 && absH >= 9;
                  const showPrice = absW >= 10 && absH >= 15;
                  const { bg, border } = getHeatStyle(t.percentChange);

                  return (
                    <button
                      key={t.id}
                      type="button"
                      onMouseEnter={() => setHovered(t)}
                      onFocus={() => setHovered(t)}
                      onClick={() => onSelectTile(t)}
                      title={`${t.symbol} (${t.name}): ${t.priceDisplay} (${
                        t.percentChange >= 0 ? "+" : ""
                      }${t.percentChange.toFixed(2)}%)`}
                      style={{
                        left: `${cLeft}%`,
                        top: `${cTop}%`,
                        width: `${cW}%`,
                        height: `${cH}%`,
                      }}
                      className="group absolute p-[1px] focus:z-20 focus:outline-none"
                    >
                      <div
                        className={`flex h-full w-full flex-col items-center justify-center overflow-hidden rounded-[3px] border px-1 text-center transition duration-150 group-hover:brightness-125 group-hover:ring-1 group-hover:ring-white/80 ${bg} ${border}`}
                      >
                        {showSymbol && (
                          <span
                            className={`max-w-full truncate font-extrabold leading-tight tracking-tight text-white drop-shadow-sm ${
                              absW >= 13 && absH >= 16
                                ? "text-sm sm:text-base"
                                : absW >= 7.5
                                  ? "text-xs"
                                  : "text-[10px]"
                            }`}
                          >
                            {t.symbol}
                          </span>
                        )}
                        {showPct && (
                          <span
                            className={`font-bold tabular-nums leading-tight text-white/95 drop-shadow-sm ${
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
                          <span className="mt-0.5 max-w-full truncate text-[10px] font-medium tabular-nums text-white/80">
                            {t.priceDisplay}
                          </span>
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>
            );
          })}
        </div>
      )}
    </div>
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
    return indiaStocks.map((s) => {
      const mcapCr =
        s.marketCapCr !== null && s.marketCapCr > 0 ? s.marketCapCr : null;
      const mcapLabel =
        mcapCr !== null ? `₹${mcapCr.toLocaleString("en-IN")} Cr` : "";
      return {
        id: `india:${s.symbol}`,
        symbol: s.symbol,
        name: s.name,
        sector: s.sector || "NSE Leaders",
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
      };
    });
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
    <section id="heatmaps" className="mb-14 scroll-mt-24">
      <div className="mb-5 flex flex-wrap items-end justify-between gap-4">
        <div>
          <span className="inline-flex items-center gap-1.5 rounded-full border border-cyan-500/40 bg-cyan-500/10 px-3 py-0.5 text-[11px] font-bold uppercase tracking-wider text-cyan-300">
            US (TradingView) + India NIFTY 50 (Angel One)
          </span>
          <h2 className="mt-1.5 text-2xl font-bold text-white sm:text-3xl">
            Market Heatmaps — US &amp; India
          </h2>
          <p className="mt-1 text-sm text-slate-400">
            Sector-grouped performance treemap weighted by market cap. Click any
            tile to inspect its chart.
          </p>
        </div>

        {/* Color Scale Legend */}
        <div className="flex items-center gap-1.5 rounded-lg border border-slate-800 bg-[var(--mtk-control)] px-3 py-1.5 text-[10px] font-bold text-slate-200">
          <span className="text-slate-400">Scale:</span>
          <span className="rounded bg-rose-600/85 px-1.5 py-0.5">-3%+</span>
          <span className="rounded bg-rose-800/75 px-1.5 py-0.5">-1%</span>
          <span className="rounded bg-slate-700/80 px-1.5 py-0.5">0%</span>
          <span className="rounded bg-emerald-700/75 px-1.5 py-0.5">+1%</span>
          <span className="rounded bg-emerald-500/85 px-1.5 py-0.5">+3%+</span>
        </div>
      </div>

      {/* Controls Strip */}
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-800 bg-[var(--mtk-well)] p-3">
        <div className="flex flex-wrap items-center gap-1.5">
          {(
            [
              { id: "both", label: "Both Markets" },
              { id: "india", label: `India NIFTY 50 (${indiaTiles.length})` },
              { id: "us", label: `US Market (${usTiles.length})` },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setMarketView(tab.id)}
              className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                marketView === tab.id
                  ? "bg-gradient-to-r from-cyan-400 to-emerald-400 text-slate-950 shadow-sm"
                  : "border border-slate-700 bg-[var(--mtk-control)] text-slate-300 hover:border-cyan-400/60"
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-1 rounded-lg border border-slate-800 bg-[var(--mtk-inset)] p-1">
          <span className="px-2 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
            Box Size:
          </span>
          {(
            [
              { id: "mcap", label: "Market Cap" },
              { id: "equal", label: "Equal" },
            ] as const
          ).map((mode) => (
            <button
              key={mode.id}
              type="button"
              onClick={() => setSizingMode(mode.id)}
              className={`rounded-md px-2.5 py-1 text-xs font-semibold transition ${
                sizingMode === mode.id
                  ? "bg-cyan-400 text-slate-950"
                  : "text-slate-300 hover:text-white"
              }`}
            >
              {mode.label}
            </button>
          ))}
        </div>
      </div>

      {/* Treemap Boards */}
      <div className="space-y-6">
        {(marketView === "both" || marketView === "india") && (
          <HeatmapBoard
            title="India Market Heatmap (NIFTY 50)"
            badge="Angel One SmartAPI · NSE"
            tiles={indiaTiles}
            loading={indiaLoading}
            heightClass="h-[460px] sm:h-[540px]"
            onSelectTile={handleSelectTile}
          />
        )}

        {(marketView === "both" || marketView === "us") && (
          <HeatmapBoard
            title="US Market Heatmap (NASDAQ & NYSE)"
            badge="TradingView Live Quotes"
            tiles={usTiles}
            loading={usLoading}
            heightClass="h-[380px] sm:h-[440px]"
            onSelectTile={handleSelectTile}
          />
        )}
      </div>
    </section>
  );
}
