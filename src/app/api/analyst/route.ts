import {
  buildQuantAnalysis,
  computeDcfModel,
  detectTickerFromQuery,
  type QuantAnalysis,
} from "@/lib/quantModel";
import {
  estimateTokensFromText,
  estimateWorstCaseAiTokens,
  issueVerifiedCacheProof,
  reconcileAiBudget,
  reserveAiBudget,
  type AiBudgetCheckResult,
  type AiBudgetReservation,
} from "@/lib/security/aiBudget";
import { SECURITY_RATE_LIMIT_POLICIES } from "@/lib/security/rateLimit";
import {
  applyRateLimitHeaders,
  extractTrustedClientIp,
  guardEndpointRateLimit,
  redactSensitiveText,
  requireAdminAuth,
} from "@/lib/security/routeGuard";
import {
  GoogleGenAI,
  ThinkingLevel,
  type GenerateContentResponseUsageMetadata,
} from "@google/genai";
import { NextResponse } from "next/server";

export const runtime = "nodejs";

const ANALYST_MODEL = "gemini-3.5-flash-lite";
const ANALYST_CACHE_TTL_MS = 90 * 1000;
const ANALYST_CACHE_MAX_ENTRIES = 120;
const ANALYST_GEMINI_TIMEOUT_MS = 45_000;

let cachedAiClient: { apiKey: string; client: GoogleGenAI } | null = null;
const analystCache = new Map<
  string,
  { answer: string; quant: QuantAnalysis | null; expiresAt: number }
>();

function getAiClient(apiKey: string): GoogleGenAI {
  if (!cachedAiClient || cachedAiClient.apiKey !== apiKey) {
    cachedAiClient = { apiKey, client: new GoogleGenAI({ apiKey }) };
  }
  return cachedAiClient.client;
}

const SYSTEM_PROMPT = `
You are MARKTICKR AI Analyst — a crisp, plain-English institutional equity & macro analyst.

STYLE & SPEED RULES:
- Write ultra-clear everyday English first; add short plain words beside finance terms (e.g., "Fair Value (DCF)", "95% Daily Risk (VaR)", "Momentum (RSI)").
- Be concise and high-signal: max 2 short sentences or 3 crisp bullets per section. Do NOT repeat large tables of raw numbers already shown in UI cards above; highlight only key takeaways and exact context figures.
- Never invent live prices, earnings, or ratings. Quote VERIFIED QUANT MODEL CONTEXT accurately when present, label DCF drivers as scenario estimates, and end with a 1-line educational disclaimer.

ALWAYS follow this EXACT order for asset queries:

1. **Bullish or Bearish Verdict**
   - State directional call (**BULLISH**, **NEUTRAL**, or **BEARISH**), **0-100 Bull/Bear Meter Score**, and conviction %. Give 2 crisp sentences explaining why.

2. **Prediction of the Day**
   - Call today's intraday bias, quote **Expected 1-Sigma Range Today**, **20D Floor (Support)**, **20D Ceiling (Resistance)**, and **Momentum (RSI)** in plain words.

3. **Wall Street Giants Consensus**
   - Summarize consensus (Buy/Hold/Sell split), mean 12M target vs spot, and 2-3 notable bank/desk calls (or note Quant Multi-Desk mode for crypto/commodities).

4. **Fair Value, 1-Year Odds & Safety Score (Plain English)**
   - **Fair Value (DCF)**: Briefly say whether scenario fair value looks cheap, fair, or rich vs spot.
   - **1-Year Odds (Monte Carlo)**: Summarize bad/middle/strong path (P5/P50/P95) and 95% daily VaR tail risk.
   - **Risk Score (300-850)**: State score, band, and main driver.
   - **Bottom Line**: 2 crisp bullets ("Fit for" + "Key risk to watch") + 1-line educational disclaimer.

For general finance questions without a ticker, answer directly in clear bullets with plain-English examples.
`;

const IPO_SYSTEM_PROMPT = `
You are MARKTICKR AI Analyst — a crisp IPO specialist for Indian Mainboard & SME IPOs.

RULES:
- Do NOT include DCF models, Three-Statement projections, Monte Carlo simulations, Credit Scores (300-850), Prediction of the Day (RSI/SMA), or Wall Street bank ratings.
- Never invent audited numbers, GMP figures, or subscription multiples not in the prompt. Keep every section tight (2-3 crisp bullets max).

Follow this EXACT structure:

1. **IPO Verdict (Listing vs Long-Term)**
   - State separate short takeaways for **Listing Gains** vs **Long-Term Hold**.
2. **Issue Snapshot & Demand Signal**
   - Summarize Board (Mainboard/SME), Price Band, Lot Size/Min Investment, and Subscription Multiple from the prompt, plus what it implies for allotment odds and listing liquidity.
3. **Key Business Strengths**
   - 3 short bullets on sector tailwinds, positioning, and moat.
4. **Key Risks in the RHP**
   - 3 short bullets on valuation, margin/cyclical risks, and SME liquidity/lot size risk (if applicable).
5. **Bottom Line**
   - 2 crisp bullets ("Who should apply?" & "What to check on allotment/listing?") + 1-line educational disclaimer.
`;

function formatQuantContext(quant: QuantAnalysis): string {
  const dcf = computeDcfModel(quant.dcfDrivers);
  const g = quant.giantsConsensus;
  const firmSummary = g.firmCalls
    .slice(0, 5)
    .map((f) => `${f.firm}:${f.ratingBucket}(${f.rawGrade})`)
    .join("; ");

  return [
    `VERIFIED QUANT CONTEXT [${quant.displayName} | ${quant.symbol}]:`,
    `Verdict=${quant.verdict.stance} (${quant.verdict.sentimentScore}/100 ${quant.verdict.sentimentBand}, ${quant.verdict.convictionPct}% conv) | ${quant.verdict.headline}`,
    `Signals: ${quant.verdict.signals.map((s) => `${s.label}=${s.reading}[${s.stance}]`).join("; ")}`,
    `Today: ${quant.dailyPrediction.dailyBias} (${quant.dailyPrediction.dayChangePct.toFixed(2)}%), 1sRange=$${quant.dailyPrediction.projectedLow.toFixed(2)}-$${quant.dailyPrediction.projectedHigh.toFixed(2)} (±${quant.dailyPrediction.expectedMovePct}%), Sup20D=$${quant.dailyPrediction.support20D.toFixed(2)}, Res20D=$${quant.dailyPrediction.resistance20D.toFixed(2)}, SMA20=$${quant.dailyPrediction.sma20.toFixed(2)}, RSI14=${quant.dailyPrediction.rsi14}`,
    `Giants(${g.hasLiveCoverage ? "Live" : "Desk"}): ${g.consensusLabel} (${g.strongBuy + g.buy} Buy / ${g.hold} Hold / ${g.sell + g.strongSell} Sell${g.targetMean ? `, MeanTgt=$${g.targetMean.toFixed(2)}` : ""}) | ${firmSummary}`,
    `Spot=$${quant.spotPrice.toFixed(2)} ${quant.currency}, 1YRet=${quant.oneYearReturnPct.toFixed(1)}%, Vol=${quant.annualizedVolPct.toFixed(1)}%, MaxDD=-${quant.maxDrawdownPct.toFixed(1)}%, VaR95=-${quant.var95Pct.toFixed(2)}%, CVaR95=-${quant.cvar95Pct.toFixed(2)}%, Kurt=${quant.excessKurtosis.toFixed(2)}`,
    `MC(df=${quant.monteCarlo.degreesOfFreedom},${quant.monteCarlo.paths}p): P5=$${quant.monteCarlo.p5.toFixed(2)}, P50=$${quant.monteCarlo.p50.toFixed(2)}, P95=$${quant.monteCarlo.p95.toFixed(2)}, ProbUp=${quant.monteCarlo.probPositivePct.toFixed(1)}%`,
    `RiskScore=${quant.riskModel.score}/850(${quant.riskModel.band}), PD1Y=${quant.riskModel.pd1YrPct}% | DCF: EV=$${dcf.enterpriseValueBn.toFixed(1)}B, Equity=$${dcf.equityValueBn.toFixed(1)}B${quant.dcfDrivers.isEquity ? `, Implied=$${dcf.impliedSharePrice.toFixed(2)}` : ""}`,
  ].join("\n");
}

function getCacheKey(
  isIpo: boolean,
  detectedTicker: string | null,
  question: string
): string {
  return `${isIpo ? "ipo" : "std"}::${detectedTicker ?? "none"}::${question
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ")}`;
}

function setAnalystCache(
  key: string,
  answer: string,
  quant: QuantAnalysis | null
) {
  if (!answer.trim()) return;
  if (analystCache.size >= ANALYST_CACHE_MAX_ENTRIES) {
    const oldestKey = analystCache.keys().next().value;
    if (oldestKey) analystCache.delete(oldestKey);
  }
  analystCache.set(key, {
    answer,
    quant,
    expiresAt: Date.now() + ANALYST_CACHE_TTL_MS,
  });
}

function isAbortLikeError(error: unknown): boolean {
  if (error instanceof DOMException) {
    return error.name === "AbortError" || error.name === "TimeoutError";
  }
  if (typeof error === "object" && error !== null && "name" in error) {
    const name = String((error as { name?: unknown }).name || "");
    return name === "AbortError" || name === "TimeoutError";
  }
  return false;
}

function isTimeoutReason(signal: AbortSignal): boolean {
  if (!signal.aborted) return false;
  const r = signal.reason;
  if (r instanceof DOMException && r.name === "TimeoutError") return true;
  if (typeof r === "object" && r !== null && "name" in r) {
    return String((r as { name?: unknown }).name) === "TimeoutError";
  }
  return false;
}

function extractGeminiUsage(
  meta: GenerateContentResponseUsageMetadata | undefined
): { inputTokens?: number; outputTokens?: number } {
  if (!meta || typeof meta !== "object") return {};

  const prompt =
    typeof meta.promptTokenCount === "number" &&
    Number.isFinite(meta.promptTokenCount) &&
    meta.promptTokenCount >= 0
      ? Math.floor(meta.promptTokenCount)
      : undefined;

  const toolPrompt =
    typeof meta.toolUsePromptTokenCount === "number" &&
    Number.isFinite(meta.toolUsePromptTokenCount) &&
    meta.toolUsePromptTokenCount >= 0
      ? Math.floor(meta.toolUsePromptTokenCount)
      : 0;

  const candidates =
    typeof meta.candidatesTokenCount === "number" &&
    Number.isFinite(meta.candidatesTokenCount) &&
    meta.candidatesTokenCount >= 0
      ? Math.floor(meta.candidatesTokenCount)
      : undefined;

  const thoughts =
    typeof meta.thoughtsTokenCount === "number" &&
    Number.isFinite(meta.thoughtsTokenCount) &&
    meta.thoughtsTokenCount >= 0
      ? Math.floor(meta.thoughtsTokenCount)
      : 0;

  if (prompt !== undefined && candidates !== undefined) {
    return {
      inputTokens: prompt + toolPrompt,
      outputTokens: candidates + thoughts,
    };
  }

  return {};
}

function buildBudgetDenialResponse(
  budgetCheck: AiBudgetCheckResult,
  rateHeaders: HeadersInit
): NextResponse {
  const reason = budgetCheck.reason;
  const isDailyCap =
    reason === "daily_request_budget_exceeded" ||
    reason === "daily_token_budget_exceeded" ||
    reason === "daily_cost_budget_exceeded";

  const status =
    reason === "invalid_budget_estimate" ? 400 : isDailyCap ? 429 : 503;

  const code =
    reason === "kill_switch_active"
      ? "AI_DISABLED"
      : reason === "redis_unavailable_uncached_restricted"
        ? "AI_PROTECTION_DEGRADED"
        : isDailyCap
          ? "AI_DAILY_BUDGET_EXCEEDED"
          : "INVALID_AI_REQUEST";

  const message =
    reason === "kill_switch_active"
      ? "AI Analyst is temporarily unavailable."
      : reason === "redis_unavailable_uncached_restricted"
        ? "AI Analyst protection is temporarily strict. Please try again later."
        : isDailyCap
          ? "Daily AI analysis budget reached. Please try again later."
          : "Unable to process AI request.";

  return applyRateLimitHeaders(
    NextResponse.json(
      { error: message, code },
      {
        status,
        headers: { "Cache-Control": "no-store" },
      }
    ),
    rateHeaders
  );
}

function sleepAbortable(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) {
    return Promise.reject(
      signal.reason ?? new DOMException("Aborted", "AbortError")
    );
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

async function withGeminiRetry<T>(
  fn: () => Promise<T>,
  signal: AbortSignal
): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (signal.aborted) {
      throw signal.reason ?? new DOMException("Aborted", "AbortError");
    }
    try {
      return await fn();
    } catch (error) {
      lastError = error;
      if (signal.aborted || isAbortLikeError(error)) {
        throw error;
      }
      const status =
        typeof error === "object" && error !== null && "status" in error
          ? Number(error.status)
          : 0;
      if (![429, 502, 503].includes(status) || attempt === 2) {
        throw error;
      }
      await sleepAbortable(600 * Math.pow(2, attempt), signal);
    }
  }
  throw lastError ?? new Error("Gemini request failed.");
}

function createAbortLink(
  requestSignal: AbortSignal,
  timeoutMs: number
): {
  controller: AbortController;
  cleanup: () => void;
} {
  const controller = new AbortController();
  const onParentAbort = () => {
    controller.abort(
      requestSignal.reason ?? new DOMException("Client aborted", "AbortError")
    );
  };

  if (requestSignal.aborted) {
    onParentAbort();
  } else {
    requestSignal.addEventListener("abort", onParentAbort, { once: true });
  }

  const timer = setTimeout(() => {
    controller.abort(new DOMException("Gemini request timed out", "TimeoutError"));
  }, timeoutMs);

  return {
    controller,
    cleanup: () => {
      clearTimeout(timer);
      requestSignal.removeEventListener("abort", onParentAbort);
    },
  };
}

export async function POST(request: Request) {
  const startedAt = Date.now();
  let reservation: AiBudgetReservation | null = null;
  let reconciled = false;

  const reconcileOnce = async (params: {
    outcome: "completed" | "failed" | "cancelled" | "timeout";
    actualInputTokens?: number | null;
    actualOutputTokens?: number | null;
  }) => {
    if (reconciled || !reservation) return;
    reconciled = true;
    await reconcileAiBudget(reservation, params);
  };

  try {
    const geminiApiKey =
      process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY;

    if (!geminiApiKey) {
      return NextResponse.json(
        { error: "Gemini API key is not configured." },
        { status: 500 }
      );
    }

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return NextResponse.json(
        { error: "Invalid JSON request body." },
        { status: 400 }
      );
    }

    const reqObj =
      typeof body === "object" && body !== null
        ? (body as Record<string, unknown>)
        : {};
    const question = reqObj.question;
    const explicitTicker = reqObj.ticker;
    const analysisMode = reqObj.mode;
    const wantStream = reqObj.stream === true;
    const bypassCache = reqObj.refresh === true;

    if (
      typeof question !== "string" ||
      question.trim().length === 0 ||
      question.length > 4000
    ) {
      return NextResponse.json(
        { error: "Enter a valid question." },
        { status: 400 }
      );
    }

    const ipResult = extractTrustedClientIp(request);
    if (!ipResult.ok) {
      return ipResult.response;
    }

    if (bypassCache) {
      const adminAuth = requireAdminAuth(request, {
        errorMessage: "Cache bypass requires owner authorization.",
      });
      if (!adminAuth.ok) {
        return adminAuth.response;
      }
    }

    const isIpoAnalysis =
      analysisMode === "ipo" ||
      explicitTicker === "NONE" ||
      /\bipo\b/i.test(question);

    const detectedTicker = isIpoAnalysis
      ? null
      : detectTickerFromQuery(
          question,
          typeof explicitTicker === "string" ? explicitTicker : undefined
        );

    const cacheKey = getCacheKey(isIpoAnalysis, detectedTicker, question);
    const cachedEntry = !bypassCache ? analystCache.get(cacheKey) : undefined;
    const isFreshHit = Boolean(
      cachedEntry && Date.now() < cachedEntry.expiresAt
    );
    const cacheProof =
      isFreshHit && cachedEntry
        ? issueVerifiedCacheProof(cacheKey, cachedEntry.expiresAt)
        : null;

    const rateLimitResult = await guardEndpointRateLimit(request, {
      clientIp: ipResult.clientIp,
      rules:
        isFreshHit && cacheProof
          ? [...SECURITY_RATE_LIMIT_POLICIES.analystCached]
          : [...SECURITY_RATE_LIMIT_POLICIES.analystUncached],
      cacheProof,
      expectedCacheKey: isFreshHit && cacheProof ? cacheKey : undefined,
    });
    if (!rateLimitResult.ok) {
      return rateLimitResult.response;
    }

    const maxOutputTokens = isIpoAnalysis ? 700 : 950;
    const tokenEstimate = estimateWorstCaseAiTokens({
      promptText: question,
      systemOverheadTokens: isIpoAnalysis ? 450 : 1200,
      maxOutputTokens,
    });

    const budgetCheck = await reserveAiBudget(
      isFreshHit && cacheProof
        ? {
            cacheProof,
            expectedCacheKey: cacheKey,
            estimatedInputTokens: tokenEstimate.inputTokens,
            estimatedOutputTokens: tokenEstimate.outputTokens,
          }
        : {
            estimatedInputTokens: tokenEstimate.inputTokens,
            estimatedOutputTokens: tokenEstimate.outputTokens,
          }
    );

    if (!budgetCheck.allowed) {
      return buildBudgetDenialResponse(budgetCheck, rateLimitResult.headers);
    }

    if (isFreshHit && cachedEntry && cacheProof) {
      const elapsedMs = Date.now() - startedAt;
      if (wantStream) {
        const encoder = new TextEncoder();
        const stream = new ReadableStream({
          start(controller) {
            if (cachedEntry.quant) {
              controller.enqueue(
                encoder.encode(
                  `${JSON.stringify({ type: "quant", quant: cachedEntry.quant })}\n`
                )
              );
            }
            controller.enqueue(
              encoder.encode(
                `${JSON.stringify({ type: "delta", text: cachedEntry.answer })}\n`
              )
            );
            controller.enqueue(
              encoder.encode(
                `${JSON.stringify({ type: "done", cached: true, elapsedMs })}\n`
              )
            );
            controller.close();
          },
        });
        return applyRateLimitHeaders(
          new Response(stream, {
            headers: {
              "Content-Type": "application/x-ndjson; charset=utf-8",
              "Cache-Control": "no-cache, no-transform",
            },
          }),
          rateLimitResult.headers
        );
      }

      return applyRateLimitHeaders(
        NextResponse.json({
          answer: cachedEntry.answer,
          quant: cachedEntry.quant,
          cached: true,
          elapsedMs,
        }),
        rateLimitResult.headers
      );
    }

    reservation = budgetCheck.reservation;
    if (!reservation) {
      return applyRateLimitHeaders(
        NextResponse.json(
          { error: "AI Analyst protection is temporarily strict.", code: "AI_PROTECTION_DEGRADED" },
          { status: 503, headers: { "Cache-Control": "no-store" } }
        ),
        rateLimitResult.headers
      );
    }

    if (request.signal.aborted) {
      await reconcileOnce({
        outcome: "cancelled",
        actualInputTokens: 0,
        actualOutputTokens: 0,
      });
      return applyRateLimitHeaders(
        NextResponse.json(
          { error: "Request cancelled." },
          { status: 499, headers: { "Cache-Control": "no-store" } }
        ),
        rateLimitResult.headers
      );
    }

    const ai = getAiClient(geminiApiKey);
    const baseModelConfig = {
      systemInstruction: isIpoAnalysis ? IPO_SYSTEM_PROMPT : SYSTEM_PROMPT,
      temperature: 0.15,
      maxOutputTokens,
      thinkingConfig: {
        thinkingLevel: ThinkingLevel.MINIMAL,
        includeThoughts: false,
      },
    };

    if (wantStream) {
      const encoder = new TextEncoder();
      const abortLink = createAbortLink(
        request.signal,
        ANALYST_GEMINI_TIMEOUT_MS
      );
      let streamCancelled = false;
      let finishStreamDone: (() => void) | null = null;
      const streamWorkPromise = new Promise<void>((resolve) => {
        finishStreamDone = resolve;
      });

      const stream = new ReadableStream({
        async start(controller) {
          const emit = (payload: Record<string, unknown>) => {
            if (streamCancelled) return;
            try {
              controller.enqueue(
                encoder.encode(`${JSON.stringify(payload)}\n`)
              );
            } catch {
              streamCancelled = true;
            }
          };

          let completedCleanly = false;
          let receivedAnyChunk = false;
          let fullAnswer = "";
          let userPrompt = question.trim();
          let latestUsage: GenerateContentResponseUsageMetadata | undefined;

          try {
            const quant = detectedTicker
              ? await buildQuantAnalysis(detectedTicker)
              : null;

            if (abortLink.controller.signal.aborted || streamCancelled) {
              throw (
                abortLink.controller.signal.reason ??
                new DOMException("Client aborted stream", "AbortError")
              );
            }

            emit({ type: "quant", quant });

            userPrompt = quant
              ? `${question.trim()}\n\n${formatQuantContext(quant)}`
              : question.trim();

            const streamResult = await withGeminiRetry(
              () =>
                ai.models.generateContentStream({
                  model: ANALYST_MODEL,
                  contents: userPrompt,
                  config: {
                    ...baseModelConfig,
                    abortSignal: abortLink.controller.signal,
                  },
                }),
              abortLink.controller.signal
            );

            for await (const chunk of streamResult) {
              if (abortLink.controller.signal.aborted || streamCancelled) {
                throw (
                  abortLink.controller.signal.reason ??
                  new DOMException("Client aborted stream", "AbortError")
                );
              }
              if (chunk.usageMetadata) {
                latestUsage = chunk.usageMetadata;
              }
              const delta = chunk.text ?? "";
              if (delta) {
                receivedAnyChunk = true;
                fullAnswer += delta;
                emit({ type: "delta", text: delta });
              }
            }

            completedCleanly = true;

            if (!fullAnswer.trim()) {
              fullAnswer = "Gemini did not return a response.";
              emit({ type: "delta", text: fullAnswer });
            } else {
              setAnalystCache(cacheKey, fullAnswer, quant);
            }

            emit({
              type: "done",
              cached: false,
              elapsedMs: Date.now() - startedAt,
            });
          } catch (err) {
            const detail =
              err instanceof Error ? `${err.name}: ${err.message}` : String(err);
            console.error(
              JSON.stringify({
                ts: new Date().toISOString(),
                event: "analyst_stream_error",
                detail: redactSensitiveText(detail).slice(0, 300),
              })
            );
            const status =
              typeof err === "object" && err !== null && "status" in err
                ? Number(err.status)
                : 0;
            emit({
              type: "error",
              error: [429, 502, 503].includes(status)
                ? "Gemini is temporarily busy. Please try again shortly."
                : "Gemini AI request failed. Please try again.",
            });
          } finally {
            abortLink.cleanup();
            const parsedUsage = extractGeminiUsage(latestUsage);

            if (completedCleanly) {
              await reconcileOnce({
                outcome: "completed",
                actualInputTokens: parsedUsage.inputTokens,
                actualOutputTokens: parsedUsage.outputTokens,
              });
            } else {
              const timedOut = isTimeoutReason(abortLink.controller.signal);
              const cancelled =
                !timedOut &&
                (streamCancelled ||
                  abortLink.controller.signal.aborted ||
                  request.signal.aborted);
              const outcome = timedOut
                ? "timeout"
                : cancelled
                  ? "cancelled"
                  : "failed";

              if (
                parsedUsage.inputTokens !== undefined &&
                parsedUsage.outputTokens !== undefined
              ) {
                await reconcileOnce({
                  outcome,
                  actualInputTokens: parsedUsage.inputTokens,
                  actualOutputTokens: parsedUsage.outputTokens,
                });
              } else if (receivedAnyChunk || fullAnswer.trim().length > 0) {
                // Partial output was generated without usageMetadata: estimate conservatively, never refund for free
                await reconcileOnce({
                  outcome,
                  actualInputTokens: Math.max(
                    tokenEstimate.inputTokens,
                    estimateTokensFromText(userPrompt)
                  ),
                  actualOutputTokens: Math.max(
                    1,
                    estimateTokensFromText(fullAnswer)
                  ),
                });
              } else {
                await reconcileOnce({
                  outcome,
                  actualInputTokens: 0,
                  actualOutputTokens: 0,
                });
              }
            }

            if (!streamCancelled) {
              try {
                controller.close();
              } catch {
                // Ignore if already closed
              }
            }
            finishStreamDone?.();
          }
        },
        async cancel() {
          streamCancelled = true;
          abortLink.controller.abort(
            new DOMException("Client cancelled stream", "AbortError")
          );
          await streamWorkPromise;
        },
      });

      return applyRateLimitHeaders(
        new Response(stream, {
          headers: {
            "Content-Type": "application/x-ndjson; charset=utf-8",
            "Cache-Control": "no-cache, no-transform",
          },
        }),
        rateLimitResult.headers
      );
    }

    const abortLink = createAbortLink(
      request.signal,
      ANALYST_GEMINI_TIMEOUT_MS
    );

    let completedNonStream = false;
    let nonStreamAnswer = "";
    let nonStreamUsage: GenerateContentResponseUsageMetadata | undefined;
    let userPrompt = question.trim();

    try {
      const quant = detectedTicker
        ? await buildQuantAnalysis(detectedTicker)
        : null;

      if (abortLink.controller.signal.aborted) {
        throw (
          abortLink.controller.signal.reason ??
          new DOMException("Client aborted", "AbortError")
        );
      }

      userPrompt = quant
        ? `${question.trim()}\n\n${formatQuantContext(quant)}`
        : question.trim();

      const response = await withGeminiRetry(
        () =>
          ai.models.generateContent({
            model: ANALYST_MODEL,
            contents: userPrompt,
            config: {
              ...baseModelConfig,
              abortSignal: abortLink.controller.signal,
            },
          }),
        abortLink.controller.signal
      );

      nonStreamUsage = response.usageMetadata;
      const rawText = typeof response.text === "string" ? response.text : "";
      nonStreamAnswer = rawText.trim()
        ? rawText
        : "Gemini did not return a response.";
      completedNonStream = true;

      if (rawText.trim()) {
        setAnalystCache(cacheKey, nonStreamAnswer, quant);
      }

      const parsedUsage = extractGeminiUsage(nonStreamUsage);
      await reconcileOnce({
        outcome: "completed",
        actualInputTokens: parsedUsage.inputTokens,
        actualOutputTokens: parsedUsage.outputTokens,
      });

      return applyRateLimitHeaders(
        NextResponse.json({
          answer: nonStreamAnswer,
          quant,
          cached: false,
          elapsedMs: Date.now() - startedAt,
        }),
        rateLimitResult.headers
      );
    } finally {
      abortLink.cleanup();
      if (!completedNonStream) {
        const timedOut = isTimeoutReason(abortLink.controller.signal);
        const cancelled =
          !timedOut &&
          (abortLink.controller.signal.aborted || request.signal.aborted);
        const parsedUsage = extractGeminiUsage(nonStreamUsage);
        const outcome = timedOut
          ? "timeout"
          : cancelled
            ? "cancelled"
            : "failed";

        if (
          parsedUsage.inputTokens !== undefined &&
          parsedUsage.outputTokens !== undefined
        ) {
          await reconcileOnce({
            outcome,
            actualInputTokens: parsedUsage.inputTokens,
            actualOutputTokens: parsedUsage.outputTokens,
          });
        } else {
          await reconcileOnce({
            outcome,
            actualInputTokens: 0,
            actualOutputTokens: 0,
          });
        }
      }
    }
  } catch (error) {
    if (!reconciled && reservation) {
      await reconcileOnce({
        outcome: isAbortLikeError(error)
          ? request.signal.aborted
            ? "cancelled"
            : "timeout"
          : "failed",
        actualInputTokens: 0,
        actualOutputTokens: 0,
      });
    }

    const detail =
      error instanceof Error ? `${error.name}: ${error.message}` : String(error);
    console.error(
      JSON.stringify({
        ts: new Date().toISOString(),
        event: "analyst_route_error",
        detail: redactSensitiveText(detail).slice(0, 300),
      })
    );

    if (isAbortLikeError(error)) {
      const status = request.signal.aborted ? 499 : 504;
      return NextResponse.json(
        {
          error: request.signal.aborted
            ? "Request cancelled."
            : "Gemini AI request timed out. Please try again.",
        },
        { status, headers: { "Cache-Control": "no-store" } }
      );
    }

    const status =
      typeof error === "object" && error !== null && "status" in error
        ? Number(error.status)
        : 0;

    if ([429, 502, 503].includes(status)) {
      return NextResponse.json(
        { error: "Gemini is temporarily busy. Please try again shortly." },
        { status: 503 }
      );
    }

    return NextResponse.json(
      { error: "Gemini AI request failed. Please try again." },
      { status: 500 }
    );
  }
}
