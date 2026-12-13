import type { CompanyFinancialIntelligence } from "@/lib/financialIntelligence/types";
import { applyValidatedScenarioDrivers, type ScenarioDriverInput } from "./scenarios";
import {
  M4_RESEARCH_SECTION_ORDER,
  M4_RESEARCH_SECTION_TITLES,
  type InstitutionalScenarioValuation,
  type InstitutionalSectionContent,
  type M4ClaimClassification,
  type M4ResearchClaim,
  type M4ResearchSectionId,
  type ResearchContext,
  type ResearchEvidenceRegistry,
  type ResearchReportValidationResult,
  type ScenarioCaseKey,
} from "./types";

export interface RawGeminiResearchPayload {
  sections?: Partial<
    Record<
      M4ResearchSectionId,
      {
        summary?: unknown;
        narrative?: unknown;
        keyPoints?: unknown;
        evidenceIds?: unknown;
        limitations?: unknown;
        dataStatus?: unknown;
      }
    >
  >;
  scenarios?: Partial<Record<ScenarioCaseKey, Partial<ScenarioDriverInput>>>;
  additionalLimitations?: unknown;
}

const ALLOWED_CLAIM_KINDS = new Set<M4ClaimClassification>([
  "reported_fact",
  "derived_metric",
  "ai_interpretation",
  "forecast_assumption",
  "unavailable",
]);

function normalizeUrlToken(url: string): string {
  return url.trim().replace(/[),.;:\]]+$/, "");
}

function extractUrls(text: string): string[] {
  const matches = text.match(/https?:\/\/[^\s"'<>()]+/gi) ?? [];
  return matches.map(normalizeUrlToken);
}

function buildValidPeriodTokens(
  context: ResearchContext,
  evidenceRegistry: ResearchEvidenceRegistry
): Set<string> {
  const valid = new Set<string>();
  const addYearVariants = (fy: number | null) => {
    if (!fy || !Number.isFinite(fy)) return;
    valid.add(`FY${fy}`);
    valid.add(`FY${String(fy).slice(-2)}`);
    valid.add(String(fy));
  };

  for (const p of evidenceRegistry.validPeriods) {
    valid.add(p.toUpperCase());
    const m = p.match(/(\d{4})/);
    if (m) addYearVariants(Number(m[1]));
  }
  for (const s of [
    ...context.statements.income,
    ...context.statements.balanceSheet,
    ...context.statements.cashFlow,
  ]) {
    valid.add(s.label.toUpperCase());
    addYearVariants(s.fiscalYear);
    if (s.reportDate) valid.add(s.reportDate.toUpperCase());
  }
  for (const r of context.ratios) {
    if (r.reportingPeriod) valid.add(r.reportingPeriod.toUpperCase());
  }
  valid.add("TTM");
  return valid;
}

export function extractJsonFromModelText(rawText: string): unknown {
  const trimmed = rawText.trim();
  if (!trimmed) {
    throw new Error("Model returned empty output.");
  }
  try {
    return JSON.parse(trimmed);
  } catch {
    const fencedMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
    if (fencedMatch?.[1]) {
      return JSON.parse(fencedMatch[1].trim());
    }
    const firstBrace = trimmed.indexOf("{");
    const lastBrace = trimmed.lastIndexOf("}");
    if (firstBrace >= 0 && lastBrace > firstBrace) {
      return JSON.parse(trimmed.slice(firstBrace, lastBrace + 1));
    }
    throw new Error("Malformed JSON payload from AI research model.");
  }
}

export function validateAndAssembleResearchOutput(params: {
  rawJsonText: string;
  intel: CompanyFinancialIntelligence;
  context: ResearchContext;
  evidenceRegistry: ResearchEvidenceRegistry;
  baselineScenarios: InstitutionalScenarioValuation;
  strictRejectOnUnknownEvidence?: boolean;
}): {
  ok: boolean;
  sections?: Record<M4ResearchSectionId, InstitutionalSectionContent>;
  scenarios?: InstitutionalScenarioValuation;
  limitations: string[];
  validation: ResearchReportValidationResult;
} {
  const {
    rawJsonText,
    intel,
    context,
    evidenceRegistry,
    baselineScenarios,
    strictRejectOnUnknownEvidence = true,
  } = params;

  const errors: string[] = [];
  const warnings: string[] = [];
  const unknownEvidenceIds = new Set<string>();
  const inventedUrls = new Set<string>();
  const periodMismatches = new Set<string>();
  const metricMismatches: string[] = [];
  const allowedUrlSet = new Set(evidenceRegistry.allowedUrls.map(normalizeUrlToken));
  const validPeriods = buildValidPeriodTokens(context, evidenceRegistry);

  let parsed: RawGeminiResearchPayload;
  try {
    const decoded = extractJsonFromModelText(rawJsonText);
    if (!decoded || typeof decoded !== "object" || Array.isArray(decoded)) {
      errors.push("Top-level research response must be a JSON object.");
      return {
        ok: false,
        limitations: [],
        validation: {
          valid: false,
          status: "rejected",
          checkedAt: new Date().toISOString(),
          errors,
          warnings,
          unknownEvidenceIds: [],
          inventedUrls: [],
          periodMismatches: [],
          metricMismatches: [],
          scenarioIssues: [],
          citedEvidenceCount: 0,
          validEvidenceCount: 0,
        },
      };
    }
    parsed = decoded as RawGeminiResearchPayload;
  } catch (err) {
    errors.push(
      err instanceof Error ? err.message : "Invalid JSON returned by research model."
    );
    return {
      ok: false,
      limitations: [],
      validation: {
        valid: false,
        status: "rejected",
        checkedAt: new Date().toISOString(),
        errors,
        warnings,
        unknownEvidenceIds: [],
        inventedUrls: [],
        periodMismatches: [],
        metricMismatches: [],
        scenarioIssues: [],
        citedEvidenceCount: 0,
        validEvidenceCount: 0,
      },
    };
  }

  if (!parsed.sections || typeof parsed.sections !== "object") {
    errors.push("Missing required 'sections' object in research response.");
  }

  const sections = {} as Record<M4ResearchSectionId, InstitutionalSectionContent>;
  let citedEvidenceCount = 0;
  let validEvidenceCount = 0;

  const inspectTextForHallucinations = (
    text: string,
    sectionId: M4ResearchSectionId,
    claimKind?: M4ClaimClassification
  ) => {
    for (const url of extractUrls(text)) {
      if (!allowedUrlSet.has(url)) {
        inventedUrls.add(url);
      }
    }

    // Check currency mismatch (e.g. USD/INR conflation or unrelated ISO codes like EUR/GBP/JPY)
    if (
      context.company.currency === "INR" &&
      /(?:\$\s*\d+(?:\.\d+)?|\b(?:USD|EUR|GBP|JPY)\s+\d)/i.test(text)
    ) {
      metricMismatches.push(
        `Section ${sectionId} mentions foreign currency ('$/USD/EUR/GBP') in an INR-reported company; verify no currency conflation.`
      );
    } else if (
      context.company.currency === "USD" &&
      /(?:₹|\bRs\.?\s*\d+|\bCrore(?:s)?\b|\b(?:INR|EUR|GBP|JPY)\s+\d)/i.test(text)
    ) {
      metricMismatches.push(
        `Section ${sectionId} mentions non-USD currency ('₹/INR/Crores/EUR/GBP') in a USD-reported company.`
      );
    }

    // Check unverified competitor market-share claims (not provided by financial statement APIs)
    if (/\b\d+(?:\.\d+)?%\s+market\s+share\b/i.test(text)) {
      warnings.push(
        `Section ${sectionId} cites a specific market-share percentage that is not verified in ResearchContext.`
      );
    }

    // Check cited fiscal years on factual claims (skip forward projections)
    const isForecastSection =
      sectionId === "bull_base_bear_scenarios" ||
      sectionId === "valuation_analysis" ||
      claimKind === "forecast_assumption";

    if (!isForecastSection && validPeriods.size > 0) {
      const fyMatches = text.toUpperCase().match(/\bFY\s?20\d{2}\b/g) ?? [];
      for (const rawFy of fyMatches) {
        const normalizedFy = rawFy.replace(/\s+/g, "");
        if (!validPeriods.has(normalizedFy)) {
          periodMismatches.add(`${sectionId}: unverified period ${normalizedFy}`);
        }
      }
    }

    // Check prohibited unsupported consensus / guaranteed directives
    if (
      /\b(strong\s+buy|strong\s+sell|guaranteed\s+return|price\s+target\s+of|wall\s+street\s+consensus\s+rating)\b/i.test(
        text
      )
    ) {
      warnings.push(
        `Section ${sectionId} contained prescriptive target/consensus phrasing and should be treated cautiously.`
      );
    }
  };

  for (const sectionId of M4_RESEARCH_SECTION_ORDER) {
    const rawSec = parsed.sections?.[sectionId];
    if (!rawSec || typeof rawSec !== "object") {
      errors.push(`Missing required research section: ${sectionId}`);
      continue;
    }

    const summary = typeof rawSec.summary === "string" ? rawSec.summary.trim() : "";
    const narrative =
      typeof rawSec.narrative === "string" ? rawSec.narrative.trim() : "";
    if (!summary || !narrative) {
      errors.push(`Section '${sectionId}' has empty summary or narrative.`);
    }

    inspectTextForHallucinations(summary, sectionId);
    inspectTextForHallucinations(narrative, sectionId);

    const rawSectionEvidence = Array.isArray(rawSec.evidenceIds)
      ? rawSec.evidenceIds
      : [];
    const validSectionEvidenceIds: string[] = [];
    for (const rawId of rawSectionEvidence) {
      if (typeof rawId !== "string" || !rawId.trim()) continue;
      const cleanId = rawId.trim();
      citedEvidenceCount += 1;
      const evItem = evidenceRegistry.byId[cleanId];
      if (evItem) {
        if (
          evItem.canonicalSymbol &&
          evItem.canonicalSymbol !== context.company.canonicalSymbol
        ) {
          unknownEvidenceIds.add(cleanId);
          continue;
        }
        validEvidenceCount += 1;
        if (!validSectionEvidenceIds.includes(cleanId)) {
          validSectionEvidenceIds.push(cleanId);
        }
      } else {
        unknownEvidenceIds.add(cleanId);
      }
    }

    const rawKeyPoints = Array.isArray(rawSec.keyPoints) ? rawSec.keyPoints : [];
    const keyPoints: M4ResearchClaim[] = [];
    for (const kp of rawKeyPoints) {
      if (!kp || typeof kp !== "object") continue;
      const kpObj = kp as { statement?: unknown; kind?: unknown; evidenceIds?: unknown };
      const statement =
        typeof kpObj.statement === "string" ? kpObj.statement.trim() : "";
      if (!statement) continue;

      const kind: M4ClaimClassification =
        typeof kpObj.kind === "string" &&
        ALLOWED_CLAIM_KINDS.has(kpObj.kind as M4ClaimClassification)
          ? (kpObj.kind as M4ClaimClassification)
          : "ai_interpretation";

      inspectTextForHallucinations(statement, sectionId, kind);

      const kpEvidenceRaw = Array.isArray(kpObj.evidenceIds) ? kpObj.evidenceIds : [];
      const kpValidIds: string[] = [];
      for (const rawId of kpEvidenceRaw) {
        if (typeof rawId !== "string" || !rawId.trim()) continue;
        const cleanId = rawId.trim();
        citedEvidenceCount += 1;
        const evItem = evidenceRegistry.byId[cleanId];
        if (evItem) {
          // Verify evidence belongs strictly to the same canonical company identity
          if (
            evItem.canonicalSymbol &&
            evItem.canonicalSymbol !== context.company.canonicalSymbol
          ) {
            unknownEvidenceIds.add(cleanId);
            continue;
          }
          validEvidenceCount += 1;
          if (!kpValidIds.includes(cleanId)) kpValidIds.push(cleanId);
          if (!validSectionEvidenceIds.includes(cleanId)) {
            validSectionEvidenceIds.push(cleanId);
          }
        } else {
          unknownEvidenceIds.add(cleanId);
        }
      }

      // Semantic / numeric / period consistency checks on cited claims
      if (kpValidIds.length > 0 && kind !== "ai_interpretation" && kind !== "unavailable") {
        const citedItems = kpValidIds
          .map((id) => evidenceRegistry.byId[id])
          .filter(Boolean);

        // 1. Period attribution check when all cited items are statement records for a different FY
        const claimFyMatch = statement.toUpperCase().match(/\bFY\s?(20\d{2})\b/);
        if (claimFyMatch && kind === "reported_fact") {
          const claimedFy = `FY${claimFyMatch[1]}`;
          const stmtCited = citedItems.filter(
            (ev) =>
              ev.domain === "income_statement" ||
              ev.domain === "balance_sheet" ||
              ev.domain === "cash_flow"
          );
          if (
            stmtCited.length > 0 &&
            stmtCited.every(
              (ev) =>
                ev.period.toUpperCase().startsWith("FY") &&
                !ev.period.toUpperCase().includes(claimedFy)
            )
          ) {
            periodMismatches.add(
              `${sectionId}: claim references ${claimedFy} but cites ${stmtCited.map((s) => s.period).join("/")}`
            );
          }
        }

        // 2. Domain consistency check (e.g. balance-sheet-only evidence cited for cash flow or vice versa)
        const onlyBalanceCited =
          citedItems.length > 0 &&
          citedItems.every((ev) => ev.domain === "balance_sheet");
        if (
          onlyBalanceCited &&
          /\b(operating cash flow|free cash flow)\b/i.test(statement)
        ) {
          warnings.push(
            `Section '${sectionId}' claim mentions cash flow metrics while citing only balance-sheet evidence.`
          );
        }

        // 3. Single-ratio numerical alignment check (catches material ratio distortion)
        if (citedItems.length === 1 && citedItems[0]!.domain === "ratio") {
          const evId = citedItems[0]!.evidenceId;
          const ctxRatio = context.ratios.find((r) => r.evidenceId === evId);
          if (ctxRatio && ctxRatio.applicable && ctxRatio.value !== null) {
            if (ctxRatio.format === "pct") {
              const expectedPct = ctxRatio.value * 100;
              const pctNums = Array.from(
                statement.matchAll(/(-?\d+(?:\.\d+)?)\s*%/g)
              ).map((m) => Number(m[1]));
              if (
                pctNums.length > 0 &&
                !pctNums.some((n) => Math.abs(n - expectedPct) <= 1.5)
              ) {
                metricMismatches.push(
                  `Section '${sectionId}' states ${pctNums.map((n) => `${n}%`).join("/")} while cited ${ctxRatio.label} is ${expectedPct.toFixed(2)}%.`
                );
              }
            } else if (ctxRatio.format === "multiple") {
              const expectedMult = ctxRatio.value;
              const multNums = Array.from(
                statement.matchAll(/(-?\d+(?:\.\d+)?)x\b/gi)
              ).map((m) => Number(m[1]));
              if (
                multNums.length > 0 &&
                !multNums.some(
                  (n) =>
                    Math.abs(n - expectedMult) <=
                    Math.max(0.15, Math.abs(expectedMult) * 0.05)
                )
              ) {
                metricMismatches.push(
                  `Section '${sectionId}' states ${multNums.map((n) => `${n}x`).join("/")} while cited ${ctxRatio.label} is ${expectedMult.toFixed(2)}x.`
                );
              }
            }
          }
        }
      }

      let effectiveKind: M4ClaimClassification = kind;
      if (
        (kind === "reported_fact" || kind === "derived_metric") &&
        kpValidIds.length === 0
      ) {
        effectiveKind = "ai_interpretation";
        warnings.push(
          `Downgraded uncited '${kind}' claim in '${sectionId}' to 'ai_interpretation' (no verified evidenceId attached).`
        );
      }

      keyPoints.push({
        statement,
        kind: effectiveKind,
        evidenceIds: kpValidIds,
      });
    }

    const limitations = Array.isArray(rawSec.limitations)
      ? rawSec.limitations
          .filter((l): l is string => typeof l === "string" && l.trim().length > 0)
          .map((l) => l.trim())
      : [];

    const dataStatus =
      rawSec.dataStatus === "complete" ||
      rawSec.dataStatus === "partial" ||
      rawSec.dataStatus === "unavailable"
        ? rawSec.dataStatus
        : context.dataQuality.lowQualityMode
          ? "partial"
          : "complete";

    sections[sectionId] = {
      id: sectionId,
      title: M4_RESEARCH_SECTION_TITLES[sectionId],
      summary,
      narrative,
      keyPoints,
      evidenceIds: validSectionEvidenceIds,
      limitations,
      dataStatus,
    };
  }

  // Reject invented URLs strictly
  if (inventedUrls.size > 0) {
    errors.push(
      `Invented or unverified URL(s) rejected: ${Array.from(inventedUrls).join(", ")}`
    );
  }

  // Reject unknown evidence IDs when strict (prevents spoofed evidence references)
  if (unknownEvidenceIds.size > 0) {
    const msg = `Unknown or fabricated evidence ID(s) cited: ${Array.from(unknownEvidenceIds).join(", ")}`;
    if (strictRejectOnUnknownEvidence) {
      errors.push(msg);
    } else {
      warnings.push(msg);
    }
  }

  // Require at least one verified evidence citation when statements exist
  const hasStatements =
    context.statements.income.length > 0 ||
    context.statements.balanceSheet.length > 0 ||
    context.statements.cashFlow.length > 0;
  if (hasStatements && validEvidenceCount === 0) {
    errors.push(
      "Research output contains zero valid evidence citations despite verified financial statements."
    );
  }

  // Flag period mismatches cleanly when historical periods are unverified
  if (periodMismatches.size > 0) {
    for (const pm of periodMismatches) {
      warnings.push(`Unverified period reference: ${pm}`);
    }
  }

  if (metricMismatches.length > 0) {
    for (const mm of metricMismatches) {
      warnings.push(mm);
    }
  }

  // Reconcile & validate scenarios deterministically
  const scenarioEval = applyValidatedScenarioDrivers(
    baselineScenarios,
    intel,
    parsed.scenarios ?? {}
  );
  for (const sIssue of scenarioEval.issues) {
    warnings.push(sIssue);
  }

  // Inspect scenario prose for invented URLs too
  for (const c of Object.values(scenarioEval.scenarios.cases)) {
    for (const url of extractUrls(`${c.thesis} ${c.keyAssumptions.join(" ")}`)) {
      if (!allowedUrlSet.has(url)) {
        inventedUrls.add(url);
        errors.push(`Invented URL in scenario commentary: ${url}`);
      }
    }
  }

  // Flag low-quality / incomplete disclosures
  if (context.dataQuality.lowQualityMode) {
    warnings.push(
      `Low Data Quality Score (${context.dataQuality.overallScore}/100, Grade ${context.dataQuality.grade}): interpret conclusions cautiously.`
    );
  }
  if (!context.compatibility.compatible) {
    warnings.push(...context.compatibility.notes);
  }

  const additionalLimitations = Array.isArray(parsed.additionalLimitations)
    ? parsed.additionalLimitations
        .filter((x): x is string => typeof x === "string" && x.trim().length > 0)
        .map((x) => x.trim())
    : [];

  const combinedLimitations = Array.from(
    new Set([
      ...context.dataQuality.warnings,
      ...context.dataQuality.errors,
      ...(scenarioEval.scenarios.unavailableReason
        ? [scenarioEval.scenarios.unavailableReason]
        : []),
      ...additionalLimitations,
    ])
  );

  const valid = errors.length === 0;
  const validation: ResearchReportValidationResult = {
    valid,
    status: !valid
      ? "rejected"
      : warnings.length > 0
        ? "verified_with_warnings"
        : "verified",
    checkedAt: new Date().toISOString(),
    errors,
    warnings: Array.from(new Set(warnings)),
    unknownEvidenceIds: Array.from(unknownEvidenceIds),
    inventedUrls: Array.from(inventedUrls),
    periodMismatches: Array.from(periodMismatches),
    metricMismatches,
    scenarioIssues: scenarioEval.issues,
    citedEvidenceCount,
    validEvidenceCount,
  };

  return {
    ok: valid,
    sections: valid ? sections : undefined,
    scenarios: valid ? scenarioEval.scenarios : undefined,
    limitations: combinedLimitations,
    validation,
  };
}
