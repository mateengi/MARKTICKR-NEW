import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { GET as financialsGet } from "../../../app/api/financials/route";
import { GET as indiaGet } from "../../../app/api/india/route";
import { GET as ipoGet } from "../../../app/api/ipo/route";
import { GET as economyGet } from "../../../app/api/economy/route";
import { GET as marketsGet } from "../../../app/api/markets/route";
import { UNAVAILABLE_METRIC_LABEL } from "../../financialIntelligence/types";
import { buildEvidenceLedger } from "../../financialIntelligence/evidence";
import { searchCompaniesGlobal } from "../../financialIntelligence/search";
import {
  resetAiBudgetForTests,
} from "../../security/aiBudget";
import { resetRateLimitStateForTests } from "../../security/rateLimit";
import { resetRedisClientForTests } from "../../security/redis";
import { resetIpHashStateForTests } from "../../security/requestIp";
import { redactSensitiveText } from "../../security/routeGuard";
import { getDbConfigStatus, getResearchDb, resetResearchDbForTests } from "../db/client";
import {
  computeAssumptionsHash,
  computeSnapshotHash,
  runNeonHealthCheck,
  verifyResearchSnapshotIntegrity,
} from "../db/repository";
import { researchSchema } from "../db/schema";
import {
  classifySectorArchetype,
  computeCanonicalHash,
  unavailableMetric,
  verifiedMetric,
} from "../types";

const ENV_BACKUP: Record<string, string | undefined> = {};
const ORIG_FETCH = globalThis.fetch;

function setEnv(overrides: Record<string, string | undefined>) {
  for (const [k, v] of Object.entries(overrides)) {
    if (!(k in ENV_BACKUP)) ENV_BACKUP[k] = process.env[k];
    if (v === undefined) {
      Reflect.deleteProperty(process.env, k);
    } else {
      Object.assign(process.env, { [k]: v });
    }
  }
}

function restoreEnv() {
  for (const [k, v] of Object.entries(ENV_BACKUP)) {
    if (v === undefined) {
      Reflect.deleteProperty(process.env, k);
    } else {
      Object.assign(process.env, { [k]: v });
    }
    delete ENV_BACKUP[k];
  }
}

afterEach(() => {
  globalThis.fetch = ORIG_FETCH;
  restoreEnv();
  resetRateLimitStateForTests();
  resetRedisClientForTests();
  resetIpHashStateForTests();
  resetAiBudgetForTests();
  resetResearchDbForTests();
});

describe("Phase 1 — Route Security Hardening", () => {
  it("blocks /api/financials?refresh=1 without admin authorization", async () => {
    setEnv({
      NODE_ENV: "production",
      MARKTICKR_ADMIN_TOKEN: "owner-admin-secret-token-32-chars-minimum!",
      MARKTICKR_IP_HASH_SALT: "prod-ip-hash-salt-32-chars-minimum-ok!",
    });

    const req = new Request("https://marktickr.app/api/financials?refresh=1", {
      headers: { "x-vercel-forwarded-for": "203.0.113.10" },
    });
    const res = await financialsGet(req);
    assert.equal(res.status, 401);
    const json = (await res.json()) as { code?: string };
    assert.equal(json.code, "ADMIN_UNAUTHORIZED");
  });

  it("allows admin-authenticated /api/financials?refresh=1 within rate limit (degraded Redis allowed on marketPublic)", async () => {
    setEnv({
      NODE_ENV: "production",
      MARKTICKR_ADMIN_TOKEN: "owner-admin-secret-token-32-chars-minimum!",
      MARKTICKR_IP_HASH_SALT: "prod-ip-hash-salt-32-chars-minimum-ok!",
      UPSTASH_REDIS_REST_URL: undefined,
      UPSTASH_REDIS_REST_TOKEN: undefined,
    });

    const req = new Request("https://marktickr.app/api/financials?refresh=1", {
      headers: {
        "x-vercel-forwarded-for": "203.0.113.11",
        Authorization: "Bearer owner-admin-secret-token-32-chars-minimum!",
      },
    });
    const res = await financialsGet(req);
    assert.equal(res.status, 200);
    assert.ok(res.headers.get("X-RateLimit-Limit"));
  });

  it("fails closed with HTTP 503 on public ?refresh=1 when Redis is down for /api/india, /api/ipo, /api/economy", async () => {
    setEnv({
      NODE_ENV: "production",
      MARKTICKR_ADMIN_TOKEN: "owner-admin-secret-token-32-chars-minimum!",
      MARKTICKR_IP_HASH_SALT: "prod-ip-hash-salt-32-chars-minimum-ok!",
      UPSTASH_REDIS_REST_URL: undefined,
      UPSTASH_REDIS_REST_TOKEN: undefined,
    });

    for (const [handler, url] of [
      [indiaGet, "https://marktickr.app/api/india?refresh=1"],
      [ipoGet, "https://marktickr.app/api/ipo?refresh=1"],
      [economyGet, "https://marktickr.app/api/economy?refresh=1"],
    ] as const) {
      const res = await handler(
        new Request(url, {
          headers: { "x-vercel-forwarded-for": "203.0.113.12" },
        })
      );
      assert.equal(res.status, 503);
    }
  });

  it("enforces degraded per-IP limit on public /api/markets without breaking normal traffic", async () => {
    setEnv({
      NODE_ENV: "production",
      MARKTICKR_IP_HASH_SALT: "prod-ip-hash-salt-32-chars-minimum-ok!",
      UPSTASH_REDIS_REST_URL: undefined,
      UPSTASH_REDIS_REST_TOKEN: undefined,
    });

    // Degraded cap on marketPublic is 20/min per IP
    let blockedStatus = 0;
    for (let i = 0; i < 22; i++) {
      const res = await marketsGet(
        new Request("https://marktickr.app/api/markets", {
          headers: { "x-vercel-forwarded-for": "203.0.113.55" },
        })
      );
      if (res.status === 429) {
        blockedStatus = res.status;
        assert.ok(res.headers.get("Retry-After"));
        break;
      }
    }
    assert.equal(blockedStatus, 429);
  });

  it("redacts PostgreSQL URIs and newly tracked API keys in route logs", () => {
    setEnv({
      DATABASE_URL: "postgresql://dbuser:supersecretpass@ep-cool.neon.tech/marktickr?sslmode=require",
      FMP_API_KEY: "fmp_live_secret_12345678",
    });

    const scrubbed = redactSensitiveText(
      "connect failed postgresql://dbuser:supersecretpass@ep-cool.neon.tech/marktickr and apikey=fmp_live_secret_12345678"
    );
    assert.ok(!scrubbed.includes("supersecretpass"));
    assert.ok(!scrubbed.includes("fmp_live_secret_12345678"));
    assert.ok(scrubbed.includes("[REDACTED]"));
  });
});

describe("Phase 1 — Research Evidence Ledger & Freshness Separation", () => {
  it("tracks market-quote freshness separately from fundamental-filing freshness and attributes provenance", () => {
    const { ledger, freshness } = buildEvidenceLedger({
      ticker: "AAPL",
      exchange: "NASDAQ",
      currency: "USD",
      spotPrice: 230.5,
      priceSource: "TradingView Live Quote",
      marketQuoteRetrievedAt: "2026-12-12T20:00:00.000Z",
      fundamentalRetrievedAt: "2026-12-12T18:00:00.000Z",
      incomeStatements: [
        {
          periodKey: "2025-09-27",
          label: "FY2025",
          fiscalYear: 2025,
          calendarYear: 2025,
          fiscalPeriod: "FY",
          periodType: "annual",
          reportDate: "2025-09-27",
          filingDate: "2025-11-01",
          acceptedDate: null,
          currency: "USD",
          reportedUnit: "USD",
          classification: "as_reported",
          restated: false,
          sourceProvider: "SEC EDGAR (10-K XBRL)",
          sourceUrl: "https://www.sec.gov/edgar/browse/?CIK=0000320193",
          consolidationType: "consolidated",
          unitScale: "base_currency",
          retrievedAt: "2026-12-12T18:00:00.000Z",
          revenue: 391035000000,
          costOfRevenue: null,
          grossProfit: null,
          operatingExpenses: null,
          researchAndDevelopment: null,
          sgaExpenses: null,
          ebitda: null,
          depreciationAndAmortization: null,
          ebit: null,
          interestExpense: null,
          incomeBeforeTax: null,
          incomeTax: null,
          netIncome: 93736000000,
          basicEps: null,
          dilutedEps: null,
          basicSharesOutstanding: null,
          dilutedSharesOutstanding: null,
        },
      ],
      balanceSheets: [],
      cashFlows: [],
      dcfInputs: {
        available: true,
        reportingPeriod: "FY2025",
        currency: "USD",
        sourceProvider: "SEC EDGAR (10-K XBRL)",
        baseRevenue: 391035000000,
        operatingMarginPct: 30,
        daPctOfRevenue: 3,
        capexPctOfRevenue: 2.5,
        workingCapitalPctOfRevenue: 1,
        effectiveTaxRatePct: 16,
        totalDebt: 100000000000,
        cashAndEquivalents: 60000000000,
        netDebt: 40000000000,
        dilutedShares: 15000000000,
      },
      validation: {
        passed: true,
        checkedPeriods: 1,
        errorCount: 0,
        warningCount: 0,
        issues: [],
      },
    });

    assert.equal(freshness.marketQuoteRetrievedAt, "2026-12-12T20:00:00.000Z");
    assert.equal(freshness.fundamentalRetrievedAt, "2026-12-12T18:00:00.000Z");
    assert.notEqual(freshness.marketQuoteRetrievedAt, freshness.fundamentalRetrievedAt);
    assert.equal(freshness.latestFilingDate, "2025-11-01");
    assert.equal(ledger.length, 3);
    assert.equal(ledger[0].domain, "market_quote");
    assert.equal(ledger[1].sourceUrl, "https://www.sec.gov/edgar/browse/?CIK=0000320193");
    assert.equal(ledger[1].consolidationType, "consolidated");
    assert.equal(ledger[1].dataQualityStatus, "verified");
    assert.equal(ledger[2].domain, "valuation_input");
    assert.equal(ledger[2].dataQualityStatus, "derived");
  });
});

describe("Phase 1 — Core Research Schema & Neon Drizzle Persistence Setup", () => {
  it("enforces strict non-fabrication labels for unavailable metrics", () => {
    const missing = unavailableMetric("Consensus unavailable");
    assert.equal(missing.value, null);
    assert.equal(missing.status, "unavailable");
    assert.equal(missing.displayValue, UNAVAILABLE_METRIC_LABEL);

    const nanGuard = verifiedMetric(Number.NaN, (n) => `${n}%`);
    assert.equal(nanGuard.value, null);
    assert.equal(nanGuard.displayValue, UNAVAILABLE_METRIC_LABEL);

    const valid = verifiedMetric(24.5, (n) => `${n.toFixed(1)}%`);
    assert.equal(valid.value, 24.5);
    assert.equal(valid.status, "verified");
    assert.equal(valid.displayValue, "24.5%");
  });

  it("assigns sector-appropriate valuation methodologies for banks, insurers, and corporates", () => {
    assert.deepEqual(
      classifySectorArchetype({ sector: "Financial Services", symbol: "HDFCBANK.NS", industryClass: "financial_institution" }),
      { archetype: "BANKING", recommendedValuation: "bank_excess_return_pb" }
    );
    assert.deepEqual(
      classifySectorArchetype({ sector: "Financial Services", industry: "Life Insurance", symbol: "SBILIFE.NS" }),
      { archetype: "INSURANCE", recommendedValuation: "insurance_pb_roe" }
    );
    assert.deepEqual(
      classifySectorArchetype({ sector: "Financial Services", industry: "Exchange", symbol: "BSE.NS", industryClass: "industrial" }),
      { archetype: "GENERAL", recommendedValuation: "fcff_fcfe_dcf" }
    );
    assert.deepEqual(
      classifySectorArchetype({ sector: "Technology", industry: "IT Services", symbol: "TCS.NS" }),
      { archetype: "IT", recommendedValuation: "fcff_fcfe_dcf" }
    );
  });

  it("computes key-order-independent canonical SHA-256 hashes for immutable snapshots", () => {
    const h1 = computeCanonicalHash({ a: 1, b: { y: 2, x: 3 } });
    const h2 = computeCanonicalHash({ b: { x: 3, y: 2 }, a: 1 });
    assert.equal(h1, h2);
    assert.equal(h1.length, 64);
  });

  it("exposes Neon Drizzle tables and fails safely when DATABASE_URL is absent or invalid", () => {
    assert.ok(researchSchema.researchUsers);
    assert.ok(researchSchema.researchCompanies);
    assert.ok(researchSchema.valuationAssumptions);
    assert.ok(researchSchema.researchSnapshots);
    assert.ok(researchSchema.researchEvidenceLedger);

    setEnv({ DATABASE_URL: undefined });
    assert.equal(getDbConfigStatus().configured, false);
    assert.equal(getDbConfigStatus().reason, "missing_database_url");
    assert.equal(getResearchDb(), null);

    setEnv({ DATABASE_URL: "http://not-postgres.example.com/db" });
    assert.equal(getDbConfigStatus().configured, false);
    assert.equal(getDbConfigStatus().reason, "invalid_database_url");
    assert.equal(getResearchDb(), null);

    setEnv({ DATABASE_URL: "postgresql://user:pass@ep-test.aws.neon.tech/neondb?sslmode=require" });
    assert.equal(getDbConfigStatus().configured, true);
    assert.ok(getResearchDb());
  });

  it("includes both NSE and BSE Indian exchange results in searchCompaniesGlobal", async () => {
    setEnv({ FMP_API_KEY: undefined });
    globalThis.fetch = async () =>
      new Response(JSON.stringify({ quotes: [] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });

    const results = await searchCompaniesGlobal("RELIANCE", "INDIA");
    assert.ok(results.some((r) => r.exchange === "NSE" && r.symbol === "RELIANCE.NS"));
    assert.ok(results.some((r) => r.exchange === "BSE" && r.symbol === "RELIANCE.BO"));

    const bseOnly = await searchCompaniesGlobal("SUZLON", "BSE");
    assert.ok(bseOnly.some((r) => r.exchange === "BSE" && r.symbol === "SUZLON.BO"));
    assert.equal(bseOnly.some((r) => r.exchange !== "BSE"), false);
  });

  it("verifies immutable snapshot and assumption integrity hashes and detects tampering", async () => {
    setEnv({ DATABASE_URL: undefined });
    const ping = await runNeonHealthCheck();
    assert.equal(ping.ok, false);

    const waccInputs = {
      riskFreeRatePct: 4.2,
      equityRiskPremiumPct: 5.0,
      beta: 1.1,
      preTaxCostOfDebtPct: 4.8,
      effectiveTaxRatePct: 16,
      debtWeightPct: 10,
      equityWeightPct: 90,
      computedWaccPct: 9.2,
      methodologyNote: "CAPM + market cap weights",
    };
    const scenarioBase = {
      scenario: "base" as const,
      revenueGrowthPct: 7,
      ebitMarginPct: 30,
      daPctOfRev: 3,
      capexPctOfRev: 2.5,
      nwcPctOfRev: 1,
      taxRatePct: 16,
      waccPct: 9.2,
      terminalGrowthPct: 3,
      rationale: "Audited baseline",
    };
    const scenarios = {
      bear: { ...scenarioBase, scenario: "bear" as const, revenueGrowthPct: 4 },
      base: scenarioBase,
      bull: { ...scenarioBase, scenario: "bull" as const, revenueGrowthPct: 10 },
    };
    const monteCarloConfig = {
      paths: 2000,
      degreesOfFreedom: 5,
      seed: 42,
      lookbackDays: 252,
      methodologyNote: "Student-t empirical calibration",
    };

    const assumptionsHash = computeAssumptionsHash({
      version: 1,
      methodology: "fcff_fcfe_dcf",
      waccInputs,
      scenarios,
      monteCarloConfig,
    });

    const quoteDate = new Date("2026-12-12T20:00:00.000Z");
    const fundDate = new Date("2026-12-12T18:00:00.000Z");
    const emptyBundle = {
      overview: {
        symbol: "AAPL",
        displayTicker: "AAPL",
        name: "Apple Inc.",
        exchange: "NASDAQ" as const,
        region: "US" as const,
        sector: "Technology",
        industry: "Consumer Electronics",
        industryClass: "industrial" as const,
        currency: "USD",
        marketCap: null,
        spotPrice: 230,
        priceChangePct: 0.5,
        priceSource: "TradingView",
        latestReportDate: "2026-09-26",
        statementProvider: "FMP + SEC EDGAR Verified",
        retrievedAt: fundDate.toISOString(),
      },
      periodMode: "annual" as const,
      range: "5y" as const,
      incomeStatements: [],
      balanceSheets: [],
      cashFlows: [],
      ratios: [],
      historicalTrends: [],
      validation: {
        passed: true,
        checkedPeriods: 0,
        errorCount: 0,
        warningCount: 0,
        issues: [],
      },
      dcfInputs: {
        available: false,
        reportingPeriod: null,
        currency: "USD",
        sourceProvider: "Unavailable",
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
      },
      providerHealth: [],
    };
    const quantSummary = {
      symbol: "AAPL",
      asOfDate: "2026-12-12",
      lookbackDays: 252,
      annualizedReturnPct: unavailableMetric(),
      annualizedVolPct: unavailableMetric(),
      sharpeRatio: unavailableMetric(),
      sortinoRatio: unavailableMetric(),
      betaVsBenchmark: unavailableMetric(),
      benchmarkSymbol: "SPY",
      maxDrawdownPct: unavailableMetric(),
      var95Pct: unavailableMetric(),
      cvar95Pct: unavailableMetric(),
      rsi14: unavailableMetric(),
      macdLine: unavailableMetric(),
      macdSignal: unavailableMetric(),
      regimeLabel: null,
      heuristicScoresOmitted: true as const,
      methodologyDisclosures: [],
    };
    const verificationSummary = {
      passed: true,
      overallQuality: "verified" as const,
      verifiedClaimCount: 0,
      unverifiedClaimCount: 0,
      discrepancyCount: 0,
      missingFieldDisclosures: [],
      warnings: [],
    };
    const reportSections = {} as Parameters<typeof computeSnapshotHash>[0]["reportSections"];

    const snapshotHash = computeSnapshotHash({
      version: 1,
      canonicalSymbol: "AAPL",
      researchHorizon: "3y",
      sectorArchetype: "IT",
      assumptionsHash,
      marketQuoteRetrievedAt: quoteDate.toISOString(),
      fundamentalRetrievedAt: fundDate.toISOString(),
      fundamentalBundle: emptyBundle,
      quantSummary,
      valuationOutputs: { baseImpliedPrice: 240 },
      reportSections,
      verificationSummary,
      modelVersion: "institutional-v1.0.0",
      geminiModel: null,
    });

    const assumptionRow = {
      version: 1,
      methodology: "fcff_fcfe_dcf" as const,
      waccInputsJson: waccInputs,
      bearJson: scenarios.bear,
      baseJson: scenarios.base,
      bullJson: scenarios.bull,
      monteCarloConfigJson: monteCarloConfig,
      assumptionsHash,
    };

    const snapshotRow = {
      version: 1,
      canonicalSymbol: "AAPL",
      researchHorizon: "3y" as const,
      sectorArchetype: "IT" as const,
      marketQuoteRetrievedAt: quoteDate,
      fundamentalRetrievedAt: fundDate,
      fundamentalBundleJson: emptyBundle,
      quantSummaryJson: quantSummary,
      valuationOutputsJson: { baseImpliedPrice: 240 },
      reportSectionsJson: reportSections,
      verificationSummaryJson: verificationSummary,
      modelVersion: "institutional-v1.0.0",
      geminiModel: null,
      snapshotHash,
      isImmutable: true,
    };

    const validReport = verifyResearchSnapshotIntegrity(snapshotRow, assumptionRow);
    assert.equal(validReport.valid, true);
    assert.equal(validReport.snapshotHashValid, true);
    assert.equal(validReport.assumptionsHashValid, true);

    const tamperedSnapshot = verifyResearchSnapshotIntegrity(
      { ...snapshotRow, valuationOutputsJson: { baseImpliedPrice: 999 } },
      assumptionRow
    );
    assert.equal(tamperedSnapshot.valid, false);
    assert.equal(tamperedSnapshot.snapshotHashValid, false);

    const tamperedAssumption = verifyResearchSnapshotIntegrity(snapshotRow, {
      ...assumptionRow,
      baseJson: { ...scenarios.base, revenueGrowthPct: 25 },
    });
    assert.equal(tamperedAssumption.valid, false);
    assert.equal(tamperedAssumption.assumptionsHashValid, false);
  });
});
