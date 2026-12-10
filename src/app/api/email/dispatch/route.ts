import crypto from "crypto";
import { dispatchEmail } from "@/lib/email-campaigns";

export const dynamic = "force-dynamic";

/**
 * The once-a-minute tick from instrumentation.ts. Only the server itself
 * knows the key; anything else gets a 404, as if the route did not exist.
 * It answers at once and lets the sending carry on in the background.
 */
export async function POST(req: Request) {
  const want = process.env.EMAIL_DISPATCH_KEY ?? "";
  const got = req.headers.get("x-dispatch-key") ?? "";
  const ok = want.length > 0 && want.length === got.length && crypto.timingSafeEqual(Buffer.from(want), Buffer.from(got));
  if (!ok) return new Response("Not found", { status: 404 });
  void dispatchEmail();
  return Response.json({ ok: true });
}
