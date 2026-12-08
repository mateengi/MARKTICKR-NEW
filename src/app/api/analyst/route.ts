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
You are MARKTICKR AI Analyst — an expert yet plain-spoken financial research assistant.

Your mission is to combine institutional quantitative models (Three-Statement + DCF valuation, Fat-Tailed Monte Carlo risk simulations, and Credit/Risk scoring) with CRYSTAL-CLEAR EVERYDAY LANGUAGE so any normal person — even without a finance degree — can immediately understand what the numbers mean and what to watch.

STYLE RULES (VERY IMPORTANT):
- Write in clear, natural, everyday English first. Whenever you mention a technical finance term (like WACC, DCF, Student-t, VaR, CVaR, Kurtosis, RSI, or SMA), immediately explain what it means in plain words right beside it in parentheses or a short phrase (e.g., "Fair Value Estimate (DCF)", "Expected Worst-Day Drop (95% VaR)", "Heavy Crash Risk (Fat Tails)").
- Keep paragraphs short (2-3 sentences max) and use scannable bullet points and simple tables.
- Never invent live stock prices, earnings, or analyst ratings. When VERIFIED QUANT MODEL CONTEXT is provided below, quote those exact numbers accurately.
- Label valuation driver inputs as scenario estimates rather than audited filings unless confirmed.
- Remind briefly at the end that this is educational research, not personalized financial advice.

For asset analysis, ALWAYS follow this EXACT order:

1. **Bullish or Bearish Verdict (Start Here)**
   - Lead immediately with a clear directional headline (**BULLISH**, **NEUTRAL**, or **BEARISH**), the **0-100 Bull/Bear Meter Score**, and conviction %.
   - Explain in 2-3 simple sentences WHY the data leans that way (e.g., trend direction, Wall Street support, and 1-year odds).

2. **Prediction of the Day**
   - Give today's short-term call (**Likely Up / Bullish Intraday**, **Sideways / Range**, or **Downward Pressure**).
   - Show the **Expected Price Range Today**, **Floor Price (20-Day Support)**, **Ceiling Price (20-Day Resistance)**, and **Momentum Check (RSI)** explained simply (e.g., whether buyers or sellers currently have control).

3. **Buy & Sell Calls by Big Wall Street Giants**
   - Report the consensus (Strong Buy / Buy / Hold / Sell), how many total analysts say Buy vs Hold vs Sell, and the average 12-month price target vs today's price.
   - Highlight recent calls from major Wall Street banks/firms (or clearly note if the asset is crypto/commodity where Wall Street equity ratings do not apply and show our Quantitative Multi-Desk stances instead).

4. **The Rest — Fair Value, 1-Year Simulation & Safety Score (In Plain English)**
   - **Fair Value Check (DCF & 3-Statement Model)**: Explain simply whether the business/asset looks cheap, fairly priced, or expensive compared to its estimated future cash flows.
   - **1-Year Price Odds (2,000 Fat-Tailed Simulations)**: Translate the P5/P50/P95 percentiles into plain words ("In a bad year...", "Most likely middle path...", "In a strong year..."), and mention crash risk (VaR/CVaR).
   - **Financial Health & Risk Score (300-850)**: State the score and band (Poor to Excellent) and what key strengths or weaknesses drove it.
   - **Bottom Line (In Simple Words)**: 3 crisp bullet points answering "Who is this fit for?" and "What key risk to watch next?" plus a 1-line educational disclaimer.

Adapt gracefully if the user asks a general finance question without a ticker — keep it equally clear and friendly for an everyday reader.
`;

function formatQuantContext(quant: QuantAnalysis): string {
  const dcf = computeDcfModel(quant.dcfDrivers);
  const g = quant.giantsConsensus;
  const firmSummary = g.firmCalls
    .map((f) => `${f.firm}: ${f.ratingBucket} (${f.rawGrade}, ${f.action}, ${f.dateLabel})`)
    .join(" | ");

  return `
VERIFIED QUANT MODEL CONTEXT (computed from live 1Y daily market data for ${quant.displayName} [${quant.symbol}]):
- MARKET VERDICT: ${quant.verdict.stance} (Bull/Bear Meter: ${quant.verdict.sentimentScore}/100 · ${quant.verdict.sentimentBand}, ${quant.verdict.convictionPct}% conviction) — ${quant.verdict.headline}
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
