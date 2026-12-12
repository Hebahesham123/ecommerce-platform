import "server-only";
import {
  descriptionHtml,
  type Catalog,
  type CollectionDrop,
  type ProductDrop,
  type VariantDrop,
} from "@/lib/storefront-data";
import { pickText, isArabicText, type Locale, type ProductTranslations } from "@/lib/content-translations";

/**
 * The catalogue in one language: product and collection titles, descriptions
 * and SEO text taken from their stored translations (0088), with the fallback
 * in lib/content-translations.ts.
 *
 * The cached catalogue itself is never touched - an Arabic and an English
 * request may be rendering from it at the same moment - so the drops that
 * change are copies, and the ones that do not are the same objects. A shop
 * with no translations gets its catalogue back as it was, for nothing.
 *
 * refreshProductStock updates a product's stock on the cached drops in place,
 * after this copy may already have been made. So the copy reads those few
 * fields through to the original instead of holding its own: the variants are
 * shared outright, and the product-level mirrors are getters.
 */

const cache = new WeakMap<Catalog, Partial<Record<Locale, Catalog>>>();

/** Fields refreshProductStock rewrites on the cached product. */
const LIVE_FIELDS = [
  "available",
  "first_available_variant",
  "selected_or_first_available_variant",
  "quantity_available",
] as const;

function liveCopy(base: ProductDrop, patch: Record<string, unknown>): ProductDrop {
  const copy = { ...base, ...patch } as ProductDrop;
  for (const k of LIVE_FIELDS) {
    Object.defineProperty(copy, k, {
      get: () => (base as Record<string, unknown>)[k],
      enumerable: true,
      configurable: true,
    });
  }
  return copy;
}

export function localizeCatalog(catalog: Catalog, locale: Locale): Catalog {
  const products = catalog.productText;
  const collections = catalog.collectionText;
  if (!products?.size && !collections?.size) return catalog;

  const known = cache.get(catalog);
  if (known?.[locale]) return known[locale]!;

  // Collections first: a product carries its collections' titles in
  // product.collections, so it is copied when one of those changes too.
  const collectionTitle = new Map<string, string>();
  for (const c of catalog.collections) {
    const t = collections?.get(c.handle);
    if (!t) continue;
    const title = pickText(t, locale, "title", String(c.title ?? ""));
    if (title !== c.title) collectionTitle.set(c.handle, title);
  }

  const swapped = new Map<ProductDrop, ProductDrop>();
  const localize = (p: ProductDrop): ProductDrop => {
    const done = swapped.get(p);
    if (done) return done;
    const t = products?.get(p.handle);
    const links = (p.collections as { handle?: string; title?: string }[] | undefined) ?? [];
    const linksChange = links.some((l) => l.handle && collectionTitle.has(l.handle));
    if (!t && !linksChange) {
      swapped.set(p, p);
      return p;
    }
    const patch: Record<string, unknown> = {};
    if (t) {
      const title = pickText(t, locale, "title", String(p.title ?? ""));
      patch.title = title;
      patch.seo_title = seoField(t, locale, "seo_title", "title", String(p.seo_title ?? ""));
      patch.seo_description = seoField(t, locale, "seo_description", "description", String(p.seo_description ?? ""));
      // No description here: listings carry none (it is loaded on the
      // product's own page, where localizedDescription picks the language).
    }
    if (linksChange) {
      patch.collections = links.map((l) =>
        l.handle && collectionTitle.has(l.handle) ? { ...l, title: collectionTitle.get(l.handle) } : l,
      );
    }
    const copy = liveCopy(p, patch);
    swapped.set(p, copy);
    return copy;
  };

  const localizedProducts = catalog.products.map(localize);
  const localizedCollections: CollectionDrop[] = catalog.collections.map((c) => {
    const items = c.products.map(localize);
    const t = collections?.get(c.handle);
    const changed = items.some((p, i) => p !== c.products[i]);
    if (!t && !changed) return c;
    const out: CollectionDrop = { ...c, products: items };
    if (t) {
      out.title = collectionTitle.get(c.handle) ?? c.title;
      const description = pickText(t, locale, "description", String(c.description ?? ""));
      out.description = description;
    }
    return out;
  });

  const productByHandle = new Map<string, ProductDrop>();
  for (const [h, p] of catalog.productByHandle) productByHandle.set(h, localize(p));
  const collectionByHandle = new Map(localizedCollections.map((c) => [c.handle, c]));
  const variantById = new Map<string, { variant: VariantDrop; product: ProductDrop }>();
  for (const [id, hit] of catalog.variantById) variantById.set(id, { variant: hit.variant, product: localize(hit.product) });

  const out: Catalog = {
    ...catalog,
    products: localizedProducts,
    collections: localizedCollections,
    productByHandle,
    collectionByHandle,
    variantById,
  };
  cache.set(catalog, { ...(known ?? {}), [locale]: out });
  return out;
}

/**
 * An SEO field in one language. When the language has its own title but no
 * SEO title, the page uses that title (empty here) rather than borrowing the
 * other language's SEO text - an Arabic page with an English <title> is worse
 * than one with the Arabic product name.
 */
function seoField(
  t: ProductTranslations,
  locale: Locale,
  key: "seo_title" | "seo_description",
  sibling: "title" | "description",
  base: string,
): string {
  const own = t[locale]?.[key];
  if (own) return own;
  if (t[locale]?.[sibling]) return "";
  return pickText(t, locale, key, base);
}

/**
 * A product page's description in one language. `loaded` is the original,
 * read off the variants (loadProductDetail), already as HTML.
 */
export function localizedDescription(catalog: Catalog, handle: string, locale: Locale, loaded: string): string {
  const t = catalog.productText?.get(handle);
  if (!t) return loaded;
  const own = t[locale]?.description;
  if (own) return descriptionHtml(own);
  if (locale === "ar") {
    if (isArabicText(loaded)) return loaded;
    if (t.en?.description) return descriptionHtml(t.en.description);
  }
  return loaded;
}

/**
 * The stored Arabic text that has no Arabic letters in it - a title that is
 * only a brand name, a feature line "100 ml". The injected translator skips
 * any text with Arabic letters already, so these are the only stored strings
 * it would otherwise send to machine translation and mangle. Split the way
 * descriptionHtml splits, so each entry matches one text node on the page.
 */
export function latinArabicStrings(catalog: Catalog, limit = 2000): string[] {
  const out = new Set<string>();
  const add = (s: string | undefined) => {
    for (const line of String(s ?? "").split(/\n/)) {
      const v = line.trim().replace(/^[•\-*]\s+/, "");
      if (v && /[A-Za-z]/.test(v) && !/[؀-ۿ]/.test(v) && v.length <= 300) out.add(v);
      if (out.size >= limit) return;
    }
  };
  for (const t of catalog.productText?.values() ?? []) {
    add(t.ar?.title);
    add(t.ar?.description);
    if (out.size >= limit) break;
  }
  for (const t of catalog.collectionText?.values() ?? []) {
    add(t.ar?.title);
    add(t.ar?.description);
  }
  return [...out];
}
