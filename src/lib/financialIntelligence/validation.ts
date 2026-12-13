import type {
  BalanceSheetRecord,
  CashFlowRecord,
  IncomeStatementRecord,
  IndustryClass,
  ValidationIssue,
  ValidationSummary,
} from "./types";

function pctDiff(a: number, b: number): number {
  const denom = Math.max(Math.abs(a), Math.abs(b), 1);
  return Math.abs(a - b) / denom;
}

function checkPeriodStructure(
  records: Array<{
    periodKey: string;
    reportDate: string;
    fiscalYear: number | null;
    fiscalPeriod: string;
    periodType: string;
    label: string;
  }>,
  statement: ValidationIssue["statement"],
  issues: ValidationIssue[]
) {
  const seenKeys = new Set<string>();
  const seenMonths = new Set<string>();
  const seenFiscal = new Set<string>();
  const seenNonTtmTypes = new Set<string>();

  for (let i = 0; i < records.length; i++) {
    const r = records[i];
    if (seenKeys.has(r.periodKey)) {
      issues.push({
        id: `dup-${statement}-${r.periodKey}-${i}`,
        severity: "warning",
        statement,
        periodLabel: r.label,
        message: `Duplicate reporting period detected (${r.periodKey}).`,
      });
    } else {
      seenKeys.add(r.periodKey);

      const ym = r.reportDate?.slice(0, 7);
      if (ym && seenMonths.has(ym)) {
        issues.push({
          id: `overlap-month-${statement}-${r.periodKey}-${i}`,
          severity: "warning",
          statement,
          periodLabel: r.label,
          message: `Overlapping report month (${ym}) detected in ${statement} (${r.periodKey}).`,
        });
      }
      if (ym) seenMonths.add(ym);

      const fyFp = r.fiscalYear !== null ? `${r.fiscalYear}:${r.fiscalPeriod}` : null;
      if (fyFp && r.fiscalPeriod !== "TTM" && seenFiscal.has(fyFp)) {
        issues.push({
          id: `overlap-fy-${statement}-${r.periodKey}-${i}`,
          severity: "warning",
          statement,
          periodLabel: r.label,
          message: `Overlapping fiscal period (${fyFp}) detected in ${statement}.`,
        });
      }
      if (fyFp && r.fiscalPeriod !== "TTM") seenFiscal.add(fyFp);
    }

    if (r.periodType === "annual" || r.periodType === "quarterly") {
      seenNonTtmTypes.add(r.periodType);
    }

    if (i > 0 && records[i - 1].reportDate && r.reportDate && records[i - 1].reportDate < r.reportDate) {
      issues.push({
        id: `order-${statement}-${r.periodKey}-${i}`,
        severity: "warning",
        statement,
        periodLabel: r.label,
        message: `Statements are not strictly ordered newest-to-oldest (${records[i - 1].reportDate} precedes ${r.reportDate}).`,
      });
    }
  }

  if (seenNonTtmTypes.size > 1) {
    issues.push({
      id: `mixed-period-${statement}`,
      severity: "error",
      statement,
      periodLabel: records[0]?.label || "All",
      message: `Incompatible mixed period types (${Array.from(seenNonTtmTypes).join(" + ")}) in ${statement}; never mix annual and quarterly statements.`,
    });
  }
}

function checkUnitScaleJumps(
  values: Array<{ periodKey: string; label: string; periodType: string; value: number | null }>,
  statement: ValidationIssue["statement"],
  metricName: string,
  issues: ValidationIssue[]
) {
  for (let i = 1; i < values.length; i++) {
    const curr = values[i - 1];
    const prev = values[i];
    if (
      curr.periodType !== prev.periodType ||
      curr.value === null ||
      prev.value === null ||
      curr.value <= 0 ||
      prev.value <= 0
    ) {
      continue;
    }
    const ratio = curr.value / prev.value;
    if (ratio > 500 || ratio < 1 / 500) {
      issues.push({
        id: `scale-jump-${statement}-${curr.periodKey}`,
        severity: "warning",
        statement,
        periodLabel: curr.label,
        message: `Suspicious unit or scale jump detected in ${metricName} between ${prev.label} and ${curr.label} (${ratio.toFixed(1)}x); verify raw unit scaling.`,
        expectedValue: prev.value,
        observedValue: curr.value,
      });
    }
  }
}

function checkCurrencyConsistency(
  records: Array<{ currency: string; label: string }>,
  statement: ValidationIssue["statement"],
  issues: ValidationIssue[]
) {
  const currencies = new Set(records.map((r) => r.currency).filter(Boolean));
  if (currencies.size > 1) {
    issues.push({
      id: `curr-${statement}`,
      severity: "error",
      statement,
      periodLabel: records[0]?.label || "All",
      message: `Mixed reporting currencies detected within ${statement}: ${Array.from(
        currencies
      ).join(", ")}.`,
    });
  }
}

/**
 * Automated institutional accounting & metadata validation across all 3 statements.
 * Preserves provider numbers without silently overwriting reported values.
 */
export function validateFinancialStatements(params: {
  incomeStatements: IncomeStatementRecord[];
  balanceSheets: BalanceSheetRecord[];
  cashFlows: CashFlowRecord[];
  industryClass: IndustryClass;
  crossProviderDiscrepancies?: ValidationIssue[];
}): ValidationSummary {
  const issues: ValidationIssue[] = [...(params.crossProviderDiscrepancies ?? [])];

  checkPeriodStructure(params.incomeStatements, "income", issues);
  checkPeriodStructure(params.balanceSheets, "balance_sheet", issues);
  checkPeriodStructure(params.cashFlows, "cash_flow", issues);

  checkCurrencyConsistency(params.incomeStatements, "income", issues);
  checkCurrencyConsistency(params.balanceSheets, "balance_sheet", issues);
  checkCurrencyConsistency(params.cashFlows, "cash_flow", issues);

  checkUnitScaleJumps(
    params.incomeStatements.map((r) => ({
      periodKey: r.periodKey,
      label: r.label,
      periodType: r.periodType,
      value: r.revenue,
    })),
    "income",
    "Revenue",
    issues
  );
  checkUnitScaleJumps(
    params.balanceSheets.map((r) => ({
      periodKey: r.periodKey,
      label: r.label,
      periodType: r.periodType,
      value: r.totalAssets,
    })),
    "balance_sheet",
    "Total Assets",
    issues
  );

  // 1. Income Statement validation
  for (const inc of params.incomeStatements) {
    if (inc.revenue !== null && inc.revenue < 0) {
      issues.push({
        id: `inc-neg-rev-${inc.periodKey}`,
        severity: "warning",
        statement: "income",
        periodLabel: inc.label,
        message: `Reported negative revenue (${inc.revenue}). Verify accounting adjustments.`,
        observedValue: inc.revenue,
      });
    }

    if (
      params.industryClass === "industrial" &&
      inc.revenue !== null &&
      inc.costOfRevenue !== null &&
      inc.grossProfit !== null
    ) {
      const expectedGp = inc.revenue - inc.costOfRevenue;
      if (pctDiff(expectedGp, inc.grossProfit) > 0.03) {
        issues.push({
          id: `inc-gp-gap-${inc.periodKey}`,
          severity: "warning",
          statement: "income",
          periodLabel: inc.label,
          message: `Gross Profit differs from Revenue − Cost of Revenue by ${(
            pctDiff(expectedGp, inc.grossProfit) * 100
          ).toFixed(1)}% (may reflect classified expenses).`,
          expectedValue: expectedGp,
          observedValue: inc.grossProfit,
        });
      }
    }

    if (inc.revenue === null && inc.netIncome === null) {
      issues.push({
        id: `inc-empty-${inc.periodKey}`,
        severity: "warning",
        statement: "income",
        periodLabel: inc.label,
        message: "Both Revenue and Net Income missing for this period.",
      });
    }
  }

  // 2. Balance Sheet equation audit: Assets = Liabilities + Equity (+ Minority Interest when excluded from Equity)
  for (const bs of params.balanceSheets) {
    if (bs.totalAssets === null) {
      issues.push({
        id: `bs-missing-assets-${bs.periodKey}`,
        severity: "warning",
        statement: "balance_sheet",
        periodLabel: bs.label,
        message: "Total Assets unavailable for this balance sheet period.",
      });
    }

    if (bs.totalAssets !== null && bs.totalAssets <= 0) {
      issues.push({
        id: `bs-nonpos-assets-${bs.periodKey}`,
        severity: "error",
        statement: "balance_sheet",
        periodLabel: bs.label,
        message: `Total Assets must be positive; reported ${bs.totalAssets}.`,
        observedValue: bs.totalAssets,
      });
    }

    if (
      bs.totalAssets !== null &&
      bs.totalLiabilities !== null &&
      bs.shareholdersEquity !== null
    ) {
      const sumWithoutNci = bs.totalLiabilities + bs.shareholdersEquity;
      const sumWithNci = sumWithoutNci + (bs.minorityInterest ?? 0);
      const diffPlain = pctDiff(bs.totalAssets, sumWithoutNci);
      const diffWithNci = pctDiff(bs.totalAssets, sumWithNci);
      const bestDiff = Math.min(diffPlain, diffWithNci);
      const bestSum = diffWithNci < diffPlain ? sumWithNci : sumWithoutNci;

      if (bestDiff > 0.015) {
        issues.push({
          id: `bs-unbalanced-${bs.periodKey}`,
          severity: bestDiff > 0.05 ? "error" : "warning",
          statement: "balance_sheet",
          periodLabel: bs.label,
          message: `Balance sheet Assets ≠ Liabilities + Equity (${(
            bestDiff * 100
          ).toFixed(2)}% variance; verify noncontrolling/mezzanine classification).`,
          expectedValue: bs.totalAssets,
          observedValue: bestSum,
        });
      }
    }
  }

  // 3. Cash Flow reconciliation audit
  for (const cf of params.cashFlows) {
    if (cf.operatingCashFlow === null) {
      issues.push({
        id: `cf-missing-ocf-${cf.periodKey}`,
        severity: "warning",
        statement: "cash_flow",
        periodLabel: cf.label,
        message: "Operating Cash Flow unavailable for this cash flow period.",
      });
    }

    if (
      cf.operatingCashFlow !== null &&
      cf.investingCashFlow !== null &&
      cf.financingCashFlow !== null &&
      cf.netChangeInCash !== null
    ) {
      const flowSum =
        cf.operatingCashFlow + cf.investingCashFlow + cf.financingCashFlow;
      if (pctDiff(flowSum, cf.netChangeInCash) > 0.08 && Math.abs(flowSum - cf.netChangeInCash) > 1e6) {
        issues.push({
          id: `cf-sum-${cf.periodKey}`,
          severity: "info",
          statement: "cash_flow",
          periodLabel: cf.label,
          message: `OCF + Investing + Financing differs slightly from Net Change in Cash (typically FX translation effect on cash).`,
          expectedValue: flowSum,
          observedValue: cf.netChangeInCash,
        });
      }
    }

    if (
      cf.beginningCash !== undefined &&
      cf.beginningCash !== null &&
      cf.endingCash !== undefined &&
      cf.endingCash !== null &&
      cf.netChangeInCash !== null
    ) {
      const expectedEnd = cf.beginningCash + cf.netChangeInCash;
      if (pctDiff(expectedEnd, cf.endingCash) > 0.03) {
        issues.push({
          id: `cf-cash-roll-${cf.periodKey}`,
          severity: "warning",
          statement: "cash_flow",
          periodLabel: cf.label,
          message: `Beginning Cash + Net Change in Cash differs from Ending Cash by ${(
            pctDiff(expectedEnd, cf.endingCash) * 100
          ).toFixed(1)}%.`,
          expectedValue: expectedEnd,
          observedValue: cf.endingCash,
        });
      }
    }
  }

  const errorCount = issues.filter((i) => i.severity === "error").length;
  const warningCount = issues.filter((i) => i.severity === "warning").length;

  return {
    passed: errorCount === 0,
    checkedPeriods: Math.max(
      params.incomeStatements.length,
      params.balanceSheets.length,
      params.cashFlows.length
    ),
    errorCount,
    warningCount,
    issues,
  };
}
