"use client";

import React, { useMemo } from "react";

export type TopMoverItem = {
  symbol: string;
  name: string;
  priceText: string;
  percentChange: number;
  chartSymbol: string;
};

type TopMoversStripProps = {
  marketLabel: string;
  items: TopMoverItem[];
  selectedChartSymbol?: string;
  onSelectChartSymbol: (chartSymbol: string) => void;
};

type PanelConfig = {
  id: "high" | "loss";
  badgeText: string;
  list: TopMoverItem[];
  cardClass: string;
  glowGradient: string;
  headerBorder: string;
  badgeClass: string;
  rankClass: string;
  selectedClass: string;
  hoverClass: string;
};

export default function TopMoversStrip({
  marketLabel,
  items,
  selectedChartSymbol,
  onSelectChartSymbol,
}: TopMoversStripProps) {
  const { topHigh, topLoss } = useMemo(() => {
    const valid = items.filter((item) => Number.isFinite(item.percentChange));
    if (valid.length === 0) {
      return { topHigh: [] as TopMoverItem[], topLoss: [] as TopMoverItem[] };
    }

    const desc = [...valid].sort((a, b) => b.percentChange - a.percentChange);
    const highList = desc.slice(0, 5);
    const highSet = new Set(highList.map((i) => i.symbol));

    // Avoid repeating the same symbol in both cards when >= 10 items are loaded
    const ascPool =
      valid.length >= 10
        ? valid.filter((item) => !highSet.has(item.symbol))
        : valid;
    const lossList = [...ascPool]
      .sort((a, b) => a.percentChange - b.percentChange)
      .slice(0, 5);

    return { topHigh: highList, topLoss: lossList };
  }, [items]);

  if (topHigh.length === 0 && topLoss.length === 0) {
    return null;
  }

  const panels: PanelConfig[] = [
    {
      id: "high",
      badgeText: "▲ Top 5 High",
      list: topHigh,
      cardClass:
        "border-emerald-500/30 shadow-[0_0_28px_rgba(16,185,129,0.09)]",
      glowGradient:
        "radial-gradient(ellipse 70% 60% at 10% 0%, rgba(16, 185, 129, 0.14), transparent 65%)",
      headerBorder: "border-emerald-500/15",
      badgeClass:
        "border-emerald-400/40 bg-emerald-500/15 text-emerald-300",
      rankClass: "bg-emerald-500/15 text-emerald-300",
      selectedClass: "border-emerald-400/60 bg-emerald-500/15",
      hoverClass: "hover:border-emerald-500/40 hover:bg-emerald-500/5",
    },
    {
      id: "loss",
      badgeText: "▼ Top 5 Loss",
      list: topLoss,
      cardClass:
        "border-rose-500/30 shadow-[0_0_28px_rgba(244,63,94,0.09)]",
      glowGradient:
        "radial-gradient(ellipse 70% 60% at 90% 0%, rgba(244, 63, 94, 0.14), transparent 65%)",
      headerBorder: "border-rose-500/15",
      badgeClass: "border-rose-400/40 bg-rose-500/15 text-rose-300",
      rankClass: "bg-rose-500/15 text-rose-300",
      selectedClass: "border-rose-400/60 bg-rose-500/15",
      hoverClass: "hover:border-rose-500/40 hover:bg-rose-500/5",
    },
  ];

  return (
    <div className="mt-6 grid grid-cols-1 gap-4 lg:grid-cols-2">
      {panels.map((panel) => (
        <div
          key={panel.id}
          className={`relative overflow-hidden rounded-2xl border bg-[var(--mtk-panel)] p-4 ${panel.cardClass}`}
        >
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0"
            style={{ backgroundImage: panel.glowGradient }}
          />
          <div className="relative z-10">
            <div
              className={`mb-3 flex items-center justify-between gap-2 border-b pb-2.5 ${panel.headerBorder}`}
            >
              <div className="flex items-center gap-2">
                <span
                  className={`inline-flex h-6 items-center rounded-full border px-2.5 text-[11px] font-bold uppercase tracking-wider ${panel.badgeClass}`}
                >
                  {panel.badgeText}
                </span>
                <span className="text-xs font-medium text-slate-400">
                  {marketLabel}
                </span>
              </div>
              <span className="text-[11px] text-slate-500">Click to chart</span>
            </div>

            <div className="space-y-1.5">
              {panel.list.map((item, idx) => {
                const isSelected = selectedChartSymbol === item.chartSymbol;
                const isPositive = item.percentChange >= 0;
                return (
                  <button
                    key={`${panel.id}-${item.symbol}`}
                    type="button"
                    onClick={() => onSelectChartSymbol(item.chartSymbol)}
                    className={`flex w-full items-center justify-between gap-3 rounded-xl border px-3 py-2 text-left transition ${
                      isSelected
                        ? panel.selectedClass
                        : `border-slate-800/80 bg-[var(--mtk-inset)]/80 ${panel.hoverClass}`
                    }`}
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <span
                        className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-md font-mono text-[11px] font-bold ${panel.rankClass}`}
                      >
                        {idx + 1}
                      </span>
                      <span className="shrink-0 text-sm font-bold text-white">
                        {item.symbol}
                      </span>
                      <span className="truncate text-xs text-slate-400">
                        {item.name}
                      </span>
                    </div>

                    <div className="flex shrink-0 items-center gap-2.5">
                      <span className="font-mono text-xs font-semibold text-slate-200">
                        {item.priceText}
                      </span>
                      <span
                        className={`min-w-[66px] rounded-lg px-2 py-0.5 text-right font-mono text-xs font-bold ${
                          isPositive
                            ? "bg-emerald-500/15 text-emerald-300"
                            : "bg-rose-500/15 text-rose-300"
                        }`}
                      >
                        {isPositive ? "+" : ""}
                        {item.percentChange.toFixed(2)}%
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}
