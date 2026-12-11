import {
  getUpstoxAnalyticsToken,
  getUpstoxConfigStatus,
  setLastUpstoxStatus,
  type UpstoxConfigReason,
} from "./config";

if (typeof window !== "undefined") {
  throw new Error("src/lib/upstox/rest.ts is server-only.");
}

const UPSTOX_QUOTES_V3_URL = "https://api.upstox.com/v3/market-quote/quotes";
const MAX_BATCH_KEYS = 250; // Well within Upstox V3 500-key limit

export type UpstoxDataFreshness =
  | "live_stream"
  | "initial_feed"
  | "rest_snapshot"
  | "cached";

export type UpstoxQuote = {
  instrumentKey: string;
  symbol?: string;
  ltp: number;
  open: number | null;
  high: number | null;
  low: number | null;
  prevClose: number | null;
  netChange: number;
  percentChange: number;
  volume: number | null;
  week52High: number | null;
  week52Low: number | null;
  timestamp: string;
  freshness: UpstoxDataFreshness;
};

export type UpstoxRestResult = {
  ok: boolean;
  quotes: Map<string, UpstoxQuote>;
  errorCode?:
    | UpstoxConfigReason
    | "UPSTOX_UNAUTHORIZED"
    | "UPSTOX_RATE_LIMITED"
    | "UPSTOX_UPSTREAM_ERROR";
  errorMessage?: string;
};

function toFinite(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : null;
}

function toPositiveFinite(v: unknown): number | null {
  const n = toFinite(v);
  return n !== null && n > 0 ? n : null;
}

function normalizeTimestamp(rawTs: unknown): string {
  if (typeof rawTs === "number" && Number.isFinite(rawTs) && rawTs > 0) {
    const ms = rawTs < 10_000_000_000 ? rawTs * 1000 : rawTs;
    return new Date(ms).toISOString();
  }
  if (typeof rawTs === "string" && rawTs.trim()) {
    const asNum = Number(rawTs);
    if (Number.isFinite(asNum) && asNum > 0) {
      const ms = asNum < 10_000_000_000 ? asNum * 1000 : asNum;
      return new Date(ms).toISOString();
    }
    const parsed = Date.parse(rawTs);
    if (!Number.isNaN(parsed)) {
      return new Date(parsed).toISOString();
    }
  }
  return new Date().toISOString();
}

/**
 * Fetches V3 Full Market Quotes from Upstox using the Analytics Token (private dev only).
 * Fails closed in production and validates every quote strictly (rejecting <= 0 or NaN prices).
 */
export async function fetchUpstoxRestQuotes(
  instrumentKeys: string[],
  keyToSymbol?: Map<string, string>
): Promise<UpstoxRestResult> {
  const cfg = getUpstoxConfigStatus();
  const token = getUpstoxAnalyticsToken();
  const quotes = new Map<string, UpstoxQuote>();

  if (!cfg.enabled || !token) {
    return {
      ok: false,
      quotes,
      errorCode: cfg.reason,
      errorMessage:
        cfg.reason === "disabled_in_production"
          ? "Upstox integration is disabled in production."
          : cfg.reason === "missing_analytics_token"
            ? "UPSTOX_ANALYTICS_TOKEN is not configured."
            : "Upstox private development mode is not enabled.",
    };
  }

  const uniqueKeys = Array.from(
    new Set(instrumentKeys.map((k) => k.trim()).filter(Boolean))
  );
  if (uniqueKeys.length === 0) {
    return { ok: true, quotes };
  }

  const symbolLookupByTradingSym = new Map<string, string>();
  if (keyToSymbol) {
    for (const [key, sym] of keyToSymbol.entries()) {
      symbolLookupByTradingSym.set(sym.toUpperCase(), key);
    }
  }

  try {
    for (let i = 0; i < uniqueKeys.length; i += MAX_BATCH_KEYS) {
      if (i > 0) {
        await new Promise((resolve) => setTimeout(resolve, 150));
      }

      const batch = uniqueKeys.slice(i, i + MAX_BATCH_KEYS);
      const url = `${UPSTOX_QUOTES_V3_URL}?instrument_key=${encodeURIComponent(
        batch.join(",")
      )}`;

      const res = await fetch(url, {
        method: "GET",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        cache: "no-store",
        signal: AbortSignal.timeout(8000),
      });

      if (res.status === 401 || res.status === 403) {
        setLastUpstoxStatus("invalid_or_unauthorized_token");
        return {
          ok: false,
          quotes,
          errorCode: "UPSTOX_UNAUTHORIZED",
          errorMessage: "Upstox Analytics Token was rejected or unauthorized.",
        };
      }

      if (res.status === 429) {
        setLastUpstoxStatus("rate_limited_429");
        return {
          ok: false,
          quotes,
          errorCode: "UPSTOX_RATE_LIMITED",
          errorMessage: "Upstox REST API rate limit exceeded.",
        };
      }

      if (!res.ok) {
        setLastUpstoxStatus(`rest_http_${res.status}`);
        return {
          ok: false,
          quotes,
          errorCode: "UPSTOX_UPSTREAM_ERROR",
          errorMessage: `Upstox REST snapshot unavailable (HTTP ${res.status}).`,
        };
      }

      const json = (await res.json()) as {
        status?: unknown;
        data?: Record<string, unknown>;
      };

      const dataObj =
        json && typeof json === "object" && json.data && typeof json.data === "object"
          ? json.data
          : null;

      if (!dataObj) {
        continue;
      }

      for (const [entryKey, rawVal] of Object.entries(dataObj)) {
        if (!rawVal || typeof rawVal !== "object") continue;
        const item = rawVal as Record<string, unknown>;

        const ltp = toPositiveFinite(item.last_price);
        if (ltp === null) continue;

        let instrumentKey =
          typeof item.instrument_token === "string"
            ? item.instrument_token.trim()
            : "";

        if (!instrumentKey && entryKey.includes("|")) {
          instrumentKey = entryKey.trim();
        } else if (!instrumentKey && entryKey.includes(":")) {
          const parsedSym = entryKey.split(":")[1]?.trim().toUpperCase();
          if (parsedSym && symbolLookupByTradingSym.has(parsedSym)) {
            instrumentKey = symbolLookupByTradingSym.get(parsedSym)!;
          }
        }
        if (!instrumentKey) continue;

        const ohlc =
          item.ohlc && typeof item.ohlc === "object"
            ? (item.ohlc as Record<string, unknown>)
            : null;

        const rawNetChange = toFinite(item.net_change);
        const derivedPrevClose =
          rawNetChange !== null && ltp - rawNetChange > 0
            ? Number((ltp - rawNetChange).toFixed(4))
            : null;
        const prevClose =
          toPositiveFinite(item.prev_close_price) ??
          derivedPrevClose ??
          toPositiveFinite(ohlc?.close);
        const netChange =
          rawNetChange ??
          (prevClose !== null ? ltp - prevClose : 0);
        const percentChange =
          prevClose !== null && prevClose > 0
            ? (netChange / prevClose) * 100
            : (toFinite(item.percent_change) ?? 0);

        const resolvedSymbol = keyToSymbol?.get(instrumentKey);

        quotes.set(instrumentKey, {
          instrumentKey,
          ...(resolvedSymbol ? { symbol: resolvedSymbol } : {}),
          ltp,
          open: toPositiveFinite(ohlc?.open),
          high: toPositiveFinite(ohlc?.high),
          low: toPositiveFinite(ohlc?.low),
          prevClose,
          netChange,
          percentChange,
          volume:
            toPositiveFinite(item.volume) ?? toPositiveFinite(ohlc?.volume),
          week52High: toPositiveFinite(item.year_high),
          week52Low: toPositiveFinite(item.year_low),
          timestamp: normalizeTimestamp(
            item.last_trade_time ?? ohlc?.ts ?? item.timestamp
          ),
          freshness: "rest_snapshot",
        });
      }
    }

    if (quotes.size > 0) {
      setLastUpstoxStatus("rest_ok");
    }
    return { ok: true, quotes };
  } catch {
    setLastUpstoxStatus("rest_network_error");
    return {
      ok: false,
      quotes,
      errorCode: "UPSTOX_UPSTREAM_ERROR",
      errorMessage: "Failed to reach Upstox V3 market quote endpoint.",
    };
  }
}
