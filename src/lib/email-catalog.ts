import "server-only";
import { getServerSupabase } from "@/lib/supabase/server";
import { getCatalog, loadSoldByTitle, type ProductDrop } from "@/lib/storefront-data";
import { siteBase } from "@/lib/email-links";
import { discountLive } from "@/lib/email-discount";
import type { CatalogStatus, DynamicRule, EmailProduct } from "@/lib/email";
import { emailMoney as money, type PickerProduct } from "@/lib/email-picker";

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

/** The products a "Dynamic" section shows, by dynamicKey ("newest", "bestsellers", "collection:<handle>"). */
export async function dynamicLists(keys: string[]): Promise<Record<string, EmailProduct[]>> {
  const out: Record<string, EmailProduct[]> = {};
  if (!keys.length) return out;
  const cat = await getCatalog(STORE_MOUNT);
  const live = cat.products.filter((p) => p.available);
  for (const key of keys) {
    const [rule, handle] = key.split(":") as [DynamicRule, string | undefined];
    let list: ProductDrop[] = [];
    if (rule === "bestsellers") {
      // The storefront's own "Best selling" count: the last 5,000 orders that were not cancelled.
      const sold = await loadSoldByTitle();
      const n = (p: ProductDrop) => sold.get(p.title.trim().toLowerCase()) ?? 0;
      list = [...live].sort((a, b) => n(b) - n(a));
    } else if (rule === "collection") {
      list = (cat.collectionByHandle.get(handle ?? "")?.products ?? []).filter((p) => p.available);
    } else {
      list = [...live].sort((a, b) => String(b.created_at ?? "").localeCompare(String(a.created_at ?? "")));
    }
    out[key] = list.slice(0, 12).map(dropToEmail);
  }
  return out;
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
