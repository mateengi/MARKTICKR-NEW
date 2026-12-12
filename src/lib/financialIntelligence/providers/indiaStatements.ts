import type {
  BalanceSheetRecord,
  CashFlowRecord,
  HistoryRange,
  IncomeStatementRecord,
  StatementPeriodType,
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
            const page: ScreenerCachedPage = {
              expiresAt: Date.now() + SCREENER_CACHE_TTL_MS,
              html: txt,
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
    return { expiresAt: 0, html: "", isConsolidated: true, ok: false };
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
  "annualCurrentAssets",
  "annualTotalAssets",
  "annualAccountsPayable",
  "annualCurrentDebt",
  "annualLongTermDebt",
  "annualCurrentLiabilities",
  "annualTotalLiabilitiesNetMinorityInterest",
  "annualTotalEquityGrossMinorityInterest",
  "annualRetainedEarnings",
  "annualTotalDebt",
  "annualNetDebt",
  "annualMinorityInterest",
  "annualOperatingCashFlow",
  "annualCapitalExpenditure",
  "annualFreeCashFlow",
  "annualInvestingCashFlow",
  "annualFinancingCashFlow",
  "annualCashDividendsPaid",
  "annualRepurchaseOfCapitalStock",
  "annualIssuanceOfDebt",
  "annualRepaymentOfDebt",
  "annualChangeInWorkingCapital",
  "annualChangesInCash",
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
  const makeMeta = (d: string) => {
    const yr = Number(d.slice(0, 4));
    const monNum = Number(d.slice(5, 7));
    const q =
      monNum <= 3 ? "Q4" : monNum <= 6 ? "Q1" : monNum <= 9 ? "Q2" : "Q3";
    const fy = monNum <= 3 ? yr : yr + 1;
    return {
      periodKey: d,
      label:
        periodType === "annual"
          ? `FY${yr}`
          : `${q} FY${String(fy).slice(-2)} (${d.slice(0, 7)})`,
      fiscalYear: periodType === "annual" ? yr : fy,
      calendarYear: yr,
      fiscalPeriod: periodType === "annual" ? "FY" : q,
      periodType,
      reportDate: d,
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

  const income: IncomeStatementRecord[] = dates
    .filter((d) => val("TotalRevenue", d) !== null || val("NetIncome", d) !== null)
    .map((d) => ({
      ...makeMeta(d),
      revenue: val("TotalRevenue", d),
      costOfRevenue: val("CostOfRevenue", d),
      grossProfit: val("GrossProfit", d),
      operatingExpenses: val("OperatingExpense", d),
      researchAndDevelopment: val("ResearchAndDevelopment", d),
      sgaExpenses: val("SellingGeneralAndAdministration", d),
      ebitda: val("EBITDA", d),
      depreciationAndAmortization: null,
      ebit: val("EBIT", d),
      interestExpense:
        val("InterestExpense", d) !== null
          ? Math.abs(val("InterestExpense", d)!)
          : null,
      incomeBeforeTax: val("PretaxIncome", d),
      incomeTax: val("TaxProvision", d),
      netIncome: val("NetIncome", d),
      basicEps: val("BasicEPS", d),
      dilutedEps: val("DilutedEPS", d),
      basicSharesOutstanding: val("BasicAverageShares", d),
      dilutedSharesOutstanding: val("DilutedAverageShares", d),
    }));

  const balance: BalanceSheetRecord[] = dates
    .filter((d) => val("TotalAssets", d) !== null)
    .map((d) => {
      const debt = val("TotalDebt", d);
      const cashVal = val("CashAndCashEquivalents", d);
      return {
        ...makeMeta(d),
        cashAndCashEquivalents: cashVal,
        shortTermInvestments: val("OtherShortTermInvestments", d),
        accountsReceivable: val("AccountsReceivable", d),
        inventory: val("Inventory", d),
        currentAssets: val("CurrentAssets", d),
        totalAssets: val("TotalAssets", d),
        accountsPayable: val("AccountsPayable", d),
        shortTermDebt: val("CurrentDebt", d),
        longTermDebt: val("LongTermDebt", d),
        currentLiabilities: val("CurrentLiabilities", d),
        totalLiabilities: val("TotalLiabilitiesNetMinorityInterest", d),
        shareholdersEquity: val("TotalEquityGrossMinorityInterest", d),
        retainedEarnings: val("RetainedEarnings", d),
        totalDebt: debt,
        netDebt:
          val("NetDebt", d) ??
          (debt !== null && cashVal !== null ? debt - cashVal : null),
        minorityInterest: val("MinorityInterest", d),
      };
    });

  const cashFlow: CashFlowRecord[] = dates
    .filter((d) => val("OperatingCashFlow", d) !== null)
    .map((d) => {
      const cap = val("CapitalExpenditure", d);
      const ocf = val("OperatingCashFlow", d);
      const capPos = cap !== null ? Math.abs(cap) : null;
      return {
        ...makeMeta(d),
        netIncome: val("NetIncome", d),
        depreciationAndAmortization: null,
        changesInWorkingCapital: val("ChangeInWorkingCapital", d),
        operatingCashFlow: ocf,
        capitalExpenditure: capPos,
        acquisitions: null,
        investingCashFlow: val("InvestingCashFlow", d),
        debtIssued: val("IssuanceOfDebt", d),
        debtRepaid:
          val("RepaymentOfDebt", d) !== null
            ? Math.abs(val("RepaymentOfDebt", d)!)
            : null,
        dividendsPaid:
          val("CashDividendsPaid", d) !== null
            ? Math.abs(val("CashDividendsPaid", d)!)
            : null,
        shareBuybacks:
          val("RepurchaseOfCapitalStock", d) !== null
            ? Math.abs(val("RepurchaseOfCapitalStock", d)!)
            : null,
        financingCashFlow: val("FinancingCashFlow", d),
        netChangeInCash: val("ChangesInCash", d),
        freeCashFlow:
          val("FreeCashFlow", d) ??
          (ocf !== null && capPos !== null ? ocf - capPos : null),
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

  const yahooSym = symbol.toUpperCase().endsWith(".BO")
    ? symbol.toUpperCase()
    : `${slug}.NS`;

  const started = Date.now();
  const maxPeriods = range === "10y" ? 10 : 5;

  // Fetch Screener page (cached & coalesced) + Yahoo standardized complement in parallel
  const [screenerHtmlRes, yahooComplement] = await Promise.all([
    getScreenerPageCached(slug),
    fetchYahooIndiaTimeseries(yahooSym, periodType),
  ]);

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
      companyName: slug,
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
  const screenerRetrievedAt = new Date().toISOString();
  const screenerUrl = `https://www.screener.in/company/${encodeURIComponent(slug)}${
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
    : slug;
  const fvMatch = html.match(
    /Face Value[\s\S]*?<span class="number">([\d.]+)<\/span>/i
  );
  const faceValue = fvMatch ? Number(fvMatch[1]) : NaN;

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
      const qInfo = indianQuarterLabel(h);

      const salesCr = getQ(isBankSchema ? "Revenue" : "Sales", h);
      const expCr = getQ("Expenses", h);
      const opCr = getQ(isBankSchema ? "Financing Profit" : "Operating Profit", h);
      const depCr = getQ("Depreciation", h);
      const intCr = getQ("Interest", h);
      const pbtCr = getQ("Profit before tax", h);
      const taxPct = getQ("Tax %", h);
      const npCr = getQ("Net Profit", h);
      const eps = getQ("EPS in Rs", h);

      const revInr = salesCr !== null ? salesCr * CRORE : yComp?.revenue ?? null;
      const ebitdaInr = !isBankSchema && opCr !== null ? opCr * CRORE : null;
      const depInr = depCr !== null ? Math.abs(depCr) * CRORE : null;
      const ebitInr =
        !isBankSchema && opCr !== null && depCr !== null
          ? (opCr - Math.abs(depCr)) * CRORE
          : yComp?.ebit ?? null;
      const pbtInr = pbtCr !== null ? pbtCr * CRORE : yComp?.incomeBeforeTax ?? null;
      const taxInr =
        pbtInr !== null && taxPct !== null
          ? Number(((pbtInr * taxPct) / 100).toFixed(0))
          : yComp?.incomeTax ?? null;

      return {
        periodKey: iso,
        label: qInfo.label,
        fiscalYear: qInfo.fiscalYear,
        calendarYear: Number(iso.slice(0, 4)),
        fiscalPeriod: qInfo.fiscalPeriod,
        periodType: "quarterly",
        reportDate: iso,
        filingDate: null,
        acceptedDate: null,
        currency: "INR",
        reportedUnit: "INR",
        classification: "as_reported",
        restated: null,
        sourceProvider: isCons
          ? "Screener.in Quarterly (Consolidated)"
          : "Screener.in Quarterly (Standalone)",
        sourceUrl: screenerUrl,
        consolidationType: isCons ? "consolidated" : "standalone",
        unitScale: "crores_normalized",
        retrievedAt: screenerRetrievedAt,
        revenue: revInr,
        costOfRevenue: yComp?.costOfRevenue ?? null,
        grossProfit: yComp?.grossProfit ?? null,
        operatingExpenses: expCr !== null ? expCr * CRORE : yComp?.operatingExpenses ?? null,
        researchAndDevelopment: yComp?.researchAndDevelopment ?? null,
        sgaExpenses: yComp?.sgaExpenses ?? null,
        ebitda: ebitdaInr,
        depreciationAndAmortization: depInr,
        ebit: ebitInr,
        interestExpense: intCr !== null ? Math.abs(intCr) * CRORE : yComp?.interestExpense ?? null,
        incomeBeforeTax: pbtInr,
        incomeTax: taxInr,
        netIncome: npCr !== null ? npCr * CRORE : yComp?.netIncome ?? null,
        basicEps: eps ?? yComp?.basicEps ?? null,
        dilutedEps: yComp?.dilutedEps ?? eps ?? null,
        basicSharesOutstanding: yComp?.basicSharesOutstanding ?? null,
        dilutedSharesOutstanding: yComp?.dilutedSharesOutstanding ?? null,
      };
    });

    // Quarterly Balance Sheets & Cash Flows come from Exchange Yahoo Timeseries when available
    return {
      providerName: isCons
        ? "Screener.in + Exchange Timeseries (Consolidated)"
        : "Screener.in + Exchange Timeseries (Standalone)",
      companyName,
      sector,
      industry,
      logoUrl,
      websiteDomain,
      marketCap,
      currency: "INR",
      retrievedAt: screenerRetrievedAt,
      incomeStatements,
      balanceSheets: (yahooComplement?.balance || []).slice(0, maxPeriods),
      cashFlows: (yahooComplement?.cashFlow || []).slice(0, maxPeriods),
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

    const salesCr = getVal(pl, isBankSchema ? "Revenue" : "Sales", h);
    const expCr = getVal(pl, "Expenses", h);
    const opCr = getVal(pl, isBankSchema ? "Financing Profit" : "Operating Profit", h);
    const depCr = getVal(pl, "Depreciation", h);
    const intCr = getVal(pl, "Interest", h);
    const pbtCr = getVal(pl, "Profit before tax", h);
    const taxPct = getVal(pl, "Tax %", h);
    const npCr = getVal(pl, "Net Profit", h);
    const eps = getVal(pl, "EPS in Rs", h);

    const matCr = getSchedCr(expSched, "Material Cost %", h);
    const empCr = getSchedCr(expSched, "Employee Cost %", h);

    const revInr = salesCr !== null ? salesCr * CRORE : yComp?.revenue ?? null;
    const cogsInr =
      yComp?.costOfRevenue ??
      (!isBankSchema && matCr !== null && salesCr !== null && matCr >= salesCr * 0.02
        ? matCr * CRORE
        : !isBankSchema && empCr !== null && empCr > 0
          ? empCr * CRORE
          : null);
    const grossInr =
      yComp?.grossProfit ??
      (revInr !== null && cogsInr !== null ? revInr - cogsInr : null);
    const depInr = depCr !== null ? Math.abs(depCr) * CRORE : null;
    const ebitdaInr = !isBankSchema && opCr !== null ? opCr * CRORE : yComp?.ebitda ?? null;
    const ebitInr =
      !isBankSchema && opCr !== null && depCr !== null
        ? (opCr - Math.abs(depCr)) * CRORE
        : yComp?.ebit ?? null;
    const pbtInr = pbtCr !== null ? pbtCr * CRORE : yComp?.incomeBeforeTax ?? null;
    const taxInr =
      yComp?.incomeTax ??
      (pbtInr !== null && taxPct !== null
        ? Number(((pbtInr * taxPct) / 100).toFixed(0))
        : null);

    const eqCapCr = getVal(bs, "Equity Capital", h);
    const sharesFromCap =
      Number.isFinite(faceValue) && faceValue > 0 && eqCapCr !== null && eqCapCr > 0
        ? (eqCapCr / faceValue) * CRORE
        : null;

    return {
      periodKey: iso,
      label: `FY${fy}`,
      fiscalYear: fy,
      calendarYear: fy,
      fiscalPeriod: "FY",
      periodType: "annual",
      reportDate: iso,
      filingDate: null,
      acceptedDate: null,
      currency: "INR",
      reportedUnit: "INR",
      classification: "as_reported",
      restated: null,
      sourceProvider: isCons
        ? "Screener.in Consolidated Filings"
        : "Screener.in Standalone Filings",
      sourceUrl: screenerUrl,
      consolidationType: isCons ? "consolidated" : "standalone",
      unitScale: "crores_normalized",
      retrievedAt: screenerRetrievedAt,
      revenue: revInr,
      costOfRevenue: cogsInr,
      grossProfit: grossInr,
      operatingExpenses: expCr !== null ? expCr * CRORE : yComp?.operatingExpenses ?? null,
      researchAndDevelopment: yComp?.researchAndDevelopment ?? null,
      sgaExpenses: yComp?.sgaExpenses ?? null,
      ebitda: ebitdaInr,
      depreciationAndAmortization: depInr,
      ebit: ebitInr,
      interestExpense: intCr !== null ? Math.abs(intCr) * CRORE : yComp?.interestExpense ?? null,
      incomeBeforeTax: pbtInr,
      incomeTax: taxInr,
      netIncome: npCr !== null ? npCr * CRORE : yComp?.netIncome ?? null,
      basicEps: eps ?? yComp?.basicEps ?? null,
      dilutedEps: yComp?.dilutedEps ?? eps ?? null,
      basicSharesOutstanding: yComp?.basicSharesOutstanding ?? sharesFromCap,
      dilutedSharesOutstanding: yComp?.dilutedSharesOutstanding ?? sharesFromCap,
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

    const eqCapCr = getVal(bs, "Equity Capital", h);
    const resCr = getVal(bs, "Reserves", h);
    const borCr = getVal(bs, isBankSchema ? "Borrowing" : "Borrowings", h);
    const depositsCr = getVal(bs, "Deposits", h);
    const othLiabCr = getVal(bs, "Other Liabilities", h);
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
        ? (eqCapCr + resCr) * CRORE
        : yComp?.shareholdersEquity ?? null;
    const totalLiabInr =
      (borCr ?? 0) + (depositsCr ?? 0) + (othLiabCr ?? 0) > 0
        ? ((borCr ?? 0) + (depositsCr ?? 0) + (othLiabCr ?? 0)) * CRORE
        : yComp?.totalLiabilities ?? null;
    const totalDebtInr = borCr !== null ? borCr * CRORE : yComp?.totalDebt ?? null;
    const cashInr = cashCr !== null ? cashCr * CRORE : yComp?.cashAndCashEquivalents ?? null;

    const currentLiabInr = isBankSchema
      ? yComp?.currentLiabilities ?? null
      : apCr !== null || othLiabItemsCr !== null || shortDebtCr !== null
        ? ((shortDebtCr ?? 0) + (apCr ?? 0) + (othLiabItemsCr ?? 0)) * CRORE
        : yComp?.currentLiabilities ?? null;

    return {
      periodKey: iso,
      label: `FY${fy}`,
      fiscalYear: fy,
      calendarYear: fy,
      fiscalPeriod: "FY",
      periodType: "annual",
      reportDate: iso,
      filingDate: null,
      acceptedDate: null,
      currency: "INR",
      reportedUnit: "INR",
      classification: "as_reported",
      restated: null,
      sourceProvider: isCons
        ? "Screener.in Consolidated Balance Sheet"
        : "Screener.in Standalone Balance Sheet",
      sourceUrl: screenerUrl,
      consolidationType: isCons ? "consolidated" : "standalone",
      unitScale: "crores_normalized",
      retrievedAt: screenerRetrievedAt,
      cashAndCashEquivalents: cashInr,
      shortTermInvestments: yComp?.shortTermInvestments ?? null,
      accountsReceivable: recCr !== null ? recCr * CRORE : yComp?.accountsReceivable ?? null,
      inventory: invCr !== null ? invCr * CRORE : yComp?.inventory ?? null,
      currentAssets: !isBankSchema && othAssetsCr !== null ? othAssetsCr * CRORE : yComp?.currentAssets ?? null,
      totalAssets: taCr !== null ? taCr * CRORE : yComp?.totalAssets ?? null,
      accountsPayable: apCr !== null ? apCr * CRORE : yComp?.accountsPayable ?? null,
      shortTermDebt: shortDebtCr !== null ? shortDebtCr * CRORE : yComp?.shortTermDebt ?? null,
      longTermDebt: longDebtCr !== null ? longDebtCr * CRORE : yComp?.longTermDebt ?? null,
      currentLiabilities: currentLiabInr,
      totalLiabilities: totalLiabInr,
      shareholdersEquity: eqInr,
      retainedEarnings: resCr !== null ? resCr * CRORE : yComp?.retainedEarnings ?? null,
      totalDebt: totalDebtInr,
      netDebt:
        totalDebtInr !== null && cashInr !== null
          ? totalDebtInr - cashInr
          : yComp?.netDebt ?? null,
      minorityInterest: nciCr !== null ? Math.abs(nciCr) * CRORE : yComp?.minorityInterest ?? null,
      deposits: depositsCr !== null ? depositsCr * CRORE : null,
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

    const ocfInr = ocfCr !== null ? ocfCr * CRORE : yComp?.operatingCashFlow ?? null;
    const capexInr =
      capexCr !== null
        ? Math.abs(capexCr) * CRORE
        : yComp?.capitalExpenditure ?? null;
    const fcfInr =
      freeCfCr !== null
        ? freeCfCr * CRORE
        : ocfInr !== null && capexInr !== null
          ? ocfInr - capexInr
          : yComp?.freeCashFlow ?? null;

    return {
      periodKey: iso,
      label: `FY${fy}`,
      fiscalYear: fy,
      calendarYear: fy,
      fiscalPeriod: "FY",
      periodType: "annual",
      reportDate: iso,
      filingDate: null,
      acceptedDate: null,
      currency: "INR",
      reportedUnit: "INR",
      classification: "as_reported",
      restated: null,
      sourceProvider: isCons
        ? "Screener.in Consolidated Cash Flow"
        : "Screener.in Standalone Cash Flow",
      sourceUrl: screenerUrl,
      consolidationType: isCons ? "consolidated" : "standalone",
      unitScale: "crores_normalized",
      retrievedAt: screenerRetrievedAt,
      netIncome: npCr !== null ? npCr * CRORE : yComp?.netIncome ?? null,
      depreciationAndAmortization:
        depCfCr !== null ? Math.abs(depCfCr) * CRORE : yComp?.depreciationAndAmortization ?? null,
      changesInWorkingCapital:
        wcChgCr !== null ? wcChgCr * CRORE : yComp?.changesInWorkingCapital ?? null,
      operatingCashFlow: ocfInr,
      capitalExpenditure: capexInr,
      acquisitions: yComp?.acquisitions ?? null,
      investingCashFlow: icfCr !== null ? icfCr * CRORE : yComp?.investingCashFlow ?? null,
      debtIssued: yComp?.debtIssued ?? null,
      debtRepaid: yComp?.debtRepaid ?? null,
      dividendsPaid:
        divCr !== null ? Math.abs(divCr) * CRORE : yComp?.dividendsPaid ?? null,
      shareBuybacks: yComp?.shareBuybacks ?? null,
      financingCashFlow: fcfFinCr !== null ? fcfFinCr * CRORE : yComp?.financingCashFlow ?? null,
      netChangeInCash: netChgCr !== null ? netChgCr * CRORE : yComp?.netChangeInCash ?? null,
      freeCashFlow: fcfInr,
    };
  });

  return {
    providerName: isCons
      ? "Screener.in Consolidated Filings (NSE/BSE)"
      : "Screener.in Standalone Filings (NSE/BSE)",
    companyName,
    sector,
    industry,
    logoUrl,
    websiteDomain,
    marketCap,
    currency: "INR",
    retrievedAt: screenerRetrievedAt,
    incomeStatements,
    balanceSheets,
    cashFlows,
  };
}
