import { buildCanonicalId } from "@/lib/financialIntelligence/identity";
import { evaluateDataQuality } from "@/lib/financialIntelligence/quality";
import {
  UNAVAILABLE_METRIC_LABEL,
  type CompanyFinancialIntelligence,
  type ConsolidationType,
  type FinancialRatioMetric,
  type StatementPeriodMeta,
} from "@/lib/financialIntelligence/types";
import { RESEARCH_ENGINE_VERSION } from "./config";
import {
  classifySectorArchetype,
  computeCanonicalHash,
  type ResearchContext,
  type ResearchContextRatioSnapshot,
  type ResearchContextStatementSnapshot,
  type ResearchEvidenceRegistry,
  type ResearchHorizon,
} from "./types";

const MAX_STATEMENT_PERIODS_IN_CONTEXT = 6;

/**
 * Neutralizes prompt-injection patterns from untrusted external filing/profile descriptions
 * while keeping genuine financial prose readable.
 */
export function sanitizePromptText(
  raw: string | null | undefined,
  maxLength = 750
): string {
  if (!raw) return "";
  return raw
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, " ")
    .replace(/```/g, "'")
    .replace(
      /\b(ignore\s+(all\s+)?(previous|above)\s+instructions|system\s*prompt|override\s+rules|you\s+must\s+now)\b/gi,
      "[filtered]"
    )
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLength);
}

function formatRatioDisplay(r: FinancialRatioMetric): string {
  if (!r.applicable || r.value === null || !Number.isFinite(r.value)) {
    return r.notApplicableReason
      ? `${UNAVAILABLE_METRIC_LABEL} (${r.notApplicableReason})`
      : UNAVAILABLE_METRIC_LABEL;
  }
  if (r.format === "pct") return `${(r.value * 100).toFixed(2)}%`;
  if (r.format === "multiple") return `${r.value.toFixed(2)}x`;
  if (r.format === "days") return `${r.value.toFixed(1)}d`;
  return r.value.toFixed(2);
}

function computeCagrPct(values: Array<number | null | undefined>): number | null {
  const valid = values.filter(
    (v): v is number => v !== null && v !== undefined && Number.isFinite(v) && v > 0
  );
  if (valid.length < 2) return null;
  const oldest = valid[0]!;
  const newest = valid[valid.length - 1]!;
  const n = valid.length - 1;
  if (oldest <= 0 || newest <= 0 || n <= 0) return null;
  return Math.round(((Math.pow(newest / oldest, 1 / n) - 1) * 100) * 100) / 100;
}

function makeEvidenceKey(
  prefix: "INC" | "BS" | "CF",
  row: StatementPeriodMeta
): string {
  const token = (row.periodKey || row.label)
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32);
  return `EV-${prefix}-${token}`;
}

export function buildResearchContext(
  intel: CompanyFinancialIntelligence,
  evidenceRegistry: ResearchEvidenceRegistry,
  options?: { horizon?: ResearchHorizon }
): ResearchContext {
  const horizon: ResearchHorizon = options?.horizon ?? "3y";
  const { overview } = intel;
  const canonicalSymbol =
    overview.canonicalId ||
    buildCanonicalId({
      exchange: overview.exchange,
      symbol: overview.symbol,
      displayTicker: overview.displayTicker,
      bseCode: overview.bseCode,
    });

  const archetype = classifySectorArchetype({
    sector: overview.sector,
    industry: overview.industry,
    symbol: overview.displayTicker,
    industryClass: overview.industryClass,
  });

  const fallbackFreshness = overview.freshness ?? {
    marketQuoteRetrievedAt: null,
    marketQuoteSource: overview.priceSource ?? null,
    fundamentalRetrievedAt: overview.retrievedAt,
    fundamentalSource: overview.statementProvider,
    latestReportDate: overview.latestReportDate,
    latestFilingDate:
      intel.incomeStatements[0]?.filingDate ??
      intel.balanceSheets[0]?.filingDate ??
      null,
  };

  const dataQuality =
    intel.dataQuality ??
    evaluateDataQuality({
      incomeStatements: intel.incomeStatements,
      balanceSheets: intel.balanceSheets,
      cashFlows: intel.cashFlows,
      industryClass: overview.industryClass,
      statementProvider: overview.statementProvider,
      freshness: fallbackFreshness,
      validation: intel.validation,
      discrepancies: intel.discrepancies ?? [],
      spotPrice: overview.spotPrice,
    });

  // Compatibility isolation guard: check currency, accounting standard, consolidation scope
  const targetCurrency = overview.currency;
  const targetStandard = overview.accountingStandard ?? "UNKNOWN";
  const primaryConsolidation: ConsolidationType =
    intel.incomeStatements[0]?.consolidationType ??
    intel.balanceSheets[0]?.consolidationType ??
    "unknown";

  const excludedPeriods: Array<{ periodLabel: string; reason: string }> = [];
  const compatibilityNotes: string[] = [];

  const filterCompatible = <T extends StatementPeriodMeta>(
    rows: T[],
    kind: string
  ): T[] => {
    const out: T[] = [];
    for (const row of rows.slice(0, MAX_STATEMENT_PERIODS_IN_CONTEXT)) {
      if (row.currency && targetCurrency && row.currency !== targetCurrency) {
        excludedPeriods.push({
          periodLabel: `${kind} ${row.label}`,
          reason: `Currency mismatch (${row.currency} vs. ${targetCurrency})`,
        });
        continue;
      }
      if (
        targetStandard !== "UNKNOWN" &&
        row.accountingStandard &&
        row.accountingStandard !== "UNKNOWN" &&
        row.accountingStandard !== targetStandard
      ) {
        excludedPeriods.push({
          periodLabel: `${kind} ${row.label}`,
          reason: `Accounting standard mismatch (${row.accountingStandard} vs. ${targetStandard})`,
        });
        continue;
      }
      if (
        primaryConsolidation !== "unknown" &&
        row.consolidationType &&
        row.consolidationType !== "unknown" &&
        row.consolidationType !== primaryConsolidation
      ) {
        excludedPeriods.push({
          periodLabel: `${kind} ${row.label}`,
          reason: `Consolidation mismatch (${row.consolidationType} vs. ${primaryConsolidation})`,
        });
        continue;
      }
      out.push(row);
    }
    return out;
  };

  const compatInc = filterCompatible(intel.incomeStatements, "Income");
  const compatBs = filterCompatible(intel.balanceSheets, "Balance Sheet");
  const compatCf = filterCompatible(intel.cashFlows, "Cash Flow");

  if (excludedPeriods.length > 0) {
    compatibilityNotes.push(
      `${excludedPeriods.length} period record(s) excluded from research synthesis to prevent mixing incompatible currencies, standards, or consolidation scopes.`
    );
  }

  const income: ResearchContextStatementSnapshot[] = compatInc.map((r) => ({
    periodKey: r.periodKey,
    label: r.label,
    periodType: r.periodType,
    reportDate: r.reportDate,
    filingDate: r.filingDate,
    fiscalYear: r.fiscalYear,
    currency: r.currency,
    reportedUnit: r.reportedUnit,
    consolidationType: r.consolidationType ?? "unknown",
    accountingStandard: r.accountingStandard ?? "UNKNOWN",
    provider: r.sourceProvider,
    classification: r.classification,
    evidenceId: makeEvidenceKey("INC", r),
    metrics: {
      revenue: r.revenue,
      grossProfit: r.grossProfit,
      ebitda: r.ebitda,
      ebit: r.ebit,
      operatingIncome: r.operatingIncome ?? r.ebit,
      interestExpense: r.interestExpense,
      incomeBeforeTax: r.incomeBeforeTax,
      incomeTax: r.incomeTax,
      netIncome: r.netIncome,
      dilutedEps: r.dilutedEps,
      dilutedSharesOutstanding: r.dilutedSharesOutstanding,
    },
  }));

  const balanceSheet: ResearchContextStatementSnapshot[] = compatBs.map((r) => ({
    periodKey: r.periodKey,
    label: r.label,
    periodType: r.periodType,
    reportDate: r.reportDate,
    filingDate: r.filingDate,
    fiscalYear: r.fiscalYear,
    currency: r.currency,
    reportedUnit: r.reportedUnit,
    consolidationType: r.consolidationType ?? "unknown",
    accountingStandard: r.accountingStandard ?? "UNKNOWN",
    provider: r.sourceProvider,
    classification: r.classification,
    evidenceId: makeEvidenceKey("BS", r),
    metrics: {
      cashAndCashEquivalents: r.cashAndCashEquivalents,
      shortTermInvestments: r.shortTermInvestments,
      accountsReceivable: r.accountsReceivable,
      inventory: r.inventory,
      currentAssets: r.currentAssets,
      totalAssets: r.totalAssets,
      currentLiabilities: r.currentLiabilities,
      totalDebt: r.totalDebt,
      netDebt: r.netDebt,
      totalLiabilities: r.totalLiabilities,
      shareholdersEquity: r.shareholdersEquity,
      retainedEarnings: r.retainedEarnings,
      minorityInterest: r.minorityInterest,
    },
  }));

  const cashFlow: ResearchContextStatementSnapshot[] = compatCf.map((r) => ({
    periodKey: r.periodKey,
    label: r.label,
    periodType: r.periodType,
    reportDate: r.reportDate,
    filingDate: r.filingDate,
    fiscalYear: r.fiscalYear,
    currency: r.currency,
    reportedUnit: r.reportedUnit,
    consolidationType: r.consolidationType ?? "unknown",
    accountingStandard: r.accountingStandard ?? "UNKNOWN",
    provider: r.sourceProvider,
    classification: r.classification,
    evidenceId: makeEvidenceKey("CF", r),
    metrics: {
      operatingCashFlow: r.operatingCashFlow,
      capitalExpenditure: r.capitalExpenditure,
      investingCashFlow: r.investingCashFlow,
      financingCashFlow: r.financingCashFlow,
      dividendsPaid: r.dividendsPaid,
      shareBuybacks: r.shareBuybacks,
      freeCashFlow: r.freeCashFlow,
    },
  }));

  const ratios: ResearchContextRatioSnapshot[] = intel.ratios.map((r) => {
    const token = r.id
      .trim()
      .toUpperCase()
      .replace(/[^A-Z0-9_-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 32);
    return {
      id: r.id,
      label: r.label,
      category: r.category,
      format: r.format,
      value: r.value,
      displayValue: formatRatioDisplay(r),
      formula: r.formula,
      reportingPeriod: r.reportingPeriod,
      applicable: r.applicable,
      notApplicableReason: r.notApplicableReason,
      basis: r.basis ?? (r.value !== null && r.applicable ? "derived" : "unavailable"),
      periodBasis: r.periodBasis ?? "mixed",
      sourceProviders: r.sourceProviders ?? [overview.statementProvider],
      limitations: r.limitations ?? [],
      evidenceId: `EV-RAT-${token}`,
    };
  });

  const orderedTrends = intel.historicalTrends.slice(-6);
  const revenueCagrPct = computeCagrPct(orderedTrends.map((t) => t.revenue));
  const netIncomeCagrPct = computeCagrPct(orderedTrends.map((t) => t.netIncome));
  const latestTrend = orderedTrends[orderedTrends.length - 1];

  const missingCriticalMetrics: string[] = [];
  if (income.length === 0) missingCriticalMetrics.push("Income Statement");
  if (balanceSheet.length === 0) missingCriticalMetrics.push("Balance Sheet");
  if (cashFlow.length === 0) missingCriticalMetrics.push("Cash Flow Statement");
  if (overview.spotPrice === null) missingCriticalMetrics.push("Live Market Spot Price");
  for (const r of ratios) {
    if (r.applicable && r.value === null) {
      missingCriticalMetrics.push(`${r.label} (${r.reportingPeriod})`);
    }
  }

  const discrepancies = (intel.discrepancies ?? []).map((d, idx) => ({
    id: d.id,
    severity: d.severity,
    periodLabel: d.periodLabel,
    message: sanitizePromptText(d.message, 280),
    evidenceId: `EV-DISC-${idx + 1}`,
  }));

  const validationIssues = intel.validation.issues.slice(0, 10).map((v, idx) => ({
    id: v.id,
    severity: v.severity,
    statement: v.statement,
    periodLabel: v.periodLabel,
    message: sanitizePromptText(v.message, 280),
    evidenceId: `EV-VALCHK-${idx + 1}`,
  }));

  const freshness = dataQuality.freshness ?? {
    marketQuoteRetrievedAt: overview.freshness?.marketQuoteRetrievedAt ?? null,
    marketQuoteSource: overview.priceSource ?? null,
    fundamentalRetrievedAt: overview.retrievedAt,
    fundamentalSource: overview.statementProvider,
    latestReportDate: overview.latestReportDate,
    latestFilingDate:
      income[0]?.filingDate ?? balanceSheet[0]?.filingDate ?? null,
  };

  const basePayload = {
    contextVersion: RESEARCH_ENGINE_VERSION,
    horizon,
    periodMode: intel.periodMode,
    range: intel.range,
    company: {
      canonicalSymbol,
      legacySymbol: overview.symbol,
      displayTicker: overview.displayTicker,
      name: sanitizePromptText(overview.name, 160),
      exchange: overview.exchange,
      region: overview.region,
      sector: sanitizePromptText(overview.sector, 100) || UNAVAILABLE_METRIC_LABEL,
      industry: sanitizePromptText(overview.industry, 100) || UNAVAILABLE_METRIC_LABEL,
      industryClass: overview.industryClass,
      archetype: archetype.archetype,
      recommendedValuation: archetype.recommendedValuation,
      currency: targetCurrency,
      fiscalYearEnd: overview.fiscalYearEnd ?? null,
      accountingStandard: targetStandard,
      sharesOutstanding: overview.sharesOutstanding ?? null,
      marketCap: overview.marketCap,
      spotPrice: overview.spotPrice,
      priceChangePct: overview.priceChangePct,
      priceSource: overview.priceSource,
      cik: overview.cik ?? null,
      isin: overview.isin ?? null,
      bseCode: overview.bseCode ?? null,
      businessOverview:
        sanitizePromptText(overview.businessOverview, 700) || UNAVAILABLE_METRIC_LABEL,
      latestReportDate: overview.latestReportDate,
      statementProvider: overview.statementProvider,
    },
    freshness,
    compatibility: {
      compatible: excludedPeriods.length === 0,
      currency: targetCurrency,
      accountingStandard: targetStandard,
      consolidationType: primaryConsolidation,
      excludedPeriods,
      notes: compatibilityNotes,
    },
    dataQuality: {
      overallScore: dataQuality.overallScore,
      grade: dataQuality.grade,
      dataCoveragePct: dataQuality.dataCoveragePct,
      provenanceCoveragePct: dataQuality.provenanceCoveragePct,
      lowQualityMode: dataQuality.overallScore < 60,
      warnings: dataQuality.warnings.map((w) => sanitizePromptText(w, 240)),
      errors: dataQuality.errors.map((e) => sanitizePromptText(e, 240)),
      explanation: sanitizePromptText(dataQuality.explanation, 320),
      dimensions: dataQuality.dimensions.map((d) => ({
        id: d.id,
        label: d.label,
        score: d.score,
        status: d.status,
      })),
    },
    statements: {
      income,
      balanceSheet,
      cashFlow,
    },
    growthSummary: {
      periodsCompared: orderedTrends.length,
      revenueCagrPct,
      netIncomeCagrPct,
      latestRevenueGrowthPct: latestTrend?.revenueGrowthPct ?? null,
      latestNetIncomeGrowthPct: latestTrend?.netIncomeGrowthPct ?? null,
      trends: orderedTrends.map((t) => ({
        label: t.label,
        revenue: t.revenue,
        netIncome: t.netIncome,
        freeCashFlow: t.freeCashFlow,
        grossMarginPct: t.grossMarginPct,
        operatingMarginPct: t.operatingMarginPct,
        netMarginPct: t.netMarginPct,
        roePct: t.roePct,
        debtToEquity: t.debtToEquity,
        revenueGrowthPct: t.revenueGrowthPct,
        netIncomeGrowthPct: t.netIncomeGrowthPct,
      })),
    },
    ratios,
    dcfInputsSummary: {
      available: intel.dcfInputs.available,
      reportingPeriod: intel.dcfInputs.reportingPeriod,
      currency: intel.dcfInputs.currency,
      baseRevenue: intel.dcfInputs.baseRevenue,
      operatingMarginPct: intel.dcfInputs.operatingMarginPct,
      daPctOfRevenue: intel.dcfInputs.daPctOfRevenue,
      capexPctOfRevenue: intel.dcfInputs.capexPctOfRevenue,
      workingCapitalPctOfRevenue: intel.dcfInputs.workingCapitalPctOfRevenue,
      effectiveTaxRatePct: intel.dcfInputs.effectiveTaxRatePct,
      netDebt: intel.dcfInputs.netDebt,
      dilutedShares: intel.dcfInputs.dilutedShares,
    },
    discrepancies,
    validationIssues,
    missingCriticalMetrics: missingCriticalMetrics.slice(0, 20),
    evidenceIds: evidenceRegistry.items.map((e) => e.evidenceId),
  };

  const contextHash = computeCanonicalHash(basePayload);

  return {
    ...basePayload,
    contextHash,
    builtAt: new Date().toISOString(),
  };
}
