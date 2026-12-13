import {
  isBseScripCode,
  resolveKnownBseCodeFromTicker,
  resolveKnownBseTickerFromCode,
} from "../identity";
import {
  buildPeriodBoundary,
  makeFieldProvenance,
  normalizeFiscalPeriod,
} from "../periods";
import type {
  BalanceSheetRecord,
  CashFlowRecord,
  FieldProvenanceEntry,
  HistoryRange,
  IncomeStatementRecord,
  StatementPeriodType,
  ValidationIssue,
} from "../types";
import {
  classifyIndustry,
  fetchJsonWithRetry,
  recordFiProviderHealth,
  type StatementBundleResult,
} from "./types";

const SCREENER_HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
  Accept: "text/html,application/json",
};

const CRORE = 1e7; // 1 INR Crore = 10,000,000 INR
const SCREENER_CACHE_TTL_MS = 15 * 60 * 1000;

interface ScreenerCachedPage {
  expiresAt: number;
  html: string;
  finalSlug: string;
  isConsolidated: boolean;
  ok: boolean;
}

const screenerPageCache = new Map<string, ScreenerCachedPage>();
const screenerInFlight = new Map<string, Promise<ScreenerCachedPage>>();

async function getScreenerPageCached(slug: string): Promise<ScreenerCachedPage> {
  const cached = screenerPageCache.get(slug);
  if (cached && cached.expiresAt > Date.now()) {
    return cached;
  }

  const pending = screenerInFlight.get(slug);
  if (pending) return pending;

  const job = (async (): Promise<ScreenerCachedPage> => {
    for (const isCons of [true, false]) {
      const u = `https://www.screener.in/company/${encodeURIComponent(slug)}${
        isCons ? "/consolidated/" : "/"
      }`;
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const r = await fetch(u, {
            headers: SCREENER_HEADERS,
            cache: "no-store",
            signal: AbortSignal.timeout(8500),
          });
          if (r.status === 429 && attempt === 0) {
            await new Promise((res) => setTimeout(res, 650));
            continue;
          }
          if (!r.ok) break;
          const txt = await r.text();
          if (
            txt.includes('id="profit-loss"') &&
            txt.includes("data-company-id=")
          ) {
            const urlMatch = (r.url || "").match(/\/company\/([^/]+)/i);
            const finalSlug = urlMatch?.[1]
              ? decodeURIComponent(urlMatch[1]).toUpperCase()
              : slug;
            const page: ScreenerCachedPage = {
              expiresAt: Date.now() + SCREENER_CACHE_TTL_MS,
              html: txt,
              finalSlug,
              isConsolidated: isCons,
              ok: true,
            };
            screenerPageCache.set(slug, page);
            return page;
          }
          break;
        } catch {
          // Retry or try standalone
        }
      }
    }
    return { expiresAt: 0, html: "", finalSlug: slug, isConsolidated: true, ok: false };
  })().finally(() => {
    screenerInFlight.delete(slug);
  });

  screenerInFlight.set(slug, job);
  return job;
}

interface ParsedTable {
  headers: string[];
  rows: Record<string, Array<number | null>>;
}

function parseCell(raw: string): number | null {
  const cleaned = raw.replace(/[,₹%\sCr]/gi, "").trim();
  if (!cleaned || cleaned === "-" || cleaned === "—") return null;
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : null;
}

function parseTooltipCr(raw: unknown): number | null {
  if (typeof raw === "number") return Number.isFinite(raw) ? raw : null;
  if (typeof raw !== "string") return null;
  const cleaned = raw.replace(/[,₹\sCr]/gi, "").trim();
  if (!cleaned) return null;
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : null;
}

function extractHtmlTable(html: string, sectionId: string): ParsedTable {
  const match = html.match(
    new RegExp(`<section id="${sectionId}"[\\s\\S]*?<\\/section>`, "i")
  );
  if (!match) return { headers: [], rows: {} };

  const secHtml = match[0];
  const theadMatch = secHtml.match(/<thead[\s\S]*?<\/thead>/i);
  const headersRaw = theadMatch
    ? [...theadMatch[0].matchAll(/<th[^>]*>([\s\S]*?)<\/th>/gi)].map((m) =>
        m[1]
          .replace(/&nbsp;/g, " ")
          .replace(/<[^>]+>/g, "")
          .replace(/\s+/g, " ")
          .trim()
      )
    : [];

  const rows: Record<string, Array<number | null>> = {};
  for (const tr of secHtml.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)) {
    const tds = [...tr[1].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)].map((m) =>
      m[1]
        .replace(/&nbsp;/g, " ")
        .replace(/<[^>]+>/g, "")
        .replace(/\s+/g, " ")
        .trim()
    );
    if (tds.length <= 1) continue;
    const label = tds[0].replace(/\s*\+\s*$/, "").trim();
    if (!label) continue;
    rows[label] = tds.slice(1).map(parseCell);
  }
  return { headers: headersRaw.slice(1), rows };
}

type ScheduleMap = Record<string, Record<string, unknown>>;

async function fetchSchedule(
  companyId: string,
  parent: string,
  section: string,
  isConsolidated: boolean
): Promise<ScheduleMap> {
  const url = `https://www.screener.in/api/company/${companyId}/schedules/?parent=${encodeURIComponent(
    parent
  )}&section=${encodeURIComponent(section)}${
    isConsolidated ? "&consolidated=" : ""
  }`;
  const res = await fetchJsonWithRetry<ScheduleMap>(url, {
    headers: SCREENER_HEADERS,
    timeoutMs: 7000,
    retries: 0,
  });
  return res.ok && res.data && typeof res.data === "object" ? res.data : {};
}

function getSchedCr(
  sched: ScheduleMap,
  rowKey: string,
  header: string
): number | null {
  const row = sched[rowKey];
  if (!row || typeof row !== "object") return null;
  const tips = row.tooltips;
  if (tips && typeof tips === "object") {
    const parsedTip = parseTooltipCr((tips as Record<string, unknown>)[header]);
    if (parsedTip !== null) return parsedTip;
  }
  return parseTooltipCr(row[header]);
}

function screenerHeaderToIsoDate(header: string): string {
  const [mon, yrStr] = header.split(/\s+/);
  const monthEnd: Record<string, string> = {
    Jan: "01-31",
    Feb: "02-28",
    Mar: "03-31",
    Apr: "04-30",
    May: "05-31",
    Jun: "06-30",
    Jul: "07-31",
    Aug: "08-31",
    Sep: "09-30",
    Oct: "10-31",
    Nov: "11-30",
    Dec: "12-31",
  };
  return `${yrStr}-${monthEnd[mon] || "03-31"}`;
}

function indianQuarterLabel(header: string): {
  fiscalYear: number;
  fiscalPeriod: string;
  label: string;
} {
  const [mon, yrStr] = header.split(/\s+/);
  const yr = Number(yrStr);
  // Indian FY runs Apr..Mar: Jun=Q1, Sep=Q2, Dec=Q3, Mar=Q4
  if (mon === "Jun") return { fiscalYear: yr + 1, fiscalPeriod: "Q1", label: `Q1 FY${String(yr + 1).slice(-2)} (${header})` };
  if (mon === "Sep") return { fiscalYear: yr + 1, fiscalPeriod: "Q2", label: `Q2 FY${String(yr + 1).slice(-2)} (${header})` };
  if (mon === "Dec") return { fiscalYear: yr + 1, fiscalPeriod: "Q3", label: `Q3 FY${String(yr + 1).slice(-2)} (${header})` };
  return { fiscalYear: yr, fiscalPeriod: "Q4", label: `Q4 FY${String(yr).slice(-2)} (${header})` };
}

function toScreenerSlug(symbol: string): string {
  return symbol
    .trim()
    .toUpperCase()
    .replace(/^NSE:/, "")
    .replace(/^BSE:/, "")
    .replace(/\.(NS|BO)$/i, "");
}

const TS_ANNUAL_KEYS = [
  "annualTotalRevenue",
  "annualCostOfRevenue",
  "annualGrossProfit",
  "annualOperatingExpense",
  "annualResearchAndDevelopment",
  "annualSellingGeneralAndAdministration",
  "annualEBITDA",
  "annualEBIT",
  "annualInterestExpense",
  "annualOtherIncomeExpense",
  "annualPretaxIncome",
  "annualTaxProvision",
  "annualNetIncome",
  "annualBasicEPS",
  "annualDilutedEPS",
  "annualBasicAverageShares",
  "annualDilutedAverageShares",
  "annualCashAndCashEquivalents",
  "annualOtherShortTermInvestments",
  "annualAccountsReceivable",
  "annualInventory",
  "annualOtherCurrentAssets",
  "annualCurrentAssets",
  "annualNetPPE",
  "annualGoodwill",
  "annualOtherIntangibleAssets",
  "annualOtherNonCurrentAssets",
  "annualTotalAssets",
  "annualAccountsPayable",
  "annualCurrentDebt",
  "annualLongTermDebt",
  "annualCurrentCapitalLeaseObligation",
  "annualLongTermCapitalLeaseObligation",
  "annualCurrentLiabilities",
  "annualTotalLiabilitiesNetMinorityInterest",
  "annualTotalEquityGrossMinorityInterest",
  "annualRetainedEarnings",
  "annualTotalDebt",
  "annualNetDebt",
  "annualMinorityInterest",
  "annualOperatingCashFlow",
  "annualStockBasedCompensation",
  "annualDeferredTax",
  "annualCapitalExpenditure",
  "annualFreeCashFlow",
  "annualInvestingCashFlow",
  "annualFinancingCashFlow",
  "annualCashDividendsPaid",
  "annualRepurchaseOfCapitalStock",
  "annualCommonStockIssuance",
  "annualIssuanceOfDebt",
  "annualRepaymentOfDebt",
  "annualChangeInWorkingCapital",
  "annualChangesInCash",
  "annualBeginningCashPosition",
  "annualEndCashPosition",
] as const;

async function fetchYahooIndiaTimeseries(
  yahooSym: string,
  periodType: Exclude<StatementPeriodType, "ttm">
): Promise<{
  income: IncomeStatementRecord[];
  balance: BalanceSheetRecord[];
  cashFlow: CashFlowRecord[];
  currency: string;
} | null> {
  const prefix = periodType === "quarterly" ? "quarterly" : "annual";
  const keys = TS_ANNUAL_KEYS.map((k) => k.replace(/^annual/, prefix));

  // Split into 2 chunks so Yahoo doesn't silently truncate oversized type= parameter
  const mid = Math.ceil(keys.length / 2);
  const started = Date.now();
  const [res1, res2] = await Promise.all([
    fetchJsonWithRetry<{ timeseries?: { result?: Array<Record<string, unknown>> } }>(
      `https://query1.finance.yahoo.com/ws/fundamentals-timeseries/v1/finance/timeseries/${encodeURIComponent(
        yahooSym
      )}?type=${keys.slice(0, mid).join(",")}&period1=1356998400&period2=1900000000`,
      { headers: { "User-Agent": "Mozilla/5.0" }, timeoutMs: 8000, retries: 0 }
    ),
    fetchJsonWithRetry<{ timeseries?: { result?: Array<Record<string, unknown>> } }>(
      `https://query1.finance.yahoo.com/ws/fundamentals-timeseries/v1/finance/timeseries/${encodeURIComponent(
        yahooSym
      )}?type=${keys.slice(mid).join(",")}&period1=1356998400&period2=1900000000`,
      { headers: { "User-Agent": "Mozilla/5.0" }, timeoutMs: 8000, retries: 0 }
    ),
  ]);

  const combined = [
    ...(res1.data?.timeseries?.result || []),
    ...(res2.data?.timeseries?.result || []),
  ];
  if (combined.length === 0) {
    recordFiProviderHealth({
      provider: "Yahoo Timeseries",
      configured: true,
      status: "degraded",
      lastLatencyMs: Math.max(res1.latencyMs, res2.latencyMs),
      lastError: res1.error || res2.error || "No timeseries rows",
      note: "Exchange fundamentals timeseries complement.",
    });
    return null;
  }

  recordFiProviderHealth({
    provider: "Yahoo Timeseries",
    configured: true,
    status: "healthy",
    lastLatencyMs: Date.now() - started,
    lastError: null,
    note: "Exchange fundamentals timeseries active.",
  });

  const byKeyAndDate = new Map<string, Map<string, number>>();
  let currency = "INR";
  const allDates = new Set<string>();

  for (const item of combined) {
    const meta = item.meta as { type?: string[] } | undefined;
    const typeName = meta?.type?.[0];
    if (!typeName || !Array.isArray(item[typeName])) continue;
    const dateMap = new Map<string, number>();
    for (const pt of item[typeName] as Array<{
      asOfDate?: string;
      currencyCode?: string;
      reportedValue?: { raw?: number };
    }>) {
      if (!pt?.asOfDate) continue;
      if (pt.currencyCode) currency = pt.currencyCode;
      const raw = pt.reportedValue?.raw;
      if (typeof raw === "number" && Number.isFinite(raw)) {
        dateMap.set(pt.asOfDate, raw);
        allDates.add(pt.asOfDate);
      }
    }
    byKeyAndDate.set(typeName.replace(/^(annual|quarterly)/, ""), dateMap);
  }

  const dates = Array.from(allDates).sort((a, b) => (a < b ? 1 : -1));
  if (dates.length === 0) return null;

  const val = (base: string, d: string): number | null =>
    byKeyAndDate.get(base)?.get(d) ?? null;

  const retrievedAt = new Date().toISOString();
  const yahooQuoteUrl = `https://finance.yahoo.com/quote/${encodeURIComponent(yahooSym)}/financials`;
  const makeMeta = (d: string, isPointInTime = false) => {
    const inferredFye =
      periodType === "annual" && d.length === 10
        ? d.slice(5, 10)
        : "03-31";
    const norm = normalizeFiscalPeriod({
      endIso: d,
      periodType,
      fiscalYearEnd: inferredFye,
    });
    const boundary = isPointInTime
      ? { periodStartDate: d, periodEndDate: d, periodDurationDays: 1 }
      : buildPeriodBoundary(d, periodType);
    return {
      periodKey: d,
      label: norm.label,
      fiscalYear: norm.fiscalYear,
      calendarYear: norm.calendarYear,
      fiscalPeriod: norm.fiscalPeriod,
      periodType,
      reportDate: d,
      periodStartDate: boundary.periodStartDate,
      periodEndDate: boundary.periodEndDate,
      periodDurationDays: boundary.periodDurationDays,
      fiscalYearEnd: inferredFye,
      accountingStandard: "IND-AS" as const,
      filingDate: null,
      acceptedDate: null,
      currency,
      reportedUnit: currency,
      classification: "standardized" as const,
      restated: null,
      sourceProvider: "Yahoo Fundamentals Timeseries",
      sourceUrl: yahooQuoteUrl,
      consolidationType: "consolidated" as const,
      unitScale: "base_currency" as const,
      retrievedAt,
    };
  };

  const trackYahoo = (
    prov: Record<string, FieldProvenanceEntry>,
    meta: ReturnType<typeof makeMeta>,
    field: string,
    keyBase: string,
    normalizedVal: number | null,
    opts?: { unit?: string; isDerived?: boolean; derivationFormula?: string; reportedVal?: number | null }
  ) => {
    if (normalizedVal === null) return;
    prov[field] = makeFieldProvenance({
      provider: "Yahoo Fundamentals Timeseries",
      sourceConcept: `${prefix}${keyBase}`,
      reportedValue: opts?.reportedVal ?? normalizedVal,
      normalizedValue: normalizedVal,
      currency,
      originalUnit: opts?.unit ?? currency,
      scaleFactor: 1,
      fiscalPeriod: meta.fiscalPeriod,
      filingDate: null,
      retrievedAt,
      sourceUrl: yahooQuoteUrl,
      isDerived: opts?.isDerived ?? false,
      derivationFormula: opts?.derivationFormula,
    });
  };

  const income: IncomeStatementRecord[] = dates
    .filter((d) => val("TotalRevenue", d) !== null || val("NetIncome", d) !== null)
    .map((d) => {
      const meta = makeMeta(d, false);
      const prov: Record<string, FieldProvenanceEntry> = {};
      const rev = val("TotalRevenue", d);
      const cogs = val("CostOfRevenue", d);
      const gp = val("GrossProfit", d);
      const opex = val("OperatingExpense", d);
      const rnd = val("ResearchAndDevelopment", d);
      const sga = val("SellingGeneralAndAdministration", d);
      const ebitda = val("EBITDA", d);
      const ebit = val("EBIT", d);
      const intExp = val("InterestExpense", d) !== null ? Math.abs(val("InterestExpense", d)!) : null;
      const otherIncExp = val("OtherIncomeExpense", d);
      const ebt = val("PretaxIncome", d);
      const tax = val("TaxProvision", d);
      const ni = val("NetIncome", d);
      const bEps = val("BasicEPS", d);
      const dEps = val("DilutedEPS", d);
      const bSh = val("BasicAverageShares", d);
      const dSh = val("DilutedAverageShares", d);

      trackYahoo(prov, meta, "revenue", "TotalRevenue", rev);
      trackYahoo(prov, meta, "costOfRevenue", "CostOfRevenue", cogs);
      trackYahoo(prov, meta, "grossProfit", "GrossProfit", gp);
      trackYahoo(prov, meta, "operatingExpenses", "OperatingExpense", opex);
      trackYahoo(prov, meta, "researchAndDevelopment", "ResearchAndDevelopment", rnd);
      trackYahoo(prov, meta, "sgaExpenses", "SellingGeneralAndAdministration", sga);
      trackYahoo(prov, meta, "ebitda", "EBITDA", ebitda);
      trackYahoo(prov, meta, "operatingIncome", "EBIT", ebit);
      trackYahoo(prov, meta, "ebit", "EBIT", ebit);
      trackYahoo(prov, meta, "interestExpense", "InterestExpense", intExp, { reportedVal: val("InterestExpense", d) });
      trackYahoo(prov, meta, "otherIncomeExpense", "OtherIncomeExpense", otherIncExp);
      trackYahoo(prov, meta, "incomeBeforeTax", "PretaxIncome", ebt);
      trackYahoo(prov, meta, "incomeTax", "TaxProvision", tax);
      trackYahoo(prov, meta, "netIncome", "NetIncome", ni);
      trackYahoo(prov, meta, "basicEps", "BasicEPS", bEps, { unit: `${currency}/share` });
      trackYahoo(prov, meta, "dilutedEps", "DilutedEPS", dEps, { unit: `${currency}/share` });
      trackYahoo(prov, meta, "basicSharesOutstanding", "BasicAverageShares", bSh, { unit: "shares" });
      trackYahoo(prov, meta, "dilutedSharesOutstanding", "DilutedAverageShares", dSh, { unit: "shares" });

      return {
        ...meta,
        fieldProvenance: prov,
        revenue: rev,
        costOfRevenue: cogs,
        grossProfit: gp,
        operatingExpenses: opex,
        researchAndDevelopment: rnd,
        sgaExpenses: sga,
        operatingIncome: ebit,
        ebitda,
        depreciationAndAmortization: null,
        ebit,
        interestExpense: intExp,
        otherIncomeExpense: otherIncExp,
        incomeBeforeTax: ebt,
        incomeTax: tax,
        netIncome: ni,
        basicEps: bEps,
        dilutedEps: dEps,
        basicSharesOutstanding: bSh,
        dilutedSharesOutstanding: dSh,
      };
    });

  const balance: BalanceSheetRecord[] = dates
    .filter((d) => val("TotalAssets", d) !== null)
    .map((d) => {
      const meta = makeMeta(d, true);
      const prov: Record<string, FieldProvenanceEntry> = {};
      const debt = val("TotalDebt", d);
      const cashVal = val("CashAndCashEquivalents", d);
      const netDebt =
        val("NetDebt", d) ??
        (debt !== null && cashVal !== null ? debt - cashVal : null);
      const curLease = val("CurrentCapitalLeaseObligation", d);
      const ltLease = val("LongTermCapitalLeaseObligation", d);
      const leaseTotal =
        curLease !== null || ltLease !== null
          ? (curLease ?? 0) + (ltLease ?? 0)
          : null;
      const ta = val("TotalAssets", d);
      const tl = val("TotalLiabilitiesNetMinorityInterest", d);
      const eq = val("TotalEquityGrossMinorityInterest", d);
      const tle = tl !== null && eq !== null ? tl + eq : null;

      trackYahoo(prov, meta, "cashAndCashEquivalents", "CashAndCashEquivalents", cashVal);
      trackYahoo(prov, meta, "shortTermInvestments", "OtherShortTermInvestments", val("OtherShortTermInvestments", d));
      trackYahoo(prov, meta, "accountsReceivable", "AccountsReceivable", val("AccountsReceivable", d));
      trackYahoo(prov, meta, "inventory", "Inventory", val("Inventory", d));
      trackYahoo(prov, meta, "otherCurrentAssets", "OtherCurrentAssets", val("OtherCurrentAssets", d));
      trackYahoo(prov, meta, "currentAssets", "CurrentAssets", val("CurrentAssets", d));
      trackYahoo(prov, meta, "propertyPlantEquipment", "NetPPE", val("NetPPE", d));
      trackYahoo(prov, meta, "goodwill", "Goodwill", val("Goodwill", d));
      trackYahoo(prov, meta, "intangibleAssets", "OtherIntangibleAssets", val("OtherIntangibleAssets", d));
      trackYahoo(prov, meta, "otherNonCurrentAssets", "OtherNonCurrentAssets", val("OtherNonCurrentAssets", d));
      trackYahoo(prov, meta, "totalAssets", "TotalAssets", ta);
      trackYahoo(prov, meta, "accountsPayable", "AccountsPayable", val("AccountsPayable", d));
      trackYahoo(prov, meta, "shortTermDebt", "CurrentDebt", val("CurrentDebt", d));
      trackYahoo(prov, meta, "longTermDebt", "LongTermDebt", val("LongTermDebt", d));
      trackYahoo(prov, meta, "leaseLiabilities", "CapitalLeaseObligation", leaseTotal);
      trackYahoo(prov, meta, "currentLiabilities", "CurrentLiabilities", val("CurrentLiabilities", d));
      trackYahoo(prov, meta, "totalLiabilities", "TotalLiabilitiesNetMinorityInterest", tl);
      trackYahoo(prov, meta, "shareholdersEquity", "TotalEquityGrossMinorityInterest", eq);
      trackYahoo(prov, meta, "retainedEarnings", "RetainedEarnings", val("RetainedEarnings", d));
      trackYahoo(prov, meta, "totalDebt", "TotalDebt", debt);
      trackYahoo(prov, meta, "netDebt", "NetDebt", netDebt);
      trackYahoo(prov, meta, "minorityInterest", "MinorityInterest", val("MinorityInterest", d));
      trackYahoo(prov, meta, "totalLiabilitiesAndEquity", "TotalLiabilities + TotalEquity", tle, {
        isDerived: true,
        derivationFormula: "TotalLiabilitiesNetMinorityInterest + TotalEquityGrossMinorityInterest",
      });

      return {
        ...meta,
        fieldProvenance: prov,
        cashAndCashEquivalents: cashVal,
        shortTermInvestments: val("OtherShortTermInvestments", d),
        accountsReceivable: val("AccountsReceivable", d),
        inventory: val("Inventory", d),
        otherCurrentAssets: val("OtherCurrentAssets", d),
        currentAssets: val("CurrentAssets", d),
        propertyPlantEquipment: val("NetPPE", d),
        goodwill: val("Goodwill", d),
        intangibleAssets: val("OtherIntangibleAssets", d),
        otherNonCurrentAssets: val("OtherNonCurrentAssets", d),
        totalAssets: ta,
        accountsPayable: val("AccountsPayable", d),
        shortTermDebt: val("CurrentDebt", d),
        longTermDebt: val("LongTermDebt", d),
        leaseLiabilities: leaseTotal,
        currentLiabilities: val("CurrentLiabilities", d),
        totalLiabilities: tl,
        shareholdersEquity: eq,
        retainedEarnings: val("RetainedEarnings", d),
        totalDebt: debt,
        netDebt,
        minorityInterest: val("MinorityInterest", d),
        totalLiabilitiesAndEquity: tle,
      };
    });

  const cashFlow: CashFlowRecord[] = dates
    .filter((d) => val("OperatingCashFlow", d) !== null)
    .map((d) => {
      const meta = makeMeta(d, false);
      const prov: Record<string, FieldProvenanceEntry> = {};
      const cap = val("CapitalExpenditure", d);
      const ocf = val("OperatingCashFlow", d);
      const capPos = cap !== null ? Math.abs(cap) : null;
      const fcfVal =
        val("FreeCashFlow", d) ??
        (ocf !== null && capPos !== null ? ocf - capPos : null);
      const debtRepPos = val("RepaymentOfDebt", d) !== null ? Math.abs(val("RepaymentOfDebt", d)!) : null;
      const divPos = val("CashDividendsPaid", d) !== null ? Math.abs(val("CashDividendsPaid", d)!) : null;
      const buyPos = val("RepurchaseOfCapitalStock", d) !== null ? Math.abs(val("RepurchaseOfCapitalStock", d)!) : null;

      trackYahoo(prov, meta, "netIncome", "NetIncome", val("NetIncome", d));
      trackYahoo(prov, meta, "stockBasedCompensation", "StockBasedCompensation", val("StockBasedCompensation", d));
      trackYahoo(prov, meta, "deferredTaxes", "DeferredTax", val("DeferredTax", d));
      trackYahoo(prov, meta, "changesInWorkingCapital", "ChangeInWorkingCapital", val("ChangeInWorkingCapital", d));
      trackYahoo(prov, meta, "operatingCashFlow", "OperatingCashFlow", ocf);
      trackYahoo(prov, meta, "capitalExpenditure", "CapitalExpenditure", capPos, { reportedVal: cap });
      trackYahoo(prov, meta, "investingCashFlow", "InvestingCashFlow", val("InvestingCashFlow", d));
      trackYahoo(prov, meta, "debtIssued", "IssuanceOfDebt", val("IssuanceOfDebt", d));
      trackYahoo(prov, meta, "debtRepaid", "RepaymentOfDebt", debtRepPos, { reportedVal: val("RepaymentOfDebt", d) });
      trackYahoo(prov, meta, "equityIssued", "CommonStockIssuance", val("CommonStockIssuance", d));
      trackYahoo(prov, meta, "dividendsPaid", "CashDividendsPaid", divPos, { reportedVal: val("CashDividendsPaid", d) });
      trackYahoo(prov, meta, "shareBuybacks", "RepurchaseOfCapitalStock", buyPos, { reportedVal: val("RepurchaseOfCapitalStock", d) });
      trackYahoo(prov, meta, "financingCashFlow", "FinancingCashFlow", val("FinancingCashFlow", d));
      trackYahoo(prov, meta, "netChangeInCash", "ChangesInCash", val("ChangesInCash", d));
      trackYahoo(prov, meta, "freeCashFlow", "FreeCashFlow", fcfVal);
      trackYahoo(prov, meta, "beginningCash", "BeginningCashPosition", val("BeginningCashPosition", d));
      trackYahoo(prov, meta, "endingCash", "EndCashPosition", val("EndCashPosition", d));

      return {
        ...meta,
        fieldProvenance: prov,
        netIncome: val("NetIncome", d),
        depreciationAndAmortization: null,
        stockBasedCompensation: val("StockBasedCompensation", d),
        deferredTaxes: val("DeferredTax", d),
        changesInWorkingCapital: val("ChangeInWorkingCapital", d),
        operatingCashFlow: ocf,
        capitalExpenditure: capPos,
        acquisitions: null,
        investingCashFlow: val("InvestingCashFlow", d),
        debtIssued: val("IssuanceOfDebt", d),
        debtRepaid: debtRepPos,
        equityIssued: val("CommonStockIssuance", d),
        dividendsPaid: divPos,
        shareBuybacks: buyPos,
        financingCashFlow: val("FinancingCashFlow", d),
        netChangeInCash: val("ChangesInCash", d),
        freeCashFlow: fcfVal,
        beginningCash: val("BeginningCashPosition", d),
        endingCash: val("EndCashPosition", d),
      };
    });

  return { income, balance, cashFlow, currency };
}

/**
 * Fetches rich institutional Indian 3-statement financials (NSE & BSE) combining Screener.in filings
 * (up to 12Y annual + 13Q quarterly P&L + schedules, including Bank schemas) with Yahoo Exchange Timeseries.
 */
export async function fetchIndiaStatementsBundle(
  symbol: string,
  periodType: Exclude<StatementPeriodType, "ttm">,
  range: HistoryRange
): Promise<StatementBundleResult | null> {
  const slug = toScreenerSlug(symbol);
  if (!slug) return null;

  const upperSym = symbol.trim().toUpperCase();
  const isBseTarget =
    upperSym.endsWith(".BO") || upperSym.startsWith("BSE:") || isBseScripCode(slug);
  const knownSlug = isBseScripCode(slug) ? resolveKnownBseTickerFromCode(slug) : null;

  const started = Date.now();
  const maxPeriods = range === "10y" ? 10 : 5;

  let screenerHtmlRes: ScreenerCachedPage;
  let yahooComplement: Awaited<ReturnType<typeof fetchYahooIndiaTimeseries>>;

  if (isBseTarget && isBseScripCode(slug) && !knownSlug) {
    // Unknown numeric BSE scrip code: resolve redirected Screener slug/NSE symbol first so Yahoo hits ALPHA.BO instead of 404 CODE.BO
    screenerHtmlRes = await getScreenerPageCached(slug);
    const parsedNseFromHtml = screenerHtmlRes.ok
      ? screenerHtmlRes.html.match(/nseindia\.com[^"']*symbol=([A-Z0-9&-]+)/i)?.[1] ??
        screenerHtmlRes.html.match(/NSE:\s*([A-Z0-9&-]+)/i)?.[1] ??
        null
      : null;
    const bseTickerSlug = (
      parsedNseFromHtml ||
      (!isBseScripCode(screenerHtmlRes.finalSlug) ? screenerHtmlRes.finalSlug : null) ||
      slug
    ).toUpperCase();
    yahooComplement = await fetchYahooIndiaTimeseries(`${bseTickerSlug}.BO`, periodType);
  } else {
    const yahooSym = isBseTarget
      ? `${(knownSlug || slug).toUpperCase()}.BO`
      : `${slug}.NS`;
    [screenerHtmlRes, yahooComplement] = await Promise.all([
      getScreenerPageCached(slug),
      fetchYahooIndiaTimeseries(yahooSym, periodType),
    ]);
  }

  if (!screenerHtmlRes.ok) {
    recordFiProviderHealth({
      provider: "Screener India",
      configured: true,
      status: "degraded",
      lastLatencyMs: Date.now() - started,
      lastError: "Screener HTML unavailable",
      note: "Indian consolidated/standalone filings.",
    });

    if (!yahooComplement) return null;
    return {
      providerName: "Yahoo Fundamentals Timeseries (India)",
      companyName: knownSlug || slug,
      exchange: isBseTarget ? "BSE" : "NSE",
      bseCode: isBseScripCode(slug) ? slug : resolveKnownBseCodeFromTicker(slug),
      nseSymbol: knownSlug || (!isBseScripCode(slug) ? slug : null),
      accountingStandard: "IND-AS",
      currency: yahooComplement.currency,
      retrievedAt: new Date().toISOString(),
      incomeStatements: yahooComplement.income.slice(0, maxPeriods),
      balanceSheets: yahooComplement.balance.slice(0, maxPeriods),
      cashFlows: yahooComplement.cashFlow.slice(0, maxPeriods),
    };
  }

  recordFiProviderHealth({
    provider: "Screener India",
    configured: true,
    status: "healthy",
    lastLatencyMs: Date.now() - started,
    lastError: null,
    note: "Screener.in + 5 Schedules active.",
  });

  const html = screenerHtmlRes.html;
  const isCons = screenerHtmlRes.isConsolidated;
  const resolvedSlug = screenerHtmlRes.finalSlug || knownSlug || slug;
  const screenerRetrievedAt = new Date().toISOString();
  const screenerUrl = `https://www.screener.in/company/${encodeURIComponent(resolvedSlug)}${
    isCons ? "/consolidated/" : "/"
  }`;
  const companyId = html.match(/data-company-id="(\d+)"/)?.[1] || "";
  const nameMatch = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
  const rawLogoSrc = nameMatch?.[1]?.match(/<img[^>]+src="([^"]+)"/i)?.[1]?.trim() || null;
  const logoUrl = rawLogoSrc
    ? rawLogoSrc.startsWith("http")
      ? rawLogoSrc
      : `https://www.screener.in${rawLogoSrc.startsWith("/") ? "" : "/"}${rawLogoSrc}`
    : null;
  const companyName = nameMatch
    ? nameMatch[1].replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim()
    : knownSlug || resolvedSlug;
  const fvMatch = html.match(
    /Face Value[\s\S]*?<span class="number">([\d.]+)<\/span>/i
  );
  const faceValue = fvMatch ? Number(fvMatch[1]) : NaN;

  const bseCodeMatch =
    html.match(/bseindia\.com[^"']*\/(\d{5,6})\/?["']/i)?.[1] ??
    html.match(/BSE:\s*(\d{5,6})/i)?.[1] ??
    (isBseScripCode(slug) ? slug : resolveKnownBseCodeFromTicker(resolvedSlug));
  const nseSymMatch =
    html.match(/nseindia\.com[^"']*symbol=([A-Z0-9&-]+)/i)?.[1]?.toUpperCase() ??
    html.match(/NSE:\s*([A-Z0-9&-]+)/i)?.[1]?.toUpperCase() ??
    (!isBseScripCode(resolvedSlug) ? resolvedSlug : knownSlug);

  const aboutMatch = html.match(
    /<div class="sub show-more-box about"[^>]*>([\s\S]*?)<\/div>/i
  );
  const businessOverview = aboutMatch?.[1]
    ? aboutMatch[1]
        .replace(/<[^>]+>/g, " ")
        .replace(/&amp;/gi, "&")
        .replace(/&#39;|&apos;/gi, "'")
        .replace(/&quot;/gi, '"')
        .replace(/&nbsp;/gi, " ")
        .replace(/\s+/g, " ")
        .trim() || null
    : null;

  // Extract true Sector & Industry from Screener /market/... breadcrumbs
  const marketBreadcrumbs = [
    ...html.matchAll(/<a[^>]+href="([^"]*\/market\/[^"]*)"[^>]*>([\s\S]*?)<\/a>/gi),
  ]
    .map((m) => ({
      href: m[1],
      text: m[2]
        .replace(/<[^>]+>/g, "")
        .replace(/&amp;/gi, "&")
        .replace(/&#39;|&apos;/gi, "'")
        .replace(/\s+/g, " ")
        .trim(),
    }))
    .filter((b) => b.text && !/screener/i.test(b.text));
  const sector = marketBreadcrumbs[0]?.text || null;
  const industry = marketBreadcrumbs[1]?.text || null;

  // Extract official company website domain from external links in the header
  let websiteDomain: string | null = null;
  for (const m of html.matchAll(/<a[^>]+href="(https?:\/\/[^"]+)"[^>]*>/gi)) {
    try {
      const host = new URL(m[1]).hostname.replace(/^www\./i, "").toLowerCase();
      if (
        host &&
        !host.includes("screener.in") &&
        !host.includes("nseindia.com") &&
        !host.includes("bseindia.com") &&
        !host.includes("youtube.com") &&
        !host.includes("linkedin.com") &&
        !host.includes("twitter.com") &&
        !host.includes("x.com")
      ) {
        websiteDomain = host;
        break;
      }
    } catch {
      // Ignore malformed href
    }
  }

  // Extract official Screener Market Cap (₹ Cr)
  const mcapMatch = html.match(
    /Market Cap[\s\S]{0,160}?<span class="number">([\d,]+(?:\.\d+)?)<\/span>/i
  );
  const screenerMcapCr = mcapMatch
    ? Number(mcapMatch[1].replace(/,/g, ""))
    : NaN;
  const marketCap =
    Number.isFinite(screenerMcapCr) && screenerMcapCr > 0
      ? screenerMcapCr * CRORE
      : null;

  const pl = extractHtmlTable(html, "profit-loss");
  const bs = extractHtmlTable(html, "balance-sheet");
  const cf = extractHtmlTable(html, "cash-flow");
  const qtr = extractHtmlTable(html, "quarters");

  const isBankSchema =
    Boolean(bs.rows["Deposits"]) ||
    Boolean(pl.rows["Financing Profit"]) ||
    classifyIndustry(sector, null, slug) === "financial_institution";

  const fiscalPattern =
    /^(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+\d{4}$/;

  // Only merge Yahoo Timeseries complement fields when reported in INR (prevent silent USD/INR mixing, e.g. INFY ADR filings)
  const yahooSameInr = yahooComplement?.currency === "INR";
  const yahooIncByDate = new Map(
    (yahooSameInr ? yahooComplement?.income || [] : []).map((r) => [
      r.reportDate.slice(0, 7),
      r,
    ])
  );
  const yahooBsByDate = new Map(
    (yahooSameInr ? yahooComplement?.balance || [] : []).map((r) => [
      r.reportDate.slice(0, 7),
      r,
    ])
  );
  const yahooCfByDate = new Map(
    (yahooSameInr ? yahooComplement?.cashFlow || [] : []).map((r) => [
      r.reportDate.slice(0, 7),
      r,
    ])
  );

  const discrepancies: ValidationIssue[] = [];
  const compareIndiaSources = (
    periodLabel: string,
    periodKey: string,
    metric: string,
    screenerInr: number | null,
    yahooInr: number | null,
    definitionReason?: string
  ) => {
    if (screenerInr === null || yahooInr === null) return;
    const denom = Math.max(Math.abs(screenerInr), Math.abs(yahooInr), 1);
    if (Math.abs(screenerInr - yahooInr) / denom > 0.03) {
      discrepancies.push({
        id: `cross-india-${metric.toLowerCase().replace(/\s+/g, "-")}-${periodKey}`,
        severity: definitionReason ? "info" : "warning",
        statement: "cross_provider",
        periodLabel,
        message: definitionReason
          ? `Screener ${metric} (₹${(screenerInr / CRORE).toFixed(1)} Cr) vs Yahoo Timeseries (₹${(
              yahooInr / CRORE
            ).toFixed(1)} Cr): ${definitionReason}`
          : `Screener ${metric} (₹${(screenerInr / CRORE).toFixed(1)} Cr) differs >3% from Yahoo Timeseries (₹${(yahooInr / CRORE).toFixed(1)} Cr); Screener retained as primary Indian filing source.`,
        expectedValue: yahooInr,
        observedValue: screenerInr,
      });
    }
  };

  const screenerBaseProvLabel = isCons
    ? "Screener.in Consolidated Filings"
    : "Screener.in Standalone Filings";

  const addIndiaProv = (
    prov: Record<string, FieldProvenanceEntry>,
    field: string,
    fiscalPeriod: string,
    sourceConcept: string,
    rawCr: number | null,
    yahooComp: { fieldProvenance?: Record<string, FieldProvenanceEntry>; sourceUrl?: string | null } | undefined,
    yahooVal: number | null | undefined,
    opts?: { unit?: string; selectionReason?: string }
  ): number | null => {
    if (rawCr !== null && Number.isFinite(rawCr)) {
      const normalized = rawCr * CRORE;
      prov[field] = makeFieldProvenance({
        provider: screenerBaseProvLabel,
        sourceConcept,
        reportedValue: rawCr,
        normalizedValue: normalized,
        currency: "INR",
        originalUnit: opts?.unit ?? "INR Crores",
        scaleFactor: CRORE,
        fiscalPeriod,
        filingDate: null,
        retrievedAt: screenerRetrievedAt,
        sourceUrl: screenerUrl,
        isDerived: false,
        selectionReason: opts?.selectionReason,
      });
      return normalized;
    }
    if (yahooVal !== null && yahooVal !== undefined && Number.isFinite(yahooVal)) {
      const existingYahooProv = yahooComp?.fieldProvenance?.[field];
      prov[field] =
        existingYahooProv ??
        makeFieldProvenance({
          provider: "Yahoo Fundamentals Timeseries",
          sourceConcept: field,
          reportedValue: yahooVal,
          normalizedValue: yahooVal,
          currency: "INR",
          originalUnit: opts?.unit ?? "INR",
          scaleFactor: 1,
          fiscalPeriod,
          filingDate: null,
          retrievedAt: screenerRetrievedAt,
          sourceUrl: yahooComp?.sourceUrl ?? null,
          isDerived: false,
          selectionReason: "Screener did not report field; supplemented from Yahoo Timeseries.",
        });
      return yahooVal;
    }
    return null;
  };

  const latestAnnHeader = pl.headers.filter((h) => fiscalPattern.test(h)).at(-1);
  const detectedFye = latestAnnHeader
    ? screenerHeaderToIsoDate(latestAnnHeader).slice(5, 10)
    : "03-31";

  if (periodType === "quarterly") {
    const qHeaders = qtr.headers
      .filter((h) => fiscalPattern.test(h))
      .slice(-Math.min(12, maxPeriods * 2))
      .reverse(); // Newest -> oldest

    const getQ = (row: string, h: string): number | null => {
      const idx = qtr.headers.indexOf(h);
      if (idx === -1) return null;
      return qtr.rows[row]?.[idx] ?? null;
    };

    const incomeStatements: IncomeStatementRecord[] = qHeaders.map((h) => {
      const iso = screenerHeaderToIsoDate(h);
      const ym = iso.slice(0, 7);
      const yComp = yahooIncByDate.get(ym);
      const qInfo =
        detectedFye === "03-31"
          ? indianQuarterLabel(h)
          : (() => {
              const norm = normalizeFiscalPeriod({
                endIso: iso,
                periodType: "quarterly",
                fiscalYearEnd: detectedFye,
              });
              return {
                fiscalYear: norm.fiscalYear ?? Number(iso.slice(0, 4)),
                fiscalPeriod: norm.fiscalPeriod,
                label: norm.label,
              };
            })();
      const boundary = buildPeriodBoundary(iso, "quarterly");
      const prov: Record<string, FieldProvenanceEntry> = {};

      const salesCr = getQ(isBankSchema ? "Revenue" : "Sales", h);
      const expCr = getQ("Expenses", h);
      const opCr = getQ(isBankSchema ? "Financing Profit" : "Operating Profit", h);
      const otherIncCr = getQ("Other Income", h);
      const depCr = getQ("Depreciation", h);
      const intCr = getQ("Interest", h);
      const pbtCr = getQ("Profit before tax", h);
      const taxPct = getQ("Tax %", h);
      const npCr = getQ("Net Profit", h);
      const eps = getQ("EPS in Rs", h);

      const revInr = addIndiaProv(prov, "revenue", qInfo.fiscalPeriod, isBankSchema ? "Revenue" : "Sales", salesCr, yComp, yComp?.revenue);
      const cogsInr = addIndiaProv(prov, "costOfRevenue", qInfo.fiscalPeriod, "CostOfRevenue", null, yComp, yComp?.costOfRevenue);
      const grossInr = addIndiaProv(prov, "grossProfit", qInfo.fiscalPeriod, "GrossProfit", null, yComp, yComp?.grossProfit);
      const opexInr = addIndiaProv(prov, "operatingExpenses", qInfo.fiscalPeriod, "Expenses", expCr, yComp, yComp?.operatingExpenses);
      const rndInr = addIndiaProv(prov, "researchAndDevelopment", qInfo.fiscalPeriod, "ResearchAndDevelopment", null, yComp, yComp?.researchAndDevelopment);
      const sgaInr = addIndiaProv(prov, "sgaExpenses", qInfo.fiscalPeriod, "SGA", null, yComp, yComp?.sgaExpenses);
      const ebitdaInr = !isBankSchema
        ? addIndiaProv(prov, "ebitda", qInfo.fiscalPeriod, "Operating Profit", opCr, yComp, yComp?.ebitda)
        : null;
      const depInr =
        depCr !== null
          ? (() => {
              const val = Math.abs(depCr) * CRORE;
              prov.depreciationAndAmortization = makeFieldProvenance({
                provider: screenerBaseProvLabel,
                sourceConcept: "Depreciation",
                reportedValue: depCr,
                normalizedValue: val,
                currency: "INR",
                originalUnit: "INR Crores",
                scaleFactor: CRORE,
                fiscalPeriod: qInfo.fiscalPeriod,
                filingDate: null,
                retrievedAt: screenerRetrievedAt,
                sourceUrl: screenerUrl,
                isDerived: false,
              });
              return val;
            })()
          : null;
      const ebitInr =
        !isBankSchema && opCr !== null && depCr !== null
          ? (() => {
              const val = (opCr - Math.abs(depCr)) * CRORE;
              prov.ebit = makeFieldProvenance({
                provider: screenerBaseProvLabel,
                sourceConcept: "Operating Profit - Depreciation",
                reportedValue: opCr - Math.abs(depCr),
                normalizedValue: val,
                currency: "INR",
                originalUnit: "INR Crores",
                scaleFactor: CRORE,
                fiscalPeriod: qInfo.fiscalPeriod,
                filingDate: null,
                retrievedAt: screenerRetrievedAt,
                sourceUrl: screenerUrl,
                isDerived: true,
                derivationFormula: "Operating Profit - Depreciation",
              });
              prov.operatingIncome = { ...prov.ebit };
              return val;
            })()
          : addIndiaProv(prov, "ebit", qInfo.fiscalPeriod, "EBIT", null, yComp, yComp?.ebit);
      const intInr =
        intCr !== null
          ? (() => {
              const val = Math.abs(intCr) * CRORE;
              prov.interestExpense = makeFieldProvenance({
                provider: screenerBaseProvLabel,
                sourceConcept: "Interest",
                reportedValue: intCr,
                normalizedValue: val,
                currency: "INR",
                originalUnit: "INR Crores",
                scaleFactor: CRORE,
                fiscalPeriod: qInfo.fiscalPeriod,
                filingDate: null,
                retrievedAt: screenerRetrievedAt,
                sourceUrl: screenerUrl,
                isDerived: false,
              });
              return val;
            })()
          : addIndiaProv(prov, "interestExpense", qInfo.fiscalPeriod, "InterestExpense", null, yComp, yComp?.interestExpense);
      const otherIncInr = addIndiaProv(prov, "otherIncomeExpense", qInfo.fiscalPeriod, "Other Income", otherIncCr, yComp, yComp?.otherIncomeExpense);
      const pbtInr = addIndiaProv(prov, "incomeBeforeTax", qInfo.fiscalPeriod, "Profit before tax", pbtCr, yComp, yComp?.incomeBeforeTax);
      const taxInr =
        pbtInr !== null && taxPct !== null
          ? (() => {
              const val = Number(((pbtInr * taxPct) / 100).toFixed(0));
              prov.incomeTax = makeFieldProvenance({
                provider: screenerBaseProvLabel,
                sourceConcept: "Profit before tax * Tax %",
                reportedValue: taxPct,
                normalizedValue: val,
                currency: "INR",
                originalUnit: "INR (% derived)",
                scaleFactor: 1,
                fiscalPeriod: qInfo.fiscalPeriod,
                filingDate: null,
                retrievedAt: screenerRetrievedAt,
                sourceUrl: screenerUrl,
                isDerived: true,
                derivationFormula: "PBT * (Tax % / 100)",
              });
              return val;
            })()
          : addIndiaProv(prov, "incomeTax", qInfo.fiscalPeriod, "TaxProvision", null, yComp, yComp?.incomeTax);
      const niInr = addIndiaProv(prov, "netIncome", qInfo.fiscalPeriod, "Net Profit", npCr, yComp, yComp?.netIncome);
      const bEps =
        eps !== null
          ? (() => {
              prov.basicEps = makeFieldProvenance({
                provider: screenerBaseProvLabel,
                sourceConcept: "EPS in Rs",
                reportedValue: eps,
                normalizedValue: eps,
                currency: "INR",
                originalUnit: "INR/share",
                scaleFactor: 1,
                fiscalPeriod: qInfo.fiscalPeriod,
                filingDate: null,
                retrievedAt: screenerRetrievedAt,
                sourceUrl: screenerUrl,
                isDerived: false,
              });
              return eps;
            })()
          : addIndiaProv(prov, "basicEps", qInfo.fiscalPeriod, "BasicEPS", null, yComp, yComp?.basicEps, { unit: "INR/share" });
      const dEps =
        yComp?.dilutedEps !== undefined && yComp?.dilutedEps !== null
          ? addIndiaProv(prov, "dilutedEps", qInfo.fiscalPeriod, "DilutedEPS", null, yComp, yComp.dilutedEps, { unit: "INR/share" })
          : bEps !== null
            ? (() => {
                prov.dilutedEps = makeFieldProvenance({
                  provider: screenerBaseProvLabel,
                  sourceConcept: "EPS in Rs (basic EPS fallback)",
                  reportedValue: eps,
                  normalizedValue: bEps,
                  currency: "INR",
                  originalUnit: "INR/share",
                  scaleFactor: 1,
                  fiscalPeriod: qInfo.fiscalPeriod,
                  filingDate: null,
                  retrievedAt: screenerRetrievedAt,
                  sourceUrl: screenerUrl,
                  isDerived: true,
                  derivationFormula: "Diluted EPS defaulted to Screener reported Basic EPS",
                });
                return bEps;
              })()
            : null;
      const bSh = addIndiaProv(prov, "basicSharesOutstanding", qInfo.fiscalPeriod, "BasicAverageShares", null, yComp, yComp?.basicSharesOutstanding, { unit: "shares" });
      const dSh = addIndiaProv(prov, "dilutedSharesOutstanding", qInfo.fiscalPeriod, "DilutedAverageShares", null, yComp, yComp?.dilutedSharesOutstanding, { unit: "shares" });

      compareIndiaSources(qInfo.label, iso, "Quarterly Revenue", salesCr !== null ? salesCr * CRORE : null, yComp?.revenue ?? null);
      compareIndiaSources(qInfo.label, iso, "Quarterly Net Income", npCr !== null ? npCr * CRORE : null, yComp?.netIncome ?? null);

      const usedYahoo = Object.values(prov).some((p) => p.provider.includes("Yahoo"));
      return {
        periodKey: iso,
        label: qInfo.label,
        fiscalYear: qInfo.fiscalYear,
        calendarYear: Number(iso.slice(0, 4)),
        fiscalPeriod: qInfo.fiscalPeriod,
        periodType: "quarterly",
        reportDate: iso,
        periodStartDate: boundary.periodStartDate,
        periodEndDate: boundary.periodEndDate,
        periodDurationDays: boundary.periodDurationDays,
        fiscalYearEnd: detectedFye,
        accountingStandard: "IND-AS",
        filingDate: null,
        acceptedDate: null,
        currency: "INR",
        reportedUnit: "INR Crores",
        classification: "as_reported",
        restated: null,
        sourceProvider: usedYahoo
          ? `Multi-Provider: ${screenerBaseProvLabel} + Yahoo Timeseries`
          : `${screenerBaseProvLabel} (Quarterly)`,
        sourceUrl: screenerUrl,
        consolidationType: isCons ? "consolidated" : "standalone",
        unitScale: "crores_normalized",
        retrievedAt: screenerRetrievedAt,
        fieldProvenance: prov,
        revenue: revInr,
        costOfRevenue: cogsInr,
        grossProfit: grossInr,
        operatingExpenses: opexInr,
        researchAndDevelopment: rndInr,
        sgaExpenses: sgaInr,
        operatingIncome: ebitInr,
        ebitda: ebitdaInr,
        depreciationAndAmortization: depInr,
        ebit: ebitInr,
        interestExpense: intInr,
        otherIncomeExpense: otherIncInr,
        incomeBeforeTax: pbtInr,
        incomeTax: taxInr,
        netIncome: niInr,
        basicEps: bEps,
        dilutedEps: dEps,
        basicSharesOutstanding: bSh,
        dilutedSharesOutstanding: dSh,
      };
    });

    const latestPlEqCapCr =
      latestAnnHeader && bs.headers.includes(latestAnnHeader)
        ? bs.rows["Equity Capital"]?.[bs.headers.indexOf(latestAnnHeader)] ?? null
        : null;
    const estShares =
      Number.isFinite(faceValue) && faceValue > 0 && latestPlEqCapCr !== null && latestPlEqCapCr > 0
        ? (latestPlEqCapCr / faceValue) * CRORE
        : null;

    // Quarterly Balance Sheets & Cash Flows come from Exchange Yahoo Timeseries when available
    return {
      providerName: isCons
        ? "Screener.in + Exchange Timeseries (Consolidated)"
        : "Screener.in + Exchange Timeseries (Standalone)",
      companyName,
      exchange: isBseTarget ? "BSE" : "NSE",
      sector,
      industry,
      sharesOutstanding:
        incomeStatements[0]?.dilutedSharesOutstanding ??
        incomeStatements[0]?.basicSharesOutstanding ??
        estShares,
      fiscalYearEnd: detectedFye,
      businessOverview,
      bseCode: bseCodeMatch ?? null,
      nseSymbol: nseSymMatch ?? null,
      country: "IN",
      accountingStandard: "IND-AS",
      logoUrl,
      websiteDomain,
      marketCap,
      currency: "INR",
      retrievedAt: screenerRetrievedAt,
      incomeStatements,
      balanceSheets: yahooSameInr ? (yahooComplement?.balance || []).slice(0, maxPeriods) : [],
      cashFlows: yahooSameInr ? (yahooComplement?.cashFlow || []).slice(0, maxPeriods) : [],
      discrepancies,
    };
  }

  // ANNUAL MODE (up to 10Y)
  const [expSched, othAssetsSched, borSched, othLiabSched, cfInvSched, cfOpSched, cfFinSched] =
    companyId
      ? await Promise.all([
          fetchSchedule(companyId, "Expenses", "profit-loss", isCons),
          fetchSchedule(companyId, "Other Assets", "balance-sheet", isCons),
          fetchSchedule(companyId, "Borrowings", "balance-sheet", isCons),
          fetchSchedule(companyId, "Other Liabilities", "balance-sheet", isCons),
          fetchSchedule(companyId, "Cash from Investing Activity", "cash-flow", isCons),
          fetchSchedule(companyId, "Cash from Operating Activity", "cash-flow", isCons),
          fetchSchedule(companyId, "Cash from Financing Activity", "cash-flow", isCons),
        ])
      : [{}, {}, {}, {}, {}, {}, {}];

  const annHeaders = pl.headers
    .filter((h) => fiscalPattern.test(h))
    .slice(-maxPeriods)
    .reverse(); // Newest -> oldest

  const getVal = (tbl: ParsedTable, row: string, h: string): number | null => {
    const idx = tbl.headers.indexOf(h);
    if (idx === -1) return null;
    return tbl.rows[row]?.[idx] ?? null;
  };

  const incomeStatements: IncomeStatementRecord[] = annHeaders.map((h) => {
    const iso = screenerHeaderToIsoDate(h);
    const ym = iso.slice(0, 7);
    const yComp = yahooIncByDate.get(ym);
    const fy = Number(iso.slice(0, 4));
    const boundary = buildPeriodBoundary(iso, "annual");
    const prov: Record<string, FieldProvenanceEntry> = {};

    const salesCr = getVal(pl, isBankSchema ? "Revenue" : "Sales", h);
    const expCr = getVal(pl, "Expenses", h);
    const opCr = getVal(pl, isBankSchema ? "Financing Profit" : "Operating Profit", h);
    const otherIncCr = getVal(pl, "Other Income", h);
    const depCr = getVal(pl, "Depreciation", h);
    const intCr = getVal(pl, "Interest", h);
    const pbtCr = getVal(pl, "Profit before tax", h);
    const taxPct = getVal(pl, "Tax %", h);
    const npCr = getVal(pl, "Net Profit", h);
    const eps = getVal(pl, "EPS in Rs", h);

    const matCr = getSchedCr(expSched, "Material Cost %", h);
    const empCr = getSchedCr(expSched, "Employee Cost %", h);

    const revInr = addIndiaProv(prov, "revenue", "FY", isBankSchema ? "Revenue" : "Sales", salesCr, yComp, yComp?.revenue);
    const cogsRawCr =
      !isBankSchema && matCr !== null && salesCr !== null && matCr >= salesCr * 0.02
        ? matCr
        : !isBankSchema && empCr !== null && empCr > 0
          ? empCr
          : null;
    const cogsInr =
      yComp?.costOfRevenue !== undefined && yComp?.costOfRevenue !== null
        ? addIndiaProv(prov, "costOfRevenue", "FY", "CostOfRevenue", null, yComp, yComp.costOfRevenue)
        : addIndiaProv(prov, "costOfRevenue", "FY", "Expenses Schedule (Material/Employee Cost)", cogsRawCr, undefined, null);
    const grossInr =
      yComp?.grossProfit !== undefined && yComp?.grossProfit !== null
        ? addIndiaProv(prov, "grossProfit", "FY", "GrossProfit", null, yComp, yComp.grossProfit)
        : revInr !== null && cogsInr !== null
          ? (() => {
              const g = revInr - cogsInr;
              prov.grossProfit = makeFieldProvenance({
                provider: screenerBaseProvLabel,
                sourceConcept: "Sales - Material/Direct Cost",
                reportedValue: null,
                normalizedValue: g,
                currency: "INR",
                originalUnit: "INR",
                scaleFactor: 1,
                fiscalPeriod: "FY",
                filingDate: null,
                retrievedAt: screenerRetrievedAt,
                sourceUrl: screenerUrl,
                isDerived: true,
                derivationFormula: "Revenue - CostOfRevenue",
              });
              return g;
            })()
          : null;
    const depInr =
      depCr !== null
        ? (() => {
            const val = Math.abs(depCr) * CRORE;
            prov.depreciationAndAmortization = makeFieldProvenance({
              provider: screenerBaseProvLabel,
              sourceConcept: "Depreciation",
              reportedValue: depCr,
              normalizedValue: val,
              currency: "INR",
              originalUnit: "INR Crores",
              scaleFactor: CRORE,
              fiscalPeriod: "FY",
              filingDate: null,
              retrievedAt: screenerRetrievedAt,
              sourceUrl: screenerUrl,
              isDerived: false,
            });
            return val;
          })()
        : null;
    const ebitdaInr = !isBankSchema
      ? addIndiaProv(prov, "ebitda", "FY", "Operating Profit", opCr, yComp, yComp?.ebitda)
      : null;
    const ebitInr =
      !isBankSchema && opCr !== null && depCr !== null
        ? (() => {
            const val = (opCr - Math.abs(depCr)) * CRORE;
            prov.ebit = makeFieldProvenance({
              provider: screenerBaseProvLabel,
              sourceConcept: "Operating Profit - Depreciation",
              reportedValue: opCr - Math.abs(depCr),
              normalizedValue: val,
              currency: "INR",
              originalUnit: "INR Crores",
              scaleFactor: CRORE,
              fiscalPeriod: "FY",
              filingDate: null,
              retrievedAt: screenerRetrievedAt,
              sourceUrl: screenerUrl,
              isDerived: true,
              derivationFormula: "Operating Profit - Depreciation",
            });
            prov.operatingIncome = { ...prov.ebit };
            return val;
          })()
        : addIndiaProv(prov, "ebit", "FY", "EBIT", null, yComp, yComp?.ebit);
    const pbtInr = addIndiaProv(prov, "incomeBeforeTax", "FY", "Profit before tax", pbtCr, yComp, yComp?.incomeBeforeTax);
    const taxInr =
      yComp?.incomeTax !== undefined && yComp?.incomeTax !== null
        ? addIndiaProv(prov, "incomeTax", "FY", "TaxProvision", null, yComp, yComp.incomeTax)
        : pbtInr !== null && taxPct !== null
          ? (() => {
              const val = Number(((pbtInr * taxPct) / 100).toFixed(0));
              prov.incomeTax = makeFieldProvenance({
                provider: screenerBaseProvLabel,
                sourceConcept: "Profit before tax * Tax %",
                reportedValue: taxPct,
                normalizedValue: val,
                currency: "INR",
                originalUnit: "INR (% derived)",
                scaleFactor: 1,
                fiscalPeriod: "FY",
                filingDate: null,
                retrievedAt: screenerRetrievedAt,
                sourceUrl: screenerUrl,
                isDerived: true,
                derivationFormula: "PBT * (Tax % / 100)",
              });
              return val;
            })()
          : null;

    const eqCapCr = getVal(bs, "Equity Capital", h);
    const sharesFromCap =
      Number.isFinite(faceValue) && faceValue > 0 && eqCapCr !== null && eqCapCr > 0
        ? (eqCapCr / faceValue) * CRORE
        : null;

    const opexInr = addIndiaProv(prov, "operatingExpenses", "FY", "Expenses", expCr, yComp, yComp?.operatingExpenses);
    const rndInr = addIndiaProv(prov, "researchAndDevelopment", "FY", "ResearchAndDevelopment", null, yComp, yComp?.researchAndDevelopment);
    const sgaInr = addIndiaProv(prov, "sgaExpenses", "FY", "SGA", null, yComp, yComp?.sgaExpenses);
    const intInr =
      intCr !== null
        ? (() => {
            const val = Math.abs(intCr) * CRORE;
            prov.interestExpense = makeFieldProvenance({
              provider: screenerBaseProvLabel,
              sourceConcept: "Interest",
              reportedValue: intCr,
              normalizedValue: val,
              currency: "INR",
              originalUnit: "INR Crores",
              scaleFactor: CRORE,
              fiscalPeriod: "FY",
              filingDate: null,
              retrievedAt: screenerRetrievedAt,
              sourceUrl: screenerUrl,
              isDerived: false,
            });
            return val;
          })()
        : addIndiaProv(prov, "interestExpense", "FY", "InterestExpense", null, yComp, yComp?.interestExpense);
    const otherIncInr = addIndiaProv(prov, "otherIncomeExpense", "FY", "Other Income", otherIncCr, yComp, yComp?.otherIncomeExpense);
    const niInr = addIndiaProv(prov, "netIncome", "FY", "Net Profit", npCr, yComp, yComp?.netIncome);
    const bEps =
      eps !== null
        ? (() => {
            prov.basicEps = makeFieldProvenance({
              provider: screenerBaseProvLabel,
              sourceConcept: "EPS in Rs",
              reportedValue: eps,
              normalizedValue: eps,
              currency: "INR",
              originalUnit: "INR/share",
              scaleFactor: 1,
              fiscalPeriod: "FY",
              filingDate: null,
              retrievedAt: screenerRetrievedAt,
              sourceUrl: screenerUrl,
              isDerived: false,
            });
            return eps;
          })()
        : addIndiaProv(prov, "basicEps", "FY", "BasicEPS", null, yComp, yComp?.basicEps, { unit: "INR/share" });
    const dEps =
      yComp?.dilutedEps !== undefined && yComp?.dilutedEps !== null
        ? addIndiaProv(prov, "dilutedEps", "FY", "DilutedEPS", null, yComp, yComp.dilutedEps, { unit: "INR/share" })
        : bEps !== null
          ? (() => {
              prov.dilutedEps = makeFieldProvenance({
                provider: screenerBaseProvLabel,
                sourceConcept: "EPS in Rs (basic EPS fallback)",
                reportedValue: eps,
                normalizedValue: bEps,
                currency: "INR",
                originalUnit: "INR/share",
                scaleFactor: 1,
                fiscalPeriod: "FY",
                filingDate: null,
                retrievedAt: screenerRetrievedAt,
                sourceUrl: screenerUrl,
                isDerived: true,
                derivationFormula: "Diluted EPS defaulted to Screener reported Basic EPS",
              });
              return bEps;
            })()
          : null;
    const bSh =
      yComp?.basicSharesOutstanding !== undefined && yComp?.basicSharesOutstanding !== null
        ? addIndiaProv(prov, "basicSharesOutstanding", "FY", "BasicAverageShares", null, yComp, yComp.basicSharesOutstanding, { unit: "shares" })
        : sharesFromCap !== null
          ? (() => {
              prov.basicSharesOutstanding = makeFieldProvenance({
                provider: screenerBaseProvLabel,
                sourceConcept: "Equity Capital / Face Value",
                reportedValue: eqCapCr,
                normalizedValue: sharesFromCap,
                currency: "INR",
                originalUnit: "shares (derived)",
                scaleFactor: 1,
                fiscalPeriod: "FY",
                filingDate: null,
                retrievedAt: screenerRetrievedAt,
                sourceUrl: screenerUrl,
                isDerived: true,
                derivationFormula: "(Equity Capital Cr * 1e7) / Face Value",
              });
              return sharesFromCap;
            })()
          : null;
    const dSh =
      yComp?.dilutedSharesOutstanding !== undefined && yComp?.dilutedSharesOutstanding !== null
        ? addIndiaProv(prov, "dilutedSharesOutstanding", "FY", "DilutedAverageShares", null, yComp, yComp.dilutedSharesOutstanding, { unit: "shares" })
        : bSh !== null
          ? (() => {
              prov.dilutedSharesOutstanding = {
                ...(prov.basicSharesOutstanding ??
                  makeFieldProvenance({
                    provider: screenerBaseProvLabel,
                    sourceConcept: "Equity Capital / Face Value",
                    reportedValue: eqCapCr,
                    normalizedValue: bSh,
                    currency: "INR",
                    originalUnit: "shares (derived)",
                    scaleFactor: 1,
                    fiscalPeriod: "FY",
                    filingDate: null,
                    retrievedAt: screenerRetrievedAt,
                    sourceUrl: screenerUrl,
                    isDerived: true,
                  })),
                derivationFormula: "Diluted shares defaulted to basic shares when unreported",
              };
              return bSh;
            })()
          : null;

    compareIndiaSources(`FY${fy}`, iso, "Revenue", salesCr !== null ? salesCr * CRORE : null, yComp?.revenue ?? null);
    compareIndiaSources(`FY${fy}`, iso, "Net Income", npCr !== null ? npCr * CRORE : null, yComp?.netIncome ?? null);

    const usedYahoo = Object.values(prov).some((p) => p.provider.includes("Yahoo"));
    return {
      periodKey: iso,
      label: `FY${fy}`,
      fiscalYear: fy,
      calendarYear: fy,
      fiscalPeriod: "FY",
      periodType: "annual",
      reportDate: iso,
      periodStartDate: boundary.periodStartDate,
      periodEndDate: boundary.periodEndDate,
      periodDurationDays: boundary.periodDurationDays,
      fiscalYearEnd: iso.slice(5, 10),
      accountingStandard: "IND-AS",
      filingDate: null,
      acceptedDate: null,
      currency: "INR",
      reportedUnit: "INR Crores",
      classification: "as_reported",
      restated: null,
      sourceProvider: usedYahoo
        ? `Multi-Provider: ${screenerBaseProvLabel} + Yahoo Timeseries`
        : screenerBaseProvLabel,
      sourceUrl: screenerUrl,
      consolidationType: isCons ? "consolidated" : "standalone",
      unitScale: "crores_normalized",
      retrievedAt: screenerRetrievedAt,
      fieldProvenance: prov,
      revenue: revInr,
      costOfRevenue: cogsInr,
      grossProfit: grossInr,
      operatingExpenses: opexInr,
      researchAndDevelopment: rndInr,
      sgaExpenses: sgaInr,
      operatingIncome: ebitInr,
      ebitda: ebitdaInr,
      depreciationAndAmortization: depInr,
      ebit: ebitInr,
      interestExpense: intInr,
      otherIncomeExpense: otherIncInr,
      incomeBeforeTax: pbtInr,
      incomeTax: taxInr,
      netIncome: niInr,
      basicEps: bEps,
      dilutedEps: dEps,
      basicSharesOutstanding: bSh,
      dilutedSharesOutstanding: dSh,
    };
  });

  const bsHeaders = bs.headers
    .filter((h) => fiscalPattern.test(h))
    .slice(-maxPeriods)
    .reverse();

  const balanceSheets: BalanceSheetRecord[] = bsHeaders.map((h) => {
    const iso = screenerHeaderToIsoDate(h);
    const ym = iso.slice(0, 7);
    const yComp = yahooBsByDate.get(ym);
    const fy = Number(iso.slice(0, 4));
    const prov: Record<string, FieldProvenanceEntry> = {};

    const eqCapCr = getVal(bs, "Equity Capital", h);
    const resCr = getVal(bs, "Reserves", h);
    const borCr = getVal(bs, isBankSchema ? "Borrowing" : "Borrowings", h);
    const depositsCr = getVal(bs, "Deposits", h);
    const othLiabCr = getVal(bs, "Other Liabilities", h);
    const fixedAssetsCr = getVal(bs, "Fixed Assets", h);
    const othAssetsCr = getVal(bs, "Other Assets", h);
    const taCr = getVal(bs, "Total Assets", h);

    const invCr = getSchedCr(othAssetsSched, "Inventories", h);
    const recCr = getSchedCr(othAssetsSched, "Trade receivables", h);
    const cashCr = getSchedCr(othAssetsSched, "Cash Equivalents", h);

    const shortDebtCr = getSchedCr(borSched, "Short term Borrowings", h);
    const longDebtCr = getSchedCr(borSched, "Long term Borrowings", h);
    const apCr = getSchedCr(othLiabSched, "Trade Payables", h);
    const othLiabItemsCr = getSchedCr(othLiabSched, "Other liability items", h);
    const nciCr = getSchedCr(othLiabSched, "Non controlling int", h);

    const eqInr =
      eqCapCr !== null && resCr !== null
        ? (() => {
            const val = (eqCapCr + resCr) * CRORE;
            prov.shareholdersEquity = makeFieldProvenance({
              provider: screenerBaseProvLabel,
              sourceConcept: "Equity Capital + Reserves",
              reportedValue: eqCapCr + resCr,
              normalizedValue: val,
              currency: "INR",
              originalUnit: "INR Crores",
              scaleFactor: CRORE,
              fiscalPeriod: "FY",
              filingDate: null,
              retrievedAt: screenerRetrievedAt,
              sourceUrl: screenerUrl,
              isDerived: true,
              derivationFormula: "Equity Capital + Reserves",
            });
            return val;
          })()
        : addIndiaProv(prov, "shareholdersEquity", "FY", "TotalEquity", null, yComp, yComp?.shareholdersEquity);

    // Avoid coercing missing Borrowings / Other Liabilities / Deposits silently to 0
    const screenerLiabComplete = isBankSchema
      ? borCr !== null && depositsCr !== null && othLiabCr !== null
      : borCr !== null && othLiabCr !== null;
    const screenerTotalLiabCr = screenerLiabComplete
      ? isBankSchema
        ? borCr! + depositsCr! + othLiabCr!
        : borCr! + othLiabCr!
      : null;
    const totalLiabInr =
      screenerTotalLiabCr !== null
        ? addIndiaProv(
            prov,
            "totalLiabilities",
            "FY",
            isBankSchema ? "Borrowing + Deposits + Other Liabilities" : "Borrowings + Other Liabilities",
            screenerTotalLiabCr,
            undefined,
            null
          )
        : addIndiaProv(prov, "totalLiabilities", "FY", "TotalLiabilitiesNetMinorityInterest", null, yComp, yComp?.totalLiabilities);

    const totalDebtInr = addIndiaProv(prov, "totalDebt", "FY", isBankSchema ? "Borrowing" : "Borrowings", borCr, yComp, yComp?.totalDebt);
    const cashInr = addIndiaProv(prov, "cashAndCashEquivalents", "FY", "Cash Equivalents (Other Assets)", cashCr, yComp, yComp?.cashAndCashEquivalents);

    // Prefer standardized Yahoo Current Liabilities when available; fall back to complete Screener short-term liability schedule only
    const screenerCurLiabCr =
      !isBankSchema && shortDebtCr !== null && apCr !== null && othLiabItemsCr !== null
        ? shortDebtCr + apCr + othLiabItemsCr
        : null;
    const currentLiabInr = isBankSchema
      ? addIndiaProv(prov, "currentLiabilities", "FY", "CurrentLiabilities", null, yComp, yComp?.currentLiabilities)
      : yComp?.currentLiabilities !== undefined && yComp?.currentLiabilities !== null
        ? addIndiaProv(prov, "currentLiabilities", "FY", "CurrentLiabilities", null, yComp, yComp.currentLiabilities)
        : addIndiaProv(prov, "currentLiabilities", "FY", "Short term Borrowings + Trade Payables + Other liability items", screenerCurLiabCr, undefined, null);

    const stInvInr = addIndiaProv(prov, "shortTermInvestments", "FY", "OtherShortTermInvestments", null, yComp, yComp?.shortTermInvestments);
    const recInr = addIndiaProv(prov, "accountsReceivable", "FY", "Trade receivables", recCr, yComp, yComp?.accountsReceivable);
    const invInr = addIndiaProv(prov, "inventory", "FY", "Inventories", invCr, yComp, yComp?.inventory);
    const ocaInr = addIndiaProv(prov, "otherCurrentAssets", "FY", "OtherCurrentAssets", null, yComp, yComp?.otherCurrentAssets);
    const caInr = !isBankSchema
      ? addIndiaProv(prov, "currentAssets", "FY", "Other Assets", othAssetsCr, yComp, yComp?.currentAssets)
      : addIndiaProv(prov, "currentAssets", "FY", "CurrentAssets", null, yComp, yComp?.currentAssets);
    const ppeInr =
      yComp?.propertyPlantEquipment !== undefined && yComp?.propertyPlantEquipment !== null
        ? addIndiaProv(prov, "propertyPlantEquipment", "FY", "NetPPE", null, yComp, yComp.propertyPlantEquipment)
        : addIndiaProv(prov, "propertyPlantEquipment", "FY", "Fixed Assets", fixedAssetsCr, undefined, null);
    const gwInr = addIndiaProv(prov, "goodwill", "FY", "Goodwill", null, yComp, yComp?.goodwill);
    const intangInr = addIndiaProv(prov, "intangibleAssets", "FY", "OtherIntangibleAssets", null, yComp, yComp?.intangibleAssets);
    const oncaInr = addIndiaProv(prov, "otherNonCurrentAssets", "FY", "OtherNonCurrentAssets", null, yComp, yComp?.otherNonCurrentAssets);
    const taInr = addIndiaProv(prov, "totalAssets", "FY", "Total Assets", taCr, yComp, yComp?.totalAssets);
    const apInr = addIndiaProv(prov, "accountsPayable", "FY", "Trade Payables", apCr, yComp, yComp?.accountsPayable);
    const stdInr = addIndiaProv(prov, "shortTermDebt", "FY", "Short term Borrowings", shortDebtCr, yComp, yComp?.shortTermDebt);
    const ltdInr = addIndiaProv(prov, "longTermDebt", "FY", "Long term Borrowings", longDebtCr, yComp, yComp?.longTermDebt);
    const leaseInr = addIndiaProv(prov, "leaseLiabilities", "FY", "CapitalLeaseObligation", null, yComp, yComp?.leaseLiabilities);
    const reInr = addIndiaProv(prov, "retainedEarnings", "FY", "Reserves", resCr, yComp, yComp?.retainedEarnings);
    const ndInr =
      totalDebtInr !== null && cashInr !== null
        ? (() => {
            const val = totalDebtInr - cashInr;
            prov.netDebt = makeFieldProvenance({
              provider: Object.values(prov).some((p) => p.provider.includes("Yahoo"))
                ? `Multi-Provider: ${screenerBaseProvLabel} + Yahoo Timeseries`
                : screenerBaseProvLabel,
              sourceConcept: "TotalDebt - CashAndCashEquivalents",
              reportedValue: null,
              normalizedValue: val,
              currency: "INR",
              originalUnit: "INR",
              scaleFactor: 1,
              fiscalPeriod: "FY",
              filingDate: null,
              retrievedAt: screenerRetrievedAt,
              sourceUrl: screenerUrl,
              isDerived: true,
              derivationFormula: "TotalDebt - CashAndCashEquivalents",
            });
            return val;
          })()
        : addIndiaProv(prov, "netDebt", "FY", "NetDebt", null, yComp, yComp?.netDebt);
    const miInr =
      nciCr !== null
        ? addIndiaProv(prov, "minorityInterest", "FY", "Non controlling int", Math.abs(nciCr), yComp, yComp?.minorityInterest)
        : addIndiaProv(prov, "minorityInterest", "FY", "MinorityInterest", null, yComp, yComp?.minorityInterest);
    const tleInr =
      totalLiabInr !== null && eqInr !== null
        ? (() => {
            const val = totalLiabInr + eqInr + (miInr ?? 0);
            prov.totalLiabilitiesAndEquity = makeFieldProvenance({
              provider: screenerBaseProvLabel,
              sourceConcept: "TotalLiabilities + ShareholdersEquity (+ MinorityInterest)",
              reportedValue: null,
              normalizedValue: val,
              currency: "INR",
              originalUnit: "INR",
              scaleFactor: 1,
              fiscalPeriod: "FY",
              filingDate: null,
              retrievedAt: screenerRetrievedAt,
              sourceUrl: screenerUrl,
              isDerived: true,
              derivationFormula: "TotalLiabilities + ShareholdersEquity (+ MinorityInterest)",
            });
            return val;
          })()
        : null;
    const depositsInr = addIndiaProv(prov, "deposits", "FY", "Deposits", depositsCr, undefined, null);

    compareIndiaSources(`FY${fy}`, iso, "Total Assets", taCr !== null ? taCr * CRORE : null, yComp?.totalAssets ?? null);
    const scEqInr = eqCapCr !== null && resCr !== null ? (eqCapCr + resCr) * CRORE : null;
    const nciScopeExplainsGap =
      scEqInr !== null &&
      yComp?.shareholdersEquity !== null &&
      yComp?.shareholdersEquity !== undefined &&
      nciCr !== null &&
      nciCr > 0 &&
      Math.abs(Math.abs(yComp.shareholdersEquity - scEqInr) - Math.abs(nciCr) * CRORE) <=
        Math.max(Math.abs(nciCr) * CRORE * 0.25, 50 * CRORE);
    compareIndiaSources(
      `FY${fy}`,
      iso,
      "Shareholders' Equity",
      scEqInr,
      yComp?.shareholdersEquity ?? null,
      nciScopeExplainsGap
        ? "Screener reports parent shareholders' equity (excluding Non-Controlling Interest) while Yahoo Timeseries reports TotalEquityGrossMinorityInterest (scope difference accounted by NCI)."
        : undefined
    );

    const usedYahoo = Object.values(prov).some((p) => p.provider.includes("Yahoo"));
    return {
      periodKey: iso,
      label: `FY${fy}`,
      fiscalYear: fy,
      calendarYear: fy,
      fiscalPeriod: "FY",
      periodType: "annual",
      reportDate: iso,
      periodStartDate: iso,
      periodEndDate: iso,
      periodDurationDays: 1,
      fiscalYearEnd: iso.slice(5, 10),
      accountingStandard: "IND-AS",
      filingDate: null,
      acceptedDate: null,
      currency: "INR",
      reportedUnit: "INR Crores",
      classification: "as_reported",
      restated: null,
      sourceProvider: usedYahoo
        ? `Multi-Provider: ${screenerBaseProvLabel} + Yahoo Timeseries`
        : `${screenerBaseProvLabel} (Balance Sheet)`,
      sourceUrl: screenerUrl,
      consolidationType: isCons ? "consolidated" : "standalone",
      unitScale: "crores_normalized",
      retrievedAt: screenerRetrievedAt,
      fieldProvenance: prov,
      cashAndCashEquivalents: cashInr,
      shortTermInvestments: stInvInr,
      accountsReceivable: recInr,
      inventory: invInr,
      otherCurrentAssets: ocaInr,
      currentAssets: caInr,
      propertyPlantEquipment: ppeInr,
      goodwill: gwInr,
      intangibleAssets: intangInr,
      otherNonCurrentAssets: oncaInr,
      totalAssets: taInr,
      accountsPayable: apInr,
      shortTermDebt: stdInr,
      longTermDebt: ltdInr,
      leaseLiabilities: leaseInr,
      currentLiabilities: currentLiabInr,
      totalLiabilities: totalLiabInr,
      shareholdersEquity: eqInr,
      retainedEarnings: reInr,
      totalDebt: totalDebtInr,
      netDebt: ndInr,
      minorityInterest: miInr,
      totalLiabilitiesAndEquity: tleInr,
      deposits: depositsInr,
    };
  });

  const cfHeaders = cf.headers
    .filter((h) => fiscalPattern.test(h))
    .slice(-maxPeriods)
    .reverse();

  const cashFlows: CashFlowRecord[] = cfHeaders.map((h) => {
    const iso = screenerHeaderToIsoDate(h);
    const ym = iso.slice(0, 7);
    const yComp = yahooCfByDate.get(ym);
    const fy = Number(iso.slice(0, 4));
    const boundary = buildPeriodBoundary(iso, "annual");
    const prov: Record<string, FieldProvenanceEntry> = {};

    const ocfCr = getVal(cf, "Cash from Operating Activity", h);
    const icfCr = getVal(cf, "Cash from Investing Activity", h);
    const fcfFinCr = getVal(cf, "Cash from Financing Activity", h);
    const netChgCr = getVal(cf, "Net Cash Flow", h);
    const freeCfCr = getVal(cf, "Free Cash Flow", h);

    const depCfCr = getSchedCr(cfOpSched, "Depreciation", h);
    const wcChgCr = getSchedCr(cfOpSched, "Working capital changes", h);
    const capexCr = getSchedCr(cfInvSched, "Fixed assets purchased", h);
    const divCr = getSchedCr(cfFinSched, "Dividends paid", h);
    const npCr = getVal(pl, "Net Profit", h);

    const niInr = addIndiaProv(prov, "netIncome", "FY", "Net Profit", npCr, yComp, yComp?.netIncome);
    const depInr =
      depCfCr !== null
        ? addIndiaProv(prov, "depreciationAndAmortization", "FY", "Depreciation (OCF Schedule)", Math.abs(depCfCr), yComp, yComp?.depreciationAndAmortization)
        : addIndiaProv(prov, "depreciationAndAmortization", "FY", "Depreciation", null, yComp, yComp?.depreciationAndAmortization);
    const sbcInr = addIndiaProv(prov, "stockBasedCompensation", "FY", "StockBasedCompensation", null, yComp, yComp?.stockBasedCompensation);
    const defTaxInr = addIndiaProv(prov, "deferredTaxes", "FY", "DeferredTax", null, yComp, yComp?.deferredTaxes);
    const wcInr = addIndiaProv(prov, "changesInWorkingCapital", "FY", "Working capital changes", wcChgCr, yComp, yComp?.changesInWorkingCapital);
    const ocfInr = addIndiaProv(prov, "operatingCashFlow", "FY", "Cash from Operating Activity", ocfCr, yComp, yComp?.operatingCashFlow);
    const capexInr =
      capexCr !== null
        ? addIndiaProv(prov, "capitalExpenditure", "FY", "Fixed assets purchased", Math.abs(capexCr), undefined, null)
        : addIndiaProv(prov, "capitalExpenditure", "FY", "CapitalExpenditure", null, yComp, yComp?.capitalExpenditure);
    const acqInr = addIndiaProv(prov, "acquisitions", "FY", "Acquisitions", null, yComp, yComp?.acquisitions);
    const icfInr = addIndiaProv(prov, "investingCashFlow", "FY", "Cash from Investing Activity", icfCr, yComp, yComp?.investingCashFlow);
    const debtIssInr = addIndiaProv(prov, "debtIssued", "FY", "IssuanceOfDebt", null, yComp, yComp?.debtIssued);
    const debtRepInr = addIndiaProv(prov, "debtRepaid", "FY", "RepaymentOfDebt", null, yComp, yComp?.debtRepaid);
    const eqIssInr = addIndiaProv(prov, "equityIssued", "FY", "CommonStockIssuance", null, yComp, yComp?.equityIssued);
    const divInr =
      divCr !== null
        ? addIndiaProv(prov, "dividendsPaid", "FY", "Dividends paid", Math.abs(divCr), undefined, null)
        : addIndiaProv(prov, "dividendsPaid", "FY", "CashDividendsPaid", null, yComp, yComp?.dividendsPaid);
    const buyInr = addIndiaProv(prov, "shareBuybacks", "FY", "RepurchaseOfCapitalStock", null, yComp, yComp?.shareBuybacks);
    const fcfFinInr = addIndiaProv(prov, "financingCashFlow", "FY", "Cash from Financing Activity", fcfFinCr, yComp, yComp?.financingCashFlow);
    const nccInr = addIndiaProv(prov, "netChangeInCash", "FY", "Net Cash Flow", netChgCr, yComp, yComp?.netChangeInCash);
    const fcfInr =
      freeCfCr !== null
        ? addIndiaProv(prov, "freeCashFlow", "FY", "Free Cash Flow", freeCfCr, undefined, null)
        : ocfInr !== null && capexInr !== null
          ? (() => {
              const val = ocfInr - capexInr;
              prov.freeCashFlow = makeFieldProvenance({
                provider: screenerBaseProvLabel,
                sourceConcept: "OperatingCashFlow - Capex",
                reportedValue: null,
                normalizedValue: val,
                currency: "INR",
                originalUnit: "INR",
                scaleFactor: 1,
                fiscalPeriod: "FY",
                filingDate: null,
                retrievedAt: screenerRetrievedAt,
                sourceUrl: screenerUrl,
                isDerived: true,
                derivationFormula: "OperatingCashFlow - Capex",
              });
              return val;
            })()
          : addIndiaProv(prov, "freeCashFlow", "FY", "FreeCashFlow", null, yComp, yComp?.freeCashFlow);
    const begCashInr = addIndiaProv(prov, "beginningCash", "FY", "BeginningCashPosition", null, yComp, yComp?.beginningCash);
    const endCashInr = addIndiaProv(prov, "endingCash", "FY", "EndCashPosition", null, yComp, yComp?.endingCash);

    compareIndiaSources(`FY${fy}`, iso, "Operating Cash Flow", ocfCr !== null ? ocfCr * CRORE : null, yComp?.operatingCashFlow ?? null);

    const usedYahoo = Object.values(prov).some((p) => p.provider.includes("Yahoo"));
    return {
      periodKey: iso,
      label: `FY${fy}`,
      fiscalYear: fy,
      calendarYear: fy,
      fiscalPeriod: "FY",
      periodType: "annual",
      reportDate: iso,
      periodStartDate: boundary.periodStartDate,
      periodEndDate: boundary.periodEndDate,
      periodDurationDays: boundary.periodDurationDays,
      fiscalYearEnd: iso.slice(5, 10),
      accountingStandard: "IND-AS",
      filingDate: null,
      acceptedDate: null,
      currency: "INR",
      reportedUnit: "INR Crores",
      classification: "as_reported",
      restated: null,
      sourceProvider: usedYahoo
        ? `Multi-Provider: ${screenerBaseProvLabel} + Yahoo Timeseries`
        : `${screenerBaseProvLabel} (Cash Flow)`,
      sourceUrl: screenerUrl,
      consolidationType: isCons ? "consolidated" : "standalone",
      unitScale: "crores_normalized",
      retrievedAt: screenerRetrievedAt,
      fieldProvenance: prov,
      netIncome: niInr,
      depreciationAndAmortization: depInr,
      stockBasedCompensation: sbcInr,
      deferredTaxes: defTaxInr,
      changesInWorkingCapital: wcInr,
      operatingCashFlow: ocfInr,
      capitalExpenditure: capexInr,
      acquisitions: acqInr,
      investingCashFlow: icfInr,
      debtIssued: debtIssInr,
      debtRepaid: debtRepInr,
      equityIssued: eqIssInr,
      dividendsPaid: divInr,
      shareBuybacks: buyInr,
      financingCashFlow: fcfFinInr,
      netChangeInCash: nccInr,
      freeCashFlow: fcfInr,
      beginningCash: begCashInr,
      endingCash: endCashInr,
    };
  });

  const latestIncAnn = incomeStatements[0];
  const fiscalYearEnd =
    latestIncAnn?.reportDate && latestIncAnn.reportDate.length >= 10
      ? latestIncAnn.reportDate.slice(5, 10)
      : detectedFye;

  return {
    providerName: isCons
      ? "Screener.in Consolidated Filings (NSE/BSE)"
      : "Screener.in Standalone Filings (NSE/BSE)",
    companyName,
    exchange: isBseTarget ? "BSE" : "NSE",
    sector,
    industry,
    sharesOutstanding:
      latestIncAnn?.dilutedSharesOutstanding ??
      latestIncAnn?.basicSharesOutstanding ??
      null,
    fiscalYearEnd,
    businessOverview,
    bseCode: bseCodeMatch ?? null,
    nseSymbol: nseSymMatch ?? null,
    country: "IN",
    accountingStandard: "IND-AS",
    logoUrl,
    websiteDomain,
    marketCap,
    currency: "INR",
    retrievedAt: screenerRetrievedAt,
    incomeStatements,
    balanceSheets,
    cashFlows,
    discrepancies,
  };
}
