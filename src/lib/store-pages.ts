/**
 * Pages the merchant writes: About, Contact, FAQ, and the rest.
 *
 * Every Shopify theme links to /pages/<handle> in its footer and menus. This
 * platform had no such route and no table behind one, so an uploaded theme
 * showed the 404 template on most of its own footer links -- the links were
 * fine, there was simply nothing to serve.
 *
 * NOT POLICIES. Settings > Policies owns the five policy documents and serves
 * /policies/<handle> itself (theme-render-service, policyRoute). This module
 * deliberately does not parse that prefix: a page here would be checked before
 * that route and would shadow the text the merchant actually edits.
 *
 * Import-free on purpose, so scripts/check-pages.mjs can load it directly and
 * test the rules rather than assert about them from a distance.
 */

export type StorePage = {
  id: string;
  handle: string;
  title: string;
  body: string;
  published: boolean;
  updatedAt?: string;
};

/** Where pages live in the storefront. */
export const PAGE_PREFIX = "/pages";

/**
 * Paths this platform already answers itself.
 *
 * A store page on one of these would be unreachable -- the handler builds
 * those from widgets long before any lookup here -- so the dashboard refuses
 * the handle instead of saving a page that silently never appears.
 */
export const RESERVED_HANDLES: string[] = [
  "reviews",
  "requests",
  "happy-customers",
  "account",
  "cart",
  "search",
  "products",
  "collections",
  "checkout",
];

/**
 * The handles a Shopify theme links to without being told.
 *
 * Offered in the dashboard as one-click starting points, with no body: the
 * handle is what the theme needs, the words are hers to write. Nothing is
 * seeded into the database.
 *
 * Refund, shipping, privacy and terms are NOT here. Those are Settings >
 * Policies, which writes them, translates them and serves /policies/<handle>.
 */
export const SUGGESTED: { handle: string; title: string }[] = [
  { handle: "about", title: "About us" },
  { handle: "contact", title: "Contact" },
  { handle: "faq", title: "FAQ" },
  { handle: "size-guide", title: "Size guide" },
];

/** A URL-safe handle, the way Shopify writes them. */
export function normalizeHandle(raw: unknown): string {
  return String(raw ?? "")
    .trim()
    .toLowerCase()
    .replace(/['’]/g, "")
    .replace(/[^a-z0-9؀-ۿ]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
}

export function isReservedHandle(handle: unknown): boolean {
  return RESERVED_HANDLES.includes(normalizeHandle(handle));
}

/** The storefront path a page is served at, without the mount prefix. */
export function pagePath(handle: string): string {
  return `${PAGE_PREFIX}/${normalizeHandle(handle)}`;
}

/**
 * Read "/pages/about" back into a handle.
 *
 * Returns null for anything else -- including "/policies/refund-policy", which
 * Settings > Policies serves, and the bare prefix -- so the caller falls
 * through to the route it would have taken before this existed.
 */
export function parsePagePath(path: unknown): { handle: string } | null {
  const p = String(path ?? "").split("#")[0].split("?")[0];
  const segs = p.split("/").filter(Boolean);
  if (segs.length !== 2) return null;
  if (segs[0] !== "pages") return null;
  const handle = normalizeHandle(decodeURIComponent(segs[1]));
  return handle ? { handle } : null;
}

/** Find the published page a path asks for. */
export function findPage(pages: StorePage[], ask: { handle: string }): StorePage | null {
  const list = Array.isArray(pages) ? pages : [];
  return list.find((p) => p && p.published && p.handle === ask.handle) ?? null;
}

/** Why a page cannot be saved, or null when it can. */
export function pageProblem(
  page: { handle: string; title: string },
  others: { id?: string; handle: string }[],
  selfId?: string,
): string | null {
  const handle = normalizeHandle(page.handle);
  if (!String(page.title ?? "").trim()) return "title_required";
  if (!handle) return "handle_required";
  if (isReservedHandle(handle)) return "handle_reserved";
  const clash = (Array.isArray(others) ? others : []).some(
    (o) => normalizeHandle(o.handle) === handle && o.id !== selfId,
  );
  return clash ? "handle_taken" : null;
}
