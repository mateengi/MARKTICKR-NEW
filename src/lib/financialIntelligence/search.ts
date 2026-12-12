import { searchAngelNseEquities } from "@/lib/angelOne";
import { BSE_STOCKS, NSE_STOCKS } from "@/lib/india/universe";
import { searchFmpSymbols } from "./providers/fmp";
import { classifyIndustry, fetchJsonWithRetry } from "./providers/types";
import type { CompanySearchResult, ExchangeCode } from "./types";

function mapYahooExchange(raw: string | undefined, symbol: string): ExchangeCode {
  const u = (raw || "").toUpperCase();
  if (symbol.endsWith(".NS") || u === "NSI" || u === "NSE") return "NSE";
  if (symbol.endsWith(".BO") || u === "BSE" || u === "BOM") return "BSE";
  if (u === "NMS" || u === "NGM" || u === "NCM" || u.includes("NASDAQ")) return "NASDAQ";
  if (u === "NYQ" || u === "NYS" || u.includes("NYSE")) return "NYSE";
  return "OTHER";
}

/**
 * Resolves company search across Indian (NSE & BSE) and US (NASDAQ & NYSE) exchanges
 * using Angel One scrip master, Yahoo Finance Search, and FMP Search without restricting to a hardcoded list.
 */
export async function searchCompaniesGlobal(
  rawQuery: string,
  exchangeFilter?: "ALL" | "INDIA" | "US" | ExchangeCode
): Promise<CompanySearchResult[]> {
  const q = rawQuery.trim();
  if (!q) return [];

  const upperQ = q.toUpperCase();

  const [yahooRes, fmpResults] = await Promise.all([
    fetchJsonWithRetry<{
      quotes?: Array<{
        symbol?: string;
        shortname?: string;
        longname?: string;
        exchange?: string;
        quoteType?: string;
        sector?: string;
        industry?: string;
      }>;
    }>(
      `https://query2.finance.yahoo.com/v1/finance/search?q=${encodeURIComponent(
        q
      )}&quotesCount=14&newsCount=0`,
      { headers: { "User-Agent": "Mozilla/5.0" }, timeoutMs: 5500, retries: 0 }
    ),
    searchFmpSymbols(q),
  ]);

  const resultsByKey = new Map<string, CompanySearchResult>();

  const addCandidate = (item: CompanySearchResult) => {
    if (exchangeFilter && exchangeFilter !== "ALL") {
      if (exchangeFilter === "INDIA" && item.region !== "INDIA") return;
      if (exchangeFilter === "US" && item.region !== "US") return;
      if (
        exchangeFilter !== "INDIA" &&
        exchangeFilter !== "US" &&
        item.exchange !== exchangeFilter
      ) {
        return;
      }
    }
    const key = `${item.exchange}:${item.symbol}`;
    if (!resultsByKey.has(key)) {
      resultsByKey.set(key, item);
    }
  };

  // 1. Yahoo Search (broad NSE, BSE, NASDAQ, NYSE equity coverage across all caps)
  for (const row of yahooRes.data?.quotes || []) {
    if (row.quoteType && row.quoteType !== "EQUITY") continue;
    const sym = (row.symbol || "").trim().toUpperCase();
    if (!sym || sym.startsWith("^")) continue;
    const ex = mapYahooExchange(row.exchange, sym);
    if (ex === "OTHER") continue;
    const isIndia = ex === "NSE" || ex === "BSE";
    addCandidate({
      symbol: sym,
      displayTicker: sym.replace(/\.(NS|BO)$/i, ""),
      name: (row.longname || row.shortname || sym).trim(),
      exchange: ex,
      region: isIndia ? "INDIA" : "US",
      currency: isIndia ? "INR" : "USD",
      sector: row.sector ?? null,
      industry: row.industry ?? null,
      industryClass: classifyIndustry(row.sector, row.industry, sym),
      sourceProvider: "Yahoo Search",
    });
  }

  // 2. Angel One Full NSE Equity Master & BSE Universe Equities
  for (const hit of searchAngelNseEquities(q, 10)) {
    const matched = NSE_STOCKS.find((s) => s.symbol === hit.ticker);
    const sym = `${hit.ticker}.NS`;
    addCandidate({
      symbol: sym,
      displayTicker: hit.ticker,
      name: matched?.name || `${hit.ticker} (NSE)`,
      exchange: "NSE",
      region: "INDIA",
      currency: "INR",
      sector: matched?.fallbackSector ?? null,
      industry: null,
      industryClass: classifyIndustry(matched?.fallbackSector, null, sym),
      sourceProvider: "Angel One NSE Master",
    });
  }

  for (const bse of BSE_STOCKS) {
    if (
      bse.symbol.includes(upperQ) ||
      bse.yahooSymbol.toUpperCase().includes(upperQ) ||
      bse.name.toUpperCase().includes(upperQ)
    ) {
      addCandidate({
        symbol: bse.yahooSymbol,
        displayTicker: bse.symbol,
        name: bse.name,
        exchange: "BSE",
        region: "INDIA",
        currency: "INR",
        sector: bse.fallbackSector,
        industry: null,
        industryClass: classifyIndustry(bse.fallbackSector, null, bse.yahooSymbol),
        sourceProvider: "BSE Universe",
      });
    }
  }

  // 3. FMP Search (NASDAQ / NYSE / NSE / BSE)
  for (const hit of fmpResults) {
    addCandidate(hit);
  }

  // Rank exact ticker matches & major home exchanges first to resolve ticker ambiguity cleanly
  return Array.from(resultsByKey.values())
    .sort((a, b) => {
      const aExact = a.displayTicker === upperQ || a.symbol === upperQ ? 1 : 0;
      const bExact = b.displayTicker === upperQ || b.symbol === upperQ ? 1 : 0;
      if (aExact !== bExact) return bExact - aExact;
      const aPrefix = a.displayTicker.startsWith(upperQ) ? 1 : 0;
      const bPrefix = b.displayTicker.startsWith(upperQ) ? 1 : 0;
      if (aPrefix !== bPrefix) return bPrefix - aPrefix;
      return a.name.localeCompare(b.name);
    })
    .slice(0, 15);
}
