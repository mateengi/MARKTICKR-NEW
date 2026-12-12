import { isUpstoxPrivateModeEnabled } from "@/lib/upstox/config";

if (typeof window !== "undefined") {
  throw new Error("src/lib/india/providerSelector.ts is server-only.");
}

export type IndiaProviderId =
  | "upstox_ws"
  | "upstox_rest"
  | "angel_one"
  | "yahoo";

export type IndiaSourceType =
  | "websocket_tick"
  | "rest_snapshot"
  | "exchange_rest"
  | "delayed_poll";

export type ProviderConnectionStatus =
  | "healthy"
  | "degraded"
  | "unavailable"
  | "disabled_in_production";

export type ProviderCandidateQuote = {
  provider: IndiaProviderId;
  sourceType: IndiaSourceType;
  symbol: string;
  instrumentId?: string | null;
  ltp: number;
  open: number | null;
  high: number | null;
  low: number | null;
  prevClose: number | null;
  netChange: number;
  percentChange: number;
  volume: number | null;
  week52High?: number | null;
  week52Low?: number | null;
  /** Actual exchange / feed timestamp in epoch ms (null if upstream did not supply one) */
  sourceTimestampMs: number | null;
  /** Optional market session state ("REGULAR", "CLOSED", etc.) */
  marketState?: string;
  /** Measured delivery/request latency in ms */
  latencyMs?: number | null;
};

export type ProviderDiscrepancy = {
  symbol: string;
  primaryProvider: IndiaProviderId;
  secondaryProvider: IndiaProviderId;
  primaryLtp: number;
  secondaryLtp: number;
  diffPct: number;
  primaryTimestamp: string | null;
  secondaryTimestamp: string | null;
};

export type ProviderFallbackEvent = {
  ts: string;
  symbol?: string;
  fromProvider: IndiaProviderId;
  toProvider: IndiaProviderId | "none";
  reason: string;
};

export type ProviderHealthSummary = {
  provider: IndiaProviderId;
  sourceType: IndiaSourceType;
  connectionStatus: ProviderConnectionStatus;
  lastSuccessfulUpdate: string | null;
  dataAgeMs: number | null;
  averageLatencyMs: number | null;
  invalidQuoteCount: number;
  consecutiveFailures: number;
  fallbackCount: number;
  discrepancyCount: number;
  lastError?: string;
};

export type IndiaProviderHealthReport = {
  generatedAt: string;
  activePrimaryProvider: IndiaProviderId | "none";
  upstoxAllowedInEnvironment: boolean;
  providers: ProviderHealthSummary[];
  recentFallbacks: ProviderFallbackEvent[];
  discrepancies: ProviderDiscrepancy[];
};

export type SelectedQuoteResult = {
  quote: ProviderCandidateQuote | null;
  completenessScore: number;
  rejectedReasons: string[];
};

const MAX_IMPOSSIBLE_PRICE = 10_000_000;
const DISCREPANCY_THRESHOLD_PCT = 1.0;
const MAX_STORED_EVENTS = 40;
const MAX_CONSECUTIVE_FAILURES_BEFORE_TRIP = 3;
const RECOVERY_COOLDOWN_MS = 30_000;
const LIVE_STREAM_MAX_AGE_MS = 60_000;

const PROVIDER_SOURCE_TYPE: Record<IndiaProviderId, IndiaSourceType> = {
  upstox_ws: "websocket_tick",
  upstox_rest: "rest_snapshot",
  angel_one: "exchange_rest",
  yahoo: "delayed_poll",
};

const PROVIDER_PREFERENCE_RANK: Record<IndiaProviderId, number> = {
  upstox_ws: 4,
  upstox_rest: 3,
  angel_one: 2,
  yahoo: 1,
};

type InternalProviderState = {
  lastSuccessAtMs: number | null;
  lastSourceTimestampMs: number | null;
  latencySamplesMs: number[];
  invalidQuoteCount: number;
  consecutiveFailures: number;
  trippedUntilMs: number;
  fallbackCount: number;
  discrepancyCount: number;
  lastError?: string;
  connected?: boolean;
};

function createInitialProviderStates(): Record<
  IndiaProviderId,
  InternalProviderState
> {
  return {
    upstox_ws: {
      lastSuccessAtMs: null,
      lastSourceTimestampMs: null,
      latencySamplesMs: [],
      invalidQuoteCount: 0,
      consecutiveFailures: 0,
      trippedUntilMs: 0,
      fallbackCount: 0,
      discrepancyCount: 0,
      connected: false,
    },
    upstox_rest: {
      lastSuccessAtMs: null,
      lastSourceTimestampMs: null,
      latencySamplesMs: [],
      invalidQuoteCount: 0,
      consecutiveFailures: 0,
      trippedUntilMs: 0,
      fallbackCount: 0,
      discrepancyCount: 0,
    },
    angel_one: {
      lastSuccessAtMs: null,
      lastSourceTimestampMs: null,
      latencySamplesMs: [],
      invalidQuoteCount: 0,
      consecutiveFailures: 0,
      trippedUntilMs: 0,
      fallbackCount: 0,
      discrepancyCount: 0,
    },
    yahoo: {
      lastSuccessAtMs: null,
      lastSourceTimestampMs: null,
      latencySamplesMs: [],
      invalidQuoteCount: 0,
      consecutiveFailures: 0,
      trippedUntilMs: 0,
      fallbackCount: 0,
      discrepancyCount: 0,
    },
  };
}

let providerStates = createInitialProviderStates();
const recentFallbackEvents: ProviderFallbackEvent[] = [];
const recentDiscrepancies: ProviderDiscrepancy[] = [];
const freshestQuoteMemory = new Map<string, ProviderCandidateQuote>();

function pushBounded<T>(arr: T[], item: T, max = MAX_STORED_EVENTS): void {
  arr.push(item);
  if (arr.length > max) {
    arr.splice(0, arr.length - max);
  }
}

export function isUpstoxProvider(provider: IndiaProviderId): boolean {
  return provider === "upstox_ws" || provider === "upstox_rest";
}

/**
 * Validates numeric, OHLC consistency, and mapped instrument identity on a candidate quote.
 */
export function validateCandidateQuote(
  candidate: ProviderCandidateQuote,
  expected?: {
    symbol: string;
    expectedInstrumentIds?: string[];
  }
): { valid: boolean; reason?: string } {
  if (isUpstoxProvider(candidate.provider) && !isUpstoxPrivateModeEnabled()) {
    return { valid: false, reason: "upstox_disabled_in_environment" };
  }

  if (expected) {
    if (
      candidate.symbol.trim().toUpperCase() !==
      expected.symbol.trim().toUpperCase()
    ) {
      return { valid: false, reason: "symbol_mismatch" };
    }
    if (
      expected.expectedInstrumentIds &&
      expected.expectedInstrumentIds.length > 0 &&
      candidate.instrumentId
    ) {
      const normalizedActual = candidate.instrumentId.trim().toUpperCase();
      const allowed = expected.expectedInstrumentIds.map((id) =>
        id.trim().toUpperCase()
      );
      if (!allowed.includes(normalizedActual)) {
        return { valid: false, reason: "instrument_id_mismatch" };
      }
    }
  }

  if (
    typeof candidate.ltp !== "number" ||
    !Number.isFinite(candidate.ltp) ||
    candidate.ltp <= 0 ||
    candidate.ltp > MAX_IMPOSSIBLE_PRICE
  ) {
    return { valid: false, reason: "invalid_ltp" };
  }

  if (
    typeof candidate.netChange !== "number" ||
    !Number.isFinite(candidate.netChange) ||
    typeof candidate.percentChange !== "number" ||
    !Number.isFinite(candidate.percentChange) ||
    candidate.percentChange <= -100 ||
    candidate.percentChange > 1000
  ) {
    return { valid: false, reason: "invalid_change" };
  }

  if (
    candidate.prevClose !== null &&
    (!Number.isFinite(candidate.prevClose) || candidate.prevClose <= 0)
  ) {
    return { valid: false, reason: "invalid_prev_close" };
  }

  if (
    candidate.high !== null &&
    candidate.low !== null &&
    candidate.high < candidate.low
  ) {
    return { valid: false, reason: "ohlc_high_below_low" };
  }

  if (
    candidate.volume !== null &&
    (!Number.isFinite(candidate.volume) || candidate.volume < 0)
  ) {
    return { valid: false, reason: "invalid_volume" };
  }

  if (
    candidate.sourceTimestampMs !== null &&
    (!Number.isFinite(candidate.sourceTimestampMs) ||
      candidate.sourceTimestampMs <= 0)
  ) {
    return { valid: false, reason: "invalid_timestamp" };
  }

  return { valid: true };
}

/**
 * Scores completeness (0-5) across LTP, prevClose, OHLC, volume, and percentChange.
 */
export function computeQuoteCompleteness(
  candidate: ProviderCandidateQuote
): number {
  let score = 0;
  if (Number.isFinite(candidate.ltp) && candidate.ltp > 0) score += 1;
  if (candidate.prevClose !== null && candidate.prevClose > 0) score += 1;
  if (
    candidate.open !== null &&
    candidate.high !== null &&
    candidate.low !== null
  ) {
    score += 1;
  }
  if (candidate.volume !== null && candidate.volume >= 0) score += 1;
  if (Number.isFinite(candidate.percentChange)) score += 1;
  return score;
}

export function recordProviderRequestOutcome(params: {
  provider: IndiaProviderId;
  ok: boolean;
  latencyMs?: number;
  errorCode?: string;
  connected?: boolean;
}): void {
  const st = providerStates[params.provider];
  if (params.connected !== undefined) {
    st.connected = params.connected;
  }
  if (
    typeof params.latencyMs === "number" &&
    Number.isFinite(params.latencyMs) &&
    params.latencyMs >= 0
  ) {
    st.latencySamplesMs.push(Math.round(params.latencyMs));
    if (st.latencySamplesMs.length > 50) {
      st.latencySamplesMs.shift();
    }
  }

  if (params.ok) {
    st.consecutiveFailures = 0;
    st.trippedUntilMs = 0;
    st.lastError = undefined;
    st.lastSuccessAtMs = Date.now();
  } else {
    st.consecutiveFailures += 1;
    st.lastError = params.errorCode || "provider_error";
    if (st.consecutiveFailures >= MAX_CONSECUTIVE_FAILURES_BEFORE_TRIP) {
      st.trippedUntilMs = Date.now() + RECOVERY_COOLDOWN_MS;
    }
  }
}

export function isProviderCircuitHealthy(
  provider: IndiaProviderId,
  nowMs = Date.now()
): boolean {
  if (isUpstoxProvider(provider) && !isUpstoxPrivateModeEnabled()) {
    return false;
  }
  const st = providerStates[provider];
  if (st.trippedUntilMs > nowMs) {
    return false;
  }
  return true;
}

function recordDiscrepancy(d: ProviderDiscrepancy): void {
  providerStates[d.primaryProvider].discrepancyCount += 1;
  providerStates[d.secondaryProvider].discrepancyCount += 1;
  pushBounded(recentDiscrepancies, d);
}

function recordFallback(evt: ProviderFallbackEvent): void {
  providerStates[evt.fromProvider].fallbackCount += 1;
  pushBounded(recentFallbackEvents, evt);
}

function isStreamQuoteFreshForLiveSession(
  candidate: ProviderCandidateQuote,
  nowMs: number
): boolean {
  if (candidate.provider !== "upstox_ws") return true;
  if (candidate.sourceTimestampMs === null) return false;
  // If any provider explicitly indicates REGULAR live session, reject stale >60s WS ticks
  if (candidate.marketState === "REGULAR") {
    return nowMs - candidate.sourceTimestampMs <= LIVE_STREAM_MAX_AGE_MS;
  }
  // Outside active trading hours, retain exchange-close WS ticks unless much older than REST/fallback
  return true;
}

/**
 * Evaluates multiple provider candidates for a single symbol using:
 * production restrictions, validity, mapped instrument check, circuit health,
 * exchange-timestamp freshness, completeness, and consensus/discrepancy detection.
 */
export function selectBestIndiaQuote(
  symbol: string,
  candidates: ProviderCandidateQuote[],
  options: {
    expectedInstrumentIdsByProvider?: Partial<Record<IndiaProviderId, string[]>>;
    nowMs?: number;
  } = {}
): SelectedQuoteResult {
  const nowMs = options.nowMs ?? Date.now();
  const upstoxAllowed = isUpstoxPrivateModeEnabled();
  const rejectedReasons: string[] = [];
  const validCandidates: Array<{
    quote: ProviderCandidateQuote;
    completeness: number;
  }> = [];

  for (const candidate of candidates) {
    if (isUpstoxProvider(candidate.provider) && !upstoxAllowed) {
      rejectedReasons.push(`${candidate.provider}:disabled_in_production`);
      continue;
    }

    const expectedIds =
      options.expectedInstrumentIdsByProvider?.[candidate.provider];
    const check = validateCandidateQuote(candidate, {
      symbol,
      expectedInstrumentIds: expectedIds,
    });

    if (!check.valid) {
      providerStates[candidate.provider].invalidQuoteCount += 1;
      rejectedReasons.push(`${candidate.provider}:${check.reason}`);
      continue;
    }

    if (!isProviderCircuitHealthy(candidate.provider, nowMs)) {
      rejectedReasons.push(`${candidate.provider}:circuit_open`);
      continue;
    }

    if (!isStreamQuoteFreshForLiveSession(candidate, nowMs)) {
      rejectedReasons.push(`${candidate.provider}:stale_stream_tick`);
      continue;
    }

    const st = providerStates[candidate.provider];
    st.lastSuccessAtMs = nowMs;
    if (
      candidate.sourceTimestampMs !== null &&
      (st.lastSourceTimestampMs === null ||
        candidate.sourceTimestampMs > st.lastSourceTimestampMs)
    ) {
      st.lastSourceTimestampMs = candidate.sourceTimestampMs;
    }
    if (
      typeof candidate.latencyMs === "number" &&
      Number.isFinite(candidate.latencyMs) &&
      candidate.latencyMs >= 0
    ) {
      st.latencySamplesMs.push(Math.round(candidate.latencyMs));
      if (st.latencySamplesMs.length > 50) {
        st.latencySamplesMs.shift();
      }
    }

    validCandidates.push({
      quote: candidate,
      completeness: computeQuoteCompleteness(candidate),
    });
  }

  // Flag pairwise price discrepancies > 1.0% rather than silently blending conflicting prices
  for (let i = 0; i < validCandidates.length; i++) {
    for (let j = i + 1; j < validCandidates.length; j++) {
      const a = validCandidates[i].quote;
      const b = validCandidates[j].quote;
      const base = Math.min(a.ltp, b.ltp);
      const diffPct = base > 0 ? (Math.abs(a.ltp - b.ltp) / base) * 100 : 0;
      if (diffPct >= DISCREPANCY_THRESHOLD_PCT) {
        recordDiscrepancy({
          symbol: symbol.toUpperCase(),
          primaryProvider: a.provider,
          secondaryProvider: b.provider,
          primaryLtp: a.ltp,
          secondaryLtp: b.ltp,
          diffPct: Number(diffPct.toFixed(2)),
          primaryTimestamp:
            a.sourceTimestampMs !== null
              ? new Date(a.sourceTimestampMs).toISOString()
              : null,
          secondaryTimestamp:
            b.sourceTimestampMs !== null
              ? new Date(b.sourceTimestampMs).toISOString()
              : null,
        });
      }
    }
  }

  const normalizedKey = symbol.trim().toUpperCase();
  const heldQuote = freshestQuoteMemory.get(normalizedKey);
  if (
    heldQuote &&
    isUpstoxProvider(heldQuote.provider) &&
    !upstoxAllowed
  ) {
    freshestQuoteMemory.delete(normalizedKey);
  }

  if (validCandidates.length === 0) {
    if (
      heldQuote &&
      (!isUpstoxProvider(heldQuote.provider) || upstoxAllowed)
    ) {
      return {
        quote: heldQuote,
        completenessScore: computeQuoteCompleteness(heldQuote),
        rejectedReasons,
      };
    }
    return { quote: null, completenessScore: 0, rejectedReasons };
  }

  // Sort candidates by:
  // 1) Verified source timestamp freshness (newer timestamp wins; known timestamps beat unknown when within active window)
  // 2) Provider rank (upstox_ws > upstox_rest > angel_one > yahoo)
  // 3) Completeness score (0-5)
  validCandidates.sort((a, b) => {
    const tsA = a.quote.sourceTimestampMs;
    const tsB = b.quote.sourceTimestampMs;

    if (tsA !== null && tsB !== null) {
      // During live market hours, allow 2s jitter within the same tick;
      // after market close (CLOSED), treat same-day close settlement feeds within 1h equally so preferred provider rank wins
      const bothClosed =
        a.quote.marketState !== "REGULAR" && b.quote.marketState !== "REGULAR";
      const toleranceMs = bothClosed ? 60 * 60 * 1000 : 2000;
      if (Math.abs(tsA - tsB) > toleranceMs) {
        return tsB - tsA;
      }
    } else if (tsA !== null && tsB === null) {
      return -1;
    } else if (tsA === null && tsB !== null) {
      return 1;
    }

    const rankDiff =
      PROVIDER_PREFERENCE_RANK[b.quote.provider] -
      PROVIDER_PREFERENCE_RANK[a.quote.provider];
    if (rankDiff !== 0) return rankDiff;

    return b.completeness - a.completeness;
  });

  const chosen = validCandidates[0];

  // Never replace a held fresher valid quote with an older incoming quote
  const currentHeld = freshestQuoteMemory.get(normalizedKey);
  if (
    currentHeld &&
    (!isUpstoxProvider(currentHeld.provider) || upstoxAllowed) &&
    currentHeld.sourceTimestampMs !== null &&
    chosen.quote.sourceTimestampMs !== null &&
    chosen.quote.sourceTimestampMs < currentHeld.sourceTimestampMs
  ) {
    rejectedReasons.push(
      `${chosen.quote.provider}:older_than_held_quote`
    );
    return {
      quote: currentHeld,
      completenessScore: computeQuoteCompleteness(currentHeld),
      rejectedReasons,
    };
  }

  freshestQuoteMemory.set(normalizedKey, chosen.quote);

  // Record fallback event if preferred live provider for current environment was bypassed
  const expectedTop: IndiaProviderId = upstoxAllowed
    ? "upstox_ws"
    : "angel_one";
  if (
    chosen.quote.provider !== expectedTop &&
    !(upstoxAllowed && chosen.quote.provider === "upstox_rest" && !providerStates.upstox_ws.connected)
  ) {
    const preferredFailed = rejectedReasons.find((r) =>
      r.startsWith(`${expectedTop}:`)
    );
    if (preferredFailed) {
      recordFallback({
        ts: new Date(nowMs).toISOString(),
        symbol: normalizedKey,
        fromProvider: expectedTop,
        toProvider: chosen.quote.provider,
        reason: preferredFailed.split(":")[1] || "unavailable",
      });
    }
  }

  return {
    quote: chosen.quote,
    completenessScore: chosen.completeness,
    rejectedReasons,
  };
}

/**
 * Generates an accurate diagnostic health report across all Indian market providers.
 */
export function getIndiaProviderHealthReport(
  activePrimary: IndiaProviderId | "none" = "none",
  nowMs = Date.now()
): IndiaProviderHealthReport {
  const upstoxAllowed = isUpstoxPrivateModeEnabled();
  const ids: IndiaProviderId[] = [
    "upstox_ws",
    "upstox_rest",
    "angel_one",
    "yahoo",
  ];

  const providers: ProviderHealthSummary[] = ids.map((id) => {
    const st = providerStates[id];
    let connectionStatus: ProviderConnectionStatus;

    if (isUpstoxProvider(id) && !upstoxAllowed) {
      connectionStatus = "disabled_in_production";
    } else if (st.trippedUntilMs > nowMs) {
      connectionStatus = "unavailable";
    } else if (id === "upstox_ws") {
      if (st.connected && st.lastSuccessAtMs !== null) {
        connectionStatus = "healthy";
      } else if (st.consecutiveFailures > 0 || st.lastError) {
        connectionStatus = "degraded";
      } else {
        connectionStatus = "unavailable";
      }
    } else if (st.consecutiveFailures > 0) {
      connectionStatus = "degraded";
    } else if (st.lastSuccessAtMs !== null) {
      connectionStatus = "healthy";
    } else {
      connectionStatus = "unavailable";
    }

    const avgLatency =
      st.latencySamplesMs.length > 0
        ? Math.round(
            st.latencySamplesMs.reduce((a, b) => a + b, 0) /
              st.latencySamplesMs.length
          )
        : null;

    const dataAgeMs =
      st.lastSourceTimestampMs !== null
        ? Math.max(0, nowMs - st.lastSourceTimestampMs)
        : null;

    return {
      provider: id,
      sourceType: PROVIDER_SOURCE_TYPE[id],
      connectionStatus,
      lastSuccessfulUpdate:
        st.lastSuccessAtMs !== null
          ? new Date(st.lastSuccessAtMs).toISOString()
          : null,
      dataAgeMs,
      averageLatencyMs: avgLatency,
      invalidQuoteCount: st.invalidQuoteCount,
      consecutiveFailures: st.consecutiveFailures,
      fallbackCount: st.fallbackCount,
      discrepancyCount: st.discrepancyCount,
      ...(st.lastError ? { lastError: st.lastError } : {}),
    };
  });

  return {
    generatedAt: new Date(nowMs).toISOString(),
    activePrimaryProvider: activePrimary,
    upstoxAllowedInEnvironment: upstoxAllowed,
    providers,
    recentFallbacks: recentFallbackEvents.slice(-15),
    discrepancies: recentDiscrepancies.slice(-20),
  };
}

export function resetIndiaProviderSelectorForTests(): void {
  providerStates = createInitialProviderStates();
  recentFallbackEvents.length = 0;
  recentDiscrepancies.length = 0;
  freshestQuoteMemory.clear();
}
