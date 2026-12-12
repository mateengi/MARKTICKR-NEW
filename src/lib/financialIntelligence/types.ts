export type MarketRegion = "US" | "INDIA";
export type ExchangeCode = "NASDAQ" | "NYSE" | "NSE" | "BSE" | "OTHER";
export type StatementPeriodType = "annual" | "quarterly" | "ttm";
export type HistoryRange = "5y" | "10y";
export type IndustryClass = "industrial" | "financial_institution";
export type DataClassification = "as_reported" | "standardized" | "derived_ttm";
export type ConsolidationType = "consolidated" | "standalone" | "unknown";
export type UnitScale =
  | "base_currency"
  | "crores_normalized"
  | "millions_normalized"
  | "per_share"
  | "shares";
export type DataQualityStatus =
  | "verified"
  | "validated_with_warnings"
  | "validation_failed"
  | "derived"
  | "unverified";

export const UNAVAILABLE_METRIC_LABEL = "Not available from current provider" as const;

export interface CompanySearchResult {
  symbol: string; // Canonical symbol (e.g. AAPL, RELIANCE.NS, RELIANCE.BO)
  displayTicker: string; // Bare ticker (e.g. AAPL, RELIANCE)
  name: string;
  exchange: ExchangeCode;
  region: MarketRegion;
  currency: string;
  sector: string | null;
  industry: string | null;
  industryClass: IndustryClass;
  sourceProvider: string;
}

export interface StatementPeriodMeta {
  periodKey: string; // e.g. "2025-09-27" or "2026-03-31"
  label: string; // e.g. "FY2025" or "Q2 FY26 (Sep 2025)" or "TTM"
  fiscalYear: number | null;
  calendarYear: number | null;
  fiscalPeriod: string; // "FY", "Q1", "Q2", "Q3", "Q4", "TTM"
  periodType: StatementPeriodType;
  reportDate: string; // YYYY-MM-DD
  filingDate: string | null;
  acceptedDate: string | null;
  currency: string; // e.g. "USD", "INR"
  reportedUnit: string; // Native units, normalized to base currency in values
  classification: DataClassification;
  restated: boolean | null;
  sourceProvider: string;
  sourceUrl?: string | null;
  consolidationType?: ConsolidationType;
  unitScale?: UnitScale;
  retrievedAt?: string | null;
  dataQualityStatus?: DataQualityStatus;
}

export interface EvidenceLedgerEntry {
  id: string;
  domain:
    | "market_quote"
    | "income_statement"
    | "balance_sheet"
    | "cash_flow"
    | "ratio"
    | "filing"
    | "consensus"
    | "valuation_input";
  metricOrPeriod: string;
  provider: string;
  sourceUrl: string | null;
  ticker: string;
  exchange: ExchangeCode;
  reportingPeriod: string | null;
  filingDate: string | null;
  currency: string;
  units: string;
  consolidationType: ConsolidationType;
  retrievedAt: string;
  restated: boolean | null;
  dataQualityStatus: DataQualityStatus;
  notes?: string;
}

export interface DataFreshnessSummary {
  marketQuoteRetrievedAt: string | null;
  marketQuoteSource: string | null;
  fundamentalRetrievedAt: string | null;
  fundamentalSource: string | null;
  latestReportDate: string | null;
  latestFilingDate: string | null;
}

/**
 * Section 4.A: Income Statement (all values in reporting currency base units, e.g. USD or INR, null when unreported)
 */
export interface IncomeStatementRecord extends StatementPeriodMeta {
  revenue: number | null;
  costOfRevenue: number | null;
  grossProfit: number | null;
  operatingExpenses: number | null;
  researchAndDevelopment: number | null;
  sgaExpenses: number | null;
  ebitda: number | null;
  depreciationAndAmortization: number | null;
  ebit: number | null;
  interestExpense: number | null;
  incomeBeforeTax: number | null;
  incomeTax: number | null;
  netIncome: number | null;
  basicEps: number | null;
  dilutedEps: number | null;
  basicSharesOutstanding: number | null;
  dilutedSharesOutstanding: number | null;
}

/**
 * Section 4.B: Balance Sheet (all values in reporting currency base units, null when unreported)
 */
export interface BalanceSheetRecord extends StatementPeriodMeta {
  cashAndCashEquivalents: number | null;
  shortTermInvestments: number | null;
  accountsReceivable: number | null;
  inventory: number | null;
  currentAssets: number | null;
  totalAssets: number | null;
  accountsPayable: number | null;
  shortTermDebt: number | null;
  longTermDebt: number | null;
  currentLiabilities: number | null;
  totalLiabilities: number | null;
  shareholdersEquity: number | null;
  retainedEarnings: number | null;
  totalDebt: number | null;
  netDebt: number | null;
  minorityInterest: number | null;
  // Additional bank/financial balance sheet context when applicable
  deposits?: number | null;
}

/**
 * Section 4.C: Cash Flow Statement (all values in reporting currency base units, null when unreported)
 */
export interface CashFlowRecord extends StatementPeriodMeta {
  netIncome: number | null;
  depreciationAndAmortization: number | null;
  changesInWorkingCapital: number | null;
  operatingCashFlow: number | null;
  capitalExpenditure: number | null; // Positive magnitude or provider convention normalized clearly
  acquisitions: number | null;
  investingCashFlow: number | null;
  debtIssued: number | null;
  debtRepaid: number | null;
  dividendsPaid: number | null;
  shareBuybacks: number | null;
  financingCashFlow: number | null;
  netChangeInCash: number | null;
  freeCashFlow: number | null;
  beginningCash?: number | null;
  endingCash?: number | null;
}

export interface FinancialRatioMetric {
  id: string;
  label: string;
  category:
    | "Profitability"
    | "Liquidity"
    | "Leverage"
    | "Valuation"
    | "Efficiency";
  format: "pct" | "multiple" | "days" | "amount";
  value: number | null;
  formula: string;
  reportingPeriod: string;
  applicable: boolean;
  notApplicableReason?: string;
}

export interface HistoricalTrendPoint {
  periodKey: string;
  label: string;
  reportDate: string;
  revenue: number | null;
  ebitda: number | null;
  netIncome: number | null;
  freeCashFlow: number | null;
  totalDebt: number | null;
  shareholdersEquity: number | null;
  grossMarginPct: number | null;
  operatingMarginPct: number | null;
  netMarginPct: number | null;
  roePct: number | null;
  debtToEquity: number | null;
  revenueGrowthPct: number | null; // YoY for annual, QoQ for quarterly
  netIncomeGrowthPct: number | null;
}

export interface ValidationIssue {
  id: string;
  severity: "info" | "warning" | "error";
  statement: "income" | "balance_sheet" | "cash_flow" | "cross_provider" | "metadata";
  periodLabel: string;
  message: string;
  expectedValue?: number | null;
  observedValue?: number | null;
}

export interface ValidationSummary {
  passed: boolean;
  checkedPeriods: number;
  errorCount: number;
  warningCount: number;
  issues: ValidationIssue[];
}

export interface ProviderHealthStatus {
  provider: string;
  configured: boolean;
  status: "healthy" | "degraded" | "unavailable" | "unconfigured";
  lastLatencyMs: number | null;
  lastError: string | null;
  note: string;
}

export interface CompanyOverviewMeta {
  symbol: string;
  displayTicker: string;
  name: string;
  exchange: ExchangeCode;
  region: MarketRegion;
  sector: string | null;
  industry: string | null;
  industryClass: IndustryClass;
  currency: string;
  marketCap: number | null;
  spotPrice: number | null;
  priceChangePct: number | null;
  priceSource: string | null;
  latestReportDate: string | null;
  statementProvider: string;
  retrievedAt: string;
  cik?: string | null;
  logoUrl?: string | null;
  websiteDomain?: string | null;
  freshness?: DataFreshnessSummary;
}

export interface DcfLiveInputs {
  available: boolean;
  industryExcludedReason?: string;
  reportingPeriod: string | null;
  currency: string;
  sourceProvider: string;
  baseRevenue: number | null; // Base currency (USD or INR)
  operatingMarginPct: number | null;
  daPctOfRevenue: number | null;
  capexPctOfRevenue: number | null;
  workingCapitalPctOfRevenue: number | null;
  effectiveTaxRatePct: number | null;
  totalDebt: number | null;
  cashAndEquivalents: number | null;
  netDebt: number | null;
  dilutedShares: number | null;
}

export interface CompanyFinancialIntelligence {
  overview: CompanyOverviewMeta;
  periodMode: StatementPeriodType;
  range: HistoryRange;
  incomeStatements: IncomeStatementRecord[];
  balanceSheets: BalanceSheetRecord[];
  cashFlows: CashFlowRecord[];
  ratios: FinancialRatioMetric[];
  historicalTrends: HistoricalTrendPoint[];
  validation: ValidationSummary;
  dcfInputs: DcfLiveInputs;
  providerHealth: ProviderHealthStatus[];
  evidenceLedger?: EvidenceLedgerEntry[];
  availabilityNote?: string;
}
