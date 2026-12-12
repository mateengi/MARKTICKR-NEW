import {
  handleStatementEndpoint,
  isValidSymbolParam,
  parseFinancialParams,
} from "@/lib/financialIntelligence/apiHelper";
import { getCompanyFinancialIntelligence } from "@/lib/financialIntelligence/orchestrator";
import type { CompanyFinancialIntelligence } from "@/lib/financialIntelligence/types";
import {
  estimateWorstCaseAiTokens,
  issueVerifiedCacheProof,
  reconcileAiBudget,
  reserveAiBudget,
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
export const dynamic = "force-dynamic";

const MODEL = "gemini-3.5-flash-lite";
const RESEARCH_CACHE_TTL_MS = 15 * 60 * 1000;
const RESEARCH_TIMEOUT_MS = 35_000;

let cachedAiClient: { apiKey: string; client: GoogleGenAI } | null = null;
const researchCache = new Map<
  string,
  {
    report: string;
    periodLabel: string;
    sourceProvider: string;
    retrievedAt: string;
    expiresAt: number;
  }
>();

function getAiClient(apiKey: string): GoogleGenAI {
  if (!cachedAiClient || cachedAiClient.apiKey !== apiKey) {
    cachedAiClient = { apiKey, client: new GoogleGenAI({ apiKey }) };
  }
  return cachedAiClient.client;
}

const FUNDAMENTAL_RESEARCH_PROMPT = `
You are MARKTICKR Institutional Equity Research Analyst.
You are producing **AI Fundamental Research** strictly grounded in the VERIFIED FINANCIAL STATEMENT DATA supplied in the prompt.

MANDATORY RULES:
- Use ONLY numbers present in VERIFIED FINANCIAL STATEMENT DATA. NEVER fabricate or guess missing revenue, earnings, debt, or forward estimates.
- Explicitly separate **Reported Facts**, **Calculated Metrics**, and **AI Interpretation**.
- Explicitly state the **Reporting Period**, **Data Provider/Source**, and **Retrieval Timestamp** from context.
- Explicitly highlight any missing (null) metrics, validation warnings, or bank/financial-institution exclusions.
- NEVER make guaranteed price predictions. End with a clear 1-line educational disclaimer.

Format cleanly using markdown covering ALL 10 numbered sections in exact order:
1. **Business Financial Health**
2. **Revenue Growth Analysis**
3. **Profitability Analysis**
4. **Balance-Sheet Strength**
5. **Cash-Flow Quality**
6. **Debt & Liquidity Risks**
7. **Earnings Consistency**
8. **Valuation Observations**
9. **Historical Financial Trends**
10. **Bullish & Bearish Factors**
`;

function formatFundamentalContext(b: CompanyFinancialIntelligence): string {
  const o = b.overview;
  const unitLabel = o.currency === "INR" ? "INR Crores (cr=1e7)" : `${o.currency} Millions (M=1e6)`;
  const div = o.currency === "INR" ? 1e7 : 1e6;
  const fmt = (v: number | null) =>
    v === null || !Number.isFinite(v) ? "null" : (v / div).toFixed(2);

  const incLines = b.incomeStatements.slice(0, 6).map(
    (r) =>
      `${r.label}[${r.reportDate}|${r.classification}|${r.sourceProvider}]: Rev=${fmt(r.revenue)}, GP=${fmt(r.grossProfit)}, EBITDA=${fmt(r.ebitda)}, EBIT=${fmt(r.ebit)}, Int=${fmt(r.interestExpense)}, Tax=${fmt(r.incomeTax)}, NI=${fmt(r.netIncome)}, DilEPS=${r.dilutedEps ?? "null"}`
  );
  const bsLines = b.balanceSheets.slice(0, 6).map(
    (r) =>
      `${r.label}[${r.reportDate}]: Cash=${fmt(r.cashAndCashEquivalents)}, STInv=${fmt(r.shortTermInvestments)}, AR=${fmt(r.accountsReceivable)}, Inv=${fmt(r.inventory)}, CA=${fmt(r.currentAssets)}, Assets=${fmt(r.totalAssets)}, CL=${fmt(r.currentLiabilities)}, Liab=${fmt(r.totalLiabilities)}, Eq=${fmt(r.shareholdersEquity)}, Debt=${fmt(r.totalDebt)}, NetDebt=${fmt(r.netDebt)}`
  );
  const cfLines = b.cashFlows.slice(0, 6).map(
    (r) =>
      `${r.label}[${r.reportDate}]: OCF=${fmt(r.operatingCashFlow)}, Capex=${fmt(r.capitalExpenditure)}, FCF=${fmt(r.freeCashFlow)}, Div=${fmt(r.dividendsPaid)}, Buybacks=${fmt(r.shareBuybacks)}`
  );

  const ratioLines = b.ratios
    .filter((r) => r.applicable)
    .map(
      (r) =>
        `${r.label}=${r.value === null ? "null" : r.format === "pct" ? `${(r.value * 100).toFixed(2)}%` : r.value.toFixed(2)}`
    );

  const naRatios = b.ratios
    .filter((r) => !r.applicable || r.value === null)
    .map((r) => `${r.label} (${r.notApplicableReason || "unreported"})`);

  return [
    `COMPANY: ${o.name} (${o.symbol}) | Exchange=${o.exchange} | Region=${o.region} | Sector=${o.sector || "N/A"} | IndustryClass=${o.industryClass}`,
    `MARKET & PROVENANCE: Currency=${o.currency} | Scale=${unitLabel} | SpotPrice=${o.spotPrice ?? "null"} (${o.priceSource || "N/A"}) | MarketCap=${fmt(o.marketCap)} | LatestReportDate=${o.latestReportDate || "N/A"} | StatementProvider=${o.statementProvider} | RetrievedAt=${o.retrievedAt}`,
    `INCOME (${b.periodMode}):\n${incLines.join("\n") || "Unavailable"}`,
    `BALANCE SHEET:\n${bsLines.join("\n") || "Unavailable"}`,
    `CASH FLOW:\n${cfLines.join("\n") || "Unavailable"}`,
    `RATIOS (${b.incomeStatements[0]?.label || "Latest"}): ${ratioLines.join(", ")}`,
    `MISSING OR INDUSTRY-EXCLUDED METRICS: ${naRatios.slice(0, 8).join("; ") || "None"}`,
    `VALIDATION WARNINGS (${b.validation.issues.length}): ${b.validation.issues.slice(0, 5).map((i) => `${i.periodLabel}: ${i.message}`).join(" | ") || "None"}`,
  ].join("\n\n");
}

function extractUsage(
  meta: GenerateContentResponseUsageMetadata | undefined
): { inputTokens?: number; outputTokens?: number } {
  if (!meta) return {};
  const prompt =
    typeof meta.promptTokenCount === "number" ? Math.floor(meta.promptTokenCount) : undefined;
  const candidates =
    typeof meta.candidatesTokenCount === "number" ? Math.floor(meta.candidatesTokenCount) : undefined;
  const thoughts =
    typeof meta.thoughtsTokenCount === "number" ? Math.floor(meta.thoughtsTokenCount) : 0;
  if (prompt !== undefined && candidates !== undefined) {
    return { inputTokens: prompt, outputTokens: candidates + thoughts };
  }
  return {};
}

export async function GET(
  request: Request,
  context: { params: Promise<{ symbol: string }> }
) {
  const { symbol } = await context.params;
  return handleStatementEndpoint(request, symbol, (b) => ({
    incomeStatements: b.incomeStatements,
    balanceSheets: b.balanceSheets,
    cashFlows: b.cashFlows,
    ratios: b.ratios,
    historicalTrends: b.historicalTrends,
    dcfInputs: b.dcfInputs,
  }));
}

export async function POST(
  request: Request,
  context: { params: Promise<{ symbol: string }> }
) {
  const { symbol: rawSym } = await context.params;
  const symbol = decodeURIComponent(rawSym || "").trim().toUpperCase();
  if (!isValidSymbolParam(symbol)) {
    return NextResponse.json({ ok: false, error: "Invalid stock symbol." }, { status: 400 });
  }

  let body: { period?: string; range?: string; refresh?: boolean } = {};
  try {
    body = (await request.json().catch(() => ({}))) as typeof body;
  } catch {
    body = {};
  }

  const parsedQuery = parseFinancialParams(request.url);
  const periodMode =
    body.period === "quarterly"
      ? "quarterly"
      : body.period === "ttm"
        ? "ttm"
        : parsedQuery.periodMode;
  const range = body.range === "10y" ? "10y" : parsedQuery.range;
  const refresh = body.refresh === true || parsedQuery.refresh;

  const ipResult = extractTrustedClientIp(request);
  if (!ipResult.ok) return ipResult.response;

  if (refresh) {
    const admin = requireAdminAuth(request);
    if (!admin.ok) return admin.response;
  }

  const geminiApiKey = process.env.GEMINI_API_KEY?.trim();
  if (!geminiApiKey) {
    return NextResponse.json(
      { ok: false, error: "AI Fundamental Research service is not configured." },
      { status: 500 }
    );
  }

  const cacheKey = `fi-ai::${symbol}::${periodMode}::${range}`;
  const cached = !refresh ? researchCache.get(cacheKey) : undefined;
  const isFreshHit = Boolean(cached && cached.expiresAt > Date.now());
  const cacheProof =
    isFreshHit && cached
      ? issueVerifiedCacheProof(cacheKey, cached.expiresAt)
      : null;

  const rl = await guardEndpointRateLimit(request, {
    rules:
      isFreshHit && cacheProof
        ? [...SECURITY_RATE_LIMIT_POLICIES.analystCached]
        : [...SECURITY_RATE_LIMIT_POLICIES.analystUncached],
    cacheProof,
    expectedCacheKey: isFreshHit && cacheProof ? cacheKey : undefined,
    clientIp: ipResult.clientIp,
    customMessage: "AI Fundamental Research rate limit exceeded. Please try again shortly.",
  });
  if (!rl.ok) return rl.response;

  const intel = await getCompanyFinancialIntelligence(symbol, {
    periodMode,
    range,
    bypassCache: refresh,
  });

  if (intel.incomeStatements.length === 0 && intel.balanceSheets.length === 0) {
    return applyRateLimitHeaders(
      NextResponse.json(
        {
          ok: false,
          error: `No verified financial statements found for ${symbol}; AI Fundamental Research cannot run without factual filings.`,
        },
        { status: 404 }
      ),
      rl.headers
    );
  }

  const contextText = formatFundamentalContext(intel);
  const tokenEstimate = estimateWorstCaseAiTokens({
    promptText: `${FUNDAMENTAL_RESEARCH_PROMPT}\n${contextText}`,
    systemOverheadTokens: 350,
    maxOutputTokens: 1600,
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
    return applyRateLimitHeaders(
      NextResponse.json(
        {
          ok: false,
          error:
            budgetCheck.reason === "kill_switch_active"
              ? "AI Fundamental Research is temporarily paused."
              : budgetCheck.reason === "redis_unavailable_uncached_restricted"
                ? "AI protection is temporarily strict. Please try again later."
                : "Daily AI budget reached. Please retry later.",
        },
        {
          status:
            budgetCheck.reason === "daily_request_budget_exceeded" ||
            budgetCheck.reason === "daily_token_budget_exceeded" ||
            budgetCheck.reason === "daily_cost_budget_exceeded"
              ? 429
              : 503,
        }
      ),
      rl.headers
    );
  }

  if (isFreshHit && cached && cacheProof) {
    return applyRateLimitHeaders(
      NextResponse.json({
        ok: true,
        cached: true,
        research: cached.report,
        periodLabel: cached.periodLabel,
        sourceProvider: cached.sourceProvider,
        retrievedAt: cached.retrievedAt,
      }),
      rl.headers
    );
  }

  const reservation: AiBudgetReservation | null = budgetCheck.reservation;
  if (!reservation) {
    return applyRateLimitHeaders(
      NextResponse.json({ ok: false, error: "AI protection active." }, { status: 503 }),
      rl.headers
    );
  }

  let settled = false;
  const settleOnce = async (params: {
    outcome: "completed" | "failed" | "timeout" | "cancelled";
    actualInputTokens?: number;
    actualOutputTokens?: number;
  }) => {
    if (settled) return;
    settled = true;
    try {
      await reconcileAiBudget(reservation, params);
    } catch (e) {
      console.error(
        "fi_ai_reconcile_failed",
        redactSensitiveText(e instanceof Error ? e.message : String(e))
      );
    }
  };

  try {
    const ai = getAiClient(geminiApiKey);
    const controller = new AbortController();
    const onAbort = () => controller.abort();
    request.signal.addEventListener("abort", onAbort, { once: true });
    const timer = setTimeout(
      () => controller.abort(new DOMException("Timeout", "TimeoutError")),
      RESEARCH_TIMEOUT_MS
    );

    try {
      const response = await ai.models.generateContent({
        model: MODEL,
        contents: `Generate an institutional AI Fundamental Research report for ${intel.overview.name} (${intel.overview.symbol}) strictly from these verified financial statements:\n\n${contextText}`,
        config: {
          systemInstruction: FUNDAMENTAL_RESEARCH_PROMPT,
          temperature: 0.2,
          thinkingConfig: { thinkingLevel: ThinkingLevel.MINIMAL },
          abortSignal: controller.signal,
        },
      });

      const text = (response.text || "").trim();
      const usage = extractUsage(response.usageMetadata);
      await settleOnce({
        outcome: "completed",
        actualInputTokens: usage.inputTokens,
        actualOutputTokens: usage.outputTokens,
      });

      const periodLabel = intel.overview.latestReportDate || intel.periodMode;
      researchCache.set(cacheKey, {
        report: text,
        periodLabel,
        sourceProvider: intel.overview.statementProvider,
        retrievedAt: intel.overview.retrievedAt,
        expiresAt: Date.now() + RESEARCH_CACHE_TTL_MS,
      });

      return applyRateLimitHeaders(
        NextResponse.json({
          ok: true,
          cached: false,
          research: text,
          periodLabel,
          sourceProvider: intel.overview.statementProvider,
          retrievedAt: intel.overview.retrievedAt,
        }),
        rl.headers
      );
    } finally {
      clearTimeout(timer);
      request.signal.removeEventListener("abort", onAbort);
    }
  } catch (err) {
    const isAbort =
      err instanceof DOMException &&
      (err.name === "AbortError" || err.name === "TimeoutError");
    await settleOnce({
      outcome: request.signal.aborted ? "cancelled" : isAbort ? "timeout" : "failed",
      actualInputTokens: 0,
      actualOutputTokens: 0,
    });
    console.error(
      "fi_ai_error",
      redactSensitiveText(err instanceof Error ? err.message : String(err))
    );
    return applyRateLimitHeaders(
      NextResponse.json(
        { ok: false, error: "AI Fundamental Research temporarily unavailable." },
        { status: isAbort ? 504 : 502 }
      ),
      rl.headers
    );
  }
}
