import {
  buildQuantAnalysis,
  computeDcfModel,
  detectTickerFromQuery,
  type QuantAnalysis,
} from "@/lib/quantModel";
import { GoogleGenAI, ThinkingLevel } from "@google/genai";
import { NextResponse } from "next/server";

export const runtime = "nodejs";

const ANALYST_MODEL = "gemini-3.5-flash-lite";
const ANALYST_CACHE_TTL_MS = 90 * 1000;
const ANALYST_CACHE_MAX_ENTRIES = 120;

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

async function withGeminiRetry<T>(fn: () => Promise<T>): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      return await fn();
    } catch (error) {
      lastError = error;
      const status =
        typeof error === "object" && error !== null && "status" in error
          ? Number(error.status)
          : 0;
      if (![429, 502, 503].includes(status) || attempt === 2) {
        throw error;
      }
      await new Promise((resolve) =>
        setTimeout(resolve, 600 * Math.pow(2, attempt))
      );
    }
  }
  throw lastError ?? new Error("Gemini request failed.");
}

export async function POST(request: Request) {
  const startedAt = Date.now();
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
    if (cachedEntry && Date.now() < cachedEntry.expiresAt) {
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
        return new Response(stream, {
          headers: {
            "Content-Type": "application/x-ndjson; charset=utf-8",
            "Cache-Control": "no-cache, no-transform",
          },
        });
      }

      return NextResponse.json({
        answer: cachedEntry.answer,
        quant: cachedEntry.quant,
        cached: true,
        elapsedMs,
      });
    }

    const ai = getAiClient(geminiApiKey);
    const modelConfig = {
      systemInstruction: isIpoAnalysis ? IPO_SYSTEM_PROMPT : SYSTEM_PROMPT,
      temperature: 0.15,
      maxOutputTokens: isIpoAnalysis ? 700 : 950,
      thinkingConfig: {
        thinkingLevel: ThinkingLevel.MINIMAL,
        includeThoughts: false,
      },
    };

    if (wantStream) {
      const encoder = new TextEncoder();
      const stream = new ReadableStream({
        async start(controller) {
          const emit = (payload: Record<string, unknown>) => {
            controller.enqueue(
              encoder.encode(`${JSON.stringify(payload)}\n`)
            );
          };

          try {
            const quant = detectedTicker
              ? await buildQuantAnalysis(detectedTicker)
              : null;

            emit({ type: "quant", quant });

            const userPrompt = quant
              ? `${question.trim()}\n\n${formatQuantContext(quant)}`
              : question.trim();

            const streamResult = await withGeminiRetry(() =>
              ai.models.generateContentStream({
                model: ANALYST_MODEL,
                contents: userPrompt,
                config: modelConfig,
              })
            );

            let fullAnswer = "";
            for await (const chunk of streamResult) {
              const delta = chunk.text ?? "";
              if (delta) {
                fullAnswer += delta;
                emit({ type: "delta", text: delta });
              }
            }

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
            console.error("MARKTICKR Gemini Stream error:", err);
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
            controller.close();
          }
        },
      });

      return new Response(stream, {
        headers: {
          "Content-Type": "application/x-ndjson; charset=utf-8",
          "Cache-Control": "no-cache, no-transform",
        },
      });
    }

    const quant = detectedTicker
      ? await buildQuantAnalysis(detectedTicker)
      : null;

    const userPrompt = quant
      ? `${question.trim()}\n\n${formatQuantContext(quant)}`
      : question.trim();

    const response = await withGeminiRetry(() =>
      ai.models.generateContent({
        model: ANALYST_MODEL,
        contents: userPrompt,
        config: modelConfig,
      })
    );

    const answer =
      typeof response.text === "string" && response.text.trim()
        ? response.text
        : "Gemini did not return a response.";

    if (typeof response.text === "string" && response.text.trim()) {
      setAnalystCache(cacheKey, answer, quant);
    }

    return NextResponse.json({
      answer,
      quant,
      cached: false,
      elapsedMs: Date.now() - startedAt,
    });
  } catch (error) {
    console.error("MARKTICKR Gemini Analyst error:", error);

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
