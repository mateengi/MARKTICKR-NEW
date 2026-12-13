import { handleInstitutionalResearchPost } from "@/lib/research/routeHandler";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function POST(
  request: Request,
  context: { params: Promise<{ symbol: string }> }
) {
  const { symbol } = await context.params;
  return handleInstitutionalResearchPost(request, symbol);
}
