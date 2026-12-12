import "server-only";
import type { Catalog, ProductDrop } from "@/lib/storefront-data";

/**
 * "You may also like": the products most like this one, for the shop, the
 * website and the app.
 *
 * Scored on what the catalog knows - the same product type, category and
 * brand, shared tags, a similar price - with how well a product sells as the
 * tie-breaker, so the row is useful even when nobody has bought this product
 * yet. Only products a shopper can actually buy are offered (in stock, with a
 * photo), never the product itself or another listing of it.
 *
 * When an AI key is set, ai-recommend re-orders these candidates; this is the
 * pool it chooses from and the answer whenever it cannot.
 */

const lc = (v: unknown) => String(v ?? "").trim().toLowerCase();

export function recommendable(p: ProductDrop): boolean {
  return Boolean(p.featured_image) && p.available !== false;
}

export function similarProducts(catalog: Catalog, target: ProductDrop, limit = 8): ProductDrop[] {
  const tType = lc(target.type);
  const tCat = lc(target.category);
  const tVendor = lc(target.vendor);
  const tTitle = lc(target.title);
  const tTags = new Set((target.tags ?? []).map(lc).filter(Boolean));
  const tPrice = Number(target.price_min ?? target.price ?? 0);

  const scored: { p: ProductDrop; score: number }[] = [];
  for (const p of catalog.products) {
    if (p === target || String(p.handle) === String(target.handle) || String(p.id) === String(target.id)) continue;
    if (lc(p.title) === tTitle) continue;
    if (!recommendable(p)) continue;
    let score = 0;
    if (tType && lc(p.type) === tType) score += 4;
    if (tCat && lc(p.category) === tCat) score += 3;
    if (tVendor && lc(p.vendor) === tVendor) score += 2;
    let shared = 0;
    for (const t of p.tags ?? []) if (tTags.has(lc(t))) shared += 1;
    score += Math.min(shared, 4);
    const price = Number(p.price_min ?? p.price ?? 0);
    if (tPrice > 0 && price > 0) {
      const ratio = Math.min(price, tPrice) / Math.max(price, tPrice);
      score += ratio >= 0.75 ? 2 : ratio >= 0.5 ? 1 : 0;
    }
    if (score <= 0) continue;
    scored.push({ p, score });
  }

  const sold = (p: ProductDrop) => Number(p.sold_count ?? 0);
  scored.sort((a, b) => b.score - a.score || sold(b.p) - sold(a.p) || String(a.p.title).localeCompare(String(b.p.title)));

  const out = scored.slice(0, limit).map((x) => x.p);
  // A product with nothing in common with the rest still gets a full row:
  // the best sellers, then anything buyable.
  if (out.length < limit) {
    const have = new Set(out.map((p) => String(p.handle)));
    have.add(String(target.handle));
    const rest = catalog.products
      .filter((p) => !have.has(String(p.handle)) && lc(p.title) !== tTitle && recommendable(p))
      .sort((a, b) => sold(b) - sold(a));
    for (const p of rest) {
      if (out.length >= limit) break;
      out.push(p);
    }
  }
  return out;
}
