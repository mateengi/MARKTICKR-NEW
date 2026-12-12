import type {
  BalanceSheetRecord,
  CashFlowRecord,
  IncomeStatementRecord,
  StatementPeriodType,
} from "../types";
import {
  fetchJsonWithRetry,
  recordFiProviderHealth,
  type StatementBundleResult,
} from "./types";

function getSecUserAgent(): string {
  return (
    process.env.SEC_EDGAR_USER_AGENT?.trim() ||
    "MARKTICKR/1.0 (research@marktickr.app)"
  );
}
const TICKER_TTL_MS = 6 * 60 * 60 * 1000;

interface SecFact {
  start?: string;
  end?: string;
  val?: number;
  form?: string;
  fp?: string;
  fy?: number;
  filed?: string;
}

interface SecCompanyFacts {
  entityName?: string;
  facts?: {
    "us-gaap"?: Record<
      string,
      { units?: { USD?: SecFact[]; shares?: SecFact[]; "USD/shares"?: SecFact[] } }
    >;
    dei?: Record<string, { units?: { shares?: SecFact[] } }>;
  };
}

let secMapCache: {
  expiresAt: number;
  byTicker: Map<string, { cik: string; title: string }>;
} | null = null;

async function getSecMap() {
  if (secMapCache && secMapCache.expiresAt > Date.now()) {
    return secMapCache.byTicker;
  }
  const res = await fetchJsonWithRetry<
    Record<string, { cik_str: number; ticker: string; title: string }>
  >("https://www.sec.gov/files/company_tickers.json", {
    headers: { "User-Agent": getSecUserAgent() },
    timeoutMs: 8000,
    retries: 1,
  });

  if (!res.ok || !res.data) return new Map<string, { cik: string; title: string }>();

  const map = new Map<string, { cik: string; title: string }>();
  for (const row of Object.values(res.data)) {
    if (!row?.ticker || !row.cik_str) continue;
    map.set(row.ticker.trim().toUpperCase(), {
      cik: String(row.cik_str).padStart(10, "0"),
      title: row.title || row.ticker,
    });
  }
  secMapCache = { expiresAt: Date.now() + TICKER_TTL_MS, byTicker: map };
  return map;
}

interface ExtractedFact {
  val: number;
  filed: string;
  fy: number | null;
  fp: string;
  restated: boolean;
}

function extractSecFactsByEnd(
  namespace:
    | Record<
        string,
        { units?: Record<string, SecFact[] | undefined> }
      >
    | undefined,
  tags: string[],
  unitKey: "USD" | "shares" | "USD/shares",
  periodType: Exclude<StatementPeriodType, "ttm">,
  isInstant: boolean
): Map<string, ExtractedFact> {
  const result = new Map<string, ExtractedFact>();
  if (!namespace) return result;

  const allowedForms =
    periodType === "annual"
      ? new Set(["10-K", "10-K/A"])
      : new Set(["10-Q", "10-Q/A"]);

  for (const tag of tags) {
    const items = namespace[tag]?.units?.[unitKey];
    if (!Array.isArray(items)) continue;

    const perTag = new Map<string, ExtractedFact & { filingsSeen: number }>();

    for (const item of items) {
      if (!item.form || !allowedForms.has(item.form)) continue;
      if (!item.end || typeof item.val !== "number" || !Number.isFinite(item.val)) {
        continue;
      }

      if (!isInstant && item.start) {
        const days = (Date.parse(item.end) - Date.parse(item.start)) / 86_400_000;
        if (periodType === "annual") {
          if (days < 300 || days > 400) continue;
        } else {
          // True single-quarter flow only (~70 to 110 days); skip YTD 6M/9M cumulative flows
          if (days < 70 || days > 115) continue;
        }
      }

      const prev = perTag.get(item.end);
      const filed = item.filed || "";
      const fy = typeof item.fy === "number" ? item.fy : null;
      const fp = typeof item.fp === "string" ? item.fp : periodType === "annual" ? "FY" : "Q";
      const valChanged = prev !== undefined && Math.abs(prev.val - item.val) > 1e-6;

      if (!prev || filed >= prev.filed) {
        perTag.set(item.end, {
          val: item.val,
          filed,
          fy,
          fp,
          restated: Boolean(prev && valChanged) || item.form.endsWith("/A"),
          filingsSeen: (prev?.filingsSeen ?? 0) + 1,
        });
      }
    }

    for (const [endDate, entry] of perTag.entries()) {
      if (!result.has(endDate)) {
        result.set(endDate, {
          val: entry.val,
          filed: entry.filed,
          fy: entry.fy,
          fp: entry.fp,
          restated: entry.restated,
        });
      }
    }
  }

  return result;
}

/**
 * Fetches audited US 10-K (up to 10Y+) or 10-Q XBRL facts directly from SEC EDGAR.
 */
export async function fetchSecEdgarBundle(
  symbol: string,
  periodType: Exclude<StatementPeriodType, "ttm">,
  limit = 10
): Promise<StatementBundleResult | null> {
  const sym = symbol.trim().toUpperCase();
  if (!sym || sym.endsWith(".NS") || sym.endsWith(".BO")) return null;

  const map = await getSecMap();
  const meta = map.get(sym) ?? map.get(sym.replace(".", "-"));
  if (!meta) return null;

  const res = await fetchJsonWithRetry<SecCompanyFacts>(
    `https://data.sec.gov/api/xbrl/companyfacts/CIK${meta.cik}.json`,
    {
      headers: { "User-Agent": getSecUserAgent() },
      timeoutMs: 11_000,
      retries: 1,
    }
  );

  if (!res.ok || !res.data?.facts?.["us-gaap"]) {
    recordFiProviderHealth({
      provider: "SEC EDGAR",
      configured: true,
      status: "degraded",
      lastLatencyMs: res.latencyMs,
      lastError: res.error || "SEC XBRL missing",
      note: "Official US SEC 10-K & 10-Q XBRL API.",
    });
    return null;
  }

  recordFiProviderHealth({
    provider: "SEC EDGAR",
    configured: true,
    status: "healthy",
    lastLatencyMs: res.latencyMs,
    lastError: null,
    note: "Official SEC EDGAR 10-K & 10-Q XBRL active.",
  });

  const gaap = res.data.facts["us-gaap"];
  const dei = res.data.facts.dei;

  const rev = extractSecFactsByEnd(
    gaap,
    [
      "RevenueFromContractWithCustomerExcludingAssessedTax",
      "Revenues",
      "SalesRevenueNet",
      "RevenueFromContractWithCustomerIncludingAssessedTax",
      "SalesRevenueGoodsNet",
    ],
    "USD",
    periodType,
    false
  );
  const assets = extractSecFactsByEnd(gaap, ["Assets"], "USD", periodType, true);

  // Align sorted reporting end dates descending (most recent first)
  const ends = Array.from(new Set([...rev.keys(), ...assets.keys()]))
    .filter((d) => rev.has(d) || assets.has(d))
    .sort((a, b) => (a < b ? 1 : -1))
    .slice(0, limit);

  if (ends.length === 0) return null;

  const cogs = extractSecFactsByEnd(gaap, ["CostOfGoodsAndServicesSold", "CostOfRevenue", "CostOfGoodsSold"], "USD", periodType, false);
  const gross = extractSecFactsByEnd(gaap, ["GrossProfit"], "USD", periodType, false);
  const opEx = extractSecFactsByEnd(gaap, ["OperatingExpenses"], "USD", periodType, false);
  const rnd = extractSecFactsByEnd(gaap, ["ResearchAndDevelopmentExpense"], "USD", periodType, false);
  const sga = extractSecFactsByEnd(gaap, ["SellingGeneralAndAdministrativeExpense"], "USD", periodType, false);
  const opInc = extractSecFactsByEnd(gaap, ["OperatingIncomeLoss"], "USD", periodType, false);
  const dep = extractSecFactsByEnd(gaap, ["DepreciationDepletionAndAmortization", "DepreciationAndAmortization", "Depreciation"], "USD", periodType, false);
  const intr = extractSecFactsByEnd(gaap, ["InterestExpense", "InterestExpenseDebt", "InterestAndDebtExpense", "InterestPaidNet"], "USD", periodType, false);
  const ebt = extractSecFactsByEnd(gaap, ["IncomeLossFromContinuingOperationsBeforeIncomeTaxesExtraordinaryItemsNoncontrollingInterest", "IncomeLossFromContinuingOperationsBeforeIncomeTaxesMinorityInterestAndIncomeLossFromEquityMethodInvestments"], "USD", periodType, false);
  const tax = extractSecFactsByEnd(gaap, ["IncomeTaxExpenseBenefit"], "USD", periodType, false);
  const ni = extractSecFactsByEnd(gaap, ["NetIncomeLoss", "ProfitLoss"], "USD", periodType, false);
  const epsB = extractSecFactsByEnd(gaap, ["EarningsPerShareBasic"], "USD/shares", periodType, false);
  const epsD = extractSecFactsByEnd(gaap, ["EarningsPerShareDiluted"], "USD/shares", periodType, false);
  const shB = extractSecFactsByEnd(gaap, ["WeightedAverageNumberOfSharesOutstandingBasic", "CommonStockSharesOutstanding"], "shares", periodType, false);
  const shD = extractSecFactsByEnd(gaap, ["WeightedAverageNumberOfDilutedSharesOutstanding"], "shares", periodType, false);
  const deiSh = extractSecFactsByEnd(dei, ["EntityCommonStockSharesOutstanding"], "shares", periodType, true);

  const cash = extractSecFactsByEnd(gaap, ["CashAndCashEquivalentsAtCarryingValue", "CashCashEquivalentsRestrictedCashAndRestrictedCashEquivalents"], "USD", periodType, true);
  const stInv = extractSecFactsByEnd(gaap, ["MarketableSecuritiesCurrent", "ShortTermInvestments", "AvailableForSaleSecuritiesDebtSecuritiesCurrent"], "USD", periodType, true);
  const rec = extractSecFactsByEnd(gaap, ["AccountsReceivableNetCurrent", "ReceivablesNetCurrent"], "USD", periodType, true);
  const inv = extractSecFactsByEnd(gaap, ["InventoryNet", "Inventories"], "USD", periodType, true);
  const ca = extractSecFactsByEnd(gaap, ["AssetsCurrent"], "USD", periodType, true);
  const ap = extractSecFactsByEnd(gaap, ["AccountsPayableCurrent"], "USD", periodType, true);
  const std = extractSecFactsByEnd(gaap, ["DebtCurrent", "ShortTermBorrowings", "CommercialPaper", "LongTermDebtCurrent"], "USD", periodType, true);
  const ltd = extractSecFactsByEnd(gaap, ["LongTermDebtNoncurrent", "LongTermDebt"], "USD", periodType, true);
  const totDebtDirect = extractSecFactsByEnd(gaap, ["DebtAndCapitalLeaseObligations", "LongTermDebtAndCapitalLeaseObligations"], "USD", periodType, true);
  const cl = extractSecFactsByEnd(gaap, ["LiabilitiesCurrent"], "USD", periodType, true);
  const liab = extractSecFactsByEnd(gaap, ["Liabilities"], "USD", periodType, true);
  const ncl = extractSecFactsByEnd(gaap, ["LiabilitiesNoncurrent"], "USD", periodType, true);
  const eq = extractSecFactsByEnd(gaap, ["StockholdersEquity", "StockholdersEquityIncludingPortionAttributableToNoncontrollingInterest"], "USD", periodType, true);
  const re = extractSecFactsByEnd(gaap, ["RetainedEarningsAccumulatedDeficit"], "USD", periodType, true);
  const mi = extractSecFactsByEnd(gaap, ["MinorityInterest"], "USD", periodType, true);

  const wcChg = extractSecFactsByEnd(gaap, ["IncreaseDecreaseInOperatingCapital"], "USD", periodType, false);
  const ocf = extractSecFactsByEnd(gaap, ["NetCashProvidedByUsedInOperatingActivities"], "USD", periodType, false);
  const capex = extractSecFactsByEnd(gaap, ["PaymentsToAcquirePropertyPlantAndEquipment", "PaymentsToAcquireProductiveAssets"], "USD", periodType, false);
  const acq = extractSecFactsByEnd(gaap, ["PaymentsToAcquireBusinessesNetOfCashAcquired"], "USD", periodType, false);
  const icf = extractSecFactsByEnd(gaap, ["NetCashProvidedByUsedInInvestingActivities"], "USD", periodType, false);
  const debtIss = extractSecFactsByEnd(gaap, ["ProceedsFromIssuanceOfLongTermDebt", "ProceedsFromDebtMaturingInMoreThanThreeMonths"], "USD", periodType, false);
  const debtRep = extractSecFactsByEnd(gaap, ["RepaymentsOfLongTermDebt", "RepaymentsOfDebt"], "USD", periodType, false);
  const divPaid = extractSecFactsByEnd(gaap, ["PaymentsOfDividends", "PaymentsOfDividendsCommonStock"], "USD", periodType, false);
  const buyback = extractSecFactsByEnd(gaap, ["PaymentsForRepurchaseOfCommonStock"], "USD", periodType, false);
  const fcfFin = extractSecFactsByEnd(gaap, ["NetCashProvidedByUsedInFinancingActivities"], "USD", periodType, false);
  const netCashChg = extractSecFactsByEnd(gaap, ["CashCashEquivalentsRestrictedCashAndRestrictedCashEquivalentsPeriodIncreaseDecreaseIncludingExchangeRateEffect", "CashAndCashEquivalentsPeriodIncreaseDecrease"], "USD", periodType, false);

  const retrievedAt = new Date().toISOString();
  const edgarBrowseUrl = `https://www.sec.gov/edgar/browse/?CIK=${meta.cik}`;
  const makeMeta = (endDate: string, src?: ExtractedFact) => {
    const yr = Number(endDate.slice(0, 4));
    const fy = src?.fy ?? (Number.isFinite(yr) ? yr : null);
    const fp =
      periodType === "annual"
        ? "FY"
        : src?.fp && src.fp !== "FY"
          ? src.fp
          : `Q${Math.min(4, Math.max(1, Math.ceil(Number(endDate.slice(5, 7)) / 3)))}`;
    return {
      periodKey: endDate,
      label: periodType === "annual" ? `FY${endDate.slice(0, 4)}` : `${fp} ${endDate.slice(0, 4)} (${endDate.slice(0, 7)})`,
      fiscalYear: fy,
      calendarYear: Number.isFinite(yr) ? yr : null,
      fiscalPeriod: fp,
      periodType,
      reportDate: endDate,
      filingDate: src?.filed ?? null,
      acceptedDate: null,
      currency: "USD",
      reportedUnit: "USD",
      classification: "as_reported" as const,
      restated: src?.restated ?? null,
      sourceProvider: `SEC EDGAR (${periodType === "annual" ? "10-K" : "10-Q"} XBRL)`,
      sourceUrl: edgarBrowseUrl,
      consolidationType: "consolidated" as const,
      unitScale: "base_currency" as const,
      retrievedAt,
    };
  };

  const v = (m: Map<string, ExtractedFact>, d: string): number | null => m.get(d)?.val ?? null;

  const incomeStatements: IncomeStatementRecord[] = ends
    .filter((d) => rev.has(d))
    .map((d) => {
      const rVal = v(rev, d);
      const cVal = v(cogs, d);
      const gpVal = v(gross, d) ?? (rVal !== null && cVal !== null ? rVal - cVal : null);
      const ebitVal = v(opInc, d);
      const daVal = v(dep, d);
      const ebitdaVal =
        ebitVal !== null && daVal !== null ? ebitVal + Math.abs(daVal) : null;
      const shBasic =
        v(shB, d) ??
        (() => {
          const target = Date.parse(d);
          for (const [k, f] of deiSh.entries()) {
            if (Math.abs(Date.parse(k) - target) <= 65 * 86_400_000) return f.val;
          }
          return null;
        })();

      return {
        ...makeMeta(d, rev.get(d)),
        revenue: rVal,
        costOfRevenue: cVal,
        grossProfit: gpVal,
        operatingExpenses: v(opEx, d),
        researchAndDevelopment: v(rnd, d),
        sgaExpenses: v(sga, d),
        ebitda: ebitdaVal,
        depreciationAndAmortization: daVal !== null ? Math.abs(daVal) : null,
        ebit: ebitVal,
        interestExpense: v(intr, d) !== null ? Math.abs(v(intr, d)!) : null,
        incomeBeforeTax: v(ebt, d),
        incomeTax: v(tax, d),
        netIncome: v(ni, d),
        basicEps: v(epsB, d),
        dilutedEps: v(epsD, d),
        basicSharesOutstanding: shBasic,
        dilutedSharesOutstanding: v(shD, d) ?? shBasic,
      };
    });

  const balanceSheets: BalanceSheetRecord[] = ends
    .filter((d) => assets.has(d))
    .map((d) => {
      const aVal = v(assets, d);
      const eqVal = v(eq, d);
      const clVal = v(cl, d);
      const nclVal = v(ncl, d);
      const liabVal =
        v(liab, d) ??
        (clVal !== null && nclVal !== null
          ? clVal + nclVal
          : aVal !== null && eqVal !== null
            ? aVal - eqVal
            : null);
      const stdVal = v(std, d);
      const ltdVal = v(ltd, d);
      const totalDebtVal =
        v(totDebtDirect, d) ??
        (stdVal !== null && ltdVal !== null ? stdVal + ltdVal : ltdVal ?? stdVal);
      const cashVal = v(cash, d);
      const netDebtVal =
        totalDebtVal !== null && cashVal !== null ? totalDebtVal - cashVal : null;

      return {
        ...makeMeta(d, assets.get(d)),
        cashAndCashEquivalents: cashVal,
        shortTermInvestments: v(stInv, d),
        accountsReceivable: v(rec, d),
        inventory: v(inv, d),
        currentAssets: v(ca, d),
        totalAssets: aVal,
        accountsPayable: v(ap, d),
        shortTermDebt: stdVal,
        longTermDebt: ltdVal,
        currentLiabilities: clVal,
        totalLiabilities: liabVal,
        shareholdersEquity: eqVal,
        retainedEarnings: v(re, d),
        totalDebt: totalDebtVal,
        netDebt: netDebtVal,
        minorityInterest: v(mi, d),
      };
    });

  const cashFlows: CashFlowRecord[] = ends
    .filter((d) => ocf.has(d))
    .map((d) => {
      const ocfVal = v(ocf, d);
      const capexRaw = v(capex, d);
      const capexPos = capexRaw !== null ? Math.abs(capexRaw) : null;
      const fcfVal =
        ocfVal !== null && capexPos !== null ? ocfVal - capexPos : null;

      return {
        ...makeMeta(d, ocf.get(d)),
        netIncome: v(ni, d),
        depreciationAndAmortization:
          v(dep, d) !== null ? Math.abs(v(dep, d)!) : null,
        changesInWorkingCapital: v(wcChg, d),
        operatingCashFlow: ocfVal,
        capitalExpenditure: capexPos,
        acquisitions: v(acq, d) !== null ? Math.abs(v(acq, d)!) : null,
        investingCashFlow: v(icf, d),
        debtIssued: v(debtIss, d),
        debtRepaid: v(debtRep, d) !== null ? Math.abs(v(debtRep, d)!) : null,
        dividendsPaid: v(divPaid, d) !== null ? Math.abs(v(divPaid, d)!) : null,
        shareBuybacks: v(buyback, d) !== null ? Math.abs(v(buyback, d)!) : null,
        financingCashFlow: v(fcfFin, d),
        netChangeInCash: v(netCashChg, d),
        freeCashFlow: fcfVal,
      };
    });

  return {
    providerName: `SEC EDGAR (${periodType === "annual" ? "10-K" : "10-Q"} XBRL)`,
    companyName: res.data.entityName || meta.title,
    currency: "USD",
    cik: meta.cik,
    retrievedAt,
    incomeStatements,
    balanceSheets,
    cashFlows,
  };
}
