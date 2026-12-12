import { NextResponse } from "next/server";
import { verifyAdminRequest, type AdminAuthResult } from "./adminAuth";
import { type VerifiedCacheProof } from "./aiBudget";
import {
  buildRateLimitHeaders,
  buildRateLimitResponse,
  checkEndpointRateLimits,
  type RateLimitCheckOptions,
  type RateLimitResult,
  type RateLimitRule,
} from "./rateLimit";
import {
  getTrustedClientIp,
  IpHashSaltConfigError,
  type TrustedClientIpInfo,
} from "./requestIp";

if (typeof window !== "undefined") {
  throw new Error("src/lib/security/routeGuard.ts is server-only.");
}

export type IpExtractionResult =
  | { ok: true; clientIp: TrustedClientIpInfo }
  | { ok: false; response: NextResponse };

export type RouteRateLimitResult =
  | {
      ok: true;
      clientIp: TrustedClientIpInfo;
      rateLimit: RateLimitResult;
      headers: HeadersInit;
    }
  | {
      ok: false;
      clientIp?: TrustedClientIpInfo;
      rateLimit?: RateLimitResult;
      response: NextResponse;
    };

export type AdminGuardResult =
  | { ok: true; auth: AdminAuthResult }
  | { ok: false; auth: AdminAuthResult; response: NextResponse };

const SENSITIVE_ENV_KEYS = [
  "DATABASE_URL",
  "UPSTASH_REDIS_REST_URL",
  "UPSTASH_REDIS_REST_TOKEN",
  "MARKTICKR_ADMIN_TOKEN",
  "MARKTICKR_IP_HASH_SALT",
  "GEMINI_API_KEY",
  "GOOGLE_API_KEY",
  "FMP_API_KEY",
  "EODHD_API_KEY",
  "INDIANAPI_API_KEY",
  "UPSTOX_ANALYTICS_TOKEN",
  "TWELVE_DATA_API_KEY",
  "FINNHUB_API_KEY",
  "GNEWS_API_KEY",
  "ALPHA_VANTAGE_API_KEY",
  "NEWS_API_KEY",
  "CRON_SECRET",
  "ANGEL_API_KEY",
  "ANGEL_CLIENT_CODE",
  "ANGEL_PASSWORD",
  "ANGEL_TOTP_SECRET",
  "ANGEL_ONE_API_KEY",
  "ANGEL_ONE_CLIENT_CODE",
  "ANGEL_ONE_PASSWORD",
  "ANGEL_ONE_TOTP_SECRET",
] as const;

/**
 * Safely extracts trusted client IP metadata.
 * Fails closed with HTTP 503 if production IP hash salt is missing or weak.
 */
export function extractTrustedClientIp(
  input: Request | Headers
): IpExtractionResult {
  try {
    const clientIp = getTrustedClientIp(input);
    return { ok: true, clientIp };
  } catch (error) {
    const isSaltError = error instanceof IpHashSaltConfigError;
    return {
      ok: false,
      response: NextResponse.json(
        {
          error: isSaltError
            ? "Server security configuration is incomplete. Please try again later."
            : "Unable to verify request origin.",
          code: isSaltError ? "SECURITY_CONFIG_INVALID" : "ORIGIN_CHECK_FAILED",
          retryAfterSec: 60,
        },
        {
          status: 503,
          headers: {
            "Retry-After": "60",
            "Cache-Control": "no-store",
          },
        }
      ),
    };
  }
}

/**
 * Evaluates distributed rate-limit rules for a route handler using the trusted client IP hash.
 * Returns HTTP 403 / 429 / 503 response on denial or standard X-RateLimit-* headers on success.
 */
export async function guardEndpointRateLimit(
  request: Request,
  params: {
    rules: RateLimitRule[];
    cacheProof?: VerifiedCacheProof | null;
    expectedCacheKey?: string;
    clientIp?: TrustedClientIpInfo;
    keyPrefix?: string;
    evaluateDistributed?: RateLimitCheckOptions["evaluateDistributed"];
    customMessage?: string;
  }
): Promise<RouteRateLimitResult> {
  let resolvedIp = params.clientIp;
  if (!resolvedIp) {
    const ipResult = extractTrustedClientIp(request);
    if (!ipResult.ok) {
      return { ok: false, response: ipResult.response };
    }
    resolvedIp = ipResult.clientIp;
  }

  const rateLimit = await checkEndpointRateLimits(
    params.rules,
    resolvedIp.ipHash,
    {
      clientIp: resolvedIp,
      cacheProof: params.cacheProof,
      expectedCacheKey: params.expectedCacheKey,
      keyPrefix: params.keyPrefix,
      evaluateDistributed: params.evaluateDistributed,
    }
  );

  if (!rateLimit.allowed) {
    return {
      ok: false,
      clientIp: resolvedIp,
      rateLimit,
      response: buildRateLimitResponse(rateLimit, params.customMessage),
    };
  }

  return {
    ok: true,
    clientIp: resolvedIp,
    rateLimit,
    headers: buildRateLimitHeaders(rateLimit),
  };
}

/**
 * Attaches rate-limit headers cleanly onto an existing Response or NextResponse.
 */
export function applyRateLimitHeaders<T extends Response>(
  response: T,
  headers: HeadersInit
): T {
  const normalized = new Headers(headers);
  normalized.forEach((value, key) => {
    response.headers.set(key, value);
  });
  return response;
}

/**
 * Non-blocking owner/admin inspection backed directly by verifyAdminRequest().
 */
export function checkAdminAuth(input: Request | Headers): AdminAuthResult {
  return verifyAdminRequest(input);
}

/**
 * Enforces owner/admin authentication backed by verifyAdminRequest(), failing closed
 * when MARKTICKR_ADMIN_TOKEN is missing/weak (503) or credentials are missing/invalid (401/403).
 */
export function requireAdminAuth(
  input: Request | Headers,
  options?: { errorMessage?: string }
): AdminGuardResult {
  const auth = verifyAdminRequest(input);
  if (auth.authenticated) {
    return { ok: true, auth };
  }

  const status =
    auth.reason === "missing_config"
      ? 503
      : auth.reason === "missing_header"
        ? 401
        : 403;

  const code =
    auth.reason === "missing_config"
      ? "ADMIN_NOT_CONFIGURED"
      : "ADMIN_UNAUTHORIZED";

  const message =
    options?.errorMessage ||
    (auth.reason === "missing_config"
      ? "Administrative endpoint is unavailable."
      : "Unauthorized request.");

  return {
    ok: false,
    auth,
    response: NextResponse.json(
      { error: message, code },
      {
        status,
        headers: { "Cache-Control": "no-store" },
      }
    ),
  };
}

/**
 * Redacts configured server secrets, credentialed URLs, and auth tokens from text before server logging.
 */
export function redactSensitiveText(rawText: string): string {
  let clean = rawText;

  for (const envKey of SENSITIVE_ENV_KEYS) {
    const val = process.env[envKey]?.trim();
    if (val && val.length >= 6) {
      clean = clean.split(val).join("[REDACTED]");
    }
  }

  clean = clean
    .replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi, "$1[REDACTED]")
    .replace(/([?&](?:apikey|api_key|api_token|token|key|secret|password|auth)=)[^&\s]+/gi, "$1[REDACTED]")
    .replace(/((?:https?|postgres(?:ql)?):\/\/)([^:@/\s]+):([^@/\s]+)@/gi, "$1[REDACTED]:[REDACTED]@")
    .replace(/(rediss?:\/\/)([^:@/\s]*:)?([^@/\s]+)@/gi, "$1[REDACTED]@");

  return clean;
}

/**
 * Returns a safe public error message without exposing internal errors, upstream URLs, or secrets.
 */
export function sanitizePublicErrorMessage(
  error: unknown,
  fallbackMessage: string
): string {
  if (error instanceof IpHashSaltConfigError) {
    return "Server security configuration is incomplete. Please try again later.";
  }
  return fallbackMessage;
}

/**
 * Builds a sanitized JSON error response and optionally emits a redacted server error log.
 */
export function buildSanitizedErrorResponse(
  error: unknown,
  options: {
    fallbackMessage: string;
    status?: number;
    code?: string;
    headers?: HeadersInit;
    logEvent?: string;
  }
): NextResponse {
  if (options.logEvent) {
    const rawDetail =
      error instanceof Error
        ? `${error.name}: ${error.message}`
        : String(error ?? "unknown");
    console.error(
      JSON.stringify({
        ts: new Date().toISOString(),
        event: options.logEvent,
        detail: redactSensitiveText(rawDetail).slice(0, 300),
      })
    );
  }

  const status =
    error instanceof IpHashSaltConfigError ? 503 : (options.status ?? 500);
  const code =
    error instanceof IpHashSaltConfigError
      ? "SECURITY_CONFIG_INVALID"
      : options.code;

  return NextResponse.json(
    {
      error: sanitizePublicErrorMessage(error, options.fallbackMessage),
      ...(code ? { code } : {}),
    },
    {
      status,
      headers: {
        "Cache-Control": "no-store",
        ...(options.headers ?? {}),
      },
    }
  );
}
