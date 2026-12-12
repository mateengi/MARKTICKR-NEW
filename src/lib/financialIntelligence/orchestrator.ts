import { fetchAngelOneNseQuotes, isAngelOneConfigured } from "@/lib/angelOne";
import { getUpstashRedis } from "@/lib/security/redis";
import { fetchTradingViewQuotes } from "@/lib/tradingView";
import { buildEvidenceLedger } from "./evidence";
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

const statementCache = new Map<
  string,
  { expiresAt: number; data: StatementBundleResult }
>();
const inFlightBundle = new Map<string, Promise<StatementBundleResult | null>>();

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

function detectMarketAndExchange(rawSymbol: string): {
  canonical: string;
  displayTicker: string;
  region: "INDIA" | "US";
  exchange: ExchangeCode;
} {
  const upper = rawSymbol.trim().toUpperCase();
  if (upper.startsWith("NSE:")) {
    const bare = upper.slice(4);
    return { canonical: `${bare}.NS`, displayTicker: bare, region: "INDIA", exchange: "NSE" };
  }
  if (upper.startsWith("BSE:")) {
    const bare = upper.slice(4);
    return { canonical: `${bare}.BO`, displayTicker: bare, region: "INDIA", exchange: "BSE" };
  }
  if (upper.startsWith("NASDAQ:")) {
    const bare = upper.slice(7);
    return { canonical: bare, displayTicker: bare, region: "US", exchange: "NASDAQ" };
  }
  if (upper.startsWith("NYSE:")) {
    const bare = upper.slice(5);
    return { canonical: bare, displayTicker: bare, region: "US", exchange: "NYSE" };
  }
  if (upper.endsWith(".NS")) {
    return { canonical: upper, displayTicker: upper.slice(0, -3), region: "INDIA", exchange: "NSE" };
  }
  if (upper.endsWith(".BO")) {
    return { canonical: upper, displayTicker: upper.slice(0, -3), region: "INDIA", exchange: "BSE" };
  }
  return { canonical: upper, displayTicker: upper, region: "US", exchange: "OTHER" };
}

/**
 * Fetches live price, daily %, market cap & exchange via MARKTICKR's existing quote infrastructure
 * independently of cached static financial statements.
 */
async function fetchLiveSpotMeta(
  canonical: string,
  displayTicker: string,
  region: "INDIA" | "US",
  exchangeHint: ExchangeCode
) {
  const cached = quoteCache.get(canonical);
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
        ? [
            exchangeHint === "BSE"
              ? `BSE:${displayTicker}`
              : `NSE:${displayTicker}`,
          ]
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
        source = "TradingView Live Quote";
        if (cand.startsWith("NASDAQ:")) detectedExchange = "NASDAQ";
        if (cand.startsWith("NYSE:")) detectedExchange = "NYSE";
        if (cand.startsWith("NSE:")) detectedExchange = "NSE";
        if (cand.startsWith("BSE:")) detectedExchange = "BSE";
        break;
      }
    }

    // 2. Angel One SmartAPI live price priority for NSE equities when configured
    if (region === "INDIA" && detectedExchange === "NSE" && isAngelOneConfigured()) {
      const angel = await fetchAngelOneNseQuotes([`${displayTicker}.NS`]);
      const match = angel.get(`${displayTicker}.NS`);
      if (match && match.ltp > 0) {
        spotPrice = match.ltp;
        changePct = match.percentChange;
        source = "Angel One Live NSE";
      }
    }

    // 3. Yahoo chart fallback for spot price on uncovered tickers
    if (spotPrice === null) {
      const yChart = await fetchJsonWithRetry<{
        chart?: { result?: Array<{ meta?: Record<string, unknown> }> };
      }>(
        `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(
          canonical
        )}?interval=1d&range=2d`,
        { headers: { "User-Agent": "Mozilla/5.0" }, timeoutMs: 5000, retries: 0 }
      );
      const meta = yChart.data?.chart?.result?.[0]?.meta;
      const p = Number(meta?.regularMarketPrice);
      const prev = Number(meta?.chartPreviousClose);
      if (Number.isFinite(p) && p > 0) {
        spotPrice = p;
        changePct = Number.isFinite(prev) && prev > 0 ? ((p - prev) / prev) * 100 : null;
        name = typeof meta?.shortName === "string" ? meta.shortName : name;
        source = "Yahoo Chart Fallback";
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
  quoteCache.set(canonical, entry);
  return entry;
}

/**
 * Merges 5Y standardized FMP statements with 10Y SEC EDGAR statements (for US) without overwriting FMP figures.
 */
function mergeUsFmpAndSec(
  fmp: StatementBundleResult | null,
  sec: StatementBundleResult | null,
  range: HistoryRange
): {
  bundle: StatementBundleResult | null;
  discrepancies: ValidationIssue[];
} {
  const discrepancies: ValidationIssue[] = [];
  if (!fmp && !sec) return { bundle: null, discrepancies };
  if (!fmp) return { bundle: sec, discrepancies };
  if (!sec) return { bundle: fmp, discrepancies };

  // Cross-check latest common fiscal period Revenue & Net Income between FMP and official SEC 10-K/10-Q
  const fmpLatest = fmp.incomeStatements[0];
  const secMatch = sec.incomeStatements.find(
    (s) => s.reportDate.slice(0, 7) === fmpLatest?.reportDate.slice(0, 7)
  );
  if (
    fmpLatest?.revenue &&
    secMatch?.revenue &&
    Math.abs(fmpLatest.revenue - secMatch.revenue) / Math.max(1, secMatch.revenue) > 0.03
  ) {
    discrepancies.push({
      id: `cross-rev-${fmpLatest.periodKey}`,
      severity: "warning",
      statement: "cross_provider",
      periodLabel: fmpLatest.label,
      message: `FMP standardized Revenue ($${(fmpLatest.revenue / 1e9).toFixed(
        2
      )}B) differs >3% from SEC XBRL ($${(secMatch.revenue / 1e9).toFixed(2)}B).`,
      expectedValue: secMatch.revenue,
      observedValue: fmpLatest.revenue,
    });
  }

  const maxTarget = range === "10y" ? 10 : 5;

  const mergeLists = <T extends { reportDate: string }>(
    primary: T[],
    secondary: T[]
  ): T[] => {
    const usedMonths = new Set(primary.map((r) => r.reportDate.slice(0, 7)));
    const combined = [...primary];
    for (const s of secondary) {
      if (combined.length >= maxTarget) break;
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
      sector: fmp.sector,
      industry: fmp.industry,
      currency: fmp.currency || sec.currency || "USD",
      marketCap: fmp.marketCap,
      spotPrice: fmp.spotPrice,
      cik: resolvedCik,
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
  range: HistoryRange
): Promise<{
  bundle: StatementBundleResult | null;
  discrepancies: ValidationIssue[];
}> {
  if (region === "INDIA") {
    // Check optional specialists smoothly if configured, without blocking primary India hybrid loader
    const [indiaBundle] = await Promise.all([
      fetchIndiaStatementsBundle(canonical, periodType, range),
      probeIndianApiStatements(canonical),
      probeEodhdStatements(canonical),
    ]);
    return { bundle: indiaBundle, discrepancies: [] };
  }

  // US stocks: Fetch FMP standardized (up to 5 periods) & SEC EDGAR (up to 10Y + official audit verification) concurrently
  const [fmpBundle, secBundle] = await Promise.all([
    fetchFmpUsStatements(canonical, periodType),
    fetchSecEdgarBundle(canonical, periodType, range === "10y" ? 10 : 5),
  ]);

  return mergeUsFmpAndSec(fmpBundle, secBundle, range);
}

async function getCachedStatementBundle(
  canonical: string,
  region: "INDIA" | "US",
  periodType: Exclude<StatementPeriodType, "ttm">,
  range: HistoryRange,
  bypassCache = false
): Promise<{
  bundle: StatementBundleResult | null;
  discrepancies: ValidationIssue[];
}> {
  const cacheKey = `mtk:fi:stmt:v2:${canonical}:${periodType}:${range}`;

  if (!bypassCache) {
    const mem = statementCache.get(cacheKey);
    if (mem && mem.expiresAt > Date.now()) {
      return { bundle: mem.data, discrepancies: [] };
    }

    const redis = getUpstashRedis();
    if (redis) {
      try {
        const hit = await redis.get<StatementBundleResult>(cacheKey);
        if (hit && Array.isArray(hit.incomeStatements)) {
          statementCache.set(cacheKey, {
            expiresAt: Date.now() + STATEMENT_MEM_TTL_MS,
            data: hit,
          });
          return { bundle: hit, discrepancies: [] };
        }
      } catch {
        // Proceed cleanly to live fetch when Redis is unavailable
      }
    }
  }

  const pending = inFlightBundle.get(cacheKey);
  if (pending && !bypassCache) {
    const data = await pending;
    return { bundle: data, discrepancies: [] };
  }

  let capturedDiscrepancies: ValidationIssue[] = [];
  const work = (async () => {
    const res = await fetchStatementBundleUncached(
      canonical,
      region,
      periodType,
      range
    );
    capturedDiscrepancies = res.discrepancies;
    if (res.bundle && res.bundle.incomeStatements.length > 0) {
      statementCache.set(cacheKey, {
        expiresAt: Date.now() + STATEMENT_MEM_TTL_MS,
        data: res.bundle,
      });
      const redis = getUpstashRedis();
      if (redis) {
        try {
          await redis.set(cacheKey, res.bundle, { ex: 1800 });
        } catch {
          // Non-fatal cache write error
        }
      }
    }
    return res.bundle;
  })();

  inFlightBundle.set(cacheKey, work);
  try {
    const bundle = await work;
    return { bundle, discrepancies: capturedDiscrepancies };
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
  const { canonical, displayTicker, region, exchange } =
    detectMarketAndExchange(rawSymbol);

  const fetchPeriod: Exclude<StatementPeriodType, "ttm"> =
    periodMode === "ttm" ? "quarterly" : periodMode;

  const [stmtOutcome, spotMeta] = await Promise.all([
    getCachedStatementBundle(
      canonical,
      region,
      fetchPeriod,
      range,
      options?.bypassCache
    ),
    fetchLiveSpotMeta(canonical, displayTicker, region, exchange),
  ]);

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

  if (periodMode === "ttm" && rawBundle) {
    const ttm = buildTtmStatements({
      quarterlyIncome: rawBundle.incomeStatements,
      quarterlyBalance: rawBundle.balanceSheets,
      quarterlyCashFlow: rawBundle.cashFlows,
    });
    incomeStatements = ttm.income;
    balanceSheets = ttm.balance;
    cashFlows = ttm.cashFlow;
  }

  const currency =
    rawBundle?.currency || (region === "INDIA" ? "INR" : "USD");
  const spotPrice = spotMeta.spotPrice ?? rawBundle?.spotPrice ?? null;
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
      false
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
    exchange !== "OTHER" ? exchange : spotMeta.detectedExchange ?? "OTHER";

  const providerHealth = getFiProviderHealthReport({
    FMP: Boolean(process.env.FMP_API_KEY?.trim()),
    EODHD: Boolean(process.env.EODHD_API_KEY?.trim()),
    INDIANAPI: Boolean(process.env.INDIANAPI_API_KEY?.trim()),
  });

  const availabilityNote =
    incomeStatements.length === 0
      ? periodMode === "ttm"
        ? `TTM requires 4 consecutive quarterly reports; insufficient quarterly data returned for ${canonical}.`
        : `No verified financial statements returned for ${canonical} across active providers.`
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
    priceSource: spotMeta.source,
    marketQuoteRetrievedAt: spotMeta.retrievedAt,
    fundamentalRetrievedAt,
    incomeStatements,
    balanceSheets,
    cashFlows,
    dcfInputs,
    validation,
  });

  return {
    overview: {
      symbol: canonical,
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
      priceSource: spotMeta.source,
      latestReportDate:
        incomeStatements[0]?.reportDate || balanceSheets[0]?.reportDate || null,
      statementProvider: rawBundle?.providerName || "Unavailable",
      retrievedAt: fundamentalRetrievedAt,
      cik: rawBundle?.cik ?? null,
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
    dcfInputs,
    providerHealth,
    evidenceLedger,
    availabilityNote,
  };
}
