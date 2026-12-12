import { getYahooAuth } from "@/lib/quantModel";
import {
  checkBalance,
  REQUIRED_LINE_ITEMS,
  type RequiredLineItem,
  type StatementDataset,
  type StatementMatrix,
} from "./engine";
import { fetchScreenerIndiaStatements } from "./screenerLoader";
import { fetchSecEdgarStatements } from "./secEdgarLoader";

/**
 * Maps Yahoo Finance quoteSummary statement fields onto Project 2's 20 required line items.
 * Capex and Interest Expense are stored as positive numbers per engine convention.
 */
type StatementBucket = "inc" | "bs" | "cf";

const STATEMENT_FIELD_MAP: Record<
  RequiredLineItem,
  { bucket: StatementBucket; keys: string[]; makePositive?: boolean }
> = {
  Revenue: { bucket: "inc", keys: ["totalRevenue", "operatingRevenue"] },
  COGS: { bucket: "inc", keys: ["costOfRevenue"] },
  "Operating Income": { bucket: "inc", keys: ["operatingIncome", "ebit"] },
  "Interest Expense": {
    bucket: "inc",
    keys: ["interestExpense", "interestExpenseNonOperating"],
    makePositive: true,
  },
  "Net Income": {
    bucket: "inc",
    keys: ["netIncome", "netIncomeApplicableToCommonShares", "netIncomeCommonStockholders"],
  },
  Depreciation: {
    bucket: "cf",
    keys: ["depreciation", "depreciationAndAmortization"],
    makePositive: true,
  },
  Cash: {
    bucket: "bs",
    keys: ["cash", "cashAndCashEquivalents", "cashAndShortTermInvestments"],
  },
  Receivables: { bucket: "bs", keys: ["netReceivables", "accountsReceivable"] },
  Inventory: { bucket: "bs", keys: ["inventory"] },
  "Current Assets": { bucket: "bs", keys: ["totalCurrentAssets", "currentAssets"] },
  "PP&E": { bucket: "bs", keys: ["propertyPlantEquipment", "netPPE"] },
  "Total Assets": { bucket: "bs", keys: ["totalAssets"] },
  "Current Liabilities": {
    bucket: "bs",
    keys: ["totalCurrentLiabilities", "currentLiabilities"],
  },
  "Total Debt": {
    bucket: "bs",
    keys: ["totalDebt", "longTermDebt"],
  },
  "Total Liabilities": {
    bucket: "bs",
    keys: ["totalLiab", "totalLiabilitiesNetMinorityInterest"],
  },
  Equity: {
    bucket: "bs",
    keys: ["totalStockholderEquity", "stockholdersEquity", "commonStockEquity"],
  },
  "Retained Earnings": { bucket: "bs", keys: ["retainedEarnings"] },
  Shares: {
    bucket: "bs",
    keys: ["ordinarySharesNumber", "shareIssued", "commonStockSharesOutstanding"],
  },
  "Operating Cash Flow": {
    bucket: "cf",
    keys: ["totalCashFromOperatingActivities", "operatingCashFlow"],
  },
  Capex: {
    bucket: "cf",
    keys: ["capitalExpenditures", "capitalExpenditure"],
    makePositive: true,
  },
};

function readRawNum(obj: Record<string, unknown> | undefined, key: string): number | null {
  if (!obj) return null;
  const entry = obj[key];
  if (typeof entry === "number" && Number.isFinite(entry)) return entry;
  if (
    typeof entry === "object" &&
    entry !== null &&
    "raw" in entry &&
    typeof (entry as { raw?: unknown }).raw === "number"
  ) {
    const v = (entry as { raw: number }).raw;
    return Number.isFinite(v) ? v : null;
  }
  return null;
}

function getFiscalYearLabel(entry: Record<string, unknown>): string | null {
  const endDate = entry.endDate as { fmt?: unknown; raw?: unknown } | undefined;
  if (typeof endDate?.fmt === "string" && /^\d{4}/.test(endDate.fmt)) {
    return `FY${endDate.fmt.slice(0, 4)}`;
  }
  if (typeof endDate?.raw === "number" && Number.isFinite(endDate.raw)) {
    return `FY${new Date(endDate.raw * 1000).getUTCFullYear()}`;
  }
  return null;
}

export function buildStatementsFromYahooModules(
  symbol: string,
  summary: Record<string, unknown>
): { dataset: StatementDataset | null; warnings: string[] } {
  const incArr =
    (summary.incomeStatementHistory as { incomeStatementHistory?: unknown[] })
      ?.incomeStatementHistory ?? [];
  const bsArr =
    (summary.balanceSheetHistory as { balanceSheetStatements?: unknown[] })
      ?.balanceSheetStatements ?? [];
  const cfArr =
    (summary.cashflowStatementHistory as { cashflowStatements?: unknown[] })
      ?.cashflowStatements ?? [];

  const indexByYear = (list: unknown[]) => {
    const map = new Map<string, Record<string, unknown>>();
    for (const row of list) {
      if (!row || typeof row !== "object") continue;
      const obj = row as Record<string, unknown>;
      const fy = getFiscalYearLabel(obj);
      if (fy) map.set(fy, obj);
    }
    return map;
  };

  const incMap = indexByYear(incArr);
  const bsMap = indexByYear(bsArr);
  const cfMap = indexByYear(cfArr);

  const years = Array.from(incMap.keys())
    .filter((y) => bsMap.has(y) && cfMap.has(y))
    .sort();

  if (years.length < 2) {
    return {
      dataset: null,
      warnings: [
        `Insufficient aligned multi-year statements returned for ${symbol}. Try editing/uploading a CSV or selecting a preset.`,
      ],
    };
  }

  const priceBlock = summary.price as
    | { shortName?: unknown; longName?: unknown; currency?: unknown; sharesOutstanding?: unknown }
    | undefined;
  const detailBlock = summary.defaultKeyStatistics as
    | { sharesOutstanding?: { raw?: unknown } }
    | undefined;

  const fallbackShares =
    readRawNum(detailBlock as Record<string, unknown>, "sharesOutstanding") ??
    readRawNum(priceBlock as Record<string, unknown>, "sharesOutstanding");

  const warnings: string[] = [];
  const rows = {} as StatementMatrix;

  for (const item of REQUIRED_LINE_ITEMS) {
    const spec = STATEMENT_FIELD_MAP[item];
    const series: number[] = [];
    let missingCount = 0;

    for (const fy of years) {
      const bucketObj =
        spec.bucket === "inc"
          ? incMap.get(fy)
          : spec.bucket === "bs"
            ? bsMap.get(fy)
            : cfMap.get(fy);

      let found: number | null = null;
      for (const k of spec.keys) {
        const val = readRawNum(bucketObj, k);
        if (val !== null) {
          found = val;
          break;
        }
      }

      if (found === null && item === "Total Debt" && bucketObj) {
        const shortDebt = readRawNum(bucketObj, "shortLongTermDebt") ?? 0;
        const longDebt = readRawNum(bucketObj, "longTermDebt") ?? 0;
        if (shortDebt > 0 || longDebt > 0) {
          found = shortDebt + longDebt;
        }
      }

      if (found === null && item === "Shares" && fallbackShares !== null) {
        found = fallbackShares;
      }

      if (found === null) {
        missingCount += 1;
        series.push(0);
      } else {
        series.push(spec.makePositive ? Math.abs(found) : found);
      }
    }

    if (missingCount > 0) {
      warnings.push(
        `Missing upstream field "${item}" in ${missingCount} year(s) — defaulted to 0; review before relying on dependent ratios.`
      );
    }

    rows[item] = series.map((v) => Number((v / 1e6).toFixed(2)));
  }

  const companyName =
    (typeof priceBlock?.shortName === "string" && priceBlock.shortName.trim()) ||
    (typeof priceBlock?.longName === "string" && priceBlock.longName.trim()) ||
    symbol;

  const currency =
    typeof priceBlock?.currency === "string" ? priceBlock.currency : "USD";

  return {
    dataset: {
      companyName,
      symbol: symbol.toUpperCase(),
      currencyUnit: `${currency} Millions`,
      years,
      source: "Yahoo Finance Annual Statements (quoteSummary)",
      warnings,
      rows,
    },
    warnings,
  };
}

const TIMESERIES_FIELD_MAP: Record<
  RequiredLineItem,
  { types: string[]; makePositive?: boolean }
> = {
  Revenue: { types: ["annualTotalRevenue", "annualOperatingRevenue"] },
  COGS: { types: ["annualCostOfRevenue", "annualReconciledCostOfRevenue"] },
  "Operating Income": {
    types: ["annualOperatingIncome", "annualEBIT"],
  },
  "Interest Expense": {
    types: ["annualInterestExpense", "annualInterestExpenseNonOperating"],
    makePositive: true,
  },
  "Net Income": {
    types: ["annualNetIncome", "annualNetIncomeCommonStockholders"],
  },
  Depreciation: {
    types: [
      "annualDepreciationAndAmortization",
      "annualReconciledDepreciation",
      "annualDepreciationAmortizationDepletion",
    ],
    makePositive: true,
  },
  Cash: {
    types: [
      "annualCashAndCashEquivalents",
      "annualCashCashEquivalentsAndShortTermInvestments",
    ],
  },
  Receivables: { types: ["annualAccountsReceivable", "annualReceivables"] },
  Inventory: { types: ["annualInventory"] },
  "Current Assets": { types: ["annualCurrentAssets"] },
  "PP&E": { types: ["annualNetPPE", "annualGrossPPE"] },
  "Total Assets": { types: ["annualTotalAssets"] },
  "Current Liabilities": { types: ["annualCurrentLiabilities"] },
  "Total Debt": { types: ["annualTotalDebt", "annualLongTermDebt"] },
  "Total Liabilities": {
    types: ["annualTotalLiabilitiesNetMinorityInterest"],
  },
  Equity: {
    types: [
      "annualTotalEquityGrossMinorityInterest",
      "annualStockholdersEquity",
      "annualCommonStockEquity",
    ],
  },
  "Retained Earnings": { types: ["annualRetainedEarnings"] },
  Shares: {
    types: [
      "annualOrdinarySharesNumber",
      "annualShareIssued",
      "annualDilutedAverageShares",
    ],
  },
  "Operating Cash Flow": {
    types: [
      "annualOperatingCashFlow",
      "annualCashFlowFromContinuingOperatingActivities",
    ],
  },
  Capex: {
    types: ["annualCapitalExpenditure"],
    makePositive: true,
  },
};

function parseTimeseriesStatements(
  symbol: string,
  results: unknown[]
): { dataset: StatementDataset | null; warnings: string[] } {
  const valueByTypeAndYear = new Map<string, Map<string, number>>();
  let reportedCurrency = "USD";

  for (const rawSeries of results) {
    if (!rawSeries || typeof rawSeries !== "object") continue;
    const obj = rawSeries as Record<string, unknown>;
    const meta = obj.meta as { type?: unknown[] } | undefined;
    const typeName =
      Array.isArray(meta?.type) && typeof meta.type[0] === "string"
        ? meta.type[0]
        : "";
    if (!typeName) continue;

    const points = obj[typeName];
    if (!Array.isArray(points)) continue;

    const yearMap = new Map<string, number>();
    for (const pt of points) {
      if (!pt || typeof pt !== "object") continue;
      const pObj = pt as {
        asOfDate?: unknown;
        currencyCode?: unknown;
        reportedValue?: { raw?: unknown };
      };
      if (typeof pObj.currencyCode === "string" && pObj.currencyCode) {
        reportedCurrency = pObj.currencyCode;
      }
      if (
        typeof pObj.asOfDate === "string" &&
        /^\d{4}/.test(pObj.asOfDate) &&
        typeof pObj.reportedValue?.raw === "number" &&
        Number.isFinite(pObj.reportedValue.raw)
      ) {
        yearMap.set(`FY${pObj.asOfDate.slice(0, 4)}`, pObj.reportedValue.raw);
      }
    }
    if (yearMap.size > 0) {
      valueByTypeAndYear.set(typeName, yearMap);
    }
  }

  const assetsMap = valueByTypeAndYear.get("annualTotalAssets");
  const revMap =
    valueByTypeAndYear.get("annualTotalRevenue") ??
    valueByTypeAndYear.get("annualOperatingRevenue");

  if (!assetsMap || !revMap) {
    return {
      dataset: null,
      warnings: [`Incomplete multi-year statements returned for ${symbol}.`],
    };
  }

  const years = Array.from(assetsMap.keys())
    .filter((y) => revMap.has(y))
    .sort()
    .slice(-5);

  if (years.length < 2) {
    return {
      dataset: null,
      warnings: [`Fewer than 2 aligned annual periods available for ${symbol}.`],
    };
  }

  const warnings: string[] = [];
  const rows = {} as StatementMatrix;

  for (const item of REQUIRED_LINE_ITEMS) {
    const spec = TIMESERIES_FIELD_MAP[item];
    const series: number[] = [];
    let missingCount = 0;

    for (const fy of years) {
      let found: number | null = null;
      for (const typeKey of spec.types) {
        const val = valueByTypeAndYear.get(typeKey)?.get(fy);
        if (typeof val === "number" && Number.isFinite(val)) {
          found = val;
          break;
        }
      }

      if (found === null) {
        missingCount += 1;
        series.push(0);
      } else {
        series.push(spec.makePositive ? Math.abs(found) : found);
      }
    }

    if (missingCount > 0) {
      warnings.push(
        `Field "${item}" was missing in ${missingCount} year(s) for ${symbol} — defaulted to 0; review before relying on dependent ratios.`
      );
    }

    rows[item] = series.map((v) => Number((v / 1e6).toFixed(2)));
  }

  return {
    dataset: {
      companyName: symbol,
      symbol,
      currencyUnit: `${reportedCurrency} Millions`,
      years,
      source: "Yahoo Finance Annual Fundamentals Timeseries",
      warnings,
      rows,
    },
    warnings,
  };
}

export const DEFAULT_AUTO_SCAN_TICKERS = [
  "AAPL",
  "MSFT",
  "NVDA",
  "KO",
  "RELIANCE.NS",
  "TCS.NS",
] as const;

const STATEMENT_CACHE_TTL_MS = 15 * 60 * 1000;
const statementCache = new Map<
  string,
  { expiresAt: number; value: { dataset: StatementDataset | null; warnings: string[] } }
>();

/**
 * Fetches live multi-year annual 3-statement history for a real listed ticker (e.g. KO, AAPL, RELIANCE.NS).
 */
export async function fetchCompanyStatements(
  rawSymbol: string,
  options?: { bypassCache?: boolean }
): Promise<{ dataset: StatementDataset | null; warnings: string[] }> {
  const symbol = rawSymbol.trim().toUpperCase();
  if (!symbol || !/^[A-Z0-9.=^-]{1,20}$/.test(symbol)) {
    return {
      dataset: null,
      warnings: [
        "Enter a valid stock ticker (e.g., KO, AAPL, MSFT, RELIANCE.NS).",
      ],
    };
  }

  const now = Date.now();
  if (!options?.bypassCache) {
    const cached = statementCache.get(symbol);
    if (cached && cached.expiresAt > now) {
      return cached.value;
    }
  }

  const cacheAndReturn = (value: {
    dataset: StatementDataset | null;
    warnings: string[];
  }) => {
    if (value.dataset) {
      statementCache.set(symbol, {
        expiresAt: Date.now() + STATEMENT_CACHE_TTL_MS,
        value,
      });
    }
    return value;
  };

  // 1. Primary best-in-class regulatory/consolidated filing sources:
  //    - Indian NSE/BSE stocks -> Screener.in Consolidated Filings (with schedules)
  //    - US stocks -> Official SEC EDGAR 10-K XBRL Company Facts API
  const isIndiaTicker =
    symbol.endsWith(".NS") ||
    symbol.endsWith(".BO") ||
    symbol.startsWith("NSE:") ||
    symbol.startsWith("BSE:");

  try {
    const primary = isIndiaTicker
      ? await fetchScreenerIndiaStatements(symbol)
      : await fetchSecEdgarStatements(symbol);

    if (primary.dataset) {
      const checks = checkBalance(primary.dataset, 0.01);
      if (checks.every((c) => c.balanced)) {
        return cacheAndReturn(primary);
      }
    }
  } catch {
    // Fall back to fundamentals-timeseries below
  }

  // 2. Fallback: Yahoo fundamentals-timeseries (returns multi-year annual 3-statement metrics)
  try {
    const allTypes = Array.from(
      new Set(
        Object.values(TIMESERIES_FIELD_MAP).flatMap((spec) => spec.types)
      )
    );
    const tsUrl = `https://query1.finance.yahoo.com/ws/fundamentals-timeseries/v1/finance/timeseries/${encodeURIComponent(
      symbol
    )}?type=${allTypes.join(",")}&period1=1577836800&period2=1900000000`;

    const tsRes = await fetch(tsUrl, {
      headers: { "User-Agent": "Mozilla/5.0" },
      cache: "no-store",
      signal: AbortSignal.timeout(7000),
    });

    if (tsRes.ok) {
      const tsJson = (await tsRes.json()) as {
        timeseries?: { result?: unknown[] };
      };
      const results = tsJson?.timeseries?.result;
      if (Array.isArray(results) && results.length > 0) {
        const parsed = parseTimeseriesStatements(symbol, results);
        if (parsed.dataset) {
          return cacheAndReturn(parsed);
        }
      }
    }
  } catch {
    // Fall back to quoteSummary below
  }

  const auth = await getYahooAuth(false);
  if (!auth) {
    return {
      dataset: null,
      warnings: [
        "Unable to authenticate with financial statements provider right now.",
      ],
    };
  }

  try {
    const url = `https://query2.finance.yahoo.com/v10/finance/quoteSummary/${encodeURIComponent(
      symbol
    )}?modules=price,defaultKeyStatistics,incomeStatementHistory,balanceSheetHistory,cashflowStatementHistory&crumb=${encodeURIComponent(
      auth.crumb
    )}`;
    const res = await fetch(url, {
      headers: {
        "User-Agent": "Mozilla/5.0",
        ...(auth.cookie ? { Cookie: auth.cookie } : {}),
      },
      cache: "no-store",
      signal: AbortSignal.timeout(7000),
    });

    if (!res.ok) {
      return {
        dataset: null,
        warnings: [
          `Statement lookup failed for ${symbol} (HTTP ${res.status}).`,
        ],
      };
    }

    const json = (await res.json()) as {
      quoteSummary?: { result?: Array<Record<string, unknown>> };
    };
    const result = json?.quoteSummary?.result?.[0];
    if (!result) {
      return {
        dataset: null,
        warnings: [`No financial statements found for ${symbol}.`],
      };
    }

    return cacheAndReturn(buildStatementsFromYahooModules(symbol, result));
  } catch {
    return {
      dataset: null,
      warnings: [`Network error fetching statements for ${symbol}.`],
    };
  }
}
