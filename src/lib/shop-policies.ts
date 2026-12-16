/**
 * Store policies, as Shopify's Settings > Policies: return and refund,
 * shipping, privacy, terms of service and contact information. Each is
 * rich text (HTML) the merchant writes in the store's default language, empty
 * until they write one (or start from a template). The other languages come
 * from Translate & Adapt (resource type "shop_policy", one source per policy).
 *
 * Stored in store_settings (row "default"), key "policies":
 *   { refund, shipping_policy, privacy, terms, contact }: HTML strings.
 * These are the keys the settings form used for its plain-text boxes, so a
 * policy typed there before is read as it is (plain text becomes paragraphs).
 *
 * Pure: no database, no sanitizer (shop-policies-server cleans on save and on
 * read), safe to import from the dashboard, the checkout and the tests.
 */

export const POLICY_KEYS = ["refund", "shipping_policy", "privacy", "terms", "contact"] as const;
export type PolicyKey = (typeof POLICY_KEYS)[number];

export type PolicyDef = {
  key: PolicyKey;
  /** The storefront URL: <mount>/policies/<handle>, as on Shopify. */
  handle: string;
  /** The Liquid shop property ("" when Shopify has none: contact information is only in shop.policies). */
  liquid: string;
  title: { en: string; ar: string };
};

export const POLICIES: PolicyDef[] = [
  { key: "refund", handle: "refund-policy", liquid: "refund_policy", title: { en: "Refund policy", ar: "سياسة الاسترجاع والاسترداد" } },
  { key: "shipping_policy", handle: "shipping-policy", liquid: "shipping_policy", title: { en: "Shipping policy", ar: "سياسة الشحن" } },
  { key: "privacy", handle: "privacy-policy", liquid: "privacy_policy", title: { en: "Privacy policy", ar: "سياسة الخصوصية" } },
  { key: "terms", handle: "terms-of-service", liquid: "terms_of_service", title: { en: "Terms of service", ar: "شروط الخدمة" } },
  { key: "contact", handle: "contact-information", liquid: "", title: { en: "Contact information", ar: "معلومات التواصل" } },
];

export const policyDef = (key: string): PolicyDef | undefined => POLICIES.find((p) => p.key === key);
export const policyByHandle = (handle: string): PolicyDef | undefined =>
  POLICIES.find((p) => p.handle === String(handle ?? "").toLowerCase());

/** A policy's title in a language: Arabic for "ar…", English otherwise. */
export const policyTitle = (def: PolicyDef, language: string): string =>
  String(language ?? "").toLowerCase().split("-")[0] === "ar" ? def.title.ar : def.title.en;

export type Policies = Record<PolicyKey, string>;

const esc = (s: string): string =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Plain text (the old settings boxes) as paragraphs; HTML as it is. */
export function asPolicyHtml(raw: unknown): string {
  const s = typeof raw === "string" ? raw : "";
  if (!s.trim()) return "";
  if (/<\/?(p|h[1-6]|ul|ol|li|div|br|strong|em|b|i|u|a|span|blockquote|table)\b[^<>]*>/i.test(s)) return s.trim();
  return s
    .replace(/\r\n?/g, "\n")
    .split(/\n{2,}/)
    .map((para) => para.trim())
    .filter(Boolean)
    .map((para) => `<p>${esc(para).replace(/\n/g, "<br>")}</p>`)
    .join("\n");
}

/** Every policy from the stored value; a missing or odd one is "". */
export function readPolicies(raw: unknown): Policies {
  const r = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const out = {} as Policies;
  for (const k of POLICY_KEYS) out[k] = asPolicyHtml(r[k]);
  return out;
}

/** No words in it: no text once tags, entities and spaces are gone. */
export function isEmptyPolicy(html: string | null | undefined): boolean {
  return !String(html ?? "")
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;|&#160;| /gi, " ")
    .trim();
}

/** The policies that have text: the ones the storefront, the sitemap and the checkout show. */
export function filledPolicies(p: Policies): PolicyDef[] {
  return POLICIES.filter((d) => !isEmptyPolicy(p[d.key]));
}

// ---- templates ------------------------------------------------------------------------

/** Yes / no / not answered yet. */
export type YesNo = "" | "yes" | "no";
/** Who pays to send a return back. */
export type ReturnShippingPayer = "" | "customer" | "store" | "store_if_faulty";

/**
 * Settings → Policies → Policy details: what only the merchant knows, saved in
 * store_settings data.policy_details and filled into the templates. Empty
 * (null / "") means "not answered": the template shows a highlighted
 * placeholder there instead of guessing.
 */
export type PolicyDetails = {
  /** Days after delivery a return can be asked for. */
  returnWindowDays: number | null;
  /** Return fee when the refund goes back to the original payment method (0 = free). */
  returnFeeOriginal: number | null;
  /** Return fee when the refund is store credit (0 = free). */
  returnFeeStoreCredit: number | null;
  returnShippingPaidBy: ReturnShippingPayer;
  /** Business days to refund once a return is accepted. */
  refundDays: number | null;
  exchanges: YesNo;
  /** Can items bought on final sale be returned? */
  finalSaleReturnable: YesNo;
  /** Delivery time after shipping, in business days. */
  deliveryDaysMin: number | null;
  deliveryDaysMax: number | null;
  /** Overrides Settings > General's legal name in the policies when set. */
  legalName: string;
  /** Overrides the address from Settings > General in the policies when set. */
  address: string;
  /** The country (or state) whose laws govern the terms of service. */
  governingLaw: string;
};

export const EMPTY_POLICY_DETAILS: PolicyDetails = {
  returnWindowDays: null,
  returnFeeOriginal: null,
  returnFeeStoreCredit: null,
  returnShippingPaidBy: "",
  refundDays: null,
  exchanges: "",
  finalSaleReturnable: "",
  deliveryDaysMin: null,
  deliveryDaysMax: null,
  legalName: "",
  address: "",
  governingLaw: "",
};

const detailNumber = (v: unknown, max: number): number | null => {
  if (v === null || v === undefined || (typeof v === "string" && !v.trim())) return null;
  const n = typeof v === "number" ? v : Number(String(v).trim());
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.min(max, Math.round(n * 100) / 100);
};
const detailText = (v: unknown, max = 300): string => (typeof v === "string" ? v.trim().slice(0, max) : "");
const oneOf = <T extends string>(v: unknown, allowed: readonly T[]): T | "" => (allowed.includes(v as T) ? (v as T) : "");

/** Saved policy details (any shape) as a clean PolicyDetails. */
export function readPolicyDetails(raw: unknown): PolicyDetails {
  const r = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const days = (k: string) => {
    const n = detailNumber(r[k], 365);
    return n === null ? null : Math.round(n);
  };
  let min = days("deliveryDaysMin");
  let max = days("deliveryDaysMax");
  if (min !== null && max !== null && min > max) [min, max] = [max, min];
  return {
    returnWindowDays: days("returnWindowDays"),
    returnFeeOriginal: detailNumber(r.returnFeeOriginal, 1_000_000),
    returnFeeStoreCredit: detailNumber(r.returnFeeStoreCredit, 1_000_000),
    returnShippingPaidBy: oneOf(r.returnShippingPaidBy, ["customer", "store", "store_if_faulty"] as const),
    refundDays: days("refundDays"),
    exchanges: oneOf(r.exchanges, ["yes", "no"] as const),
    finalSaleReturnable: oneOf(r.finalSaleReturnable, ["yes", "no"] as const),
    deliveryDaysMin: min,
    deliveryDaysMax: max,
    legalName: detailText(r.legalName, 200),
    address: detailText(r.address, 400),
    governingLaw: detailText(r.governingLaw, 120),
  };
}

/** What a template fills in: Settings > General, Shipping, Payments and the policy details. */
export type ShopDetails = {
  name: string;
  legalName?: string;
  email?: string;
  phone?: string;
  whatsapp?: string;
  address?: string;
  /** Store currency code (Settings > General), for fees. */
  currency?: string;
  details?: PolicyDetails;
  /** Settings > Shipping: zones with their fee, and the free-shipping threshold. Absent = unknown. */
  shipping?: { freeOver: number | null; zones: { name: string; areas: string; rateName: string; price: number }[] };
  /** The payment methods the checkout offers. Absent = unknown. */
  payments?: { name: string; nameAr: string }[];
};

/**
 * A part of a template only the merchant can fill in: shown in [brackets]
 * and highlighted in the editor (a <mark data-placeholder>). The storefront
 * shows the brackets without the highlight (unmarkPlaceholders).
 */
export const placeholder = (label: string): string => `<mark data-placeholder="">[${esc(label)}]</mark>`;

const PLACEHOLDER_RE = /<mark\b[^>]*\bdata-placeholder\b[^>]*>([\s\S]*?)<\/mark>/gi;

// Still a placeholder: its text is still "[…]" (typing over it in the editor
// keeps the text inside the <mark>, and then it is filled in).
const stillBracketed = (inner: string) => /^\[[\s\S]*\]$/.test(inner.replace(/<[^>]*>/g, "").trim());

/** How many placeholders a policy still has (marks whose text is still [bracketed]). */
export function countPlaceholders(html: string | null | undefined): number {
  return [...String(html ?? "").matchAll(PLACEHOLDER_RE)].filter((m) => stillBracketed(m[1])).length;
}

/** Placeholders the merchant has typed over lose their mark; the [bracketed] ones keep it. */
export function settlePlaceholders(html: string): string {
  return String(html ?? "").replace(PLACEHOLDER_RE, (m, inner: string) => (stillBracketed(inner) ? m : inner));
}

/** The policy as the storefront shows it: placeholders keep their text, lose the highlight. */
export function unmarkPlaceholders(html: string): string {
  return String(html ?? "").replace(PLACEHOLDER_RE, "$1");
}

/** An amount in the store currency, as a policy writes it ("50 EGP" / «50 ج.م»). */
export function policyMoney(amount: number, currency: string | undefined, ar: boolean): string {
  const n = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 }).format(amount);
  const code = String(currency ?? "").trim().toUpperCase();
  const unit = ar && (code === "EGP" || !code) ? "ج.م" : code || "EGP";
  return `${n} ${unit}`;
}

type Fill = {
  ar: boolean;
  name: string;
  legal: string;
  mail: string;
  contactList: string;
  addressText: string;
  d: PolicyDetails;
  shipping: ShopDetails["shipping"];
  payments: ShopDetails["payments"];
  money: (n: number) => string;
};

/**
 * A generic draft of one policy, in the store's default language (Arabic for
 * "ar…", English otherwise), filled from the store's own settings: its name
 * and contact details, shipping zones and fees, free-shipping threshold,
 * payment methods and the policy details. Like Shopify's templates: a
 * starting point the merchant must read and adapt. What is not known yet is
 * a highlighted [placeholder].
 */
export function policyTemplate(key: PolicyKey, shop: ShopDetails, language: string): string {
  const ar = String(language ?? "").toLowerCase().split("-")[0] === "ar";
  const d = shop.details ?? EMPTY_POLICY_DETAILS;
  const name = esc(shop.name?.trim() || (ar ? "المتجر" : "the store"));
  const legal = esc(d.legalName || shop.legalName?.trim() || shop.name?.trim() || (ar ? "المتجر" : "the store"));
  const email = shop.email?.trim() ? esc(shop.email.trim()) : "";
  const phone = shop.phone?.trim() ? esc(shop.phone.trim()) : "";
  const wa = shop.whatsapp?.trim() ? esc(shop.whatsapp.trim()) : "";
  const address = esc(d.address || shop.address?.trim() || "");
  const mail = email ? `<a href="mailto:${email}">${email}</a>` : placeholder(ar ? "البريد الإلكتروني" : "email address");
  const contactLines = [
    email ? `<li>${ar ? "البريد الإلكتروني" : "Email"}: <a href="mailto:${email}">${email}</a></li>` : "",
    wa ? `<li>${ar ? "واتساب" : "WhatsApp"}: <a href="https://wa.me/${wa.replace(/[^\d]/g, "")}">${wa}</a></li>` : "",
    phone ? `<li>${ar ? "الهاتف" : "Phone"}: <a href="tel:${phone.replace(/[^\d+]/g, "")}">${phone}</a></li>` : "",
    `<li>${ar ? "العنوان" : "Address"}: ${address || placeholder(ar ? "العنوان" : "address")}</li>`,
  ].filter(Boolean);
  const contactList = `<ul>\n${contactLines.join("\n")}\n</ul>`;

  const T = ar ? AR : EN;
  return T[key]({
    ar,
    name,
    legal,
    mail,
    contactList,
    addressText: address,
    d,
    shipping: shop.shipping,
    payments: shop.payments,
    money: (n) => esc(policyMoney(n, shop.currency, ar)),
  })
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
    .join("\n");
}

// The pieces each language builds from the details. `ph` is a placeholder.
const num = (n: number | null, label: string) => (n === null ? placeholder(label) : String(n));

function zonesList(f: Fill): string {
  const zones = f.shipping?.zones ?? [];
  if (!zones.length) return `<p>${placeholder(f.ar ? "مناطق التوصيل ورسومها" : "delivery areas and fees")}</p>`;
  const items = zones.map((z) => {
    const label = esc(z.name || z.areas);
    const areas = z.name && z.areas ? ` (${esc(z.areas)})` : "";
    const fee = z.price > 0 ? f.money(z.price) : f.ar ? "مجانًا" : "free";
    return `<li>${label}${areas}: ${fee}</li>`;
  });
  return `<ul>\n${items.join("\n")}\n</ul>`;
}

function deliveryTime(f: Fill): string {
  const { deliveryDaysMin: min, deliveryDaysMax: max } = f.d;
  if (f.ar) {
    if (min !== null && max !== null && min === max) return `ويستغرق التوصيل عادةً ${min} ${min >= 3 && min <= 10 ? "أيام" : "يوم"} عمل بعد شحن الطلب.`;
    return `ويستغرق التوصيل عادةً من ${num(min, "عدد")} إلى ${num(max, "عدد")} أيام عمل بعد شحن الطلب.`;
  }
  if (min !== null && max !== null && min === max) return `Delivery usually takes ${min} business day${min === 1 ? "" : "s"} after the order ships.`;
  return `Delivery usually takes ${num(min, "number")} to ${num(max, "number")} business days after the order ships.`;
}

function freeShipping(f: Fill): string {
  if (!f.shipping) return placeholder(f.ar ? "وصف أي عرض للشحن المجاني" : "Describe any free-shipping offer");
  if (f.shipping.freeOver === null) return "";
  return f.ar
    ? `والشحن مجاني للطلبات التي تزيد قيمتها على ${f.money(f.shipping.freeOver)}.`
    : `Orders over ${f.money(f.shipping.freeOver)} ship free.`;
}

function paymentText(f: Fill): string {
  const list = (f.payments ?? []).map((m) => esc(f.ar ? m.nameAr || m.name : m.name)).filter(Boolean);
  if (!list.length) return f.ar ? "وتظهر وسائل الدفع المتاحة في صفحة إتمام الطلب." : "Payment methods are shown at checkout.";
  return f.ar ? `وسائل الدفع المتاحة: ${list.join("، ")}.` : `We accept: ${list.join(", ")}.`;
}

function returnFees(f: Fill): string {
  const { returnFeeOriginal: orig, returnFeeStoreCredit: credit } = f.d;
  const fee = (n: number | null, label: string) =>
    n === null ? placeholder(label) : n > 0 ? f.money(n) : f.ar ? "دون رسوم" : "no fee";
  return f.ar
    ? `<ul>\n<li>عند استرداد المبلغ إلى وسيلة الدفع الأصلية: ${fee(orig, "رسوم الإرجاع")}</li>\n<li>عند استرداد المبلغ رصيدًا في المتجر: ${fee(credit, "رسوم الإرجاع")}</li>\n</ul>`
    : `<ul>\n<li>Refund to the original payment method: ${fee(orig, "return fee")}</li>\n<li>Refund as store credit: ${fee(credit, "return fee")}</li>\n</ul>`;
}

function returnShipping(f: Fill): string {
  switch (f.d.returnShippingPaidBy) {
    case "customer":
      return f.ar ? "يتحمّل العميل تكلفة شحن الإرجاع." : "Return shipping is paid by the customer.";
    case "store":
      return f.ar ? "نتحمّل نحن تكلفة شحن الإرجاع." : "We pay for return shipping.";
    case "store_if_faulty":
      return f.ar
        ? "نتحمّل تكلفة شحن الإرجاع إذا كان المنتج تالفًا أو معيبًا أو غير المطلوب، وفي غير ذلك يتحمّلها العميل."
        : "We pay for return shipping when the item is damaged, defective or not what you ordered; otherwise it is paid by the customer.";
    default:
      return placeholder(f.ar ? "من يتحمّل تكلفة شحن الإرجاع" : "who pays return shipping");
  }
}

function exchangesText(f: Fill): string {
  switch (f.d.exchanges) {
    case "yes":
      return f.ar
        ? `يمكن استبدال المنتج بمقاس أو لون أو منتج آخر خلال مدة الإرجاع نفسها. ولطلب الاستبدال يُرجى التواصل معنا على ${f.mail}.`
        : `You can exchange an item for a different size, shade or product within the same return window. To arrange an exchange, contact us at ${f.mail}.`;
    case "no":
      return f.ar
        ? "لا نوفّر الاستبدال. وللحصول على منتج مختلف يمكن إرجاع المنتج الحالي، ثم إنشاء طلب جديد بعد قبول الإرجاع."
        : "We don't offer exchanges. To get a different item, return the one you have and, once the return is accepted, place a new order.";
    default:
      return placeholder(f.ar ? "هل يتوفّر الاستبدال؟" : "Do you offer exchanges?");
  }
}

function finalSaleText(f: Fill): string {
  switch (f.d.finalSaleReturnable) {
    case "yes":
      return f.ar ? "يمكن إرجاع المنتجات المشتراة بتخفيض نهائي مثل أي منتج آخر." : "Items bought on final sale can be returned like any other item.";
    case "no":
      return f.ar ? "لا يمكن إرجاع المنتجات المشتراة بتخفيض نهائي أو استبدالها." : "Items bought on final sale can't be returned or exchanged.";
    default:
      return placeholder(f.ar ? "هل يمكن إرجاع منتجات التخفيض النهائي؟" : "Can final-sale items be returned?");
  }
}

function governingLaw(f: Fill): string {
  const law = f.d.governingLaw ? esc(f.d.governingLaw) : placeholder(f.ar ? "الدولة" : "country");
  return f.ar ? `تخضع هذه الشروط لقوانين ${law}.` : `These terms are governed by the laws of ${law}.`;
}

const EN: Record<PolicyKey, (f: Fill) => string> = {
  refund: (f) => `
<p>We want you to be happy with your order from ${f.name}. If something isn't right, this policy explains how returns and refunds work.</p>
<h2>Returns</h2>
<p>You can ask to return an item within ${num(f.d.returnWindowDays, "number")} days of receiving it. The item must be unused, in the condition you received it, and in its original packaging, with the receipt or proof of purchase.</p>
<p>To start a return, contact us at ${f.mail}. We will tell you how and where to send the item. Items sent back without first asking for a return can't be accepted.</p>
<h2>Items that can't be returned</h2>
<p>${finalSaleText(f)}</p>
<p>${placeholder("List any other items that can't be returned, for example perishable goods, personal care products once opened, or gift cards.")}</p>
<h2>Damaged or wrong items</h2>
<p>Please check your order when it arrives. If an item is damaged, defective or not what you ordered, contact us right away so we can make it right.</p>
<h2>Exchanges</h2>
<p>${exchangesText(f)}</p>
<h2>Return shipping and fees</h2>
<p>${returnShipping(f)}</p>
<p>Return fee, by how the refund is paid:</p>
${returnFees(f)}
<h2>Refunds</h2>
<p>Once we receive and inspect your return, we will tell you whether the refund is approved. Approved refunds are paid within ${num(f.d.refundDays, "number")} business days.</p>
<p>Questions about a return: ${f.mail}.</p>`,
  shipping_policy: (f) => `
<p>This policy explains how ${f.name} ships orders.</p>
<h2>Processing time</h2>
<p>Orders are prepared within ${placeholder("number")} business days. Orders placed on weekends or public holidays are prepared on the next business day.</p>
<h2>Delivery areas and fees</h2>
${zonesList(f)}
<p>${deliveryTime(f)}</p>
<h2>Shipping costs</h2>
<p>Shipping costs are calculated and shown at checkout before you pay. ${freeShipping(f)}</p>
<h2>Tracking</h2>
<p>When your order ships, we will send you its tracking details.</p>
<h2>Problems with delivery</h2>
<p>If your order is late, lost or arrives damaged, contact us at ${f.mail} and we will help.</p>`,
  privacy: (f) => `
<p>This privacy policy describes how ${f.legal} ("we") collects, uses and shares your personal information when you visit or make a purchase from ${f.name}.</p>
<h2>Information we collect</h2>
<ul>
<li>Information you give us: your name, phone number, email address, delivery address and order details.</li>
<li>Information collected automatically: your device, browser, pages viewed and how you reached the store, through cookies and similar technologies.</li>
</ul>
<h2>How we use it</h2>
<ul>
<li>To process and deliver your orders and to contact you about them.</li>
<li>To provide customer support.</li>
<li>To improve the store and, where you agree, to send you offers and news.</li>
<li>To prevent fraud and to meet our legal obligations.</li>
</ul>
<h2>Sharing</h2>
<p>We share your information only with the service providers who help us run the store (for example payment, delivery and hosting providers), and when the law requires it. We do not sell your personal information.</p>
<h2>Your rights</h2>
<p>You can ask to see, correct or delete the personal information we hold about you by contacting us at ${f.mail}.</p>
<h2>Retention</h2>
<p>We keep order information for as long as we need it for our records, unless you ask us to delete it and the law allows it.</p>
<h2>Changes</h2>
<p>We may update this policy from time to time. The latest version is always on this page.</p>
<h2>Contact</h2>
<p>Questions about your privacy: ${f.mail}.</p>`,
  terms: (f) => `
<h2>Overview</h2>
<p>This website is operated by ${f.legal}${f.addressText ? `, ${f.addressText}` : ""}. By visiting the store or buying from it, you agree to these terms of service.</p>
<h2>Online store</h2>
<p>You must be of legal age where you live to order from the store, or have the permission of a parent or guardian. You may not use the store for any unlawful purpose.</p>
<h2>Products and prices</h2>
<p>We try to describe and show products as accurately as possible. Prices and availability may change without notice. We may refuse or cancel an order, for example when a product is out of stock or a price was shown in error; if you have already paid, we will refund you.</p>
<h2>Orders and payment</h2>
<p>You agree to give accurate and complete information when you order. ${paymentText(f)}</p>
<h2>Returns and refunds</h2>
<p>Returns and refunds follow our refund policy.</p>
<h2>Limitation of liability</h2>
<p>To the extent the law allows, we are not liable for indirect or consequential losses from using the store or its products.</p>
<h2>Governing law</h2>
<p>${governingLaw(f)}</p>
<h2>Changes to these terms</h2>
<p>We may update these terms. The latest version is always on this page.</p>
<h2>Contact</h2>
<p>Questions about these terms: ${f.mail}.</p>`,
  contact: (f) => `
<p>${f.legal}</p>
${f.contactList}`,
};

// Arabic: gender-neutral throughout (verbal nouns and "يمكن" instead of a
// masculine or feminine command), the same rule the AI follows.
const AR: Record<PolicyKey, (f: Fill) => string> = {
  refund: (f) => `
<p>رضاكم عن طلبكم من ${f.name} يهمّنا. توضّح هذه السياسة طريقة الإرجاع واسترداد المبلغ إذا لم يكن الطلب كما هو متوقَّع.</p>
<h2>الإرجاع</h2>
<p>يمكن طلب إرجاع المنتج خلال ${num(f.d.returnWindowDays, "عدد")} يومًا من استلامه، على أن يكون غير مستخدَم وبالحالة التي وصل بها وفي تغليفه الأصلي، مع إيصال الشراء أو ما يثبته.</p>
<p>لبدء الإرجاع يُرجى التواصل معنا على ${f.mail}، وسنوضّح طريقة إرسال المنتج ومكانه. لا يمكن قبول منتج يُرسَل دون طلب إرجاع مسبق.</p>
<h2>منتجات لا يمكن إرجاعها</h2>
<p>${finalSaleText(f)}</p>
<p>${placeholder("ذِكر المنتجات الأخرى التي لا يمكن إرجاعها، مثل المنتجات القابلة للتلف أو منتجات العناية الشخصية بعد فتحها أو بطاقات الهدايا.")}</p>
<h2>منتج تالف أو غير مطابق</h2>
<p>يُرجى فحص الطلب عند استلامه. وفي حال وصول منتج تالف أو معيب أو غير المطلوب، يُرجى التواصل معنا فورًا لحل المشكلة.</p>
<h2>الاستبدال</h2>
<p>${exchangesText(f)}</p>
<h2>شحن الإرجاع ورسومه</h2>
<p>${returnShipping(f)}</p>
<p>رسوم الإرجاع حسب طريقة استرداد المبلغ:</p>
${returnFees(f)}
<h2>استرداد المبلغ</h2>
<p>بعد استلام المنتج المُرجَع وفحصه، سنبلغكم بقبول الاسترداد أو رفضه. ويُدفع المبلغ المقبول خلال ${num(f.d.refundDays, "عدد")} أيام عمل.</p>
<p>للاستفسار عن الإرجاع: ${f.mail}.</p>`,
  shipping_policy: (f) => `
<p>توضّح هذه السياسة طريقة شحن الطلبات من ${f.name}.</p>
<h2>مدة التجهيز</h2>
<p>تُجهَّز الطلبات خلال ${placeholder("عدد")} أيام عمل. والطلبات التي تصل في عطلة نهاية الأسبوع أو العطلات الرسمية تُجهَّز في يوم العمل التالي.</p>
<h2>مناطق التوصيل ورسومه</h2>
${zonesList(f)}
<p>${deliveryTime(f)}</p>
<h2>تكلفة الشحن</h2>
<p>تُحسب تكلفة الشحن وتظهر في صفحة إتمام الطلب قبل الدفع. ${freeShipping(f)}</p>
<h2>تتبّع الطلب</h2>
<p>عند شحن الطلب نرسل بيانات تتبّعه.</p>
<h2>مشكلات التوصيل</h2>
<p>في حال تأخّر الطلب أو فقدانه أو وصوله تالفًا، يُرجى التواصل معنا على ${f.mail} وسنساعد في حل المشكلة.</p>`,
  privacy: (f) => `
<p>توضّح سياسة الخصوصية هذه كيف يجمع ${f.legal} («نحن») البيانات الشخصية ويستخدمها ويشاركها عند زيارة ${f.name} أو الشراء منه.</p>
<h2>البيانات التي نجمعها</h2>
<ul>
<li>بيانات تُقدَّم لنا مباشرةً: الاسم ورقم الهاتف والبريد الإلكتروني وعنوان التوصيل وتفاصيل الطلب.</li>
<li>بيانات تُجمع تلقائيًا: نوع الجهاز والمتصفح والصفحات التي تمت زيارتها وطريقة الوصول إلى المتجر، عبر ملفات تعريف الارتباط والتقنيات المشابهة.</li>
</ul>
<h2>استخدام البيانات</h2>
<ul>
<li>تنفيذ الطلبات وتوصيلها والتواصل بشأنها.</li>
<li>تقديم خدمة العملاء.</li>
<li>تحسين المتجر، وإرسال العروض والأخبار عند الموافقة على ذلك.</li>
<li>منع الاحتيال والالتزام بالمتطلبات القانونية.</li>
</ul>
<h2>مشاركة البيانات</h2>
<p>لا نشارك البيانات إلا مع مقدّمي الخدمات الذين يساعدوننا في تشغيل المتجر (مثل الدفع والتوصيل والاستضافة)، وعندما يفرض القانون ذلك. ولا نبيع البيانات الشخصية.</p>
<h2>الحقوق</h2>
<p>يمكن طلب الاطلاع على البيانات الشخصية المحفوظة لدينا أو تصحيحها أو حذفها بالتواصل معنا على ${f.mail}.</p>
<h2>مدة الاحتفاظ</h2>
<p>نحتفظ ببيانات الطلبات طوال المدة اللازمة لسجلاتنا، ما لم يُطلب حذفها ويسمح القانون بذلك.</p>
<h2>التعديلات</h2>
<p>قد نحدّث هذه السياسة من وقت لآخر، وأحدث نسخة منها متاحة دائمًا في هذه الصفحة.</p>
<h2>التواصل</h2>
<p>للاستفسار عن الخصوصية: ${f.mail}.</p>`,
  terms: (f) => `
<h2>نظرة عامة</h2>
<p>يدير هذا الموقع ${f.legal}${f.addressText ? `، ${f.addressText}` : ""}. وتعني زيارة المتجر أو الشراء منه الموافقة على شروط الخدمة هذه.</p>
<h2>المتجر الإلكتروني</h2>
<p>يُشترط بلوغ السن القانونية في مكان الإقامة للطلب من المتجر، أو الحصول على إذن ولي الأمر. ولا يجوز استخدام المتجر لأي غرض غير قانوني.</p>
<h2>المنتجات والأسعار</h2>
<p>نحرص على وصف المنتجات وعرضها بأكبر قدر من الدقة. وقد تتغيّر الأسعار والتوفّر دون إشعار مسبق. ويحق لنا رفض الطلب أو إلغاؤه، مثلًا عند نفاد المنتج أو ظهور سعر خاطئ، ويُعاد المبلغ إذا كان قد دُفع.</p>
<h2>الطلبات والدفع</h2>
<p>يلزم تقديم بيانات صحيحة وكاملة عند الطلب. ${paymentText(f)}</p>
<h2>الإرجاع والاسترداد</h2>
<p>يخضع الإرجاع واسترداد المبلغ لسياسة الاسترجاع الخاصة بنا.</p>
<h2>حدود المسؤولية</h2>
<p>في الحدود التي يسمح بها القانون، لا نتحمّل المسؤولية عن الخسائر غير المباشرة الناتجة عن استخدام المتجر أو منتجاته.</p>
<h2>القانون الواجب التطبيق</h2>
<p>${governingLaw(f)}</p>
<h2>تعديل الشروط</h2>
<p>قد نحدّث هذه الشروط، وأحدث نسخة منها متاحة دائمًا في هذه الصفحة.</p>
<h2>التواصل</h2>
<p>للاستفسار عن هذه الشروط: ${f.mail}.</p>`,
  contact: (f) => `
<p>${f.legal}</p>
${f.contactList}`,
};

// ---- the storefront ---------------------------------------------------------------------

/** Shopify's policy object: title, body (HTML), url (and handle, id). */
export type PolicyDrop = { id: string; handle: string; title: string; body: string; url: string };

/** The filled policies in one language: its translation where there is one, else the source. */
export function policyDrops(source: Policies, translated: Partial<Record<PolicyKey, string>>, language: string, mount: string): PolicyDrop[] {
  const base = String(mount ?? "").replace(/\/$/, "");
  return filledPolicies(source).map((d) => {
    const t = translated[d.key];
    return {
      id: d.handle,
      handle: d.handle,
      title: policyTitle(d, language),
      // [placeholders] keep their text on the storefront, without the editor's highlight.
      body: unmarkPlaceholders(t && !isEmptyPolicy(t) ? t : source[d.key]),
      url: `${base}/policies/${d.handle}`,
    };
  });
}

/** The shop object's policy properties: shop.refund_policy … (nil when empty) and shop.policies. */
export function liquidShopPolicies(drops: PolicyDrop[]): Record<string, unknown> {
  const out: Record<string, unknown> = { policies: drops };
  for (const d of POLICIES) if (d.liquid) out[d.liquid] = drops.find((p) => p.handle === d.handle) ?? null;
  return out;
}

/**
 * The storefront route for /policies/<handle>: the policy's page inside the
 * theme layout, or null (a 404) for an unknown handle or an empty policy.
 */
export function policyRoute(drops: PolicyDrop[], handle: string, query: Record<string, string>, page: number) {
  const def = policyByHandle(handle);
  const drop = def && drops.find((d) => d.handle === def.handle);
  if (!drop || isEmptyPolicy(drop.body)) return null;
  return {
    type: "policy" as const,
    path: `/policies/${drop.handle}`,
    query,
    page,
    pageTitle: drop.title,
    pageBody: policyPageHtml(drop),
  };
}

/** The policy page's body inside the theme layout, with Shopify's own markup and classes. */
export function policyPageHtml(drop: PolicyDrop): string {
  return (
    `<style>.shopify-policy__container{max-width:65ch;margin:0 auto;padding:2.5rem 1rem 4rem}` +
    `.shopify-policy__title{text-align:center;margin-bottom:2rem}.shopify-policy__body .rte>*+*{margin-top:1em}` +
    `.shopify-policy__body ul,.shopify-policy__body ol{padding-inline-start:1.5em}</style>` +
    `<div class="shopify-policy__container"><div class="shopify-policy__title"><h1>${esc(drop.title)}</h1></div>` +
    `<div class="shopify-policy__body"><div class="rte">${drop.body}</div></div></div>`
  );
}
