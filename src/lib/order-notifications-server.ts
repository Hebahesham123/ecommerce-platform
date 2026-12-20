import "server-only";
import { getServerSupabase, isSupabaseConfigured } from "@/lib/supabase/server";
import { getSettingsSection } from "@/lib/settings-server";
import { getStoreLanguages } from "@/lib/theme-i18n-server";
import { defaultLanguage } from "@/lib/theme-i18n";
import { typeTranslations } from "@/lib/catalog-i18n-server";
import { phoneVariants } from "@/lib/phone";
import { sendMail } from "@/lib/mailer";
import { publicSiteUrl } from "@/lib/meta-config";
import { orderNumberLabel } from "@/lib/order-number";
import {
  AUTO_SEND_TOGGLE,
  EVENT_TOGGLE,
  ORDER_EVENTS,
  cleanTemplate,
  dateIn,
  fillTemplate,
  invoiceBlockHtml,
  moneyIn,
  notificationEmailHtml,
  pickTemplate,
  testSubject,
  type OrderEvent,
  type Placeholder,
  type Template,
} from "@/lib/order-notifications";

/**
 * Customer messages about an order, sent in the order's language (0101's
 * store_orders.language; an order from before it has none and gets the
 * store's default language).
 *
 * The channel is email (lib/mailer, the shop's mailbox), to the customer
 * profile's address by the order's phone. Nothing is sent automatically
 * unless Settings → Notifications has "send automatically" on AND the event's
 * own switch on; a failure never fails what triggered it.
 */

type Row = Record<string, unknown>;
const s = (v: unknown): string => (v == null ? "" : String(v));
const n = (v: unknown): number => (v == null ? 0 : Number(v) || 0);

/** Where the store's own templates live: the default language in store_settings, the rest in the hub (0096). */
export const TEMPLATES_KEY = "notification_templates";
export const NOTIFICATION_TYPE = "notification";

/** The store's own template per event in the default language (Settings → Notifications). */
export async function defaultLanguageTemplates(): Promise<Partial<Record<OrderEvent, Template>>> {
  const raw = await getSettingsSection(TEMPLATES_KEY).catch(() => ({}));
  const out: Partial<Record<OrderEvent, Template>> = {};
  for (const e of ORDER_EVENTS) {
    const t = cleanTemplate((raw as Record<string, unknown>)[e]);
    if (t) out[e] = t;
  }
  return out;
}

/** The hub's translations of the templates into one language (none before 0096). */
export async function translatedTemplates(language: string): Promise<Partial<Record<OrderEvent, Template>>> {
  const out: Partial<Record<OrderEvent, Template>> = {};
  try {
    const map = await typeTranslations(NOTIFICATION_TYPE, language);
    for (const e of ORDER_EVENTS) {
      const f = map.get(e);
      const t = cleanTemplate({ subject: f?.get("subject")?.value, message: f?.get("message")?.value });
      if (t) out[e] = t;
    }
  } catch {
    /* no hub tables yet: built-in text */
  }
  return out;
}

/** The template for an event in a language, with the language its text is in. */
export async function templateFor(event: OrderEvent, language: string | null | undefined) {
  const languages = await getStoreLanguages().catch(() => []);
  const def = defaultLanguage(languages);
  const lang = String(language || def).toLowerCase();
  const [own, mine] = await Promise.all([defaultLanguageTemplates(), lang === def ? Promise.resolve({}) : translatedTemplates(lang)]);
  return pickTemplate(event, lang, def, (l) => (l === def ? (own[event] ?? null) : l === lang ? ((mine as Partial<Record<OrderEvent, Template>>)[event] ?? null) : null));
}

type StoreInfo = { name: string; phone: string; email: string; currency: string; timeZone: string; general: Row };

async function storeInfo(): Promise<StoreInfo> {
  const g = (await getSettingsSection("general").catch(() => ({}))) as Row;
  return {
    name: s(g.store_name) || s(g.legal_name) || "Store",
    phone: s(g.store_phone),
    email: s(g.store_email),
    currency: s(g.currency) || "EGP",
    timeZone: s(g.timezone) || "Africa/Cairo",
    general: g,
  };
}

/** Extra values a trigger knows (a refund's amount, a return's reference). */
export type NotificationExtra = Partial<Record<"tracking_number" | "refund_amount" | "return_reference" | "cancel_reason", string | number>>;

export type BuiltMessage = { to: string; subject: string; html: string; text: string; language: string };

/** The values an order fills the placeholders with, in `language`. */
function valuesFor(order: Row, language: string, store: StoreInfo, extra: NotificationExtra): Partial<Record<Placeholder, string>> {
  const total = n(order.total);
  const paid = n(order.amount_paid);
  const site = publicSiteUrl();
  const money = (v: unknown) => (v === undefined || v === null || v === "" ? "" : moneyIn(language, n(v), store.currency));
  return {
    customer_name: s(order.customer_name).trim(),
    order_number: orderNumberLabel(order.order_number, store.general),
    order_date: dateIn(language, s(order.created_at), store.timeZone),
    order_total: moneyIn(language, total, store.currency),
    amount_due: Math.max(0, total - paid) > 0 ? moneyIn(language, Math.max(0, total - paid), store.currency) : "",
    order_url: site ? `${site}/store/order/${encodeURIComponent(s(order.order_number))}` : "",
    tracking_number: s(extra.tracking_number),
    refund_amount: money(extra.refund_amount),
    return_reference: s(extra.return_reference),
    cancel_reason: s(extra.cancel_reason ?? order.cancel_reason),
    store_name: store.name,
    store_phone: store.phone,
    store_email: store.email,
  };
}

/** A message from a template and values (the subject on one line, the email around the text). */
export function renderMessage(template: Template, language: string, values: Partial<Record<Placeholder, string>>, storeName: string, extraHtml = "") {
  const subject = fillTemplate(template.subject, values).replace(/\s+/g, " ").trim();
  const text = fillTemplate(template.message, values);
  return { subject, text, html: notificationEmailHtml({ language, storeName, message: text, extra: extraHtml }) };
}

/** The customer's email, by the order's phone (customer profile). */
async function customerEmail(phone: string): Promise<string> {
  try {
    const { data } = await getServerSupabase().from("store_customers").select("email").in("phone", phoneVariants(phone)).limit(1).maybeSingle();
    const to = s(data?.email).trim();
    return to.includes("@") ? to : "";
  } catch {
    return "";
  }
}

/** One order's message for an event, in the order's language (or the default). */
export async function buildOrderMessage(
  event: OrderEvent,
  orderNumber: string,
  extra: NotificationExtra = {},
  extraHtml?: (order: Row, language: string, store: StoreInfo) => string,
): Promise<{ ok: true; message: BuiltMessage; orderId: string } | { ok: false; error: string }> {
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
  const { data: order, error } = await getServerSupabase()
    .from("store_orders")
    .select(extraHtml ? "*, store_order_items(*)" : "*")
    .eq("order_number", orderNumber)
    .maybeSingle();
  if (error) return { ok: false, error: error.message };
  if (!order) return { ok: false, error: "order_not_found" };
  const o = order as unknown as Row;
  const to = await customerEmail(s(o.phone));
  if (!to) return { ok: false, error: "no_customer_email" };
  const store = await storeInfo();
  // The order's own language; none (an order from before 0101) → the default.
  const { template, language } = await templateFor(event, s(o.language) || null);
  const values = valuesFor(o, language, store, extra);
  const m = renderMessage(template, language, values, store.name, extraHtml ? extraHtml(o, language, store) : "");
  return { ok: true, orderId: s(o.id), message: { to, ...m, language } };
}

/** Is this event switched on (the master switch and its own)? */
export async function shouldSend(event: OrderEvent): Promise<boolean> {
  const toggle = EVENT_TOGGLE[event];
  if (!toggle) return true;
  const cfg = (await getSettingsSection("notifications").catch(() => ({}))) as Row;
  return cfg[AUTO_SEND_TOGGLE] === true && cfg[toggle] === true;
}

/**
 * Send one event's message for an order, if switched on. Never throws: a
 * message that could not go out is logged on the order's timeline instead.
 */
export async function notifyOrder(event: OrderEvent, orderNumber: string, extra: NotificationExtra = {}): Promise<{ sent: boolean; reason?: string }> {
  try {
    if (!(await shouldSend(event))) return { sent: false, reason: "off" };
    const built = await buildOrderMessage(event, orderNumber, extra);
    if (!built.ok) return { sent: false, reason: built.error };
    const { message } = built;
    const res = await sendMail({ to: message.to, subject: message.subject, html: message.html, text: message.text });
    await getServerSupabase()
      .from("order_events")
      .insert({
        order_id: built.orderId,
        actor: "system",
        type: res.ok ? "notification_sent" : "notification_failed",
        message: res.ok ? `Email "${event}" sent to ${message.to} (${message.language})` : `Email "${event}" not sent: ${res.error ?? "send failed"}`,
        meta: { event, language: message.language, to: message.to },
      })
      .then(
        () => undefined,
        () => undefined,
      );
    return res.ok ? { sent: true } : { sent: false, reason: res.error ?? "send_failed" };
  } catch (e) {
    console.error(`[notifications] ${event} for ${orderNumber}:`, (e as Error).message);
    return { sent: false, reason: (e as Error).message };
  }
}

/** Fire and forget, for triggers that must not wait on the mailbox. */
export function notifyOrderLater(event: OrderEvent, orderNumber: string, extra: NotificationExtra = {}): void {
  void notifyOrder(event, orderNumber, extra).catch(() => undefined);
}

/** A sample order, for the preview in Settings → Notifications. */
const SAMPLE: Row = {
  order_number: "1042",
  customer_name: "",
  created_at: "2026-12-17T10:00:00Z",
  total: 1250,
  amount_paid: 0,
  cancel_reason: "",
};

/** The sample order's values in a language (the preview and the test email share them). */
function sampleValues(language: string, store: StoreInfo): Partial<Record<Placeholder, string>> {
  return valuesFor({ ...SAMPLE, customer_name: language.startsWith("ar") ? "نور" : "Nour" }, language, store, {
    tracking_number: "EG123456789",
    refund_amount: 350,
    return_reference: "R-1042-1",
    cancel_reason: language.startsWith("ar") ? "طلب العميل" : "Customer request",
  });
}

/** Preview an event's message in a language, from the saved templates or the ones being edited. */
export async function previewMessage(event: OrderEvent, language: string, draft?: Template | null) {
  const store = await storeInfo();
  const picked = draft ? { template: draft, language } : await templateFor(event, language);
  return { ...renderMessage(picked.template, picked.language, sampleValues(picked.language, store), store.name), language: picked.language };
}

/**
 * A test email (Settings → Notifications → Send test email): the template and
 * language shown (the text being edited when given), rendered exactly as a
 * real message (renderMessage, the store's name, money and dates in that
 * language), with the preview's sample order, or a real order's data when an
 * order number is given (read only: nothing is written). The subject starts
 * with «[تجربة]» / "[Test]". Who it goes to is the caller's business: never
 * the order's customer.
 */
export async function buildTestMessage(
  event: OrderEvent,
  language: string,
  draft: Template | null,
  orderNumber?: string | null,
): Promise<{ ok: true; subject: string; html: string; text: string; language: string; source: "sample" | "order" } | { ok: false; error: string }> {
  const store = await storeInfo();
  const picked = draft ? { template: draft, language } : await templateFor(event, language);
  const num = s(orderNumber).trim().replace(/^#/, "");
  let values: Partial<Record<Placeholder, string>>;
  let extraHtml = "";
  if (num) {
    if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
    const sb = getServerSupabase();
    const { data, error } = await sb.from("store_orders").select(event === "invoice" ? "*, store_order_items(*)" : "*").eq("order_number", num).maybeSingle();
    if (error) return { ok: false, error: error.message };
    if (!data) return { ok: false, error: "order_not_found" };
    const o = data as unknown as Row;
    // The latest tracking number, as the shipping message would have it.
    let tracking = "";
    try {
      const { data: f } = await sb.from("order_fulfillments").select("tracking, sequence").eq("order_number", num).order("sequence", { ascending: false }).limit(1);
      tracking = s((Array.isArray(f) ? f[0] : null)?.tracking);
    } catch {
      /* no fulfillments table: no tracking line */
    }
    values = valuesFor(o, picked.language, store, { tracking_number: tracking });
    if (event === "invoice") extraHtml = invoiceBlockHtml(o, (Array.isArray(o.store_order_items) ? o.store_order_items : []) as Row[], picked.language, store.currency);
  } else values = sampleValues(picked.language, store);
  const m = renderMessage(picked.template, picked.language, values, store.name, extraHtml);
  return { ok: true, ...m, subject: testSubject(m.subject, picked.language), language: picked.language, source: num ? "order" : "sample" };
}
