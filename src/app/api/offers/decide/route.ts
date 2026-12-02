import { decideFromRequest } from "@/lib/offer-routes";
import { limited } from "@/lib/api/limit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Which popup, if any, this shopper should be armed with on this page. */
export async function POST(request: Request) {
  const tooMany = await limited("offer");
  if (tooMany) return tooMany;
  const offer = await decideFromRequest(request, "web");
  return Response.json({ offer }, { headers: { "Cache-Control": "no-store" } });
}
