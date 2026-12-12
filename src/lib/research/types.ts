import { createHash } from "node:crypto";
import {
  UNAVAILABLE_METRIC_LABEL,
  type CompanyFinancialIntelligence,
  type DataFreshnessSummary,
  type DataQualityStatus,
  type EvidenceLedgerEntry,
  type ExchangeCode,
  type IndustryClass,
  type MarketRegion,
} from "@/lib/financialIntelligence/types";

export const RESEARCH_MODEL_VERSION = "institutional-v1.0.0" as const;

export type ResearchHorizon = "quarterly" | "1y" | "3y" | "5y";

export type SectorArchetype =
  | "BANKING"
  | "INSURANCE"
  | "IT"
  | "MANUFACTURING"
  | "RETAIL"
  | "ENERGY"
  | "GENERAL";

export type ValuationMethodology =
  | "fcff_fcfe_dcf"
  | "bank_excess_return_pb"
  | "insurance_pb_roe"
  | "relative_multiples_only";

export type ClaimCategory =
  | "reported_fact"
  | "calculated_metric"
  | "third_party_estimate"
  | "model_assumption"
  | "ai_interpretation"
  | "unavailable";

export interface VerifiedMetric<T = number> {
  value: T | null;
  status: "verified" | "calculated" | "unavailable";
  displayValue: string;
  provenanceId?: string | null;
  reportingPeriod?: string | null;
  note?: string;
}

export function unavailableMetric<T = number>(
  note?: string
): VerifiedMetric<T> {
  return {
    value: null,
    status: "unavailable",
    displayValue: UNAVAILABLE_METRIC_LABEL,
    provenanceId: null,
    reportingPeriod: null,
    note,
  };
}

export function verifiedMetric<T>(
  value: T | null | undefined,
  formatter: (v: T) => string,
  meta?: {
    status?: "verified" | "calculated";
    provenanceId?: string | null;
    reportingPeriod?: string | null;
    note?: string;
  }
): VerifiedMetric<T> {
  if (
    value === null ||
    value === undefined ||
    (typeof value === "number" && !Number.isFinite(value))
  ) {
    return unavailableMetric<T>(meta?.note);
  }
  return {
    value,
    status: meta?.status ?? "verified",
    displayValue: formatter(value),
    provenanceId: meta?.provenanceId ?? null,
    reportingPeriod: meta?.reportingPeriod ?? null,
    note: meta?.note,
  };
}

export const RESEARCH_REPORT_SECTIONS = [
  "executive_summary",
  "investment_thesis",
  "company_overview",
  "industry_overview",
  "competitive_positioning",
  "financial_performance",
  "fundamental_analysis",
  "management_and_governance",
  "earnings_analysis",
  "quantitative_analysis",
  "valuation",
  "scenarios",
  "risk_assessment",
  "catalysts",
  "key_assumptions",
  "data_limitations",
  "research_conclusion",
  "source_references",
] as const;

export type ResearchReportSectionKey =
  (typeof RESEARCH_REPORT_SECTIONS)[number];

export interface ResearchClaim {
  text: string;
  category: ClaimCategory;
  evidenceIds: string[];
}

export interface ResearchReportSection {
  key: ResearchReportSectionKey;
  title: string;
  narrative: string;
  claims: ResearchClaim[];
  unavailableDisclosures: string[];
}

export interface WaccInputs {
  riskFreeRatePct: number | null;
  equityRiskPremiumPct: number | null;
  beta: number | null;
  preTaxCostOfDebtPct: number | null;
  effectiveTaxRatePct: number | null;
  debtWeightPct: number | null;
  equityWeightPct: number | null;
  computedWaccPct: number | null;
  methodologyNote: string;
}

export interface ScenarioDrivers {
  scenario: "bear" | "base" | "bull";
  revenueGrowthPct: number;
  ebitMarginPct: number;
  daPctOfRev: number;
  capexPctOfRev: number;
  nwcPctOfRev: number;
  taxRatePct: number;
  waccPct: number;
  terminalGrowthPct: number;
  exitMultiple?: number | null;
  rationale: string;
}

export interface MonteCarloConfig {
  paths: number;
  degreesOfFreedom: number;
  seed: number;
  lookbackDays: number;
  methodologyNote: string;
}

export interface ImmutableAssumptionSet {
  version: number;
  label: string;
  methodology: ValuationMethodology;
  waccInputs: WaccInputs;
  scenarios: {
    bear: ScenarioDrivers;
    base: ScenarioDrivers;
    bull: ScenarioDrivers;
  };
  monteCarloConfig: MonteCarloConfig;
  assumptionsHash: string;
  createdAt: string;
}

export interface SectorSpecificKpi {
  id: string;
  label: string;
  metric: VerifiedMetric<number>;
  formulaOrSource: string;
}

export interface SectorAnalysisProfile {
  archetype: SectorArchetype;
  industryClass: IndustryClass;
  recommendedValuation: ValuationMethodology;
  kpis: SectorSpecificKpi[];
  methodologyNotes: string[];
}

export interface InstitutionalQuantSummary {
  symbol: string;
  asOfDate: string | null;
  lookbackDays: number;
  annualizedReturnPct: VerifiedMetric<number>;
  annualizedVolPct: VerifiedMetric<number>;
  sharpeRatio: VerifiedMetric<number>;
  sortinoRatio: VerifiedMetric<number>;
  betaVsBenchmark: VerifiedMetric<number>;
  benchmarkSymbol: string;
  maxDrawdownPct: VerifiedMetric<number>;
  var95Pct: VerifiedMetric<number>;
  cvar95Pct: VerifiedMetric<number>;
  rsi14: VerifiedMetric<number>;
  macdLine: VerifiedMetric<number>;
  macdSignal: VerifiedMetric<number>;
  regimeLabel: string | null;
  /** Explicit guardrail: arbitrary heuristic scores are prohibited in institutional mode. */
  heuristicScoresOmitted: true;
  methodologyDisclosures: string[];
}

export interface ResearchVerificationSummary {
  passed: boolean;
  overallQuality: DataQualityStatus;
  verifiedClaimCount: number;
  unverifiedClaimCount: number;
  discrepancyCount: number;
  missingFieldDisclosures: string[];
  warnings: string[];
}

export interface InstitutionalResearchSnapshot {
  snapshotId?: string;
  version: number;
  parentSnapshotId?: string | null;
  canonicalSymbol: string;
  displayTicker: string;
  companyName: string;
  exchange: ExchangeCode;
  region: MarketRegion;
  researchHorizon: ResearchHorizon;
  sectorProfile: SectorAnalysisProfile;
  freshness: DataFreshnessSummary;
  fundamentals: CompanyFinancialIntelligence;
  quant: InstitutionalQuantSummary;
  assumptions: ImmutableAssumptionSet;
  sections: Record<ResearchReportSectionKey, ResearchReportSection>;
  evidenceLedger: EvidenceLedgerEntry[];
  verification: ResearchVerificationSummary;
  modelVersion: string;
  geminiModel: string | null;
  snapshotHash: string;
  createdAt: string;
}

export function classifySectorArchetype(params: {
  sector?: string | null;
  industry?: string | null;
  symbol?: string;
  industryClass?: IndustryClass;
}): {
  archetype: SectorArchetype;
  recommendedValuation: ValuationMethodology;
} {
  const hay = `${params.sector || ""} ${params.industry || ""} ${
    params.symbol || ""
  }`.toLowerCase();

  // Exchange operators (BSE, NDAQ, CDSL, etc.) follow corporate cash-flow valuation, not bank balance sheets
  if (/^(bse|mcx|cdsl|cams|ndaq|ice|cme)(\.|$)/i.test(params.symbol || "")) {
    return { archetype: "GENERAL", recommendedValuation: "fcff_fcfe_dcf" };
  }

  if (/\b(insurance|life insurance|general insurance|reinsurance|assurance)\b/.test(hay)) {
    return { archetype: "INSURANCE", recommendedValuation: "insurance_pb_roe" };
  }

  if (
    params.industryClass === "financial_institution" ||
    /\b(bank|banks|banking|nbfc|credit services|mortgage)\b/.test(hay) ||
    /^(hdfcbank|icicibank|sbin|axisbank|kotakbank|indusindbk|bankbaroda|pnb|bajfinance|bajajfinsv|jpm|bac|wfc|c)(\.|$)/i.test(
      params.symbol || ""
    )
  ) {
    return { archetype: "BANKING", recommendedValuation: "bank_excess_return_pb" };
  }

  if (
    /\b(software|information technology|it services|technology|semiconductor|cloud|internet)\b/.test(
      hay
    )
  ) {
    return { archetype: "IT", recommendedValuation: "fcff_fcfe_dcf" };
  }

  if (/\b(oil|gas|energy|petroleum|refining|coal|utilities|power)\b/.test(hay)) {
    return { archetype: "ENERGY", recommendedValuation: "fcff_fcfe_dcf" };
  }

  if (/\b(retail|apparel|e-commerce|department store|supermarket|consumer defensive|restaurants)\b/.test(hay)) {
    return { archetype: "RETAIL", recommendedValuation: "fcff_fcfe_dcf" };
  }

  if (
    /\b(manufacturing|industrial|industrials|auto|automobiles|steel|metals|chemicals|pharma|cement|aerospace)\b/.test(
      hay
    )
  ) {
    return { archetype: "MANUFACTURING", recommendedValuation: "fcff_fcfe_dcf" };
  }

  return { archetype: "GENERAL", recommendedValuation: "fcff_fcfe_dcf" };
}

function canonicalStringify(value: unknown): string {
  if (value === null || value === undefined) {
    return "null";
  }
  if (value instanceof Date) {
    return JSON.stringify(value.toISOString());
  }
  if (typeof value !== "object") {
    return JSON.stringify(value) ?? "null";
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalStringify(item)).join(",")}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj)
    .filter((k) => obj[k] !== undefined && typeof obj[k] !== "function")
    .sort();
  return `{${keys
    .map((k) => `${JSON.stringify(k)}:${canonicalStringify(obj[k])}`)
    .join(",")}}`;
}

/**
 * Computes a deterministic SHA-256 integrity hash for immutable assumption sets and snapshots.
 */
export function computeCanonicalHash(payload: unknown): string {
  return createHash("sha256").update(canonicalStringify(payload)).digest("hex");
}
