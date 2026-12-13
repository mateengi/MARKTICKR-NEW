import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { GET as incomeGet } from "../../../app/api/financials/[symbol]/income/route";
import { GET as searchGet } from "../../../app/api/financials/search/route";
import { classifyIndustry } from "../providers/types";
import {
  buildHistoricalTrends,
  buildTtmStatements,
  computeFinancialRatios,
  deriveLiveDcfInputs,
} from "../ratios";
import type {
  BalanceSheetRecord,
  CashFlowRecord,
  IncomeStatementRecord,
} from "../types";
import { validateFinancialStatements } from "../validation";

function makeIncome(overrides: Partial<IncomeStatementRecord> = {}): IncomeStatementRecord {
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
    revenue: 1000,
    costOfRevenue: 600,
    grossProfit: 400,
    operatingExpenses: 200,
    researchAndDevelopment: 50,
    sgaExpenses: 150,
    ebitda: 250,
    depreciationAndAmortization: 50,
    ebit: 200,
    interestExpense: 20,
    incomeBeforeTax: 180,
    incomeTax: 36,
    netIncome: 144,
    basicEps: 2.0,
    dilutedEps: 1.95,
    basicSharesOutstanding: 72,
    dilutedSharesOutstanding: 74,
    ...overrides,
  };
}

function makeBalance(overrides: Partial<BalanceSheetRecord> = {}): BalanceSheetRecord {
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
    cashAndCashEquivalents: 150,
    shortTermInvestments: 50,
    accountsReceivable: 120,
    inventory: 80,
    currentAssets: 400,
    totalAssets: 1000,
    accountsPayable: 90,
    shortTermDebt: 40,
    longTermDebt: 260,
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

function makeCashFlow(overrides: Partial<CashFlowRecord> = {}): CashFlowRecord {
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
    netIncome: 144,
    depreciationAndAmortization: 50,
    changesInWorkingCapital: -14,
    operatingCashFlow: 180,
    capitalExpenditure: 60,
    acquisitions: 0,
    investingCashFlow: -60,
    debtIssued: 0,
    debtRepaid: 20,
    dividendsPaid: 30,
    shareBuybacks: 25,
    financingCashFlow: -75,
    netChangeInCash: 45,
    freeCashFlow: 120,
    beginningCash: 105,
    endingCash: 150,
    ...overrides,
  };
}

describe("MARKTICKR Global Financial Intelligence Engine", () => {
  it("validates accounting relationships without mutating reported values", () => {
    const clean = validateFinancialStatements({
      incomeStatements: [makeIncome()],
      balanceSheets: [makeBalance()],
      cashFlows: [makeCashFlow()],
      industryClass: "industrial",
    });
    assert.equal(clean.passed, true);
    assert.equal(clean.errorCount, 0);

    const brokenBs = makeBalance({ totalAssets: 1200, totalLiabilities: 500, shareholdersEquity: 500 });
    const mixedCurr = [makeIncome({ currency: "USD" }), makeIncome({ periodKey: "2024-12-31", label: "FY2024", currency: "INR" })];
    const broken = validateFinancialStatements({
      incomeStatements: mixedCurr,
      balanceSheets: [brokenBs],
      cashFlows: [makeCashFlow()],
      industryClass: "industrial",
    });
    assert.equal(broken.passed, false);
    assert.ok(broken.errorCount >= 2);
    // Original broken provider numbers are preserved untouched
    assert.equal(brokenBs.totalAssets, 1200);
  });

  it("computes all 24 ratios accurately and excludes industrial ratios for banks", () => {
    const ratiosInd = computeFinancialRatios({
      incomeStatements: [makeIncome()],
      balanceSheets: [makeBalance()],
      cashFlows: [makeCashFlow()],
      industryClass: "industrial",
      spotPrice: 25,
      marketCap: 2000,
      forwardPe: null,
    });
    assert.equal(ratiosInd.length, 32);
    const byId = new Map(ratiosInd.map((r) => [r.id, r]));
    assert.ok(Math.abs((byId.get("gross_margin")!.value ?? 0) - 0.4) < 1e-9);
    assert.ok(Math.abs((byId.get("current_ratio")!.value ?? 0) - 2.0) < 1e-9);
    assert.ok(Math.abs((byId.get("debt_to_equity")!.value ?? 0) - 0.6) < 1e-9);
    assert.equal(byId.get("forward_pe")!.value, null);

    // Bank classification check (HDFCBANK vs exchange BSE.NS)
    assert.equal(classifyIndustry("Financial Services", "Banks", "HDFCBANK.NS"), "financial_institution");
    assert.equal(classifyIndustry("Financial Services", "Stock Exchange", "BSE.NS"), "industrial");

    const ratiosBank = computeFinancialRatios({
      incomeStatements: [makeIncome()],
      balanceSheets: [makeBalance()],
      cashFlows: [makeCashFlow()],
      industryClass: "financial_institution",
      spotPrice: 25,
      marketCap: 2000,
    });
    const bankById = new Map(ratiosBank.map((r) => [r.id, r]));
    assert.equal(bankById.get("ebitda_margin")!.applicable, false);
    assert.equal(bankById.get("inventory_turnover")!.applicable, false);
    assert.equal(bankById.get("current_ratio")!.applicable, false);
    assert.equal(bankById.get("roe")!.applicable, true);
  });

  it("derives valid 4Q TTM only when 4 consecutive quarters exist and builds chronological growth trends", () => {
    const qDates = ["2025-12-31", "2025-09-30", "2025-06-30", "2025-03-31"];
    const q = [4, 3, 2, 1].map((n, idx) =>
      makeIncome({
        periodKey: qDates[idx],
        reportDate: qDates[idx],
        label: `Q${n} 2025`,
        fiscalPeriod: `Q${n}`,
        periodType: "quarterly",
        revenue: 100 * n,
        netIncome: 15 * n,
      })
    );
    const ttm = buildTtmStatements({
      quarterlyIncome: q,
      quarterlyBalance: [
        makeBalance({
          periodKey: "2025-12-31",
          reportDate: "2025-12-31",
          periodType: "quarterly",
        }),
      ],
      quarterlyCashFlow: [4, 3, 2, 1].map((n, idx) =>
        makeCashFlow({
          periodKey: qDates[idx],
          reportDate: qDates[idx],
          fiscalPeriod: `Q${n}`,
          periodType: "quarterly",
          operatingCashFlow: 50,
          capitalExpenditure: 10,
          freeCashFlow: 40,
        })
      ),
    });
    assert.equal(ttm.income.length, 1);
    assert.equal(ttm.income[0].revenue, 1000);
    assert.equal(ttm.income[0].classification, "derived_ttm");

    const partialTtm = buildTtmStatements({
      quarterlyIncome: q.slice(0, 3),
      quarterlyBalance: [],
      quarterlyCashFlow: [],
    });
    assert.equal(partialTtm.income.length, 0);

    const trends = buildHistoricalTrends({
      incomeStatements: [
        makeIncome({ periodKey: "2025-12-31", label: "FY2025", reportDate: "2025-12-31", revenue: 1200 }),
        makeIncome({ periodKey: "2024-12-31", label: "FY2024", reportDate: "2024-12-31", revenue: 1000 }),
      ],
      balanceSheets: [],
      cashFlows: [],
    });
    assert.equal(trends[0].label, "FY2024");
    assert.equal(trends[1].revenueGrowthPct, 20);
  });

  it("derives live DCF inputs for industrial companies and excludes banks", () => {
    const dcfInd = deriveLiveDcfInputs({
      incomeStatements: [makeIncome()],
      balanceSheets: [makeBalance()],
      cashFlows: [makeCashFlow()],
      industryClass: "industrial",
    });
    assert.equal(dcfInd.available, true);
    assert.equal(dcfInd.operatingMarginPct, 20);
    assert.equal(dcfInd.netDebt, 150);

    const dcfBank = deriveLiveDcfInputs({
      incomeStatements: [makeIncome()],
      balanceSheets: [makeBalance()],
      cashFlows: [makeCashFlow()],
      industryClass: "financial_institution",
    });
    assert.equal(dcfBank.available, false);
    assert.ok(dcfBank.industryExcludedReason?.includes("banks"));
  });

  it("enforces route validation and admin guards on /api/financials endpoints", async () => {
    const badRes = await incomeGet(
      new Request("http://localhost:3000/api/financials/BAD%20TICKER!/income"),
      { params: Promise.resolve({ symbol: "BAD TICKER!" }) }
    );
    assert.equal(badRes.status, 400);

    const unauthRefresh = await incomeGet(
      new Request("http://localhost:3000/api/financials/AAPL/income?refresh=1"),
      { params: Promise.resolve({ symbol: "AAPL" }) }
    );
    assert.ok([401, 403, 503].includes(unauthRefresh.status));

    const emptySearch = await searchGet(
      new Request("http://localhost:3000/api/financials/search?q=")
    );
    assert.equal(emptySearch.status, 200);
    const searchJson = (await emptySearch.json()) as { ok: boolean; results: unknown[] };
    assert.equal(searchJson.ok, true);
    assert.equal(searchJson.results.length, 0);
  });
});
