import { and, desc, eq, sql } from "drizzle-orm";
import type {
  CompanyFinancialIntelligence,
  DataQualityStatus,
  EvidenceLedgerEntry,
  ExchangeCode,
  MarketRegion,
} from "@/lib/financialIntelligence/types";
import {
  computeCanonicalHash,
  type ImmutableAssumptionSet,
  type InstitutionalQuantSummary,
  type MonteCarloConfig,
  type ResearchHorizon,
  type ResearchReportSection,
  type ResearchReportSectionKey,
  type ResearchVerificationSummary,
  type ScenarioDrivers,
  type SectorArchetype,
  type ValuationMethodology,
  type WaccInputs,
} from "../types";
import { getResearchDb, type ResearchDatabase } from "./client";
import {
  researchCompanies,
  researchEvidenceLedger,
  researchSnapshots,
  valuationAssumptions,
  type ResearchCompanyRow,
  type ResearchEvidenceLedgerRow,
  type ResearchSnapshotRow,
  type ValuationAssumptionRow,
} from "./schema";

if (typeof window !== "undefined") {
  throw new Error("src/lib/research/db/repository.ts is server-only.");
}

export const DEFAULT_OWNER_SCOPE = "owner_admin" as const;

export interface SnapshotIntegrityReport {
  valid: boolean;
  snapshotHashValid: boolean;
  assumptionsHashValid: boolean | null;
  isImmutable: boolean;
  storedSnapshotHash: string;
  computedSnapshotHash: string;
  storedAssumptionsHash?: string;
  computedAssumptionsHash?: string;
  reason: string;
}

export function computeAssumptionsHash(params: {
  version: number;
  methodology: ValuationMethodology;
  waccInputs: WaccInputs;
  scenarios: {
    bear: ScenarioDrivers;
    base: ScenarioDrivers;
    bull: ScenarioDrivers;
  };
  monteCarloConfig: MonteCarloConfig;
}): string {
  return computeCanonicalHash({
    version: params.version,
    methodology: params.methodology,
    waccInputs: params.waccInputs,
    scenarios: params.scenarios,
    monteCarloConfig: params.monteCarloConfig,
  });
}

export function computeSnapshotHash(params: {
  version: number;
  canonicalSymbol: string;
  researchHorizon: ResearchHorizon;
  sectorArchetype: SectorArchetype;
  assumptionsHash: string;
  marketQuoteRetrievedAt: string | null;
  fundamentalRetrievedAt: string;
  fundamentalBundle: CompanyFinancialIntelligence;
  quantSummary: InstitutionalQuantSummary;
  valuationOutputs: Record<string, unknown>;
  reportSections: Record<ResearchReportSectionKey, ResearchReportSection>;
  verificationSummary: ResearchVerificationSummary;
  modelVersion: string;
  geminiModel: string | null;
}): string {
  return computeCanonicalHash({
    version: params.version,
    canonicalSymbol: params.canonicalSymbol,
    researchHorizon: params.researchHorizon,
    sectorArchetype: params.sectorArchetype,
    assumptionsHash: params.assumptionsHash,
    marketQuoteRetrievedAt: params.marketQuoteRetrievedAt,
    fundamentalRetrievedAt: params.fundamentalRetrievedAt,
    fundamentalBundle: params.fundamentalBundle,
    quantSummary: params.quantSummary,
    valuationOutputs: params.valuationOutputs,
    reportSections: params.reportSections,
    verificationSummary: params.verificationSummary,
    modelVersion: params.modelVersion,
    geminiModel: params.geminiModel,
  });
}

/**
 * Re-computes deterministic SHA-256 hashes from persisted snapshot & assumption payloads
 * to detect mutation or tampering.
 */
export function verifyResearchSnapshotIntegrity(
  snapshot: Pick<
    ResearchSnapshotRow,
    | "version"
    | "canonicalSymbol"
    | "researchHorizon"
    | "sectorArchetype"
    | "marketQuoteRetrievedAt"
    | "fundamentalRetrievedAt"
    | "fundamentalBundleJson"
    | "quantSummaryJson"
    | "valuationOutputsJson"
    | "reportSectionsJson"
    | "verificationSummaryJson"
    | "modelVersion"
    | "geminiModel"
    | "snapshotHash"
    | "isImmutable"
  >,
  assumptions?: Pick<
    ValuationAssumptionRow,
    | "version"
    | "methodology"
    | "waccInputsJson"
    | "bearJson"
    | "baseJson"
    | "bullJson"
    | "monteCarloConfigJson"
    | "assumptionsHash"
  > | null
): SnapshotIntegrityReport {
  let assumptionsHashValid: boolean | null = null;
  let storedAssumptionsHash: string | undefined;
  let computedAssumptionsHash: string | undefined;

  if (assumptions) {
    storedAssumptionsHash = assumptions.assumptionsHash;
    computedAssumptionsHash = computeAssumptionsHash({
      version: assumptions.version,
      methodology: assumptions.methodology,
      waccInputs: assumptions.waccInputsJson,
      scenarios: {
        bear: assumptions.bearJson,
        base: assumptions.baseJson,
        bull: assumptions.bullJson,
      },
      monteCarloConfig: assumptions.monteCarloConfigJson,
    });
    assumptionsHashValid = computedAssumptionsHash === storedAssumptionsHash;
  }

  const computedSnapshotHash = computeSnapshotHash({
    version: snapshot.version,
    canonicalSymbol: snapshot.canonicalSymbol,
    researchHorizon: snapshot.researchHorizon,
    sectorArchetype: snapshot.sectorArchetype,
    assumptionsHash: storedAssumptionsHash || "unlinked",
    marketQuoteRetrievedAt: snapshot.marketQuoteRetrievedAt
      ? snapshot.marketQuoteRetrievedAt.toISOString()
      : null,
    fundamentalRetrievedAt: snapshot.fundamentalRetrievedAt.toISOString(),
    fundamentalBundle: snapshot.fundamentalBundleJson,
    quantSummary: snapshot.quantSummaryJson,
    valuationOutputs: snapshot.valuationOutputsJson,
    reportSections: snapshot.reportSectionsJson,
    verificationSummary: snapshot.verificationSummaryJson,
    modelVersion: snapshot.modelVersion,
    geminiModel: snapshot.geminiModel ?? null,
  });

  const snapshotHashValid = computedSnapshotHash === snapshot.snapshotHash;
  const isImmutable = Boolean(snapshot.isImmutable);
  const valid =
    isImmutable &&
    snapshotHashValid &&
    (assumptionsHashValid === null || assumptionsHashValid);

  const reason = !isImmutable
    ? "Snapshot mutability flag violation."
    : assumptionsHashValid === false
      ? "Valuation assumption hash mismatch."
      : !snapshotHashValid
        ? "Snapshot integrity hash mismatch."
        : "Verified immutable research snapshot.";

  return {
    valid,
    snapshotHashValid,
    assumptionsHashValid,
    isImmutable,
    storedSnapshotHash: snapshot.snapshotHash,
    computedSnapshotHash,
    storedAssumptionsHash,
    computedAssumptionsHash,
    reason,
  };
}

export async function runNeonHealthCheck(
  dbOverride?: ResearchDatabase | null
): Promise<{
  ok: boolean;
  latencyMs: number;
  error?: string;
}> {
  const db = dbOverride ?? getResearchDb();
  if (!db) {
    return {
      ok: false,
      latencyMs: 0,
      error: "DATABASE_URL is not configured.",
    };
  }
  const started = Date.now();
  try {
    await db.execute(sql`SELECT 1 AS ok`);
    return { ok: true, latencyMs: Date.now() - started };
  } catch (err) {
    return {
      ok: false,
      latencyMs: Date.now() - started,
      error: err instanceof Error ? err.message : "Database ping failed",
    };
  }
}

export async function upsertResearchCompany(
  db: ResearchDatabase,
  params: {
    canonicalSymbol: string;
    displayTicker: string;
    name: string;
    exchange: ExchangeCode;
    region: MarketRegion;
    sectorArchetype: SectorArchetype;
    sector?: string | null;
    industry?: string | null;
    cik?: string | null;
    currency: string;
  }
): Promise<ResearchCompanyRow> {
  const now = new Date();
  const [row] = await db
    .insert(researchCompanies)
    .values({
      canonicalSymbol: params.canonicalSymbol.toUpperCase(),
      displayTicker: params.displayTicker.toUpperCase(),
      name: params.name,
      exchange: params.exchange,
      region: params.region,
      sectorArchetype: params.sectorArchetype,
      sector: params.sector ?? null,
      industry: params.industry ?? null,
      cik: params.cik ?? null,
      currency: params.currency,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: researchCompanies.canonicalSymbol,
      set: {
        displayTicker: params.displayTicker.toUpperCase(),
        name: params.name,
        exchange: params.exchange,
        region: params.region,
        sectorArchetype: params.sectorArchetype,
        sector: params.sector ?? null,
        industry: params.industry ?? null,
        cik: params.cik ?? null,
        currency: params.currency,
        updatedAt: now,
      },
    })
    .returning();

  return row;
}

export async function saveImmutableAssumptionSet(
  db: ResearchDatabase,
  params: {
    companyId: string;
    assumptions: Omit<ImmutableAssumptionSet, "assumptionsHash" | "createdAt"> & {
      assumptionsHash?: string;
    };
    ownerUserId?: string | null;
    ownerScope?: string;
  }
): Promise<ValuationAssumptionRow> {
  const computedHash = computeAssumptionsHash({
    version: params.assumptions.version,
    methodology: params.assumptions.methodology,
    waccInputs: params.assumptions.waccInputs,
    scenarios: params.assumptions.scenarios,
    monteCarloConfig: params.assumptions.monteCarloConfig,
  });

  const [row] = await db
    .insert(valuationAssumptions)
    .values({
      ownerUserId: params.ownerUserId ?? null,
      ownerScope: params.ownerScope ?? DEFAULT_OWNER_SCOPE,
      companyId: params.companyId,
      version: params.assumptions.version,
      label: params.assumptions.label,
      methodology: params.assumptions.methodology,
      bearJson: params.assumptions.scenarios.bear,
      baseJson: params.assumptions.scenarios.base,
      bullJson: params.assumptions.scenarios.bull,
      waccInputsJson: params.assumptions.waccInputs,
      monteCarloConfigJson: params.assumptions.monteCarloConfig,
      assumptionsHash: computedHash,
      isImmutable: true,
    })
    .returning();

  return row;
}

export async function saveImmutableResearchSnapshot(
  db: ResearchDatabase,
  params: {
    companyId: string;
    assumptionRow: ValuationAssumptionRow;
    parentSnapshotId?: string | null;
    version: number;
    canonicalSymbol: string;
    researchHorizon: ResearchHorizon;
    sectorArchetype: SectorArchetype;
    marketQuoteRetrievedAt: string | null;
    fundamentalRetrievedAt: string;
    latestReportDate: string | null;
    latestFilingDate: string | null;
    fundamentalBundle: CompanyFinancialIntelligence;
    quantSummary: InstitutionalQuantSummary;
    valuationOutputs: Record<string, unknown>;
    reportSections: Record<ResearchReportSectionKey, ResearchReportSection>;
    verificationSummary: ResearchVerificationSummary;
    evidenceLedger: EvidenceLedgerEntry[];
    modelVersion: string;
    geminiModel: string | null;
    ownerUserId?: string | null;
    ownerScope?: string;
  }
): Promise<{
  snapshot: ResearchSnapshotRow;
  evidenceCount: number;
}> {
  const quoteTs = params.marketQuoteRetrievedAt
    ? new Date(params.marketQuoteRetrievedAt)
    : null;
  const fundTs = new Date(params.fundamentalRetrievedAt);
  const normalizedQuoteIso =
    quoteTs && !Number.isNaN(quoteTs.getTime()) ? quoteTs.toISOString() : null;
  const normalizedFundIso = !Number.isNaN(fundTs.getTime())
    ? fundTs.toISOString()
    : new Date().toISOString();

  const snapshotHash = computeSnapshotHash({
    version: params.version,
    canonicalSymbol: params.canonicalSymbol.toUpperCase(),
    researchHorizon: params.researchHorizon,
    sectorArchetype: params.sectorArchetype,
    assumptionsHash: params.assumptionRow.assumptionsHash,
    marketQuoteRetrievedAt: normalizedQuoteIso,
    fundamentalRetrievedAt: normalizedFundIso,
    fundamentalBundle: params.fundamentalBundle,
    quantSummary: params.quantSummary,
    valuationOutputs: params.valuationOutputs,
    reportSections: params.reportSections,
    verificationSummary: params.verificationSummary,
    modelVersion: params.modelVersion,
    geminiModel: params.geminiModel,
  });

  const status: "verified" | "verified_with_warnings" | "failed" =
    !params.verificationSummary.passed
      ? "failed"
      : params.verificationSummary.overallQuality === "validated_with_warnings" ||
          params.verificationSummary.warnings.length > 0
        ? "verified_with_warnings"
        : "verified";

  const [snapshot] = await db
    .insert(researchSnapshots)
    .values({
      ownerUserId: params.ownerUserId ?? null,
      ownerScope: params.ownerScope ?? DEFAULT_OWNER_SCOPE,
      companyId: params.companyId,
      canonicalSymbol: params.canonicalSymbol.toUpperCase(),
      assumptionSetId: params.assumptionRow.id,
      parentSnapshotId: params.parentSnapshotId ?? null,
      version: params.version,
      researchHorizon: params.researchHorizon,
      sectorArchetype: params.sectorArchetype,
      marketQuoteRetrievedAt: normalizedQuoteIso
        ? new Date(normalizedQuoteIso)
        : null,
      fundamentalRetrievedAt: new Date(normalizedFundIso),
      latestReportDate: params.latestReportDate,
      latestFilingDate: params.latestFilingDate,
      fundamentalBundleJson: params.fundamentalBundle,
      quantSummaryJson: params.quantSummary,
      valuationOutputsJson: params.valuationOutputs,
      reportSectionsJson: params.reportSections,
      verificationSummaryJson: params.verificationSummary,
      snapshotHash,
      modelVersion: params.modelVersion,
      geminiModel: params.geminiModel,
      status,
      isImmutable: true,
    })
    .returning();

  let evidenceCount = 0;
  if (params.evidenceLedger.length > 0) {
    const ledgerValues = params.evidenceLedger.map((entry) => {
      const parsedTs = new Date(entry.retrievedAt);
      const validTs = Number.isNaN(parsedTs.getTime()) ? new Date() : parsedTs;
      return {
        snapshotId: snapshot.id,
        entryKey: entry.id,
        domain: entry.domain,
        metricOrPeriod: entry.metricOrPeriod,
        provider: entry.provider,
        sourceUrl: entry.sourceUrl,
        ticker: entry.ticker,
        exchange: entry.exchange,
        reportingPeriod: entry.reportingPeriod,
        filingDate: entry.filingDate,
        currency: entry.currency,
        units: entry.units,
        consolidationType: entry.consolidationType,
        retrievedAt: validTs,
        restated: entry.restated,
        dataQualityStatus: entry.dataQualityStatus as DataQualityStatus,
        notes: entry.notes ?? null,
      };
    });
    const inserted = await db
      .insert(researchEvidenceLedger)
      .values(ledgerValues)
      .returning({ id: researchEvidenceLedger.id });
    evidenceCount = inserted.length;
  }

  return { snapshot, evidenceCount };
}

export async function getResearchSnapshotById(
  db: ResearchDatabase,
  params: {
    snapshotId: string;
    ownerScope?: string;
  }
): Promise<{
  snapshot: ResearchSnapshotRow;
  assumptions: ValuationAssumptionRow | null;
  evidence: ResearchEvidenceLedgerRow[];
  integrity: SnapshotIntegrityReport;
} | null> {
  const scope = params.ownerScope ?? DEFAULT_OWNER_SCOPE;
  const [snapshot] = await db
    .select()
    .from(researchSnapshots)
    .where(
      and(
        eq(researchSnapshots.id, params.snapshotId),
        eq(researchSnapshots.ownerScope, scope)
      )
    )
    .limit(1);

  if (!snapshot) return null;

  const [assumptions] = await db
    .select()
    .from(valuationAssumptions)
    .where(eq(valuationAssumptions.id, snapshot.assumptionSetId))
    .limit(1);

  const evidence = await db
    .select()
    .from(researchEvidenceLedger)
    .where(eq(researchEvidenceLedger.snapshotId, snapshot.id));

  const integrity = verifyResearchSnapshotIntegrity(
    snapshot,
    assumptions ?? null
  );

  return {
    snapshot,
    assumptions: assumptions ?? null,
    evidence,
    integrity,
  };
}

export async function listResearchSnapshotsBySymbol(
  db: ResearchDatabase,
  params: {
    canonicalSymbol: string;
    ownerScope?: string;
    limit?: number;
  }
): Promise<ResearchSnapshotRow[]> {
  const scope = params.ownerScope ?? DEFAULT_OWNER_SCOPE;
  const lim = Math.min(50, Math.max(1, params.limit ?? 20));
  return db
    .select()
    .from(researchSnapshots)
    .where(
      and(
        eq(researchSnapshots.canonicalSymbol, params.canonicalSymbol.toUpperCase()),
        eq(researchSnapshots.ownerScope, scope)
      )
    )
    .orderBy(desc(researchSnapshots.createdAt))
    .limit(lim);
}
