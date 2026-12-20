/* eslint-disable @typescript-eslint/no-explicit-any */
import "server-only";
import { getStoreLanguages, renderTextFor, themeTranslationsFor } from "@/lib/theme-i18n-server";
import { byHash, hasStored } from "@/lib/theme-i18n";
import { policyRoute, type PolicyDrop } from "@/lib/shop-policies";
import { localizedPolicies } from "@/lib/shop-policies-server";
import { getServerSupabase, isSupabaseConfigured } from "@/lib/supabase/server";
import * as storage from "@/lib/storage";
import { renderThemePage, type FileMap, type RenderRoute } from "@/lib/liquid-render";
import {
  getCatalog,
  loadProductDetail,
  searchProducts,
  type MenuItemDef,
  type ProductDrop,
} from "@/lib/storefront-data";
import { aiRankSearch } from "@/lib/ai-search";
import { buildPricedCart, type CartLine } from "@/lib/storefront-cart";
import { localizeCatalog, localizedDescription, relinkCatalog } from "@/lib/catalog-locale";
import { localizePath, type HandleTable } from "@/lib/localized-urls";
import type { Locale } from "@/lib/content-translations";
import { getDomainVerificationCode, getPixelSnippet, invalidatePixelSnippet } from "@/lib/meta-pixel";
import { pixelEventScript } from "@/lib/meta";
import { metaContentId } from "@/lib/meta-ids";
import { getGa4Snippet, getGscMeta } from "@/lib/ga4";

// Re-exported so the admin actions keep one obvious place to call.
export { invalidatePixelSnippet };
import {
  buildThemeMap,
  EMPTY_CUSTOMIZATION,
  type FoundLink,
  type ThemeCustomization,
  type ThemeMap,
} from "@/lib/theme-schema";

const BUCKET = "themes";
/** How long a theme's source files stay in memory. Catalog data is NOT cached here. */
// Theme files only change through upload or the code editor, and both purge
// this cache explicitly, so it can be held far longer than a guessed refresh.
const BUNDLE_TTL_MS = 30 * 60_000;

// ---- Hot-path lookup caches -------------------------------------------------
// These three lookups are the SAME for every shopper and change only when the
// merchant publishes a theme / edits the customizer / toggles the pixel — yet
// they used to run a Supabase round trip on *every single page view*. From a
// compute region that isn't colocated with the database that is ~3 serial
// cross-region round trips added to every request's TTFB. Cache them in memory
// with a short TTL (self-heals within a minute) plus explicit invalidation from
// the admin actions that change them, so a warm instance serves pages without
// touching the database at all.
const LOOKUP_TTL_MS = 60_000;

let publishedThemeCache: { at: number; id: string | null } | null = null;
/** Forget the published-theme id (call after publish/unpublish/delete). */
export function invalidatePublishedTheme(): void {
  publishedThemeCache = null;
}

const customizationCache = new Map<string, { at: number; value: ThemeCustomization }>();
/** Forget a theme's cached customization (call after the customizer saves). */
export function invalidateCustomization(id?: string): void {
  if (id) customizationCache.delete(id);
  else customizationCache.clear();
}

/** path: relative to the theme's folder; storagePath: in the bucket (absent in
 *  bundles cached before it existed: then taken from the public URL). */
type StoredFile = { path: string; url: string; mtime?: string; storagePath?: string };

// ---- Theme bundle (sources + asset base), cached in memory ------------------
type LiquidBundle = {
  kind: "liquid";
  name: string;
  files: FileMap;
  assetBase: string;
  cssAssets: string[];
  /** Cache-busting token appended to asset URLs (newest file mtime). */
  version: string;
};
type StaticBundle = {
  kind: "static";
  name: string;
  entry: StoredFile;
  files: StoredFile[];
  stripLen: number;
};
type Bundle = LiquidBundle | StaticBundle;

// On globalThis: the storefront route and the dashboard's actions are separate
// bundles, and a purge in one (a code edit, the hardcoded-text tool, a revert)
// must reach the copy the storefront renders from.
const bundleCache: Map<string, { at: number; bundle: Bundle }> = ((globalThis as { __themeBundleCache?: Map<string, { at: number; bundle: Bundle }> }).__themeBundleCache ??=
  new Map());

/**
 * Building a bundle from scratch costs ~100 storage round trips (a recursive
 * directory walk plus one fetch per file) to move roughly 200 KB — several
 * seconds of pure latency. The assembled result is therefore also written to
 * storage as a single blob, so a cold process reads it in one request.
 *
 * It lives OUTSIDE the theme's own prefix: an extra folder under the prefix
 * would add a second entry to the top-level set below and break the
 * single-wrapper-folder detection, which would relocate every asset URL.
 */
const bundleBlobPath = (id: string) => `_bundles/${id}.json`;

/** Drop cached theme sources (call after a re-upload). */
export function invalidateThemeBundle(id?: string): void {
  if (id) bundleCache.delete(id);
  else bundleCache.clear();
}

/**
 * Drop the shared blob as well as this process's copy.
 *
 * In-memory caches are per-instance, so on a serverless deploy clearing only
 * memory would leave other instances serving the previous theme until their
 * own TTL lapsed.
 */
export async function purgeThemeBundle(id: string): Promise<void> {
  invalidateThemeBundle(id);
  try {
    await storage.remove(BUCKET, [bundleBlobPath(id)]);
  } catch {
    /* nothing cached yet */
  }
}

async function readBundleBlob(id: string): Promise<Bundle | null> {
  try {
    const { data, error } = await storage.download(BUCKET, bundleBlobPath(id));
    if (error || !data) return null;
    const parsed = JSON.parse(await data.text()) as Bundle;
    // A blob written before `version` existed carries none, and an empty token
    // makes withVersion() a no-op — so assets would be served with a one-year
    // immutable cache and no way to bust it. Treat such a blob as stale and
    // rebuild, rather than silently disabling the cache buster indefinitely.
    if (parsed?.kind === "liquid") return parsed.version ? parsed : null;
    return parsed?.kind === "static" ? parsed : null;
  } catch {
    return null;
  }
}

async function writeBundleBlob(id: string, bundle: Bundle): Promise<void> {
  try {
    await storage.upload(BUCKET, bundleBlobPath(id), new TextEncoder().encode(JSON.stringify(bundle)), {
      contentType: "application/json; charset=utf-8",
      upsert: true,
    });
  } catch {
    /* caching is best-effort — a failure just means the slow path next time */
  }
}

async function listAll(prefix: string): Promise<StoredFile[]> {
  const files = await storage.listAll(BUCKET, prefix);
  return files.map((f) => ({
    path: f.path.slice(prefix.length + 1),
    storagePath: f.path,
    url: storage.publicUrl(BUCKET, f.path),
    mtime: f.updatedAt,
  }));
}

/** A theme source file's current text, read through the file store's API
 *  (the public /media URL answers 404 for sources). "" when it is missing.
 *  Always the current bytes: the public URL sat behind a year-long cache, so a
 *  code-editor save used to need a per-file ?v= token to be seen at all. */
async function readSource(f: StoredFile): Promise<string> {
  const where = f.storagePath ?? storagePathOfUrl(f.url);
  if (!where) return "";
  const { data, error } = await storage.download(BUCKET, where);
  if (error || !data) return "";
  return data.text();
}

/** ".../themes/<id>/sections/x.liquid?v=1" -> "<id>/sections/x.liquid". */
export function storagePathOfUrl(url: string): string | null {
  try {
    const p = new URL(url).pathname;
    const i = p.indexOf(`/${BUCKET}/`);
    return i < 0 ? null : decodeURIComponent(p.slice(i + BUCKET.length + 2));
  } catch {
    return null;
  }
}

/** A short cache-busting token for a theme's assets: the newest file mtime.
 *  Changes whenever any file is (re)uploaded or edited in place, so a 1-year
 *  immutable asset cache never serves a stale file after an edit. */
function assetVersionOf(files: StoredFile[]): string {
  let latest = 0;
  for (const f of files) {
    if (!f.mtime) continue;
    const t = Date.parse(f.mtime);
    if (Number.isFinite(t) && t > latest) latest = t;
  }
  return latest ? Math.floor(latest / 1000).toString(36) : "";
}

async function loadBundle(
  id: string,
  fresh: boolean,
): Promise<Bundle | { error: string }> {
  const hit = bundleCache.get(id);
  if (!fresh && hit && Date.now() - hit.at < BUNDLE_TTL_MS) return hit.bundle;

  // One request for the whole theme, instead of ~100.
  if (!fresh) {
    const cached = await readBundleBlob(id);
    if (cached) {
      bundleCache.set(id, { at: Date.now(), bundle: cached });
      return cached;
    }
  }

  const supabase = getServerSupabase();
  const { data: row, error } = await supabase
    .from("themes")
    .select("storage_path, name")
    .eq("id", id)
    .single();
  if (error || !row) return { error: error?.message || "not_found" };

  const prefix = (row.storage_path as string) || id;
  const all = await listAll(prefix);
  if (all.length === 0) return { error: "empty_theme" };

  // Zips usually wrap everything in a single folder — treat that as the root.
  const tops = new Set(all.map((f) => f.path.split("/")[0]));
  const wrapper = tops.size === 1 ? [...tops][0] : "";
  const stripLen = wrapper ? wrapper.length + 1 : 0;
  const rootStorage = wrapper ? `${prefix}/${wrapper}` : prefix;
  const rel = (p: string) => p.slice(stripLen);

  const hasLiquid =
    all.some((f) => rel(f.path) === "layout/theme.liquid") ||
    all.some((f) => rel(f.path) === "templates/index.json") ||
    all.some((f) => rel(f.path) === "templates/index.liquid");

  let bundle: Bundle;
  if (!hasLiquid) {
    const htmlFiles = all.filter(
      (f) => /\.html?$/i.test(f.path) && !rel(f.path).startsWith("_preview/"),
    );
    const entry =
      htmlFiles.find((f) => /(^|\/)index\.html?$/i.test(rel(f.path))) ?? htmlFiles[0];
    if (!entry) return { error: "not_renderable" };
    bundle = {
      kind: "static",
      name: (row.name as string) || "Store",
      entry,
      files: all,
      stripLen,
    };
  } else {
    let assetBase = storage.publicUrl(BUCKET, `${rootStorage}/`);
    if (!assetBase.endsWith("/")) assetBase += "/";

    const textFiles = all.filter((f) => /\.(liquid|json)$/i.test(f.path));
    const entries = await Promise.all(
      textFiles.map(async (f) => {
        try {
          // Through the file store's API, not the public URL: theme sources
          // are not public (Caddy @theme_source), and this read is never
          // answered from a cache with an older copy either.
          return [rel(f.path), await readSource(f)] as const;
        } catch {
          return [rel(f.path), ""] as const;
        }
      }),
    );
    const files: FileMap = {};
    for (const [k, v] of entries) files[k] = v;

    bundle = {
      kind: "liquid",
      name: (row.name as string) || "Store",
      files,
      assetBase,
      cssAssets: all
        .filter((f) => /^assets\/[^/]+\.css$/i.test(rel(f.path)))
        .map((f) => f.url),
      version: assetVersionOf(all),
    };
  }

  bundleCache.set(id, { at: Date.now(), bundle });
  await writeBundleBlob(id, bundle);
  return bundle;
}

/**
 * The code editor addresses files by storage path, which may carry the zip's
 * wrapper folder ("my-theme/sections/hero.liquid"), while bundle keys have it
 * stripped. Match each override onto the key the renderer actually uses.
 */
function resolveOverrideKeys(
  files: FileMap,
  overrides: Record<string, string>,
): FileMap {
  const out: FileMap = {};
  for (const [path, content] of Object.entries(overrides)) {
    if (path in files) {
      out[path] = content;
      continue;
    }
    const hit = Object.keys(files).find(
      (k) => path === k || path.endsWith(`/${k}`) || k.endsWith(`/${path}`),
    );
    if (hit) out[hit] = content;
  }
  return out;
}

// ---- Merchant customization (where links point) -----------------------------
/**
 * Load a theme's link/setting overrides. Returns the empty set when the
 * customization migration has not been applied, so rendering never breaks.
 */
export async function loadCustomization(themeId: string): Promise<ThemeCustomization> {
  if (!isSupabaseConfigured()) return EMPTY_CUSTOMIZATION;
  const hit = customizationCache.get(themeId);
  if (hit && Date.now() - hit.at < LOOKUP_TTL_MS) return hit.value;
  const resolve = async (): Promise<ThemeCustomization> => {
    try {
      const supabase = getServerSupabase();
      const { data, error } = await supabase
        .from("theme_customizations")
        .select("settings, sections, links")
        .eq("theme_id", themeId)
        .maybeSingle();
      if (error || !data) return EMPTY_CUSTOMIZATION;
      return {
        settings: (data.settings ?? {}) as Record<string, unknown>,
        sections: (data.sections ?? {}) as ThemeCustomization["sections"],
        links: Array.isArray(data.links) ? (data.links as ThemeCustomization["links"]) : [],
      };
    } catch {
      return EMPTY_CUSTOMIZATION;
    }
  };
  const value = await resolve();
  customizationCache.set(themeId, { at: Date.now(), value });
  return value;
}

/** A theme's source files as text (Liquid themes only), for scanning its
 *  translatable keys. `fresh` skips the caches: right after an upload or edit. */
export async function loadThemeFiles(themeId: string, fresh = false): Promise<Record<string, string> | null> {
  const bundle = await loadBundle(themeId, fresh);
  if ("error" in bundle || bundle.kind !== "liquid") return null;
  return bundle.files;
}

/** The customizer's editable view of a theme: sections, settings, templates. */
export async function getThemeMap(
  themeId: string,
  customization?: ThemeCustomization,
): Promise<{ map: ThemeMap } | { error: string }> {
  const bundle = await loadBundle(themeId, false);
  if ("error" in bundle) return { error: bundle.error };
  if (bundle.kind !== "liquid") return { error: "not_liquid" };
  return {
    map: buildThemeMap(bundle.files, customization ?? (await loadCustomization(themeId))),
  };
}

function injectHead(html: string, snippet: string): string {
  if (!snippet) return html;
  if (/<head[^>]*>/i.test(html)) return html.replace(/<head[^>]*>/i, (m) => `${m}${snippet}`);
  return `${snippet}${html}`;
}

function injectBase(html: string, base: string): string {
  const tag = `<base href="${base}">`;
  if (/<base\b/i.test(html)) return html;
  if (/<head[^>]*>/i.test(html)) return html.replace(/<head[^>]*>/i, (m) => `${m}${tag}`);
  if (/<html[^>]*>/i.test(html)) return html.replace(/<html[^>]*>/i, (m) => `${m}<head>${tag}</head>`);
  return `${tag}${html}`;
}

// ---- Which theme is live ----------------------------------------------------
export async function getPublishedThemeId(): Promise<string | null> {
  if (!isSupabaseConfigured()) return null;
  if (publishedThemeCache && Date.now() - publishedThemeCache.at < LOOKUP_TTL_MS)
    return publishedThemeCache.id;
  const resolve = async (): Promise<string | null> => {
    try {
      const supabase = getServerSupabase();
      const { data } = await supabase
        .from("themes")
        .select("id")
        .eq("is_current", true)
        .limit(1)
        .maybeSingle();
      if (data?.id) return String(data.id);
      // Nothing published yet — fall back to the most recent upload so the
      // storefront still has something to show.
      const { data: latest } = await supabase
        .from("themes")
        .select("id")
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      return latest?.id ? String(latest.id) : null;
    } catch {
      return null;
    }
  };
  const id = await resolve();
  publishedThemeCache = { at: Date.now(), id };
  return id;
}

// ---- Route dispatch ---------------------------------------------------------
function sortProducts(products: ProductDrop[], sortBy: string): ProductDrop[] {
  const out = [...products];
  switch (sortBy) {
    case "price-ascending":
      return out.sort((a, b) => a.price_min - b.price_min);
    case "price-descending":
      return out.sort((a, b) => b.price_min - a.price_min);
    case "title-ascending":
      return out.sort((a, b) => String(a.title).localeCompare(String(b.title)));
    case "title-descending":
      return out.sort((a, b) => String(b.title).localeCompare(String(a.title)));
    case "best-selling":
      return out.sort((a, b) => Number(b.sold_count ?? 0) - Number(a.sold_count ?? 0));
    case "created-descending":
      return out.sort((a, b) => String(b.created_at ?? "").localeCompare(String(a.created_at ?? "")));
    case "created-ascending":
      return out.sort((a, b) => String(a.created_at ?? "").localeCompare(String(b.created_at ?? "")));
    // "manual" is the collection's own order, which is how it arrives.
    case "manual":
    default:
      return out;
  }
}

export type StorefrontRequest = {
  themeId: string;
  /** URL prefix the storefront is served from, e.g. "/shop" (no trailing slash). */
  mount: string;
  /** Path within the storefront, e.g. "/collections/all". */
  path: string;
  query: Record<string, string>;
  cartLines: CartLine[];
  fresh?: boolean;
  /** Overrides the shop name (the theme preview shows the theme's own name). */
  shopName?: string;
  /** Pre-loaded overrides (the customizer passes unsaved edits for preview). */
  customization?: ThemeCustomization;
  /** Receives the anchors found on the page, for the customizer's link list. */
  collectLinks?: (links: FoundLink[]) => void;
  /** Tag sections + inject the hover inspector (admin customizer only). */
  inspect?: boolean;
  /**
   * Unsaved file contents, keyed like the bundle ("sections/hero.liquid").
   * Lets the code editor render what you are typing without writing it first.
   */
  fileOverrides?: Record<string, string>;
  /**
   * A custom page (e.g. Reviews / Requests): its <title> and body HTML are
   * dropped into the theme layout, so the page inherits the store header/footer.
   */
  customPage?: { title: string; body: string };
  /**
   * The shopper's language (the sf_locale cookie). Products and collections
   * render in their stored translation for it; the theme's `t` filter reads
   * its locales/<lang>.json. Absent means English, as before.
   */
  locale?: Locale;
  /**
   * The shopper's language code from store_locales ("en", "ar", "fr"…): the
   * theme's `t` filter reads stored translations for it first, and the
   * language selector lists the store's published languages. Absent: the
   * same as `locale`.
   */
  language?: string;
  /**
   * Localized URLs: where this language's pages live ("/shop/ar"; the mount
   * itself for the default language) and its translated handles. Every link
   * the page renders is built under it. Absent: the mount, original handles.
   */
  links?: StorefrontLinks;
};

/** Localized URLs for one request (storefront-handler builds it). */
export type StorefrontLinks = {
  mount: string;
  tables: { product: HandleTable; collection: HandleTable };
  /** Changes when the translated handles do (the relinked catalogue's cache key). */
  version: number;
};

/**
 * The catalogue as one shopper sees it: text in their language (0088 /
 * Translate & Adapt) and, with `links`, every address in their language.
 */
export async function getShownCatalog(mount: string, locale: Locale, links?: StorefrontLinks) {
  const base = mount.replace(/\/$/, "");
  const catalog = localizeCatalog(await getCatalog(base), locale);
  return links ? relinkCatalog(catalog, base, links.mount, links.tables, `${locale}|${links.mount}|${links.version}`) : catalog;
}

export type StorefrontResponse = {
  html: string;
  status: number;
  /** Stored translations this page shows (Translate & Adapt): the in-browser
   *  machine translator leaves them alone in "fallback" mode. */
  translated?: string[];
};

function errorPage(message: string): StorefrontResponse {
  return {
    status: 200,
    html: `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>body{font:15px/1.7 system-ui,-apple-system,Segoe UI,sans-serif;padding:48px;color:#475569;max-width:640px;margin:0 auto}code{background:#f1f5f9;padding:2px 6px;border-radius:6px}</style></head><body>${message}</body></html>`,
  };
}

/**
 * Render one storefront page from an uploaded theme, wired to the dashboard's
 * products, inventory and collections.
 */
export async function renderStorefront(
  req: StorefrontRequest,
): Promise<StorefrontResponse> {
  if (!isSupabaseConfigured()) return errorPage("Supabase is not connected.");

  const bundle = await loadBundle(req.themeId, Boolean(req.fresh));
  if ("error" in bundle) {
    const msg =
      bundle.error === "not_renderable"
        ? "This theme has no renderable template."
        : bundle.error === "empty_theme"
          ? "This theme has no files."
          : `Theme error: ${bundle.error}`;
    return errorPage(msg);
  }

  const [pixel, fbDomain] = await Promise.all([getPixelSnippet(), getDomainVerificationCode()]);
  // Google Analytics 4 + Search Console verification sit in the storefront
  // <head> right beside the pixel — all three are the merchant's own, read from
  // Analytics → Website. The GSC <meta> has to be in <head> to be found, which
  // is exactly where injectHead puts it.
  const [ga4, gscMeta] = await Promise.all([getGa4Snippet(), getGscMeta()]);
  const fbVerify = fbDomain ? `<meta name="facebook-domain-verification" content="${fbDomain}" />` : "";
  const headSnippet = `${gscMeta}${fbVerify}${pixel}${ga4}`;

  // ---- Static (plain HTML) themes: serve files as uploaded -----------------
  if (bundle.kind === "static") {
    const rel = (p: string) => p.slice(bundle.stripLen);
    const wanted = req.path.replace(/^\/+/, "");
    const match = wanted
      ? bundle.files.find((f) => rel(f.path) === wanted || rel(f.path) === `${wanted}.html`)
      : null;
    const target = match ?? bundle.entry;
    try {
      const html = await readSource(target);
      const folder = target.url.slice(0, target.url.lastIndexOf("/") + 1);
      return { status: 200, html: injectHead(injectBase(html, folder), headSnippet) };
    } catch (e) {
      return errorPage(`Preview error: ${(e as Error).message}`);
    }
  }

  // ---- Liquid themes: render against live catalog data ---------------------
  const mount = req.mount.replace(/\/$/, "");
  const locale: Locale = req.locale ?? "en";
  // Localized URLs: links in this language's subfolder, with its handles.
  const linkMount = req.links?.mount ?? mount;
  const catalog = await getShownCatalog(mount, locale, req.links);
  const original = await getCatalog(mount);

  const segments = req.path.split("/").filter(Boolean);
  const page = Math.max(1, parseInt(req.query.page ?? "1", 10) || 1);
  const sortBy = req.query.sort_by ?? "";

  let route: RenderRoute = { type: "index", path: "/", query: req.query, page };
  let status = 200;

  const productRoute = async (handle: string): Promise<RenderRoute | null> => {
    const product = catalog.productByHandle.get(handle);
    if (!product) return null;
    const variantId = req.query.variant;
    const variant =
      (variantId && product.variants.find((v) => v.id === variantId)) ||
      product.selected_or_first_available_variant ||
      null;
    // Description and gallery are kept out of the catalog payload — fetch the
    // ones belonging to this product.
    // Read by the original drop: an old row without a product_id is found by
    // its name, and that is the original name, not the translation.
    // (A translated handle in the address: the drop's own handle is the original.)
    const own = String(product.handle ?? handle);
    const detail = await loadProductDetail(original.productByHandle.get(own) ?? product);
    // The stored translation for this language when there is one; the
    // variants' own description otherwise.
    const description = localizedDescription(catalog, own, locale, detail.description);
    const images = detail.images.length ? detail.images : (product.images as unknown[]);

    // A variant owns its own pictures now, so the one the shopper picked
    // decides the main image. Matching by src keeps every variant's image
    // the same object as the one in the gallery, which is what a theme
    // compares against to highlight the right thumbnail.
    const bySrc = new Map(
      (images as Record<string, unknown>[]).map((im) => [String(im?.src ?? ""), im]),
    );
    const galleryOf = (id: string): unknown[] =>
      (detail.byVariant[id] ?? []).map((src) => bySrc.get(src)).filter(Boolean) as unknown[];
    const variants = product.variants.map((v) => {
      const own = galleryOf(String(v.id));
      if (!own.length) return v;
      return { ...v, featured_image: own[0], featured_media: own[0], image: own[0], images: own };
    });

    const chosen =
      (variantId && variants.find((v) => v.id === variantId)) ||
      variants.find((v) => v.id === (variant as { id?: string } | null)?.id) ||
      null;
    // The picture the page opens on: the chosen variant's first, falling back
    // to the product's first for a variant with no pictures of its own.
    const featured =
      (chosen?.featured_image as unknown) ??
      (images as unknown[])[0] ??
      product.featured_image;
    return {
      type: "product",
      path: `/products/${handle}`,
      query: req.query,
      page,
      product: {
        ...product,
        description,
        content: description,
        images,
        media: images,
        variants,
        featured_image: featured,
        featured_media: featured,
        selected_variant: variantId ? (chosen ?? variant) : null,
        selected_or_first_available_variant: chosen ?? variant,
      } as ProductDrop,
      variant: (chosen ?? variant) as Record<string, unknown> | null,
    };
  };

  const collectionRoute = (handle: string): RenderRoute | null => {
    const collection = catalog.collectionByHandle.get(handle);
    if (!collection) return null;
    return {
      type: "collection",
      path: `/collections/${handle}`,
      query: req.query,
      page,
      collection: sortBy
        ? { ...collection, products: sortProducts(collection.products, sortBy), sort_by: sortBy }
        : collection,
    };
  };

  const notFound = (): RenderRoute => {
    status = 404;
    return { type: "404", path: req.path, query: req.query, page };
  };

  // The store's policies in the shopper's language (Settings > Policies,
  // translated in Translate & Adapt): the /policies/<handle> pages and the
  // theme's shop.policies.
  const policies = await localizedPolicies(req.language ?? locale, linkMount).catch(() => [] as PolicyDrop[]);

  if (req.customPage) {
    route = {
      type: "page",
      path: req.path,
      query: req.query,
      page,
      pageTitle: req.customPage.title,
      pageBody: req.customPage.body,
    };
  } else if (segments.length === 0) {
    route = { type: "index", path: "/", query: req.query, page };
  } else if (segments[0] === "collections") {
    if (segments.length === 1) {
      route = { type: "list-collections", path: "/collections", query: req.query, page };
    } else if (segments.length >= 4 && segments[2] === "products") {
      route = (await productRoute(segments[3])) ?? notFound();
    } else {
      route = collectionRoute(segments[1]) ?? notFound();
    }
  } else if (segments[0] === "products" && segments[1]) {
    route = (await productRoute(segments[1])) ?? notFound();
  } else if (segments[0] === "search") {
    const terms = req.query.q ?? "";
    route = {
      type: "search",
      path: "/search",
      query: req.query,
      page,
      searchTerms: terms,
      // An explicit sort stays a pure keyword sort; the default (relevance)
      // order is AI-ranked when a key is set, falling back to keyword order
      // on any failure (handled inside aiRankSearch).
      searchResults: sortBy
        ? sortProducts(searchProducts(catalog, terms), sortBy)
        : await aiRankSearch(catalog, terms),
    };
  } else if (segments[0] === "cart") {
    route = { type: "cart", path: "/cart", query: req.query, page };
  } else if (segments[0] === "policies" && segments.length === 2) {
    route = policyRoute(policies, segments[1], req.query, page) ?? notFound();
  } else {
    route = notFound();
  }

  route.cart = await buildPricedCart(req.cartLines, catalog, linkMount);

  try {
    // Unsaved edits win over what is in storage, so the preview shows the
    // file as it currently reads in the editor.
    const overrides = req.fileOverrides;
    const files = overrides
      ? { ...bundle.files, ...resolveOverrideKeys(bundle.files, overrides) }
      : bundle.files;

    // Translate & Adapt: the store's languages and the stored translations of
    // the theme's own text for this shopper's language (none before 0095/0096).
    const language = req.language ?? locale;
    const [languages, themeTranslations, text] = await Promise.all([
      getStoreLanguages(),
      themeTranslationsFor(req.themeId, files, language),
      renderTextFor(req.themeId, files, language),
    ]);
    // Phase 2: menus and the shop's own text in this language, matched by text.
    const used = new Set<string>();
    const swap = (v: unknown): string => {
      const s = String(v ?? "");
      const t = byHash(text.store, s);
      if (t !== s || hasStored(text.store, s)) used.add(t);
      return t;
    };
    const swapItems = (items: MenuItemDef[]): MenuItemDef[] =>
      items.map((i) => ({ ...i, title: swap(i.title), children: swapItems(i.children ?? []) }));
    const localCatalog = Object.keys(text.store).length
      ? {
          ...catalog,
          shop: { ...catalog.shop, name: swap(catalog.shop.name), description: swap(catalog.shop.description) },
          menus: catalog.menus.map((m) => ({ ...m, items: swapItems(m.items) })),
        }
      : catalog;

    const html = await renderThemePage({
      files,
      assetBase: bundle.assetBase,
      assetVersion: bundle.version,
      mount: linkMount,
      baseMount: mount,
      localizePath: req.links ? (p: string) => localizePath(p, req.links!.tables) : undefined,
      catalog: localCatalog,
      route,
      cssAssets: bundle.cssAssets,
      shopName: req.shopName ? swap(req.shopName) : req.shopName,
      customization: req.customization ?? (await loadCustomization(req.themeId)),
      collectLinks: req.collectLinks,
      inspect: req.inspect,
      locale,
      language,
      languages,
      themeTranslations,
      settingText: text.settings,
      storeText: text.store,
      usedTranslations: used,
      policies,
    });
    // A product page tells Meta which product was viewed, by SKU (the catalog's id).
    const viewed = pixel && route.type === "product" ? productViewEvent(route) : "";
    return { status, html: injectHead(html, headSnippet + viewed), translated: [...used] };
  } catch (e) {
    // "Render error: object is not iterable" on its own is unactionable: it
    // names no file, and the stack dies here. Keep the page's message short
    // but put the frame that actually threw beside it, and log the rest.
    const err = e as Error;
    const frame = (err.stack ?? "")
      .split("\n")
      .slice(1)
      .find((l) => /liquid-render|theme-schema|theme-render-service|theme-i18n/.test(l));
    console.error("[theme render] failed", {
      themeId: req.themeId,
      route: route.type,
      path: route.path,
      message: err.message,
      stack: err.stack,
    });
    const where = frame ? ` (${frame.trim().replace(/^at\s+/, "")})` : "";
    return errorPage(`Render error: ${err.message}${where}`);
  }
}

/**
 * Cart JSON endpoints need the catalog without rendering a page. With a
 * locale, the shopper-facing text is in that language; without, it is the
 * original - which is what stock, cart and order code should keep reading.
 */
export async function getStorefrontCatalog(mount: string, locale?: Locale) {
  const catalog = await getCatalog(mount.replace(/\/$/, ""));
  return locale ? localizeCatalog(catalog, locale) : catalog;
}

/** ViewContent for a theme product page: the variant on screen, its SKU and price. */
function productViewEvent(route: RenderRoute): string {
  try {
    const r = route as unknown as { product?: Record<string, unknown>; variant?: Record<string, unknown> | null };
    const p = r.product;
    if (!p) return "";
    const v = (r.variant ?? (p.selected_or_first_available_variant as Record<string, unknown> | null) ?? null) as Record<string, unknown> | null;
    const sku = v ? metaContentId(v.sku as string | null, String(v.id ?? "")) : "";
    const price = Number(v?.price ?? p.price ?? 0) / 100;
    return pixelEventScript("ViewContent", {
      content_type: "product",
      content_ids: [sku || String(v?.id ?? p.handle ?? "")],
      content_name: String(p.title ?? ""),
      content_category: String(p.type ?? ""),
      value: Math.round(price * 100) / 100,
      currency: "EGP",
    });
  } catch {
    return "";
  }
}

// ---- Checks for the hardcoded-text tool (Translate & Adapt) ------------------
/**
 * Parse files with the storefront's own Liquid engine (its custom tags
 * included), with `overrides` in place of what is stored. Returns path →
 * error for every file that does not parse.
 */
export async function liquidParseErrors(themeId: string, overrides: Record<string, string>): Promise<Record<string, string>> {
  const bundle = await loadBundle(themeId, false);
  if ("error" in bundle || bundle.kind !== "liquid") return {};
  const files = { ...bundle.files, ...overrides };
  let errors: Record<string, string> = {};
  await renderThemePage({
    files,
    assetBase: bundle.assetBase,
    mount: "/shop",
    catalog: await getCatalog("/shop"),
    route: { type: "index", path: "/", query: {}, page: 1 },
    parseCheck: { paths: Object.keys(overrides), onResult: (e) => (errors = e) },
  });
  return errors;
}

/** What a rendered page reports as broken: `section "x" failed`, `template
 *  "y" failed`, `layout failed` (the renderer keeps going and leaves these). */
export function renderFailureMarkers(html: string): string[] {
  return [...html.matchAll(/<!-- (section "[^"]+" failed|template "[^"]+" failed|layout failed)/g)].map((m) => m[1]);
}

/**
 * Render the home page and one product page (where most hardcoded text
 * lives) and list their failure markers. `overrides` render unsaved content;
 * `fresh` re-reads the stored files.
 */
export async function themeRenderFailures(themeId: string, opts: { overrides?: Record<string, string>; fresh?: boolean } = {}): Promise<string[]> {
  const catalog = await getCatalog("/shop");
  const product = catalog.products[0]?.handle;
  const paths = ["/", ...(product ? [`/products/${product}`] : [])];
  const out = new Set<string>();
  for (const path of paths) {
    const res = await renderStorefront({
      themeId,
      mount: "/shop",
      path,
      query: {},
      cartLines: [],
      fresh: opts.fresh,
      fileOverrides: opts.overrides,
    });
    for (const m of renderFailureMarkers(res.html)) out.add(m);
    if (/<body>Render error:/.test(res.html)) out.add("render error");
  }
  return [...out];
}
