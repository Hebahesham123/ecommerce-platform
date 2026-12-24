"use server";

import { requireAdmin, requireWrite } from "@/lib/admin-guard";
import { getBreakdowns, type Slice } from "@/lib/analytics-reports";
import { getServerSupabase, isSupabaseConfigured } from "@/lib/supabase/server";
import { listTemplates, normalisePhone, sendTemplate, type TemplateComponent } from "@/lib/whatsapp/client";
import { writeAudit } from "@/lib/audit";

/**
 * The Marketing page, from the store's own records:
 *
 *  - campaigns are the utm_campaign of the links people arrived on (the link
 *    builder on the page makes them), with the visits, carts, orders and sales
 *    each one brought;
 *  - channels are where visits came from (WhatsApp, email, SMS, social);
 *  - abandoned carts come from customers/tracking-actions;
 *  - the broadcast sends an approved WhatsApp template through the WhatsApp
 *    Cloud API, which needs WHATSAPP_ACCESS_TOKEN, WHATSAPP_PHONE_NUMBER_ID
 *    and WHATSAPP_BUSINESS_ACCOUNT_ID on the server (empty until connected).
 */

type Result<T> = { ok: true; data: T } | { ok: false; error: string };

export type CampaignRow = {
  name: string;
  sessions: number;
  carts: number;
  orders: number;
  sales: number;
  /** orders ÷ visits, 0..1 */
  conversion: number;
};

export type ChannelRow = { key: string; sessions: number; orders: number; sales: number };

export type MarketingOverview = {
  from: string;
  to: string;
  campaigns: CampaignRow[];
  channels: ChannelRow[];
  /** All sales in the period, so campaign sales can be read as a share. */
  totalSales: number;
  totalOrders: number;
};

const merge = (a: Slice[], b: Slice[]) => {
  const m = new Map<string, { sessions: number; carts: number; orders: number; sales: number }>();
  for (const s of a) m.set(s.key, { sessions: s.sessions ?? 0, carts: s.carts ?? 0, orders: 0, sales: 0 });
  for (const s of b) {
    const r = m.get(s.key) ?? { sessions: 0, carts: 0, orders: 0, sales: 0 };
    r.orders = s.orders;
    r.sales = s.sales;
    m.set(s.key, r);
  }
  return m;
};

export async function marketingOverview(days: number): Promise<Result<MarketingOverview>> {
  await requireAdmin("marketing");
  const d = Math.min(365, Math.max(1, Math.round(days) || 30));
  const to = new Date();
  const from = new Date(to.getTime() - d * 86400_000);
  const r = await getBreakdowns(from.toISOString(), to.toISOString(), "all");
  if (!r.ok) return r;
  const { sessionsBy, salesBy } = r.data;

  const campaigns = [...merge(sessionsBy.campaign, salesBy.campaign)]
    .filter(([k]) => k.trim() !== "")
    .map(([name, v]) => ({ name, ...v, conversion: v.sessions > 0 ? v.orders / v.sessions : 0 }))
    .sort((x, y) => y.sales - x.sales || y.sessions - x.sessions);

  const channels = [...merge(sessionsBy.source, salesBy.source)]
    .map(([key, v]) => ({ key: key || "direct", sessions: v.sessions, orders: v.orders, sales: v.sales }))
    .sort((x, y) => y.sales - x.sales || y.sessions - x.sessions);

  const totalSales = salesBy.source.reduce((s, x) => s + x.sales, 0);
  const totalOrders = salesBy.source.reduce((s, x) => s + x.orders, 0);
  return { ok: true, data: { from: from.toISOString(), to: to.toISOString(), campaigns, channels, totalSales, totalOrders } };
}

/* ------------------------------------------------------------------ */
/* WhatsApp broadcast                                                  */
/* ------------------------------------------------------------------ */

export type BroadcastTemplate = {
  name: string;
  language: string;
  category: string;
  body: string;
  /** The template's {{1}} is filled with the customer's first name. */
  usesName: boolean;
};

export type WhatsAppSetup =
  | { configured: false; missing: string[] }
  | { configured: true; ok: false; error: string; audience: number }
  | { configured: true; ok: true; templates: BroadcastTemplate[]; skipped: number; audience: number };

const WA_VARS = ["WHATSAPP_ACCESS_TOKEN", "WHATSAPP_PHONE_NUMBER_ID", "WHATSAPP_BUSINESS_ACCOUNT_ID"] as const;

type Comp = { type?: string; format?: string; text?: string; buttons?: { type?: string; url?: string }[] };

/** A template the broadcast can send as is: text only, at most {{1}} in the body, no link variables. */
function sendable(components: unknown[]): { body: string; usesName: boolean } | null {
  const list = (Array.isArray(components) ? components : []) as Comp[];
  let body = "";
  for (const c of list) {
    const type = String(c.type ?? "").toUpperCase();
    if (type === "HEADER") {
      if (String(c.format ?? "TEXT").toUpperCase() !== "TEXT") return null;
      if (/\{\{\d+\}\}/.test(c.text ?? "")) return null;
    } else if (type === "BODY") {
      body = c.text ?? "";
    } else if (type === "BUTTONS") {
      for (const b of c.buttons ?? []) if (/\{\{\d+\}\}/.test(b.url ?? "")) return null;
    }
  }
  const vars = new Set((body.match(/\{\{(\d+)\}\}/g) ?? []).map((v) => v.replace(/\D/g, "")));
  if (vars.size > 1 || (vars.size === 1 && !vars.has("1"))) return null;
  return { body, usesName: vars.has("1") };
}

/** Everyone the store can message: its customers and everyone who ordered, one row per number. */
async function audience(): Promise<{ phone: string; name: string }[]> {
  if (!isSupabaseConfigured()) return [];
  const sb = getServerSupabase();
  const [cust, orders] = await Promise.all([
    sb.from("store_customers").select("phone,name").not("phone", "is", null).limit(20000),
    sb.from("store_orders").select("phone,customer_name").not("phone", "is", null).limit(20000),
  ]);
  const out = new Map<string, string>();
  for (const r of (cust.data ?? []) as { phone?: string; name?: string }[]) {
    const p = normalisePhone(r.phone);
    if (p.length >= 10) out.set(p, String(r.name ?? "").trim());
  }
  for (const r of (orders.data ?? []) as { phone?: string; customer_name?: string }[]) {
    const p = normalisePhone(r.phone);
    if (p.length >= 10 && !out.get(p)) out.set(p, String(r.customer_name ?? "").trim());
  }
  return [...out].map(([phone, name]) => ({ phone, name }));
}

export async function whatsappSetup(): Promise<WhatsAppSetup> {
  await requireAdmin("marketing");
  const missing = WA_VARS.filter((k) => !(process.env[k] ?? "").trim());
  if (missing.length) return { configured: false, missing };
  const people = (await audience()).length;
  try {
    const all = await listTemplates();
    const templates: BroadcastTemplate[] = [];
    let skipped = 0;
    for (const t of all) {
      if (t.status !== "APPROVED") continue;
      const s = sendable(t.components);
      if (!s) {
        skipped++;
        continue;
      }
      templates.push({ name: t.name, language: t.language, category: t.category, body: s.body, usesName: s.usesName });
    }
    return { configured: true, ok: true, templates, skipped, audience: people };
  } catch (e) {
    return { configured: true, ok: false, error: (e as Error).message.slice(0, 300), audience: people };
  }
}

export type BroadcastResult = { sent: number; failed: number; firstError: string | null };

export async function broadcastWhatsApp(templateName: string, language: string): Promise<Result<BroadcastResult>> {
  await requireWrite("marketing");
  const setup = await whatsappSetup();
  if (!setup.configured) return { ok: false, error: "whatsapp_not_connected" };
  if (!setup.ok) return { ok: false, error: setup.error };
  const t = setup.templates.find((x) => x.name === templateName && x.language === language);
  if (!t) return { ok: false, error: "template_not_found" };

  const people = (await audience()).slice(0, 5000);
  let sent = 0;
  let failed = 0;
  let firstError: string | null = null;
  const queue = [...people];
  const worker = async () => {
    for (let p = queue.shift(); p; p = queue.shift()) {
      const first = p.name.split(/\s+/)[0] || (language.startsWith("ar") ? "عميلتنا" : "there");
      const components: TemplateComponent[] = t.usesName ? [{ type: "body", parameters: [{ type: "text", text: first }] }] : [];
      try {
        await sendTemplate(p.phone, t.name, t.language, components);
        sent++;
      } catch (e) {
        failed++;
        firstError ??= (e as Error).message.slice(0, 300);
      }
    }
  };
  await Promise.all(Array.from({ length: 4 }, worker));

  await writeAudit({
    action: "marketing.whatsapp_broadcast",
    subject: t.name,
    summary: `WhatsApp broadcast "${t.name}" (${t.language}): ${sent} sent, ${failed} failed`,
    meta: { template: t.name, language: t.language, sent, failed },
  }).catch(() => {});
  return { ok: true, data: { sent, failed, firstError } };
}
