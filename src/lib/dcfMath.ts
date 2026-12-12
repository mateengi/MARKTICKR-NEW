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
  dataProvenance?:
    | "live_statements"
    | "bank_excluded"
    | "baseline_fallback"
    | "asset_proxy";
  reportingPeriod?: string | null;
  providerName?: string | null;
  industryExcludedReason?: string | null;
  historicalInputsSummary?: string | null;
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
    drivers.sharesBn > 0 ? equityValueBn / drivers.sharesBn : 0;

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
