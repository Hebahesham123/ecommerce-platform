// The storefront's own words: the text the platform itself prints around a
// theme (page titles, the built-in 404 / search / cart pages a theme without
// those templates falls back to). They are `t` keys like any theme text, so a
// theme's locale file or a translation saved in Translate & Adapt wins; these
// are only the last word before the raw key, in the shopper's language.
//
// Arabic is gender-neutral: nouns and verbal nouns, never a command
// («كل المنتجات», «متابعة التسوق»), as ai-copy-rules asks of every string.

/** A plain string, or plural forms keyed by CLDR category (zero/one/two/few/many/other). */
export type StorefrontText = string | Partial<Record<"zero" | "one" | "two" | "few" | "many" | "other", string>>;

export const STOREFRONT_TEXT: Record<"en" | "ar", Record<string, StorefrontText>> = {
  en: {
    "templates.search.title": "Search",
    "general.search.search": "Search",
    "templates.search.results_with_count": { zero: "No results", one: "{{ count }} result", other: "{{ count }} results" },
    "templates.cart.cart": "Cart",
    "sections.cart.title": "Your cart",
    "sections.cart.empty": "Your cart is empty",
    "sections.cart.subtotal": "Subtotal",
    "sections.cart.update": "Update",
    "sections.cart.checkout": "Check out",
    "general.continue_shopping": "Continue shopping",
    "templates.404.title": "Page not found",
    "templates.404.not_found_text": "This page does not exist.",
    "templates.404.all_products": "All products",
    "templates.list_collections.title": "Collections",
    "templates.collection.products_count": { zero: "No products", one: "{{ count }} product", other: "{{ count }} products" },
    "products.product.add_to_cart": "Add to cart",
    "products.product.sold_out": "Sold out",
    "products.product.buy_it_now": "Buy it now",
    "products.product.only_left_in_stock": { one: "Only {{ count }} left in stock", other: "Only {{ count }} left in stock" },
  },
  ar: {
    "templates.search.title": "البحث",
    "general.search.search": "بحث",
    "templates.search.results_with_count": {
      zero: "لا توجد نتائج",
      one: "نتيجة واحدة",
      two: "نتيجتان",
      few: "{{ count }} نتائج",
      many: "{{ count }} نتيجة",
      other: "{{ count }} نتيجة",
    },
    "templates.cart.cart": "السلة",
    "sections.cart.title": "سلة التسوق",
    "sections.cart.empty": "سلة التسوق فارغة",
    "sections.cart.subtotal": "المجموع الفرعي",
    "sections.cart.update": "تحديث",
    "sections.cart.checkout": "إتمام الشراء",
    "general.continue_shopping": "متابعة التسوق",
    "templates.404.title": "الصفحة غير موجودة",
    "templates.404.not_found_text": "هذه الصفحة غير موجودة.",
    "templates.404.all_products": "كل المنتجات",
    "templates.list_collections.title": "المجموعات",
    "templates.collection.products_count": {
      zero: "لا توجد منتجات",
      one: "منتج واحد",
      two: "منتجان",
      few: "{{ count }} منتجات",
      many: "{{ count }} منتجًا",
      other: "{{ count }} منتج",
    },
    "products.product.add_to_cart": "إضافة إلى السلة",
    "products.product.sold_out": "نفدت الكمية",
    "products.product.buy_it_now": "الشراء الآن",
    "products.product.only_left_in_stock": { one: "الكمية المتاحة: قطعة واحدة فقط", two: "الكمية المتاحة: قطعتان فقط", other: "الكمية المتاحة: {{ count }} فقط" },
  },
};

/** The platform's own text for `key` in `language` (its base language), if it has one. */
export function storefrontText(language: string, key: string): StorefrontText | undefined {
  const base = String(language || "").toLowerCase().split("-")[0];
  return (STOREFRONT_TEXT as Record<string, Record<string, StorefrontText>>)[base]?.[key];
}

/**
 * The plural forms to try for `count` in `language`, best first, as Shopify
 * does: "zero" for 0 when the text has it, then the language's own CLDR
 * category (Arabic: zero/one/two/few/many/other), then "one" for 1, then
 * "other".
 */
export function pluralCandidates(language: string, count: number): string[] {
  const out: string[] = [];
  if (count === 0) out.push("zero");
  try {
    out.push(new Intl.PluralRules(language || "en").select(count));
  } catch {
    // An unknown language code: English rules.
    out.push(count === 1 ? "one" : "other");
  }
  if (count === 1) out.push("one");
  out.push("other");
  return [...new Set(out)];
}

/** Pick the plural form for `count` from a forms object (undefined when none fits). */
export function pickPlural(forms: Record<string, unknown>, language: string, count: number): string | undefined {
  for (const f of pluralCandidates(language, count)) {
    if (typeof forms[f] === "string") return forms[f] as string;
  }
  return undefined;
}
