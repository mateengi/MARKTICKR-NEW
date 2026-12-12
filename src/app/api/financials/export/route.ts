import {
  analyzeFinancialStatements,
  generateSampleStatements,
  StatementValidationError,
  type StatementDataset,
} from "@/lib/financialAnalysis/engine";
import { exportFinancialAnalysisWorkbook } from "@/lib/financialAnalysis/excelExport";
import { SECURITY_RATE_LIMIT_POLICIES } from "@/lib/security/rateLimit";
import {
  applyRateLimitHeaders,
  guardEndpointRateLimit,
} from "@/lib/security/routeGuard";
import { NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function sanitizeFilenameSlug(raw: string): string {
  const cleaned = raw.replace(/[^A-Za-z0-9_-]+/g, "_").replace(/^_+|_+$/g, "");
  return (cleaned || "COMPANY").slice(0, 40);
}

export async function POST(request: Request) {
  const rl = await guardEndpointRateLimit(request, {
    rules: SECURITY_RATE_LIMIT_POLICIES.marketPublic,
    customMessage: "Export rate limit exceeded. Please retry shortly.",
  });
  if (!rl.ok) return rl.response;

  try {
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return NextResponse.json(
        { ok: false, error: "Invalid JSON payload." },
        { status: 400 }
      );
    }

    const reqObj =
      typeof body === "object" && body !== null
        ? (body as Record<string, unknown>)
        : {};

    let dataset: StatementDataset;
    if (reqObj.dataset && typeof reqObj.dataset === "object") {
      dataset = reqObj.dataset as StatementDataset;
    } else if (reqObj.preset === "troubled" || reqObj.preset === "healthy") {
      dataset = generateSampleStatements(reqObj.preset === "troubled");
    } else {
      return NextResponse.json(
        { ok: false, error: "Provide statement dataset or preset to export." },
        { status: 400 }
      );
    }

    const report = analyzeFinancialStatements(dataset);
    const buffer = await exportFinancialAnalysisWorkbook(report);
    const slug = sanitizeFilenameSlug(
      dataset.symbol || dataset.companyName || "COMPANY"
    );

    return applyRateLimitHeaders(
      new NextResponse(new Uint8Array(buffer), {
        status: 200,
        headers: {
          "Content-Type":
            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          "Content-Disposition": `attachment; filename="MARKTICKR_${slug}_Statement_Analysis.xlsx"`,
          "Cache-Control": "no-store",
        },
      }),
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
      { ok: false, error: "Failed to generate Excel workbook." },
      { status: 500 }
    );
  }
}
