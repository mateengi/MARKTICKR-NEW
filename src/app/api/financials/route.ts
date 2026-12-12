import {
  analyzeFinancialStatements,
  checkBalance,
  generateSampleStatements,
  StatementValidationError,
  type StatementAnalysisReport,
  type StatementDataset,
} from "@/lib/financialAnalysis/engine";
import {
  DEFAULT_AUTO_SCAN_TICKERS,
  fetchCompanyStatements,
} from "@/lib/financialAnalysis/companyLoader";
import {
  applyRateLimitHeaders,
  guardEndpointRateLimit,
  requireAdminAuth,
} from "@/lib/security/routeGuard";
import { SECURITY_RATE_LIMIT_POLICIES } from "@/lib/security/rateLimit";
import { NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export interface AutoScanSummary {
  symbol: string;
  companyName: string;
  currencyUnit: string;
  source: string;
  latestYear: string;
  periods: number;
  revCagr: number | null;
  niCagr: number | null;
  altmanZ: number | null;
  altmanZone: "Safe" | "Grey" | "Distress" | null;
  piotroski: number | null;
  piotroskiBand: "Strong" | "Moderate" | "Weak" | null;
  redFlagCount: number;
  warningCount: number;
}

function handleAnalysisResult(dataset: StatementDataset, rateHeaders?: HeadersInit) {
  try {
    const report = analyzeFinancialStatements(dataset);
    const res = NextResponse.json({
      ok: true,
      report,
    });
    return rateHeaders ? applyRateLimitHeaders(res, rateHeaders) : res;
  } catch (err) {
    if (err instanceof StatementValidationError) {
      const balanceChecks =
        err.code === "UNBALANCED_SHEET" ? checkBalance(dataset, 0.01) : [];
      const res = NextResponse.json(
        {
          ok: false,
          code: err.code,
          error: err.message,
          details: err.details,
          dataset,
          balanceChecks,
        },
        { status: 422 }
      );
      return rateHeaders ? applyRateLimitHeaders(res, rateHeaders) : res;
    }
    throw err;
  }
}

export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const autoScan = searchParams.get("autoScan") === "1";
    const refresh = searchParams.get("refresh") === "1";
    const rawTickers = (searchParams.get("tickers") || "").trim();
    const symbol = (searchParams.get("symbol") || "").trim();
    const preset = (searchParams.get("preset") || "healthy").toLowerCase();

    if (refresh) {
      const admin = requireAdminAuth(request);
      if (!admin.ok) return admin.response;
    }

    const rl = await guardEndpointRateLimit(request, {
      rules: SECURITY_RATE_LIMIT_POLICIES.marketPublic,
      customMessage: "Financial analysis rate limit exceeded. Please retry shortly.",
    });
    if (!rl.ok) return rl.response;

    if (autoScan) {
      const requested = rawTickers
        ? rawTickers
            .split(",")
            .map((t) => t.trim().toUpperCase())
            .filter(Boolean)
            .slice(0, 8)
        : [...DEFAULT_AUTO_SCAN_TICKERS];

      const settled = await Promise.allSettled(
        requested.map(async (sym) => {
          const { dataset, warnings } = await fetchCompanyStatements(sym, {
            bypassCache: refresh,
          });
          if (!dataset) return null;
          const report = analyzeFinancialStatements(dataset);
          return { sym, report, warnings };
        })
      );

      const summaries: AutoScanSummary[] = [];
      const reportsBySymbol: Record<string, StatementAnalysisReport> = {};

      for (const item of settled) {
        if (item.status !== "fulfilled" || !item.value) continue;
        const { sym, report } = item.value;
        const latestZ = report.altmanZ[report.altmanZ.length - 1] ?? null;
        const latestPio = report.piotroski[report.piotroski.length - 1] ?? null;
        reportsBySymbol[sym] = report;
        summaries.push({
          symbol: sym,
          companyName: report.dataset.companyName,
          currencyUnit: report.dataset.currencyUnit,
          source: report.dataset.source || "Annual Corporate Statements",
          latestYear:
            report.dataset.years[report.dataset.years.length - 1] ?? "",
          periods: report.cagr.periods,
          revCagr: report.cagr.revenue,
          niCagr: report.cagr.netIncome,
          altmanZ: latestZ ? latestZ.zScore : null,
          altmanZone: latestZ ? latestZ.zone : null,
          piotroski: latestPio ? latestPio.score : null,
          piotroskiBand: latestPio ? latestPio.band : null,
          redFlagCount: report.redFlags.length,
          warningCount: report.dataset.warnings?.length ?? 0,
        });
      }

      return applyRateLimitHeaders(
        NextResponse.json({
          ok: true,
          scannedAt: new Date().toISOString(),
          summaries,
          reportsBySymbol,
        }),
        rl.headers
      );
    }

    if (symbol) {
      const { dataset, warnings } = await fetchCompanyStatements(symbol, {
        bypassCache: refresh,
      });
      if (!dataset) {
        return applyRateLimitHeaders(
          NextResponse.json(
            {
              ok: false,
              code: "COMPANY_LOAD_FAILED",
              error: warnings[0] || `Unable to load statements for ${symbol}.`,
              warnings,
            },
            { status: 404 }
          ),
          rl.headers
        );
      }
      return handleAnalysisResult(dataset, rl.headers);
    }

    const sample = generateSampleStatements(preset === "troubled");
    return handleAnalysisResult(sample, rl.headers);
  } catch {
    return NextResponse.json(
      { ok: false, error: "Failed to run financial statement analysis." },
      { status: 500 }
    );
  }
}

export async function POST(request: Request) {
  const rl = await guardEndpointRateLimit(request, {
    rules: SECURITY_RATE_LIMIT_POLICIES.marketPublic,
    customMessage: "Financial analysis rate limit exceeded. Please retry shortly.",
  });
  if (!rl.ok) return rl.response;

  try {
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return applyRateLimitHeaders(
        NextResponse.json(
          { ok: false, error: "Invalid JSON payload." },
          { status: 400 }
        ),
        rl.headers
      );
    }

    const reqObj =
      typeof body === "object" && body !== null
        ? (body as Record<string, unknown>)
        : {};

    if (reqObj.dataset && typeof reqObj.dataset === "object") {
      return handleAnalysisResult(reqObj.dataset as StatementDataset, rl.headers);
    }

    return applyRateLimitHeaders(
      NextResponse.json(
        { ok: false, error: "Provide a statement dataset payload." },
        { status: 400 }
      ),
      rl.headers
    );
  } catch (err) {
    if (err instanceof StatementValidationError) {
      return NextResponse.json(
        {
          ok: false,
          code: err.code,
          error: err.message,
          details: err.details,
        },
        { status: 422 }
      );
    }
    return NextResponse.json(
      { ok: false, error: "Unable to analyze financial statements." },
      { status: 500 }
    );
  }
}
