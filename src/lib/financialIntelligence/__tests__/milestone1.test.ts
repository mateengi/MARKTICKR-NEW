import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { GET as profileGet } from "../../../app/api/financials/[symbol]/profile/route";
import { resetRateLimitStateForTests } from "../../security/rateLimit";
import { resetRedisClientForTests } from "../../security/redis";
import { resetIpHashStateForTests } from "../../security/requestIp";
import {
  buildCanonicalId,
  isBseScripCode,
  parseCompanyIdentifier,
} from "../identity";
import {
  getCompanyFinancialIntelligence,
  resetOrchestratorCachesForTests,
} from "../orchestrator";
import {
  fetchSecEdgarBundle,
  resetSecCacheForTests,
  resolveSecEntity,
  searchSecCompanies,
} from "../providers/secEdgar";
import { searchCompaniesGlobal } from "../search";

const ORIG_FETCH = globalThis.fetch;
const ENV_BACKUP: Record<string, string | undefined> = {};

function setEnv(overrides: Record<string, string | undefined>) {
  for (const [k, v] of Object.entries(overrides)) {
    if (!(k in ENV_BACKUP)) ENV_BACKUP[k] = process.env[k];
    if (v === undefined) {
      Reflect.deleteProperty(process.env, k);
    } else {
      Object.assign(process.env, { [k]: v });
    }
  }
}

function restoreEnv() {
  for (const [k, v] of Object.entries(ENV_BACKUP)) {
    if (v === undefined) {
      Reflect.deleteProperty(process.env, k);
    } else {
      Object.assign(process.env, { [k]: v });
    }
    delete ENV_BACKUP[k];
  }
}

afterEach(() => {
  globalThis.fetch = ORIG_FETCH;
  restoreEnv();
  resetSecCacheForTests();
  resetOrchestratorCachesForTests();
  resetRateLimitStateForTests();
  resetRedisClientForTests();
  resetIpHashStateForTests();
});

describe("Phase 2 Milestone 1 — Canonical Identity, Provider Disambiguation & Company Profile", () => {
  it("parses canonical NSE/BSE/NASDAQ/NYSE IDs and legacy symbols deterministically", () => {
    const nse = parseCompanyIdentifier("NSE:RELIANCE");
    assert.equal(nse.canonicalId, "NSE:RELIANCE");
    assert.equal(nse.canonical, "RELIANCE.NS");
    assert.equal(nse.exchange, "NSE");
    assert.equal(nse.region, "INDIA");
    assert.equal(nse.explicitExchange, true);

    const bseCode = parseCompanyIdentifier("BSE:500325");
    assert.equal(bseCode.canonicalId, "BSE:500325");
    assert.equal(bseCode.canonical, "500325.BO");
    assert.equal(bseCode.bseCode, "500325");
    assert.equal(bseCode.knownBseSlug, "RELIANCE");
    assert.equal(bseCode.exchange, "BSE");
    assert.equal(isBseScripCode("500325"), true);

    const bseLegacy = parseCompanyIdentifier("RELIANCE.BO");
    assert.equal(bseLegacy.canonicalId, "BSE:500325");
    assert.equal(bseLegacy.bseCode, "500325");

    const nasdaq = parseCompanyIdentifier("NASDAQ:AAPL");
    assert.equal(nasdaq.canonicalId, "NASDAQ:AAPL");
    assert.equal(nasdaq.canonical, "AAPL");
    assert.equal(nasdaq.exchange, "NASDAQ");

    const nyse = parseCompanyIdentifier("NYSE:JPM");
    assert.equal(nyse.canonicalId, "NYSE:JPM");
    assert.equal(nyse.canonical, "JPM");
    assert.equal(nyse.exchange, "NYSE");

    const bare = parseCompanyIdentifier("AAPL");
    assert.equal(bare.explicitExchange, false);
    assert.equal(
      buildCanonicalId({ exchange: "BSE", symbol: "RELIANCE.BO", displayTicker: "RELIANCE" }),
      "BSE:500325"
    );
  });

  it("preserves and resolves SEC ticker collisions by exchange and detects 20-F IFRS FPI metadata", async () => {
    globalThis.fetch = async (input) => {
      const u = String(input);
      if (u.includes("company_tickers_exchange.json")) {
        return new Response(
          JSON.stringify({
            fields: ["cik", "name", "ticker", "exchange"],
            data: [
              [111111, "Dual Corp NASDAQ", "DUAL", "Nasdaq"],
              [222222, "Dual Corp NYSE", "DUAL", "NYSE"],
              [1067491, "INFOSYS LIMITED", "INFY", "NYSE"],
              [333333, "Foreign TWD Corp", "TFPI", "NYSE"],
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      if (u.includes("submissions/CIK0000333333.json")) {
        return new Response(
          JSON.stringify({
            cik: "0000333333",
            name: "Foreign TWD Corp",
            tickers: ["TFPI"],
            exchanges: ["NYSE"],
            sicDescription: "Semiconductors",
            fiscalYearEnd: "1231",
            filings: { recent: { form: ["6-K", "20-F"] } },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      if (u.includes("companyfacts/CIK0000333333.json")) {
        return new Response(
          JSON.stringify({
            cik: 333333,
            entityName: "Foreign TWD Corp",
            facts: {
              "ifrs-full": {
                Revenue: {
                  units: {
                    TWD: [
                      {
                        start: "2025-01-01",
                        end: "2025-12-31",
                        val: 2800000000000,
                        form: "20-F",
                        fp: "FY",
                        fy: 2025,
                      },
                    ],
                  },
                },
              },
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      if (u.includes("submissions/CIK0001067491.json")) {
        return new Response(
          JSON.stringify({
            cik: "0001067491",
            name: "INFOSYS LIMITED",
            tickers: ["INFY"],
            exchanges: ["NYSE"],
            sicDescription: "Computer Programming Services",
            fiscalYearEnd: "0331",
            website: "https://www.infosys.com",
            addresses: { business: { country: "IN" } },
            filings: { recent: { form: ["6-K", "20-F"] } },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      if (u.includes("companyfacts/CIK0001067491.json")) {
        return new Response(
          JSON.stringify({
            cik: 1067491,
            entityName: "INFOSYS LIMITED",
            facts: {
              "ifrs-full": {
                Revenue: {
                  units: {
                    USD: [
                      {
                        start: "2024-04-01",
                        end: "2025-03-31",
                        val: 19277000000,
                        form: "20-F",
                        fp: "FY",
                        fy: 2025,
                        filed: "2025-06-10",
                      },
                    ],
                  },
                },
                Assets: {
                  units: {
                    USD: [
                      {
                        end: "2025-03-31",
                        val: 17000000000,
                        form: "20-F",
                        fp: "FY",
                        fy: 2025,
                        filed: "2025-06-10",
                      },
                    ],
                  },
                },
                ProfitLoss: {
                  units: {
                    USD: [
                      {
                        start: "2024-04-01",
                        end: "2025-03-31",
                        val: 3150000000,
                        form: "20-F",
                        fp: "FY",
                        fy: 2025,
                        filed: "2025-06-10",
                      },
                    ],
                  },
                },
              },
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      return new Response("{}", { status: 404 });
    };

    const nasdaqPick = await resolveSecEntity("DUAL", "NASDAQ");
    assert.equal(nasdaqPick.match?.cik, "0000111111");
    assert.equal(nasdaqPick.collisions.length, 2);

    const nysePick = await resolveSecEntity("DUAL", "NYSE");
    assert.equal(nysePick.match?.cik, "0000222222");

    const secSearch = await searchSecCompanies("DUAL", "US");
    assert.equal(secSearch.length, 2);
    assert.ok(secSearch.some((r) => r.canonicalId === "NASDAQ:DUAL"));
    assert.ok(secSearch.some((r) => r.canonicalId === "NYSE:DUAL"));

    const infyBundle = await fetchSecEdgarBundle("INFY", "annual", 5, "NYSE");
    assert.ok(infyBundle);
    assert.equal(infyBundle.accountingStandard, "IFRS");
    assert.equal(infyBundle.fiscalYearEnd, "03-31");
    assert.deepEqual(infyBundle.secFilingForms, ["6-K", "20-F"]);
    assert.equal(infyBundle.incomeStatements[0]?.revenue, 19277000000);

    // Explicit mismatched exchange hint must NOT substitute the opposing primary exchange
    const mismatched = await resolveSecEntity("INFY", "NASDAQ");
    assert.equal(mismatched.match, null);

    // Non-USD foreign currency 20-F must NOT silently convert or fabricate USD statements
    const twdFpi = await fetchSecEdgarBundle("TFPI", "annual", 5, "NYSE");
    assert.ok(twdFpi);
    assert.equal(twdFpi.incomeStatements.length, 0);
    assert.deepEqual(twdFpi.secFilingForms, ["6-K", "20-F"]);
  });

  it("resolves BSE numeric codes in search and never substitutes NSE quotes for BSE listings", async () => {
    setEnv({
      FMP_API_KEY: undefined,
      EODHD_API_KEY: undefined,
      INDIANAPI_API_KEY: undefined,
      UPSTASH_REDIS_REST_URL: undefined,
      UPSTASH_REDIS_REST_TOKEN: undefined,
      ANGEL_API_KEY: undefined,
    });

    const requestedUrls: string[] = [];
    let allowBseQuote = true;

    globalThis.fetch = async (input, init) => {
      const u = String(input);
      requestedUrls.push(u);

      if (u.includes("screener.in/api/company/search/?q=500325")) {
        return new Response(
          JSON.stringify([
            { id: 2726, name: "Reliance Industries Ltd", url: "/company/RELIANCE/consolidated/" },
          ]),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      if (u.includes("query2.finance.yahoo.com/v1/finance/search")) {
        return new Response(JSON.stringify({ quotes: [] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (u.includes("scanner.tradingview.com/global/scan")) {
        const body = JSON.parse(String(init?.body || "{}"));
        const tickers: string[] = body?.symbols?.tickers || [];
        // Assert BSE request never asks TradingView for NSE:RELIANCE
        assert.equal(tickers.includes("NSE:RELIANCE"), false);
        const rows = allowBseQuote && tickers.includes("BSE:RELIANCE")
          ? [{ s: "BSE:RELIANCE", d: ["Reliance Industries Ltd", "BSE", 1282.2, 1275, 1290, 1270, 500000, 0.56, 7.2, 1600, 1100, 1280, "INR", "Energy Minerals", 180000000000] }]
          : [];
        return new Response(JSON.stringify({ data: rows }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (u.includes("screener.in/company/500325")) {
        return new Response(
          `<html><body data-company-id="2726">
            <h1>Reliance Industries Ltd</h1>
            <div class="company-profile"><div class="title">About</div><div class="sub show-more-box about"><p>Indian conglomerate in energy and digital services.</p></div></div>
            <a href="/market/IN0001/">Energy</a>
            <a href="https://www.bseindia.com/stock-share-price/reliance/RELIANCE/500325/">BSE: 500325</a>
            <a href="https://www.nseindia.com/get-quotes/equity?symbol=RELIANCE">NSE: RELIANCE</a>
            <section id="profit-loss"><table><thead><tr><th></th><th>Mar 2025</th></tr></thead><tbody><tr><td>Sales</td><td>900,000</td></tr><tr><td>Operating Profit</td><td>160,000</td></tr><tr><td>Depreciation</td><td>40,000</td></tr><tr><td>Interest</td><td>20,000</td></tr><tr><td>Profit before tax</td><td>100,000</td></tr><tr><td>Tax %</td><td>25%</td></tr><tr><td>Net Profit</td><td>75,000</td></tr><tr><td>EPS in Rs</td><td>55.0</td></tr></tbody></table></section>
            <section id="balance-sheet"><table><thead><tr><th></th><th>Mar 2025</th></tr></thead><tbody><tr><td>Equity Capital</td><td>6766</td></tr></tbody></table></section>
          </body></html>`,
          { status: 200, headers: { "Content-Type": "text/html" } }
        );
      }
      if (u.includes("query1.finance.yahoo.com/v8/finance/chart/RELIANCE.BO")) {
        return new Response("{}", { status: 404 });
      }
      return new Response("{}", { status: 404 });
    };

    const search500325 = await searchCompaniesGlobal("500325", "BSE");
    assert.ok(search500325.some((r) => r.canonicalId === "BSE:500325" && r.bseCode === "500325"));

    const intelBse = await getCompanyFinancialIntelligence("BSE:500325");
    assert.equal(intelBse.overview.canonicalId, "BSE:500325");
    assert.equal(intelBse.overview.exchange, "BSE");
    assert.equal(intelBse.overview.bseCode, "500325");
    assert.equal(intelBse.overview.nseSymbol, "RELIANCE");
    assert.equal(intelBse.overview.spotPrice, 1282.2);
    assert.equal(intelBse.overview.priceSource, "TradingView BSE Quote");
    assert.equal(intelBse.overview.fiscalYearEnd, "03-31");
    assert.ok(intelBse.overview.businessOverview?.includes("Indian conglomerate"));
    assert.equal(
      requestedUrls.some((u) => u.includes("500325.BO/v8/finance/chart") || u.includes("RELIANCE.NS")),
      false
    );

    // Honest unavailable state when BSE quote fails (never borrows NSE quote)
    allowBseQuote = false;
    resetOrchestratorCachesForTests();
    const intelNoBsePrice = await getCompanyFinancialIntelligence("BSE:500325");
    assert.equal(intelNoBsePrice.overview.spotPrice, null);
    assert.equal(intelNoBsePrice.overview.priceSource, null);
  });

  it("serves GET /api/financials/[symbol]/profile with auth/validation guards and profile provenance", async () => {
    setEnv({
      NODE_ENV: "production",
      MARKTICKR_ADMIN_TOKEN: "prod-admin-token-at-least-32-chars-ok!",
      MARKTICKR_IP_HASH_SALT: "prod-ip-hash-salt-32-chars-minimum-ok!",
      FMP_API_KEY: undefined,
      UPSTASH_REDIS_REST_URL: undefined,
      UPSTASH_REDIS_REST_TOKEN: undefined,
    });

    const bad = await profileGet(
      new Request("https://marktickr.app/api/financials/BAD%20TICKER/profile", {
        headers: { "x-vercel-forwarded-for": "203.0.113.5" },
      }),
      { params: Promise.resolve({ symbol: "BAD TICKER" }) }
    );
    assert.equal(bad.status, 400);

    const unauthRefresh = await profileGet(
      new Request("https://marktickr.app/api/financials/NASDAQ:AAPL/profile?refresh=1", {
        headers: { "x-vercel-forwarded-for": "203.0.113.5" },
      }),
      { params: Promise.resolve({ symbol: "NASDAQ:AAPL" }) }
    );
    assert.equal(unauthRefresh.status, 401);

    globalThis.fetch = async (input) => {
      const u = String(input);
      if (u.includes("scanner.tradingview.com")) {
        return new Response(
          JSON.stringify({
            data: [{ s: "NYSE:JPM", d: ["JPMorgan Chase & Co.", "NYSE", 302.9, 300, 305, 299, 8000000, 0.96, 2.9, 320, 210, 302, "USD", "Finance", 804e9] }],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      if (u.includes("company_tickers_exchange.json")) {
        return new Response(
          JSON.stringify({
            fields: ["cik", "name", "ticker", "exchange"],
            data: [[19617, "JPMORGAN CHASE & CO", "JPM", "NYSE"]],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      if (u.includes("submissions/CIK0000019617.json")) {
        return new Response(
          JSON.stringify({
            cik: "0000019617",
            name: "JPMORGAN CHASE & CO",
            tickers: ["JPM"],
            exchanges: ["NYSE"],
            sicDescription: "National Commercial Banks",
            fiscalYearEnd: "1231",
            website: "https://www.jpmorganchase.com",
            filings: { recent: { form: ["10-K", "10-Q"] } },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      if (u.includes("companyfacts/CIK0000019617.json")) {
        return new Response(
          JSON.stringify({
            cik: 19617,
            entityName: "JPMORGAN CHASE & CO",
            facts: {
              "us-gaap": {
                Revenues: {
                  units: {
                    USD: [
                      {
                        start: "2025-01-01",
                        end: "2025-12-31",
                        val: 170000000000,
                        form: "10-K",
                        fp: "FY",
                        fy: 2025,
                        filed: "2026-02-20",
                      },
                    ],
                  },
                },
                WeightedAverageNumberOfDilutedSharesOutstanding: {
                  units: {
                    shares: [
                      {
                        start: "2025-01-01",
                        end: "2025-12-31",
                        val: 2820000000,
                        form: "10-K",
                        fp: "FY",
                        fy: 2025,
                        filed: "2026-02-20",
                      },
                    ],
                  },
                },
              },
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      return new Response("{}", { status: 404 });
    };

    const okRes = await profileGet(
      new Request("https://marktickr.app/api/financials/NYSE%3AJPM/profile", {
        headers: { "x-vercel-forwarded-for": "203.0.113.5" },
      }),
      { params: Promise.resolve({ symbol: "NYSE%3AJPM" }) }
    );
    assert.equal(okRes.status, 200);
    const json = (await okRes.json()) as {
      ok: boolean;
      profile: {
        available: boolean;
        canonicalId: string;
        exchange: string;
        cik: string;
        fiscalYearEnd: string;
        sharesOutstanding: number;
        accountingStandard: string;
        freshness: { marketQuoteRetrievedAt: string; fundamentalRetrievedAt: string };
      };
      provenance: Array<{ domain: string }>;
    };
    assert.equal(json.ok, true);
    assert.equal(json.profile.available, true);
    assert.equal(json.profile.canonicalId, "NYSE:JPM");
    assert.equal(json.profile.exchange, "NYSE");
    assert.equal(json.profile.cik, "0000019617");
    assert.equal(json.profile.fiscalYearEnd, "12-31");
    assert.equal(json.profile.sharesOutstanding, 2820000000);
    assert.equal(json.profile.accountingStandard, "US-GAAP");
    assert.ok(json.profile.freshness.marketQuoteRetrievedAt);
    assert.ok(json.profile.freshness.fundamentalRetrievedAt);
    assert.ok(json.provenance.some((e) => e.domain === "market_quote"));
  });

  it("attributes priceSource and rejects mismatched FMP exchanges when spot quotes fail", async () => {
    setEnv({
      FMP_API_KEY: "test-fmp-key-placeholder",
      UPSTASH_REDIS_REST_URL: undefined,
      UPSTASH_REDIS_REST_TOKEN: undefined,
    });

    globalThis.fetch = async (input) => {
      const u = String(input);
      if (u.includes("financialmodelingprep.com/stable/profile")) {
        return new Response(
          JSON.stringify([
            {
              symbol: "JPM",
              price: 301.25,
              marketCap: 800e9,
              companyName: "JPMorgan Chase & Co.",
              currency: "USD",
              exchange: "NYSE",
              sector: "Financial Services",
              industry: "Banks - Diversified",
              cik: "0000019617",
              isin: "US46625H1005",
            },
          ]),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      if (u.includes("financialmodelingprep.com/stable/income-statement")) {
        return new Response(
          JSON.stringify([
            {
              date: "2025-12-31",
              fiscalYear: 2025,
              period: "FY",
              reportedCurrency: "USD",
              revenue: 170e9,
              netIncome: 58e9,
              weightedAverageShsOutDil: 2800000000,
            },
          ]),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      if (u.includes("financialmodelingprep.com/stable/balance-sheet") || u.includes("financialmodelingprep.com/stable/cash-flow")) {
        return new Response(JSON.stringify([]), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      return new Response("{}", { status: 404 });
    };

    // Requesting NASDAQ:JPM rejects NYSE FMP/SEC identity cleanly instead of returning NYSE under NASDAQ:JPM
    const wrongEx = await getCompanyFinancialIntelligence("NASDAQ:JPM");
    assert.equal(wrongEx.overview.canonicalId, "NASDAQ:JPM");
    assert.equal(wrongEx.overview.spotPrice, null);
    assert.equal(wrongEx.overview.statementProvider, "Unavailable");

    // Requesting NYSE:JPM when live TradingView & Yahoo fail populates spotPrice from FMP with accurate provenance
    const fallbackAttr = await getCompanyFinancialIntelligence("NYSE:JPM");
    assert.equal(fallbackAttr.overview.spotPrice, 301.25);
    assert.equal(fallbackAttr.overview.priceSource, "FMP (/stable) Profile Quote");
    assert.ok(fallbackAttr.overview.freshness?.marketQuoteRetrievedAt);
  });
});
