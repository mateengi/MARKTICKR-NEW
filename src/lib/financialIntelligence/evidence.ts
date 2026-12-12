import type {
  BalanceSheetRecord,
  CashFlowRecord,
  DataFreshnessSummary,
  DataQualityStatus,
  DcfLiveInputs,
  EvidenceLedgerEntry,
  ExchangeCode,
  IncomeStatementRecord,
  StatementPeriodMeta,
  ValidationSummary,
} from "./types";

function qualityForPeriod(
  periodLabel: string,
  validation: ValidationSummary,
  derived: boolean
): DataQualityStatus {
  const periodIssues = validation.issues.filter(
    (i) => i.periodLabel === periodLabel || i.periodLabel === "All"
  );
  if (periodIssues.some((i) => i.severity === "error")) {
    return "validation_failed";
  }
  if (periodIssues.some((i) => i.severity === "warning")) {
    return "validated_with_warnings";
  }
  return derived ? "derived" : "verified";
}

function addStatementLedgerEntries(
  entries: EvidenceLedgerEntry[],
  domain: "income_statement" | "balance_sheet" | "cash_flow",
  rows: StatementPeriodMeta[],
  ticker: string,
  exchange: ExchangeCode,
  validation: ValidationSummary,
  fallbackRetrievedAt: string
) {
  for (const row of rows) {
    const derived = row.classification === "derived_ttm";
    entries.push({
      id: `${domain}:${ticker}:${row.periodKey}`,
      domain,
      metricOrPeriod: `${domain.replace("_", " ")} (${row.label})`,
      provider: row.sourceProvider,
      sourceUrl: row.sourceUrl ?? null,
      ticker,
      exchange,
      reportingPeriod: row.reportDate || row.label,
      filingDate: row.filingDate,
      currency: row.currency,
      units: row.reportedUnit,
      consolidationType: row.consolidationType ?? "unknown",
      retrievedAt: row.retrievedAt || fallbackRetrievedAt,
      restated: row.restated,
      dataQualityStatus:
        row.dataQualityStatus ?? qualityForPeriod(row.label, validation, derived),
    });
  }
}

/**
 * Builds a complete, source-attributed Research Evidence Ledger while keeping
 * live market-quote freshness distinct from fundamental statement freshness.
 */
export function buildEvidenceLedger(params: {
  ticker: string;
  exchange: ExchangeCode;
  currency: string;
  spotPrice: number | null;
  priceSource: string | null;
  marketQuoteRetrievedAt: string | null;
  fundamentalRetrievedAt: string;
  incomeStatements: IncomeStatementRecord[];
  balanceSheets: BalanceSheetRecord[];
  cashFlows: CashFlowRecord[];
  dcfInputs: DcfLiveInputs;
  validation: ValidationSummary;
}): {
  ledger: EvidenceLedgerEntry[];
  freshness: DataFreshnessSummary;
} {
  const {
    ticker,
    exchange,
    currency,
    spotPrice,
    priceSource,
    marketQuoteRetrievedAt,
    fundamentalRetrievedAt,
    incomeStatements,
    balanceSheets,
    cashFlows,
    dcfInputs,
    validation,
  } = params;

  const ledger: EvidenceLedgerEntry[] = [];

  if (spotPrice !== null && priceSource && marketQuoteRetrievedAt) {
    ledger.push({
      id: `market_quote:${ticker}`,
      domain: "market_quote",
      metricOrPeriod: "Spot price & daily market cap context",
      provider: priceSource,
      sourceUrl: null,
      ticker,
      exchange,
      reportingPeriod: "Intraday / Latest Session",
      filingDate: null,
      currency: exchange === "NSE" || exchange === "BSE" ? "INR" : "USD",
      units: exchange === "NSE" || exchange === "BSE" ? "INR per share" : "USD per share",
      consolidationType: "unknown",
      retrievedAt: marketQuoteRetrievedAt,
      restated: null,
      dataQualityStatus: "verified",
      notes: "Live/session market quote tracked independently of statement filing cache.",
    });
  }

  addStatementLedgerEntries(
    ledger,
    "income_statement",
    incomeStatements,
    ticker,
    exchange,
    validation,
    fundamentalRetrievedAt
  );
  addStatementLedgerEntries(
    ledger,
    "balance_sheet",
    balanceSheets,
    ticker,
    exchange,
    validation,
    fundamentalRetrievedAt
  );
  addStatementLedgerEntries(
    ledger,
    "cash_flow",
    cashFlows,
    ticker,
    exchange,
    validation,
    fundamentalRetrievedAt
  );

  if (dcfInputs.available && dcfInputs.reportingPeriod) {
    const latestAnnual = incomeStatements[0];
    ledger.push({
      id: `valuation_input:${ticker}:${dcfInputs.reportingPeriod}`,
      domain: "valuation_input",
      metricOrPeriod: `Audited DCF baseline (${dcfInputs.reportingPeriod})`,
      provider: dcfInputs.sourceProvider,
      sourceUrl: latestAnnual?.sourceUrl ?? null,
      ticker,
      exchange,
      reportingPeriod: dcfInputs.reportingPeriod,
      filingDate: latestAnnual?.filingDate ?? null,
      currency: dcfInputs.currency || currency,
      units: dcfInputs.currency || currency,
      consolidationType: latestAnnual?.consolidationType ?? "unknown",
      retrievedAt: latestAnnual?.retrievedAt || fundamentalRetrievedAt,
      restated: latestAnnual?.restated ?? null,
      dataQualityStatus: validation.errorCount > 0 ? "validation_failed" : "derived",
      notes: "Derived directly from audited annual statements; never falls back to synthetic constants.",
    });
  }

  const latestReportDate =
    incomeStatements[0]?.reportDate || balanceSheets[0]?.reportDate || null;
  const latestFilingDate =
    incomeStatements[0]?.filingDate ||
    balanceSheets[0]?.filingDate ||
    cashFlows[0]?.filingDate ||
    null;

  return {
    ledger,
    freshness: {
      marketQuoteRetrievedAt,
      marketQuoteSource: priceSource,
      fundamentalRetrievedAt,
      fundamentalSource:
        incomeStatements[0]?.sourceProvider ||
        balanceSheets[0]?.sourceProvider ||
        null,
      latestReportDate,
      latestFilingDate,
    },
  };
}
