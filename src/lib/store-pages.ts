/**
 * Pages the merchant writes: About, Contact, Refund policy, and the rest.
 *
 * Every Shopify theme links to /pages/<handle> and /policies/<handle> in its
 * footer and menus. This platform had neither, and no table behind them, so an
 * uploaded theme showed the 404 template on most of its own footer links -- the
 * links were fine, there was simply nothing to serve.
 *
 * Import-free on purpose, so scripts/check-pages.mjs can load it directly and
 * test the rules rather than assert about them from a distance.
 */

export type PageKind = "page" | "policy";

export type StorePage = {
  id: string;
  kind: PageKind;
  handle: string;
  title: string;
  body: string;
  published: boolean;
  updatedAt?: string;
};

/** Where each kind lives in the storefront. */
export const KIND_PREFIX: Record<PageKind, string> = {
  page: "/pages",
  policy: "/policies",
};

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
 * seeded into the database -- a refund policy nobody wrote is worse than a
 * missing one.
 */
export const SUGGESTED: { kind: PageKind; handle: string; title: string }[] = [
  { kind: "page", handle: "about", title: "About us" },
  { kind: "page", handle: "contact", title: "Contact" },
  { kind: "page", handle: "faq", title: "FAQ" },
  { kind: "policy", handle: "refund-policy", title: "Refund policy" },
  { kind: "policy", handle: "privacy-policy", title: "Privacy policy" },
  { kind: "policy", handle: "terms-of-service", title: "Terms of service" },
  { kind: "policy", handle: "shipping-policy", title: "Shipping policy" },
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
export function pagePath(kind: PageKind, handle: string): string {
  return `${KIND_PREFIX[kind] ?? "/pages"}/${normalizeHandle(handle)}`;
}

/**
 * Read "/pages/about" or "/policies/refund-policy" back into a lookup.
 *
 * Returns null for anything else, including the bare prefixes, so the caller
 * falls through to its own 404 rather than looking up an empty handle.
 */
export function parsePagePath(path: unknown): { kind: PageKind; handle: string } | null {
  const p = String(path ?? "").split("#")[0].split("?")[0];
  const segs = p.split("/").filter(Boolean);
  if (segs.length !== 2) return null;
  const kind: PageKind | null =
    segs[0] === "pages" ? "page" : segs[0] === "policies" ? "policy" : null;
  if (!kind) return null;
  const handle = normalizeHandle(decodeURIComponent(segs[1]));
  return handle ? { kind, handle } : null;
}

/**
 * Find the page a path asks for.
 *
 * Exact kind first, then the same handle under the other kind. Shopify itself
 * is loose here -- a theme exported from one shop links to
 * /pages/refund-policy while another links to /policies/refund-policy, for the
 * same page -- and a merchant who wrote the text once should not have to write
 * it again to satisfy whichever spelling her theme happens to use.
 */
export function findPage(
  pages: StorePage[],
  ask: { kind: PageKind; handle: string },
): StorePage | null {
  const list = Array.isArray(pages) ? pages : [];
  const live = list.filter((p) => p && p.published);
  return (
    live.find((p) => p.kind === ask.kind && p.handle === ask.handle) ??
    live.find((p) => p.handle === ask.handle) ??
    null
  );
}

/** Why a page cannot be saved, or null when it can. */
export function pageProblem(
  page: { kind: PageKind; handle: string; title: string },
  others: { id?: string; kind: PageKind; handle: string }[],
  selfId?: string,
): string | null {
  const handle = normalizeHandle(page.handle);
  if (!String(page.title ?? "").trim()) return "title_required";
  if (!handle) return "handle_required";
  if (isReservedHandle(handle)) return "handle_reserved";
  const clash = (Array.isArray(others) ? others : []).some(
    (o) => o.kind === page.kind && normalizeHandle(o.handle) === handle && o.id !== selfId,
  );
  return clash ? "handle_taken" : null;
}
