import "server-only";
import {
  descriptionHtml,
  type Catalog,
  type CollectionDrop,
  type ProductDrop,
  type VariantDrop,
} from "@/lib/storefront-data";
import { pickText, isArabicText, type Locale, type ProductTranslations } from "@/lib/content-translations";
import { localizePath, type HandleTable } from "@/lib/localized-urls";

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

function liveCopy(base: ProductDrop, patch: Record<string, unknown>, variant?: (v: VariantDrop) => VariantDrop): ProductDrop {
  const copy = { ...base, ...patch } as ProductDrop;
  for (const k of LIVE_FIELDS) {
    // With translated variants, the product's variant mirrors are the
    // translated copies of whatever the original points at right now.
    const mapped = variant && k !== "available" && k !== "quantity_available";
    Object.defineProperty(copy, k, {
      get: () => {
        const v = (base as Record<string, unknown>)[k];
        return mapped && v ? variant!(v as VariantDrop) : v;
      },
      enumerable: true,
      configurable: true,
    });
  }
  return copy;
}

/** Variant fields refreshProductStock rewrites in place: read through to the original. */
const LIVE_VARIANT_FIELDS = ["available", "inventory_quantity"] as const;

/**
 * A product's variants with their option values (the variant titles) in one
 * language, from the stored option map (Translate & Adapt). Same copies every
 * time for the same variant, stock read through to the original.
 */
function variantTranslator(options: Record<string, string> | undefined) {
  if (!options || !Object.keys(options).length) return null;
  const done = new Map<VariantDrop, VariantDrop>();
  return (v: VariantDrop): VariantDrop => {
    const hit = done.get(v);
    if (hit) return hit;
    const title = String(v.title ?? "");
    const t = options[title];
    if (!t) {
      done.set(v, v);
      return v;
    }
    const copy = { ...v, title: t, option1: t, options: [t] } as VariantDrop;
    const name = String((v as Record<string, unknown>).name ?? "");
    if (name.endsWith(` - ${title}`)) (copy as Record<string, unknown>).name = name.slice(0, -title.length) + t;
    for (const k of LIVE_VARIANT_FIELDS) {
      Object.defineProperty(copy, k, {
        get: () => (v as Record<string, unknown>)[k],
        enumerable: true,
        configurable: true,
      });
    }
    done.set(v, copy);
    return copy;
  };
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
    const variant = variantTranslator(t?.[locale]?.options);
    if (variant) {
      const opts = t![locale]!.options!;
      patch.variants = p.variants.map(variant);
      const owv = (p.options_with_values as { name?: string; values?: string[]; selected_value?: string }[] | undefined) ?? [];
      patch.options_with_values = owv.map((o) => ({
        ...o,
        name: opts[String(o.name ?? "")] ?? o.name,
        values: (o.values ?? []).map((x) => opts[x] ?? x),
        selected_value: o.selected_value ? (opts[o.selected_value] ?? o.selected_value) : o.selected_value,
      }));
      patch.options = ((p.options as string[] | undefined) ?? []).map((n) => opts[n] ?? n);
    }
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
    const copy = liveCopy(p, patch, variant ?? undefined);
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
  for (const [id, hit] of catalog.variantById) {
    const product = localize(hit.product);
    // The translated copy of this variant, when its product has one.
    const i = hit.product.variants.indexOf(hit.variant);
    const variant = product !== hit.product && i >= 0 ? (product.variants[i] ?? hit.variant) : hit.variant;
    variantById.set(id, { variant, product });
  }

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
    for (const v of Object.values(t.ar?.options ?? {})) add(v);
    if (out.size >= limit) break;
  }
  for (const t of catalog.collectionText?.values() ?? []) {
    add(t.ar?.title);
    add(t.ar?.description);
  }
  return [...out];
}

// =============================================================================
// Localized URLs: the catalogue's addresses in one language
// =============================================================================

const relinked = new WeakMap<Catalog, Map<string, Catalog>>();

/**
 * The catalogue with its addresses in one language (localized URLs): every
 * product, variant and collection url under `to` (the language's mount,
 * "/shop/ar") with the translated handle where there is one, and the lookups
 * answering to the translated handles as well as the original ones. Handles
 * themselves stay the originals (themes key collections['bags'] by them).
 * Same copies for the same catalogue and key; stock read through to the
 * cached drops, as localizeCatalog's copies do. Nothing to change → the
 * catalogue itself.
 */
export function relinkCatalog(
  catalog: Catalog,
  from: string,
  to: string,
  t: { product: HandleTable; collection: HandleTable },
  key: string,
): Catalog {
  if (from === to && !t.product.toLocal.size && !t.collection.toLocal.size) return catalog;
  let byKey = relinked.get(catalog);
  const known = byKey?.get(key);
  if (known) return known;

  const path = (u: unknown): string => {
    const s = String(u ?? "");
    return s === from || s.startsWith(`${from}/`) || s.startsWith(`${from}?`) ? s.slice(from.length) || "/" : "";
  };
  const relink = (u: unknown): string => {
    const p = path(u);
    if (!p) return String(u ?? "");
    const local = localizePath(p, t);
    return local === "/" ? `${to}/` : `${to}${local}`;
  };

  const collectionUrl = new Map<string, string>();
  for (const c of catalog.collections) collectionUrl.set(c.handle, relink(c.url));

  const done = new Map<ProductDrop, ProductDrop>();
  const copyProduct = (p: ProductDrop): ProductDrop => {
    const hit = done.get(p);
    if (hit) return hit;
    const url = relink(p.url);
    const variants = new Map<VariantDrop, VariantDrop>();
    const variant = (v: VariantDrop): VariantDrop => {
      let out = variants.get(v);
      if (!out) {
        out = { ...v, url: relink((v as Record<string, unknown>).url) } as VariantDrop;
        for (const k of LIVE_VARIANT_FIELDS) {
          Object.defineProperty(out, k, { get: () => (v as Record<string, unknown>)[k], enumerable: true, configurable: true });
        }
        variants.set(v, out);
      }
      return out;
    };
    const links = (p.collections as { handle?: string; url?: string }[] | undefined) ?? [];
    const copy = liveCopy(
      p,
      {
        url,
        variants: p.variants.map(variant),
        collections: links.map((l) => (l.handle && collectionUrl.has(l.handle) ? { ...l, url: collectionUrl.get(l.handle) } : l)),
      },
      variant,
    );
    done.set(p, copy);
    return copy;
  };

  const products = catalog.products.map(copyProduct);
  const collections: CollectionDrop[] = catalog.collections.map((c) => ({
    ...c,
    url: collectionUrl.get(c.handle) ?? c.url,
    products: c.products.map(copyProduct),
  }));
  const productByHandle = new Map<string, ProductDrop>();
  for (const [h, p] of catalog.productByHandle) {
    const copy = copyProduct(p);
    productByHandle.set(h, copy);
    const local = t.product.toLocal.get(h);
    if (local && !catalog.productByHandle.has(local)) productByHandle.set(local, copy);
  }
  const collectionByHandle = new Map<string, CollectionDrop>();
  for (const c of collections) {
    collectionByHandle.set(c.handle, c);
    const local = t.collection.toLocal.get(c.handle);
    if (local && !catalog.collectionByHandle.has(local)) collectionByHandle.set(local, c);
  }
  const variantById = new Map<string, { variant: VariantDrop; product: ProductDrop }>();
  for (const [id, hit] of catalog.variantById) {
    const product = copyProduct(hit.product);
    const i = hit.product.variants.indexOf(hit.variant);
    variantById.set(id, { variant: i >= 0 ? (product.variants[i] ?? hit.variant) : hit.variant, product });
  }
  const out: Catalog = { ...catalog, products, collections, productByHandle, collectionByHandle, variantById };
  if (!byKey) relinked.set(catalog, (byKey = new Map()));
  byKey.set(key, out);
  return out;
}
