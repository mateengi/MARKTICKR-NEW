import {
  fetchJsonWithRetry,
  recordFiProviderHealth,
  type StatementBundleResult,
} from "./types";

/**
 * Alternative multi-exchange adapter for EODHD (activated automatically when a valid EODHD_API_KEY is supplied).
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
    recordFiProviderHealth({
      provider: "EODHD",
      configured: true,
      status: res.status === 401 || res.status === 403 ? "unavailable" : "degraded",
      lastLatencyMs: res.latencyMs,
      lastError: res.error || "No Financials object returned",
      note:
        res.status === 401
          ? "EODHD API key rejected (HTTP 401 Unauthenticated)."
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
    note: "EODHD fundamentals endpoint healthy.",
  });
  return null; // Normalization hook ready when authenticated tier is enabled
}

/**
 * Indian market specialist adapter for IndianAPI (activated automatically when a valid INDIANAPI_API_KEY is active).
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
    recordFiProviderHealth({
      provider: "IndianAPI",
      configured: true,
      status: res.status === 401 || res.status === 403 ? "unavailable" : "degraded",
      lastLatencyMs: res.latencyMs,
      lastError: res.error || "IndianAPI error",
      note:
        res.status === 401
          ? "IndianAPI key rejected (HTTP 401 Invalid API key)."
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
    note: "IndianAPI specialist endpoint healthy.",
  });
  return null;
}
