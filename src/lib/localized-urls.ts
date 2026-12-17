/**
 * Localized storefront URLs (Translate & Adapt, phase 2), the way Shopify does
 * them: the store's default language keeps the plain addresses, every other
 * published language lives under its own subfolder of the mount,
 *
 *   /shop/products/rose-bag            default language (cookie, then default, as before)
 *   /shop/ar/products/حقيبة-روز         Arabic, with its translated handle
 *   /shop/ar/products/rose-bag         301 → the Arabic handle (links shared before keep working)
 *   /shop/en/...                       the default language's code: sets the cookie, 303 → /shop/... (as before)
 *
 * Pure: no database, no Next. The handle tables come from
 * localized-handles-server (the hub's "handle" field, 0096) and the redirects
 * of changed translated handles (0100).
 */

import { defaultLanguage, pickLanguage, publishedLanguages, type LanguageRow } from "@/lib/theme-i18n";

/** Resource types that carry a translated handle (catalog-i18n's RES_TYPE values). */
export type HandleType = "product" | "collection" | "blog_post";
export const HANDLE_TYPES: readonly HandleType[] = ["product", "collection", "blog_post"];

/** One type's handles in one language. */
export type HandleTable = {
  /** original handle → translated handle */
  toLocal: Map<string, string>;
  /** translated handle → original handle */
  toOrig: Map<string, string>;
  /** an earlier translated handle (changed since) → original handle */
  moved: Map<string, string>;
};

/** Every type's handles, by language code. */
export type LocalizedHandles = {
  /** Bumped on every reload, so caches keyed on it are dropped with it. */
  version: number;
  byType: Record<HandleType, Record<string, HandleTable>>;
};

export const emptyTable = (): HandleTable => ({ toLocal: new Map(), toOrig: new Map(), moved: new Map() });
export const EMPTY_HANDLES: LocalizedHandles = {
  version: 0,
  byType: { product: {}, collection: {}, blog_post: {} },
};

export function tableFor(h: LocalizedHandles | null | undefined, type: HandleType, language: string): HandleTable {
  return h?.byType[type]?.[language] ?? EMPTY_TABLE;
}
const EMPTY_TABLE: HandleTable = emptyTable();

// =============================================================================
// Handles: what a translated handle may be
// =============================================================================

export const HANDLE_MAX = 120;

/**
 * Why a translated handle is refused, or null when it is fine. Lowercase
 * letters of any script (Arabic, accented Latin…), digits and single hyphens;
 * no spaces, no other punctuation, no hyphen at either end.
 */
export function handleProblem(raw: string): "empty" | "too_long" | "uppercase" | "spaces" | "characters" | "hyphens" | null {
  const h = String(raw ?? "");
  if (!h.trim()) return "empty";
  if (h.length > HANDLE_MAX) return "too_long";
  if (/\s/.test(h)) return "spaces";
  if (/\p{Lu}/u.test(h)) return "uppercase";
  if (!/^[\p{Ll}\p{Lo}\p{Nd}\p{Mn}-]+$/u.test(h) || /\p{Mn}/u.test(h)) return "characters";
  if (/^-|-$|--/.test(h)) return "hyphens";
  return null;
}

/**
 * A handle from a (translated) title: lowercase, Arabic diacritics and tatweel
 * dropped, anything that is not a letter or digit becomes one hyphen. "" when
 * nothing usable is left.
 */
export function slugifyHandle(title: string): string {
  return String(title ?? "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[ً-ٰٟـ]/g, "") // harakat, superscript alef, tatweel
    .replace(/\p{Mn}/gu, "")
    .replace(/[^\p{Ll}\p{Lo}\p{Nd}]+/gu, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, HANDLE_MAX)
    .replace(/-+$/, "");
}

/**
 * Whether `handle` is free for item `orig` in one language: not another item's
 * translated handle there, and not another item's original handle (which that
 * item answers to in every language when it has no translated one).
 */
export function handleTaken(handle: string, orig: string, table: HandleTable, originals: Iterable<string>): boolean {
  const owner = table.toOrig.get(handle);
  if (owner !== undefined && owner !== orig) return true;
  for (const o of originals) if (o === handle && o !== orig) return true;
  return false;
}

// =============================================================================
// Language subfolders
// =============================================================================

const CODE_RE = /^\/([a-z]{2,3}(?:-[a-z0-9]{2,8})?)(\/.*)?$/i;

/**
 * The language subfolder at the start of a path (mount already stripped), when
 * it is one of the store's published languages: { code, rest }. Anything else
 * ("/products/x", "/ab" for an unpublished "ab") is { code: null, rest: path }.
 */
export function splitLanguagePrefix(path: string, languages: LanguageRow[]): { code: string | null; rest: string } {
  const m = path.match(CODE_RE);
  if (!m) return { code: null, rest: path };
  const code = publishedLanguages(languages).find((l) => l.code === m[1].toLowerCase())?.code;
  if (!code) return { code: null, rest: path };
  const rest = m[2] && m[2] !== "/" ? m[2].replace(/\/+$/, "") || "/" : "/";
  return { code, rest };
}

/**
 * The language a storefront request is shown in: a published language's
 * subfolder wins over the shopper's cookie (sf_locale); with no subfolder it
 * is the cookie, then the store's default, exactly as before localized URLs.
 * `path` is what is left to route (the subfolder taken off).
 */
export function resolveLanguage(
  rawPath: string,
  cookie: string | null | undefined,
  languages: LanguageRow[],
  localizedUrls: boolean,
): { language: string; prefix: string | null; path: string } {
  const split = localizedUrls ? splitLanguagePrefix(rawPath, languages) : { code: null, rest: rawPath };
  if (split.code) return { language: split.code, prefix: split.code, path: split.rest };
  return { language: pickLanguage(cookie, languages), prefix: null, path: rawPath };
}

/** Where a language's pages live: the mount itself for the default language, `<mount>/<code>` for the others. */
export function languageMount(mount: string, language: string, languages: LanguageRow[]): string {
  const m = mount.replace(/\/$/, "");
  return language === defaultLanguage(languages) ? m : `${m}/${language}`;
}

// =============================================================================
// Paths in one language
// =============================================================================

export type Tables = { product: HandleTable; collection: HandleTable };

export function tablesFor(h: LocalizedHandles | null | undefined, language: string): Tables {
  return { product: tableFor(h, "product", language), collection: tableFor(h, "collection", language) };
}

// Handles stay as text in paths (as the catalogue's own urls are); a Location
// header encodes them (encodeURI) where it is sent.
const enc = (s: string) => s;
const dec = (s: string) => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};

/** Split "/a/b?x#y" into the path and the rest ("?x#y"). */
function splitTail(u: string): [string, string] {
  const i = u.search(/[?#]/);
  return i < 0 ? [u, ""] : [u.slice(0, i), u.slice(i)];
}

/**
 * A storefront path (no mount: "/products/rose-bag?variant=1") with its
 * product and collection handles in one language. Handles with no translation
 * stay as they are; any other path is returned unchanged.
 */
export function localizePath(path: string, t: Tables): string {
  const [p, tail] = splitTail(path);
  const s = p.split("/");
  // ["", "products", h] | ["", "collections", c] | ["", "collections", c, "products", h]
  const swap = (table: HandleTable, raw: string) => {
    const h = dec(raw);
    const local = table.toLocal.get(h);
    return local !== undefined ? enc(local) : raw;
  };
  if (s[1] === "products" && s[2] && s.length === 3) s[2] = swap(t.product, s[2]);
  else if (s[1] === "collections" && s[2]) {
    s[2] = swap(t.collection, s[2]);
    if (s[3] === "products" && s[4] && s.length === 5) s[4] = swap(t.product, s[4]);
  }
  return s.join("/") + tail;
}

/** The reverse: translated (or earlier translated) handles back to the originals. */
export function originalPath(path: string, t: Tables): string {
  const [p, tail] = splitTail(path);
  const s = p.split("/");
  const back = (table: HandleTable, raw: string) => {
    const h = dec(raw);
    const o = table.toOrig.get(h) ?? table.moved.get(h);
    return o !== undefined ? enc(o) : raw;
  };
  if (s[1] === "products" && s[2] && s.length === 3) s[2] = back(t.product, s[2]);
  else if (s[1] === "collections" && s[2]) {
    s[2] = back(t.collection, s[2]);
    if (s[3] === "products" && s[4] && s.length === 5) s[4] = back(t.product, s[4]);
  }
  return s.join("/") + tail;
}

/**
 * Under a language subfolder, the address a page should be at: the request's
 * path with every handle in that language. Different from what was asked
 * (an original handle that has a translation, or a translated handle that has
 * changed since) → the caller answers 301 to it. null: render as asked.
 */
export function localizedRedirect(path: string, t: Tables): string | null {
  const want = localizePath(originalPath(path, t), t);
  const [asked] = splitTail(path);
  const [wanted] = splitTail(want);
  return dec(asked) === dec(wanted) ? null : wanted;
}

/**
 * A page's full address in one language: `<language mount><path with its
 * handles>`. A home page is the mount itself ("/shop", "/shop/ar"): with a
 * trailing slash Next answers 308, and canonical / hreflang / sitemap
 * addresses must not redirect.
 */
export function urlIn(language: string, origPath: string, mount: string, languages: LanguageRow[], h: LocalizedHandles | null | undefined): string {
  const lm = languageMount(mount, language, languages);
  const p = localizePath(origPath, tablesFor(h, language));
  return p === "/" ? lm || "/" : `${lm}${p}`;
}

/**
 * The same page in every published language (hreflang alternates, the
 * language switcher, the sitemap): code → path, plus "x-default" (the default
 * language's, which is also what a visitor without a cookie gets).
 */
export function alternates(origPath: string, mount: string, languages: LanguageRow[], h: LocalizedHandles | null | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const l of publishedLanguages(languages)) out[l.code] = urlIn(l.code, origPath, mount, languages, h);
  out["x-default"] = urlIn(defaultLanguage(languages), origPath, mount, languages, h);
  return out;
}

/**
 * The blog's pages (React, /store/blog): the default language at
 * /store/blog[/<slug>], every other one at /store/<code>/blog[/<slug>] with
 * its translated slug. `code` null = the default language.
 */
export function blogPath(code: string | null, slug: string | null): string {
  const root = code ? `/store/${code}/blog` : "/store/blog";
  return slug ? `${root}/${slug}` : root;
}

/**
 * A page's address moved from one language to another (the theme's language
 * form, POST /localization): the path under `mount`, prefix and handles
 * included, in `to`. Anything outside the mount is returned as it was.
 */
export function switchLanguagePath(
  full: string,
  to: string,
  mount: string,
  languages: LanguageRow[],
  h: LocalizedHandles | null | undefined,
): string {
  const m = mount.replace(/\/$/, "");
  const [p, tail] = splitTail(full);
  if (m && p !== m && !p.startsWith(`${m}/`)) return full;
  const inner = p.slice(m.length) || "/";
  const { code, rest } = splitLanguagePrefix(inner, languages);
  const from = code ?? defaultLanguage(languages);
  const orig = originalPath(rest, tablesFor(h, from));
  return urlIn(to, orig, m, languages, h) + tail;
}
