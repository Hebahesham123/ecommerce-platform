import { SERVER_EVENTS, cleanCustomData, sendServerEvent } from "@/lib/meta-events";
import { publicSiteUrl } from "@/lib/meta-config";

export const dynamic = "force-dynamic";

/**
 * The server copy of a storefront pixel event (sent by window.bbMeta.track
 * with navigator.sendBeacon). It goes on to Meta's Conversions API with the
 * same event id, so Meta keeps one of the two.
 *
 * Open to the public by nature, so it only accepts Meta's standard event
 * names (never Purchase: that is sent from the order itself), only pages of
 * this site, small bodies, and a bounded rate per address.
 */

const WINDOW = 60_000;
const LIMIT = 120;
const hits = new Map<string, { at: number; n: number }>();

function limited(ip: string): boolean {
  const now = Date.now();
  const h = hits.get(ip);
  if (!h || now - h.at > WINDOW) {
    hits.set(ip, { at: now, n: 1 });
    if (hits.size > 5000) for (const [k, v] of hits) if (now - v.at > WINDOW) hits.delete(k);
    return false;
  }
  h.n++;
  return h.n > LIMIT;
}

export async function POST(req: Request) {
  const ip = (req.headers.get("x-forwarded-for") ?? "").split(",")[0].trim() || "unknown";
  if (limited(ip)) return new Response(null, { status: 429 });
  let body: { e?: unknown; id?: unknown; d?: unknown; u?: unknown };
  try {
    const raw = await req.text();
    if (raw.length > 8192) return new Response(null, { status: 413 });
    body = JSON.parse(raw);
  } catch {
    return new Response(null, { status: 400 });
  }
  const name = String(body.e ?? "");
  const eventId = String(body.id ?? "").slice(0, 64);
  if (!SERVER_EVENTS.has(name) || !/^[\w.-]{6,64}$/.test(eventId)) return new Response(null, { status: 400 });

  let sourceUrl: string | undefined;
  try {
    const u = new URL(String(body.u ?? ""));
    const own = new URL(publicSiteUrl() || req.url);
    if (u.host === own.host || u.host === new URL(req.url).host) sourceUrl = u.toString().slice(0, 1000);
  } catch {
    /* no page address: still a valid event */
  }
  if (!sourceUrl) return new Response(null, { status: 400 });

  // Answer at once; the send to Meta happens after.
  void sendServerEvent({ name, eventId, headers: req.headers, sourceUrl, customData: cleanCustomData(body.d) });
  return new Response(null, { status: 204 });
}
