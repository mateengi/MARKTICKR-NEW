CREATE TABLE "research_companies" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"canonical_symbol" text NOT NULL,
	"display_ticker" text NOT NULL,
	"name" text NOT NULL,
	"exchange" text NOT NULL,
	"region" text NOT NULL,
	"sector_archetype" text DEFAULT 'GENERAL' NOT NULL,
	"sector" text,
	"industry" text,
	"cik" text,
	"currency" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "research_evidence_ledger" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"snapshot_id" uuid NOT NULL,
	"entry_key" text NOT NULL,
	"domain" text NOT NULL,
	"metric_or_period" text NOT NULL,
	"provider" text NOT NULL,
	"source_url" text,
	"ticker" text NOT NULL,
	"exchange" text NOT NULL,
	"reporting_period" text,
	"filing_date" text,
	"currency" text NOT NULL,
	"units" text NOT NULL,
	"consolidation_type" text DEFAULT 'unknown' NOT NULL,
	"retrieved_at" timestamp with time zone NOT NULL,
	"restated" boolean,
	"data_quality_status" text NOT NULL,
	"notes" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "research_snapshots" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_user_id" uuid,
	"owner_scope" text DEFAULT 'owner_admin' NOT NULL,
	"company_id" uuid NOT NULL,
	"canonical_symbol" text NOT NULL,
	"assumption_set_id" uuid NOT NULL,
	"parent_snapshot_id" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"research_horizon" text DEFAULT '3y' NOT NULL,
	"sector_archetype" text DEFAULT 'GENERAL' NOT NULL,
	"market_quote_retrieved_at" timestamp with time zone,
	"fundamental_retrieved_at" timestamp with time zone NOT NULL,
	"latest_report_date" text,
	"latest_filing_date" text,
	"fundamental_bundle_json" jsonb NOT NULL,
	"quant_summary_json" jsonb NOT NULL,
	"valuation_outputs_json" jsonb NOT NULL,
	"report_sections_json" jsonb NOT NULL,
	"verification_summary_json" jsonb NOT NULL,
	"snapshot_hash" text NOT NULL,
	"model_version" text NOT NULL,
	"gemini_model" text,
	"status" text DEFAULT 'verified' NOT NULL,
	"is_immutable" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "research_users" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"external_auth_id" text,
	"email" text,
	"display_name" text NOT NULL,
	"role" text DEFAULT 'owner' NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "valuation_assumptions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"owner_user_id" uuid,
	"owner_scope" text DEFAULT 'owner_admin' NOT NULL,
	"company_id" uuid NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"label" text NOT NULL,
	"methodology" text NOT NULL,
	"bear_json" jsonb NOT NULL,
	"base_json" jsonb NOT NULL,
	"bull_json" jsonb NOT NULL,
	"wacc_inputs_json" jsonb NOT NULL,
	"monte_carlo_config_json" jsonb NOT NULL,
	"assumptions_hash" text NOT NULL,
	"is_immutable" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "research_evidence_ledger" ADD CONSTRAINT "research_evidence_ledger_snapshot_id_research_snapshots_id_fk" FOREIGN KEY ("snapshot_id") REFERENCES "public"."research_snapshots"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "research_snapshots" ADD CONSTRAINT "research_snapshots_owner_user_id_research_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."research_users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "research_snapshots" ADD CONSTRAINT "research_snapshots_company_id_research_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."research_companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "research_snapshots" ADD CONSTRAINT "research_snapshots_assumption_set_id_valuation_assumptions_id_fk" FOREIGN KEY ("assumption_set_id") REFERENCES "public"."valuation_assumptions"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "valuation_assumptions" ADD CONSTRAINT "valuation_assumptions_owner_user_id_research_users_id_fk" FOREIGN KEY ("owner_user_id") REFERENCES "public"."research_users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "valuation_assumptions" ADD CONSTRAINT "valuation_assumptions_company_id_research_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."research_companies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "research_companies_canonical_symbol_idx" ON "research_companies" USING btree ("canonical_symbol");--> statement-breakpoint
CREATE INDEX "research_companies_ticker_exchange_idx" ON "research_companies" USING btree ("display_ticker","exchange");--> statement-breakpoint
CREATE INDEX "research_evidence_snapshot_idx" ON "research_evidence_ledger" USING btree ("snapshot_id");--> statement-breakpoint
CREATE INDEX "research_evidence_ticker_domain_idx" ON "research_evidence_ledger" USING btree ("ticker","domain");--> statement-breakpoint
CREATE INDEX "research_snapshots_symbol_created_idx" ON "research_snapshots" USING btree ("canonical_symbol","created_at");--> statement-breakpoint
CREATE INDEX "research_snapshots_owner_scope_idx" ON "research_snapshots" USING btree ("owner_scope","owner_user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "research_snapshots_hash_idx" ON "research_snapshots" USING btree ("snapshot_hash");--> statement-breakpoint
CREATE UNIQUE INDEX "research_users_external_auth_idx" ON "research_users" USING btree ("external_auth_id");--> statement-breakpoint
CREATE UNIQUE INDEX "research_users_email_idx" ON "research_users" USING btree ("email");--> statement-breakpoint
CREATE INDEX "valuation_assumptions_company_version_idx" ON "valuation_assumptions" USING btree ("company_id","version");--> statement-breakpoint
CREATE INDEX "valuation_assumptions_owner_scope_idx" ON "valuation_assumptions" USING btree ("owner_scope","owner_user_id");