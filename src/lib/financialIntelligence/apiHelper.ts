import { SECURITY_RATE_LIMIT_POLICIES } from "@/lib/security/rateLimit";
import {
  applyRateLimitHeaders,
  guardEndpointRateLimit,
  requireAdminAuth,
} from "@/lib/security/routeGuard";
import { NextResponse } from "next/server";
import { getCompanyFinancialIntelligence } from "./orchestrator";
import type { HistoryRange, StatementPeriodType } from "./types";

export function parseFinancialParams(url: string): {
  periodMode: StatementPeriodType;
  range: HistoryRange;
  refresh: boolean;
} {
  const { searchParams } = new URL(url);
  const rawPeriod = (searchParams.get("period") || "annual").toLowerCase();
  const periodMode: StatementPeriodType =
    rawPeriod === "quarterly" || rawPeriod === "quarter"
      ? "quarterly"
      : rawPeriod === "ttm"
        ? "ttm"
        : "annual";

  const rawRange = (searchParams.get("range") || "5y").toLowerCase();
  const range: HistoryRange = rawRange === "10y" ? "10y" : "5y";
  const refresh = searchParams.get("refresh") === "1";

  return { periodMode, range, refresh };
}

export function isValidSymbolParam(raw: string): boolean {
  const clean = decodeURIComponent(raw).trim().toUpperCase();
  return /^[A-Z0-9.:&-]{1,24}$/.test(clean);
}

export async function handleStatementEndpoint(
  request: Request,
  rawSymbol: string,
  selector: (
    bundle: Awaited<ReturnType<typeof getCompanyFinancialIntelligence>>
  ) => Record<string, unknown>
) {
  const symbol = decodeURIComponent(rawSymbol || "").trim();
  if (!isValidSymbolParam(symbol)) {
    return NextResponse.json(
      { ok: false, error: "Invalid stock symbol." },
      { status: 400 }
    );
  }

  const { periodMode, range, refresh } = parseFinancialParams(request.url);

  if (refresh) {
    const admin = requireAdminAuth(request);
    if (!admin.ok) return admin.response;
  }

  const rl = await guardEndpointRateLimit(request, {
    rules: SECURITY_RATE_LIMIT_POLICIES.marketPublic,
    customMessage: "Financial data rate limit exceeded. Please retry shortly.",
  });
  if (!rl.ok) return rl.response;

  try {
    const bundle = await getCompanyFinancialIntelligence(symbol, {
      periodMode,
      range,
      bypassCache: refresh,
    });

    const res = NextResponse.json({
      ok: true,
      overview: bundle.overview,
      periodMode: bundle.periodMode,
      range: bundle.range,
      validation: bundle.validation,
      discrepancies: bundle.discrepancies ?? [],
      dataQuality: bundle.dataQuality ?? null,
      evidenceLedger: bundle.evidenceLedger ?? [],
      providerHealth: bundle.providerHealth,
      availabilityNote: bundle.availabilityNote,
      ...selector(bundle),
    });
    return applyRateLimitHeaders(res, rl.headers);
  } catch {
    return NextResponse.json(
      { ok: false, error: "Unable to retrieve financial statements right now." },
      { status: 500 }
    );
  }
}
