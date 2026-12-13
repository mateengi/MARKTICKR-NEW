import type { ExchangeCode, MarketRegion } from "./types";

/**
 * Known BSE 5-6 digit scrip codes mapped to exchange ticker / Screener slugs
 * for immediate BSE-only quote lookup and canonical ID normalization.
 */
const BSE_CODE_TO_TICKER: Record<string, string> = {
  "500325": "RELIANCE",
  "532540": "TCS",
  "500180": "HDFCBANK",
  "532174": "ICICIBANK",
  "500209": "INFY",
  "500112": "SBIN",
  "532454": "BHARTIARTL",
  "500510": "LT",
  "500875": "ITC",
  "500696": "HINDUNILVR",
  "500034": "BAJFINANCE",
  "524715": "SUNPHARMA",
  "532500": "MARUTI",
  "532215": "AXISBANK",
  "507685": "WIPRO",
  "500470": "TATASTEEL",
  "500247": "KOTAKBANK",
  "500114": "TITAN",
  "532921": "ADANIPORTS",
  "500103": "BHEL",
  "500770": "TATACHEM",
  "540699": "DIXON",
  "541154": "HAL",
  "532667": "SUZLON",
  "532461": "PNB",
  "532187": "INDUSINDBK",
  "500312": "ONGC",
  "532555": "NTPC",
  "500520": "M&M",
  "532281": "HCLTECH",
  "532538": "ULTRACEMCO",
  "500820": "ASIANPAINT",
  "532898": "POWERGRID",
  "533278": "COALINDIA",
  "512599": "ADANIENT",
  "500228": "JSWSTEEL",
  "500300": "GRASIM",
  "532755": "TECHM",
  "500440": "HINDALCO",
  "500790": "NESTLEIND",
  "500251": "TRENT",
  "500049": "BEL",
  "539448": "INDIGO",
  "524404": "CIPLA",
  "500124": "DRREDDY",
  "505200": "EICHERMOT",
  "508869": "APOLLOHOSP",
};

const TICKER_TO_BSE_CODE: Record<string, string> = Object.fromEntries(
  Object.entries(BSE_CODE_TO_TICKER).map(([code, sym]) => [sym, code])
);

export interface ParsedCompanyIdentity {
  /** Legacy / fetcher-compatible symbol (e.g. RELIANCE.NS, RELIANCE.BO, 500325.BO, AAPL). */
  canonical: string;
  /** Institutional exchange-qualified canonical ID (e.g. NSE:RELIANCE, BSE:500325, NASDAQ:AAPL, NYSE:JPM). */
  canonicalId: string;
  /** Bare ticker or BSE scrip code (e.g. RELIANCE, 500325, AAPL). */
  displayTicker: string;
  region: MarketRegion;
  exchange: ExchangeCode;
  /** True when the caller supplied an explicit exchange prefix/suffix or numeric BSE code. */
  explicitExchange: boolean;
  bseCode: string | null;
  knownBseSlug: string | null;
}

export function isBseScripCode(value: string): boolean {
  return /^\d{5,6}$/.test(value.trim());
}

export function resolveKnownBseTickerFromCode(code: string): string | null {
  return BSE_CODE_TO_TICKER[code.trim()] ?? null;
}

export function resolveKnownBseCodeFromTicker(ticker: string): string | null {
  const clean = ticker
    .trim()
    .toUpperCase()
    .replace(/^(NSE|BSE):/, "")
    .replace(/\.(NS|BO)$/i, "");
  return TICKER_TO_BSE_CODE[clean] ?? null;
}

export function buildCanonicalId(params: {
  exchange: ExchangeCode;
  symbol: string;
  displayTicker?: string;
  bseCode?: string | null;
}): string {
  const bare = (params.displayTicker || params.symbol)
    .trim()
    .toUpperCase()
    .replace(/^(NSE|BSE|NASDAQ|NYSE):/, "")
    .replace(/\.(NS|BO)$/i, "");

  if (params.exchange === "BSE") {
    const code =
      (params.bseCode && isBseScripCode(params.bseCode) ? params.bseCode.trim() : null) ??
      (isBseScripCode(bare) ? bare : resolveKnownBseCodeFromTicker(bare));
    return `BSE:${code ?? bare}`;
  }
  if (params.exchange === "NSE" || params.exchange === "NASDAQ" || params.exchange === "NYSE") {
    return `${params.exchange}:${bare}`;
  }
  return bare;
}

/**
 * Parses either institutional canonical IDs (`NSE:RELIANCE`, `BSE:500325`, `NASDAQ:AAPL`, `NYSE:JPM`)
 * or legacy fetcher symbols (`RELIANCE.NS`, `RELIANCE.BO`, `500325.BO`, `AAPL`, `500325`).
 */
export function parseCompanyIdentifier(rawSymbol: string): ParsedCompanyIdentity {
  const upper = rawSymbol.trim().toUpperCase();

  if (upper.startsWith("NSE:")) {
    const bare = upper.slice(4).trim();
    return {
      canonical: `${bare}.NS`,
      canonicalId: `NSE:${bare}`,
      displayTicker: bare,
      region: "INDIA",
      exchange: "NSE",
      explicitExchange: true,
      bseCode: null,
      knownBseSlug: null,
    };
  }

  if (upper.startsWith("BSE:")) {
    const bare = upper.slice(4).trim();
    const isCode = isBseScripCode(bare);
    const code = isCode ? bare : resolveKnownBseCodeFromTicker(bare);
    const knownSlug = isCode ? resolveKnownBseTickerFromCode(bare) : bare;
    return {
      canonical: `${bare}.BO`,
      canonicalId: `BSE:${code ?? bare}`,
      displayTicker: bare,
      region: "INDIA",
      exchange: "BSE",
      explicitExchange: true,
      bseCode: code,
      knownBseSlug: knownSlug,
    };
  }

  if (upper.startsWith("NASDAQ:")) {
    const bare = upper.slice(7).trim();
    return {
      canonical: bare,
      canonicalId: `NASDAQ:${bare}`,
      displayTicker: bare,
      region: "US",
      exchange: "NASDAQ",
      explicitExchange: true,
      bseCode: null,
      knownBseSlug: null,
    };
  }

  if (upper.startsWith("NYSE:")) {
    const bare = upper.slice(5).trim();
    return {
      canonical: bare,
      canonicalId: `NYSE:${bare}`,
      displayTicker: bare,
      region: "US",
      exchange: "NYSE",
      explicitExchange: true,
      bseCode: null,
      knownBseSlug: null,
    };
  }

  if (upper.endsWith(".NS")) {
    const bare = upper.slice(0, -3);
    return {
      canonical: upper,
      canonicalId: `NSE:${bare}`,
      displayTicker: bare,
      region: "INDIA",
      exchange: "NSE",
      explicitExchange: true,
      bseCode: null,
      knownBseSlug: null,
    };
  }

  if (upper.endsWith(".BO")) {
    const bare = upper.slice(0, -3);
    const isCode = isBseScripCode(bare);
    const code = isCode ? bare : resolveKnownBseCodeFromTicker(bare);
    const knownSlug = isCode ? resolveKnownBseTickerFromCode(bare) : bare;
    return {
      canonical: upper,
      canonicalId: `BSE:${code ?? bare}`,
      displayTicker: bare,
      region: "INDIA",
      exchange: "BSE",
      explicitExchange: true,
      bseCode: code,
      knownBseSlug: knownSlug,
    };
  }

  if (isBseScripCode(upper)) {
    const knownSlug = resolveKnownBseTickerFromCode(upper);
    return {
      canonical: `${upper}.BO`,
      canonicalId: `BSE:${upper}`,
      displayTicker: upper,
      region: "INDIA",
      exchange: "BSE",
      explicitExchange: true,
      bseCode: upper,
      knownBseSlug: knownSlug,
    };
  }

  return {
    canonical: upper,
    canonicalId: upper,
    displayTicker: upper,
    region: "US",
    exchange: "OTHER",
    explicitExchange: false,
    bseCode: null,
    knownBseSlug: null,
  };
}
