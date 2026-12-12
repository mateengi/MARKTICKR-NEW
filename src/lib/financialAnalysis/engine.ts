/**
 * Project 2: Automated Financial Statement Analysis Engine (TypeScript)
 *
 * Strict input layout:
 * - 20 required line items as rows
 * - Fiscal years ordered oldest -> newest across columns
 * - Capex and Interest Expense entered as positive numbers
 *
 * Altman Z note:
 * Uses book value of Equity in the 4th term (0.6 * Equity / Total Liabilities)
 * so the engine runs purely from the 3 financial statements without requiring
 * historical fiscal-year-end market capitalizations.
 */

export const REQUIRED_LINE_ITEMS = [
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
] as const;

export type RequiredLineItem = (typeof REQUIRED_LINE_ITEMS)[number];

export type StatementMatrix = Record<RequiredLineItem, number[]>;

export type StatementDataset = {
  companyName: string;
  symbol?: string;
  currencyUnit: string;
  years: string[]; // Oldest -> Newest
  rows: StatementMatrix;
  source?: string;
  warnings?: string[];
};

export type BalanceCheckEntry = {
  year: string;
  totalAssets: number;
  liabilitiesPlusEquity: number;
  gap: number;
  gapPct: number;
  balanced: boolean;
};

export type RatioRow = {
  id: string;
  label: string;
  category:
    | "Profitability"
    | "Liquidity & Leverage"
    | "Efficiency"
    | "Earnings Quality";
  format: "pct" | "multiple" | "days" | "amount";
  formula: string;
  values: Array<number | null>;
};

export type GrowthTrendRow = {
  lineItem: RequiredLineItem;
  yoy: Array<number | null>;
};

export type AltmanZYearScore = {
  year: string;
  x1WorkingCapitalToAssets: number;
  x2RetainedEarningsToAssets: number;
  x3EbitToAssets: number;
  x4BookEquityToLiabilities: number;
  x5SalesToAssets: number;
  zScore: number;
  zone: "Safe" | "Grey" | "Distress";
};

export type PiotroskiTestResult = {
  id: string;
  label: string;
  category: "Profitability" | "Leverage & Liquidity" | "Operating Efficiency";
  passed: boolean;
  rule: string;
  detail: string;
};

export type PiotroskiYearScore = {
  year: string;
  priorYear: string;
  score: number; // 0..9
  band: "Strong" | "Moderate" | "Weak";
  tests: PiotroskiTestResult[];
};

export type RedFlagItem = {
  id: string;
  title: string;
  severity: "critical" | "warning";
  rule: string;
  observed: string;
  message: string;
  interviewNote: string;
};

export type StatementAnalysisReport = {
  dataset: StatementDataset;
  balanceChecks: BalanceCheckEntry[];
  ratios: RatioRow[];
  yoyGrowth: GrowthTrendRow[];
  cagr: {
    revenue: number | null;
    netIncome: number | null;
    periods: number;
  };
  altmanZ: AltmanZYearScore[];
  piotroski: PiotroskiYearScore[];
  redFlags: RedFlagItem[];
  analyzedAt: string;
};

export class StatementValidationError extends Error {
  readonly code: "MISSING_LINE_ITEMS" | "INVALID_DIMENSIONS" | "UNBALANCED_SHEET" | "INVALID_VALUES";
  readonly details: string[];

  constructor(
    code: StatementValidationError["code"],
    message: string,
    details: string[] = []
  ) {
    super(message);
    this.name = "StatementValidationError";
    this.code = code;
    this.details = details;
  }
}

function safeDiv(num: number, den: number): number | null {
  if (!Number.isFinite(num) || !Number.isFinite(den) || den === 0) {
    return null;
  }
  const v = num / den;
  return Number.isFinite(v) ? v : null;
}

function avgSeries(values: number[]): Array<number | null> {
  return values.map((val, idx) => {
    if (idx === 0) return null;
    const prev = values[idx - 1];
    if (!Number.isFinite(val) || !Number.isFinite(prev)) return null;
    return (val + prev) / 2;
  });
}

function formatNum(v: number, digits = 2): string {
  return v.toLocaleString("en-US", {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
}

/**
 * Validates required 20 line items, column consistency, numeric finiteness,
 * and balance sheet equality within tolerance (default 1%).
 */
export function validateStatementDataset(
  input: StatementDataset,
  tolerance = 0.01
): BalanceCheckEntry[] {
  if (!input || !Array.isArray(input.years) || input.years.length < 2) {
    throw new StatementValidationError(
      "INVALID_DIMENSIONS",
      "At least 2 fiscal years (oldest to newest) are required for trend, Piotroski F, and red-flag analysis."
    );
  }

  const rowsObj = input.rows as Record<string, unknown> | undefined;
  const missing: string[] = [];
  for (const item of REQUIRED_LINE_ITEMS) {
    if (!rowsObj || !Array.isArray(rowsObj[item])) {
      missing.push(item);
    }
  }
  if (missing.length > 0) {
    throw new StatementValidationError(
      "MISSING_LINE_ITEMS",
      `Missing line items: ${missing.join(", ")}`,
      missing
    );
  }

  const nYears = input.years.length;
  const invalidCells: string[] = [];
  for (const item of REQUIRED_LINE_ITEMS) {
    const arr = input.rows[item];
    if (arr.length !== nYears) {
      invalidCells.push(`${item} has ${arr.length} values, expected ${nYears}`);
      continue;
    }
    for (let i = 0; i < nYears; i += 1) {
      if (typeof arr[i] !== "number" || !Number.isFinite(arr[i])) {
        invalidCells.push(`${item} (${input.years[i]}) is missing or non-numeric`);
      }
    }
  }
  if (invalidCells.length > 0) {
    throw new StatementValidationError(
      "INVALID_VALUES",
      `Invalid or missing numeric values: ${invalidCells[0]}`,
      invalidCells
    );
  }

  const checks = checkBalance(input, tolerance);
  const broken = checks.filter((c) => !c.balanced);
  if (broken.length > 0) {
    const msgs = broken.map(
      (b) =>
        `Balance sheet does not balance in ${b.year} (gap ${Math.round(b.gap).toLocaleString("en-US")})`
    );
    throw new StatementValidationError(
      "UNBALANCED_SHEET",
      msgs.join("; "),
      msgs
    );
  }

  return checks;
}

/**
 * Checks Total Assets == Total Liabilities + Equity within tolerance (default 1%).
 */
export function checkBalance(
  dataset: StatementDataset,
  tolerance = 0.01
): BalanceCheckEntry[] {
  return dataset.years.map((year, idx) => {
    const totalAssets = dataset.rows["Total Assets"][idx];
    const totalLiab = dataset.rows["Total Liabilities"][idx];
    const equity = dataset.rows.Equity[idx];
    const liabilitiesPlusEquity = totalLiab + equity;
    const gap = Math.abs(totalAssets - liabilitiesPlusEquity);
    const denom = Math.abs(totalAssets);
    const gapPct = denom > 0 ? gap / denom : gap > 0 ? 1 : 0;
    const balanced = denom > 0 ? gap <= tolerance * denom : gap === 0;
    return {
      year,
      totalAssets,
      liabilitiesPlusEquity,
      gap,
      gapPct,
      balanced,
    };
  });
}

/**
 * Computes all 13 ratios across every year.
 * Uses average balances (stock_t + stock_{t-1}) / 2 for ROE, ROA, and Asset turnover.
 */
export function computeRatios(dataset: StatementDataset): RatioRow[] {
  const r = dataset.rows;
  const avgEquity = avgSeries(r.Equity);
  const avgAssets = avgSeries(r["Total Assets"]);
  const n = dataset.years.length;
  const idxList = Array.from({ length: n }, (_, i) => i);

  return [
    {
      id: "gross_margin",
      label: "Gross margin",
      category: "Profitability",
      format: "pct",
      formula: "1 - COGS / Revenue",
      values: idxList.map((i) => {
        const revRatio = safeDiv(r.COGS[i], r.Revenue[i]);
        return revRatio !== null ? 1 - revRatio : null;
      }),
    },
    {
      id: "operating_margin",
      label: "Operating margin",
      category: "Profitability",
      format: "pct",
      formula: "Operating Income / Revenue",
      values: idxList.map((i) =>
        safeDiv(r["Operating Income"][i], r.Revenue[i])
      ),
    },
    {
      id: "net_margin",
      label: "Net margin",
      category: "Profitability",
      format: "pct",
      formula: "Net Income / Revenue",
      values: idxList.map((i) => safeDiv(r["Net Income"][i], r.Revenue[i])),
    },
    {
      id: "roe",
      label: "ROE",
      category: "Profitability",
      format: "pct",
      formula: "Net Income / Avg Equity",
      values: idxList.map((i) => {
        const avgEq = avgEquity[i];
        return avgEq !== null ? safeDiv(r["Net Income"][i], avgEq) : null;
      }),
    },
    {
      id: "roa",
      label: "ROA",
      category: "Profitability",
      format: "pct",
      formula: "Net Income / Avg Total Assets",
      values: idxList.map((i) => {
        const avgTa = avgAssets[i];
        return avgTa !== null ? safeDiv(r["Net Income"][i], avgTa) : null;
      }),
    },
    {
      id: "current_ratio",
      label: "Current ratio",
      category: "Liquidity & Leverage",
      format: "multiple",
      formula: "Current Assets / Current Liabilities",
      values: idxList.map((i) =>
        safeDiv(r["Current Assets"][i], r["Current Liabilities"][i])
      ),
    },
    {
      id: "debt_to_equity",
      label: "Debt/Equity",
      category: "Liquidity & Leverage",
      format: "multiple",
      formula: "Total Debt / Equity",
      values: idxList.map((i) => safeDiv(r["Total Debt"][i], r.Equity[i])),
    },
    {
      id: "interest_coverage",
      label: "Interest coverage",
      category: "Liquidity & Leverage",
      format: "multiple",
      formula: "Operating Income / Interest Expense",
      values: idxList.map((i) =>
        safeDiv(r["Operating Income"][i], r["Interest Expense"][i])
      ),
    },
    {
      id: "dso_days",
      label: "DSO (days)",
      category: "Efficiency",
      format: "days",
      formula: "(Receivables / Revenue) * 365",
      values: idxList.map((i) => {
        const ratio = safeDiv(r.Receivables[i], r.Revenue[i]);
        return ratio !== null ? ratio * 365 : null;
      }),
    },
    {
      id: "dio_days",
      label: "DIO (days)",
      category: "Efficiency",
      format: "days",
      formula: "(Inventory / COGS) * 365",
      values: idxList.map((i) => {
        const ratio = safeDiv(r.Inventory[i], r.COGS[i]);
        return ratio !== null ? ratio * 365 : null;
      }),
    },
    {
      id: "asset_turnover",
      label: "Asset turnover",
      category: "Efficiency",
      format: "multiple",
      formula: "Revenue / Avg Total Assets",
      values: idxList.map((i) => {
        const avgTa = avgAssets[i];
        return avgTa !== null ? safeDiv(r.Revenue[i], avgTa) : null;
      }),
    },
    {
      id: "cash_conversion",
      label: "Cash conversion (CFO/NI)",
      category: "Earnings Quality",
      format: "multiple",
      formula: "Operating Cash Flow / Net Income",
      values: idxList.map((i) =>
        safeDiv(r["Operating Cash Flow"][i], r["Net Income"][i])
      ),
    },
    {
      id: "free_cash_flow",
      label: "Free cash flow",
      category: "Earnings Quality",
      format: "amount",
      formula: "Operating Cash Flow - Capex",
      values: idxList.map(
        (i) => r["Operating Cash Flow"][i] - r.Capex[i]
      ),
    },
  ];
}

/**
 * Computes YoY growth for every line item plus multi-year CAGR for Revenue & Net Income.
 */
export function computeTrends(dataset: StatementDataset): {
  yoyGrowth: GrowthTrendRow[];
  cagr: { revenue: number | null; netIncome: number | null; periods: number };
} {
  const yoyGrowth: GrowthTrendRow[] = REQUIRED_LINE_ITEMS.map((lineItem) => {
    const vals = dataset.rows[lineItem];
    const yoy = vals.map((cur, idx) => {
      if (idx === 0) return null;
      const prev = vals[idx - 1];
      if (prev === 0) return null;
      return (cur - prev) / Math.abs(prev);
    });
    return { lineItem, yoy };
  });

  const periods = Math.max(1, dataset.years.length - 1);
  const calcCagr = (series: number[]): number | null => {
    const first = series[0];
    const last = series[series.length - 1];
    if (first <= 0 || last <= 0) return null;
    return Math.pow(last / first, 1 / periods) - 1;
  };

  return {
    yoyGrowth,
    cagr: {
      revenue: calcCagr(dataset.rows.Revenue),
      netIncome: calcCagr(dataset.rows["Net Income"]),
      periods,
    },
  };
}

/**
 * Altman Z-Score per year using Book Equity in the 4th term:
 * Z = 1.2*(WC/TA) + 1.4*(RE/TA) + 3.3*(EBIT/TA) + 0.6*(Equity/TL) + 1.0*(Revenue/TA)
 */
export function computeAltmanZ(dataset: StatementDataset): AltmanZYearScore[] {
  const r = dataset.rows;
  return dataset.years.map((year, i) => {
    const ta = r["Total Assets"][i];
    const tl = r["Total Liabilities"][i];
    const wc = r["Current Assets"][i] - r["Current Liabilities"][i];
    const x1 = safeDiv(wc, ta) ?? 0;
    const x2 = safeDiv(r["Retained Earnings"][i], ta) ?? 0;
    const x3 = safeDiv(r["Operating Income"][i], ta) ?? 0;
    const x4 = safeDiv(r.Equity[i], tl) ?? 0;
    const x5 = safeDiv(r.Revenue[i], ta) ?? 0;
    const zScore = 1.2 * x1 + 1.4 * x2 + 3.3 * x3 + 0.6 * x4 + 1.0 * x5;
    const zone: AltmanZYearScore["zone"] =
      zScore > 3.0 ? "Safe" : zScore < 1.8 ? "Distress" : "Grey";
    return {
      year,
      x1WorkingCapitalToAssets: x1,
      x2RetainedEarningsToAssets: x2,
      x3EbitToAssets: x3,
      x4BookEquityToLiabilities: x4,
      x5SalesToAssets: x5,
      zScore,
      zone,
    };
  });
}

/**
 * Piotroski F-Score (0..9) from Year 2 onward across all 9 binary tests.
 */
export function computePiotroskiF(
  dataset: StatementDataset
): PiotroskiYearScore[] {
  const r = dataset.rows;
  const out: PiotroskiYearScore[] = [];

  for (let i = 1; i < dataset.years.length; i += 1) {
    const year = dataset.years[i];
    const priorYear = dataset.years[i - 1];

    const roaCur = safeDiv(r["Net Income"][i], r["Total Assets"][i]) ?? 0;
    const roaPrev =
      safeDiv(r["Net Income"][i - 1], r["Total Assets"][i - 1]) ?? 0;
    const ocfCur = r["Operating Cash Flow"][i];
    const niCur = r["Net Income"][i];

    const levCur = safeDiv(r["Total Debt"][i], r["Total Assets"][i]) ?? 0;
    const levPrev =
      safeDiv(r["Total Debt"][i - 1], r["Total Assets"][i - 1]) ?? 0;

    const crCur =
      safeDiv(r["Current Assets"][i], r["Current Liabilities"][i]) ?? 0;
    const crPrev =
      safeDiv(r["Current Assets"][i - 1], r["Current Liabilities"][i - 1]) ?? 0;

    const sharesCur = r.Shares[i];
    const sharesPrev = r.Shares[i - 1];

    const gmCur = 1 - (safeDiv(r.COGS[i], r.Revenue[i]) ?? 1);
    const gmPrev = 1 - (safeDiv(r.COGS[i - 1], r.Revenue[i - 1]) ?? 1);

    const turnCur = safeDiv(r.Revenue[i], r["Total Assets"][i]) ?? 0;
    const turnPrev =
      safeDiv(r.Revenue[i - 1], r["Total Assets"][i - 1]) ?? 0;

    const tests: PiotroskiTestResult[] = [
      {
        id: "F1",
        label: "Positive ROA",
        category: "Profitability",
        passed: roaCur > 0,
        rule: "ROA > 0",
        detail: `${(roaCur * 100).toFixed(1)}%`,
      },
      {
        id: "F2",
        label: "Positive Operating Cash Flow",
        category: "Profitability",
        passed: ocfCur > 0,
        rule: "Operating Cash Flow > 0",
        detail: formatNum(ocfCur, 1),
      },
      {
        id: "F3",
        label: "Expanding ROA",
        category: "Profitability",
        passed: roaCur > roaPrev,
        rule: "ROA(t) > ROA(t-1)",
        detail: `${(roaCur * 100).toFixed(1)}% vs ${(roaPrev * 100).toFixed(1)}%`,
      },
      {
        id: "F4",
        label: "Cash Quality (Accruals)",
        category: "Profitability",
        passed: ocfCur > niCur,
        rule: "OCF > Net Income",
        detail: `${formatNum(ocfCur, 1)} vs ${formatNum(niCur, 1)}`,
      },
      {
        id: "F5",
        label: "Lower Leverage",
        category: "Leverage & Liquidity",
        passed: levCur < levPrev,
        rule: "Total Debt / Assets decreased YoY",
        detail: `${(levCur * 100).toFixed(1)}% vs ${(levPrev * 100).toFixed(1)}%`,
      },
      {
        id: "F6",
        label: "Higher Current Ratio",
        category: "Leverage & Liquidity",
        passed: crCur > crPrev,
        rule: "Current Ratio(t) > Current Ratio(t-1)",
        detail: `${crCur.toFixed(2)}x vs ${crPrev.toFixed(2)}x`,
      },
      {
        id: "F7",
        label: "No Equity Dilution",
        category: "Leverage & Liquidity",
        passed: sharesCur <= sharesPrev,
        rule: "Shares(t) <= Shares(t-1)",
        detail: `${formatNum(sharesCur, 1)} vs ${formatNum(sharesPrev, 1)}`,
      },
      {
        id: "F8",
        label: "Expanding Gross Margin",
        category: "Operating Efficiency",
        passed: gmCur > gmPrev,
        rule: "Gross Margin(t) > Gross Margin(t-1)",
        detail: `${(gmCur * 100).toFixed(1)}% vs ${(gmPrev * 100).toFixed(1)}%`,
      },
      {
        id: "F9",
        label: "Higher Asset Turnover",
        category: "Operating Efficiency",
        passed: turnCur > turnPrev,
        rule: "Revenue/Assets(t) > Revenue/Assets(t-1)",
        detail: `${turnCur.toFixed(2)}x vs ${turnPrev.toFixed(2)}x`,
      },
    ];

    const score = tests.reduce((acc, t) => acc + (t.passed ? 1 : 0), 0);
    const band: PiotroskiYearScore["band"] =
      score >= 7 ? "Strong" : score >= 4 ? "Moderate" : "Weak";

    out.push({ year, priorYear, score, band, tests });
  }

  return out;
}

/**
 * Evaluates 9 explicit, interviewer-explainable red-flag rules comparing the
 * latest year against prior year or fixed safety thresholds.
 */
export function evaluateRedFlags(
  dataset: StatementDataset,
  ratioRows: RatioRow[],
  altmanScores: AltmanZYearScore[]
): RedFlagItem[] {
  const n = dataset.years.length;
  const y = n - 1;
  const p = n - 2;
  const byId = new Map(ratioRows.map((row) => [row.id, row.values]));
  const flags: RedFlagItem[] = [];

  const val = (id: string, idx: number): number | null =>
    byId.get(id)?.[idx] ?? null;

  const dsoY = val("dso_days", y);
  const dsoP = val("dso_days", p);
  if (dsoY !== null && dsoP !== null && dsoP > 0 && dsoY > 1.15 * dsoP) {
    const pctJump = (dsoY / dsoP - 1) * 100;
    flags.push({
      id: "DSO_SPIKE",
      title: "Receivables Collection Slowdown",
      severity: pctJump >= 25 ? "critical" : "warning",
      rule: "DSO(latest) > 1.15 * DSO(prior)",
      observed: `${dsoY.toFixed(1)}d vs ${dsoP.toFixed(1)}d (+${pctJump.toFixed(0)}%)`,
      message: `Receivables days up ${pctJump.toFixed(0)}%: revenue may be booked faster than cash arrives`,
      interviewNote:
        "A sharp jump in DSO means customers are taking longer to pay or revenue is being pulled forward via looser credit terms.",
    });
  }

  const dioY = val("dio_days", y);
  const dioP = val("dio_days", p);
  if (dioY !== null && dioP !== null && dioP > 0 && dioY > 1.2 * dioP) {
    const pctJump = (dioY / dioP - 1) * 100;
    flags.push({
      id: "DIO_SPIKE",
      title: "Inventory Buildup Risk",
      severity: "warning",
      rule: "DIO(latest) > 1.20 * DIO(prior)",
      observed: `${dioY.toFixed(1)}d vs ${dioP.toFixed(1)}d (+${pctJump.toFixed(0)}%)`,
      message: "Inventory days up more than 20%: slow sales or obsolete stock",
      interviewNote:
        "Inventory piling up faster than COGS consumes cash and often precedes gross margin markdowns or write-downs.",
    });
  }

  const cfoNiY = val("cash_conversion", y);
  if (cfoNiY !== null && cfoNiY < 0.8) {
    flags.push({
      id: "WEAK_CASH_CONVERSION",
      title: "Weak Earnings Quality",
      severity: cfoNiY < 0.5 ? "critical" : "warning",
      rule: "Operating Cash Flow / Net Income < 0.80x",
      observed: `${cfoNiY.toFixed(2)}x`,
      message: `Operating cash flow is only ${cfoNiY.toFixed(2)}x net income: earnings quality is weak`,
      interviewNote:
        "Paper earnings that fail to turn into operating cash flow point to working capital bloat or aggressive accruals.",
    });
  }

  const crY = val("current_ratio", y);
  if (crY !== null && crY < 1.0) {
    flags.push({
      id: "LOW_LIQUIDITY",
      title: "Short-Term Liquidity Strain",
      severity: "critical",
      rule: "Current Ratio < 1.00x",
      observed: `${crY.toFixed(2)}x`,
      message: `Current ratio ${crY.toFixed(2)} is below 1: short-term liquidity risk`,
      interviewNote:
        "Short-term obligations exceed current assets, leaving less buffer if receivables stall or credit lines tighten.",
    });
  }

  const icY = val("interest_coverage", y);
  if (icY !== null && icY < 3.0) {
    flags.push({
      id: "LOW_INTEREST_COVERAGE",
      title: "Thin Interest Coverage",
      severity: icY < 1.5 ? "critical" : "warning",
      rule: "Operating Income / Interest Expense < 3.0x",
      observed: `${icY.toFixed(1)}x`,
      message: `Interest coverage ${icY.toFixed(1)}x is below 3x`,
      interviewNote:
        "Thin EBIT cushion relative to interest expense increases refinancing risk if margins dip or rates rise.",
    });
  }

  const gmY = val("gross_margin", y);
  const gmP = val("gross_margin", p);
  if (gmY !== null && gmP !== null && gmY < gmP - 0.03) {
    const dropPts = (gmP - gmY) * 100;
    flags.push({
      id: "GROSS_MARGIN_DROP",
      title: "Gross Margin Compression",
      severity: "warning",
      rule: "Gross Margin(latest) < Gross Margin(prior) - 3.0 pp",
      observed: `${(gmY * 100).toFixed(1)}% vs ${(gmP * 100).toFixed(1)}% (-${dropPts.toFixed(1)} pp)`,
      message: "Gross margin fell more than 3 points",
      interviewNote:
        "Losing more than 300 bps of gross margin signals pricing pressure, input cost spikes, or mix deterioration.",
    });
  }

  const fcfY = val("free_cash_flow", y);
  const fcfP = val("free_cash_flow", p);
  if (fcfY !== null && fcfP !== null && fcfY < 0 && fcfP >= 0) {
    flags.push({
      id: "NEGATIVE_FCF_FLIP",
      title: "Free Cash Flow Turned Negative",
      severity: "critical",
      rule: "FCF(latest) < 0 and FCF(prior) >= 0",
      observed: `${formatNum(fcfY, 1)} vs ${formatNum(fcfP, 1)}`,
      message: "Free cash flow turned negative",
      interviewNote:
        "When operating cash flow no longer covers Capex, the company must draw cash reserves or raise external debt/equity.",
    });
  }

  const recY = dataset.rows.Receivables[y];
  const recP = dataset.rows.Receivables[p];
  const revY = dataset.rows.Revenue[y];
  const revP = dataset.rows.Revenue[p];
  if (
    recP > 0 &&
    revP > 0 &&
    recY / recP > 1.25 * (revY / revP)
  ) {
    const recGrowth = (recY / recP - 1) * 100;
    const revGrowth = (revY / revP - 1) * 100;
    flags.push({
      id: "RECEIVABLES_OUTPACE_SALES",
      title: "Receivables Growing Faster Than Revenue",
      severity: "warning",
      rule: "Receivables growth index > 1.25 * Revenue growth index",
      observed: `Rec +${recGrowth.toFixed(1)}% vs Rev +${revGrowth.toFixed(1)}%`,
      message: "Receivables growing much faster than revenue",
      interviewNote:
        "Receivables compounding significantly faster than top-line sales suggests uncollected shipments or loose credit policy.",
    });
  }

  const latestZ = altmanScores[altmanScores.length - 1];
  if (latestZ && latestZ.zScore < 1.8) {
    flags.push({
      id: "ALTMAN_DISTRESS",
      title: "Altman Z-Score Distress Zone",
      severity: "critical",
      rule: "Altman Z < 1.80",
      observed: `Z = ${latestZ.zScore.toFixed(2)}`,
      message: `Altman Z ${latestZ.zScore.toFixed(2)} is in the distress zone (below 1.8)`,
      interviewNote:
        "Multi-factor balance sheet & profitability stress indicator shows heightened financial distress risk (book-equity Z).",
    });
  }

  return flags;
}

/**
 * Full one-call analysis pipeline.
 * Validates line items and balance sheets first before calculating anything.
 */
export function analyzeFinancialStatements(
  dataset: StatementDataset
): StatementAnalysisReport {
  const balanceChecks = validateStatementDataset(dataset, 0.01);
  const ratios = computeRatios(dataset);
  const { yoyGrowth, cagr } = computeTrends(dataset);
  const altmanZ = computeAltmanZ(dataset);
  const piotroski = computePiotroskiF(dataset);
  const redFlags = evaluateRedFlags(dataset, ratios, altmanZ);

  return {
    dataset,
    balanceChecks,
    ratios,
    yoyGrowth,
    cagr,
    altmanZ,
    piotroski,
    redFlags,
    analyzedAt: new Date().toISOString(),
  };
}

/**
 * Built-in 5-year sample generator matching Project 2 exact figures:
 * - Healthy: quiet (0 flags), Revenue CAGR 9.0%, Piotroski 8/9, Altman Z ~3.70
 * - Troubled: loud (6 flags), Piotroski 3/9, Altman Z ~3.13
 */
export function generateSampleStatements(
  troubled = false
): StatementDataset {
  const years = ["FY2022", "FY2023", "FY2024", "FY2025", "FY2026"];
  const rev = [800, 880, 960, 1040, 1130];
  const cogsMult = [0.6, 0.6, 0.59, 0.59, troubled ? 0.66 : 0.59];
  const cogs = rev.map((r, i) => Number((r * cogsMult[i]).toFixed(4)));
  const ni = [62, 70, 80, 88, troubled ? 70 : 96];
  const ocf = troubled
    ? [
        62 * 1.2,
        70 * 1.2,
        80 * 1.15,
        88 * 1.15,
        70 * 0.45,
      ]
    : ni.map((v) => v * 1.18);

  const recDays = troubled ? [45, 45, 46, 46, 68] : [45, 45, 45, 45, 45];
  const invDays = troubled ? [60, 60, 61, 60, 85] : [60, 60, 60, 60, 60];
  const rec = rev.map((r, i) => Number(((r * recDays[i]) / 365).toFixed(4)));
  const inv = cogs.map((c, i) => Number(((c * invDays[i]) / 365).toFixed(4)));
  const cash = [90, 95, 100, 110, troubled ? 40 : 120];
  const ca = rev.map((_, i) => Number((rec[i] + inv[i] + cash[i]).toFixed(4)));
  const cl = [120, 125, 130, 135, troubled ? 290 : 140];
  const debt = [200, 190, 180, 170, troubled ? 330 : 160];
  const ppe = [420, 440, 470, 500, 520];
  const ta = ca.map((c, i) => Number((c + ppe[i]).toFixed(4)));
  const eq = [380, 420, 470, 520, 560];
  const tl = ta.map((t, i) => Number((t - eq[i]).toFixed(4)));

  return {
    companyName: troubled
      ? "DistressCase Industrials (Sample)"
      : "SteadyCompounder Mfg (Sample)",
    symbol: troubled ? "SAMPLE_TROUBLED" : "SAMPLE_HEALTHY",
    currencyUnit: "$ Millions",
    years,
    source: "Built-in Project 2 Sample Generator",
    rows: {
      Revenue: rev,
      COGS: cogs,
      "Operating Income": ni.map((v) => Number((v * 1.6).toFixed(4))),
      "Interest Expense": debt.map((d) => Number((d * 0.05).toFixed(4))),
      "Net Income": ni,
      Depreciation: [40, 42, 44, 46, 48],
      Cash: cash,
      Receivables: rec,
      Inventory: inv,
      "Current Assets": ca,
      "PP&E": ppe,
      "Total Assets": ta,
      "Current Liabilities": cl,
      "Total Debt": debt,
      "Total Liabilities": tl,
      Equity: eq,
      "Retained Earnings": eq.map((e) => Number((e * 0.6).toFixed(4))),
      Shares: [100, 100, 99, 98, 98],
      "Operating Cash Flow": ocf.map((v) => Number(v.toFixed(4))),
      Capex: [50, 55, 50, 60, 95],
    },
  };
}
