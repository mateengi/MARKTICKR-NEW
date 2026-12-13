import { ThinkingLevel } from "@google/genai";

export const DEFAULT_RESEARCH_GEMINI_MODEL = "gemini-3.5-flash-lite" as const;

export const ALLOWED_RESEARCH_GEMINI_MODELS = [
  "gemini-3.5-flash-lite",
  "gemini-3.1-flash-lite",
  "gemini-3.6-flash",
  "gemini-3.8-flash",
] as const;

export type AllowedResearchGeminiModel =
  (typeof ALLOWED_RESEARCH_GEMINI_MODELS)[number];

export const RESEARCH_ENGINE_VERSION = "m4-v1.0.0" as const;
export const RESEARCH_PROMPT_VERSION = "m4-prompt-v1" as const;

export interface ResearchGeminiConfig {
  primaryModel: AllowedResearchGeminiModel;
  fallbackModel: AllowedResearchGeminiModel | null;
  temperature: number;
  thinkingLevel: ThinkingLevel;
  maxOutputTokens: number;
  timeoutMs: number;
  maxRetries: number;
  cacheTtlMs: number;
  cacheMaxEntries: number;
  promptVersion: string;
}

export function getResearchGeminiConfig(): ResearchGeminiConfig {
  const configured = process.env.GEMINI_RESEARCH_MODEL?.trim();
  const isAllowed =
    configured &&
    (ALLOWED_RESEARCH_GEMINI_MODELS as readonly string[]).includes(configured);

  const primaryModel: AllowedResearchGeminiModel = isAllowed
    ? (configured as AllowedResearchGeminiModel)
    : DEFAULT_RESEARCH_GEMINI_MODEL;

  const fallbackModel: AllowedResearchGeminiModel | null =
    primaryModel === "gemini-3.5-flash-lite"
      ? "gemini-3.1-flash-lite"
      : "gemini-3.5-flash-lite";

  return {
    primaryModel,
    fallbackModel,
    temperature: 0.15,
    thinkingLevel: ThinkingLevel.MINIMAL,
    maxOutputTokens: 8192,
    timeoutMs: 38_000,
    maxRetries: 1,
    cacheTtlMs: 15 * 60 * 1000,
    cacheMaxEntries: 60,
    promptVersion: RESEARCH_PROMPT_VERSION,
  };
}
