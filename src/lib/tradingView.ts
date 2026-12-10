export type TradingViewQuote = {
  ticker: string;
  description: string;
  exchange: string;
  close: number;
  open: number | null;
  high: number | null;
  low: number | null;
  prevClose: number | null;
  change: number;
  percentChange: number;
  volume: number | null;
  week52High: number | null;
  week52Low: number | null;
  vwap: number | null;
  currency: string | null;
  sector: string | null;
  marketCap: number | null;
};

// Maps widget/display tickers to TradingView Scanner tickers when they differ
const TRADINGVIEW_SCANNER_ALIAS: Record<string, string> = {
  "NYSE:WMT": "NASDAQ:WMT",
  "CAPITALCOM:ALUMINUM": "COMEX:ALI1!",
  "TVC:USOIL": "FX:USOIL",
  "TVC:UKOIL": "FX:UKOIL",
  "FX:USDCNY": "FX_IDC:USDCNY",
  "FX:USDSGD": "FX_IDC:USDSGD",
  "FX:USDINR": "FX_IDC:USDINR",
  "FX:USDAED": "FX_IDC:USDAED",
  "BINANCE:TONUSDT": "COINBASE:TONUSD",
};

const SCANNER_COLUMNS = [
  "description",
  "exchange",
  "close",
  "open",
  "high",
  "low",
  "volume",
  "change",
  "change_abs",
  "price_52_week_high",
  "price_52_week_low",
  "VWAP",
  "currency",
  "sector",
  "market_cap_basic",
] as const;

function toFinite(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : null;
}

export function resolveTradingViewScannerTicker(rawTicker: string): string {
  const upper = rawTicker.trim().toUpperCase();
  return TRADINGVIEW_SCANNER_ALIAS[upper] || upper;
}

export async function fetchTradingViewQuotes(
  rawTickers: string[]
): Promise<Map<string, TradingViewQuote>> {
  const result = new Map<string, TradingViewQuote>();
  if (rawTickers.length === 0) return result;

  const requestedByResolved = new Map<string, string[]>();
  const resolvedList: string[] = [];

  for (const raw of rawTickers) {
    const upper = raw.trim().toUpperCase();
    const resolved = resolveTradingViewScannerTicker(upper);
    const list = requestedByResolved.get(resolved) || [];
    list.push(upper);
    requestedByResolved.set(resolved, list);
    if (!resolvedList.includes(resolved)) {
      resolvedList.push(resolved);
    }
  }

  try {
    const response = await fetch("https://scanner.tradingview.com/global/scan", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        "User-Agent": "Mozilla/5.0 (compatible; MARKTICKR/1.0)",
      },
      body: JSON.stringify({
        symbols: {
          tickers: resolvedList,
        },
        columns: SCANNER_COLUMNS,
      }),
      cache: "no-store",
      signal: AbortSignal.timeout(10000),
    });

    if (!response.ok) return result;
    const json = await response.json();
    const rows: unknown[] = Array.isArray(json?.data) ? json.data : [];

    for (const rawRow of rows) {
      if (!rawRow || typeof rawRow !== "object") continue;
      const row = rawRow as { s?: unknown; d?: unknown[] };
      const scannerTicker = typeof row.s === "string" ? row.s.toUpperCase() : "";
      const d = Array.isArray(row.d) ? row.d : [];
      if (!scannerTicker || d.length < 9) continue;

      const close = toFinite(d[2]);
      if (close === null) continue;

      const open = toFinite(d[3]);
      const high = toFinite(d[4]);
      const low = toFinite(d[5]);
      const rawVolume = toFinite(d[6]);
      const volume = rawVolume !== null && rawVolume > 0 ? rawVolume : null;
      const percentChange = toFinite(d[7]) ?? 0;
      const changeAbs = toFinite(d[8]);
      const prevClose =
        changeAbs !== null ? close - changeAbs : null;
      const change =
        changeAbs !== null
          ? changeAbs
          : prevClose !== null
            ? close - prevClose
            : 0;
      const raw52H = toFinite(d[9]);
      const raw52L = toFinite(d[10]);
      const rawVwap = toFinite(d[11]);
      const rawMcap = toFinite(d[14]);

      const quote: TradingViewQuote = {
        ticker: scannerTicker,
        description: typeof d[0] === "string" ? d[0] : "",
        exchange: typeof d[1] === "string" ? d[1] : "",
        close,
        open,
        high,
        low,
        prevClose,
        change,
        percentChange,
        volume,
        week52High: raw52H !== null && raw52H > 0 ? raw52H : null,
        week52Low: raw52L !== null && raw52L > 0 ? raw52L : null,
        vwap: rawVwap !== null && rawVwap > 0 ? rawVwap : null,
        currency: typeof d[12] === "string" && d[12] ? d[12] : null,
        sector: typeof d[13] === "string" && d[13].trim() ? d[13].trim() : null,
        marketCap: rawMcap !== null && rawMcap > 0 ? rawMcap : null,
      };

      result.set(scannerTicker, quote);
      const aliases = requestedByResolved.get(scannerTicker) || [];
      for (const alias of aliases) {
        result.set(alias, quote);
      }
    }
  } catch {
    // Callers handle graceful fallback
  }

  return result;
}
