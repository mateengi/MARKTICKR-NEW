import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { GET as balanceGet } from "../../../app/api/financials/[symbol]/balance-sheet/route";
import { GET as cashFlowGet } from "../../../app/api/financials/[symbol]/cash-flow/route";
import { GET as incomeGet } from "../../../app/api/financials/[symbol]/income/route";
import { resetRateLimitStateForTests } from "../../security/rateLimit";
import { resetRedisClientForTests } from "../../security/redis";
import { resetIpHashStateForTests } from "../../security/requestIp";
import {
  getCompanyFinancialIntelligence,
  resetOrchestratorCachesForTests,
} from "../orchestrator";
import {
  buildPeriodBoundary,
  deriveStandaloneQ4Bundles,
  isSequentialQuarterlySequence,
  normalizeFiscalPeriod,
} from "../periods";
import { fetchIndiaStatementsBundle } from "../providers/indiaStatements";
import { fetchSecEdgarBundle, resetSecCacheForTests } from "../providers/secEdgar";
import { buildTtmStatements } from "../ratios";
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
    sourceProvider: "SEC EDGAR XBRL",
    retrievedAt: "2026-03-01T00:00:00.000Z",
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
    otherIncomeExpense: 10,
    incomeBeforeTax: 190,
    incomeTax: 40,
    netIncome: 150,
    basicEps: 2.0,
    dilutedEps: 1.95,
    basicSharesOutstanding: 75,
    dilutedSharesOutstanding: 77,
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
    periodStartDate: "2025-01-01",
    periodEndDate: "2025-12-31",
    fiscalYearEnd: "12-31",
    accountingStandard: "US-GAAP",
    filingDate: "2026-02-01",
    acceptedDate: null,
    currency: "USD",
    reportedUnit: "USD",
    classification: "standardized",
    restated: false,
    sourceProvider: "SEC EDGAR XBRL",
    retrievedAt: "2026-03-01T00:00:00.000Z",
    cashAndCashEquivalents: 150,
    shortTermInvestments: 50,
    accountsReceivable: 120,
    inventory: 80,
    otherCurrentAssets: 25,
    currentAssets: 425,
    propertyPlantEquipment: 400,
    goodwill: 100,
    intangibleAssets: 45,
    otherNonCurrentAssets: 30,
    totalAssets: 1000,
    accountsPayable: 90,
    shortTermDebt: 40,
    longTermDebt: 260,
    leaseLiabilities: 30,
    otherCurrentLiabilities: 70,
    otherNonCurrentLiabilities: 10,
    currentLiabilities: 200,
    totalLiabilities: 500,
    shareholdersEquity: 500,
    retainedEarnings: 350,
    totalLiabilitiesAndEquity: 1000,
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
    sourceProvider: "SEC EDGAR XBRL",
    retrievedAt: "2026-03-01T00:00:00.000Z",
    netIncome: 150,
    depreciationAndAmortization: 50,
    stockBasedCompensation: 20,
    deferredTaxes: 5,
    changesInWorkingCapital: -15,
    operatingCashFlow: 210,
    capitalExpenditure: 60,
    acquisitions: 0,
    investingCashFlow: -60,
    debtIssued: 0,
    debtRepaid: 20,
    equityIssued: 10,
    dividendsPaid: 30,
    shareBuybacks: 40,
    financingCashFlow: -80,
    netChangeInCash: 70,
    freeCashFlow: 150,
    beginningCash: 80,
    endingCash: 150,
    ...overrides,
  };
}

describe("Phase 2 Milestone 2 — Normalized Financial Statements, Provenance, Periods & Validation", () => {
  it("normalizes Indian March FY, Apple September FY, and Calendar December FY conventions accurately", () => {
    const inQ1 = normalizeFiscalPeriod({
      endIso: "2025-06-30",
      periodType: "quarterly",
      fiscalYearEnd: "03-31",
    });
    assert.equal(inQ1.fiscalPeriod, "Q1");
    assert.equal(inQ1.fiscalYear, 2026);
    assert.equal(inQ1.calendarYear, 2025);

    const aaplQ1 = normalizeFiscalPeriod({
      endIso: "2024-12-28",
      periodType: "quarterly",
      fiscalYearEnd: "09-28",
    });
    assert.equal(aaplQ1.fiscalPeriod, "Q1");
    assert.equal(aaplQ1.fiscalYear, 2025);

    const decFy = normalizeFiscalPeriod({
      endIso: "2025-12-31",
      periodType: "annual",
      fiscalYearEnd: "12-31",
    });
    assert.equal(decFy.fiscalPeriod, "FY");
    assert.equal(decFy.fiscalYear, 2025);
    assert.equal(decFy.label, "FY2025");

    const boundary = buildPeriodBoundary("2025-03-31", "annual", "2024-04-01");
    assert.equal(boundary.periodStartDate, "2024-04-01");
    assert.equal(boundary.periodEndDate, "2025-03-31");
    assert.equal(boundary.periodDurationDays, 365);
  });

  it("derives standalone Q4 strictly when FY + Q1..Q3 align and refuses when a quarter or currency breaks", () => {
    const fy = makeInc({
      periodKey: "2025-12-31",
      reportDate: "2025-12-31",
      label: "FY2025",
      revenue: 1000,
      netIncome: 150,
      dilutedEps: 2.0,
    });
    const q3 = makeInc({
      periodKey: "2025-09-30",
      reportDate: "2025-09-30",
      periodType: "quarterly",
      fiscalPeriod: "Q3",
      label: "Q3 FY25 (2025-09)",
      periodDurationDays: 92,
      revenue: 240,
      netIncome: 35,
    });
    const q2 = makeInc({
      periodKey: "2025-06-30",
      reportDate: "2025-06-30",
      periodType: "quarterly",
      fiscalPeriod: "Q2",
      label: "Q2 FY25 (2025-06)",
      periodDurationDays: 91,
      revenue: 230,
      netIncome: 30,
    });
    const q1 = makeInc({
      periodKey: "2025-03-31",
      reportDate: "2025-03-31",
      periodType: "quarterly",
      fiscalPeriod: "Q1",
      label: "Q1 FY25 (2025-03)",
      periodDurationDays: 90,
      revenue: 210,
      netIncome: 25,
    });

    const derived = deriveStandaloneQ4Bundles({
      annualIncome: [fy],
      annualBalance: [makeBs()],
      annualCashFlow: [makeCf({ operatingCashFlow: 200, netIncome: 150 })],
      quarterlyIncome: [q3, q2, q1],
      quarterlyBalance: [],
      quarterlyCashFlow: [
        makeCf({
          periodKey: "2025-09-30",
          reportDate: "2025-09-30",
          periodType: "quarterly",
          fiscalPeriod: "Q3",
          label: "Q3",
          periodDurationDays: 92,
          operatingCashFlow: 50,
          netIncome: 35,
        }),
        makeCf({
          periodKey: "2025-06-30",
          reportDate: "2025-06-30",
          periodType: "quarterly",
          fiscalPeriod: "Q2",
          label: "Q2",
          periodDurationDays: 91,
          operatingCashFlow: 45,
          netIncome: 30,
        }),
        makeCf({
          periodKey: "2025-03-31",
          reportDate: "2025-03-31",
          periodType: "quarterly",
          fiscalPeriod: "Q1",
          label: "Q1",
          periodDurationDays: 90,
          operatingCashFlow: 40,
          netIncome: 25,
        }),
      ],
      fiscalYearEnd: "12-31",
    });

    assert.equal(derived.derivedIncome.length, 1);
    assert.equal(derived.derivedIncome[0].classification, "derived_q4");
    assert.equal(derived.derivedIncome[0].fiscalPeriod, "Q4");
    assert.equal(derived.derivedIncome[0].revenue, 320); // 1000 - (210 + 230 + 240)
    assert.equal(derived.derivedIncome[0].netIncome, 60); // 150 - (25 + 30 + 35)
    assert.equal(derived.derivedIncome[0].fieldProvenance?.revenue?.isDerived, true);
    assert.ok(derived.derivedIncome[0].fieldProvenance?.revenue?.derivationFormula?.includes("FY2025"));
    assert.equal(derived.derivedBalance.length, 1);
    assert.equal(derived.derivedCashFlow[0]?.operatingCashFlow, 65);

    // Missing Q2 must refuse Q4 derivation
    const missingQuarter = deriveStandaloneQ4Bundles({
      annualIncome: [fy],
      annualBalance: [],
      annualCashFlow: [],
      quarterlyIncome: [q3, q1],
      quarterlyBalance: [],
      quarterlyCashFlow: [],
    });
    assert.equal(missingQuarter.derivedIncome.length, 0);

    // Currency mismatch must refuse Q4 derivation
    const mixedCurr = deriveStandaloneQ4Bundles({
      annualIncome: [fy],
      annualBalance: [],
      annualCashFlow: [],
      quarterlyIncome: [q3, { ...q2, currency: "EUR" }, q1],
      quarterlyBalance: [],
      quarterlyCashFlow: [],
    });
    assert.equal(mixedCurr.derivedIncome.length, 0);

    // Cumulative YTD (>125d) must refuse Q4 derivation
    const ytdMixed = deriveStandaloneQ4Bundles({
      annualIncome: [fy],
      annualBalance: [],
      annualCashFlow: [],
      quarterlyIncome: [{ ...q3, periodDurationDays: 273 }, q2, q1],
      quarterlyBalance: [],
      quarterlyCashFlow: [],
    });
    assert.equal(ytdMixed.derivedIncome.length, 0);
  });

  it("filters cumulative 6M/9M 10-Q frames in SEC EDGAR while keeping discrete 3M quarters, GAAP+IFRS fields, and derived Q4", async () => {
    globalThis.fetch = async (input) => {
      const u = String(input);
      if (u.includes("company_tickers_exchange.json")) {
        return new Response(
          JSON.stringify({
            fields: ["cik", "name", "ticker", "exchange"],
            data: [[999001, "Acme Precision Corp", "ACME", "NASDAQ"]],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      if (u.includes("submissions/CIK0000999001.json")) {
        return new Response(
          JSON.stringify({
            cik: "0000999001",
            name: "Acme Precision Corp",
            fiscalYearEnd: "1231",
            sicDescription: "Semiconductors",
            tickers: ["ACME"],
            exchanges: ["NASDAQ"],
            recent: { form: [] },
            filings: { recent: { form: ["10-K", "10-Q"] } },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      if (u.includes("api/xbrl/companyfacts/CIK0000999001.json")) {
        return new Response(
          JSON.stringify({
            entityName: "Acme Precision Corp",
            facts: {
              "us-gaap": {
                RevenueFromContractWithCustomerExcludingAssessedTax: {
                  units: {
                    USD: [
                      // Discrete 10-Q frames
                      { start: "2025-01-01", end: "2025-03-31", val: 100e6, form: "10-Q", fp: "Q1", fy: 2025, filed: "2025-05-01" },
                      { start: "2025-04-01", end: "2025-06-30", val: 110e6, form: "10-Q", fp: "Q2", fy: 2025, filed: "2025-08-01" },
                      // Cumulative 6M frame on same Q2 end date with larger YTD number (must be ignored!)
                      { start: "2025-01-01", end: "2025-06-30", val: 210e6, form: "10-Q", fp: "Q2", fy: 2025, filed: "2025-08-01" },
                      { start: "2025-07-01", end: "2025-09-30", val: 120e6, form: "10-Q", fp: "Q3", fy: 2025, filed: "2025-11-01" },
                      // Cumulative 9M frame on same Q3 end date (must be ignored!)
                      { start: "2025-01-01", end: "2025-09-30", val: 330e6, form: "10-Q", fp: "Q3", fy: 2025, filed: "2025-11-01" },
                      // 10-K full year
                      { start: "2025-01-01", end: "2025-12-31", val: 470e6, form: "10-K", fp: "FY", fy: 2025, filed: "2026-02-15" },
                    ],
                  },
                },
                NetIncomeLoss: {
                  units: {
                    USD: [
                      { start: "2025-01-01", end: "2025-03-31", val: 20e6, form: "10-Q", fp: "Q1", fy: 2025, filed: "2025-05-01" },
                      { start: "2025-04-01", end: "2025-06-30", val: 22e6, form: "10-Q", fp: "Q2", fy: 2025, filed: "2025-08-01" },
                      { start: "2025-07-01", end: "2025-09-30", val: 25e6, form: "10-Q", fp: "Q3", fy: 2025, filed: "2025-11-01" },
                      { start: "2025-01-01", end: "2025-12-31", val: 100e6, form: "10-K", fp: "FY", fy: 2025, filed: "2026-02-15" },
                    ],
                  },
                },
                Assets: {
                  units: {
                    USD: [
                      { end: "2025-03-31", val: 280e6, form: "10-Q", fp: "Q1", fy: 2025, filed: "2025-05-01" },
                      { end: "2025-06-30", val: 285e6, form: "10-Q", fp: "Q2", fy: 2025, filed: "2025-08-01" },
                      { end: "2025-09-30", val: 292e6, form: "10-Q", fp: "Q3", fy: 2025, filed: "2025-11-01" },
                      { end: "2025-12-31", val: 300e6, form: "10-K", fp: "FY", fy: 2025, filed: "2026-02-15" },
                    ],
                  },
                },
                PropertyPlantAndEquipmentNet: {
                  units: {
                    USD: [
                      { end: "2025-03-31", val: 80e6, form: "10-Q", fp: "Q1", fy: 2025, filed: "2025-05-01" },
                      { end: "2025-06-30", val: 82e6, form: "10-Q", fp: "Q2", fy: 2025, filed: "2025-08-01" },
                      { end: "2025-09-30", val: 85e6, form: "10-Q", fp: "Q3", fy: 2025, filed: "2025-11-01" },
                      { end: "2025-12-31", val: 90e6, form: "10-K", fp: "FY", fy: 2025, filed: "2026-02-15" },
                    ],
                  },
                },
                Goodwill: {
                  units: {
                    USD: [{ end: "2025-12-31", val: 50e6, form: "10-K", fp: "FY", fy: 2025, filed: "2026-02-15" }],
                  },
                },
                ShareBasedCompensation: {
                  units: {
                    USD: [
                      { start: "2025-01-01", end: "2025-03-31", val: 4e6, form: "10-Q", fp: "Q1", fy: 2025, filed: "2025-05-01" },
                      { start: "2025-04-01", end: "2025-06-30", val: 4e6, form: "10-Q", fp: "Q2", fy: 2025, filed: "2025-08-01" },
                      { start: "2025-07-01", end: "2025-09-30", val: 4e6, form: "10-Q", fp: "Q3", fy: 2025, filed: "2025-11-01" },
                      { start: "2025-01-01", end: "2025-12-31", val: 18e6, form: "10-K", fp: "FY", fy: 2025, filed: "2026-02-15" },
                    ],
                  },
                },
                NetCashProvidedByUsedInOperatingActivities: {
                  units: {
                    USD: [
                      { start: "2025-01-01", end: "2025-03-31", val: 30e6, form: "10-Q", fp: "Q1", fy: 2025, filed: "2025-05-01" },
                      { start: "2025-04-01", end: "2025-06-30", val: 32e6, form: "10-Q", fp: "Q2", fy: 2025, filed: "2025-08-01" },
                      { start: "2025-07-01", end: "2025-09-30", val: 35e6, form: "10-Q", fp: "Q3", fy: 2025, filed: "2025-11-01" },
                      { start: "2025-01-01", end: "2025-12-31", val: 140e6, form: "10-K", fp: "FY", fy: 2025, filed: "2026-02-15" },
                    ],
                  },
                },
              },
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      return new Response("{}", { status: 404 });
    };

    const annual = await fetchSecEdgarBundle("ACME", "annual", 5, "NASDAQ");
    assert.ok(annual);
    assert.equal(annual.incomeStatements.length, 1);
    assert.equal(annual.balanceSheets[0]?.propertyPlantEquipment, 90e6);
    assert.equal(annual.balanceSheets[0]?.goodwill, 50e6);
    assert.equal(annual.balanceSheets[0]?.inventory, null); // Unreported remains strictly null
    assert.equal(annual.cashFlows[0]?.stockBasedCompensation, 18e6);
    assert.equal(
      annual.incomeStatements[0]?.fieldProvenance?.revenue?.sourceConcept,
      "RevenueFromContractWithCustomerExcludingAssessedTax"
    );

    const quarterly = await fetchSecEdgarBundle("ACME", "quarterly", 5, "NASDAQ");
    assert.ok(quarterly);
    // Should contain discrete Q3, Q2, Q1 PLUS derived Q4 (470 - 330 = 140M)!
    assert.equal(quarterly.incomeStatements.length, 4);
    const q4 = quarterly.incomeStatements.find((r) => r.fiscalPeriod === "Q4");
    const q3 = quarterly.incomeStatements.find((r) => r.reportDate === "2025-09-30");
    const q2 = quarterly.incomeStatements.find((r) => r.reportDate === "2025-06-30");
    assert.ok(q4);
    assert.equal(q4.classification, "derived_q4");
    assert.equal(q4.revenue, 140e6);
    assert.equal(q3?.revenue, 120e6); // NOT 330M cumulative 9M!
    assert.equal(q2?.revenue, 110e6); // NOT 210M cumulative 6M!
  });

  it("preserves Screener INR Crores provenance, flags Multi-Provider blending, leaves missing Yahoo BS null, and records India discrepancies", async () => {
    setEnv({ UPSTASH_REDIS_REST_URL: undefined, UPSTASH_REDIS_REST_TOKEN: undefined });

    globalThis.fetch = async (input) => {
      const u = String(input);
      if (u.includes("screener.in/company/RELIANCE") || u.includes("screener.in/company/500325")) {
        return new Response(
          `<html><body data-company-id="2726">
            <h1>Reliance Industries Ltd</h1>
            <a href="https://www.bseindia.com/stock-share-price/reliance/RELIANCE/500325/">BSE: 500325</a>
            <section id="profit-loss"><table>
              <thead><tr><th></th><th>Mar 2025</th></tr></thead>
              <tbody>
                <tr><td>Sales</td><td>900,000</td></tr>
                <tr><td>Operating Profit</td><td>160,000</td></tr>
                <tr><td>Depreciation</td><td>40,000</td></tr>
                <tr><td>Interest</td><td>20,000</td></tr>
                <tr><td>Other Income</td><td>15,000</td></tr>
                <tr><td>Profit before tax</td><td>115,000</td></tr>
                <tr><td>Tax %</td><td>25%</td></tr>
                <tr><td>Net Profit</td><td>86,250</td></tr>
                <tr><td>EPS in Rs</td><td>63.5</td></tr>
              </tbody>
            </table></section>
            <section id="balance-sheet"><table>
              <thead><tr><th></th><th>Mar 2025</th></tr></thead>
              <tbody>
                <tr><td>Equity Capital</td><td>6,766</td></tr>
                <tr><td>Reserves</td><td>700,000</td></tr>
                <tr><td>Borrowings</td><td>300,000</td></tr>
                <tr><td>Other Liabilities</td><td>500,000</td></tr>
                <tr><td>Total Liabilities</td><td>1,506,766</td></tr>
                <tr><td>Fixed Assets</td><td>850,000</td></tr>
                <tr><td>Total Assets</td><td>1,506,766</td></tr>
              </tbody>
            </table></section>
            <section id="cash-flow"><table>
              <thead><tr><th></th><th>Mar 2025</th></tr></thead>
              <tbody>
                <tr><td>Cash from Operating Activity</td><td>155,000</td></tr>
                <tr><td>Cash from Investing Activity</td><td>-90,000</td></tr>
                <tr><td>Cash from Financing Activity</td><td>-45,000</td></tr>
                <tr><td>Net Cash Flow</td><td>20,000</td></tr>
              </tbody>
            </table></section>
          </body></html>`,
          { status: 200, headers: { "Content-Type": "text/html" } }
        );
      }
      if (u.includes("fundamentals-timeseries/v1/finance/timeseries/RELIANCE.BO")) {
        const ts = Math.floor(Date.parse("2025-03-31T00:00:00Z") / 1000);
        return new Response(
          JSON.stringify({
            timeseries: {
              result: [
                {
                  meta: { type: ["annualTotalRevenue"] },
                  annualTotalRevenue: [{ asOfDate: "2025-03-31", timestamp: ts, reportedValue: { raw: 9500000000000 } }], // 950,000 Cr vs Screener 900,000 Cr (>5% conflict!)
                },
                {
                  meta: { type: ["annualCostOfRevenue"] },
                  annualCostOfRevenue: [{ asOfDate: "2025-03-31", timestamp: ts, reportedValue: { raw: 6000000000000 } }],
                },
                {
                  meta: { type: ["annualNetPPE"] },
                  annualNetPPE: [{ asOfDate: "2025-03-31", timestamp: ts, reportedValue: { raw: 8500000000000 } }],
                },
                {
                  meta: { type: ["annualOperatingCashFlow"] },
                  annualOperatingCashFlow: [{ asOfDate: "2025-03-31", timestamp: ts, reportedValue: { raw: 1550000000000 } }],
                },
                {
                  meta: { type: ["annualStockBasedCompensation"] },
                  annualStockBasedCompensation: [{ asOfDate: "2025-03-31", timestamp: ts, reportedValue: { raw: 12000000000 } }],
                },
              ],
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      return new Response("{}", { status: 404 });
    };

    const india = await fetchIndiaStatementsBundle("500325.BO", "annual", "5y");
    assert.ok(india);
    assert.equal(india.accountingStandard, "IND-AS");
    assert.equal(india.incomeStatements[0].reportedUnit, "INR Crores");
    assert.ok(india.incomeStatements[0].sourceProvider.includes("Multi-Provider"));
    assert.ok(india.incomeStatements[0].fieldProvenance?.revenue?.provider.startsWith("Screener.in"));
    assert.equal(india.incomeStatements[0].fieldProvenance?.revenue?.originalUnit, "INR Crores");
    assert.equal(india.incomeStatements[0].fieldProvenance?.revenue?.reportedValue, 900000);
    assert.equal(india.incomeStatements[0].fieldProvenance?.revenue?.normalizedValue, 9e12);
    assert.equal(india.cashFlows[0].stockBasedCompensation, 12e9);
    assert.ok(
      india.cashFlows[0].fieldProvenance?.stockBasedCompensation?.provider.includes("Yahoo")
    );
    // Missing Balance Sheet currentLiabilities in Screener & Yahoo must remain null (never coerced to 0)
    assert.equal(india.balanceSheets[0].currentLiabilities, null);
    assert.ok((india.discrepancies?.length ?? 0) >= 1);
    assert.equal(india.discrepancies?.[0]?.statement, "cross_provider");
  });

  it("enforces sequential non-duplicate discrete quarterly constraints on TTM derivation", () => {
    const validQuarters = [
      makeInc({ periodKey: "2025-12-31", reportDate: "2025-12-31", fiscalPeriod: "Q4", label: "Q4 25", periodType: "quarterly", periodDurationDays: 92 }),
      makeInc({ periodKey: "2025-09-30", reportDate: "2025-09-30", fiscalPeriod: "Q3", label: "Q3 25", periodType: "quarterly", periodDurationDays: 92 }),
      makeInc({ periodKey: "2025-06-30", reportDate: "2025-06-30", fiscalPeriod: "Q2", label: "Q2 25", periodType: "quarterly", periodDurationDays: 91 }),
      makeInc({ periodKey: "2025-03-31", reportDate: "2025-03-31", fiscalPeriod: "Q1", label: "Q1 25", periodType: "quarterly", periodDurationDays: 90 }),
    ];
    assert.equal(isSequentialQuarterlySequence(validQuarters).valid, true);
    const okTtm = buildTtmStatements({
      quarterlyIncome: validQuarters,
      quarterlyBalance: [makeBs({ periodType: "quarterly" })],
      quarterlyCashFlow: [
        makeCf({ periodKey: "2025-12-31", reportDate: "2025-12-31", fiscalPeriod: "Q4", periodType: "quarterly", periodDurationDays: 92 }),
        makeCf({ periodKey: "2025-09-30", reportDate: "2025-09-30", fiscalPeriod: "Q3", periodType: "quarterly", periodDurationDays: 92 }),
        makeCf({ periodKey: "2025-06-30", reportDate: "2025-06-30", fiscalPeriod: "Q2", periodType: "quarterly", periodDurationDays: 91 }),
        makeCf({ periodKey: "2025-03-31", reportDate: "2025-03-31", fiscalPeriod: "Q1", periodType: "quarterly", periodDurationDays: 90 }),
      ],
    });
    assert.equal(okTtm.income.length, 1);
    assert.deepEqual(okTtm.income[0].derivedFrom?.sourcePeriods, [
      "2025-12-31",
      "2025-09-30",
      "2025-06-30",
      "2025-03-31",
    ]);

    // Skipped quarter (missing Q3 -> 184d gap) must fail TTM
    const gapped = [
      validQuarters[0],
      validQuarters[2],
      validQuarters[3],
      makeInc({ periodKey: "2024-12-31", reportDate: "2024-12-31", fiscalYear: 2024, fiscalPeriod: "Q4", label: "Q4 24", periodType: "quarterly", periodDurationDays: 92 }),
    ];
    assert.equal(isSequentialQuarterlySequence(gapped).valid, false);
    assert.equal(
      buildTtmStatements({ quarterlyIncome: gapped, quarterlyBalance: [], quarterlyCashFlow: [] }).income.length,
      0
    );

    // Mixed currencies across quarters must fail TTM
    const mixedCur = [...validQuarters];
    mixedCur[2] = { ...mixedCur[2], currency: "INR" };
    assert.equal(isSequentialQuarterlySequence(mixedCur).valid, false);
  });

  it("detects duplicate, overlapping, out-of-order, mixed annual+quarterly, currency-mismatched, scale-jump, and accounting imbalances", () => {
    const summary = validateFinancialStatements({
      incomeStatements: [
        makeInc({ periodKey: "2024-12-31", reportDate: "2024-12-31", fiscalYear: 2024, label: "FY2024", periodType: "annual", revenue: 1000 }),
        // Out of order + mixed periodType + scale jump + overlap month + mixed currency + duplicate key
        makeInc({ periodKey: "2025-12-31-a", reportDate: "2025-12-31", fiscalYear: 2025, fiscalPeriod: "Q4", label: "Q4 2025", periodType: "quarterly", currency: "EUR", revenue: 1e6 }),
        makeInc({ periodKey: "2025-12-31-a", reportDate: "2025-12-15", fiscalYear: 2025, fiscalPeriod: "Q4", label: "Q4 dup", periodType: "quarterly", currency: "USD", revenue: 1e6 }),
      ],
      balanceSheets: [
        makeBs({ totalAssets: 1000, totalLiabilities: 400, shareholdersEquity: 400 }), // 20% off -> error
        makeBs({ periodKey: "2024-12-31", reportDate: "2024-12-31", fiscalYear: 2024, totalAssets: null }),
      ],
      cashFlows: [
        makeCf({ beginningCash: 100, netChangeInCash: 50, endingCash: 250 }), // Roll-forward mismatch
        makeCf({ periodKey: "2024-12-31", reportDate: "2024-12-31", fiscalYear: 2024, operatingCashFlow: null }),
      ],
      industryClass: "industrial",
    });

    assert.equal(summary.passed, false);
    const ids = summary.issues.map((i) => i.id);
    assert.ok(ids.some((id) => id.startsWith("mixed-period-income")));
    assert.ok(ids.some((id) => id.startsWith("curr-income")));
    assert.ok(ids.some((id) => id.startsWith("dup-income")));
    assert.ok(ids.some((id) => id.startsWith("order-income")));
    assert.ok(ids.some((id) => id.startsWith("bs-unbalanced")));
    assert.ok(ids.some((id) => id.startsWith("bs-missing-assets")));
    assert.ok(ids.some((id) => id.startsWith("cf-cash-roll")));
    assert.ok(ids.some((id) => id.startsWith("cf-missing-ocf")));
  });

  it("maps FMP netDebtIssuance cleanly, preserves cross-provider discrepancies across cache hits, and exposes evidenceLedger in API routes", async () => {
    setEnv({
      FMP_API_KEY: "test_fmp_key",
      EODHD_API_KEY: undefined,
      INDIANAPI_API_KEY: undefined,
      UPSTASH_REDIS_REST_URL: undefined,
      UPSTASH_REDIS_REST_TOKEN: undefined,
      MARKTICKR_IP_HASH_SALT: undefined,
    });

    globalThis.fetch = async (input) => {
      const u = String(input);
      if (u.includes("financialmodelingprep.com/stable/profile")) {
        return new Response(
          JSON.stringify([
            {
              symbol: "MSFT",
              companyName: "Microsoft Corp",
              exchange: "NASDAQ",
              sector: "Technology",
              industry: "Software",
              currency: "USD",
              marketCap: 3e12,
              price: 420,
              cik: "0000789019",
              country: "US",
            },
          ]),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      if (u.includes("financialmodelingprep.com/stable/income-statement")) {
        return new Response(
          JSON.stringify([
            {
              date: "2025-06-30",
              fiscalYear: "2025",
              period: "FY",
              reportedCurrency: "USD",
              revenue: 280e9,
              costOfRevenue: 80e9,
              grossProfit: 200e9,
              operatingIncome: 115e9,
              netIncome: 95e9,
              epsDiluted: 12.7,
              weightedAverageShsOutDil: 7.45e9,
            },
          ]),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      if (u.includes("financialmodelingprep.com/stable/balance-sheet-statement")) {
        return new Response(
          JSON.stringify([
            {
              date: "2025-06-30",
              fiscalYear: "2025",
              period: "FY",
              reportedCurrency: "USD",
              cashAndCashEquivalents: 30e9,
              propertyPlantEquipmentNet: 140e9,
              goodwill: 119e9,
              totalAssets: 520e9,
              totalLiabilities: 240e9,
              totalStockholdersEquity: 280e9,
              capitalLeaseObligations: 18e9,
            },
          ]),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      if (u.includes("financialmodelingprep.com/stable/cash-flow-statement")) {
        return new Response(
          JSON.stringify([
            {
              date: "2025-06-30",
              fiscalYear: "2025",
              period: "FY",
              reportedCurrency: "USD",
              netIncome: 95e9,
              depreciationAndAmortization: 22e9,
              stockBasedCompensation: 11e9,
              operatingCashFlow: 130e9,
              capitalExpenditure: -50e9,
              netDebtIssuance: -12e9, // negative => repayment
              commonStockIssuance: 2e9,
              freeCashFlow: 80e9,
            },
          ]),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      if (u.includes("company_tickers_exchange.json")) {
        return new Response(
          JSON.stringify({
            fields: ["cik", "name", "ticker", "exchange"],
            data: [[789019, "Microsoft Corp", "MSFT", "NASDAQ"]],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      if (u.includes("submissions/CIK0000789019.json")) {
        return new Response(
          JSON.stringify({
            cik: "0000789019",
            name: "Microsoft Corp",
            fiscalYearEnd: "0630",
            tickers: ["MSFT"],
            exchanges: ["NASDAQ"],
            filings: { recent: { form: ["10-K"] } },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      if (u.includes("api/xbrl/companyfacts/CIK0000789019.json")) {
        return new Response(
          JSON.stringify({
            entityName: "Microsoft Corp",
            facts: {
              "us-gaap": {
                Revenues: {
                  units: {
                    USD: [
                      // Deliberately differs by >3% from FMP (280B vs 250B) to verify discrepancy caching!
                      { start: "2024-07-01", end: "2025-06-30", val: 250e9, form: "10-K", fp: "FY", fy: 2025, filed: "2025-07-30" },
                    ],
                  },
                },
              },
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      return new Response("{}", { status: 404 });
    };

    const first = await getCompanyFinancialIntelligence("NASDAQ:MSFT");
    assert.equal(first.cashFlows[0].debtIssued, null);
    assert.equal(first.cashFlows[0].debtRepaid, 12e9);
    assert.equal(first.cashFlows[0].stockBasedCompensation, 11e9);
    assert.equal(first.balanceSheets[0].leaseLiabilities, 18e9);
    assert.ok((first.discrepancies?.length ?? 0) >= 1);

    // Second hit comes from statementCache and MUST preserve discrepancies
    const cached = await getCompanyFinancialIntelligence("NASDAQ:MSFT");
    assert.ok((cached.discrepancies?.length ?? 0) >= 1);
    assert.ok(cached.validation.issues.some((i) => i.statement === "cross_provider"));

    // Verify HTTP API contracts across income, balance-sheet, cash-flow
    const incRes = await incomeGet(
      new Request("http://localhost:3000/api/financials/NASDAQ:MSFT/income"),
      { params: Promise.resolve({ symbol: "NASDAQ:MSFT" }) }
    );
    assert.equal(incRes.status, 200);
    const incJson = (await incRes.json()) as {
      ok: boolean;
      evidenceLedger: unknown[];
      discrepancies: unknown[];
      incomeStatements: IncomeStatementRecord[];
    };
    assert.equal(incJson.ok, true);
    assert.ok(Array.isArray(incJson.evidenceLedger) && incJson.evidenceLedger.length > 0);
    assert.ok(Array.isArray(incJson.discrepancies) && incJson.discrepancies.length >= 1);
    assert.equal(incJson.incomeStatements[0].revenue, 280e9);

    const bsRes = await balanceGet(
      new Request("http://localhost:3000/api/financials/NASDAQ:MSFT/balance-sheet"),
      { params: Promise.resolve({ symbol: "NASDAQ:MSFT" }) }
    );
    assert.equal(bsRes.status, 200);
    const bsJson = (await bsRes.json()) as { ok: boolean; balanceSheets: BalanceSheetRecord[] };
    assert.equal(bsJson.balanceSheets[0].goodwill, 119e9);

    const cfRes = await cashFlowGet(
      new Request("http://localhost:3000/api/financials/NASDAQ:MSFT/cash-flow"),
      { params: Promise.resolve({ symbol: "NASDAQ:MSFT" }) }
    );
    assert.equal(cfRes.status, 200);
    const cfJson = (await cfRes.json()) as { ok: boolean; cashFlows: CashFlowRecord[] };
    assert.equal(cfJson.cashFlows[0].debtRepaid, 12e9);
  });

  it("handles Q4 negative reversals, TTM cash-flow provenance, consolidation/standard guards, and SEC comparative fiscal years", async () => {
    // 1. Q4 negative Capex reversal & consolidation scope mismatch guard
    const fyRev = makeInc({ periodKey: "2025-12-31", reportDate: "2025-12-31", label: "FY2025", revenue: 1000, netIncome: 100 });
    const q3 = makeInc({ periodKey: "2025-09-30", reportDate: "2025-09-30", periodType: "quarterly", fiscalPeriod: "Q3", label: "Q3", periodDurationDays: 92, revenue: 300, netIncome: 40 });
    const q2 = makeInc({ periodKey: "2025-06-30", reportDate: "2025-06-30", periodType: "quarterly", fiscalPeriod: "Q2", label: "Q2", periodDurationDays: 91, revenue: 300, netIncome: 40 });
    const q1 = makeInc({ periodKey: "2025-03-31", reportDate: "2025-03-31", periodType: "quarterly", fiscalPeriod: "Q1", label: "Q1", periodDurationDays: 90, revenue: 500, netIncome: 30 });

    const q4Rev = deriveStandaloneQ4Bundles({
      annualIncome: [{ ...fyRev, consolidationType: "consolidated" }],
      annualBalance: [],
      annualCashFlow: [{ ...makeCf({ operatingCashFlow: 200, capitalExpenditure: 90 }), consolidationType: "consolidated" }],
      quarterlyIncome: [
        { ...q3, consolidationType: "consolidated" },
        { ...q2, consolidationType: "consolidated" },
        { ...q1, consolidationType: "consolidated" },
      ],
      quarterlyBalance: [],
      quarterlyCashFlow: [
        makeCf({ periodKey: "2025-09-30", reportDate: "2025-09-30", periodType: "quarterly", fiscalPeriod: "Q3", label: "Q3", periodDurationDays: 92, consolidationType: "consolidated", operatingCashFlow: 50, capitalExpenditure: 40 }),
        makeCf({ periodKey: "2025-06-30", reportDate: "2025-06-30", periodType: "quarterly", fiscalPeriod: "Q2", label: "Q2", periodDurationDays: 91, consolidationType: "consolidated", operatingCashFlow: 50, capitalExpenditure: 30 }),
        makeCf({ periodKey: "2025-03-31", reportDate: "2025-03-31", periodType: "quarterly", fiscalPeriod: "Q1", label: "Q1", periodDurationDays: 90, consolidationType: "consolidated", operatingCashFlow: 40, capitalExpenditure: 30 }),
      ],
    });
    assert.equal(q4Rev.derivedIncome[0]?.netIncome, -10);
    assert.equal(q4Rev.derivedCashFlow[0]?.capitalExpenditure, -10); // Q4 capex disposal/credit preserved (90 - 100 = -10)
    assert.equal(q4Rev.derivedCashFlow[0]?.freeCashFlow, 70); // 60 - (-10) = 70

    // Consolidation mismatch must block Q4
    const mismatchCons = deriveStandaloneQ4Bundles({
      annualIncome: [{ ...fyRev, consolidationType: "consolidated" }],
      annualBalance: [],
      annualCashFlow: [],
      quarterlyIncome: [
        { ...q3, consolidationType: "standalone" },
        { ...q2, consolidationType: "consolidated" },
        { ...q1, consolidationType: "consolidated" },
      ],
      quarterlyBalance: [],
      quarterlyCashFlow: [],
    });
    assert.equal(mismatchCons.derivedIncome.length, 0);

    // 2. TTM across fiscal-year transition + TTM cash flow provenance + mixed-standard rejection
    const crossFyQuarters = [
      makeInc({ periodKey: "2025-06-30", reportDate: "2025-06-30", fiscalYear: 2026, fiscalPeriod: "Q1", label: "Q1 FY26", periodType: "quarterly", periodDurationDays: 91, revenue: 120 }),
      makeInc({ periodKey: "2025-03-31", reportDate: "2025-03-31", fiscalYear: 2025, fiscalPeriod: "Q4", label: "Q4 FY25", periodType: "quarterly", periodDurationDays: 90, revenue: 110 }),
      makeInc({ periodKey: "2024-12-31", reportDate: "2024-12-31", fiscalYear: 2025, fiscalPeriod: "Q3", label: "Q3 FY25", periodType: "quarterly", periodDurationDays: 92, revenue: 100 }),
      makeInc({ periodKey: "2024-09-30", reportDate: "2024-09-30", fiscalYear: 2025, fiscalPeriod: "Q2", label: "Q2 FY25", periodType: "quarterly", periodDurationDays: 92, revenue: 90 }),
    ];
    const crossFyCfs = [
      makeCf({ periodKey: "2025-06-30", reportDate: "2025-06-30", fiscalYear: 2026, fiscalPeriod: "Q1", label: "Q1 FY26", periodType: "quarterly", periodDurationDays: 91, operatingCashFlow: 30 }),
      makeCf({ periodKey: "2025-03-31", reportDate: "2025-03-31", fiscalYear: 2025, fiscalPeriod: "Q4", label: "Q4 FY25", periodType: "quarterly", periodDurationDays: 90, operatingCashFlow: 25 }),
      makeCf({ periodKey: "2024-12-31", reportDate: "2024-12-31", fiscalYear: 2025, fiscalPeriod: "Q3", label: "Q3 FY25", periodType: "quarterly", periodDurationDays: 92, operatingCashFlow: 20 }),
      makeCf({ periodKey: "2024-09-30", reportDate: "2024-09-30", fiscalYear: 2025, fiscalPeriod: "Q2", label: "Q2 FY25", periodType: "quarterly", periodDurationDays: 92, operatingCashFlow: 15 }),
    ];
    const ttmCross = buildTtmStatements({
      quarterlyIncome: crossFyQuarters,
      quarterlyBalance: [makeBs({ periodKey: "2025-06-30", reportDate: "2025-06-30", periodType: "quarterly" })],
      quarterlyCashFlow: crossFyCfs,
    });
    assert.equal(ttmCross.income.length, 1);
    assert.equal(ttmCross.income[0].revenue, 420);
    assert.equal(ttmCross.income[0].fieldProvenance?.revenue?.isDerived, true);
    assert.equal(ttmCross.income[0].fieldProvenance?.revenue?.reportedValue, null);
    assert.equal(ttmCross.cashFlow[0]?.operatingCashFlow, 90);
    assert.equal(ttmCross.cashFlow[0]?.fieldProvenance?.operatingCashFlow?.isDerived, true);
    assert.equal(ttmCross.cashFlow[0]?.fieldProvenance?.operatingCashFlow?.reportedValue, null);
    assert.equal(ttmCross.cashFlow[0]?.fieldProvenance?.operatingCashFlow?.normalizedValue, 90);

    // Mixed accounting standard (IFRS vs US-GAAP) must block TTM
    const mixedStd = [...crossFyQuarters];
    mixedStd[1] = { ...mixedStd[1], accountingStandard: "IFRS" };
    assert.equal(isSequentialQuarterlySequence(mixedStd).valid, false);

    // 3. SEC EDGAR comparative filing `fy` must NOT duplicate FY across prior years
    globalThis.fetch = async (input) => {
      const u = String(input);
      if (u.includes("company_tickers_exchange.json")) {
        return new Response(
          JSON.stringify({
            fields: ["cik", "name", "ticker", "exchange"],
            data: [[888001, "Global Comparative Corp", "GCOMP", "NYSE"]],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      if (u.includes("submissions/CIK0000888001.json")) {
        return new Response(
          JSON.stringify({
            cik: "0000888001",
            name: "Global Comparative Corp",
            fiscalYearEnd: "0926",
            tickers: ["GCOMP"],
            exchanges: ["NYSE"],
            filings: { recent: { form: ["20-F"] } },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      if (u.includes("api/xbrl/companyfacts/CIK0000888001.json")) {
        return new Response(
          JSON.stringify({
            entityName: "Global Comparative Corp",
            facts: {
              "ifrs-full": {
                RevenueFromContractsWithCustomers: {
                  units: {
                    USD: [
                      // Both carry fy: 2026 from comparative FY26 20-F filing!
                      { start: "2024-09-29", end: "2025-09-27", val: 400e9, form: "20-F", fp: "FY", fy: 2026, filed: "2026-11-01" },
                      { start: "2025-09-28", end: "2026-09-26", val: 450e9, form: "20-F", fp: "FY", fy: 2026, filed: "2026-11-01" },
                    ],
                  },
                },
                Assets: {
                  units: {
                    USD: [
                      { end: "2025-09-27", val: 350e9, form: "20-F", fp: "FY", fy: 2026, filed: "2026-11-01" },
                      { end: "2026-09-26", val: 380e9, form: "20-F", fp: "FY", fy: 2026, filed: "2026-11-01" },
                    ],
                  },
                },
              },
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      return new Response("{}", { status: 404 });
    };

    const gcomp = await fetchSecEdgarBundle("GCOMP", "annual", 5, "NYSE");
    assert.ok(gcomp);
    assert.equal(gcomp.incomeStatements.length, 2);
    assert.equal(gcomp.incomeStatements[0].label, "FY2026");
    assert.equal(gcomp.incomeStatements[1].label, "FY2025");
    assert.equal(gcomp.incomeStatements[0].fiscalYear, 2026);
    assert.equal(gcomp.incomeStatements[1].fiscalYear, 2025);
  });
});
