"use client";

import { useState } from "react";
import type {
  CompanyFinancialIntelligence,
  HistoryRange,
  StatementPeriodType,
} from "@/lib/financialIntelligence/types";
import type {
  InstitutionalResearchReport,
  M4ClaimClassification,
  M4ResearchSectionId,
  ResearchEvidenceItem,
  ResearchHorizon,
} from "@/lib/research/types";

const SECTION_META: Array<{ id: M4ResearchSectionId; label: string }> = [
  { id: "executive_summary", label: "1. Executive Summary" },
  { id: "business_analysis", label: "2. Business Analysis" },
  { id: "financial_performance", label: "3. Financial Performance" },
  { id: "ratio_analysis", label: "4. Ratio Analysis" },
  { id: "growth_analysis", label: "5. Growth Analysis" },
  { id: "risk_assessment", label: "6. Risk Assessment" },
  { id: "bull_base_bear_scenarios", label: "7. Bull / Base / Bear Scenarios" },
  { id: "valuation_analysis", label: "8. Valuation Analysis" },
  { id: "conclusion", label: "9. Conclusion" },
];

const CLAIM_BADGE: Record<
  M4ClaimClassification,
  { label: string; className: string }
> = {
  reported_fact: {
    label: "Reported Fact",
    className: "border-cyan-400/35 bg-cyan-500/15 text-cyan-200",
  },
  derived_metric: {
    label: "Derived Metric",
    className: "border-emerald-400/35 bg-emerald-500/15 text-emerald-200",
  },
  ai_interpretation: {
    label: "AI Interpretation",
    className: "border-purple-400/35 bg-purple-500/15 text-purple-200",
  },
  forecast_assumption: {
    label: "Model Estimate",
    className: "border-amber-400/35 bg-amber-500/15 text-amber-200",
  },
  unavailable: {
    label: "Unavailable",
    className: "border-slate-500/40 bg-slate-800/70 text-slate-300",
  },
};

function fmtCurrencyPrice(value: number | null, currency: string): string {
  if (value === null || !Number.isFinite(value)) return "Not available";
  const prefix = currency === "INR" ? "₹" : currency === "USD" ? "$" : `${currency} `;
  return `${prefix}${value.toLocaleString(undefined, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function fmtShortTime(iso: string | null | undefined): string {
  if (!iso) return "Unavailable";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function InstitutionalResearchPanel(props: {
  data: CompanyFinancialIntelligence;
  periodMode: StatementPeriodType;
  range: HistoryRange;
  report: InstitutionalResearchReport | null;
  loading: boolean;
  error: string;
  horizon: ResearchHorizon;
  onHorizonChange: (h: ResearchHorizon) => void;
  onGenerate: () => void;
  onAskFollowUp?: (prompt: string, symbol: string) => void;
}) {
  const {
    data,
    periodMode,
    range,
    report,
    loading,
    error,
    horizon,
    onHorizonChange,
    onGenerate,
    onAskFollowUp,
  } = props;

  const [activeSectionId, setActiveSectionId] =
    useState<M4ResearchSectionId>("executive_summary");
  const [expandedSections, setExpandedSections] = useState<
    Record<M4ResearchSectionId, boolean>
  >({
    executive_summary: true,
    business_analysis: true,
    financial_performance: true,
    ratio_analysis: false,
    growth_analysis: false,
    risk_assessment: true,
    bull_base_bear_scenarios: true,
    valuation_analysis: true,
    conclusion: true,
  });
  const [selectedEvidence, setSelectedEvidence] =
    useState<ResearchEvidenceItem | null>(null);
  const [evidenceFilter, setEvidenceFilter] = useState<string>("all");

  const { overview } = data;
  const canonicalLabel = overview.canonicalId || overview.symbol;
  const qualityScore = report?.dataQuality.overallScore ?? data.dataQuality?.overallScore ?? null;
  const qualityGrade = report?.dataQuality.grade ?? data.dataQuality?.grade ?? null;

  const toggleSection = (id: M4ResearchSectionId) => {
    setActiveSectionId(id);
    setExpandedSections((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const setAllSectionsExpanded = (open: boolean) => {
    const next = {} as Record<M4ResearchSectionId, boolean>;
    for (const item of SECTION_META) next[item.id] = open;
    setExpandedSections(next);
  };

  const filteredEvidence = (report?.evidenceList ?? []).filter((item) => {
    if (evidenceFilter === "all") return true;
    if (evidenceFilter === "statements") {
      return (
        item.domain === "income_statement" ||
        item.domain === "balance_sheet" ||
        item.domain === "cash_flow"
      );
    }
    return item.domain === evidenceFilter;
  });

  return (
    <div className="mt-4 space-y-4">
      {/* RESEARCH HEADER */}
      <div className="mtk-glass-gemini rounded-xl p-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded border border-cyan-400/40 bg-cyan-500/15 px-2 py-0.5 text-[11px] font-bold tracking-wider text-cyan-200">
                {canonicalLabel}
              </span>
              <span className="rounded border border-purple-400/35 bg-purple-500/15 px-2 py-0.5 text-[11px] font-semibold text-purple-200">
                {overview.exchange} · {overview.currency}
              </span>
              {qualityScore !== null && qualityGrade && (
                <span
                  className={`rounded border px-2 py-0.5 text-[11px] font-bold ${
                    qualityScore >= 75
                      ? "border-emerald-400/40 bg-emerald-500/15 text-emerald-200"
                      : qualityScore >= 55
                        ? "border-amber-400/40 bg-amber-500/15 text-amber-200"
                        : "border-rose-400/40 bg-rose-500/15 text-rose-200"
                  }`}
                >
                  Data Quality {qualityScore}/100 ({qualityGrade})
                </span>
              )}
              {report?.cached && (
                <span className="rounded border border-slate-600 bg-slate-800/80 px-2 py-0.5 text-[10px] font-semibold uppercase text-slate-300">
                  Cached
                </span>
              )}
            </div>

            <h3 className="text-lg font-bold text-white">
              Institutional AI Equity Research — {overview.name}
            </h3>
            <p className="text-xs text-slate-300">
              Grounded strictly in verified {overview.statementProvider} statements ({periodMode}, {range}) and M3 audited ratios. Facts, derived metrics, AI interpretations, and scenario estimates are separated cleanly.
            </p>

            {/* Separate Market Quote vs Statement Freshness */}
            <div className="flex flex-wrap gap-x-4 gap-y-1 pt-1 text-[11px] text-slate-400">
              <span>
                <strong className="text-slate-200">Quote Freshness:</strong>{" "}
                {overview.priceSource || "Unavailable"} (
                {fmtShortTime(overview.freshness?.marketQuoteRetrievedAt)})
              </span>
              <span>
                <strong className="text-slate-200">Filings Freshness:</strong>{" "}
                {overview.latestReportDate || "N/A"} · Retrieved{" "}
                {fmtShortTime(
                  overview.freshness?.fundamentalRetrievedAt || overview.retrievedAt
                )}
              </span>
              {report && (
                <span>
                  <strong className="text-slate-200">Generated:</strong>{" "}
                  {fmtShortTime(report.generatedAt)}
                </span>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex rounded-lg border border-blue-400/25 bg-[#050b19] p-0.5">
              {(["quarterly", "1y", "3y", "5y"] as const).map((h) => (
                <button
                  key={h}
                  type="button"
                  onClick={() => onHorizonChange(h)}
                  className={`rounded-md px-2.5 py-1 text-[11px] font-semibold uppercase ${
                    horizon === h
                      ? "bg-indigo-600 text-white"
                      : "text-slate-300 hover:text-white"
                  }`}
                >
                  {h}
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={onGenerate}
              disabled={loading}
              className="rounded-lg bg-gradient-to-r from-blue-600 via-indigo-600 to-purple-600 px-4 py-2 text-xs font-bold text-white shadow-[0_0_20px_rgba(99,102,241,0.35)] transition hover:brightness-110 disabled:opacity-50"
            >
              {loading
                ? "Synthesizing Grounded Report..."
                : report
                  ? "Regenerate 9-Section Report"
                  : "Generate Institutional Research"}
            </button>
          </div>
        </div>

        {/* Honest Loading Banner (no fake percentage progress) */}
        {loading && (
          <div className="mt-4 rounded-xl border border-indigo-400/35 bg-[#070f26]/90 p-3.5 text-xs text-indigo-100">
            <p className="font-semibold text-white">
              Running institutional verification &amp; Gemini synthesis…
            </p>
            <p className="mt-1 text-slate-300">
              1) Checking verified statements &amp; evidence ledger · 2) Computing Bull/Base/Bear DCF sensitivities · 3) Enforcing zero invented URLs or ungrounded numbers.
            </p>
          </div>
        )}

        {/* Error & Retry */}
        {error && !loading && (
          <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-rose-500/40 bg-rose-950/25 p-3.5 text-xs text-rose-200">
            <span>{error}</span>
            <button
              type="button"
              onClick={onGenerate}
              className="rounded-md border border-rose-400/40 bg-rose-900/40 px-3 py-1 font-semibold text-white hover:bg-rose-800/50"
            >
              Retry Research
            </button>
          </div>
        )}

        {/* Empty Initial State */}
        {!report && !loading && !error && (
          <div className="mt-4 rounded-xl border border-blue-400/20 bg-[#050b19]/90 p-5 text-xs text-slate-300">
            <p className="font-semibold text-white">
              Ready to synthesize 9-section institutional research for {overview.name} ({canonicalLabel}).
            </p>
            <p className="mt-1.5 text-slate-400">
              Select a research horizon (`quarterly`, `1y`, `3y`, `5y`) above and click{" "}
              <strong className="text-slate-200">Generate Institutional Research</strong>{" "}
              to build an evidence-cited equity report with Bull/Base/Bear valuation scenarios.
            </p>
          </div>
        )}
      </div>

      {/* GENERATED RESEARCH BODY */}
      {report && (
        <>
          {/* Verification Status & Quality Disclosure Bar */}
          <div className="mtk-glass-card rounded-xl p-4">
            <div className="flex flex-wrap items-center justify-between gap-3 text-xs">
              <div className="flex flex-wrap items-center gap-2">
                <span
                  className={`rounded border px-2 py-0.5 font-bold uppercase ${
                    report.validation.status === "verified"
                      ? "border-emerald-400/40 bg-emerald-500/15 text-emerald-200"
                      : "border-amber-400/40 bg-amber-500/15 text-amber-200"
                  }`}
                >
                  {report.validation.status === "verified"
                    ? "Verification Passed"
                    : "Verified With Disclosures"}
                </span>
                <span className="text-slate-300">
                  Cited Evidence: <strong className="text-white">{report.validation.validEvidenceCount}</strong> / {report.validation.citedEvidenceCount} valid
                </span>
                <span className="text-slate-400">
                  · Discrepancies: {report.discrepancies.length} · Model: {report.usage.model} ({(report.usage.elapsedMs / 1000).toFixed(1)}s)
                </span>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setAllSectionsExpanded(true)}
                  className="rounded border border-slate-700 bg-[#071124] px-2.5 py-1 text-[11px] font-semibold text-slate-200 hover:border-blue-400/40"
                >
                  Expand All
                </button>
                <button
                  type="button"
                  onClick={() => setAllSectionsExpanded(false)}
                  className="rounded border border-slate-700 bg-[#071124] px-2.5 py-1 text-[11px] font-semibold text-slate-200 hover:border-blue-400/40"
                >
                  Collapse All
                </button>
              </div>
            </div>

            {(report.dataQuality.lowQualityMode || report.validation.warnings.length > 0) && (
              <div className="mt-3 rounded-lg border border-amber-500/35 bg-amber-950/20 p-3 text-[11px] text-amber-100">
                <p className="font-semibold text-amber-200">
                  Data Quality &amp; Verification Disclosures:
                </p>
                <ul className="mt-1 space-y-0.5 text-amber-100/90">
                  {report.validation.warnings.slice(0, 4).map((w, i) => (
                    <li key={i}>• {w}</li>
                  ))}
                </ul>
              </div>
            )}

            {/* 9-Section Quick Nav */}
            <div className="mt-3 flex flex-wrap gap-1.5">
              {SECTION_META.map((sec) => (
                <button
                  key={sec.id}
                  type="button"
                  onClick={() => {
                    setActiveSectionId(sec.id);
                    setExpandedSections((prev) => ({ ...prev, [sec.id]: true }));
                  }}
                  className={`rounded-md border px-2.5 py-1 text-[11px] font-semibold transition ${
                    activeSectionId === sec.id
                      ? "border-cyan-400/60 bg-cyan-500/20 text-white"
                      : "border-slate-700/80 bg-[#061024] text-slate-300 hover:text-white"
                  }`}
                >
                  {sec.label}
                </button>
              ))}
            </div>
          </div>

          {/* 9 EXPANDABLE SECTION CARDS */}
          <div className="space-y-3">
            {SECTION_META.map((meta) => {
              const sec = report.sections[meta.id];
              if (!sec) return null;
              const isOpen = expandedSections[meta.id];
              return (
                <div
                  key={meta.id}
                  className="mtk-glass-card overflow-hidden rounded-xl border border-blue-400/20"
                >
                  <button
                    type="button"
                    onClick={() => toggleSection(meta.id)}
                    className="flex w-full items-center justify-between gap-3 px-5 py-3.5 text-left hover:bg-[#091632]/70"
                  >
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <h4 className="text-sm font-bold text-white">{sec.title}</h4>
                        <span
                          className={`rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase ${
                            sec.dataStatus === "complete"
                              ? "bg-emerald-500/15 text-emerald-300"
                              : sec.dataStatus === "partial"
                                ? "bg-amber-500/15 text-amber-300"
                                : "bg-slate-700 text-slate-300"
                          }`}
                        >
                          {sec.dataStatus}
                        </span>
                      </div>
                      <p className="mt-0.5 text-xs text-slate-300">{sec.summary}</p>
                    </div>
                    <span className="text-xs font-bold text-cyan-300">
                      {isOpen ? "Hide ▲" : "Open ▼"}
                    </span>
                  </button>

                  {isOpen && (
                    <div className="border-t border-slate-800/80 px-5 py-4 text-xs">
                      <p className="leading-relaxed text-slate-200">{sec.narrative}</p>

                      {sec.keyPoints.length > 0 && (
                        <ul className="mt-3 space-y-2">
                          {sec.keyPoints.map((kp, idx) => {
                            const badge = CLAIM_BADGE[kp.kind];
                            return (
                              <li
                                key={idx}
                                className="rounded-lg border border-slate-800 bg-[#050c1d]/80 p-2.5"
                              >
                                <div className="flex flex-wrap items-start justify-between gap-2">
                                  <span
                                    className={`inline-block rounded border px-1.5 py-0.5 text-[10px] font-bold uppercase ${badge.className}`}
                                  >
                                    {badge.label}
                                  </span>
                                  {kp.evidenceIds.length > 0 && (
                                    <div className="flex flex-wrap gap-1">
                                      {kp.evidenceIds.map((evId) => {
                                        const evObj = report.evidenceById[evId];
                                        return (
                                          <button
                                            key={evId}
                                            type="button"
                                            onClick={() =>
                                              evObj && setSelectedEvidence(evObj)
                                            }
                                            className="rounded border border-blue-400/35 bg-blue-500/15 px-1.5 py-0.5 font-mono text-[10px] text-cyan-200 hover:bg-blue-500/30"
                                          >
                                            {evId}
                                          </button>
                                        );
                                      })}
                                    </div>
                                  )}
                                </div>
                                <p className="mt-1.5 leading-relaxed text-slate-200">
                                  {kp.statement}
                                </p>
                              </li>
                            );
                          })}
                        </ul>
                      )}

                      {sec.limitations.length > 0 && (
                        <div className="mt-3 rounded-lg border border-slate-700/70 bg-slate-900/60 p-2.5 text-[11px] text-slate-300">
                          <strong className="text-slate-200">Section Limitations:</strong>{" "}
                          {sec.limitations.join(" · ")}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          {/* BULL / BASE / BEAR SCENARIO VALUATION CARDS */}
          <div className="mtk-glass-card rounded-xl p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h4 className="text-sm font-bold text-white">
                  Scenario Valuation Matrix (Bull / Base / Bear)
                </h4>
                <p className="text-xs text-slate-400">
                  Methodology: {report.scenarios.methodology} · Currency:{" "}
                  {report.scenarios.currency} · Spot:{" "}
                  {fmtCurrencyPrice(
                    report.scenarios.spotPrice,
                    report.scenarios.currency
                  )}
                </p>
              </div>
              <span className="rounded border border-amber-400/40 bg-amber-500/15 px-2.5 py-0.5 text-[10px] font-bold uppercase text-amber-200">
                Model Scenario Estimates (Not Consensus)
              </span>
            </div>

            {report.scenarios.unavailableReason && (
              <p className="mt-3 rounded-lg border border-amber-500/35 bg-amber-950/20 p-3 text-xs text-amber-200">
                {report.scenarios.unavailableReason}
              </p>
            )}

            <div className="mt-4 grid gap-3 md:grid-cols-3">
              {(["bear", "base", "bull"] as const).map((key) => {
                const sc = report.scenarios.cases[key];
                const tone =
                  key === "bear"
                    ? "border-rose-400/35 bg-rose-950/15"
                    : key === "bull"
                      ? "border-emerald-400/35 bg-emerald-950/15"
                      : "border-cyan-400/35 bg-cyan-950/15";
                return (
                  <div key={key} className={`rounded-xl border p-4 text-xs ${tone}`}>
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-bold text-white">{sc.label}</span>
                      <span className="rounded border border-slate-600 bg-slate-900/80 px-1.5 py-0.5 text-[10px] text-slate-300">
                        {sc.provenanceLabel}
                      </span>
                    </div>

                    {report.scenarios.dcfApplicable && (
                      <div className="mt-2.5 flex items-baseline justify-between border-b border-slate-700/60 pb-2">
                        <span className="text-lg font-bold tabular-nums text-white">
                          {fmtCurrencyPrice(
                            sc.impliedValuePerShare,
                            report.scenarios.currency
                          )}
                        </span>
                        {sc.upsideDownsidePct !== null && (
                          <span
                            className={`text-xs font-bold tabular-nums ${
                              sc.upsideDownsidePct >= 0
                                ? "text-emerald-300"
                                : "text-rose-300"
                            }`}
                          >
                            {sc.upsideDownsidePct >= 0 ? "+" : ""}
                            {sc.upsideDownsidePct.toFixed(1)}% vs Spot
                          </span>
                        )}
                      </div>
                    )}

                    <p className="mt-2 leading-relaxed text-slate-200">{sc.thesis}</p>

                    {report.scenarios.dcfApplicable && (
                      <div className="mt-2.5 grid grid-cols-2 gap-1.5 text-[11px] text-slate-300">
                        <span>Rev Growth: {sc.revenueGrowthPct ?? "—"}%</span>
                        <span>EBIT Margin: {sc.ebitMarginPct ?? "—"}%</span>
                        <span>WACC: {sc.waccPct ?? "—"}%</span>
                        <span>Term g: {sc.terminalGrowthPct ?? "—"}%</span>
                      </div>
                    )}

                    {sc.keyAssumptions.length > 0 && (
                      <ul className="mt-2.5 space-y-1 text-[11px] text-slate-300">
                        {sc.keyAssumptions.slice(0, 3).map((a, idx) => (
                          <li key={idx}>• {a}</li>
                        ))}
                      </ul>
                    )}
                  </div>
                );
              })}
            </div>

            <p className="mt-3 text-[11px] text-slate-400">
              {report.scenarios.explicitDisclaimer}
            </p>
          </div>

          {/* EVIDENCE PROVENANCE INSPECTOR & REGISTRY */}
          <div className="mtk-glass-card rounded-xl p-5 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h4 className="text-sm font-bold text-white">
                  Evidence Transparency Ledger ({report.evidenceList.length} records)
                </h4>
                <p className="text-slate-400">
                  Click any EV-ID badge in sections above or inspect records below to verify exact provider, reporting period, formula, and limitations.
                </p>
              </div>
              <div className="flex flex-wrap gap-1">
                {[
                  { id: "all", label: "All" },
                  { id: "statements", label: "Statements" },
                  { id: "ratio", label: "Ratios" },
                  { id: "market_quote", label: "Quote" },
                  { id: "discrepancy", label: "Discrepancies" },
                ].map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => setEvidenceFilter(f.id)}
                    className={`rounded px-2.5 py-1 text-[11px] font-semibold ${
                      evidenceFilter === f.id
                        ? "bg-blue-600 text-white"
                        : "bg-[#061024] text-slate-300 hover:text-white"
                    }`}
                  >
                    {f.label}
                  </button>
                ))}
              </div>
            </div>

            {selectedEvidence && (
              <div className="mt-3 rounded-xl border border-cyan-400/45 bg-cyan-950/20 p-3.5">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <span className="font-mono text-[11px] font-bold text-cyan-200">
                      {selectedEvidence.evidenceId}
                    </span>
                    <h5 className="text-sm font-bold text-white">
                      {selectedEvidence.label}
                    </h5>
                  </div>
                  <button
                    type="button"
                    onClick={() => setSelectedEvidence(null)}
                    className="text-[11px] font-semibold text-slate-300 hover:text-white"
                  >
                    Close ✕
                  </button>
                </div>
                <div className="mt-2 grid gap-2 sm:grid-cols-2 text-[11px] text-slate-200">
                  <span>
                    <strong>Provider:</strong> {selectedEvidence.provider}
                  </span>
                  <span>
                    <strong>Period:</strong> {selectedEvidence.period}
                  </span>
                  <span>
                    <strong>Classification:</strong>{" "}
                    {selectedEvidence.reportedOrDerived}
                  </span>
                  <span>
                    <strong>Currency / Units:</strong>{" "}
                    {selectedEvidence.currency || "N/A"} ·{" "}
                    {selectedEvidence.units || "Native"}
                  </span>
                  {selectedEvidence.valueSummary && (
                    <span className="sm:col-span-2">
                      <strong>Summary Value:</strong> {selectedEvidence.valueSummary}
                    </span>
                  )}
                  {selectedEvidence.formula && (
                    <span className="sm:col-span-2">
                      <strong>Formula:</strong> {selectedEvidence.formula}
                    </span>
                  )}
                  {selectedEvidence.limitations.length > 0 && (
                    <span className="sm:col-span-2 text-amber-200">
                      <strong>Limitations:</strong>{" "}
                      {selectedEvidence.limitations.join(" · ")}
                    </span>
                  )}
                  {selectedEvidence.sourceUrl && (
                    <span className="sm:col-span-2">
                      <strong>Verified Source URL:</strong>{" "}
                      <a
                        href={selectedEvidence.sourceUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-cyan-300 underline hover:text-cyan-200"
                      >
                        {selectedEvidence.sourceUrl}
                      </a>
                    </span>
                  )}
                </div>
              </div>
            )}

            <div className="mt-3 max-h-56 overflow-x-auto overflow-y-auto rounded-lg border border-slate-800 bg-[#050b19]">
              <table className="w-full min-w-[560px] border-collapse text-left text-[11px]">
                <thead className="sticky top-0 bg-[#08132a] text-slate-300">
                  <tr>
                    <th className="px-3 py-2">Evidence ID</th>
                    <th className="px-3 py-2">Label</th>
                    <th className="px-3 py-2">Provider</th>
                    <th className="px-3 py-2">Period</th>
                    <th className="px-3 py-2">Basis</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/60">
                  {filteredEvidence.slice(0, 45).map((ev) => (
                    <tr
                      key={ev.evidenceId}
                      onClick={() => setSelectedEvidence(ev)}
                      className="cursor-pointer hover:bg-[#091632]"
                    >
                      <td className="px-3 py-1.5 font-mono text-cyan-300">
                        {ev.evidenceId}
                      </td>
                      <td className="px-3 py-1.5 text-slate-200">{ev.label}</td>
                      <td className="px-3 py-1.5 text-slate-300">{ev.provider}</td>
                      <td className="px-3 py-1.5 text-slate-300">{ev.period}</td>
                      <td className="px-3 py-1.5 uppercase text-slate-400">
                        {ev.reportedOrDerived}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {onAskFollowUp && (
              <div className="mt-3 flex justify-end">
                <button
                  type="button"
                  onClick={() =>
                    onAskFollowUp(
                      `Stress-test key risks, capital allocation, and sensitivity assumptions for ${overview.name} (${canonicalLabel}) based on its ${overview.latestReportDate || "latest"} verified filings.`,
                      overview.symbol
                    )
                  }
                  className="rounded-lg border border-purple-400/35 bg-[#090f26] px-3 py-1.5 text-xs font-semibold text-purple-200 hover:border-purple-300"
                >
                  Ask Analyst Follow-up Question →
                </button>
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
