import "server-only";
import { getServerSupabase } from "@/lib/supabase/server";
import { getCatalog, type ProductDrop } from "@/lib/storefront-data";
import { siteBase } from "@/lib/email-links";
import { discountLive } from "@/lib/email-discount";
import { DYNAMIC_MAX, dynamicCount, dynamicSpec, isPersonal, type CatalogStatus, type DynamicSpec, type EmailProduct, type EmailTemplate } from "@/lib/email";
import { emailMoney as money, type PickerProduct } from "@/lib/email-picker";
import { normalizePhone, phoneVariants } from "@/lib/phone";

export type { PickerProduct, PickerVariant } from "@/lib/email-picker";

/**
 * The store's catalog as the email editor needs it: every product for the
 * pickers (drafts included, with SKUs and barcodes to search by), whether the
 * products and discounts an email uses can still be bought, and the products a
 * "Dynamic" section fills in at send time.
 */

type Row = Record<string, unknown>;
const STORE_MOUNT = "/shop";

const num = (v: unknown) => (v == null || v === "" ? null : Number.isFinite(Number(v)) ? Number(v) : null);
const plain = (html: string) => html.replace(/<[^>]*>/g, " ").replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();

/**
 * Variants are grouped into products by name, the way the storefront does.
 * `names` limits it to those products (all of their variants).
 */
async function loadProducts(names?: string[]): Promise<PickerProduct[]> {
  let q = getServerSupabase()
    .from("inventory_items")
    .select("id,product_name,variant_title,sku,barcode,price,compare_at_price,status,tracked,image_url,description,product_type,category,vendor,tags,created_at,position,products(handle),inventory_levels(on_hand,committed)");
  if (names) q = q.in("product_name", names);
  const { data, error } = await q.order("created_at", { ascending: true }).order("position", { ascending: true });
  if (error) throw new Error(error.message);
  const groups = new Map<string, Row[]>();
  for (const r of (data ?? []) as Row[]) {
    const k = String(r.product_name ?? r.id);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k)!.push(r);
  }
  const base = siteBase();
  const out: PickerProduct[] = [];
  for (const rows of groups.values()) {
    const first = rows[0];
    const status = String(first.status ?? "active");
    const variants = rows.map((r) => {
      const levels = Array.isArray(r.inventory_levels) ? (r.inventory_levels as Row[]) : [];
      const stock = levels.reduce((s, l) => s + Math.max(0, Number(l.on_hand ?? 0) - Number(l.committed ?? 0)), 0);
      return {
        id: String(r.id),
        title: r.variant_title && r.variant_title !== "Default Title" ? String(r.variant_title) : "",
        sku: String(r.sku ?? ""),
        barcode: String(r.barcode ?? ""),
        // Untracked variants are always sellable (same rule as the cart); none is sellable without a price.
        available: num(r.price) != null && (r.tracked === false || stock > 0),
      };
    });
    const sellable = variants.filter((v) => v.available).length;
    const prices = rows.map((r) => num(r.price)).filter((p): p is number => p != null);
    const price = prices.length ? Math.min(...prices) : null;
    const cheapest = rows.find((r) => num(r.price) === price);
    const was = num(cheapest?.compare_at_price);
    const handle = (first.products as Row | null)?.handle;
    out.push({
      id: String(first.id),
      title: String(first.product_name ?? ""),
      image: String(rows.find((r) => r.image_url)?.image_url ?? ""),
      status,
      price,
      compareAt: was != null && price != null && was > price ? was : null,
      description: plain(String(rows.find((r) => r.description)?.description ?? "")),
      productType: String(first.product_type ?? ""),
      category: String(rows.find((r) => r.category)?.category ?? ""),
      vendor: String(rows.find((r) => r.vendor)?.vendor ?? ""),
      tags: [...new Set(rows.flatMap((r) => (Array.isArray(r.tags) ? (r.tags as unknown[]).map(String) : [])))],
      variants,
      availability: status !== "active" || sellable === 0 ? "unavailable" : sellable < variants.length ? "partial" : "available",
      href: handle ? `${base}${STORE_MOUNT}/products/${encodeURIComponent(String(handle))}` : `${base}/store/product/${first.id}`,
    });
  }
  return out;
}

export async function pickerProducts(): Promise<PickerProduct[]> {
  const [list, cat] = await Promise.all([loadProducts(), getCatalog(STORE_MOUNT).catch(() => null)]);
  if (!cat) return list;
  // Which collections each product is in (by title, the way products are grouped).
  const inCol = new Map<string, string[]>();
  for (const c of cat.collectionByHandle.values())
    for (const p of c.products ?? []) {
      const k = p.title.trim().toLowerCase();
      inCol.set(k, [...(inCol.get(k) ?? []), c.title]);
    }
  return list.map((p) => ({ ...p, collections: [...new Set(inCol.get(p.title.trim().toLowerCase()) ?? [])] }));
}

/** Gift card products: their type (or name) says "gift card". */
export async function giftCardProducts(): Promise<PickerProduct[]> {
  const all = await loadProducts();
  return all.filter((p) => /gift\s*-?card|كارت\s*هدي|بطاقة\s*هدي/i.test(`${p.productType} ${p.title}`));
}

/** Can what this email uses still be bought / applied? */
export async function catalogStatus(productIds: string[], discountIds: string[]): Promise<CatalogStatus> {
  const products: CatalogStatus["products"] = {};
  const discounts: CatalogStatus["discounts"] = {};
  if (productIds.length) {
    // Only the products asked about: their names first, then all of those products' variants.
    const { data: hits, error } = await getServerSupabase().from("inventory_items").select("id,product_name").in("id", productIds);
    if (error) throw new Error(error.message);
    const names = [...new Set(((hits ?? []) as Row[]).map((r) => String(r.product_name ?? "")).filter(Boolean))];
    const found = names.length ? await loadProducts(names) : [];
    for (const id of productIds) {
      const p = found.find((x) => x.id === id || x.variants.some((v) => v.id === id));
      if (p) products[id] = p.availability; // missing = deleted, which validateEmail reads as unavailable
    }
  }
  if (discountIds.length) {
    const { data } = await getServerSupabase().from("discounts").select("id,status,starts_at,ends_at,updated_at").in("id", discountIds);
    for (const d of (data ?? []) as Row[])
      discounts[String(d.id)] = {
        active: discountLive({ status: d.status as never, startsAt: String(d.starts_at ?? ""), endsAt: (d.ends_at as string) ?? null }),
        updatedAt: String(d.updated_at ?? ""),
      };
  }
  return { products, discounts };
}

// ---- Dynamic sections -------------------------------------------------------------

function dropToEmail(p: ProductDrop): EmailProduct {
  const base = siteBase();
  const v = p.variants.find((x) => x.available) ?? p.variants[0];
  const img = (p.featured_image as { src?: string } | null)?.src ?? "";
  const was = Number(p.compare_at_price ?? 0);
  return {
    id: p.id,
    variantId: v?.id,
    title: p.title,
    // The catalog keeps money in minor units for Liquid.
    price: money(p.price / 100),
    compareAt: was > p.price ? money(was / 100) : "",
    image: img.startsWith("//") ? `https:${img}` : img,
    href: `${base}${p.url}`,
    description: plain(String(p.description ?? "")),
  };
}

/** Live products, by best-selling first (the storefront's own count, which the catalog puts on each product). */
async function bestSelling(list: ProductDrop[]): Promise<ProductDrop[]> {
  const n = (p: ProductDrop) => Number((p as { sold_count?: unknown }).sold_count ?? 0) || 0;
  return [...list].sort((a, b) => n(b) - n(a));
}

const newestFirst = (list: ProductDrop[]) => [...list].sort((a, b) => String(b.published_at ?? b.created_at ?? "").localeCompare(String(a.published_at ?? a.created_at ?? "")));

/**
 * The store-wide lists "Dynamic" sections are filled from, by dynamicKey
 * ("<display>:<collection handle>"; older keys "newest", "bestsellers" and
 * "collection:<handle>" still work). Only products that can be bought.
 */
export async function dynamicLists(keys: string[]): Promise<Record<string, EmailProduct[]>> {
  const out: Record<string, EmailProduct[]> = {};
  if (!keys.length) return out;
  const cat = await getCatalog(STORE_MOUNT);
  const live = cat.products.filter((p) => p.available);
  for (const key of keys) {
    const [first, rest] = key.split(":");
    // Older keys: "collection:<handle>" meant the collection's newest.
    const display = first === "collection" ? "newest" : first;
    const handle = first === "collection" ? rest ?? "" : rest ?? "";
    const pool = handle ? (cat.collectionByHandle.get(handle)?.products ?? []).filter((p) => p.available) : live;
    const list = display === "bestsellers" ? await bestSelling(pool) : newestFirst(pool);
    out[key] = list.slice(0, DYNAMIC_MAX).map(dropToEmail);
  }
  return out;
}

// ---- Per-recipient products (Similar / Complementary) ---------------------------------

type Index = { at: number; itemsByOrder: Map<string, string[]>; ordersByTitle: Map<string, string[]>; ordersByPhone: Map<string, string[]> };
let coIndex: Index | null = null;

/** Which products were bought together, over the last 5,000 orders that weren't cancelled. Cached five minutes. */
async function purchaseIndex(): Promise<Index> {
  if (coIndex && Date.now() - coIndex.at < 5 * 60_000) return coIndex;
  const sb = getServerSupabase();
  const itemsByOrder = new Map<string, string[]>();
  const ordersByTitle = new Map<string, string[]>();
  const ordersByPhone = new Map<string, string[]>();
  const { data: orders } = await sb.from("store_orders").select("id,phone,lifecycle").order("created_at", { ascending: false }).limit(5000);
  const keptRows = ((orders ?? []) as Row[]).filter((o) => !/cancel|void/i.test(String(o.lifecycle ?? "")));
  // Keyed by the normalised phone, so "0102 754 6062" and "+201027546062" are one customer.
  for (const o of keptRows) {
    if (!o.phone) continue;
    const ph = normalizePhone(String(o.phone));
    ordersByPhone.set(ph, [...(ordersByPhone.get(ph) ?? []), String(o.id)]);
  }
  const kept = keptRows.map((o) => String(o.id));
  for (let i = 0; i < kept.length; i += 500) {
    const { data: lines } = await sb.from("store_order_items").select("order_id,product_name").in("order_id", kept.slice(i, i + 500));
    for (const l of (lines ?? []) as Row[]) {
      const o = String(l.order_id);
      const t = String(l.product_name ?? "").trim().toLowerCase();
      if (!t) continue;
      const list = itemsByOrder.get(o) ?? [];
      if (!list.includes(t)) list.push(t);
      itemsByOrder.set(o, list);
    }
  }
  for (const [o, titles] of itemsByOrder) for (const t of titles) ordersByTitle.set(t, [...(ordersByTitle.get(t) ?? []), o]);
  coIndex = { at: Date.now(), itemsByOrder, ordersByTitle, ordersByPhone };
  return coIndex;
}

export type Recommender = {
  /** The products for one recipient, or null when they have no orders (keep the best sellers). */
  forPhone: (phone: string, spec: DynamicSpec, count: number) => EmailProduct[] | null;
};

/**
 * Similar and complementary products for a batch of recipients, from their
 * orders (store_orders by phone → store_order_items):
 *
 *   similar        products in the same collections, or of the same product
 *                  type, as what they bought — not what they already bought
 *   complementary  what other customers bought in the same orders as those
 *                  products, most often first — again not what they bought
 *   both           the two lists taken in turns
 *
 * Only products that can be bought, within the section's collection if it has
 * one; ties and any shortfall are filled from the best sellers.
 */
export async function recommender(phones: string[]): Promise<Recommender> {
  const sb = getServerSupabase();
  const cat = await getCatalog(STORE_MOUNT);
  const live = cat.products.filter((p) => p.available);
  const byTitle = new Map(live.map((p) => [p.title.trim().toLowerCase(), p]));
  const best = await bestSelling(live);
  const rank = new Map(best.map((p, i) => [p.id, i]));
  const collectionsOf = new Map<string, Set<string>>();
  for (const c of cat.collections) for (const p of c.products) collectionsOf.set(p.id, (collectionsOf.get(p.id) ?? new Set()).add(c.handle));
  const idx = await purchaseIndex();
  const catchAll = new Set(cat.collections.filter((c) => c.handle === "all" || (live.length > 2 && c.products.filter((p) => p.available).length >= live.length * 0.9)).map((c) => c.handle));

  // What each recipient bought. Phones are compared normalised on both sides
  // (+20 / 0020 / 20 / 0 prefixes, spaces): recent orders through the index
  // under any spelling, older ones by each phone's stored spellings.
  const bought = new Map<string, Set<string>>();
  const add = (ph: string, t: string) => bought.set(ph, (bought.get(ph) ?? new Set()).add(t));
  const want = [...new Set(phones.filter(Boolean).map(normalizePhone))];
  const wanted = new Set(want);
  for (const ph of want) for (const o of idx.ordersByPhone.get(ph) ?? []) for (const t of idx.itemsByOrder.get(o) ?? []) add(ph, t);
  const seen = new Set(idx.itemsByOrder.keys());
  const spellings = want.flatMap(phoneVariants);
  for (let i = 0; i < spellings.length; i += 300) {
    const { data: orders } = await sb.from("store_orders").select("id,phone,lifecycle").in("phone", spellings.slice(i, i + 300)).limit(20000);
    const mine = ((orders ?? []) as Row[]).filter((o) => !seen.has(String(o.id)) && !/cancel|void/i.test(String(o.lifecycle ?? "")));
    const phoneOf = new Map(mine.map((o) => [String(o.id), normalizePhone(String(o.phone))]));
    const ids = [...phoneOf.keys()];
    for (let j = 0; j < ids.length; j += 500) {
      const { data: lines } = await sb.from("store_order_items").select("order_id,product_name").in("order_id", ids.slice(j, j + 500));
      for (const l of (lines ?? []) as Row[]) {
        const ph = phoneOf.get(String(l.order_id));
        const t = String(l.product_name ?? "").trim().toLowerCase();
        if (ph && t && wanted.has(ph)) add(ph, t);
      }
    }
  }

  const byRank = (a: ProductDrop, b: ProductDrop) => (rank.get(a.id) ?? 1e9) - (rank.get(b.id) ?? 1e9);
  return {
    forPhone(phone, spec, count) {
      const mine = phone ? bought.get(normalizePhone(phone)) : undefined;
      if (!mine?.size) return null;
      const inScope = (p: ProductDrop) => !spec.handle || (collectionsOf.get(p.id)?.has(spec.handle) ?? false);
      const fresh = (p: ProductDrop) => !mine.has(p.title.trim().toLowerCase()) && inScope(p);
      const had = [...mine].map((t) => byTitle.get(t)).filter((p): p is ProductDrop => !!p);

      const similar = (): ProductDrop[] => {
        // Collections that hold (nearly) everything — "all", "shop" — say nothing about likeness.
        const specific = (h: string) => !catchAll.has(h);
        const cols = new Set(had.flatMap((p) => [...(collectionsOf.get(p.id) ?? [])].filter(specific)));
        const types = new Set(had.map((p) => String(p.type ?? "").trim().toLowerCase()).filter(Boolean));
        // More shared collections, and the same type, rank first.
        const score = (p: ProductDrop) =>
          [...(collectionsOf.get(p.id) ?? [])].filter((c) => cols.has(c)).length + (types.has(String(p.type ?? "").trim().toLowerCase()) ? 1 : 0);
        return live
          .map((p) => ({ p, n: fresh(p) ? score(p) : 0 }))
          .filter((x) => x.n > 0)
          .sort((a, b) => b.n - a.n || byRank(a.p, b.p))
          .map((x) => x.p);
      };
      const complementary = (): ProductDrop[] => {
        const score = new Map<string, number>();
        for (const t of mine)
          for (const o of idx.ordersByTitle.get(t) ?? [])
            for (const other of idx.itemsByOrder.get(o) ?? []) if (!mine.has(other)) score.set(other, (score.get(other) ?? 0) + 1);
        return [...score.entries()]
          .map(([t, n]) => ({ p: byTitle.get(t), n }))
          .filter((x): x is { p: ProductDrop; n: number } => !!x.p && fresh(x.p))
          .sort((a, b) => b.n - a.n || byRank(a.p, b.p))
          .map((x) => x.p);
      };
      let picks: ProductDrop[];
      if (spec.display === "similar") picks = similar();
      else if (spec.display === "complementary") picks = complementary();
      else {
        const [a, b] = [similar(), complementary()];
        picks = [];
        for (let i = 0; i < Math.max(a.length, b.length); i++) picks.push(...[a[i], b[i]].filter((x): x is ProductDrop => !!x));
      }
      const out: ProductDrop[] = [];
      const seen = new Set<string>();
      for (const p of [...picks, ...best.filter(fresh)]) {
        if (out.length >= count) break;
        if (seen.has(p.id)) continue;
        seen.add(p.id);
        out.push(p);
      }
      return out.map(dropToEmail);
    },
  };
}

/** One recipient's copy of the template: their own products in Similar / Complementary sections. */
export function personalize(t: EmailTemplate, rec: Recommender, phone: string): EmailTemplate {
  if (!phone) return t;
  let changed = false;
  const blocks = t.blocks.map((b) => {
    if (b.type !== "products" || b.source !== "dynamic" || b.hidden) return b;
    const spec = dynamicSpec(b);
    if (!isPersonal(spec.display)) return b;
    const items = rec.forPhone(phone, spec, dynamicCount(b));
    if (!items?.length) return b;
    changed = true;
    return { ...b, items };
  });
  return changed ? { ...t, blocks } : t;
}

/** Collections for the picker, with how many products each has in the store. */
export async function pickerCollections(): Promise<{ id: string; handle: string; title: string; image: string; href: string; count: number; published: boolean }[]> {
  const [{ data }, cat] = await Promise.all([
    getServerSupabase().from("collections").select("id,handle,title,image_url,is_published").order("sort_order", { ascending: true }),
    getCatalog(STORE_MOUNT),
  ]);
  const base = siteBase();
  return ((data ?? []) as Row[]).map((c) => {
    const handle = String(c.handle ?? "");
    return {
      id: String(c.id),
      handle,
      title: String(c.title ?? ""),
      image: String(c.image_url ?? ""),
      href: `${base}${STORE_MOUNT}/collections/${encodeURIComponent(handle)}`,
      count: cat.collectionByHandle.get(handle)?.products_count ?? 0,
      published: c.is_published !== false,
    };
  });
}
