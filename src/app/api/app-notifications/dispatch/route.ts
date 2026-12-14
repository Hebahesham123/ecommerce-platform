import crypto from "crypto";
import { dispatchDueNotifications } from "@/lib/app-notifications";

export const dynamic = "force-dynamic";

/**
 * The once-a-minute tick from instrumentation.ts: send the scheduled app
 * notifications whose time has come. Only the server itself knows the key;
 * anything else gets a 404, as if the route did not exist. It answers at once
 * and lets the sending carry on in the background.
 */
export async function POST(req: Request) {
  const want = process.env.NOTIFICATION_DISPATCH_KEY ?? "";
  const got = req.headers.get("x-dispatch-key") ?? "";
  const ok = want.length > 0 && want.length === got.length && crypto.timingSafeEqual(Buffer.from(want), Buffer.from(got));
  if (!ok) return new Response("Not found", { status: 404 });
  void dispatchDueNotifications().catch(() => {
    /* the next tick tries again; a claimed message that failed is marked failed */
  });
  return Response.json({ ok: true });
}
