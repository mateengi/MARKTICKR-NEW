import { NSE_EQUITY_TOKENS } from "@/data/nseScripTokens";
import crypto from "node:crypto";

export type AngelOneQuote = {
  symbolToken: string;
  tradingSymbol: string;
  ltp: number;
  open: number | null;
  high: number | null;
  low: number | null;
  close: number | null;
  netChange: number;
  percentChange: number;
  week52High: number | null;
  week52Low: number | null;
  volume: number | null;
  vwap: number | null;
  lowerCircuit: number | null;
  upperCircuit: number | null;
  sourceTimestampMs?: number | null;
};

// Verified Angel One NSE Index tokens (equities resolve via NSE_EQUITY_TOKENS universe)
export const ANGEL_NSE_TOKENS: Record<string, string> = {
  "^NSEI": "99926000",
  "^CNXIT": "99926008",
  "^NSEBANK": "99926009",
  "^CNXPHARMA": "99926023",
  "^CNXAUTO": "99926029",
  "NSE:NIFTY": "99926000",
  "NSE:NIFTY50": "99926000",
  "NSE:BANKNIFTY": "99926009",
  "NSE:CNXIT": "99926008",
  "NSE:CNXAUTO": "99926029",
  "NSE:CNXPHARMA": "99926023",
};

export const ANGEL_BSE_TOKENS: Record<string, string> = {
  "^BSESN": "99919000",
  "^BSEBANK": "99919012",
  "BSE:SENSEX": "99919000",
  "BSE:BANKEX": "99919012",
  RELIANCE: "500325",
  TCS: "532540",
  HDFCBANK: "500180",
  ICICIBANK: "532174",
  INFY: "500209",
  SBIN: "500112",
  LT: "500510",
  ITC: "500875",
  BHARTIARTL: "532454",
  HINDUNILVR: "500696",
  BAJFINANCE: "500034",
  SUNPHARMA: "524715",
  MARUTI: "532500",
  AXISBANK: "532215",
  WIPRO: "507685",
  TATASTEEL: "500470",
  KOTAKBANK: "500247",
  TITAN: "500114",
  ADANIPORTS: "532921",
  BHEL: "500103",
  TATACHEM: "500770",
  DIXON: "540699",
  HAL: "541154",
  SUZLON: "532667",
  PNB: "532461",
};

export function resolveAngelNseToken(symbolOrYahoo: string): string | null {
  const upper = symbolOrYahoo.trim().toUpperCase();
  if (!upper) return null;
  if (ANGEL_NSE_TOKENS[upper]) return ANGEL_NSE_TOKENS[upper];

  let ticker = upper;
  if (ticker.startsWith("NSE:")) {
    ticker = ticker.slice(4);
  }
  if (ticker.endsWith(".NS")) {
    ticker = ticker.slice(0, -3);
  }
  return NSE_EQUITY_TOKENS[ticker] || null;
}

export function resolveAngelIndiaToken(
  symbolOrYahoo: string
): { exchange: "NSE" | "BSE"; token: string } | null {
  const upper = symbolOrYahoo.trim().toUpperCase();
  if (!upper) return null;

  if (ANGEL_BSE_TOKENS[upper]) {
    return { exchange: "BSE", token: ANGEL_BSE_TOKENS[upper] };
  }
  if (upper.startsWith("BSE:") || upper.endsWith(".BO")) {
    const bare = upper.replace(/^BSE:/, "").replace(/\.BO$/, "");
    const bseTok = ANGEL_BSE_TOKENS[bare];
    if (bseTok) return { exchange: "BSE", token: bseTok };
    return null;
  }

  const nseTok = resolveAngelNseToken(upper);
  return nseTok ? { exchange: "NSE", token: nseTok } : null;
}

export function searchAngelNseEquities(
  rawQuery: string,
  limit = 12
): Array<{ ticker: string; token: string }> {
  const q = rawQuery.trim().toUpperCase().replace(/^NSE:/, "").replace(/\.NS$/, "");
  if (!q) return [];

  const exact: Array<{ ticker: string; token: string }> = [];
  const prefix: Array<{ ticker: string; token: string }> = [];
  const contains: Array<{ ticker: string; token: string }> = [];

  for (const [ticker, token] of Object.entries(NSE_EQUITY_TOKENS)) {
    if (ticker === q) {
      exact.push({ ticker, token });
    } else if (ticker.startsWith(q)) {
      prefix.push({ ticker, token });
    } else if (ticker.includes(q)) {
      contains.push({ ticker, token });
    }
  }

  return [...exact, ...prefix, ...contains].slice(0, limit);
}

export const NSE_EQUITY_UNIVERSE_COUNT = Object.keys(NSE_EQUITY_TOKENS).length;

const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

function decodeBase32(secret: string): Buffer {
  const cleaned = secret.toUpperCase().replace(/[\s=]/g, "");
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];

  for (let i = 0; i < cleaned.length; i++) {
    const idx = BASE32_ALPHABET.indexOf(cleaned[i]);
    if (idx === -1) continue;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

function generateTotp(secretBase32: string): string {
  const key = decodeBase32(secretBase32);
  const counter = Math.floor(Date.now() / 1000 / 30);
  const msg = Buffer.alloc(8);
  msg.writeUInt32BE(Math.floor(counter / 0x100000000), 0);
  msg.writeUInt32BE(counter >>> 0, 4);

  const hmac = crypto.createHmac("sha1", key).update(msg).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const code =
    ((hmac[offset] & 0x7f) << 24) |
    ((hmac[offset + 1] & 0xff) << 16) |
    ((hmac[offset + 2] & 0xff) << 8) |
    (hmac[offset + 3] & 0xff);

  return String(code % 1_000_000).padStart(6, "0");
}

let cachedJwt: { token: string; expiresAt: number } | null = null;
let lastAngelStatus = "not_checked";

export function getLastAngelStatus(): string {
  return isAngelOneConfigured() ? lastAngelStatus : "not_configured";
}

export function isAngelOneConfigured(): boolean {
  const apiKey = process.env.ANGEL_API_KEY?.trim();
  const directJwt = process.env.ANGEL_JWT_TOKEN?.trim();
  const clientCode = process.env.ANGEL_CLIENT_CODE?.trim();
  const password = process.env.ANGEL_PASSWORD?.trim();
  const totpSecret = process.env.ANGEL_TOTP_SECRET?.trim();

  return Boolean(
    apiKey && (directJwt || (clientCode && password && totpSecret))
  );
}

function buildAngelHeaders(apiKey: string, jwtToken?: string) {
  const publicIp = process.env.ANGEL_CLIENT_PUBLIC_IP?.trim() || "127.0.0.1";
  return {
    "Content-Type": "application/json",
    Accept: "application/json",
    "X-PrivateKey": apiKey,
    "X-UserType": "USER",
    "X-SourceID": "WEB",
    "X-ClientLocalIP": "127.0.0.1",
    "X-ClientPublicIP": publicIp,
    "X-MACAddress": "00:00:00:00:00:00",
    ...(jwtToken ? { Authorization: `Bearer ${jwtToken}` } : {}),
  };
}

async function getAngelJwtToken(forceRefresh = false): Promise<string | null> {
  const directJwt = process.env.ANGEL_JWT_TOKEN?.trim();
  if (directJwt && !forceRefresh) return directJwt;

  if (!forceRefresh && cachedJwt && Date.now() < cachedJwt.expiresAt) {
    return cachedJwt.token;
  }

  const apiKey = process.env.ANGEL_API_KEY?.trim();
  const clientCode = process.env.ANGEL_CLIENT_CODE?.trim();
  const password = process.env.ANGEL_PASSWORD?.trim();
  const totpSecret = process.env.ANGEL_TOTP_SECRET?.trim();

  if (!apiKey || !clientCode || !password || !totpSecret) {
    return null;
  }

  try {
    const totp = generateTotp(totpSecret);
    const res = await fetch(
      "https://apiconnect.angelone.in/rest/auth/angelbroking/user/v1/loginByPassword",
      {
        method: "POST",
        headers: buildAngelHeaders(apiKey),
        body: JSON.stringify({
          clientcode: clientCode,
          password,
          totp,
        }),
        cache: "no-store",
        signal: AbortSignal.timeout(8000),
      }
    );

    if (!res.ok) {
      lastAngelStatus = `login_http_${res.status}`;
      return null;
    }
    const json = await res.json();
    const jwt = json?.data?.jwtToken;
    if (!json?.status || typeof jwt !== "string" || !jwt) {
      lastAngelStatus = `login_err_${json?.errorcode || json?.message || "unknown"}`;
      return null;
    }

    cachedJwt = {
      token: jwt,
      expiresAt: Date.now() + 6 * 60 * 60 * 1000, // 6 hours
    };
    return jwt;
  } catch (err) {
    lastAngelStatus = `login_exc_${err instanceof Error ? err.name : "err"}`;
    return null;
  }
}

function toFinite(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : null;
}

export async function fetchAngelOneQuotesByExchange(tokensByExchange: {
  NSE?: string[];
  BSE?: string[];
}): Promise<Map<string, AngelOneQuote>> {
  const nseUnique = Array.from(new Set((tokensByExchange.NSE ?? []).filter(Boolean)));
  const bseUnique = Array.from(new Set((tokensByExchange.BSE ?? []).filter(Boolean)));
  const combined: Array<{ exch: "NSE" | "BSE"; token: string }> = [
    ...nseUnique.map((token) => ({ exch: "NSE" as const, token })),
    ...bseUnique.map((token) => ({ exch: "BSE" as const, token })),
  ];

  const result = new Map<string, AngelOneQuote>();
  const apiKey = process.env.ANGEL_API_KEY?.trim();
  if (!apiKey || !isAngelOneConfigured() || combined.length === 0) {
    return result;
  }

  const callQuoteEndpoint = async (
    jwt: string,
    batch: Array<{ exch: "NSE" | "BSE"; token: string }>
  ) => {
    const nseBatch = batch.filter((b) => b.exch === "NSE").map((b) => b.token);
    const bseBatch = batch.filter((b) => b.exch === "BSE").map((b) => b.token);
    const exchangeTokens: Record<string, string[]> = {};
    if (nseBatch.length > 0) exchangeTokens.NSE = nseBatch;
    if (bseBatch.length > 0) exchangeTokens.BSE = bseBatch;

    return fetch(
      "https://apiconnect.angelone.in/rest/secure/angelbroking/market/v1/quote/",
      {
        method: "POST",
        headers: buildAngelHeaders(apiKey, jwt),
        body: JSON.stringify({
          mode: "FULL",
          exchangeTokens,
        }),
        cache: "no-store",
        signal: AbortSignal.timeout(8000),
      }
    );
  };

  try {
    let jwt = await getAngelJwtToken(false);
    if (!jwt) return result;

    // Angel One accepts up to 50 total tokens per /quote call (1 req/sec rate limit)
    for (let i = 0; i < combined.length; i += 50) {
      if (i > 0) {
        await new Promise((r) => setTimeout(r, 1050));
      }
      const batch = combined.slice(i, i + 50);

      let res = await callQuoteEndpoint(jwt, batch);
      if (res.status === 401) {
        jwt = await getAngelJwtToken(true);
        if (!jwt) break;
        res = await callQuoteEndpoint(jwt, batch);
      } else if (res.status === 403) {
        await new Promise((r) => setTimeout(r, 1050));
        res = await callQuoteEndpoint(jwt, batch);
      }

      if (!res.ok) {
        lastAngelStatus = `quote_http_${res.status}`;
        continue;
      }

      let finalJson = await res.json();
      if (
        !finalJson?.status &&
        (finalJson?.errorcode === "AB1010" || finalJson?.errorcode === "AG8001")
      ) {
        jwt = await getAngelJwtToken(true);
        if (!jwt) break;
        res = await callQuoteEndpoint(jwt, batch);
        if (!res.ok) {
          lastAngelStatus = `quote_retry_http_${res.status}`;
          continue;
        }
        finalJson = await res.json();
      }

      const fetched: unknown[] = Array.isArray(finalJson?.data?.fetched)
        ? finalJson.data.fetched
        : [];
      if (fetched.length > 0) {
        lastAngelStatus = "ok";
      } else if (result.size === 0) {
        lastAngelStatus = `quote_empty_${finalJson?.errorcode || finalJson?.message || "0"}`;
      }

      for (const raw of fetched) {
        if (!raw || typeof raw !== "object") continue;
        const item = raw as Record<string, unknown>;
        const symbolToken =
          typeof item.symbolToken === "string" ? item.symbolToken : "";
        const ltp = toFinite(item.ltp);
        if (!symbolToken || ltp === null) continue;

        const close = toFinite(item.close);
        const netChange =
          toFinite(item.netChange) ?? (close !== null ? ltp - close : 0);
        const percentChange =
          toFinite(item.percentChange) ??
          (close !== null && close > 0 ? (netChange / close) * 100 : 0);

        const week52High = toFinite(item["52WeekHigh"]);
        const week52Low = toFinite(item["52WeekLow"]);
        const volume = toFinite(item.tradeVolume);
        const vwap = toFinite(item.avgPrice);
        const lowerCircuit = toFinite(item.lowerCircuit);
        const upperCircuit = toFinite(item.upperCircuit);
        const rawFeedTime =
          typeof item.exchFeedTime === "string"
            ? Date.parse(item.exchFeedTime)
            : Number.NaN;
        const sourceTimestampMs = Number.isFinite(rawFeedTime) && rawFeedTime > 0
          ? rawFeedTime
          : null;

        result.set(symbolToken, {
          symbolToken,
          tradingSymbol:
            typeof item.tradingSymbol === "string" ? item.tradingSymbol : "",
          ltp,
          open: toFinite(item.open),
          high: toFinite(item.high),
          low: toFinite(item.low),
          close,
          netChange,
          percentChange,
          week52High:
            week52High !== null && week52High > 0 ? week52High : null,
          week52Low: week52Low !== null && week52Low > 0 ? week52Low : null,
          volume: volume !== null && volume > 0 ? volume : null,
          vwap: vwap !== null && vwap > 0 ? vwap : null,
          lowerCircuit:
            lowerCircuit !== null && lowerCircuit > 0 ? lowerCircuit : null,
          upperCircuit:
            upperCircuit !== null && upperCircuit > 0 ? upperCircuit : null,
          sourceTimestampMs,
        });
      }
    }
  } catch {
    // Caller falls back cleanly
  }

  return result;
}

export async function fetchAngelOneNseQuotes(
  tokens: string[]
): Promise<Map<string, AngelOneQuote>> {
  return fetchAngelOneQuotesByExchange({ NSE: tokens });
}

export type AngelCandle = {
  time: string | number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume?: number;
};

type AngelIntervalConfig = {
  apiInterval:
    | "ONE_MINUTE"
    | "THREE_MINUTE"
    | "FIVE_MINUTE"
    | "FIFTEEN_MINUTE"
    | "THIRTY_MINUTE"
    | "ONE_HOUR"
    | "ONE_DAY";
  intraday: boolean;
  defaultDaysBack: number;
  weekly?: boolean;
};

const ANGEL_INTERVAL_MAP: Record<string, AngelIntervalConfig> = {
  "1m": { apiInterval: "ONE_MINUTE", intraday: true, defaultDaysBack: 5 },
  "3m": { apiInterval: "THREE_MINUTE", intraday: true, defaultDaysBack: 10 },
  "5m": { apiInterval: "FIVE_MINUTE", intraday: true, defaultDaysBack: 15 },
  "15m": { apiInterval: "FIFTEEN_MINUTE", intraday: true, defaultDaysBack: 30 },
  "30m": { apiInterval: "THIRTY_MINUTE", intraday: true, defaultDaysBack: 45 },
  "1h": { apiInterval: "ONE_HOUR", intraday: true, defaultDaysBack: 90 },
  "1d": { apiInterval: "ONE_DAY", intraday: false, defaultDaysBack: 185 },
  "1wk": {
    apiInterval: "ONE_DAY",
    intraday: false,
    defaultDaysBack: 730,
    weekly: true,
  },
};

function getWeekMondayKey(dateStr: string): string {
  const dt = new Date(`${dateStr}T00:00:00Z`);
  if (Number.isNaN(dt.getTime())) return dateStr;
  const day = dt.getUTCDay(); // 0 = Sun, 1 = Mon ... 6 = Sat
  const diffToMonday = day === 0 ? -6 : 1 - day;
  dt.setUTCDate(dt.getUTCDate() + diffToMonday);
  return dt.toISOString().slice(0, 10);
}

function aggregateWeeklyCandles(dailyCandles: AngelCandle[]): AngelCandle[] {
  const byWeek = new Map<string, AngelCandle>();
  for (const c of dailyCandles) {
    const key = getWeekMondayKey(String(c.time));
    const existing = byWeek.get(key);
    if (!existing) {
      byWeek.set(key, {
        time: key,
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close,
        volume: c.volume ?? 0,
      });
    } else {
      existing.high = Math.max(existing.high, c.high);
      existing.low = Math.min(existing.low, c.low);
      existing.close = c.close;
      existing.volume = (existing.volume ?? 0) + (c.volume ?? 0);
    }
  }
  return Array.from(byWeek.values()).sort((a, b) =>
    String(a.time).localeCompare(String(b.time))
  );
}

function formatIstDateTime(date: Date): string {
  return new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(date);
}

export async function fetchAngelOneCandles(
  yahooSymbol: string,
  range: string,
  interval = "1d"
): Promise<AngelCandle[] | null> {
  const resolved = resolveAngelIndiaToken(yahooSymbol);
  const apiKey = process.env.ANGEL_API_KEY?.trim();
  if (!resolved || !apiKey || !isAngelOneConfigured()) {
    return null;
  }
  const { exchange: angelExchange, token } = resolved;

  const config =
    ANGEL_INTERVAL_MAP[interval.toLowerCase()] || ANGEL_INTERVAL_MAP["1d"];

  const daysBack = config.intraday
    ? config.defaultDaysBack
    : config.weekly
      ? range === "1y"
        ? 370
        : 730
      : range === "1mo"
        ? 35
        : range === "3mo"
          ? 95
          : range === "1y"
            ? 370
            : 185;

  const now = new Date();
  const from = new Date(now.getTime() - daysBack * 24 * 60 * 60 * 1000);
  const fromdate = formatIstDateTime(from);
  const todate = formatIstDateTime(now);

  const callCandleApi = async (jwt: string) => {
    return fetch(
      "https://apiconnect.angelone.in/rest/secure/angelbroking/historical/v1/getCandleData",
      {
        method: "POST",
        headers: buildAngelHeaders(apiKey, jwt),
        body: JSON.stringify({
          exchange: angelExchange,
          symboltoken: token,
          interval: config.apiInterval,
          fromdate,
          todate,
        }),
        cache: "no-store",
        signal: AbortSignal.timeout(9000),
      }
    );
  };

  try {
    let jwt = await getAngelJwtToken(false);
    if (!jwt) return null;

    let res = await callCandleApi(jwt);
    if (res.status === 401) {
      jwt = await getAngelJwtToken(true);
      if (!jwt) return null;
      res = await callCandleApi(jwt);
    } else if (res.status === 403) {
      await new Promise((r) => setTimeout(r, 450));
      res = await callCandleApi(jwt);
    }

    if (!res.ok) return null;
    let json = await res.json();
    if (
      !json?.status &&
      (json?.errorcode === "AB1010" || json?.errorcode === "AG8001")
    ) {
      jwt = await getAngelJwtToken(true);
      if (!jwt) return null;
      res = await callCandleApi(jwt);
      if (!res.ok) return null;
      json = await res.json();
    }

    const rawRows: unknown[] = Array.isArray(json?.data) ? json.data : [];

    if (config.intraday) {
      const byUnix = new Map<number, AngelCandle>();
      for (const row of rawRows) {
        if (!Array.isArray(row) || row.length < 5) continue;
        const rawTs = typeof row[0] === "string" ? row[0] : "";
        const ms = Date.parse(rawTs);
        const open = toFinite(row[1]);
        const high = toFinite(row[2]);
        const low = toFinite(row[3]);
        const close = toFinite(row[4]);
        const volume = toFinite(row[5]) ?? 0;
        if (
          !Number.isFinite(ms) ||
          open === null ||
          high === null ||
          low === null ||
          close === null
        ) {
          continue;
        }
        const unixSec = Math.floor(ms / 1000);
        byUnix.set(unixSec, { time: unixSec, open, high, low, close, volume });
      }
      const candles = Array.from(byUnix.values()).sort(
        (a, b) => Number(a.time) - Number(b.time)
      );
      return candles.length > 0 ? candles : null;
    }

    const byDate = new Map<string, AngelCandle>();

    for (const row of rawRows) {
      if (!Array.isArray(row) || row.length < 5) continue;
      const rawTs = typeof row[0] === "string" ? row[0] : "";
      const dateStr = rawTs.slice(0, 10);
      const open = toFinite(row[1]);
      const high = toFinite(row[2]);
      const low = toFinite(row[3]);
      const close = toFinite(row[4]);
      const volume = toFinite(row[5]) ?? 0;

      if (
        !/^\d{4}-\d{2}-\d{2}$/.test(dateStr) ||
        open === null ||
        high === null ||
        low === null ||
        close === null
      ) {
        continue;
      }

      byDate.set(dateStr, { time: dateStr, open, high, low, close, volume });
    }

    const dailyCandles = Array.from(byDate.values()).sort((a, b) =>
      String(a.time).localeCompare(String(b.time))
    );
    if (dailyCandles.length === 0) return null;

    return config.weekly
      ? aggregateWeeklyCandles(dailyCandles)
      : dailyCandles;
  } catch {
    return null;
  }
}
