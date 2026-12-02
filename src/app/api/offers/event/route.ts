import { eventFromRequest } from "@/lib/offer-routes";
import { limited } from "@/lib/api/limit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** What a shopper did with a popup. Always 204: it must never cost her anything. */
export async function POST(request: Request) {
  const tooMany = await limited("offer");
  if (tooMany) return tooMany;
  try {
    await eventFromRequest(request, "web");
  } catch {
    /* bookkeeping only */
  }
  return new Response(null, { status: 204 });
}
