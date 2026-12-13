import { handleResearchHealthGet } from "@/lib/research/db/healthHandler";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  return handleResearchHealthGet(request);
}
