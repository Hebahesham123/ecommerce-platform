import type { DictKey } from "./i18n";
import { tone } from "./data";

/**
 * Collections, the way Shopify has them.
 *
 * A collection is MANUAL (the merchant picks the products and their order) or
 * AUTOMATED ("smart"): a list of conditions, and products must match all of
 * them or any one of them. Conditions read the same fields Shopify offers —
 * title, type, category, vendor, tag, and the variant's price, compare-at
 * price, stock and title — with the same relations (is equal to, contains,
 * starts with, greater than, is empty…), compared case-insensitively.
 *
 * The three older rule types (one category / vendor / tag, matching any of
 * several comma-separated values) are still understood when read, as the
 * conditions they always meant, so a row the 0082 migration has not reached
 * behaves exactly as it did. Saving writes the new shape.
 *
 * One matcher for every caller: the dashboard preview, the shop, the app,
 * lives and discounts all ask `matchesCollection`, so a collection can never
 * hold one set of products on the screen and another at the till.
 */

/** How a collection decides which products belong to it. */
export type CollectionRuleType = "manual" | "smart" | "category" | "vendor" | "tag";

export type RuleColumn =
  | "title"
  | "type"
  | "category"
  | "vendor"
  | "tag"
  | "variant_title"
  | "variant_price"
  | "variant_compare_at_price"
  | "variant_inventory";

export type RuleRelation =
  | "equals"
  | "not_equals"
  | "starts_with"
  | "ends_with"
  | "contains"
  | "not_contains"
  | "greater_than"
  | "less_than"
  | "is_set"
  | "is_not_set";

export type CollectionRule = { column: RuleColumn; relation: RuleRelation; condition: string };

/** Shopify's collection sort orders, with their own values. */
export type ProductSort =
  | "manual"
  | "best-selling"
  | "title-ascending"
  | "title-descending"
  | "price-descending"
  | "price-ascending"
  | "created-descending"
  | "created-ascending";

/** One product inside a manual collection (see 0010_collections.sql). */
export type CollectionMember = {
  itemId: string | null; // representative inventory_items.id
  productName: string;
  position: number;
};

export type Collection = {
  id: string;
  title: string;
  handle: string;
  description: string | null;
  imageUrl: string | null;
  isPublished: boolean;
  sortOrder: number;
  ruleType: CollectionRuleType;
  /** Legacy single-rule value. Read for old rows only; never written now. */
  ruleValue: string | null;
  rules: CollectionRule[];
  /** true = a product matching ANY condition; false = it must match ALL. */
  disjunctive: boolean;
  productsSort: ProductSort;
  products: CollectionMember[];
  createdAt: string;
  updatedAt: string;
};

export const ruleTypeKey: Record<CollectionRuleType, DictKey> = {
  manual: "coll_rule_manual",
  smart: "coll_rule_smart",
  category: "coll_rule_category",
  vendor: "coll_rule_vendor",
  tag: "coll_rule_tag",
};

export const publishedTone = {
  published: tone.green,
  hidden: tone.slate,
};

/** "all" is the built-in every-product collection the theme always gets. */
export const RESERVED_HANDLES = new Set(["all", "collections", "products", "cart", "search"]);

// ---- What can be asked ------------------------------------------------------
type Kind = "text" | "tag" | "number" | "compare";

export const RULE_COLUMNS: { column: RuleColumn; kind: Kind; en: string; ar: string }[] = [
  { column: "title", kind: "text", en: "Product title", ar: "اسم المنتج" },
  { column: "type", kind: "text", en: "Product type", ar: "نوع المنتج" },
  { column: "category", kind: "text", en: "Product category", ar: "فئة المنتج" },
  { column: "vendor", kind: "text", en: "Product vendor", ar: "المورّد" },
  { column: "tag", kind: "tag", en: "Product tag", ar: "الوسم" },
  { column: "variant_price", kind: "number", en: "Price", ar: "السعر" },
  { column: "variant_compare_at_price", kind: "compare", en: "Compare-at price", ar: "السعر قبل الخصم" },
  { column: "variant_inventory", kind: "number", en: "Inventory stock", ar: "المخزون" },
  { column: "variant_title", kind: "text", en: "Variant's title", ar: "اسم التنويعة" },
];

const RELATIONS_BY_KIND: Record<Kind, RuleRelation[]> = {
  text: ["equals", "not_equals", "starts_with", "ends_with", "contains", "not_contains"],
  tag: ["equals"],
  number: ["equals", "not_equals", "greater_than", "less_than"],
  compare: ["equals", "not_equals", "greater_than", "less_than", "is_set", "is_not_set"],
};

export const RELATION_LABELS: Record<RuleRelation, { en: string; ar: string }> = {
  equals: { en: "is equal to", ar: "يساوي" },
  not_equals: { en: "is not equal to", ar: "لا يساوي" },
  starts_with: { en: "starts with", ar: "يبدأ بـ" },
  ends_with: { en: "ends with", ar: "ينتهي بـ" },
  contains: { en: "contains", ar: "يحتوي على" },
  not_contains: { en: "does not contain", ar: "لا يحتوي على" },
  greater_than: { en: "is greater than", ar: "أكبر من" },
  less_than: { en: "is less than", ar: "أقل من" },
  is_set: { en: "is not empty", ar: "ليس فارغاً" },
  is_not_set: { en: "is empty", ar: "فارغ" },
};

export const PRODUCT_SORTS: { value: ProductSort; en: string; ar: string }[] = [
  { value: "best-selling", en: "Best selling", ar: "الأكثر مبيعاً" },
  { value: "title-ascending", en: "Product title A–Z", ar: "الاسم أ–ي" },
  { value: "title-descending", en: "Product title Z–A", ar: "الاسم ي–أ" },
  { value: "price-descending", en: "Highest price", ar: "الأعلى سعراً" },
  { value: "price-ascending", en: "Lowest price", ar: "الأقل سعراً" },
  { value: "created-descending", en: "Newest", ar: "الأحدث" },
  { value: "created-ascending", en: "Oldest", ar: "الأقدم" },
  { value: "manual", en: "Manually", ar: "يدوياً" },
];

const SORT_VALUES = new Set<string>(PRODUCT_SORTS.map((s) => s.value));
const COLUMN_KIND = new Map(RULE_COLUMNS.map((c) => [c.column, c.kind]));

export function isProductSort(v: unknown): v is ProductSort {
  return typeof v === "string" && SORT_VALUES.has(v);
}

export function relationsFor(column: RuleColumn): RuleRelation[] {
  return RELATIONS_BY_KIND[COLUMN_KIND.get(column) ?? "text"];
}

/** A condition whose relation needs no value ("is empty"). */
export function needsNoValue(relation: RuleRelation): boolean {
  return relation === "is_set" || relation === "is_not_set";
}

/** Drop anything unknown or half-filled, so a stored rule list is always usable. */
export function cleanRules(raw: unknown): CollectionRule[] {
  if (!Array.isArray(raw)) return [];
  const out: CollectionRule[] = [];
  for (const r of raw) {
    if (!r || typeof r !== "object") continue;
    const o = r as Record<string, unknown>;
    const column = String(o.column ?? "") as RuleColumn;
    const relation = String(o.relation ?? "") as RuleRelation;
    const condition = String(o.condition ?? "").trim();
    if (!COLUMN_KIND.has(column)) continue;
    if (!relationsFor(column).includes(relation)) continue;
    if (!condition && !needsNoValue(relation)) continue;
    out.push({ column, relation, condition });
  }
  return out;
}

// ---- Legacy single-rule collections -----------------------------------------
/**
 * A rule can name several values ("sale, new-in") and matches a product that
 * has ANY of them. Stored comma-separated. Kept for rows written before 0082.
 */
export function parseRuleValues(value: string | null | undefined): string[] {
  return String(value ?? "")
    .split(",")
    .map((v) => v.trim())
    .filter(Boolean);
}

export function serializeRuleValues(values: string[]): string {
  return [...new Set(values.map((v) => v.trim()).filter(Boolean))].join(", ");
}

/** The conditions a legacy rule always meant: equal to any of its values. */
export function legacyRules(
  ruleType: CollectionRuleType,
  ruleValue: string | null | undefined,
): CollectionRule[] {
  if (ruleType !== "category" && ruleType !== "vendor" && ruleType !== "tag") return [];
  return parseRuleValues(ruleValue).map((condition) => ({
    column: ruleType,
    relation: "equals" as const,
    condition,
  }));
}

/** The conditions to test, whichever shape the collection was stored in. */
export function effectiveConditions(c: {
  ruleType: CollectionRuleType;
  ruleValue?: string | null;
  rules?: CollectionRule[] | null;
  disjunctive?: boolean | null;
}): { rules: CollectionRule[]; disjunctive: boolean } | null {
  if (c.ruleType === "manual") return null;
  if (c.ruleType === "smart") return { rules: c.rules ?? [], disjunctive: Boolean(c.disjunctive) };
  return { rules: legacyRules(c.ruleType, c.ruleValue), disjunctive: true };
}

// ---- Matching ---------------------------------------------------------------
/**
 * The shape any product-ish record needs to be tested against conditions.
 * Kept minimal so the admin picker, the storefront and the discount engine can
 * each build it from what they already hold.
 */
export type MatchableVariant = {
  title?: string | null;
  price?: number | null;
  compareAt?: number | null;
  /** null when stock is not tracked: no stock condition can be true of it. */
  inventory?: number | null;
};

export type MatchableProduct = {
  title?: string | null;
  /** The type the shop shows: product_type, else the category. */
  productType?: string | null;
  category: string | null;
  vendor: string | null;
  tags: string[];
  variants?: MatchableVariant[];
};

const lc = (v: unknown) => String(v ?? "").trim().toLowerCase();

function textTest(value: string, relation: RuleRelation, condition: string): boolean {
  const v = lc(value);
  const c = lc(condition);
  switch (relation) {
    case "equals": return v === c;
    case "not_equals": return v !== c;
    case "starts_with": return v.startsWith(c);
    case "ends_with": return v.endsWith(c);
    case "contains": return v.includes(c);
    case "not_contains": return !v.includes(c);
    default: return false;
  }
}

function numberTest(value: number | null | undefined, relation: RuleRelation, condition: string): boolean {
  const has = value != null && Number.isFinite(value) && value > 0;
  if (relation === "is_set") return has;
  if (relation === "is_not_set") return !has;
  if (value == null || !Number.isFinite(value)) return false;
  const c = Number(condition);
  if (!Number.isFinite(c)) return false;
  // Money compared to the piastre, so 99.999 never reads as unequal to 100.
  const a = Math.round(value * 100);
  const b = Math.round(c * 100);
  switch (relation) {
    case "equals": return a === b;
    case "not_equals": return a !== b;
    case "greater_than": return a > b;
    case "less_than": return a < b;
    default: return false;
  }
}

/** Negative relations hold only if every variant agrees; positive ones if any does. */
const NEGATIVE = new Set<RuleRelation>(["not_equals", "not_contains", "is_not_set"]);

export function matchesCondition(p: MatchableProduct, r: CollectionRule): boolean {
  const variants = p.variants?.length ? p.variants : [{}];
  const overVariants = (test: (v: MatchableVariant) => boolean) =>
    NEGATIVE.has(r.relation) ? variants.every(test) : variants.some(test);

  switch (r.column) {
    case "title": return textTest(p.title ?? "", r.relation, r.condition);
    case "type": return textTest(p.productType ?? p.category ?? "", r.relation, r.condition);
    case "category": return textTest(p.category ?? "", r.relation, r.condition);
    case "vendor": return textTest(p.vendor ?? "", r.relation, r.condition);
    case "tag": {
      const want = lc(r.condition);
      const has = (p.tags ?? []).some((t) => lc(t) === want);
      return r.relation === "equals" ? has : r.relation === "not_equals" ? !has : false;
    }
    case "variant_title":
      return overVariants((v) => textTest(v.title ?? "", r.relation, r.condition));
    case "variant_price":
      return overVariants((v) => numberTest(v.price, r.relation, r.condition));
    case "variant_compare_at_price":
      return overVariants((v) => numberTest(v.compareAt, r.relation, r.condition));
    case "variant_inventory":
      return overVariants((v) => (v.inventory == null ? false : numberTest(v.inventory, r.relation, r.condition)));
    default:
      return false;
  }
}

export function matchesConditions(
  p: MatchableProduct,
  rules: CollectionRule[],
  disjunctive: boolean,
): boolean {
  if (!rules.length) return false;
  return disjunctive ? rules.some((r) => matchesCondition(p, r)) : rules.every((r) => matchesCondition(p, r));
}

/** Whether an automated collection holds this product. A manual one never "matches". */
export function matchesCollection(
  p: MatchableProduct,
  c: Parameters<typeof effectiveConditions>[0],
): boolean {
  const eff = effectiveConditions(c);
  return eff ? matchesConditions(p, eff.rules, eff.disjunctive) : false;
}

/** Kept for callers of the single-rule API. */
export function matchesRule(
  product: MatchableProduct,
  ruleType: CollectionRuleType,
  ruleValue: string | null | undefined,
): boolean {
  return matchesCollection(product, { ruleType, ruleValue });
}

/** A short human summary: "Product tag is equal to sale or Price is less than 500". */
export function describeConditions(
  rules: CollectionRule[],
  disjunctive: boolean,
  ar: boolean,
): string {
  const col = new Map(RULE_COLUMNS.map((c) => [c.column, ar ? c.ar : c.en]));
  return rules
    .map((r) =>
      [col.get(r.column), RELATION_LABELS[r.relation][ar ? "ar" : "en"], needsNoValue(r.relation) ? "" : r.condition]
        .filter(Boolean)
        .join(" "),
    )
    .join(disjunctive ? (ar ? " أو " : " or ") : (ar ? " و " : " and "));
}

// ---- Sorting ----------------------------------------------------------------
export type SortableProduct = {
  title: string;
  price: number | null;
  createdAt: string;
  sold?: number;
};

/**
 * Put products in a collection's order. `manual` keeps the order given (the
 * merchant's own for a manual collection). Ties keep their incoming order.
 */
export function sortProducts<T>(list: T[], sort: ProductSort, key: (p: T) => SortableProduct): T[] {
  if (sort === "manual") return list;
  const withKey = list.map((p, i) => ({ p, k: key(p), i }));
  const price = (x: SortableProduct) => (x.price == null ? Number.POSITIVE_INFINITY : x.price);
  withKey.sort((a, b) => {
    let d = 0;
    switch (sort) {
      case "best-selling": d = (b.k.sold ?? 0) - (a.k.sold ?? 0); break;
      case "title-ascending": d = a.k.title.localeCompare(b.k.title); break;
      case "title-descending": d = b.k.title.localeCompare(a.k.title); break;
      case "price-ascending": d = price(a.k) - price(b.k); break;
      case "price-descending": d = (b.k.price ?? -1) - (a.k.price ?? -1); break;
      case "created-descending": d = b.k.createdAt.localeCompare(a.k.createdAt); break;
      case "created-ascending": d = a.k.createdAt.localeCompare(b.k.createdAt); break;
    }
    return d || a.i - b.i;
  });
  return withKey.map((x) => x.p);
}

/**
 * Every tag in the catalog with how many products carry it, busiest first.
 * Grouped case-insensitively, the first spelling seen becomes the label.
 */
export function tagCounts(products: { tags: string[] }[]): { tag: string; count: number }[] {
  const counts = new Map<string, { tag: string; count: number }>();
  for (const p of products) {
    const seen = new Set<string>();
    for (const raw of p.tags ?? []) {
      const tag = raw.trim();
      if (!tag) continue;
      const key = tag.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      const hit = counts.get(key);
      if (hit) hit.count += 1;
      else counts.set(key, { tag, count: 1 });
    }
  }
  return [...counts.values()].sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
}

/**
 * URL handle for a collection. Latin and Arabic characters are kept; anything
 * else becomes a separator. Mirrors `handleize` in storefront-data.ts.
 */
export function collectionHandle(title: string): string {
  return (
    title
      .toLowerCase()
      .trim()
      .replace(/[^\w؀-ۿ]+/g, "-")
      .replace(/^-+|-+$/g, "") || "collection"
  );
}

export function emptyCollection(): Collection {
  const now = new Date().toISOString();
  return {
    id: "",
    title: "",
    handle: "",
    description: "",
    imageUrl: "",
    isPublished: true,
    sortOrder: 0,
    ruleType: "smart",
    ruleValue: null,
    rules: [{ column: "tag", relation: "equals", condition: "" }],
    disjunctive: false,
    productsSort: "best-selling",
    products: [],
    createdAt: now,
    updatedAt: now,
  };
}
