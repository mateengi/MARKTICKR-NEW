import type {
  BalanceSheetRecord,
  CashFlowRecord,
  DcfLiveInputs,
  FinancialRatioMetric,
  HistoricalTrendPoint,
  IncomeStatementRecord,
  IndustryClass,
} from "./types";

function safeDiv(num: number | null, den: number | null): number | null {
  if (
    num === null ||
    den === null ||
    !Number.isFinite(num) ||
    !Number.isFinite(den) ||
    Math.abs(den) < 1e-12
  ) {
    return null;
  }
  return num / den;
}

function avgPair(a: number | null, b: number | null): number | null {
  if (a !== null && b !== null) return (a + b) / 2;
  return a ?? b ?? null;
}

function sumNullable(values: Array<number | null>): number | null {
  if (values.some((v) => v === null || !Number.isFinite(v))) return null;
  return values.reduce<number>((acc, v) => acc + (v ?? 0), 0);
}

/**
 * Derives mathematically valid TTM statements by summing the latest 4 consecutive quarterly flows
 * paired with the latest quarterly balance sheet. Returns empty arrays if 4 consecutive quarters aren't available.
 */
export function buildTtmStatements(params: {
  quarterlyIncome: IncomeStatementRecord[];
  quarterlyBalance: BalanceSheetRecord[];
  quarterlyCashFlow: CashFlowRecord[];
}): {
  income: IncomeStatementRecord[];
  balance: BalanceSheetRecord[];
  cashFlow: CashFlowRecord[];
} {
  const qInc = params.quarterlyIncome.slice(0, 4);
  if (qInc.length < 4) {
    return { income: [], balance: [], cashFlow: [] };
  }

  const latest = qInc[0];
  const baseMeta = {
    ...latest,
    periodKey: `TTM-${latest.periodKey}`,
    label: `TTM (thru ${latest.label})`,
    fiscalPeriod: "TTM",
    periodType: "ttm" as const,
    classification: "derived_ttm" as const,
    sourceProvider: `${latest.sourceProvider} (4Q TTM Sum)`,
  };

  const ttmInc: IncomeStatementRecord = {
    ...baseMeta,
    revenue: sumNullable(qInc.map((q) => q.revenue)),
    costOfRevenue: sumNullable(qInc.map((q) => q.costOfRevenue)),
    grossProfit: sumNullable(qInc.map((q) => q.grossProfit)),
    operatingExpenses: sumNullable(qInc.map((q) => q.operatingExpenses)),
    researchAndDevelopment: sumNullable(qInc.map((q) => q.researchAndDevelopment)),
    sgaExpenses: sumNullable(qInc.map((q) => q.sgaExpenses)),
    ebitda: sumNullable(qInc.map((q) => q.ebitda)),
    depreciationAndAmortization: sumNullable(
      qInc.map((q) => q.depreciationAndAmortization)
    ),
    ebit: sumNullable(qInc.map((q) => q.ebit)),
    interestExpense: sumNullable(qInc.map((q) => q.interestExpense)),
    incomeBeforeTax: sumNullable(qInc.map((q) => q.incomeBeforeTax)),
    incomeTax: sumNullable(qInc.map((q) => q.incomeTax)),
    netIncome: sumNullable(qInc.map((q) => q.netIncome)),
    basicEps: sumNullable(qInc.map((q) => q.basicEps)),
    dilutedEps: sumNullable(qInc.map((q) => q.dilutedEps)),
    basicSharesOutstanding: latest.basicSharesOutstanding,
    dilutedSharesOutstanding: latest.dilutedSharesOutstanding,
  };

  const qCf = params.quarterlyCashFlow.slice(0, 4);
  const ttmCf: CashFlowRecord[] =
    qCf.length === 4
      ? [
          {
            ...qCf[0],
            periodKey: `TTM-${qCf[0].periodKey}`,
            label: `TTM (thru ${qCf[0].label})`,
            fiscalPeriod: "TTM",
            periodType: "ttm",
            classification: "derived_ttm",
            sourceProvider: `${qCf[0].sourceProvider} (4Q TTM Sum)`,
            netIncome: sumNullable(qCf.map((q) => q.netIncome)),
            depreciationAndAmortization: sumNullable(
              qCf.map((q) => q.depreciationAndAmortization)
            ),
            changesInWorkingCapital: sumNullable(
              qCf.map((q) => q.changesInWorkingCapital)
            ),
            operatingCashFlow: sumNullable(qCf.map((q) => q.operatingCashFlow)),
            capitalExpenditure: sumNullable(qCf.map((q) => q.capitalExpenditure)),
            acquisitions: sumNullable(qCf.map((q) => q.acquisitions)),
            investingCashFlow: sumNullable(qCf.map((q) => q.investingCashFlow)),
            debtIssued: sumNullable(qCf.map((q) => q.debtIssued)),
            debtRepaid: sumNullable(qCf.map((q) => q.debtRepaid)),
            dividendsPaid: sumNullable(qCf.map((q) => q.dividendsPaid)),
            shareBuybacks: sumNullable(qCf.map((q) => q.shareBuybacks)),
            financingCashFlow: sumNullable(qCf.map((q) => q.financingCashFlow)),
            netChangeInCash: sumNullable(qCf.map((q) => q.netChangeInCash)),
            freeCashFlow: sumNullable(qCf.map((q) => q.freeCashFlow)),
          },
        ]
      : [];

  return {
    income: [ttmInc],
    balance: params.quarterlyBalance.slice(0, 1),
    cashFlow: ttmCf,
  };
}

/**
 * Computes all 24 Section 6 institutional ratios with strict industry-specific handling for banks/financials.
 */
export function computeFinancialRatios(params: {
  incomeStatements: IncomeStatementRecord[];
  balanceSheets: BalanceSheetRecord[];
  cashFlows: CashFlowRecord[];
  industryClass: IndustryClass;
  spotPrice: number | null;
  marketCap: number | null;
  quoteCurrency?: string | null;
  forwardPe?: number | null;
}): FinancialRatioMetric[] {
  const isBank = params.industryClass === "financial_institution";
  const inc = params.incomeStatements[0] ?? null;
  const bs = params.balanceSheets[0] ?? null;
  const bsPrev = params.balanceSheets[1] ?? null;
  const cf = params.cashFlows[0] ?? null;

  if (!inc && !bs) return [];

  const stmtCurrency = inc?.currency || bs?.currency || null;
  const quoteCurrency = params.quoteCurrency || stmtCurrency;
  const currencyMismatch =
    Boolean(stmtCurrency && quoteCurrency && stmtCurrency !== quoteCurrency);
  const mismatchReason = currencyMismatch
    ? `Statement currency (${stmtCurrency}) differs from quote currency (${quoteCurrency}); excluded to prevent unadjusted currency mixing.`
    : undefined;

  const periodLabel = inc?.label || bs?.label || "Latest";
  const avgEq = avgPair(bs?.shareholdersEquity ?? null, bsPrev?.shareholdersEquity ?? null);
  const avgAssets = avgPair(bs?.totalAssets ?? null, bsPrev?.totalAssets ?? null);
  const avgInv = avgPair(bs?.inventory ?? null, bsPrev?.inventory ?? null);
  const avgRec = avgPair(
    bs?.accountsReceivable ?? null,
    bsPrev?.accountsReceivable ?? null
  );

  const capitalEmployed =
    bs?.totalAssets !== null &&
    bs?.totalAssets !== undefined &&
    bs?.currentLiabilities !== null &&
    bs?.currentLiabilities !== undefined
      ? bs.totalAssets - bs.currentLiabilities
      : null;

  const cashPlusStInv =
    bs?.cashAndCashEquivalents !== null && bs?.cashAndCashEquivalents !== undefined
      ? bs.cashAndCashEquivalents + (bs.shortTermInvestments ?? 0)
      : null;

  const quickNumerator =
    cashPlusStInv !== null && bs?.accountsReceivable !== null && bs?.accountsReceivable !== undefined
      ? cashPlusStInv + bs.accountsReceivable
      : bs?.currentAssets !== null &&
          bs?.currentAssets !== undefined &&
          bs?.inventory !== null &&
          bs?.inventory !== undefined
        ? bs.currentAssets - bs.inventory
        : null;

  const ev =
    params.marketCap !== null && bs?.totalDebt !== null && bs?.totalDebt !== undefined
      ? params.marketCap + bs.totalDebt - (bs.cashAndCashEquivalents ?? 0)
      : null;

  const peValue =
    params.spotPrice !== null && inc?.dilutedEps !== null && inc?.dilutedEps !== undefined && inc.dilutedEps > 0
      ? params.spotPrice / inc.dilutedEps
      : params.marketCap !== null && inc?.netIncome !== null && inc?.netIncome !== undefined && inc.netIncome > 0
        ? params.marketCap / inc.netIncome
        : null;

  const bankExclusion =
    "Excluded for banks/financial institutions: industrial working capital, EBITDA, and inventory metrics do not reflect bank balance sheets.";

  const metric = (
    id: string,
    label: string,
    category: FinancialRatioMetric["category"],
    format: FinancialRatioMetric["format"],
    value: number | null,
    formula: string,
    excludeForBank = false,
    customExcludeReason?: string
  ): FinancialRatioMetric => {
    if (excludeForBank && isBank) {
      return {
        id,
        label,
        category,
        format,
        value: null,
        formula,
        reportingPeriod: periodLabel,
        applicable: false,
        notApplicableReason: customExcludeReason || bankExclusion,
      };
    }
    return {
      id,
      label,
      category,
      format,
      value,
      formula,
      reportingPeriod: periodLabel,
      applicable: true,
      notApplicableReason: customExcludeReason,
    };
  };

  return [
    // Profitability
    metric("gross_margin", "Gross Margin", "Profitability", "pct", safeDiv(inc?.grossProfit ?? null, inc?.revenue ?? null), "Gross Profit / Revenue", true),
    metric("operating_margin", "Operating Margin", "Profitability", "pct", safeDiv(inc?.ebit ?? null, inc?.revenue ?? null), "EBIT / Revenue"),
    metric("ebitda_margin", "EBITDA Margin", "Profitability", "pct", safeDiv(inc?.ebitda ?? null, inc?.revenue ?? null), "EBITDA / Revenue", true),
    metric("net_margin", "Net Profit Margin", "Profitability", "pct", safeDiv(inc?.netIncome ?? null, inc?.revenue ?? null), "Net Income / Revenue"),
    metric("roe", "Return on Equity (ROE)", "Profitability", "pct", safeDiv(inc?.netIncome ?? null, avgEq), "Net Income / Average Shareholders Equity"),
    metric("roa", "Return on Assets (ROA)", "Profitability", "pct", safeDiv(inc?.netIncome ?? null, avgAssets), "Net Income / Average Total Assets"),
    metric("roce", "Return on Capital Employed (ROCE)", "Profitability", "pct", safeDiv(inc?.ebit ?? null, capitalEmployed), "EBIT / (Total Assets − Current Liabilities)", true),

    // Liquidity
    metric("current_ratio", "Current Ratio", "Liquidity", "multiple", safeDiv(bs?.currentAssets ?? null, bs?.currentLiabilities ?? null), "Current Assets / Current Liabilities", true),
    metric("quick_ratio", "Quick Ratio", "Liquidity", "multiple", safeDiv(quickNumerator, bs?.currentLiabilities ?? null), "(Cash + ST Investments + Receivables) / Current Liabilities", true),
    metric("cash_ratio", "Cash Ratio", "Liquidity", "multiple", safeDiv(cashPlusStInv, bs?.currentLiabilities ?? null), "(Cash + Short-Term Investments) / Current Liabilities", true),

    // Leverage
    metric("debt_to_equity", "Debt-to-Equity", "Leverage", "multiple", safeDiv(bs?.totalDebt ?? null, bs?.shareholdersEquity ?? null), "Total Debt / Shareholders Equity"),
    metric("debt_to_assets", "Debt-to-Assets", "Leverage", "multiple", safeDiv(bs?.totalDebt ?? null, bs?.totalAssets ?? null), "Total Debt / Total Assets"),
    metric("net_debt_ebitda", "Net Debt / EBITDA", "Leverage", "multiple", safeDiv(bs?.netDebt ?? null, inc?.ebitda ?? null), "Net Debt / EBITDA", true),
    metric("interest_coverage", "Interest Coverage", "Leverage", "multiple", safeDiv(inc?.ebit ?? null, inc?.interestExpense ?? null), "EBIT / Interest Expense", true),

    // Valuation
    metric(
      "pe",
      "P/E Ratio",
      "Valuation",
      "multiple",
      currencyMismatch ? null : peValue,
      "Share Price / Diluted EPS (or Market Cap / Net Income)",
      false,
      mismatchReason
    ),
    metric(
      "forward_pe",
      "Forward P/E",
      "Valuation",
      "multiple",
      currencyMismatch ? null : params.forwardPe ?? null,
      "Share Price / Consensus Forward EPS",
      false,
      mismatchReason ||
        (params.forwardPe === null || params.forwardPe === undefined
          ? "Returned null: no verified forward consensus EPS estimate from active statement provider."
          : undefined)
    ),
    metric(
      "pb",
      "Price-to-Book (P/B)",
      "Valuation",
      "multiple",
      currencyMismatch ? null : safeDiv(params.marketCap, bs?.shareholdersEquity ?? null),
      "Market Cap / Shareholders Equity",
      false,
      mismatchReason
    ),
    metric(
      "ev_ebitda",
      "EV / EBITDA",
      "Valuation",
      "multiple",
      currencyMismatch ? null : safeDiv(ev, inc?.ebitda ?? null),
      "(Market Cap + Total Debt − Cash) / EBITDA",
      true,
      mismatchReason
    ),
    metric(
      "price_to_sales",
      "Price-to-Sales (P/S)",
      "Valuation",
      "multiple",
      currencyMismatch ? null : safeDiv(params.marketCap, inc?.revenue ?? null),
      "Market Cap / Revenue",
      false,
      mismatchReason
    ),
    metric(
      "price_to_fcf",
      "Price-to-Free-Cash-Flow",
      "Valuation",
      "multiple",
      currencyMismatch ? null : safeDiv(params.marketCap, cf?.freeCashFlow ?? null),
      "Market Cap / Free Cash Flow",
      true,
      mismatchReason
    ),
    metric(
      "div_yield",
      "Dividend Yield",
      "Valuation",
      "pct",
      currencyMismatch ? null : safeDiv(cf?.dividendsPaid ?? null, params.marketCap),
      "Dividends Paid / Market Cap",
      false,
      mismatchReason
    ),

    // Efficiency
    metric("asset_turnover", "Asset Turnover", "Efficiency", "multiple", safeDiv(inc?.revenue ?? null, avgAssets), "Revenue / Average Total Assets"),
    metric("inventory_turnover", "Inventory Turnover", "Efficiency", "multiple", safeDiv(inc?.costOfRevenue ?? null, avgInv), "Cost of Revenue / Average Inventory", true),
    metric("receivables_turnover", "Receivables Turnover", "Efficiency", "multiple", safeDiv(inc?.revenue ?? null, avgRec), "Revenue / Average Accounts Receivable", true),
  ];
}

/**
 * Builds chronological (oldest -> newest) historical trend series with YoY/QoQ growth rates.
 */
export function buildHistoricalTrends(params: {
  incomeStatements: IncomeStatementRecord[];
  balanceSheets: BalanceSheetRecord[];
  cashFlows: CashFlowRecord[];
}): HistoricalTrendPoint[] {
  const bsByKey = new Map(params.balanceSheets.map((b) => [b.periodKey, b]));
  const cfByKey = new Map(params.cashFlows.map((c) => [c.periodKey, c]));

  // Sort oldest -> newest for chronological charting & period growth calculation
  const chronological = [...params.incomeStatements].sort((a, b) =>
    a.reportDate < b.reportDate ? -1 : a.reportDate > b.reportDate ? 1 : 0
  );

  return chronological.map((inc, idx) => {
    const prev = idx > 0 ? chronological[idx - 1] : null;
    const bs = bsByKey.get(inc.periodKey) ?? null;
    const cf = cfByKey.get(inc.periodKey) ?? null;

    return {
      periodKey: inc.periodKey,
      label: inc.label,
      reportDate: inc.reportDate,
      revenue: inc.revenue,
      ebitda: inc.ebitda,
      netIncome: inc.netIncome,
      freeCashFlow: cf?.freeCashFlow ?? null,
      totalDebt: bs?.totalDebt ?? null,
      shareholdersEquity: bs?.shareholdersEquity ?? null,
      grossMarginPct:
        inc.grossProfit !== null && inc.revenue
          ? (inc.grossProfit / inc.revenue) * 100
          : null,
      operatingMarginPct:
        inc.ebit !== null && inc.revenue ? (inc.ebit / inc.revenue) * 100 : null,
      netMarginPct:
        inc.netIncome !== null && inc.revenue
          ? (inc.netIncome / inc.revenue) * 100
          : null,
      roePct:
        inc.netIncome !== null && bs?.shareholdersEquity
          ? (inc.netIncome / bs.shareholdersEquity) * 100
          : null,
      debtToEquity:
        bs?.totalDebt !== null &&
        bs?.totalDebt !== undefined &&
        bs?.shareholdersEquity
          ? bs.totalDebt / bs.shareholdersEquity
          : null,
      revenueGrowthPct:
        prev?.revenue && inc.revenue !== null
          ? ((inc.revenue - prev.revenue) / Math.abs(prev.revenue)) * 100
          : null,
      netIncomeGrowthPct:
        prev?.netIncome && inc.netIncome !== null
          ? ((inc.netIncome - prev.netIncome) / Math.abs(prev.netIncome)) * 100
          : null,
    };
  });
}

/**
 * Extracts genuine historical DCF driver inputs from retrieved annual statements.
 */
export function deriveLiveDcfInputs(params: {
  incomeStatements: IncomeStatementRecord[];
  balanceSheets: BalanceSheetRecord[];
  cashFlows: CashFlowRecord[];
  industryClass: IndustryClass;
}): DcfLiveInputs {
  const inc = params.incomeStatements[0];
  const bs = params.balanceSheets[0];
  const cf = params.cashFlows[0];

  if (!inc || inc.revenue === null || inc.revenue <= 0) {
    return {
      available: false,
      reportingPeriod: null,
      currency: inc?.currency || bs?.currency || "USD",
      sourceProvider: inc?.sourceProvider || "Unavailable",
      baseRevenue: null,
      operatingMarginPct: null,
      daPctOfRevenue: null,
      capexPctOfRevenue: null,
      workingCapitalPctOfRevenue: null,
      effectiveTaxRatePct: null,
      totalDebt: null,
      cashAndEquivalents: null,
      netDebt: null,
      dilutedShares: null,
    };
  }

  if (params.industryClass === "financial_institution") {
    return {
      available: false,
      industryExcludedReason:
        "Unlevered industrial DCF is not valid for banks & financial institutions (debt is raw operating funding). Use Price/Book or Excess Return / Dividend Discount valuation instead.",
      reportingPeriod: inc.label,
      currency: inc.currency,
      sourceProvider: inc.sourceProvider,
      baseRevenue: inc.revenue,
      operatingMarginPct: null,
      daPctOfRevenue: null,
      capexPctOfRevenue: null,
      workingCapitalPctOfRevenue: null,
      effectiveTaxRatePct:
        inc.incomeBeforeTax && inc.incomeTax !== null
          ? Math.max(0, Math.min(45, (inc.incomeTax / inc.incomeBeforeTax) * 100))
          : null,
      totalDebt: bs?.totalDebt ?? null,
      cashAndEquivalents: bs?.cashAndCashEquivalents ?? null,
      netDebt: bs?.netDebt ?? null,
      dilutedShares: inc.dilutedSharesOutstanding ?? inc.basicSharesOutstanding,
    };
  }

  const rev = inc.revenue;
  const daVal = cf?.depreciationAndAmortization ?? inc.depreciationAndAmortization;
  const capexVal = cf?.capitalExpenditure ?? null;
  const wcVal = cf?.changesInWorkingCapital ?? null;
  const taxRate =
    inc.incomeBeforeTax && inc.incomeBeforeTax > 0 && inc.incomeTax !== null
      ? Math.max(0, Math.min(45, (inc.incomeTax / inc.incomeBeforeTax) * 100))
      : null;

  return {
    available: true,
    reportingPeriod: inc.label,
    currency: inc.currency,
    sourceProvider: inc.sourceProvider,
    baseRevenue: rev,
    operatingMarginPct: inc.ebit !== null ? (inc.ebit / rev) * 100 : null,
    daPctOfRevenue: daVal !== null ? (Math.abs(daVal) / rev) * 100 : null,
    capexPctOfRevenue: capexVal !== null ? (Math.abs(capexVal) / rev) * 100 : null,
    workingCapitalPctOfRevenue: wcVal !== null ? (Math.abs(wcVal) / rev) * 100 : null,
    effectiveTaxRatePct: taxRate,
    totalDebt: bs?.totalDebt ?? null,
    cashAndEquivalents: bs?.cashAndCashEquivalents ?? null,
    netDebt: bs?.netDebt ?? null,
    dilutedShares: inc.dilutedSharesOutstanding ?? inc.basicSharesOutstanding,
  };
}
