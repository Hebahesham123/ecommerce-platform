/* eslint-disable @typescript-eslint/no-explicit-any */
import "server-only";
import { getServerSupabase, isSupabaseConfigured } from "@/lib/supabase/server";
import { computeDiscount as builtinOffer } from "@/lib/offers";
import { normalizePhone, phoneVariants } from "@/lib/phone";
import { cleanRules, matchesCollection, type CollectionRuleType, type MatchableProduct } from "@/lib/collections";

/**
 * What discounts are worth on this cart, the way Shopify works them out.
 *
 * Server-only and authoritative: checkout previews through it and order
 * placement prices through it again, so a tampered client never sets its own
 * discount.
 *
 * Shopify's rules, as implemented here:
 *
 * - AMOUNT OFF PRODUCTS applies to the eligible lines only (all products, the
 *   chosen products, or the products in the chosen collections, manual or
 *   automated). A percentage is taken from each eligible line and rounded per
 *   line. A fixed amount comes off EACH eligible item (never more than the
 *   item costs), unless "only apply once per order" is ticked, in which case
 *   it comes off the eligible items once.
 * - AMOUNT OFF ORDER applies to the whole subtotal - after any product
 *   discount it is combined with.
 * - BUY X GET Y: once the customer has the "buy" items (a quantity, or an
 *   amount spent, from the chosen products/collections), the cheapest "get"
 *   items are free or reduced, repeated as often as the cart allows up to
 *   "maximum uses per order". An item counts toward buy or get, never both.
 * - FREE SHIPPING waives the delivery charge, unless the rate is above the
 *   "exclude shipping rates over" amount.
 * - A minimum purchase (amount or quantity) on a product discount counts the
 *   eligible items only ("applies only to selected products"); on an order or
 *   shipping discount, the whole cart.
 * - AUTOMATIC discounts apply without a code. One discount of each kind; two
 *   discounts apply together only if each allows combining with the other's
 *   class (product / order / shipping). Otherwise the customer gets the
 *   choice that saves the most.
 */

export type DiscountLine = {
  itemId: string;
  productName: string;
  price: number;
  quantity: number;
};

export type DiscountRejection =
  | "empty"
  | "unknown"
  | "inactive"
  | "not_started"
  | "expired"
  | "min_amount"
  | "min_quantity"
  | "usage_limit"
  | "already_used"
  | "not_eligible"
  | "no_matching_items"
  | "not_combinable"
  | "unsupported";

export type DiscountClass = "product" | "order" | "shipping";

export type DiscountVerdict =
  | {
      ok: true;
      code: string;
      /** Human label for the checkout summary, e.g. "10% off" or the title. */
      label: string;
      amount: number;
      freeShipping: boolean;
      /** Free shipping only when the rate is at most this; null = any rate. */
      freeShippingMax?: number | null;
      /** Where it came from — the merchant's table, or the legacy built-ins. */
      source: "table" | "builtin";
      cls?: DiscountClass;
      combines?: Record<DiscountClass, boolean>;
      automatic?: boolean;
    }
  | {
      ok: false;
      reason: DiscountRejection;
      /** Present on min_amount / min_quantity so the UI can say how far off. */
      requiredAmount?: number;
      requiredQuantity?: number;
    };

export const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

type Row = Record<string, unknown>;
const num = (v: unknown): number | null =>
  v == null || v === "" ? null : Number.isFinite(Number(v)) ? Number(v) : null;
const lc = (v: unknown) => String(v ?? "").trim().toLowerCase();
const isUuid = (s: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);

/** `*_ids` hold [{id,label}]; tolerate bare strings too. */
function refs(v: unknown): { id: string; label: string }[] {
  if (!Array.isArray(v)) return [];
  return v
    .map((e) =>
      typeof e === "string"
        ? { id: e, label: e }
        : { id: String((e as Row)?.id ?? ""), label: String((e as Row)?.label ?? "") },
    )
    .filter((r) => r.id || r.label);
}

function classOf(type: string): DiscountClass {
  return type === "amount_off_order" ? "order" : type === "free_shipping" ? "shipping" : "product";
}

// ---- What the cart's products are -------------------------------------------
type CartContext = {
  subtotal: number;
  items: DiscountLine[];
  phone?: string | null;
  birthday?: boolean;
};

/**
 * Everything the collection matcher needs about the products in the cart,
 * keyed by lower-cased product name, loaded once per pricing.
 */
async function loadProducts(items: DiscountLine[]): Promise<Map<string, MatchableProduct>> {
  const out = new Map<string, MatchableProduct>();
  const names = [...new Set(items.map((i) => i.productName.trim()).filter(Boolean))];
  if (!names.length) return out;
  try {
    const { data } = await getServerSupabase()
      .from("inventory_items")
      .select(
        "product_name,variant_title,product_type,category,vendor,tags,price,compare_at_price,tracked,inventory_levels(on_hand,committed)",
      )
      .in("product_name", names);
    for (const r of (data ?? []) as Row[]) {
      const k = lc(r.product_name);
      const levels = Array.isArray(r.inventory_levels) ? (r.inventory_levels as Row[]) : [];
      const stock = levels.reduce((s, l) => s + Number(l.on_hand ?? 0) - Number(l.committed ?? 0), 0);
      const p =
        out.get(k) ??
        ({
          title: String(r.product_name ?? ""),
          productType: (String(r.product_type ?? "") || String(r.category ?? "")) || null,
          category: (r.category as string) ?? null,
          vendor: (r.vendor as string) ?? null,
          tags: [],
          variants: [],
        } as MatchableProduct);
      // Product-level facts from the first variant that has one, as the shop reads them.
      if (!p.vendor && r.vendor) p.vendor = String(r.vendor);
      if (!p.category && r.category) p.category = String(r.category);
      if (!p.productType && (r.product_type || r.category)) p.productType = String(r.product_type || r.category);
      for (const t of Array.isArray(r.tags) ? (r.tags as string[]) : []) if (!p.tags.includes(t)) p.tags.push(t);
      p.variants!.push({
        title: (r.variant_title as string) ?? null,
        price: num(r.price),
        compareAt: num(r.compare_at_price),
        inventory: r.tracked === false ? null : stock,
      });
      out.set(k, p);
    }
  } catch {
    /* without product data only "all products" discounts can match */
  }
  return out;
}

/**
 * Which lines a scope covers: all products, chosen products, or the products
 * in chosen collections. Products are matched by the variant picked or by the
 * product's name (the picker stores both); collections by membership, manual
 * or automated, through the same matcher the shop uses.
 */
async function scopeTest(
  scope: string,
  ids: unknown,
  products: Map<string, MatchableProduct>,
): Promise<(line: DiscountLine) => boolean> {
  if (scope !== "products" && scope !== "collections") return () => true;
  const chosen = refs(ids);
  if (!chosen.length) return () => false;

  if (scope === "products") {
    const idSet = new Set(chosen.map((c) => c.id));
    const names = new Set(chosen.map((c) => lc(c.label)).filter(Boolean));
    // A chosen variant id also brings its product, so "this product" means
    // every size and colour of it, as in Shopify.
    const uuidIds = chosen.map((c) => c.id).filter(isUuid);
    if (uuidIds.length) {
      try {
        const { data } = await getServerSupabase().from("inventory_items").select("product_name").in("id", uuidIds);
        for (const r of (data ?? []) as Row[]) names.add(lc(r.product_name));
      } catch {
        /* the labels still match */
      }
    }
    return (l) => idSet.has(l.itemId) || names.has(lc(l.productName));
  }

  // Collections: by id, or by title for codes saved before the picker existed.
  const manualNames = new Set<string>();
  const smart: Parameters<typeof matchesCollection>[1][] = [];
  try {
    const supabase = getServerSupabase();
    const uuidIds = chosen.map((c) => c.id).filter(isUuid);
    const titles = chosen.map((c) => c.label.trim()).filter(Boolean);
    const rows: Row[] = [];
    const sel = "id,title,rule_type,rule_value,rules,disjunctive,collection_products(product_name)";
    if (uuidIds.length) {
      const { data } = await supabase.from("collections").select(sel).in("id", uuidIds);
      rows.push(...((data ?? []) as Row[]));
    }
    if (titles.length) {
      const { data } = await supabase.from("collections").select(sel).in("title", titles);
      for (const r of (data ?? []) as Row[]) if (!rows.some((x) => x.id === r.id)) rows.push(r);
    }
    for (const r of rows) {
      const ruleType = String(r.rule_type ?? "manual") as CollectionRuleType;
      if (ruleType === "manual") {
        for (const m of (Array.isArray(r.collection_products) ? r.collection_products : []) as Row[])
          manualNames.add(lc(m.product_name));
      } else {
        smart.push({
          ruleType,
          ruleValue: (r.rule_value as string) ?? null,
          rules: cleanRules(r.rules),
          disjunctive: r.disjunctive === true,
        });
      }
    }
  } catch {
    /* a missing collections table means nothing qualifies */
  }
  return (l) => {
    const k = lc(l.productName);
    if (manualNames.has(k)) return true;
    const p = products.get(k);
    return Boolean(p && smart.some((c) => matchesCollection(p, c)));
  };
}

// ---- Gate checks shared by every kind ---------------------------------------
async function gate(row: Row, phone: string | null | undefined, code: string): Promise<DiscountVerdict | null> {
  if (String(row.status ?? "") === "draft") return { ok: false, reason: "inactive" };
  const now = Date.now();
  const startsAt = row.starts_at ? new Date(String(row.starts_at)).getTime() : null;
  const endsAt = row.ends_at ? new Date(String(row.ends_at)).getTime() : null;
  if (startsAt && startsAt > now) return { ok: false, reason: "not_started" };
  if (endsAt && endsAt < now) return { ok: false, reason: "expired" };

  const limit = num(row.usage_limit_total);
  const used = num(row.used_count) ?? 0;
  if (limit != null && used >= limit) return { ok: false, reason: "usage_limit" };

  if (row.usage_limit_once_per_customer && phone && code) {
    try {
      const { data } = await getServerSupabase().rpc("discount_used_by", {
        p_code: code,
        p_phones: phoneVariants(phone),
      });
      if (Number(data ?? 0) > 0) return { ok: false, reason: "already_used" };
    } catch {
      /* helper not applied yet — fall through rather than block the sale */
    }
  }

  // A code made for named customers works for their phones only. Segments
  // still live client-side, so a segment code is refused rather than quietly
  // handed to everyone.
  const eligibility = String(row.eligibility ?? "all");
  if (eligibility === "customers") {
    const allowed = new Set(
      (Array.isArray(row.eligibility_ids) ? (row.eligibility_ids as unknown[]) : [])
        .map((v) => (v && typeof v === "object" ? (v as { id?: unknown }).id : v))
        .filter((v): v is string => typeof v === "string" && v.trim() !== "")
        .map((v) => normalizePhone(v)),
    );
    if (!phone || !allowed.has(normalizePhone(phone))) return { ok: false, reason: "not_eligible" };
  } else if (eligibility !== "all") {
    return { ok: false, reason: "not_eligible" };
  }
  return null;
}

function minimumCheck(row: Row, amount: number, qty: number): DiscountVerdict | null {
  const minReq = String(row.min_requirement ?? "none");
  if (minReq === "minimum_amount") {
    const min = num(row.min_amount) ?? 0;
    if (amount + 0.0001 < min) return { ok: false, reason: "min_amount", requiredAmount: min };
  }
  if (minReq === "minimum_quantity") {
    const min = num(row.min_quantity) ?? 0;
    if (qty < min) return { ok: false, reason: "min_quantity", requiredQuantity: min };
  }
  return null;
}

function labelFor(row: Row, amount: number): string {
  const title = String(row.title ?? "").trim();
  if (title && title !== String(row.code ?? "")) return title;
  const type = String(row.discount_type ?? "");
  if (type === "free_shipping") return "Free shipping";
  if (type === "buy_x_get_y") return title || "Buy X get Y";
  const valueType = String(row.value_type ?? "percentage");
  const value = num(row.value) ?? 0;
  return valueType === "percentage" ? `${value}% off` : `${amount} off`;
}

// ---- Buy X get Y --------------------------------------------------------------
async function bxgyAmount(row: Row, ctx: CartContext, products: Map<string, MatchableProduct>): Promise<number | DiscountVerdict> {
  const getQty = Math.trunc(num(row.get_quantity) ?? 0);
  const buyValue = num(row.buy_value) ?? 0;
  if (getQty <= 0 || buyValue <= 0) return { ok: false, reason: "unsupported" };

  const inBuy = await scopeTest(String(row.buy_item_scope ?? "all"), row.buy_item_ids, products);
  const inGet = await scopeTest(String(row.get_item_scope ?? "all"), row.get_item_ids, products);

  // One entry per unit, dearest first: buys are taken from the top, so the
  // cheapest qualifying items are left to be the ones given away.
  const units = ctx.items
    .flatMap((l) => Array.from({ length: Math.max(0, Math.trunc(l.quantity)) }, () => ({
      price: l.price,
      buy: inBuy(l),
      get: inGet(l),
      used: false,
    })))
    .sort((a, b) => b.price - a.price);

  const byAmount = String(row.buy_type ?? "minimum_quantity") === "minimum_amount";
  const maxUses = num(row.max_uses_per_order);
  const free = row.get_is_free === true || row.get_is_free === "true";
  const valueType = String(row.get_value_type ?? "percentage");
  const value = num(row.get_value) ?? 0;
  const off = (price: number) =>
    free ? price : valueType === "percentage" ? (price * Math.min(Math.max(value, 0), 100)) / 100 : Math.min(Math.max(value, 0), price);

  let total = 0;
  let uses = 0;
  let qualified = false;
  for (;;) {
    if (maxUses != null && maxUses > 0 && uses >= maxUses) break;
    // Take the buy side.
    const buys: typeof units = [];
    let spent = 0;
    for (const u of units) {
      if (u.used || !u.buy) continue;
      buys.push(u);
      spent += u.price;
      if (byAmount ? spent + 0.0001 >= buyValue : buys.length >= buyValue) break;
    }
    const met = byAmount ? spent + 0.0001 >= buyValue : buys.length >= buyValue;
    if (!met) break;
    qualified = true;
    for (const u of buys) u.used = true;
    // Then the cheapest get items left.
    const gets = units.filter((u) => !u.used && u.get).sort((a, b) => a.price - b.price).slice(0, getQty);
    if (!gets.length) break;
    for (const u of gets) {
      u.used = true;
      total += off(u.price);
    }
    uses += 1;
    // A spend threshold is met once per order unless more uses are allowed.
    if (byAmount && maxUses == null) break;
  }
  if (!qualified) {
    return byAmount
      ? { ok: false, reason: "min_amount", requiredAmount: buyValue }
      : { ok: false, reason: "min_quantity", requiredQuantity: buyValue };
  }
  if (total <= 0) return { ok: false, reason: "no_matching_items" };
  return round2(total);
}

// ---- One discount, on its own -------------------------------------------------
/**
 * What one discount row is worth on this cart. `orderBase` is the subtotal an
 * ORDER discount works from - lower than the subtotal when it is combined
 * with a product discount, which Shopify takes first.
 */
async function evaluate(
  row: Row,
  ctx: CartContext,
  products: Map<string, MatchableProduct>,
  orderBase = ctx.subtotal,
): Promise<DiscountVerdict> {
  const code = String(row.code ?? "");
  const automatic = String(row.method ?? "code") === "automatic";
  const blocked = await gate(row, ctx.phone, code);
  if (blocked) return blocked;

  const type = String(row.discount_type ?? "");
  const cls = classOf(type);
  const combines = {
    product: Boolean(row.combine_product),
    order: Boolean(row.combine_order),
    shipping: Boolean(row.combine_shipping),
  };
  const base = { code: code || String(row.title ?? ""), source: "table" as const, cls, combines, automatic };
  const totalQty = ctx.items.reduce((s, i) => s + i.quantity, 0);

  if (type === "free_shipping") {
    const countries = refs(row.ship_countries).map((c) => c.id.toUpperCase());
    if (countries.length && !countries.includes("EG")) return { ok: false, reason: "not_eligible" };
    const min = minimumCheck(row, ctx.subtotal, totalQty);
    if (min) return min;
    return {
      ok: true,
      ...base,
      label: labelFor(row, 0),
      amount: 0,
      freeShipping: true,
      freeShippingMax: num(row.ship_exclude_over_amount),
    };
  }

  if (type === "buy_x_get_y") {
    const amount = await bxgyAmount(row, ctx, products);
    if (typeof amount !== "number") return amount;
    return { ok: true, ...base, label: labelFor(row, amount), amount, freeShipping: false };
  }

  const valueType = String(row.value_type ?? "percentage");
  const value = Math.max(0, num(row.value) ?? 0);
  const pct = Math.min(value, 100);

  if (type === "amount_off_order") {
    const min = minimumCheck(row, ctx.subtotal, totalQty);
    if (min) return min;
    const raw = valueType === "percentage" ? (orderBase * pct) / 100 : value;
    const amount = round2(Math.max(0, Math.min(raw, orderBase)));
    return { ok: true, ...base, label: labelFor(row, amount), amount, freeShipping: false };
  }

  if (type === "amount_off_products") {
    const inScope = await scopeTest(String(row.applies_to ?? "all"), row.applies_to_ids, products);
    const eligible = ctx.items.filter(inScope);
    if (!eligible.length) return { ok: false, reason: "no_matching_items" };
    const eligibleAmount = round2(eligible.reduce((s, l) => s + l.price * l.quantity, 0));
    const eligibleQty = eligible.reduce((s, l) => s + l.quantity, 0);
    // "Applies only to selected products/collections."
    const min = minimumCheck(row, eligibleAmount, eligibleQty);
    if (min) return min;

    let amount: number;
    if (valueType === "percentage") {
      amount = eligible.reduce((s, l) => s + round2((l.price * l.quantity * pct) / 100), 0);
    } else if (row.applies_once_per_order === true) {
      amount = Math.min(value, eligibleAmount);
    } else {
      amount = eligible.reduce((s, l) => s + Math.min(value, l.price) * l.quantity, 0);
    }
    amount = round2(Math.max(0, Math.min(amount, eligibleAmount)));
    return { ok: true, ...base, label: labelFor(row, amount), amount, freeShipping: false };
  }

  return { ok: false, reason: "unsupported" };
}

// ---- Public API ---------------------------------------------------------------
async function findCode(code: string): Promise<Row | null | "error"> {
  try {
    const { data } = await getServerSupabase()
      .from("discounts")
      .select("*")
      .ilike("code", code)
      .limit(1)
      .maybeSingle();
    return (data as Row) ?? null;
  } catch {
    return "error";
  }
}

function builtin(code: string, ctx: CartContext): DiscountVerdict {
  const res = builtinOffer(code, ctx.subtotal, { birthday: ctx.birthday });
  if (res.ok && res.offer) {
    return {
      ok: true,
      code: res.offer.code,
      label: res.offer.labelEn,
      amount: round2(res.discount),
      freeShipping: false,
      source: "builtin",
      cls: "order",
      combines: { product: false, order: false, shipping: false },
    };
  }
  if (res.reason === "min_not_met" && res.offer)
    return { ok: false, reason: "min_amount", requiredAmount: res.offer.minSubtotal };
  if (res.reason === "birthday_only") return { ok: false, reason: "not_eligible" };
  return { ok: false, reason: "unknown" };
}

/**
 * Validate one code against the merchant's own discounts, falling back to the
 * legacy built-in offers so codes that already worked keep working.
 */
export async function validateDiscount(
  rawCode: string | null | undefined,
  ctx: CartContext,
): Promise<DiscountVerdict> {
  const code = String(rawCode ?? "").trim();
  if (!code) return { ok: false, reason: "empty" };
  if (!isSupabaseConfigured()) return builtin(code, ctx);
  const row = await findCode(code);
  if (row === "error" || !row) return builtin(code, ctx);
  if (String(row.method ?? "code") !== "code") return { ok: false, reason: "unknown" };
  return evaluate(row, ctx, await loadProducts(ctx.items));
}

export type PricedDiscounts = {
  /** Money off the goods, all applied discounts together. */
  amount: number;
  freeShipping: boolean;
  freeShippingMax: number | null;
  /** The code, if the typed code is among what applied. */
  code: string | null;
  /** What the typed code said on its own (its rejection reason when refused). */
  codeVerdict: DiscountVerdict | null;
  /** Everything that applied, for the summary: "Summer sale", "10% off"… */
  applied: { label: string; amount: number; automatic: boolean; code: string; freeShipping: boolean }[];
};

const together = (a: DiscountVerdict & { ok: true }, b: DiscountVerdict & { ok: true }) =>
  a.cls !== b.cls &&
  Boolean(a.combines?.[b.cls ?? "order"]) &&
  Boolean(b.combines?.[a.cls ?? "order"]);

/**
 * The typed code (if any) and the store's automatic discounts, combined the way
 * Shopify combines them. Use this for anything that sets a price.
 */
export async function priceDiscounts(
  rawCode: string | null | undefined,
  ctx: CartContext,
): Promise<PricedDiscounts> {
  const code = String(rawCode ?? "").trim();
  const none: PricedDiscounts = {
    amount: 0,
    freeShipping: false,
    freeShippingMax: null,
    code: null,
    codeVerdict: null,
    applied: [],
  };
  if (!ctx.items.length) return none;

  const products = isSupabaseConfigured() ? await loadProducts(ctx.items) : new Map();
  let codeRow: Row | null = null;
  let codeVerdict: DiscountVerdict | null = null;
  if (code) {
    const row = isSupabaseConfigured() ? await findCode(code) : null;
    if (row && row !== "error") {
      codeRow = row;
      codeVerdict =
        String(row.method ?? "code") !== "code" ? { ok: false, reason: "unknown" } : await evaluate(row, ctx, products);
    } else {
      codeVerdict = builtin(code, ctx);
    }
  }

  // Every automatic discount live right now.
  let autoRows: Row[] = [];
  if (isSupabaseConfigured()) {
    try {
      const { data } = await getServerSupabase()
        .from("discounts")
        .select("*")
        .eq("method", "automatic")
        .neq("status", "draft");
      autoRows = (data ?? []) as Row[];
    } catch {
      autoRows = [];
    }
  }

  type Ok = DiscountVerdict & { ok: true; row: Row | null };
  const autos: Ok[] = [];
  for (const r of autoRows) {
    const v = await evaluate(r, ctx, products);
    if (v.ok) autos.push({ ...v, row: r });
  }
  const typed: Ok | null = codeVerdict?.ok ? { ...codeVerdict, row: codeRow } : null;

  // Candidate sets: each discount alone, and every pair that may combine. An
  // order discount combined with a product discount works from what is left.
  const pool: Ok[] = [...(typed ? [typed] : []), ...autos];
  const candidates: Ok[][] = pool.map((d) => [d]);
  for (let i = 0; i < pool.length; i++)
    for (let j = i + 1; j < pool.length; j++) if (together(pool[i], pool[j])) candidates.push([pool[i], pool[j]]);

  const shippingValue = (set: Ok[]) => (set.some((d) => d.freeShipping) ? 0.01 : 0);
  let best: { set: Ok[]; amount: number } | null = null;
  for (const set of candidates) {
    let amount = 0;
    const productPart = set.filter((d) => d.cls === "product").reduce((s, d) => s + d.amount, 0);
    for (const d of set) {
      if (d.cls === "order" && d.row && productPart > 0) {
        const re = await evaluate(d.row, ctx, products, Math.max(0, ctx.subtotal - productPart));
        amount += re.ok ? re.amount : 0;
      } else amount += d.amount;
    }
    amount = round2(Math.min(amount, ctx.subtotal));
    const score = amount + shippingValue(set);
    const bestScore = best ? best.amount + shippingValue(best.set) : -1;
    // Ties go to the typed code: the customer asked for it.
    if (!best || score > bestScore || (score === bestScore && typed && set.includes(typed) && !best.set.includes(typed)))
      best = { set, amount };
  }
  if (!best) return { ...none, codeVerdict };

  const usedTyped = Boolean(typed && best.set.includes(typed));
  const ship = best.set.find((d) => d.freeShipping);
  return {
    amount: best.amount,
    freeShipping: Boolean(ship),
    freeShippingMax: ship?.freeShippingMax ?? null,
    code: usedTyped && typed ? typed.code : null,
    // A valid code that lost to a better automatic discount says so.
    codeVerdict: typed && !usedTyped ? { ok: false, reason: "not_combinable" } : codeVerdict,
    applied: best.set.map((d) => ({
      label: d.label,
      amount: d.amount,
      automatic: Boolean(d.automatic),
      code: d.code,
      freeShipping: d.freeShipping,
    })),
  };
}

/**
 * Burn one use of a merchant code. Best-effort and race-safe: the SQL checks
 * the limit and increments in one statement, so the loser of a race simply
 * gets nothing back. Built-in offers have no counter to move.
 */
export async function redeemDiscount(code: string | null | undefined): Promise<void> {
  if (!code || !isSupabaseConfigured()) return;
  try {
    await getServerSupabase().rpc("redeem_discount", { p_code: code });
  } catch {
    /* the order is already placed; a missed counter must never fail it */
  }
}
