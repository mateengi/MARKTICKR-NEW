import { searchAngelNseEquities } from "@/lib/angelOne";
import { BSE_STOCKS, NSE_STOCKS } from "@/lib/india/universe";
import {
  buildCanonicalId,
  isBseScripCode,
  parseCompanyIdentifier,
  resolveKnownBseCodeFromTicker,
} from "./identity";
import { searchFmpSymbols } from "./providers/fmp";
import { searchSecCompanies } from "./providers/secEdgar";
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
 * with canonical exchange IDs (`NSE:SYMBOL`, `BSE:CODE`, `NASDAQ:SYMBOL`, `NYSE:SYMBOL`)
 * and explicit collision/exchange disambiguation.
 */
export async function searchCompaniesGlobal(
  rawQuery: string,
  exchangeFilter?: "ALL" | "INDIA" | "US" | ExchangeCode
): Promise<CompanySearchResult[]> {
  const qRaw = rawQuery.trim();
  if (!qRaw) return [];

  const parsedInput = parseCompanyIdentifier(qRaw);
  const effectiveQuery = parsedInput.explicitExchange
    ? parsedInput.displayTicker
    : qRaw;
  const effectiveFilter =
    exchangeFilter && exchangeFilter !== "ALL"
      ? exchangeFilter
      : parsedInput.explicitExchange && parsedInput.exchange !== "OTHER"
        ? parsedInput.exchange
        : exchangeFilter;
  const upperQ = effectiveQuery.toUpperCase();

  const shouldSearchIndia =
    !effectiveFilter ||
    effectiveFilter === "ALL" ||
    effectiveFilter === "INDIA" ||
    effectiveFilter === "NSE" ||
    effectiveFilter === "BSE";

  const [yahooRes, fmpResults, secResults, screenerSearchRes] = await Promise.all([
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
        effectiveQuery
      )}&quotesCount=14&newsCount=0`,
      { headers: { "User-Agent": "Mozilla/5.0" }, timeoutMs: 5500, retries: 0 }
    ),
    searchFmpSymbols(effectiveQuery),
    searchSecCompanies(effectiveQuery, effectiveFilter),
    shouldSearchIndia
      ? fetchJsonWithRetry<
          Array<{ id?: number; name?: string; url?: string }>
        >(
          `https://www.screener.in/api/company/search/?q=${encodeURIComponent(
            effectiveQuery
          )}`,
          { headers: { "User-Agent": "Mozilla/5.0" }, timeoutMs: 4500, retries: 0 }
        )
      : Promise.resolve({ ok: false, data: null, status: 0, latencyMs: 0, error: null }),
  ]);

  const resultsByKey = new Map<string, CompanySearchResult>();

  const addCandidate = (item: CompanySearchResult) => {
    if (effectiveFilter && effectiveFilter !== "ALL") {
      if (effectiveFilter === "INDIA" && item.region !== "INDIA") return;
      if (effectiveFilter === "US" && item.region !== "US") return;
      if (
        effectiveFilter !== "INDIA" &&
        effectiveFilter !== "US" &&
        item.exchange !== effectiveFilter
      ) {
        return;
      }
    }
    const bseCode =
      item.bseCode ??
      (item.exchange === "BSE"
        ? isBseScripCode(item.displayTicker)
          ? item.displayTicker
          : resolveKnownBseCodeFromTicker(item.displayTicker)
        : null);
    const canonicalId =
      item.canonicalId ??
      buildCanonicalId({
        exchange: item.exchange,
        symbol: item.symbol,
        displayTicker: item.displayTicker,
        bseCode,
      });
    const enriched: CompanySearchResult = {
      ...item,
      canonicalId,
      bseCode,
      disambiguationLabel: `${item.name} · ${canonicalId} · ${item.currency}`,
    };
    const key = `${enriched.exchange}:${enriched.symbol}`;
    const existing = resultsByKey.get(key);
    if (!existing) {
      resultsByKey.set(key, enriched);
    } else {
      resultsByKey.set(key, {
        ...existing,
        cik: existing.cik ?? enriched.cik ?? null,
        bseCode: existing.bseCode ?? enriched.bseCode ?? null,
        sector: existing.sector ?? enriched.sector ?? null,
        industry: existing.industry ?? enriched.industry ?? null,
      });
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
    const bare = sym.replace(/\.(NS|BO)$/i, "");
    addCandidate({
      symbol: sym,
      canonicalId: buildCanonicalId({ exchange: ex, symbol: sym, displayTicker: bare }),
      displayTicker: bare,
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
  for (const hit of searchAngelNseEquities(effectiveQuery, 10)) {
    const matched = NSE_STOCKS.find((s) => s.symbol === hit.ticker);
    const sym = `${hit.ticker}.NS`;
    addCandidate({
      symbol: sym,
      canonicalId: `NSE:${hit.ticker}`,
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
    const knownCode = resolveKnownBseCodeFromTicker(bse.symbol);
    if (
      bse.symbol.includes(upperQ) ||
      bse.yahooSymbol.toUpperCase().includes(upperQ) ||
      bse.name.toUpperCase().includes(upperQ) ||
      (knownCode && knownCode.includes(upperQ))
    ) {
      addCandidate({
        symbol: bse.yahooSymbol,
        canonicalId: buildCanonicalId({
          exchange: "BSE",
          symbol: bse.yahooSymbol,
          displayTicker: bse.symbol,
          bseCode: knownCode,
        }),
        displayTicker: bse.symbol,
        name: bse.name,
        exchange: "BSE",
        region: "INDIA",
        currency: "INR",
        sector: bse.fallbackSector,
        industry: null,
        industryClass: classifyIndustry(bse.fallbackSector, null, bse.yahooSymbol),
        sourceProvider: "BSE Universe",
        bseCode: knownCode,
      });
    }
  }

  // 3. Screener India Search (covers BSE 5-6 digit scrip codes like 500325 & all NSE/BSE caps)
  if (screenerSearchRes.ok && Array.isArray(screenerSearchRes.data)) {
    for (const [idx, row] of screenerSearchRes.data.slice(0, 8).entries()) {
      const m = String(row.url || "").match(/\/company\/([^/]+)/i);
      const slug = m?.[1]?.trim().toUpperCase();
      const name = String(row.name || "").trim();
      if (!slug || !name) continue;
      if (isBseScripCode(slug)) {
        addCandidate({
          symbol: `${slug}.BO`,
          canonicalId: `BSE:${slug}`,
          displayTicker: slug,
          name,
          exchange: "BSE",
          region: "INDIA",
          currency: "INR",
          sector: null,
          industry: null,
          industryClass: classifyIndustry(null, null, name),
          sourceProvider: "Screener India Search",
          bseCode: slug,
        });
      } else {
        if (idx === 0 && isBseScripCode(upperQ)) {
          addCandidate({
            symbol: `${upperQ}.BO`,
            canonicalId: `BSE:${upperQ}`,
            displayTicker: upperQ,
            name,
            exchange: "BSE",
            region: "INDIA",
            currency: "INR",
            sector: null,
            industry: null,
            industryClass: classifyIndustry(null, null, slug),
            sourceProvider: "Screener India Search",
            bseCode: upperQ,
          });
        }
        addCandidate({
          symbol: `${slug}.NS`,
          canonicalId: `NSE:${slug}`,
          displayTicker: slug,
          name,
          exchange: "NSE",
          region: "INDIA",
          currency: "INR",
          sector: null,
          industry: null,
          industryClass: classifyIndustry(null, null, slug),
          sourceProvider: "Screener India Search",
        });
      }
    }
  }

  // 4. FMP Search & Official SEC EDGAR Directory (CIK + Exchange)
  for (const hit of fmpResults) {
    addCandidate(hit);
  }
  for (const hit of secResults) {
    addCandidate(hit);
  }

  // Flag ticker collisions / dual-listings explicitly across exchanges
  const items = Array.from(resultsByKey.values());
  const byDisplayTicker = new Map<string, Set<ExchangeCode>>();
  for (const item of items) {
    const tKey = item.displayTicker.toUpperCase();
    const set = byDisplayTicker.get(tKey) ?? new Set<ExchangeCode>();
    set.add(item.exchange);
    byDisplayTicker.set(tKey, set);
  }

  const withDisambiguation = items.map((item) => {
    const exchanges = byDisplayTicker.get(item.displayTicker.toUpperCase());
    if (exchanges && exchanges.size > 1) {
      return {
        ...item,
        ambiguityNotice: `Listed on multiple exchanges (${Array.from(exchanges).join(
          ", "
        )}); using ${item.canonicalId} avoids collision.`,
      };
    }
    return item;
  });

  // Rank exact canonical / ticker matches first while preserving multi-exchange visibility
  const upperRaw = qRaw.toUpperCase();
  return withDisambiguation
    .sort((a, b) => {
      const aExact =
        a.canonicalId === upperRaw ||
        a.displayTicker === upperQ ||
        a.symbol === upperQ ||
        a.bseCode === upperQ
          ? 1
          : 0;
      const bExact =
        b.canonicalId === upperRaw ||
        b.displayTicker === upperQ ||
        b.symbol === upperQ ||
        b.bseCode === upperQ
          ? 1
          : 0;
      if (aExact !== bExact) return bExact - aExact;
      const aPrefix = a.displayTicker.startsWith(upperQ) ? 1 : 0;
      const bPrefix = b.displayTicker.startsWith(upperQ) ? 1 : 0;
      if (aPrefix !== bPrefix) return bPrefix - aPrefix;
      return a.name.localeCompare(b.name);
    })
    .slice(0, 15);
}
