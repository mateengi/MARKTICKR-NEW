import type {
  BalanceSheetRecord,
  CashFlowRecord,
  CompanySearchResult,
  ExchangeCode,
  IncomeStatementRecord,
  StatementPeriodType,
} from "../types";
import {
  classifyIndustry,
  fetchJsonWithRetry,
  finiteOrNull,
  recordFiProviderHealth,
  type StatementBundleResult,
} from "./types";

const FMP_BASE = "https://financialmodelingprep.com/stable";

function getFmpApiKey(): string | null {
  const raw = process.env.FMP_API_KEY?.trim();
  return raw ? raw : null;
}

function mapFmpExchange(raw: string | undefined, symbol: string): ExchangeCode {
  const u = (raw || "").toUpperCase();
  if (u.includes("NASDAQ")) return "NASDAQ";
  if (u.includes("NYSE") || u.includes("NYQ")) return "NYSE";
  if (u.includes("NSE") || symbol.endsWith(".NS")) return "NSE";
  if (u.includes("BSE") || symbol.endsWith(".BO")) return "BSE";
  return "OTHER";
}

function formatFmpLabel(row: Record<string, unknown>, type: StatementPeriodType): string {
  const dateStr = String(row.date || "");
  const fy = String(row.fiscalYear || dateStr.slice(0, 4));
  const period = String(row.period || (type === "annual" ? "FY" : "Q"));
  if (type === "annual" || period === "FY") return `FY${fy}`;
  return `${period} ${fy} (${dateStr.slice(0, 7)})`;
}

export async function searchFmpSymbols(query: string): Promise<CompanySearchResult[]> {
  const apiKey = getFmpApiKey();
  if (!apiKey || !query.trim()) return [];

  const url = `${FMP_BASE}/search-symbol?query=${encodeURIComponent(
    query.trim()
  )}&apikey=${encodeURIComponent(apiKey)}`;

  const res = await fetchJsonWithRetry<Array<Record<string, unknown>>>(url, {
    timeoutMs: 6000,
    retries: 0,
  });

  if (!res.ok || !Array.isArray(res.data)) return [];

  const out: CompanySearchResult[] = [];
  for (const row of res.data.slice(0, 12)) {
    const symbol = String(row.symbol || "").trim().toUpperCase();
    const name = String(row.name || symbol).trim();
    const exRaw = String(row.exchange || row.exchangeFullName || "");
    const exchange = mapFmpExchange(exRaw, symbol);
    if (!symbol || exchange === "OTHER") continue;
    const isIndia = exchange === "NSE" || exchange === "BSE";
    out.push({
      symbol,
      displayTicker: symbol.replace(/\.(NS|BO)$/i, ""),
      name,
      exchange,
      region: isIndia ? "INDIA" : "US",
      currency: String(row.currency || (isIndia ? "INR" : "USD")),
      sector: null,
      industry: null,
      industryClass: classifyIndustry(null, null, symbol),
      sourceProvider: "FMP",
    });
  }
  return out;
}

/**
 * Fetches US standardized statements (annual or quarterly, up to limit=5 on current subscription) from FMP stable API.
 */
export async function fetchFmpUsStatements(
  symbol: string,
  periodType: Exclude<StatementPeriodType, "ttm">
): Promise<StatementBundleResult | null> {
  const apiKey = getFmpApiKey();
  if (!apiKey) {
    recordFiProviderHealth({
      provider: "FMP",
      configured: false,
      status: "unconfigured",
      lastLatencyMs: null,
      lastError: "FMP_API_KEY not configured",
      note: "Configure FMP_API_KEY for US standardized financials.",
    });
    return null;
  }

  const sym = symbol.trim().toUpperCase();
  if (sym.endsWith(".NS") || sym.endsWith(".BO")) {
    // Current FMP subscription returns 402 on .NS/.BO statement endpoints
    return null;
  }

  const fmpPeriod = periodType === "quarterly" ? "quarter" : "annual";
  const limit = 5; // Verified max allowed on current FMP tier without HTTP 402

  const [incRes, bsRes, cfRes, profRes] = await Promise.all([
    fetchJsonWithRetry<Array<Record<string, unknown>>>(
      `${FMP_BASE}/income-statement?symbol=${encodeURIComponent(
        sym
      )}&period=${fmpPeriod}&limit=${limit}&apikey=${encodeURIComponent(apiKey)}`
    ),
    fetchJsonWithRetry<Array<Record<string, unknown>>>(
      `${FMP_BASE}/balance-sheet-statement?symbol=${encodeURIComponent(
        sym
      )}&period=${fmpPeriod}&limit=${limit}&apikey=${encodeURIComponent(apiKey)}`
    ),
    fetchJsonWithRetry<Array<Record<string, unknown>>>(
      `${FMP_BASE}/cash-flow-statement?symbol=${encodeURIComponent(
        sym
      )}&period=${fmpPeriod}&limit=${limit}&apikey=${encodeURIComponent(apiKey)}`
    ),
    fetchJsonWithRetry<Array<Record<string, unknown>>>(
      `${FMP_BASE}/profile?symbol=${encodeURIComponent(
        sym
      )}&apikey=${encodeURIComponent(apiKey)}`,
      { retries: 0 }
    ),
  ]);

  if (!incRes.ok || !Array.isArray(incRes.data) || incRes.data.length === 0) {
    recordFiProviderHealth({
      provider: "FMP",
      configured: true,
      status: incRes.status === 402 || incRes.status === 429 ? "degraded" : "unavailable",
      lastLatencyMs: incRes.latencyMs,
      lastError: incRes.error || "No FMP statement rows",
      note: "FMP stable US financial statement endpoint.",
    });
    return null;
  }

  recordFiProviderHealth({
    provider: "FMP",
    configured: true,
    status: "healthy",
    lastLatencyMs: incRes.latencyMs,
    lastError: null,
    note: "FMP stable API active (US 5-period standardized statements).",
  });

  const prof = Array.isArray(profRes.data) ? profRes.data[0] : undefined;
  const retrievedAt = new Date().toISOString();
  const profileCik =
    typeof prof?.cik === "string" && prof.cik.trim()
      ? prof.cik.trim().padStart(10, "0")
      : typeof incRes.data[0]?.cik === "string" && incRes.data[0].cik.trim()
        ? incRes.data[0].cik.trim().padStart(10, "0")
        : null;

  const mapMeta = (row: Record<string, unknown>) => {
    const reportDate = String(row.date || "").slice(0, 10);
    const fy = finiteOrNull(row.fiscalYear);
    const calYr = Number(reportDate.slice(0, 4));
    const rowCik =
      typeof row.cik === "string" && row.cik.trim()
        ? row.cik.trim().padStart(10, "0")
        : profileCik;
    const filingLink =
      typeof row.finalLink === "string" && row.finalLink.startsWith("http")
        ? row.finalLink
        : typeof row.link === "string" && row.link.startsWith("http")
          ? row.link
          : rowCik
            ? `https://www.sec.gov/edgar/browse/?CIK=${rowCik}`
            : null;
    return {
      periodKey: reportDate,
      label: formatFmpLabel(row, periodType),
      fiscalYear: fy,
      calendarYear: Number.isFinite(calYr) ? calYr : null,
      fiscalPeriod: String(row.period || (periodType === "annual" ? "FY" : "Q")),
      periodType,
      reportDate,
      filingDate: typeof row.filingDate === "string" ? row.filingDate : null,
      acceptedDate: typeof row.acceptedDate === "string" ? row.acceptedDate : null,
      currency: String(row.reportedCurrency || "USD"),
      reportedUnit: String(row.reportedCurrency || "USD"),
      classification: "standardized" as const,
      restated: null,
      sourceProvider: "FMP (/stable)",
      sourceUrl: filingLink,
      consolidationType: "consolidated" as const,
      unitScale: "base_currency" as const,
      retrievedAt,
    };
  };

  const incomeStatements: IncomeStatementRecord[] = incRes.data.map((r) => ({
    ...mapMeta(r),
    revenue: finiteOrNull(r.revenue),
    costOfRevenue: finiteOrNull(r.costOfRevenue),
    grossProfit: finiteOrNull(r.grossProfit),
    operatingExpenses: finiteOrNull(r.operatingExpenses),
    researchAndDevelopment: finiteOrNull(r.researchAndDevelopmentExpenses),
    sgaExpenses: finiteOrNull(r.sellingGeneralAndAdministrativeExpenses),
    ebitda: finiteOrNull(r.ebitda),
    depreciationAndAmortization: finiteOrNull(r.depreciationAndAmortization),
    ebit: finiteOrNull(r.ebit ?? r.operatingIncome),
    interestExpense: finiteOrNull(r.interestExpense),
    incomeBeforeTax: finiteOrNull(r.incomeBeforeTax),
    incomeTax: finiteOrNull(r.incomeTaxExpense),
    netIncome: finiteOrNull(r.netIncome),
    basicEps: finiteOrNull(r.eps),
    dilutedEps: finiteOrNull(r.epsDiluted),
    basicSharesOutstanding: finiteOrNull(r.weightedAverageShsOut),
    dilutedSharesOutstanding: finiteOrNull(r.weightedAverageShsOutDil),
  }));

  const balanceSheets: BalanceSheetRecord[] = Array.isArray(bsRes.data)
    ? bsRes.data.map((r) => ({
        ...mapMeta(r),
        cashAndCashEquivalents: finiteOrNull(r.cashAndCashEquivalents),
        shortTermInvestments: finiteOrNull(r.shortTermInvestments),
        accountsReceivable: finiteOrNull(r.netReceivables),
        inventory: finiteOrNull(r.inventory),
        currentAssets: finiteOrNull(r.totalCurrentAssets),
        totalAssets: finiteOrNull(r.totalAssets),
        accountsPayable: finiteOrNull(r.accountPayables),
        shortTermDebt: finiteOrNull(r.shortTermDebt),
        longTermDebt: finiteOrNull(r.longTermDebt),
        currentLiabilities: finiteOrNull(r.totalCurrentLiabilities),
        totalLiabilities: finiteOrNull(r.totalLiabilities),
        shareholdersEquity: finiteOrNull(
          r.totalStockholdersEquity ?? r.totalEquity
        ),
        retainedEarnings: finiteOrNull(r.retainedEarnings),
        totalDebt: finiteOrNull(r.totalDebt),
        netDebt: finiteOrNull(r.netDebt),
        minorityInterest: finiteOrNull(r.minorityInterest),
      }))
    : [];

  const cashFlows: CashFlowRecord[] = Array.isArray(cfRes.data)
    ? cfRes.data.map((r) => {
        const capexRaw = finiteOrNull(r.capitalExpenditure);
        return {
          ...mapMeta(r),
          netIncome: finiteOrNull(r.netIncome),
          depreciationAndAmortization: finiteOrNull(r.depreciationAndAmortization),
          changesInWorkingCapital: finiteOrNull(r.changeInWorkingCapital),
          operatingCashFlow: finiteOrNull(r.operatingCashFlow),
          capitalExpenditure: capexRaw !== null ? Math.abs(capexRaw) : null,
          acquisitions: finiteOrNull(r.acquisitionsNet),
          investingCashFlow: finiteOrNull(r.netCashProvidedByInvestingActivities),
          debtIssued: finiteOrNull(r.netDebtIssuance ?? r.longTermNetDebtIssuance),
          debtRepaid: finiteOrNull(r.shortTermNetDebtIssuance),
          dividendsPaid:
            finiteOrNull(r.commonDividendsPaid ?? r.dividendsPaid) !== null
              ? Math.abs(finiteOrNull(r.commonDividendsPaid ?? r.dividendsPaid)!)
              : null,
          shareBuybacks:
            finiteOrNull(r.commonStockRepurchased) !== null
              ? Math.abs(finiteOrNull(r.commonStockRepurchased)!)
              : null,
          financingCashFlow: finiteOrNull(r.netCashProvidedByFinancingActivities),
          netChangeInCash: finiteOrNull(r.netChangeInCash),
          freeCashFlow: finiteOrNull(r.freeCashFlow),
          beginningCash: finiteOrNull(r.cashAtBeginningOfPeriod),
          endingCash: finiteOrNull(r.cashAtEndOfPeriod),
        };
      })
    : [];

  return {
    providerName: "FMP (/stable)",
    companyName: typeof prof?.companyName === "string" ? prof.companyName : sym,
    sector: typeof prof?.sector === "string" ? prof.sector : null,
    industry: typeof prof?.industry === "string" ? prof.industry : null,
    currency:
      typeof prof?.currency === "string"
        ? prof.currency
        : incomeStatements[0]?.currency || "USD",
    marketCap: finiteOrNull(prof?.marketCap),
    spotPrice: finiteOrNull(prof?.price),
    cik: typeof incRes.data[0]?.cik === "string" ? incRes.data[0].cik : null,
    retrievedAt,
    incomeStatements,
    balanceSheets,
    cashFlows,
  };
}
