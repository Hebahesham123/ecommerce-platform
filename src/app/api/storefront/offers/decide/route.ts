import { decideFromRequest } from "@/lib/offer-routes";
import { ok } from "@/lib/api/http";
import { limited } from "@/lib/api/limit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The app's question: which popup, if any, for this shopper on this screen. */
export async function POST(request: Request) {
  const tooMany = await limited("offer");
  if (tooMany) return tooMany;
  return ok({ offer: await decideFromRequest(request, "app") });
}
