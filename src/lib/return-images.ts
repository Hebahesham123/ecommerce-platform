import "server-only";

import type { getServerSupabase } from "@/lib/supabase/server";

/**
 * The picture to show beside a returned or exchanged line.
 *
 * A return line carries a copy of the image URL from the moment the order was
 * placed. That copy goes stale: products get re-uploaded, an imported order
 * still points at the old Shopify CDN or at a `shopify://` pointer the browser
 * cannot open, and many older lines never had one at all. So the product as it
 * is now comes first: the variant the line points at, then the same SKU, then
 * the same product name. The saved copy is only the last resort, and only
 * when it is a link a browser can actually load.
 *
 * Read-only, and never fatal: if the lookup fails, the lines keep whatever
 * picture they had. A missing thumbnail must not stop a return being handled.
 */

type Supa = ReturnType<typeof getServerSupabase>;
type Row = Record<string, unknown>;

export type ImageLine = {
  itemId: string | null;
  sku: string | null;
  productName: string;
  imageUrl: string | null;
};

/** A URL a browser can load: our own path, or http(s). Nothing else. */
export function loadableImage(u: unknown): string | null {
  if (typeof u !== "string") return null;
  const s = u.trim();
  if (!s) return null;
  if (s.startsWith("/") && !s.startsWith("//")) return s;
  if (/^https?:\/\//i.test(s)) return s;
  return null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const uniq = (xs: (string | null | undefined)[]) =>
  Array.from(new Set(xs.filter((x): x is string => !!x && x.trim() !== "")));

/** Fills `imageUrl` on each line in place with the best picture available. */
export async function fillReturnImages(supabase: Supa, lines: ImageLine[]): Promise<void> {
  if (!lines.length) return;
  try {
    const ids = uniq(lines.map((l) => l.itemId)).filter((id) => UUID.test(id));
    const skus = uniq(lines.map((l) => l.sku));
    const names = uniq(lines.map((l) => l.productName));

    const pick = "id,sku,product_name,image_url";
    const [byIdRes, bySkuRes, byNameRes] = await Promise.all([
      ids.length ? supabase.from("inventory_items").select(pick).in("id", ids) : Promise.resolve({ data: [] }),
      skus.length
        ? supabase.from("inventory_items").select(pick).in("sku", skus).not("image_url", "is", null)
        : Promise.resolve({ data: [] }),
      names.length
        ? supabase.from("inventory_items").select(pick).in("product_name", names).not("image_url", "is", null)
        : Promise.resolve({ data: [] }),
    ]);

    const byId = new Map<string, string>();
    for (const r of (byIdRes.data ?? []) as Row[]) {
      const url = loadableImage(r.image_url);
      if (url) byId.set(String(r.id), url);
    }
    // First loadable picture per SKU / name wins; any variant of the same
    // product is a fair picture of what is being sent back.
    const bySku = new Map<string, string>();
    for (const r of (bySkuRes.data ?? []) as Row[]) {
      const url = loadableImage(r.image_url);
      const key = String(r.sku ?? "");
      if (url && key && !bySku.has(key)) bySku.set(key, url);
    }
    const byName = new Map<string, string>();
    for (const r of (byNameRes.data ?? []) as Row[]) {
      const url = loadableImage(r.image_url);
      const key = String(r.product_name ?? "");
      if (url && key && !byName.has(key)) byName.set(key, url);
    }

    for (const l of lines) {
      l.imageUrl =
        (l.itemId ? byId.get(l.itemId) : undefined) ??
        (l.sku ? bySku.get(l.sku) : undefined) ??
        byName.get(l.productName) ??
        loadableImage(l.imageUrl);
    }
  } catch {
    // Keep what the lines already had, minus anything a browser cannot open.
    for (const l of lines) l.imageUrl = loadableImage(l.imageUrl);
  }
}
