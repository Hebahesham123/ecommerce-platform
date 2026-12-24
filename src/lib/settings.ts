import type { Lang } from "./i18n";

export type Bi = { ar: string; en: string };
export const tr = (b: Bi, lang: Lang) => b[lang];

export type FieldType =
  | "text" | "email" | "tel" | "number" | "textarea" | "select" | "toggle";

export type Field = {
  key: string;
  label: Bi;
  type: FieldType;
  options?: { value: string; label: Bi }[];
  placeholder?: string;
  help?: Bi;
  half?: boolean; // render half-width
};

export type ListSpec = {
  key: string;
  label: Bi;
  addLabel: Bi;
  itemFields: Field[];
};

export type Section = {
  key: string;
  label: Bi;
  desc: Bi;
  icon: string; // maps to an icon component
  fields?: Field[];
  lists?: ListSpec[];
  /**
   * Where this card goes when the settings row is not the place the answer
   * lives. Locations are the one case: they are real rows in the `locations`
   * table, with a code, a governorate and a default flag, edited on their own
   * screen and read by inventory. Keeping a second list of names and
   * addresses in this JSON gave the merchant two places to type a warehouse
   * into, only one of which anything read.
   */
  href?: string;
};

const sel = (...pairs: [string, string, string][]) =>
  pairs.map(([value, ar, en]) => ({ value, label: { ar, en } }));

export const SECTIONS: Section[] = [
  {
    key: "general",
    label: { ar: "عام", en: "General" },
    desc: { ar: "تفاصيل المتجر والعنوان والعملة", en: "Store details, address & currency" },
    icon: "settings",
    fields: [
      { key: "store_name", label: { ar: "اسم المتجر", en: "Store name" }, type: "text", half: true },
      { key: "legal_name", label: { ar: "الاسم القانوني", en: "Legal business name" }, type: "text", half: true },
      { key: "store_email", label: { ar: "بريد المتجر", en: "Store email" }, type: "email", half: true },
      { key: "store_phone", label: { ar: "هاتف المتجر", en: "Store phone" }, type: "tel", half: true },
      { key: "store_whatsapp", label: { ar: "رقم واتساب المتجر", en: "Store WhatsApp number" }, type: "tel", half: true },
      { key: "address1", label: { ar: "العنوان", en: "Address" }, type: "text" },
      { key: "city", label: { ar: "المدينة", en: "City" }, type: "text", half: true },
      { key: "governorate", label: { ar: "المحافظة", en: "Governorate / State" }, type: "text", half: true },
      { key: "zip", label: { ar: "الرمز البريدي", en: "ZIP / Postal code" }, type: "text", half: true },
      { key: "country", label: { ar: "الدولة", en: "Country" }, type: "text", half: true },
      { key: "currency", label: { ar: "العملة", en: "Store currency" }, type: "select", half: true,
        options: sel(["EGP","جنيه مصري","EGP — Egyptian Pound"],["USD","دولار","USD — US Dollar"],["EUR","يورو","EUR — Euro"],["SAR","ريال","SAR — Saudi Riyal"],["AED","درهم","AED — UAE Dirham"]) },
      { key: "timezone", label: { ar: "المنطقة الزمنية", en: "Timezone" }, type: "select", half: true,
        options: sel(["Africa/Cairo","القاهرة (GMT+2)","(GMT+2) Cairo"],["Asia/Riyadh","الرياض (GMT+3)","(GMT+3) Riyadh"],["Asia/Dubai","دبي (GMT+4)","(GMT+4) Dubai"],["UTC","UTC","UTC"]) },
      { key: "unit_system", label: { ar: "نظام الوحدات", en: "Unit system" }, type: "select", half: true,
        options: sel(["metric","متري","Metric"],["imperial","إمبراطوري","Imperial"]) },
      { key: "weight_unit", label: { ar: "وحدة الوزن", en: "Default weight unit" }, type: "select", half: true,
        options: sel(["kg","كجم","Kilograms (kg)"],["g","جم","Grams (g)"],["lb","رطل","Pounds (lb)"]) },
      { key: "order_prefix", label: { ar: "بادئة رقم الطلب", en: "Order ID prefix" }, type: "text", half: true, placeholder: "#" },
      { key: "order_suffix", label: { ar: "لاحقة رقم الطلب", en: "Order ID suffix" }, type: "text", half: true },
    ],
  },
  {
    key: "plan",
    label: { ar: "الخطة", en: "Plan" },
    desc: { ar: "خطة الاشتراك والحالة", en: "Subscription plan & status" },
    icon: "overview",
    fields: [
      { key: "plan_name", label: { ar: "الخطة الحالية", en: "Current plan" }, type: "select", half: true,
        options: sel(["basic","أساسية","Basic"],["shopify","شوبيفاي","Shopify"],["advanced","متقدمة","Advanced"],["plus","بلس","Plus"]) },
      { key: "status", label: { ar: "الحالة", en: "Status" }, type: "select", half: true,
        options: sel(["active","نشطة","Active"],["trial","تجريبية","Trial"],["paused","موقوفة","Paused"]) },
      { key: "trial_ends", label: { ar: "انتهاء التجربة", en: "Trial ends" }, type: "text", half: true, placeholder: "YYYY-MM-DD" },
    ],
  },
  {
    key: "billing",
    label: { ar: "الفوترة", en: "Billing" },
    desc: { ar: "معلومات الدفع والفواتير", en: "Payment method & invoices" },
    icon: "cash",
    fields: [
      { key: "billing_email", label: { ar: "بريد الفوترة", en: "Billing email" }, type: "email", half: true },
      { key: "tax_id", label: { ar: "الرقم الضريبي", en: "Tax ID" }, type: "text", half: true },
      { key: "payment_method", label: { ar: "طريقة الدفع", en: "Payment method" }, type: "text" },
      { key: "billing_address", label: { ar: "عنوان الفوترة", en: "Billing address" }, type: "textarea" },
    ],
  },
  /*
   * Users is a screen of its own now, not a list in this JSON.
   *
   * It used to be three fields saved into store_settings: a name, an email and
   * a role. That could not be a sign-in — there was no username, no password
   * and no permissions — so a member added here was a note to the owner rather
   * than an account, and the dashboard still had exactly one login. The real
   * thing lives in app_users (migration 0103) and is edited at the href below,
   * the same way Locations are.
   *
   * The "Require two-factor authentication" toggle is gone with it. It saved a
   * boolean that nothing anywhere read: no second factor was ever asked for,
   * on or off. A switch that does nothing is worse than a missing feature,
   * because it reads as a protection that is already in place.
   */
  {
    key: "users",
    label: { ar: "المستخدمون والصلاحيات", en: "Users and permissions" },
    desc: { ar: "من يدخل لوحة التحكم وأي أقسام يشوف", en: "Who can sign in, and which sections they see" },
    icon: "customers",
    href: "/settings/users",
  },
  {
    key: "payments",
    label: { ar: "المدفوعات", en: "Payments" },
    desc: {
      ar: "ما يُعرض على العميلة في صفحة الدفع — على الموقع وفي التطبيق",
      en: "What a shopper is offered at checkout, on the website and in the app",
    },
    icon: "cash",
    fields: [
      { key: "cod_enabled", label: { ar: "الدفع عند الاستلام", en: "Cash on delivery (COD)" }, type: "toggle" },
      { key: "cod_fee", label: { ar: "رسوم الدفع عند الاستلام", en: "COD fee" }, type: "number", half: true },
      { key: "card_enabled", label: { ar: "الدفع بالبطاقة عند الاستلام (ماكينة المندوب)", en: "Card on delivery (courier's card machine)" }, type: "toggle" },
      { key: "wallet_enabled", label: { ar: "المحافظ الإلكترونية", en: "Wallets (InstaPay / Vodafone Cash)" }, type: "toggle" },
      { key: "capture", label: { ar: "تحصيل الدفع", en: "Payment capture" }, type: "select", half: true,
        options: sel(["automatic","تلقائي","Automatic"],["manual","يدوي","Manual"]) },
    ],
    lists: [
      // What both checkouts offer. Leave it empty and they show the store's
      // own set: cash on delivery, ValU, Sympl and Halan.
      { key: "methods", label: { ar: "طرق الدفع في صفحة الدفع — لو فاضية تظهر القائمة الافتراضية (كاش، ڤاليو، سيمبل، حالًا…)", en: "Methods offered at checkout — when empty, the default list shows (COD, ValU, Sympl, Halan…)" }, addLabel: { ar: "إضافة طريقة", en: "Add a method" },
        itemFields: [
          { key: "name", label: { ar: "الاسم (إنجليزي)", en: "Name (English)" }, type: "text", half: true },
          { key: "name_ar", label: { ar: "الاسم (عربي)", en: "Name (Arabic)" }, type: "text", half: true },
          { key: "kind", label: { ar: "النوع", en: "Kind" }, type: "select", half: true,
            options: sel(
              ["cod","عند الاستلام","Cash on delivery"],
              ["instalment","تقسيط","Instalments (arranged after the order)"],
              ["wallet","محفظة","Wallet (arranged after the order)"],
              ["transfer","تحويل","Bank transfer (arranged after the order)"],
            ) },
          { key: "logo", label: { ar: "رابط الشعار", en: "Logo URL" }, type: "text", half: true },
          { key: "note", label: { ar: "الشرح (إنجليزي)", en: "What the shopper is told (English)" }, type: "text" },
          { key: "note_ar", label: { ar: "الشرح (عربي)", en: "What the shopper is told (Arabic)" }, type: "text" },
        ] },
    ],
  },
  {
    key: "checkout",
    label: { ar: "الدفع (Checkout)", en: "Checkout" },
    desc: { ar: "إعدادات صفحة الدفع وحسابات العملاء", en: "Checkout & customer accounts" },
    icon: "orders",
    fields: [
      { key: "customer_accounts", label: { ar: "حسابات العملاء", en: "Customer accounts" }, type: "select", half: true,
        options: sel(["disabled","معطّلة","Don't use accounts"],["optional","اختيارية","Optional"],["required","إلزامية","Required"]) },
      { key: "require_phone", label: { ar: "طلب رقم الهاتف", en: "Require phone number at checkout" }, type: "toggle" },
      { key: "marketing_opt_in", label: { ar: "الاشتراك التسويقي مُفعّل مسبقاً", en: "Pre-check marketing opt-in" }, type: "toggle" },
      { key: "tipping", label: { ar: "إظهار الإكرامية", en: "Show tipping options" }, type: "toggle" },
      { key: "abandoned_checkout", label: { ar: "إشعارات السلات المتروكة", en: "Send abandoned checkout emails" }, type: "toggle" },
      { key: "abandoned_delay", label: { ar: "مهلة السلة المتروكة", en: "Abandoned checkout delay" }, type: "select", half: true,
        options: sel(["1h","ساعة","1 hour"],["6h","٦ ساعات","6 hours"],["10h","١٠ ساعات","10 hours"],["24h","٢٤ ساعة","24 hours"]) },
    ],
  },
  {
    key: "shipping",
    label: { ar: "الشحن والتوصيل", en: "Shipping and delivery" },
    desc: { ar: "مناطق الشحن والأسعار", en: "Shipping zones & rates" },
    icon: "courier",
    fields: [
      { key: "free_shipping_enabled", label: { ar: "شحن مجاني فوق مبلغ", en: "Free shipping over a threshold" }, type: "toggle" },
      { key: "free_shipping_threshold", label: { ar: "حد الشحن المجاني", en: "Free shipping threshold" }, type: "number", half: true },
    ],
    lists: [
      { key: "zones", label: { ar: "مناطق الشحن", en: "Shipping zones" }, addLabel: { ar: "إضافة منطقة", en: "Add zone" },
        itemFields: [
          { key: "name", label: { ar: "اسم المنطقة", en: "Zone name" }, type: "text", half: true },
          { key: "areas", label: { ar: "المناطق/المحافظات", en: "Governorates / areas" }, type: "text", half: true },
          { key: "rate_name", label: { ar: "اسم التعريفة", en: "Rate name" }, type: "text", half: true },
          { key: "rate_price", label: { ar: "السعر", en: "Price" }, type: "number", half: true },
        ] },
    ],
  },
  {
    key: "taxes",
    label: { ar: "الضرائب", en: "Taxes and duties" },
    desc: { ar: "معدلات الضريبة حسب المنطقة", en: "Tax rates by region" },
    icon: "discount",
    fields: [
      { key: "prices_include_tax", label: { ar: "الأسعار تشمل الضريبة", en: "All prices include tax" }, type: "toggle" },
      { key: "tax_on_shipping", label: { ar: "احتساب الضريبة على الشحن", en: "Charge tax on shipping" }, type: "toggle" },
    ],
    lists: [
      { key: "regions", label: { ar: "معدلات الضريبة", en: "Tax regions" }, addLabel: { ar: "إضافة معدل", en: "Add rate" },
        itemFields: [
          { key: "region", label: { ar: "المنطقة", en: "Region" }, type: "text", half: true },
          { key: "rate", label: { ar: "النسبة %", en: "Rate %" }, type: "number", half: true },
        ] },
    ],
  },
  {
    key: "locations",
    label: { ar: "المواقع", en: "Locations" },
    desc: { ar: "مواقع المخزون والتنفيذ", en: "Inventory & fulfillment locations" },
    icon: "courier",
    // The locations themselves are rows in the `locations` table, which is
    // what inventory counts stock against. This card opens that screen rather
    // than offering a second, emptier copy of the same list.
    href: "/inventory/locations",
  },
  {
    key: "notifications",
    label: { ar: "الإشعارات", en: "Notifications" },
    desc: { ar: "إشعارات البريد للعملاء والفريق", en: "Customer & staff email notifications" },
    icon: "bell",
    fields: [
      { key: "sender_email", label: { ar: "بريد المُرسِل", en: "Sender email" }, type: "email" },
      { key: "auto_send", label: { ar: "الإرسال التلقائي لرسائل الطلبات إلى العملاء (بلغة كل طلب)", en: "Send order emails to customers automatically (in each order's language)" }, type: "toggle" },
      { key: "order_confirmation", label: { ar: "تأكيد الطلب", en: "Order confirmation" }, type: "toggle" },
      { key: "order_cancelled", label: { ar: "إلغاء الطلب", en: "Order cancelled" }, type: "toggle" },
      { key: "shipping_confirmation", label: { ar: "تأكيد الشحن", en: "Shipping confirmation" }, type: "toggle" },
      { key: "out_for_delivery", label: { ar: "خرج للتوصيل", en: "Out for delivery" }, type: "toggle" },
      { key: "delivered", label: { ar: "تم التسليم", en: "Delivered" }, type: "toggle" },
      { key: "refund_issued", label: { ar: "استرداد المبلغ", en: "Refund issued" }, type: "toggle" },
      { key: "return_update", label: { ar: "تحديثات الإرجاع", en: "Return updates" }, type: "toggle" },
      { key: "exchange_update", label: { ar: "تحديثات الاستبدال", en: "Exchange updates" }, type: "toggle" },
      { key: "low_stock", label: { ar: "تنبيه انخفاض المخزون", en: "Low stock alert" }, type: "toggle" },
      { key: "low_stock_threshold", label: { ar: "حد انخفاض المخزون", en: "Low stock threshold" }, type: "number", half: true },
    ],
  },
  {
    key: "markets",
    label: { ar: "الأسواق", en: "Markets" },
    desc: { ar: "البيع لدول ومناطق مختلفة", en: "Sell to different countries & regions" },
    icon: "globe",
    lists: [
      { key: "markets", label: { ar: "الأسواق", en: "Markets" }, addLabel: { ar: "إضافة سوق", en: "Add market" },
        itemFields: [
          { key: "name", label: { ar: "اسم السوق", en: "Market name" }, type: "text", half: true },
          { key: "countries", label: { ar: "الدول", en: "Countries" }, type: "text", half: true },
          { key: "currency", label: { ar: "العملة", en: "Currency" }, type: "text", half: true },
          { key: "status", label: { ar: "الحالة", en: "Status" }, type: "select", half: true,
            options: sel(["active","نشط","Active"],["draft","مسودة","Draft"]) },
        ] },
    ],
  },
  {
    key: "domains",
    label: { ar: "النطاقات", en: "Domains" },
    desc: { ar: "نطاقات المتجر و SSL", en: "Store domains & SSL" },
    icon: "globe",
    fields: [
      { key: "primary_domain", label: { ar: "النطاق الأساسي", en: "Primary domain" }, type: "text" },
    ],
    lists: [
      { key: "domains", label: { ar: "النطاقات", en: "Domains" }, addLabel: { ar: "إضافة نطاق", en: "Add domain" },
        itemFields: [
          { key: "domain", label: { ar: "النطاق", en: "Domain" }, type: "text", half: true },
          { key: "redirect", label: { ar: "توجيه للأساسي", en: "Redirect to primary" }, type: "toggle" },
        ] },
    ],
  },
  {
    key: "languages",
    label: { ar: "اللغات", en: "Languages" },
    desc: { ar: "لغات المتجر", en: "Store languages" },
    icon: "globe",
    // The languages are rows in store_locales (0095); this card opens that screen.
    href: "/settings/languages",
    fields: [
      { key: "default_language", label: { ar: "اللغة الافتراضية", en: "Default language" }, type: "select", half: true,
        options: sel(["ar","العربية","Arabic"],["en","الإنجليزية","English"]) },
    ],
    lists: [
      { key: "published", label: { ar: "اللغات المنشورة", en: "Published languages" }, addLabel: { ar: "إضافة لغة", en: "Add language" },
        itemFields: [
          { key: "language", label: { ar: "اللغة", en: "Language" }, type: "text", half: true },
          { key: "published", label: { ar: "منشورة", en: "Published" }, type: "toggle" },
        ] },
    ],
  },
  {
    key: "policies",
    label: { ar: "السياسات", en: "Policies" },
    desc: { ar: "سياسات المتجر القانونية", en: "Legal store policies" },
    icon: "content",
    // Rich text per policy, templates and translations: its own screen
    // (shop-policies). The data stays in store_settings data.policies.
    href: "/settings/policies",
    fields: [],
  },
  {
    key: "gift_cards",
    label: { ar: "بطاقات الهدايا", en: "Gift cards" },
    desc: { ar: "إعدادات بطاقات الهدايا", en: "Gift card settings" },
    icon: "discount",
    fields: [
      { key: "enabled", label: { ar: "تفعيل بطاقات الهدايا", en: "Enable gift cards" }, type: "toggle" },
      { key: "default_value", label: { ar: "القيمة الافتراضية", en: "Default value" }, type: "number", half: true },
      { key: "expiry", label: { ar: "الصلاحية", en: "Expiry" }, type: "select", half: true,
        options: sel(["never","لا تنتهي","Never"],["1y","سنة","1 year"],["2y","سنتان","2 years"],["5y","٥ سنوات","5 years"]) },
    ],
  },
];

export function getSection(key: string): Section | undefined {
  return SECTIONS.find((s) => s.key === key);
}
