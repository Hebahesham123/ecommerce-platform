import "server-only";
import { getServerSupabase, isSupabaseConfigured } from "@/lib/supabase/server";

/**
 * Custom bundles (migration 0091, Products → Bundles).
 *
 * A bundle is a normal product with one variant of its own (its price, its
 * picture, its page on the storefront) plus a list of components in
 * bundle_components: which variants it contains and how many of each.
 *
 *  - Stock: a bundle can be sold as many times as its scarcest component
 *    allows, floor(available ÷ quantity), so it shows sold out on the
 *    storefront the moment one component runs out. (bundleStock)
 *  - Checkout: the bundle line becomes its components, each carrying a share
 *    of the bundle price in proportion to its own price, and labelled with the
 *    bundle's name. Stock is then deducted from the real components by the
 *    usual order function, and fulfillment, returns, cancelling and restocking
 *    all work per item with nothing special for bundles. (expandBundleLines)
 *
 * Everything here tolerates the table not existing yet: no bundles, no change.
 */

type Row = Record<string, unknown>;
const num = (v: unknown) => (Number.isFinite(Number(v)) ? Number(v) : 0);

/** How many of a tracked bundle could be sold if a component is untracked. */
const UNTRACKED_SETS = 999;

export type BundleComponentRow = {
  bundleItemId: string;
  componentItemId: string;
  quantity: number;
};

async function componentsFor(bundleIds?: string[]): Promise<BundleComponentRow[]> {
  if (!isSupabaseConfigured()) return [];
  try {
    let q = getServerSupabase().from("bundle_components").select("bundle_item_id,component_item_id,quantity").order("sort");
    if (bundleIds) {
      if (!bundleIds.length) return [];
      q = q.in("bundle_item_id", bundleIds);
    }
    const { data, error } = await q;
    if (error) return [];
    return ((data ?? []) as Row[]).map((r) => ({
      bundleItemId: String(r.bundle_item_id),
      componentItemId: String(r.component_item_id),
      quantity: Math.max(1, Math.round(num(r.quantity))),
    }));
  } catch {
    return [];
  }
}

/**
 * Sellable sets per bundle variant id. Only bundles appear in the map; pass
 * ids to limit it (the product-page refresh), or nothing for the whole shop.
 */
export async function bundleStock(bundleIds?: string[]): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  const comps = await componentsFor(bundleIds);
  if (!comps.length) return out;
  try {
    const ids = [...new Set(comps.map((c) => c.componentItemId))];
    const { data } = await getServerSupabase()
      .from("inventory_items")
      .select("id,tracked,status,inventory_levels(on_hand,committed)")
      .in("id", ids);
    const avail = new Map<string, number>();
    for (const r of (data ?? []) as Row[]) {
      const levels = Array.isArray(r.inventory_levels) ? (r.inventory_levels as Row[]) : [];
      const sellable = String(r.status ?? "active") === "active";
      const tracked = r.tracked === undefined ? true : Boolean(r.tracked);
      const qty = levels.reduce((s, l) => s + Math.max(0, num(l.on_hand) - num(l.committed)), 0);
      avail.set(String(r.id), !sellable ? 0 : tracked ? qty : UNTRACKED_SETS * 1000);
    }
    for (const c of comps) {
      const sets = Math.floor((avail.get(c.componentItemId) ?? 0) / c.quantity);
      out.set(c.bundleItemId, Math.min(out.get(c.bundleItemId) ?? Number.POSITIVE_INFINITY, sets));
    }
    for (const [k, v] of out) out.set(k, Math.min(v, UNTRACKED_SETS));
  } catch {
    /* no stock information: leave bundles as they are */
  }
  return out;
}

/**
 * Give catalog rows of bundle variants the stock their components allow, in
 * the shape the catalog already understands (tracked, one level).
 */
export function applyBundleStock(rows: Row[], stock: Map<string, number>): void {
  if (!stock.size) return;
  for (const r of rows) {
    const sets = stock.get(String(r.id));
    if (sets === undefined) continue;
    r.tracked = true;
    r.inventory_levels = [{ on_hand: sets, committed: 0, incoming: 0 }];
  }
}

type Line = {
  itemId: string;
  productName: string;
  variantTitle: string | null;
  sku: string | null;
  imageUrl: string | null;
  price: number;
  quantity: number;
};

/**
 * Replace each bundle line with its components. The bundle's price per set is
 * shared across the components in proportion to their own prices (so a later
 * return of one piece refunds a fair part), and the pieces add back up to the
 * bundle price.
 */
export async function expandBundleLines<T extends Line>(lines: T[]): Promise<{ ok: true; lines: T[] } | { ok: false; error: string }> {
  const comps = await componentsFor(lines.map((l) => l.itemId));
  if (!comps.length) return { ok: true, lines };
  const byBundle = new Map<string, BundleComponentRow[]>();
  for (const c of comps) {
    if (!byBundle.has(c.bundleItemId)) byBundle.set(c.bundleItemId, []);
    byBundle.get(c.bundleItemId)!.push(c);
  }
  const { data, error } = await getServerSupabase()
    .from("inventory_items")
    .select("id,product_name,variant_title,sku,image_url,price,status")
    .in("id", [...new Set(comps.map((c) => c.componentItemId))]);
  if (error) return { ok: false, error: error.message };
  const items = new Map(((data ?? []) as Row[]).map((r) => [String(r.id), r]));

  const out: T[] = [];
  for (const line of lines) {
    const parts = byBundle.get(line.itemId);
    if (!parts) {
      out.push(line);
      continue;
    }
    const rows = parts.map((p) => ({ p, r: items.get(p.componentItemId) }));
    if (rows.some((x) => !x.r || String(x.r.status ?? "active") !== "active")) return { ok: false, error: "item_unavailable" };
    const listTotal = rows.reduce((s, x) => s + num(x.r!.price) * x.p.quantity, 0);
    const label = `Bundle · ${line.productName}`;
    let allocated = 0;
    rows.forEach((x, i) => {
      const share = listTotal > 0 ? (num(x.r!.price) * x.p.quantity) / listTotal : 1 / rows.length;
      // The last piece takes whatever rounding left, so the set adds up exactly.
      const perSet = i === rows.length - 1 ? line.price - allocated : Math.round(line.price * share * 100) / 100;
      allocated += perSet;
      const unit = Math.round((perSet / x.p.quantity) * 100) / 100;
      const variant = x.r!.variant_title && x.r!.variant_title !== "Default Title" ? String(x.r!.variant_title) : null;
      out.push({
        ...line,
        itemId: x.p.componentItemId,
        productName: String(x.r!.product_name ?? ""),
        variantTitle: variant ? `${variant} · ${label}` : label,
        sku: (x.r!.sku as string) ?? null,
        imageUrl: (x.r!.image_url as string) ?? line.imageUrl,
        price: unit,
        quantity: line.quantity * x.p.quantity,
      });
    });
  }
  return { ok: true, lines: out };
}
