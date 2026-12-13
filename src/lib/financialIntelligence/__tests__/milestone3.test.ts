import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { GET as ratiosGet } from "../../../app/api/financials/[symbol]/ratios/route";
import { resetRateLimitStateForTests } from "../../security/rateLimit";
import { resetRedisClientForTests } from "../../security/redis";
import { resetIpHashStateForTests } from "../../security/requestIp";
import { buildEvidenceLedger } from "../evidence";
import { resetOrchestratorCachesForTests } from "../orchestrator";
import { resetSecCacheForTests } from "../providers/secEdgar";
import { evaluateDataQuality } from "../quality";
import { buildTtmStatements, computeFinancialRatios } from "../ratios";
import type {
  BalanceSheetRecord,
  CashFlowRecord,
  IncomeStatementRecord,
} from "../types";
import { validateFinancialStatements } from "../validation";

const ORIG_FETCH = globalThis.fetch;
const ENV_BACKUP: Record<string, string | undefined> = {};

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
  resetSecCacheForTests();
  resetOrchestratorCachesForTests();
  resetRateLimitStateForTests();
  resetRedisClientForTests();
  resetIpHashStateForTests();
});

function makeInc(overrides: Partial<IncomeStatementRecord> = {}): IncomeStatementRecord {
  return {
    periodKey: "2025-12-31",
    label: "FY2025",
    fiscalYear: 2025,
    calendarYear: 2025,
    fiscalPeriod: "FY",
    periodType: "annual",
    reportDate: "2025-12-31",
    periodStartDate: "2025-01-01",
    periodEndDate: "2025-12-31",
    periodDurationDays: 365,
    fiscalYearEnd: "12-31",
    accountingStandard: "US-GAAP",
    filingDate: "2026-02-01",
    acceptedDate: null,
    currency: "USD",
    reportedUnit: "USD",
    classification: "standardized",
    restated: false,
    sourceProvider: "FMP (/stable)",
    sourceUrl: "https://www.sec.gov/edgar/browse/?CIK=0000320193",
    consolidationType: "consolidated",
    retrievedAt: "2026-12-13T10:00:00.000Z",
    fieldProvenance: {
      revenue: {
        provider: "FMP (/stable)",
        sourceConcept: "revenue",
        reportedValue: 1000,
        normalizedValue: 1000,
        currency: "USD",
        originalUnit: "USD",
        scaleFactor: 1,
        fiscalPeriod: "FY",
        filingDate: "2026-02-01",
        retrievedAt: "2026-12-13T10:00:00.000Z",
        sourceUrl: "https://www.sec.gov/edgar/browse/?CIK=0000320193",
        isDerived: false,
      },
    },
    revenue: 1000,
    costOfRevenue: 600,
    grossProfit: 400,
    operatingExpenses: 200,
    operatingIncome: 200,
    researchAndDevelopment: 50,
    sgaExpenses: 150,
    ebitda: 250,
    depreciationAndAmortization: 50,
    ebit: 200,
    interestExpense: 20,
    otherIncomeExpense: 0,
    incomeBeforeTax: 180,
    incomeTax: 36, // 20% eff tax
    netIncome: 144,
    basicEps: 2.0,
    dilutedEps: 1.95,
    basicSharesOutstanding: 72,
    dilutedSharesOutstanding: 74,
    ...overrides,
  };
}

function makeBs(overrides: Partial<BalanceSheetRecord> = {}): BalanceSheetRecord {
  return {
    periodKey: "2025-12-31",
    label: "FY2025",
    fiscalYear: 2025,
    calendarYear: 2025,
    fiscalPeriod: "FY",
    periodType: "annual",
    reportDate: "2025-12-31",
    filingDate: "2026-02-01",
    acceptedDate: null,
    currency: "USD",
    reportedUnit: "USD",
    classification: "standardized",
    restated: false,
    sourceProvider: "FMP (/stable)",
    sourceUrl: "https://www.sec.gov/edgar/browse/?CIK=0000320193",
    consolidationType: "consolidated",
    retrievedAt: "2026-12-13T10:00:00.000Z",
    cashAndCashEquivalents: 150,
    shortTermInvestments: 50,
    accountsReceivable: 120,
    inventory: 80,
    currentAssets: 400,
    totalAssets: 1000,
    accountsPayable: 100,
    shortTermDebt: 40,
    longTermDebt: 260,
    leaseLiabilities: 30,
    currentLiabilities: 200,
    totalLiabilities: 500,
    shareholdersEquity: 500,
    retainedEarnings: 350,
    totalDebt: 300,
    netDebt: 150,
    minorityInterest: 0,
    ...overrides,
  };
}

function makeCf(overrides: Partial<CashFlowRecord> = {}): CashFlowRecord {
  return {
    periodKey: "2025-12-31",
    label: "FY2025",
    fiscalYear: 2025,
    calendarYear: 2025,
    fiscalPeriod: "FY",
    periodType: "annual",
    reportDate: "2025-12-31",
    filingDate: "2026-02-01",
    acceptedDate: null,
    currency: "USD",
    reportedUnit: "USD",
    classification: "standardized",
    restated: false,
    sourceProvider: "FMP (/stable)",
    sourceUrl: "https://www.sec.gov/edgar/browse/?CIK=0000320193",
    consolidationType: "consolidated",
    retrievedAt: "2026-12-13T10:00:00.000Z",
    netIncome: 144,
    depreciationAndAmortization: 50,
    changesInWorkingCapital: -10,
    operatingCashFlow: 200,
    capitalExpenditure: 50,
    acquisitions: 0,
    investingCashFlow: -50,
    debtIssued: 0,
    debtRepaid: 10,
    dividendsPaid: 30,
    shareBuybacks: 20,
    financingCashFlow: -60,
    netChangeInCash: 90,
    freeCashFlow: 150,
    ...overrides,
  };
}

describe("Phase 2 Milestone 3 — Institutional Ratios, Provenance & Data Quality Engine", () => {
  it("computes all 32 institutional ratios with exact 2-period average balances, lease notes, and full provenance", () => {
    const bsCurr = makeBs({
      periodKey: "2025-12-31",
      reportDate: "2025-12-31",
      label: "FY2025",
      totalAssets: 1100,
      shareholdersEquity: 600,
      inventory: 100,
      accountsReceivable: 140,
      accountsPayable: 120,
      currentLiabilities: 220,
      totalDebt: 300,
      cashAndCashEquivalents: 150,
      netDebt: 150,
      leaseLiabilities: 25,
    });
    const bsPrev = makeBs({
      periodKey: "2024-12-31",
      reportDate: "2024-12-31",
      fiscalYear: 2024,
      label: "FY2024",
      totalAssets: 900,
      shareholdersEquity: 400,
      inventory: 60,
      accountsReceivable: 100,
      accountsPayable: 80,
      currentLiabilities: 180,
      totalDebt: 200,
      cashAndCashEquivalents: 100,
      netDebt: 100,
    });

    const refNow = Date.parse("2026-12-13T12:00:00.000Z");
    const ratios = computeFinancialRatios({
      incomeStatements: [makeInc()],
      balanceSheets: [bsCurr, bsPrev],
      cashFlows: [makeCf()],
      industryClass: "industrial",
      spotPrice: 39,
      marketCap: 3000,
      quoteCurrency: "USD",
      marketQuoteRetrievedAt: "2026-12-13T11:30:00.000Z",
      priceSource: "TradingView Live Quote",
      referenceTimeMs: refNow,
      computedAt: "2026-12-13T12:00:00.000Z",
    });

    assert.equal(ratios.length, 32);
    const byId = new Map(ratios.map((r) => [r.id, r]));

    // Average balances check: Avg Assets = (1100+900)/2 = 1000; Avg Equity = (600+400)/2 = 500
    assert.ok(Math.abs((byId.get("roa")!.value ?? 0) - 144 / 1000) < 1e-9);
    assert.ok(Math.abs((byId.get("roe")!.value ?? 0) - 144 / 500) < 1e-9);
    assert.ok(byId.get("roe")!.methodologyNotes?.some((n) => n.includes("2-period average")));

    // Average Payables = (120+80)/2 = 100; Payables Turnover = 600 / 100 = 6.0x
    assert.ok(Math.abs((byId.get("payables_turnover")!.value ?? 0) - 6.0) < 1e-9);

    // ROIC = NOPAT / Avg Invested Capital
    // Eff Tax = 36/180 = 0.20 => NOPAT = 200 * 0.8 = 160
    // IC Curr = 300 + 600 + 0 - 150 = 750; IC Prev = 200 + 400 + 0 - 100 = 500 => Avg IC = 625 => ROIC = 160 / 625 = 0.256
    assert.ok(Math.abs((byId.get("roic")!.value ?? 0) - 160 / 625) < 1e-9);

    // Cash flow quality & EPS & Net Debt
    assert.equal(byId.get("eps")!.value, 1.95);
    assert.equal(byId.get("eps")!.basis, "reported");
    assert.equal(byId.get("net_debt")!.value, 150);
    assert.ok(byId.get("debt_to_equity")!.methodologyNotes?.some((n) => n.includes("lease liabilities")));
    assert.ok(Math.abs((byId.get("ocf_margin")!.value ?? 0) - 0.2) < 1e-9);
    assert.equal(byId.get("fcf")!.value, 150);
    assert.ok(Math.abs((byId.get("fcf_margin")!.value ?? 0) - 0.15) < 1e-9);
    assert.ok(Math.abs((byId.get("cash_conversion")!.value ?? 0) - 200 / 144) < 1e-9);

    // Every computed ratio exposes formula, inputs, sources, basis, and computedAt
    const roe = byId.get("roe")!;
    assert.equal(roe.computedAt, "2026-12-13T12:00:00.000Z");
    assert.ok((roe.inputs?.length ?? 0) >= 3);
    assert.deepEqual(roe.sourceProviders, ["FMP (/stable)"]);
  });

  it("discloses ending-balance fallback, distinguishes derived EPS, and handles negative equity, negative earnings, zero denominators & missing cash", () => {
    // Negative earnings & negative equity + missing dilutedEps & missing cash
    const ratios = computeFinancialRatios({
      incomeStatements: [
        makeInc({
          netIncome: -50,
          ebitda: -20,
          ebit: -30,
          incomeBeforeTax: -40,
          interestExpense: 0,
          basicEps: null,
          dilutedEps: null,
          dilutedSharesOutstanding: 100,
        }),
      ],
      balanceSheets: [
        makeBs({
          shareholdersEquity: -120,
          cashAndCashEquivalents: null,
          netDebt: null,
          totalDebt: 300,
        }),
      ],
      cashFlows: [makeCf({ operatingCashFlow: 25, capitalExpenditure: 40, freeCashFlow: -15 })],
      industryClass: "industrial",
      spotPrice: 20,
      marketCap: 2000,
    });

    const byId = new Map(ratios.map((r) => [r.id, r]));
    // Negative earnings -> net margin negative (-5%), P/E & Cash Conversion null with reason
    assert.ok(Math.abs((byId.get("net_margin")!.value ?? 0) + 0.05) < 1e-9);
    assert.equal(byId.get("pe")!.value, null);
    assert.ok(byId.get("pe")!.notApplicableReason?.includes("Negative or zero"));
    assert.equal(byId.get("cash_conversion")!.value, null);

    // Negative equity -> ROE, Debt/Equity, P/B null with reason
    assert.equal(byId.get("roe")!.value, null);
    assert.equal(byId.get("debt_to_equity")!.value, null);
    assert.equal(byId.get("pb")!.value, null);

    // Zero interest expense -> interest coverage null
    assert.equal(byId.get("interest_coverage")!.value, null);

    // Missing cash -> EV/EBITDA and Net Debt NOT fabricated by treating cash as 0!
    assert.equal(byId.get("ev_ebitda")!.value, null);
    assert.equal(byId.get("net_debt")!.value, null);

    // Derived EPS fallback strictly marked as "derived"
    assert.equal(byId.get("eps")!.value, -0.5);
    assert.equal(byId.get("eps")!.basis, "derived");

    // ROA with single ending BS -> explicitly discloses ending balance fallback in formula & limitations
    assert.ok(Math.abs((byId.get("roa")!.value ?? 0) + 0.05) < 1e-9);
    assert.ok(byId.get("roa")!.formula.includes("Ending"));
    assert.ok(byId.get("roa")!.limitations?.some((l) => l.toLowerCase().includes("ending balance")));
  });

  it("blocks incompatible periods, currencies, consolidation scopes, and stale market quotes; uses TTM in quarterly mode", () => {
    // 1. Stale quote >72h -> valuation multiples suppressed, fundamentals unaffected
    const refNow = Date.parse("2026-12-13T12:00:00.000Z");
    const staleRatios = computeFinancialRatios({
      incomeStatements: [makeInc()],
      balanceSheets: [makeBs()],
      cashFlows: [makeCf()],
      industryClass: "industrial",
      spotPrice: 25,
      marketCap: 2000,
      quoteCurrency: "USD",
      marketQuoteRetrievedAt: "2026-12-01T00:00:00.000Z", // 12+ days stale
      referenceTimeMs: refNow,
    });
    const staleMap = new Map(staleRatios.map((r) => [r.id, r]));
    assert.equal(staleMap.get("pe")!.value, null);
    assert.ok(staleMap.get("pe")!.notApplicableReason?.includes("stale"));
    assert.equal(staleMap.get("pb")!.value, null);
    assert.equal(staleMap.get("ev_ebitda")!.value, null);
    assert.ok(Math.abs((staleMap.get("gross_margin")!.value ?? 0) - 0.4) < 1e-9);

    // 2. Consolidation scope mismatch (consolidated IS vs standalone BS) & currency mismatch
    const mixedRatios = computeFinancialRatios({
      incomeStatements: [makeInc({ consolidationType: "consolidated", currency: "USD" })],
      balanceSheets: [makeBs({ consolidationType: "standalone", currency: "USD" })],
      cashFlows: [makeCf({ currency: "INR" })],
      industryClass: "industrial",
      spotPrice: 25,
      marketCap: 2000,
      quoteCurrency: "EUR",
    });
    const mixedMap = new Map(mixedRatios.map((r) => [r.id, r]));
    assert.equal(mixedMap.get("roe")!.value, null);
    assert.ok(mixedMap.get("roe")!.notApplicableReason?.includes("Consolidation scope"));
    assert.equal(mixedMap.get("ocf_margin")!.value, null);
    assert.ok(mixedMap.get("ocf_margin")!.notApplicableReason?.includes("Currency mismatch"));
    assert.equal(mixedMap.get("pe")!.value, null);

    // 3. Quarterly mode without 4Q TTM must withhold trailing P/E / ROE / Asset Turnover; with 4Q TTM must use TTM
    const qNoTtm = computeFinancialRatios({
      incomeStatements: [makeInc({ periodType: "quarterly", fiscalPeriod: "Q4", label: "Q4 25", dilutedEps: 0.5, netIncome: 37 })],
      balanceSheets: [makeBs({ periodType: "quarterly", fiscalPeriod: "Q4", label: "Q4 25" })],
      cashFlows: [makeCf({ periodType: "quarterly", fiscalPeriod: "Q4", label: "Q4 25" })],
      industryClass: "industrial",
      spotPrice: 39,
      marketCap: 3000,
      trailingTtm: null,
    });
    const qNoTtmMap = new Map(qNoTtm.map((r) => [r.id, r]));
    assert.equal(qNoTtmMap.get("pe")!.value, null);
    assert.equal(qNoTtmMap.get("roe")!.value, null);
    assert.ok(Math.abs((qNoTtmMap.get("gross_margin")!.value ?? 0) - 0.4) < 1e-9); // In-quarter margin valid

    const qDates = ["2025-12-31", "2025-09-30", "2025-06-30", "2025-03-31"];
    const qIncs = qDates.map((d, i) =>
      makeInc({
        periodKey: d,
        reportDate: d,
        fiscalPeriod: `Q${4 - i}`,
        label: `Q${4 - i} 25`,
        periodType: "quarterly",
        periodDurationDays: 91,
        revenue: 250,
        netIncome: 36,
        dilutedEps: 0.5,
      })
    );
    const qBs = makeBs({ periodType: "quarterly", fiscalPeriod: "Q4", label: "Q4 25" });
    const qCfs = qDates.map((d, i) =>
      makeCf({
        periodKey: d,
        reportDate: d,
        fiscalPeriod: `Q${4 - i}`,
        label: `Q${4 - i} 25`,
        periodType: "quarterly",
        periodDurationDays: 91,
        operatingCashFlow: 50,
        freeCashFlow: 40,
      })
    );
    const ttmBundle = buildTtmStatements({
      quarterlyIncome: qIncs,
      quarterlyBalance: [qBs],
      quarterlyCashFlow: qCfs,
    });
    const qWithTtm = computeFinancialRatios({
      incomeStatements: qIncs,
      balanceSheets: [qBs],
      cashFlows: qCfs,
      industryClass: "industrial",
      spotPrice: 40,
      marketCap: 3000,
      trailingTtm: ttmBundle,
    });
    const qTtmMap = new Map(qWithTtm.map((r) => [r.id, r]));
    assert.equal(qTtmMap.get("eps")!.value, 2.0); // 4 * 0.50
    assert.equal(qTtmMap.get("pe")!.value, 20); // 40 / 2.0
    assert.equal(qTtmMap.get("pe")!.periodBasis, "ttm");
  });

  it("evaluates reproducible data quality scores cleanly without inflating incomplete or broken datasets", () => {
    const fixedNow = Date.parse("2026-12-13T12:00:00.000Z");
    const fixedIso = "2026-12-13T12:00:00.000Z";
    const inc = [makeInc()];
    const bs = [makeBs()];
    const cf = [makeCf()];
    const validation = validateFinancialStatements({
      incomeStatements: inc,
      balanceSheets: bs,
      cashFlows: cf,
      industryClass: "industrial",
    });
    const { ledger: _unused, freshness } = buildEvidenceLedger({
      ticker: "AAPL",
      exchange: "NASDAQ",
      currency: "USD",
      spotPrice: 230,
      priceSource: "TradingView Live Quote",
      marketQuoteRetrievedAt: "2026-12-13T11:50:00.000Z",
      fundamentalRetrievedAt: "2026-12-13T10:00:00.000Z",
      incomeStatements: inc,
      balanceSheets: bs,
      cashFlows: cf,
      dcfInputs: {
        available: true,
        reportingPeriod: "FY2025",
        currency: "USD",
        sourceProvider: "FMP + SEC EDGAR Verified",
        baseRevenue: 1000,
        operatingMarginPct: 20,
        daPctOfRevenue: 5,
        capexPctOfRevenue: 5,
        workingCapitalPctOfRevenue: 1,
        effectiveTaxRatePct: 20,
        totalDebt: 300,
        cashAndEquivalents: 150,
        netDebt: 150,
        dilutedShares: 74,
      },
      validation,
    });
    void _unused;

    const q1 = evaluateDataQuality({
      incomeStatements: inc,
      balanceSheets: bs,
      cashFlows: cf,
      industryClass: "industrial",
      statementProvider: "FMP + SEC EDGAR Verified",
      freshness,
      validation,
      discrepancies: [],
      spotPrice: 230,
      evaluatedAt: fixedIso,
      referenceTimeMs: fixedNow,
    });
    const q2 = evaluateDataQuality({
      incomeStatements: inc,
      balanceSheets: bs,
      cashFlows: cf,
      industryClass: "industrial",
      statementProvider: "FMP + SEC EDGAR Verified",
      freshness,
      validation,
      discrepancies: [],
      spotPrice: 230,
      evaluatedAt: fixedIso,
      referenceTimeMs: fixedNow,
    });

    assert.deepEqual(q1, q2); // 100% reproducible
    assert.equal(q1.dimensions.length, 8);
    assert.ok(q1.overallScore >= 75 && q1.dataCoveragePct === 100);

    // Empty unavailable dataset must score 0 Grade F
    const emptyQ = evaluateDataQuality({
      incomeStatements: [],
      balanceSheets: [],
      cashFlows: [],
      industryClass: "industrial",
      statementProvider: "Unavailable",
      freshness: { ...freshness, latestReportDate: null },
      validation: { passed: true, checkedPeriods: 0, errorCount: 0, warningCount: 0, issues: [] },
      discrepancies: [],
      spotPrice: null,
      evaluatedAt: fixedIso,
      referenceTimeMs: fixedNow,
    });
    assert.equal(emptyQ.overallScore, 0);
    assert.equal(emptyQ.grade, "F");

    // Incomplete BS + accounting error + cross-provider discrepancies must degrade score meaningfully
    const brokenQ = evaluateDataQuality({
      incomeStatements: [makeInc({ grossProfit: null, ebit: null, dilutedEps: null })],
      balanceSheets: [],
      cashFlows: [],
      industryClass: "industrial",
      statementProvider: "Yahoo Fundamentals Timeseries",
      freshness,
      validation: {
        passed: false,
        checkedPeriods: 1,
        errorCount: 1,
        warningCount: 2,
        issues: [
          {
            id: "curr-income",
            severity: "error",
            statement: "income",
            periodLabel: "FY2025",
            message: "Mixed currencies",
          },
        ],
      },
      discrepancies: [
        {
          id: "cross-rev-2025",
          severity: "warning",
          statement: "cross_provider",
          periodLabel: "FY2025",
          message: "Revenue mismatch >15%",
        },
      ],
      spotPrice: null,
      evaluatedAt: fixedIso,
      referenceTimeMs: fixedNow,
    });
    assert.ok(brokenQ.overallScore <= 54);
    assert.ok(brokenQ.errors.length >= 1);
  });

  it("exposes ratios, ratio provenance, and dataQuality score via GET /api/financials/[symbol]/ratios", async () => {
    setEnv({
      FMP_API_KEY: "test_fmp_key",
      UPSTASH_REDIS_REST_URL: undefined,
      UPSTASH_REDIS_REST_TOKEN: undefined,
      MARKTICKR_IP_HASH_SALT: undefined,
    });

    globalThis.fetch = async (input) => {
      const u = String(input);
      if (u.includes("financialmodelingprep.com/stable/profile")) {
        return new Response(
          JSON.stringify([
            { symbol: "NVDA", companyName: "NVIDIA Corp", exchange: "NASDAQ", sector: "Technology", industry: "Semiconductors", currency: "USD", marketCap: 3e12, price: 120 },
          ]),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      if (u.includes("financialmodelingprep.com/stable/income-statement")) {
        return new Response(
          JSON.stringify([
            { date: "2026-01-25", fiscalYear: "2026", period: "FY", reportedCurrency: "USD", revenue: 130e9, costOfRevenue: 32e9, grossProfit: 98e9, operatingIncome: 82e9, ebitda: 84e9, interestExpense: 0.2e9, incomeBeforeTax: 84e9, incomeTaxExpense: 11e9, netIncome: 73e9, eps: 3.0, epsDiluted: 2.95, weightedAverageShsOutDil: 24.7e9 },
            { date: "2025-01-26", fiscalYear: "2025", period: "FY", reportedCurrency: "USD", revenue: 61e9, costOfRevenue: 17e9, grossProfit: 44e9, operatingIncome: 33e9, ebitda: 34e9, incomeBeforeTax: 33e9, incomeTaxExpense: 4e9, netIncome: 30e9, epsDiluted: 1.2 },
          ]),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      if (u.includes("financialmodelingprep.com/stable/balance-sheet-statement")) {
        return new Response(
          JSON.stringify([
            { date: "2026-01-25", fiscalYear: "2026", period: "FY", reportedCurrency: "USD", cashAndCashEquivalents: 43e9, netReceivables: 23e9, inventory: 10e9, totalCurrentAssets: 80e9, totalAssets: 111e9, accountPayables: 6e9, totalCurrentLiabilities: 18e9, totalDebt: 10e9, netDebt: -33e9, totalLiabilities: 32e9, totalStockholdersEquity: 79e9 },
            { date: "2025-01-26", fiscalYear: "2025", period: "FY", reportedCurrency: "USD", cashAndCashEquivalents: 26e9, netReceivables: 10e9, inventory: 5e9, totalCurrentAssets: 44e9, totalAssets: 66e9, accountPayables: 3e9, totalCurrentLiabilities: 11e9, totalDebt: 11e9, totalLiabilities: 23e9, totalStockholdersEquity: 43e9 },
          ]),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      if (u.includes("financialmodelingprep.com/stable/cash-flow-statement")) {
        return new Response(
          JSON.stringify([
            { date: "2026-01-25", fiscalYear: "2026", period: "FY", reportedCurrency: "USD", netIncome: 73e9, operatingCashFlow: 64e9, capitalExpenditure: -3e9, investingCashFlow: -20e9, dividendsPaid: -0.8e9, financingCashFlow: -40e9, freeCashFlow: 61e9 },
          ]),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      if (u.includes("scanner.tradingview.com/global/scan")) {
        return new Response(
          JSON.stringify({ data: [{ s: "NASDAQ:NVDA", d: ["NVIDIA Corp", "NASDAQ", 120, 118, 122, 117, 1e7, 1.5, 4, 130, 90, 110, "USD", "Technology", 3e12] }] }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      return new Response("{}", { status: 404 });
    };

    const res = await ratiosGet(
      new Request("http://localhost:3000/api/financials/NASDAQ:NVDA/ratios"),
      { params: Promise.resolve({ symbol: "NASDAQ:NVDA" }) }
    );
    assert.equal(res.status, 200);
    const json = (await res.json()) as {
      ok: boolean;
      ratios: Array<{ id: string; value: number | null; computedAt?: string; inputs?: unknown[]; category: string }>;
      dataQuality: { overallScore: number; grade: string; dimensions: unknown[] } | null;
      evidenceLedger: unknown[];
    };

    assert.equal(json.ok, true);
    assert.equal(json.ratios.length, 32);
    assert.ok(json.ratios.some((r) => r.id === "roic" && r.value !== null));
    assert.ok(json.ratios.some((r) => r.id === "cash_conversion" && r.category === "Cash Flow"));
    assert.ok(json.ratios.every((r) => Boolean(r.computedAt)));
    assert.ok(json.dataQuality && json.dataQuality.overallScore > 60 && json.dataQuality.dimensions.length === 8);
    assert.ok(json.evidenceLedger.length > 0);
  });

  it("preserves negative capex reversals in derived FCF, aligns P/E inputs, flags stale statement caches, and separates definition differences", () => {
    // 1. Negative capex reversal + derived FCF basis + P/E Market Cap fallback inputs
    const revRatios = computeFinancialRatios({
      incomeStatements: [
        makeInc({
          basicEps: null,
          dilutedEps: null,
          dilutedSharesOutstanding: null,
          netIncome: 200,
        }),
      ],
      balanceSheets: [makeBs()],
      cashFlows: [
        makeCf({
          operatingCashFlow: 60,
          capitalExpenditure: -10, // asset disposal credit/reversal
          freeCashFlow: null,
        }),
      ],
      industryClass: "industrial",
      spotPrice: 50,
      marketCap: 2400,
    });
    const byId = new Map(revRatios.map((r) => [r.id, r]));
    assert.equal(byId.get("fcf")!.value, 70); // 60 - (-10) = 70 (NOT 50)
    assert.equal(byId.get("fcf")!.basis, "derived");
    assert.equal(byId.get("fcf_margin")!.inputs?.[0]?.basis, "derived");
    assert.equal(byId.get("pe")!.value, 12); // 2400 / 200 = 12
    assert.ok(byId.get("pe")!.inputs?.some((i) => i.field === "marketCap"));
    assert.ok(byId.get("pe")!.inputs?.some((i) => i.field === "netIncome"));

    // 2. Stale fundamental cache timestamp (>7d) degrades Freshness dimension; definition difference keeps cross-source score healthy
    const fixedNow = Date.parse("2026-12-13T12:00:00.000Z");
    const staleCacheQ = evaluateDataQuality({
      incomeStatements: [makeInc()],
      balanceSheets: [makeBs()],
      cashFlows: [makeCf()],
      industryClass: "financial_institution",
      statementProvider: "FMP + SEC EDGAR Verified",
      freshness: {
        marketQuoteRetrievedAt: "2026-12-13T11:55:00.000Z",
        marketQuoteSource: "TradingView Live Quote",
        fundamentalRetrievedAt: "2026-12-01T00:00:00.000Z", // 12+ days old cached retrieval
        fundamentalSource: "FMP + SEC EDGAR Verified",
        latestReportDate: "2025-12-31",
        latestFilingDate: "2026-02-01",
      },
      validation: { passed: true, checkedPeriods: 1, errorCount: 0, warningCount: 0, issues: [] },
      discrepancies: [
        {
          id: "cross-rev-2025",
          severity: "info",
          statement: "cross_provider",
          periodLabel: "FY2025",
          message: "Bank gross vs SEC net interest revenue presentation difference",
        },
      ],
      spotPrice: 150,
      evaluatedAt: "2026-12-13T12:00:00.000Z",
      referenceTimeMs: fixedNow,
    });
    const freshDim = staleCacheQ.dimensions.find((d) => d.id === "freshness")!;
    const crossDim = staleCacheQ.dimensions.find((d) => d.id === "cross_provider_agreement")!;
    assert.ok(freshDim.score <= 60);
    assert.ok(staleCacheQ.warnings.some((w) => w.includes("exceeds 7 days")));
    assert.ok(crossDim.score >= 88);
  });
});
