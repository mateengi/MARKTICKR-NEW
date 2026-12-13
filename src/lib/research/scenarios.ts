import { computeDcfModel, type DcfDrivers } from "@/lib/dcfMath";
import { UNAVAILABLE_METRIC_LABEL, type CompanyFinancialIntelligence } from "@/lib/financialIntelligence/types";
import {
  classifySectorArchetype,
  type InstitutionalScenarioCase,
  type InstitutionalScenarioValuation,
  type ScenarioCaseKey,
} from "./types";

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function clamp(n: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, n));
}

function computeHistoricalRevenueCagrPct(
  intel: CompanyFinancialIntelligence
): number | null {
  const valid = intel.historicalTrends.filter(
    (t) => t.revenue !== null && Number.isFinite(t.revenue) && t.revenue > 0
  );
  if (valid.length < 2) return null;
  const oldest = valid[0]!.revenue!;
  const newest = valid[valid.length - 1]!.revenue!;
  const periods = valid.length - 1;
  if (oldest <= 0 || newest <= 0 || periods <= 0) return null;
  return (Math.pow(newest / oldest, 1 / periods) - 1) * 100;
}

export interface ScenarioDriverInput {
  revenueGrowthPct: number;
  ebitMarginPct: number;
  waccPct: number;
  terminalGrowthPct: number;
  thesis: string;
  keyAssumptions: string[];
  catalysts: string[];
  downsideRisks: string[];
}

export function buildBaselineScenarios(
  intel: CompanyFinancialIntelligence
): InstitutionalScenarioValuation {
  const { overview, dcfInputs } = intel;
  const archetypeInfo = classifySectorArchetype({
    sector: overview.sector,
    industry: overview.industry,
    symbol: overview.displayTicker,
    industryClass: overview.industryClass,
  });

  const isFinancialInstitution =
    overview.industryClass === "financial_institution" ||
    archetypeInfo.archetype === "BANKING" ||
    archetypeInfo.archetype === "INSURANCE";

  const spotPrice =
    overview.spotPrice !== null && Number.isFinite(overview.spotPrice) && overview.spotPrice > 0
      ? overview.spotPrice
      : null;

  const shares =
    dcfInputs.dilutedShares && dcfInputs.dilutedShares > 0
      ? dcfInputs.dilutedShares
      : overview.sharesOutstanding && overview.sharesOutstanding > 0
        ? overview.sharesOutstanding
        : spotPrice && overview.marketCap && overview.marketCap > 0
          ? overview.marketCap / spotPrice
          : null;

  const dcfApplicable =
    !isFinancialInstitution &&
    Boolean(dcfInputs.available) &&
    dcfInputs.baseRevenue !== null &&
    dcfInputs.baseRevenue > 0 &&
    shares !== null &&
    shares > 0;

  let unavailableReason: string | null = null;
  if (isFinancialInstitution) {
    unavailableReason =
      "FCFF DCF is excluded for banking and insurance balance sheets because deposits/policyholder liabilities act as operating capital; evaluate P/B vs. ROE excess returns instead.";
  } else if (!dcfInputs.available) {
    unavailableReason =
      dcfInputs.industryExcludedReason ||
      `${UNAVAILABLE_METRIC_LABEL}: required DCF cash-flow/revenue baseline inputs are incomplete.`;
  } else if (!shares || shares <= 0) {
    unavailableReason = `${UNAVAILABLE_METRIC_LABEL}: diluted shares outstanding unavailable for per-share scenario mapping.`;
  }

  const cagr = computeHistoricalRevenueCagrPct(intel);
  const latestTrend = intel.historicalTrends[intel.historicalTrends.length - 1];
  const baseGrowthAnchor = clamp(
    cagr ?? latestTrend?.revenueGrowthPct ?? (overview.region === "INDIA" ? 10 : 7),
    -5,
    25
  );
  const baseMarginAnchor = clamp(
    dcfInputs.operatingMarginPct ?? latestTrend?.operatingMarginPct ?? 16,
    -15,
    55
  );
  const baseWacc = overview.region === "INDIA" ? 11.5 : 9.2;
  const baseTermG = overview.region === "INDIA" ? 4.5 : 2.8;

  const buildCase = (
    scenario: ScenarioCaseKey,
    label: string,
    revDelta: number,
    marginDelta: number,
    waccDelta: number,
    termDelta: number,
    defaultThesis: string
  ): InstitutionalScenarioCase => {
    const revenueGrowthPct = round2(clamp(baseGrowthAnchor + revDelta, -12, 35));
    const ebitMarginPct = round2(clamp(baseMarginAnchor + marginDelta, -20, 60));
    const waccPct = round2(clamp(baseWacc + waccDelta, 5.5, 22));
    const terminalGrowthPct = round2(
      clamp(Math.min(waccPct - 1.5, baseTermG + termDelta), 0.5, 6.5)
    );

    if (!dcfApplicable || !dcfInputs.baseRevenue || !shares) {
      return {
        scenario,
        label,
        provenanceLabel: "Model Scenario Estimate",
        thesis: defaultThesis,
        revenueGrowthPct: isFinancialInstitution ? null : revenueGrowthPct,
        ebitMarginPct: isFinancialInstitution ? null : ebitMarginPct,
        waccPct: isFinancialInstitution ? null : waccPct,
        terminalGrowthPct: isFinancialInstitution ? null : terminalGrowthPct,
        impliedEnterpriseValue: null,
        impliedEquityValue: null,
        impliedValuePerShare: null,
        upsideDownsidePct: null,
        keyAssumptions: isFinancialInstitution
          ? [
              "Evaluate sustainable ROE vs. Cost of Equity and normalized P/B multiple.",
              "Track net interest margin stability, credit provisioning, and capital adequacy.",
            ]
          : [
              unavailableReason || UNAVAILABLE_METRIC_LABEL,
            ],
        catalysts: [],
        downsideRisks: [],
      };
    }

    const drivers: DcfDrivers = {
      baseRevenueBn: dcfInputs.baseRevenue / 1e9,
      revenueGrowthPct,
      ebitMarginPct,
      daPctOfRev: clamp(dcfInputs.daPctOfRevenue ?? 4, 0, 25),
      capexPctOfRev: clamp(dcfInputs.capexPctOfRevenue ?? 5, 0, 35),
      nwcPctOfRev: clamp(dcfInputs.workingCapitalPctOfRevenue ?? 1.5, -15, 25),
      taxRatePct: clamp(
        dcfInputs.effectiveTaxRatePct ?? (overview.region === "INDIA" ? 25 : 21),
        0,
        45
      ),
      waccPct,
      terminalGrowthPct,
      netDebtBn: (dcfInputs.netDebt ?? 0) / 1e9,
      sharesBn: shares / 1e9,
      isEquity: true,
      sourceNote: `${dcfInputs.reportingPeriod || overview.latestReportDate || "Latest"} · ${dcfInputs.sourceProvider}`,
    };

    const result = computeDcfModel(drivers);
    const impliedEv = round2(result.enterpriseValueBn * 1e9);
    const impliedEq = round2(result.equityValueBn * 1e9);
    const impliedShare = Math.max(0, round2(result.impliedSharePrice));
    const upside =
      spotPrice && spotPrice > 0 && Number.isFinite(impliedShare)
        ? round2(((impliedShare - spotPrice) / spotPrice) * 100)
        : null;

    const assumptionsList = [
      `5Y Revenue CAGR: ${revenueGrowthPct.toFixed(1)}% (Model Estimate)`,
      `EBIT Margin: ${ebitMarginPct.toFixed(1)}% vs. baseline ${baseMarginAnchor.toFixed(1)}%`,
      `WACC: ${waccPct.toFixed(1)}% | Terminal Growth: ${terminalGrowthPct.toFixed(1)}%`,
    ];
    if (dcfInputs.netDebt === null) {
      assumptionsList.push("Net debt unavailable; EV-to-equity bridge assumes zero net debt.");
    }
    if (result.equityValueBn < 0) {
      assumptionsList.push("Implied share equity floored at 0 due to net debt exceeding EV.");
    }

    return {
      scenario,
      label,
      provenanceLabel: "Model Scenario Estimate",
      thesis: defaultThesis,
      revenueGrowthPct,
      ebitMarginPct,
      waccPct,
      terminalGrowthPct,
      impliedEnterpriseValue: impliedEv,
      impliedEquityValue: impliedEq,
      impliedValuePerShare: impliedShare,
      upsideDownsidePct: upside,
      keyAssumptions: assumptionsList,
      catalysts: [],
      downsideRisks: [],
    };
  };

  return {
    methodology: archetypeInfo.recommendedValuation,
    dcfApplicable,
    unavailableReason,
    currency: overview.currency,
    spotPrice,
    reportingPeriod: dcfInputs.reportingPeriod ?? overview.latestReportDate,
    sourceProvider: dcfInputs.sourceProvider || overview.statementProvider,
    explicitDisclaimer:
      "Scenario outputs are deterministic DCF sensitivity estimates derived from model assumptions and latest reported baseline inputs — they are NOT Wall Street consensus targets or investment advice.",
    cases: {
      bear: buildCase(
        "bear",
        "Bear Case",
        -4.5,
        -3.5,
        +1.2,
        -0.7,
        "Slower top-line compounding, operating deleverage, and higher cost of capital."
      ),
      base: buildCase(
        "base",
        "Base Case",
        0,
        0,
        0,
        0,
        "Continuation broadly aligned with verified trailing operating performance."
      ),
      bull: buildCase(
        "bull",
        "Bull Case",
        +4.0,
        +2.5,
        -0.8,
        +0.5,
        "Operating leverage expansion, disciplined reinvestment, and lower discount rate."
      ),
    },
  };
}

/**
 * Re-computes deterministic DCF values when Gemini proposes bounded scenario drivers,
 * rejecting mathematically unstable assumptions cleanly rather than trusting LLM math.
 */
export function applyValidatedScenarioDrivers(
  baseline: InstitutionalScenarioValuation,
  intel: CompanyFinancialIntelligence,
  proposed: Partial<Record<ScenarioCaseKey, Partial<ScenarioDriverInput>>>
): {
  scenarios: InstitutionalScenarioValuation;
  issues: string[];
} {
  const issues: string[] = [];
  const nextCases: Record<ScenarioCaseKey, InstitutionalScenarioCase> = {
    bear: { ...baseline.cases.bear },
    base: { ...baseline.cases.base },
    bull: { ...baseline.cases.bull },
  };

  for (const key of ["bear", "base", "bull"] as const) {
    const p = proposed[key];
    if (!p) continue;

    if (typeof p.thesis === "string" && p.thesis.trim().length > 0) {
      nextCases[key].thesis = p.thesis.trim();
    }
    if (Array.isArray(p.catalysts)) {
      nextCases[key].catalysts = p.catalysts
        .filter((x): x is string => typeof x === "string" && x.trim().length > 0)
        .slice(0, 4);
    }
    if (Array.isArray(p.downsideRisks)) {
      nextCases[key].downsideRisks = p.downsideRisks
        .filter((x): x is string => typeof x === "string" && x.trim().length > 0)
        .slice(0, 4);
    }

    if (
      baseline.dcfApplicable &&
      typeof p.revenueGrowthPct === "number" &&
      typeof p.ebitMarginPct === "number" &&
      typeof p.waccPct === "number" &&
      typeof p.terminalGrowthPct === "number"
    ) {
      const validNumbers =
        Number.isFinite(p.revenueGrowthPct) &&
        Number.isFinite(p.ebitMarginPct) &&
        Number.isFinite(p.waccPct) &&
        Number.isFinite(p.terminalGrowthPct);

      if (!validNumbers) {
        issues.push(`${key} scenario contains non-finite driver values; kept baseline assumptions.`);
        continue;
      }

      if (p.revenueGrowthPct < -25 || p.revenueGrowthPct > 45) {
        issues.push(`${key} scenario revenueGrowthPct (${p.revenueGrowthPct}%) out of realistic bounds [-25%, 45%]; kept baseline assumptions.`);
        continue;
      }
      if (p.ebitMarginPct < -35 || p.ebitMarginPct > 70) {
        issues.push(`${key} scenario ebitMarginPct (${p.ebitMarginPct}%) out of realistic bounds [-35%, 70%]; kept baseline assumptions.`);
        continue;
      }
      if (p.waccPct < 4 || p.waccPct > 25) {
        issues.push(`${key} scenario waccPct (${p.waccPct}%) out of realistic bounds [4%, 25%]; kept baseline assumptions.`);
        continue;
      }
      if (p.terminalGrowthPct < 0 || p.terminalGrowthPct >= p.waccPct - 1.0) {
        issues.push(
          `${key} scenario terminalGrowthPct (${p.terminalGrowthPct}%) must be non-negative and at least 100 bps below waccPct (${p.waccPct}%); kept baseline assumptions.`
        );
        continue;
      }

      const dcfInputs = intel.dcfInputs;
      const spotPrice = baseline.spotPrice;
      const shares =
        dcfInputs.dilutedShares && dcfInputs.dilutedShares > 0
          ? dcfInputs.dilutedShares
          : intel.overview.sharesOutstanding && intel.overview.sharesOutstanding > 0
            ? intel.overview.sharesOutstanding
            : spotPrice && intel.overview.marketCap && intel.overview.marketCap > 0
              ? intel.overview.marketCap / spotPrice
              : null;

      if (dcfInputs.baseRevenue && shares && shares > 0) {
        const result = computeDcfModel({
          baseRevenueBn: dcfInputs.baseRevenue / 1e9,
          revenueGrowthPct: round2(p.revenueGrowthPct),
          ebitMarginPct: round2(p.ebitMarginPct),
          daPctOfRev: clamp(dcfInputs.daPctOfRevenue ?? 4, 0, 25),
          capexPctOfRev: clamp(dcfInputs.capexPctOfRevenue ?? 5, 0, 35),
          nwcPctOfRev: clamp(dcfInputs.workingCapitalPctOfRevenue ?? 1.5, -15, 25),
          taxRatePct: clamp(
            dcfInputs.effectiveTaxRatePct ??
              (intel.overview.region === "INDIA" ? 25 : 21),
            0,
            45
          ),
          waccPct: round2(p.waccPct),
          terminalGrowthPct: round2(p.terminalGrowthPct),
          netDebtBn: (dcfInputs.netDebt ?? 0) / 1e9,
          sharesBn: shares / 1e9,
          isEquity: true,
          sourceNote: `${dcfInputs.reportingPeriod || "Latest"} · ${dcfInputs.sourceProvider}`,
        });

        nextCases[key].revenueGrowthPct = round2(p.revenueGrowthPct);
        nextCases[key].ebitMarginPct = round2(p.ebitMarginPct);
        nextCases[key].waccPct = round2(p.waccPct);
        nextCases[key].terminalGrowthPct = round2(p.terminalGrowthPct);
        nextCases[key].impliedEnterpriseValue = round2(result.enterpriseValueBn * 1e9);
        nextCases[key].impliedEquityValue = round2(result.equityValueBn * 1e9);
        nextCases[key].impliedValuePerShare = Math.max(0, round2(result.impliedSharePrice));
        nextCases[key].upsideDownsidePct =
          spotPrice && spotPrice > 0
            ? round2(((nextCases[key].impliedValuePerShare! - spotPrice) / spotPrice) * 100)
            : null;
        if (Array.isArray(p.keyAssumptions) && p.keyAssumptions.length > 0) {
          nextCases[key].keyAssumptions = p.keyAssumptions
            .filter((x): x is string => typeof x === "string" && x.trim().length > 0)
            .slice(0, 5);
        }
      }
    } else if (!baseline.dcfApplicable && Array.isArray(p.keyAssumptions) && p.keyAssumptions.length > 0) {
      nextCases[key].keyAssumptions = p.keyAssumptions
        .filter((x): x is string => typeof x === "string" && x.trim().length > 0)
        .slice(0, 5);
    }
  }

  // Enforce scenario ordering when DCF is active
  if (baseline.dcfApplicable) {
    const bearVal = nextCases.bear.impliedValuePerShare;
    const baseVal = nextCases.base.impliedValuePerShare;
    const bullVal = nextCases.bull.impliedValuePerShare;
    if (
      bearVal !== null &&
      baseVal !== null &&
      bullVal !== null &&
      !(bearVal <= baseVal && baseVal <= bullVal)
    ) {
      issues.push(
        `Scenario ordering violation detected (Bear=${bearVal}, Base=${baseVal}, Bull=${bullVal}); reverted to deterministic baseline drivers.`
      );
      return { scenarios: baseline, issues };
    }
  }

  return {
    scenarios: {
      ...baseline,
      cases: nextCases,
    },
    issues,
  };
}
