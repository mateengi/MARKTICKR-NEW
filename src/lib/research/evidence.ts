import { buildCanonicalId } from "@/lib/financialIntelligence/identity";
import { buildEvidenceLedger } from "@/lib/financialIntelligence/evidence";
import {
  UNAVAILABLE_METRIC_LABEL,
  type CompanyFinancialIntelligence,
  type FinancialRatioMetric,
  type StatementPeriodMeta,
} from "@/lib/financialIntelligence/types";
import type { ResearchEvidenceItem, ResearchEvidenceRegistry } from "./types";

function sanitizeToken(raw: string): string {
  return raw
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32);
}

function formatRatioDisplayValue(ratio: FinancialRatioMetric): string {
  if (!ratio.applicable || ratio.value === null || !Number.isFinite(ratio.value)) {
    return ratio.notApplicableReason
      ? `${UNAVAILABLE_METRIC_LABEL} (${ratio.notApplicableReason})`
      : UNAVAILABLE_METRIC_LABEL;
  }
  if (ratio.format === "pct") return `${(ratio.value * 100).toFixed(2)}%`;
  if (ratio.format === "multiple") return `${ratio.value.toFixed(2)}x`;
  if (ratio.format === "days") return `${ratio.value.toFixed(1)} days`;
  return ratio.value.toFixed(2);
}

function registerStatementEvidence(
  canonicalSymbol: string,
  byId: Record<string, ResearchEvidenceItem>,
  allowedUrls: Set<string>,
  validPeriods: Set<string>,
  prefix: "INC" | "BS" | "CF",
  domain: "income_statement" | "balance_sheet" | "cash_flow",
  rows: StatementPeriodMeta[],
  fallbackRetrievedAt: string,
  summarizeRow: (row: StatementPeriodMeta) => string | null
) {
  for (const row of rows) {
    const id = `EV-${prefix}-${sanitizeToken(row.periodKey || row.label)}`;
    if (row.label) validPeriods.add(row.label);
    if (row.reportDate) validPeriods.add(row.reportDate);
    if (row.fiscalYear) validPeriods.add(`FY${row.fiscalYear}`);
    if (row.sourceUrl) allowedUrls.add(row.sourceUrl);

    const limitations: string[] = [];
    if (row.classification === "derived_ttm" || row.derivedFrom) {
      limitations.push(
        row.derivedFrom
          ? `Derived via ${row.derivedFrom.method}: ${row.derivedFrom.formula}`
          : "Derived trailing/quarterly period."
      );
    }
    if (row.dataQualityStatus === "validated_with_warnings") {
      limitations.push("Contains statement validation warning(s).");
    } else if (row.dataQualityStatus === "validation_failed") {
      limitations.push("Failed one or more accounting reconciliation checks.");
    }

    byId[id] = {
      evidenceId: id,
      canonicalSymbol,
      domain,
      label: `${domain.replace("_", " ")} (${row.label})`,
      provider: row.sourceProvider,
      period: row.label,
      fiscalYear: row.fiscalYear,
      sourceUrl: row.sourceUrl ?? null,
      reportedOrDerived:
        row.classification === "derived_ttm" || row.derivedFrom
          ? "derived"
          : "reported",
      formula: row.derivedFrom?.formula ?? null,
      limitations,
      currency: row.currency,
      units: row.reportedUnit,
      consolidationType: row.consolidationType ?? "unknown",
      retrievedAt: row.retrievedAt || fallbackRetrievedAt,
      valueSummary: summarizeRow(row),
    };
  }
}

export function buildResearchEvidenceRegistry(
  intel: CompanyFinancialIntelligence
): ResearchEvidenceRegistry {
  const { overview } = intel;
  const canonicalSymbol =
    overview.canonicalId ||
    buildCanonicalId({
      exchange: overview.exchange,
      symbol: overview.symbol,
      displayTicker: overview.displayTicker,
      bseCode: overview.bseCode,
    });

  const ledger =
    intel.evidenceLedger && intel.evidenceLedger.length > 0
      ? intel.evidenceLedger
      : buildEvidenceLedger({
          ticker: overview.displayTicker,
          exchange: overview.exchange,
          currency: overview.currency,
          spotPrice: overview.spotPrice,
          priceSource: overview.priceSource,
          marketQuoteRetrievedAt:
            overview.freshness?.marketQuoteRetrievedAt ?? null,
          fundamentalRetrievedAt: overview.retrievedAt,
          incomeStatements: intel.incomeStatements,
          balanceSheets: intel.balanceSheets,
          cashFlows: intel.cashFlows,
          dcfInputs: intel.dcfInputs,
          validation: intel.validation,
        }).ledger;

  const byId: Record<string, ResearchEvidenceItem> = {};
  const allowedUrls = new Set<string>();
  const validPeriods = new Set<string>();

  if (overview.latestReportDate) validPeriods.add(overview.latestReportDate);

  // Market quote evidence
  const quoteEntry = ledger.find((e) => e.domain === "market_quote");
  if (overview.spotPrice !== null || quoteEntry) {
    if (quoteEntry?.sourceUrl) allowedUrls.add(quoteEntry.sourceUrl);
    byId["EV-QUOTE-LIVE"] = {
      evidenceId: "EV-QUOTE-LIVE",
      canonicalSymbol,
      domain: "market_quote",
      label: `${overview.displayTicker} Market Quote (${overview.exchange})`,
      provider: overview.priceSource || quoteEntry?.provider || "unavailable",
      period: "Spot / Intraday",
      fiscalYear: null,
      sourceUrl: quoteEntry?.sourceUrl ?? null,
      reportedOrDerived: overview.spotPrice !== null ? "market" : "unavailable",
      formula: null,
      limitations:
        overview.spotPrice === null
          ? ["Live spot price unavailable from current market provider."]
          : ["Market quote freshness is independent from filing dates."],
      currency: overview.currency,
      units: overview.currency,
      consolidationType: "unknown",
      retrievedAt:
        overview.freshness?.marketQuoteRetrievedAt ||
        quoteEntry?.retrievedAt ||
        overview.retrievedAt,
      valueSummary:
        overview.spotPrice !== null
          ? `${overview.currency} ${overview.spotPrice.toFixed(2)}`
          : UNAVAILABLE_METRIC_LABEL,
    };
  }

  // Statement period evidence entries
  registerStatementEvidence(
    canonicalSymbol,
    byId,
    allowedUrls,
    validPeriods,
    "INC",
    "income_statement",
    intel.incomeStatements,
    overview.retrievedAt,
    (r) => {
      const inc = r as CompanyFinancialIntelligence["incomeStatements"][number];
      return inc.revenue !== null
        ? `Rev=${inc.revenue}, NI=${inc.netIncome ?? "null"}`
        : null;
    }
  );

  registerStatementEvidence(
    canonicalSymbol,
    byId,
    allowedUrls,
    validPeriods,
    "BS",
    "balance_sheet",
    intel.balanceSheets,
    overview.retrievedAt,
    (r) => {
      const bs = r as CompanyFinancialIntelligence["balanceSheets"][number];
      return bs.totalAssets !== null
        ? `Assets=${bs.totalAssets}, Equity=${bs.shareholdersEquity ?? "null"}`
        : null;
    }
  );

  registerStatementEvidence(
    canonicalSymbol,
    byId,
    allowedUrls,
    validPeriods,
    "CF",
    "cash_flow",
    intel.cashFlows,
    overview.retrievedAt,
    (r) => {
      const cf = r as CompanyFinancialIntelligence["cashFlows"][number];
      return cf.operatingCashFlow !== null
        ? `OCF=${cf.operatingCashFlow}, FCF=${cf.freeCashFlow ?? "null"}`
        : null;
    }
  );

  // Institutional ratios
  for (const ratio of intel.ratios) {
    const id = `EV-RAT-${sanitizeToken(ratio.id)}`;
    if (ratio.reportingPeriod) validPeriods.add(ratio.reportingPeriod);
    byId[id] = {
      evidenceId: id,
      canonicalSymbol,
      domain: "ratio",
      label: `${ratio.label} (${ratio.category})`,
      provider:
        ratio.sourceProviders && ratio.sourceProviders.length > 0
          ? ratio.sourceProviders.join(" + ")
          : overview.statementProvider,
      period: ratio.reportingPeriod || overview.latestReportDate || intel.periodMode,
      fiscalYear: null,
      sourceUrl: null,
      reportedOrDerived:
        !ratio.applicable || ratio.value === null
          ? "unavailable"
          : ratio.basis === "reported"
            ? "reported"
            : "derived",
      formula: ratio.formula,
      limitations: [
        ...(ratio.limitations ?? []),
        ...(ratio.notApplicableReason ? [ratio.notApplicableReason] : []),
      ],
      currency: ratio.currency ?? overview.currency,
      units: ratio.format,
      consolidationType: "unknown",
      retrievedAt: ratio.computedAt || overview.retrievedAt,
      valueSummary: formatRatioDisplayValue(ratio),
    };
  }

  // DCF baseline inputs evidence
  if (intel.dcfInputs) {
    const dcfEntry = ledger.find((e) => e.domain === "valuation_input");
    if (dcfEntry?.sourceUrl) allowedUrls.add(dcfEntry.sourceUrl);
    byId["EV-VAL-DCF-INPUTS"] = {
      evidenceId: "EV-VAL-DCF-INPUTS",
      canonicalSymbol,
      domain: "valuation_input",
      label: "DCF Baseline Financial Inputs",
      provider: intel.dcfInputs.sourceProvider || overview.statementProvider,
      period:
        intel.dcfInputs.reportingPeriod ||
        overview.latestReportDate ||
        intel.periodMode,
      fiscalYear: null,
      sourceUrl: dcfEntry?.sourceUrl ?? null,
      reportedOrDerived: intel.dcfInputs.available ? "derived" : "unavailable",
      formula:
        "Anchored to normalized Revenue, EBIT margin, D&A %, CapEx %, NWC %, Tax %, Net Debt, and Diluted Shares",
      limitations: intel.dcfInputs.industryExcludedReason
        ? [intel.dcfInputs.industryExcludedReason]
        : [],
      currency: intel.dcfInputs.currency,
      units: intel.dcfInputs.currency,
      consolidationType: "unknown",
      retrievedAt: overview.retrievedAt,
      valueSummary: intel.dcfInputs.available
        ? `BaseRev=${intel.dcfInputs.baseRevenue ?? "null"}, EBIT%=${intel.dcfInputs.operatingMarginPct ?? "null"}`
        : intel.dcfInputs.industryExcludedReason || UNAVAILABLE_METRIC_LABEL,
    };
  }

  // Company overview & profile metadata evidence (sector, industry, business description)
  if (overview.sector || overview.industry || overview.businessOverview) {
    byId["EV-PROFILE-OVERVIEW"] = {
      evidenceId: "EV-PROFILE-OVERVIEW",
      canonicalSymbol,
      domain: "company_profile",
      label: `${overview.name} Company Profile (${overview.exchange})`,
      provider: overview.statementProvider,
      period: overview.latestReportDate || "Latest Profile",
      fiscalYear: null,
      sourceUrl: null,
      reportedOrDerived: "reported",
      formula: null,
      limitations: overview.businessOverview
        ? []
        : ["Full business overview unavailable from current provider."],
      currency: overview.currency,
      units: null,
      consolidationType: "unknown",
      retrievedAt: overview.retrievedAt,
      valueSummary: [
        overview.sector ? `Sector=${overview.sector}` : null,
        overview.industry ? `Industry=${overview.industry}` : null,
        overview.fiscalYearEnd ? `FYEnd=${overview.fiscalYearEnd}` : null,
      ]
        .filter(Boolean)
        .join(", ") || overview.name,
    };
  }

  // Multi-period historical growth & CAGR trends evidence
  if (intel.historicalTrends.length >= 2) {
    const oldest = intel.historicalTrends[0]!;
    const newest = intel.historicalTrends[intel.historicalTrends.length - 1]!;
    const revValid = intel.historicalTrends.filter(
      (t) => t.revenue !== null && Number.isFinite(t.revenue) && t.revenue > 0
    );
    let revCagrSummary = "CAGR unavailable";
    if (revValid.length >= 2) {
      const firstRev = revValid[0]!.revenue!;
      const lastRev = revValid[revValid.length - 1]!.revenue!;
      const n = revValid.length - 1;
      const cagrPct = ((Math.pow(lastRev / firstRev, 1 / n) - 1) * 100).toFixed(2);
      revCagrSummary = `${n}P Rev CAGR=${cagrPct}%`;
    }
    byId["EV-GROWTH-TRENDS"] = {
      evidenceId: "EV-GROWTH-TRENDS",
      canonicalSymbol,
      domain: "growth_trends",
      label: `Historical Growth Trends (${oldest.label} → ${newest.label})`,
      provider: overview.statementProvider,
      period: `${oldest.label}..${newest.label}`,
      fiscalYear: null,
      sourceUrl: null,
      reportedOrDerived: "derived",
      formula: "CAGR = (Ending / Beginning)^(1 / periods) - 1; YoY % = (Current / Prior) - 1",
      limitations: [],
      currency: overview.currency,
      units: "pct",
      consolidationType: "unknown",
      retrievedAt: overview.retrievedAt,
      valueSummary: `${revCagrSummary}, LatestRevGrowth=${
        newest.revenueGrowthPct !== null ? `${newest.revenueGrowthPct.toFixed(2)}%` : "null"
      }`,
    };
  }

  // Discrepancy & validation records
  for (const [idx, disc] of (intel.discrepancies ?? []).entries()) {
    const id = `EV-DISC-${idx + 1}`;
    byId[id] = {
      evidenceId: id,
      canonicalSymbol,
      domain: "discrepancy",
      label: `Cross-Provider Discrepancy (${disc.periodLabel})`,
      provider: "Marktickr Cross-Provider Validator",
      period: disc.periodLabel,
      fiscalYear: null,
      sourceUrl: null,
      reportedOrDerived: "derived",
      formula: null,
      limitations: [disc.message],
      currency: overview.currency,
      units: null,
      consolidationType: "unknown",
      retrievedAt: overview.retrievedAt,
      valueSummary: disc.message,
    };
  }

  for (const [idx, issue] of intel.validation.issues.entries()) {
    const id = `EV-VALCHK-${idx + 1}`;
    byId[id] = {
      evidenceId: id,
      canonicalSymbol,
      domain: "validation",
      label: `Accounting Validation (${issue.statement} · ${issue.periodLabel})`,
      provider: "Marktickr Accounting Validator",
      period: issue.periodLabel,
      fiscalYear: null,
      sourceUrl: null,
      reportedOrDerived: "derived",
      formula: null,
      limitations: [issue.message],
      currency: overview.currency,
      units: null,
      consolidationType: "unknown",
      retrievedAt: overview.retrievedAt,
      valueSummary: issue.message,
    };
  }

  // Capture any extra ledger URLs (e.g. filing / SEC provenance)
  for (const entry of ledger) {
    if (entry.sourceUrl) allowedUrls.add(entry.sourceUrl);
    if (entry.reportingPeriod) validPeriods.add(entry.reportingPeriod);
  }

  const items = Object.values(byId);
  return {
    canonicalSymbol,
    exchange: overview.exchange,
    items,
    byId,
    allowedUrls: Array.from(allowedUrls),
    validPeriods: Array.from(validPeriods),
  };
}
