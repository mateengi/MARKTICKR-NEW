import { NextResponse } from "next/server";
import { handleResearchHealthGet } from "@/lib/research/db/healthHandler";
import { getAiBudgetStatus } from "@/lib/security/aiBudget";
import { getRateLimitStatus } from "@/lib/security/rateLimit";
import {
  getRedisConfigStatus,
  getRedisHealthReport,
} from "@/lib/security/redis";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/research/health
 *
 * Delegates fail-closed admin authentication, rate limiting, and read-only
 * Neon PostgreSQL health checks to `handleResearchHealthGet`. When the request
 * reaches the database check cleanly (post-auth, post-rate-limit), attaches
 * sanitized Redis, AI budget, and rate-limiter telemetry without exposing
 * credentials, connection URLs, or internal keys.
 */
export async function GET(request: Request) {
  const baseResponse = await handleResearchHealthGet(request);

  if (!baseResponse.ok && baseResponse.status !== 503) {
    return baseResponse;
  }

  const baseBody = (await baseResponse
    .clone()
    .json()
    .catch(() => null)) as Record<string, unknown> | null;

  // Pre-auth / pre-rate-limit 503 errors (e.g. missing admin token or IP salt)
  // do not carry `configured`; return them directly without leaking telemetry.
  if (!baseBody || typeof baseBody.configured !== "boolean") {
    return baseResponse;
  }

  const [aiBudget, redis, redisConfig, rateLimit] = await Promise.all([
    getAiBudgetStatus(),
    Promise.resolve(getRedisHealthReport()),
    Promise.resolve(getRedisConfigStatus()),
    Promise.resolve(getRateLimitStatus()),
  ]);

  const headers = new Headers(baseResponse.headers);
  headers.set("Cache-Control", "no-store");

  return NextResponse.json(
    {
      ...baseBody,
      infrastructure: {
        redis,
        redisConfig,
        aiBudget,
        rateLimit,
      },
    },
    {
      status: baseResponse.status,
      headers,
    }
  );
}
