import { handleStatementEndpoint } from "@/lib/financialIntelligence/apiHelper";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  request: Request,
  context: { params: Promise<{ symbol: string }> }
) {
  const { symbol } = await context.params;
  return handleStatementEndpoint(request, symbol, (b) => ({
    historicalTrends: b.historicalTrends,
    incomeStatements: b.incomeStatements,
    balanceSheets: b.balanceSheets,
    cashFlows: b.cashFlows,
  }));
}
