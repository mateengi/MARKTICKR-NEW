import { handleStatementEndpoint } from "@/lib/financialIntelligence/apiHelper";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  request: Request,
  context: { params: Promise<{ symbol: string }> }
) {
  const { symbol } = await context.params;
  return handleStatementEndpoint(request, symbol, (bundle) => {
    const o = bundle.overview;
    const available =
      o.statementProvider !== "Unavailable" ||
      o.spotPrice !== null ||
      Boolean(o.cik) ||
      Boolean(o.businessOverview);

    return {
      profile: {
        available,
        canonicalId: o.canonicalId ?? o.symbol,
        symbol: o.symbol,
        displayTicker: o.displayTicker,
        name: o.name,
        exchange: o.exchange,
        region: o.region,
        sector: o.sector,
        industry: o.industry,
        industryClass: o.industryClass,
        currency: o.currency,
        marketCap: o.marketCap,
        spotPrice: o.spotPrice,
        priceChangePct: o.priceChangePct,
        priceSource: o.priceSource,
        sharesOutstanding: o.sharesOutstanding ?? null,
        fiscalYearEnd: o.fiscalYearEnd ?? null,
        businessOverview: o.businessOverview ?? null,
        cik: o.cik ?? null,
        isin: o.isin ?? null,
        bseCode: o.bseCode ?? null,
        nseSymbol: o.nseSymbol ?? null,
        cusip: o.cusip ?? null,
        country: o.country ?? null,
        ceo: o.ceo ?? null,
        ipoDate: o.ipoDate ?? null,
        isAdr: o.isAdr ?? null,
        accountingStandard: o.accountingStandard ?? "UNKNOWN",
        secFilingForms: o.secFilingForms ?? [],
        listingNote: o.listingNote ?? null,
        websiteDomain: o.websiteDomain ?? null,
        logoUrl: o.logoUrl ?? null,
        statementProvider: o.statementProvider,
        latestReportDate: o.latestReportDate,
        freshness: o.freshness ?? null,
      },
      provenance: (bundle.evidenceLedger ?? []).filter(
        (e) =>
          e.domain === "market_quote" ||
          e.domain === "income_statement" ||
          e.domain === "balance_sheet"
      ),
    };
  });
}
