import { eventFromRequest } from "@/lib/offer-routes";
import { ok } from "@/lib/api/http";
import { limited } from "@/lib/api/limit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** What a shopper did with a popup in the app. */
export async function POST(request: Request) {
  const tooMany = await limited("offer");
  if (tooMany) return tooMany;
  try {
    await eventFromRequest(request, "app");
  } catch {
    /* bookkeeping only */
  }
  return ok(null);
}
