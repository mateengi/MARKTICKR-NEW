import { NextResponse } from "next/server";
import {
  isValidSymbolParam,
  parseFinancialParams,
} from "@/lib/financialIntelligence/apiHelper";
import { parseCompanyIdentifier } from "@/lib/financialIntelligence/identity";
import type { getCompanyFinancialIntelligence } from "@/lib/financialIntelligence/orchestrator";
import type { HistoryRange, StatementPeriodType } from "@/lib/financialIntelligence/types";
import {
  estimateWorstCaseAiTokens,
  issueVerifiedCacheProof,
  reconcileAiBudget,
  reserveAiBudget,
  type AiBudgetReservation,
} from "@/lib/security/aiBudget";
import {
  SECURITY_RATE_LIMIT_POLICIES,
  type RateLimitCheckOptions,
} from "@/lib/security/rateLimit";
import {
  applyRateLimitHeaders,
  extractTrustedClientIp,
  guardEndpointRateLimit,
  redactSensitiveText,
  requireAdminAuth,
} from "@/lib/security/routeGuard";
import { getResearchGeminiConfig } from "./config";
import {
  buildLatestResearchPointerKey,
  createDefaultGeminiRunner,
  createDefaultResearchCacheStore,
  generateInstitutionalResearchDetailed,
  InstitutionalResearchError,
  prepareResearchInputs,
  type GeminiRunnerFn,
  type ResearchCacheStore,
} from "./orchestrator";
import { INSTITUTIONAL_RESEARCH_SYSTEM_PROMPT } from "./promptBuilder";
import type { ResearchHorizon } from "./types";

const MAX_BODY_BYTES = 8192;
const ALLOWED_PERIODS = new Set<StatementPeriodType>(["annual", "quarterly", "ttm"]);
const ALLOWED_RANGES = new Set<HistoryRange>(["5y", "10y"]);
const ALLOWED_HORIZONS = new Set<ResearchHorizon>(["quarterly", "1y", "3y", "5y"]);

export interface ResearchRouteDependencies {
  getIntelligence?: typeof getCompanyFinancialIntelligence;
  geminiRunner?: GeminiRunnerFn;
  cacheStore?: ResearchCacheStore;
  reserveBudget?: typeof reserveAiBudget;
  reconcileBudget?: typeof reconcileAiBudget;
  evaluateRateLimit?: RateLimitCheckOptions["evaluateDistributed"];
}

function noStoreJson(
  payload: Record<string, unknown>,
  status: number,
  rateLimitHeaders?: HeadersInit
): NextResponse {
  const res = NextResponse.json(payload, {
    status,
    headers: { "Cache-Control": "no-store" },
  });
  return rateLimitHeaders ? applyRateLimitHeaders(res, rateLimitHeaders) : res;
}

export async function handleInstitutionalResearchPost(
  request: Request,
  rawSymbol: string,
  deps: ResearchRouteDependencies = {}
): Promise<NextResponse> {
  const symbol = decodeURIComponent(rawSymbol || "").trim().toUpperCase();
  if (!isValidSymbolParam(symbol)) {
    return noStoreJson(
      { ok: false, error: "Invalid stock symbol.", code: "INVALID_SYMBOL" },
      400
    );
  }

  let parsedBody: Record<string, unknown> = {};
  try {
    const rawText = await request.text();
    if (rawText.length > MAX_BODY_BYTES) {
      return noStoreJson(
        { ok: false, error: "Request payload too large.", code: "PAYLOAD_TOO_LARGE" },
        413
      );
    }
    if (rawText.trim().length > 0) {
      const json = JSON.parse(rawText);
      if (!json || typeof json !== "object" || Array.isArray(json)) {
        return noStoreJson(
          { ok: false, error: "Request body must be a JSON object.", code: "INVALID_BODY" },
          400
        );
      }
      parsedBody = json as Record<string, unknown>;
    }
  } catch {
    return noStoreJson(
      { ok: false, error: "Malformed JSON request body.", code: "INVALID_JSON" },
      400
    );
  }

  const parsedQuery = parseFinancialParams(request.url);

  if (
    parsedBody.period !== undefined &&
    (typeof parsedBody.period !== "string" ||
      !ALLOWED_PERIODS.has(parsedBody.period as StatementPeriodType))
  ) {
    return noStoreJson(
      { ok: false, error: "Invalid period parameter.", code: "INVALID_PERIOD" },
      400
    );
  }
  if (
    parsedBody.range !== undefined &&
    (typeof parsedBody.range !== "string" ||
      !ALLOWED_RANGES.has(parsedBody.range as HistoryRange))
  ) {
    return noStoreJson(
      { ok: false, error: "Invalid range parameter.", code: "INVALID_RANGE" },
      400
    );
  }
  if (
    parsedBody.horizon !== undefined &&
    (typeof parsedBody.horizon !== "string" ||
      !ALLOWED_HORIZONS.has(parsedBody.horizon as ResearchHorizon))
  ) {
    return noStoreJson(
      { ok: false, error: "Invalid horizon parameter.", code: "INVALID_HORIZON" },
      400
    );
  }

  const periodMode: StatementPeriodType =
    typeof parsedBody.period === "string"
      ? (parsedBody.period as StatementPeriodType)
      : parsedQuery.periodMode;
  const range: HistoryRange =
    typeof parsedBody.range === "string"
      ? (parsedBody.range as HistoryRange)
      : parsedQuery.range;
  const horizon: ResearchHorizon =
    typeof parsedBody.horizon === "string"
      ? (parsedBody.horizon as ResearchHorizon)
      : "3y";
  const refresh = parsedBody.refresh === true || parsedQuery.refresh;

  const ipResult = extractTrustedClientIp(request);
  if (!ipResult.ok) {
    ipResult.response.headers.set("Cache-Control", "no-store");
    return ipResult.response;
  }

  if (refresh) {
    const admin = requireAdminAuth(request);
    if (!admin.ok) return admin.response;
  }

  const cfg = getResearchGeminiConfig();
  const cacheStore =
    deps.cacheStore ?? createDefaultResearchCacheStore(cfg.cacheMaxEntries);
  const reserveFn = deps.reserveBudget ?? reserveAiBudget;
  const reconcileFn = deps.reconcileBudget ?? reconcileAiBudget;

  const parsedIdentity = parseCompanyIdentifier(symbol);
  const latestKey = buildLatestResearchPointerKey({
    canonicalSymbol: parsedIdentity.canonicalId,
    periodMode,
    range,
    horizon,
    promptVersion: cfg.promptVersion,
  });

  // Fast verified cached read path before expensive external fetches or Gemini calls
  const expectedKeyPrefix = `mtk:fi:research:v1:${parsedIdentity.canonicalId}:${periodMode}:${range}:${horizon}:${cfg.promptVersion}:`;
  const cachedEntry = !refresh ? await cacheStore.get(latestKey) : null;
  const matchesScope = Boolean(
    cachedEntry &&
      cachedEntry.report &&
      (parsedIdentity.explicitExchange
        ? cachedEntry.cacheKey.startsWith(expectedKeyPrefix)
        : cachedEntry.report.periodMode === periodMode &&
          cachedEntry.report.range === range &&
          cachedEntry.report.horizon === horizon &&
          cachedEntry.report.promptVersion === cfg.promptVersion &&
          cachedEntry.report.company.displayTicker === parsedIdentity.displayTicker)
  );
  const isPointerCacheHit = Boolean(
    cachedEntry && cachedEntry.expiresAt > Date.now() && matchesScope
  );

  if (isPointerCacheHit && cachedEntry) {
    const cacheProof = issueVerifiedCacheProof(
      cachedEntry.cacheKey,
      cachedEntry.expiresAt
    );

    if (cacheProof) {
      const cachedRl = await guardEndpointRateLimit(request, {
        rules: [...SECURITY_RATE_LIMIT_POLICIES.researchCached],
        cacheProof,
        expectedCacheKey: cachedEntry.cacheKey,
        clientIp: ipResult.clientIp,
        evaluateDistributed: deps.evaluateRateLimit,
        customMessage:
          "Institutional research rate limit exceeded. Please try again shortly.",
      });
      if (!cachedRl.ok) return cachedRl.response;

      const budgetCheck = await reserveFn({
        cacheProof,
        expectedCacheKey: cachedEntry.cacheKey,
        estimatedInputTokens: 1,
        estimatedOutputTokens: 1,
      });

      if (!budgetCheck.allowed) {
        return noStoreJson(
          {
            ok: false,
            error: "Institutional AI research is temporarily unavailable.",
            code: "RESEARCH_RESTRICTED",
          },
          503,
          cachedRl.headers
        );
      }

      return noStoreJson(
        {
          ok: true,
          cached: true,
          report: {
            ...cachedEntry.report,
            cached: true,
          },
        },
        200,
        cachedRl.headers
      );
    }
  }

  // Uncached path: enforce uncached AI rate limit BEFORE calling external providers or Gemini
  const uncachedRl = await guardEndpointRateLimit(request, {
    rules: [...SECURITY_RATE_LIMIT_POLICIES.researchUncached],
    clientIp: ipResult.clientIp,
    evaluateDistributed: deps.evaluateRateLimit,
    customMessage:
      "Institutional research rate limit exceeded. Please wait before generating another report.",
  });
  if (!uncachedRl.ok) return uncachedRl.response;

  const geminiApiKey = process.env.GEMINI_API_KEY?.trim() || "";
  if (!deps.geminiRunner && !geminiApiKey) {
    return noStoreJson(
      {
        ok: false,
        error: "Institutional AI Research service is not configured.",
        code: "UNCONFIGURED",
      },
      503,
      uncachedRl.headers
    );
  }

  let prepared;
  try {
    prepared = await prepareResearchInputs({
      symbol,
      periodMode,
      range,
      horizon,
      bypassCache: refresh,
      getIntelligence: deps.getIntelligence,
    });
  } catch (err) {
    if (err instanceof InstitutionalResearchError) {
      return noStoreJson(
        { ok: false, error: err.message, code: err.code },
        err.status,
        uncachedRl.headers
      );
    }
    console.error(
      JSON.stringify({
        ts: new Date().toISOString(),
        event: "research_prepare_failed",
        symbol: parsedIdentity.canonicalId,
        detail: redactSensitiveText(
          err instanceof Error ? err.message : String(err)
        ).slice(0, 240),
      })
    );
    return noStoreJson(
      {
        ok: false,
        error: "Unable to load verified financial statements for research.",
        code: "STATEMENT_FETCH_FAILED",
      },
      502,
      uncachedRl.headers
    );
  }

  // Check exact contextHash cache hit if pointer missed cleanly (still free of Gemini spend)
  if (!refresh) {
    const exactHit = await cacheStore.get(prepared.cacheKey);
    if (exactHit && exactHit.expiresAt > Date.now() && exactHit.report) {
      const exactProof = issueVerifiedCacheProof(
        prepared.cacheKey,
        exactHit.expiresAt
      );
      if (exactProof) {
        const budgetCheck = await reserveFn({
          cacheProof: exactProof,
          expectedCacheKey: prepared.cacheKey,
          estimatedInputTokens: 1,
          estimatedOutputTokens: 1,
        });
        if (!budgetCheck.allowed) {
          return noStoreJson(
            {
              ok: false,
              error: "Institutional AI research is temporarily unavailable.",
              code: "RESEARCH_RESTRICTED",
            },
            503,
            uncachedRl.headers
          );
        }
        return noStoreJson(
          {
            ok: true,
            cached: true,
            report: {
              ...exactHit.report,
              cached: true,
            },
          },
          200,
          uncachedRl.headers
        );
      }
    }
  }

  const tokenEstimate = estimateWorstCaseAiTokens({
    promptText: `${INSTITUTIONAL_RESEARCH_SYSTEM_PROMPT}\n${prepared.prompt}`,
    // Accounts for structured JSON responseSchema definition and denser JSON tokenization
    systemOverheadTokens: 2800,
    maxOutputTokens: cfg.maxOutputTokens,
  });

  const budgetCheck = await reserveFn({
    estimatedInputTokens: tokenEstimate.inputTokens,
    estimatedOutputTokens: tokenEstimate.outputTokens,
  });

  if (!budgetCheck.allowed || !budgetCheck.reservation) {
    const isQuota =
      budgetCheck.reason === "daily_request_budget_exceeded" ||
      budgetCheck.reason === "daily_token_budget_exceeded" ||
      budgetCheck.reason === "daily_cost_budget_exceeded";

    return noStoreJson(
      {
        ok: false,
        error:
          budgetCheck.reason === "kill_switch_active"
            ? "Institutional AI Research is temporarily paused."
            : budgetCheck.reason === "redis_unavailable_uncached_restricted"
              ? "AI protection is temporarily strict. Please try again later."
              : "Daily AI research budget reached. Please retry later.",
        code: budgetCheck.reason ?? "BUDGET_RESTRICTED",
      },
      isQuota ? 429 : 503,
      uncachedRl.headers
    );
  }

  const reservation: AiBudgetReservation = budgetCheck.reservation;
  let settled = false;
  const settleOnce = async (params: {
    outcome: "completed" | "failed" | "timeout" | "cancelled";
    actualInputTokens?: number;
    actualOutputTokens?: number;
  }) => {
    if (settled) return;
    settled = true;
    try {
      await reconcileFn(reservation, params);
    } catch (err) {
      console.error(
        JSON.stringify({
          ts: new Date().toISOString(),
          event: "research_budget_reconcile_failed",
          detail: redactSensitiveText(
            err instanceof Error ? err.message : String(err)
          ).slice(0, 200),
        })
      );
    }
  };

  try {
    const runner = deps.geminiRunner ?? createDefaultGeminiRunner(geminiApiKey);
    const { report, deduplicated } = await generateInstitutionalResearchDetailed({
      prepared,
      geminiRunner: runner,
      cacheStore,
      signal: request.signal,
    });

    if (deduplicated) {
      // Release unused duplicate reservation cleanly without double-charging Gemini budget
      await settleOnce({
        outcome: "cancelled",
        actualInputTokens: 0,
        actualOutputTokens: 0,
      });
    } else {
      await settleOnce({
        outcome: "completed",
        actualInputTokens: report.usage.inputTokens ?? undefined,
        actualOutputTokens: report.usage.outputTokens ?? undefined,
      });
    }

    return noStoreJson(
      {
        ok: true,
        cached: deduplicated,
        report: deduplicated ? { ...report, cached: true } : report,
      },
      200,
      uncachedRl.headers
    );
  } catch (err) {
    const resErr = err instanceof InstitutionalResearchError ? err : null;
    const outcome =
      resErr?.code === "CANCELLED" || request.signal.aborted
        ? "cancelled"
        : resErr?.code === "TIMEOUT"
          ? "timeout"
          : "failed";

    const conservativeOut =
      resErr?.outputTokens !== undefined
        ? resErr.outputTokens
        : resErr?.partialOutputGenerated && resErr.partialTextChars > 0
          ? Math.max(1, Math.ceil(resErr.partialTextChars / 4))
          : 0;

    await settleOnce({
      outcome,
      actualInputTokens: resErr?.inputTokens,
      actualOutputTokens: conservativeOut,
    });

    console.error(
      JSON.stringify({
        ts: new Date().toISOString(),
        event: "research_generation_error",
        symbol: prepared.canonicalSymbol,
        code: resErr?.code ?? "UPSTREAM_FAILED",
        detail: redactSensitiveText(
          err instanceof Error ? err.message : String(err)
        ).slice(0, 240),
      })
    );

    const status = resErr ? resErr.status : 502;
    const clientMessage =
      resErr?.code === "TIMEOUT"
        ? "Institutional research generation timed out. Please retry."
        : resErr?.code === "QUOTA_EXCEEDED"
          ? "AI research capacity limit reached. Please try again shortly."
          : resErr?.code === "VALIDATION_REJECTED"
            ? "Generated research failed factual grounding checks. Please retry."
            : resErr?.code === "CANCELLED"
              ? "Institutional research request was cancelled."
              : "Institutional AI research is temporarily unavailable.";

    return noStoreJson(
      {
        ok: false,
        error: clientMessage,
        code: resErr?.code ?? "UPSTREAM_FAILED",
      },
      status === 499 ? 499 : status,
      uncachedRl.headers
    );
  }
}
