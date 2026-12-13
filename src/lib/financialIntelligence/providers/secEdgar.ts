import { buildCanonicalId } from "../identity";
import {
  buildPeriodBoundary,
  deriveStandaloneQ4Bundles,
  makeFieldProvenance,
  normalizeFiscalPeriod,
} from "../periods";
import type {
  BalanceSheetRecord,
  CashFlowRecord,
  CompanySearchResult,
  ExchangeCode,
  FieldProvenanceEntry,
  IncomeStatementRecord,
  StatementPeriodType,
} from "../types";
import {
  classifyIndustry,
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
    "ifrs-full"?: Record<
      string,
      { units?: { USD?: SecFact[]; shares?: SecFact[]; "USD/shares"?: SecFact[] } }
    >;
    dei?: Record<string, { units?: { shares?: SecFact[] } }>;
  };
}

export interface SecTickerEntry {
  cik: string;
  ticker: string;
  title: string;
  exchange: ExchangeCode;
  rawExchange: string | null;
}

export interface SecSubmissionsProfile {
  cik: string;
  entityName: string | null;
  tickers: string[];
  exchanges: ExchangeCode[];
  sicDescription: string | null;
  fiscalYearEnd: string | null; // MM-DD normalized
  websiteDomain: string | null;
  country: string | null;
  recentForms: string[];
  isForeignPrivateIssuer: boolean;
}

let secMapCache: {
  expiresAt: number;
  byTicker: Map<string, SecTickerEntry[]>;
  allEntries: SecTickerEntry[];
} | null = null;

const secSubCache = new Map<
  string,
  { expiresAt: number; data: SecSubmissionsProfile | null }
>();

export function resetSecCacheForTests() {
  secMapCache = null;
  secSubCache.clear();
}

function normalizeSecExchange(raw: unknown): ExchangeCode {
  const u = String(raw || "").trim().toUpperCase();
  if (u.includes("NASDAQ")) return "NASDAQ";
  if (u === "NYSE" || u.startsWith("NYSE")) return "NYSE";
  return "OTHER";
}

function normalizeFiscalYearEnd(raw: unknown): string | null {
  const s = String(raw || "").trim();
  if (/^\d{4}$/.test(s)) {
    return `${s.slice(0, 2)}-${s.slice(2, 4)}`;
  }
  return null;
}

function extractDomain(rawUrl: unknown): string | null {
  if (typeof rawUrl !== "string" || !rawUrl.trim()) return null;
  const normalized = /^https?:\/\//i.test(rawUrl.trim())
    ? rawUrl.trim()
    : `https://${rawUrl.trim()}`;
  try {
    return new URL(normalized).hostname.replace(/^www\./i, "").toLowerCase();
  } catch {
    return null;
  }
}

async function getSecMap(): Promise<{
  byTicker: Map<string, SecTickerEntry[]>;
  allEntries: SecTickerEntry[];
}> {
  if (secMapCache && secMapCache.expiresAt > Date.now()) {
    return { byTicker: secMapCache.byTicker, allEntries: secMapCache.allEntries };
  }

  const byTicker = new Map<string, SecTickerEntry[]>();
  const allEntries: SecTickerEntry[] = [];

  const pushEntry = (entry: SecTickerEntry) => {
    allEntries.push(entry);
    const list = byTicker.get(entry.ticker) ?? [];
    if (!list.some((x) => x.cik === entry.cik && x.exchange === entry.exchange)) {
      list.push(entry);
      byTicker.set(entry.ticker, list);
    }
  };

  // Primary: official SEC exchange-qualified index [cik, name, ticker, exchange]
  const exRes = await fetchJsonWithRetry<{
    fields?: string[];
    data?: Array<[number, string, string, string | null]>;
  }>("https://www.sec.gov/files/company_tickers_exchange.json", {
    headers: { "User-Agent": getSecUserAgent() },
    timeoutMs: 8000,
    retries: 1,
  });

  if (exRes.ok && Array.isArray(exRes.data?.data)) {
    for (const row of exRes.data.data) {
      const cikRaw = row?.[0];
      const name = typeof row?.[1] === "string" ? row[1].trim() : "";
      const ticker = typeof row?.[2] === "string" ? row[2].trim().toUpperCase() : "";
      const rawExchange = typeof row?.[3] === "string" ? row[3].trim() : null;
      if (!ticker || !cikRaw) continue;
      pushEntry({
        cik: String(cikRaw).padStart(10, "0"),
        ticker,
        title: name || ticker,
        exchange: normalizeSecExchange(rawExchange),
        rawExchange,
      });
    }
  } else {
    // Fallback: company_tickers.json (still preserves duplicate tickers via array buckets)
    const res = await fetchJsonWithRetry<
      Record<string, { cik_str: number; ticker: string; title: string }>
    >("https://www.sec.gov/files/company_tickers.json", {
      headers: { "User-Agent": getSecUserAgent() },
      timeoutMs: 8000,
      retries: 1,
    });

    if (res.ok && res.data && typeof res.data === "object") {
      for (const row of Object.values(res.data)) {
        if (!row?.ticker || !row.cik_str) continue;
        const ticker = row.ticker.trim().toUpperCase();
        pushEntry({
          cik: String(row.cik_str).padStart(10, "0"),
          ticker,
          title: row.title || ticker,
          exchange: "OTHER",
          rawExchange: null,
        });
      }
    }
  }

  if (allEntries.length > 0) {
    secMapCache = {
      expiresAt: Date.now() + TICKER_TTL_MS,
      byTicker,
      allEntries,
    };
  }
  return { byTicker, allEntries };
}

/**
 * Resolves a US ticker against the official SEC exchange + CIK directory,
 * preferring the explicitly requested exchange (`NASDAQ` or `NYSE`) and reporting collisions cleanly.
 */
export async function resolveSecEntity(
  symbol: string,
  exchangeHint?: ExchangeCode
): Promise<{
  match: SecTickerEntry | null;
  collisions: SecTickerEntry[];
}> {
  const sym = symbol.trim().toUpperCase();
  if (!sym || sym.endsWith(".NS") || sym.endsWith(".BO")) {
    return { match: null, collisions: [] };
  }

  const { byTicker } = await getSecMap();
  const candidates = [
    ...(byTicker.get(sym) ?? []),
    ...(sym.includes(".") ? byTicker.get(sym.replace(/\./g, "-")) ?? [] : []),
  ];

  // Deduplicate by CIK+exchange
  const uniq: SecTickerEntry[] = [];
  const seen = new Set<string>();
  for (const c of candidates) {
    const k = `${c.cik}:${c.exchange}`;
    if (!seen.has(k)) {
      seen.add(k);
      uniq.push(c);
    }
  }

  if (uniq.length === 0) return { match: null, collisions: [] };

  let match: SecTickerEntry | null = null;
  if (exchangeHint === "NASDAQ" || exchangeHint === "NYSE") {
    // Strictly match explicit primary exchange; fall back to OTHER only when SEC company_tickers lacks exchange tags
    match =
      uniq.find((c) => c.exchange === exchangeHint) ??
      uniq.find((c) => c.exchange === "OTHER") ??
      null;
  } else {
    // When exchange is omitted, prefer primary US exchanges over OTC/null
    match =
      uniq.find((c) => c.exchange === "NASDAQ" || c.exchange === "NYSE") ??
      uniq[0];
  }

  return {
    match,
    collisions: uniq.length > 1 ? uniq : [],
  };
}

/**
 * Searches official SEC EDGAR company directory (`NASDAQ` and `NYSE` issuers) with CIK metadata.
 */
export async function searchSecCompanies(
  query: string,
  exchangeFilter?: "ALL" | "INDIA" | "US" | ExchangeCode
): Promise<CompanySearchResult[]> {
  if (
    exchangeFilter === "INDIA" ||
    exchangeFilter === "NSE" ||
    exchangeFilter === "BSE"
  ) {
    return [];
  }
  const q = query.trim().toUpperCase();
  if (!q) return [];

  const { allEntries } = await getSecMap();
  const out: CompanySearchResult[] = [];
  for (const row of allEntries) {
    if (row.exchange !== "NASDAQ" && row.exchange !== "NYSE") continue;
    if (
      (exchangeFilter === "NASDAQ" || exchangeFilter === "NYSE") &&
      row.exchange !== exchangeFilter
    ) {
      continue;
    }
    if (row.ticker.includes(q) || row.title.toUpperCase().includes(q)) {
      out.push({
        symbol: row.ticker,
        canonicalId: buildCanonicalId({ exchange: row.exchange, symbol: row.ticker }),
        displayTicker: row.ticker,
        name: row.title,
        exchange: row.exchange,
        region: "US",
        currency: "USD",
        sector: null,
        industry: null,
        industryClass: classifyIndustry(null, null, row.ticker),
        sourceProvider: "SEC EDGAR",
        cik: row.cik,
      });
    }
    if (out.length >= 25) break;
  }
  return out;
}

/**
 * Fetches official SEC EDGAR issuer profile and recent filing form metadata (`10-K`/`10-Q` vs `20-F`/`6-K`).
 */
export async function fetchSecCompanyProfile(
  cik: string
): Promise<SecSubmissionsProfile | null> {
  const cleanCik = cik.trim().padStart(10, "0");
  if (!/^\d{10}$/.test(cleanCik)) return null;

  const cached = secSubCache.get(cleanCik);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.data;
  }

  const res = await fetchJsonWithRetry<{
    cik?: string;
    name?: string;
    tickers?: string[];
    exchanges?: Array<string | null>;
    sicDescription?: string;
    fiscalYearEnd?: string;
    website?: string;
    investorWebsite?: string;
    stateOfIncorporationDescription?: string;
    addresses?: { business?: { country?: string; stateOrCountryDescription?: string } };
    filings?: { recent?: { form?: string[] } };
  }>(`https://data.sec.gov/submissions/CIK${cleanCik}.json`, {
    headers: { "User-Agent": getSecUserAgent() },
    timeoutMs: 7000,
    retries: 0,
  });

  if (!res.ok || !res.data) {
    return null;
  }

  const d = res.data;
  const relevantFormSet = new Set([
    "10-K",
    "10-K/A",
    "10-Q",
    "10-Q/A",
    "20-F",
    "20-F/A",
    "40-F",
    "6-K",
  ]);
  const recentForms = Array.from(
    new Set((d.filings?.recent?.form || []).filter((f) => relevantFormSet.has(f)))
  );
  const exchanges = Array.from(
    new Set(
      (d.exchanges || [])
        .map((e) => normalizeSecExchange(e))
        .filter((e): e is ExchangeCode => e !== "OTHER")
    )
  );
  const profile: SecSubmissionsProfile = {
    cik: cleanCik,
    entityName: typeof d.name === "string" ? d.name.trim() : null,
    tickers: Array.isArray(d.tickers) ? d.tickers : [],
    exchanges,
    sicDescription:
      typeof d.sicDescription === "string" && d.sicDescription.trim()
        ? d.sicDescription.trim()
        : null,
    fiscalYearEnd: normalizeFiscalYearEnd(d.fiscalYearEnd),
    websiteDomain: extractDomain(d.website) || extractDomain(d.investorWebsite),
    country:
      typeof d.addresses?.business?.country === "string"
        ? d.addresses.business.country
        : typeof d.stateOfIncorporationDescription === "string"
          ? d.stateOfIncorporationDescription
          : null,
    recentForms,
    isForeignPrivateIssuer: recentForms.some(
      (f) => f === "20-F" || f === "20-F/A" || f === "40-F" || f === "6-K"
    ),
  };

  secSubCache.set(cleanCik, {
    expiresAt: Date.now() + TICKER_TTL_MS,
    data: profile,
  });
  return profile;
}

interface ExtractedFact {
  val: number;
  start?: string;
  filed: string;
  fy: number | null;
  fp: string;
  restated: boolean;
  matchedTag: string;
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
      ? new Set(["10-K", "10-K/A", "20-F", "20-F/A"])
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
          // True discrete single-quarter flow only (~65 to 120 days); strictly skip YTD 6M/9M cumulative flows
          if (days < 65 || days > 120) continue;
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
          start: item.start,
          filed,
          fy,
          fp,
          restated: Boolean(prev && valChanged) || item.form.endsWith("/A"),
          matchedTag: tag,
          filingsSeen: (prev?.filingsSeen ?? 0) + 1,
        });
      }
    }

    for (const [endDate, entry] of perTag.entries()) {
      if (!result.has(endDate)) {
        result.set(endDate, {
          val: entry.val,
          start: entry.start,
          filed: entry.filed,
          fy: entry.fy,
          fp: entry.fp,
          restated: entry.restated,
          matchedTag: entry.matchedTag,
        });
      }
    }
  }

  return result;
}

function extractSecStatementsForMode(params: {
  gaap: Record<string, { units?: Record<string, SecFact[] | undefined> }> | undefined;
  dei: Record<string, { units?: { shares?: SecFact[] } }> | undefined;
  cik: string;
  periodType: Exclude<StatementPeriodType, "ttm">;
  limit: number;
  useIfrs: boolean;
  fiscalYearEnd: string | null;
  retrievedAt: string;
}): {
  ends: string[];
  incomeStatements: IncomeStatementRecord[];
  balanceSheets: BalanceSheetRecord[];
  cashFlows: CashFlowRecord[];
} {
  const { gaap, dei, cik, periodType, limit, useIfrs, fiscalYearEnd, retrievedAt } = params;

  const rev = extractSecFactsByEnd(
    gaap,
    useIfrs
      ? ["RevenueFromContractsWithCustomers", "Revenue"]
      : [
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

  const ends = Array.from(new Set([...rev.keys(), ...assets.keys()]))
    .filter((d) => rev.has(d) || assets.has(d))
    .sort((a, b) => (a < b ? 1 : -1))
    .slice(0, limit);

  if (ends.length === 0) {
    return { ends, incomeStatements: [], balanceSheets: [], cashFlows: [] };
  }

  const cogs = extractSecFactsByEnd(
    gaap,
    useIfrs ? ["CostOfSales"] : ["CostOfGoodsAndServicesSold", "CostOfRevenue", "CostOfGoodsSold"],
    "USD",
    periodType,
    false
  );
  const gross = extractSecFactsByEnd(gaap, ["GrossProfit"], "USD", periodType, false);
  const opEx = extractSecFactsByEnd(gaap, ["OperatingExpenses"], "USD", periodType, false);
  const rnd = extractSecFactsByEnd(gaap, ["ResearchAndDevelopmentExpense"], "USD", periodType, false);
  const sga = extractSecFactsByEnd(gaap, ["SellingGeneralAndAdministrativeExpense"], "USD", periodType, false);
  const opInc = extractSecFactsByEnd(
    gaap,
    useIfrs ? ["ProfitLossFromOperatingActivities", "OperatingIncomeLoss"] : ["OperatingIncomeLoss"],
    "USD",
    periodType,
    false
  );
  const dep = extractSecFactsByEnd(gaap, ["DepreciationDepletionAndAmortization", "DepreciationAndAmortization", "Depreciation"], "USD", periodType, false);
  const intr = extractSecFactsByEnd(gaap, ["InterestExpense", "InterestExpenseDebt", "InterestAndDebtExpense", "InterestPaidNet"], "USD", periodType, false);
  const otherIncExp = extractSecFactsByEnd(
    gaap,
    ["NonoperatingIncomeExpense", "OtherNonoperatingIncomeExpense"],
    "USD",
    periodType,
    false
  );
  const ebt = extractSecFactsByEnd(
    gaap,
    useIfrs
      ? ["ProfitLossBeforeTax", "AccountingProfit"]
      : ["IncomeLossFromContinuingOperationsBeforeIncomeTaxesExtraordinaryItemsNoncontrollingInterest", "IncomeLossFromContinuingOperationsBeforeIncomeTaxesMinorityInterestAndIncomeLossFromEquityMethodInvestments"],
    "USD",
    periodType,
    false
  );
  const tax = extractSecFactsByEnd(
    gaap,
    useIfrs ? ["IncomeTaxExpenseContinuingOperations"] : ["IncomeTaxExpenseBenefit"],
    "USD",
    periodType,
    false
  );
  const ni = extractSecFactsByEnd(
    gaap,
    useIfrs ? ["ProfitLoss"] : ["NetIncomeLoss", "ProfitLoss"],
    "USD",
    periodType,
    false
  );
  const epsB = extractSecFactsByEnd(
    gaap,
    useIfrs ? ["BasicEarningsLossPerShare"] : ["EarningsPerShareBasic"],
    "USD/shares",
    periodType,
    false
  );
  const epsD = extractSecFactsByEnd(
    gaap,
    useIfrs ? ["DilutedEarningsLossPerShare"] : ["EarningsPerShareDiluted"],
    "USD/shares",
    periodType,
    false
  );
  const shB = extractSecFactsByEnd(gaap, ["WeightedAverageNumberOfSharesOutstandingBasic", "CommonStockSharesOutstanding"], "shares", periodType, false);
  const shD = extractSecFactsByEnd(gaap, ["WeightedAverageNumberOfDilutedSharesOutstanding"], "shares", periodType, false);
  const deiSh = extractSecFactsByEnd(dei, ["EntityCommonStockSharesOutstanding"], "shares", periodType, true);

  const cash = extractSecFactsByEnd(
    gaap,
    useIfrs ? ["CashAndCashEquivalents"] : ["CashAndCashEquivalentsAtCarryingValue", "CashCashEquivalentsRestrictedCashAndRestrictedCashEquivalents"],
    "USD",
    periodType,
    true
  );
  const stInv = extractSecFactsByEnd(gaap, ["MarketableSecuritiesCurrent", "ShortTermInvestments", "AvailableForSaleSecuritiesDebtSecuritiesCurrent"], "USD", periodType, true);
  const rec = extractSecFactsByEnd(gaap, ["AccountsReceivableNetCurrent", "ReceivablesNetCurrent"], "USD", periodType, true);
  const inv = extractSecFactsByEnd(gaap, ["InventoryNet", "Inventories"], "USD", periodType, true);
  const oca = extractSecFactsByEnd(gaap, ["OtherAssetsCurrent", "PrepaidExpenseAndOtherAssetsCurrent"], "USD", periodType, true);
  const ca = extractSecFactsByEnd(gaap, useIfrs ? ["CurrentAssets"] : ["AssetsCurrent"], "USD", periodType, true);
  const ppe = extractSecFactsByEnd(
    gaap,
    useIfrs ? ["PropertyPlantAndEquipment"] : ["PropertyPlantAndEquipmentNet"],
    "USD",
    periodType,
    true
  );
  const gw = extractSecFactsByEnd(gaap, ["Goodwill"], "USD", periodType, true);
  const intang = extractSecFactsByEnd(
    gaap,
    useIfrs ? ["IntangibleAssetsOtherThanGoodwill"] : ["IntangibleAssetsNetExcludingGoodwill", "FiniteLivedIntangibleAssetsNet"],
    "USD",
    periodType,
    true
  );
  const onca = extractSecFactsByEnd(gaap, ["OtherAssetsNoncurrent", "AssetsNoncurrent"], "USD", periodType, true);
  const ap = extractSecFactsByEnd(gaap, ["AccountsPayableCurrent"], "USD", periodType, true);
  const std = extractSecFactsByEnd(gaap, ["DebtCurrent", "ShortTermBorrowings", "CommercialPaper", "LongTermDebtCurrent"], "USD", periodType, true);
  const ltd = extractSecFactsByEnd(gaap, ["LongTermDebtNoncurrent", "LongTermDebt"], "USD", periodType, true);
  const totDebtDirect = extractSecFactsByEnd(gaap, ["DebtAndCapitalLeaseObligations", "LongTermDebtAndCapitalLeaseObligations"], "USD", periodType, true);
  const leaseLiab = extractSecFactsByEnd(gaap, ["OperatingLeaseLiability", "LeaseLiability"], "USD", periodType, true);
  const ocl = extractSecFactsByEnd(gaap, ["OtherLiabilitiesCurrent", "AccruedLiabilitiesCurrent"], "USD", periodType, true);
  const oncl = extractSecFactsByEnd(gaap, ["OtherLiabilitiesNoncurrent"], "USD", periodType, true);
  const cl = extractSecFactsByEnd(gaap, useIfrs ? ["CurrentLiabilities"] : ["LiabilitiesCurrent"], "USD", periodType, true);
  const liab = extractSecFactsByEnd(gaap, ["Liabilities"], "USD", periodType, true);
  const ncl = extractSecFactsByEnd(gaap, ["LiabilitiesNoncurrent"], "USD", periodType, true);
  const eq = extractSecFactsByEnd(
    gaap,
    useIfrs ? ["Equity", "EquityAttributableToOwnersOfParent"] : ["StockholdersEquity", "StockholdersEquityIncludingPortionAttributableToNoncontrollingInterest"],
    "USD",
    periodType,
    true
  );
  const re = extractSecFactsByEnd(gaap, ["RetainedEarningsAccumulatedDeficit", "RetainedEarnings"], "USD", periodType, true);
  const mi = extractSecFactsByEnd(gaap, ["MinorityInterest", "NoncontrollingInterests"], "USD", periodType, true);
  const liabAndEq = extractSecFactsByEnd(
    gaap,
    useIfrs ? ["EquityAndLiabilities"] : ["LiabilitiesAndStockholdersEquity"],
    "USD",
    periodType,
    true
  );

  const sbc = extractSecFactsByEnd(gaap, ["ShareBasedCompensation", "AllocatedShareBasedCompensationExpense"], "USD", periodType, false);
  const defTax = extractSecFactsByEnd(gaap, ["DeferredIncomeTaxExpenseBenefit"], "USD", periodType, false);
  const wcChg = extractSecFactsByEnd(gaap, ["IncreaseDecreaseInOperatingCapital"], "USD", periodType, false);
  const ocf = extractSecFactsByEnd(
    gaap,
    useIfrs ? ["CashFlowsFromUsedInOperatingActivities"] : ["NetCashProvidedByUsedInOperatingActivities"],
    "USD",
    periodType,
    false
  );
  const capex = extractSecFactsByEnd(gaap, ["PaymentsToAcquirePropertyPlantAndEquipment", "PaymentsToAcquireProductiveAssets"], "USD", periodType, false);
  const acq = extractSecFactsByEnd(gaap, ["PaymentsToAcquireBusinessesNetOfCashAcquired"], "USD", periodType, false);
  const icf = extractSecFactsByEnd(
    gaap,
    useIfrs ? ["CashFlowsFromUsedInInvestingActivities"] : ["NetCashProvidedByUsedInInvestingActivities"],
    "USD",
    periodType,
    false
  );
  const debtIss = extractSecFactsByEnd(gaap, ["ProceedsFromIssuanceOfLongTermDebt", "ProceedsFromDebtMaturingInMoreThanThreeMonths"], "USD", periodType, false);
  const debtRep = extractSecFactsByEnd(gaap, ["RepaymentsOfLongTermDebt", "RepaymentsOfDebt"], "USD", periodType, false);
  const eqIss = extractSecFactsByEnd(gaap, ["ProceedsFromIssuanceOfCommonStock"], "USD", periodType, false);
  const divPaid = extractSecFactsByEnd(gaap, ["PaymentsOfDividends", "PaymentsOfDividendsCommonStock"], "USD", periodType, false);
  const buyback = extractSecFactsByEnd(gaap, ["PaymentsForRepurchaseOfCommonStock"], "USD", periodType, false);
  const fcfFin = extractSecFactsByEnd(
    gaap,
    useIfrs ? ["CashFlowsFromUsedInFinancingActivities"] : ["NetCashProvidedByUsedInFinancingActivities"],
    "USD",
    periodType,
    false
  );
  const netCashChg = extractSecFactsByEnd(gaap, ["CashCashEquivalentsRestrictedCashAndRestrictedCashEquivalentsPeriodIncreaseDecreaseIncludingExchangeRateEffect", "CashAndCashEquivalentsPeriodIncreaseDecrease"], "USD", periodType, false);

  const edgarBrowseUrl = `https://www.sec.gov/edgar/browse/?CIK=${cik}`;
  const providerLabel = useIfrs
    ? "SEC EDGAR (20-F IFRS XBRL)"
    : `SEC EDGAR (${periodType === "annual" ? "10-K/20-F" : "10-Q"} XBRL)`;
  const accountingStandard: "US-GAAP" | "IFRS" = useIfrs ? "IFRS" : "US-GAAP";

  const makeMeta = (endDate: string, src?: ExtractedFact, isPointInTime = false) => {
    const fyeResolved = fiscalYearEnd ?? (periodType === "annual" && endDate.length === 10 ? endDate.slice(5, 10) : null);
    const norm = normalizeFiscalPeriod({
      endIso: endDate,
      periodType,
      fiscalYearEnd: fyeResolved,
      // Never inherit comparative filing's `src.fy` because prior-year comparative facts carry the later filing's fy
      explicitFiscalYear: null,
      explicitFiscalPeriod: src?.fp && src.fp !== "FY" ? src.fp : null,
    });
    const boundary = isPointInTime
      ? { periodStartDate: endDate, periodEndDate: endDate, periodDurationDays: 1 }
      : buildPeriodBoundary(endDate, periodType, src?.start);

    return {
      periodKey: endDate,
      label: norm.label,
      fiscalYear: norm.fiscalYear,
      calendarYear: norm.calendarYear,
      fiscalPeriod: norm.fiscalPeriod,
      periodType,
      reportDate: endDate,
      periodStartDate: boundary.periodStartDate,
      periodEndDate: boundary.periodEndDate,
      periodDurationDays: boundary.periodDurationDays,
      fiscalYearEnd: fyeResolved,
      accountingStandard,
      filingDate: src?.filed ?? null,
      acceptedDate: null,
      currency: "USD",
      reportedUnit: "USD",
      classification: "as_reported" as const,
      restated: src?.restated ?? null,
      sourceProvider: providerLabel,
      sourceUrl: edgarBrowseUrl,
      consolidationType: "consolidated" as const,
      unitScale: "base_currency" as const,
      retrievedAt,
    };
  };

  const trackFact = (
    prov: Record<string, FieldProvenanceEntry>,
    meta: ReturnType<typeof makeMeta>,
    field: string,
    fact: ExtractedFact | undefined,
    normalizedVal: number | null,
    opts?: { unit?: string; derivedTag?: string; derivationFormula?: string }
  ) => {
    if (normalizedVal === null) return;
    prov[field] = makeFieldProvenance({
      provider: providerLabel,
      sourceConcept: fact?.matchedTag ?? opts?.derivedTag ?? field,
      reportedValue: fact?.val ?? null,
      normalizedValue: normalizedVal,
      currency: "USD",
      originalUnit: opts?.unit ?? "USD",
      scaleFactor: 1,
      fiscalPeriod: meta.fiscalPeriod,
      filingDate: fact?.filed || meta.filingDate,
      retrievedAt,
      sourceUrl: edgarBrowseUrl,
      isDerived: !fact && Boolean(opts?.derivationFormula),
      derivationFormula: opts?.derivationFormula,
    });
  };

  const v = (m: Map<string, ExtractedFact>, d: string): number | null => m.get(d)?.val ?? null;

  const incomeStatements: IncomeStatementRecord[] = ends
    .filter((d) => rev.has(d))
    .map((d) => {
      const meta = makeMeta(d, rev.get(d), false);
      const prov: Record<string, FieldProvenanceEntry> = {};
      const rVal = v(rev, d);
      const cVal = v(cogs, d);
      const gpReported = v(gross, d);
      const gpVal = gpReported ?? (rVal !== null && cVal !== null ? rVal - cVal : null);
      const opIncVal = v(opInc, d);
      const daRaw = v(dep, d);
      const daVal = daRaw !== null ? Math.abs(daRaw) : null;
      const ebitdaVal =
        opIncVal !== null && daVal !== null ? opIncVal + daVal : null;
      const shBasic =
        v(shB, d) ??
        (() => {
          const target = Date.parse(d);
          for (const [k, f] of deiSh.entries()) {
            if (Math.abs(Date.parse(k) - target) <= 65 * 86_400_000) return f.val;
          }
          return null;
        })();
      const shDiluted = v(shD, d) ?? shBasic;
      const intrVal = v(intr, d) !== null ? Math.abs(v(intr, d)!) : null;

      trackFact(prov, meta, "revenue", rev.get(d), rVal);
      trackFact(prov, meta, "costOfRevenue", cogs.get(d), cVal);
      trackFact(prov, meta, "grossProfit", gross.get(d), gpVal, {
        derivedTag: "revenue - costOfRevenue",
        derivationFormula: gpReported === null && gpVal !== null ? "Revenue - CostOfRevenue" : undefined,
      });
      trackFact(prov, meta, "operatingExpenses", opEx.get(d), v(opEx, d));
      trackFact(prov, meta, "researchAndDevelopment", rnd.get(d), v(rnd, d));
      trackFact(prov, meta, "sgaExpenses", sga.get(d), v(sga, d));
      trackFact(prov, meta, "operatingIncome", opInc.get(d), opIncVal);
      trackFact(prov, meta, "ebit", opInc.get(d), opIncVal);
      trackFact(prov, meta, "depreciationAndAmortization", dep.get(d), daVal);
      trackFact(prov, meta, "ebitda", undefined, ebitdaVal, {
        derivedTag: "OperatingIncomeLoss + |DA|",
        derivationFormula: ebitdaVal !== null ? "OperatingIncome + abs(D&A)" : undefined,
      });
      trackFact(prov, meta, "interestExpense", intr.get(d), intrVal);
      trackFact(prov, meta, "otherIncomeExpense", otherIncExp.get(d), v(otherIncExp, d));
      trackFact(prov, meta, "incomeBeforeTax", ebt.get(d), v(ebt, d));
      trackFact(prov, meta, "incomeTax", tax.get(d), v(tax, d));
      trackFact(prov, meta, "netIncome", ni.get(d), v(ni, d));
      trackFact(prov, meta, "basicEps", epsB.get(d), v(epsB, d), { unit: "USD/share" });
      trackFact(prov, meta, "dilutedEps", epsD.get(d), v(epsD, d), { unit: "USD/share" });
      trackFact(prov, meta, "basicSharesOutstanding", shB.get(d), shBasic, { unit: "shares" });
      trackFact(prov, meta, "dilutedSharesOutstanding", shD.get(d), shDiluted, { unit: "shares" });

      return {
        ...meta,
        fieldProvenance: prov,
        revenue: rVal,
        costOfRevenue: cVal,
        grossProfit: gpVal,
        operatingExpenses: v(opEx, d),
        researchAndDevelopment: v(rnd, d),
        sgaExpenses: v(sga, d),
        operatingIncome: opIncVal,
        ebitda: ebitdaVal,
        depreciationAndAmortization: daVal,
        ebit: opIncVal,
        interestExpense: intrVal,
        otherIncomeExpense: v(otherIncExp, d),
        incomeBeforeTax: v(ebt, d),
        incomeTax: v(tax, d),
        netIncome: v(ni, d),
        basicEps: v(epsB, d),
        dilutedEps: v(epsD, d),
        basicSharesOutstanding: shBasic,
        dilutedSharesOutstanding: shDiluted,
      };
    });

  const balanceSheets: BalanceSheetRecord[] = ends
    .filter((d) => assets.has(d))
    .map((d) => {
      const meta = makeMeta(d, assets.get(d), true);
      const prov: Record<string, FieldProvenanceEntry> = {};
      const aVal = v(assets, d);
      const eqVal = v(eq, d);
      const clVal = v(cl, d);
      const nclVal = v(ncl, d);
      const liabDirect = v(liab, d);
      const liabVal =
        liabDirect ??
        (clVal !== null && nclVal !== null
          ? clVal + nclVal
          : aVal !== null && eqVal !== null
            ? aVal - eqVal
            : null);
      const stdVal = v(std, d);
      const ltdVal = v(ltd, d);
      const totDebtReported = v(totDebtDirect, d);
      const totalDebtVal =
        totDebtReported ??
        (stdVal !== null && ltdVal !== null ? stdVal + ltdVal : ltdVal ?? stdVal);
      const cashVal = v(cash, d);
      const netDebtVal =
        totalDebtVal !== null && cashVal !== null ? totalDebtVal - cashVal : null;
      const tleReported = v(liabAndEq, d);
      const tleVal =
        tleReported ??
        (liabVal !== null && eqVal !== null ? liabVal + eqVal + (v(mi, d) ?? 0) : null);

      trackFact(prov, meta, "cashAndCashEquivalents", cash.get(d), cashVal);
      trackFact(prov, meta, "shortTermInvestments", stInv.get(d), v(stInv, d));
      trackFact(prov, meta, "accountsReceivable", rec.get(d), v(rec, d));
      trackFact(prov, meta, "inventory", inv.get(d), v(inv, d));
      trackFact(prov, meta, "otherCurrentAssets", oca.get(d), v(oca, d));
      trackFact(prov, meta, "currentAssets", ca.get(d), v(ca, d));
      trackFact(prov, meta, "propertyPlantEquipment", ppe.get(d), v(ppe, d));
      trackFact(prov, meta, "goodwill", gw.get(d), v(gw, d));
      trackFact(prov, meta, "intangibleAssets", intang.get(d), v(intang, d));
      trackFact(prov, meta, "otherNonCurrentAssets", onca.get(d), v(onca, d));
      trackFact(prov, meta, "totalAssets", assets.get(d), aVal);
      trackFact(prov, meta, "accountsPayable", ap.get(d), v(ap, d));
      trackFact(prov, meta, "shortTermDebt", std.get(d), stdVal);
      trackFact(prov, meta, "longTermDebt", ltd.get(d), ltdVal);
      trackFact(prov, meta, "leaseLiabilities", leaseLiab.get(d), v(leaseLiab, d));
      trackFact(prov, meta, "otherCurrentLiabilities", ocl.get(d), v(ocl, d));
      trackFact(prov, meta, "otherNonCurrentLiabilities", oncl.get(d), v(oncl, d));
      trackFact(prov, meta, "currentLiabilities", cl.get(d), clVal);
      trackFact(prov, meta, "totalLiabilities", liab.get(d), liabVal, {
        derivedTag: "LiabilitiesCurrent + LiabilitiesNoncurrent | Assets - Equity",
        derivationFormula: liabDirect === null && liabVal !== null ? "Derived from balance components" : undefined,
      });
      trackFact(prov, meta, "shareholdersEquity", eq.get(d), eqVal);
      trackFact(prov, meta, "retainedEarnings", re.get(d), v(re, d));
      trackFact(prov, meta, "totalDebt", totDebtDirect.get(d), totalDebtVal, {
        derivedTag: "DebtCurrent + LongTermDebt",
        derivationFormula: totDebtReported === null && stdVal !== null && ltdVal !== null ? "ShortTermDebt + LongTermDebt" : undefined,
      });
      trackFact(prov, meta, "netDebt", undefined, netDebtVal, {
        derivedTag: "TotalDebt - CashAndCashEquivalents",
        derivationFormula: netDebtVal !== null ? "TotalDebt - CashAndCashEquivalents" : undefined,
      });
      trackFact(prov, meta, "minorityInterest", mi.get(d), v(mi, d));
      trackFact(prov, meta, "totalLiabilitiesAndEquity", liabAndEq.get(d), tleVal, {
        derivedTag: "Liabilities + StockholdersEquity",
        derivationFormula: tleReported === null && tleVal !== null ? "TotalLiabilities + ShareholdersEquity (+ NCI)" : undefined,
      });

      return {
        ...meta,
        fieldProvenance: prov,
        cashAndCashEquivalents: cashVal,
        shortTermInvestments: v(stInv, d),
        accountsReceivable: v(rec, d),
        inventory: v(inv, d),
        otherCurrentAssets: v(oca, d),
        currentAssets: v(ca, d),
        propertyPlantEquipment: v(ppe, d),
        goodwill: v(gw, d),
        intangibleAssets: v(intang, d),
        otherNonCurrentAssets: v(onca, d),
        totalAssets: aVal,
        accountsPayable: v(ap, d),
        shortTermDebt: stdVal,
        longTermDebt: ltdVal,
        leaseLiabilities: v(leaseLiab, d),
        otherCurrentLiabilities: v(ocl, d),
        otherNonCurrentLiabilities: v(oncl, d),
        currentLiabilities: clVal,
        totalLiabilities: liabVal,
        shareholdersEquity: eqVal,
        retainedEarnings: v(re, d),
        totalDebt: totalDebtVal,
        netDebt: netDebtVal,
        minorityInterest: v(mi, d),
        totalLiabilitiesAndEquity: tleVal,
      };
    });

  const cashFlows: CashFlowRecord[] = ends
    .filter((d) => ocf.has(d))
    .map((d) => {
      const meta = makeMeta(d, ocf.get(d), false);
      const prov: Record<string, FieldProvenanceEntry> = {};
      const ocfVal = v(ocf, d);
      const capexRaw = v(capex, d);
      const capexPos = capexRaw !== null ? Math.abs(capexRaw) : null;
      const fcfVal =
        ocfVal !== null && capexPos !== null ? ocfVal - capexPos : null;
      const daPos = v(dep, d) !== null ? Math.abs(v(dep, d)!) : null;
      const acqPos = v(acq, d) !== null ? Math.abs(v(acq, d)!) : null;
      const debtRepPos = v(debtRep, d) !== null ? Math.abs(v(debtRep, d)!) : null;
      const divPos = v(divPaid, d) !== null ? Math.abs(v(divPaid, d)!) : null;
      const buyPos = v(buyback, d) !== null ? Math.abs(v(buyback, d)!) : null;

      trackFact(prov, meta, "netIncome", ni.get(d), v(ni, d));
      trackFact(prov, meta, "depreciationAndAmortization", dep.get(d), daPos);
      trackFact(prov, meta, "stockBasedCompensation", sbc.get(d), v(sbc, d));
      trackFact(prov, meta, "deferredTaxes", defTax.get(d), v(defTax, d));
      trackFact(prov, meta, "changesInWorkingCapital", wcChg.get(d), v(wcChg, d));
      trackFact(prov, meta, "operatingCashFlow", ocf.get(d), ocfVal);
      trackFact(prov, meta, "capitalExpenditure", capex.get(d), capexPos);
      trackFact(prov, meta, "acquisitions", acq.get(d), acqPos);
      trackFact(prov, meta, "investingCashFlow", icf.get(d), v(icf, d));
      trackFact(prov, meta, "debtIssued", debtIss.get(d), v(debtIss, d));
      trackFact(prov, meta, "debtRepaid", debtRep.get(d), debtRepPos);
      trackFact(prov, meta, "equityIssued", eqIss.get(d), v(eqIss, d));
      trackFact(prov, meta, "dividendsPaid", divPaid.get(d), divPos);
      trackFact(prov, meta, "shareBuybacks", buyback.get(d), buyPos);
      trackFact(prov, meta, "financingCashFlow", fcfFin.get(d), v(fcfFin, d));
      trackFact(prov, meta, "netChangeInCash", netCashChg.get(d), v(netCashChg, d));
      trackFact(prov, meta, "freeCashFlow", undefined, fcfVal, {
        derivedTag: "OperatingCashFlow - Capex",
        derivationFormula: fcfVal !== null ? "OperatingCashFlow - Capex" : undefined,
      });

      return {
        ...meta,
        fieldProvenance: prov,
        netIncome: v(ni, d),
        depreciationAndAmortization: daPos,
        stockBasedCompensation: v(sbc, d),
        deferredTaxes: v(defTax, d),
        changesInWorkingCapital: v(wcChg, d),
        operatingCashFlow: ocfVal,
        capitalExpenditure: capexPos,
        acquisitions: acqPos,
        investingCashFlow: v(icf, d),
        debtIssued: v(debtIss, d),
        debtRepaid: debtRepPos,
        equityIssued: v(eqIss, d),
        dividendsPaid: divPos,
        shareBuybacks: buyPos,
        financingCashFlow: v(fcfFin, d),
        netChangeInCash: v(netCashChg, d),
        freeCashFlow: fcfVal,
      };
    });

  return { ends, incomeStatements, balanceSheets, cashFlows };
}

/**
 * Fetches audited US 10-K / 20-F (up to 10Y+) or 10-Q XBRL facts directly from SEC EDGAR.
 */
export async function fetchSecEdgarBundle(
  symbol: string,
  periodType: Exclude<StatementPeriodType, "ttm">,
  limit = 10,
  exchangeHint?: ExchangeCode
): Promise<StatementBundleResult | null> {
  const sym = symbol.trim().toUpperCase();
  if (!sym || sym.endsWith(".NS") || sym.endsWith(".BO")) return null;

  const { match: meta } = await resolveSecEntity(sym, exchangeHint);
  if (!meta) return null;

  const [res, subProfile] = await Promise.all([
    fetchJsonWithRetry<SecCompanyFacts>(
      `https://data.sec.gov/api/xbrl/companyfacts/CIK${meta.cik}.json`,
      {
        headers: { "User-Agent": getSecUserAgent() },
        timeoutMs: 11_000,
        retries: 1,
      }
    ),
    fetchSecCompanyProfile(meta.cik),
  ]);

  const rawGaap = res.data?.facts?.["us-gaap"];
  const rawIfrs = res.data?.facts?.["ifrs-full"];
  const hasGaap = Boolean(rawGaap && Object.keys(rawGaap).length > 0);
  const hasIfrs = Boolean(rawIfrs && Object.keys(rawIfrs).length > 0);

  if (!res.ok || (!hasGaap && !hasIfrs)) {
    recordFiProviderHealth({
      provider: "SEC EDGAR",
      configured: true,
      status: subProfile ? "healthy" : "degraded",
      lastLatencyMs: res.latencyMs,
      lastError: res.error || "SEC XBRL missing",
      note: "Official US SEC 10-K / 10-Q / 20-F XBRL API.",
    });
    if (subProfile) {
      return {
        providerName: `SEC EDGAR (${subProfile.isForeignPrivateIssuer ? "20-F/6-K" : "Submissions"} Profile)`,
        companyName: subProfile.entityName || meta.title,
        exchange: meta.exchange !== "OTHER" ? meta.exchange : subProfile.exchanges[0] ?? null,
        industry: subProfile.sicDescription,
        currency: "USD",
        fiscalYearEnd: subProfile.fiscalYearEnd,
        cik: meta.cik,
        country: subProfile.country,
        isAdr: subProfile.isForeignPrivateIssuer,
        accountingStandard: "UNKNOWN",
        secFilingForms: subProfile.recentForms,
        websiteDomain: subProfile.websiteDomain,
        retrievedAt: new Date().toISOString(),
        incomeStatements: [],
        balanceSheets: [],
        cashFlows: [],
      };
    }
    return null;
  }

  const useIfrs = !hasGaap && hasIfrs;
  const taxonomy = useIfrs ? rawIfrs : rawGaap;
  const dei = res.data?.facts?.dei;

  recordFiProviderHealth({
    provider: "SEC EDGAR",
    configured: true,
    status: "healthy",
    lastLatencyMs: res.latencyMs,
    lastError: null,
    note: useIfrs
      ? "Official SEC EDGAR 20-F (IFRS XBRL) active."
      : "Official SEC EDGAR 10-K & 10-Q XBRL active.",
  });

  const retrievedAt = new Date().toISOString();
  const baseExtracted = extractSecStatementsForMode({
    gaap: taxonomy,
    dei,
    cik: meta.cik,
    periodType,
    limit,
    useIfrs,
    fiscalYearEnd: subProfile?.fiscalYearEnd ?? null,
    retrievedAt,
  });

  let incomeStatements = baseExtracted.incomeStatements;
  let balanceSheets = baseExtracted.balanceSheets;
  let cashFlows = baseExtracted.cashFlows;

  // Derive standalone Q4 safely in quarterly mode from audited Annual minus verified Q1-Q3
  if (periodType === "quarterly" && incomeStatements.length >= 3) {
    const annExtracted = extractSecStatementsForMode({
      gaap: taxonomy,
      dei,
      cik: meta.cik,
      periodType: "annual",
      limit: Math.min(limit, 5),
      useIfrs,
      fiscalYearEnd: subProfile?.fiscalYearEnd ?? null,
      retrievedAt,
    });
    const q4 = deriveStandaloneQ4Bundles({
      annualIncome: annExtracted.incomeStatements,
      annualBalance: annExtracted.balanceSheets,
      annualCashFlow: annExtracted.cashFlows,
      quarterlyIncome: incomeStatements,
      quarterlyBalance: balanceSheets,
      quarterlyCashFlow: cashFlows,
      fiscalYearEnd: subProfile?.fiscalYearEnd ?? null,
    });
    incomeStatements = [...incomeStatements, ...q4.derivedIncome]
      .sort((a, b) => (a.reportDate < b.reportDate ? 1 : -1))
      .slice(0, limit);
    balanceSheets = [...balanceSheets, ...q4.derivedBalance]
      .sort((a, b) => (a.reportDate < b.reportDate ? 1 : -1))
      .slice(0, limit);
    cashFlows = [...cashFlows, ...q4.derivedCashFlow]
      .sort((a, b) => (a.reportDate < b.reportDate ? 1 : -1))
      .slice(0, limit);
  }

  const fiscalYearEnd =
    subProfile?.fiscalYearEnd ??
    (periodType === "annual" && baseExtracted.ends[0]?.length >= 10
      ? baseExtracted.ends[0].slice(5, 10)
      : null);

  // When an FPI files 20-F / 6-K without USD XBRL facts, return honest profile metadata cleanly without fabricating rows
  if (incomeStatements.length === 0 && balanceSheets.length === 0 && subProfile) {
    return {
      providerName: `SEC EDGAR (${subProfile.isForeignPrivateIssuer ? "20-F/6-K" : "Submissions"} Profile)`,
      companyName: res.data?.entityName || subProfile.entityName || meta.title,
      exchange: meta.exchange !== "OTHER" ? meta.exchange : subProfile.exchanges[0] ?? null,
      industry: subProfile.sicDescription,
      currency: "USD",
      fiscalYearEnd,
      cik: meta.cik,
      country: subProfile.country,
      isAdr: subProfile.isForeignPrivateIssuer,
      accountingStandard: useIfrs ? "IFRS" : hasGaap ? "US-GAAP" : "UNKNOWN",
      secFilingForms: subProfile.recentForms,
      websiteDomain: subProfile.websiteDomain,
      retrievedAt,
      incomeStatements: [],
      balanceSheets: [],
      cashFlows: [],
    };
  }
  if (incomeStatements.length === 0 && balanceSheets.length === 0) return null;

  const latestInc = incomeStatements[0];
  return {
    providerName: useIfrs
      ? "SEC EDGAR (20-F IFRS XBRL)"
      : `SEC EDGAR (${periodType === "annual" ? "10-K/20-F" : "10-Q + Derived Q4"} XBRL)`,
    companyName: res.data?.entityName || subProfile?.entityName || meta.title,
    exchange: meta.exchange !== "OTHER" ? meta.exchange : subProfile?.exchanges[0] ?? null,
    industry: subProfile?.sicDescription ?? null,
    currency: "USD",
    sharesOutstanding:
      latestInc?.dilutedSharesOutstanding ?? latestInc?.basicSharesOutstanding ?? null,
    fiscalYearEnd,
    cik: meta.cik,
    country: subProfile?.country ?? "US",
    isAdr: subProfile?.isForeignPrivateIssuer ?? null,
    accountingStandard: useIfrs ? "IFRS" : "US-GAAP",
    secFilingForms: subProfile?.recentForms,
    websiteDomain: subProfile?.websiteDomain ?? null,
    retrievedAt,
    incomeStatements,
    balanceSheets,
    cashFlows,
  };
}
