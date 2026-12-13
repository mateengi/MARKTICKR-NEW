import { NextResponse } from "next/server";
import { SECURITY_RATE_LIMIT_POLICIES } from "@/lib/security/rateLimit";
import {
  applyRateLimitHeaders,
  guardEndpointRateLimit,
  redactSensitiveText,
  requireAdminAuth,
} from "@/lib/security/routeGuard";
import { getDbConfigStatus, type ResearchDatabase } from "./client";
import { runNeonHealthCheck } from "./repository";

if (typeof window !== "undefined") {
  throw new Error("src/lib/research/db/healthHandler.ts is server-only.");
}

export interface ResearchHealthDeps {
  checkHealth?: (
    dbOverride?: ResearchDatabase | null
  ) => Promise<{ ok: boolean; latencyMs: number; error?: string }>;
}

/**
 * Admin-authenticated, read-only Neon PostgreSQL health verification handler.
 * Never writes database records and never exposes connection strings or raw SQL errors.
 */
export async function handleResearchHealthGet(
  request: Request,
  deps?: ResearchHealthDeps
): Promise<NextResponse> {
  const admin = requireAdminAuth(request);
  if (!admin.ok) {
    return admin.response;
  }

  const rl = await guardEndpointRateLimit(request, {
    rules: SECURITY_RATE_LIMIT_POLICIES.marketPublic,
    customMessage: "Research health check rate limit exceeded. Please retry shortly.",
  });
  if (!rl.ok) {
    return rl.response;
  }

  const checkedAt = new Date().toISOString();
  const cfg = getDbConfigStatus();

  if (!cfg.configured) {
    return applyRateLimitHeaders(
      NextResponse.json(
        {
          ok: false,
          configured: false,
          status:
            cfg.reason === "invalid_database_url"
              ? "invalid_config"
              : "unconfigured",
          checkedAt,
        },
        {
          status: 503,
          headers: { "Cache-Control": "no-store" },
        }
      ),
      rl.headers
    );
  }

  const runCheck = deps?.checkHealth ?? runNeonHealthCheck;
  const result = await runCheck();

  if (!result.ok) {
    if (result.error) {
      console.error(
        JSON.stringify({
          ts: checkedAt,
          event: "research_db_health_failed",
          detail: redactSensitiveText(result.error).slice(0, 240),
        })
      );
    }

    return applyRateLimitHeaders(
      NextResponse.json(
        {
          ok: false,
          configured: true,
          status: "unavailable",
          latencyMs: result.latencyMs,
          checkedAt,
        },
        {
          status: 503,
          headers: { "Cache-Control": "no-store" },
        }
      ),
      rl.headers
    );
  }

  return applyRateLimitHeaders(
    NextResponse.json(
      {
        ok: true,
        configured: true,
        status: "connected",
        latencyMs: result.latencyMs,
        checkedAt,
      },
      {
        status: 200,
        headers: { "Cache-Control": "no-store" },
      }
    ),
    rl.headers
  );
}
