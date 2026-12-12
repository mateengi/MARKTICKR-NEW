import { getUpstashRedis } from "@/lib/security/redis";

export type IndiaStaticFundamental = {
  symbol: string;
  companyId: string | null;
  marketCapCr: number | null;
  pe: number | null;
  bookValue: number | null;
  divYieldPct: number | null;
  rocePct: number | null;
  roePct: number | null;
  debtToEquity: number | null;
  fiftyDayAvg: number | null;
  twoHundredDayAvg: number | null;
  week52High: number | null;
  week52Low: number | null;
  fetchedAt: number;
  expiresAt: number;
};

const SCREENER_HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
  Accept: "text/html,application/json",
};

const FUNDAMENTALS_TTL_MS = 6 * 60 * 60 * 1000; // 6 hours
const FUNDAMENTALS_REDIS_TTL_S = 6 * 60 * 60;
const FAILURE_BACKOFF_MS = 90 * 1000;
const REDIS_FUNDAMENTALS_KEY = "mtk:india:fundamentals:v2";

const fundamentalsStore = new Map<string, IndiaStaticFundamental>();
const failureUntilStore = new Map<string, number>();
let redisHydratedOnce = false;
let backgroundWarmPromise: Promise<void> | null = null;
let rateLimitedUntil = 0;

function toScreenerSlug(yahooSymbol: string): string {
  return yahooSymbol
    .trim()
    .toUpperCase()
    .replace(/^NSE:/, "")
    .replace(/^BSE:/, "")
    .replace(/\.(NS|BO)$/i, "");
}

function parseFirstNumber(raw: string): number | null {
  const m = raw.match(/-?\d[\d,]*(?:\.\d+)?/);
  if (!m) return null;
  const num = Number(m[0].replace(/,/g, ""));
  return Number.isFinite(num) ? num : null;
}

function parsePairNumbers(raw: string): [number | null, number | null] {
  const matches = [...raw.matchAll(/-?\d[\d,]*(?:\.\d+)?/g)].map((m) =>
    Number(m[0].replace(/,/g, ""))
  );
  const first = matches[0] !== undefined && Number.isFinite(matches[0]) ? matches[0] : null;
  const second = matches[1] !== undefined && Number.isFinite(matches[1]) ? matches[1] : null;
  return [first, second];
}

function extractBalanceSheetLastRowMap(html: string): Record<string, number | null> {
  const match = html.match(/<section id="balance-sheet"[\s\S]*?<\/section>/i);
  if (!match) return {};
  const out: Record<string, number | null> = {};
  for (const tr of match[0].matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)) {
    const tds = [...tr[1].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)].map((m) =>
      m[1]
        .replace(/&nbsp;/g, " ")
        .replace(/<[^>]+>/g, " ")
        .replace(/\s+/g, " ")
        .trim()
    );
    if (tds.length < 2) continue;
    const label = tds[0].replace(/\s*\+\s*$/, "").trim().toLowerCase();
    const lastCell = tds[tds.length - 1];
    out[label] = parseFirstNumber(lastCell);
  }
  return out;
}

/**
 * Parses official Screener.in company HTML ratios, balance sheet D/E, 52W range, and companyId.
 */
export function parseScreenerFundamentalsHtml(
  html: string,
  symbol: string
): Omit<IndiaStaticFundamental, "fiftyDayAvg" | "twoHundredDayAvg"> | null {
  const ulMatch = html.match(/<ul id="top-ratios"[\s\S]*?<\/ul>/i);
  if (!ulMatch) return null;

  let marketCapCr: number | null = null;
  let pe: number | null = null;
  let bookValue: number | null = null;
  let divYieldPct: number | null = null;
  let rocePct: number | null = null;
  let roePct: number | null = null;
  let week52High: number | null = null;
  let week52Low: number | null = null;

  for (const li of ulMatch[0].matchAll(/<li[^>]*>([\s\S]*?)<\/li>/gi)) {
    const text = li[1]
      .replace(/&nbsp;/g, " ")
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    if (!text) continue;

    if (/^Market Cap\b/i.test(text)) {
      const val = parseFirstNumber(text.replace(/^Market Cap/i, ""));
      if (val !== null && val > 0) marketCapCr = Math.round(val);
    } else if (/^Stock P\/E\b/i.test(text)) {
      const val = parseFirstNumber(text.replace(/^Stock P\/E/i, ""));
      if (val !== null && val > 0) pe = Number(val.toFixed(1));
    } else if (/^Book Value\b/i.test(text)) {
      const val = parseFirstNumber(text.replace(/^Book Value/i, ""));
      if (val !== null && val > 0) bookValue = Number(val.toFixed(2));
    } else if (/^Dividend Yield\b/i.test(text)) {
      const val = parseFirstNumber(text.replace(/^Dividend Yield/i, ""));
      if (val !== null && val >= 0) divYieldPct = Number(val.toFixed(2));
    } else if (/^ROCE\b/i.test(text)) {
      const val = parseFirstNumber(text.replace(/^ROCE/i, ""));
      if (val !== null) rocePct = Number(val.toFixed(1));
    } else if (/^ROE\b/i.test(text)) {
      const val = parseFirstNumber(text.replace(/^ROE/i, ""));
      if (val !== null) roePct = Number(val.toFixed(1));
    } else if (/^High\s*\/\s*Low\b/i.test(text)) {
      const [h, l] = parsePairNumbers(text.replace(/^High\s*\/\s*Low/i, ""));
      if (h !== null && h > 0) week52High = h;
      if (l !== null && l > 0) week52Low = l;
    }
  }

  const bs = extractBalanceSheetLastRowMap(html);
  const borrowings = bs["borrowings"] ?? bs["debt"] ?? null;
  const eqCap = bs["equity capital"] ?? 0;
  const reserves = bs["reserves"] ?? 0;
  const totalEquity =
    bs["equity capital"] !== undefined || bs["reserves"] !== undefined
      ? eqCap + reserves
      : null;
  const debtToEquity =
    borrowings !== null && totalEquity !== null && totalEquity > 0
      ? Number((borrowings / totalEquity).toFixed(2))
      : null;

  const companyId = html.match(/data-company-id="(\d+)"/)?.[1] ?? null;

  if (
    marketCapCr === null &&
    pe === null &&
    bookValue === null &&
    roePct === null &&
    rocePct === null
  ) {
    return null;
  }

  const now = Date.now();
  return {
    symbol: symbol.toUpperCase(),
    companyId,
    marketCapCr,
    pe,
    bookValue,
    divYieldPct,
    rocePct,
    roePct,
    debtToEquity,
    week52High,
    week52Low,
    fetchedAt: now,
    expiresAt: now + FUNDAMENTALS_TTL_MS,
  };
}

/**
 * Parses Screener chart payload for latest 50 DMA and 200 DMA values.
 */
export function parseScreenerDmaPayload(
  payload: unknown
): { fiftyDayAvg: number | null; twoHundredDayAvg: number | null } {
  if (!payload || typeof payload !== "object") {
    return { fiftyDayAvg: null, twoHundredDayAvg: null };
  }
  const datasets = (payload as { datasets?: unknown[] }).datasets;
  if (!Array.isArray(datasets)) {
    return { fiftyDayAvg: null, twoHundredDayAvg: null };
  }

  let fiftyDayAvg: number | null = null;
  let twoHundredDayAvg: number | null = null;

  for (const ds of datasets) {
    if (!ds || typeof ds !== "object") continue;
    const metric = String((ds as { metric?: unknown }).metric || "").toUpperCase();
    const values = (ds as { values?: unknown[] }).values;
    if (!Array.isArray(values) || values.length === 0) continue;
    const last = values[values.length - 1];
    if (!Array.isArray(last) || last.length < 2) continue;
    const num = Number(last[1]);
    if (!Number.isFinite(num) || num <= 0) continue;
    if (metric === "DMA50") fiftyDayAvg = Number(num.toFixed(2));
    if (metric === "DMA200") twoHundredDayAvg = Number(num.toFixed(2));
  }

  return { fiftyDayAvg, twoHundredDayAvg };
}

async function fetchScreenerOne(
  yahooSymbol: string
): Promise<IndiaStaticFundamental | null> {
  if (Date.now() < rateLimitedUntil) return null;

  const slug = toScreenerSlug(yahooSymbol);
  for (const suffix of ["/consolidated/", "/"]) {
    try {
      const res = await fetch(
        `https://www.screener.in/company/${encodeURIComponent(slug)}${suffix}`,
        {
          headers: SCREENER_HEADERS,
          cache: "no-store",
          signal: AbortSignal.timeout(3500),
        }
      );
      if (res.status === 429) {
        rateLimitedUntil = Date.now() + 60_000;
        return null;
      }
      if (!res.ok) continue;

      const html = await res.text();
      const parsed = parseScreenerFundamentalsHtml(html, yahooSymbol);
      if (!parsed) continue;

      let fiftyDayAvg: number | null = null;
      let twoHundredDayAvg: number | null = null;

      if (parsed.companyId) {
        try {
          const chartRes = await fetch(
            `https://www.screener.in/api/company/${parsed.companyId}/chart/?q=Price-DMA50-DMA200-Volume&days=365`,
            {
              headers: SCREENER_HEADERS,
              cache: "no-store",
              signal: AbortSignal.timeout(2200),
            }
          );
          if (chartRes.status === 429) {
            rateLimitedUntil = Date.now() + 60_000;
          } else if (chartRes.ok) {
            const chartJson = (await chartRes.json()) as unknown;
            const dma = parseScreenerDmaPayload(chartJson);
            fiftyDayAvg = dma.fiftyDayAvg;
            twoHundredDayAvg = dma.twoHundredDayAvg;
          }
        } catch {
          // Ratios remain valid even if DMA chart timed out
        }
      }

      return {
        ...parsed,
        fiftyDayAvg,
        twoHundredDayAvg,
      };
    } catch {
      // Try next suffix or fail cleanly
    }
  }
  return null;
}

async function loadFromRedisOnce(): Promise<void> {
  if (redisHydratedOnce) return;
  redisHydratedOnce = true;

  if (!process.env.UPSTASH_REDIS_REST_URL || !process.env.UPSTASH_REDIS_REST_TOKEN) {
    return;
  }
  const redis = getUpstashRedis();
  if (!redis) return;

  try {
    const raw = await redis.get<Record<string, IndiaStaticFundamental>>(
      REDIS_FUNDAMENTALS_KEY
    );
    if (!raw || typeof raw !== "object") return;
    const now = Date.now();
    for (const [sym, item] of Object.entries(raw)) {
      if (item && typeof item === "object" && item.expiresAt > now) {
        fundamentalsStore.set(sym.toUpperCase(), item);
      }
    }
  } catch {
    // Cache read failure falls back cleanly to live fetch
  }
}

async function persistToRedis(): Promise<void> {
  if (!process.env.UPSTASH_REDIS_REST_URL || !process.env.UPSTASH_REDIS_REST_TOKEN) {
    return;
  }
  const redis = getUpstashRedis();
  if (!redis || fundamentalsStore.size === 0) return;

  try {
    const now = Date.now();
    const payload: Record<string, IndiaStaticFundamental> = {};
    for (const [k, v] of fundamentalsStore.entries()) {
      if (v.expiresAt > now) payload[k] = v;
    }
    if (Object.keys(payload).length > 0) {
      await redis.set(REDIS_FUNDAMENTALS_KEY, payload, {
        ex: FUNDAMENTALS_REDIS_TTL_S,
      });
    }
  } catch {
    // Ignore non-critical Redis write failures
  }
}

async function fetchBatch(
  symbols: string[],
  concurrency: number,
  pauseMs = 0
): Promise<boolean> {
  let updatedAny = false;
  for (let i = 0; i < symbols.length; i += concurrency) {
    if (Date.now() < rateLimitedUntil) break;
    const slice = symbols.slice(i, i + concurrency);
    await Promise.all(
      slice.map(async (sym) => {
        const key = sym.toUpperCase();
        const item = await fetchScreenerOne(key);
        if (item) {
          fundamentalsStore.set(key, item);
          failureUntilStore.delete(key);
          updatedAny = true;
        } else {
          failureUntilStore.set(key, Date.now() + FAILURE_BACKOFF_MS);
        }
      })
    );
    if (pauseMs > 0 && i + concurrency < symbols.length) {
      await new Promise((r) => setTimeout(r, pauseMs));
    }
  }
  return updatedAny;
}

export function getCachedIndiaFundamental(
  yahooSymbol: string
): IndiaStaticFundamental | null {
  const item = fundamentalsStore.get(yahooSymbol.toUpperCase());
  if (!item) return null;
  if (Date.now() >= item.expiresAt) return null;
  return item;
}

/**
 * Hydrates Indian stock P/E, ROE, ROCE, P/B Book Value, Market Cap, D/E, and 50/200 DMA
 * from Screener.in with shared Redis + memory caching and strict latency bounding.
 */
export async function hydrateIndiaFundamentals(
  symbols: string[],
  options?: { priorityCount?: number; syncBudgetMs?: number }
): Promise<Map<string, IndiaStaticFundamental>> {
  await loadFromRedisOnce();

  const now = Date.now();
  const priorityCount = options?.priorityCount ?? 16;
  const syncBudgetMs = options?.syncBudgetMs ?? 2400;

  const stale = symbols.filter((sym) => {
    const key = sym.toUpperCase();
    const cached = fundamentalsStore.get(key);
    if (cached && now < cached.expiresAt) return false;
    const retryAfter = failureUntilStore.get(key) ?? 0;
    return now >= retryAfter;
  });

  if (stale.length > 0 && Date.now() >= rateLimitedUntil) {
    const priorityBatch = stale.slice(0, priorityCount);
    const remainingBatch = stale.slice(priorityCount);

    // Warm priority stocks up to syncBudgetMs so top cards show P/E, ROE, ROCE & DMA right away
    let timer: ReturnType<typeof setTimeout> | null = null;
    const updatedSync = await Promise.race([
      fetchBatch(priorityBatch, 6, 0).finally(() => {
        if (timer) clearTimeout(timer);
      }),
      new Promise<boolean>((resolve) => {
        timer = setTimeout(() => resolve(false), syncBudgetMs);
      }),
    ]);

    if (remainingBatch.length > 0 && !backgroundWarmPromise) {
      backgroundWarmPromise = (async () => {
        try {
          const updatedBg = await fetchBatch(remainingBatch, 4, 150);
          if (updatedSync || updatedBg) {
            await persistToRedis();
          }
        } finally {
          backgroundWarmPromise = null;
        }
      })();
    } else if (updatedSync) {
      void persistToRedis();
    }
  }

  return fundamentalsStore;
}

export function resetIndiaFundamentalsForTests(): void {
  fundamentalsStore.clear();
  failureUntilStore.clear();
  redisHydratedOnce = false;
  backgroundWarmPromise = null;
  rateLimitedUntil = 0;
}
