import { daysBetweenIso, isSequentialQuarterlySequence, makeFieldProvenance } from "./periods";
import type {
  BalanceSheetRecord,
  CashFlowRecord,
  DcfLiveInputs,
  FieldProvenanceEntry,
  FinancialRatioMetric,
  HistoricalTrendPoint,
  IncomeStatementRecord,
  IndustryClass,
  RatioInputRef,
  StatementPeriodMeta,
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

function safeDivPositiveDen(num: number | null, den: number | null): number | null {
  if (den === null || !Number.isFinite(den) || den <= 1e-12) return null;
  return safeDiv(num, den);
}

function resolveAvgBsMetric(
  curr: BalanceSheetRecord | null,
  prev: BalanceSheetRecord | null,
  field: keyof BalanceSheetRecord | (string & {}),
  extractor: (b: BalanceSheetRecord) => number | null
): {
  value: number | null;
  isAverage: boolean;
  usedFallbackEnding: boolean;
  inputs: RatioInputRef[];
} {
  if (!curr) {
    return { value: null, isAverage: false, usedFallbackEnding: false, inputs: [] };
  }
  const cVal = extractor(curr);
  if (cVal === null || !Number.isFinite(cVal)) {
    return { value: null, isAverage: false, usedFallbackEnding: false, inputs: [] };
  }
  const cRef: RatioInputRef = {
    field: String(field),
    statement: "balance_sheet",
    periodLabel: curr.label,
    periodDate: curr.reportDate,
    provider: curr.sourceProvider,
    value: cVal,
    currency: curr.currency,
    basis: curr.fieldProvenance?.[String(field)]?.isDerived ? "derived" : "reported",
  };
  if (prev) {
    const pVal = extractor(prev);
    if (pVal !== null && Number.isFinite(pVal)) {
      const pRef: RatioInputRef = {
        field: String(field),
        statement: "balance_sheet",
        periodLabel: prev.label,
        periodDate: prev.reportDate,
        provider: prev.sourceProvider,
        value: pVal,
        currency: prev.currency,
        basis: prev.fieldProvenance?.[String(field)]?.isDerived ? "derived" : "reported",
      };
      return {
        value: (cVal + pVal) / 2,
        isAverage: true,
        usedFallbackEnding: false,
        inputs: [cRef, pRef],
      };
    }
  }
  return {
    value: cVal,
    isAverage: false,
    usedFallbackEnding: true,
    inputs: [cRef],
  };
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
  const incSeq = isSequentialQuarterlySequence(qInc);
  if (!incSeq.valid) {
    return { income: [], balance: [], cashFlow: [] };
  }

  const latest = qInc[0];
  const oldest = qInc[qInc.length - 1];
  const ttmStart = oldest.periodStartDate ?? null;
  const ttmEnd = latest.periodEndDate ?? latest.reportDate;
  const rawIncDays = ttmStart ? daysBetweenIso(ttmStart, ttmEnd) : null;
  const derivedFromInc = qInc.map((q) => q.periodKey);
  const ttmIncFormula = `sum(${derivedFromInc.join(" + ")})`;

  const incValues = {
    revenue: sumNullable(qInc.map((q) => q.revenue)),
    costOfRevenue: sumNullable(qInc.map((q) => q.costOfRevenue)),
    grossProfit: sumNullable(qInc.map((q) => q.grossProfit)),
    operatingExpenses: sumNullable(qInc.map((q) => q.operatingExpenses)),
    operatingIncome: sumNullable(qInc.map((q) => q.operatingIncome ?? q.ebit)),
    researchAndDevelopment: sumNullable(qInc.map((q) => q.researchAndDevelopment)),
    sgaExpenses: sumNullable(qInc.map((q) => q.sgaExpenses)),
    ebitda: sumNullable(qInc.map((q) => q.ebitda)),
    depreciationAndAmortization: sumNullable(
      qInc.map((q) => q.depreciationAndAmortization)
    ),
    ebit: sumNullable(qInc.map((q) => q.ebit)),
    interestExpense: sumNullable(qInc.map((q) => q.interestExpense)),
    otherIncomeExpense: sumNullable(qInc.map((q) => q.otherIncomeExpense ?? null)),
    incomeBeforeTax: sumNullable(qInc.map((q) => q.incomeBeforeTax)),
    incomeTax: sumNullable(qInc.map((q) => q.incomeTax)),
    netIncome: sumNullable(qInc.map((q) => q.netIncome)),
    basicEps: sumNullable(qInc.map((q) => q.basicEps)),
    dilutedEps: sumNullable(qInc.map((q) => q.dilutedEps)),
    basicSharesOutstanding: latest.basicSharesOutstanding,
    dilutedSharesOutstanding: latest.dilutedSharesOutstanding,
  };

  const ttmIncProv: Record<string, FieldProvenanceEntry> = {};
  for (const [field, val] of Object.entries(incValues)) {
    if (val === null) continue;
    const isPointInTimeShares =
      field === "basicSharesOutstanding" || field === "dilutedSharesOutstanding";
    ttmIncProv[field] = makeFieldProvenance({
      provider: `${latest.sourceProvider} (4Q TTM Sum)`,
      sourceConcept: isPointInTimeShares
        ? latest.fieldProvenance?.[field]?.sourceConcept ?? field
        : `TTM ${ttmIncFormula}`,
      reportedValue: isPointInTimeShares ? val : null,
      normalizedValue: val,
      currency: latest.currency,
      originalUnit:
        field === "basicEps" || field === "dilutedEps"
          ? `${latest.currency}/share`
          : isPointInTimeShares
            ? "shares"
            : latest.reportedUnit ?? latest.currency,
      fiscalPeriod: `TTM (${ttmEnd})`,
      filingDate: latest.filingDate,
      retrievedAt: latest.retrievedAt ?? new Date().toISOString(),
      sourceUrl: latest.sourceUrl ?? null,
      isDerived: !isPointInTimeShares,
      derivationFormula: isPointInTimeShares ? undefined : ttmIncFormula,
      selectionReason: isPointInTimeShares
        ? "Ending-quarter share count paired with TTM flows."
        : "Sum of 4 consecutive discrete quarters.",
    });
  }

  const ttmInc: IncomeStatementRecord = {
    ...latest,
    periodKey: `TTM-${latest.periodKey}`,
    label: `TTM (thru ${latest.label})`,
    fiscalPeriod: "TTM",
    periodType: "ttm" as const,
    classification: "derived_ttm" as const,
    sourceProvider: `${latest.sourceProvider} (4Q TTM Sum)`,
    periodStartDate: ttmStart,
    periodEndDate: ttmEnd,
    periodDurationDays: rawIncDays !== null && rawIncDays >= 0 ? rawIncDays + 1 : null,
    derivedFrom: {
      formula: ttmIncFormula,
      sourcePeriods: derivedFromInc,
      method: "4q_ttm_sum",
    },
    fieldProvenance: ttmIncProv,
    ...incValues,
  };

  const qCf = params.quarterlyCashFlow.slice(0, 4);
  const cfSeq = isSequentialQuarterlySequence(qCf);
  const derivedFromCf = qCf.map((q) => q.periodKey);
  const ttmCfFormula = `sum(${derivedFromCf.join(" + ")})`;

  const ttmCf: CashFlowRecord[] = cfSeq.valid
    ? (() => {
        const cfLatest = qCf[0];
        const cfOldest = qCf[qCf.length - 1];
        const cfStart = cfOldest.periodStartDate ?? null;
        const cfEnd = cfLatest.periodEndDate ?? cfLatest.reportDate;
        const rawCfDays = cfStart ? daysBetweenIso(cfStart, cfEnd) : null;
        const cfValues = {
          netIncome: sumNullable(qCf.map((q) => q.netIncome)),
          depreciationAndAmortization: sumNullable(
            qCf.map((q) => q.depreciationAndAmortization)
          ),
          stockBasedCompensation: sumNullable(
            qCf.map((q) => q.stockBasedCompensation ?? null)
          ),
          deferredTaxes: sumNullable(qCf.map((q) => q.deferredTaxes ?? null)),
          changesInWorkingCapital: sumNullable(
            qCf.map((q) => q.changesInWorkingCapital)
          ),
          operatingCashFlow: sumNullable(qCf.map((q) => q.operatingCashFlow)),
          capitalExpenditure: sumNullable(qCf.map((q) => q.capitalExpenditure)),
          acquisitions: sumNullable(qCf.map((q) => q.acquisitions)),
          investingCashFlow: sumNullable(qCf.map((q) => q.investingCashFlow)),
          debtIssued: sumNullable(qCf.map((q) => q.debtIssued)),
          debtRepaid: sumNullable(qCf.map((q) => q.debtRepaid)),
          equityIssued: sumNullable(qCf.map((q) => q.equityIssued ?? null)),
          dividendsPaid: sumNullable(qCf.map((q) => q.dividendsPaid)),
          shareBuybacks: sumNullable(qCf.map((q) => q.shareBuybacks)),
          financingCashFlow: sumNullable(qCf.map((q) => q.financingCashFlow)),
          netChangeInCash: sumNullable(qCf.map((q) => q.netChangeInCash)),
          freeCashFlow: sumNullable(qCf.map((q) => q.freeCashFlow)),
          beginningCash: cfOldest.beginningCash ?? null,
          endingCash: cfLatest.endingCash ?? null,
        };
        const ttmCfProv: Record<string, FieldProvenanceEntry> = {};
        for (const [field, val] of Object.entries(cfValues)) {
          if (val === null) continue;
          const isBoundaryCash = field === "beginningCash" || field === "endingCash";
          const boundaryNode = field === "beginningCash" ? cfOldest : cfLatest;
          ttmCfProv[field] = makeFieldProvenance({
            provider: `${cfLatest.sourceProvider} (4Q TTM Sum)`,
            sourceConcept: isBoundaryCash
              ? boundaryNode.fieldProvenance?.[field]?.sourceConcept ?? field
              : `TTM ${ttmCfFormula}`,
            reportedValue: isBoundaryCash ? val : null,
            normalizedValue: val,
            currency: cfLatest.currency,
            originalUnit: cfLatest.reportedUnit ?? cfLatest.currency,
            fiscalPeriod: `TTM (${cfEnd})`,
            filingDate: cfLatest.filingDate,
            retrievedAt: cfLatest.retrievedAt ?? new Date().toISOString(),
            sourceUrl: cfLatest.sourceUrl ?? null,
            isDerived: !isBoundaryCash,
            derivationFormula: isBoundaryCash ? undefined : ttmCfFormula,
            selectionReason: isBoundaryCash
              ? field === "beginningCash"
                ? "Opening cash from oldest quarter of TTM window."
                : "Closing cash from latest quarter of TTM window."
              : "Sum of 4 consecutive discrete quarters.",
          });
        }
        return [
          {
            ...cfLatest,
            periodKey: `TTM-${cfLatest.periodKey}`,
            label: `TTM (thru ${cfLatest.label})`,
            fiscalPeriod: "TTM",
            periodType: "ttm",
            classification: "derived_ttm",
            sourceProvider: `${cfLatest.sourceProvider} (4Q TTM Sum)`,
            periodStartDate: cfStart,
            periodEndDate: cfEnd,
            periodDurationDays: rawCfDays !== null && rawCfDays >= 0 ? rawCfDays + 1 : null,
            derivedFrom: {
              formula: ttmCfFormula,
              sourcePeriods: derivedFromCf,
              method: "4q_ttm_sum",
            },
            fieldProvenance: ttmCfProv,
            ...cfValues,
          },
        ];
      })()
    : [];

  const compatibleBs = params.quarterlyBalance.filter(
    (b) =>
      b.currency === latest.currency &&
      (!latest.accountingStandard ||
        !b.accountingStandard ||
        latest.accountingStandard === "UNKNOWN" ||
        b.accountingStandard === "UNKNOWN" ||
        b.accountingStandard === latest.accountingStandard)
  );

  return {
    income: [ttmInc],
    balance: compatibleBs.slice(0, 1),
    cashFlow: ttmCf,
  };
}

function isConsolidationCompatible(a?: StatementPeriodMeta | null, b?: StatementPeriodMeta | null): boolean {
  if (!a?.consolidationType || !b?.consolidationType) return true;
  if (a.consolidationType === "unknown" || b.consolidationType === "unknown") return true;
  return a.consolidationType === b.consolidationType;
}

function isPeriodCompatibleFlowAndBs(
  flow: StatementPeriodMeta | null,
  bs: BalanceSheetRecord | null
): { ok: boolean; reason?: string } {
  if (!flow || !bs) return { ok: true };
  if (flow.currency !== bs.currency) {
    return {
      ok: false,
      reason: `Currency mismatch between flow statement (${flow.currency}) and balance sheet (${bs.currency}).`,
    };
  }
  if (!isConsolidationCompatible(flow, bs)) {
    return {
      ok: false,
      reason: `Consolidation scope mismatch (${flow.consolidationType} vs ${bs.consolidationType}).`,
    };
  }
  const flowIsAnnOrTtm = flow.periodType === "annual" || flow.periodType === "ttm";
  const expectBsType = flow.periodType === "annual" ? "annual" : "quarterly";
  if (flowIsAnnOrTtm && bs.periodType !== expectBsType) {
    return {
      ok: false,
      reason: `Incompatible statement periods: ${flow.periodType} flow paired with ${bs.periodType} balance sheet.`,
    };
  }
  if (flow.periodType === "quarterly" && bs.periodType !== "quarterly") {
    return {
      ok: false,
      reason: `Incompatible statement periods: quarterly flow paired with ${bs.periodType} balance sheet.`,
    };
  }
  return { ok: true };
}

function findPriorComparisonBs(
  curr: BalanceSheetRecord | null,
  series: BalanceSheetRecord[],
  mode: "annual" | "ttm" | "quarterly"
): BalanceSheetRecord | null {
  if (!curr || series.length < 2) return null;
  for (const cand of series) {
    if (cand.periodKey === curr.periodKey) continue;
    if (cand.currency !== curr.currency || cand.periodType !== curr.periodType) continue;
    if (!isConsolidationCompatible(curr, cand)) continue;
    const gap = daysBetweenIso(cand.reportDate, curr.reportDate);
    if (gap === null) continue;
    if (mode === "annual") {
      if (gap >= 300 && gap <= 430) return cand;
    } else {
      // For TTM 12-month flows, prefer the prior-year same-quarter BS (320..410d)
      if (gap >= 320 && gap <= 410) return cand;
    }
  }
  return null;
}

function refOf(
  rec: StatementPeriodMeta,
  statement: "income" | "balance_sheet" | "cash_flow",
  field: string,
  value: number | null,
  fallbackBasis: "reported" | "derived" = "reported"
): RatioInputRef {
  return {
    field,
    statement,
    periodLabel: rec.label,
    periodDate: rec.reportDate,
    provider: rec.sourceProvider,
    value,
    currency: rec.currency,
    basis: rec.fieldProvenance?.[field]?.isDerived ? "derived" : fallbackBasis,
  };
}

/**
 * Computes institutional financial ratios across Profitability, Liquidity, Leverage,
 * Valuation, Efficiency, and Cash Flow with strict average-balance, period/currency/consolidation,
 * stale-quote, negative-denominator, and full provenance enforcement.
 */
export function computeFinancialRatios(params: {
  incomeStatements: IncomeStatementRecord[];
  balanceSheets: BalanceSheetRecord[];
  cashFlows: CashFlowRecord[];
  industryClass: IndustryClass;
  spotPrice: number | null;
  marketCap: number | null;
  quoteCurrency?: string | null;
  marketQuoteRetrievedAt?: string | null;
  priceSource?: string | null;
  staleQuoteThresholdMs?: number;
  trailingTtm?: {
    income: IncomeStatementRecord[];
    balance: BalanceSheetRecord[];
    cashFlow: CashFlowRecord[];
  } | null;
  allQuarterlyBalance?: BalanceSheetRecord[];
  forwardPe?: number | null;
  computedAt?: string;
  referenceTimeMs?: number;
}): FinancialRatioMetric[] {
  const isBank = params.industryClass === "financial_institution";
  const inc = params.incomeStatements[0] ?? null;
  const bs = params.balanceSheets[0] ?? null;
  const cf = params.cashFlows[0] ?? null;

  if (!inc && !bs) return [];

  const nowMs = params.referenceTimeMs ?? Date.now();
  const computedAt = params.computedAt ?? new Date(nowMs).toISOString();
  const stmtCurrency = inc?.currency || bs?.currency || null;
  const quoteCurrency = params.quoteCurrency || stmtCurrency;
  const currencyMismatch =
    Boolean(stmtCurrency && quoteCurrency && stmtCurrency !== quoteCurrency);

  // Market quote validity & staleness check (Rule 11)
  const quoteAgeMs =
    params.marketQuoteRetrievedAt && Number.isFinite(Date.parse(params.marketQuoteRetrievedAt))
      ? nowMs - Date.parse(params.marketQuoteRetrievedAt)
      : null;
  const staleThreshold = params.staleQuoteThresholdMs ?? 72 * 3_600_000;
  const isQuoteStale = quoteAgeMs !== null && quoteAgeMs > staleThreshold;
  const invalidSpotOrMcap =
    (params.spotPrice !== null && (!Number.isFinite(params.spotPrice) || params.spotPrice <= 0)) ||
    (params.marketCap !== null && (!Number.isFinite(params.marketCap) || params.marketCap <= 0));

  const valuationBlockReason = currencyMismatch
    ? `Statement currency (${stmtCurrency}) differs from quote currency (${quoteCurrency}); excluded to prevent unadjusted currency mixing.`
    : isQuoteStale
      ? `Market quote is stale (>${Math.round(staleThreshold / 3_600_000)}h old); trailing valuation multiples withheld.`
      : invalidSpotOrMcap
        ? "Invalid non-positive spot price or market capitalization; valuation multiples withheld."
        : undefined;

  const isQuarterlyPrimary = inc?.periodType === "quarterly";
  const periodLabel = inc?.label || bs?.label || "Latest";

  // Select 12-month flows for trailing return, turnover & valuation ratios (Rule 7, 8, 9)
  const trailingInc: IncomeStatementRecord | null = isQuarterlyPrimary
    ? params.trailingTtm?.income[0] ?? null
    : inc;
  const trailingCf: CashFlowRecord | null = isQuarterlyPrimary
    ? params.trailingTtm?.cashFlow[0] ?? null
    : cf;
  const trailingBs: BalanceSheetRecord | null = isQuarterlyPrimary
    ? params.trailingTtm?.balance[0] ?? bs
    : bs;
  const trailingBsSeries =
    isQuarterlyPrimary || inc?.periodType === "ttm"
      ? params.allQuarterlyBalance ?? params.balanceSheets
      : params.balanceSheets;
  const trailingFlowMode: "annual" | "ttm" =
    trailingInc?.periodType === "ttm" ? "ttm" : "annual";

  const missingTrailingReason = isQuarterlyPrimary && !trailingInc
    ? "Requires 12-month (Annual or 4Q TTM) flows; single-quarter flow excluded to prevent 4x distortion."
    : undefined;

  // Cross-statement compatibility checks
  const incBsCompat = isPeriodCompatibleFlowAndBs(inc, bs);
  const incCfCompat =
    inc && cf
      ? inc.currency !== cf.currency
        ? { ok: false, reason: `Currency mismatch (${inc.currency} vs ${cf.currency}).` }
        : !isConsolidationCompatible(inc, cf)
          ? { ok: false, reason: `Consolidation mismatch (${inc.consolidationType} vs ${cf.consolidationType}).` }
          : inc.periodType !== cf.periodType
            ? { ok: false, reason: `Mixed statement periods (${inc.periodType} vs ${cf.periodType}).` }
            : { ok: true }
      : { ok: true };

  const trailingBsCompat = isPeriodCompatibleFlowAndBs(trailingInc, trailingBs);
  const trailingCfCompat =
    trailingInc && trailingCf
      ? trailingInc.currency !== trailingCf.currency
        ? { ok: false, reason: `Currency mismatch (${trailingInc.currency} vs ${trailingCf.currency}).` }
        : !isConsolidationCompatible(trailingInc, trailingCf)
          ? { ok: false, reason: `Consolidation mismatch (${trailingInc.consolidationType} vs ${trailingCf.consolidationType}).` }
          : trailingInc.periodType !== trailingCf.periodType
            ? { ok: false, reason: `Mixed statement periods (${trailingInc.periodType} vs ${trailingCf.periodType}).` }
            : { ok: true }
      : { ok: true };

  const trailingBsPrev = findPriorComparisonBs(
    trailingBs,
    trailingBsSeries,
    trailingFlowMode
  );

  // Point-in-time balance sheet metrics
  const grossDebt = bs
    ? bs.totalDebt ??
      (bs.shortTermDebt !== null || bs.longTermDebt !== null
        ? (bs.shortTermDebt ?? 0) + (bs.longTermDebt ?? 0)
        : null)
    : null;
  const grossDebtBasis: "reported" | "derived" =
    bs?.totalDebt !== null && bs?.totalDebt !== undefined ? "reported" : "derived";

  const netDebtVal = bs
    ? bs.netDebt ??
      (grossDebt !== null && bs.cashAndCashEquivalents !== null
        ? grossDebt - bs.cashAndCashEquivalents
        : null)
    : null;
  const netDebtBasis: "reported" | "derived" =
    bs?.netDebt !== null && bs?.netDebt !== undefined ? "reported" : "derived";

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

  // Lease treatment transparency (Rule 6)
  const leaseNotes: string[] = [];
  if (bs && bs.leaseLiabilities !== null && bs.leaseLiabilities !== undefined && bs.leaseLiabilities > 0) {
    leaseNotes.push(
      `Standalone lease liabilities (${bs.leaseLiabilities.toLocaleString("en-US")}) tracked separately; provider Total Debt used directly without double-adding operating leases.`
    );
  }

  // Average BS balances for trailing 12M ratios
  const avgEqInfo = resolveAvgBsMetric(
    trailingBsCompat.ok ? trailingBs : null,
    trailingBsPrev,
    "shareholdersEquity",
    (b) => b.shareholdersEquity
  );
  const avgAssetsInfo = resolveAvgBsMetric(
    trailingBsCompat.ok ? trailingBs : null,
    trailingBsPrev,
    "totalAssets",
    (b) => b.totalAssets
  );
  const avgInvInfo = resolveAvgBsMetric(
    trailingBsCompat.ok ? trailingBs : null,
    trailingBsPrev,
    "inventory",
    (b) => b.inventory
  );
  const avgRecInfo = resolveAvgBsMetric(
    trailingBsCompat.ok ? trailingBs : null,
    trailingBsPrev,
    "accountsReceivable",
    (b) => b.accountsReceivable
  );
  const avgPayablesInfo = resolveAvgBsMetric(
    trailingBsCompat.ok ? trailingBs : null,
    trailingBsPrev,
    "accountsPayable",
    (b) => b.accountsPayable
  );
  const avgCapEmpInfo = resolveAvgBsMetric(
    trailingBsCompat.ok ? trailingBs : null,
    trailingBsPrev,
    "capitalEmployed",
    (b) =>
      b.totalAssets !== null && b.currentLiabilities !== null
        ? b.totalAssets - b.currentLiabilities
        : null
  );
  const avgInvestedCapInfo = resolveAvgBsMetric(
    trailingBsCompat.ok ? trailingBs : null,
    trailingBsPrev,
    "investedCapital",
    (b) => {
      const debt =
        b.totalDebt ??
        (b.shortTermDebt !== null || b.longTermDebt !== null
          ? (b.shortTermDebt ?? 0) + (b.longTermDebt ?? 0)
          : null);
      if (debt === null || b.shareholdersEquity === null || b.cashAndCashEquivalents === null) {
        return null;
      }
      return debt + b.shareholdersEquity + (b.minorityInterest ?? 0) - b.cashAndCashEquivalents;
    }
  );

  const avgNote = (info: { usedFallbackEnding: boolean; isAverage: boolean }): {
    notes?: string[];
    limits?: string[];
  } =>
    info.usedFallbackEnding
      ? {
          limits: [
            "Only single-period ending balance sheet available; ending balance used instead of 2-period average balance.",
          ],
        }
      : info.isAverage
        ? {
            notes: ["Computed using 2-period average balance sheet denominator ((Current + Prior) / 2)."],
          }
        : {};

  // ROIC NOPAT: EBIT * (1 - effectiveTaxRate), never fabricating missing tax rate
  const effTax =
    trailingInc &&
    trailingInc.incomeBeforeTax !== null &&
    trailingInc.incomeBeforeTax > 0 &&
    trailingInc.incomeTax !== null &&
    trailingInc.incomeTax >= 0
      ? Math.max(0, Math.min(0.5, trailingInc.incomeTax / trailingInc.incomeBeforeTax))
      : null;
  const trailingEbit = trailingInc ? trailingInc.ebit ?? trailingInc.operatingIncome ?? null : null;
  const nopat = trailingEbit !== null && effTax !== null ? trailingEbit * (1 - effTax) : null;

  // EPS (Rule 10): distinguish reported Diluted/Basic vs derived NI / Diluted Shares
  const epsInfo = (() => {
    if (!trailingInc) {
      return { value: null, basis: "unavailable" as const, refs: [] as RatioInputRef[], note: missingTrailingReason };
    }
    if (trailingInc.dilutedEps !== null && Number.isFinite(trailingInc.dilutedEps)) {
      return {
        value: trailingInc.dilutedEps,
        basis:
          trailingInc.periodType === "ttm"
            ? ("annualized_ttm" as const)
            : ("reported" as const),
        refs: [refOf(trailingInc, "income", "dilutedEps", trailingInc.dilutedEps)],
        note: "Reported diluted EPS.",
      };
    }
    if (trailingInc.basicEps !== null && Number.isFinite(trailingInc.basicEps)) {
      return {
        value: trailingInc.basicEps,
        basis:
          trailingInc.periodType === "ttm"
            ? ("annualized_ttm" as const)
            : ("reported" as const),
        refs: [refOf(trailingInc, "income", "basicEps", trailingInc.basicEps)],
        note: "Reported basic EPS (diluted EPS unreported).",
      };
    }
    if (
      trailingInc.netIncome !== null &&
      trailingInc.dilutedSharesOutstanding !== null &&
      trailingInc.dilutedSharesOutstanding > 0
    ) {
      return {
        value: trailingInc.netIncome / trailingInc.dilutedSharesOutstanding,
        basis: "derived" as const,
        refs: [
          refOf(trailingInc, "income", "netIncome", trailingInc.netIncome),
          refOf(trailingInc, "income", "dilutedSharesOutstanding", trailingInc.dilutedSharesOutstanding),
        ],
        note: "Calculated EPS = Net Income / Diluted Shares (reported EPS unavailable).",
      };
    }
    return {
      value: null,
      basis: "unavailable" as const,
      refs: [],
      note: "Reported EPS and diluted share count unavailable.",
    };
  })();

  // Enterprise Value (Rule 5: require valid cash, gross debt, and market cap — never treat null cash as 0)
  const ev =
    !valuationBlockReason &&
    params.marketCap !== null &&
    params.marketCap > 0 &&
    bs &&
    grossDebt !== null &&
    bs.cashAndCashEquivalents !== null
      ? params.marketCap + grossDebt - bs.cashAndCashEquivalents
      : null;

  const mktRef = (field: string, value: number | null): RatioInputRef => ({
    field,
    statement: "market",
    periodLabel: "Spot Session",
    periodDate: params.marketQuoteRetrievedAt ?? null,
    provider: params.priceSource ?? "Market Quote",
    value,
    currency: quoteCurrency ?? stmtCurrency ?? "USD",
    basis: "market",
  });

  // Trailing P/E (Rule 3 & 11)
  const peSpotOverEps =
    !valuationBlockReason &&
    params.spotPrice !== null &&
    params.spotPrice > 0 &&
    epsInfo.value !== null &&
    epsInfo.value > 0;
  const peMcapOverNi =
    !valuationBlockReason &&
    !peSpotOverEps &&
    params.marketCap !== null &&
    params.marketCap > 0 &&
    trailingInc?.netIncome !== null &&
    trailingInc?.netIncome !== undefined &&
    trailingInc.netIncome > 0;

  const peValue = peSpotOverEps
    ? params.spotPrice! / epsInfo.value!
    : peMcapOverNi
      ? params.marketCap! / trailingInc!.netIncome!
      : null;

  const peInputs: RatioInputRef[] = peMcapOverNi
    ? [
        mktRef("marketCap", params.marketCap),
        ...(trailingInc ? [refOf(trailingInc, "income", "netIncome", trailingInc.netIncome)] : []),
      ]
    : [mktRef("spotPrice", params.spotPrice), ...epsInfo.refs];

  const peNotes: string[] = peMcapOverNi
    ? ["Computed via Market Cap / Net Income (diluted/basic EPS unavailable)."]
    : epsInfo.basis === "derived"
      ? ["Computed using calculated EPS (Net Income / Diluted Shares) because reported EPS was unavailable."]
      : [];

  const peLimitReason =
    valuationBlockReason ||
    missingTrailingReason ||
    (epsInfo.value !== null && epsInfo.value <= 0
      ? "Negative or zero earnings; P/E multiple not meaningful."
      : trailingInc && trailingInc.netIncome !== null && trailingInc.netIncome <= 0
        ? "Negative or zero net income; P/E multiple not meaningful."
        : undefined);

  // Cash flow derived vs reported FCF (preserve signed Capex so negative disposal reversals remain additive)
  const periodFcfVal = cf
    ? cf.freeCashFlow ??
      (cf.operatingCashFlow !== null && cf.capitalExpenditure !== null
        ? cf.operatingCashFlow - cf.capitalExpenditure
        : null)
    : null;
  const periodFcfBasis: "reported" | "derived" =
    cf?.freeCashFlow !== null && cf?.freeCashFlow !== undefined ? "reported" : "derived";

  const trailingFcfVal = trailingCf
    ? trailingCf.freeCashFlow ??
      (trailingCf.operatingCashFlow !== null && trailingCf.capitalExpenditure !== null
        ? trailingCf.operatingCashFlow - trailingCf.capitalExpenditure
        : null)
    : null;
  const trailingFcfBasis: "reported" | "derived" =
    trailingCf?.freeCashFlow !== null && trailingCf?.freeCashFlow !== undefined
      ? "reported"
      : "derived";

  const bankExclusion =
    "Excluded for banks/financial institutions: industrial working capital, EBITDA, and inventory metrics do not reflect bank balance sheets.";

  const metric = (cfg: {
    id: string;
    label: string;
    category: FinancialRatioMetric["category"];
    format: FinancialRatioMetric["format"];
    value: number | null;
    formula: string;
    reportingPeriod?: string;
    excludeForBank?: boolean;
    customReason?: string;
    basis?: FinancialRatioMetric["basis"];
    periodBasis?: FinancialRatioMetric["periodBasis"];
    inputs?: RatioInputRef[];
    notes?: string[];
    limits?: string[];
  }): FinancialRatioMetric => {
    const inputs = (cfg.inputs ?? []).filter((x) => x !== undefined);
    const providers = Array.from(new Set(inputs.map((i) => i.provider).filter(Boolean)));
    if (cfg.excludeForBank && isBank) {
      return {
        id: cfg.id,
        label: cfg.label,
        category: cfg.category,
        format: cfg.format,
        value: null,
        formula: cfg.formula,
        reportingPeriod: cfg.reportingPeriod ?? periodLabel,
        applicable: false,
        notApplicableReason: cfg.customReason || bankExclusion,
        basis: "unavailable",
        periodBasis: cfg.periodBasis ?? (inc?.periodType || "annual"),
        currency: stmtCurrency,
        inputs,
        sourceProviders: providers,
        computedAt,
      };
    }
    return {
      id: cfg.id,
      label: cfg.label,
      category: cfg.category,
      format: cfg.format,
      value: cfg.value !== null && Number.isFinite(cfg.value) ? cfg.value : null,
      formula: cfg.formula,
      reportingPeriod: cfg.reportingPeriod ?? periodLabel,
      applicable: true,
      notApplicableReason: cfg.customReason,
      basis: cfg.value === null ? "unavailable" : cfg.basis ?? "derived",
      periodBasis: cfg.periodBasis ?? (inc?.periodType || "annual"),
      currency: stmtCurrency,
      inputs,
      sourceProviders: providers,
      computedAt,
      ...(cfg.notes && cfg.notes.length > 0 ? { methodologyNotes: cfg.notes } : {}),
      ...(cfg.limits && cfg.limits.length > 0 ? { limitations: cfg.limits } : {}),
    };
  };

  const trailingPeriodLabel = trailingInc?.label ?? periodLabel;
  const trailingPeriodBasis: FinancialRatioMetric["periodBasis"] =
    trailingInc?.periodType === "ttm"
      ? "ttm"
      : trailingInc?.periodType === "annual"
        ? "annual"
        : "mixed";
  const bsPeriodBasis: FinancialRatioMetric["periodBasis"] =
    bs?.periodType === "annual" ? "annual" : "point_in_time";

  const ebitVal = inc ? inc.ebit ?? inc.operatingIncome ?? null : null;

  return [
    // ================= PROFITABILITY (8 metrics) =================
    metric({
      id: "gross_margin",
      label: "Gross Margin",
      category: "Profitability",
      format: "pct",
      value: inc ? safeDivPositiveDen(inc.grossProfit, inc.revenue) : null,
      formula: "Gross Profit / Revenue",
      excludeForBank: true,
      inputs: inc
        ? [refOf(inc, "income", "grossProfit", inc.grossProfit), refOf(inc, "income", "revenue", inc.revenue)]
        : [],
    }),
    metric({
      id: "operating_margin",
      label: "Operating Margin",
      category: "Profitability",
      format: "pct",
      value: inc ? safeDivPositiveDen(ebitVal, inc.revenue) : null,
      formula: "Operating Income (EBIT) / Revenue",
      inputs: inc
        ? [refOf(inc, "income", "ebit", ebitVal), refOf(inc, "income", "revenue", inc.revenue)]
        : [],
    }),
    metric({
      id: "ebitda_margin",
      label: "EBITDA Margin",
      category: "Profitability",
      format: "pct",
      value: inc ? safeDivPositiveDen(inc.ebitda, inc.revenue) : null,
      formula: "EBITDA / Revenue",
      excludeForBank: true,
      inputs: inc
        ? [refOf(inc, "income", "ebitda", inc.ebitda), refOf(inc, "income", "revenue", inc.revenue)]
        : [],
    }),
    metric({
      id: "net_margin",
      label: "Net Profit Margin",
      category: "Profitability",
      format: "pct",
      value: inc ? safeDivPositiveDen(inc.netIncome, inc.revenue) : null,
      formula: "Net Income / Revenue",
      inputs: inc
        ? [refOf(inc, "income", "netIncome", inc.netIncome), refOf(inc, "income", "revenue", inc.revenue)]
        : [],
    }),
    metric({
      id: "roa",
      label: "Return on Assets (ROA)",
      category: "Profitability",
      format: "pct",
      value:
        trailingInc && trailingBsCompat.ok
          ? safeDivPositiveDen(trailingInc.netIncome, avgAssetsInfo.value)
          : null,
      formula: avgAssetsInfo.usedFallbackEnding
        ? "Net Income / Ending Total Assets (prior period unavailable)"
        : "Net Income / Average Total Assets",
      reportingPeriod: trailingPeriodLabel,
      periodBasis: trailingPeriodBasis,
      customReason: missingTrailingReason || (!trailingBsCompat.ok ? trailingBsCompat.reason : undefined),
      inputs: [
        ...(trailingInc ? [refOf(trailingInc, "income", "netIncome", trailingInc.netIncome)] : []),
        ...avgAssetsInfo.inputs,
      ],
      notes: avgNote(avgAssetsInfo).notes,
      limits: avgNote(avgAssetsInfo).limits,
    }),
    metric({
      id: "roe",
      label: "Return on Equity (ROE)",
      category: "Profitability",
      format: "pct",
      value:
        trailingInc && trailingBsCompat.ok
          ? safeDivPositiveDen(trailingInc.netIncome, avgEqInfo.value)
          : null,
      formula: avgEqInfo.usedFallbackEnding
        ? "Net Income / Ending Shareholders Equity (prior period unavailable)"
        : "Net Income / Average Shareholders Equity",
      reportingPeriod: trailingPeriodLabel,
      periodBasis: trailingPeriodBasis,
      customReason:
        missingTrailingReason ||
        (!trailingBsCompat.ok
          ? trailingBsCompat.reason
          : avgEqInfo.value !== null && avgEqInfo.value <= 0
            ? "Shareholders' equity is zero or negative; ROE is undefined."
            : undefined),
      inputs: [
        ...(trailingInc ? [refOf(trailingInc, "income", "netIncome", trailingInc.netIncome)] : []),
        ...avgEqInfo.inputs,
      ],
      notes: avgNote(avgEqInfo).notes,
      limits: avgNote(avgEqInfo).limits,
    }),
    metric({
      id: "roce",
      label: "Return on Capital Employed (ROCE)",
      category: "Profitability",
      format: "pct",
      value:
        trailingInc && trailingBsCompat.ok
          ? safeDivPositiveDen(trailingEbit, avgCapEmpInfo.value)
          : null,
      formula: avgCapEmpInfo.usedFallbackEnding
        ? "EBIT / Ending (Total Assets − Current Liabilities)"
        : "EBIT / Average (Total Assets − Current Liabilities)",
      reportingPeriod: trailingPeriodLabel,
      periodBasis: trailingPeriodBasis,
      excludeForBank: true,
      customReason: missingTrailingReason || (!trailingBsCompat.ok ? trailingBsCompat.reason : undefined),
      inputs: [
        ...(trailingInc ? [refOf(trailingInc, "income", "ebit", trailingEbit)] : []),
        ...avgCapEmpInfo.inputs,
      ],
      notes: avgNote(avgCapEmpInfo).notes,
      limits: avgNote(avgCapEmpInfo).limits,
    }),
    metric({
      id: "roic",
      label: "Return on Invested Capital (ROIC)",
      category: "Profitability",
      format: "pct",
      value:
        trailingInc && trailingBsCompat.ok && nopat !== null
          ? safeDivPositiveDen(nopat, avgInvestedCapInfo.value)
          : null,
      formula: avgInvestedCapInfo.usedFallbackEnding
        ? "EBIT × (1 − Effective Tax Rate) / Ending (Debt + Equity + NCI − Cash)"
        : "EBIT × (1 − Effective Tax Rate) / Average (Debt + Equity + NCI − Cash)",
      reportingPeriod: trailingPeriodLabel,
      periodBasis: trailingPeriodBasis,
      excludeForBank: true,
      customReason:
        missingTrailingReason ||
        (!trailingBsCompat.ok
          ? trailingBsCompat.reason
          : effTax === null
            ? "Effective tax rate unavailable or negative EBT; NOPAT not fabricated."
            : undefined),
      inputs: [
        ...(trailingInc
          ? [
              refOf(trailingInc, "income", "ebit", trailingEbit),
              refOf(trailingInc, "income", "incomeTax", trailingInc.incomeTax),
              refOf(trailingInc, "income", "incomeBeforeTax", trailingInc.incomeBeforeTax),
            ]
          : []),
        ...avgInvestedCapInfo.inputs,
      ],
      notes: [
        ...(avgNote(avgInvestedCapInfo).notes ?? []),
        ...(effTax !== null
          ? [`Effective tax rate ${(effTax * 100).toFixed(1)}% bounded to [0%, 50%] for NOPAT stability.`]
          : []),
      ],
      limits: avgNote(avgInvestedCapInfo).limits,
    }),

    // ================= LIQUIDITY (3 metrics) =================
    metric({
      id: "current_ratio",
      label: "Current Ratio",
      category: "Liquidity",
      format: "multiple",
      value: bs ? safeDivPositiveDen(bs.currentAssets, bs.currentLiabilities) : null,
      formula: "Current Assets / Current Liabilities",
      reportingPeriod: bs?.label ?? periodLabel,
      periodBasis: bsPeriodBasis,
      excludeForBank: true,
      inputs: bs
        ? [refOf(bs, "balance_sheet", "currentAssets", bs.currentAssets), refOf(bs, "balance_sheet", "currentLiabilities", bs.currentLiabilities)]
        : [],
    }),
    metric({
      id: "quick_ratio",
      label: "Quick Ratio",
      category: "Liquidity",
      format: "multiple",
      value: bs ? safeDivPositiveDen(quickNumerator, bs.currentLiabilities) : null,
      formula: "(Cash + ST Investments + Receivables) / Current Liabilities",
      reportingPeriod: bs?.label ?? periodLabel,
      periodBasis: bsPeriodBasis,
      excludeForBank: true,
      inputs: bs
        ? [
            refOf(bs, "balance_sheet", "cashAndCashEquivalents", bs.cashAndCashEquivalents),
            refOf(bs, "balance_sheet", "accountsReceivable", bs.accountsReceivable),
            refOf(bs, "balance_sheet", "currentLiabilities", bs.currentLiabilities),
          ]
        : [],
    }),
    metric({
      id: "cash_ratio",
      label: "Cash Ratio",
      category: "Liquidity",
      format: "multiple",
      value: bs ? safeDivPositiveDen(cashPlusStInv, bs.currentLiabilities) : null,
      formula: "(Cash + Short-Term Investments) / Current Liabilities",
      reportingPeriod: bs?.label ?? periodLabel,
      periodBasis: bsPeriodBasis,
      excludeForBank: true,
      inputs: bs
        ? [
            refOf(bs, "balance_sheet", "cashAndCashEquivalents", bs.cashAndCashEquivalents),
            refOf(bs, "balance_sheet", "currentLiabilities", bs.currentLiabilities),
          ]
        : [],
    }),

    // ================= LEVERAGE & SOLVENCY (5 metrics) =================
    metric({
      id: "debt_to_equity",
      label: "Debt-to-Equity",
      category: "Leverage",
      format: "multiple",
      value: bs ? safeDivPositiveDen(grossDebt, bs.shareholdersEquity) : null,
      formula: "Total Debt / Shareholders Equity",
      reportingPeriod: bs?.label ?? periodLabel,
      periodBasis: bsPeriodBasis,
      customReason:
        bs && bs.shareholdersEquity !== null && bs.shareholdersEquity <= 0
          ? "Shareholders' equity is zero or negative; Debt-to-Equity undefined."
          : undefined,
      inputs: bs
        ? [
            refOf(bs, "balance_sheet", "totalDebt", grossDebt, grossDebtBasis),
            refOf(bs, "balance_sheet", "shareholdersEquity", bs.shareholdersEquity),
          ]
        : [],
      notes: leaseNotes,
    }),
    metric({
      id: "debt_to_assets",
      label: "Debt-to-Assets",
      category: "Leverage",
      format: "multiple",
      value: bs ? safeDivPositiveDen(grossDebt, bs.totalAssets) : null,
      formula: "Total Debt / Total Assets",
      reportingPeriod: bs?.label ?? periodLabel,
      periodBasis: bsPeriodBasis,
      inputs: bs
        ? [
            refOf(bs, "balance_sheet", "totalDebt", grossDebt, grossDebtBasis),
            refOf(bs, "balance_sheet", "totalAssets", bs.totalAssets),
          ]
        : [],
      notes: leaseNotes,
    }),
    metric({
      id: "net_debt",
      label: "Net Debt",
      category: "Leverage",
      format: "amount",
      value: netDebtVal,
      formula: "Total Debt − Cash & Cash Equivalents",
      reportingPeriod: bs?.label ?? periodLabel,
      periodBasis: bsPeriodBasis,
      basis: netDebtVal === null ? "unavailable" : netDebtBasis,
      inputs: bs
        ? [
            refOf(bs, "balance_sheet", "totalDebt", grossDebt, grossDebtBasis),
            refOf(bs, "balance_sheet", "cashAndCashEquivalents", bs.cashAndCashEquivalents),
          ]
        : [],
      notes: [
        ...leaseNotes,
        ...(bs?.shortTermInvestments
          ? ["Excludes marketable short-term investments conservatively unless included in provider Net Debt."]
          : []),
      ],
    }),
    metric({
      id: "net_debt_ebitda",
      label: "Net Debt / EBITDA",
      category: "Leverage",
      format: "multiple",
      value:
        trailingInc && bs && trailingBsCompat.ok
          ? safeDivPositiveDen(netDebtVal, trailingInc.ebitda)
          : null,
      formula: "Net Debt / EBITDA",
      reportingPeriod: trailingPeriodLabel,
      periodBasis: trailingPeriodBasis,
      excludeForBank: true,
      customReason:
        missingTrailingReason ||
        (!trailingBsCompat.ok
          ? trailingBsCompat.reason
          : trailingInc && trailingInc.ebitda !== null && trailingInc.ebitda <= 0
            ? "EBITDA is zero or negative; Net Debt/EBITDA multiple not meaningful."
            : undefined),
      inputs: [
        ...(bs ? [refOf(bs, "balance_sheet", "netDebt", netDebtVal, netDebtBasis)] : []),
        ...(trailingInc ? [refOf(trailingInc, "income", "ebitda", trailingInc.ebitda)] : []),
      ],
    }),
    metric({
      id: "interest_coverage",
      label: "Interest Coverage",
      category: "Leverage",
      format: "multiple",
      value: inc ? safeDivPositiveDen(ebitVal, inc.interestExpense) : null,
      formula: "EBIT / Interest Expense",
      excludeForBank: true,
      customReason:
        inc && inc.interestExpense !== null && inc.interestExpense <= 0
          ? "Interest expense is zero or negative; interest coverage ratio undefined."
          : undefined,
      inputs: inc
        ? [refOf(inc, "income", "ebit", ebitVal), refOf(inc, "income", "interestExpense", inc.interestExpense)]
        : [],
    }),

    // ================= VALUATION (8 metrics) =================
    metric({
      id: "eps",
      label: "EPS (Trailing)",
      category: "Valuation",
      format: "amount",
      value: epsInfo.value,
      formula:
        epsInfo.basis === "derived"
          ? "Net Income / Diluted Shares Outstanding"
          : "Diluted EPS (or Basic EPS)",
      reportingPeriod: trailingPeriodLabel,
      periodBasis: trailingPeriodBasis,
      basis: epsInfo.basis,
      customReason: epsInfo.value === null ? epsInfo.note : undefined,
      inputs: epsInfo.refs,
      notes: epsInfo.value !== null ? [epsInfo.note ?? "Reported EPS."] : undefined,
    }),
    metric({
      id: "pe",
      label: "P/E Ratio",
      category: "Valuation",
      format: "multiple",
      value: peValue,
      formula: "Share Price / Diluted EPS (or Market Cap / Net Income)",
      reportingPeriod: trailingPeriodLabel,
      periodBasis: trailingPeriodBasis,
      customReason: peLimitReason,
      inputs: peInputs,
      notes: peNotes,
    }),
    metric({
      id: "forward_pe",
      label: "Forward P/E",
      category: "Valuation",
      format: "multiple",
      value: valuationBlockReason ? null : params.forwardPe ?? null,
      formula: "Share Price / Consensus Forward EPS",
      reportingPeriod: trailingPeriodLabel,
      periodBasis: trailingPeriodBasis,
      customReason:
        valuationBlockReason ||
        (params.forwardPe === null || params.forwardPe === undefined
          ? "Returned null: no verified forward consensus EPS estimate from active statement provider."
          : undefined),
      inputs: [mktRef("spotPrice", params.spotPrice)],
    }),
    metric({
      id: "pb",
      label: "Price-to-Book (P/B)",
      category: "Valuation",
      format: "multiple",
      value:
        valuationBlockReason || !incBsCompat.ok
          ? null
          : safeDivPositiveDen(params.marketCap, bs?.shareholdersEquity ?? null),
      formula: "Market Cap / Shareholders Equity",
      reportingPeriod: bs?.label ?? periodLabel,
      periodBasis: bsPeriodBasis,
      customReason:
        valuationBlockReason ||
        (!incBsCompat.ok
          ? incBsCompat.reason
          : bs && bs.shareholdersEquity !== null && bs.shareholdersEquity <= 0
            ? "Shareholders' equity is zero or negative; P/B multiple undefined."
            : undefined),
      inputs: [
        mktRef("marketCap", params.marketCap),
        ...(bs ? [refOf(bs, "balance_sheet", "shareholdersEquity", bs.shareholdersEquity)] : []),
      ],
    }),
    metric({
      id: "ev_ebitda",
      label: "EV / EBITDA",
      category: "Valuation",
      format: "multiple",
      value:
        valuationBlockReason || !trailingBsCompat.ok
          ? null
          : safeDivPositiveDen(ev, trailingInc?.ebitda ?? null),
      formula: "(Market Cap + Total Debt − Cash) / EBITDA",
      reportingPeriod: trailingPeriodLabel,
      periodBasis: trailingPeriodBasis,
      excludeForBank: true,
      customReason:
        valuationBlockReason ||
        missingTrailingReason ||
        (!trailingBsCompat.ok
          ? trailingBsCompat.reason
          : bs && bs.cashAndCashEquivalents === null
            ? "Cash & Equivalents unavailable; Enterprise Value not fabricated."
            : trailingInc && trailingInc.ebitda !== null && trailingInc.ebitda <= 0
              ? "EBITDA is zero or negative; EV/EBITDA not meaningful."
              : undefined),
      inputs: [
        mktRef("marketCap", params.marketCap),
        ...(bs
          ? [
              refOf(bs, "balance_sheet", "totalDebt", grossDebt, grossDebtBasis),
              refOf(bs, "balance_sheet", "cashAndCashEquivalents", bs.cashAndCashEquivalents),
            ]
          : []),
        ...(trailingInc ? [refOf(trailingInc, "income", "ebitda", trailingInc.ebitda)] : []),
      ],
    }),
    metric({
      id: "price_to_sales",
      label: "Price-to-Sales (P/S)",
      category: "Valuation",
      format: "multiple",
      value:
        valuationBlockReason
          ? null
          : safeDivPositiveDen(params.marketCap, trailingInc?.revenue ?? null),
      formula: "Market Cap / Revenue",
      reportingPeriod: trailingPeriodLabel,
      periodBasis: trailingPeriodBasis,
      customReason: valuationBlockReason || missingTrailingReason,
      inputs: [
        mktRef("marketCap", params.marketCap),
        ...(trailingInc ? [refOf(trailingInc, "income", "revenue", trailingInc.revenue)] : []),
      ],
    }),
    metric({
      id: "price_to_fcf",
      label: "Price-to-Free-Cash-Flow",
      category: "Valuation",
      format: "multiple",
      value:
        valuationBlockReason || !trailingCfCompat.ok
          ? null
          : safeDivPositiveDen(params.marketCap, trailingFcfVal),
      formula: "Market Cap / Free Cash Flow",
      reportingPeriod: trailingPeriodLabel,
      periodBasis: trailingPeriodBasis,
      excludeForBank: true,
      customReason:
        valuationBlockReason ||
        missingTrailingReason ||
        (!trailingCfCompat.ok
          ? trailingCfCompat.reason
          : trailingFcfVal !== null && trailingFcfVal <= 0
            ? "Free cash flow is zero or negative; P/FCF multiple not meaningful."
            : undefined),
      inputs: [
        mktRef("marketCap", params.marketCap),
        ...(trailingCf ? [refOf(trailingCf, "cash_flow", "freeCashFlow", trailingFcfVal, trailingFcfBasis)] : []),
      ],
    }),
    metric({
      id: "div_yield",
      label: "Dividend Yield",
      category: "Valuation",
      format: "pct",
      value:
        valuationBlockReason || !trailingCfCompat.ok
          ? null
          : safeDivPositiveDen(
              trailingCf?.dividendsPaid !== null && trailingCf?.dividendsPaid !== undefined
                ? Math.abs(trailingCf.dividendsPaid)
                : null,
              params.marketCap
            ),
      formula: "Dividends Paid / Market Cap",
      reportingPeriod: trailingPeriodLabel,
      periodBasis: trailingPeriodBasis,
      customReason: valuationBlockReason || missingTrailingReason || (!trailingCfCompat.ok ? trailingCfCompat.reason : undefined),
      inputs: [
        ...(trailingCf ? [refOf(trailingCf, "cash_flow", "dividendsPaid", trailingCf.dividendsPaid)] : []),
        mktRef("marketCap", params.marketCap),
      ],
    }),

    // ================= EFFICIENCY (4 metrics) =================
    metric({
      id: "asset_turnover",
      label: "Asset Turnover",
      category: "Efficiency",
      format: "multiple",
      value:
        trailingInc && trailingBsCompat.ok
          ? safeDivPositiveDen(trailingInc.revenue, avgAssetsInfo.value)
          : null,
      formula: avgAssetsInfo.usedFallbackEnding
        ? "Revenue / Ending Total Assets (prior period unavailable)"
        : "Revenue / Average Total Assets",
      reportingPeriod: trailingPeriodLabel,
      periodBasis: trailingPeriodBasis,
      customReason: missingTrailingReason || (!trailingBsCompat.ok ? trailingBsCompat.reason : undefined),
      inputs: [
        ...(trailingInc ? [refOf(trailingInc, "income", "revenue", trailingInc.revenue)] : []),
        ...avgAssetsInfo.inputs,
      ],
      notes: avgNote(avgAssetsInfo).notes,
      limits: avgNote(avgAssetsInfo).limits,
    }),
    metric({
      id: "inventory_turnover",
      label: "Inventory Turnover",
      category: "Efficiency",
      format: "multiple",
      value:
        trailingInc && trailingBsCompat.ok
          ? safeDivPositiveDen(trailingInc.costOfRevenue, avgInvInfo.value)
          : null,
      formula: avgInvInfo.usedFallbackEnding
        ? "Cost of Revenue / Ending Inventory (prior period unavailable)"
        : "Cost of Revenue / Average Inventory",
      reportingPeriod: trailingPeriodLabel,
      periodBasis: trailingPeriodBasis,
      excludeForBank: true,
      customReason: missingTrailingReason || (!trailingBsCompat.ok ? trailingBsCompat.reason : undefined),
      inputs: [
        ...(trailingInc ? [refOf(trailingInc, "income", "costOfRevenue", trailingInc.costOfRevenue)] : []),
        ...avgInvInfo.inputs,
      ],
      notes: avgNote(avgInvInfo).notes,
      limits: avgNote(avgInvInfo).limits,
    }),
    metric({
      id: "receivables_turnover",
      label: "Receivables Turnover",
      category: "Efficiency",
      format: "multiple",
      value:
        trailingInc && trailingBsCompat.ok
          ? safeDivPositiveDen(trailingInc.revenue, avgRecInfo.value)
          : null,
      formula: avgRecInfo.usedFallbackEnding
        ? "Revenue / Ending Accounts Receivable (prior period unavailable)"
        : "Revenue / Average Accounts Receivable",
      reportingPeriod: trailingPeriodLabel,
      periodBasis: trailingPeriodBasis,
      excludeForBank: true,
      customReason: missingTrailingReason || (!trailingBsCompat.ok ? trailingBsCompat.reason : undefined),
      inputs: [
        ...(trailingInc ? [refOf(trailingInc, "income", "revenue", trailingInc.revenue)] : []),
        ...avgRecInfo.inputs,
      ],
      notes: avgNote(avgRecInfo).notes,
      limits: avgNote(avgRecInfo).limits,
    }),
    metric({
      id: "payables_turnover",
      label: "Payables Turnover",
      category: "Efficiency",
      format: "multiple",
      value:
        trailingInc && trailingBsCompat.ok
          ? safeDivPositiveDen(trailingInc.costOfRevenue, avgPayablesInfo.value)
          : null,
      formula: avgPayablesInfo.usedFallbackEnding
        ? "Cost of Revenue / Ending Accounts Payable (prior period unavailable)"
        : "Cost of Revenue / Average Accounts Payable",
      reportingPeriod: trailingPeriodLabel,
      periodBasis: trailingPeriodBasis,
      excludeForBank: true,
      customReason: missingTrailingReason || (!trailingBsCompat.ok ? trailingBsCompat.reason : undefined),
      inputs: [
        ...(trailingInc ? [refOf(trailingInc, "income", "costOfRevenue", trailingInc.costOfRevenue)] : []),
        ...avgPayablesInfo.inputs,
      ],
      notes: avgNote(avgPayablesInfo).notes,
      limits: avgNote(avgPayablesInfo).limits,
    }),

    // ================= CASH FLOW QUALITY (4 metrics) =================
    metric({
      id: "ocf_margin",
      label: "Operating CF Margin",
      category: "Cash Flow",
      format: "pct",
      value:
        inc && cf && incCfCompat.ok
          ? safeDivPositiveDen(cf.operatingCashFlow, inc.revenue)
          : null,
      formula: "Operating Cash Flow / Revenue",
      customReason: !incCfCompat.ok ? incCfCompat.reason : undefined,
      inputs: [
        ...(cf ? [refOf(cf, "cash_flow", "operatingCashFlow", cf.operatingCashFlow)] : []),
        ...(inc ? [refOf(inc, "income", "revenue", inc.revenue)] : []),
      ],
    }),
    metric({
      id: "fcf",
      label: "Free Cash Flow",
      category: "Cash Flow",
      format: "amount",
      value: periodFcfVal,
      formula: "Operating Cash Flow − Capital Expenditure",
      reportingPeriod: cf?.label ?? periodLabel,
      excludeForBank: true,
      basis:
        periodFcfVal === null
          ? "unavailable"
          : cf?.freeCashFlow !== null && cf?.freeCashFlow !== undefined
            ? "reported"
            : "derived",
      inputs: cf
        ? [
            refOf(cf, "cash_flow", "operatingCashFlow", cf.operatingCashFlow),
            refOf(cf, "cash_flow", "capitalExpenditure", cf.capitalExpenditure),
          ]
        : [],
    }),
    metric({
      id: "fcf_margin",
      label: "Free Cash Flow Margin",
      category: "Cash Flow",
      format: "pct",
      value: inc && cf && incCfCompat.ok ? safeDivPositiveDen(periodFcfVal, inc.revenue) : null,
      formula: "Free Cash Flow / Revenue",
      excludeForBank: true,
      customReason: !incCfCompat.ok ? incCfCompat.reason : undefined,
      inputs: [
        ...(cf ? [refOf(cf, "cash_flow", "freeCashFlow", periodFcfVal, periodFcfBasis)] : []),
        ...(inc ? [refOf(inc, "income", "revenue", inc.revenue)] : []),
      ],
    }),
    metric({
      id: "cash_conversion",
      label: "Cash Conversion (OCF / NI)",
      category: "Cash Flow",
      format: "multiple",
      value:
        inc && cf && incCfCompat.ok
          ? safeDivPositiveDen(cf.operatingCashFlow, inc.netIncome)
          : null,
      formula: "Operating Cash Flow / Net Income",
      customReason:
        !incCfCompat.ok
          ? incCfCompat.reason
          : inc && inc.netIncome !== null && inc.netIncome <= 0
            ? "Net income is zero or negative; cash conversion multiple is not meaningful."
            : undefined,
      inputs: [
        ...(cf ? [refOf(cf, "cash_flow", "operatingCashFlow", cf.operatingCashFlow)] : []),
        ...(inc ? [refOf(inc, "income", "netIncome", inc.netIncome)] : []),
      ],
    }),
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
