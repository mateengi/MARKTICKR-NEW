import {
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import type { CompanyFinancialIntelligence, DataQualityStatus } from "@/lib/financialIntelligence/types";
import type {
  InstitutionalQuantSummary,
  MonteCarloConfig,
  ResearchHorizon,
  ResearchReportSection,
  ResearchReportSectionKey,
  ResearchVerificationSummary,
  ScenarioDrivers,
  SectorArchetype,
  ValuationMethodology,
  WaccInputs,
} from "../types";

if (typeof window !== "undefined") {
  throw new Error("src/lib/research/db/schema.ts is server-only.");
}

export type ResearchUserRole = "owner" | "analyst" | "member";

/**
 * Multi-user ready account table.
 * Currently seeded/referenced only for Owner/Admin mode without exposing public signup.
 */
export const researchUsers = pgTable(
  "research_users",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    externalAuthId: text("external_auth_id"),
    email: text("email"),
    displayName: text("display_name").notNull(),
    role: text("role").$type<ResearchUserRole>().notNull().default("owner"),
    isActive: boolean("is_active").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex("research_users_external_auth_idx").on(t.externalAuthId),
    uniqueIndex("research_users_email_idx").on(t.email),
  ]
);

/**
 * Canonical NSE / BSE / NASDAQ / NYSE company catalog for research persistence.
 */
export const researchCompanies = pgTable(
  "research_companies",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    canonicalSymbol: text("canonical_symbol").notNull(),
    displayTicker: text("display_ticker").notNull(),
    name: text("name").notNull(),
    exchange: text("exchange").notNull(),
    region: text("region").notNull(),
    sectorArchetype: text("sector_archetype")
      .$type<SectorArchetype>()
      .notNull()
      .default("GENERAL"),
    sector: text("sector"),
    industry: text("industry"),
    cik: text("cik"),
    currency: text("currency").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex("research_companies_canonical_symbol_idx").on(t.canonicalSymbol),
    index("research_companies_ticker_exchange_idx").on(t.displayTicker, t.exchange),
  ]
);

/**
 * Immutable valuation & scenario assumption versions linked to snapshots.
 */
export const valuationAssumptions = pgTable(
  "valuation_assumptions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    ownerUserId: uuid("owner_user_id").references(() => researchUsers.id, {
      onDelete: "set null",
    }),
    ownerScope: text("owner_scope").notNull().default("owner_admin"),
    companyId: uuid("company_id")
      .notNull()
      .references(() => researchCompanies.id, { onDelete: "cascade" }),
    version: integer("version").notNull().default(1),
    label: text("label").notNull(),
    methodology: text("methodology").$type<ValuationMethodology>().notNull(),
    bearJson: jsonb("bear_json").$type<ScenarioDrivers>().notNull(),
    baseJson: jsonb("base_json").$type<ScenarioDrivers>().notNull(),
    bullJson: jsonb("bull_json").$type<ScenarioDrivers>().notNull(),
    waccInputsJson: jsonb("wacc_inputs_json").$type<WaccInputs>().notNull(),
    monteCarloConfigJson: jsonb("monte_carlo_config_json")
      .$type<MonteCarloConfig>()
      .notNull(),
    assumptionsHash: text("assumptions_hash").notNull(),
    isImmutable: boolean("is_immutable").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("valuation_assumptions_company_version_idx").on(t.companyId, t.version),
    index("valuation_assumptions_owner_scope_idx").on(t.ownerScope, t.ownerUserId),
  ]
);

/**
 * Immutable reproducible research report snapshots with separated market-quote
 * vs. fundamental-filing freshness timestamps.
 */
export const researchSnapshots = pgTable(
  "research_snapshots",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    ownerUserId: uuid("owner_user_id").references(() => researchUsers.id, {
      onDelete: "set null",
    }),
    ownerScope: text("owner_scope").notNull().default("owner_admin"),
    companyId: uuid("company_id")
      .notNull()
      .references(() => researchCompanies.id, { onDelete: "cascade" }),
    canonicalSymbol: text("canonical_symbol").notNull(),
    assumptionSetId: uuid("assumption_set_id")
      .notNull()
      .references(() => valuationAssumptions.id, { onDelete: "restrict" }),
    parentSnapshotId: uuid("parent_snapshot_id"),
    version: integer("version").notNull().default(1),
    researchHorizon: text("research_horizon")
      .$type<ResearchHorizon>()
      .notNull()
      .default("3y"),
    sectorArchetype: text("sector_archetype")
      .$type<SectorArchetype>()
      .notNull()
      .default("GENERAL"),
    marketQuoteRetrievedAt: timestamp("market_quote_retrieved_at", {
      withTimezone: true,
    }),
    fundamentalRetrievedAt: timestamp("fundamental_retrieved_at", {
      withTimezone: true,
    }).notNull(),
    latestReportDate: text("latest_report_date"),
    latestFilingDate: text("latest_filing_date"),
    fundamentalBundleJson: jsonb("fundamental_bundle_json")
      .$type<CompanyFinancialIntelligence>()
      .notNull(),
    quantSummaryJson: jsonb("quant_summary_json")
      .$type<InstitutionalQuantSummary>()
      .notNull(),
    valuationOutputsJson: jsonb("valuation_outputs_json")
      .$type<Record<string, unknown>>()
      .notNull(),
    reportSectionsJson: jsonb("report_sections_json")
      .$type<Record<ResearchReportSectionKey, ResearchReportSection>>()
      .notNull(),
    verificationSummaryJson: jsonb("verification_summary_json")
      .$type<ResearchVerificationSummary>()
      .notNull(),
    snapshotHash: text("snapshot_hash").notNull(),
    modelVersion: text("model_version").notNull(),
    geminiModel: text("gemini_model"),
    status: text("status")
      .$type<"draft" | "verified" | "verified_with_warnings" | "failed">()
      .notNull()
      .default("verified"),
    isImmutable: boolean("is_immutable").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("research_snapshots_symbol_created_idx").on(
      t.canonicalSymbol,
      t.createdAt
    ),
    index("research_snapshots_owner_scope_idx").on(t.ownerScope, t.ownerUserId),
    uniqueIndex("research_snapshots_hash_idx").on(t.snapshotHash),
  ]
);

/**
 * Persistent source provenance & audit ledger linked per immutable research snapshot.
 */
export const researchEvidenceLedger = pgTable(
  "research_evidence_ledger",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    snapshotId: uuid("snapshot_id")
      .notNull()
      .references(() => researchSnapshots.id, { onDelete: "cascade" }),
    entryKey: text("entry_key").notNull(),
    domain: text("domain").notNull(),
    metricOrPeriod: text("metric_or_period").notNull(),
    provider: text("provider").notNull(),
    sourceUrl: text("source_url"),
    ticker: text("ticker").notNull(),
    exchange: text("exchange").notNull(),
    reportingPeriod: text("reporting_period"),
    filingDate: text("filing_date"),
    currency: text("currency").notNull(),
    units: text("units").notNull(),
    consolidationType: text("consolidation_type").notNull().default("unknown"),
    retrievedAt: timestamp("retrieved_at", { withTimezone: true }).notNull(),
    restated: boolean("restated"),
    dataQualityStatus: text("data_quality_status")
      .$type<DataQualityStatus>()
      .notNull(),
    notes: text("notes"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("research_evidence_snapshot_idx").on(t.snapshotId),
    index("research_evidence_ticker_domain_idx").on(t.ticker, t.domain),
  ]
);

export const researchSchema = {
  researchUsers,
  researchCompanies,
  valuationAssumptions,
  researchSnapshots,
  researchEvidenceLedger,
};

export type ResearchUserRow = typeof researchUsers.$inferSelect;
export type ResearchCompanyRow = typeof researchCompanies.$inferSelect;
export type ValuationAssumptionRow = typeof valuationAssumptions.$inferSelect;
export type ResearchSnapshotRow = typeof researchSnapshots.$inferSelect;
export type ResearchEvidenceLedgerRow = typeof researchEvidenceLedger.$inferSelect;
