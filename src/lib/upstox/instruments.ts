import zlib from "node:zlib";

if (typeof window !== "undefined") {
  throw new Error("src/lib/upstox/instruments.ts is server-only.");
}

const UPSTOX_NSE_INSTRUMENTS_URL =
  "https://assets.upstox.com/market-quote/instruments/exchange/NSE.json.gz";
const MASTER_CACHE_TTL_MS = 24 * 60 * 60 * 1000;

export type UpstoxInstrumentEntry = {
  symbol: string;
  instrumentKey: string;
  name: string;
  isIndex: boolean;
};

/**
 * Official verified Upstox NSE index instrument keys mapped to MARKTICKR symbols.
 */
export const UPSTOX_NSE_INDEX_KEYS: Record<string, string> = {
  "^NSEI": "NSE_INDEX|Nifty 50",
  "^NSEBANK": "NSE_INDEX|Nifty Bank",
  "^CNXIT": "NSE_INDEX|Nifty IT",
  "^CNXAUTO": "NSE_INDEX|Nifty Auto",
  "^CNXPHARMA": "NSE_INDEX|Nifty Pharma",
  "NSE:NIFTY": "NSE_INDEX|Nifty 50",
  "NSE:NIFTY50": "NSE_INDEX|Nifty 50",
  "NSE:BANKNIFTY": "NSE_INDEX|Nifty Bank",
  "NSE:CNXIT": "NSE_INDEX|Nifty IT",
  "NSE:CNXAUTO": "NSE_INDEX|Nifty Auto",
  "NSE:CNXPHARMA": "NSE_INDEX|Nifty Pharma",
};

const REVERSE_INDEX_SYMBOL_BY_KEY: Record<string, string> = {
  "NSE_INDEX|Nifty 50": "^NSEI",
  "NSE_INDEX|Nifty Bank": "^NSEBANK",
  "NSE_INDEX|Nifty IT": "^CNXIT",
  "NSE_INDEX|Nifty Auto": "^CNXAUTO",
  "NSE_INDEX|Nifty Pharma": "^CNXPHARMA",
};

type CachedInstrumentMaster = {
  byTradingSymbol: Map<string, UpstoxInstrumentEntry>;
  byInstrumentKey: Map<string, UpstoxInstrumentEntry>;
  expiresAt: number;
};

let cachedMaster: CachedInstrumentMaster | null = null;
let pendingMasterLoad: Promise<CachedInstrumentMaster> | null = null;

export function normalizeNseSymbolKey(rawSymbol: string): string {
  let sym = rawSymbol.trim().toUpperCase();
  if (sym.startsWith("NSE:")) {
    sym = sym.slice(4);
  }
  if (sym.endsWith(".NS")) {
    sym = sym.slice(0, -3);
  }
  return sym;
}

type RawInstrumentRow = {
  segment?: unknown;
  instrument_type?: unknown;
  trading_symbol?: unknown;
  instrument_key?: unknown;
  short_name?: unknown;
  name?: unknown;
};

function buildMasterFromRows(rows: RawInstrumentRow[]): CachedInstrumentMaster {
  const byTradingSymbol = new Map<string, UpstoxInstrumentEntry>();
  const byInstrumentKey = new Map<string, UpstoxInstrumentEntry>();

  for (const [symbol, key] of Object.entries(REVERSE_INDEX_SYMBOL_BY_KEY)) {
    const entry: UpstoxInstrumentEntry = {
      symbol: key,
      instrumentKey: symbol,
      name: symbol,
      isIndex: true,
    };
    byTradingSymbol.set(key.toUpperCase(), entry);
    byInstrumentKey.set(symbol, entry);
  }

  for (const row of rows) {
    if (!row || typeof row !== "object") continue;
    const segment = typeof row.segment === "string" ? row.segment : "";
    const instType =
      typeof row.instrument_type === "string" ? row.instrument_type : "";
    const tradingSymbol =
      typeof row.trading_symbol === "string"
        ? row.trading_symbol.trim().toUpperCase()
        : "";
    const instrumentKey =
      typeof row.instrument_key === "string" ? row.instrument_key.trim() : "";

    if (segment === "NSE_EQ" && instType === "EQ" && tradingSymbol && instrumentKey) {
      if (!byTradingSymbol.has(tradingSymbol)) {
        const displayName =
          typeof row.short_name === "string" && row.short_name.trim()
            ? row.short_name.trim()
            : typeof row.name === "string" && row.name.trim()
              ? row.name.trim()
              : tradingSymbol;
        const entry: UpstoxInstrumentEntry = {
          symbol: tradingSymbol,
          instrumentKey,
          name: displayName,
          isIndex: false,
        };
        byTradingSymbol.set(tradingSymbol, entry);
        byInstrumentKey.set(instrumentKey, entry);
      }
    }
  }

  return {
    byTradingSymbol,
    byInstrumentKey,
    expiresAt: Date.now() + MASTER_CACHE_TTL_MS,
  };
}

/**
 * Loads and caches Upstox's official NSE instrument master (NSE.json.gz) using Node zlib.
 * Falls back gracefully to index-only mappings if the CDN fetch is temporarily unavailable.
 */
export async function loadUpstoxNseMaster(): Promise<CachedInstrumentMaster> {
  if (cachedMaster && Date.now() < cachedMaster.expiresAt) {
    return cachedMaster;
  }

  if (pendingMasterLoad) {
    return pendingMasterLoad;
  }

  pendingMasterLoad = (async (): Promise<CachedInstrumentMaster> => {
    try {
      const res = await fetch(UPSTOX_NSE_INSTRUMENTS_URL, {
        headers: { Accept: "application/gzip, application/json" },
        cache: "no-store",
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) {
        return buildMasterFromRows([]);
      }
      const compressed = Buffer.from(await res.arrayBuffer());
      const jsonText = zlib.gunzipSync(compressed).toString("utf8");
      const parsed = JSON.parse(jsonText) as unknown;
      if (!Array.isArray(parsed)) {
        return buildMasterFromRows([]);
      }
      const master = buildMasterFromRows(parsed as RawInstrumentRow[]);
      cachedMaster = master;
      return master;
    } catch {
      return cachedMaster ?? buildMasterFromRows([]);
    } finally {
      pendingMasterLoad = null;
    }
  })();

  return pendingMasterLoad;
}

/**
 * Resolves a list of MARKTICKR symbols (^NSEI, RELIANCE.NS, NSE:TCS, etc.) to deduplicated Upstox instrument keys.
 */
export async function resolveUpstoxInstrumentKeys(symbols: string[]): Promise<{
  symbolToKey: Map<string, string>;
  keyToSymbol: Map<string, string>;
  uniqueKeys: string[];
}> {
  const symbolToKey = new Map<string, string>();
  const keyToSymbol = new Map<string, string>();
  const seenKeys = new Set<string>();
  const uniqueKeys: string[] = [];

  let master: CachedInstrumentMaster | null = null;
  const needsEquityLookup = symbols.some(
    (s) => !UPSTOX_NSE_INDEX_KEYS[s.trim().toUpperCase()]
  );
  if (needsEquityLookup) {
    master = await loadUpstoxNseMaster();
  }

  for (const rawSym of symbols) {
    const upperRaw = rawSym.trim().toUpperCase();
    if (!upperRaw) continue;

    const indexKey = UPSTOX_NSE_INDEX_KEYS[upperRaw];
    if (indexKey) {
      const canonicalSym = REVERSE_INDEX_SYMBOL_BY_KEY[indexKey] ?? upperRaw;
      symbolToKey.set(upperRaw, indexKey);
      symbolToKey.set(canonicalSym, indexKey);
      keyToSymbol.set(indexKey, canonicalSym);
      if (!seenKeys.has(indexKey)) {
        seenKeys.add(indexKey);
        uniqueKeys.push(indexKey);
      }
      continue;
    }

    const ticker = normalizeNseSymbolKey(upperRaw);
    const entry = master?.byTradingSymbol.get(ticker);
    if (entry) {
      symbolToKey.set(upperRaw, entry.instrumentKey);
      symbolToKey.set(ticker, entry.instrumentKey);
      symbolToKey.set(`${ticker}.NS`, entry.instrumentKey);
      keyToSymbol.set(entry.instrumentKey, ticker);
      if (!seenKeys.has(entry.instrumentKey)) {
        seenKeys.add(entry.instrumentKey);
        uniqueKeys.push(entry.instrumentKey);
      }
    }
  }

  return { symbolToKey, keyToSymbol, uniqueKeys };
}

/**
 * Resolves Upstox instrument_key back to canonical MARKTICKR symbol (^NSEI or equity ticker).
 */
export function resolveSymbolFromUpstoxKey(instrumentKey: string): string | null {
  if (REVERSE_INDEX_SYMBOL_BY_KEY[instrumentKey]) {
    return REVERSE_INDEX_SYMBOL_BY_KEY[instrumentKey];
  }
  return cachedMaster?.byInstrumentKey.get(instrumentKey)?.symbol ?? null;
}

/**
 * Seeds instrument master mappings directly for deterministic unit tests without network calls.
 */
export function seedUpstoxInstrumentsForTests(
  entries: Array<{ tradingSymbol: string; instrumentKey: string; name?: string }>
): void {
  const rows: RawInstrumentRow[] = entries.map((e) => ({
    segment: "NSE_EQ",
    instrument_type: "EQ",
    trading_symbol: e.tradingSymbol,
    instrument_key: e.instrumentKey,
    short_name: e.name ?? e.tradingSymbol,
  }));
  cachedMaster = buildMasterFromRows(rows);
}

export function resetUpstoxInstrumentsForTests(): void {
  cachedMaster = null;
  pendingMasterLoad = null;
}
