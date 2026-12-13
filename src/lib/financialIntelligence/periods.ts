import type {
  BalanceSheetRecord,
  CashFlowRecord,
  FieldProvenanceEntry,
  IncomeStatementRecord,
  StatementPeriodType,
} from "./types";

export function daysBetweenIso(startIso: string, endIso: string): number | null {
  const s = Date.parse(startIso);
  const e = Date.parse(endIso);
  if (!Number.isFinite(s) || !Number.isFinite(e)) return null;
  return Math.round((e - s) / 86_400_000);
}

/**
 * Computes a normalized ISO start date from an end date and period type when a provider
 * supplies only the period ending date (never inventing exact filing dates).
 */
export function inferPeriodStartDate(
  endIso: string,
  periodType: Exclude<StatementPeriodType, "ttm">
): string | null {
  const ms = Date.parse(endIso);
  if (!Number.isFinite(ms)) return null;
  const d = new Date(ms);
  const start = new Date(
    Date.UTC(
      d.getUTCFullYear() - (periodType === "annual" ? 1 : 0),
      d.getUTCMonth() - (periodType === "quarterly" ? 3 : 0),
      d.getUTCDate() + 1
    )
  );
  return start.toISOString().slice(0, 10);
}

export function buildPeriodBoundary(
  endIso: string,
  periodType: Exclude<StatementPeriodType, "ttm">,
  explicitStart?: string | null
): {
  periodStartDate: string | null;
  periodEndDate: string | null;
  periodDurationDays: number | null;
} {
  const endClean = endIso && endIso.length >= 10 ? endIso.slice(0, 10) : null;
  if (!endClean) {
    return { periodStartDate: null, periodEndDate: null, periodDurationDays: null };
  }
  const startClean =
    explicitStart && explicitStart.length >= 10
      ? explicitStart.slice(0, 10)
      : inferPeriodStartDate(endClean, periodType);
  const days = startClean ? daysBetweenIso(startClean, endClean) : null;
  return {
    periodStartDate: startClean,
    periodEndDate: endClean,
    periodDurationDays: days !== null && days >= 0 ? days + 1 : null,
  };
}

/**
 * Maps an ISO end date + fiscal year-end month (`MM-DD`) cleanly into `{ fiscalYear, fiscalPeriod, label }`.
 * Correctly handles March (India), September (AAPL), December, and mid-month ends.
 */
export function normalizeFiscalPeriod(params: {
  endIso: string;
  periodType: Exclude<StatementPeriodType, "ttm">;
  fiscalYearEnd?: string | null;
  explicitFiscalYear?: number | null;
  explicitFiscalPeriod?: string | null;
}): {
  fiscalYear: number | null;
  calendarYear: number | null;
  fiscalPeriod: string;
  label: string;
} {
  const { endIso, periodType, fiscalYearEnd, explicitFiscalYear, explicitFiscalPeriod } = params;
  const calYr = Number(endIso.slice(0, 4));
  const endMon = Number(endIso.slice(5, 7));
  const calendarYear = Number.isFinite(calYr) ? calYr : null;

  const fyeMonth =
    fiscalYearEnd && /^\d{2}-\d{2}$/.test(fiscalYearEnd)
      ? Number(fiscalYearEnd.slice(0, 2))
      : null;

  if (periodType === "annual") {
    let fy = explicitFiscalYear ?? calendarYear;
    if (fy === null && calendarYear !== null) fy = calendarYear;
    // Standard convention: FY named for the ending year (except US Jan end occasionally named prior yr when explicitly flagged by issuer)
    return {
      fiscalYear: fy,
      calendarYear,
      fiscalPeriod: "FY",
      label: fy ? `FY${fy}` : endIso,
    };
  }

  // Quarterly: derive relative quarter (1..4) from fiscalYearEnd month if available
  let qNum: number | null = null;
  let fy = explicitFiscalYear ?? null;

  if (explicitFiscalPeriod && /^Q[1-4]$/i.test(explicitFiscalPeriod.trim())) {
    qNum = Number(explicitFiscalPeriod.trim().slice(1));
  } else if (fyeMonth && calendarYear !== null && Number.isFinite(endMon)) {
    // Distance forward in months from FY-start month ((fyeMonth % 12) + 1)
    const monthsIntoFy = (endMon - fyeMonth + 12) % 12 || 12;
    qNum = Math.min(4, Math.max(1, Math.ceil(monthsIntoFy / 3)));
  } else if (Number.isFinite(endMon)) {
    qNum = Math.min(4, Math.max(1, Math.ceil(endMon / 3)));
  }

  if (fy === null && calendarYear !== null && Number.isFinite(endMon)) {
    if (fyeMonth && fyeMonth < 12) {
      fy = endMon > fyeMonth ? calendarYear + 1 : calendarYear;
    } else {
      fy = calendarYear;
    }
  }

  const fp = qNum ? `Q${qNum}` : explicitFiscalPeriod || "Q";
  const label =
    fy !== null ? `${fp} FY${String(fy).slice(-2)} (${endIso.slice(0, 7)})` : `${fp} (${endIso.slice(0, 7)})`;

  return { fiscalYear: fy, calendarYear, fiscalPeriod: fp, label };
}

export function makeFieldProvenance(params: {
  provider: string;
  sourceConcept: string;
  reportedValue: number | null;
  normalizedValue: number | null;
  currency: string;
  originalUnit: string;
  scaleFactor?: number;
  fiscalPeriod: string;
  filingDate: string | null;
  retrievedAt: string;
  sourceUrl: string | null;
  isDerived?: boolean;
  derivationFormula?: string;
  selectionReason?: string;
}): FieldProvenanceEntry {
  return {
    provider: params.provider,
    sourceConcept: params.sourceConcept,
    reportedValue: params.reportedValue,
    normalizedValue: params.normalizedValue,
    currency: params.currency,
    originalUnit: params.originalUnit,
    scaleFactor: params.scaleFactor ?? 1,
    fiscalPeriod: params.fiscalPeriod,
    filingDate: params.filingDate,
    retrievedAt: params.retrievedAt,
    sourceUrl: params.sourceUrl,
    isDerived: params.isDerived ?? false,
    ...(params.derivationFormula ? { derivationFormula: params.derivationFormula } : {}),
    ...(params.selectionReason ? { selectionReason: params.selectionReason } : {}),
  };
}

/**
 * Verifies that 4 quarterly statements represent consecutive, compatible, non-duplicate discrete quarters
 * (no skipped quarters, no cumulative YTD mixing, no mixed currencies).
 */
export function isSequentialQuarterlySequence(
  quartersNewestFirst: Array<{
    periodKey: string;
    label: string;
    reportDate: string;
    periodType: string;
    fiscalYear: number | null;
    fiscalPeriod: string;
    currency: string;
    periodDurationDays?: number | null;
    accountingStandard?: string;
    consolidationType?: string;
  }>
): { valid: boolean; reason?: string } {
  if (quartersNewestFirst.length < 4) {
    return { valid: false, reason: "Fewer than 4 quarterly periods returned." };
  }
  const slice = quartersNewestFirst.slice(0, 4);

  const currencies = new Set(slice.map((q) => q.currency).filter(Boolean));
  if (currencies.size !== 1) {
    return { valid: false, reason: "Mixed currencies across TTM quarters." };
  }

  const standards = new Set(
    slice
      .map((q) => q.accountingStandard)
      .filter((s): s is string => Boolean(s && s !== "UNKNOWN"))
  );
  if (standards.size > 1) {
    return {
      valid: false,
      reason: `Mixed accounting standards across TTM quarters (${Array.from(standards).join(", ")}).`,
    };
  }

  const scopes = new Set(
    slice.map((q) => q.consolidationType).filter((s): s is string => Boolean(s))
  );
  if (scopes.size > 1) {
    return {
      valid: false,
      reason: `Mixed consolidation scopes across TTM quarters (${Array.from(scopes).join(", ")}).`,
    };
  }

  const seenPeriodKeys = new Set<string>();
  const seenFiscalPairs = new Set<string>();
  for (const q of slice) {
    if (q.periodType !== "quarterly") {
      return { valid: false, reason: `Non-quarterly period (${q.periodType}) encountered in TTM window.` };
    }
    if (q.periodDurationDays && q.periodDurationDays > 125) {
      return {
        valid: false,
        reason: `Period ${q.label} spans ${q.periodDurationDays}d (likely cumulative YTD rather than discrete quarter).`,
      };
    }
    if (seenPeriodKeys.has(q.periodKey)) {
      return { valid: false, reason: `Duplicate period key ${q.periodKey} in TTM window.` };
    }
    seenPeriodKeys.add(q.periodKey);

    if (q.fiscalYear !== null && /^Q[1-4]$/.test(q.fiscalPeriod)) {
      const pair = `${q.fiscalYear}:${q.fiscalPeriod}`;
      if (seenFiscalPairs.has(pair)) {
        return { valid: false, reason: `Duplicate fiscal quarter ${pair} in TTM window.` };
      }
      seenFiscalPairs.add(pair);
    }
  }

  for (let i = 0; i < slice.length - 1; i++) {
    const gap = daysBetweenIso(slice[i + 1].reportDate, slice[i].reportDate);
    if (gap === null || gap < 50 || gap > 125) {
      return {
        valid: false,
        reason: `Non-consecutive quarterly gap (${gap ?? "?"}d) between ${slice[i + 1].label} and ${slice[i].label}.`,
      };
    }
  }

  return { valid: true };
}

function deriveFlowMinusSum(
  fyVal: number | null | undefined,
  q1Val: number | null | undefined,
  q2Val: number | null | undefined,
  q3Val: number | null | undefined
): number | null {
  if (
    fyVal === null ||
    fyVal === undefined ||
    !Number.isFinite(fyVal) ||
    q1Val === null ||
    q1Val === undefined ||
    !Number.isFinite(q1Val) ||
    q2Val === null ||
    q2Val === undefined ||
    !Number.isFinite(q2Val) ||
    q3Val === null ||
    q3Val === undefined ||
    !Number.isFinite(q3Val)
  ) {
    return null;
  }
  return fyVal - (q1Val + q2Val + q3Val);
}

/**
 * Safely derives standalone Q4 records for SEC EDGAR (which files 10-K/20-F annually and Q1-Q3 via 10-Q)
 * strictly when audited Annual and all three consecutive prior quarters (Q1, Q2, Q3) exist with matching
 * currency, accounting standard, and valid quarter-to-FY spacing (~70-115d per gap).
 */
export function deriveStandaloneQ4Bundles(params: {
  annualIncome: IncomeStatementRecord[];
  annualBalance: BalanceSheetRecord[];
  annualCashFlow: CashFlowRecord[];
  quarterlyIncome: IncomeStatementRecord[];
  quarterlyBalance: BalanceSheetRecord[];
  quarterlyCashFlow: CashFlowRecord[];
  fiscalYearEnd?: string | null;
}): {
  derivedIncome: IncomeStatementRecord[];
  derivedBalance: BalanceSheetRecord[];
  derivedCashFlow: CashFlowRecord[];
} {
  const derivedIncome: IncomeStatementRecord[] = [];
  const derivedBalance: BalanceSheetRecord[] = [];
  const derivedCashFlow: CashFlowRecord[] = [];

  const existingIncEnds = new Set(params.quarterlyIncome.map((r) => r.reportDate.slice(0, 7)));
  const existingBsEnds = new Set(params.quarterlyBalance.map((r) => r.reportDate.slice(0, 7)));
  const existingCfEnds = new Set(params.quarterlyCashFlow.map((r) => r.reportDate.slice(0, 7)));

  const findThreePriorQuarters = <
    T extends {
      reportDate: string;
      currency: string;
      periodDurationDays?: number | null;
      label: string;
      accountingStandard?: string;
      consolidationType?: string;
    },
  >(
    fyRow: T,
    quarters: T[]
  ): [T, T, T] | null => {
    const candidates = quarters
      .filter((q) => {
        const d = daysBetweenIso(q.reportDate, fyRow.reportDate);
        return (
          d !== null &&
          d >= 60 &&
          d <= 315 &&
          q.currency === fyRow.currency &&
          (!q.periodDurationDays || q.periodDurationDays <= 125) &&
          (!fyRow.accountingStandard ||
            !q.accountingStandard ||
            fyRow.accountingStandard === q.accountingStandard) &&
          (!fyRow.consolidationType ||
            !q.consolidationType ||
            fyRow.consolidationType === q.consolidationType)
        );
      })
      .sort((a, b) => (a.reportDate < b.reportDate ? 1 : -1)); // closest below FY end first (Q3, Q2, Q1)

    if (candidates.length < 3) return null;
    const [q3, q2, q1] = candidates;
    const gapFyQ3 = daysBetweenIso(q3.reportDate, fyRow.reportDate);
    const gapQ3Q2 = daysBetweenIso(q2.reportDate, q3.reportDate);
    const gapQ2Q1 = daysBetweenIso(q1.reportDate, q2.reportDate);
    if (
      gapFyQ3 === null ||
      gapFyQ3 < 65 ||
      gapFyQ3 > 125 ||
      gapQ3Q2 === null ||
      gapQ3Q2 < 65 ||
      gapQ3Q2 > 125 ||
      gapQ2Q1 === null ||
      gapQ2Q1 < 65 ||
      gapQ2Q1 > 125
    ) {
      return null;
    }
    return [q1, q2, q3];
  };

  for (const fyInc of params.annualIncome) {
    const ym = fyInc.reportDate.slice(0, 7);
    if (existingIncEnds.has(ym)) continue;
    const trio = findThreePriorQuarters(fyInc, params.quarterlyIncome);
    if (!trio) continue;

    const [q1, q2, q3] = trio;
    const q4Start = inferPeriodStartDate(fyInc.reportDate, "quarterly");
    const q4Days = q4Start ? daysBetweenIso(q4Start, fyInc.reportDate) : null;
    const fyMeta = normalizeFiscalPeriod({
      endIso: fyInc.reportDate,
      periodType: "quarterly",
      fiscalYearEnd: params.fiscalYearEnd ?? fyInc.fiscalYearEnd,
      explicitFiscalYear: fyInc.fiscalYear,
      explicitFiscalPeriod: "Q4",
    });

    const sourcePeriods = [fyInc.label, q1.label, q2.label, q3.label];
    const formula = `${fyInc.label} - (${q1.label} + ${q2.label} + ${q3.label})`;
    const nowIso = new Date().toISOString();

    const q4IncFields = {
      revenue: deriveFlowMinusSum(fyInc.revenue, q1.revenue, q2.revenue, q3.revenue),
      costOfRevenue: deriveFlowMinusSum(
        fyInc.costOfRevenue,
        q1.costOfRevenue,
        q2.costOfRevenue,
        q3.costOfRevenue
      ),
      grossProfit: deriveFlowMinusSum(
        fyInc.grossProfit,
        q1.grossProfit,
        q2.grossProfit,
        q3.grossProfit
      ),
      operatingExpenses: deriveFlowMinusSum(
        fyInc.operatingExpenses,
        q1.operatingExpenses,
        q2.operatingExpenses,
        q3.operatingExpenses
      ),
      researchAndDevelopment: deriveFlowMinusSum(
        fyInc.researchAndDevelopment,
        q1.researchAndDevelopment,
        q2.researchAndDevelopment,
        q3.researchAndDevelopment
      ),
      sgaExpenses: deriveFlowMinusSum(
        fyInc.sgaExpenses,
        q1.sgaExpenses,
        q2.sgaExpenses,
        q3.sgaExpenses
      ),
      operatingIncome: deriveFlowMinusSum(
        fyInc.operatingIncome,
        q1.operatingIncome,
        q2.operatingIncome,
        q3.operatingIncome
      ),
      ebitda: deriveFlowMinusSum(fyInc.ebitda, q1.ebitda, q2.ebitda, q3.ebitda),
      depreciationAndAmortization: deriveFlowMinusSum(
        fyInc.depreciationAndAmortization,
        q1.depreciationAndAmortization,
        q2.depreciationAndAmortization,
        q3.depreciationAndAmortization
      ),
      ebit: deriveFlowMinusSum(fyInc.ebit, q1.ebit, q2.ebit, q3.ebit),
      interestExpense: deriveFlowMinusSum(
        fyInc.interestExpense,
        q1.interestExpense,
        q2.interestExpense,
        q3.interestExpense
      ),
      otherIncomeExpense: deriveFlowMinusSum(
        fyInc.otherIncomeExpense,
        q1.otherIncomeExpense,
        q2.otherIncomeExpense,
        q3.otherIncomeExpense
      ),
      incomeBeforeTax: deriveFlowMinusSum(
        fyInc.incomeBeforeTax,
        q1.incomeBeforeTax,
        q2.incomeBeforeTax,
        q3.incomeBeforeTax
      ),
      incomeTax: deriveFlowMinusSum(fyInc.incomeTax, q1.incomeTax, q2.incomeTax, q3.incomeTax),
      netIncome: deriveFlowMinusSum(fyInc.netIncome, q1.netIncome, q2.netIncome, q3.netIncome),
      basicSharesOutstanding: fyInc.basicSharesOutstanding ?? q3.basicSharesOutstanding,
      dilutedSharesOutstanding: fyInc.dilutedSharesOutstanding ?? q3.dilutedSharesOutstanding,
    };

    const basicEps =
      q4IncFields.netIncome !== null &&
      q4IncFields.basicSharesOutstanding !== null &&
      q4IncFields.basicSharesOutstanding > 0
        ? Number((q4IncFields.netIncome / q4IncFields.basicSharesOutstanding).toFixed(2))
        : deriveFlowMinusSum(fyInc.basicEps, q1.basicEps, q2.basicEps, q3.basicEps);
    const dilutedEps =
      q4IncFields.netIncome !== null &&
      q4IncFields.dilutedSharesOutstanding !== null &&
      q4IncFields.dilutedSharesOutstanding > 0
        ? Number((q4IncFields.netIncome / q4IncFields.dilutedSharesOutstanding).toFixed(2))
        : deriveFlowMinusSum(fyInc.dilutedEps, q1.dilutedEps, q2.dilutedEps, q3.dilutedEps);

    const fieldProvenance: Record<string, FieldProvenanceEntry> = {};
    for (const [k, val] of Object.entries({ ...q4IncFields, basicEps, dilutedEps })) {
      if (val !== null && val !== undefined) {
        fieldProvenance[k] = makeFieldProvenance({
          provider: `${fyInc.sourceProvider} (Derived Q4)`,
          sourceConcept: `${fyInc.fieldProvenance?.[k]?.sourceConcept || k}`,
          reportedValue: null,
          normalizedValue: val,
          currency: fyInc.currency,
          originalUnit: fyInc.reportedUnit,
          scaleFactor: 1,
          fiscalPeriod: "Q4",
          filingDate: fyInc.filingDate,
          retrievedAt: nowIso,
          sourceUrl: fyInc.sourceUrl ?? null,
          isDerived: true,
          derivationFormula: formula,
          selectionReason: "Standalone Q4 derived from audited annual minus Q1+Q2+Q3.",
        });
      }
    }

    derivedIncome.push({
      ...fyInc,
      periodKey: fyInc.periodKey,
      label: fyMeta.label,
      fiscalYear: fyMeta.fiscalYear,
      calendarYear: fyMeta.calendarYear,
      fiscalPeriod: "Q4",
      periodType: "quarterly",
      periodStartDate: q4Start,
      periodEndDate: fyInc.reportDate,
      periodDurationDays: q4Days !== null ? q4Days + 1 : null,
      classification: "derived_q4",
      sourceProvider: `${fyInc.sourceProvider} (Q4 Derived)`,
      derivedFrom: {
        formula,
        sourcePeriods,
        method: "annual_minus_discrete_q1_q3",
      },
      fieldProvenance,
      ...q4IncFields,
      basicEps,
      dilutedEps,
    });
  }

  // Q4 point-in-time Balance Sheet is identical to audited FY-end Balance Sheet (no subtraction needed)
  for (const fyBs of params.annualBalance) {
    const ym = fyBs.reportDate.slice(0, 7);
    if (existingBsEnds.has(ym)) continue;
    const fyMeta = normalizeFiscalPeriod({
      endIso: fyBs.reportDate,
      periodType: "quarterly",
      fiscalYearEnd: params.fiscalYearEnd ?? fyBs.fiscalYearEnd,
      explicitFiscalYear: fyBs.fiscalYear,
      explicitFiscalPeriod: "Q4",
    });
    derivedBalance.push({
      ...fyBs,
      label: fyMeta.label,
      fiscalYear: fyMeta.fiscalYear,
      calendarYear: fyMeta.calendarYear,
      fiscalPeriod: "Q4",
      periodType: "quarterly",
      periodStartDate: fyBs.reportDate,
      periodEndDate: fyBs.reportDate,
      periodDurationDays: 1,
      classification: "as_reported",
      sourceProvider: `${fyBs.sourceProvider} (FY-End Q4 BS)`,
    });
  }

  for (const fyCf of params.annualCashFlow) {
    const ym = fyCf.reportDate.slice(0, 7);
    if (existingCfEnds.has(ym)) continue;
    const trio = findThreePriorQuarters(fyCf, params.quarterlyCashFlow);
    if (!trio) continue;
    const [q1, q2, q3] = trio;
    const q4Start = inferPeriodStartDate(fyCf.reportDate, "quarterly");
    const q4Days = q4Start ? daysBetweenIso(q4Start, fyCf.reportDate) : null;
    const fyMeta = normalizeFiscalPeriod({
      endIso: fyCf.reportDate,
      periodType: "quarterly",
      fiscalYearEnd: params.fiscalYearEnd ?? fyCf.fiscalYearEnd,
      explicitFiscalYear: fyCf.fiscalYear,
      explicitFiscalPeriod: "Q4",
    });
    const formula = `${fyCf.label} - (${q1.label} + ${q2.label} + ${q3.label})`;
    const nowIso = new Date().toISOString();

    const ocf = deriveFlowMinusSum(
      fyCf.operatingCashFlow,
      q1.operatingCashFlow,
      q2.operatingCashFlow,
      q3.operatingCashFlow
    );
    const capex = deriveFlowMinusSum(
      fyCf.capitalExpenditure,
      q1.capitalExpenditure,
      q2.capitalExpenditure,
      q3.capitalExpenditure
    );

    const q4CfFields = {
      netIncome: deriveFlowMinusSum(fyCf.netIncome, q1.netIncome, q2.netIncome, q3.netIncome),
      depreciationAndAmortization: deriveFlowMinusSum(
        fyCf.depreciationAndAmortization,
        q1.depreciationAndAmortization,
        q2.depreciationAndAmortization,
        q3.depreciationAndAmortization
      ),
      stockBasedCompensation: deriveFlowMinusSum(
        fyCf.stockBasedCompensation,
        q1.stockBasedCompensation,
        q2.stockBasedCompensation,
        q3.stockBasedCompensation
      ),
      deferredTaxes: deriveFlowMinusSum(
        fyCf.deferredTaxes,
        q1.deferredTaxes,
        q2.deferredTaxes,
        q3.deferredTaxes
      ),
      changesInWorkingCapital: deriveFlowMinusSum(
        fyCf.changesInWorkingCapital,
        q1.changesInWorkingCapital,
        q2.changesInWorkingCapital,
        q3.changesInWorkingCapital
      ),
      operatingCashFlow: ocf,
      capitalExpenditure: capex,
      acquisitions: deriveFlowMinusSum(
        fyCf.acquisitions,
        q1.acquisitions,
        q2.acquisitions,
        q3.acquisitions
      ),
      investingCashFlow: deriveFlowMinusSum(
        fyCf.investingCashFlow,
        q1.investingCashFlow,
        q2.investingCashFlow,
        q3.investingCashFlow
      ),
      debtIssued: deriveFlowMinusSum(fyCf.debtIssued, q1.debtIssued, q2.debtIssued, q3.debtIssued),
      debtRepaid: deriveFlowMinusSum(fyCf.debtRepaid, q1.debtRepaid, q2.debtRepaid, q3.debtRepaid),
      equityIssued: deriveFlowMinusSum(
        fyCf.equityIssued,
        q1.equityIssued,
        q2.equityIssued,
        q3.equityIssued
      ),
      dividendsPaid: deriveFlowMinusSum(
        fyCf.dividendsPaid,
        q1.dividendsPaid,
        q2.dividendsPaid,
        q3.dividendsPaid
      ),
      shareBuybacks: deriveFlowMinusSum(
        fyCf.shareBuybacks,
        q1.shareBuybacks,
        q2.shareBuybacks,
        q3.shareBuybacks
      ),
      financingCashFlow: deriveFlowMinusSum(
        fyCf.financingCashFlow,
        q1.financingCashFlow,
        q2.financingCashFlow,
        q3.financingCashFlow
      ),
      netChangeInCash: deriveFlowMinusSum(
        fyCf.netChangeInCash,
        q1.netChangeInCash,
        q2.netChangeInCash,
        q3.netChangeInCash
      ),
      freeCashFlow: ocf !== null && capex !== null ? ocf - capex : null,
      beginningCash: q3.endingCash ?? null,
      endingCash: fyCf.endingCash ?? null,
    };

    const fieldProvenance: Record<string, FieldProvenanceEntry> = {};
    for (const [k, val] of Object.entries(q4CfFields)) {
      if (val !== null && val !== undefined) {
        fieldProvenance[k] = makeFieldProvenance({
          provider: `${fyCf.sourceProvider} (Derived Q4)`,
          sourceConcept: `${fyCf.fieldProvenance?.[k]?.sourceConcept || k}`,
          reportedValue: null,
          normalizedValue: val,
          currency: fyCf.currency,
          originalUnit: fyCf.reportedUnit,
          scaleFactor: 1,
          fiscalPeriod: "Q4",
          filingDate: fyCf.filingDate,
          retrievedAt: nowIso,
          sourceUrl: fyCf.sourceUrl ?? null,
          isDerived: true,
          derivationFormula: formula,
          selectionReason: "Standalone Q4 cash flow derived from audited annual minus Q1+Q2+Q3.",
        });
      }
    }

    derivedCashFlow.push({
      ...fyCf,
      label: fyMeta.label,
      fiscalYear: fyMeta.fiscalYear,
      calendarYear: fyMeta.calendarYear,
      fiscalPeriod: "Q4",
      periodType: "quarterly",
      periodStartDate: q4Start,
      periodEndDate: fyCf.reportDate,
      periodDurationDays: q4Days !== null ? q4Days + 1 : null,
      classification: "derived_q4",
      sourceProvider: `${fyCf.sourceProvider} (Q4 Derived)`,
      derivedFrom: {
        formula,
        sourcePeriods: [fyCf.label, q1.label, q2.label, q3.label],
        method: "annual_minus_discrete_q1_q3",
      },
      fieldProvenance,
      ...q4CfFields,
    });
  }

  return { derivedIncome, derivedBalance, derivedCashFlow };
}
