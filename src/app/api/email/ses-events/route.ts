import { applySesEvent, isSnsUrl, maySubscribe, verifySns, type SnsMessage } from "@/lib/email-ses-events";
import { isSupabaseConfigured } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

/**
 * SES delivery events, posted by Amazon SNS (see lib/email-ses-events).
 * SNS sends JSON as text/plain. Anything whose signature doesn't verify gets
 * a 403 and changes nothing. A subscription is confirmed (by fetching its
 * SubscribeURL, which must itself be an SNS https URL) only for a topic pinned
 * in SES_SNS_TOPIC_ARN.
 */
export async function POST(req: Request) {
  if (!isSupabaseConfigured()) return new Response("Not ready", { status: 503 });
  const body = await req.text();
  if (body.length > 256 * 1024) return new Response("Too large", { status: 413 });
  let m: SnsMessage;
  try {
    m = JSON.parse(body) as SnsMessage;
  } catch {
    return new Response("Bad request", { status: 400 });
  }
  const v = await verifySns(m);
  if (!v.ok) return new Response(`Forbidden: ${v.error}`, { status: 403 });

  if (m.Type === "SubscriptionConfirmation") {
    if (!maySubscribe(m)) return new Response("Forbidden: topic_not_pinned", { status: 403 });
    if (!m.SubscribeURL || !isSnsUrl(m.SubscribeURL)) return new Response("Bad subscribe URL", { status: 400 });
    const r = await fetch(m.SubscribeURL, { redirect: "error", signal: AbortSignal.timeout(5000) }).catch(() => null);
    return Response.json({ ok: !!r?.ok, confirmed: !!r?.ok });
  }
  if (m.Type === "UnsubscribeConfirmation") return Response.json({ ok: true });
  if (m.Type !== "Notification") return new Response("Unknown type", { status: 400 });

  let evt: unknown;
  try {
    evt = JSON.parse(m.Message);
  } catch {
    // A plain-text test message from the SNS console.
    return Response.json({ ok: true, applied: "not_json" });
  }
  try {
    const r = await applySesEvent(evt as Parameters<typeof applySesEvent>[0]);
    return Response.json({ ok: true, ...r });
  } catch (e) {
    // 500 makes SNS retry later.
    console.error("[email] SES event failed:", (e as Error).message);
    return new Response("Error", { status: 500 });
  }
}
