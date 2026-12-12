"use client";

import { motion, useReducedMotion } from "framer-motion";
import { useMemo, useState } from "react";
import {
  computeDcfModel,
  type DcfDrivers,
  type QuantAnalysis,
} from "@/lib/dcfMath";

type AnalystQuantSuiteProps = {
  quant: QuantAnalysis;
  displayCurrency?: string;
  currencyRate?: number;
  currencySymbol?: string;
  inrPerUsd?: number;
};

type GaugeSegment = {
  label: string;
  minLabel: string;
  startAngle: number;
  endAngle: number;
  color: string;
};

// Semicircular segmented arc (-90 deg = left / 300, +90 deg = right / 850)
const GAUGE_SEGMENTS: GaugeSegment[] = [
  {
    label: "Poor",
    minLabel: "300",
    startAngle: -108,
    endAngle: -66,
    color: "#db2777",
  },
  {
    label: "Fair",
    minLabel: "580",
    startAngle: -64,
    endAngle: -22,
    color: "#ec4899",
  },
  {
    label: "Good",
    minLabel: "700",
    startAngle: -20,
    endAngle: 20,
    color: "#f59e0b",
  },
  {
    label: "Very Good",
    minLabel: "750",
    startAngle: 22,
    endAngle: 64,
    color: "#84cc16",
  },
  {
    label: "Excellent",
    minLabel: "850",
    startAngle: 66,
    endAngle: 108,
    color: "#22c55e",
  },
];

function polarToCartesian(cx: number, cy: number, r: number, angleDeg: number) {
  const rad = ((angleDeg - 90) * Math.PI) / 180;
  return {
    x: cx + r * Math.cos(rad),
    y: cy + r * Math.sin(rad),
  };
}

function describeArcWedge(
  cx: number,
  cy: number,
  rInner: number,
  rOuter: number,
  startAngle: number,
  endAngle: number
) {
  const p1 = polarToCartesian(cx, cy, rOuter, startAngle);
  const p2 = polarToCartesian(cx, cy, rOuter, endAngle);
  const p3 = polarToCartesian(cx, cy, rInner, endAngle);
  const p4 = polarToCartesian(cx, cy, rInner, startAngle);
  const largeArc = endAngle - startAngle > 180 ? 1 : 0;

  return [
    `M ${p1.x.toFixed(2)} ${p1.y.toFixed(2)}`,
    `A ${rOuter} ${rOuter} 0 ${largeArc} 1 ${p2.x.toFixed(2)} ${p2.y.toFixed(2)}`,
    `L ${p3.x.toFixed(2)} ${p3.y.toFixed(2)}`,
    `A ${rInner} ${rInner} 0 ${largeArc} 0 ${p4.x.toFixed(2)} ${p4.y.toFixed(2)}`,
    "Z",
  ].join(" ");
}

function scoreToAngle(score: number): number {
  const clamped = Math.max(300, Math.min(850, score));
  // Piecewise linear across the 5 gauge bands for visual fidelity
  if (clamped <= 580) {
    return -108 + ((clamped - 300) / (580 - 300)) * 42;
  }
  if (clamped <= 700) {
    return -64 + ((clamped - 580) / (700 - 580)) * 42;
  }
  if (clamped <= 750) {
    return -20 + ((clamped - 700) / (750 - 700)) * 40;
  }
  if (clamped <= 800) {
    return 22 + ((clamped - 750) / (800 - 750)) * 42;
  }
  return 66 + ((clamped - 800) / (850 - 800)) * 42;
}

// Semicircular segmented arc for Bullish/Bearish Verdict (0 = Strong Bear -> 100 = Strong Bull)
const SENTIMENT_GAUGE_SEGMENTS: GaugeSegment[] = [
  {
    label: "Strong Bear",
    minLabel: "0",
    startAngle: -108,
    endAngle: -66,
    color: "#e11d48",
  },
  {
    label: "Bearish",
    minLabel: "20",
    startAngle: -64,
    endAngle: -22,
    color: "#fb7185",
  },
  {
    label: "Neutral",
    minLabel: "50",
    startAngle: -20,
    endAngle: 20,
    color: "#f59e0b",
  },
  {
    label: "Bullish",
    minLabel: "75",
    startAngle: 22,
    endAngle: 64,
    color: "#84cc16",
  },
  {
    label: "Strong Bull",
    minLabel: "100",
    startAngle: 66,
    endAngle: 108,
    color: "#22c55e",
  },
];

function sentimentToAngle(score: number): number {
  const clamped = Math.max(0, Math.min(100, score));
  if (clamped <= 20) return -108 + (clamped / 20) * 42;
  if (clamped <= 40) return -64 + ((clamped - 20) / 20) * 42;
  if (clamped <= 60) return -20 + ((clamped - 40) / 20) * 40;
  if (clamped <= 80) return 22 + ((clamped - 60) / 20) * 42;
  return 66 + ((clamped - 80) / 20) * 42;
}

type SemicircularGaugeProps = {
  segments: GaugeSegment[];
  needleAngle: number;
  reduceMotion: boolean | null;
  ariaLabel: string;
  transitionDelay?: number;
};

function SemicircularGauge({
  segments,
  needleAngle,
  reduceMotion,
  ariaLabel,
  transitionDelay = 0.1,
}: SemicircularGaugeProps) {
  return (
    <svg
      viewBox="0 0 360 228"
      className="h-auto w-full overflow-visible"
      aria-label={ariaLabel}
    >
      {segments.map((seg) => {
        const midAngle = (seg.startAngle + seg.endAngle) / 2;
        const pos = polarToCartesian(180, 172, 112, midAngle);

        return (
          <g key={seg.label}>
            <path
              d={describeArcWedge(180, 172, 74, 150, seg.startAngle, seg.endAngle)}
              fill={seg.color}
              opacity={0.92}
            />
            <text
              x={pos.x}
              y={pos.y - 8}
              textAnchor="middle"
              dominantBaseline="middle"
              fill="#ffffff"
              fontSize="9.5"
              fontWeight="600"
            >
              {seg.label}
            </text>
            <text
              x={pos.x}
              y={pos.y + 10}
              textAnchor="middle"
              dominantBaseline="middle"
              fill="#ffffff"
              fontSize="14"
              fontWeight="800"
            >
              {seg.minLabel}
            </text>
          </g>
        );
      })}

      {/* Animated Needle */}
      <motion.g
        initial={reduceMotion ? { rotate: needleAngle } : { rotate: -108 }}
        animate={{ rotate: needleAngle }}
        transition={{
          duration: 1.0,
          delay: transitionDelay,
          ease: [0.22, 1, 0.36, 1],
        }}
        style={{ transformOrigin: "180px 172px" }}
      >
        <polygon points="174,172 180,108 186,172" fill="#e2e8f0" />
        <circle cx="180" cy="172" r="10" fill="#e2e8f0" />
        <circle cx="180" cy="172" r="4.5" fill="var(--mtk-inset)" />
      </motion.g>
    </svg>
  );
}

function formatMoney(
  usdValue: number,
  rate: number,
  symbol: string,
  currency: string,
  decimals = 2
): string {
  const converted = usdValue * rate;
  const prefix = symbol.length > 2 ? `${symbol} ` : symbol;
  const abs = Math.abs(converted);
  const d =
    abs === 0
      ? decimals
      : abs < 1
        ? 4
        : currency === "JPY" && abs >= 100
          ? 0
          : decimals;
  return `${prefix}${converted.toLocaleString("en-US", {
    minimumFractionDigits: d,
    maximumFractionDigits: d,
  })}`;
}

export default function AnalystQuantSuite({
  quant,
  displayCurrency = "USD",
  currencyRate: rawCurrencyRate = 1,
  currencySymbol = "$",
  inrPerUsd = 85,
}: AnalystQuantSuiteProps) {
  const currencyRate =
    quant.currency === "INR"
      ? displayCurrency === "INR"
        ? 1
        : rawCurrencyRate / Math.max(1, inrPerUsd)
      : rawCurrencyRate;
  const reduceMotion = useReducedMotion();
  const [drivers, setDrivers] = useState<DcfDrivers>(quant.dcfDrivers);
  const [activeTab, setActiveTab] = useState<
    "all" | "outlook" | "risk" | "dcf" | "montecarlo"
  >("all");

  const dcf = useMemo(() => computeDcfModel(drivers), [drivers]);
  const needleAngle = scoreToAngle(quant.riskModel.score);
  const maxBucketPct = Math.max(
    1,
    ...quant.monteCarlo.buckets.map((b) => b.pct)
  );

  const upsidePct =
    quant.spotPrice > 0 && dcf.impliedSharePrice > 0
      ? ((dcf.impliedSharePrice - quant.spotPrice) / quant.spotPrice) * 100
      : 0;

  const verdict = quant.verdict;
  const dayPred = quant.dailyPrediction;
  const giants = quant.giantsConsensus;

  const totalStreetBuy = giants.strongBuy + giants.buy;
  const totalStreetSell = giants.sell + giants.strongSell;
  const totalStreetCount = Math.max(
    1,
    totalStreetBuy + giants.hold + totalStreetSell
  );
  const buySharePct = (totalStreetBuy / totalStreetCount) * 100;
  const holdSharePct = (giants.hold / totalStreetCount) * 100;
  const sellSharePct = (totalStreetSell / totalStreetCount) * 100;

  const dayRangeSpan = Math.max(
    1e-6,
    dayPred.projectedHigh - dayPred.projectedLow
  );
  const spotInDayRangePct = Math.max(
    5,
    Math.min(
      95,
      ((quant.spotPrice - dayPred.projectedLow) / dayRangeSpan) * 100
    )
  );

  const targetUpsidePct =
    giants.targetMean && quant.spotPrice > 0
      ? ((giants.targetMean - quant.spotPrice) / quant.spotPrice) * 100
      : null;

  const sentimentNeedleAngle = sentimentToAngle(verdict.sentimentScore);
  const cardMotion = (delay: number) =>
    reduceMotion
      ? {}
      : {
          initial: { opacity: 0, y: 18, scale: 0.985 },
          animate: { opacity: 1, y: 0, scale: 1 },
          transition: { duration: 0.45, delay, ease: [0.22, 1, 0.36, 1] as const },
        };

  return (
    <div className="mt-6 space-y-5">
      {/* Header & Section Tabs */}
      <motion.div
        {...cardMotion(0)}
        className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-blue-500/30 bg-[var(--mtk-inset)] px-4 py-3"
      >
        <div>
          <p className="text-xs font-semibold uppercase tracking-wider text-sky-300">
            Quantitative Valuation &amp; Risk Engine · {quant.displayName} (
            {quant.symbol})
          </p>
          <p className="mt-0.5 text-xs text-slate-400">
            Spot:{" "}
            <span className="font-semibold text-white">
              {formatMoney(
                quant.spotPrice,
                currencyRate,
                currencySymbol,
                displayCurrency
              )}
            </span>{" "}
            · 1Y Return:{" "}
            <span
              className={
                quant.oneYearReturnPct >= 0
                  ? "text-emerald-400"
                  : "text-rose-400"
              }
            >
              {quant.oneYearReturnPct >= 0 ? "+" : ""}
              {quant.oneYearReturnPct.toFixed(2)}%
            </span>{" "}
            · Vol: {quant.annualizedVolPct.toFixed(1)}% · Excess Kurtosis:{" "}
            <span className="text-amber-300">
              {quant.excessKurtosis.toFixed(2)}
            </span>
          </p>
        </div>

        <div className="flex flex-wrap gap-1.5">
          {(
            [
              { id: "all", label: "Full Suite" },
              { id: "outlook", label: "Verdict, Day & Giants" },
              { id: "risk", label: "Credit & Risk Gauge" },
              { id: "dcf", label: "3-Statement + DCF" },
              { id: "montecarlo", label: "Fat-Tail Monte Carlo" },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={`rounded-md px-3 py-1.5 text-xs font-semibold transition ${
                activeTab === tab.id
                  ? "bg-sky-400 text-slate-950"
                  : "border border-slate-700 bg-[var(--mtk-control)] text-slate-300 hover:border-sky-400/60"
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </motion.div>

      {/* 1. FIRST: BULLISH OR BEARISH VERDICT WITH SEMICIRCULAR GAUGE */}
      {(activeTab === "all" || activeTab === "outlook") && (
        <motion.div
          {...cardMotion(0.06)}
          className={`grid gap-5 rounded-xl border p-5 lg:grid-cols-[1.02fr_1.15fr] ${
            verdict.stance === "BULLISH"
              ? "border-emerald-500/40 bg-gradient-to-br from-emerald-950/35 via-[var(--mtk-inset)] to-[var(--mtk-inset)]"
              : verdict.stance === "BEARISH"
                ? "border-rose-500/40 bg-gradient-to-br from-rose-950/35 via-[var(--mtk-inset)] to-[var(--mtk-inset)]"
                : "border-amber-500/40 bg-gradient-to-br from-amber-950/25 via-[var(--mtk-inset)] to-[var(--mtk-inset)]"
          }`}
        >
          {/* Left: Bullish / Bearish Semicircular Gauge */}
          <div className="flex flex-col items-center justify-between">
            <div className="flex w-full items-center justify-between">
              <div className="flex items-center gap-2">
                <span
                  className={`inline-flex h-6 w-6 items-center justify-center rounded-full text-xs font-bold ${
                    verdict.stance === "BULLISH"
                      ? "bg-emerald-500/20 text-emerald-300"
                      : verdict.stance === "BEARISH"
                        ? "bg-rose-500/20 text-rose-300"
                        : "bg-amber-500/20 text-amber-300"
                  }`}
                >
                  {verdict.stance === "BULLISH"
                    ? "▲"
                    : verdict.stance === "BEARISH"
                      ? "▼"
                      : "◆"}
                </span>
                <div>
                  <p className="text-[10px] font-semibold uppercase tracking-widest text-slate-400">
                    01 · Market Verdict Meter
                  </p>
                  <h3 className="text-sm font-semibold uppercase tracking-wider text-white">
                    Bullish or Bearish Score
                  </h3>
                </div>
              </div>
              <span className="rounded-full border border-slate-700 bg-[var(--mtk-control)] px-2.5 py-0.5 text-[11px] font-medium text-slate-300">
                Scale 0–100
              </span>
            </div>

            <div className="relative mt-2 w-full max-w-[390px]">
              <SemicircularGauge
                segments={SENTIMENT_GAUGE_SEGMENTS}
                needleAngle={sentimentNeedleAngle}
                reduceMotion={reduceMotion}
                transitionDelay={0.18}
                ariaLabel={`Market verdict ${verdict.stance} (${verdict.sentimentScore} out of 100)`}
              />

              <div className="-mt-4 w-full text-center">
                <p className="text-3xl font-extrabold text-white">
                  {verdict.sentimentScore}
                  <span className="text-lg font-bold text-slate-400">/100</span>{" "}
                  <span
                    className={`text-base font-bold ${
                      verdict.stance === "BULLISH"
                        ? "text-emerald-400"
                        : verdict.stance === "BEARISH"
                          ? "text-rose-400"
                          : "text-amber-300"
                    }`}
                  >
                    · {verdict.sentimentBand}
                  </span>
                </p>
                <div className="mt-3 grid grid-cols-2 gap-2 text-left">
                  <div className="rounded-lg border border-slate-800 bg-[var(--mtk-panel)] px-3 py-2">
                    <p className="text-[10px] font-medium uppercase tracking-wider text-slate-400">
                      Overall Direction
                    </p>
                    <p
                      className={`mt-0.5 text-sm font-extrabold ${
                        verdict.stance === "BULLISH"
                          ? "text-emerald-300"
                          : verdict.stance === "BEARISH"
                            ? "text-rose-300"
                            : "text-amber-300"
                      }`}
                    >
                      {verdict.stance}
                    </p>
                  </div>
                  <div className="rounded-lg border border-slate-800 bg-[var(--mtk-panel)] px-3 py-2">
                    <p className="text-[10px] font-medium uppercase tracking-wider text-slate-400">
                      Signal Conviction
                    </p>
                    <p className="mt-0.5 text-sm font-extrabold text-cyan-300">
                      {verdict.convictionPct}% Confidence
                    </p>
                  </div>
                </div>
              </div>
            </div>
          </div>

          {/* Right: Plain-English Takeaway & 5-Signal Scorecard */}
          <div className="flex flex-col justify-between rounded-xl border border-slate-800/80 bg-[var(--mtk-panel)]/90 p-4">
            <div>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs font-semibold uppercase tracking-wider text-cyan-300">
                  Simple Summary — Why This Verdict?
                </p>
                <span
                  className={`inline-flex items-center gap-1 rounded-full px-3 py-0.5 text-[11px] font-extrabold ${
                    verdict.stance === "BULLISH"
                      ? "bg-emerald-500/20 text-emerald-300 ring-1 ring-emerald-400/50"
                      : verdict.stance === "BEARISH"
                        ? "bg-rose-500/20 text-rose-300 ring-1 ring-rose-400/50"
                        : "bg-amber-500/20 text-amber-300 ring-1 ring-amber-400/50"
                  }`}
                >
                  {verdict.stance === "BULLISH"
                    ? "▲ BULLISH"
                    : verdict.stance === "BEARISH"
                      ? "▼ BEARISH"
                      : "◆ NEUTRAL"}
                </span>
              </div>
              <p className="mt-2 text-sm leading-relaxed text-slate-200">
                {verdict.headline}
              </p>

              <div className="mt-4 grid gap-2.5 sm:grid-cols-2">
                {verdict.signals.map((sig, sIdx) => (
                  <motion.div
                    key={sig.label}
                    initial={reduceMotion ? undefined : { opacity: 0, x: -8 }}
                    animate={{ opacity: 1, x: 0 }}
                    transition={{ duration: 0.3, delay: 0.15 + sIdx * 0.05 }}
                    className="rounded-lg border border-slate-800 bg-[var(--mtk-inset)] px-3 py-2"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[10px] font-medium uppercase tracking-wider text-slate-400">
                        {sig.label}
                      </span>
                      <span
                        className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${
                          sig.stance === "Bullish"
                            ? "bg-emerald-500/15 text-emerald-300"
                            : sig.stance === "Bearish"
                              ? "bg-rose-500/15 text-rose-300"
                              : "bg-amber-500/15 text-amber-300"
                        }`}
                      >
                        {sig.stance}
                      </span>
                    </div>
                    <p className="mt-1 truncate text-xs font-semibold text-white">
                      {sig.reading}
                    </p>
                  </motion.div>
                ))}
              </div>
            </div>

            <p className="mt-4 border-t border-slate-800 pt-2.5 text-[11px] text-slate-400">
              Plain-English Guide: Above 60 leans{" "}
              <span className="text-emerald-300">Bullish (positive trend)</span>{" "}
              · 40–60 is <span className="text-amber-300">Neutral (wait &amp; watch)</span>{" "}
              · Below 40 leans <span className="text-rose-300">Bearish (higher downside risk)</span>.
            </p>
          </div>
        </motion.div>
      )}

      {/* 2. SECOND: PREDICTION OF THE DAY & 3. THIRD: BUY & SELL BY BIG GIANTS */}
      {(activeTab === "all" || activeTab === "outlook") && (
        <motion.div
          {...cardMotion(0.16)}
          className="grid gap-5 lg:grid-cols-[1fr_1.15fr]"
        >
          {/* PREDICTION OF THE DAY */}
          <div className="flex flex-col justify-between rounded-xl border border-slate-800 bg-[var(--mtk-inset)] p-5">
            <div>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <p className="text-[10px] font-semibold uppercase tracking-widest text-cyan-400">
                    02 · Intraday Quantitative Outlook
                  </p>
                  <h3 className="mt-0.5 text-sm font-semibold uppercase tracking-wider text-white">
                    Prediction of the Day
                  </h3>
                </div>
                <span
                  className={`rounded-full px-3 py-1 text-xs font-bold ${
                    dayPred.dailyBias === "Bullish Intraday"
                      ? "bg-emerald-500/20 text-emerald-300"
                      : dayPred.dailyBias === "Bearish Pressure"
                        ? "bg-rose-500/20 text-rose-300"
                        : "bg-amber-500/20 text-amber-300"
                  }`}
                >
                  {dayPred.dailyBias}
                </span>
              </div>

              <p className="mt-2.5 text-xs leading-relaxed text-slate-300">
                {dayPred.summary}
              </p>

              {/* Daily 1-Sigma Expected Range Bar */}
              <div className="mt-4 rounded-lg border border-slate-800 bg-[var(--mtk-panel)] p-3.5">
                <div className="mb-2 flex items-center justify-between text-[11px]">
                  <span className="text-slate-400">
                    Projected 1σ Intraday Range (±{dayPred.expectedMovePct}%)
                  </span>
                  <span
                    className={`font-semibold ${
                      dayPred.dayChangePct >= 0
                        ? "text-emerald-400"
                        : "text-rose-400"
                    }`}
                  >
                    Today: {dayPred.dayChangePct >= 0 ? "+" : ""}
                    {dayPred.dayChangePct.toFixed(2)}%
                  </span>
                </div>

                <div className="relative h-2.5 w-full overflow-hidden rounded-full bg-slate-800">
                  <div className="h-full w-full bg-gradient-to-r from-rose-500/70 via-cyan-400/80 to-emerald-400/80" />
                  <motion.div
                    initial={reduceMotion ? { left: `${spotInDayRangePct}%` } : { left: "0%" }}
                    animate={{ left: `${spotInDayRangePct}%` }}
                    transition={{ duration: 0.85, delay: 0.25, ease: "easeOut" }}
                    className="absolute top-0 h-full w-1.5 -translate-x-1/2 rounded bg-white shadow-[0_0_8px_#fff]"
                  />
                </div>

                <div className="mt-2 flex items-center justify-between text-xs font-semibold">
                  <span className="text-rose-300">
                    Low:{" "}
                    {formatMoney(
                      dayPred.projectedLow,
                      currencyRate,
                      currencySymbol,
                      displayCurrency
                    )}
                  </span>
                  <span className="text-white">
                    Spot:{" "}
                    {formatMoney(
                      quant.spotPrice,
                      currencyRate,
                      currencySymbol,
                      displayCurrency
                    )}
                  </span>
                  <span className="text-emerald-300">
                    High:{" "}
                    {formatMoney(
                      dayPred.projectedHigh,
                      currencyRate,
                      currencySymbol,
                      displayCurrency
                    )}
                  </span>
                </div>
              </div>
            </div>

            {/* Key Daily Technical Levels */}
            <div className="mt-4 grid grid-cols-2 gap-2.5 sm:grid-cols-4">
              <div className="rounded-lg border border-slate-800 bg-[var(--mtk-panel)] p-2.5">
                <p className="text-[10px] uppercase tracking-wider text-slate-400">
                  RSI (14D)
                </p>
                <p
                  className={`mt-1 text-sm font-bold ${
                    dayPred.rsi14 >= 70
                      ? "text-amber-300"
                      : dayPred.rsi14 <= 35
                        ? "text-rose-300"
                        : "text-cyan-300"
                  }`}
                >
                  {dayPred.rsi14}
                </p>
              </div>
              <div className="rounded-lg border border-slate-800 bg-[var(--mtk-panel)] p-2.5">
                <p className="text-[10px] uppercase tracking-wider text-slate-400">
                  20D Support
                </p>
                <p className="mt-1 text-sm font-bold text-slate-200">
                  {formatMoney(
                    dayPred.support20D,
                    currencyRate,
                    currencySymbol,
                    displayCurrency
                  )}
                </p>
              </div>
              <div className="rounded-lg border border-slate-800 bg-[var(--mtk-panel)] p-2.5">
                <p className="text-[10px] uppercase tracking-wider text-slate-400">
                  20D Resistance
                </p>
                <p className="mt-1 text-sm font-bold text-slate-200">
                  {formatMoney(
                    dayPred.resistance20D,
                    currencyRate,
                    currencySymbol,
                    displayCurrency
                  )}
                </p>
              </div>
              <div className="rounded-lg border border-slate-800 bg-[var(--mtk-panel)] p-2.5">
                <p className="text-[10px] uppercase tracking-wider text-slate-400">
                  20D / 50D SMA
                </p>
                <p className="mt-1 text-xs font-bold text-slate-200">
                  {formatMoney(
                    dayPred.sma20,
                    currencyRate,
                    currencySymbol,
                    displayCurrency,
                    0
                  )}{" "}
                  /{" "}
                  {formatMoney(
                    dayPred.sma50,
                    currencyRate,
                    currencySymbol,
                    displayCurrency,
                    0
                  )}
                </p>
              </div>
            </div>
          </div>

          {/* BUY & SELL RECOMMENDATIONS BY BIG GIANTS */}
          <div className="rounded-xl border border-slate-800 bg-[var(--mtk-inset)] p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <p className="text-[10px] font-semibold uppercase tracking-widest text-sky-400">
                  03 · Institutional &amp; Wall Street Consensus
                </p>
                <h3 className="mt-0.5 text-sm font-semibold uppercase tracking-wider text-white">
                  Buy &amp; Sell Recommendations by Big Giants
                </h3>
              </div>

              <span
                className={`rounded-full px-3 py-1 text-xs font-extrabold ${
                  giants.consensusLabel.includes("BUY")
                    ? "bg-emerald-500/20 text-emerald-300 ring-1 ring-emerald-400/40"
                    : giants.consensusLabel.includes("SELL")
                      ? "bg-rose-500/20 text-rose-300 ring-1 ring-rose-400/40"
                      : "bg-amber-500/20 text-amber-300 ring-1 ring-amber-400/40"
                }`}
              >
                {giants.consensusLabel} · {giants.totalAnalysts}{" "}
                {giants.hasLiveCoverage ? "Analysts" : "Desks"}
              </span>
            </div>

            {/* Buy / Hold / Sell Distribution Bar */}
            <div className="mt-4 rounded-lg border border-slate-800 bg-[var(--mtk-panel)] p-3">
              <div className="flex h-2.5 w-full overflow-hidden rounded-full bg-slate-800">
                {buySharePct > 0 && (
                  <motion.div
                    initial={reduceMotion ? { width: `${buySharePct}%` } : { width: "0%" }}
                    animate={{ width: `${buySharePct}%` }}
                    transition={{ duration: 0.7, delay: 0.28, ease: "easeOut" }}
                    className="h-full bg-emerald-400"
                  />
                )}
                {holdSharePct > 0 && (
                  <motion.div
                    initial={reduceMotion ? { width: `${holdSharePct}%` } : { width: "0%" }}
                    animate={{ width: `${holdSharePct}%` }}
                    transition={{ duration: 0.7, delay: 0.38, ease: "easeOut" }}
                    className="h-full bg-amber-400"
                  />
                )}
                {sellSharePct > 0 && (
                  <motion.div
                    initial={reduceMotion ? { width: `${sellSharePct}%` } : { width: "0%" }}
                    animate={{ width: `${sellSharePct}%` }}
                    transition={{ duration: 0.7, delay: 0.48, ease: "easeOut" }}
                    className="h-full bg-rose-500"
                  />
                )}
              </div>

              <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="font-semibold text-emerald-300">
                  Buy / Strong Buy: {totalStreetBuy} (
                  {buySharePct.toFixed(0)}%)
                </span>
                <span className="font-semibold text-amber-300">
                  Hold: {giants.hold} ({holdSharePct.toFixed(0)}%)
                </span>
                <span className="font-semibold text-rose-400">
                  Sell / Strong Sell: {totalStreetSell} (
                  {sellSharePct.toFixed(0)}%)
                </span>
              </div>

              {giants.targetMean !== null && (
                <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 border-t border-slate-800 pt-2 text-[11px] text-slate-300">
                  <span>
                    {giants.hasLiveCoverage
                      ? "Wall Street 12M Targets:"
                      : "Monte Carlo IQR Range:"}{" "}
                    Low{" "}
                    <strong className="text-slate-100">
                      {giants.targetLow !== null
                        ? formatMoney(
                            giants.targetLow,
                            currencyRate,
                            currencySymbol,
                            displayCurrency
                          )
                        : "N/A"}
                    </strong>{" "}
                    · Mean{" "}
                    <strong className="text-cyan-300">
                      {formatMoney(
                        giants.targetMean,
                        currencyRate,
                        currencySymbol,
                        displayCurrency
                      )}
                    </strong>{" "}
                    · High{" "}
                    <strong className="text-emerald-300">
                      {giants.targetHigh !== null
                        ? formatMoney(
                            giants.targetHigh,
                            currencyRate,
                            currencySymbol,
                            displayCurrency
                          )
                        : "N/A"}
                    </strong>
                  </span>
                  {targetUpsidePct !== null && (
                    <span
                      className={`font-bold ${
                        targetUpsidePct >= 0
                          ? "text-emerald-400"
                          : "text-rose-400"
                      }`}
                    >
                      {targetUpsidePct >= 0 ? "+" : ""}
                      {targetUpsidePct.toFixed(1)}% vs Spot
                    </span>
                  )}
                </div>
              )}
            </div>

            {/* Individual Firm / Giant Cards */}
            <div className="mt-3 grid gap-2 sm:grid-cols-2">
              {giants.firmCalls.map((call) => (
                <div
                  key={call.firm}
                  className="flex items-center justify-between gap-2 rounded-lg border border-slate-800 bg-[var(--mtk-panel)] px-3 py-2"
                >
                  <div className="min-w-0">
                    <p className="truncate text-xs font-semibold text-white">
                      {call.firm}
                    </p>
                    <p className="truncate text-[11px] text-slate-400">
                      {call.rawGrade} · {call.action} · {call.dateLabel}
                    </p>
                  </div>
                  <span
                    className={`shrink-0 rounded px-2 py-0.5 text-[10px] font-extrabold ${
                      call.ratingBucket === "BUY"
                        ? "bg-emerald-500/20 text-emerald-300"
                        : call.ratingBucket === "SELL"
                          ? "bg-rose-500/20 text-rose-300"
                          : "bg-amber-500/20 text-amber-300"
                    }`}
                  >
                    {call.ratingBucket}
                  </span>
                </div>
              ))}
            </div>

            <p className="mt-2.5 text-[11px] text-slate-500">{giants.note}</p>
          </div>
        </motion.div>
      )}

      {/* 4. CREDIT & GRADIENT-BOOSTED RISK GAUGE */}
      {(activeTab === "all" || activeTab === "risk") && (
        <motion.div
          {...cardMotion(0.24)}
          className="grid gap-5 rounded-xl border border-slate-800 bg-[var(--mtk-inset)] p-5 lg:grid-cols-[1.05fr_1fr]"
        >
          <div className="flex flex-col items-center justify-between">
            <div className="flex w-full items-center justify-between">
              <div className="flex items-center gap-2">
                <span className="inline-flex h-6 w-6 items-center justify-center rounded-full bg-blue-500/20 text-xs font-bold text-sky-300">
                  ◈
                </span>
                <h3 className="text-sm font-semibold uppercase tracking-wider text-slate-200">
                  Credit &amp; Quantitative Risk Score
                </h3>
              </div>
              <span className="rounded-full border border-slate-700 bg-[var(--mtk-control)] px-2.5 py-0.5 text-[11px] font-medium text-slate-300">
                Scale 300–850
              </span>
            </div>

            <div className="relative mt-2 w-full max-w-[390px]">
              <SemicircularGauge
                segments={GAUGE_SEGMENTS}
                needleAngle={needleAngle}
                reduceMotion={reduceMotion}
                transitionDelay={0.3}
                ariaLabel={`Credit and quantitative risk score ${quant.riskModel.score} out of 850 (${quant.riskModel.band})`}
              />

              <div className="-mt-4 w-full text-center">
                <p className="text-3xl font-extrabold text-white">
                  {quant.riskModel.score}{" "}
                  <span className="text-base font-semibold text-sky-300">
                    · {quant.riskModel.band}
                  </span>
                </p>
                <div className="mt-3 grid grid-cols-3 gap-2 text-left">
                  <div className="rounded-lg border border-slate-800 bg-[var(--mtk-panel)] px-2.5 py-2">
                    <p className="text-[10px] font-medium uppercase tracking-wider text-slate-400">
                      1Y Stress Proxy
                    </p>
                    <p className="mt-0.5 text-sm font-bold text-amber-300">
                      {quant.riskModel.pd1YrPct.toFixed(2)}%
                    </p>
                  </div>
                  <div className="rounded-lg border border-slate-800 bg-[var(--mtk-panel)] px-2.5 py-2">
                    <p className="text-[10px] font-medium uppercase tracking-wider text-slate-400">
                      95% Daily VaR
                    </p>
                    <p className="mt-0.5 text-sm font-bold text-rose-300">
                      -{quant.var95Pct.toFixed(2)}%
                    </p>
                  </div>
                  <div className="rounded-lg border border-slate-800 bg-[var(--mtk-panel)] px-2.5 py-2">
                    <p className="text-[10px] font-medium uppercase tracking-wider text-slate-400">
                      95% CVaR
                    </p>
                    <p className="mt-0.5 text-sm font-bold text-rose-400">
                      -{quant.cvar95Pct.toFixed(2)}%
                    </p>
                  </div>
                </div>
              </div>
            </div>
          </div>

          {/* Gradient-Boosted Risk Feature Attributions */}
          <div className="flex flex-col justify-between rounded-xl border border-slate-800/80 bg-[var(--mtk-panel)] p-4">
            <div>
              <p className="text-xs font-semibold uppercase tracking-wider text-cyan-300">
                Gradient-Boosted Risk Factor Attribution
              </p>
              <p className="mt-1 text-xs text-slate-400">
                Additive tree contributions from empirical volatility, drawdown,
                tail kurtosis, trend Sharpe, and liquidity tier.
              </p>

              <div className="mt-4 space-y-3">
                {quant.riskModel.features.map((feat) => {
                  const widthPct = Math.min(
                    100,
                    Math.max(10, (Math.abs(feat.impactPoints) / 95) * 100)
                  );
                  const barColor =
                    feat.status === "positive"
                      ? "bg-emerald-400"
                      : feat.status === "negative"
                        ? "bg-rose-500"
                        : "bg-amber-400";
                  const textColor =
                    feat.status === "positive"
                      ? "text-emerald-300"
                      : feat.status === "negative"
                        ? "text-rose-300"
                        : "text-amber-300";

                  return (
                    <div key={feat.factor}>
                      <div className="mb-1 flex items-center justify-between text-xs">
                        <span className="font-medium text-slate-200">
                          {feat.factor}{" "}
                          <span className="text-slate-400">
                            ({feat.valueLabel})
                          </span>
                        </span>
                        <span className={`font-semibold ${textColor}`}>
                          {feat.impactPoints >= 0 ? "+" : ""}
                          {feat.impactPoints} pts
                        </span>
                      </div>
                      <div className="h-2 w-full overflow-hidden rounded-full bg-slate-800">
                        <div
                          className={`h-full rounded-full ${barColor}`}
                          style={{ width: `${widthPct}%` }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            <p className="mt-4 border-t border-slate-800 pt-3 text-[11px] text-slate-500">
              {quant.riskModel.modelLabel}. Educational risk scoring—not a
              credit agency rating.
            </p>
          </div>
        </motion.div>
      )}

      {/* 5. THREE-STATEMENT + DCF CORE VALUATION */}
      {(activeTab === "all" || activeTab === "dcf") && (
        <motion.div
          {...cardMotion(0.32)}
          className="rounded-xl border border-slate-800 bg-[var(--mtk-inset)] p-5"
        >
          <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-sm font-semibold uppercase tracking-wider text-cyan-300">
                  Three-Statement + DCF Core Valuation Workbench
                </h3>
                {drivers.dataProvenance === "live_statements" && (
                  <span className="rounded-full border border-emerald-500/40 bg-emerald-500/15 px-2 py-0.5 text-[10px] font-bold uppercase text-emerald-300">
                    Actual Statement Baseline ({drivers.reportingPeriod})
                  </span>
                )}
                {drivers.dataProvenance === "bank_excluded" && (
                  <span className="rounded-full border border-amber-500/40 bg-amber-500/15 px-2 py-0.5 text-[10px] font-bold uppercase text-amber-300">
                    Bank / Financial Institution Exclusion
                  </span>
                )}
                {drivers.dataProvenance === "baseline_fallback" && (
                  <span className="rounded-full border border-slate-600 bg-slate-800 px-2 py-0.5 text-[10px] font-semibold uppercase text-slate-300">
                    Illustrative Fallback (Not Reported)
                  </span>
                )}
              </div>
              <p className="mt-1 text-xs text-slate-400">
                {drivers.sourceNote}
              </p>
              {drivers.historicalInputsSummary && (
                <p className="mt-1 font-mono text-[11px] text-cyan-200/90">
                  {drivers.historicalInputsSummary}
                </p>
              )}
              {drivers.industryExcludedReason && (
                <p className="mt-1 text-xs font-medium text-amber-300">
                  {drivers.industryExcludedReason}
                </p>
              )}
            </div>

            <div className="flex flex-wrap gap-3 text-right">
              <div className="rounded-lg border border-slate-800 bg-[var(--mtk-panel)] px-3 py-2">
                <p className="text-[11px] uppercase text-slate-400">
                  Enterprise Value
                </p>
                <p className="text-base font-bold text-white">
                  {formatMoney(
                    dcf.enterpriseValueBn,
                    currencyRate,
                    currencySymbol,
                    displayCurrency,
                    1
                  )}
                  B
                </p>
              </div>

              <div className="rounded-lg border border-slate-800 bg-[var(--mtk-panel)] px-3 py-2">
                <p className="text-[11px] uppercase text-slate-400">
                  Implied Equity Value
                </p>
                <p className="text-base font-bold text-white">
                  {formatMoney(
                    dcf.equityValueBn,
                    currencyRate,
                    currencySymbol,
                    displayCurrency,
                    1
                  )}
                  B
                </p>
              </div>

              {drivers.isEquity && (
                <div className="rounded-lg border border-cyan-500/40 bg-[#0d1e33] px-3 py-2">
                  <p className="text-[11px] uppercase text-cyan-300">
                    DCF Implied / Share
                  </p>
                  <p className="text-base font-bold text-white">
                    {formatMoney(
                      dcf.impliedSharePrice,
                      currencyRate,
                      currencySymbol,
                      displayCurrency
                    )}{" "}
                    <span
                      className={`text-xs font-semibold ${
                        upsidePct >= 0 ? "text-emerald-400" : "text-rose-400"
                      }`}
                    >
                      ({upsidePct >= 0 ? "+" : ""}
                      {upsidePct.toFixed(1)}%)
                    </span>
                  </p>
                </div>
              )}
            </div>
          </div>

          {/* Interactive Assumption Sliders */}
          <div className="mb-5 grid gap-4 rounded-xl border border-slate-800 bg-[var(--mtk-panel)] p-4 sm:grid-cols-2 lg:grid-cols-4">
            <div>
              <div className="mb-1 flex justify-between text-xs">
                <label htmlFor="dcf-rev-growth" className="text-slate-300">
                  Rev Growth (Y1)
                </label>
                <span className="font-semibold text-cyan-300">
                  {drivers.revenueGrowthPct.toFixed(1)}%
                </span>
              </div>
              <input
                id="dcf-rev-growth"
                type="range"
                min="-5"
                max="40"
                step="0.5"
                value={drivers.revenueGrowthPct}
                onChange={(e) =>
                  setDrivers((prev) => ({
                    ...prev,
                    revenueGrowthPct: Number(e.target.value),
                  }))
                }
                className="w-full accent-cyan-400"
              />
            </div>

            <div>
              <div className="mb-1 flex justify-between text-xs">
                <label htmlFor="dcf-ebit-margin" className="text-slate-300">
                  EBIT Margin
                </label>
                <span className="font-semibold text-cyan-300">
                  {drivers.ebitMarginPct.toFixed(1)}%
                </span>
              </div>
              <input
                id="dcf-ebit-margin"
                type="range"
                min="2"
                max="65"
                step="0.5"
                value={drivers.ebitMarginPct}
                onChange={(e) =>
                  setDrivers((prev) => ({
                    ...prev,
                    ebitMarginPct: Number(e.target.value),
                  }))
                }
                className="w-full accent-cyan-400"
              />
            </div>

            <div>
              <div className="mb-1 flex justify-between text-xs">
                <label htmlFor="dcf-wacc" className="text-slate-300">
                  WACC (Discount)
                </label>
                <span className="font-semibold text-amber-300">
                  {drivers.waccPct.toFixed(1)}%
                </span>
              </div>
              <input
                id="dcf-wacc"
                type="range"
                min="5.5"
                max="16"
                step="0.2"
                value={drivers.waccPct}
                onChange={(e) =>
                  setDrivers((prev) => ({
                    ...prev,
                    waccPct: Number(e.target.value),
                  }))
                }
                className="w-full accent-amber-400"
              />
            </div>

            <div>
              <div className="mb-1 flex justify-between text-xs">
                <label htmlFor="dcf-terminal-g" className="text-slate-300">
                  Terminal Growth (g)
                </label>
                <span className="font-semibold text-emerald-300">
                  {drivers.terminalGrowthPct.toFixed(1)}%
                </span>
              </div>
              <input
                id="dcf-terminal-g"
                type="range"
                min="1"
                max="5"
                step="0.1"
                value={drivers.terminalGrowthPct}
                onChange={(e) =>
                  setDrivers((prev) => ({
                    ...prev,
                    terminalGrowthPct: Number(e.target.value),
                  }))
                }
                className="w-full accent-emerald-400"
              />
            </div>
          </div>

          <div className="grid gap-5 lg:grid-cols-[1.5fr_1fr]">
            {/* 5-Year 3-Statement + FCF Projection Table */}
            <div className="overflow-x-auto rounded-lg border border-slate-800">
              <table className="w-full border-collapse text-right text-xs">
                <thead className="bg-slate-900/90 text-slate-300">
                  <tr>
                    <th className="px-3 py-2 text-left">Metric (Bn)</th>
                    {dcf.rows.map((r) => (
                      <th key={r.year} className="px-3 py-2">
                        FY+{r.year}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/80 text-slate-200">
                  <tr>
                    <td className="px-3 py-2 text-left font-medium text-slate-300">
                      Revenue
                    </td>
                    {dcf.rows.map((r) => (
                      <td key={r.year} className="px-3 py-2">
                        {formatMoney(
                          r.revenue,
                          currencyRate,
                          currencySymbol,
                          displayCurrency,
                          1
                        )}
                      </td>
                    ))}
                  </tr>
                  <tr>
                    <td className="px-3 py-2 text-left font-medium text-slate-300">
                      EBITDA
                    </td>
                    {dcf.rows.map((r) => (
                      <td key={r.year} className="px-3 py-2">
                        {formatMoney(
                          r.ebitda,
                          currencyRate,
                          currencySymbol,
                          displayCurrency,
                          1
                        )}
                      </td>
                    ))}
                  </tr>
                  <tr>
                    <td className="px-3 py-2 text-left font-medium text-slate-300">
                      NOPAT
                    </td>
                    {dcf.rows.map((r) => (
                      <td key={r.year} className="px-3 py-2">
                        {formatMoney(
                          r.nopat,
                          currencyRate,
                          currencySymbol,
                          displayCurrency,
                          1
                        )}
                      </td>
                    ))}
                  </tr>
                  <tr>
                    <td className="px-3 py-2 text-left font-medium text-slate-300">
                      CapEx &amp; ΔNWC
                    </td>
                    {dcf.rows.map((r) => (
                      <td key={r.year} className="px-3 py-2 text-rose-300">
                        -
                        {formatMoney(
                          r.capex + r.deltaNwc,
                          currencyRate,
                          currencySymbol,
                          displayCurrency,
                          1
                        )}
                      </td>
                    ))}
                  </tr>
                  <tr className="bg-slate-900/50 font-semibold text-emerald-300">
                    <td className="px-3 py-2 text-left">Unlevered FCF</td>
                    {dcf.rows.map((r) => (
                      <td key={r.year} className="px-3 py-2">
                        {formatMoney(
                          r.ufcf,
                          currencyRate,
                          currencySymbol,
                          displayCurrency,
                          1
                        )}
                      </td>
                    ))}
                  </tr>
                  <tr>
                    <td className="px-3 py-2 text-left font-medium text-cyan-300">
                      PV of FCF
                    </td>
                    {dcf.rows.map((r) => (
                      <td key={r.year} className="px-3 py-2 text-cyan-200">
                        {formatMoney(
                          r.pvFcf,
                          currencyRate,
                          currencySymbol,
                          displayCurrency,
                          1
                        )}
                      </td>
                    ))}
                  </tr>
                </tbody>
              </table>
            </div>

            {/* WACC x Terminal Growth Sensitivity Matrix */}
            <div className="rounded-lg border border-slate-800 bg-[var(--mtk-panel)] p-3">
              <p className="mb-2 text-xs font-semibold uppercase tracking-wider text-amber-300">
                DCF Sensitivity (WACC × Terminal g)
              </p>
              <table className="w-full border-collapse text-center text-xs">
                <thead>
                  <tr className="text-slate-400">
                    <th className="px-2 py-1.5 text-left">WACC \ g</th>
                    {dcf.gSteps.map((gVal) => (
                      <th key={gVal} className="px-2 py-1.5">
                        {gVal.toFixed(1)}%
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800">
                  {dcf.waccSteps.map((wVal, rIdx) => (
                    <tr key={wVal}>
                      <td className="px-2 py-2 text-left font-semibold text-slate-300">
                        {wVal.toFixed(1)}%
                      </td>
                      {dcf.sensitivity[rIdx].map((val, cIdx) => {
                        const isCenter = rIdx === 1 && cIdx === 1;
                        return (
                          <td
                            key={cIdx}
                            className={`px-2 py-2 font-medium ${
                              isCenter
                                ? "rounded bg-cyan-500/20 font-bold text-cyan-200"
                                : "text-slate-200"
                            }`}
                          >
                            {formatMoney(
                              val,
                              currencyRate,
                              currencySymbol,
                              displayCurrency
                            )}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className="mt-2 text-[11px] text-slate-500">
                PV(5Y FCF):{" "}
                {formatMoney(
                  dcf.sumPvFcfBn,
                  currencyRate,
                  currencySymbol,
                  displayCurrency,
                  1
                )}
                B · PV(Terminal):{" "}
                {formatMoney(
                  dcf.pvTerminalValueBn,
                  currencyRate,
                  currencySymbol,
                  displayCurrency,
                  1
                )}
                B
              </p>
            </div>
          </div>
        </motion.div>
      )}

      {/* 6. FAT-TAILED MONTE CARLO SIMULATION */}
      {(activeTab === "all" || activeTab === "montecarlo") && (
        <motion.div
          {...cardMotion(0.4)}
          className="rounded-xl border border-slate-800 bg-[var(--mtk-inset)] p-5"
        >
          <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
            <div>
              <h3 className="text-sm font-semibold uppercase tracking-wider text-purple-300">
                Fat-Tailed Monte Carlo Simulation ({quant.monteCarlo.paths.toLocaleString()} Paths · Student-t ν=
                {quant.monteCarlo.degreesOfFreedom})
              </h3>
              <p className="mt-1 text-xs text-slate-400">
                12-month price distribution calibrated to empirical daily
                volatility ({quant.annualizedVolPct.toFixed(1)}%) and heavy-tailed
                Student-t shocks.
              </p>
            </div>

            <div className="flex flex-wrap gap-2 text-xs">
              <span className="rounded-lg border border-emerald-500/30 bg-emerald-950/30 px-3 py-1.5 text-emerald-300">
                P(1Y Gain):{" "}
                <strong>{quant.monteCarlo.probPositivePct.toFixed(1)}%</strong>
              </span>
              <span className="rounded-lg border border-rose-500/30 bg-rose-950/30 px-3 py-1.5 text-rose-300">
                P(&gt;20% Drawdown):{" "}
                <strong>{quant.monteCarlo.probDrawdown20Pct.toFixed(1)}%</strong>
              </span>
            </div>
          </div>

          {/* Percentile Summary Cards */}
          <div className="mb-5 grid grid-cols-2 gap-3 sm:grid-cols-5">
            {(
              [
                { label: "P5 (Tail Bear)", val: quant.monteCarlo.p5, cls: "text-rose-400" },
                { label: "P25 (Bear)", val: quant.monteCarlo.p25, cls: "text-amber-300" },
                { label: "P50 (Median)", val: quant.monteCarlo.p50, cls: "text-cyan-300" },
                { label: "P75 (Bull)", val: quant.monteCarlo.p75, cls: "text-emerald-300" },
                { label: "P95 (Tail Bull)", val: quant.monteCarlo.p95, cls: "text-emerald-400" },
              ] as const
            ).map((item) => (
              <div
                key={item.label}
                className="rounded-lg border border-slate-800 bg-[var(--mtk-panel)] p-3"
              >
                <p className="text-[11px] text-slate-400">{item.label}</p>
                <p className={`mt-1 text-sm font-bold ${item.cls}`}>
                  {formatMoney(
                    item.val,
                    currencyRate,
                    currencySymbol,
                    displayCurrency
                  )}
                </p>
              </div>
            ))}
          </div>

          {/* Histogram Distribution Chart */}
          <div className="rounded-lg border border-slate-800 bg-[var(--mtk-panel)] p-4">
            <div className="flex h-36 items-end gap-2">
              {quant.monteCarlo.buckets.map((bucket, idx) => {
                const heightPct = Math.max(6, (bucket.pct / maxBucketPct) * 100);
                return (
                  <div
                    key={idx}
                    className="group flex flex-1 flex-col items-center justify-end gap-1.5"
                    title={`${formatMoney(
                      bucket.minPrice,
                      currencyRate,
                      currencySymbol,
                      displayCurrency
                    )} – ${formatMoney(
                      bucket.maxPrice,
                      currencyRate,
                      currencySymbol,
                      displayCurrency
                    )}: ${bucket.pct.toFixed(1)}% of paths`}
                  >
                    <span className="text-[10px] text-slate-400 opacity-0 transition group-hover:opacity-100">
                      {bucket.pct.toFixed(0)}%
                    </span>
                    <motion.div
                      initial={
                        reduceMotion ? { height: `${heightPct}%` } : { height: "0%" }
                      }
                      animate={{ height: `${heightPct}%` }}
                      transition={{
                        duration: 0.65,
                        delay: 0.42 + idx * 0.035,
                        ease: "easeOut",
                      }}
                      className={`w-full rounded-t transition-colors ${
                        bucket.isAboveSpot
                          ? "bg-gradient-to-t from-cyan-500/70 to-emerald-400"
                          : "bg-gradient-to-t from-rose-600/70 to-amber-400"
                      }`}
                    />
                    <span className="text-[10px] text-slate-400">
                      {bucket.label}
                    </span>
                  </div>
                );
              })}
            </div>
            <p className="mt-3 text-center text-[11px] text-slate-500">
              12-Month Terminal Price Distribution ({displayCurrency}) · Warm
              bars below spot · Cyan/Emerald bars above spot
            </p>
          </div>
        </motion.div>
      )}
    </div>
  );
}
