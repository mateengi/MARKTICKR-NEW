import { INDIA_ALL_MARKET_SYMBOLS } from "@/lib/india/universe";
import { validateCandidateQuote } from "@/lib/india/providerSelector";
import {
  getUpstoxConfigStatus,
  isUpstoxPrivateModeEnabled,
} from "@/lib/upstox/config";
import { getSharedUpstoxFeedClient } from "@/lib/upstox/feed";
import {
  resolveSymbolFromUpstoxKey,
  resolveUpstoxInstrumentKeys,
} from "@/lib/upstox/instruments";
import type { UpstoxQuote } from "@/lib/upstox/rest";
import { SECURITY_RATE_LIMIT_POLICIES } from "@/lib/security/rateLimit";
import {
  applyRateLimitHeaders,
  guardEndpointRateLimit,
} from "@/lib/security/routeGuard";
import { NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type StreamTickPayload = {
  symbol: string;
  price: number;
  change: number;
  percentChange: number;
  dayHigh: number | null;
  dayLow: number | null;
  sourceProvider: "upstox_ws";
  sourceTimestamp: string;
};

function isLoopbackHost(request: Request): boolean {
  const host = (request.headers.get("host") || "").toLowerCase();
  return (
    host.startsWith("localhost:") ||
    host === "localhost" ||
    host.startsWith("127.0.0.1:") ||
    host === "127.0.0.1" ||
    host.startsWith("[::1]:") ||
    host === "[::1]"
  );
}

/**
 * Private local-development SSE stream pushing incoming Upstox V3 WebSocket ticks
 * in real time. Fails closed with HTTP 403 in production/Vercel or non-loopback requests.
 */
export async function GET(request: Request) {
  const cfg = getUpstoxConfigStatus();
  if (!cfg.enabled || !isUpstoxPrivateModeEnabled() || !isLoopbackHost(request)) {
    return NextResponse.json(
      {
        error:
          "Real-time Upstox WebSocket streaming is restricted to private local development.",
      },
      { status: 403, headers: { "Cache-Control": "no-store" } }
    );
  }

  const client = getSharedUpstoxFeedClient();
  if (!client) {
    return NextResponse.json(
      { error: "Upstox WebSocket client unavailable." },
      { status: 503, headers: { "Cache-Control": "no-store" } }
    );
  }

  const rl = await guardEndpointRateLimit(request, {
    rules: SECURITY_RATE_LIMIT_POLICIES.marketPublic,
    customMessage: "Stream rate limit exceeded. Please retry shortly.",
  });
  if (!rl.ok) return rl.response;

  const resolved = await resolveUpstoxInstrumentKeys(INDIA_ALL_MARKET_SYMBOLS);
  const keys = Array.from(resolved.keyToSymbol.keys());
  if (keys.length > 0) {
    await client.subscribeInstruments(keys);
  }

  const encoder = new TextEncoder();
  let cleanup: (() => void) | null = null;

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let closed = false;
      const buffered = new Map<string, StreamTickPayload>();
      let flushTimer: ReturnType<typeof setTimeout> | null = null;

      const normalizeTick = (q: UpstoxQuote): StreamTickPayload | null => {
        const rawSym =
          resolved.keyToSymbol.get(q.instrumentKey) ??
          resolveSymbolFromUpstoxKey(q.instrumentKey) ??
          q.symbol;
        if (!rawSym) return null;
        const symbol = rawSym.replace(/\.NS$/i, "");
        const tsMs = Date.parse(q.timestamp);
        const check = validateCandidateQuote(
          {
            provider: "upstox_ws",
            sourceType: "websocket_tick",
            symbol,
            instrumentId: q.instrumentKey,
            ltp: q.ltp,
            open: q.open,
            high: q.high,
            low: q.low,
            prevClose: q.prevClose,
            netChange: q.netChange,
            percentChange: q.percentChange,
            volume: q.volume,
            sourceTimestampMs: Number.isFinite(tsMs) && tsMs > 0 ? tsMs : null,
          },
          { symbol, expectedInstrumentIds: [q.instrumentKey] }
        );
        if (!check.valid) return null;

        return {
          symbol,
          price: q.ltp,
          change: Number(q.netChange.toFixed(2)),
          percentChange: Number(q.percentChange.toFixed(2)),
          dayHigh: q.high,
          dayLow: q.low,
          sourceProvider: "upstox_ws",
          sourceTimestamp: q.timestamp,
        };
      };

      const flush = () => {
        flushTimer = null;
        if (closed || buffered.size === 0) return;
        const ticks = Array.from(buffered.values());
        buffered.clear();
        const payload = {
          updatedAt: ticks[ticks.length - 1]?.sourceTimestamp ?? new Date().toISOString(),
          ticks,
        };
        try {
          controller.enqueue(
            encoder.encode(`event: ticks\ndata: ${JSON.stringify(payload)}\n\n`)
          );
        } catch {
          doClose();
        }
      };

      const enqueueTicks = (quotes: UpstoxQuote[]) => {
        if (closed || !isUpstoxPrivateModeEnabled()) {
          doClose();
          return;
        }
        for (const q of quotes) {
          const normalized = normalizeTick(q);
          if (normalized) {
            buffered.set(normalized.symbol, normalized);
          }
        }
        if (buffered.size > 0 && !flushTimer) {
          flushTimer = setTimeout(flush, 120);
        }
      };

      const unsubscribe = client.subscribeTickUpdates(enqueueTicks);

      // Push initial fresh ticks immediately on connect
      const initial = Array.from(client.getFreshQuotes().values());
      if (initial.length > 0) {
        enqueueTicks(initial);
      }

      const heartbeat = setInterval(() => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(": ping\n\n"));
        } catch {
          doClose();
        }
      }, 15_000);
      if (typeof heartbeat.unref === "function") heartbeat.unref();

      const onAbort = () => doClose();
      request.signal.addEventListener("abort", onAbort, { once: true });

      const doClose = () => {
        if (closed) return;
        closed = true;
        unsubscribe();
        if (flushTimer) {
          clearTimeout(flushTimer);
          flushTimer = null;
        }
        clearInterval(heartbeat);
        request.signal.removeEventListener("abort", onAbort);
        try {
          controller.close();
        } catch {
          // Ignore close errors if already closed
        }
      };

      cleanup = doClose;
    },
    cancel() {
      cleanup?.();
    },
  });

  return applyRateLimitHeaders(
    new Response(stream, {
      headers: {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
        "X-Accel-Buffering": "no",
      },
    }),
    rl.headers
  );
}
