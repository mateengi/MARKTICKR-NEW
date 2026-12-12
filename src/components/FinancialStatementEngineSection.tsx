"use client";

import type { AutoScanSummary } from "@/app/api/financials/route";
import {
  type RatioRow,
  type RequiredLineItem,
  type StatementAnalysisReport,
  type StatementDataset,
} from "@/lib/financialAnalysis/engine";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

const REQUIRED_ROWS: RequiredLineItem[] = [
  "Revenue",
  "COGS",
  "Operating Income",
  "Interest Expense",
  "Net Income",
  "Depreciation",
  "Cash",
  "Receivables",
  "Inventory",
  "Current Assets",
  "PP&E",
  "Total Assets",
  "Current Liabilities",
  "Total Debt",
  "Total Liabilities",
  "Equity",
  "Retained Earnings",
  "Shares",
  "Operating Cash Flow",
  "Capex",
];

type TabId = "flags" | "ratios" | "scores" | "statements";
export type EngineScope = "us" | "india" | "watchlist";

// Shared in-memory report cache across embedded section panels
const clientReportCache = new Map<string, StatementAnalysisReport>();
const clientScanCache = new Map<
  string,
  {
    scannedAt: string;
    summaries: AutoScanSummary[];
  }
>();

function formatRatioCell(
  value: number | null,
  format: RatioRow["format"]
): string {
  if (value === null || !Number.isFinite(value)) return "—";
  if (format === "pct") return `${(value * 100).toFixed(1)}%`;
  if (format === "multiple") return `${value.toFixed(2)}x`;
  if (format === "days") return `${value.toFixed(1)} d`;
  return value.toLocaleString("en-US", {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  });
}

function formatGrowthPct(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return "—";
  const pct = value * 100;
  return `${pct >= 0 ? "+" : ""}${pct.toFixed(1)}%`;
}

export interface FinancialStatementEnginePanelProps {
  scope: EngineScope;
  title?: string;
  defaultTickers: string[];
  syncedSymbol?: string;
  onAskAi?: (prompt: string, ticker?: string) => void;
}

export default function FinancialStatementEngineSection({
  scope,
  title,
  defaultTickers,
  syncedSymbol,
  onAskAi,
}: FinancialStatementEnginePanelProps) {
  const tickerListKey = useMemo(
    () =>
      Array.from(
        new Set(
          defaultTickers
            .map((t) => t.trim().toUpperCase())
            .filter(Boolean)
        )
      )
        .slice(0, 8)
        .join(","),
    [defaultTickers]
  );

  const initialSymbol = useMemo(() => {
    const first = (syncedSymbol || defaultTickers[0] || "AAPL")
      .trim()
      .toUpperCase();
    return first;
  }, [defaultTickers, syncedSymbol]);

  const [scanSummaries, setScanSummaries] = useState<AutoScanSummary[]>([]);
  const [scannedAt, setScannedAt] = useState("");
  const [report, setReport] = useState<StatementAnalysisReport | null>(null);
  const [editableDataset, setEditableDataset] =
    useState<StatementDataset | null>(null);
  const [activeSymbol, setActiveSymbol] = useState(initialSymbol);
  const [activePreset, setActivePreset] = useState<
    "live" | "healthy" | "troubled"
  >("live");
  const [expanded, setExpanded] = useState(false);
  const [activeTab, setActiveTab] = useState<TabId>("flags");
  const [tickerInput, setTickerInput] = useState("");
  const [scanning, setScanning] = useState(true);
  const [loading, setLoading] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [validationError, setValidationError] = useState("");
  const [warnings, setWarnings] = useState<string[]>([]);

  const applyLoadedReport = useCallback(
    (nextReport: StatementAnalysisReport, sym: string) => {
      clientReportCache.set(sym, nextReport);
      setReport(nextReport);
      setEditableDataset(nextReport.dataset);
      setActiveSymbol(sym);
      setActivePreset("live");
      setValidationError("");
      setWarnings(nextReport.dataset.warnings ?? []);
    },
    []
  );

  const loadPreset = async (preset: "healthy" | "troubled") => {
    setLoading(true);
    setValidationError("");
    setWarnings([]);
    setActivePreset(preset);
    setActiveSymbol(
      preset === "healthy" ? "SAMPLE_HEALTHY" : "SAMPLE_TROUBLED"
    );
    setExpanded(true);
    try {
      const res = await fetch(`/api/financials?preset=${preset}`);
      const json = (await res.json()) as {
        ok: boolean;
        report?: StatementAnalysisReport;
        error?: string;
      };
      if (!res.ok || !json.ok || !json.report) {
        throw new Error(json.error || "Failed to load benchmark statements.");
      }
      setReport(json.report);
      setEditableDataset(json.report.dataset);
    } catch (err) {
      setValidationError(
        err instanceof Error ? err.message : "Unable to load statements."
      );
    } finally {
      setLoading(false);
    }
  };

  const loadRealTicker = useCallback(
    async (symbolOverride?: string, bypassCache = false) => {
      const sym = (symbolOverride ?? tickerInput).trim().toUpperCase();
      if (!sym) return;

      const cached = !bypassCache ? clientReportCache.get(sym) : undefined;
      if (cached) {
        applyLoadedReport(cached, sym);
        return;
      }

      setLoading(true);
      setValidationError("");
      setWarnings([]);
      setActivePreset("live");
      setActiveSymbol(sym);
      try {
        const res = await fetch(
          `/api/financials?symbol=${encodeURIComponent(sym)}${
            bypassCache ? "&refresh=1" : ""
          }`
        );
        const json = (await res.json()) as {
          ok: boolean;
          report?: StatementAnalysisReport;
          dataset?: StatementDataset;
          warnings?: string[];
          error?: string;
        };
        if (json.dataset) {
          setEditableDataset(json.dataset);
        }
        if (!res.ok || !json.ok || !json.report) {
          setReport(null);
          setWarnings(json.warnings ?? []);
          throw new Error(json.error || `Unable to analyze ${sym}.`);
        }
        applyLoadedReport(json.report, sym);
      } catch (err) {
        setValidationError(
          err instanceof Error ? err.message : `Unable to load ${sym} statements.`
        );
      } finally {
        setLoading(false);
      }
    },
    [applyLoadedReport, tickerInput]
  );

  const runBatchScan = useCallback(
    async (forceRefresh = false, preferredSymbol?: string) => {
      if (!tickerListKey) {
        setScanning(false);
        return;
      }
      setScanning(true);
      try {
        const res = await fetch(
          `/api/financials?autoScan=1&tickers=${encodeURIComponent(
            tickerListKey
          )}${forceRefresh ? "&refresh=1" : ""}`
        );
        const json = (await res.json()) as {
          ok: boolean;
          scannedAt?: string;
          summaries?: AutoScanSummary[];
          reportsBySymbol?: Record<string, StatementAnalysisReport>;
          error?: string;
        };
        if (!res.ok || !json.ok || !json.summaries) {
          throw new Error(json.error || "Automated statement scan failed.");
        }
        if (json.reportsBySymbol) {
          for (const [sym, rep] of Object.entries(json.reportsBySymbol)) {
            clientReportCache.set(sym, rep);
          }
        }
        const ts = json.scannedAt || new Date().toISOString();
        clientScanCache.set(tickerListKey, {
          scannedAt: ts,
          summaries: json.summaries,
        });
        setScanSummaries(json.summaries);
        setScannedAt(ts);

        const targetSym = (preferredSymbol || initialSymbol).toUpperCase();
        const targetRep =
          clientReportCache.get(targetSym) ||
          (json.summaries[0]
            ? clientReportCache.get(json.summaries[0].symbol)
            : undefined);
        if (targetRep) {
          applyLoadedReport(
            targetRep,
            clientReportCache.has(targetSym)
              ? targetSym
              : json.summaries[0].symbol
          );
        }
      } catch (err) {
        setValidationError(
          err instanceof Error
            ? err.message
            : "Automated financial scan unavailable."
        );
      } finally {
        setScanning(false);
      }
    },
    [applyLoadedReport, initialSymbol, tickerListKey]
  );

  // Automatic batch scan whenever this section's ticker universe mounts/changes (e.g. Watchlist updated)
  useEffect(() => {
    if (!tickerListKey) {
      Promise.resolve().then(() => {
        setScanSummaries([]);
        setScanning(false);
      });
      return;
    }

    const cachedBatch = clientScanCache.get(tickerListKey);
    if (cachedBatch) {
      Promise.resolve().then(() => {
        setScanSummaries(cachedBatch.summaries);
        setScannedAt(cachedBatch.scannedAt);
        const targetRep =
          clientReportCache.get(initialSymbol) ||
          (cachedBatch.summaries[0]
            ? clientReportCache.get(cachedBatch.summaries[0].symbol)
            : undefined);
        if (targetRep) {
          applyLoadedReport(
            targetRep,
            clientReportCache.has(initialSymbol)
              ? initialSymbol
              : cachedBatch.summaries[0].symbol
          );
        }
        setScanning(false);
      });
      return;
    }

    let cancelled = false;
    fetch(
      `/api/financials?autoScan=1&tickers=${encodeURIComponent(tickerListKey)}`
    )
      .then((res) => res.json())
      .then(
        (json: {
          ok: boolean;
          scannedAt?: string;
          summaries?: AutoScanSummary[];
          reportsBySymbol?: Record<string, StatementAnalysisReport>;
          error?: string;
        }) => {
          if (cancelled) return;
          if (!json.ok || !json.summaries) {
            setValidationError(
              json.error || "Automated statement scan unavailable."
            );
            setScanning(false);
            return;
          }
          if (json.reportsBySymbol) {
            for (const [sym, rep] of Object.entries(json.reportsBySymbol)) {
              clientReportCache.set(sym, rep);
            }
          }
          const ts = json.scannedAt || new Date().toISOString();
          clientScanCache.set(tickerListKey, {
            scannedAt: ts,
            summaries: json.summaries,
          });
          setScanSummaries(json.summaries);
          setScannedAt(ts);

          const targetRep =
            clientReportCache.get(initialSymbol) ||
            (json.summaries[0]
              ? clientReportCache.get(json.summaries[0].symbol)
              : undefined);
          if (targetRep) {
            applyLoadedReport(
              targetRep,
              clientReportCache.has(initialSymbol)
                ? initialSymbol
                : json.summaries[0].symbol
            );
          }
          setScanning(false);
        }
      )
      .catch(() => {
        if (!cancelled) {
          setValidationError("Unable to run automated statement scan.");
          setScanning(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [applyLoadedReport, initialSymbol, tickerListKey]);

  // Auto-sync whenever the user clicks a stock card/chart inside this section
  const lastSyncedRef = useRef<string>(initialSymbol);
  useEffect(() => {
    const nextSym = (syncedSymbol || "").trim().toUpperCase();
    if (!nextSym || nextSym === lastSyncedRef.current) return;
    lastSyncedRef.current = nextSym;

    const cached = clientReportCache.get(nextSym);
    if (cached) {
      Promise.resolve().then(() => applyLoadedReport(cached, nextSym));
      return;
    }

    let cancelled = false;
    fetch(`/api/financials?symbol=${encodeURIComponent(nextSym)}`)
      .then((res) => res.json())
      .then(
        (json: {
          ok: boolean;
          report?: StatementAnalysisReport;
          dataset?: StatementDataset;
          warnings?: string[];
          error?: string;
        }) => {
          if (cancelled) return;
          if (json.dataset) setEditableDataset(json.dataset);
          if (!json.ok || !json.report) {
            setReport(null);
            setActiveSymbol(nextSym);
            setWarnings(json.warnings ?? []);
            setValidationError(json.error || `Unable to analyze ${nextSym}.`);
            return;
          }
          applyLoadedReport(json.report, nextSym);
        }
      )
      .catch(() => {
        if (!cancelled) {
          setValidationError(`Unable to fetch statements for ${nextSym}.`);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [applyLoadedReport, syncedSymbol]);

  const runCustomAnalysis = async (datasetToRun: StatementDataset) => {
    setLoading(true);
    setValidationError("");
    try {
      const res = await fetch("/api/financials", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ dataset: datasetToRun }),
      });
      const json = (await res.json()) as {
        ok: boolean;
        report?: StatementAnalysisReport;
        error?: string;
      };
      if (!res.ok || !json.ok || !json.report) {
        setReport(null);
        throw new Error(
          json.error ||
            "Statement validation failed. Check required rows and balance."
        );
      }
      setReport(json.report);
      setEditableDataset(json.report.dataset);
    } catch (err) {
      setValidationError(
        err instanceof Error ? err.message : "Validation failed."
      );
    } finally {
      setLoading(false);
    }
  };

  const handleDownloadExcel = async () => {
    if (!editableDataset) return;
    setExporting(true);
    setValidationError("");
    try {
      const res = await fetch("/api/financials/export", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ dataset: editableDataset }),
      });
      if (!res.ok) {
        const errJson = (await res.json().catch(() => ({}))) as {
          error?: string;
        };
        throw new Error(errJson.error || "Excel export failed.");
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      const slug = (
        editableDataset.symbol ||
        editableDataset.companyName ||
        "COMPANY"
      ).replace(/[^A-Za-z0-9_-]+/g, "_");
      link.href = url;
      link.download = `MARKTICKR_${slug}_Statement_Analysis.xlsx`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      setValidationError(
        err instanceof Error ? err.message : "Unable to export Excel report."
      );
    } finally {
      setExporting(false);
    }
  };

  const latestZ = report?.altmanZ[report.altmanZ.length - 1] ?? null;
  const latestPio = report?.piotroski[report.piotroski.length - 1] ?? null;
  const years = editableDataset?.years ?? [];

  const ratioCategories = useMemo(() => {
    if (!report) return [];
    const groups: Array<RatioRow["category"]> = [
      "Profitability",
      "Liquidity & Leverage",
      "Efficiency",
      "Earnings Quality",
    ];
    return groups.map((cat) => ({
      category: cat,
      rows: report.ratios.filter((r) => r.category === cat),
    }));
  }, [report]);

  const updateCell = (
    item: RequiredLineItem,
    yearIdx: number,
    raw: string
  ) => {
    if (!editableDataset) return;
    const num = Number(raw);
    const nextRows = { ...editableDataset.rows };
    const nextSeries = [...nextRows[item]];
    nextSeries[yearIdx] = Number.isFinite(num) ? num : 0;
    nextRows[item] = nextSeries;
    setEditableDataset({ ...editableDataset, rows: nextRows });
  };

  const accentBorder =
    scope === "india" ? "border-amber-500/35" : "border-cyan-500/35";
  const badgeStyle =
    scope === "india"
      ? "border-amber-500/40 bg-amber-500/10 text-amber-300"
      : "border-cyan-500/40 bg-cyan-500/10 text-cyan-300";

  if (!tickerListKey && !report) {
    return (
      <div
        className={`mt-6 rounded-2xl border ${accentBorder} bg-[var(--mtk-panel)] p-4 text-xs text-slate-400`}
      >
        Add any US or Indian NSE stock to your Watchlist to activate the
        automated Financial Statement Analysis Engine here.
      </div>
    );
  }

  return (
    <div
      className={`mt-6 rounded-2xl border ${accentBorder} bg-[var(--mtk-panel)] p-5 shadow-[0_12px_36px_rgba(2,6,23,0.45)]`}
    >
      {/* Panel Header */}
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-800/80 pb-4">
        <div>
          <div className="mb-1 flex flex-wrap items-center gap-2">
            <span
              className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-widest ${badgeStyle}`}
            >
              AUTOMATED FINANCIAL STATEMENT ANALYSIS ENGINE
            </span>
            <span className="rounded-full border border-emerald-500/35 bg-emerald-500/10 px-2 py-0.5 text-[10px] font-semibold text-emerald-300">
              13 Ratios · Altman Z · Piotroski F/9 · Balance Gate (≤ 1%)
            </span>
          </div>
          <h3 className="text-lg font-semibold text-white">
            {title ||
              (scope === "india"
                ? "NSE Fundamental Health & Red-Flag Scanner"
                : scope === "watchlist"
                  ? "Watchlist Equities Statement Scanner"
                  : "US Equities Fundamental Health & Red-Flag Scanner")}
          </h3>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void runBatchScan(true, activeSymbol)}
            disabled={scanning}
            className="rounded-lg border border-slate-700 bg-[var(--mtk-control)] px-2.5 py-1.5 text-xs font-semibold text-slate-200 transition hover:border-cyan-400/60 hover:text-white disabled:opacity-50"
          >
            {scanning ? "Scanning..." : "Re-Scan"}
          </button>
          <button
            type="button"
            onClick={() => void handleDownloadExcel()}
            disabled={!report || exporting || Boolean(validationError)}
            className="rounded-lg border border-emerald-500/60 bg-emerald-500/15 px-3 py-1.5 text-xs font-bold text-emerald-300 transition hover:bg-emerald-400 hover:text-slate-950 disabled:opacity-45"
          >
            {exporting ? "Exporting..." : "Export Excel (.xlsx)"}
          </button>
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            className="rounded-lg bg-cyan-400 px-3 py-1.5 text-xs font-bold text-slate-950 transition hover:bg-cyan-300"
          >
            {expanded ? "Hide Full Engine ▴" : "Open Full Engine ▾"}
          </button>
        </div>
      </div>

      {/* Automated Stock Scan Strip */}
      <div className="mt-4">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400">
          <span className="font-semibold uppercase tracking-wider text-slate-300">
            Live Screener ({scanSummaries.length} Audited) — Click any ticker to
            inspect
          </span>
          {scannedAt && (
            <span className="text-slate-500">
              Auto-scanned {new Date(scannedAt).toLocaleTimeString()}
            </span>
          )}
        </div>

        {scanning && scanSummaries.length === 0 ? (
          <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
            {Array.from({
              length: Math.max(1, Math.min(4, defaultTickers.length)),
            }).map((_, idx) => (
              <div
                key={idx}
                className="h-20 animate-pulse rounded-xl border border-slate-800 bg-[var(--mtk-inset)]"
              />
            ))}
          </div>
        ) : (
          <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
            {scanSummaries.map((item) => {
              const isSelected =
                activePreset === "live" && activeSymbol === item.symbol;
              return (
                <button
                  key={item.symbol}
                  type="button"
                  onClick={() => {
                    setTickerInput(item.symbol);
                    void loadRealTicker(item.symbol);
                  }}
                  className={`rounded-xl border p-3 text-left transition ${
                    isSelected
                      ? scope === "india"
                        ? "border-amber-400 bg-amber-950/25"
                        : "border-cyan-400 bg-cyan-950/25"
                      : "border-slate-800 bg-[var(--mtk-inset)] hover:border-slate-600"
                  }`}
                >
                  <div className="flex items-center justify-between gap-1">
                    <span className="text-xs font-bold text-white">
                      {item.symbol}
                    </span>
                    <span
                      className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${
                        item.redFlagCount === 0
                          ? "bg-emerald-500/20 text-emerald-300"
                          : item.redFlagCount >= 3
                            ? "bg-rose-500/20 text-rose-300"
                            : "bg-amber-500/20 text-amber-300"
                      }`}
                    >
                      {item.redFlagCount === 0
                        ? "CLEAN"
                        : `${item.redFlagCount} FLAG${
                            item.redFlagCount > 1 ? "S" : ""
                          }`}
                    </span>
                  </div>
                  <div className="mt-1.5 flex items-center justify-between text-[11px]">
                    <span className="text-slate-400">
                      Pio{" "}
                      <strong className="text-white">
                        {item.piotroski !== null ? `${item.piotroski}/9` : "—"}
                      </strong>
                    </span>
                    <span
                      className={`font-bold ${
                        item.altmanZone === "Safe"
                          ? "text-emerald-300"
                          : item.altmanZone === "Grey"
                            ? "text-amber-300"
                            : "text-rose-300"
                      }`}
                    >
                      Z {item.altmanZ !== null ? item.altmanZ.toFixed(2) : "—"}
                    </span>
                    <span className="font-semibold text-cyan-300">
                      {formatGrowthPct(item.revCagr)}
                    </span>
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Validation Error / Notices */}
      {validationError && (
        <div className="mt-4 rounded-xl border border-rose-500/50 bg-rose-950/35 p-3.5 text-xs text-rose-200">
          <p className="font-bold text-rose-300">
            Validation Gate Stopped Analysis ({activeSymbol})
          </p>
          <p className="mt-1">{validationError}</p>
        </div>
      )}

      {warnings.length > 0 && (
        <div className="mt-3 rounded-xl border border-amber-500/40 bg-amber-950/25 p-3 text-xs text-amber-200">
          <p className="font-semibold text-amber-300">
            Upstream Statement Notices ({warnings.length})
          </p>
          <ul className="mt-1 list-disc space-y-0.5 pl-4">
            {warnings.map((w, idx) => (
              <li key={idx}>{w}</li>
            ))}
          </ul>
        </div>
      )}

      {/* Active Company Summary + Quick Red Flags */}
      {report && (
        <div className="mt-4 rounded-xl border border-slate-800 bg-[var(--mtk-inset)] p-4">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="text-slate-400">
              <span className="font-bold text-white">
                {report.dataset.companyName}
              </span>{" "}
              · {report.dataset.currencyUnit} · {years[0]}–
              {years[years.length - 1]}{" "}
              <span className="ml-1 inline-block rounded border border-slate-700 bg-[var(--mtk-panel)] px-2 py-0.5 text-[10px] font-medium text-cyan-200">
                {report.dataset.source}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded-full border border-emerald-500/40 bg-emerald-500/10 px-2 py-0.5 text-[11px] font-semibold text-emerald-300">
                ✓ 20/20 Rows Balanced (≤ 1%)
              </span>
              {onAskAi && (
                <button
                  type="button"
                  onClick={() =>
                    onAskAi(
                      `Interpret these financial statement analysis results for ${report.dataset.companyName}: Revenue CAGR ${formatGrowthPct(report.cagr.revenue)}, Net Income CAGR ${formatGrowthPct(report.cagr.netIncome)}, Altman Z ${latestZ?.zScore.toFixed(2) ?? "N/A"} (${latestZ?.zone ?? ""}), Piotroski F ${latestPio ? `${latestPio.score}/9` : "N/A"}, Flags: ${report.redFlags.length > 0 ? report.redFlags.map((f) => f.message).join("; ") : "None triggered"}. Explain what an analyst should investigate next.`,
                      report.dataset.symbol?.startsWith("SAMPLE_")
                        ? "NONE"
                        : report.dataset.symbol
                    )
                  }
                  className="rounded-full border border-sky-400/50 bg-sky-500/10 px-2.5 py-0.5 text-[11px] font-semibold text-sky-200 hover:border-sky-300"
                >
                  Ask AI About Flags
                </button>
              )}
            </div>
          </div>

          <div className="mt-3 grid gap-2.5 sm:grid-cols-2 lg:grid-cols-5">
            <div className="rounded-lg border border-slate-800/80 bg-[var(--mtk-panel)] p-2.5">
              <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                Rev {report.cagr.periods}Y CAGR
              </p>
              <p className="mt-0.5 text-lg font-bold text-cyan-300 tabular-nums">
                {formatGrowthPct(report.cagr.revenue)}
              </p>
            </div>
            <div className="rounded-lg border border-slate-800/80 bg-[var(--mtk-panel)] p-2.5">
              <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                NI {report.cagr.periods}Y CAGR
              </p>
              <p className="mt-0.5 text-lg font-bold text-white tabular-nums">
                {formatGrowthPct(report.cagr.netIncome)}
              </p>
            </div>
            <div className="rounded-lg border border-slate-800/80 bg-[var(--mtk-panel)] p-2.5">
              <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                Altman Z ({latestZ?.year})
              </p>
              <p className="mt-0.5 flex items-baseline gap-1.5 text-lg font-bold text-white tabular-nums">
                <span>{latestZ ? latestZ.zScore.toFixed(2) : "—"}</span>
                {latestZ && (
                  <span
                    className={`rounded px-1.5 py-0.5 text-[9px] font-bold uppercase ${
                      latestZ.zone === "Safe"
                        ? "bg-emerald-500/20 text-emerald-300"
                        : latestZ.zone === "Grey"
                          ? "bg-amber-500/20 text-amber-300"
                          : "bg-rose-500/20 text-rose-300"
                    }`}
                  >
                    {latestZ.zone}
                  </span>
                )}
              </p>
            </div>
            <div className="rounded-lg border border-slate-800/80 bg-[var(--mtk-panel)] p-2.5">
              <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                Piotroski F ({latestPio?.year})
              </p>
              <p className="mt-0.5 flex items-baseline gap-1.5 text-lg font-bold text-white tabular-nums">
                <span>{latestPio ? `${latestPio.score}/9` : "—"}</span>
                {latestPio && (
                  <span
                    className={`rounded px-1.5 py-0.5 text-[9px] font-bold uppercase ${
                      latestPio.band === "Strong"
                        ? "bg-emerald-500/20 text-emerald-300"
                        : latestPio.band === "Moderate"
                          ? "bg-amber-500/20 text-amber-300"
                          : "bg-rose-500/20 text-rose-300"
                    }`}
                  >
                    {latestPio.band}
                  </span>
                )}
              </p>
            </div>
            <div className="rounded-lg border border-slate-800/80 bg-[var(--mtk-panel)] p-2.5">
              <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                Red Flags
              </p>
              <p
                className={`mt-0.5 text-lg font-bold tabular-nums ${
                  report.redFlags.length === 0
                    ? "text-emerald-300"
                    : "text-rose-400"
                }`}
              >
                {report.redFlags.length === 0
                  ? "0 (Clean)"
                  : `${report.redFlags.length} Flagged`}
              </p>
            </div>
          </div>

          {/* Inline Preview of Triggered Red Flags when collapsed */}
          {!expanded && report.redFlags.length > 0 && (
            <div className="mt-3 flex flex-wrap items-center gap-2 text-xs">
              <span className="font-semibold text-rose-300">Alerts:</span>
              {report.redFlags.map((flag) => (
                <button
                  key={flag.id}
                  type="button"
                  onClick={() => {
                    setActiveTab("flags");
                    setExpanded(true);
                  }}
                  className="rounded-md border border-rose-500/40 bg-rose-950/30 px-2 py-0.5 text-[11px] text-rose-200 hover:border-rose-400"
                >
                  {flag.title} ({flag.observed})
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Full Expandable Engine View */}
      {expanded && (
        <div className="mt-4">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 pb-3">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void loadRealTicker();
              }}
              className="flex flex-wrap items-center gap-2"
            >
              <input
                type="text"
                value={tickerInput}
                onChange={(e) => setTickerInput(e.target.value)}
                placeholder={
                  scope === "india"
                    ? "Analyze any NSE ticker (e.g. HDFCBANK.NS, LT.NS)"
                    : "Analyze any company ticker (e.g. TSLA, AMZN, KO)"
                }
                className="w-72 rounded-lg border border-slate-700 bg-[var(--mtk-inset)] px-3 py-1.5 text-xs text-white placeholder-slate-400 outline-none focus:border-cyan-400"
              />
              <button
                type="submit"
                disabled={loading || !tickerInput.trim()}
                className="rounded-lg bg-cyan-400 px-3 py-1.5 text-xs font-bold text-slate-950 transition hover:bg-cyan-300 disabled:opacity-50"
              >
                {loading ? "Analyzing..." : "Analyze Ticker"}
              </button>
            </form>

            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="text-[11px] text-slate-500">QA Cases:</span>
              <button
                type="button"
                onClick={() => void loadPreset("healthy")}
                className={`rounded border px-2 py-1 text-[11px] font-semibold ${
                  activePreset === "healthy"
                    ? "border-emerald-400 bg-emerald-500/20 text-emerald-200"
                    : "border-slate-700 bg-[var(--mtk-inset)] text-slate-300"
                }`}
              >
                Healthy Sample
              </button>
              <button
                type="button"
                onClick={() => void loadPreset("troubled")}
                className={`rounded border px-2 py-1 text-[11px] font-semibold ${
                  activePreset === "troubled"
                    ? "border-rose-400 bg-rose-500/20 text-rose-200"
                    : "border-slate-700 bg-[var(--mtk-inset)] text-slate-300"
                }`}
              >
                Troubled Sample
              </button>
            </div>
          </div>

          <div className="mt-3 flex flex-wrap gap-2 border-b border-slate-800 pb-3">
            {(
              [
                {
                  id: "flags",
                  label: `Red Flags & Rules (${report?.redFlags.length ?? 0})`,
                },
                { id: "ratios", label: "13 Ratios & YoY Trends" },
                { id: "scores", label: "Altman Z & Piotroski F (9 Tests)" },
                { id: "statements", label: "Statements (20 Rows · Edit)" },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                  activeTab === tab.id
                    ? "bg-cyan-400 text-slate-950"
                    : "border border-slate-700 bg-[var(--mtk-inset)] text-slate-300 hover:border-cyan-400/60 hover:text-white"
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          {/* Tab 1: Red Flags */}
          {activeTab === "flags" && report && (
            <div className="mt-4 space-y-3">
              {report.redFlags.length === 0 ? (
                <div className="rounded-xl border border-emerald-500/35 bg-emerald-950/20 p-4 text-xs text-emerald-200">
                  <p className="font-bold text-emerald-300">
                    No red flags triggered
                  </p>
                  <p className="mt-1 text-slate-300">
                    All 9 profitability, cash conversion, working-capital
                    efficiency, liquidity, coverage, and Altman distress rules
                    passed for {years[years.length - 1]}.
                  </p>
                </div>
              ) : (
                report.redFlags.map((flag) => (
                  <div
                    key={flag.id}
                    className={`rounded-xl border p-3.5 ${
                      flag.severity === "critical"
                        ? "border-rose-500/45 bg-rose-950/20"
                        : "border-amber-500/45 bg-amber-950/15"
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span
                          className={`rounded px-2 py-0.5 text-[10px] font-bold uppercase ${
                            flag.severity === "critical"
                              ? "bg-rose-500/25 text-rose-200"
                              : "bg-amber-500/25 text-amber-200"
                          }`}
                        >
                          {flag.severity}
                        </span>
                        <span className="text-sm font-semibold text-white">
                          {flag.title}
                        </span>
                      </div>
                      <span className="font-mono text-xs text-slate-300">
                        {flag.observed}
                      </span>
                    </div>
                    <p className="mt-1.5 text-xs font-medium text-rose-100">
                      {flag.message}
                    </p>
                    <div className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-slate-400">
                      <span>
                        <strong className="text-slate-300">Rule:</strong>{" "}
                        {flag.rule}
                      </span>
                      <span>
                        <strong className="text-slate-300">
                          Why it matters:
                        </strong>{" "}
                        {flag.interviewNote}
                      </span>
                    </div>
                  </div>
                ))
              )}
            </div>
          )}

          {/* Tab 2: 13 Ratios & Growth */}
          {activeTab === "ratios" && report && (
            <div className="mt-4 space-y-5">
              {ratioCategories.map((group) => (
                <div key={group.category} className="overflow-x-auto">
                  <h4 className="mb-1.5 text-xs font-bold uppercase tracking-wider text-cyan-300">
                    {group.category}
                  </h4>
                  <table className="w-full min-w-[600px] border-collapse text-xs">
                    <thead>
                      <tr className="border-b border-slate-800 text-slate-400">
                        <th className="py-1.5 text-left font-semibold">
                          Ratio
                        </th>
                        <th className="py-1.5 text-left font-semibold">
                          Formula
                        </th>
                        {years.map((yr) => (
                          <th
                            key={yr}
                            className="py-1.5 text-right font-semibold"
                          >
                            {yr}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {group.rows.map((r) => (
                        <tr key={r.id} className="border-b border-slate-800/60">
                          <td className="py-1.5 font-semibold text-white">
                            {r.label}
                          </td>
                          <td className="py-1.5 font-mono text-[11px] text-slate-400">
                            {r.formula}
                          </td>
                          {r.values.map((val, idx) => (
                            <td
                              key={years[idx]}
                              className="py-1.5 text-right tabular-nums text-slate-200"
                            >
                              {formatRatioCell(val, r.format)}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ))}

              <div className="overflow-x-auto">
                <h4 className="mb-1.5 text-xs font-bold uppercase tracking-wider text-cyan-300">
                  YoY Growth Trends (%)
                </h4>
                <table className="w-full min-w-[600px] border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-slate-800 text-slate-400">
                      <th className="py-1.5 text-left font-semibold">
                        Line Item
                      </th>
                      {years.map((yr) => (
                        <th
                          key={yr}
                          className="py-1.5 text-right font-semibold"
                        >
                          {yr}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {report.yoyGrowth.map((row) => (
                      <tr
                        key={row.lineItem}
                        className="border-b border-slate-800/60"
                      >
                        <td className="py-1 font-medium text-slate-200">
                          {row.lineItem}
                        </td>
                        {row.yoy.map((v, idx) => (
                          <td
                            key={years[idx]}
                            className={`py-1 text-right tabular-nums ${
                              v === null
                                ? "text-slate-500"
                                : v >= 0
                                  ? "text-emerald-300"
                                  : "text-rose-300"
                            }`}
                          >
                            {formatGrowthPct(v)}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* Tab 3: Altman Z & Piotroski F */}
          {activeTab === "scores" && report && (
            <div className="mt-4 space-y-5">
              <div className="overflow-x-auto">
                <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
                  <h4 className="text-xs font-bold uppercase tracking-wider text-cyan-300">
                    Altman Z-Score (Book-Equity 4th Term)
                  </h4>
                  <span className="text-[11px] text-slate-400">
                    Safe &gt; 3.0 · Grey 1.8–3.0 · Distress &lt; 1.8
                  </span>
                </div>
                <table className="w-full min-w-[640px] border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-slate-800 text-slate-400">
                      <th className="py-1.5 text-left">Year</th>
                      <th className="py-1.5 text-right">1.2× WC/TA</th>
                      <th className="py-1.5 text-right">1.4× RE/TA</th>
                      <th className="py-1.5 text-right">3.3× EBIT/TA</th>
                      <th className="py-1.5 text-right">0.6× Eq/TL</th>
                      <th className="py-1.5 text-right">1.0× Sales/TA</th>
                      <th className="py-1.5 text-right">Z-Score</th>
                      <th className="py-1.5 text-right">Zone</th>
                    </tr>
                  </thead>
                  <tbody>
                    {report.altmanZ.map((z) => (
                      <tr key={z.year} className="border-b border-slate-800/60">
                        <td className="py-1.5 font-semibold text-white">
                          {z.year}
                        </td>
                        <td className="py-1.5 text-right tabular-nums text-slate-300">
                          {(1.2 * z.x1WorkingCapitalToAssets).toFixed(2)}
                        </td>
                        <td className="py-1.5 text-right tabular-nums text-slate-300">
                          {(1.4 * z.x2RetainedEarningsToAssets).toFixed(2)}
                        </td>
                        <td className="py-1.5 text-right tabular-nums text-slate-300">
                          {(3.3 * z.x3EbitToAssets).toFixed(2)}
                        </td>
                        <td className="py-1.5 text-right tabular-nums text-slate-300">
                          {(0.6 * z.x4BookEquityToLiabilities).toFixed(2)}
                        </td>
                        <td className="py-1.5 text-right tabular-nums text-slate-300">
                          {z.x5SalesToAssets.toFixed(2)}
                        </td>
                        <td className="py-1.5 text-right font-bold tabular-nums text-white">
                          {z.zScore.toFixed(2)}
                        </td>
                        <td className="py-1.5 text-right">
                          <span
                            className={`rounded px-2 py-0.5 text-[10px] font-bold uppercase ${
                              z.zone === "Safe"
                                ? "bg-emerald-500/20 text-emerald-300"
                                : z.zone === "Grey"
                                  ? "bg-amber-500/20 text-amber-300"
                                  : "bg-rose-500/20 text-rose-300"
                            }`}
                          >
                            {z.zone}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {latestPio && (
                <div>
                  <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                    <h4 className="text-xs font-bold uppercase tracking-wider text-cyan-300">
                      Piotroski F-Score ({latestPio.year} vs{" "}
                      {latestPio.priorYear})
                    </h4>
                    <span className="text-xs font-bold text-white">
                      Total: {latestPio.score} / 9 ({latestPio.band})
                    </span>
                  </div>
                  <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                    {latestPio.tests.map((t) => (
                      <div
                        key={t.id}
                        className={`rounded-lg border p-2.5 text-xs ${
                          t.passed
                            ? "border-emerald-500/35 bg-emerald-950/15"
                            : "border-rose-500/35 bg-rose-950/15"
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-bold text-white">
                            {t.id}: {t.label}
                          </span>
                          <span
                            className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${
                              t.passed
                                ? "bg-emerald-500/25 text-emerald-200"
                                : "bg-rose-500/25 text-rose-200"
                            }`}
                          >
                            {t.passed ? "PASS (1)" : "FAIL (0)"}
                          </span>
                        </div>
                        <p className="mt-1 text-[11px] text-slate-400">
                          {t.rule} ·{" "}
                          <span className="text-slate-200">{t.detail}</span>
                        </p>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Tab 4: Editable 20-Row Statements */}
          {activeTab === "statements" && editableDataset && (
            <div className="mt-4">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs text-slate-400">
                  Inspect auto-loaded filings or edit any cell below (Capex and
                  Interest Expense entered as positive numbers) to test the
                  validation gate.
                </p>
                <button
                  type="button"
                  onClick={() => void runCustomAnalysis(editableDataset)}
                  disabled={loading}
                  className="rounded-lg bg-cyan-400 px-3 py-1.5 text-xs font-bold text-slate-950 transition hover:bg-cyan-300 disabled:opacity-50"
                >
                  {loading ? "Validating..." : "Validate & Re-Analyze"}
                </button>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full min-w-[640px] border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-slate-800 text-slate-400">
                      <th className="py-1.5 text-left font-semibold">
                        Required Line Item
                      </th>
                      {years.map((yr) => (
                        <th
                          key={yr}
                          className="py-1.5 text-right font-semibold"
                        >
                          {yr}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {REQUIRED_ROWS.map((item) => (
                      <tr key={item} className="border-b border-slate-800/60">
                        <td className="py-1 font-medium text-slate-200">
                          {item}
                        </td>
                        {years.map((yr, idx) => (
                          <td key={yr} className="py-1 pl-2 text-right">
                            <input
                              type="number"
                              step="any"
                              value={editableDataset.rows[item]?.[idx] ?? 0}
                              onChange={(e) =>
                                updateCell(item, idx, e.target.value)
                              }
                              aria-label={`${item} ${yr}`}
                              className="w-24 rounded border border-slate-700 bg-[var(--mtk-inset)] px-2 py-0.5 text-right tabular-nums text-white outline-none focus:border-cyan-400"
                            />
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
