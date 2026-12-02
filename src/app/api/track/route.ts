import { handleBeacon } from "@/lib/shopper-beacon";
import { limited } from "@/lib/api/limit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * What a shopper did on the website or the theme storefront: products and
 * collections viewed, searches, the basket as she left it.
 *
 * Always answers 204: tracking must never slow a shopper down or show her an
 * error.
 */
export async function POST(request: Request) {
  const tooMany = await limited("track");
  if (tooMany) return tooMany;
  await handleBeacon(request, "web");
  return new Response(null, { status: 204 });
}
