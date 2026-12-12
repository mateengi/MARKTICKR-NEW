"use client";

import React, { useMemo, useState } from "react";
import { motion } from "framer-motion";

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

export default function TopMoversStrip({
  marketLabel,
  items,
  selectedChartSymbol,
  onSelectChartSymbol,
}: TopMoversStripProps) {
  const [activeTab, setActiveTab] = useState<"high" | "loss">("high");

  const { topGains, topLoss } = useMemo(() => {
    const valid = items.filter((item) => Number.isFinite(item.percentChange));
    if (valid.length === 0) {
      return { topGains: [] as TopMoverItem[], topLoss: [] as TopMoverItem[] };
    }

    const gainsList = [...valid]
      .filter((item) => item.percentChange > 0)
      .sort((a, b) => b.percentChange - a.percentChange)
      .slice(0, 5);

    const lossList = [...valid]
      .filter((item) => item.percentChange < 0)
      .sort((a, b) => a.percentChange - b.percentChange)
      .slice(0, 5);

    return { topGains: gainsList, topLoss: lossList };
  }, [items]);

  if (items.length === 0) {
    return null;
  }

  const isHigh = activeTab === "high";
  const activeList = isHigh ? topGains : topLoss;
  const tabIdSlug = marketLabel.toLowerCase().replace(/[^a-z0-9]+/g, "-");

  return (
    <div className="mt-4">
      <div
        className={`relative overflow-hidden rounded-2xl border bg-[var(--mtk-panel)]/95 p-4 backdrop-blur-md transition-colors duration-300 ${
          isHigh
            ? "border-emerald-500/30 shadow-[0_0_28px_rgba(16,185,129,0.1)]"
            : "border-rose-500/30 shadow-[0_0_28px_rgba(244,63,94,0.1)]"
        }`}
      >
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0"
          style={{
            backgroundImage: isHigh
              ? "radial-gradient(ellipse 65% 60% at 15% 0%, rgba(16, 185, 129, 0.14), transparent 65%)"
              : "radial-gradient(ellipse 65% 60% at 85% 0%, rgba(244, 63, 94, 0.14), transparent 65%)",
          }}
        />

        <div className="relative z-10">
          {/* Header with One-Card Toggle */}
          <div
            className={`mb-3 flex flex-wrap items-center justify-between gap-3 border-b pb-2.5 ${
              isHigh ? "border-emerald-500/15" : "border-rose-500/15"
            }`}
          >
            <div className="flex items-center gap-2">
              <span className="text-xs font-bold uppercase tracking-wider text-slate-200">
                Top 5 Movers
              </span>
              <span className="rounded-full border border-slate-700/80 bg-[var(--mtk-inset)] px-2 py-0.5 text-[11px] font-medium text-slate-400">
                {marketLabel}
              </span>
              <span className="hidden text-[11px] text-slate-500 sm:inline">
                Click row to view chart
              </span>
            </div>

            <div className="flex items-center rounded-xl border border-slate-800 bg-[var(--mtk-inset)] p-1">
              {(
                [
                  { id: "high", label: "▲ Top 5 Gains" },
                  { id: "loss", label: "▼ Top 5 Loss" },
                ] as const
              ).map((tab) => {
                const selected = activeTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setActiveTab(tab.id)}
                    className={`relative rounded-lg px-3 py-1 text-xs font-bold uppercase tracking-wide transition ${
                      selected
                        ? tab.id === "high"
                          ? "text-emerald-200"
                          : "text-rose-200"
                        : "text-slate-400 hover:text-slate-200"
                    }`}
                  >
                    {selected && (
                      <motion.span
                        layoutId={`moversPill-${tabIdSlug}`}
                        transition={{
                          type: "spring",
                          stiffness: 420,
                          damping: 34,
                        }}
                        className={`absolute inset-0 rounded-lg border ${
                          tab.id === "high"
                            ? "border-emerald-400/55 bg-emerald-500/20 shadow-[0_0_12px_rgba(16,185,129,0.22)]"
                            : "border-rose-400/55 bg-rose-500/20 shadow-[0_0_12px_rgba(244,63,94,0.22)]"
                        }`}
                      />
                    )}
                    <span className="relative z-10">{tab.label}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Selected Movers List */}
          <div className="space-y-1.5">
            {activeList.length === 0 && (
              <div className="rounded-xl border border-slate-800/80 bg-[var(--mtk-inset)]/70 px-4 py-4 text-center text-xs text-slate-400">
                {isHigh
                  ? `No positive gainers in tracked ${marketLabel} right now.`
                  : `No declining losers in tracked ${marketLabel} right now.`}
              </div>
            )}
            {activeList.map((item, idx) => {
              const isSelected = selectedChartSymbol === item.chartSymbol;
              const isPositive = item.percentChange >= 0;
              return (
                <button
                  key={`${activeTab}-${item.chartSymbol}`}
                  type="button"
                  onClick={() => onSelectChartSymbol(item.chartSymbol)}
                  className={`flex w-full items-center justify-between gap-3 rounded-xl border px-3 py-2 text-left transition ${
                    isSelected
                      ? isHigh
                        ? "border-emerald-400/60 bg-emerald-500/15"
                        : "border-rose-400/60 bg-rose-500/15"
                      : `border-slate-800/80 bg-[var(--mtk-inset)]/80 ${
                          isHigh
                            ? "hover:border-emerald-500/40 hover:bg-emerald-500/5"
                            : "hover:border-rose-500/40 hover:bg-rose-500/5"
                        }`
                  }`}
                >
                  <div className="flex min-w-0 items-center gap-2.5">
                    <span
                      className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-md font-mono text-[11px] font-bold ${
                        isHigh
                          ? "bg-emerald-500/15 text-emerald-300"
                          : "bg-rose-500/15 text-rose-300"
                      }`}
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
    </div>
  );
}
