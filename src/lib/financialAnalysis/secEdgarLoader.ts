import {
  REQUIRED_LINE_ITEMS,
  type RequiredLineItem,
  type StatementDataset,
  type StatementMatrix,
} from "./engine";

function getSecUserAgent(): string {
  return (
    process.env.SEC_EDGAR_USER_AGENT?.trim() ||
    "MARKTICKR/1.0 (research@marktickr.app)"
  );
}
const TICKER_MAP_TTL_MS = 6 * 60 * 60 * 1000;

interface SecTickerEntry {
  cik_str: number;
  ticker: string;
  title: string;
}

interface SecFactUnitItem {
  start?: string;
  end?: string;
  val?: number;
  form?: string;
  fp?: string;
  fy?: number;
  filed?: string;
}

interface SecCompanyFactsResponse {
  entityName?: string;
  facts?: {
    "us-gaap"?: Record<
      string,
      { units?: { USD?: SecFactUnitItem[]; shares?: SecFactUnitItem[] } }
    >;
    dei?: Record<
      string,
      { units?: { shares?: SecFactUnitItem[] } }
    >;
  };
}

let cachedTickerMap: {
  expiresAt: number;
  map: Map<string, { cik: string; title: string }>;
} | null = null;

async function getSecTickerMap(): Promise<
  Map<string, { cik: string; title: string }>
> {
  const now = Date.now();
  if (cachedTickerMap && cachedTickerMap.expiresAt > now) {
    return cachedTickerMap.map;
  }

  const res = await fetch("https://www.sec.gov/files/company_tickers.json", {
    headers: { "User-Agent": getSecUserAgent() },
    cache: "no-store",
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) {
    throw new Error(`SEC ticker lookup failed (HTTP ${res.status})`);
  }

  const json = (await res.json()) as Record<string, SecTickerEntry>;
  const map = new Map<string, { cik: string; title: string }>();
  for (const entry of Object.values(json)) {
    if (!entry?.ticker || !entry.cik_str) continue;
    map.set(entry.ticker.trim().toUpperCase(), {
      cik: String(entry.cik_str).padStart(10, "0"),
      title: entry.title || entry.ticker,
    });
  }

  cachedTickerMap = {
    expiresAt: now + TICKER_MAP_TTL_MS,
    map,
  };
  return map;
}

/**
 * Collects audited annual 10-K facts merged across tag aliases in priority order per period end date.
 */
function extractAnnualFactsByEnd(
  namespace:
    | Record<
        string,
        { units?: { USD?: SecFactUnitItem[]; shares?: SecFactUnitItem[] } }
      >
    | undefined,
  tagNames: string[],
  unitKey: "USD" | "shares",
  isInstant: boolean
): Map<string, number> {
  const out = new Map<string, number>();
  if (!namespace) return out;

  for (const tag of tagNames) {
    const items = namespace[tag]?.units?.[unitKey];
    if (!Array.isArray(items)) continue;

    // Collect latest filed 10-K value for this specific tag per period end
    const tagByEnd = new Map<string, { val: number; filed: string }>();
    for (const item of items) {
      if (item.form !== "10-K" && item.form !== "10-K/A") continue;
      if (!item.end || typeof item.val !== "number" || !Number.isFinite(item.val)) {
        continue;
      }

      if (!isInstant && item.start) {
        const startMs = Date.parse(item.start);
        const endMs = Date.parse(item.end);
        const days = (endMs - startMs) / 86_400_000;
        // Full fiscal year duration only (~300 to 400 days)
        if (!Number.isFinite(days) || days < 300 || days > 400) continue;
      }

      const prev = tagByEnd.get(item.end);
      const filed = item.filed || "";
      if (!prev || filed >= prev.filed) {
        tagByEnd.set(item.end, { val: item.val, filed });
      }
    }

    // Fill only fiscal ends not yet supplied by a higher-priority tag
    for (const [endDate, rec] of tagByEnd.entries()) {
      if (!out.has(endDate)) {
        out.set(endDate, rec.val);
      }
    }
  }

  return out;
}

function fiscalLabelFromEnd(endDate: string): string {
  const dt = new Date(endDate);
  if (Number.isNaN(dt.getTime())) return endDate.slice(0, 4);
  const year = dt.getUTCFullYear();
  return `FY${year}`;
}

/**
 * Fetches official audited 10-K multi-year 3-statement financials directly from SEC EDGAR XBRL.
 */
export async function fetchSecEdgarStatements(
  rawSymbol: string
): Promise<{ dataset: StatementDataset | null; warnings: string[] }> {
  const symbol = rawSymbol.trim().toUpperCase();
  if (!symbol || symbol.includes(".")) {
    return { dataset: null, warnings: [] };
  }

  try {
    const tickerMap = await getSecTickerMap();
    const meta = tickerMap.get(symbol) ?? tickerMap.get(symbol.replace(".", "-"));
    if (!meta) {
      return {
        dataset: null,
        warnings: [`Ticker ${symbol} is not registered in SEC EDGAR.`],
      };
    }

    const res = await fetch(
      `https://data.sec.gov/api/xbrl/companyfacts/CIK${meta.cik}.json`,
      {
        headers: { "User-Agent": getSecUserAgent() },
        cache: "no-store",
        signal: AbortSignal.timeout(10_000),
      }
    );

    if (!res.ok) {
      return {
        dataset: null,
        warnings: [`SEC EDGAR lookup failed for ${symbol} (HTTP ${res.status}).`],
      };
    }

    const factsJson = (await res.json()) as SecCompanyFactsResponse;
    const gaap = factsJson.facts?.["us-gaap"];
    const dei = factsJson.facts?.dei;
    if (!gaap) {
      return {
        dataset: null,
        warnings: [`No US-GAAP XBRL facts published on SEC EDGAR for ${symbol}.`],
      };
    }

    const assetsByEnd = extractAnnualFactsByEnd(gaap, ["Assets"], "USD", true);
    const revByEnd = extractAnnualFactsByEnd(
      gaap,
      [
        "RevenueFromContractWithCustomerExcludingAssessedTax",
        "Revenues",
        "SalesRevenueNet",
        "RevenueFromContractWithCustomerIncludingAssessedTax",
        "SalesRevenueGoodsNet",
      ],
      "USD",
      false
    );

    // Require fiscal ends present in both Assets and Revenue
    const commonEnds = Array.from(assetsByEnd.keys())
      .filter((d) => revByEnd.has(d))
      .sort()
      .slice(-5);

    if (commonEnds.length < 3) {
      return {
        dataset: null,
        warnings: [
          `Insufficient audited 10-K annual periods on SEC EDGAR for ${symbol}.`,
        ],
      };
    }

    const cogsByEnd = extractAnnualFactsByEnd(
      gaap,
      [
        "CostOfGoodsAndServicesSold",
        "CostOfRevenue",
        "CostOfGoodsSold",
        "CostOfServices",
      ],
      "USD",
      false
    );
    const opIncByEnd = extractAnnualFactsByEnd(
      gaap,
      ["OperatingIncomeLoss"],
      "USD",
      false
    );
    const intByEnd = extractAnnualFactsByEnd(
      gaap,
      [
        "InterestExpense",
        "InterestExpenseDebt",
        "InterestAndDebtExpense",
        "InterestExpenseNonoperating",
        "InterestPaidNet",
      ],
      "USD",
      false
    );
    const niByEnd = extractAnnualFactsByEnd(
      gaap,
      ["NetIncomeLoss", "ProfitLoss"],
      "USD",
      false
    );
    const depByEnd = extractAnnualFactsByEnd(
      gaap,
      [
        "DepreciationDepletionAndAmortization",
        "DepreciationAndAmortization",
        "Depreciation",
        "DepreciationAmortizationAndAccretionNet",
      ],
      "USD",
      false
    );
    const cashByEnd = extractAnnualFactsByEnd(
      gaap,
      [
        "CashAndCashEquivalentsAtCarryingValue",
        "CashCashEquivalentsRestrictedCashAndRestrictedCashEquivalents",
        "CashAndShortTermInvestments",
      ],
      "USD",
      true
    );
    const recByEnd = extractAnnualFactsByEnd(
      gaap,
      [
        "AccountsReceivableNetCurrent",
        "ReceivablesNetCurrent",
        "AccountsReceivableNet",
      ],
      "USD",
      true
    );
    const invByEnd = extractAnnualFactsByEnd(
      gaap,
      ["InventoryNet", "InventoryFinishedGoodsNetOfReserves", "Inventories"],
      "USD",
      true
    );
    const caByEnd = extractAnnualFactsByEnd(gaap, ["AssetsCurrent"], "USD", true);
    const ppeByEnd = extractAnnualFactsByEnd(
      gaap,
      ["PropertyPlantAndEquipmentNet"],
      "USD",
      true
    );
    const clByEnd = extractAnnualFactsByEnd(
      gaap,
      ["LiabilitiesCurrent"],
      "USD",
      true
    );
    const ltdNonCurrentByEnd = extractAnnualFactsByEnd(
      gaap,
      ["LongTermDebtNoncurrent", "LongTermDebt", "LongTermDebtAndCapitalLeaseObligations"],
      "USD",
      true
    );
    const stdByEnd = extractAnnualFactsByEnd(
      gaap,
      ["DebtCurrent", "ShortTermBorrowings", "CommercialPaper"],
      "USD",
      true
    );
    const totalDebtDirectByEnd = extractAnnualFactsByEnd(
      gaap,
      ["DebtAndCapitalLeaseObligations", "LongTermDebtAndCapitalLeaseObligations"],
      "USD",
      true
    );
    const liabNonCurrentByEnd = extractAnnualFactsByEnd(
      gaap,
      ["LiabilitiesNoncurrent"],
      "USD",
      true
    );
    const liabDirectByEnd = extractAnnualFactsByEnd(
      gaap,
      ["Liabilities"],
      "USD",
      true
    );
    const eqTotalByEnd = extractAnnualFactsByEnd(
      gaap,
      [
        "StockholdersEquityIncludingPortionAttributableToNoncontrollingInterest",
        "StockholdersEquity",
      ],
      "USD",
      true
    );
    const reByEnd = extractAnnualFactsByEnd(
      gaap,
      ["RetainedEarningsAccumulatedDeficit"],
      "USD",
      true
    );
    const sharesGaapByEnd = extractAnnualFactsByEnd(
      gaap,
      [
        "CommonStockSharesOutstanding",
        "WeightedAverageNumberOfDilutedSharesOutstanding",
        "WeightedAverageNumberOfSharesOutstandingBasic",
      ],
      "shares",
      false
    );
    const sharesBasicInstantByEnd = extractAnnualFactsByEnd(
      gaap,
      ["CommonStockSharesOutstanding"],
      "shares",
      true
    );
    const deiShares = extractAnnualFactsByEnd(
      dei,
      ["EntityCommonStockSharesOutstanding"],
      "shares",
      true
    );
    const ocfByEnd = extractAnnualFactsByEnd(
      gaap,
      [
        "NetCashProvidedByUsedInOperatingActivities",
        "NetCashProvidedByUsedInOperatingActivitiesContinuingOperations",
      ],
      "USD",
      false
    );
    const capexByEnd = extractAnnualFactsByEnd(
      gaap,
      [
        "PaymentsToAcquirePropertyPlantAndEquipment",
        "PaymentsToAcquireProductiveAssets",
      ],
      "USD",
      false
    );

    const years = commonEnds.map(fiscalLabelFromEnd);
    const warnings: string[] = [];
    const rows = {} as StatementMatrix;

    // Helper to pick or derive each row cleanly per fiscal year-end
    const lookupSeries = (
      item: RequiredLineItem,
      resolver: (endDate: string) => number | undefined,
      options?: { makePositive?: boolean; optionalZero?: boolean }
    ) => {
      const series: number[] = [];
      let missing = 0;
      for (const endDate of commonEnds) {
        const val = resolver(endDate);
        if (typeof val !== "number" || !Number.isFinite(val)) {
          missing += 1;
          series.push(0);
        } else {
          series.push(options?.makePositive ? Math.abs(val) : val);
        }
      }
      if (missing > 0 && !options?.optionalZero) {
        warnings.push(
          `SEC EDGAR 10-K omitted "${item}" in ${missing} year(s) for ${symbol} — defaulted to 0.`
        );
      }
      rows[item] = series.map((v) => Number((v / 1e6).toFixed(2)));
    };

    lookupSeries("Revenue", (d) => revByEnd.get(d));
    lookupSeries("COGS", (d) => cogsByEnd.get(d));
    lookupSeries("Operating Income", (d) => opIncByEnd.get(d));
    lookupSeries("Interest Expense", (d) => intByEnd.get(d), {
      makePositive: true,
    });
    lookupSeries("Net Income", (d) => niByEnd.get(d));
    lookupSeries("Depreciation", (d) => depByEnd.get(d), {
      makePositive: true,
    });
    lookupSeries("Cash", (d) => cashByEnd.get(d));
    lookupSeries("Receivables", (d) => recByEnd.get(d));
    lookupSeries("Inventory", (d) => invByEnd.get(d), { optionalZero: true });
    lookupSeries("Current Assets", (d) => caByEnd.get(d));
    lookupSeries("PP&E", (d) => ppeByEnd.get(d));
    lookupSeries("Total Assets", (d) => assetsByEnd.get(d));
    lookupSeries("Current Liabilities", (d) => clByEnd.get(d));
    lookupSeries(
      "Total Debt",
      (d) => {
        if (totalDebtDirectByEnd.has(d)) return totalDebtDirectByEnd.get(d);
        const ltd = ltdNonCurrentByEnd.get(d);
        const std = stdByEnd.get(d);
        if (ltd !== undefined && std !== undefined) return ltd + std;
        return ltd ?? std;
      },
      { optionalZero: true }
    );
    lookupSeries("Total Liabilities", (d) => {
      if (liabDirectByEnd.has(d)) return liabDirectByEnd.get(d);
      const cl = clByEnd.get(d);
      const ncl = liabNonCurrentByEnd.get(d);
      if (cl !== undefined && ncl !== undefined) return cl + ncl;
      const assets = assetsByEnd.get(d);
      const eq = eqTotalByEnd.get(d);
      if (assets !== undefined && eq !== undefined) return assets - eq;
      return undefined;
    });
    lookupSeries("Equity", (d) => eqTotalByEnd.get(d));
    lookupSeries("Retained Earnings", (d) => reByEnd.get(d));
    lookupSeries("Shares", (d) => {
      const g = sharesBasicInstantByEnd.get(d) ?? sharesGaapByEnd.get(d);
      if (g !== undefined) return g;
      // Match cover-page dei shares within +-65 days if needed
      const targetMs = Date.parse(d);
      let best: number | undefined;
      let bestDiff = 65 * 86_400_000;
      for (const [k, val] of deiShares.entries()) {
        const diff = Math.abs(Date.parse(k) - targetMs);
        if (diff <= bestDiff) {
          bestDiff = diff;
          best = val;
        }
      }
      return best;
    });
    lookupSeries("Operating Cash Flow", (d) => ocfByEnd.get(d));
    lookupSeries("Capex", (d) => capexByEnd.get(d), { makePositive: true });

    // Confirm all 20 rows populated and balance sheet is cohesive
    for (const item of REQUIRED_LINE_ITEMS) {
      if (!rows[item] || rows[item].length !== years.length) {
        return { dataset: null, warnings: [`Incomplete SEC data for ${symbol}.`] };
      }
    }

    // Reject if critical income/CF/BS rows are zeroed out across all years
    const allZero = (key: RequiredLineItem) => rows[key].every((v) => v === 0);
    if (allZero("Revenue") || allZero("Total Assets") || allZero("Operating Cash Flow")) {
      return {
        dataset: null,
        warnings: [`SEC EDGAR 10-K core statements incomplete for ${symbol}.`],
      };
    }

    return {
      dataset: {
        companyName: factsJson.entityName || meta.title || symbol,
        symbol,
        currencyUnit: "USD Millions",
        years,
        source: "SEC EDGAR Official 10-K XBRL Filings",
        warnings,
        rows,
      },
      warnings,
    };
  } catch {
    return {
      dataset: null,
      warnings: [`SEC EDGAR request unavailable for ${symbol}.`],
    };
  }
}
