/**
 * Where a theme's links and menus point.
 *
 * Deliberately self-contained: no imports at all, so it can be exercised
 * directly by a test (`node` strips the types) rather than only through a
 * rendered page. The three bugs this module exists to fix were all the kind
 * that a unit test catches in a second and a storefront hides for weeks.
 */

/**
 * Pages this platform serves itself, under the mount.
 *
 * To a shopper they are storefront pages like any other — /shop/reviews — but
 * they are not Shopify `/pages/<handle>` routes, so a theme setting pointing at
 * one looks like a bare path. The URL rewriter used to leave those alone, which
 * turned a link to "Happy customers" into /happy-customers: served by nothing,
 * and a 404 for the shopper.
 *
 * One list, used by the renderer that rewrites the links AND the handler that
 * serves them, so a fourth page cannot be added to one and forgotten in the
 * other.
 */
export const BUILTIN_PAGE_TITLES: Record<string, string> = {
  "/reviews": "Reviews",
  "/requests": "Requests",
  "/happy-customers": "Happy customers",
};

export const BUILTIN_PAGE_PATHS: string[] = Object.keys(BUILTIN_PAGE_TITLES);

/** Is this path one of ours — `/happy-customers`, `/happy-customers?x=1`, … */
export function isBuiltinPagePath(path: string): boolean {
  const p = String(path ?? "").trim().toLowerCase();
  return BUILTIN_PAGE_PATHS.some(
    (b) => p === b || p.startsWith(b + "/") || p.startsWith(b + "?") || p.startsWith(b + "#"),
  );
}

/**
 * Where the theme's `shopify://shop_images/<file>` pictures live.
 *
 * Those are the image settings of the Shopify store the theme was exported
 * from (the Files section there). They were never copied here, so the website
 * showed an empty card with the alt text in the corner. That store's file CDN
 * still serves them, at the same address its product photos come from, so the
 * pointer becomes a plain https link to it.
 *
 * SHOPIFY_FILES_CDN overrides the address ("" turns the mapping off); the
 * default is this store's: cdn.shopify.com/s/files/1/0484/5489/3719/files/.
 */
const DEFAULT_SHOP_FILES = "https://cdn.shopify.com/s/files/1/0484/5489/3719/files/";

export function shopImageUrl(raw: unknown): string | null {
  const m = /^shopify:\/\/shop_images\/(.+)$/i.exec(String(raw ?? "").trim());
  if (!m) return null;
  const env = typeof process !== "undefined" ? process.env?.SHOPIFY_FILES_CDN : undefined;
  const base = (env ?? DEFAULT_SHOP_FILES).trim();
  if (!base) return null;
  const name = m[1].replace(/^\/+/, "").split(/[?#]/)[0];
  if (!name) return null;
  return base.replace(/\/?$/, "/") + name.split("/").map(encodeURIComponent).join("/");
}

/**
 * `shopify://pages/happy-customers` → `/happy-customers`
 * `shopify://collections/summer`    → `/collections/summer`
 *
 * Theme settings exported from Shopify carry these pointers, and anything with
 * a scheme looks like somebody else's URL to a rewriter — so they reached the
 * page as a literal `shopify://…` href, which does nothing at all when
 * clicked.
 *
 * Returns null for anything that is not one, so the caller can carry on
 * treating it as external.
 */
export function fromShopifyUri(raw: string): string | null {
  const m = /^shopify:\/\/(pages|collections|products|blogs)\/(.+)$/i.exec(String(raw ?? "").trim());
  if (!m) return null;
  const kind = m[1].toLowerCase();
  const rest = m[2].replace(/^\/+/, "");
  if (!rest) return null;
  if (kind === "pages") {
    // One of ours keeps its short path; anything else is a real Shopify page.
    const asBuiltin = "/" + rest;
    return isBuiltinPagePath(asBuiltin) ? asBuiltin : "/pages/" + rest;
  }
  return "/" + kind + "/" + rest;
}

/**
 * The handle a theme is asking `linklists` for.
 *
 * Two idioms are in the wild, and both have to work:
 *
 *   {% for link in section.settings.menu.links %}         the setting IS a menu
 *   {% for link in linklists[section.settings.menu] %}    the setting is a handle
 *
 * A `link_list` setting is resolved to the menu object before the template
 * runs, so under the second idiom the key arrives as an OBJECT. Reading its
 * handle makes both work. Without this the key stringified to the menu's
 * TITLE, matched no handle, and fell through to whatever the fallback was —
 * which is how a footer block asking for "footer" rendered the main menu.
 */
export function handleOf(key: unknown): string {
  if (typeof key === "string") return key;
  if (key && typeof key === "object") {
    const h = (key as { handle?: unknown }).handle;
    if (typeof h === "string") return h;
  }
  return "";
}

/**
 * `linklists[key]`, where key is a handle or an already-resolved menu.
 *
 * A handle no menu has returns the EMPTY menu, not another menu. Falling back
 * to the main menu is the right instinct for a shop with no navigation yet and
 * exactly the wrong one here: it turns "this menu does not exist" into "here is
 * a different menu", and a theme with its own fallback never gets to use it.
 */
export function menuFor<T>(
  menusByHandle: Record<string, T>,
  key: unknown,
  emptyMenu: T,
): T {
  const h = handleOf(key);
  return h && Object.prototype.hasOwnProperty.call(menusByHandle, h)
    ? menusByHandle[h]
    : emptyMenu;
}
