export type MonteCarloBucket = {
  label: string;
  minPrice: number;
  maxPrice: number;
  count: number;
  pct: number;
  isAboveSpot: boolean;
};

export type RiskFeatureContribution = {
  factor: string;
  valueLabel: string;
  impactPoints: number;
  status: "positive" | "neutral" | "negative";
};

export type SignalVerdictItem = {
  label: string;
  reading: string;
  stance: "Bullish" | "Neutral" | "Bearish";
};

export type MarketVerdict = {
  stance: "BULLISH" | "BEARISH" | "NEUTRAL";
  sentimentScore: number; // 0 (Strong Bearish) - 100 (Strong Bullish)
  sentimentBand: "Strong Bear" | "Bearish" | "Neutral" | "Bullish" | "Strong Bull";
  convictionPct: number;
  headline: string;
  signals: SignalVerdictItem[];
};

export type DailyPrediction = {
  dayChangePct: number;
  prevClose: number;
  expectedMovePct: number;
  projectedLow: number;
  projectedHigh: number;
  support20D: number;
  resistance20D: number;
  sma20: number;
  sma50: number;
  rsi14: number;
  dailyBias: "Bullish Intraday" | "Consolidation / Range" | "Bearish Pressure";
  summary: string;
};

export type GiantFirmCall = {
  firm: string;
  ratingBucket: "BUY" | "HOLD" | "SELL";
  rawGrade: string;
  action: string;
  dateLabel: string;
};

export type WallStreetConsensus = {
  hasLiveCoverage: boolean;
  consensusLabel: string;
  totalAnalysts: number;
  strongBuy: number;
  buy: number;
  hold: number;
  sell: number;
  strongSell: number;
  targetLow: number | null;
  targetMean: number | null;
  targetHigh: number | null;
  firmCalls: GiantFirmCall[];
  note: string;
};

export type DcfYearRow = {
  year: number;
  revenue: number;
  ebitda: number;
  ebit: number;
  nopat: number;
  capex: number;
  deltaNwc: number;
  ufcf: number;
  pvFcf: number;
};

export type DcfDrivers = {
  baseRevenueBn: number;
  revenueGrowthPct: number;
  ebitMarginPct: number;
  daPctOfRev: number;
  capexPctOfRev: number;
  nwcPctOfRev: number;
  taxRatePct: number;
  waccPct: number;
  terminalGrowthPct: number;
  netDebtBn: number;
  sharesBn: number;
  isEquity: boolean;
  sourceNote: string;
};

export type QuantAnalysis = {
  symbol: string;
  displayName: string;
  spotPrice: number;
  currency: string;
  oneYearReturnPct: number;
  annualizedVolPct: number;
  skewness: number;
  excessKurtosis: number;
  var95Pct: number;
  var99Pct: number;
  cvar95Pct: number;
  maxDrawdownPct: number;
  sharpeProxy: number;
  monteCarlo: {
    paths: number;
    degreesOfFreedom: number;
    p5: number;
    p25: number;
    p50: number;
    p75: number;
    p95: number;
    probPositivePct: number;
    probDrawdown20Pct: number;
    buckets: MonteCarloBucket[];
  };
  riskModel: {
    score: number; // 300 - 850
    band: "Poor" | "Fair" | "Good" | "Very Good" | "Excellent";
    pd1YrPct: number;
    modelLabel: string;
    features: RiskFeatureContribution[];
  };
  dcfDrivers: DcfDrivers;
  verdict: MarketVerdict;
  dailyPrediction: DailyPrediction;
  giantsConsensus: WallStreetConsensus;
  generatedAt: number;
};

const TIER1_WALL_STREET_GIANTS = [
  "Goldman Sachs",
  "Morgan Stanley",
  "JPMorgan",
  "JP Morgan",
  "Citigroup",
  "Citi",
  "Bank of America",
  "BofA Securities",
  "UBS",
  "Barclays",
  "Wells Fargo",
  "Deutsche Bank",
  "Jefferies",
  "Bernstein",
  "RBC Capital",
  "HSBC",
  "Mizuho",
  "Needham",
  "Wedbush",
  "Piper Sandler",
  "Raymond James",
  "Argus Research",
];

let cachedYahooAuth: { cookie: string; crumb: string; expiresAt: number } | null =
  null;

const QUANT_CACHE_TTL_MS = 60 * 1000;
const QUANT_CACHE_MAX_ENTRIES = 80;
const quantCache = new Map<
  string,
  { value: QuantAnalysis; expiresAt: number }
>();
const quantInFlight = new Map<string, Promise<QuantAnalysis | null>>();

export async function getYahooAuth(forceRefresh = false) {
  if (!forceRefresh && cachedYahooAuth && Date.now() < cachedYahooAuth.expiresAt) {
    return cachedYahooAuth;
  }

  try {
    const cookieRes = await fetch("https://fc.yahoo.com", {
      redirect: "manual",
      headers: { "User-Agent": "Mozilla/5.0" },
      signal: AbortSignal.timeout(3500),
    });
    const rawCookie = cookieRes.headers.get("set-cookie") ?? "";
    const cookie = rawCookie.split(";")[0] ?? "";

    const crumbRes = await fetch(
      "https://query2.finance.yahoo.com/v1/test/getcrumb",
      {
        headers: {
          "User-Agent": "Mozilla/5.0",
          ...(cookie ? { Cookie: cookie } : {}),
        },
        signal: AbortSignal.timeout(3500),
      }
    );

    if (!crumbRes.ok) return null;
    const crumb = (await crumbRes.text()).trim();
    if (!crumb || crumb.length > 64) return null;

    cachedYahooAuth = {
      cookie,
      crumb,
      expiresAt: Date.now() + 15 * 60 * 1000,
    };
    return cachedYahooAuth;
  } catch {
    return null;
  }
}

function normalizeGrade(rawGrade: string): "BUY" | "HOLD" | "SELL" {
  const g = rawGrade.toLowerCase();
  if (
    g.includes("buy") ||
    g.includes("outperform") ||
    g.includes("overweight") ||
    g.includes("positive") ||
    g.includes("accumulate") ||
    g.includes("top pick")
  ) {
    return "BUY";
  }
  if (
    g.includes("sell") ||
    g.includes("underperform") ||
    g.includes("underweight") ||
    g.includes("reduce") ||
    g.includes("negative")
  ) {
    return "SELL";
  }
  return "HOLD";
}

function formatGradeAction(action: string): string {
  const a = action.toLowerCase();
  if (a === "up") return "Upgraded";
  if (a === "down") return "Downgraded";
  if (a === "init") return "Initiated";
  if (a === "reit") return "Reiterated";
  if (a === "main") return "Maintained";
  return action || "Rated";
}

function formatConsensusKey(key: string): string {
  const k = key.toLowerCase();
  if (k === "strong_buy") return "STRONG BUY";
  if (k === "buy") return "BUY";
  if (k === "hold") return "HOLD";
  if (k === "underperform" || k === "sell") return "SELL";
  if (k === "strong_sell") return "STRONG SELL";
  return k ? k.toUpperCase() : "CONSENSUS";
}

async function fetchLiveWallStreetConsensus(
  yahooSymbol: string
): Promise<WallStreetConsensus | null> {
  try {
    let auth = await getYahooAuth(false);
    if (!auth) return null;

    const fetchSummary = async (cookie: string, crumb: string) => {
      const url = `https://query2.finance.yahoo.com/v10/finance/quoteSummary/${encodeURIComponent(
        yahooSymbol
      )}?modules=recommendationTrend,upgradeDowngradeHistory,financialData&crumb=${encodeURIComponent(
        crumb
      )}`;
      return fetch(url, {
        headers: {
          "User-Agent": "Mozilla/5.0",
          ...(cookie ? { Cookie: cookie } : {}),
        },
        cache: "no-store",
        signal: AbortSignal.timeout(4500),
      });
    };

    let res = await fetchSummary(auth.cookie, auth.crumb);
    if (res.status === 401) {
      auth = await getYahooAuth(true);
      if (!auth) return null;
      res = await fetchSummary(auth.cookie, auth.crumb);
    }

    if (!res.ok) return null;
    const data = await res.json();
    const result = data?.quoteSummary?.result?.[0];
    if (!result) return null;

    const trend = result?.recommendationTrend?.trend?.[0] ?? {};
    const strongBuy = Number(trend.strongBuy) || 0;
    const buy = Number(trend.buy) || 0;
    const hold = Number(trend.hold) || 0;
    const sell = Number(trend.sell) || 0;
    const strongSell = Number(trend.strongSell) || 0;
    const totalTrend = strongBuy + buy + hold + sell + strongSell;

    const fin = result?.financialData ?? {};
    const targetLow =
      typeof fin?.targetLowPrice?.raw === "number" ? fin.targetLowPrice.raw : null;
    const targetMean =
      typeof fin?.targetMeanPrice?.raw === "number" ? fin.targetMeanPrice.raw : null;
    const targetHigh =
      typeof fin?.targetHighPrice?.raw === "number" ? fin.targetHighPrice.raw : null;
    const numOpinions = Number(fin?.numberOfAnalystOpinions?.raw) || totalTrend;
    const recKey =
      typeof fin?.recommendationKey === "string" ? fin.recommendationKey : "";

    const rawHistory: Array<{
      firm?: string;
      toGrade?: string;
      action?: string;
      epochGradeDate?: number;
    }> = Array.isArray(result?.upgradeDowngradeHistory?.history)
      ? result.upgradeDowngradeHistory.history
      : [];

    if (totalTrend === 0 && rawHistory.length === 0) {
      return null;
    }

    const seenFirms = new Set<string>();
    const giantCalls: GiantFirmCall[] = [];
    const otherCalls: GiantFirmCall[] = [];

    for (const item of rawHistory) {
      const firmName = typeof item.firm === "string" ? item.firm.trim() : "";
      const rawGrade =
        typeof item.toGrade === "string" && item.toGrade.trim()
          ? item.toGrade.trim()
          : "";
      if (!firmName || !rawGrade) continue;

      const normalizedFirmKey = firmName.toLowerCase();
      if (seenFirms.has(normalizedFirmKey)) continue;
      seenFirms.add(normalizedFirmKey);

      const epochMs =
        typeof item.epochGradeDate === "number" && item.epochGradeDate > 0
          ? item.epochGradeDate * 1000
          : 0;
      const dateLabel = epochMs
        ? new Date(epochMs).toLocaleDateString("en-US", {
            month: "short",
            day: "numeric",
            year: "numeric",
          })
        : "Recent";

      const entry: GiantFirmCall = {
        firm: firmName,
        ratingBucket: normalizeGrade(rawGrade),
        rawGrade,
        action: formatGradeAction(item.action ?? ""),
        dateLabel,
      };

      const isTier1 = TIER1_WALL_STREET_GIANTS.some((g) =>
        normalizedFirmKey.includes(g.toLowerCase())
      );
      if (isTier1) {
        giantCalls.push(entry);
      } else {
        otherCalls.push(entry);
      }

      if (giantCalls.length >= 8 && otherCalls.length >= 4) break;
    }

    const firmCalls = [...giantCalls, ...otherCalls].slice(0, 8);
    const consensusLabel = recKey
      ? formatConsensusKey(recKey)
      : strongBuy + buy >= hold + sell + strongSell
        ? "BUY"
        : sell + strongSell > buy + strongBuy
          ? "SELL"
          : "HOLD";

    return {
      hasLiveCoverage: true,
      consensusLabel,
      totalAnalysts: numOpinions || totalTrend,
      strongBuy,
      buy,
      hold,
      sell,
      strongSell,
      targetLow,
      targetMean,
      targetHigh,
      firmCalls,
      note: "Live Wall Street sell-side analyst recommendations & recent major bank rating actions via Yahoo Finance.",
    };
  } catch {
    return null;
  }
}

const KNOWN_SYMBOL_ALIASES: Array<[RegExp, string]> = [
  [/\b(APPLE|AAPL)\b/i, "AAPL"],
  [/\b(MICROSOFT|MSFT)\b/i, "MSFT"],
  [/\b(NVIDIA|NVDA)\b/i, "NVDA"],
  [/\b(AMAZON|AMZN)\b/i, "AMZN"],
  [/\b(TESLA|TSLA)\b/i, "TSLA"],
  [/\b(META|FACEBOOK)\b/i, "META"],
  [/\b(GOOGLE|ALPHABET|GOOGL|GOOG)\b/i, "GOOGL"],
  [/\b(AMD)\b/i, "AMD"],
  [/\b(NETFLIX|NFLX)\b/i, "NFLX"],
  [/\b(BROADCOM|AVGO)\b/i, "AVGO"],
  [/\b(PALANTIR|PLTR)\b/i, "PLTR"],
  [/\b(BERKSHIRE|BRK\.?B)\b/i, "BRK-B"],
  [/\b(JPMORGAN|JPM)\b/i, "JPM"],
  [/\b(WALMART|WMT)\b/i, "WMT"],
  [/\b(COINBASE|COIN)\b/i, "COIN"],
  [/\b(BITCOIN|BTC)\b/i, "BTC-USD"],
  [/\b(ETHEREUM|ETH)\b/i, "ETH-USD"],
  [/\b(SOLANA|SOL)\b/i, "SOL-USD"],
  [/\b(GOLD|XAU)\b/i, "GC=F"],
  [/\b(SILVER|XAG)\b/i, "SI=F"],
  [/\b(PLATINUM|XPT)\b/i, "PL=F"],
  [/\b(COPPER)\b/i, "HG=F"],
  [/\b(CRUDE|OIL|WTI|BRENT)\b/i, "CL=F"],
  [/\b(NATURAL GAS|NATGAS)\b/i, "NG=F"],
  [/\b(RELIANCE|RELIANCE\.NS)\b/i, "RELIANCE.NS"],
  [/\b(TCS|TATA CONSULTANCY|TCS\.NS)\b/i, "TCS.NS"],
  [/\b(HDFCBANK|HDFC BANK|HDFCBANK\.NS)\b/i, "HDFCBANK.NS"],
  [/\b(ICICIBANK|ICICI BANK|ICICIBANK\.NS)\b/i, "ICICIBANK.NS"],
  [/\b(INFY|INFOSYS|INFY\.NS)\b/i, "INFY.NS"],
  [/\b(BHARTIARTL|AIRTEL|BHARTI AIRTEL|BHARTIARTL\.NS)\b/i, "BHARTIARTL.NS"],
  [/\b(SBIN|SBI|STATE BANK OF INDIA|SBIN\.NS)\b/i, "SBIN.NS"],
  [/\b(ITC|ITC\.NS)\b/i, "ITC.NS"],
  [/\b(LARSEN|L&T|LT\.NS)\b/i, "LT.NS"],
  [/\b(HINDUNILVR|HUL|HINDUSTAN UNILEVER|HINDUNILVR\.NS)\b/i, "HINDUNILVR.NS"],
  [/\b(BAJFINANCE|BAJAJ FINANCE|BAJFINANCE\.NS)\b/i, "BAJFINANCE.NS"],
  [/\b(SUNPHARMA|SUN PHARMA|SUNPHARMA\.NS)\b/i, "SUNPHARMA.NS"],
  [/\b(MARUTI|MARUTI SUZUKI|MARUTI\.NS)\b/i, "MARUTI.NS"],
  [/\b(AXISBANK|AXIS BANK|AXISBANK\.NS)\b/i, "AXISBANK.NS"],
  [/\b(WIPRO|WIPRO\.NS)\b/i, "WIPRO.NS"],
  [/\b(TATASTEEL|TATA STEEL|TATASTEEL\.NS)\b/i, "TATASTEEL.NS"],
  [/\b(ONGC|ONGC\.NS)\b/i, "ONGC.NS"],
  [/\b(NTPC|NTPC\.NS)\b/i, "NTPC.NS"],
  [/\b(M&M|MAHINDRA)\b/i, "M&M.NS"],
  [/\b(HCLTECH|HCL TECH|HCLTECH\.NS)\b/i, "HCLTECH.NS"],
  [/\b(BANKNIFTY|NIFTY BANK)\b/i, "^NSEBANK"],
  [/\b(NIFTY IT|CNXIT)\b/i, "^CNXIT"],
  [/\b(NIFTY|NIFTY 50|NIFTY50)\b/i, "^NSEI"],
];

// Representative baseline Three-Statement / DCF drivers ($B, shares in B)
// Users can adjust all drivers interactively in the DCF Workbench.
const BASELINE_FUNDAMENTALS: Record<
  string,
  Omit<DcfDrivers, "isEquity" | "sourceNote">
> = {
  AAPL: {
    baseRevenueBn: 410,
    revenueGrowthPct: 7.5,
    ebitMarginPct: 31.5,
    daPctOfRev: 3.0,
    capexPctOfRev: 2.8,
    nwcPctOfRev: 1.0,
    taxRatePct: 16.0,
    waccPct: 8.8,
    terminalGrowthPct: 3.0,
    netDebtBn: 52,
    sharesBn: 15.1,
  },
  MSFT: {
    baseRevenueBn: 270,
    revenueGrowthPct: 13.5,
    ebitMarginPct: 44.5,
    daPctOfRev: 8.5,
    capexPctOfRev: 18.0,
    nwcPctOfRev: 1.5,
    taxRatePct: 18.0,
    waccPct: 8.6,
    terminalGrowthPct: 3.2,
    netDebtBn: -20,
    sharesBn: 7.43,
  },
  NVDA: {
    baseRevenueBn: 145,
    revenueGrowthPct: 26.0,
    ebitMarginPct: 60.0,
    daPctOfRev: 2.2,
    capexPctOfRev: 3.5,
    nwcPctOfRev: 4.0,
    taxRatePct: 15.0,
    waccPct: 10.2,
    terminalGrowthPct: 3.5,
    netDebtBn: -30,
    sharesBn: 24.5,
  },
  AMZN: {
    baseRevenueBn: 645,
    revenueGrowthPct: 11.0,
    ebitMarginPct: 11.2,
    daPctOfRev: 7.8,
    capexPctOfRev: 11.5,
    nwcPctOfRev: 1.0,
    taxRatePct: 19.0,
    waccPct: 9.2,
    terminalGrowthPct: 3.0,
    netDebtBn: 45,
    sharesBn: 10.6,
  },
  TSLA: {
    baseRevenueBn: 102,
    revenueGrowthPct: 14.0,
    ebitMarginPct: 9.5,
    daPctOfRev: 5.5,
    capexPctOfRev: 9.5,
    nwcPctOfRev: 1.5,
    taxRatePct: 18.0,
    waccPct: 11.2,
    terminalGrowthPct: 3.2,
    netDebtBn: -22,
    sharesBn: 3.21,
  },
  META: {
    baseRevenueBn: 170,
    revenueGrowthPct: 15.0,
    ebitMarginPct: 41.0,
    daPctOfRev: 8.5,
    capexPctOfRev: 22.0,
    nwcPctOfRev: 1.5,
    taxRatePct: 17.5,
    waccPct: 9.4,
    terminalGrowthPct: 3.0,
    netDebtBn: -28,
    sharesBn: 2.53,
  },
  GOOGL: {
    baseRevenueBn: 360,
    revenueGrowthPct: 11.5,
    ebitMarginPct: 32.0,
    daPctOfRev: 5.0,
    capexPctOfRev: 14.0,
    nwcPctOfRev: 1.2,
    taxRatePct: 17.0,
    waccPct: 8.9,
    terminalGrowthPct: 3.0,
    netDebtBn: -70,
    sharesBn: 12.3,
  },
  AMD: {
    baseRevenueBn: 28,
    revenueGrowthPct: 18.0,
    ebitMarginPct: 22.0,
    daPctOfRev: 4.5,
    capexPctOfRev: 3.0,
    nwcPctOfRev: 3.5,
    taxRatePct: 15.0,
    waccPct: 10.5,
    terminalGrowthPct: 3.0,
    netDebtBn: -2,
    sharesBn: 1.62,
  },
  NFLX: {
    baseRevenueBn: 41,
    revenueGrowthPct: 12.0,
    ebitMarginPct: 27.0,
    daPctOfRev: 2.5,
    capexPctOfRev: 1.8,
    nwcPctOfRev: 2.0,
    taxRatePct: 16.0,
    waccPct: 9.5,
    terminalGrowthPct: 2.8,
    netDebtBn: 7,
    sharesBn: 0.43,
  },
  JPM: {
    baseRevenueBn: 175,
    revenueGrowthPct: 5.5,
    ebitMarginPct: 38.0,
    daPctOfRev: 2.0,
    capexPctOfRev: 2.2,
    nwcPctOfRev: 1.0,
    taxRatePct: 21.0,
    waccPct: 9.2,
    terminalGrowthPct: 2.5,
    netDebtBn: 0,
    sharesBn: 2.82,
  },
  // Indian NSE Blue Chips (native INR Billions, shares in Billions)
  "RELIANCE.NS": {
    baseRevenueBn: 9600,
    revenueGrowthPct: 10.5,
    ebitMarginPct: 11.8,
    daPctOfRev: 5.2,
    capexPctOfRev: 10.5,
    nwcPctOfRev: 1.0,
    taxRatePct: 24.0,
    waccPct: 11.2,
    terminalGrowthPct: 4.5,
    netDebtBn: 1250,
    sharesBn: 13.53,
  },
  "TCS.NS": {
    baseRevenueBn: 2550,
    revenueGrowthPct: 8.5,
    ebitMarginPct: 24.8,
    daPctOfRev: 2.1,
    capexPctOfRev: 1.6,
    nwcPctOfRev: 1.5,
    taxRatePct: 25.0,
    waccPct: 10.8,
    terminalGrowthPct: 4.5,
    netDebtBn: -380,
    sharesBn: 3.62,
  },
  "HDFCBANK.NS": {
    baseRevenueBn: 2800,
    revenueGrowthPct: 11.5,
    ebitMarginPct: 34.0,
    daPctOfRev: 1.5,
    capexPctOfRev: 1.8,
    nwcPctOfRev: 1.0,
    taxRatePct: 25.0,
    waccPct: 11.0,
    terminalGrowthPct: 4.5,
    netDebtBn: 0,
    sharesBn: 7.62,
  },
  "INFY.NS": {
    baseRevenueBn: 1620,
    revenueGrowthPct: 8.0,
    ebitMarginPct: 21.2,
    daPctOfRev: 2.8,
    capexPctOfRev: 1.9,
    nwcPctOfRev: 1.5,
    taxRatePct: 26.0,
    waccPct: 10.9,
    terminalGrowthPct: 4.5,
    netDebtBn: -260,
    sharesBn: 4.15,
  },
};

export function detectTickerFromQuery(
  question: string,
  explicitTicker?: string
): string | null {
  if (explicitTicker && explicitTicker !== "AUTO") {
    return explicitTicker.trim().toUpperCase();
  }

  const nsePrefixed = /\bNSE:([A-Z0-9&-]{1,15})\b/i.exec(question);
  if (nsePrefixed) {
    const raw = nsePrefixed[1].toUpperCase();
    if (raw === "NIFTY" || raw === "NIFTY50") return "^NSEI";
    if (raw === "BANKNIFTY") return "^NSEBANK";
    if (raw === "CNXIT") return "^CNXIT";
    if (raw === "CNXAUTO") return "^CNXAUTO";
    if (raw === "CNXPHARMA") return "^CNXPHARMA";
    return `${raw}.NS`;
  }

  const nseDot = /\b([A-Z0-9&-]{2,15}\.NS)\b/i.exec(question);
  if (nseDot) return nseDot[1].toUpperCase();

  for (const [pattern, symbol] of KNOWN_SYMBOL_ALIASES) {
    if (pattern.test(question)) {
      return symbol;
    }
  }

  const dollarTicker = /\$([A-Z]{1,5})\b/.exec(question);
  if (dollarTicker) return dollarTicker[1];

  return null;
}

// Deterministic PRNG (Mulberry32) so simulations are reproducible per price/symbol
function createPrng(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function sampleStandardNormal(rand: () => number): number {
  const u1 = Math.max(1e-12, rand());
  const u2 = rand();
  return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
}

// Generate Student-t(df) variate normalized to unit variance for fat-tailed shocks
function sampleUnitStudentT(rand: () => number, df: number): number {
  const z = sampleStandardNormal(rand);
  // Sum of squared normals approximates chi-square(df) for df=5 -> 5 normals
  const k = Math.max(3, Math.round(df));
  let chiSq = 0;
  for (let i = 0; i < k; i++) {
    const g = sampleStandardNormal(rand);
    chiSq += g * g;
  }
  const tRaw = z / Math.sqrt(chiSq / k);
  // Variance of Student-t(k) is k / (k - 2), normalize to 1.0
  const scale = Math.sqrt((k - 2) / k);
  return tRaw * scale;
}

function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

function scoreToBand(
  score: number
): "Poor" | "Fair" | "Good" | "Very Good" | "Excellent" {
  if (score < 580) return "Poor";
  if (score < 700) return "Fair";
  if (score < 750) return "Good";
  if (score < 800) return "Very Good";
  return "Excellent";
}

export function computeDcfModel(drivers: DcfDrivers) {
  const wacc = Math.max(0.03, drivers.waccPct / 100);
  const g = Math.min(wacc - 0.01, drivers.terminalGrowthPct / 100);
  const growth = drivers.revenueGrowthPct / 100;
  const ebitMargin = drivers.ebitMarginPct / 100;
  const daPct = drivers.daPctOfRev / 100;
  const capexPct = drivers.capexPctOfRev / 100;
  const nwcPct = drivers.nwcPctOfRev / 100;
  const taxRate = drivers.taxRatePct / 100;

  const rows: DcfYearRow[] = [];
  let prevRev = drivers.baseRevenueBn;
  let sumPvFcf = 0;

  for (let year = 1; year <= 5; year++) {
    // Fade hyper-growth gradually toward terminal rate by Year 5
    const stepGrowth = growth + ((g - growth) * (year - 1)) / 6;
    const revenue = prevRev * (1 + stepGrowth);
    const ebit = revenue * ebitMargin;
    const da = revenue * daPct;
    const ebitda = ebit + da;
    const nopat = ebit * (1 - taxRate);
    const capex = revenue * capexPct;
    const deltaNwc = (revenue - prevRev) * nwcPct;
    const ufcf = nopat + da - capex - deltaNwc;
    const pvFcf = ufcf / Math.pow(1 + wacc, year);

    sumPvFcf += pvFcf;
    rows.push({
      year,
      revenue,
      ebitda,
      ebit,
      nopat,
      capex,
      deltaNwc,
      ufcf,
      pvFcf,
    });
    prevRev = revenue;
  }

  const terminalFcf = rows[rows.length - 1].ufcf * (1 + g);
  const terminalValue = terminalFcf / Math.max(0.01, wacc - g);
  const pvTerminalValue = terminalValue / Math.pow(1 + wacc, 5);
  const enterpriseValueBn = sumPvFcf + pvTerminalValue;
  const equityValueBn = enterpriseValueBn - drivers.netDebtBn;
  const impliedSharePrice =
    drivers.sharesBn > 0 ? (equityValueBn / drivers.sharesBn) : 0;

  // 3x3 WACC x Terminal Growth sensitivity matrix
  const waccSteps = [
    drivers.waccPct - 1,
    drivers.waccPct,
    drivers.waccPct + 1,
  ];
  const gSteps = [
    drivers.terminalGrowthPct - 0.5,
    drivers.terminalGrowthPct,
    drivers.terminalGrowthPct + 0.5,
  ];

  const sensitivity = waccSteps.map((w) =>
    gSteps.map((tg) => {
      const wDec = Math.max(0.03, w / 100);
      const gDec = Math.min(wDec - 0.01, tg / 100);
      let pvSum = 0;
      for (const r of rows) {
        pvSum += r.ufcf / Math.pow(1 + wDec, r.year);
      }
      const tv =
        (rows[rows.length - 1].ufcf * (1 + gDec)) / Math.max(0.01, wDec - gDec);
      const ev = pvSum + tv / Math.pow(1 + wDec, 5);
      const eq = ev - drivers.netDebtBn;
      return drivers.sharesBn > 0 ? eq / drivers.sharesBn : 0;
    })
  );

  return {
    rows,
    sumPvFcfBn: sumPvFcf,
    pvTerminalValueBn: pvTerminalValue,
    enterpriseValueBn,
    equityValueBn,
    impliedSharePrice,
    waccSteps,
    gSteps,
    sensitivity,
  };
}

export async function buildQuantAnalysis(
  yahooSymbol: string
): Promise<QuantAnalysis | null> {
  const cacheKey = yahooSymbol.trim().toUpperCase();
  const cached = quantCache.get(cacheKey);
  if (cached && Date.now() < cached.expiresAt) {
    return cached.value;
  }

  const pending = quantInFlight.get(cacheKey);
  if (pending) {
    return pending;
  }

  const job = computeQuantAnalysisUncached(cacheKey).finally(() => {
    quantInFlight.delete(cacheKey);
  });
  quantInFlight.set(cacheKey, job);
  return job;
}

async function computeQuantAnalysisUncached(
  yahooSymbol: string
): Promise<QuantAnalysis | null> {
  try {
    const isCrypto = yahooSymbol.endsWith("-USD");
    const isCommodity = yahooSymbol.endsWith("=F");
    const isForex = yahooSymbol.endsWith("=X");
    const isEquity = !isCrypto && !isCommodity && !isForex;

    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(
      yahooSymbol
    )}?interval=1d&range=1y`;

    const [response, liveConsensus] = await Promise.all([
      fetch(url, {
        headers: {
          "User-Agent": "Mozilla/5.0 (compatible; MARKTICKR/1.0)",
        },
        cache: "no-store",
        signal: AbortSignal.timeout(5500),
      }),
      isEquity ? fetchLiveWallStreetConsensus(yahooSymbol) : Promise.resolve(null),
    ]);

    if (!response.ok) return null;

    const data = await response.json();
    const result = data?.chart?.result?.[0];
    const meta = result?.meta;
    const rawAdjCloses: unknown[] = Array.isArray(
      result?.indicators?.adjclose?.[0]?.adjclose
    )
      ? result.indicators.adjclose[0].adjclose
      : [];
    const rawQuotes: unknown[] = Array.isArray(
      result?.indicators?.quote?.[0]?.close
    )
      ? result.indicators.quote[0].close
      : [];
    const rawCloses = rawAdjCloses.length >= 30 ? rawAdjCloses : rawQuotes;

    const closes = rawCloses
      .map((v) => Number(v))
      .filter((v) => Number.isFinite(v) && v > 0);

    if (closes.length < 30) return null;

    const spotPrice = Number(meta?.regularMarketPrice) || closes[closes.length - 1];
    const firstClose = closes[0];
    const oneYearReturnPct = ((spotPrice - firstClose) / firstClose) * 100;

    // Daily log returns
    const returns: number[] = [];
    for (let i = 1; i < closes.length; i++) {
      returns.push(Math.log(closes[i] / closes[i - 1]));
    }

    const n = returns.length;
    const mean = returns.reduce((acc, r) => acc + r, 0) / n;
    const variance =
      returns.reduce((acc, r) => acc + Math.pow(r - mean, 2), 0) /
      Math.max(1, n - 1);
    const dailyVol = Math.sqrt(variance);
    const annualizedVolPct = dailyVol * Math.sqrt(252) * 100;

    let m3 = 0;
    let m4 = 0;
    for (const r of returns) {
      const d = r - mean;
      m3 += Math.pow(d, 3);
      m4 += Math.pow(d, 4);
    }
    const skewness =
      dailyVol > 0 ? m3 / n / Math.pow(dailyVol, 3) : 0;
    const excessKurtosis =
      dailyVol > 0 ? m4 / n / Math.pow(dailyVol, 4) - 3 : 0;

    // Historical VaR & CVaR (1-day %)
    const sortedReturns = [...returns].sort((a, b) => a - b);
    const idx95 = Math.max(0, Math.floor(0.05 * n));
    const idx99 = Math.max(0, Math.floor(0.01 * n));
    const var95Pct = -sortedReturns[idx95] * 100;
    const var99Pct = -sortedReturns[idx99] * 100;
    const tailSlice = sortedReturns.slice(0, Math.max(1, idx95));
    const cvar95Pct =
      -(tailSlice.reduce((a, b) => a + b, 0) / tailSlice.length) * 100;

    // Max Drawdown
    let peak = closes[0];
    let maxDrawdown = 0;
    for (const price of closes) {
      if (price > peak) peak = price;
      const dd = (peak - price) / peak;
      if (dd > maxDrawdown) maxDrawdown = dd;
    }
    const maxDrawdownPct = maxDrawdown * 100;

    const sharpeProxy =
      annualizedVolPct > 0 ? (oneYearReturnPct - 4.0) / annualizedVolPct : 0;

    // Fat-tailed Monte Carlo Simulation (2,000 1-year paths, Student-t df=5)
    const paths = 2000;
    const df = 5;
    const steps = 12; // monthly steps over 1 year
    const dt = 1 / steps;
    const annualDrift = clamp(mean * 252, -0.18, 0.25);
    const annualVolDec = annualizedVolPct / 100;
    const seed = Math.round(spotPrice * 100) + yahooSymbol.charCodeAt(0) * 997;
    const rand = createPrng(seed);

    const terminalPrices: number[] = [];
    let positiveCount = 0;
    let drawdown20Count = 0;

    for (let p = 0; p < paths; p++) {
      let price = spotPrice;
      let hitDrawdown20 = false;
      for (let s = 0; s < steps; s++) {
        const shock = sampleUnitStudentT(rand, df);
        const stepReturn =
          (annualDrift - 0.5 * annualVolDec * annualVolDec) * dt +
          annualVolDec * Math.sqrt(dt) * shock;
        price = price * Math.exp(stepReturn);
        if (price < spotPrice * 0.8) hitDrawdown20 = true;
      }
      terminalPrices.push(price);
      if (price > spotPrice) positiveCount++;
      if (hitDrawdown20) drawdown20Count++;
    }

    terminalPrices.sort((a, b) => a - b);
    const percentile = (q: number) =>
      terminalPrices[Math.min(paths - 1, Math.floor(q * paths))];

    const p5 = percentile(0.05);
    const p25 = percentile(0.25);
    const p50 = percentile(0.5);
    const p75 = percentile(0.75);
    const p95 = percentile(0.95);

    // Build 10-bin histogram spanning p5..p95
    const binMin = Math.max(0, p5 * 0.92);
    const binMax = p95 * 1.08;
    const numBins = 10;
    const binWidth = Math.max(1e-6, (binMax - binMin) / numBins);
    const buckets: MonteCarloBucket[] = Array.from(
      { length: numBins },
      (_, idx) => {
        const low = binMin + idx * binWidth;
        const high = low + binWidth;
        return {
          label:
            low >= 1000
              ? `${(low / 1000).toFixed(1)}k`
              : low < 10
                ? low.toFixed(1)
                : low.toFixed(0),
          minPrice: low,
          maxPrice: high,
          count: 0,
          pct: 0,
          isAboveSpot: (low + high) / 2 >= spotPrice,
        };
      }
    );

    for (const price of terminalPrices) {
      const idx = clamp(
        Math.floor((price - binMin) / binWidth),
        0,
        numBins - 1
      );
      buckets[idx].count++;
    }
    for (const b of buckets) {
      b.pct = (b.count / paths) * 100;
    }

    const baseline = BASELINE_FUNDAMENTALS[yahooSymbol];

    // Gradient-Boosted-style Additive Risk Scorecard (300 - 850 scale)
    // Base score 680 + additive tree adjustments across 6 empirical & credit features
    const volContribution =
      annualizedVolPct < 22
        ? 50
        : annualizedVolPct < 35
          ? 20
          : annualizedVolPct < 55
            ? -25
            : -65;
    const ddContribution =
      maxDrawdownPct < 15
        ? 45
        : maxDrawdownPct < 28
          ? 15
          : maxDrawdownPct < 45
            ? -30
            : -60;
    const tailContribution =
      excessKurtosis < 1.5
        ? 30
        : excessKurtosis < 4.5
          ? 5
          : excessKurtosis < 10.0
            ? -20
            : -45;
    const trendContribution =
      sharpeProxy > 1.0
        ? 45
        : sharpeProxy > 0.3
          ? 20
          : sharpeProxy > -0.3
            ? -10
            : -35;
    const assetTierContribution = isCrypto ? -55 : isCommodity ? 15 : 30;
    const balanceSheetContribution = baseline
      ? baseline.netDebtBn <= 0
        ? 55
        : baseline.netDebtBn / Math.max(1, baseline.baseRevenueBn) < 0.25
          ? 25
          : -25
      : isCrypto
        ? -30
        : 10;

    const rawScore =
      670 +
      volContribution +
      ddContribution +
      tailContribution +
      trendContribution +
      assetTierContribution +
      balanceSheetContribution;
    const score = Math.round(clamp(rawScore, 300, 850));
    const pd1YrPct = Number(
      clamp(Math.exp(-0.0115 * (score - 300)) * 22, 0.25, 25).toFixed(2)
    );

    const features: RiskFeatureContribution[] = [
      {
        factor: "Balance Sheet & Leverage",
        valueLabel: baseline
          ? baseline.netDebtBn <= 0
            ? `Net Cash $${Math.abs(baseline.netDebtBn)}B`
            : `Net Debt $${baseline.netDebtBn}B`
          : isCrypto
            ? "Uncollateralized"
            : "Market Benchmark",
        impactPoints: balanceSheetContribution,
        status:
          balanceSheetContribution > 0
            ? "positive"
            : balanceSheetContribution < 0
              ? "negative"
              : "neutral",
      },
      {
        factor: "Annualized Volatility",
        valueLabel: `${annualizedVolPct.toFixed(1)}%`,
        impactPoints: volContribution,
        status:
          volContribution > 0
            ? "positive"
            : volContribution < 0
              ? "negative"
              : "neutral",
      },
      {
        factor: "1Y Max Drawdown",
        valueLabel: `-${maxDrawdownPct.toFixed(1)}%`,
        impactPoints: ddContribution,
        status:
          ddContribution > 0
            ? "positive"
            : ddContribution < 0
              ? "negative"
              : "neutral",
      },
      {
        factor: "Fat-Tail Kurtosis",
        valueLabel: `${excessKurtosis.toFixed(2)}`,
        impactPoints: tailContribution,
        status:
          tailContribution > 0
            ? "positive"
            : tailContribution < 0
              ? "negative"
              : "neutral",
      },
      {
        factor: "Risk-Adjusted Trend",
        valueLabel: `${sharpeProxy.toFixed(2)} Sharpe`,
        impactPoints: trendContribution,
        status:
          trendContribution > 0
            ? "positive"
            : trendContribution < 0
              ? "negative"
              : "neutral",
      },
      {
        factor: "Asset Liquidity Tier",
        valueLabel: isCrypto
          ? "Digital Asset"
          : isCommodity
            ? "Futures Benchmark"
            : "US Equity",
        impactPoints: assetTierContribution,
        status: assetTierContribution >= 0 ? "positive" : "negative",
      },
    ];
    const isIndian = yahooSymbol.endsWith(".NS") || yahooSymbol.startsWith("^NSE") || yahooSymbol.startsWith("^CNX");
    const dcfDrivers: DcfDrivers = baseline
      ? {
          ...baseline,
          isEquity: true,
          sourceNote: isIndian
            ? "Baseline INR (₹B) 3-statement scenario — adjust any driver slider below."
            : "Baseline 3-statement scenario calibrated to company scale — adjust any driver slider below.",
        }
      : {
          baseRevenueBn: isIndian ? 1200 : isEquity ? 50 : 100,
          revenueGrowthPct: isIndian ? 11.0 : isEquity ? 10.0 : 6.0,
          ebitMarginPct: isEquity ? 22.0 : 25.0,
          daPctOfRev: 4.5,
          capexPctOfRev: 5.5,
          nwcPctOfRev: 1.5,
          taxRatePct: isIndian ? 25.0 : 18.0,
          waccPct: clamp(
            Number((annualizedVolPct * 0.28).toFixed(1)),
            isIndian ? 9.5 : 7.5,
            14.5
          ),
          terminalGrowthPct: isIndian ? 4.2 : 2.8,
          netDebtBn: isIndian ? 40 : 5,
          sharesBn: isIndian
            ? 2400 / Math.max(1, spotPrice)
            : isEquity
              ? 1.0
              : 100 / Math.max(0.01, spotPrice),
          isEquity,
          sourceNote: isIndian
            ? "Illustrative NSE INR (₹B) 3-statement & DCF template — customize Revenue, Margin, WACC & Growth sliders."
            : isEquity
              ? "Illustrative 3-statement & DCF template — customize Revenue, Margin, WACC & Growth sliders."
              : "Scenario cash-flow proxy calibrated to spot price & volatility — customize sliders to stress-test.",
        };

    // Technicals for Prediction of the Day
    const recent20 = closes.slice(-20);
    const recent50 = closes.slice(-50);
    const sma20 =
      recent20.reduce((sum, v) => sum + v, 0) / Math.max(1, recent20.length);
    const sma50 =
      recent50.reduce((sum, v) => sum + v, 0) / Math.max(1, recent50.length);
    const support20D = Math.min(...recent20);
    const resistance20D = Math.max(...recent20);

    const rsiWindow = closes.slice(-15);
    let gains = 0;
    let losses = 0;
    for (let i = 1; i < rsiWindow.length; i++) {
      const diff = rsiWindow[i] - rsiWindow[i - 1];
      if (diff >= 0) gains += diff;
      else losses += Math.abs(diff);
    }
    const rsiSteps = Math.max(1, rsiWindow.length - 1);
    const avgGain = gains / rsiSteps;
    const avgLoss = losses / rsiSteps;
    const rsi14 =
      avgLoss === 0 ? 75 : Number((100 - 100 / (1 + avgGain / avgLoss)).toFixed(1));

    const prevClose =
      Number(meta?.chartPreviousClose) ||
      closes[closes.length - 2] ||
      spotPrice;
    const dayChangePct =
      prevClose > 0 ? ((spotPrice - prevClose) / prevClose) * 100 : 0;
    const expectedMovePct = Number((dailyVol * 100).toFixed(2));
    const projectedLow = spotPrice * Math.max(0.5, 1 - dailyVol);
    const projectedHigh = spotPrice * (1 + dailyVol);

    const dailyBias: DailyPrediction["dailyBias"] =
      spotPrice >= sma20 && (dayChangePct >= -0.35 || rsi14 >= 52)
        ? "Bullish Intraday"
        : spotPrice < sma20 && (dayChangePct <= 0.35 || rsi14 <= 46)
          ? "Bearish Pressure"
          : "Consolidation / Range";

    const dailySummary =
      dailyBias === "Bullish Intraday"
        ? `Trading above 20D SMA (${sma20.toFixed(2)}) with RSI at ${rsi14}. Expected 1σ intraday band spans ±${expectedMovePct}% around spot.`
        : dailyBias === "Bearish Pressure"
          ? `Below 20D SMA (${sma20.toFixed(2)}) with RSI at ${rsi14}. Watch 20D support near ${support20D.toFixed(2)} for stabilization.`
          : `Range-bound near 20D SMA (${sma20.toFixed(2)}) and RSI ${rsi14}. Key breakout trigger sits at ${resistance20D.toFixed(2)}.`;

    const dailyPrediction: DailyPrediction = {
      dayChangePct,
      prevClose,
      expectedMovePct,
      projectedLow,
      projectedHigh,
      support20D,
      resistance20D,
      sma20,
      sma50,
      rsi14,
      dailyBias,
      summary: dailySummary,
    };

    const probPositivePct = (positiveCount / paths) * 100;

    // Wall Street Giants consensus (live for equities, multi-desk model signals otherwise)
    const trendSignal: "BUY" | "HOLD" | "SELL" =
      spotPrice > sma20 && sma20 >= sma50
        ? "BUY"
        : spotPrice < sma20 && sma20 <= sma50
          ? "SELL"
          : "HOLD";
    const mcSignal: "BUY" | "HOLD" | "SELL" =
      probPositivePct >= 56 ? "BUY" : probPositivePct <= 45 ? "SELL" : "HOLD";
    const rsiSignal: "BUY" | "HOLD" | "SELL" =
      rsi14 >= 52 && rsi14 <= 72 ? "BUY" : rsi14 < 40 || rsi14 > 78 ? "SELL" : "HOLD";
    const creditSignal: "BUY" | "HOLD" | "SELL" =
      score >= 700 ? "BUY" : score < 580 ? "SELL" : "HOLD";

    const deskCalls: GiantFirmCall[] = [
      {
        firm: "MARKTICKR Trend Desk",
        ratingBucket: trendSignal,
        rawGrade: trendSignal === "BUY" ? "Overweight" : trendSignal === "SELL" ? "Underweight" : "Neutral",
        action: "Quant Signal",
        dateLabel: "Today",
      },
      {
        firm: "Monte Carlo Desk",
        ratingBucket: mcSignal,
        rawGrade: `${probPositivePct.toFixed(0)}% 1Y Gain`,
        action: "Student-t Sim",
        dateLabel: "Today",
      },
      {
        firm: "RSI Momentum Desk",
        ratingBucket: rsiSignal,
        rawGrade: `RSI ${rsi14}`,
        action: "Daily Check",
        dateLabel: "Today",
      },
      {
        firm: "Credit & Tail Risk Desk",
        ratingBucket: creditSignal,
        rawGrade: `Score ${score}/850`,
        action: "Risk Model",
        dateLabel: "Today",
      },
    ];

    const deskBuy = deskCalls.filter((c) => c.ratingBucket === "BUY").length;
    const deskHold = deskCalls.filter((c) => c.ratingBucket === "HOLD").length;
    const deskSell = deskCalls.filter((c) => c.ratingBucket === "SELL").length;

    const giantsConsensus: WallStreetConsensus = liveConsensus ?? {
      hasLiveCoverage: false,
      consensusLabel:
        deskBuy > deskHold + deskSell
          ? "BUY (QUANT DESK)"
          : deskSell > deskBuy
            ? "SELL (QUANT DESK)"
            : "HOLD (QUANT DESK)",
      totalAnalysts: deskCalls.length,
      strongBuy: 0,
      buy: deskBuy,
      hold: deskHold,
      sell: deskSell,
      strongSell: 0,
      targetLow: p25,
      targetMean: p50,
      targetHigh: p75,
      firmCalls: deskCalls,
      note: isEquity
        ? "Live Wall Street ratings temporarily unavailable for this ticker; showing MARKTICKR quantitative multi-desk signals."
        : "Wall Street sell-side bank ratings apply to listed equities; showing MARKTICKR quantitative multi-desk Buy/Hold/Sell stances.",
    };

    // Overall Bullish / Bearish Verdict combining empirical + institutional consensus
    const dcfSummary = computeDcfModel(dcfDrivers);
    const streetBullish = giantsConsensus.strongBuy + giantsConsensus.buy;
    const streetBearish = giantsConsensus.sell + giantsConsensus.strongSell;

    const signals: SignalVerdictItem[] = [
      {
        label: "MA Trend (20D/50D)",
        reading:
          spotPrice >= sma20 && sma20 >= sma50
            ? "Above 20D & 50D"
            : spotPrice < sma20 && sma20 < sma50
              ? "Below 20D & 50D"
              : "Mixed Cross",
        stance:
          spotPrice >= sma20 && sma20 >= sma50
            ? "Bullish"
            : spotPrice < sma20 && sma20 < sma50
              ? "Bearish"
              : "Neutral",
      },
      {
        label: "RSI (14D Momentum)",
        reading: `RSI ${rsi14}`,
        stance:
          rsi14 >= 53 && rsi14 <= 74
            ? "Bullish"
            : rsi14 < 42 || rsi14 > 78
              ? "Bearish"
              : "Neutral",
      },
      {
        label: "Monte Carlo 1Y Odds",
        reading: `${probPositivePct.toFixed(1)}% Up`,
        stance:
          probPositivePct >= 56
            ? "Bullish"
            : probPositivePct <= 45
              ? "Bearish"
              : "Neutral",
      },
      {
        label: "Credit Risk Gauge",
        reading: `${score}/850 (${scoreToBand(score)})`,
        stance: score >= 700 ? "Bullish" : score < 580 ? "Bearish" : "Neutral",
      },
      {
        label: giantsConsensus.hasLiveCoverage
          ? "Wall Street Giants"
          : "Valuation / Model",
        reading: giantsConsensus.hasLiveCoverage
          ? `${streetBullish} Buy / ${giantsConsensus.hold} Hold / ${streetBearish} Sell`
          : isEquity && dcfSummary.impliedSharePrice > 0
            ? `DCF $${dcfSummary.impliedSharePrice.toFixed(0)} vs $${spotPrice.toFixed(0)}`
            : `Sharpe ${sharpeProxy.toFixed(2)}`,
        stance: giantsConsensus.hasLiveCoverage
          ? streetBullish > giantsConsensus.hold + streetBearish
            ? "Bullish"
            : streetBearish > streetBullish
              ? "Bearish"
              : "Neutral"
          : isEquity && dcfSummary.impliedSharePrice > spotPrice * 1.05
            ? "Bullish"
            : isEquity && dcfSummary.impliedSharePrice < spotPrice * 0.9
              ? "Bearish"
              : sharpeProxy >= 0.4
                ? "Bullish"
                : sharpeProxy <= -0.3
                  ? "Bearish"
                  : "Neutral",
      },
    ];

    const scoreSum = signals.reduce(
      (acc, s) =>
        acc + (s.stance === "Bullish" ? 1 : s.stance === "Bearish" ? -1 : 0),
      0
    );
    const fineOddsAdj = clamp((probPositivePct - 50) * 0.25, -5, 5);
    const fineCreditAdj = clamp((score - 670) / 36, -5, 5);
    const sentimentScore = Math.round(
      clamp(50 + scoreSum * 8 + fineOddsAdj + fineCreditAdj, 4, 96)
    );
    const sentimentBand: MarketVerdict["sentimentBand"] =
      sentimentScore < 20
        ? "Strong Bear"
        : sentimentScore < 40
          ? "Bearish"
          : sentimentScore < 60
            ? "Neutral"
            : sentimentScore < 80
              ? "Bullish"
              : "Strong Bull";

    const verdictStance: MarketVerdict["stance"] =
      sentimentScore >= 60 ? "BULLISH" : sentimentScore < 40 ? "BEARISH" : "NEUTRAL";
    const alignedCount = signals.filter(
      (s) =>
        (verdictStance === "BULLISH" && s.stance === "Bullish") ||
        (verdictStance === "BEARISH" && s.stance === "Bearish") ||
        (verdictStance === "NEUTRAL" && s.stance === "Neutral")
    ).length;
    const convictionPct =
      verdictStance === "NEUTRAL"
        ? 52 + alignedCount * 4
        : Math.min(94, 58 + Math.abs(scoreSum) * 7 + alignedCount * 2);

    const headline =
      verdictStance === "BULLISH"
        ? `More green lights than red (${alignedCount}/5 signals positive) with a ${probPositivePct.toFixed(0)}% simulated chance of ending higher in 1 year.`
        : verdictStance === "BEARISH"
          ? `Caution flags active (${alignedCount}/5 signals negative): recent volatility (${annualizedVolPct.toFixed(1)}%) and downside pull (-${maxDrawdownPct.toFixed(1)}% max drop) weigh on upside.`
          : `Mixed signals around the current price: some upside potential, but trend and risk indicators are split—wait for a clearer breakout.`;

    const quantResult: QuantAnalysis = {
      symbol: yahooSymbol,
      displayName:
        typeof meta?.shortName === "string" && meta.shortName.trim()
          ? meta.shortName.trim()
          : yahooSymbol,
      spotPrice,
      currency: typeof meta?.currency === "string" ? meta.currency : "USD",
      oneYearReturnPct,
      annualizedVolPct,
      skewness,
      excessKurtosis,
      var95Pct,
      var99Pct,
      cvar95Pct,
      maxDrawdownPct,
      sharpeProxy,
      monteCarlo: {
        paths,
        degreesOfFreedom: df,
        p5,
        p25,
        p50,
        p75,
        p95,
        probPositivePct,
        probDrawdown20Pct: (drawdown20Count / paths) * 100,
        buckets,
      },
      riskModel: {
        score,
        band: scoreToBand(score),
        pd1YrPct,
        modelLabel: "Gradient-Boosted Multi-Factor Credit & Tail Risk Engine",
        features,
      },
      dcfDrivers,
      verdict: {
        stance: verdictStance,
        sentimentScore,
        sentimentBand,
        convictionPct,
        headline,
        signals,
      },
      dailyPrediction,
      giantsConsensus,
      generatedAt: Date.now(),
    };

    if (quantCache.size >= QUANT_CACHE_MAX_ENTRIES) {
      const oldestKey = quantCache.keys().next().value;
      if (oldestKey) quantCache.delete(oldestKey);
    }
    quantCache.set(yahooSymbol, {
      value: quantResult,
      expiresAt: Date.now() + QUANT_CACHE_TTL_MS,
    });

    return quantResult;
  } catch {
    return null;
  }
}
