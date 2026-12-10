import "server-only";
import { getServerSupabase, isSupabaseConfigured } from "@/lib/supabase/server";
import { sendConversionEvent, sha256 } from "@/lib/meta";
import { getMetaConfig } from "@/lib/meta-config";

/**
 * Website events to the Conversions API, from the server.
 *
 * Purchase has its own sender (meta-purchase.ts, at the moment an order is
 * placed). Everything else goes through here: the copy of each browser pixel
 * event that /api/meta/event receives (same event id, so Meta keeps one), and
 * events only the server sees, like the theme shop's add-to-bag.
 *
 * Each carries what makes Meta match it to a person: the _fbp and _fbc
 * cookies, IP and user agent (raw, as Meta wants them), and the store's own
 * visitor id hashed as external_id, the same id the browser pixel sends.
 */

export const SERVER_EVENTS = new Set([
  "PageView",
  "ViewContent",
  "Search",
  "AddToCart",
  "AddToWishlist",
  "InitiateCheckout",
  "AddPaymentInfo",
  "Lead",
  "CompleteRegistration",
  "Contact",
]);

function cookie(header: string, name: string): string | null {
  const m = header.match(new RegExp(`(?:^|;\\s*)${name}=([^;]+)`));
  return m ? decodeURIComponent(m[1]) : null;
}

/** Only the custom_data fields Meta defines, with sane types and sizes. */
export function cleanCustomData(d: unknown): Record<string, unknown> {
  const src = (d && typeof d === "object" ? d : {}) as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  const str = (v: unknown, n = 200) => (typeof v === "string" ? v.slice(0, n) : typeof v === "number" ? String(v) : undefined);
  const numv = (v: unknown) => (Number.isFinite(Number(v)) ? Math.round(Number(v) * 100) / 100 : undefined);
  if (src.value != null && numv(src.value) != null) out.value = numv(src.value);
  if (src.currency) out.currency = str(src.currency, 3)?.toUpperCase();
  for (const k of ["content_name", "content_category", "content_type", "search_string", "order_id", "status"]) {
    const v = str(src[k]);
    if (v) out[k] = v;
  }
  if (Array.isArray(src.content_ids)) out.content_ids = src.content_ids.slice(0, 50).map((x) => String(x).slice(0, 100));
  if (Array.isArray(src.contents))
    out.contents = src.contents.slice(0, 50).map((c) => {
      const o = (c ?? {}) as Record<string, unknown>;
      return { id: String(o.id ?? "").slice(0, 100), quantity: Math.max(1, Math.round(Number(o.quantity) || 1)), item_price: numv(o.item_price) };
    });
  if (src.num_items != null && numv(src.num_items) != null) out.num_items = Math.round(Number(src.num_items));
  return out;
}

export async function sendServerEvent(opts: {
  name: string;
  eventId: string;
  headers: Headers;
  sourceUrl?: string;
  customData?: Record<string, unknown>;
  phone?: string | null;
  email?: string | null;
}): Promise<void> {
  if (!SERVER_EVENTS.has(opts.name)) return;
  try {
    const cfg = await getMetaConfig();
    if (!cfg.capiEnabled || !cfg.pixelId || !cfg.capiToken) return;

    const h = opts.headers;
    const cookies = h.get("cookie") ?? "";
    const ip = (h.get("x-forwarded-for") ?? "").split(",")[0].trim() || h.get("x-real-ip") || "";
    const ua = h.get("user-agent") ?? "";
    const vid = cookie(cookies, "bb_vid");
    const user_data: Record<string, string | string[]> = {};
    const fbp = cookie(cookies, "_fbp");
    const fbc = cookie(cookies, "_fbc");
    if (fbp) user_data.fbp = fbp;
    if (fbc) user_data.fbc = fbc;
    if (ip) user_data.client_ip_address = ip;
    if (ua) user_data.client_user_agent = ua;
    if (vid) user_data.external_id = [sha256(vid)];
    const ph = String(opts.phone ?? "").replace(/\D/g, "").replace(/^0(?=1\d{9}$)/, "20");
    if (ph) user_data.ph = [sha256(ph)];
    if (opts.email) user_data.em = [sha256(opts.email)];
    user_data.country = [sha256("eg")];

    let status = "sent";
    let response: unknown;
    try {
      response = await sendConversionEvent(cfg.pixelId, cfg.capiToken, {
        event_name: opts.name,
        event_id: opts.eventId,
        action_source: "website",
        event_source_url: opts.sourceUrl,
        user_data,
        custom_data: opts.customData ?? {},
      });
    } catch (e) {
      status = "error";
      response = { error: (e as Error).message };
    }
    // Every error is kept, so Channels -> Meta can say what went wrong. Page
    // views that went through are not: one row per page view adds nothing.
    if (isSupabaseConfigured() && (status === "error" || opts.name !== "PageView")) {
      await getServerSupabase()
        .from("meta_events")
        .insert({
          event_name: opts.name,
          event_id: opts.eventId,
          source: "capi",
          status,
          payload: { custom_data: opts.customData ?? {}, matched_on: Object.keys(user_data) },
          response,
        });
    }
  } catch {
    /* tracking must never break the shop */
  }
}
