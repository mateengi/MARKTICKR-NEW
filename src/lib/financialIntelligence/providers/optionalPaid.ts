import {
  fetchJsonWithRetry,
  recordFiProviderHealth,
  type StatementBundleResult,
} from "./types";

const AUTH_FAILURE_COOLDOWN_MS = 15 * 60 * 1000;
const negativeProbeCache = new Map<string, { expiresAt: number; status: number }>();

/**
 * Alternative multi-exchange adapter for EODHD.
 * Strictly disabled from returning statements until a valid subscription key & exchange coverage are verified.
 */
export async function probeEodhdStatements(
  symbol: string
): Promise<StatementBundleResult | null> {
  const apiToken = process.env.EODHD_API_KEY?.trim();
  if (!apiToken) {
    recordFiProviderHealth({
      provider: "EODHD",
      configured: false,
      status: "unconfigured",
      lastLatencyMs: null,
      lastError: "EODHD_API_KEY not configured",
      note: "Alternative multi-exchange fundamentals adapter.",
    });
    return null;
  }

  const cachedNeg = negativeProbeCache.get("EODHD");
  if (cachedNeg && cachedNeg.expiresAt > Date.now()) {
    return null;
  }

  const eodSym = symbol.endsWith(".NS")
    ? symbol.replace(/\.NS$/i, ".NSE")
    : symbol.endsWith(".BO")
      ? symbol
      : `${symbol}.US`;

  const res = await fetchJsonWithRetry<Record<string, unknown>>(
    `https://eodhd.com/api/fundamentals/${encodeURIComponent(
      eodSym
    )}?api_token=${encodeURIComponent(apiToken)}&fmt=json`,
    { timeoutMs: 7000, retries: 0 }
  );

  if (!res.ok || !res.data?.Financials) {
    if (res.status === 401 || res.status === 403) {
      negativeProbeCache.set("EODHD", {
        expiresAt: Date.now() + AUTH_FAILURE_COOLDOWN_MS,
        status: res.status,
      });
    }
    recordFiProviderHealth({
      provider: "EODHD",
      configured: true,
      status: res.status === 401 || res.status === 403 ? "unavailable" : "degraded",
      lastLatencyMs: res.latencyMs,
      lastError: res.error || "No Financials object returned",
      note:
        res.status === 401
          ? "EODHD API key rejected (HTTP 401 Unauthenticated); disabled until verified."
          : "EODHD fundamentals adapter.",
    });
    return null;
  }

  recordFiProviderHealth({
    provider: "EODHD",
    configured: true,
    status: "healthy",
    lastLatencyMs: res.latencyMs,
    lastError: null,
    note: "EODHD fundamentals endpoint healthy (read-only verified).",
  });
  return null; // Not enabled for production statement normalization without verified plan approval
}

/**
 * Indian market specialist adapter for IndianAPI.
 * Strictly disabled from returning statements until a valid subscription key & schema are verified.
 */
export async function probeIndianApiStatements(
  symbol: string
): Promise<StatementBundleResult | null> {
  const apiKey = process.env.INDIANAPI_API_KEY?.trim();
  if (!apiKey) {
    recordFiProviderHealth({
      provider: "IndianAPI",
      configured: false,
      status: "unconfigured",
      lastLatencyMs: null,
      lastError: "INDIANAPI_API_KEY not configured",
      note: "Indian market specialist adapter.",
    });
    return null;
  }

  const cachedNeg = negativeProbeCache.get("IndianAPI");
  if (cachedNeg && cachedNeg.expiresAt > Date.now()) {
    return null;
  }

  const bare = symbol.replace(/\.(NS|BO)$/i, "");
  const res = await fetchJsonWithRetry<Record<string, unknown>>(
    `https://stock.indianapi.in/stock?name=${encodeURIComponent(bare)}`,
    {
      headers: { "X-Api-Key": apiKey },
      timeoutMs: 7000,
      retries: 0,
    }
  );

  if (!res.ok || !res.data) {
    if (res.status === 401 || res.status === 403) {
      negativeProbeCache.set("IndianAPI", {
        expiresAt: Date.now() + AUTH_FAILURE_COOLDOWN_MS,
        status: res.status,
      });
    }
    recordFiProviderHealth({
      provider: "IndianAPI",
      configured: true,
      status: res.status === 401 || res.status === 403 ? "unavailable" : "degraded",
      lastLatencyMs: res.latencyMs,
      lastError: res.error || "IndianAPI error",
      note:
        res.status === 401
          ? "IndianAPI key rejected (HTTP 401 Invalid API key); disabled until verified."
          : "IndianAPI specialist adapter.",
    });
    return null;
  }

  recordFiProviderHealth({
    provider: "IndianAPI",
    configured: true,
    status: "healthy",
    lastLatencyMs: res.latencyMs,
    lastError: null,
    note: "IndianAPI specialist endpoint healthy (read-only verified).",
  });
  return null;
}
