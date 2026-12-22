import "server-only";
import { getServerSupabase } from "@/lib/supabase/server";
import { handleize } from "@/lib/storefront-data";
import { metaContentId } from "@/lib/meta-ids";
import { getStoreName } from "@/lib/store-name-server";

/**
 * The store's products as Meta's catalog rows, one row per variant.
 *
 * Used by the feed link (/api/catalog-feed, which Meta Commerce Manager pulls
 * on a schedule) and by "Sync catalog" on Channels -> Meta, so the two can
 * never disagree.
 *
 *   id             the variant's SKU (or its id when it has none) - the same
 *                  id every pixel and server event sends as content_ids, which
 *                  is what lets Meta tie views, carts and sales to products
 *   item_group_id  the product's handle, so Meta groups a product's variants
 *   link           the product page on the storefront
 *
 * Only active variants with a price are listed, as on the storefront.
 */

export const CATALOG_CURRENCY = "EGP";

/**
 * The brand Meta shows for a product with no vendor of its own: the shop's name
 * (Settings → General), since one build serves every store on the platform.
 * META_CATALOG_BRAND overrides it for a store whose catalog already carries a
 * different brand (BeautyBar's is "Fashion Beauty Bar"), so its listings stay
 * as they are.
 */
async function catalogBrand(): Promise<string> {
  return (process.env.META_CATALOG_BRAND ?? "").trim() || (await getStoreName()) || "Store";
}

export type CatalogRow = {
  id: string;
  item_group_id: string;
  title: string;
  description: string;
  availability: "in stock" | "out of stock";
  condition: "new";
  price: string;
  link: string;
  image_link: string;
  brand: string;
  product_type: string;
  quantity_to_sell_on_facebook: number;
};

type Item = {
  id: string;
  product_name: string | null;
  products?: { handle?: string | null; description?: string | null } | null;
  variant_title: string | null;
  sku: string | null;
  category: string | null;
  vendor?: string | null;
  price: number | string | null;
  status: string | null;
  image_url: string | null;
};

export async function catalogRows(site: string): Promise<CatalogRow[]> {
  const supabase = getServerSupabase();
  const items: Item[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supabase
      .from("inventory_items")
      .select("id,product_name,variant_title,sku,category,vendor,price,status,image_url,products(handle,description)")
      .range(from, from + 999);
    if (error) throw new Error(error.message);
    items.push(...((data ?? []) as unknown as Item[]));
    if (!data || data.length < 1000) break;
  }
  const stock = new Map<string, number>();
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supabase.from("inventory_levels").select("item_id,available").range(from, from + 999);
    if (error) throw new Error(error.message);
    for (const l of data ?? []) {
      const id = String(l.item_id);
      stock.set(id, (stock.get(id) ?? 0) + (Number(l.available) || 0));
    }
    if (!data || data.length < 1000) break;
  }

  const CATALOG_BRAND = await catalogBrand();
  const rows: CatalogRow[] = [];
  for (const it of items) {
    if ((it.status ?? "active") !== "active" || !(Number(it.price) > 0) || !it.image_url) continue;
    const qty = Math.max(0, stock.get(it.id) ?? 0);
    // The stored handle, not one computed from the name: these links live in
    // Meta for a long time, and a renamed product keeps its handle (or redirects).
    const handle = it.products?.handle || handleize(it.product_name ?? "");
    // "Default Title" is what a product without options calls its only variant: not part of a name.
    const variant = it.variant_title && !/^default title$/i.test(it.variant_title.trim()) ? it.variant_title : null;
    const title = [it.product_name, variant].filter(Boolean).join(" - ");
    const desc = String(it.products?.description || `${it.product_name ?? ""}${it.category ? " — " + it.category : ""} من ${CATALOG_BRAND}`)
      .replace(/<[^>]*>/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 5000);
    rows.push({
      id: metaContentId(it.sku, it.id),
      item_group_id: handle,
      title: title.slice(0, 200),
      description: desc || title,
      availability: qty > 0 ? "in stock" : "out of stock",
      condition: "new",
      price: `${Number(it.price ?? 0).toFixed(2)} ${CATALOG_CURRENCY}`,
      link: `${site}/shop/products/${encodeURIComponent(handle)}`,
      image_link: it.image_url,
      brand: (it.vendor ?? "").trim() || CATALOG_BRAND,
      product_type: it.category ?? "",
      quantity_to_sell_on_facebook: qty,
    });
  }
  return rows;
}
