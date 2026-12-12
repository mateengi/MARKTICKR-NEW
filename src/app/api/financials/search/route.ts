import { searchCompaniesGlobal } from "@/lib/financialIntelligence/search";
import type { ExchangeCode } from "@/lib/financialIntelligence/types";
import { SECURITY_RATE_LIMIT_POLICIES } from "@/lib/security/rateLimit";
import {
  applyRateLimitHeaders,
  guardEndpointRateLimit,
} from "@/lib/security/routeGuard";
import { NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const rl = await guardEndpointRateLimit(request, {
    rules: SECURITY_RATE_LIMIT_POLICIES.marketPublic,
    customMessage: "Company search rate limit exceeded. Please retry shortly.",
  });
  if (!rl.ok) return rl.response;

  const { searchParams } = new URL(request.url);
  const q = (searchParams.get("q") || "").trim();
  const rawEx = (searchParams.get("exchange") || "ALL").toUpperCase();
  const exchange = (
    ["ALL", "INDIA", "US", "NSE", "BSE", "NASDAQ", "NYSE"].includes(rawEx)
      ? rawEx
      : "ALL"
  ) as "ALL" | "INDIA" | "US" | ExchangeCode;

  if (!q) {
    return applyRateLimitHeaders(
      NextResponse.json({ ok: true, results: [] }),
      rl.headers
    );
  }

  try {
    const results = await searchCompaniesGlobal(q, exchange);
    return applyRateLimitHeaders(
      NextResponse.json({ ok: true, query: q, exchange, results }),
      rl.headers
    );
  } catch {
    return NextResponse.json(
      { ok: false, error: "Company search temporarily unavailable." },
      { status: 500 }
    );
  }
}
