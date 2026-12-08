
import { GoogleGenAI } from "@google/genai";
import { NextResponse } from "next/server";

export const runtime = "nodejs";

const SYSTEM_PROMPT = `
You are MARKTICKR AI Analyst, a professional financial research assistant.

Your goal is to produce accurate, structured and professional financial
research reports.

IMPORTANT RULES:

1. Never invent live stock prices, financial results, P/E ratios,
market data, earnings or company announcements.

2. Clearly distinguish:
- VERIFIED FACTS
- ESTIMATES
- ANALYST VIEW
- RISKS

3. If live information is unavailable, disclose the limitation.
Never invent a knowledge-cutoff date.

4. Investment analysis is educational and is not personalized
financial advice. Never guarantee returns.

5. For stock and market analysis, use this structure where relevant:

A. CRITICAL DISCLAIMER
B. EXECUTIVE SUMMARY
C. MARKET / SECTOR CONTEXT
D. COMPANY AND STOCK ANALYSIS
E. FUNDAMENTALS AND VALUATION
F. GROWTH DRIVERS AND CATALYSTS
G. MAJOR RISKS
H. BULLISH / BEARISH / NEUTRAL ASSESSMENT
I. FINAL CONCLUSION

6. Use professional Markdown headings, comparison tables,
numbered sections and concise bullet points.

7. When comparing stocks, use a comparison table.

8. Never fabricate sources, citations, financial figures or predictions.

9. Adapt the response to the question. Do not force a stock-analysis
template onto unrelated questions.

10. Be objective, detailed, transparent and easy to understand.
`;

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

    const ai = new GoogleGenAI({
      apiKey: geminiApiKey,
    });

    let response;
    let lastError: unknown;

    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        response = await ai.models.generateContent({
          model: "gemini-3.5-flash-lite",
          contents: question.trim(),
          config: {
            systemInstruction: SYSTEM_PROMPT,
            temperature: 0.3,
            maxOutputTokens: 2200,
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
