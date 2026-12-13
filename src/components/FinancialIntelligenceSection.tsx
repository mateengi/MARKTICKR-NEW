"use client";

import MarkdownRenderer from "@/components/MarkdownRenderer";
import { InstitutionalResearchPanel } from "@/components/InstitutionalResearchPanel";
import RgbCard from "@/components/RgbCard";
import { computeDcfModel, type DcfDrivers } from "@/lib/dcfMath";
import Image from "next/image";
import type {
  BalanceSheetRecord,
  CashFlowRecord,
  CompanyFinancialIntelligence,
  CompanySearchResult,
  ExchangeCode,
  FinancialRatioMetric,
  HistoryRange,
  IncomeStatementRecord,
  StatementPeriodType,
} from "@/lib/financialIntelligence/types";
import type {
  InstitutionalResearchReport,
  ResearchHorizon,
} from "@/lib/research/types";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

type IntelTab =
  | "overview"
  | "income"
  | "balance"
  | "cashflow"
  | "ratios"
  | "history"
  | "ai"
  | "dcf";

type GeminiMiniTab = "insights" | "risks" | "outlook";

const BENCHMARK_QUICK_PICKS: Array<{ symbol: string; label: string; tag: string }> = [
  { symbol: "RELIANCE.NS", label: "RELIANCE", tag: "NSE" },
  { symbol: "TCS.NS", label: "TCS", tag: "NSE" },
  { symbol: "HDFCBANK.NS", label: "HDFCBANK", tag: "NSE" },
  { symbol: "INFY.NS", label: "INFY", tag: "NSE" },
  { symbol: "BSE.NS", label: "BSE", tag: "NSE" },
  { symbol: "TRENT.NS", label: "TRENT", tag: "NSE" },
  { symbol: "AAPL", label: "AAPL", tag: "NASDAQ" },
  { symbol: "MSFT", label: "MSFT", tag: "NASDAQ" },
  { symbol: "NVDA", label: "NVDA", tag: "NASDAQ" },
  { symbol: "AMZN", label: "AMZN", tag: "NASDAQ" },
  { symbol: "TSLA", label: "TSLA", tag: "NASDAQ" },
  { symbol: "GOOGL", label: "GOOGL", tag: "NASDAQ" },
];

type StatementRowDef<T> = {
  key: string;
  label: string;
  format?: "currency" | "eps" | "shares";
  indent?: boolean;
  highlight?: boolean;
  get: (r: T) => number | null | undefined;
};

const INCOME_ROWS: Array<StatementRowDef<IncomeStatementRecord>> = [
  { key: "revenue", label: "Total Revenue", highlight: true, get: (r) => r.revenue },
  { key: "costOfRevenue", label: "Cost of Revenue", indent: true, get: (r) => r.costOfRevenue },
  { key: "grossProfit", label: "Gross Profit", highlight: true, get: (r) => r.grossProfit },
  { key: "operatingExpenses", label: "Operating Expenses", get: (r) => r.operatingExpenses },
  { key: "researchAndDevelopment", label: "Research & Development", indent: true, get: (r) => r.researchAndDevelopment },
  { key: "sgaExpenses", label: "SG&A Expenses", indent: true, get: (r) => r.sgaExpenses },
  { key: "ebitda", label: "EBITDA", highlight: true, get: (r) => r.ebitda },
  { key: "depreciationAndAmortization", label: "Depreciation & Amortisation", indent: true, get: (r) => r.depreciationAndAmortization },
  { key: "ebit", label: "Operating Income (EBIT)", highlight: true, get: (r) => r.ebit },
  { key: "operatingIncome", label: "Operating Income", highlight: true, get: (r) => r.operatingIncome ?? r.ebit },
  { key: "interestExpense", label: "Interest Expense", get: (r) => r.interestExpense },
  { key: "otherIncomeExpense", label: "Other Income / (Expense)", get: (r) => r.otherIncomeExpense ?? null },
  { key: "incomeBeforeTax", label: "Income Before Tax", get: (r) => r.incomeBeforeTax },
  { key: "incomeTax", label: "Income Tax", get: (r) => r.incomeTax },
  { key: "netIncome", label: "Net Income", highlight: true, get: (r) => r.netIncome },
  { key: "basicEps", label: "Basic EPS", format: "eps", get: (r) => r.basicEps },
  { key: "dilutedEps", label: "EPS (Diluted)", format: "eps", get: (r) => r.dilutedEps },
  { key: "basicSharesOutstanding", label: "Basic Shares Outstanding", format: "shares", get: (r) => r.basicSharesOutstanding },
  { key: "dilutedSharesOutstanding", label: "Diluted Shares Outstanding", format: "shares", get: (r) => r.dilutedSharesOutstanding },
];

const BALANCE_ROWS: Array<StatementRowDef<BalanceSheetRecord>> = [
  { key: "cashAndCashEquivalents", label: "Cash & Cash Equivalents", get: (r) => r.cashAndCashEquivalents },
  { key: "shortTermInvestments", label: "Short-Term Investments", indent: true, get: (r) => r.shortTermInvestments },
  { key: "accountsReceivable", label: "Accounts Receivable", get: (r) => r.accountsReceivable },
  { key: "inventory", label: "Inventory", get: (r) => r.inventory },
  { key: "otherCurrentAssets", label: "Other Current Assets", indent: true, get: (r) => r.otherCurrentAssets ?? null },
  { key: "currentAssets", label: "Current Assets", highlight: true, get: (r) => r.currentAssets },
  { key: "propertyPlantEquipment", label: "Property, Plant & Equipment", get: (r) => r.propertyPlantEquipment ?? null },
  { key: "goodwill", label: "Goodwill", indent: true, get: (r) => r.goodwill ?? null },
  { key: "intangibleAssets", label: "Intangible Assets", indent: true, get: (r) => r.intangibleAssets ?? null },
  { key: "otherNonCurrentAssets", label: "Other Non-Current Assets", indent: true, get: (r) => r.otherNonCurrentAssets ?? null },
  { key: "totalAssets", label: "Total Assets", highlight: true, get: (r) => r.totalAssets },
  { key: "accountsPayable", label: "Accounts Payable", get: (r) => r.accountsPayable },
  { key: "shortTermDebt", label: "Short-Term Debt", indent: true, get: (r) => r.shortTermDebt },
  { key: "longTermDebt", label: "Long-Term Debt", indent: true, get: (r) => r.longTermDebt },
  { key: "leaseLiabilities", label: "Lease Liabilities", indent: true, get: (r) => r.leaseLiabilities ?? null },
  { key: "deposits", label: "Deposits (Banking)", indent: true, get: (r) => r.deposits },
  { key: "currentLiabilities", label: "Current Liabilities", highlight: true, get: (r) => r.currentLiabilities },
  { key: "totalLiabilities", label: "Total Liabilities", highlight: true, get: (r) => r.totalLiabilities },
  { key: "shareholdersEquity", label: "Shareholders' Equity", highlight: true, get: (r) => r.shareholdersEquity },
  { key: "retainedEarnings", label: "Retained Earnings", indent: true, get: (r) => r.retainedEarnings },
  { key: "totalLiabilitiesAndEquity", label: "Total Liabilities & Equity", get: (r) => r.totalLiabilitiesAndEquity ?? null },
  { key: "totalDebt", label: "Total Debt", get: (r) => r.totalDebt },
  { key: "netDebt", label: "Net Debt", get: (r) => r.netDebt },
  { key: "minorityInterest", label: "Minority Interest", get: (r) => r.minorityInterest },
];

const CASHFLOW_ROWS: Array<StatementRowDef<CashFlowRecord>> = [
  { key: "netIncome", label: "Net Income", get: (r) => r.netIncome },
  { key: "depreciationAndAmortization", label: "Depreciation & Amortisation", get: (r) => r.depreciationAndAmortization },
  { key: "stockBasedCompensation", label: "Stock-Based Compensation", indent: true, get: (r) => r.stockBasedCompensation ?? null },
  { key: "deferredTaxes", label: "Deferred Taxes", indent: true, get: (r) => r.deferredTaxes ?? null },
  { key: "changesInWorkingCapital", label: "Changes in Working Capital", get: (r) => r.changesInWorkingCapital },
  { key: "operatingCashFlow", label: "Operating CF", highlight: true, get: (r) => r.operatingCashFlow },
  { key: "capitalExpenditure", label: "Capital Expenditure", get: (r) => r.capitalExpenditure },
  { key: "acquisitions", label: "Acquisitions", indent: true, get: (r) => r.acquisitions },
  { key: "investingCashFlow", label: "Investing CF", highlight: true, get: (r) => r.investingCashFlow },
  { key: "debtIssued", label: "Debt Issued", indent: true, get: (r) => r.debtIssued },
  { key: "debtRepaid", label: "Debt Repaid", indent: true, get: (r) => r.debtRepaid },
  { key: "equityIssued", label: "Equity Issued", indent: true, get: (r) => r.equityIssued ?? null },
  { key: "dividendsPaid", label: "Dividends Paid", indent: true, get: (r) => r.dividendsPaid },
  { key: "shareBuybacks", label: "Share Buybacks", indent: true, get: (r) => r.shareBuybacks },
  { key: "financingCashFlow", label: "Financing CF", highlight: true, get: (r) => r.financingCashFlow },
  { key: "beginningCash", label: "Beginning Cash", indent: true, get: (r) => r.beginningCash ?? null },
  { key: "netChangeInCash", label: "Net Change in Cash", get: (r) => r.netChangeInCash },
  { key: "endingCash", label: "Ending Cash", indent: true, get: (r) => r.endingCash ?? null },
  { key: "freeCashFlow", label: "Free Cash Flow", highlight: true, get: (r) => r.freeCashFlow },
];

function formatCompactBn(val: number | null | undefined, currency: string): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return "—";
  const sym = currency === "INR" ? "₹" : "$";
  const sign = val < 0 ? "-" : "";
  const abs = Math.abs(val);
  if (currency === "INR") {
    const cr = abs / 1e7;
    if (cr >= 100_000) return `${sign}${sym}${(cr / 1e5).toFixed(2)}L Cr`;
    return `${sign}${sym}${cr.toLocaleString("en-IN", { maximumFractionDigits: 0 })} Cr`;
  }
  if (abs >= 1e12) return `${sign}${sym}${(abs / 1e12).toFixed(2)}T`;
  if (abs >= 1e9) return `${sign}${sym}${(abs / 1e9).toFixed(1)}B`;
  if (abs >= 1e6) return `${sign}${sym}${(abs / 1e6).toFixed(1)}M`;
  return `${sign}${sym}${abs.toFixed(0)}`;
}

function formatScaledValue(
  val: number | null | undefined,
  currency: string,
  format: "currency" | "eps" | "shares" = "currency",
  compactScale = true,
  withSuffix = true
): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return "—";
  if (format === "eps") {
    const sym = currency === "INR" ? "₹" : "$";
    return `${val < 0 ? "-" : ""}${sym}${Math.abs(val).toFixed(2)}`;
  }
  if (format === "shares") {
    if (currency === "INR") return `${(val / 1e7).toFixed(2)} Cr`;
    return `${(val / 1e6).toFixed(1)}M`;
  }
  const sym = currency === "INR" ? "₹" : "$";
  if (!compactScale) {
    return `${val < 0 ? "-" : ""}${sym}${Math.abs(val).toLocaleString("en-US", {
      maximumFractionDigits: 0,
    })}`;
  }
  if (currency === "INR") {
    const cr = val / 1e7;
    const formatted = Math.abs(cr).toLocaleString("en-IN", {
      minimumFractionDigits: Math.abs(cr) < 100 ? 1 : 0,
      maximumFractionDigits: Math.abs(cr) < 100 ? 1 : 0,
    });
    const text = withSuffix ? `${sym}${formatted} Cr` : formatted;
    return val < 0 ? `(${text})` : text;
  }
  const mn = val / 1e6;
  const formatted = Math.abs(mn).toLocaleString("en-US", {
    minimumFractionDigits: Math.abs(mn) < 100 ? 1 : 0,
    maximumFractionDigits: Math.abs(mn) < 100 ? 1 : 0,
  });
  const text = withSuffix ? `${sym}${formatted}M` : formatted;
  return val < 0 ? `(${text})` : text;
}

function formatRatioMetric(r?: FinancialRatioMetric, currency = "USD"): string {
  if (!r) return "—";
  if (!r.applicable) return "N/A";
  if (r.value === null || !Number.isFinite(r.value)) return "—";
  if (r.format === "pct") return `${(r.value * 100).toFixed(1)}%`;
  if (r.format === "multiple") return `${r.value.toFixed(1)}x`;
  if (r.format === "days") return `${r.value.toFixed(1)} d`;
  if (r.format === "amount") {
    if (r.id === "eps") {
      const sym = (r.currency || currency) === "INR" ? "₹" : "$";
      return `${r.value < 0 ? "-" : ""}${sym}${Math.abs(r.value).toFixed(2)}`;
    }
    return formatCompactBn(r.value, r.currency || currency);
  }
  return r.value.toFixed(2);
}

/**
 * Dual-series smooth glowing SVG chart matching the dark sapphire terminal theme.
 */
function RevenueProfitSvgChart({
  points,
  currency,
}: {
  points: CompanyFinancialIntelligence["historicalTrends"];
  currency: string;
}) {
  if (points.length === 0) {
    return (
      <div className="flex h-48 items-center justify-center text-xs text-slate-500">
        No trend points available.
      </div>
    );
  }

  const w = 440;
  const h = 190;
  const padL = 42;
  const padR = 24;
  const padT = 26;
  const padB = 26;
  const innerW = w - padL - padR;
  const innerH = h - padT - padB;

  const revs = points.map((p) => p.revenue ?? 0);
  const nis = points.map((p) => p.netIncome ?? 0);
  const maxVal = Math.max(1, ...revs, ...nis);
  const minVal = Math.min(0, ...nis);
  const span = Math.max(1, maxVal - minVal);

  const xAt = (idx: number) =>
    points.length === 1
      ? padL + innerW / 2
      : padL + (idx / (points.length - 1)) * innerW;
  const yAt = (val: number) => padT + innerH - ((val - minVal) / span) * innerH;

  const revCoords = points.map((p, idx) => ({
    x: xAt(idx),
    y: yAt(p.revenue ?? 0),
    val: p.revenue,
    label: p.label.replace(/FY/, "").slice(0, 6),
  }));
  const niCoords = points.map((p, idx) => ({
    x: xAt(idx),
    y: yAt(p.netIncome ?? 0),
    val: p.netIncome,
  }));

  const revLine = revCoords.map((c, i) => `${i === 0 ? "M" : "L"} ${c.x} ${c.y}`).join(" ");
  const niLine = niCoords.map((c, i) => `${i === 0 ? "M" : "L"} ${c.x} ${c.y}`).join(" ");
  const revArea = `${revLine} L ${revCoords[revCoords.length - 1].x} ${h - padB} L ${revCoords[0].x} ${h - padB} Z`;
  const niArea = `${niLine} L ${niCoords[niCoords.length - 1].x} ${h - padB} L ${niCoords[0].x} ${h - padB} Z`;

  return (
    <svg viewBox={`0 0 ${w} ${h}`} className="h-48 w-full overflow-visible">
      <defs>
        <linearGradient id="mtkRevArea" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#38bdf8" stopOpacity="0.32" />
          <stop offset="100%" stopColor="#38bdf8" stopOpacity="0.01" />
        </linearGradient>
        <linearGradient id="mtkNiArea" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#10b981" stopOpacity="0.28" />
          <stop offset="100%" stopColor="#10b981" stopOpacity="0.01" />
        </linearGradient>
      </defs>

      {[0, 0.33, 0.66, 1].map((t) => {
        const y = padT + innerH * (1 - t);
        const tickVal = minVal + span * t;
        return (
          <g key={t}>
            <line
              x1={padL}
              y1={y}
              x2={w - padR}
              y2={y}
              stroke="rgba(148,163,184,0.12)"
              strokeDasharray="3 3"
            />
            <text
              x={padL - 6}
              y={y + 3}
              textAnchor="end"
              fill="#64748b"
              fontSize="9"
            >
              {formatCompactBn(tickVal, currency).replace(/[₹$]/, "")}
            </text>
          </g>
        );
      })}

      <path d={revArea} fill="url(#mtkRevArea)" />
      <path d={niArea} fill="url(#mtkNiArea)" />
      <path d={revLine} fill="none" stroke="#38bdf8" strokeWidth="2.4" />
      <path d={niLine} fill="none" stroke="#10b981" strokeWidth="2.2" />

      {revCoords.map((c, idx) => (
        <g key={`r-${idx}`}>
          <circle cx={c.x} cy={c.y} r="3.4" fill="#38bdf8" stroke="#061026" strokeWidth="1.5" />
          {points.length <= 6 && (
            <text
              x={c.x}
              y={c.y - 8}
              textAnchor="middle"
              fill="#e2e8f0"
              fontSize="8.5"
              fontWeight="600"
            >
              {formatCompactBn(c.val, currency).replace(/[₹$]/, "")}
            </text>
          )}
          <text
            x={c.x}
            y={h - 6}
            textAnchor="middle"
            fill="#94a3b8"
            fontSize="9.5"
          >
            {c.label}
          </text>
        </g>
      ))}

      {niCoords.map((c, idx) => (
        <g key={`n-${idx}`}>
          <circle cx={c.x} cy={c.y} r="3.2" fill="#10b981" stroke="#061026" strokeWidth="1.5" />
          {points.length <= 6 && (
            <text
              x={c.x}
              y={c.y - 7}
              textAnchor="middle"
              fill="#6ee7b7"
              fontSize="8.5"
              fontWeight="600"
            >
              {formatCompactBn(c.val, currency).replace(/[₹$]/, "")}
            </text>
          )}
        </g>
      ))}
    </svg>
  );
}

function CompanyLogoBadge({
  displayTicker,
  name,
  region,
  logoUrl,
  websiteDomain,
}: {
  displayTicker: string;
  name: string;
  region: "INDIA" | "US";
  logoUrl?: string | null;
  websiteDomain?: string | null;
}) {
  const candidates = useMemo(() => {
    const urls: string[] = [];
    const bare = displayTicker.trim().toUpperCase();
    if (logoUrl) urls.push(logoUrl);
    if (region === "US" && bare) {
      urls.push(
        `https://images.financialmodelingprep.com/symbol/${encodeURIComponent(bare)}.png`,
        `https://assets.parqet.com/logos/symbol/${encodeURIComponent(bare)}?format=png`
      );
    }
    if (websiteDomain) {
      urls.push(
        `https://www.google.com/s2/favicons?domain=${encodeURIComponent(websiteDomain)}&sz=128`
      );
    }
    if (region === "INDIA" && bare) {
      urls.push(
        `https://financialmodelingprep.com/image-stock/${encodeURIComponent(bare)}.NS.png`
      );
    }
    return [...new Set(urls)];
  }, [displayTicker, logoUrl, region, websiteDomain]);

  const [attemptIdx, setAttemptIdx] = useState(0);

  const activeSrc = attemptIdx < candidates.length ? candidates[attemptIdx] : null;

  return (
    <RgbCard
      variant="rgb"
      hoverable={false}
      interactiveSpotlight={false}
      outerClassName="shrink-0 rounded-2xl shadow-[0_0_24px_rgba(56,189,248,0.28)]"
      className="flex h-14 w-14 items-center justify-center rounded-[14px] bg-[#071127] p-1.5"
    >
      {activeSrc ? (
        <div className="flex h-full w-full items-center justify-center overflow-hidden rounded-[10px] bg-white/95 p-1">
          <Image
            key={activeSrc}
            src={activeSrc}
            alt={`${name} logo`}
            width={44}
            height={44}
            unoptimized
            className="h-full w-full object-contain"
            onError={() => setAttemptIdx((i) => i + 1)}
          />
        </div>
      ) : (
        <span className="text-base font-extrabold tracking-tight text-white">
          {displayTicker.slice(0, 4)}
        </span>
      )}
    </RgbCard>
  );
}

export default function FinancialIntelligenceSection({
  controlledSymbol,
  onSymbolChange,
  onRunDcfAndAnalyst,
}: {
  controlledSymbol?: string;
  onSymbolChange?: (symbol: string) => void;
  onRunDcfAndAnalyst?: (prompt: string, symbol: string) => void;
}) {
  const [localSymbol, setLocalSymbol] = useState("AAPL");
  const selectedSymbol = controlledSymbol ?? localSymbol;

  const [periodMode, setPeriodMode] = useState<StatementPeriodType>("annual");
  const [range, setRange] = useState<HistoryRange>("5y");
  const [sortOrder, setSortOrder] = useState<"desc" | "asc">("desc");
  const [compactScale, setCompactScale] = useState(true);
  const [activeTab, setActiveTab] = useState<IntelTab>("overview");
  const [ratioCardCat, setRatioCardCat] =
    useState<FinancialRatioMetric["category"]>("Profitability");
  const [geminiMiniTab, setGeminiMiniTab] = useState<GeminiMiniTab>("insights");

  const [searchQuery, setSearchQuery] = useState("");
  const [exchangeFilter, setExchangeFilter] = useState<
    "ALL" | "INDIA" | "US" | ExchangeCode
  >("ALL");
  const [searchResults, setSearchResults] = useState<CompanySearchResult[]>([]);
  const [searching, setSearching] = useState(false);

  const [data, setData] = useState<CompanyFinancialIntelligence | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");

  const [aiReport, setAiReport] = useState<{
    research: string;
    periodLabel: string;
    sourceProvider: string;
    retrievedAt: string;
    cached: boolean;
  } | null>(null);
  const [aiLoading, setAiLoading] = useState(false);
  const [aiError, setAiError] = useState("");
  const [instHorizon, setInstHorizon] = useState<ResearchHorizon>("3y");
  const [instReport, setInstReport] =
    useState<InstitutionalResearchReport | null>(null);
  const [instLoading, setInstLoading] = useState(false);
  const [instError, setInstError] = useState("");
  const instAbortRef = useRef<AbortController | null>(null);
  const instReqSeqRef = useRef(0);
  const [showHealthDrawer, setShowHealthDrawer] = useState(false);
  const [expandedRatioId, setExpandedRatioId] = useState<string | null>(null);

  const loadCompanyBundle = useCallback(
    (sym: string, pMode: StatementPeriodType, rRange: HistoryRange) => {
      setLoading(true);
      setLoadError("");
      setAiReport(null);
      setAiError("");
      setInstReport(null);
      setInstError("");
      fetch(
        `/api/financials/${encodeURIComponent(
          sym
        )}/analysis?period=${pMode}&range=${rRange}`
      )
        .then((res) => res.json())
        .then(
          (
            json: {
              ok: boolean;
              error?: string;
            } & Partial<CompanyFinancialIntelligence>
          ) => {
            if (!json.ok || !json.overview) {
              setLoadError(
                json.error || `Unable to load financial intelligence for ${sym}.`
              );
              setLoading(false);
              return;
            }
            setData(json as CompanyFinancialIntelligence);
            setLoading(false);
          }
        )
        .catch(() => {
          setLoadError("Financial statements service unreachable right now.");
          setLoading(false);
        });
    },
    []
  );

  useEffect(() => {
    let cancelled = false;
    instAbortRef.current?.abort();
    instReqSeqRef.current += 1;
    Promise.resolve().then(() => {
      if (cancelled) return;
      setInstReport(null);
      setInstError("");
      setInstLoading(false);
    });
    fetch(
      `/api/financials/${encodeURIComponent(
        selectedSymbol
      )}/analysis?period=${periodMode}&range=${range}`
    )
      .then((res) => res.json())
      .then(
        (
          json: {
            ok: boolean;
            error?: string;
          } & Partial<CompanyFinancialIntelligence>
        ) => {
          if (cancelled) return;
          if (!json.ok || !json.overview) {
            setLoadError(
              json.error ||
                `Unable to retrieve financial intelligence for ${selectedSymbol}.`
            );
            setLoading(false);
            return;
          }
          setData(json as CompanyFinancialIntelligence);
          setLoading(false);
        }
      )
      .catch(() => {
        if (!cancelled) {
          setLoadError("Unable to reach financial intelligence API.");
          setLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [periodMode, range, selectedSymbol]);

  useEffect(() => {
    const q = searchQuery.trim();
    if (!q) {
      Promise.resolve().then(() => {
        setSearchResults([]);
        setSearching(false);
      });
      return;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => {
      setSearching(true);
      fetch(
        `/api/financials/search?q=${encodeURIComponent(
          q
        )}&exchange=${exchangeFilter}`,
        { signal: controller.signal }
      )
        .then((r) => r.json())
        .then((json: { ok: boolean; results?: CompanySearchResult[] }) => {
          if (json.ok && Array.isArray(json.results)) {
            setSearchResults(json.results);
          }
          setSearching(false);
        })
        .catch(() => {
          setSearching(false);
        });
    }, 250);

    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [exchangeFilter, searchQuery]);

  const orderedIncome = useMemo(() => {
    const arr = data?.incomeStatements ?? [];
    return sortOrder === "desc" ? arr : [...arr].reverse();
  }, [data, sortOrder]);

  const orderedBalance = useMemo(() => {
    const arr = data?.balanceSheets ?? [];
    return sortOrder === "desc" ? arr : [...arr].reverse();
  }, [data, sortOrder]);

  const orderedCashFlow = useMemo(() => {
    const arr = data?.cashFlows ?? [];
    return sortOrder === "desc" ? arr : [...arr].reverse();
  }, [data, sortOrder]);

  const ratioById = useMemo(
    () => new Map((data?.ratios ?? []).map((r) => [r.id, r])),
    [data]
  );

  const ratioGroups = useMemo(() => {
    if (!data?.ratios) return [];
    const cats: Array<FinancialRatioMetric["category"]> = [
      "Profitability",
      "Liquidity",
      "Leverage",
      "Valuation",
      "Efficiency",
      "Cash Flow",
    ];
    return cats.map((c) => ({
      category: c,
      items: data.ratios.filter((r) => r.category === c),
    }));
  }, [data]);

  // Live DCF model computed client-side cleanly via @/lib/dcfMath from actual retrieved inputs
  const liveDcfPreview = useMemo(() => {
    if (!data) return null;
    const di = data.dcfInputs;
    if (!di.available || di.baseRevenue === null || di.baseRevenue <= 0) return null;
    const baseRevenue = di.baseRevenue;
    const growthFromTrends =
      data.historicalTrends
        .slice()
        .reverse()
        .find((t) => t.revenueGrowthPct !== null)?.revenueGrowthPct ?? 8.0;
    const drivers: DcfDrivers = {
      baseRevenueBn: baseRevenue / 1e9,
      revenueGrowthPct: Math.max(-5, Math.min(25, Number(growthFromTrends.toFixed(1)))),
      ebitMarginPct: Number((di.operatingMarginPct ?? 20).toFixed(1)),
      daPctOfRev: Number((di.daPctOfRevenue ?? 4.0).toFixed(1)),
      capexPctOfRev: Number((di.capexPctOfRevenue ?? 5.0).toFixed(1)),
      nwcPctOfRev: Number((di.workingCapitalPctOfRevenue ?? 1.5).toFixed(1)),
      taxRatePct: Number((di.effectiveTaxRatePct ?? (data.overview.region === "INDIA" ? 25 : 18)).toFixed(1)),
      waccPct: data.overview.region === "INDIA" ? 11.0 : 9.2,
      terminalGrowthPct: data.overview.region === "INDIA" ? 4.5 : 2.8,
      netDebtBn: (di.netDebt ?? 0) / 1e9,
      sharesBn:
        di.dilutedShares && di.dilutedShares > 0
          ? di.dilutedShares / 1e9
          : data.overview.spotPrice && data.overview.marketCap
            ? data.overview.marketCap / data.overview.spotPrice / 1e9
            : 1.0,
      isEquity: true,
      sourceNote: `${di.reportingPeriod} · ${di.sourceProvider}`,
    };
    const model = computeDcfModel(drivers);
    const upsidePct =
      data.overview.spotPrice && data.overview.spotPrice > 0 && model.impliedSharePrice > 0
        ? ((model.impliedSharePrice - data.overview.spotPrice) /
            data.overview.spotPrice) *
          100
        : null;
    return { drivers, model, upsidePct };
  }, [data]);

  const revenueCagrPct = useMemo(() => {
    const pts = data?.historicalTrends ?? [];
    if (pts.length < 2) return null;
    const first = pts[0]?.revenue;
    const last = pts[pts.length - 1]?.revenue;
    if (!first || !last || first <= 0 || last <= 0) return null;
    const n = pts.length - 1;
    return ((Math.pow(last / first, 1 / n) - 1) * 100);
  }, [data]);

  const handleSelectCompany = (sym: string) => {
    setSearchQuery("");
    setSearchResults([]);
    setLoading(true);
    setAiReport(null);
    setAiError("");
    setInstReport(null);
    setInstError("");
    setLocalSymbol(sym);
    onSymbolChange?.(sym);
  };

  const runInstitutionalResearch = async () => {
    if (!data) return;
    instAbortRef.current?.abort();
    const controller = new AbortController();
    instAbortRef.current = controller;
    const reqId = ++instReqSeqRef.current;

    setInstLoading(true);
    setInstError("");
    try {
      const targetSym = data.overview.canonicalId || data.overview.symbol;
      const res = await fetch(
        `/api/financials/${encodeURIComponent(targetSym)}/research`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: controller.signal,
          body: JSON.stringify({
            period: periodMode,
            range,
            horizon: instHorizon,
          }),
        }
      );
      const json = (await res.json()) as {
        ok: boolean;
        error?: string;
        cached?: boolean;
        report?: InstitutionalResearchReport;
      };
      if (instReqSeqRef.current !== reqId) return;
      if (!res.ok || !json.ok || !json.report) {
        throw new Error(json.error || "Institutional AI Research failed.");
      }
      setInstReport({
        ...json.report,
        cached: Boolean(json.cached ?? json.report.cached),
      });
    } catch (err) {
      if (instReqSeqRef.current !== reqId) return;
      if (err instanceof DOMException && err.name === "AbortError") return;
      setInstError(
        err instanceof Error
          ? err.message
          : "Unable to generate Institutional AI Research."
      );
    } finally {
      if (instReqSeqRef.current === reqId) {
        setInstLoading(false);
      }
    }
  };

  const runAiFundamentalResearch = async () => {
    if (!data) return;
    setAiLoading(true);
    setAiError("");
    try {
      const res = await fetch(
        `/api/financials/${encodeURIComponent(data.overview.symbol)}/analysis`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ period: periodMode, range }),
        }
      );
      const json = (await res.json()) as {
        ok: boolean;
        error?: string;
        research?: string;
        periodLabel?: string;
        sourceProvider?: string;
        retrievedAt?: string;
        cached?: boolean;
      };
      if (!res.ok || !json.ok || !json.research) {
        throw new Error(json.error || "AI Fundamental Research failed.");
      }
      setAiReport({
        research: json.research,
        periodLabel: json.periodLabel || data.overview.latestReportDate || "",
        sourceProvider: json.sourceProvider || data.overview.statementProvider,
        retrievedAt: json.retrievedAt || data.overview.retrievedAt,
        cached: Boolean(json.cached),
      });
    } catch (err) {
      setAiError(
        err instanceof Error
          ? err.message
          : "Unable to generate AI Fundamental Research."
      );
    } finally {
      setAiLoading(false);
    }
  };

  const exportCsv = () => {
    if (!data) return;
    const esc = (v: string) => `"${v.replace(/"/g, '""')}"`;
    const lines: string[] = [];

    if (activeTab === "ratios") {
      lines.push(["Category", "Ratio", "Value", "Formula", "Period", "Note"].map(esc).join(","));
      for (const r of data.ratios) {
        lines.push(
          [
            r.category,
            r.label,
            formatRatioMetric(r),
            r.formula,
            r.reportingPeriod,
            r.notApplicableReason || "",
          ]
            .map((x) => esc(String(x)))
            .join(",")
        );
      }
    } else if (activeTab === "history") {
      lines.push(
        ["Period", "Report Date", "Revenue", "Net Income", "FCF", "Op Margin %", "ROE %", "Debt/Equity", "Growth %"]
          .map(esc)
          .join(",")
      );
      for (const h of data.historicalTrends) {
        lines.push(
          [
            h.label,
            h.reportDate,
            h.revenue ?? "",
            h.netIncome ?? "",
            h.freeCashFlow ?? "",
            h.operatingMarginPct?.toFixed(2) ?? "",
            h.roePct?.toFixed(2) ?? "",
            h.debtToEquity?.toFixed(2) ?? "",
            h.revenueGrowthPct?.toFixed(2) ?? "",
          ]
            .map((x) => esc(String(x)))
            .join(",")
        );
      }
    } else {
      const records =
        activeTab === "balance"
          ? orderedBalance
          : activeTab === "cashflow"
            ? orderedCashFlow
            : orderedIncome;
      const rowDefs =
        activeTab === "balance"
          ? BALANCE_ROWS
          : activeTab === "cashflow"
            ? CASHFLOW_ROWS
            : INCOME_ROWS;

      lines.push(
        ["Line Item", `Unit (${data.overview.currency})`, ...records.map((r) => r.label)]
          .map(esc)
          .join(",")
      );
      for (const def of rowDefs) {
        lines.push(
          [
            def.label,
            def.format === "eps" ? `${data.overview.currency}/share` : data.overview.currency,
            ...records.map((rec) => {
              const v = (def.get as (x: unknown) => number | null | undefined)(rec);
              return v === null || v === undefined ? "" : String(v);
            }),
          ]
            .map(esc)
            .join(",")
        );
      }
    }

    const blob = new Blob([lines.join("\n")], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `MARKTICKR_${data.overview.symbol}_${activeTab}_${periodMode}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const overview = data?.overview;
  const currency = overview?.currency || "USD";
  const latestInc = orderedIncome[0] ?? null;
  const latestBs = orderedBalance[0] ?? null;
  const latestCf = orderedCashFlow[0] ?? null;

  return (
    <section id="financial-intelligence" className="mb-8 scroll-mt-28">
      <div className="mtk-glass-shell rounded-2xl p-5 sm:p-6">
        {/* Top Terminal Bar: Back | Wide Pill Search | Exchange Switcher | Scale | Export */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-blue-400/15 pb-4">
          <div className="flex items-center gap-2.5">
            <a
              href="#markets"
              className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-medium text-slate-300 transition hover:bg-blue-500/10 hover:text-cyan-300"
            >
              <span>← Back to Markets</span>
            </a>
            <span className="hidden rounded-full border border-cyan-400/30 bg-cyan-500/10 px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-widest text-cyan-300 sm:inline-block">
              Financial Intelligence
            </span>
          </div>

          <div className="relative w-full max-w-md flex-1">
            <div className="flex items-center rounded-full border border-blue-400/25 bg-[#040a18]/90 px-3.5 py-1.5 shadow-inner focus-within:border-cyan-400">
              <span className="mr-2 text-xs text-slate-400">🔍</span>
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search companies... (e.g. AAPL, RELIANCE, TCS)"
                aria-label="Search Indian and US equities"
                className="w-full bg-transparent text-xs text-white placeholder-slate-400 outline-none"
              />
              {searching && (
                <span className="ml-2 shrink-0 text-[10px] text-cyan-300">
                  ...
                </span>
              )}
            </div>

            {searchResults.length > 0 && (
              <div className="absolute left-0 right-0 top-full z-40 mt-1.5 max-h-72 overflow-y-auto rounded-xl border border-blue-400/30 bg-[#050c1d] p-1.5 shadow-2xl">
                {searchResults.map((res) => (
                  <button
                    key={`${res.exchange}-${res.symbol}`}
                    type="button"
                    onClick={() => handleSelectCompany(res.symbol)}
                    className="flex w-full items-center justify-between gap-2 rounded-lg px-3 py-2 text-left text-xs transition hover:bg-blue-500/15"
                  >
                    <div className="min-w-0">
                      <span className="font-bold text-white">{res.symbol}</span>
                      <span className="ml-2 truncate text-slate-300">
                        {res.name}
                      </span>
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5">
                      <span
                        className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${
                          res.region === "INDIA"
                            ? "bg-amber-500/20 text-amber-300"
                            : "bg-cyan-500/20 text-cyan-300"
                        }`}
                      >
                        {res.exchange}
                      </span>
                      <span className="text-[10px] text-slate-500">
                        {res.currency}
                      </span>
                    </div>
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="Filter exchange"
              value={exchangeFilter}
              onChange={(e) =>
                setExchangeFilter(
                  e.target.value as "ALL" | "INDIA" | "US" | ExchangeCode
                )
              }
              className="rounded-lg border border-blue-400/25 bg-[#071024] px-2.5 py-1.5 text-xs font-medium text-slate-200 outline-none focus:border-cyan-400"
            >
              <option value="ALL">All Markets</option>
              <option value="US">US Markets</option>
              <option value="INDIA">India NSE/BSE</option>
              <option value="NASDAQ">NASDAQ</option>
              <option value="NYSE">NYSE</option>
              <option value="NSE">NSE</option>
              <option value="BSE">BSE</option>
            </select>

            <button
              type="button"
              onClick={() => setCompactScale((v) => !v)}
              className="rounded-lg border border-blue-400/25 bg-[#071024] px-2.5 py-1.5 text-xs font-medium text-slate-200 hover:border-cyan-400"
            >
              {compactScale
                ? currency === "INR"
                  ? "₹ Cr"
                  : `${currency} M`
                : currency}
            </button>

            <button
              type="button"
              onClick={() => setShowHealthDrawer((v) => !v)}
              className="rounded-lg border border-blue-400/25 bg-[#071024] px-2.5 py-1.5 text-xs font-medium text-slate-200 hover:border-cyan-400"
            >
              {data?.dataQuality
                ? `Quality ${data.dataQuality.overallScore}/100 (${data.dataQuality.grade}) · Audit (${data.validation.issues.length})`
                : `Audit (${data?.validation.issues.length ?? 0})`}
            </button>

            <button
              type="button"
              onClick={exportCsv}
              disabled={!data}
              className="rounded-lg border border-blue-400/35 bg-blue-500/15 px-3 py-1.5 text-xs font-semibold text-cyan-200 transition hover:bg-blue-500/30 disabled:opacity-40"
            >
              ↓ Export Report
            </button>
          </div>
        </div>

        {/* Benchmark Quick Pills */}
        <div className="mt-3 flex flex-wrap items-center gap-1.5">
          {BENCHMARK_QUICK_PICKS.map((p) => (
            <button
              key={p.symbol}
              type="button"
              onClick={() => handleSelectCompany(p.symbol)}
              className={`rounded-md border px-2 py-0.5 text-[11px] font-semibold transition ${
                selectedSymbol === p.symbol
                  ? p.tag === "NSE"
                    ? "border-amber-400/70 bg-amber-500/20 text-amber-200 shadow-[0_0_12px_rgba(245,158,11,0.25)]"
                    : "mtk-tab-glow text-white"
                  : "border-slate-800 bg-[#060d1f] text-slate-400 hover:border-blue-400/40 hover:text-slate-200"
              }`}
            >
              {p.label}
              <span className="ml-1 text-[9px] opacity-65">{p.tag}</span>
            </button>
          ))}
        </div>

        {/* Provider Health, Data Quality & Accounting Audit Drawer */}
        {showHealthDrawer && data && (
          <div className="mt-4 space-y-4 rounded-xl border border-blue-400/20 bg-[#050b1a] p-4">
            {data.dataQuality && (
              <div className="rounded-xl border border-cyan-500/25 bg-[#071124] p-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h4 className="text-xs font-bold uppercase tracking-wider text-cyan-300">
                      Institutional Data Quality Score
                    </h4>
                    <p className="mt-0.5 text-[11px] text-slate-400">
                      {data.dataQuality.explanation}
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="rounded-lg border border-cyan-400/40 bg-cyan-500/15 px-2.5 py-1 text-xs font-bold text-cyan-200 tabular-nums">
                      {data.dataQuality.overallScore}/100 · Grade {data.dataQuality.grade}
                    </span>
                    <span className="rounded-lg border border-slate-700 bg-[#050b1a] px-2.5 py-1 text-[11px] text-slate-300 tabular-nums">
                      Coverage {data.dataQuality.dataCoveragePct}% · Provenance{" "}
                      {data.dataQuality.provenanceCoveragePct}%
                    </span>
                  </div>
                </div>

                <div className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
                  {data.dataQuality.dimensions.map((d) => (
                    <div
                      key={d.id}
                      title={d.details.join(" ")}
                      className="rounded-lg border border-slate-800/80 bg-[#050b1a] px-3 py-2 text-[11px]"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-slate-200">{d.label}</span>
                        <span
                          className={`font-bold tabular-nums ${
                            d.status === "good"
                              ? "text-emerald-300"
                              : d.status === "warning"
                                ? "text-amber-300"
                                : "text-rose-300"
                          }`}
                        >
                          {d.score}/100
                        </span>
                      </div>
                      <p className="mt-0.5 truncate text-[10px] text-slate-400">
                        {d.summary}
                      </p>
                    </div>
                  ))}
                </div>

                <div className="mt-2.5 flex flex-wrap gap-x-4 gap-y-1 text-[10px] text-slate-400">
                  <span>
                    Statement Updated:{" "}
                    <strong className="text-slate-200">
                      {data.dataQuality.freshness.fundamentalRetrievedAt || "—"}
                    </strong>
                  </span>
                  <span>
                    Quote Updated:{" "}
                    <strong className="text-slate-200">
                      {data.dataQuality.freshness.marketQuoteRetrievedAt || "—"}
                    </strong>
                  </span>
                  <span>
                    Sources:{" "}
                    <strong className="text-slate-200">
                      {data.dataQuality.sources.join(" · ") || "Unavailable"}
                    </strong>
                  </span>
                </div>
              </div>
            )}

            <div className="grid gap-4 lg:grid-cols-2">
              <div>
                <h4 className="mb-2 text-xs font-bold uppercase tracking-wider text-cyan-300">
                  Provider Health &amp; Credentials
                </h4>
                <div className="space-y-1.5 text-xs">
                  {data.providerHealth.map((ph) => (
                    <div
                      key={ph.provider}
                      className="flex items-start justify-between gap-2 rounded-lg border border-slate-800/80 bg-[#081227] px-3 py-2"
                    >
                      <div>
                        <span className="font-semibold text-white">{ph.provider}</span>
                        <p className="text-[11px] text-slate-400">
                          {ph.lastError ? `${ph.lastError} — ${ph.note}` : ph.note}
                        </p>
                      </div>
                      <span
                        className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-bold uppercase ${
                          ph.status === "healthy"
                            ? "bg-emerald-500/20 text-emerald-300"
                            : ph.status === "degraded"
                              ? "bg-amber-500/20 text-amber-300"
                              : "bg-rose-500/20 text-rose-300"
                        }`}
                      >
                        {ph.status}
                      </span>
                    </div>
                  ))}
                </div>
              </div>

              <div>
                <h4 className="mb-2 text-xs font-bold uppercase tracking-wider text-cyan-300">
                  Accounting Validation Audit ({data.validation.checkedPeriods} Periods)
                </h4>
                {data.validation.issues.length === 0 ? (
                  <div className="rounded-lg border border-emerald-500/35 bg-emerald-950/20 p-3 text-xs text-emerald-200">
                    ✓ All accounting checks passed with zero balance-sheet or
                    currency variances.
                  </div>
                ) : (
                  <div className="max-h-52 space-y-1.5 overflow-y-auto text-xs">
                    {data.validation.issues.map((iss) => (
                      <div
                        key={iss.id}
                        className={`rounded-lg border px-3 py-2 ${
                          iss.severity === "error"
                            ? "border-rose-500/40 bg-rose-950/25 text-rose-200"
                            : iss.severity === "warning"
                              ? "border-amber-500/40 bg-amber-950/20 text-amber-200"
                              : "border-slate-700 bg-[#081227] text-slate-300"
                        }`}
                      >
                        <span className="font-bold uppercase">
                          [{iss.severity}] {iss.periodLabel}:
                        </span>{" "}
                        {iss.message}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

        {/* Loading / Error */}
        {loading && (
          <div className="mt-5 space-y-3">
            <div className="h-24 animate-pulse rounded-xl bg-blue-950/30" />
            <div className="h-72 animate-pulse rounded-xl bg-blue-950/25" />
          </div>
        )}

        {!loading && loadError && (
          <div className="mt-5 rounded-xl border border-rose-500/50 bg-rose-950/30 p-5 text-sm text-rose-200">
            <p className="font-bold text-rose-300">Provider Unavailable</p>
            <p className="mt-1">{loadError}</p>
          </div>
        )}

        {!loading && !loadError && overview && data && (
          <>
            {/* Hero Company Identity Card */}
            <div className="mtk-glass-card relative mt-4 overflow-hidden rounded-xl p-4">
              <div
                aria-hidden="true"
                className="mtk-rgb-animated pointer-events-none absolute inset-x-0 top-0 h-[2px] opacity-85"
                style={{
                  backgroundImage:
                    "linear-gradient(90deg, #ff004c, #ff8a00, #ffee00, #00ff85, #00d5ff, #7a00ff, #ff00c8, #ff004c)",
                }}
              />
              <div className="flex flex-wrap items-center justify-between gap-4">
                <div className="flex items-center gap-3.5">
                  <CompanyLogoBadge
                    key={`${overview.symbol}:${overview.logoUrl ?? ""}`}
                    displayTicker={overview.displayTicker}
                    name={overview.name}
                    region={overview.region}
                    logoUrl={overview.logoUrl}
                    websiteDomain={overview.websiteDomain}
                  />
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="text-xl font-bold text-white">
                        {overview.name} ({overview.displayTicker})
                      </h2>
                      <span
                        title={`Verified via ${overview.statementProvider}`}
                        className="inline-flex h-4 w-4 items-center justify-center rounded-full bg-blue-500 text-[10px] font-bold text-white"
                      >
                        ✓
                      </span>
                      {overview.industryClass === "financial_institution" && (
                        <span className="rounded-full border border-amber-400/40 bg-amber-500/15 px-2 py-0.5 text-[10px] font-semibold text-amber-200">
                          Bank / Financial Mode
                        </span>
                      )}
                    </div>
                    <p className="mt-0.5 text-xs text-slate-300">
                      <span className="font-semibold text-cyan-300">
                        {overview.exchange}
                      </span>{" "}
                      · {overview.sector || "Global Equities"}
                      {overview.industry ? ` · ${overview.industry}` : ""}
                    </p>
                    <p className="mt-1 text-xs text-slate-400">
                      Market Cap:{" "}
                      <strong className="text-white">
                        {formatCompactBn(overview.marketCap, currency)}
                      </strong>{" "}
                      | Latest Price:{" "}
                      <strong className="text-white">
                        {overview.spotPrice !== null
                          ? `${currency === "INR" ? "₹" : "$"}${overview.spotPrice.toLocaleString(
                              "en-US",
                              {
                                minimumFractionDigits: 2,
                                maximumFractionDigits: 2,
                              }
                            )}`
                          : "—"}
                      </strong>{" "}
                      {overview.priceChangePct !== null && (
                        <span
                          className={`font-semibold ${
                            overview.priceChangePct >= 0
                              ? "text-emerald-400"
                              : "text-rose-400"
                          }`}
                        >
                          {overview.priceChangePct >= 0 ? "▲ +" : "▼ "}
                          {overview.priceChangePct.toFixed(2)}%
                        </span>
                      )}{" "}
                      ·{" "}
                      <span className="text-[11px] text-slate-500">
                        {overview.statementProvider} ({overview.latestReportDate || "—"})
                      </span>
                    </p>
                  </div>
                </div>

                {/* 5 Real Header KPI Badges */}
                <div className="grid grid-cols-2 gap-4 border-t border-slate-800/80 pt-3 sm:flex sm:flex-wrap sm:items-center sm:gap-6 sm:border-t-0 sm:pt-0">
                  {[
                    {
                      label: "P/E",
                      value: formatRatioMetric(ratioById.get("pe")),
                      color: "text-cyan-400",
                    },
                    {
                      label: "P/B",
                      value: formatRatioMetric(ratioById.get("pb")),
                      color: "text-amber-400",
                    },
                    {
                      label: "ROE",
                      value: formatRatioMetric(ratioById.get("roe")),
                      color: "text-sky-400",
                    },
                    {
                      label: "Dividend Yield",
                      value: formatRatioMetric(ratioById.get("div_yield")),
                      color: "text-emerald-400",
                    },
                    {
                      label: "Net Margin",
                      value: formatRatioMetric(ratioById.get("net_margin")),
                      color: "text-indigo-300",
                    },
                  ].map((kpi) => (
                    <div key={kpi.label} className="min-w-[68px]">
                      <p className={`text-[11px] font-medium ${kpi.color}`}>
                        {kpi.label}
                      </p>
                      <p className="text-base font-bold text-white tabular-nums">
                        {kpi.value}
                      </p>
                    </div>
                  ))}
                </div>
              </div>

              {data.availabilityNote && (
                <div className="mt-3 rounded-lg border border-amber-500/40 bg-amber-950/25 px-3 py-2 text-xs text-amber-200">
                  {data.availabilityNote}
                </div>
              )}
            </div>

            {/* Horizontal Navigation Tabs */}
            <div className="mt-4 flex flex-wrap items-center gap-2">
              {(
                [
                  { id: "overview", label: "Overview" },
                  { id: "income", label: "Income Statement" },
                  { id: "balance", label: "Balance Sheet" },
                  { id: "cashflow", label: "Cash Flow" },
                  { id: "ratios", label: "Financial Ratios" },
                  { id: "history", label: "Historical Analysis" },
                  { id: "ai", label: "AI Research" },
                  { id: "dcf", label: "DCF Valuation" },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  className={`rounded-lg border px-3.5 py-2 text-xs font-semibold transition ${
                    activeTab === tab.id
                      ? "mtk-tab-glow text-white"
                      : "border-blue-400/15 bg-[#071124] text-slate-300 hover:border-blue-400/45 hover:text-white"
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            {/* OVERVIEW BENTO DASHBOARD (Matches Reference Screenshot Structure) */}
            {activeTab === "overview" && (
              <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-12">
                {/* Left 8 Columns */}
                <div className="flex flex-col gap-4 lg:col-span-8">
                  {/* Top Pair: Income Snapshot + Revenue/Profit Trend */}
                  <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                    {/* Card 1: Income Statement Snapshot */}
                    <div className="mtk-glass-card rounded-xl p-4">
                      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <h3 className="text-sm font-bold text-white">
                            Income Statement
                          </h3>
                          <p className="text-[11px] text-slate-400">
                            {periodMode === "quarterly"
                              ? "Quarterly Filings"
                              : periodMode === "ttm"
                                ? "Trailing 12 Months"
                                : "Annual Filings"}{" "}
                            ({currency === "INR" ? "₹ Crores" : `${currency} Millions`})
                          </p>
                        </div>

                        <div className="flex items-center gap-1">
                          <div className="inline-flex rounded-md border border-blue-400/20 bg-[#050b19] p-0.5 text-[10px]">
                            {(["annual", "quarterly", "ttm"] as const).map(
                              (p) => (
                                <button
                                  key={p}
                                  type="button"
                                  onClick={() => {
                                    setPeriodMode(p);
                                    loadCompanyBundle(selectedSymbol, p, range);
                                  }}
                                  className={`rounded px-2 py-0.5 font-semibold uppercase ${
                                    periodMode === p
                                      ? "bg-blue-600 text-white"
                                      : "text-slate-400 hover:text-white"
                                  }`}
                                >
                                  {p === "quarterly"
                                    ? "Qtr"
                                    : p === "annual"
                                      ? "Annual"
                                      : "TTM"}
                                </button>
                              )
                            )}
                          </div>
                          {periodMode !== "ttm" && (
                            <select
                              aria-label="Historical range"
                              value={range}
                              onChange={(e) => {
                                const r = e.target.value as HistoryRange;
                                setRange(r);
                                loadCompanyBundle(selectedSymbol, periodMode, r);
                              }}
                              className="rounded-md border border-blue-400/20 bg-[#050b19] px-1.5 py-0.5 text-[10px] font-semibold text-slate-200 outline-none"
                            >
                              <option value="5y">5Y</option>
                              <option value="10y">10Y</option>
                            </select>
                          )}
                        </div>
                      </div>

                      <div className="overflow-x-auto">
                        <table className="w-full border-collapse text-[11px]">
                          <thead>
                            <tr className="border-b border-slate-800 text-slate-400">
                              <th className="py-1.5 text-left font-medium">
                                Particulars
                              </th>
                              {orderedIncome.slice(0, 4).map((rec) => (
                                <th
                                  key={rec.periodKey}
                                  className="py-1.5 text-right font-medium"
                                >
                                  {rec.label.split(" ")[0]}
                                </th>
                              ))}
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-800/50">
                            {[
                              { label: "Total Revenue", fn: (r: IncomeStatementRecord) => r.revenue },
                              { label: "Gross Profit", fn: (r: IncomeStatementRecord) => r.grossProfit },
                              { label: "Operating Income", fn: (r: IncomeStatementRecord) => r.ebit },
                              { label: "Net Income", fn: (r: IncomeStatementRecord) => r.netIncome },
                              { label: "EPS (Diluted)", fn: (r: IncomeStatementRecord) => r.dilutedEps, eps: true },
                            ].map((row) => (
                              <tr key={row.label}>
                                <td className="py-1.5 font-medium text-slate-300">
                                  {row.label}
                                </td>
                                {orderedIncome.slice(0, 4).map((rec) => (
                                  <td
                                    key={`${row.label}-${rec.periodKey}`}
                                    className="py-1.5 text-right font-semibold tabular-nums text-white"
                                  >
                                    {formatScaledValue(
                                      row.fn(rec),
                                      rec.currency || currency,
                                      row.eps ? "eps" : "currency",
                                      true,
                                      false
                                    )}
                                  </td>
                                ))}
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>

                      <div className="mt-2.5 flex items-center justify-between border-t border-slate-800/60 pt-2 text-[11px]">
                        <span
                          className={
                            revenueCagrPct !== null && revenueCagrPct >= 0
                              ? "font-semibold text-emerald-400"
                              : "font-semibold text-rose-400"
                          }
                        >
                          {revenueCagrPct !== null
                            ? `▲ Revenue CAGR (${(data.historicalTrends.length || 1) - 1}P): ${revenueCagrPct.toFixed(1)}%`
                            : "Revenue CAGR: —"}
                        </span>
                        <button
                          type="button"
                          onClick={() => setActiveTab("income")}
                          className="text-cyan-300 hover:underline"
                        >
                          Full Table →
                        </button>
                      </div>
                    </div>

                    {/* Card 2: Revenue & Profit Trend SVG Chart */}
                    <div className="mtk-glass-card rounded-xl p-4">
                      <div className="mb-1 flex items-center justify-between gap-2">
                        <h3 className="text-sm font-bold text-white">
                          Revenue &amp; Profit Trend
                        </h3>
                        <div className="flex items-center gap-3 text-[10px]">
                          <span className="flex items-center gap-1 text-sky-300">
                            <span className="h-2 w-2 rounded-full bg-sky-400" />
                            Revenue
                          </span>
                          <span className="flex items-center gap-1 text-emerald-300">
                            <span className="h-2 w-2 rounded-full bg-emerald-400" />
                            Net Income
                          </span>
                        </div>
                      </div>
                      <RevenueProfitSvgChart
                        points={data.historicalTrends}
                        currency={currency}
                      />
                    </div>
                  </div>

                  {/* Middle Trio: Ratios | Balance Sheet | Cash Flow Summary */}
                  <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
                    {/* Card 3: Financial Ratios Mini */}
                    <div className="mtk-glass-card rounded-xl p-4">
                      <div className="mb-2 flex items-center justify-between">
                        <div>
                          <h3 className="text-sm font-bold text-white">
                            Financial Ratios
                          </h3>
                          <p className="text-[10px] text-slate-400">
                            Key Metrics ({latestInc?.label || "Latest"})
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => setActiveTab("ratios")}
                          className="text-[11px] text-cyan-300 hover:underline"
                        >
                          All {data.ratios.length} →
                        </button>
                      </div>

                      <div className="mb-2.5 flex flex-wrap gap-1">
                        {(
                          [
                            "Profitability",
                            "Liquidity",
                            "Leverage",
                            "Valuation",
                            "Efficiency",
                            "Cash Flow",
                          ] as const
                        ).map((cat) => (
                          <button
                            key={cat}
                            type="button"
                            onClick={() => setRatioCardCat(cat)}
                            className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                              ratioCardCat === cat
                                ? "bg-blue-600 text-white"
                                : "bg-[#060d1f] text-slate-400 hover:text-white"
                            }`}
                          >
                            {cat}
                          </button>
                        ))}
                      </div>

                      <div className="space-y-1.5 text-xs">
                        {(
                          ratioGroups.find((g) => g.category === ratioCardCat)
                            ?.items ?? []
                        )
                          .slice(0, 5)
                          .map((r) => (
                            <div
                              key={r.id}
                              title={`${r.formula} (${r.reportingPeriod})`}
                              className="flex items-center justify-between"
                            >
                              <span className="truncate text-slate-300">
                                {r.label}
                              </span>
                              <span
                                className={`font-bold tabular-nums ${
                                  !r.applicable
                                    ? "text-amber-300/80"
                                    : "text-white"
                                }`}
                              >
                                {formatRatioMetric(r, currency)}
                              </span>
                            </div>
                          ))}
                      </div>
                    </div>

                    {/* Card 4: Balance Sheet Key Highlights */}
                    <div className="mtk-glass-card rounded-xl p-4">
                      <div className="mb-2.5 flex items-center justify-between">
                        <div>
                          <h3 className="text-sm font-bold text-white">
                            Balance Sheet
                          </h3>
                          <p className="text-[10px] text-slate-400">
                            Key Highlights ({latestBs?.label || "—"})
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => setActiveTab("balance")}
                          className="text-[11px] text-cyan-300 hover:underline"
                        >
                          Full BS →
                        </button>
                      </div>

                      <div className="space-y-2 text-xs">
                        {[
                          { label: "Total Assets", val: formatCompactBn(latestBs?.totalAssets, currency) },
                          { label: "Total Liabilities", val: formatCompactBn(latestBs?.totalLiabilities, currency) },
                          { label: "Shareholders' Equity", val: formatCompactBn(latestBs?.shareholdersEquity, currency) },
                          { label: "Total Debt", val: formatCompactBn(latestBs?.totalDebt, currency) },
                          { label: "Debt / Equity", val: formatRatioMetric(ratioById.get("debt_to_equity")) },
                        ].map((row) => (
                          <div
                            key={row.label}
                            className="flex items-center justify-between"
                          >
                            <span className="text-slate-300">{row.label}</span>
                            <span className="font-bold tabular-nums text-white">
                              {row.val}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>

                    {/* Card 5: Cash Flow Summary + Mini Bars */}
                    <div className="mtk-glass-card rounded-xl p-4">
                      <div className="mb-2.5 flex items-center justify-between">
                        <div>
                          <h3 className="text-sm font-bold text-white">
                            Cash Flow Statement
                          </h3>
                          <p className="text-[10px] text-slate-400">
                            Cash Flow Summary ({latestCf?.label || "—"})
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => setActiveTab("cashflow")}
                          className="text-[11px] text-cyan-300 hover:underline"
                        >
                          Full CF →
                        </button>
                      </div>

                      <div className="space-y-1.5 text-xs">
                        {[
                          { label: "Operating CF", val: latestCf?.operatingCashFlow },
                          { label: "Investing CF", val: latestCf?.investingCashFlow },
                          { label: "Financing CF", val: latestCf?.financingCashFlow },
                          { label: "Free Cash Flow", val: latestCf?.freeCashFlow, green: true },
                        ].map((row) => (
                          <div
                            key={row.label}
                            className="flex items-center justify-between"
                          >
                            <span className="text-slate-300">{row.label}</span>
                            <span
                              className={`font-bold tabular-nums ${
                                row.green
                                  ? "text-emerald-400"
                                  : (row.val ?? 0) < 0
                                    ? "text-rose-300"
                                    : "text-white"
                              }`}
                            >
                              {formatCompactBn(row.val, currency)}
                            </span>
                          </div>
                        ))}
                      </div>

                      {/* Mini FCF spark bars */}
                      {data.historicalTrends.length > 0 && (
                        <div className="mt-3 flex h-10 items-end gap-1.5 border-t border-slate-800/70 pt-2">
                          {(() => {
                            const maxFcf = Math.max(
                              1,
                              ...data.historicalTrends.map((t) =>
                                Math.abs(t.freeCashFlow ?? 0)
                              )
                            );
                            return data.historicalTrends.map((t) => (
                              <div
                                key={t.periodKey}
                                title={`${t.label}: ${formatCompactBn(t.freeCashFlow, currency)}`}
                                className="flex flex-1 flex-col items-center gap-0.5"
                              >
                                <div
                                  className={`w-full rounded-t ${
                                    (t.freeCashFlow ?? 0) >= 0
                                      ? "bg-emerald-500/75"
                                      : "bg-rose-500/75"
                                  }`}
                                  style={{
                                    height: `${Math.max(
                                      15,
                                      (Math.abs(t.freeCashFlow ?? 0) / maxFcf) * 100
                                    )}%`,
                                  }}
                                />
                              </div>
                            ));
                          })()}
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Bottom Pair: Live DCF Preview + Historical Financials */}
                  <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                    <div className="mtk-glass-card flex flex-wrap items-center justify-between gap-3 rounded-xl p-4">
                      <div>
                        <p className="text-xs font-semibold text-cyan-300">
                          DCF Valuation
                        </p>
                        {liveDcfPreview ? (
                          <div className="mt-1">
                            <p className="text-2xl font-extrabold text-white tabular-nums">
                              {currency === "INR" ? "₹" : "$"}
                              {liveDcfPreview.model.impliedSharePrice.toFixed(2)}
                            </p>
                            {liveDcfPreview.upsidePct !== null && (
                              <p
                                className={`text-xs font-bold ${
                                  liveDcfPreview.upsidePct >= 0
                                    ? "text-emerald-400"
                                    : "text-rose-400"
                                }`}
                              >
                                {liveDcfPreview.upsidePct >= 0 ? "▲ +" : "▼ "}
                                {liveDcfPreview.upsidePct.toFixed(1)}%{" "}
                                {liveDcfPreview.upsidePct >= 0
                                  ? "Upside"
                                  : "Downside"}
                              </p>
                            )}
                            <p className="mt-1 text-[11px] text-slate-400">
                              Rev g {liveDcfPreview.drivers.revenueGrowthPct}% ·
                              EBIT {liveDcfPreview.drivers.ebitMarginPct}% ·
                              WACC {liveDcfPreview.drivers.waccPct}%
                            </p>
                          </div>
                        ) : (
                          <p className="mt-1 text-xs text-amber-300">
                            {data.dcfInputs.industryExcludedReason ||
                              "Live industrial DCF unavailable."}
                          </p>
                        )}
                      </div>

                      <button
                        type="button"
                        onClick={() => {
                          if (onRunDcfAndAnalyst) {
                            onRunDcfAndAnalyst(
                              `Provide a full institutional quant, DCF, and fundamental outlook for ${overview.name} (${overview.symbol}) based on its live ${overview.latestReportDate || "latest"} financials.`,
                              overview.symbol
                            );
                          } else {
                            setActiveTab("dcf");
                          }
                        }}
                        className="rounded-lg border border-blue-400/40 bg-blue-600/25 px-3 py-2 text-xs font-semibold text-white transition hover:bg-blue-500/40"
                      >
                        View DCF Model →
                      </button>
                    </div>

                    <div className="mtk-glass-card flex items-center justify-between gap-4 rounded-xl p-4">
                      <div>
                        <h3 className="text-sm font-bold text-white">
                          Historical Financials
                        </h3>
                        <p className="text-[11px] text-slate-400">
                          {range.toUpperCase()} Multi-Period Audit
                        </p>
                        <div className="mt-2 space-y-1 text-xs text-slate-300">
                          <p>✓ {data.historicalTrends.length} Periods Loaded</p>
                          <p>✓ YoY / QoQ Growth Curves</p>
                          <p>
                            ✓ Validation: {data.validation.errorCount} Errors ·{" "}
                            {data.validation.warningCount} Notices
                          </p>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => setActiveTab("history")}
                        className="shrink-0 rounded-lg border border-cyan-400/35 bg-cyan-500/10 px-3 py-2 text-xs font-semibold text-cyan-200 hover:bg-cyan-500/20"
                      >
                        History →
                      </button>
                    </div>
                  </div>
                </div>

                {/* Right 4 Columns: Gemini AI Fundamental Analysis Card */}
                <div className="mtk-glass-gemini flex flex-col justify-between rounded-xl p-4 lg:col-span-4">
                  <div>
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <h3 className="flex items-center gap-1.5 text-sm font-bold text-white">
                          <span className="text-fuchsia-300">✦</span>
                          <span>Gemini AI Fundamental Analysis</span>
                        </h3>
                        <p className="text-[11px] text-slate-400">
                          Powered by Google Gemini
                        </p>
                      </div>
                    </div>

                    <div className="mt-3 grid grid-cols-3 gap-1 rounded-lg border border-purple-400/25 bg-[#060919]/80 p-1 text-[11px]">
                      {(
                        [
                          { id: "insights", label: "Key Insights" },
                          { id: "risks", label: "Risks" },
                          { id: "outlook", label: "AI Report" },
                        ] as const
                      ).map((t) => (
                        <button
                          key={t.id}
                          type="button"
                          onClick={() => setGeminiMiniTab(t.id)}
                          className={`rounded-md py-1 font-semibold transition ${
                            geminiMiniTab === t.id
                              ? "bg-blue-600/80 text-white shadow"
                              : "text-slate-400 hover:text-white"
                          }`}
                        >
                          {t.label}
                        </button>
                      ))}
                    </div>

                    <div className="mt-3 space-y-3 text-xs">
                      {geminiMiniTab === "insights" && (
                        <>
                          <div className="rounded-lg border border-emerald-500/25 bg-emerald-950/20 p-3">
                            <p className="font-bold text-emerald-300">
                              ✓ Reported Snapshot ({latestInc?.label || "Latest"})
                            </p>
                            <p className="mt-1 text-slate-300">
                              Revenue{" "}
                              <strong className="text-white">
                                {formatCompactBn(latestInc?.revenue, currency)}
                              </strong>{" "}
                              | Net Income{" "}
                              <strong className="text-white">
                                {formatCompactBn(latestInc?.netIncome, currency)}
                              </strong>{" "}
                              | Free Cash Flow{" "}
                              <strong className="text-emerald-300">
                                {formatCompactBn(latestCf?.freeCashFlow, currency)}
                              </strong>
                              .
                            </p>
                          </div>

                          <div>
                            <p className="mb-1.5 font-semibold text-white">
                              Key Factual Highlights:
                            </p>
                            <ul className="space-y-1 text-slate-300">
                              <li>
                                • Net Margin:{" "}
                                <strong className="text-white">
                                  {formatRatioMetric(ratioById.get("net_margin"))}
                                </strong>{" "}
                                | ROE:{" "}
                                <strong className="text-white">
                                  {formatRatioMetric(ratioById.get("roe"))}
                                </strong>
                              </li>
                              <li>
                                • Debt / Equity:{" "}
                                <strong className="text-white">
                                  {formatRatioMetric(ratioById.get("debt_to_equity"))}
                                </strong>
                              </li>
                              <li>
                                • Source: {overview.statementProvider}
                              </li>
                            </ul>
                          </div>
                        </>
                      )}

                      {geminiMiniTab === "risks" && (
                        <div className="space-y-2">
                          <p className="font-semibold text-amber-300">
                            ⚠ Validation &amp; Coverage Audit ({data.validation.issues.length})
                          </p>
                          {data.validation.issues.length === 0 ? (
                            <p className="text-slate-300">
                              No accounting validation warnings detected across{" "}
                              {data.validation.checkedPeriods} periods.
                            </p>
                          ) : (
                            <ul className="space-y-1.5 text-slate-300">
                              {data.validation.issues.slice(0, 4).map((iss) => (
                                <li
                                  key={iss.id}
                                  className="rounded border border-amber-500/30 bg-amber-950/20 p-2 text-[11px]"
                                >
                                  <strong>{iss.periodLabel}:</strong> {iss.message}
                                </li>
                              ))}
                            </ul>
                          )}
                        </div>
                      )}

                      {geminiMiniTab === "outlook" && (
                        <div className="max-h-64 overflow-y-auto pr-1">
                          {aiReport ? (
                            <MarkdownRenderer content={aiReport.research} />
                          ) : (
                            <p className="text-slate-300">
                              Click <strong>Generate AI Fundamental Research</strong>{" "}
                              below to run Gemini across {overview.name}&apos;s full
                              statements.
                            </p>
                          )}
                        </div>
                      )}
                    </div>
                  </div>

                  <div className="mt-4 space-y-2 border-t border-purple-400/20 pt-3">
                    {aiError && (
                      <p className="text-[11px] text-rose-300">{aiError}</p>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        setGeminiMiniTab("outlook");
                        void runAiFundamentalResearch();
                      }}
                      disabled={aiLoading}
                      className="w-full rounded-lg bg-gradient-to-r from-blue-600 via-indigo-600 to-purple-600 px-3 py-2 text-xs font-bold text-white shadow-[0_0_20px_rgba(99,102,241,0.35)] transition hover:brightness-110 disabled:opacity-50"
                    >
                      {aiLoading
                        ? "Analyzing with Gemini..."
                        : aiReport
                          ? "Regenerate Summary Research"
                          : "Generate AI Fundamental Research ✦"}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setActiveTab("ai");
                        if (!instReport && !instLoading) {
                          void runInstitutionalResearch();
                        }
                      }}
                      className="w-full rounded-lg border border-cyan-400/40 bg-cyan-950/30 px-3 py-1.5 text-xs font-semibold text-cyan-200 hover:border-cyan-300"
                    >
                      Open 9-Section Institutional Research ✦
                    </button>
                    {onRunDcfAndAnalyst && (
                      <button
                        type="button"
                        onClick={() =>
                          onRunDcfAndAnalyst(
                            `Analyze ${overview.name} (${overview.symbol}) financial health, cash flow quality, valuation, and key risks based on its ${overview.latestReportDate || "latest"} filings.`,
                            overview.symbol
                          )
                        }
                        className="w-full rounded-lg border border-purple-400/35 bg-[#090f26] px-3 py-1.5 text-xs font-semibold text-purple-200 hover:border-purple-300"
                      >
                        Ask Follow-up Question →
                      </button>
                    )}
                  </div>
                </div>
              </div>
            )}

            {/* FULL STATEMENT TABS (Income / Balance / Cash Flow) */}
            {(activeTab === "income" ||
              activeTab === "balance" ||
              activeTab === "cashflow") && (
              <div className="mt-4">
                <div className="mb-3 flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="flex flex-wrap items-center gap-2">
                    <div className="inline-flex rounded-lg border border-blue-400/25 bg-[#050b19] p-0.5">
                      {(["annual", "quarterly", "ttm"] as const).map((p) => (
                        <button
                          key={p}
                          type="button"
                          onClick={() => {
                            setPeriodMode(p);
                            loadCompanyBundle(selectedSymbol, p, range);
                          }}
                          className={`rounded-md px-2.5 py-1 text-[11px] font-semibold uppercase ${
                            periodMode === p
                              ? "bg-blue-600 text-white"
                              : "text-slate-300 hover:text-white"
                          }`}
                        >
                          {p}
                        </button>
                      ))}
                    </div>
                    {periodMode !== "ttm" && (
                      <div className="inline-flex rounded-lg border border-blue-400/25 bg-[#050b19] p-0.5">
                        {(["5y", "10y"] as const).map((r) => (
                          <button
                            key={r}
                            type="button"
                            onClick={() => {
                              setRange(r);
                              loadCompanyBundle(selectedSymbol, periodMode, r);
                            }}
                            className={`rounded-md px-2 py-1 text-[11px] font-semibold uppercase ${
                              range === r
                                ? "bg-emerald-500 text-slate-950"
                                : "text-slate-300 hover:text-white"
                            }`}
                          >
                            {r}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>

                  <button
                    type="button"
                    onClick={() =>
                      setSortOrder((s) => (s === "desc" ? "asc" : "desc"))
                    }
                    className="rounded-lg border border-blue-400/25 bg-[#071124] px-2.5 py-1 text-[11px] font-semibold text-slate-200"
                  >
                    {sortOrder === "desc" ? "Latest → Oldest" : "Oldest → Latest"}
                  </button>
                </div>

                <div className="mtk-glass-card overflow-x-auto rounded-xl">
                  {(() => {
                    const records =
                      activeTab === "balance"
                        ? orderedBalance
                        : activeTab === "cashflow"
                          ? orderedCashFlow
                          : orderedIncome;
                    const rowDefs =
                      activeTab === "balance"
                        ? BALANCE_ROWS
                        : activeTab === "cashflow"
                          ? CASHFLOW_ROWS
                          : INCOME_ROWS;

                    if (records.length === 0) {
                      return (
                        <div className="p-6 text-center text-sm text-slate-400">
                          No {periodMode} {activeTab} statements supplied by
                          upstream provider for {overview.symbol}.
                        </div>
                      );
                    }

                    return (
                      <table className="w-full min-w-[760px] border-collapse text-xs">
                        <thead>
                          <tr className="border-b border-slate-800 bg-[#08132a] text-slate-300">
                            <th className="sticky left-0 bg-[#08132a] px-4 py-2.5 text-left font-semibold">
                              Line Item ({currency})
                            </th>
                            {records.map((rec) => (
                              <th
                                key={rec.periodKey}
                                className="px-3.5 py-2.5 text-right font-semibold"
                              >
                                <div>{rec.label}</div>
                                <div className="text-[10px] font-normal text-slate-500">
                                  {rec.reportDate}
                                </div>
                              </th>
                            ))}
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-800/60">
                          {rowDefs.map((def) => (
                            <tr
                              key={def.key}
                              className={
                                def.highlight
                                  ? "bg-blue-950/20 font-semibold"
                                  : "hover:bg-blue-950/15"
                              }
                            >
                              <td
                                className={`sticky left-0 bg-[#071024] px-4 py-2 ${
                                  def.indent
                                    ? "pl-7 text-slate-400"
                                    : "text-slate-200"
                                }`}
                              >
                                {def.label}
                              </td>
                              {records.map((rec) => {
                                const raw = (
                                  def.get as (x: unknown) => number | null | undefined
                                )(rec);
                                return (
                                  <td
                                    key={`${def.key}-${rec.periodKey}`}
                                    className={`px-3.5 py-2 text-right tabular-nums ${
                                      raw === null || raw === undefined
                                        ? "text-slate-600"
                                        : raw < 0
                                          ? "text-rose-300"
                                          : def.highlight
                                            ? "text-white"
                                            : "text-slate-200"
                                    }`}
                                  >
                                    {formatScaledValue(
                                      raw,
                                      rec.currency || currency,
                                      def.format ?? "currency",
                                      compactScale
                                    )}
                                  </td>
                                );
                              })}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    );
                  })()}
                </div>
              </div>
            )}

            {/* INSTITUTIONAL FINANCIAL RATIOS & DATA QUALITY TAB */}
            {activeTab === "ratios" && (
              <div className="mt-4 space-y-4">
                {data.dataQuality && (
                  <div className="mtk-glass-card flex flex-wrap items-center justify-between gap-3 rounded-xl p-4">
                    <div>
                      <p className="text-xs font-bold uppercase tracking-wider text-cyan-300">
                        Data Quality Score · {data.dataQuality.overallScore}/100 (Grade{" "}
                        {data.dataQuality.grade})
                      </p>
                      <p className="mt-1 text-[11px] text-slate-300">
                        Coverage {data.dataQuality.dataCoveragePct}% · Provenance{" "}
                        {data.dataQuality.provenanceCoveragePct}% · Latest Report{" "}
                        {data.dataQuality.freshness.latestReportDate || "—"}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => setShowHealthDrawer(true)}
                      className="rounded-lg border border-cyan-400/35 bg-cyan-500/10 px-3 py-1.5 text-xs font-semibold text-cyan-200 hover:bg-cyan-500/20"
                    >
                      Inspect Quality Breakdown →
                    </button>
                  </div>
                )}

                {overview.industryClass === "financial_institution" && (
                  <div className="rounded-xl border border-amber-500/40 bg-amber-950/25 p-3 text-xs text-amber-200">
                    <strong>Banking / Financial Institution Notice:</strong>{" "}
                    Industrial working-capital, inventory turnover, EBITDA, and
                    Net Debt/EBITDA metrics are excluded rather than applied to
                    bank balance sheets.
                  </div>
                )}

                {ratioGroups.map((grp) => (
                  <div
                    key={grp.category}
                    className="mtk-glass-card rounded-xl p-4"
                  >
                    <h4 className="mb-3 text-xs font-bold uppercase tracking-wider text-cyan-300">
                      {grp.category}
                    </h4>
                    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                      {grp.items.map((r) => {
                        const isExpanded = expandedRatioId === r.id;
                        return (
                          <div
                            key={r.id}
                            title={r.formula}
                            className="rounded-lg border border-blue-400/15 bg-[#050c1d] p-3"
                          >
                            <div className="flex items-start justify-between gap-2">
                              <span className="text-xs font-semibold text-white">
                                {r.label}
                              </span>
                              <span className="text-[10px] text-slate-500">
                                {r.reportingPeriod}
                              </span>
                            </div>
                            <p
                              className={`mt-1 text-lg font-bold tabular-nums ${
                                !r.applicable
                                  ? "text-amber-300/80"
                                  : r.value === null
                                    ? "text-slate-500"
                                    : "text-cyan-300"
                              }`}
                            >
                              {formatRatioMetric(r, currency)}
                            </p>
                            <p className="mt-1 font-mono text-[10px] text-slate-400">
                              {r.formula}
                            </p>
                            {r.notApplicableReason && (
                              <p className="mt-1 text-[10px] text-amber-300/85">
                                {r.notApplicableReason}
                              </p>
                            )}
                            {(r.inputs?.length || r.methodologyNotes?.length || r.limitations?.length) ? (
                              <button
                                type="button"
                                onClick={() =>
                                  setExpandedRatioId(isExpanded ? null : r.id)
                                }
                                className="mt-1.5 text-[10px] font-semibold text-cyan-300/90 hover:underline"
                              >
                                {isExpanded ? "Hide methodology ▴" : "Methodology & sources ▾"}
                              </button>
                            ) : null}
                            {isExpanded && (
                              <div className="mt-2 space-y-1 border-t border-slate-800/80 pt-2 text-[10px] text-slate-300">
                                <p>
                                  Basis:{" "}
                                  <span className="font-semibold text-white">
                                    {r.basis || "derived"}
                                  </span>{" "}
                                  ({r.periodBasis || "annual"})
                                </p>
                                {r.sourceProviders && r.sourceProviders.length > 0 && (
                                  <p className="text-slate-400">
                                    Sources: {r.sourceProviders.join(", ")}
                                  </p>
                                )}
                                {r.inputs && r.inputs.length > 0 && (
                                  <p className="text-slate-400">
                                    Inputs:{" "}
                                    {r.inputs
                                      .map((inp) => `${inp.field} (${inp.periodLabel})`)
                                      .join(", ")}
                                  </p>
                                )}
                                {r.methodologyNotes?.map((n, idx) => (
                                  <p key={idx} className="text-emerald-300/90">
                                    • {n}
                                  </p>
                                ))}
                                {r.limitations?.map((lim, idx) => (
                                  <p key={idx} className="text-amber-300/90">
                                    ⚠ {lim}
                                  </p>
                                ))}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </div>
            )}

            {/* HISTORICAL ANALYSIS TAB */}
            {activeTab === "history" && (
              <div className="mt-4 space-y-4">
                <div className="mtk-glass-card rounded-xl p-4">
                  <h4 className="mb-2 text-xs font-bold uppercase tracking-wider text-cyan-300">
                    Historical Revenue &amp; Net Income Curve ({currency})
                  </h4>
                  <RevenueProfitSvgChart
                    points={data.historicalTrends}
                    currency={currency}
                  />
                </div>

                <div className="mtk-glass-card overflow-x-auto rounded-xl">
                  <table className="w-full min-w-[700px] border-collapse text-xs">
                    <thead>
                      <tr className="border-b border-slate-800 bg-[#08132a] text-slate-300">
                        <th className="px-4 py-2.5 text-left">Period</th>
                        <th className="px-3 py-2.5 text-right">
                          {periodMode === "quarterly" ? "QoQ Rev %" : "YoY Rev %"}
                        </th>
                        <th className="px-3 py-2.5 text-right">
                          {periodMode === "quarterly" ? "QoQ NI %" : "YoY NI %"}
                        </th>
                        <th className="px-3 py-2.5 text-right">Gross %</th>
                        <th className="px-3 py-2.5 text-right">Op Margin %</th>
                        <th className="px-3 py-2.5 text-right">Net %</th>
                        <th className="px-3 py-2.5 text-right">ROE %</th>
                        <th className="px-3 py-2.5 text-right">Debt / Eq</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-800/60">
                      {data.historicalTrends.map((p) => (
                        <tr key={p.periodKey}>
                          <td className="px-4 py-2 font-semibold text-white">
                            {p.label}
                          </td>
                          <td
                            className={`px-3 py-2 text-right tabular-nums ${
                              p.revenueGrowthPct === null
                                ? "text-slate-500"
                                : p.revenueGrowthPct >= 0
                                  ? "text-emerald-300"
                                  : "text-rose-300"
                            }`}
                          >
                            {p.revenueGrowthPct !== null
                              ? `${p.revenueGrowthPct >= 0 ? "+" : ""}${p.revenueGrowthPct.toFixed(1)}%`
                              : "—"}
                          </td>
                          <td
                            className={`px-3 py-2 text-right tabular-nums ${
                              p.netIncomeGrowthPct === null
                                ? "text-slate-500"
                                : p.netIncomeGrowthPct >= 0
                                  ? "text-emerald-300"
                                  : "text-rose-300"
                            }`}
                          >
                            {p.netIncomeGrowthPct !== null
                              ? `${p.netIncomeGrowthPct >= 0 ? "+" : ""}${p.netIncomeGrowthPct.toFixed(1)}%`
                              : "—"}
                          </td>
                          <td className="px-3 py-2 text-right tabular-nums text-slate-200">
                            {p.grossMarginPct !== null
                              ? `${p.grossMarginPct.toFixed(1)}%`
                              : "—"}
                          </td>
                          <td className="px-3 py-2 text-right tabular-nums text-slate-200">
                            {p.operatingMarginPct !== null
                              ? `${p.operatingMarginPct.toFixed(1)}%`
                              : "—"}
                          </td>
                          <td className="px-3 py-2 text-right tabular-nums text-slate-200">
                            {p.netMarginPct !== null
                              ? `${p.netMarginPct.toFixed(1)}%`
                              : "—"}
                          </td>
                          <td className="px-3 py-2 text-right tabular-nums text-cyan-300">
                            {p.roePct !== null ? `${p.roePct.toFixed(1)}%` : "—"}
                          </td>
                          <td className="px-3 py-2 text-right tabular-nums text-slate-300">
                            {p.debtToEquity !== null
                              ? `${p.debtToEquity.toFixed(2)}x`
                              : "—"}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {/* FULL INSTITUTIONAL AI RESEARCH TAB */}
            {activeTab === "ai" && (
              <InstitutionalResearchPanel
                key={`${overview.canonicalId || overview.symbol}:${periodMode}:${range}`}
                data={data}
                periodMode={periodMode}
                range={range}
                report={instReport}
                loading={instLoading}
                error={instError}
                horizon={instHorizon}
                onHorizonChange={(h) => setInstHorizon(h)}
                onGenerate={() => void runInstitutionalResearch()}
                onAskFollowUp={onRunDcfAndAnalyst}
              />
            )}

            {/* LIVE DCF TAB */}
            {activeTab === "dcf" && (
              <div className="mtk-glass-card mt-4 rounded-xl p-5">
                {liveDcfPreview ? (
                  <div className="space-y-4">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div>
                        <h3 className="text-base font-bold text-white">
                          Live Statement DCF Baseline — {overview.name}
                        </h3>
                        <p className="text-xs text-slate-400">
                          Actual historical inputs from{" "}
                          {data.dcfInputs.reportingPeriod} (
                          {data.dcfInputs.sourceProvider}) paired with scenario
                          estimates.
                        </p>
                      </div>
                      {onRunDcfAndAnalyst && (
                        <button
                          type="button"
                          onClick={() =>
                            onRunDcfAndAnalyst(
                              `Run full Quant + interactive DCF valuation workbench for ${overview.name} (${overview.symbol}).`,
                              overview.symbol
                            )
                          }
                          className="rounded-lg bg-blue-600 px-4 py-2 text-xs font-bold text-white hover:bg-blue-500"
                        >
                          Open Interactive DCF Sliders →
                        </button>
                      )}
                    </div>

                    <div className="grid gap-3 sm:grid-cols-4">
                      <div className="rounded-lg border border-blue-400/20 bg-[#050c1d] p-3">
                        <p className="text-[10px] uppercase text-slate-400">
                          Implied Value / Share
                        </p>
                        <p className="mt-1 text-xl font-bold text-white tabular-nums">
                          {currency === "INR" ? "₹" : "$"}
                          {liveDcfPreview.model.impliedSharePrice.toFixed(2)}
                        </p>
                      </div>
                      <div className="rounded-lg border border-blue-400/20 bg-[#050c1d] p-3">
                        <p className="text-[10px] uppercase text-slate-400">
                          Enterprise Value
                        </p>
                        <p className="mt-1 text-xl font-bold text-cyan-300 tabular-nums">
                          {currency === "INR" ? "₹" : "$"}
                          {liveDcfPreview.model.enterpriseValueBn.toFixed(1)}B
                        </p>
                      </div>
                      <div className="rounded-lg border border-blue-400/20 bg-[#050c1d] p-3">
                        <p className="text-[10px] uppercase text-slate-400">
                          Base Revenue (Actual)
                        </p>
                        <p className="mt-1 text-xl font-bold text-white tabular-nums">
                          {currency === "INR" ? "₹" : "$"}
                          {liveDcfPreview.drivers.baseRevenueBn.toFixed(1)}B
                        </p>
                      </div>
                      <div className="rounded-lg border border-blue-400/20 bg-[#050c1d] p-3">
                        <p className="text-[10px] uppercase text-slate-400">
                          Operating Margin (Actual)
                        </p>
                        <p className="mt-1 text-xl font-bold text-emerald-300 tabular-nums">
                          {liveDcfPreview.drivers.ebitMarginPct.toFixed(1)}%
                        </p>
                      </div>
                    </div>
                  </div>
                ) : (
                  <p className="text-sm text-amber-300">
                    {data.dcfInputs.industryExcludedReason ||
                      "DCF valuation unavailable for this security."}
                  </p>
                )}
              </div>
            )}
          </>
        )}
      </div>
    </section>
  );
}
