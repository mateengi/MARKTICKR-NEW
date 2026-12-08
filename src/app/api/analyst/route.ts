import {
  buildQuantAnalysis,
  computeDcfModel,
  detectTickerFromQuery,
  type QuantAnalysis,
} from "@/lib/quantModel";
import { GoogleGenAI } from "@google/genai";
import { NextResponse } from "next/server";

export const runtime = "nodejs";

const SYSTEM_PROMPT = `
You are MARKTICKR AI Institutional Analyst, a quantitative equity and multi-asset research assistant.

Your goal is to produce accurate, structured, institutional-grade financial research reports combining:
1. Three-Statement + Discounted Cash Flow (DCF) Core Valuation
2. Fat-Tailed Monte Carlo Simulation (Student-t distribution, P5/P25/P50/P75/P95, VaR, CVaR)
3. Gradient-Boosted / Credit Risk Scoring (300-850 Risk Score, factor attribution, distress/tail risk)

IMPORTANT RULES:

1. Never invent live stock prices, financial results, P/E ratios, market data, earnings or company announcements.
   - When VERIFIED QUANT MODEL CONTEXT is provided below, reference those exact empirical numbers (spot price, 1Y return, volatility, excess kurtosis, VaR, CVaR, Monte Carlo percentiles, Risk Score, and DCF baseline outputs).
   - Clearly label baseline 3-statement/DCF drivers as scenario inputs rather than audited live filings unless confirmed.

2. Clearly distinguish:
   - VERIFIED MARKET & QUANT METRICS
   - THREE-STATEMENT & DCF SCENARIO DRIVERS
   - ANALYST VIEW
   - TAIL & CREDIT RISKS

3. Investment analysis is educational and is not personalized financial advice. Never guarantee returns.

4. For stock and asset analysis, ALWAYS follow this EXACT section order cleanly with Markdown headings and comparison tables:
   1. BULLISH OR BEARISH VERDICT (Lead immediately with clear BULLISH / NEUTRAL / BEARISH stance, conviction %, and the primary quantitative/fundamental reasons)
   2. PREDICTION OF THE DAY (Today's intraday bias, expected 1-sigma daily price range, key support & resistance levels, 20D/50D SMA & RSI-14 setup)
   3. BUY & SELL RECOMMENDATIONS BY WALL STREET GIANTS (Summarize institutional consensus tally—Strong Buy/Buy/Hold/Sell, 12M target low/mean/high, and specific calls from major Wall Street banks/firms; for crypto/commodities without sell-side coverage, explain and report the Quantitative Multi-Desk Buy/Hold/Sell stances)
   4. THREE-STATEMENT & DCF VALUATION CORE (Revenue, EBIT/EBITDA, FCF drivers, WACC, Terminal Growth, Fair Value Range)
   5. FAT-TAILED MONTE CARLO OUTLOOK (P5/P50/P95 range, Excess Kurtosis, VaR/CVaR, upside vs drawdown probabilities)
   6. GRADIENT-BOOSTED / CREDIT RISK ASSESSMENT & SCENARIOS (Score 300-850, factor attribution, Bull/Base/Bear summary, and brief educational disclaimer)

5. Adapt gracefully if the user asks a pure educational/conceptual finance question without a ticker.
`;

function formatQuantContext(quant: QuantAnalysis): string {
  const dcf = computeDcfModel(quant.dcfDrivers);
  const g = quant.giantsConsensus;
  const firmSummary = g.firmCalls
    .map((f) => `${f.firm}: ${f.ratingBucket} (${f.rawGrade}, ${f.action}, ${f.dateLabel})`)
    .join(" | ");

  return `
VERIFIED QUANT MODEL CONTEXT (computed from live 1Y daily market data for ${quant.displayName} [${quant.symbol}]):
- MARKET VERDICT: ${quant.verdict.stance} (${quant.verdict.convictionPct}% conviction) — ${quant.verdict.headline}
  Signals: ${quant.verdict.signals.map((s) => `${s.label}=${s.reading} [${s.stance}]`).join("; ")}
- PREDICTION OF THE DAY: ${quant.dailyPrediction.dailyBias} | Today Chg: ${quant.dailyPrediction.dayChangePct.toFixed(2)}% | Daily Expected 1-Sigma Range: $${quant.dailyPrediction.projectedLow.toFixed(2)} - $${quant.dailyPrediction.projectedHigh.toFixed(2)} (±${quant.dailyPrediction.expectedMovePct}%) | 20D Support: $${quant.dailyPrediction.support20D.toFixed(2)} | 20D Resistance: $${quant.dailyPrediction.resistance20D.toFixed(2)} | SMA20=$${quant.dailyPrediction.sma20.toFixed(2)}, SMA50=$${quant.dailyPrediction.sma50.toFixed(2)}, RSI14=${quant.dailyPrediction.rsi14}
- WALL STREET GIANTS / INSTITUTIONAL CONSENSUS (${g.hasLiveCoverage ? "Live Sell-Side Consensus" : "MARKTICKR Multi-Desk Model"}): ${g.consensusLabel} across ${g.totalAnalysts} opinions (StrongBuy=${g.strongBuy}, Buy=${g.buy}, Hold=${g.hold}, Sell=${g.sell}, StrongSell=${g.strongSell})${g.targetMean ? ` | Price Targets Low=$${g.targetLow?.toFixed(2) ?? "N/A"}, Mean=$${g.targetMean.toFixed(2)}, High=$${g.targetHigh?.toFixed(2) ?? "N/A"}` : ""}
  Notable Firm / Desk Calls: ${firmSummary}
- Spot Price: $${quant.spotPrice.toFixed(2)} ${quant.currency}
- 1-Year Return: ${quant.oneYearReturnPct.toFixed(2)}%
- Annualized Volatility: ${quant.annualizedVolPct.toFixed(2)}%
- Return Skewness: ${quant.skewness.toFixed(2)} | Excess Kurtosis (fat tails): ${quant.excessKurtosis.toFixed(2)}
- 1-Day 95% VaR: -${quant.var95Pct.toFixed(2)}% | 99% VaR: -${quant.var99Pct.toFixed(2)}% | 95% CVaR (Expected Shortfall): -${quant.cvar95Pct.toFixed(2)}%
- 1-Year Max Drawdown: -${quant.maxDrawdownPct.toFixed(2)}% | Sharpe Proxy: ${quant.sharpeProxy.toFixed(2)}
- Student-t (df=${quant.monteCarlo.degreesOfFreedom}, ${quant.monteCarlo.paths} paths) 12M Monte Carlo Percentiles:
  P5=$${quant.monteCarlo.p5.toFixed(2)}, P25=$${quant.monteCarlo.p25.toFixed(2)}, P50(Median)=$${quant.monteCarlo.p50.toFixed(2)}, P75=$${quant.monteCarlo.p75.toFixed(2)}, P95=$${quant.monteCarlo.p95.toFixed(2)}
  Prob(1Y Gain) = ${quant.monteCarlo.probPositivePct.toFixed(1)}% | Prob(>20% Drawdown) = ${quant.monteCarlo.probDrawdown20Pct.toFixed(1)}%
- Credit & Quantitative Risk Score: ${quant.riskModel.score}/850 (${quant.riskModel.band}), 1Y Stress Proxy = ${quant.riskModel.pd1YrPct}%
  Risk Factor Attributions: ${quant.riskModel.features
    .map((f) => `${f.factor} (${f.valueLabel}: ${f.impactPoints >= 0 ? "+" : ""}${f.impactPoints} pts)`)
    .join("; ")}
- Three-Statement + DCF Scenario Drivers (${quant.dcfDrivers.sourceNote}):
  Base Revenue=$${quant.dcfDrivers.baseRevenueBn}B, Y1 Rev Growth=${quant.dcfDrivers.revenueGrowthPct}%, EBIT Margin=${quant.dcfDrivers.ebitMarginPct}%, WACC=${quant.dcfDrivers.waccPct}%, Terminal g=${quant.dcfDrivers.terminalGrowthPct}%, EV=$${dcf.enterpriseValueBn.toFixed(1)}B, Equity=$${dcf.equityValueBn.toFixed(1)}B${quant.dcfDrivers.isEquity ? `, Implied/Share=$${dcf.impliedSharePrice.toFixed(2)}` : ""}
`;
}

export async function POST(request: Request) {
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

    const question =
      typeof body === "object" && body !== null && "question" in body
        ? (body as { question?: unknown }).question
        : undefined;
    const explicitTicker =
      typeof body === "object" && body !== null && "ticker" in body
        ? (body as { ticker?: unknown }).ticker
        : undefined;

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

    const detectedTicker = detectTickerFromQuery(
      question,
      typeof explicitTicker === "string" ? explicitTicker : undefined
    );

    const quant = detectedTicker
      ? await buildQuantAnalysis(detectedTicker)
      : null;

    const userPrompt = quant
      ? `${question.trim()}\n\n${formatQuantContext(quant)}`
      : question.trim();

    const ai = new GoogleGenAI({
      apiKey: geminiApiKey,
    });

    let response;
    let lastError: unknown;

    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        response = await ai.models.generateContent({
          model: "gemini-3.5-flash-lite",
          contents: userPrompt,
          config: {
            systemInstruction: SYSTEM_PROMPT,
            temperature: 0.25,
            maxOutputTokens: 2600,
          },
        });

        break;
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
          setTimeout(resolve, 1000 * Math.pow(2, attempt))
        );
      }
    }

    if (!response) {
      throw lastError ?? new Error("Gemini did not return a response.");
    }

    const answer = response.text;

    return NextResponse.json({
      answer:
        typeof answer === "string" && answer.trim()
          ? answer
          : "Gemini did not return a response.",
      quant,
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
