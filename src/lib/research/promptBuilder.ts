import { Type, type Schema } from "@google/genai";
import {
  M4_RESEARCH_SECTION_ORDER,
  type InstitutionalScenarioValuation,
  type ResearchContext,
  type ResearchEvidenceRegistry,
} from "./types";

const CLAIM_ITEM_SCHEMA: Schema = {
  type: Type.OBJECT,
  properties: {
    statement: { type: Type.STRING },
    kind: {
      type: Type.STRING,
      enum: [
        "reported_fact",
        "derived_metric",
        "ai_interpretation",
        "forecast_assumption",
        "unavailable",
      ],
    },
    evidenceIds: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
    },
  },
  required: ["statement", "kind", "evidenceIds"],
};

const SECTION_SCHEMA: Schema = {
  type: Type.OBJECT,
  properties: {
    summary: { type: Type.STRING },
    narrative: { type: Type.STRING },
    keyPoints: {
      type: Type.ARRAY,
      items: CLAIM_ITEM_SCHEMA,
    },
    evidenceIds: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
    },
    limitations: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
    },
    dataStatus: {
      type: Type.STRING,
      enum: ["complete", "partial", "unavailable"],
    },
  },
  required: [
    "summary",
    "narrative",
    "keyPoints",
    "evidenceIds",
    "limitations",
    "dataStatus",
  ],
};

const SCENARIO_DRIVER_SCHEMA: Schema = {
  type: Type.OBJECT,
  properties: {
    thesis: { type: Type.STRING },
    revenueGrowthPct: { type: Type.NUMBER, nullable: true },
    ebitMarginPct: { type: Type.NUMBER, nullable: true },
    waccPct: { type: Type.NUMBER, nullable: true },
    terminalGrowthPct: { type: Type.NUMBER, nullable: true },
    keyAssumptions: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
    },
    catalysts: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
    },
    downsideRisks: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
    },
  },
  required: ["thesis", "keyAssumptions", "catalysts", "downsideRisks"],
};

export const INSTITUTIONAL_RESEARCH_RESPONSE_SCHEMA: Schema = {
  type: Type.OBJECT,
  properties: {
    sections: {
      type: Type.OBJECT,
      properties: {
        executive_summary: SECTION_SCHEMA,
        business_analysis: SECTION_SCHEMA,
        financial_performance: SECTION_SCHEMA,
        ratio_analysis: SECTION_SCHEMA,
        growth_analysis: SECTION_SCHEMA,
        risk_assessment: SECTION_SCHEMA,
        bull_base_bear_scenarios: SECTION_SCHEMA,
        valuation_analysis: SECTION_SCHEMA,
        conclusion: SECTION_SCHEMA,
      },
      required: [...M4_RESEARCH_SECTION_ORDER],
    },
    scenarios: {
      type: Type.OBJECT,
      properties: {
        bear: SCENARIO_DRIVER_SCHEMA,
        base: SCENARIO_DRIVER_SCHEMA,
        bull: SCENARIO_DRIVER_SCHEMA,
      },
      required: ["bear", "base", "bull"],
    },
    additionalLimitations: {
      type: Type.ARRAY,
      items: { type: Type.STRING },
    },
  },
  required: ["sections", "scenarios"],
};

export const INSTITUTIONAL_RESEARCH_SYSTEM_PROMPT = `
You are MARKTICKR Institutional Equity Research Analyst — producing rigorous, evidence-grounded institutional investment research comparable to Bloomberg Intelligence and FactSet.

MANDATORY EPISTEMIC & ANTI-HALLUCINATION RULES:
1. NEVER invent, estimate, or alter historical financial numbers, shares, margins, ratios, consensus ratings, Wall Street analyst names, filing dates, or URLs.
2. Quote ONLY reported facts, derived metrics, ratios, validation warnings, and discrepancies present in the supplied ResearchContext JSON.
3. NEVER fabricate URLs or cite external websites. Leave URL citations out of prose — cite verified Evidence IDs from \`evidenceCatalog\` (e.g. \`EV-INC-2025-09-27\`, \`EV-RAT-ROE\`). Every \`evidenceIds\` array MUST contain ONLY exact IDs from \`evidenceCatalog\`.
4. Clearly separate facts from opinions and model assumptions:
   - \`reported_fact\`: directly from financial statements or live quote.
   - \`derived_metric\`: ratios, CAGRs, TTM metrics, and DCF baseline inputs.
   - \`ai_interpretation\`: analytical reasoning grounded in the numbers above.
   - \`forecast_assumption\`: forward-looking Bull/Base/Bear drivers or sensitivity commentary.
   - \`unavailable\`: explicitly disclosed missing/industry-excluded data ("Not available from current provider").
5. NEVER issue personalised financial advice or guaranteed directives ("Buy now", "Guaranteed upside", fabricated price targets). Frame valuation strictly as sensitivity estimates and risk-reward trade-offs.
6. NEVER invent analyst consensus or forward P/E if unavailable in the context.
7. If Data Quality Score < 60 or critical statements are missing, explicitly adopt cautious institutional language, highlight data gaps in \`limitations\`, and keep \`dataStatus\` as \`partial\` or \`unavailable\`.
8. Preserve exact currency (${`USD`}, ${`INR`}, etc.) and reporting periods from the context. Never mix consolidated and standalone or USD and INR.
9. Scenario discipline:
   - For corporate DCF-applicable firms, provide ordered Bear / Base / Bull drivers (revenueGrowthPct, ebitMarginPct, waccPct, terminalGrowthPct) where waccPct >= terminalGrowthPct + 1.5 and Bear <= Base <= Bull growth/margin trajectory.
   - For financial institutions (BANKING / INSURANCE) or when \`scenarios.dcfApplicable\` is false, set numerical DCF drivers to null and discuss sector-appropriate valuation (e.g. P/B vs. ROE excess return or relative multiples).

OUTPUT FORMAT:
Return strictly valid JSON conforming to the provided responseSchema containing all 9 sections in \`sections\` (${M4_RESEARCH_SECTION_ORDER.join(", ")}) and Bull/Base/Bear drivers in \`scenarios\`. Keep prose crisp, analytical, and concise (2-3 crisp sentences per narrative; max 3 factual keyPoints per section; max 2 short limitation strings) so the entire JSON object completes reliably without truncation.
`.trim();

function compactContextForPrompt(
  context: ResearchContext,
  evidenceRegistry: ResearchEvidenceRegistry,
  baselineScenarios: InstitutionalScenarioValuation
) {
  const priorityItems = evidenceRegistry.items.filter(
    (e) =>
      e.domain === "market_quote" ||
      e.domain === "company_profile" ||
      e.domain === "growth_trends" ||
      e.domain === "valuation_input" ||
      e.domain === "discrepancy" ||
      e.domain === "validation" ||
      e.domain === "income_statement" ||
      e.domain === "balance_sheet" ||
      e.domain === "cash_flow"
  );
  const ratioItems = evidenceRegistry.items.filter((e) => e.domain === "ratio");
  const prioritized = [...priorityItems, ...ratioItems].slice(0, 110);

  const compactEvidence = prioritized.map((e) => ({
    id: e.evidenceId,
    domain: e.domain,
    label: e.label,
    provider: e.provider,
    period: e.period,
    basis: e.reportedOrDerived,
    currency: e.currency,
    valueSummary: e.valueSummary,
  }));

  return {
    company: context.company,
    horizon: context.horizon,
    periodMode: context.periodMode,
    range: context.range,
    freshness: context.freshness,
    compatibility: context.compatibility,
    dataQuality: {
      overallScore: context.dataQuality.overallScore,
      grade: context.dataQuality.grade,
      dataCoveragePct: context.dataQuality.dataCoveragePct,
      provenanceCoveragePct: context.dataQuality.provenanceCoveragePct,
      lowQualityMode: context.dataQuality.lowQualityMode,
      warnings: context.dataQuality.warnings,
      errors: context.dataQuality.errors,
    },
    statements: {
      income: context.statements.income.slice(0, 5),
      balanceSheet: context.statements.balanceSheet.slice(0, 5),
      cashFlow: context.statements.cashFlow.slice(0, 5),
    },
    growthSummary: context.growthSummary,
    ratios: context.ratios.map((r) => ({
      id: r.id,
      label: r.label,
      category: r.category,
      displayValue: r.displayValue,
      period: r.reportingPeriod,
      basis: r.basis,
      applicable: r.applicable,
      evidenceId: r.evidenceId,
    })),
    discrepancies: context.discrepancies,
    validationIssues: context.validationIssues,
    missingCriticalMetrics: context.missingCriticalMetrics,
    baselineScenarios: {
      methodology: baselineScenarios.methodology,
      dcfApplicable: baselineScenarios.dcfApplicable,
      unavailableReason: baselineScenarios.unavailableReason,
      currency: baselineScenarios.currency,
      spotPrice: baselineScenarios.spotPrice,
      cases: {
        bear: {
          revenueGrowthPct: baselineScenarios.cases.bear.revenueGrowthPct,
          ebitMarginPct: baselineScenarios.cases.bear.ebitMarginPct,
          waccPct: baselineScenarios.cases.bear.waccPct,
          terminalGrowthPct: baselineScenarios.cases.bear.terminalGrowthPct,
          impliedValuePerShare: baselineScenarios.cases.bear.impliedValuePerShare,
        },
        base: {
          revenueGrowthPct: baselineScenarios.cases.base.revenueGrowthPct,
          ebitMarginPct: baselineScenarios.cases.base.ebitMarginPct,
          waccPct: baselineScenarios.cases.base.waccPct,
          terminalGrowthPct: baselineScenarios.cases.base.terminalGrowthPct,
          impliedValuePerShare: baselineScenarios.cases.base.impliedValuePerShare,
        },
        bull: {
          revenueGrowthPct: baselineScenarios.cases.bull.revenueGrowthPct,
          ebitMarginPct: baselineScenarios.cases.bull.ebitMarginPct,
          waccPct: baselineScenarios.cases.bull.waccPct,
          terminalGrowthPct: baselineScenarios.cases.bull.terminalGrowthPct,
          impliedValuePerShare: baselineScenarios.cases.bull.impliedValuePerShare,
        },
      },
    },
    evidenceCatalog: compactEvidence,
  };
}

export function buildInstitutionalResearchPrompt(params: {
  context: ResearchContext;
  evidenceRegistry: ResearchEvidenceRegistry;
  baselineScenarios: InstitutionalScenarioValuation;
}): string {
  const payload = compactContextForPrompt(
    params.context,
    params.evidenceRegistry,
    params.baselineScenarios
  );

  return [
    `Generate a 9-section institutional equity research JSON report for ${params.context.company.name} (${params.context.company.canonicalSymbol}) over a ${params.context.horizon} research horizon.`,
    `All historical metrics must cite exact evidence IDs from evidenceCatalog. Treat missing values as unavailable.`,
    `VERIFIED_RESEARCH_CONTEXT_JSON:\n${JSON.stringify(payload)}`,
  ].join("\n\n");
}
