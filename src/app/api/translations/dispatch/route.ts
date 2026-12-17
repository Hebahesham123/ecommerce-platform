import crypto from "crypto";
import { sweepCatalog } from "@/lib/catalog-i18n-server";

export const dynamic = "force-dynamic";

/**
 * The five-minute tick from instrumentation.ts that runs Translate & Adapt's
 * "auto-translate new and edited products and collections" (lib/catalog-i18n-server,
 * OFF until switched on in Online Store → Translate & Adapt). It replaces the
 * old product sweep (lib/translation-sweep), which wrote the 0088 column
 * directly: there is one translation system, with one daily cap.
 * Only the server itself knows the key; anything else gets a 404, as if the
 * route did not exist. It answers at once and lets the sweep carry on in the
 * background.
 */
export async function POST(req: Request) {
  const want = process.env.TRANSLATE_DISPATCH_KEY ?? "";
  const got = req.headers.get("x-dispatch-key") ?? "";
  const ok = want.length > 0 && want.length === got.length && crypto.timingSafeEqual(Buffer.from(want), Buffer.from(got));
  if (!ok) return new Response("Not found", { status: 404 });
  void sweepCatalog();
  return Response.json({ ok: true });
}
