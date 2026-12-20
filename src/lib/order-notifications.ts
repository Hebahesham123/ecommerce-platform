/**
 * Customer messages about an order, in the order's language.
 *
 * Pure: no database, no mailer (order-notifications-server does those). One
 * template per event and language: a subject and a plain-text message with
 * {{ placeholders }}, turned into an email (right-to-left for Arabic) here.
 *
 * Where a language's template comes from (pickTemplate):
 *   1. the store's own, edited in Settings → Notifications (the default
 *      language) or translated in the hub (every other language, 0096);
 *   2. the platform's built-in text for that language (English, Arabic);
 *   3. the default language's template.
 * Nothing here knows any store: names, phone and email arrive as values.
 */

import { formatMoney } from "@/lib/money-format";

export const ORDER_EVENTS = [
  "order_confirmation",
  "shipping_confirmation",
  "out_for_delivery",
  "delivered",
  "order_cancelled",
  "refund_issued",
  "return_opened",
  "return_completed",
  "exchange_opened",
  "exchange_completed",
  "invoice",
] as const;
export type OrderEvent = (typeof ORDER_EVENTS)[number];
export const isOrderEvent = (v: unknown): v is OrderEvent => ORDER_EVENTS.includes(v as OrderEvent);

/**
 * The Settings → Notifications switch each event answers to. The first five
 * are the switches that page always had; the invoice is sent by hand from the
 * order and has none.
 */
export const EVENT_TOGGLE: Record<OrderEvent, string | null> = {
  order_confirmation: "order_confirmation",
  shipping_confirmation: "shipping_confirmation",
  out_for_delivery: "out_for_delivery",
  delivered: "delivered",
  order_cancelled: "order_cancelled",
  refund_issued: "refund_issued",
  return_opened: "return_update",
  return_completed: "return_update",
  exchange_opened: "exchange_update",
  exchange_completed: "exchange_update",
  invoice: null,
};

/** The master switch: nothing is sent automatically until it is on. */
export const AUTO_SEND_TOGGLE = "auto_send";

export const EVENT_LABEL: Record<OrderEvent, { en: string; ar: string }> = {
  order_confirmation: { en: "Order confirmation", ar: "تأكيد الطلب" },
  shipping_confirmation: { en: "Shipping confirmation", ar: "تأكيد الشحن" },
  out_for_delivery: { en: "Out for delivery", ar: "الخروج للتوصيل" },
  delivered: { en: "Delivered", ar: "تسليم الطلب" },
  order_cancelled: { en: "Order cancelled", ar: "إلغاء الطلب" },
  refund_issued: { en: "Refund", ar: "استرداد مبلغ" },
  return_opened: { en: "Return received", ar: "استلام طلب الإرجاع" },
  return_completed: { en: "Return completed", ar: "اكتمال الإرجاع" },
  exchange_opened: { en: "Exchange received", ar: "استلام طلب الاستبدال" },
  exchange_completed: { en: "Exchange completed", ar: "اكتمال الاستبدال" },
  invoice: { en: "Invoice", ar: "الفاتورة" },
};

export type Template = { subject: string; message: string };

/** The placeholders a template may use (the hub keeps them exactly as written). */
export const PLACEHOLDERS = [
  "customer_name",
  "order_number",
  "order_date",
  "order_total",
  "amount_due",
  "order_url",
  "tracking_number",
  "refund_amount",
  "return_reference",
  "cancel_reason",
  "store_name",
  "store_phone",
  "store_email",
] as const;
export type Placeholder = (typeof PLACEHOLDERS)[number];

// =============================================================================
// Built-in text. Arabic: gender-neutral (nouns, verbal nouns, passive), never
// a command to the reader.
// =============================================================================

const EN: Record<OrderEvent, Template> = {
  order_confirmation: {
    subject: "Order {{ order_number }} confirmed",
    message:
      "Hi {{ customer_name }},\n\nThank you for your order. We've received order {{ order_number }}, placed on {{ order_date }}, and we're getting it ready.\n\nOrder total: {{ order_total }}\n\nYou can follow your order here: {{ order_url }}\n\nQuestions? Reply to this email or call us on {{ store_phone }}.\n\n{{ store_name }}",
  },
  shipping_confirmation: {
    subject: "Order {{ order_number }} has shipped",
    message:
      "Hi {{ customer_name }},\n\nGood news: order {{ order_number }} is on its way.\n\nTracking number: {{ tracking_number }}\n\nFollow your order: {{ order_url }}\n\n{{ store_name }}",
  },
  out_for_delivery: {
    subject: "Order {{ order_number }} is out for delivery",
    message:
      "Hi {{ customer_name }},\n\nOrder {{ order_number }} is out for delivery today. Please keep your phone nearby so the courier can reach you.\n\nAmount due on delivery: {{ amount_due }}\n\n{{ store_name }}",
  },
  delivered: {
    subject: "Order {{ order_number }} delivered",
    message:
      "Hi {{ customer_name }},\n\nOrder {{ order_number }} has been delivered. We hope you love it!\n\nWe'd be glad to hear what you think: {{ order_url }}\n\n{{ store_name }}",
  },
  order_cancelled: {
    subject: "Order {{ order_number }} cancelled",
    message:
      "Hi {{ customer_name }},\n\nOrder {{ order_number }} has been cancelled.\n\nReason: {{ cancel_reason }}\n\nIf you paid for this order, the refund is sent separately.\n\nQuestions? Call us on {{ store_phone }}.\n\n{{ store_name }}",
  },
  refund_issued: {
    subject: "Refund for order {{ order_number }}",
    message:
      "Hi {{ customer_name }},\n\nWe've refunded {{ refund_amount }} for order {{ order_number }}.\n\nDepending on how you paid, it may take a few days to reach you.\n\n{{ store_name }}",
  },
  return_opened: {
    subject: "Return {{ return_reference }} received",
    message:
      "Hi {{ customer_name }},\n\nWe've received return request {{ return_reference }} for order {{ order_number }}. We'll be in touch about the next steps.\n\n{{ store_name }}",
  },
  return_completed: {
    subject: "Return {{ return_reference }} completed",
    message:
      "Hi {{ customer_name }},\n\nReturn {{ return_reference }} for order {{ order_number }} is complete.\n\nRefunded: {{ refund_amount }}\n\n{{ store_name }}",
  },
  exchange_opened: {
    subject: "Exchange {{ return_reference }} received",
    message:
      "Hi {{ customer_name }},\n\nWe've received exchange request {{ return_reference }} for order {{ order_number }}. We'll be in touch about the next steps.\n\n{{ store_name }}",
  },
  exchange_completed: {
    subject: "Exchange {{ return_reference }} completed",
    message:
      "Hi {{ customer_name }},\n\nExchange {{ return_reference }} for order {{ order_number }} is complete.\n\nRefunded: {{ refund_amount }}\n\n{{ store_name }}",
  },
  invoice: {
    subject: "Invoice for order {{ order_number }} · {{ store_name }}",
    message: "Hi {{ customer_name }},\n\nHere is the invoice for order {{ order_number }}.",
  },
};

const AR: Record<OrderEvent, Template> = {
  order_confirmation: {
    subject: "تأكيد الطلب {{ order_number }}",
    message:
      "مرحباً {{ customer_name }}،\n\nشكراً على الطلب. وصلنا الطلب رقم {{ order_number }} بتاريخ {{ order_date }}، وجارٍ تجهيزه.\n\nإجمالي الطلب: {{ order_total }}\n\nمتابعة الطلب من هنا: {{ order_url }}\n\nللاستفسار، يسعدنا التواصل بالرد على هذه الرسالة أو على الرقم {{ store_phone }}.\n\n{{ store_name }}",
  },
  shipping_confirmation: {
    subject: "شحن الطلب {{ order_number }}",
    message:
      "مرحباً {{ customer_name }}،\n\nأخبار سعيدة: الطلب رقم {{ order_number }} في الطريق.\n\nرقم التتبع: {{ tracking_number }}\n\nمتابعة الطلب: {{ order_url }}\n\n{{ store_name }}",
  },
  out_for_delivery: {
    subject: "الطلب {{ order_number }} خرج للتوصيل",
    message:
      "مرحباً {{ customer_name }}،\n\nالطلب رقم {{ order_number }} خرج للتوصيل اليوم. يُرجى إبقاء الهاتف قريباً ليتمكن المندوب من التواصل.\n\nالمبلغ المطلوب عند الاستلام: {{ amount_due }}\n\n{{ store_name }}",
  },
  delivered: {
    subject: "تسليم الطلب {{ order_number }}",
    message:
      "مرحباً {{ customer_name }}،\n\nتم تسليم الطلب رقم {{ order_number }}. نتمنى أن ينال الإعجاب!\n\nيسعدنا معرفة الرأي: {{ order_url }}\n\n{{ store_name }}",
  },
  order_cancelled: {
    subject: "إلغاء الطلب {{ order_number }}",
    message:
      "مرحباً {{ customer_name }}،\n\nتم إلغاء الطلب رقم {{ order_number }}.\n\nالسبب: {{ cancel_reason }}\n\nفي حال سداد أي مبلغ لهذا الطلب، يُرسَل الاسترداد بشكل منفصل.\n\nللاستفسار: {{ store_phone }}\n\n{{ store_name }}",
  },
  refund_issued: {
    subject: "استرداد مبلغ للطلب {{ order_number }}",
    message:
      "مرحباً {{ customer_name }}،\n\nتم استرداد {{ refund_amount }} للطلب رقم {{ order_number }}.\n\nقد يستغرق وصول المبلغ بضعة أيام حسب طريقة الدفع.\n\n{{ store_name }}",
  },
  return_opened: {
    subject: "استلام طلب الإرجاع {{ return_reference }}",
    message:
      "مرحباً {{ customer_name }}،\n\nوصلنا طلب الإرجاع {{ return_reference }} للطلب رقم {{ order_number }}، وسيكون التواصل قريباً بشأن الخطوات التالية.\n\n{{ store_name }}",
  },
  return_completed: {
    subject: "اكتمال الإرجاع {{ return_reference }}",
    message:
      "مرحباً {{ customer_name }}،\n\nاكتمل الإرجاع {{ return_reference }} للطلب رقم {{ order_number }}.\n\nالمبلغ المسترد: {{ refund_amount }}\n\n{{ store_name }}",
  },
  exchange_opened: {
    subject: "استلام طلب الاستبدال {{ return_reference }}",
    message:
      "مرحباً {{ customer_name }}،\n\nوصلنا طلب الاستبدال {{ return_reference }} للطلب رقم {{ order_number }}، وسيكون التواصل قريباً بشأن الخطوات التالية.\n\n{{ store_name }}",
  },
  exchange_completed: {
    subject: "اكتمال الاستبدال {{ return_reference }}",
    message:
      "مرحباً {{ customer_name }}،\n\nاكتمل الاستبدال {{ return_reference }} للطلب رقم {{ order_number }}.\n\nالمبلغ المسترد: {{ refund_amount }}\n\n{{ store_name }}",
  },
  invoice: {
    subject: "فاتورة الطلب {{ order_number }} · {{ store_name }}",
    message: "مرحباً {{ customer_name }}،\n\nمرفق أدناه فاتورة الطلب رقم {{ order_number }}.",
  },
};

/** The platform's own text for a language, by its base ("ar-eg" → Arabic); null when there is none. */
export function builtInTemplate(event: OrderEvent, language: string): Template | null {
  const base = String(language ?? "").toLowerCase().split("-")[0];
  if (base === "ar") return AR[event];
  if (base === "en") return EN[event];
  return null;
}

/** Every built-in template (tests, the gender check). */
export const BUILT_IN = { en: EN, ar: AR } as const;

/** A template that is usable: both parts non-empty strings. */
export function cleanTemplate(raw: unknown): Template | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const subject = typeof r.subject === "string" ? r.subject.trim() : "";
  const message = typeof r.message === "string" ? r.message.trim() : "";
  return subject && message ? { subject: subject.slice(0, 300), message: message.slice(0, 5000) } : null;
}

/**
 * The template an order gets: `language`'s own (stored), else the built-in
 * one for `language`, else the default language's (stored, then built-in,
 * then English). `stored(lang)` answers the store's template for a language.
 * Returns the language the text is actually in, for dir/lang and formatting.
 */
export function pickTemplate(
  event: OrderEvent,
  language: string | null | undefined,
  defaultLanguage: string,
  stored: (language: string) => Template | null,
): { template: Template; language: string } {
  const lang = String(language || defaultLanguage).toLowerCase();
  const own = stored(lang);
  if (own) return { template: own, language: lang };
  const built = builtInTemplate(event, lang);
  // A language with no text of its own: not when it is the default (the
  // default's stored text wins over the built-in, below).
  if (built && lang !== defaultLanguage) return { template: built, language: lang };
  const def = stored(defaultLanguage);
  if (def) return { template: def, language: defaultLanguage };
  const defBuilt = builtInTemplate(event, defaultLanguage);
  if (defBuilt) return { template: defBuilt, language: defaultLanguage };
  return { template: EN[event], language: "en" };
}

// =============================================================================
// Rendering
// =============================================================================

const PH_RE = /\{\{\s*([a-z_]+)\s*\}\}/g;

/**
 * Fill the placeholders. A line whose placeholder has no value (no tracking
 * number, no reason given) is left out rather than shown half empty; an
 * unknown placeholder is left as written, so a typo is visible in the preview.
 */
export function fillTemplate(text: string, values: Partial<Record<Placeholder, string>>): string {
  const lines = String(text ?? "").split("\n");
  const out: string[] = [];
  for (const line of lines) {
    let empty = false;
    const filled = line.replace(PH_RE, (m, name: string) => {
      if (!(PLACEHOLDERS as readonly string[]).includes(name)) return m;
      const v = String(values[name as Placeholder] ?? "").trim();
      if (!v) empty = true;
      return v;
    });
    if (!empty) out.push(filled);
  }
  // No runs of blank lines where a line was left out.
  return out.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

/** A language's name in the dashboard's language ("ar" → "العربية" / "Arabic"); the code when unknown. */
export function languageLabel(code: string | null | undefined, ui: "ar" | "en"): string {
  const c = String(code ?? "").trim();
  if (!c) return "";
  try {
    return new Intl.DisplayNames([ui], { type: "language" }).of(c) || c;
  } catch {
    return c;
  }
}

export const isRtlLanguage = (language: string) => ["ar", "he", "fa", "ur"].includes(String(language).toLowerCase().split("-")[0]);

/** Money in the order's language: "1,250 ج.م" in Arabic, "EGP 1,250.00" otherwise. `amount` in major units. */
export function moneyIn(language: string, amount: number, currency: string): string {
  const minor = Math.round((Number(amount) || 0) * 100);
  return formatMoney(minor, currency || "EGP", isArabic(language) ? "ar" : "en");
}

const isArabic = (language: string) => String(language).toLowerCase().split("-")[0] === "ar";

/** A date in the order's language (Arabic month names in Arabic), in the store's time zone. */
export function dateIn(language: string, iso: string | Date | null | undefined, timeZone = "Africa/Cairo"): string {
  if (!iso) return "";
  const d = iso instanceof Date ? iso : new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  // Arabic month names with the same Western digits as the prices (formatMoney, the storefront).
  const locale = isArabic(language) ? "ar-EG-u-nu-latn" : String(language || "en").toLowerCase().split("-")[0] === "en" ? "en-GB" : language;
  try {
    return d.toLocaleDateString(locale, { day: "numeric", month: "long", year: "numeric", timeZone });
  } catch {
    return d.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });
  }
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Plain text → paragraphs, with web addresses as links. */
export function messageHtml(text: string): string {
  return String(text ?? "")
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => {
      const linked = esc(p).replace(/https?:\/\/[^\s<]+/g, (u) => `<a href="${u}" style="color:#111;text-decoration:underline">${u}</a>`);
      return `<p style="margin:0 0 14px">${linked.replace(/\n/g, "<br>")}</p>`;
    })
    .join("");
}

/**
 * The email around a message: the store's name on top, the message, and any
 * extra block (the invoice's table). Right-to-left for Arabic and the other
 * RTL languages; a font that has Arabic letters.
 */
export function notificationEmailHtml(opts: { language: string; storeName: string; message: string; extra?: string }): string {
  const rtl = isRtlLanguage(opts.language);
  const dir = rtl ? "rtl" : "ltr";
  const align = rtl ? "right" : "left";
  const font = rtl ? "Tahoma,'Segoe UI',Arial,sans-serif" : "-apple-system,'Segoe UI',Roboto,Arial,sans-serif";
  return `<!doctype html><html lang="${esc(opts.language)}" dir="${dir}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body style="margin:0;background:#f5f5f4;padding:24px 12px"><div dir="${dir}" style="max-width:560px;margin:0 auto;background:#fff;border-radius:12px;padding:28px;font:15px/1.7 ${font};color:#1c1917;text-align:${align}"><div style="font-weight:700;font-size:18px;margin-bottom:18px">${esc(opts.storeName)}</div>${messageHtml(opts.message)}${opts.extra ?? ""}</div></body></html>`;
}

// =============================================================================
// The invoice's table (Send invoice on the order), in the order's language
// =============================================================================

const INVOICE_LABELS = {
  en: { item: "Item", qty: "Qty", amount: "Amount", subtotal: "Subtotal", discount: "Discount", shipping: "Shipping", free: "Free", total: "Total", paid: "Paid", balance: "Balance due", shipTo: "Shipping to" },
  ar: { item: "المنتج", qty: "الكمية", amount: "المبلغ", subtotal: "المجموع الفرعي", discount: "الخصم", shipping: "الشحن", free: "مجاني", total: "الإجمالي", paid: "المدفوع", balance: "المتبقي", shipTo: "عنوان الشحن" },
};

/** The invoice's items and totals, right-to-left in Arabic. Amounts in major units. */
export function invoiceBlockHtml(order: Record<string, unknown>, items: Record<string, unknown>[], language: string, currency: string): string {
  const L = isArabic(language) ? INVOICE_LABELS.ar : INVOICE_LABELS.en;
  const rtl = isRtlLanguage(language);
  const start = rtl ? "right" : "left";
  const end = rtl ? "left" : "right";
  const num = (v: unknown) => Number(v) || 0;
  const str = (v: unknown) => (v == null ? "" : String(v));
  const m = (v: number) => moneyIn(language, v, currency);
  const rows = items
    .map((li) => {
      const variant = str(li.variant_title) && str(li.variant_title) !== "Default Title" ? ` · ${esc(str(li.variant_title))}` : "";
      const qty = num(li.quantity);
      return `<tr><td style="padding:8px 0;border-bottom:1px solid #eee;text-align:${start}">${esc(str(li.product_name))}<span style="color:#888">${variant}</span></td><td style="padding:8px 0;border-bottom:1px solid #eee;text-align:center">${qty}</td><td style="padding:8px 0;border-bottom:1px solid #eee;text-align:${end}">${m(num(li.price) * qty)}</td></tr>`;
    })
    .join("");
  const total = num(order.total);
  const paid = num(order.amount_paid);
  const discount = num(order.discount_amount);
  const shipping = num(order.shipping);
  const line = (label: string, value: string, bold = false) =>
    `<tr><td style="padding:3px 0;color:#666;text-align:${start}">${label}</td><td style="padding:3px 0;text-align:${end};font-weight:${bold ? 700 : 400}">${value}</td></tr>`;
  const addr = [order.address, order.city, order.governorate].map(str).filter(Boolean).join(rtl ? "، " : ", ");
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="font-size:14px;margin-top:8px"><tr><th style="padding:0 0 6px;color:#888;border-bottom:2px solid #111;text-align:${start}">${L.item}</th><th style="padding:0 0 6px;color:#888;border-bottom:2px solid #111;text-align:center">${L.qty}</th><th style="padding:0 0 6px;color:#888;border-bottom:2px solid #111;text-align:${end}">${L.amount}</th></tr>${rows}</table><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="font-size:14px;margin-top:12px">${line(L.subtotal, m(num(order.subtotal)))}${discount > 0 ? line(`${L.discount}${order.discount_code ? ` (${esc(str(order.discount_code))})` : ""}`, `-${m(discount)}`) : ""}${line(L.shipping, shipping > 0 ? m(shipping) : L.free)}${line(L.total, m(total), true)}${paid > 0 ? line(L.paid, m(paid)) : ""}${line(L.balance, m(Math.max(0, total - paid)), true)}</table>${addr ? `<div style="margin-top:16px;padding-top:12px;border-top:1px solid #eee;color:#666;font-size:13px"><div style="color:#888;font-size:12px;margin-bottom:2px">${L.shipTo}</div>${esc(str(order.customer_name))}<br>${esc(addr)}</div>` : ""}`;
}

// ---- Test email (Settings → Notifications) --------------------------------------------

/** A test email's subject: «[تجربة]» before an Arabic subject, "[Test]" before any other. */
export function testSubject(subject: string, language: string): string {
  const prefix = String(language || "").toLowerCase().split("-")[0] === "ar" ? "[تجربة]" : "[Test]";
  return `${prefix} ${String(subject ?? "").trim()}`.trim();
}

/** Where a test email may go: one plain address (name@domain.tld), nothing else. Null when it is not one. */
export function cleanTestAddress(raw: unknown): string | null {
  const a = String(raw ?? "").trim();
  if (!a || a.length > 254) return null;
  // One address: no spaces, commas, semicolons, angle brackets or line breaks (no second recipient, no header).
  if (!/^[^\s@,;:<>()[\]"\\]+@[^\s@,;:<>()[\]"\\]+\.[^\s@,;:<>()[\]"\\.]{2,}$/.test(a)) return null;
  const [local, domain] = a.split("@");
  if (local.length > 64 || domain.startsWith(".") || domain.includes("..") || local.startsWith(".") || local.endsWith(".") || local.includes("..")) return null;
  return a;
}
