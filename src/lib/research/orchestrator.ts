import { GoogleGenAI, type GenerateContentResponseUsageMetadata } from "@google/genai";
import { getCompanyFinancialIntelligence } from "@/lib/financialIntelligence/orchestrator";
import { buildCanonicalId, parseCompanyIdentifier } from "@/lib/financialIntelligence/identity";
import type {
  CompanyFinancialIntelligence,
  HistoryRange,
  StatementPeriodType,
} from "@/lib/financialIntelligence/types";
import { getUpstashRedis } from "@/lib/security/redis";
import { redactSensitiveText } from "@/lib/security/routeGuard";
import { getResearchGeminiConfig, RESEARCH_ENGINE_VERSION } from "./config";
import { buildResearchContext } from "./contextBuilder";
import { buildResearchEvidenceRegistry } from "./evidence";
import {
  buildInstitutionalResearchPrompt,
  INSTITUTIONAL_RESEARCH_RESPONSE_SCHEMA,
  INSTITUTIONAL_RESEARCH_SYSTEM_PROMPT,
} from "./promptBuilder";
import { buildBaselineScenarios } from "./scenarios";
import {
  M4_RESEARCH_SECTION_ORDER,
  type InstitutionalResearchReport,
  type InstitutionalScenarioValuation,
  type ResearchContext,
  type ResearchEvidenceRegistry,
  type ResearchHorizon,
} from "./types";
import { validateAndAssembleResearchOutput } from "./validation";

export class InstitutionalResearchError extends Error {
  readonly code:
    | "INVALID_SYMBOL"
    | "NO_FINANCIAL_STATEMENTS"
    | "UNCONFIGURED"
    | "TIMEOUT"
    | "CANCELLED"
    | "QUOTA_EXCEEDED"
    | "VALIDATION_REJECTED"
    | "UPSTREAM_FAILED";
  readonly status: number;
  readonly partialOutputGenerated: boolean;
  readonly partialTextChars: number;
  readonly inputTokens?: number;
  readonly outputTokens?: number;

  constructor(params: {
    code: InstitutionalResearchError["code"];
    message: string;
    status: number;
    partialOutputGenerated?: boolean;
    partialTextChars?: number;
    inputTokens?: number;
    outputTokens?: number;
  }) {
    super(params.message);
    this.name = "InstitutionalResearchError";
    this.code = params.code;
    this.status = params.status;
    this.partialOutputGenerated = Boolean(params.partialOutputGenerated);
    this.partialTextChars = params.partialTextChars ?? 0;
    this.inputTokens = params.inputTokens;
    this.outputTokens = params.outputTokens;
  }
}

export interface GeminiExecutionInput {
  model: string;
  systemInstruction: string;
  prompt: string;
  temperature: number;
  maxOutputTokens: number;
  signal: AbortSignal;
}

export interface GeminiExecutionOutput {
  text: string;
  model: string;
  inputTokens?: number;
  outputTokens?: number;
}

export type GeminiRunnerFn = (
  input: GeminiExecutionInput
) => Promise<GeminiExecutionOutput>;

export interface ResearchCacheEntry {
  cacheKey: string;
  report: InstitutionalResearchReport;
  expiresAt: number;
}

export interface ResearchCacheStore {
  get: (key: string) => Promise<ResearchCacheEntry | null>;
  set: (
    key: string,
    value: ResearchCacheEntry,
    ttlMs: number,
    latestPointerKeys?: string | string[]
  ) => Promise<void>;
}

const MEMORY_RESEARCH_CACHE = new Map<string, ResearchCacheEntry>();
const INFLIGHT_RESEARCH = new Map<string, Promise<InstitutionalResearchReport>>();

let cachedAiClient: { apiKey: string; client: GoogleGenAI } | null = null;

function getAiClient(apiKey: string): GoogleGenAI {
  if (!cachedAiClient || cachedAiClient.apiKey !== apiKey) {
    cachedAiClient = { apiKey, client: new GoogleGenAI({ apiKey }) };
  }
  return cachedAiClient.client;
}

function extractUsageTokens(
  meta: GenerateContentResponseUsageMetadata | undefined
): { inputTokens?: number; outputTokens?: number } {
  if (!meta) return {};
  const prompt =
    typeof meta.promptTokenCount === "number"
      ? Math.floor(meta.promptTokenCount)
      : undefined;
  const candidates =
    typeof meta.candidatesTokenCount === "number"
      ? Math.floor(meta.candidatesTokenCount)
      : undefined;
  const thoughts =
    typeof meta.thoughtsTokenCount === "number"
      ? Math.floor(meta.thoughtsTokenCount)
      : 0;
  if (prompt !== undefined && candidates !== undefined) {
    return { inputTokens: prompt, outputTokens: candidates + thoughts };
  }
  return {};
}

export function isQuotaOrRateLimitError(err: unknown): boolean {
  if (typeof err === "object" && err !== null) {
    const rec = err as { status?: unknown; code?: unknown; message?: unknown };
    if (rec.status === 429 || rec.code === 429) return true;
    const msg = String(rec.message || "");
    if (/\b429\b|RESOURCE_EXHAUSTED|quota/i.test(msg)) return true;
  }
  if (err instanceof Error && /\b429\b|RESOURCE_EXHAUSTED|quota/i.test(err.message)) {
    return true;
  }
  return false;
}

export function isAbortOrTimeoutError(err: unknown): {
  isAbort: boolean;
  isTimeout: boolean;
} {
  if (err instanceof DOMException) {
    return {
      isAbort: err.name === "AbortError" || err.name === "TimeoutError",
      isTimeout: err.name === "TimeoutError",
    };
  }
  if (err instanceof Error) {
    const isTimeout =
      err.name === "TimeoutError" || /timeout/i.test(err.message);
    const isAbort =
      isTimeout || err.name === "AbortError" || /aborted/i.test(err.message);
    return { isAbort, isTimeout };
  }
  return { isAbort: false, isTimeout: false };
}

export function resetResearchOrchestratorCachesForTests(): void {
  MEMORY_RESEARCH_CACHE.clear();
  INFLIGHT_RESEARCH.clear();
}

export function buildResearchCacheKey(params: {
  canonicalSymbol: string;
  periodMode: StatementPeriodType;
  range: HistoryRange;
  horizon: ResearchHorizon;
  promptVersion: string;
  contextHash: string;
}): string {
  return `mtk:fi:research:v1:${params.canonicalSymbol}:${params.periodMode}:${params.range}:${params.horizon}:${params.promptVersion}:${params.contextHash}`;
}

export function buildLatestResearchPointerKey(params: {
  canonicalSymbol: string;
  periodMode: StatementPeriodType;
  range: HistoryRange;
  horizon: ResearchHorizon;
  promptVersion: string;
}): string {
  return `mtk:fi:research:latest:v1:${params.canonicalSymbol}:${params.periodMode}:${params.range}:${params.horizon}:${params.promptVersion}`;
}

export function createDefaultResearchCacheStore(
  maxMemoryEntries = 60
): ResearchCacheStore {
  return {
    async get(key) {
      const mem = MEMORY_RESEARCH_CACHE.get(key);
      if (mem && mem.expiresAt > Date.now()) {
        return mem;
      }
      if (mem) {
        MEMORY_RESEARCH_CACHE.delete(key);
      }

      const redis = getUpstashRedis();
      if (!redis) return null;
      try {
        const stored = await redis.get<ResearchCacheEntry>(key);
        if (stored && stored.expiresAt > Date.now() && stored.report && stored.cacheKey) {
          MEMORY_RESEARCH_CACHE.set(key, stored);
          return stored;
        }
      } catch (err) {
        console.warn(
          JSON.stringify({
            ts: new Date().toISOString(),
            event: "research_cache_read_failed",
            detail: redactSensitiveText(
              err instanceof Error ? err.message : String(err)
            ).slice(0, 180),
          })
        );
      }
      return null;
    },

    async set(key, value, ttlMs, latestPointerKeys) {
      const putMem = (k: string) => {
        if (MEMORY_RESEARCH_CACHE.size >= maxMemoryEntries) {
          const oldestKey = MEMORY_RESEARCH_CACHE.keys().next().value;
          if (oldestKey) MEMORY_RESEARCH_CACHE.delete(oldestKey);
        }
        MEMORY_RESEARCH_CACHE.set(k, value);
      };

      const pointers = Array.isArray(latestPointerKeys)
        ? latestPointerKeys
        : latestPointerKeys
          ? [latestPointerKeys]
          : [];

      putMem(key);
      for (const pk of pointers) putMem(pk);

      const redis = getUpstashRedis();
      if (!redis) return;
      const exSec = Math.max(60, Math.ceil(ttlMs / 1000));
      try {
        await redis.set(key, value, { ex: exSec });
        for (const pk of pointers) {
          await redis.set(pk, value, { ex: exSec });
        }
      } catch (err) {
        console.warn(
          JSON.stringify({
            ts: new Date().toISOString(),
            event: "research_cache_write_failed",
            detail: redactSensitiveText(
              err instanceof Error ? err.message : String(err)
            ).slice(0, 180),
          })
        );
      }
    },
  };
}

export function createDefaultGeminiRunner(apiKey: string): GeminiRunnerFn {
  const cfg = getResearchGeminiConfig();
  return async (input) => {
    const ai = getAiClient(apiKey);
    const supportsThinkingLevel = /^gemini-3/i.test(input.model);
    const response = await ai.models.generateContent({
      model: input.model,
      contents: input.prompt,
      config: {
        systemInstruction: input.systemInstruction,
        temperature: input.temperature,
        maxOutputTokens: input.maxOutputTokens,
        ...(supportsThinkingLevel
          ? { thinkingConfig: { thinkingLevel: cfg.thinkingLevel } }
          : {}),
        responseMimeType: "application/json",
        responseSchema: INSTITUTIONAL_RESEARCH_RESPONSE_SCHEMA,
        abortSignal: input.signal,
      },
    });
    const text = (response.text || "").trim();
    const usage = extractUsageTokens(response.usageMetadata);
    return {
      text,
      model: input.model,
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
    };
  };
}

export interface PreparedResearchInputs {
  canonicalSymbol: string;
  requestedSymbolKey: string;
  requestedExplicitExchange: boolean;
  intel: CompanyFinancialIntelligence;
  evidenceRegistry: ReturnType<typeof buildResearchEvidenceRegistry>;
  baselineScenarios: InstitutionalScenarioValuation;
  context: ResearchContext;
  prompt: string;
  cacheKey: string;
}

export async function prepareResearchInputs(params: {
  symbol: string;
  periodMode?: StatementPeriodType;
  range?: HistoryRange;
  horizon?: ResearchHorizon;
  bypassCache?: boolean;
  getIntelligence?: typeof getCompanyFinancialIntelligence;
}): Promise<PreparedResearchInputs> {
  const periodMode: StatementPeriodType = params.periodMode ?? "annual";
  const range: HistoryRange = params.range ?? "5y";
  const horizon: ResearchHorizon = params.horizon ?? "3y";
  const cfg = getResearchGeminiConfig();
  const parsed = parseCompanyIdentifier(params.symbol);
  const fetcher = params.getIntelligence ?? getCompanyFinancialIntelligence;

  const intel = await fetcher(params.symbol, {
    periodMode,
    range,
    bypassCache: Boolean(params.bypassCache),
  });

  if (
    intel.incomeStatements.length === 0 &&
    intel.balanceSheets.length === 0 &&
    intel.cashFlows.length === 0
  ) {
    throw new InstitutionalResearchError({
      code: "NO_FINANCIAL_STATEMENTS",
      message: `No verified financial statements found for ${parsed.canonicalId}; institutional research cannot run without factual filings.`,
      status: 404,
    });
  }

  const canonicalSymbol =
    intel.overview.canonicalId ||
    buildCanonicalId({
      exchange: intel.overview.exchange,
      symbol: intel.overview.symbol,
      displayTicker: intel.overview.displayTicker,
      bseCode: intel.overview.bseCode,
    });

  const evidenceRegistry = buildResearchEvidenceRegistry(intel);
  const baselineScenarios = buildBaselineScenarios(intel);
  const context = buildResearchContext(intel, evidenceRegistry, { horizon });
  const prompt = buildInstitutionalResearchPrompt({
    context,
    evidenceRegistry,
    baselineScenarios,
  });

  const cacheKey = buildResearchCacheKey({
    canonicalSymbol,
    periodMode,
    range,
    horizon,
    promptVersion: cfg.promptVersion,
    contextHash: context.contextHash,
  });

  return {
    canonicalSymbol,
    requestedSymbolKey: parsed.canonicalId,
    requestedExplicitExchange: parsed.explicitExchange,
    intel,
    evidenceRegistry,
    baselineScenarios,
    context,
    prompt,
    cacheKey,
  };
}

export async function generateInstitutionalResearchDetailed(params: {
  prepared: PreparedResearchInputs;
  geminiRunner: GeminiRunnerFn;
  cacheStore?: ResearchCacheStore;
  signal?: AbortSignal;
}): Promise<{ report: InstitutionalResearchReport; deduplicated: boolean }> {
  const { prepared, geminiRunner, signal } = params;
  const cfg = getResearchGeminiConfig();
  const cacheStore =
    params.cacheStore ?? createDefaultResearchCacheStore(cfg.cacheMaxEntries);

  const dedupeKey = prepared.cacheKey;
  const existingFlight = INFLIGHT_RESEARCH.get(dedupeKey);
  if (existingFlight) {
    try {
      const report = await existingFlight;
      return { report, deduplicated: true };
    } catch (err) {
      // Only fall through if the leading flight was cancelled by its client
      if (
        !(err instanceof InstitutionalResearchError && err.code === "CANCELLED") ||
        signal?.aborted
      ) {
        throw err;
      }
    }
  }

  const runPromise = (async (): Promise<InstitutionalResearchReport> => {
    const startMs = Date.now();
    const controller = new AbortController();
    const onAbort = () => controller.abort(signal?.reason);
    if (signal) {
      if (signal.aborted) {
        throw new InstitutionalResearchError({
          code: "CANCELLED",
          message: "Institutional research request was cancelled.",
          status: 499,
        });
      }
      signal.addEventListener("abort", onAbort, { once: true });
    }
    const timer = setTimeout(
      () => controller.abort(new DOMException("Timeout", "TimeoutError")),
      cfg.timeoutMs
    );

    let totalInputTokens = 0;
    let totalOutputTokens = 0;
    let sawTokens = false;
    let lastTextChars = 0;

    try {
      const modelsToTry = [cfg.primaryModel];
      let lastError: unknown = null;
      let validResult: ReturnType<typeof validateAndAssembleResearchOutput> | null =
        null;
      let successfulModel: string = cfg.primaryModel;

      for (let attempt = 0; attempt <= cfg.maxRetries; attempt++) {
        const model =
          attempt === 0 ? modelsToTry[0]! : cfg.fallbackModel || cfg.primaryModel;
        try {
          const out = await geminiRunner({
            model,
            systemInstruction: INSTITUTIONAL_RESEARCH_SYSTEM_PROMPT,
            prompt: prepared.prompt,
            temperature: cfg.temperature,
            maxOutputTokens: cfg.maxOutputTokens,
            signal: controller.signal,
          });

          lastTextChars = Math.max(lastTextChars, out.text.length);
          if (typeof out.inputTokens === "number") {
            totalInputTokens += out.inputTokens;
            sawTokens = true;
          }
          if (typeof out.outputTokens === "number") {
            totalOutputTokens += out.outputTokens;
            sawTokens = true;
          }

          const assembled = validateAndAssembleResearchOutput({
            rawJsonText: out.text,
            intel: prepared.intel,
            context: prepared.context,
            evidenceRegistry: prepared.evidenceRegistry,
            baselineScenarios: prepared.baselineScenarios,
            strictRejectOnUnknownEvidence: true,
          });

          if (assembled.ok && assembled.sections && assembled.scenarios) {
            validResult = assembled;
            successfulModel = out.model || model;
            break;
          }

          lastError = new InstitutionalResearchError({
            code: "VALIDATION_REJECTED",
            message:
              assembled.validation.errors[0] ||
              "Generated research report failed evidence & accuracy verification.",
            status: 502,
            partialOutputGenerated: out.text.length > 0,
            partialTextChars: out.text.length,
            inputTokens: sawTokens ? totalInputTokens : undefined,
            outputTokens: sawTokens ? totalOutputTokens : undefined,
          });

          console.warn(
            JSON.stringify({
              ts: new Date().toISOString(),
              event: "research_validation_rejected",
              symbol: prepared.canonicalSymbol,
              attempt: attempt + 1,
              model,
              errors: assembled.validation.errors.slice(0, 3),
            })
          );
        } catch (err) {
          lastError = err;
          console.warn(
            JSON.stringify({
              ts: new Date().toISOString(),
              event: "research_model_attempt_failed",
              symbol: prepared.canonicalSymbol,
              attempt: attempt + 1,
              model,
              detail: redactSensitiveText(
                err instanceof Error ? `${err.name}: ${err.message}` : String(err)
              ).slice(0, 200),
            })
          );
          if (signal?.aborted) break;
          const abortInfo = isAbortOrTimeoutError(err);
          if (abortInfo.isAbort) break;
          if (isQuotaOrRateLimitError(err)) break;
        }
      }

      if (!validResult || !validResult.sections || !validResult.scenarios) {
        if (lastError instanceof InstitutionalResearchError) {
          throw lastError;
        }
        const abortInfo = isAbortOrTimeoutError(lastError);
        if (signal?.aborted) {
          throw new InstitutionalResearchError({
            code: "CANCELLED",
            message: "Institutional research request was cancelled.",
            status: 499,
            partialOutputGenerated: lastTextChars > 0,
            partialTextChars: lastTextChars,
            inputTokens: sawTokens ? totalInputTokens : undefined,
            outputTokens: sawTokens ? totalOutputTokens : undefined,
          });
        }
        if (abortInfo.isAbort || abortInfo.isTimeout) {
          throw new InstitutionalResearchError({
            code: "TIMEOUT",
            message: "Institutional research generation timed out.",
            status: 504,
            partialOutputGenerated: lastTextChars > 0,
            partialTextChars: lastTextChars,
            inputTokens: sawTokens ? totalInputTokens : undefined,
            outputTokens: sawTokens ? totalOutputTokens : undefined,
          });
        }
        if (isQuotaOrRateLimitError(lastError)) {
          throw new InstitutionalResearchError({
            code: "QUOTA_EXCEEDED",
            message: "Gemini API quota temporarily exhausted.",
            status: 429,
            partialOutputGenerated: lastTextChars > 0,
            partialTextChars: lastTextChars,
            inputTokens: sawTokens ? totalInputTokens : undefined,
            outputTokens: sawTokens ? totalOutputTokens : undefined,
          });
        }
        throw new InstitutionalResearchError({
          code: "UPSTREAM_FAILED",
          message: "Institutional research synthesis temporarily unavailable.",
          status: 502,
          partialOutputGenerated: lastTextChars > 0,
          partialTextChars: lastTextChars,
          inputTokens: sawTokens ? totalInputTokens : undefined,
          outputTokens: sawTokens ? totalOutputTokens : undefined,
        });
      }

      const elapsedMs = Date.now() - startMs;
      const report: InstitutionalResearchReport = {
        reportVersion: RESEARCH_ENGINE_VERSION,
        promptVersion: cfg.promptVersion,
        contextHash: prepared.context.contextHash,
        company: prepared.context.company,
        periodMode: prepared.context.periodMode,
        range: prepared.context.range,
        horizon: prepared.context.horizon,
        generatedAt: new Date().toISOString(),
        cached: false,
        status: prepared.context.dataQuality.lowQualityMode
          ? "partial_low_quality"
          : "completed",
        freshness: prepared.context.freshness,
        dataQuality: prepared.context.dataQuality,
        sectionOrder: M4_RESEARCH_SECTION_ORDER,
        sections: validResult.sections,
        scenarios: validResult.scenarios,
        evidenceList: prepared.evidenceRegistry.items,
        evidenceById: prepared.evidenceRegistry.byId,
        validation: validResult.validation,
        discrepancies: prepared.intel.discrepancies ?? [],
        limitations: validResult.limitations,
        methodologyNotes: [
          `Valuation framework selected via ${prepared.context.company.archetype} archetype (${validResult.scenarios.methodology}).`,
          "All reported figures and ratios remain strictly separated from AI interpretations and scenario model estimates.",
          `Data Quality Score: ${prepared.context.dataQuality.overallScore}/100 (Grade ${prepared.context.dataQuality.grade}).`,
        ],
        usage: {
          model: successfulModel,
          inputTokens: sawTokens ? totalInputTokens : null,
          outputTokens: sawTokens ? totalOutputTokens : null,
          elapsedMs,
        },
      };

      console.info(
        JSON.stringify({
          ts: report.generatedAt,
          event: "institutional_research_generated",
          symbol: prepared.canonicalSymbol,
          model: successfulModel,
          elapsedMs,
          validationStatus: report.validation.status,
          qualityScore: report.dataQuality.overallScore,
        })
      );

      const pointerKeys = [
        buildLatestResearchPointerKey({
          canonicalSymbol: prepared.canonicalSymbol,
          periodMode: prepared.context.periodMode,
          range: prepared.context.range,
          horizon: prepared.context.horizon,
          promptVersion: cfg.promptVersion,
        }),
      ];
      if (
        !prepared.requestedExplicitExchange &&
        prepared.requestedSymbolKey !== prepared.canonicalSymbol
      ) {
        pointerKeys.push(
          buildLatestResearchPointerKey({
            canonicalSymbol: prepared.requestedSymbolKey,
            periodMode: prepared.context.periodMode,
            range: prepared.context.range,
            horizon: prepared.context.horizon,
            promptVersion: cfg.promptVersion,
          })
        );
      }

      await cacheStore.set(
        prepared.cacheKey,
        {
          cacheKey: prepared.cacheKey,
          report,
          expiresAt: Date.now() + cfg.cacheTtlMs,
        },
        cfg.cacheTtlMs,
        pointerKeys
      );

      return report;
    } finally {
      clearTimeout(timer);
      if (signal) {
        signal.removeEventListener("abort", onAbort);
      }
      INFLIGHT_RESEARCH.delete(dedupeKey);
    }
  })();

  INFLIGHT_RESEARCH.set(dedupeKey, runPromise);
  const report = await runPromise;
  return { report, deduplicated: false };
}

export async function generateInstitutionalResearchFromPrepared(params: {
  prepared: PreparedResearchInputs;
  geminiRunner: GeminiRunnerFn;
  cacheStore?: ResearchCacheStore;
  signal?: AbortSignal;
}): Promise<InstitutionalResearchReport> {
  const res = await generateInstitutionalResearchDetailed(params);
  return res.report;
}

export type ResearchEvidenceLookup = ResearchEvidenceRegistry;
