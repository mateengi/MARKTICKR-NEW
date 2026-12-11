import {
  getLastUpstoxStatus,
  getUpstoxConfigStatus,
  isUpstoxPrivateModeEnabled,
} from "./config";
import {
  getSharedUpstoxFeedClient,
  type UpstoxFeedV3Client,
} from "./feed";
import { resolveUpstoxInstrumentKeys } from "./instruments";
import {
  fetchUpstoxRestQuotes,
  type UpstoxDataFreshness,
  type UpstoxQuote,
} from "./rest";

if (typeof window !== "undefined") {
  throw new Error("src/lib/upstox/index.ts is server-only.");
}

export * from "./config";
export * from "./feed";
export * from "./instruments";
export * from "./rest";

export type UpstoxEngineResult = {
  enabled: boolean;
  quotesBySymbol: Map<string, UpstoxQuote>;
  freshness: UpstoxDataFreshness | "unavailable";
  streamConnected: boolean;
  status: string;
};

/**
 * Fetches live private-dev Upstox quotes for the requested MARKTICKR symbols.
 * Priority: live V3 WebSocket stream ticks -> V3 REST snapshot -> empty (clean fallback to Angel One / Yahoo).
 * Always fails closed in production or when UPSTOX_PRIVATE_MODE !== "true".
 */
export async function fetchUpstoxPrivateMarketQuotes(
  symbols: string[],
  options: {
    preferStream?: boolean;
    forceRestRefresh?: boolean;
    feedClient?: UpstoxFeedV3Client | null;
  } = {}
): Promise<UpstoxEngineResult> {
  const cfg = getUpstoxConfigStatus();
  if (!cfg.enabled || !isUpstoxPrivateModeEnabled()) {
    return {
      enabled: false,
      quotesBySymbol: new Map(),
      freshness: "unavailable",
      streamConnected: false,
      status: cfg.reason,
    };
  }

  const { symbolToKey, keyToSymbol, uniqueKeys } =
    await resolveUpstoxInstrumentKeys(symbols);

  if (uniqueKeys.length === 0) {
    return {
      enabled: true,
      quotesBySymbol: new Map(),
      freshness: "unavailable",
      streamConnected: false,
      status: "no_mapped_instruments",
    };
  }

  const preferStream = options.preferStream !== false;
  const feedClient =
    options.feedClient !== undefined
      ? options.feedClient
      : preferStream
        ? getSharedUpstoxFeedClient()
        : null;

  const keyQuotes = new Map<string, UpstoxQuote>();
  let liveStreamHits = 0;
  let initialFeedHits = 0;

  if (feedClient) {
    await feedClient.subscribeInstruments(uniqueKeys);
    const streamQuotes = feedClient.getFreshQuotes();
    for (const key of uniqueKeys) {
      const q = streamQuotes.get(key);
      if (q && q.ltp > 0) {
        keyQuotes.set(key, q);
        if (q.freshness === "live_stream") liveStreamHits++;
        else if (q.freshness === "initial_feed") initialFeedHits++;
      }
    }
  }

  const missingKeys = options.forceRestRefresh
    ? uniqueKeys
    : uniqueKeys.filter((k) => !keyQuotes.has(k));

  let restHits = 0;
  if (missingKeys.length > 0) {
    const restRes = await fetchUpstoxRestQuotes(missingKeys, keyToSymbol);
    for (const [key, q] of restRes.quotes.entries()) {
      const existing = keyQuotes.get(key);
      // Do not overwrite fresher live_stream tick with a REST snapshot
      if (
        !options.forceRestRefresh &&
        existing &&
        existing.freshness === "live_stream"
      ) {
        continue;
      }
      keyQuotes.set(key, q);
      restHits++;
    }
  }

  const quotesBySymbol = new Map<string, UpstoxQuote>();
  for (const [sym, key] of symbolToKey.entries()) {
    const q = keyQuotes.get(key);
    if (q && q.ltp > 0) {
      quotesBySymbol.set(sym, {
        ...q,
        symbol: sym,
      });
    }
  }

  const freshness: UpstoxDataFreshness | "unavailable" =
    liveStreamHits > 0 && restHits === 0
      ? "live_stream"
      : initialFeedHits > 0 && restHits === 0
        ? "initial_feed"
        : restHits > 0 || keyQuotes.size > 0
          ? "rest_snapshot"
          : "unavailable";

  return {
    enabled: true,
    quotesBySymbol,
    freshness,
    streamConnected: Boolean(feedClient?.isConnected()),
    status: getLastUpstoxStatus(),
  };
}
