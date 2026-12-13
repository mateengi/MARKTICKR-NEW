import { fetchAngelOneNseQuotes, isAngelOneConfigured } from "@/lib/angelOne";
import { BSE_STOCKS, NSE_STOCKS } from "@/lib/india/universe";
import { getUpstashRedis } from "@/lib/security/redis";
import { fetchTradingViewQuotes } from "@/lib/tradingView";
import { buildEvidenceLedger } from "./evidence";
import { buildCanonicalId, parseCompanyIdentifier } from "./identity";
import { fetchFmpUsStatements } from "./providers/fmp";
import { fetchIndiaStatementsBundle } from "./providers/indiaStatements";
import {
  probeEodhdStatements,
  probeIndianApiStatements,
} from "./providers/optionalPaid";
import { fetchSecEdgarBundle } from "./providers/secEdgar";
import {
  classifyIndustry,
  fetchJsonWithRetry,
  getFiProviderHealthReport,
  type StatementBundleResult,
} from "./providers/types";
import { evaluateDataQuality } from "./quality";
import {
  buildHistoricalTrends,
  buildTtmStatements,
  computeFinancialRatios,
  deriveLiveDcfInputs,
} from "./ratios";
import type {
  BalanceSheetRecord,
  CashFlowRecord,
  CompanyFinancialIntelligence,
  ExchangeCode,
  HistoryRange,
  IncomeStatementRecord,
  StatementPeriodType,
  ValidationIssue,
} from "./types";
import { validateFinancialStatements } from "./validation";

const STATEMENT_MEM_TTL_MS = 30 * 60 * 1000; // Static filings cached 30m
const QUOTE_MEM_TTL_MS = 30 * 1000; // Live spot quotes cached 30s separately

type CachedStatementPayload = {
  bundle: StatementBundleResult;
  discrepancies: ValidationIssue[];
};

const statementCache = new Map<
  string,
  { expiresAt: number; data: CachedStatementPayload }
>();
const inFlightBundle = new Map<
  string,
  Promise<{ bundle: StatementBundleResult | null; discrepancies: ValidationIssue[] }>
>();

const quoteCache = new Map<
  string,
  {
    expiresAt: number;
    retrievedAt: string | null;
    spotPrice: number | null;
    changePct: number | null;
    marketCap: number | null;
    sector: string | null;
    source: string | null;
    name: string | null;
    detectedExchange: ExchangeCode;
  }
>();

export function resetOrchestratorCachesForTests() {
  statementCache.clear();
  quoteCache.clear();
  inFlightBundle.clear();
}

/**
 * Fetches live price, daily %, market cap & exchange via MARKTICKR's existing quote infrastructure
 * independently of cached static financial statements.
 * Strict exchange isolation: BSE securities NEVER fall back to NSE quotes.
 */
async function fetchLiveSpotMeta(
  canonical: string,
  displayTicker: string,
  region: "INDIA" | "US",
  exchangeHint: ExchangeCode,
  bseAlphaSlug?: string | null
) {
  const quoteCacheKey = `${exchangeHint}:${canonical}:${bseAlphaSlug || ""}`;
  const cached = quoteCache.get(quoteCacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return cached;
  }

  let spotPrice: number | null = null;
  let changePct: number | null = null;
  let marketCap: number | null = null;
  let sector: string | null = null;
  let source: string | null = null;
  let name: string | null = null;
  let detectedExchange: ExchangeCode = exchangeHint;

  try {
    // 1. TradingView Scanner covers NSE, BSE, NASDAQ, NYSE market caps + live spot without keys
    const tvCandidates =
      region === "INDIA"
        ? exchangeHint === "BSE"
          ? Array.from(
              new Set(
                [
                  bseAlphaSlug ? `BSE:${bseAlphaSlug}` : null,
                  `BSE:${displayTicker}`,
                ].filter((v): v is string => Boolean(v))
              )
            )
          : [`NSE:${displayTicker}`]
        : exchangeHint === "NASDAQ"
          ? [`NASDAQ:${displayTicker}`]
          : exchangeHint === "NYSE"
            ? [`NYSE:${displayTicker}`]
            : [`NASDAQ:${displayTicker}`, `NYSE:${displayTicker}`];

    const tvMap = await fetchTradingViewQuotes(tvCandidates);
    for (const cand of tvCandidates) {
      const q = tvMap.get(cand);
      if (q && q.close > 0) {
        spotPrice = q.close;
        changePct = q.percentChange;
        marketCap = q.marketCap;
        sector = q.sector || null;
        name = q.description || null;
        source =
          exchangeHint === "BSE"
            ? "TradingView BSE Quote"
            : "TradingView Live Quote";
        if (cand.startsWith("NASDAQ:")) detectedExchange = "NASDAQ";
        if (cand.startsWith("NYSE:")) detectedExchange = "NYSE";
        if (cand.startsWith("NSE:")) detectedExchange = "NSE";
        if (cand.startsWith("BSE:")) detectedExchange = "BSE";
        break;
      }
    }

    // 2. Angel One SmartAPI live price priority exclusively for NSE equities (never substituted for BSE)
    if (region === "INDIA" && detectedExchange === "NSE" && isAngelOneConfigured()) {
      const angel = await fetchAngelOneNseQuotes([`${displayTicker}.NS`]);
      const match = angel.get(`${displayTicker}.NS`);
      if (match && match.ltp > 0) {
        spotPrice = match.ltp;
        changePct = match.percentChange;
        source = "Angel One Live NSE";
      }
    }

    // 3. Yahoo chart fallback (strictly keeps .BO suffix for BSE, never .NS)
    if (spotPrice === null) {
      const yahooQuoteSymbol =
        region === "INDIA" && exchangeHint === "BSE" && bseAlphaSlug
          ? `${bseAlphaSlug}.BO`
          : canonical;
      const yChart = await fetchJsonWithRetry<{
        chart?: { result?: Array<{ meta?: Record<string, unknown> }> };
      }>(
        `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(
          yahooQuoteSymbol
        )}?interval=1d&range=2d`,
        { headers: { "User-Agent": "Mozilla/5.0" }, timeoutMs: 5000, retries: 0 }
      );
      const meta = yChart.data?.chart?.result?.[0]?.meta;
      const yExRaw = `${String(meta?.exchangeName || "")} ${String(meta?.fullExchangeName || "")}`.toUpperCase();
      const yExMismatch =
        region === "US" &&
        ((exchangeHint === "NASDAQ" && (yExRaw.includes("NYQ") || yExRaw.includes("NYSE"))) ||
          (exchangeHint === "NYSE" && (yExRaw.includes("NMS") || yExRaw.includes("NGM") || yExRaw.includes("NCM") || yExRaw.includes("NASDAQ"))));
      const p = Number(meta?.regularMarketPrice);
      const prev = Number(meta?.chartPreviousClose);
      if (!yExMismatch && Number.isFinite(p) && p > 0) {
        spotPrice = p;
        changePct = Number.isFinite(prev) && prev > 0 ? ((p - prev) / prev) * 100 : null;
        name = typeof meta?.shortName === "string" ? meta.shortName : name;
        source =
          region === "INDIA" && exchangeHint === "BSE"
            ? "Yahoo BSE Chart Fallback"
            : "Yahoo Chart Fallback";
      }
    }
  } catch {
    // Non-fatal: overview gracefully renders null price when market quote fails
  }

  const entry = {
    expiresAt: Date.now() + QUOTE_MEM_TTL_MS,
    retrievedAt: spotPrice !== null ? new Date().toISOString() : null,
    spotPrice,
    changePct,
    marketCap,
    sector,
    source,
    name,
    detectedExchange,
  };
  quoteCache.set(quoteCacheKey, entry);
  return entry;
}

/**
 * Merges 5Y standardized FMP statements with 10Y SEC EDGAR statements (for US) without overwriting FMP figures.
 */
function mergeUsFmpAndSec(
  fmp: StatementBundleResult | null,
  sec: StatementBundleResult | null,
  range: HistoryRange,
  symbolHint?: string
): {
  bundle: StatementBundleResult | null;
  discrepancies: ValidationIssue[];
} {
  const discrepancies: ValidationIssue[] = [];
  if (!fmp && !sec) return { bundle: null, discrepancies };
  if (!fmp) return { bundle: sec, discrepancies };
  if (!sec) return { bundle: fmp, discrepancies };

  const isBankEntity =
    classifyIndustry(fmp.sector, fmp.industry || sec.industry, symbolHint ?? "") ===
    "financial_institution";

  // Cross-check overlapping periods between FMP standardized and official SEC XBRL (10-K/10-Q)
  const formatUsdShort = (n: number) =>
    Math.abs(n) >= 1e9 ? `$${(n / 1e9).toFixed(2)}B` : `$${(n / 1e6).toFixed(1)}M`;

  const compatCompare = (
    a: { currency: string; accountingStandard?: string; consolidationType?: string; periodType: string },
    b: { currency: string; accountingStandard?: string; consolidationType?: string; periodType: string }
  ) =>
    a.currency === b.currency &&
    a.periodType === b.periodType &&
    (!a.consolidationType || !b.consolidationType || a.consolidationType === b.consolidationType) &&
    (!a.accountingStandard ||
      !b.accountingStandard ||
      a.accountingStandard === "UNKNOWN" ||
      b.accountingStandard === "UNKNOWN" ||
      a.accountingStandard === b.accountingStandard);

  const checkMetricConflict = (
    id: string,
    periodLabel: string,
    metricLabel: string,
    fmpVal: number | null,
    secVal: number | null,
    pctThreshold: number,
    definitionExplanation?: string
  ) => {
    if (fmpVal === null || secVal === null || Math.abs(secVal) <= 1e6) return;
    const absDiff = Math.abs(fmpVal - secVal);
    const pct = absDiff / Math.max(1e6, Math.abs(secVal));
    if (pct > pctThreshold) {
      discrepancies.push({
        id,
        severity: definitionExplanation ? "info" : "warning",
        statement: "cross_provider",
        periodLabel,
        message: definitionExplanation
          ? `FMP ${metricLabel} (${formatUsdShort(fmpVal)}) vs SEC XBRL (${formatUsdShort(
              secVal
            )}): ${definitionExplanation}`
          : `FMP standardized ${metricLabel} (${formatUsdShort(
              fmpVal
            )}) differs ${(pct * 100).toFixed(1)}% (${formatUsdShort(
              absDiff
            )} abs) from SEC XBRL (${formatUsdShort(
              secVal
            )}); FMP standardized retained while SEC XBRL kept visible as audit benchmark.`,
        expectedValue: secVal,
        observedValue: fmpVal,
      });
    }
  };

  for (const fmpInc of fmp.incomeStatements) {
    const secMatch = sec.incomeStatements.find(
      (s) => s.reportDate.slice(0, 7) === fmpInc.reportDate.slice(0, 7)
    );
    if (!secMatch || !compatCompare(fmpInc, secMatch)) continue;
    const fmpBsMatch = fmp.balanceSheets.find(
      (b) => b.reportDate.slice(0, 7) === fmpInc.reportDate.slice(0, 7)
    );
    const secBsMatch = sec.balanceSheets.find(
      (b) => b.reportDate.slice(0, 7) === fmpInc.reportDate.slice(0, 7)
    );
    const niAligned =
      fmpInc.netIncome !== null &&
      secMatch.netIncome !== null &&
      Math.abs(fmpInc.netIncome - secMatch.netIncome) / Math.max(1e6, Math.abs(secMatch.netIncome)) <= 0.02;
    const assetsAligned =
      !fmpBsMatch?.totalAssets ||
      !secBsMatch?.totalAssets ||
      Math.abs(fmpBsMatch.totalAssets - secBsMatch.totalAssets) /
        Math.max(1e6, Math.abs(secBsMatch.totalAssets)) <=
        0.02;
    const bankRevExplanation =
      isBankEntity && niAligned && assetsAligned
        ? "bank gross interest + non-interest income vs SEC net revenue after interest expense (accounting presentation difference; Net Income & Total Assets align)."
        : undefined;

    checkMetricConflict(
      `cross-rev-${fmpInc.periodKey}`,
      fmpInc.label,
      "Revenue",
      fmpInc.revenue,
      secMatch.revenue,
      0.03,
      bankRevExplanation
    );
    checkMetricConflict(
      `cross-ni-${fmpInc.periodKey}`,
      fmpInc.label,
      "Net Income",
      fmpInc.netIncome,
      secMatch.netIncome,
      0.05
    );
  }

  for (const fmpBs of fmp.balanceSheets) {
    const secMatch = sec.balanceSheets.find(
      (s) => s.reportDate.slice(0, 7) === fmpBs.reportDate.slice(0, 7)
    );
    if (!secMatch || !compatCompare(fmpBs, secMatch)) continue;
    checkMetricConflict(
      `cross-assets-${fmpBs.periodKey}`,
      fmpBs.label,
      "Total Assets",
      fmpBs.totalAssets,
      secMatch.totalAssets,
      0.03
    );
  }

  for (const fmpCf of fmp.cashFlows) {
    const secMatch = sec.cashFlows.find(
      (s) => s.reportDate.slice(0, 7) === fmpCf.reportDate.slice(0, 7)
    );
    if (!secMatch || !compatCompare(fmpCf, secMatch)) continue;
    checkMetricConflict(
      `cross-ocf-${fmpCf.periodKey}`,
      fmpCf.label,
      "Operating Cash Flow",
      fmpCf.operatingCashFlow,
      secMatch.operatingCashFlow,
      0.05
    );
  }

  const maxTarget = range === "10y" ? 10 : 5;

  const mergeLists = <T extends { reportDate: string; currency: string }>(
    primary: T[],
    secondary: T[]
  ): T[] => {
    const baseCurrency = primary[0]?.currency;
    const usedMonths = new Set(primary.map((r) => r.reportDate.slice(0, 7)));
    const combined = [...primary];
    for (const s of secondary) {
      if (combined.length >= maxTarget) break;
      if (baseCurrency && s.currency !== baseCurrency) continue;
      const ym = s.reportDate.slice(0, 7);
      if (!usedMonths.has(ym)) {
        usedMonths.add(ym);
        combined.push(s);
      }
    }
    return combined
      .sort((a, b) => (a.reportDate < b.reportDate ? 1 : -1))
      .slice(0, maxTarget);
  };

  const resolvedCik = fmp.cik || sec.cik || null;
  const fallbackSecUrl = resolvedCik
    ? `https://www.sec.gov/edgar/browse/?CIK=${resolvedCik.padStart(10, "0")}`
    : null;

  const attachFallbackUrl = <T extends { sourceUrl?: string | null }>(rows: T[]): T[] =>
    fallbackSecUrl
      ? rows.map((r) => (r.sourceUrl ? r : { ...r, sourceUrl: fallbackSecUrl }))
      : rows;

  return {
    bundle: {
      providerName:
        range === "10y" ? "FMP + SEC EDGAR (10-K/10-Q XBRL)" : "FMP + SEC EDGAR Verified",
      companyName: fmp.companyName || sec.companyName,
      exchange: fmp.exchange ?? sec.exchange ?? null,
      sector: fmp.sector,
      industry: fmp.industry || sec.industry || null,
      currency: fmp.currency || sec.currency || "USD",
      marketCap: fmp.marketCap,
      spotPrice: fmp.spotPrice,
      sharesOutstanding: fmp.sharesOutstanding ?? sec.sharesOutstanding ?? null,
      fiscalYearEnd: sec.fiscalYearEnd ?? fmp.fiscalYearEnd ?? null,
      businessOverview: fmp.businessOverview ?? null,
      cik: resolvedCik,
      isin: fmp.isin ?? null,
      cusip: fmp.cusip ?? null,
      country: fmp.country ?? sec.country ?? null,
      ceo: fmp.ceo ?? null,
      ipoDate: fmp.ipoDate ?? null,
      isAdr: fmp.isAdr ?? sec.isAdr ?? null,
      accountingStandard: sec.accountingStandard ?? fmp.accountingStandard ?? "US-GAAP",
      secFilingForms: sec.secFilingForms,
      logoUrl: fmp.logoUrl ?? null,
      websiteDomain: fmp.websiteDomain ?? sec.websiteDomain ?? null,
      retrievedAt: fmp.retrievedAt || sec.retrievedAt || new Date().toISOString(),
      incomeStatements: attachFallbackUrl(mergeLists(fmp.incomeStatements, sec.incomeStatements)),
      balanceSheets: attachFallbackUrl(mergeLists(fmp.balanceSheets, sec.balanceSheets)),
      cashFlows: attachFallbackUrl(mergeLists(fmp.cashFlows, sec.cashFlows)),
    },
    discrepancies,
  };
}

async function fetchStatementBundleUncached(
  canonical: string,
  region: "INDIA" | "US",
  periodType: Exclude<StatementPeriodType, "ttm">,
  range: HistoryRange,
  exchangeHint: ExchangeCode
): Promise<{
  bundle: StatementBundleResult | null;
  discrepancies: ValidationIssue[];
}> {
  if (region === "INDIA") {
    // Check optional specialists cleanly (negative 401/403 cached); never feed unverified data
    const [indiaBundle] = await Promise.all([
      fetchIndiaStatementsBundle(canonical, periodType, range),
      probeIndianApiStatements(canonical),
      probeEodhdStatements(canonical),
    ]);
    return {
      bundle: indiaBundle,
      discrepancies: indiaBundle?.discrepancies ?? [],
    };
  }

  // US stocks: Fetch FMP standardized (up to 5 periods) & SEC EDGAR (up to 10Y + official audit verification) concurrently
  const [fmpBundle, secBundle] = await Promise.all([
    fetchFmpUsStatements(canonical, periodType, exchangeHint),
    fetchSecEdgarBundle(canonical, periodType, range === "10y" ? 10 : 5, exchangeHint),
  ]);

  return mergeUsFmpAndSec(fmpBundle, secBundle, range, canonical);
}

async function getCachedStatementBundle(
  canonical: string,
  region: "INDIA" | "US",
  periodType: Exclude<StatementPeriodType, "ttm">,
  range: HistoryRange,
  bypassCache = false,
  exchangeHint: ExchangeCode = "OTHER"
): Promise<{
  bundle: StatementBundleResult | null;
  discrepancies: ValidationIssue[];
}> {
  const cacheKey = `mtk:fi:stmt:v4:${canonical}:${exchangeHint}:${periodType}:${range}`;

  if (!bypassCache) {
    const mem = statementCache.get(cacheKey);
    if (mem && mem.expiresAt > Date.now()) {
      return mem.data;
    }

    const redis = getUpstashRedis();
    if (redis) {
      try {
        const hit = await redis.get<CachedStatementPayload>(cacheKey);
        if (hit && hit.bundle && Array.isArray(hit.bundle.incomeStatements)) {
          statementCache.set(cacheKey, {
            expiresAt: Date.now() + STATEMENT_MEM_TTL_MS,
            data: hit,
          });
          return hit;
        }
      } catch {
        // Proceed cleanly to live fetch when Redis is unavailable
      }
    }
  }

  const pending = inFlightBundle.get(cacheKey);
  if (pending && !bypassCache) {
    return pending;
  }

  const work = (async () => {
    const res = await fetchStatementBundleUncached(
      canonical,
      region,
      periodType,
      range,
      exchangeHint
    );
    if (res.bundle && res.bundle.incomeStatements.length > 0) {
      const payload: CachedStatementPayload = {
        bundle: res.bundle,
        discrepancies: res.discrepancies,
      };
      statementCache.set(cacheKey, {
        expiresAt: Date.now() + STATEMENT_MEM_TTL_MS,
        data: payload,
      });
      const redis = getUpstashRedis();
      if (redis) {
        try {
          await redis.set(cacheKey, payload, { ex: 1800 });
        } catch {
          // Non-fatal cache write error
        }
      }
    }
    return res;
  })();

  inFlightBundle.set(cacheKey, work);
  try {
    return await work;
  } finally {
    inFlightBundle.delete(cacheKey);
  }
}

/**
 * Primary Financial Intelligence orchestrator returning normalized statements,
 * accounting validations, ratios, historical trends, live spot prices, DCF inputs, and provider health.
 */
export async function getCompanyFinancialIntelligence(
  rawSymbol: string,
  options?: {
    periodMode?: StatementPeriodType;
    range?: HistoryRange;
    bypassCache?: boolean;
  }
): Promise<CompanyFinancialIntelligence> {
  const periodMode: StatementPeriodType = options?.periodMode ?? "annual";
  const range: HistoryRange = options?.range ?? "5y";
  const parsedId = parseCompanyIdentifier(rawSymbol);
  const {
    canonical,
    displayTicker,
    region,
    exchange,
    explicitExchange,
    bseCode,
    knownBseSlug,
  } = parsedId;

  const fetchPeriod: Exclude<StatementPeriodType, "ttm"> =
    periodMode === "ttm" ? "quarterly" : periodMode;

  let stmtOutcome: { bundle: StatementBundleResult | null; discrepancies: ValidationIssue[] };
  let spotMeta: Awaited<ReturnType<typeof fetchLiveSpotMeta>>;

  // For numeric BSE codes without a pre-mapped ticker slug, resolve statements first so Screener discovers the BSE alpha ticker for TradingView/Yahoo BSE quote lookup (never falling back to NSE)
  if (region === "INDIA" && exchange === "BSE" && !knownBseSlug) {
    stmtOutcome = await getCachedStatementBundle(
      canonical,
      region,
      fetchPeriod,
      range,
      options?.bypassCache,
      exchange
    );
    const discoveredSlug = stmtOutcome.bundle?.nseSymbol || null;
    spotMeta = await fetchLiveSpotMeta(
      canonical,
      displayTicker,
      region,
      exchange,
      discoveredSlug
    );
  } else {
    [stmtOutcome, spotMeta] = await Promise.all([
      getCachedStatementBundle(
        canonical,
        region,
        fetchPeriod,
        range,
        options?.bypassCache,
        exchange
      ),
      fetchLiveSpotMeta(
        canonical,
        displayTicker,
        region,
        exchange,
        knownBseSlug
      ),
    ]);
  }

  const rawBundle = stmtOutcome.bundle;
  const resolvedName =
    rawBundle?.companyName || spotMeta.name || displayTicker;
  const resolvedSector = rawBundle?.sector || spotMeta.sector || null;
  const resolvedIndustry = rawBundle?.industry || null;
  const industryClass = classifyIndustry(
    resolvedSector,
    resolvedIndustry,
    canonical
  );

  let incomeStatements: IncomeStatementRecord[] = rawBundle?.incomeStatements ?? [];
  let balanceSheets: BalanceSheetRecord[] = rawBundle?.balanceSheets ?? [];
  let cashFlows: CashFlowRecord[] = rawBundle?.cashFlows ?? [];

  let trailingTtmBundle: {
    income: IncomeStatementRecord[];
    balance: BalanceSheetRecord[];
    cashFlow: CashFlowRecord[];
  } | null = null;

  if ((periodMode === "ttm" || periodMode === "quarterly") && rawBundle) {
    trailingTtmBundle = buildTtmStatements({
      quarterlyIncome: rawBundle.incomeStatements,
      quarterlyBalance: rawBundle.balanceSheets,
      quarterlyCashFlow: rawBundle.cashFlows,
    });
  }

  if (periodMode === "ttm" && trailingTtmBundle) {
    incomeStatements = trailingTtmBundle.income;
    balanceSheets = trailingTtmBundle.balance;
    cashFlows = trailingTtmBundle.cashFlow;
  }

  const currency =
    rawBundle?.currency || (region === "INDIA" ? "INR" : "USD");
  const spotPrice = spotMeta.spotPrice ?? rawBundle?.spotPrice ?? null;
  const effectivePriceSource =
    spotMeta.spotPrice !== null
      ? spotMeta.source
      : rawBundle?.spotPrice !== null && rawBundle?.spotPrice !== undefined
        ? `${rawBundle.providerName} Profile Quote`
        : null;
  const effectiveQuoteRetrievedAt =
    spotMeta.spotPrice !== null
      ? spotMeta.retrievedAt
      : rawBundle?.spotPrice !== null && rawBundle?.spotPrice !== undefined
        ? rawBundle.retrievedAt ?? new Date().toISOString()
        : null;
  const marketCap =
    region === "INDIA"
      ? rawBundle?.marketCap ?? spotMeta.marketCap ?? null
      : spotMeta.marketCap ?? rawBundle?.marketCap ?? null;

  const quoteCurrency = region === "INDIA" ? "INR" : "USD";
  const crossDiscrepancies: ValidationIssue[] = [...stmtOutcome.discrepancies];
  if (rawBundle?.currency && rawBundle.currency !== quoteCurrency) {
    crossDiscrepancies.push({
      id: `quote-stmt-currency-mismatch-${canonical}`,
      severity: "warning",
      statement: "metadata",
      periodLabel: incomeStatements[0]?.label || "Latest",
      message: `Statements reported in ${rawBundle.currency} while exchange spot quote is in ${quoteCurrency}; market-cap valuation multiples are withheld unless converted.`,
    });
  }

  const validation = validateFinancialStatements({
    incomeStatements,
    balanceSheets,
    cashFlows,
    industryClass,
    crossProviderDiscrepancies: crossDiscrepancies,
  });

  const ratios = computeFinancialRatios({
    incomeStatements,
    balanceSheets,
    cashFlows,
    industryClass,
    spotPrice,
    marketCap,
    quoteCurrency,
    marketQuoteRetrievedAt: effectiveQuoteRetrievedAt,
    priceSource: effectivePriceSource,
    trailingTtm: trailingTtmBundle,
    allQuarterlyBalance:
      periodMode === "ttm" || periodMode === "quarterly"
        ? rawBundle?.balanceSheets
        : undefined,
    forwardPe: null,
  });

  const historicalTrends = buildHistoricalTrends({
    incomeStatements,
    balanceSheets,
    cashFlows,
  });

  // Always derive DCF baseline from latest audited annual financials (if periodMode !== annual, fetch/reuse annual)
  let dcfSourceBundle = rawBundle;
  if (periodMode !== "annual") {
    const annRes = await getCachedStatementBundle(
      canonical,
      region,
      "annual",
      "5y",
      false,
      exchange
    );
    dcfSourceBundle = annRes.bundle ?? rawBundle;
  }

  const dcfInputs = deriveLiveDcfInputs({
    incomeStatements: dcfSourceBundle?.incomeStatements ?? incomeStatements,
    balanceSheets: dcfSourceBundle?.balanceSheets ?? balanceSheets,
    cashFlows: dcfSourceBundle?.cashFlows ?? cashFlows,
    industryClass,
  });

  const resolvedExchange: ExchangeCode =
    exchange !== "OTHER"
      ? exchange
      : rawBundle?.exchange && rawBundle.exchange !== "OTHER"
        ? rawBundle.exchange
        : spotMeta.detectedExchange ?? "OTHER";

  const resolvedBseCode = rawBundle?.bseCode ?? bseCode ?? null;
  const resolvedCanonicalId = buildCanonicalId({
    exchange: resolvedExchange,
    symbol: canonical,
    displayTicker,
    bseCode: resolvedBseCode,
  });

  const hasIndianCollision =
    !explicitExchange &&
    region === "US" &&
    (NSE_STOCKS.some((s) => s.symbol === displayTicker) ||
      BSE_STOCKS.some((s) => s.symbol === displayTicker));
  const listingNoteParts: string[] = [];
  if (hasIndianCollision) {
    listingNoteParts.push(
      `Bare ticker ${displayTicker} also exists on Indian exchanges; use NSE:${displayTicker} or BSE:... for Indian filings.`
    );
  } else if (!explicitExchange && resolvedExchange !== "OTHER") {
    listingNoteParts.push(
      `Resolved bare ticker ${displayTicker} to ${resolvedCanonicalId}.`
    );
  }
  if (
    rawBundle?.secFilingForms?.some((f) => f === "20-F" || f === "6-K") &&
    incomeStatements.length === 0
  ) {
    listingNoteParts.push(
      `Foreign Private Issuer SEC filings (${rawBundle.secFilingForms.join(", ")}) detected; uniform US-GAAP USD XBRL statements unavailable.`
    );
  }
  const listingNote = listingNoteParts.length > 0 ? listingNoteParts.join(" ") : null;

  const providerHealth = getFiProviderHealthReport({
    FMP: Boolean(process.env.FMP_API_KEY?.trim()),
    EODHD: Boolean(process.env.EODHD_API_KEY?.trim()),
    INDIANAPI: Boolean(process.env.INDIANAPI_API_KEY?.trim()),
  });

  const availabilityNote =
    incomeStatements.length === 0
      ? periodMode === "ttm"
        ? `TTM requires 4 consecutive quarterly reports; insufficient quarterly data returned for ${resolvedCanonicalId}.`
        : listingNote || `No verified financial statements returned for ${resolvedCanonicalId} across active providers.`
      : undefined;

  const resolvedLogoUrl =
    rawBundle?.logoUrl ??
    (region === "US"
      ? `https://images.financialmodelingprep.com/symbol/${encodeURIComponent(
          displayTicker
        )}.png`
      : null);

  const fundamentalRetrievedAt =
    rawBundle?.retrievedAt ||
    incomeStatements[0]?.retrievedAt ||
    balanceSheets[0]?.retrievedAt ||
    new Date().toISOString();

  const { ledger: evidenceLedger, freshness } = buildEvidenceLedger({
    ticker: canonical,
    exchange: resolvedExchange,
    currency,
    spotPrice,
    priceSource: effectivePriceSource,
    marketQuoteRetrievedAt: effectiveQuoteRetrievedAt,
    fundamentalRetrievedAt,
    incomeStatements,
    balanceSheets,
    cashFlows,
    dcfInputs,
    validation,
  });

  const dataQuality = evaluateDataQuality({
    incomeStatements,
    balanceSheets,
    cashFlows,
    industryClass,
    statementProvider: rawBundle?.providerName || "Unavailable",
    freshness,
    validation,
    discrepancies: crossDiscrepancies,
    spotPrice,
  });

  const resolvedSharesOutstanding =
    rawBundle?.sharesOutstanding ??
    incomeStatements[0]?.dilutedSharesOutstanding ??
    incomeStatements[0]?.basicSharesOutstanding ??
    null;

  const resolvedFiscalYearEnd =
    rawBundle?.fiscalYearEnd ??
    (dcfSourceBundle?.incomeStatements?.[0]?.reportDate?.slice(5, 10) ||
      (periodMode === "annual"
        ? incomeStatements[0]?.reportDate?.slice(5, 10) || null
        : null));

  return {
    overview: {
      symbol: canonical,
      canonicalId: resolvedCanonicalId,
      displayTicker,
      name: resolvedName,
      exchange: resolvedExchange,
      region,
      sector: resolvedSector,
      industry: resolvedIndustry,
      industryClass,
      currency,
      marketCap,
      spotPrice,
      priceChangePct: spotMeta.changePct,
      priceSource: effectivePriceSource,
      latestReportDate:
        incomeStatements[0]?.reportDate || balanceSheets[0]?.reportDate || null,
      statementProvider: rawBundle?.providerName || "Unavailable",
      retrievedAt: fundamentalRetrievedAt,
      sharesOutstanding: resolvedSharesOutstanding,
      fiscalYearEnd: resolvedFiscalYearEnd,
      businessOverview: rawBundle?.businessOverview ?? null,
      cik: rawBundle?.cik ?? null,
      isin: rawBundle?.isin ?? null,
      bseCode: resolvedBseCode,
      nseSymbol: rawBundle?.nseSymbol ?? (resolvedExchange === "NSE" ? displayTicker : null),
      cusip: rawBundle?.cusip ?? null,
      country: rawBundle?.country ?? (region === "INDIA" ? "IN" : "US"),
      ceo: rawBundle?.ceo ?? null,
      ipoDate: rawBundle?.ipoDate ?? null,
      isAdr: rawBundle?.isAdr ?? null,
      accountingStandard: rawBundle?.accountingStandard ?? (region === "INDIA" ? "IND-AS" : "UNKNOWN"),
      secFilingForms: rawBundle?.secFilingForms,
      listingNote,
      logoUrl: resolvedLogoUrl,
      websiteDomain: rawBundle?.websiteDomain ?? null,
      freshness,
    },
    periodMode,
    range,
    incomeStatements,
    balanceSheets,
    cashFlows,
    ratios,
    historicalTrends,
    validation,
    discrepancies: crossDiscrepancies,
    dataQuality,
    dcfInputs,
    providerHealth,
    evidenceLedger,
    availabilityNote,
  };
}
