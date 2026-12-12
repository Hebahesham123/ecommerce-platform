import crypto from "crypto";
import { sweepTranslations } from "@/lib/translation-sweep-server";

export const dynamic = "force-dynamic";

/**
 * The five-minute tick from instrumentation.ts that runs the automatic
 * translation sweep (lib/translation-sweep, OFF until switched on in
 * Products → Translations). Only the server itself knows the key; anything
 * else gets a 404, as if the route did not exist. It answers at once and lets
 * the sweep carry on in the background.
 */
export async function POST(req: Request) {
  const want = process.env.TRANSLATE_DISPATCH_KEY ?? "";
  const got = req.headers.get("x-dispatch-key") ?? "";
  const ok = want.length > 0 && want.length === got.length && crypto.timingSafeEqual(Buffer.from(want), Buffer.from(got));
  if (!ok) return new Response("Not found", { status: 404 });
  void sweepTranslations();
  return Response.json({ ok: true });
}
