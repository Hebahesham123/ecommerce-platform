import "server-only";
import { getServerSupabase, isSupabaseConfigured } from "@/lib/supabase/server";
import { DEFAULT_BRAND, applyMergeTags, renderEmailHtml, type EmailBrand, type EmailTemplate, type MergeContext, type UtmDefaults } from "@/lib/email";
import { filterAudience, type Segment } from "@/lib/segments";
import { loadEmailAudience } from "@/lib/email-audience";
import { bulkSender } from "@/lib/mailer";
import { cropHosts, htmlToText, newToken, sendBlocker, siteBase, trackEmailHtml, unsubscribeUrl } from "@/lib/email-links";

/**
 * Sending a campaign, the Shopify Email way:
 *
 *  1. Recipients are fixed when the send starts: the campaign's audience
 *     (a saved segment, or everyone), only valid email addresses, never an
 *     address that unsubscribed, bounced or complained, one email per address.
 *  2. Each recipient gets a row in email_sends with their own token and their
 *     own merge values (first name, orders, spend), so the send can stop and
 *     pick up again after a restart without anyone getting it twice.
 *  3. The mails go out through the store's own mailbox (Settings → the Email
 *     page's Sender card), at EMAIL_RATE_PER_MINUTE (30 by default, within
 *     what Outlook / Gmail allow a mailbox), with a one-click unsubscribe
 *     header the big inboxes require for bulk mail.
 *  4. A scheduled campaign starts by itself at its time (the dispatcher runs
 *     every minute from instrumentation.ts).
 *
 * Opens, clicks and unsubscribes are recorded by /api/email/{o,c,u}/<token>.
 */

type Row = Record<string, unknown>;

const EMAIL_RE = /^[^\s@<>()",;:]+@[^\s@<>()",;:]+\.[a-z]{2,}$/i;

export function isEmail(v: unknown): v is string {
  return typeof v === "string" && v.length <= 254 && EMAIL_RE.test(v.trim());
}

/**
 * The store's name, for subjects and pages: Settings → General → Store name,
 * else the Sender tab's From name. Empty when neither is set: this code runs
 * for many stores, so there is no built-in name to fall back on.
 */
export async function shopName(): Promise<string> {
  return (await shopInfo()).shop_name;
}

/** The store's default UTMs for every email (Email → Sender → Default UTMs). */
export async function readUtmDefaults(): Promise<UtmDefaults> {
  try {
    const { data } = await getServerSupabase().from("store_settings").select("data").eq("id", "default").maybeSingle();
    const u = ((data?.data ?? {}) as Record<string, unknown>).email_utm as UtmDefaults | undefined;
    return { source: String(u?.source ?? "").trim(), medium: String(u?.medium ?? "").trim() };
  } catch {
    return {};
  }
}

/** Marketing → Email → Brand settings (store_settings.data.email_brand), defaults filled in. */
export async function readEmailBrand(): Promise<EmailBrand> {
  try {
    const { data } = await getServerSupabase().from("store_settings").select("data").eq("id", "default").maybeSingle();
    const b = ((data?.data ?? {}) as Record<string, unknown>).email_brand as Partial<EmailBrand> | undefined;
    return { ...DEFAULT_BRAND, ...(b ?? {}), socials: { ...(b?.socials ?? {}) } };
  } catch {
    return { ...DEFAULT_BRAND, socials: {} };
  }
}

/**
 * The shop's details an email footer can show ({{shop_name}}, {{shop_address}},
 * {{shop_phone}}, {{shop_email}}): the email brand settings first, then Settings → General.
 * The name falls back to the Sender tab's From name; the timezone is empty
 * when General → Timezone was never set (the email then uses DEFAULT_TIMEZONE,
 * and the editor says so). Nothing falls back to one particular store.
 */
export async function shopInfo(): Promise<Record<string, string>> {
  try {
    const { data } = await getServerSupabase().from("store_settings").select("data").eq("id", "default").maybeSingle();
    const all = (data?.data ?? {}) as Record<string, unknown>;
    const g = (all.general ?? {}) as Record<string, unknown>;
    const brand = (all.email_brand ?? {}) as Partial<EmailBrand>;
    const v = (k: string) => String(g[k] ?? all[k] ?? "").trim();
    const own = (x: unknown) => String(x ?? "").trim();
    const smtp = (all.smtp ?? {}) as Record<string, unknown>;
    return {
      shop_name: own(brand.storeName) || v("store_name") || own(smtp.fromName),
      shop_address: own(brand.address) || [v("address1"), v("city"), v("governorate"), v("zip"), v("country")].filter(Boolean).join(", "),
      shop_phone: own(brand.phone) || v("store_phone"),
      shop_email: own(brand.email) || v("store_email"),
      // Settings → General → Timezone; countdown end times are in it.
      shop_timezone: v("timezone"),
      // Customers have no country of their own: the store's (General → Country).
      country: v("country"),
    };
  } catch {
    return { shop_name: "", shop_address: "", shop_phone: "", shop_email: "", shop_timezone: "", country: "" };
  }
}

const money = (n: number) => `${Math.round(n).toLocaleString("en-US")} EGP`;

/** The "To" choice that means every subscriber. */
export const ALL_SUBSCRIBERS = "all";

export type Recipient = { email: string; phone: string; name: string; orders: number; spent: number; city: string; governorate: string };

/** Who a campaign would reach right now — the same rule the send uses. */
export async function recipientsFor(segmentId: string | null): Promise<
  { ok: true; data: Recipient[]; audience: number; suppressed: number }
  | { ok: false; error: string }
> {
  const aud = await loadEmailAudience();
  if (!aud.ok) return aud;
  let people = aud.data;
  // "all" = every subscriber, chosen on purpose (no segment chosen yet is null).
  if (segmentId && segmentId !== ALL_SUBSCRIBERS) {
    const { data } = await getServerSupabase().from("email_segments").select("match,rules").eq("id", segmentId).maybeSingle();
    if (!data) return { ok: false, error: "segment_not_found" };
    people = filterAudience(people, { match: (data.match as Segment["match"]) ?? "all", rules: (data.rules as Segment["rules"]) ?? [] });
  }
  const { data: sup } = await getServerSupabase().from("email_suppressions").select("email").limit(100000);
  const blocked = new Set(((sup ?? []) as Row[]).map((r) => String(r.email).toLowerCase()));
  const seen = new Set<string>();
  let suppressed = 0;
  const out: Recipient[] = [];
  for (const p of people) {
    if (!isEmail(p.email)) continue;
    const email = p.email.trim().toLowerCase();
    if (seen.has(email)) continue;
    seen.add(email);
    if (blocked.has(email)) {
      suppressed++;
      continue;
    }
    out.push({ email, phone: p.phone, name: p.name === "—" ? "" : p.name, orders: p.ordersCount, spent: p.totalSpent, city: p.city ?? "", governorate: p.governorate ?? "" });
  }
  return { ok: true, data: out, audience: people.length, suppressed };
}

/** Freeze the recipients and start sending. Idempotent for a campaign already sending. */
export async function startCampaign(id: string): Promise<{ ok: true; recipients: number } | { ok: false; error: string }> {
  const sb = getServerSupabase();
  const { data: c } = await sb.from("email_campaigns").select("*").eq("id", id).maybeSingle();
  if (!c) return { ok: false, error: "campaign_not_found" };
  if (c.status === "sending") return { ok: true, recipients: Number(c.recipients) || 0 };
  if (!["draft", "scheduled", "failed"].includes(String(c.status))) return { ok: false, error: `campaign_${c.status}` };
  if (!c.content) return { ok: false, error: "no_content" };

  // Claim it, so two runners can never both build the list.
  const { data: claimed } = await sb
    .from("email_campaigns")
    .update({ status: "sending", started_at: new Date().toISOString(), last_error: null, updated_at: new Date().toISOString() })
    .eq("id", id)
    .eq("status", c.status)
    .select("id");
  if (!claimed?.length) return { ok: true, recipients: Number(c.recipients) || 0 };

  const r = await recipientsFor((c.segment_id as string) || null);
  if (!r.ok) {
    await sb.from("email_campaigns").update({ status: "failed", last_error: r.error }).eq("id", id);
    return r;
  }
  const rows = r.data.map((p) => ({
    campaign_id: id,
    email: p.email,
    phone: p.phone || null,
    name: p.name || null,
    token: newToken(),
    merge: {
      first_name: p.name.split(/\s+/)[0] || "",
      last_name: p.name.split(/\s+/).slice(1).join(" "),
      name: p.name,
      email: p.email,
      city: p.city,
      governorate: p.governorate,
      order_count: String(p.orders),
      total_spent: money(p.spent),
    },
  }));
  for (let i = 0; i < rows.length; i += 500) {
    const { error } = await sb.from("email_sends").upsert(rows.slice(i, i + 500), { onConflict: "campaign_id,email", ignoreDuplicates: true });
    if (error) {
      await sb.from("email_campaigns").update({ status: "failed", last_error: error.message }).eq("id", id);
      return { ok: false, error: error.message };
    }
  }
  await sb.from("email_campaigns").update({ recipients: rows.length }).eq("id", id);
  void dispatchEmail();
  return { ok: true, recipients: rows.length };
}

/** The final HTML for one recipient. */
export function renderForRecipient(
  template: EmailTemplate,
  campaign: { id?: string | null; name: string; subject: string; preheader: string; discount_code: string },
  send: { token: string; merge: Record<string, string> },
  shop: string | Record<string, string>,
  utmDefaults?: UtmDefaults,
): { subject: string; html: string; text: string } {
  const info = typeof shop === "string" ? { shop_name: shop } : shop;
  const ctx: MergeContext = {
    first_name: "",
    last_name: "",
    name: "",
    email: "",
    city: "",
    governorate: "",
    order_count: "0",
    total_spent: money(0),
    ...send.merge,
    ...info,
    site_url: siteBase(),
    __crop_hosts: cropHosts().join(","),
    discount_code: campaign.discount_code || "",
    unsubscribe_url: unsubscribeUrl(send.token),
  };
  // Names are optional on a customer. Like Shopify's `| default: "there"`, a
  // missing first name reads "there" so "Welcome, {{first_name}}" stays a sentence.
  if (!ctx.first_name) ctx.first_name = "there";
  if (!ctx.name) ctx.name = ctx.first_name;
  const t: EmailTemplate = {
    ...template,
    subject: campaign.subject || template.subject,
    preheader: campaign.preheader || template.preheader,
  };
  const raw = renderEmailHtml(t, ctx);
  const html = trackEmailHtml(raw, send.token, campaign.name || campaign.subject, template.theme?.utm, campaign.id, utmDefaults);
  const subject = applyMergeTags(t.subject, ctx).replace(/\s+,/g, ",").trim();
  return { subject, html, text: htmlToText(html) };
}

const g = globalThis as unknown as { __bbEmailRunning?: boolean; __bbEmailAgain?: boolean };

/**
 * Start any scheduled campaign that is due and work through every queued
 * recipient. One runner at a time; a call while it runs makes it look again
 * when it finishes.
 */
export async function dispatchEmail(): Promise<void> {
  if (!isSupabaseConfigured()) return;
  if (g.__bbEmailRunning) {
    g.__bbEmailAgain = true;
    return;
  }
  g.__bbEmailRunning = true;
  try {
    do {
      g.__bbEmailAgain = false;
      await runOnce();
    } while (g.__bbEmailAgain);
  } catch (e) {
    console.error("[email] dispatch failed:", (e as Error).message);
  } finally {
    g.__bbEmailRunning = false;
  }
}

async function runOnce(): Promise<void> {
  const sb = getServerSupabase();
  const now = new Date().toISOString();
  const { data: due } = await sb.from("email_campaigns").select("id").eq("status", "scheduled").lte("scheduled_at", now).limit(20);
  for (const d of (due ?? []) as Row[]) await startCampaign(String(d.id));

  const { data: active } = await sb.from("email_campaigns").select("*").eq("status", "sending").order("started_at").limit(10);
  if (!active?.length) return;

  // No address for the links or no key to sign them: wait, rather than send emails whose links don't work.
  const blocked = sendBlocker();
  if (blocked) {
    for (const c of active as Row[]) await sb.from("email_campaigns").update({ last_error: blocked }).eq("id", String(c.id));
    return;
  }
  const mailer = await bulkSender();
  if (!mailer) {
    for (const c of active as Row[])
      await sb.from("email_campaigns").update({ last_error: "smtp_not_configured" }).eq("id", String(c.id));
    return;
  }
  const perMinute = Math.min(600, Math.max(1, Number(process.env.EMAIL_RATE_PER_MINUTE) || 30));
  const gap = Math.ceil(60_000 / perMinute);
  const [shop, utmDefaults] = await Promise.all([shopInfo(), readUtmDefaults()]);

  try {
    for (const c of active as Row[]) {
      const id = String(c.id);
      const template = c.content as EmailTemplate;
      for (;;) {
        // Cancelled while sending? Stop between batches.
        const { data: still } = await sb.from("email_campaigns").select("status").eq("id", id).maybeSingle();
        if (still?.status !== "sending") break;
        const { data: batch } = await sb.from("email_sends").select("id,email,token,merge").eq("campaign_id", id).eq("status", "queued").limit(25);
        if (!batch?.length) {
          await finishCampaign(id);
          break;
        }
        for (const s of batch as Row[]) {
          const started = Date.now();
          const msg = renderForRecipient(
            template,
            { id, name: String(c.name ?? ""), subject: String(c.subject ?? ""), preheader: String(c.preheader ?? ""), discount_code: String(c.discount_code ?? "") },
            { token: String(s.token), merge: (s.merge as Record<string, string>) ?? {} },
            shop,
            utmDefaults,
          );
          const unsub = unsubscribeUrl(String(s.token));
          const res = await mailer.send({
            fromName: template.theme?.fromName,
            to: String(s.email),
            subject: msg.subject,
            html: msg.html,
            text: msg.text,
            headers: {
              "List-Unsubscribe": `<${unsub}>`,
              "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
              "X-Campaign-Id": id,
            },
          });
          if (res.ok) {
            await sb.from("email_sends").update({ status: "sent", sent_at: new Date().toISOString(), error: null }).eq("id", String(s.id));
          } else {
            const err = String(res.error ?? "send_failed").slice(0, 500);
            await sb.from("email_sends").update({ status: "failed", error: err }).eq("id", String(s.id));
            // A mailbox that does not exist bounces every time: stop sending to it.
            if (/\b55[0-4]\b|mailbox (unavailable|not found)|user unknown|does not exist/i.test(err))
              await sb.from("email_suppressions").upsert({ email: String(s.email), reason: "bounced", campaign_id: id }, { onConflict: "email", ignoreDuplicates: true });
            await sb.from("email_campaigns").update({ last_error: err }).eq("id", id);
            // The mailbox itself refused us (wrong password, blocked): no point trying the rest now.
            if (/\b(535|534|530)\b|auth|login|credentials/i.test(err)) {
              await sb.from("email_campaigns").update({ status: "failed", last_error: err }).eq("id", id);
              break;
            }
          }
          const wait = gap - (Date.now() - started);
          if (wait > 0) await new Promise((r) => setTimeout(r, wait));
        }
      }
    }
  } finally {
    mailer.close();
  }
}

async function finishCampaign(id: string): Promise<void> {
  const sb = getServerSupabase();
  const count = async (status: string) => {
    const { count: n } = await sb.from("email_sends").select("id", { count: "exact", head: true }).eq("campaign_id", id).eq("status", status);
    return n ?? 0;
  };
  const [delivered, failed] = await Promise.all([count("sent"), count("failed")]);
  await sb
    .from("email_campaigns")
    .update({
      status: delivered === 0 && failed > 0 ? "failed" : "sent",
      sent_at: new Date().toISOString(),
      delivered,
      failed,
      updated_at: new Date().toISOString(),
    })
    .eq("id", id)
    .eq("status", "sending");
}

export type CampaignStats = {
  recipients: number;
  delivered: number;
  failed: number;
  queued: number;
  opened: number;
  clicked: number;
  unsubscribed: number;
  /** Orders by recipients who clicked, placed within ATTRIBUTION_DAYS of their click. */
  orders: number;
  sales: number;
};

export const ATTRIBUTION_DAYS = 7;

export async function campaignStats(ids: string[]): Promise<Record<string, CampaignStats>> {
  const out: Record<string, CampaignStats> = {};
  if (!ids.length) return out;
  const sb = getServerSupabase();
  const { data } = await sb
    .from("email_sends")
    .select("campaign_id,status,phone,opened_at,clicked_at,unsubscribed_at")
    .in("campaign_id", ids)
    .limit(200000);
  const clicks: { campaign: string; phone: string; at: number }[] = [];
  for (const id of ids) out[id] = { recipients: 0, delivered: 0, failed: 0, queued: 0, opened: 0, clicked: 0, unsubscribed: 0, orders: 0, sales: 0 };
  for (const r of (data ?? []) as Row[]) {
    const s = out[String(r.campaign_id)];
    if (!s) continue;
    s.recipients++;
    if (r.status === "sent") s.delivered++;
    else if (r.status === "failed") s.failed++;
    else if (r.status === "queued") s.queued++;
    if (r.opened_at || r.clicked_at) s.opened++;
    if (r.clicked_at) {
      s.clicked++;
      if (r.phone) clicks.push({ campaign: String(r.campaign_id), phone: String(r.phone), at: new Date(String(r.clicked_at)).getTime() });
    }
    if (r.unsubscribed_at) s.unsubscribed++;
  }
  if (clicks.length) {
    const phones = [...new Set(clicks.map((c) => c.phone))];
    const since = new Date(Math.min(...clicks.map((c) => c.at))).toISOString();
    const { data: orders } = await sb
      .from("store_orders")
      .select("order_number,phone,total,created_at,payment_status")
      .in("phone", phones.slice(0, 1000))
      .gte("created_at", since)
      .limit(20000);
    const windowMs = ATTRIBUTION_DAYS * 86400_000;
    const counted = new Set<string>();
    for (const o of (orders ?? []) as Row[]) {
      if (o.payment_status === "refunded") continue;
      const at = new Date(String(o.created_at)).getTime();
      // Last click wins: the latest click before the order, within the window.
      let best: { campaign: string; at: number } | null = null;
      for (const c of clicks)
        if (c.phone === o.phone && c.at <= at && at - c.at <= windowMs && (!best || c.at > best.at)) best = c;
      if (!best || counted.has(String(o.order_number))) continue;
      counted.add(String(o.order_number));
      out[best.campaign].orders++;
      out[best.campaign].sales += Number(o.total) || 0;
    }
  }
  return out;
}
