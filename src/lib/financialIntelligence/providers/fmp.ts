import { buildCanonicalId } from "../identity";
import { buildPeriodBoundary, makeFieldProvenance } from "../periods";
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
      canonicalId: buildCanonicalId({ exchange, symbol }),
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
  periodType: Exclude<StatementPeriodType, "ttm">,
  exchangeHint?: ExchangeCode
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
  const profileExchange = mapFmpExchange(
    typeof prof?.exchange === "string"
      ? prof.exchange
      : typeof prof?.exchangeFullName === "string"
        ? prof.exchangeFullName
        : undefined,
    sym
  );
  if (
    (exchangeHint === "NASDAQ" || exchangeHint === "NYSE") &&
    profileExchange !== "OTHER" &&
    profileExchange !== exchangeHint
  ) {
    // Reject mismatched primary US exchange rather than attributing NYSE data to a NASDAQ identifier (or vice versa)
    return null;
  }
  let profileWebsiteDomain: string | null = null;
  if (typeof prof?.website === "string" && prof.website.startsWith("http")) {
    try {
      profileWebsiteDomain = new URL(prof.website).hostname.replace(/^www\./i, "").toLowerCase();
    } catch {
      profileWebsiteDomain = null;
    }
  }

  const accountingStd: "US-GAAP" | "UNKNOWN" =
    typeof prof?.isAdr === "boolean" && prof.isAdr ? "UNKNOWN" : "US-GAAP";

  const mapMeta = (row: Record<string, unknown>, isPointInTime = false) => {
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
    const boundary = isPointInTime
      ? { periodStartDate: reportDate || null, periodEndDate: reportDate || null, periodDurationDays: 1 }
      : buildPeriodBoundary(reportDate, periodType);
    return {
      periodKey: reportDate,
      label: formatFmpLabel(row, periodType),
      fiscalYear: fy,
      calendarYear: Number.isFinite(calYr) ? calYr : null,
      fiscalPeriod: String(row.period || (periodType === "annual" ? "FY" : "Q")),
      periodType,
      reportDate,
      periodStartDate: boundary.periodStartDate,
      periodEndDate: boundary.periodEndDate,
      periodDurationDays: boundary.periodDurationDays,
      fiscalYearEnd:
        periodType === "annual" && reportDate.length === 10
          ? reportDate.slice(5, 10)
          : null,
      accountingStandard: accountingStd,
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

  const trackFmp = (
    prov: Record<string, FieldProvenanceEntry>,
    meta: ReturnType<typeof mapMeta>,
    field: string,
    sourceConcept: string,
    normalizedValue: number | null,
    options?: { originalUnit?: string; isDerived?: boolean; derivationFormula?: string; reportedValue?: number | null }
  ) => {
    if (normalizedValue === null) return;
    prov[field] = makeFieldProvenance({
      provider: "FMP (/stable)",
      sourceConcept,
      reportedValue: options?.reportedValue ?? normalizedValue,
      normalizedValue,
      currency: meta.currency,
      originalUnit: options?.originalUnit ?? meta.currency,
      scaleFactor: 1,
      fiscalPeriod: meta.fiscalPeriod,
      filingDate: meta.filingDate,
      retrievedAt,
      sourceUrl: meta.sourceUrl,
      isDerived: options?.isDerived ?? false,
      derivationFormula: options?.derivationFormula,
    });
  };

  const incomeStatements: IncomeStatementRecord[] = incRes.data.map((r) => {
    const meta = mapMeta(r, false);
    const prov: Record<string, FieldProvenanceEntry> = {};
    const rev = finiteOrNull(r.revenue);
    const cogs = finiteOrNull(r.costOfRevenue);
    const gp = finiteOrNull(r.grossProfit);
    const opex = finiteOrNull(r.operatingExpenses);
    const rnd = finiteOrNull(r.researchAndDevelopmentExpenses);
    const sga = finiteOrNull(r.sellingGeneralAndAdministrativeExpenses);
    const opInc = finiteOrNull(r.operatingIncome);
    const ebitda = finiteOrNull(r.ebitda);
    const da = finiteOrNull(r.depreciationAndAmortization);
    const ebit = finiteOrNull(r.ebit ?? r.operatingIncome);
    const intExp = finiteOrNull(r.interestExpense);
    const otherIncExp = finiteOrNull(
      r.totalOtherIncomeExpensesNet ?? r.nonOperatingIncomeExcludingInterest
    );
    const ebt = finiteOrNull(r.incomeBeforeTax);
    const tax = finiteOrNull(r.incomeTaxExpense);
    const ni = finiteOrNull(r.netIncome);
    const bEps = finiteOrNull(r.eps);
    const dEps = finiteOrNull(r.epsDiluted);
    const bSh = finiteOrNull(r.weightedAverageShsOut);
    const dSh = finiteOrNull(r.weightedAverageShsOutDil);

    trackFmp(prov, meta, "revenue", "revenue", rev);
    trackFmp(prov, meta, "costOfRevenue", "costOfRevenue", cogs);
    trackFmp(prov, meta, "grossProfit", "grossProfit", gp);
    trackFmp(prov, meta, "operatingExpenses", "operatingExpenses", opex);
    trackFmp(prov, meta, "researchAndDevelopment", "researchAndDevelopmentExpenses", rnd);
    trackFmp(prov, meta, "sgaExpenses", "sellingGeneralAndAdministrativeExpenses", sga);
    trackFmp(prov, meta, "operatingIncome", "operatingIncome", opInc);
    trackFmp(prov, meta, "ebitda", "ebitda", ebitda);
    trackFmp(prov, meta, "depreciationAndAmortization", "depreciationAndAmortization", da);
    trackFmp(prov, meta, "ebit", r.ebit !== undefined && r.ebit !== null ? "ebit" : "operatingIncome", ebit);
    trackFmp(prov, meta, "interestExpense", "interestExpense", intExp);
    trackFmp(prov, meta, "otherIncomeExpense", r.totalOtherIncomeExpensesNet !== undefined ? "totalOtherIncomeExpensesNet" : "nonOperatingIncomeExcludingInterest", otherIncExp);
    trackFmp(prov, meta, "incomeBeforeTax", "incomeBeforeTax", ebt);
    trackFmp(prov, meta, "incomeTax", "incomeTaxExpense", tax);
    trackFmp(prov, meta, "netIncome", "netIncome", ni);
    trackFmp(prov, meta, "basicEps", "eps", bEps, { originalUnit: `${meta.currency}/share` });
    trackFmp(prov, meta, "dilutedEps", "epsDiluted", dEps, { originalUnit: `${meta.currency}/share` });
    trackFmp(prov, meta, "basicSharesOutstanding", "weightedAverageShsOut", bSh, { originalUnit: "shares" });
    trackFmp(prov, meta, "dilutedSharesOutstanding", "weightedAverageShsOutDil", dSh, { originalUnit: "shares" });

    return {
      ...meta,
      fieldProvenance: prov,
      revenue: rev,
      costOfRevenue: cogs,
      grossProfit: gp,
      operatingExpenses: opex,
      researchAndDevelopment: rnd,
      sgaExpenses: sga,
      operatingIncome: opInc,
      ebitda,
      depreciationAndAmortization: da,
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

  const balanceSheets: BalanceSheetRecord[] = Array.isArray(bsRes.data)
    ? bsRes.data.map((r) => {
        const meta = mapMeta(r, true);
        const prov: Record<string, FieldProvenanceEntry> = {};
        const cash = finiteOrNull(r.cashAndCashEquivalents);
        const stInv = finiteOrNull(r.shortTermInvestments);
        const rec = finiteOrNull(r.netReceivables);
        const inv = finiteOrNull(r.inventory);
        const oca = finiteOrNull(r.otherCurrentAssets);
        const ca = finiteOrNull(r.totalCurrentAssets);
        const ppe = finiteOrNull(r.propertyPlantEquipmentNet);
        const gw = finiteOrNull(r.goodwill);
        const intang = finiteOrNull(r.intangibleAssets);
        const onca = finiteOrNull(r.otherNonCurrentAssets);
        const ta = finiteOrNull(r.totalAssets);
        const ap = finiteOrNull(r.accountPayables);
        const std = finiteOrNull(r.shortTermDebt);
        const ltd = finiteOrNull(r.longTermDebt);
        const lease = finiteOrNull(r.capitalLeaseObligations);
        const ocl = finiteOrNull(r.otherCurrentLiabilities);
        const oncl = finiteOrNull(r.otherNonCurrentLiabilities);
        const cl = finiteOrNull(r.totalCurrentLiabilities);
        const tl = finiteOrNull(r.totalLiabilities);
        const eq = finiteOrNull(r.totalStockholdersEquity ?? r.totalEquity);
        const re = finiteOrNull(r.retainedEarnings);
        const td = finiteOrNull(r.totalDebt);
        const nd = finiteOrNull(r.netDebt);
        const mi = finiteOrNull(r.minorityInterest);
        const tle = finiteOrNull(r.totalLiabilitiesAndTotalEquity);

        trackFmp(prov, meta, "cashAndCashEquivalents", "cashAndCashEquivalents", cash);
        trackFmp(prov, meta, "shortTermInvestments", "shortTermInvestments", stInv);
        trackFmp(prov, meta, "accountsReceivable", "netReceivables", rec);
        trackFmp(prov, meta, "inventory", "inventory", inv);
        trackFmp(prov, meta, "otherCurrentAssets", "otherCurrentAssets", oca);
        trackFmp(prov, meta, "currentAssets", "totalCurrentAssets", ca);
        trackFmp(prov, meta, "propertyPlantEquipment", "propertyPlantEquipmentNet", ppe);
        trackFmp(prov, meta, "goodwill", "goodwill", gw);
        trackFmp(prov, meta, "intangibleAssets", "intangibleAssets", intang);
        trackFmp(prov, meta, "otherNonCurrentAssets", "otherNonCurrentAssets", onca);
        trackFmp(prov, meta, "totalAssets", "totalAssets", ta);
        trackFmp(prov, meta, "accountsPayable", "accountPayables", ap);
        trackFmp(prov, meta, "shortTermDebt", "shortTermDebt", std);
        trackFmp(prov, meta, "longTermDebt", "longTermDebt", ltd);
        trackFmp(prov, meta, "leaseLiabilities", "capitalLeaseObligations", lease);
        trackFmp(prov, meta, "otherCurrentLiabilities", "otherCurrentLiabilities", ocl);
        trackFmp(prov, meta, "otherNonCurrentLiabilities", "otherNonCurrentLiabilities", oncl);
        trackFmp(prov, meta, "currentLiabilities", "totalCurrentLiabilities", cl);
        trackFmp(prov, meta, "totalLiabilities", "totalLiabilities", tl);
        trackFmp(prov, meta, "shareholdersEquity", r.totalStockholdersEquity !== undefined ? "totalStockholdersEquity" : "totalEquity", eq);
        trackFmp(prov, meta, "retainedEarnings", "retainedEarnings", re);
        trackFmp(prov, meta, "totalDebt", "totalDebt", td);
        trackFmp(prov, meta, "netDebt", "netDebt", nd);
        trackFmp(prov, meta, "minorityInterest", "minorityInterest", mi);
        trackFmp(prov, meta, "totalLiabilitiesAndEquity", "totalLiabilitiesAndTotalEquity", tle);

        return {
          ...meta,
          fieldProvenance: prov,
          cashAndCashEquivalents: cash,
          shortTermInvestments: stInv,
          accountsReceivable: rec,
          inventory: inv,
          otherCurrentAssets: oca,
          currentAssets: ca,
          propertyPlantEquipment: ppe,
          goodwill: gw,
          intangibleAssets: intang,
          otherNonCurrentAssets: onca,
          totalAssets: ta,
          accountsPayable: ap,
          shortTermDebt: std,
          longTermDebt: ltd,
          leaseLiabilities: lease,
          otherCurrentLiabilities: ocl,
          otherNonCurrentLiabilities: oncl,
          currentLiabilities: cl,
          totalLiabilities: tl,
          shareholdersEquity: eq,
          retainedEarnings: re,
          totalDebt: td,
          netDebt: nd,
          minorityInterest: mi,
          totalLiabilitiesAndEquity: tle,
        };
      })
    : [];

  const cashFlows: CashFlowRecord[] = Array.isArray(cfRes.data)
    ? cfRes.data.map((r) => {
        const meta = mapMeta(r, false);
        const prov: Record<string, FieldProvenanceEntry> = {};
        const ni = finiteOrNull(r.netIncome);
        const da = finiteOrNull(r.depreciationAndAmortization);
        const sbc = finiteOrNull(r.stockBasedCompensation);
        const defTax = finiteOrNull(r.deferredIncomeTax);
        const wc = finiteOrNull(r.changeInWorkingCapital);
        const ocf = finiteOrNull(r.operatingCashFlow);
        const capexRaw = finiteOrNull(r.capitalExpenditure);
        const capexPos = capexRaw !== null ? Math.abs(capexRaw) : null;
        const acq = finiteOrNull(r.acquisitionsNet);
        const icf = finiteOrNull(r.netCashProvidedByInvestingActivities);
        // FMP provides netDebtIssuance cleanly (positive = net issuance, negative = net repayment)
        const netDebtIss = finiteOrNull(r.netDebtIssuance ?? r.longTermNetDebtIssuance);
        const debtIss = netDebtIss !== null && netDebtIss > 0 ? netDebtIss : null;
        const debtRep = netDebtIss !== null && netDebtIss < 0 ? Math.abs(netDebtIss) : null;
        const eqIssRaw = finiteOrNull(r.commonStockIssuance);
        const eqIss = eqIssRaw !== null && eqIssRaw > 0 ? eqIssRaw : null;
        const divRaw = finiteOrNull(r.commonDividendsPaid ?? r.dividendsPaid);
        const divPos = divRaw !== null ? Math.abs(divRaw) : null;
        const buyRaw = finiteOrNull(r.commonStockRepurchased);
        const buyPos = buyRaw !== null ? Math.abs(buyRaw) : null;
        const fcfFin = finiteOrNull(r.netCashProvidedByFinancingActivities);
        const ncc = finiteOrNull(r.netChangeInCash);
        const fcf = finiteOrNull(r.freeCashFlow);
        const beg = finiteOrNull(r.cashAtBeginningOfPeriod);
        const end = finiteOrNull(r.cashAtEndOfPeriod);

        trackFmp(prov, meta, "netIncome", "netIncome", ni);
        trackFmp(prov, meta, "depreciationAndAmortization", "depreciationAndAmortization", da);
        trackFmp(prov, meta, "stockBasedCompensation", "stockBasedCompensation", sbc);
        trackFmp(prov, meta, "deferredTaxes", "deferredIncomeTax", defTax);
        trackFmp(prov, meta, "changesInWorkingCapital", "changeInWorkingCapital", wc);
        trackFmp(prov, meta, "operatingCashFlow", "operatingCashFlow", ocf);
        trackFmp(prov, meta, "capitalExpenditure", "capitalExpenditure", capexPos, { reportedValue: capexRaw });
        trackFmp(prov, meta, "acquisitions", "acquisitionsNet", acq);
        trackFmp(prov, meta, "investingCashFlow", "netCashProvidedByInvestingActivities", icf);
        trackFmp(prov, meta, "debtIssued", "netDebtIssuance", debtIss, { reportedValue: netDebtIss });
        trackFmp(prov, meta, "debtRepaid", "netDebtIssuance", debtRep, { reportedValue: netDebtIss });
        trackFmp(prov, meta, "equityIssued", "commonStockIssuance", eqIss, { reportedValue: eqIssRaw });
        trackFmp(prov, meta, "dividendsPaid", r.commonDividendsPaid !== undefined ? "commonDividendsPaid" : "dividendsPaid", divPos, { reportedValue: divRaw });
        trackFmp(prov, meta, "shareBuybacks", "commonStockRepurchased", buyPos, { reportedValue: buyRaw });
        trackFmp(prov, meta, "financingCashFlow", "netCashProvidedByFinancingActivities", fcfFin);
        trackFmp(prov, meta, "netChangeInCash", "netChangeInCash", ncc);
        trackFmp(prov, meta, "freeCashFlow", "freeCashFlow", fcf);
        trackFmp(prov, meta, "beginningCash", "cashAtBeginningOfPeriod", beg);
        trackFmp(prov, meta, "endingCash", "cashAtEndOfPeriod", end);

        return {
          ...meta,
          fieldProvenance: prov,
          netIncome: ni,
          depreciationAndAmortization: da,
          stockBasedCompensation: sbc,
          deferredTaxes: defTax,
          changesInWorkingCapital: wc,
          operatingCashFlow: ocf,
          capitalExpenditure: capexPos,
          acquisitions: acq,
          investingCashFlow: icf,
          debtIssued: debtIss,
          debtRepaid: debtRep,
          equityIssued: eqIss,
          dividendsPaid: divPos,
          shareBuybacks: buyPos,
          financingCashFlow: fcfFin,
          netChangeInCash: ncc,
          freeCashFlow: fcf,
          beginningCash: beg,
          endingCash: end,
        };
      })
    : [];

  const latestInc = incomeStatements[0];
  const latestAnnRow =
    periodType === "annual"
      ? incRes.data[0]
      : undefined;
  const fiscalYearEnd =
    latestAnnRow && typeof latestAnnRow.date === "string" && latestAnnRow.date.length >= 10
      ? latestAnnRow.date.slice(5, 10)
      : null;

  return {
    providerName: "FMP (/stable)",
    companyName: typeof prof?.companyName === "string" ? prof.companyName : sym,
    exchange: profileExchange !== "OTHER" ? profileExchange : null,
    sector: typeof prof?.sector === "string" ? prof.sector : null,
    industry: typeof prof?.industry === "string" ? prof.industry : null,
    currency:
      typeof prof?.currency === "string"
        ? prof.currency
        : incomeStatements[0]?.currency || "USD",
    marketCap: finiteOrNull(prof?.marketCap),
    spotPrice: finiteOrNull(prof?.price),
    sharesOutstanding:
      latestInc?.dilutedSharesOutstanding ?? latestInc?.basicSharesOutstanding ?? null,
    fiscalYearEnd,
    businessOverview:
      typeof prof?.description === "string" && prof.description.trim()
        ? prof.description.trim()
        : null,
    cik: profileCik,
    isin: typeof prof?.isin === "string" && prof.isin.trim() ? prof.isin.trim() : null,
    cusip: typeof prof?.cusip === "string" && prof.cusip.trim() ? prof.cusip.trim() : null,
    country: typeof prof?.country === "string" && prof.country.trim() ? prof.country.trim() : null,
    ceo: typeof prof?.ceo === "string" && prof.ceo.trim() ? prof.ceo.trim() : null,
    ipoDate: typeof prof?.ipoDate === "string" && prof.ipoDate.trim() ? prof.ipoDate.trim() : null,
    isAdr: typeof prof?.isAdr === "boolean" ? prof.isAdr : null,
    logoUrl:
      typeof prof?.image === "string" && prof.image.startsWith("http")
        ? prof.image
        : null,
    websiteDomain: profileWebsiteDomain,
    retrievedAt,
    incomeStatements,
    balanceSheets,
    cashFlows,
  };
}
