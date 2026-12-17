/* eslint-disable @typescript-eslint/no-explicit-any */
import { applyBundleStock, bundleStock } from "@/lib/bundles";
import "server-only";
import { getServerSupabase, isSupabaseConfigured } from "@/lib/supabase/server";
import {
  matchesCollection,
  sortProducts as sortCollection,
  isProductSort,
  cleanRules,
  type CollectionRule,
  type MatchableProduct,
  type ProductSort,
} from "@/lib/collections";
import {
  cleanCollectionTranslations,
  cleanProductTranslations,
  hasTranslations,
  type CollectionTranslations,
  type ProductTranslations,
} from "@/lib/content-translations";

/**
 * Turns the dashboard's inventory into the Shopify-shaped drops a Liquid theme
 * expects (`product`, `collection`, `variant`, `image`, …).
 *
 *   inventory_items   → one row per VARIANT; rows sharing product_name are one product
 *   inventory_levels  → per-location stock; available = on_hand - committed
 *   category          → the collection a product belongs to
 *
 * Money is exposed in minor units (piastres/cents) because that is what the
 * `money` family of Liquid filters divides by 100.
 */

// ---- Types ------------------------------------------------------------------
export type ImageDrop = Record<string, unknown>;

export type VariantDrop = {
  id: string;
  title: string;
  sku: string | null;
  barcode: string | null;
  price: number;
  compare_at_price: number | null;
  available: boolean;
  inventory_quantity: number;
  [k: string]: unknown;
};

export type ProductDrop = {
  id: string;
  handle: string;
  title: string;
  url: string;
  available: boolean;
  price: number;
  price_min: number;
  price_max: number;
  variants: VariantDrop[];
  tags: string[];
  [k: string]: unknown;
};

export type CollectionDrop = {
  id: string;
  handle: string;
  title: string;
  url: string;
  products: ProductDrop[];
  products_count: number;
  [k: string]: unknown;
};

export type ShopInfo = {
  name: string;
  currency: string;
  email: string;
  phone: string;
  description: string;
  address: Record<string, unknown>;
};

/** A navigation menu as stored in the dashboard, ready for `linklists`. */
export type MenuDef = {
  handle: string;
  title: string;
  items: MenuItemDef[];
};
export type MenuItemDef = {
  title: string;
  url: string;
  children: MenuItemDef[];
};

export type Catalog = {
  shop: ShopInfo;
  products: ProductDrop[];
  collections: CollectionDrop[];
  /** Merchant-built menus; empty means "fall back to collections". */
  menus: MenuDef[];
  productByHandle: Map<string, ProductDrop>;
  collectionByHandle: Map<string, CollectionDrop>;
  variantById: Map<string, { variant: VariantDrop; product: ProductDrop }>;
  /** Rows the storefront hides (draft/archived/unpriced) — useful for diagnostics. */
  hiddenCount: number;
  /**
   * Stored Arabic / English text (0088), by handle, for the products and
   * collections that have any. Kept beside the drops rather than on them so
   * it never rides along into product JSON; lib/catalog-locale.ts applies it.
   */
  productText?: Map<string, ProductTranslations>;
  collectionText?: Map<string, CollectionTranslations>;
};

// ---- Helpers ----------------------------------------------------------------
const num = (v: unknown): number => (v == null ? 0 : Number(v) || 0);
const numOrNull = (v: unknown): number | null =>
  v == null || v === "" ? null : Number.isFinite(Number(v)) ? Number(v) : null;
const str = (v: unknown): string | null => {
  const s = v == null ? "" : String(v).trim();
  return s ? s : null;
};
/** Decimal currency (250.00) → minor units (25000), which Liquid's money filter expects. */
const cents = (v: unknown): number => Math.round((Number(v) || 0) * 100);

export function handleize(s: unknown): string {
  return (
    String(s ?? "")
      .toLowerCase()
      .trim()
      // keep latin letters/digits and the Arabic block; everything else separates
      .replace(/[^\w؀-ۿ]+/g, "-")
      .replace(/^-+|-+$/g, "") || "item"
  );
}

/** An image "drop": prints as its URL, but also exposes .src/.alt/.width like Shopify. */
function imageDrop(src: string, alt: string, position: number): ImageDrop {
  const preview = {
    src,
    url: src,
    alt,
    width: 1200,
    height: 1200,
    aspect_ratio: 1,
  };
  const o: Record<string, unknown> = {
    id: `img-${position}`,
    src,
    url: src,
    alt,
    position,
    width: 1200,
    height: 1200,
    aspect_ratio: 1,
    media_type: "image",
    attached_to_variant: false,
    variants: [],
    preview_image: preview,
  };
  // Non-enumerable so `| json` stays clean, but `{{ image }}` still prints the URL.
  Object.defineProperty(o, "toString", { value: () => src, enumerable: false });
  return o;
}

// ---- Row → drops ------------------------------------------------------------
type Row = Record<string, unknown>;

function availableOf(r: Row): number {
  const levels = Array.isArray(r.inventory_levels) ? (r.inventory_levels as Row[]) : [];
  return levels.reduce(
    (s, l) => s + Math.max(0, num(l.on_hand) - num(l.committed)),
    0,
  );
}

function imagesOf(rows: Row[]): string[] {
  const out: string[] = [];
  for (const r of rows) {
    const gallery = Array.isArray(r.images) ? (r.images as unknown[]) : [];
    for (const g of gallery) {
      const u = str(g);
      if (u && !out.includes(u)) out.push(u);
    }
    const primary = str(r.image_url);
    if (primary && !out.includes(primary)) out.push(primary);
  }
  return out;
}

function tagsOf(rows: Row[]): string[] {
  const out: string[] = [];
  for (const r of rows) {
    const tags = Array.isArray(r.tags) ? (r.tags as unknown[]) : [];
    for (const t of tags) {
      const s = str(t);
      if (s && !out.includes(s)) out.push(s);
    }
  }
  return out;
}

function buildProduct(rows: Row[], handle: string, mount: string): ProductDrop {
  const title = String(rows[0].product_name ?? "Untitled");
  const url = `${mount}/products/${handle}`;
  const gallery = imagesOf(rows);
  const images = gallery.map((src, i) => imageDrop(src, title, i + 1));
  const featured = images[0] ?? null;

  const variants: VariantDrop[] = rows.map((r, i) => {
    const tracked = r.tracked === undefined ? true : Boolean(r.tracked);
    const qty = availableOf(r);
    const vTitle = str(r.variant_title) ?? "Default Title";
    const price = cents(r.price);
    const compare = numOrNull(r.compare_at_price);
    const vImage =
      images.find((im) => (im as any).src === str(r.image_url)) ?? featured;
    return {
      id: String(r.id),
      product_id: String(rows[0].id),
      title: vTitle,
      name: `${title} - ${vTitle}`,
      sku: str(r.sku),
      barcode: str(r.barcode),
      price,
      compare_at_price: compare != null && compare > 0 ? cents(compare) : null,
      // Untracked variants are always sellable, matching the inventory page.
      available: tracked ? qty > 0 : true,
      inventory_quantity: qty,
      inventory_management: tracked ? "shopify" : null,
      inventory_policy: "deny",
      option1: vTitle,
      option2: null,
      option3: null,
      options: [vTitle],
      requires_shipping: true,
      taxable: true,
      weight: 0,
      weight_unit: "kg",
      weight_in_unit: 0,
      featured_image: vImage,
      featured_media: vImage,
      image: vImage,
      incoming: false,
      next_incoming_date: null,
      selling_plan_allocations: [],
      unit_price: null,
      unit_price_measurement: null,
      url: `${url}?variant=${String(r.id)}`,
      position: i + 1,
    };
  });

  const prices = variants.map((v) => v.price).filter((p) => p > 0);
  const priceMin = prices.length ? Math.min(...prices) : 0;
  const priceMax = prices.length ? Math.max(...prices) : 0;
  const compares = variants
    .map((v) => v.compare_at_price)
    .filter((p): p is number => p != null && p > 0);
  const firstAvailable = variants.find((v) => v.available) ?? null;
  const hasOnlyDefault =
    variants.length === 1 && variants[0].title === "Default Title";

  const first = rows[0];
  const description = descriptionHtml(String(rows.find((r) => str(r.description))?.description ?? ""));
  // The product's search snippet (0084); empty means its own title/description.
  const seoOf = (rows.find((r) => r.products)?.products ?? null) as Record<string, unknown> | null;
  // Product-level facts, as in Shopify: the first variant that has one. Some
  // products carry the vendor or type on one variant and a blank on another,
  // and reading only the first variant dropped them out of their collections.
  const firstOf = (k: string) => rows.map((r) => str(r[k])).find(Boolean) ?? null;
  const category = firstOf("category");

  return {
    id: String(first.id),
    // The row in products. product.id above is the first variant's id, kept
    // as it was because themes use it only as an opaque key and changing it
    // would change every cart line and wishlist already stored in a browser.
    product_row_id: str(first.product_id),
    handle,
    title,
    url,
    description,
    content: description,
    seo_title: str(seoOf?.seo_title) ?? "",
    seo_description: str(seoOf?.seo_description) ?? "",
    published_at: String(first.created_at ?? ""),
    created_at: String(first.created_at ?? ""),
    updated_at: String(first.updated_at ?? ""),
    vendor: firstOf("vendor") ?? "",
    type: firstOf("product_type") ?? category ?? "",
    tags: tagsOf(rows),
    available: variants.some((v) => v.available),
    price: priceMin,
    price_min: priceMin,
    price_max: priceMax,
    price_varies: priceMin !== priceMax,
    compare_at_price: compares.length ? Math.min(...compares) : null,
    compare_at_price_min: compares.length ? Math.min(...compares) : 0,
    compare_at_price_max: compares.length ? Math.max(...compares) : 0,
    compare_at_price_varies:
      compares.length > 1 && Math.min(...compares) !== Math.max(...compares),
    featured_image: featured,
    featured_media: featured,
    images,
    media: images,
    variants,
    first_available_variant: firstAvailable,
    selected_variant: null,
    selected_or_first_available_variant: firstAvailable ?? variants[0] ?? null,
    has_only_default_variant: hasOnlyDefault,
    options: hasOnlyDefault ? ["Title"] : ["Option"],
    options_with_values: [
      {
        name: hasOnlyDefault ? "Title" : "Option",
        position: 1,
        values: variants.map((v) => v.title),
        selected_value: (firstAvailable ?? variants[0])?.title ?? "",
      },
    ],
    requires_selling_plan: false,
    selling_plan_groups: [],
    collections: [] as unknown[],
    metafields: {},
    template_suffix: "",
    gift_card: false,
    // Shopify search templates gate on this; without it search.results render blank.
    object_type: "product",
    // convenience mirrors used by some themes
    category,
    quantity_available: variants.reduce((s, v) => s + v.inventory_quantity, 0),
  };
}

function buildCollection(
  handle: string,
  title: string,
  products: ProductDrop[],
  mount: string,
  defaultSort: ProductSort = "manual",
): CollectionDrop {
  const featured = (products.find((p) => p.featured_image)?.featured_image ??
    null) as ImageDrop | null;
  return {
    id: `col-${handle}`,
    handle,
    title,
    url: `${mount}/collections/${handle}`,
    description: "",
    products,
    products_count: products.length,
    all_products_count: products.length,
    featured_image: featured,
    image: featured,
    // Borrowed from the first product until the merchant sets one.
    own_image: false,
    all_tags: [...new Set(products.flatMap((p) => p.tags))],
    tags: [],
    all_types: [...new Set(products.map((p) => String(p.type)).filter(Boolean))],
    all_vendors: [...new Set(products.map((p) => String(p.vendor)).filter(Boolean))],
    current_type: null,
    current_vendor: null,
    // The collection's own order (set in the dashboard), and Shopify's list
    // of the orders a shopper can switch to. "manual" is that default order.
    default_sort_by: defaultSort,
    sort_by: null,
    sort_options: [
      { value: "manual", name: "Featured" },
      { value: "best-selling", name: "Best selling" },
      { value: "title-ascending", name: "Alphabetically, A-Z" },
      { value: "title-descending", name: "Alphabetically, Z-A" },
      { value: "price-ascending", name: "Price, low to high" },
      { value: "price-descending", name: "Price, high to low" },
      { value: "created-ascending", name: "Date, old to new" },
      { value: "created-descending", name: "Date, new to old" },
    ],
    filters: [],
    template_suffix: "",
    published_at: "",
    metafields: {},
  };
}

// ---- Shop settings ----------------------------------------------------------
async function loadShop(): Promise<ShopInfo> {
  const fallback: ShopInfo = {
    name: "Store",
    currency: "EGP",
    email: "",
    phone: "",
    description: "",
    address: {},
  };
  try {
    const supabase = getServerSupabase();
    const { data } = await supabase
      .from("store_settings")
      .select("data")
      .eq("id", "default")
      .maybeSingle();
    const all = (data?.data ?? {}) as Record<string, unknown>;
    // Settings → General saves under its section key: `updateSection` writes
    // `{ general: { store_name, ... } }`. This read looked for the fields at
    // the top level, so it never found them — the store name, currency,
    // contact details and address typed into the settings screen reached
    // nothing, and every storefront fell back to "Store" / "EGP" no matter
    // what the merchant had filled in. The top level is still consulted
    // second, for any store seeded before the settings screen existed.
    const general = (all.general ?? {}) as Record<string, unknown>;
    const s: Record<string, unknown> = { ...all, ...general };
    return {
      name: str(s.store_name) ?? fallback.name,
      currency: str(s.currency) ?? fallback.currency,
      email: str(s.store_email) ?? "",
      phone: str(s.store_phone) ?? "",
      description: str(s.store_description) ?? "",
      address: {
        address1: str(s.address1) ?? "",
        city: str(s.city) ?? "",
        province: str(s.governorate) ?? "",
        zip: str(s.zip) ?? "",
        country: str(s.country) ?? "Egypt",
        summary: [str(s.address1), str(s.city), str(s.governorate)]
          .filter(Boolean)
          .join(", "),
      },
    };
  } catch {
    return fallback;
  }
}

// ---- Catalog assembly + cache ----------------------------------------------
// Catalog assembly over thousands of products is expensive; cache it longer so
// most navigations hit a warm catalog instead of rebuilding. Stock/price display
// can lag up to this long, but checkout re-validates stock live.
const CACHE_MS = 120_000;
// Keyed by mount: the storefront and the theme preview bake different URLs
// into their drops, so they can't share one entry.
// On globalThis: the dashboard's actions and the storefront route are separate
// bundles, so invalidateCatalog() from an action has to reach the copy the
// storefront reads, not a private one of its own.
const cache: Map<string, { at: number; value: Catalog }> = ((globalThis as { __storefrontCatalogCache?: Map<string, { at: number; value: Catalog }> }).__storefrontCatalogCache ??=
  new Map());

/** Drop the cached catalog — call after inventory edits if you want instant reflection. */
export function invalidateCatalog(): void {
  cache.clear();
}

// Catalogs that stand in for one that could not be read: no database is
// configured (as during `next build`, which gets no secrets), or a query
// failed. They are empty or partial, so they are never cached, and callers
// that publish the catalog (the sitemap) must not treat them as the store.
const failedCatalogs = new WeakSet<Catalog>();
const failedRead = (c: Catalog): Catalog => {
  failedCatalogs.add(c);
  return c;
};

/** True when `c` is an empty/partial stand-in for a catalog that could not be read. */
export function catalogReadFailed(c: Catalog): boolean {
  return failedCatalogs.has(c);
}

/** A collection defined in the dashboard (see 0010_collections.sql). */
export type CollectionDef = {
  handle: string;
  title: string;
  description: string | null;
  imageUrl: string | null;
  ruleType: "manual" | "smart" | "category" | "vendor" | "tag";
  ruleValue: string | null;
  rules: CollectionRule[];
  disjunctive: boolean;
  productsSort: ProductSort;
  /** Product names, in the order the merchant arranged them (manual only). */
  productNames: string[];
  /** Stored Arabic / English title and description (0088). */
  translations?: CollectionTranslations;
};

/** A storefront product as the collection matcher reads it (prices in EGP). */
export function matchableDrop(p: ProductDrop): MatchableProduct {
  return {
    title: String(p.title ?? ""),
    productType: (p.type as string | null) || null,
    category: (p.category as string | null) ?? null,
    vendor: (p.vendor as string | null) ?? null,
    tags: p.tags ?? [],
    variants: (p.variants ?? []).map((v) => ({
      title: v.title === "Default Title" ? "" : v.title,
      price: Number(v.price ?? 0) / 100,
      compareAt: v.compare_at_price == null ? null : Number(v.compare_at_price) / 100,
      inventory: v.inventory_management === "shopify" ? Number(v.inventory_quantity ?? 0) : null,
    })),
  };
}

/**
 * Resolve which products belong to a dashboard-defined collection, in the
 * collection's own order. Same matcher the dashboard uses, so the preview
 * count always equals what the storefront renders.
 */
function membersOf(def: CollectionDef, products: ProductDrop[]): ProductDrop[] {
  let members: ProductDrop[];
  if (def.ruleType === "manual") {
    const byName = new Map(products.map((p) => [String(p.title).trim().toLowerCase(), p]));
    members = def.productNames
      .map((n) => byName.get(n.trim().toLowerCase()))
      .filter((p): p is ProductDrop => Boolean(p));
  } else {
    members = products.filter((p) => matchesCollection(matchableDrop(p), def));
  }
  return sortCollection(members, def.productsSort, (p) => ({
    title: String(p.title ?? ""),
    price: Number(p.price_min ?? 0) / 100,
    createdAt: String(p.created_at ?? ""),
    sold: Number(p.sold_count ?? 0),
  }));
}

/**
 * Pure mapping: inventory rows → the drops a theme consumes.
 * Kept separate from the database call so it can be exercised directly.
 *
 * `defs` are the merchant's own collections. When none exist the storefront
 * falls back to grouping by `category`, which is how it behaved before the
 * Collections page existed — so a store never loses its navigation.
 */
/** The dashboard's theme preview, which only the dashboard login can open. */
export function isPreviewMount(mount: string): boolean {
  return mount.startsWith("/online-store/themes/");
}

/**
 * A plain-text description as HTML. Every description in the store is plain
 * text, and a theme prints it as HTML, which runs paragraphs and "•" lists
 * together into one block. Text that already holds tags is left alone.
 */
export function descriptionHtml(text: string): string {
  const t = text.trim();
  if (!t || /<[a-z][\s\S]*>/i.test(t) || !t.includes("\n")) return t;
  const esc = (x: string) => x.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return t
    .split(/\n\s*\n/)
    .map((block) => {
      const lines = block.split("\n").map((l) => l.trim()).filter(Boolean);
      const bullets = lines.filter((l) => /^[•\-*]\s+/.test(l));
      if (bullets.length && bullets.length === lines.length)
        return "<ul>" + lines.map((l) => "<li>" + esc(l.replace(/^[•\-*]\s+/, "")) + "</li>").join("") + "</ul>";
      const out: string[] = [];
      let list: string[] = [];
      const flush = () => {
        if (list.length) out.push("<ul>" + list.map((l) => "<li>" + esc(l) + "</li>").join("") + "</ul>");
        list = [];
      };
      const para: string[] = [];
      const flushPara = () => {
        if (para.length) out.push("<p>" + para.map(esc).join("<br>") + "</p>");
        para.length = 0;
      };
      for (const l of lines) {
        if (/^[•\-*]\s+/.test(l)) {
          flushPara();
          list.push(l.replace(/^[•\-*]\s+/, ""));
        } else {
          flush();
          para.push(l);
        }
      }
      flushPara();
      flush();
      return out.join("");
    })
    .join("");
}

export function buildCatalog(
  rows: Row[],
  shop: ShopInfo,
  mount: string,
  defs: CollectionDef[] = [],
  menus: MenuDef[] = [],
  /** Units sold per product title (lower-cased), for "Best selling". */
  sold: Map<string, number> = new Map(),
): Catalog {
  // Only sellable rows reach the theme: active status and a real price.
  //
  // The admin theme preview (behind the dashboard password) also keeps DRAFT
  // products, so the dashboard's "Preview" button can show a product exactly
  // as a customer will see it before it is published. Drafts are reachable by
  // their own page only: they join no collection, search or home listing,
  // because the preview should otherwise look like the live shop.
  const previewDrafts = isPreviewMount(mount);
  const sellable: Row[] = [];
  const drafts: Row[] = [];
  let hidden = 0;
  for (const r of rows) {
    const status = String(r.status ?? "active");
    const price = numOrNull(r.price);
    if (status === "active" && price != null && price > 0) sellable.push(r);
    else {
      hidden++;
      if (previewDrafts && status === "draft") drafts.push(r);
    }
  }

  // Group variants by the product they belong to. The name is the fallback
  // for a row written before products existed; after 0073 a trigger gives
  // every new row a product_id, so that path should stay empty.
  const groups = new Map<string, Row[]>();
  for (const r of sellable) {
    const k = str(r.product_id) ?? (str(r.product_name) ?? String(r.id)).toLowerCase();
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k)!.push(r);
  }

  // Stored Arabic / English text (0088), read off the same products join.
  const productText = new Map<string, ProductTranslations>();
  const noteText = (group: Row[], handle: string) => {
    const joined = (group.find((r) => r.products)?.products ?? null) as Record<string, unknown> | null;
    const t = cleanProductTranslations(joined?.translations);
    if (hasTranslations(t)) productText.set(handle, t);
  };

  const products: ProductDrop[] = [];
  for (const group of groups.values()) {
    // products.handle is unique in the database and survives a rename, with
    // the old handle kept as a redirect. Handleizing the name here instead
    // moved a product's address every time its title changed, and when two
    // names handleized alike the loser was renamed to "-2" — a different URL
    // depending on which row happened to be read first.
    const joined = group[0].products as { handle?: unknown } | null | undefined;
    const handle = str(joined?.handle) ?? handleize(group[0].product_name);
    products.push(buildProduct(group, handle, mount));
    noteText(group, handle);
  }

  for (const p of products) p.sold_count = sold.get(String(p.title ?? "").trim().toLowerCase()) ?? 0;

  // Merchant-defined collections win; categories are the automatic fallback.
  let defined: CollectionDrop[];
  if (defs.length) {
    defined = defs
      .filter((d) => d.handle && d.handle !== "all")
      .map((d) => {
        const c = buildCollection(d.handle, d.title, membersOf(d, products), mount, d.productsSort);
        c.description = d.description ?? "";
        if (d.imageUrl) {
          const img = imageDrop(d.imageUrl, d.title, 1);
          c.featured_image = img;
          c.image = img;
          // Hers, not the first product's. The brand wall draws these as
          // brand images and the borrowed ones as a ground to set a name over.
          c.own_image = true;
        }
        return c;
      });
  } else {
    const byCategory = new Map<string, { title: string; products: ProductDrop[] }>();
    for (const p of products) {
      const title = (p.category as string | null) ?? null;
      if (!title) continue;
      const h = handleize(title);
      if (!byCategory.has(h)) byCategory.set(h, { title, products: [] });
      byCategory.get(h)!.products.push(p);
    }
    defined = [...byCategory.entries()]
      .sort((a, b) => a[1].title.localeCompare(b[1].title))
      .map(([h, v]) => buildCollection(h, v.title, v.products, mount));
  }

  const collections: CollectionDrop[] = [
    buildCollection("all", "All products", products, mount),
    ...defined,
  ];

  // Back-link each product to the collections it appears in.
  for (const c of collections) {
    if (c.handle === "all") continue;
    for (const p of c.products) {
      (p.collections as unknown[]).push({
        id: c.id,
        handle: c.handle,
        title: c.title,
        url: c.url,
      });
    }
  }

  const productByHandle = new Map(products.map((p) => [p.handle, p]));
  if (drafts.length) {
    const draftGroups = new Map<string, Row[]>();
    for (const r of drafts) {
      const k = str(r.product_id) ?? (str(r.product_name) ?? String(r.id)).toLowerCase();
      if (!draftGroups.has(k)) draftGroups.set(k, []);
      draftGroups.get(k)!.push(r);
    }
    for (const group of draftGroups.values()) {
      const joined = group[0].products as { handle?: unknown } | null | undefined;
      const handle = str(joined?.handle) ?? handleize(group[0].product_name);
      if (!productByHandle.has(handle)) {
        productByHandle.set(handle, buildProduct(group, handle, mount));
        noteText(group, handle);
      }
    }
  }
  const collectionByHandle = new Map(collections.map((c) => [c.handle, c]));
  const collectionText = new Map<string, CollectionTranslations>();
  for (const d of defs) if (d.handle && hasTranslations(d.translations)) collectionText.set(d.handle, d.translations!);
  const variantById = new Map<string, { variant: VariantDrop; product: ProductDrop }>();
  for (const p of products)
    for (const v of p.variants) variantById.set(v.id, { variant: v, product: p });

  return {
    shop,
    products,
    collections,
    menus,
    productByHandle,
    collectionByHandle,
    variantById,
    hiddenCount: hidden,
    productText,
    collectionText,
  };
}

/**
 * Read the merchant's published collections. Returns [] when the Collections
 * migration has not been applied yet, so the storefront keeps working.
 */
/** Published collections; null when they could not be read (not "there are none"). */
async function loadCollectionDefs(): Promise<CollectionDef[] | null> {
  try {
    const supabase = getServerSupabase();
    const { data, error } = await supabase
      .from("collections")
      .select("*, collection_products(product_name, position)")
      .eq("is_published", true)
      .order("sort_order", { ascending: true })
      .order("created_at", { ascending: true });
    if (error || !data) return null;
    return (data as Row[]).map((r) => ({
      handle: String(r.handle ?? ""),
      title: String(r.title ?? ""),
      description: str(r.description),
      imageUrl: str(r.image_url),
      ruleType: (String(r.rule_type ?? "manual") as CollectionDef["ruleType"]),
      ruleValue: str(r.rule_value),
      rules: cleanRules(r.rules),
      disjunctive: r.disjunctive === true,
      productsSort: isProductSort(r.products_sort)
        ? r.products_sort
        : String(r.rule_type ?? "manual") === "manual"
          ? "manual"
          : "created-ascending",
      productNames: (Array.isArray(r.collection_products)
        ? (r.collection_products as Row[])
        : []
      )
        .slice()
        .sort((a, b) => Number(a.position ?? 0) - Number(b.position ?? 0))
        .map((m) => String(m.product_name ?? ""))
        .filter(Boolean),
      // `*` brings it once 0088 is applied; before that it is simply absent.
      translations: cleanCollectionTranslations(r.translations),
    }));
  } catch {
    return null;
  }
}

/**
 * Units sold per product, for a collection sorted "Best selling" (Shopify's
 * default). Counted from the last 5,000 orders that were not cancelled, keyed
 * by product title the way order lines name what was bought. Cached apart from
 * the catalog because it changes slowly and reads every order line.
 */
let soldCache: { at: number; value: Map<string, number> } | null = null;
async function loadSoldByTitle(): Promise<Map<string, number>> {
  if (soldCache && Date.now() - soldCache.at < 5 * 60_000) return soldCache.value;
  const out = new Map<string, number>();
  try {
    const supabase = getServerSupabase();
    const { data: orders } = await supabase
      .from("store_orders")
      .select("id,lifecycle")
      .order("created_at", { ascending: false })
      .limit(5000);
    const kept = (orders ?? [])
      .filter((o: Row) => !/cancel|void/i.test(String(o.lifecycle ?? "")))
      .map((o: Row) => String(o.id));
    for (let i = 0; i < kept.length; i += 500) {
      const { data: lines } = await supabase
        .from("store_order_items")
        .select("product_name,quantity")
        .in("order_id", kept.slice(i, i + 500));
      for (const l of (lines ?? []) as Row[]) {
        const k = String(l.product_name ?? "").trim().toLowerCase();
        const n = Math.trunc(Number(l.quantity ?? 0));
        if (k && n > 0) out.set(k, (out.get(k) ?? 0) + n);
      }
    }
  } catch {
    /* best-selling falls back to the catalog order */
  }
  soldCache = { at: Date.now(), value: out };
  return out;
}

/**
 * Read the merchant's navigation menus. Returns [] when the navigation
 * migration has not been applied, so the theme falls back to a menu built
 * from collections rather than losing its navigation entirely.
 */
async function loadMenus(): Promise<MenuDef[]> {
  try {
    const supabase = getServerSupabase();
    const [{ data: menus, error }, { data: items, error: itemsErr }] = await Promise.all([
      supabase.from("navigation_menus").select("id, handle, title").order("created_at"),
      supabase
        .from("navigation_items")
        .select("id, menu_id, parent_id, title, url, position"),
    ]);
    if (error || itemsErr || !menus) return [];

    const rowsByMenu = new Map<string, Row[]>();
    for (const r of (items ?? []) as Row[]) {
      const k = String(r.menu_id);
      if (!rowsByMenu.has(k)) rowsByMenu.set(k, []);
      rowsByMenu.get(k)!.push(r);
    }

    const toTree = (rows: Row[], parent: string | null): MenuItemDef[] =>
      rows
        .filter((r) => (r.parent_id ? String(r.parent_id) : null) === parent)
        .sort((a, b) => Number(a.position ?? 0) - Number(b.position ?? 0))
        .map((r) => ({
          title: String(r.title ?? ""),
          url: String(r.url ?? ""),
          children: toTree(rows, String(r.id)),
        }));

    return (menus as Row[])
      .map((m) => ({
        handle: String(m.handle ?? ""),
        title: String(m.title ?? ""),
        items: toTree(rowsByMenu.get(String(m.id)) ?? [], null),
      }))
      // An EMPTY menu is still a menu. Dropping it here made it an unknown
      // handle downstream, and linklists then fell back to the main menu - so
      // a footer with nothing in it rendered all 54 top-level links.
      // linklists[handle].links.size == 0 is the correct answer to "what is in
      // this empty menu".
      .filter((m) => m.handle);
  } catch {
    return [];
  }
}

export const EMPTY_SHOP: ShopInfo = {
  name: "Store",
  currency: "EGP",
  email: "",
  phone: "",
  description: "",
  address: {},
};

/**
 * Load every sellable product, grouped into Shopify-shaped drops.
 * `mount` is the storefront URL prefix (e.g. "/shop", or the theme preview
 * path) and is baked into every product/collection URL.
 */
export async function getCatalog(mount = ""): Promise<Catalog> {
  const hit = cache.get(mount);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.value;

  if (!isSupabaseConfigured()) return failedRead(buildCatalog([], EMPTY_SHOP, mount));
  const shop = await loadShop();

  let rows: Row[] = [];
  try {
    const supabase = getServerSupabase();
    // PostgREST returns at most 1000 rows per request — page through so the
    // whole catalog reaches the storefront, not just the oldest 1000 variants.
    const PAGE = 1000;

    // Ask for named columns rather than "*": `description` alone is ~40% of the
    // payload and is only ever needed on a single product's page, where it is
    // fetched on demand (loadProductDescriptions below).
    // `description` and `images` are ~60% of the payload between them and are
    // only read on a product's own page, where loadProductDetail fetches them.
    // Listings need the primary image_url, which stays.
    // products.translations is 0088. Until that is applied on a database the
    // column does not exist and asking for it fails the whole query, which
    // would empty the shop - so a refusal naming it is asked again without.
    const columnsWith = (productCols: string) =>
      "id,product_name,variant_title,sku,barcode,category,vendor,product_type," +
      "tags,price,compare_at_price,status,tracked,image_url,created_at," +
      `updated_at,product_id,products(${productCols}),` +
      "inventory_levels(on_hand,committed,incoming)";
    const WITH_TEXT = columnsWith("handle,title,seo_title,seo_description,translations");
    const WITHOUT_TEXT = columnsWith("handle,title,seo_title,seo_description");

    const { count } = await supabase
      .from("inventory_items")
      .select("id", { count: "exact", head: true });

    // Pages are independent, so fetch them together instead of walking the
    // catalog one blocking round trip at a time.
    const pages = Math.max(1, Math.ceil((count ?? 0) / PAGE));
    const fetchAll = async (columns: string): Promise<Row[]> => {
      const results = await Promise.all(
        Array.from({ length: pages }, (_, i) =>
          supabase
            .from("inventory_items")
            .select(columns)
            .order("created_at", { ascending: true })
            .range(i * PAGE, i * PAGE + PAGE - 1),
        ),
      );
      const all: Row[] = [];
      for (const { data, error } of results) {
        if (error) throw new Error(error.message);
        all.push(...((data ?? []) as unknown as Row[]));
      }
      return all;
    };
    try {
      rows = await fetchAll(WITH_TEXT);
    } catch (e) {
      if (!/translations/i.test((e as Error).message)) throw e;
      rows = await fetchAll(WITHOUT_TEXT);
    }
  } catch {
    // The storefront must still render (empty) if the catalog query fails.
    return failedRead(buildCatalog([], shop, mount));
  }

  const [collectionDefs, menus, sold, bundles] = await Promise.all([loadCollectionDefs(), loadMenus(), loadSoldByTitle(), bundleStock()]);
  // A bundle can be sold as many times as its scarcest component allows.
  applyBundleStock(rows, bundles);
  // Collections that could not be read: render the products without them,
  // but don't cache that or let it pass for the store's real collections.
  if (!collectionDefs) return failedRead(buildCatalog(rows, shop, mount, [], menus, sold));
  const value = buildCatalog(rows, shop, mount, collectionDefs, menus, sold);
  cache.set(mount, { at: Date.now(), value });
  return value;
}

/**
 * Re-read live stock for a single product and fold it into the cached catalog.
 *
 * The catalog as a whole is rebuilt at most every CACHE_MS because assembling
 * it across the entire inventory is expensive. Stock is the one field that
 * cannot wait that long: a product page states how many units are left, and
 * that number is wrong the moment anybody buys. Rebuilding the catalog per
 * product view would be far too costly, so this re-reads inventory_levels for
 * just this product's variants — one indexed query on a handful of ids — and
 * updates the cached objects in place.
 *
 * Mutating in place is deliberate: variantById holds references to these same
 * variant objects, so both the theme render and the injected stock guard see
 * the corrected numbers, and the next reader of the cache benefits too.
 */
export async function refreshProductStock(mount: string, handle: string): Promise<void> {
  if (!isSupabaseConfigured()) return;
  let product: ProductDrop | undefined;
  try {
    // Same normalisation getStorefrontCatalog applies, so this hits the very
    // same cache entry the render will read.
    const base = mount.endsWith("/") ? mount.slice(0, -1) : mount;
    const catalog = await getCatalog(base);
    product = catalog.productByHandle.get(handle);
  } catch {
    return;
  }
  if (!product?.variants?.length) return;

  try {
    const supabase = getServerSupabase();
    const { data, error } = await supabase
      .from("inventory_items")
      .select("id,tracked,inventory_levels(on_hand,committed,incoming)")
      .in("id", product.variants.map((v) => String(v.id)));
    if (error || !data) return;
    applyBundleStock(data as unknown as Row[], await bundleStock(product.variants.map((v) => String(v.id))));

    const live = new Map<string, Row>();
    for (const r of data as unknown as Row[]) live.set(String(r.id), r);

    for (const v of product.variants) {
      const r = live.get(String(v.id));
      if (!r) continue;
      const tracked = r.tracked === undefined ? true : Boolean(r.tracked);
      const qty = availableOf(r);
      v.inventory_quantity = qty;
      // Untracked variants are always sellable, matching buildProduct.
      v.available = tracked ? qty > 0 : true;
    }

    // Product-level mirrors are derived from the variants, so they have to be
    // recomputed or the page would show a fresh per-variant count beside a
    // stale "sold out" banner.
    const firstAvailable = product.variants.find((v) => v.available) ?? null;
    product.available = product.variants.some((v) => v.available);
    product.first_available_variant = firstAvailable;
    product.selected_or_first_available_variant = firstAvailable ?? product.variants[0] ?? null;
    product.quantity_available = product.variants.reduce(
      (sum, v) => sum + v.inventory_quantity,
      0,
    );
  } catch {
    /* A failed refresh keeps the cached numbers — never blank the page. */
  }
}

/**
 * Fetch the parts of a product that are too heavy to keep in the catalog.
 *
 * `description` and the `images` gallery are together ~60% of the catalog
 * payload but are only ever read on a single product's own page. Listings need
 * nothing more than the primary `image_url`, which the catalog does carry, so
 * both are fetched here for the one product about to be rendered.
 */
export type ProductDetail = {
  description: string;
  images: ImageDrop[];
  /** Variant id → that variant's own pictures, in the merchant's order. */
  byVariant: Record<string, string[]>;
};

/**
 * Two readers want this per request - the renderer, for the gallery, and the
 * injected variant switcher - and a shopper flicking between variants asks
 * again within seconds. One short-lived entry per product serves all of them.
 */
const detailCache = new Map<string, { at: number; value: ProductDetail }>();
const DETAIL_CACHE_MS = 60_000;

/** Called after an edit so the next shopper sees the new pictures. */
export function forgetProductDetail(): void {
  detailCache.clear();
}

export async function loadProductDetail(product: ProductDrop): Promise<ProductDetail> {
  const key = str(product.product_row_id) ?? `name:${String(product.title)}`;
  const hit = detailCache.get(key);
  if (hit && Date.now() - hit.at < DETAIL_CACHE_MS) return hit.value;
  const value = await fetchProductDetail(product);
  detailCache.set(key, { at: Date.now(), value });
  return value;
}

/**
 * Which pictures each variant of this product owns.
 *
 * Shares the cache above, so asking for it while rendering the page and again
 * to build the switcher is one query, not two.
 */
export async function loadVariantGalleries(
  mount: string,
  handle: string,
): Promise<Record<string, string[]>> {
  const product = (await getCatalog(mount.replace(/\/$/, ""))).productByHandle.get(handle);
  if (!product) return {};
  return (await loadProductDetail(product)).byVariant;
}

async function fetchProductDetail(product: ProductDrop): Promise<ProductDetail> {
  const empty = { description: "", images: [] as ImageDrop[], byVariant: {} };
  if (!isSupabaseConfigured()) return empty;
  try {
    const supabase = getServerSupabase();
    // By product_id, not by name. Two products may legitimately share a name
    // once handles are stored rather than computed, and a product renamed
    // between the catalogue being cached and this query would match nothing
    // and show an empty gallery. product_id is the identity.
    //
    // The name is kept as a fallback only for a row written before 0073 gave
    // every variant a product_id; after the re-import there should be none.
    const productId = str(product.product_row_id);
    const q = supabase.from("inventory_items").select("id,description,images,image_url");
    const { data } = productId
      ? await q.eq("product_id", productId)
      : await q.eq("product_name", String(product.title));
    const rows = (data ?? []) as Row[];
    if (!rows.length) return empty;

    const description = descriptionHtml(String(rows.find((r) => str(r.description))?.description ?? ""));
    const gallery = imagesOf(rows);
    const title = String(product.title);

    // Which pictures belong to which variant, in the merchant's order. The
    // storefront swaps the gallery when a shopper picks a variant, so a
    // shade of lipstick shows that shade, not the first one in the product.
    const byVariant: Record<string, string[]> = {};
    for (const r of rows) {
      const own = imagesOf([r]);
      if (own.length) byVariant[String(r.id)] = own;
    }

    return {
      description,
      images: gallery.map((src, i) => imageDrop(src, title, i + 1)),
      byVariant,
    };
  } catch {
    return empty;
  }
}

/** Simple relevance search used by the theme's /search route. */
export function searchProducts(catalog: Catalog, terms: string): ProductDrop[] {
  const q = terms.trim().toLowerCase();
  if (!q) return [];
  const words = q.split(/\s+/).filter(Boolean);
  return catalog.products.filter((p) => {
    const hay = [
      p.title,
      p.vendor,
      p.type,
      p.description,
      (p.tags ?? []).join(" "),
      p.variants.map((v) => `${v.title} ${v.sku ?? ""}`).join(" "),
    ]
      .join(" ")
      .toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}
