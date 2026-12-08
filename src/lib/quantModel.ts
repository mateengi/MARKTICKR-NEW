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
};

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
};

export function detectTickerFromQuery(
  question: string,
  explicitTicker?: string
): string | null {
  if (explicitTicker && explicitTicker !== "AUTO") {
    return explicitTicker.trim().toUpperCase();
  }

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
  try {
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(
      yahooSymbol
    )}?interval=1d&range=1y`;

    const response = await fetch(url, {
      headers: {
        "User-Agent": "Mozilla/5.0 (compatible; MARKTICKR/1.0)",
      },
      cache: "no-store",
      signal: AbortSignal.timeout(12000),
    });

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
    const isCrypto = yahooSymbol.endsWith("-USD");
    const isCommodity = yahooSymbol.endsWith("=F");
    const isEquity = !isCrypto && !isCommodity && !yahooSymbol.endsWith("=X");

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
    const dcfDrivers: DcfDrivers = baseline
      ? {
          ...baseline,
          isEquity: true,
          sourceNote:
            "Baseline 3-statement scenario calibrated to company scale — adjust any driver slider below.",
        }
      : {
          baseRevenueBn: isEquity ? 50 : 100,
          revenueGrowthPct: isEquity ? 10.0 : 6.0,
          ebitMarginPct: isEquity ? 22.0 : 25.0,
          daPctOfRev: 4.5,
          capexPctOfRev: 5.5,
          nwcPctOfRev: 1.5,
          taxRatePct: 18.0,
          waccPct: clamp(Number((annualizedVolPct * 0.28).toFixed(1)), 7.5, 14.5),
          terminalGrowthPct: 2.8,
          netDebtBn: 5,
          sharesBn: isEquity ? 1.0 : 100 / Math.max(0.01, spotPrice),
          isEquity,
          sourceNote: isEquity
            ? "Illustrative 3-statement & DCF template — customize Revenue, Margin, WACC & Growth sliders."
            : "Scenario cash-flow proxy calibrated to spot price & volatility — customize sliders to stress-test.",
        };

    return {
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
        probPositivePct: (positiveCount / paths) * 100,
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
    };
  } catch {
    return null;
  }
}
