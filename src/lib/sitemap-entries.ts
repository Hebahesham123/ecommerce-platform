import type { MetadataRoute } from "next";

export type SitemapEntry = MetadataRoute.Sitemap[number];

// A few thousand URLs is plenty for a sitemap; past ~50k Google wants an index.
export const MAX_SITEMAP_URLS = 5000;

/** What the sitemap is built from. null = that part could not be read. */
export type SitemapInput = {
  /** Site origin without a trailing slash ("" when unknown: relative URLs). */
  base: string;
  /** Storefront mount, e.g. "/shop". */
  mount: string;
  now: Date;
  /** Published collections and products; url already carries the mount. */
  catalog: { collections: { handle: string; url: string }[]; products: { handle: string; url: string }[] } | null;
  /** Handles of the policies that have text. */
  policies: string[] | null;
  /** Published blog posts. */
  posts: { slug: string; updatedAt?: string | null }[] | null;
};

/**
 * The storefront sitemap: the home page, every collection and product, the
 * public custom pages, the policies that have text and the blog. A part that
 * could not be read is left out (the caller decides whether to serve that).
 */
export function sitemapEntries(input: SitemapInput): SitemapEntry[] {
  const { base, mount, now } = input;
  const out: SitemapEntry[] = [];
  const seen = new Set<string>();
  const push = (url: string, extra: Omit<SitemapEntry, "url"> = {}) => {
    if (out.length >= MAX_SITEMAP_URLS || seen.has(url)) return;
    seen.add(url);
    out.push({ url, ...extra });
  };

  push(`${base}${mount}`, { lastModified: now, changeFrequency: "daily", priority: 1 });
  if (input.catalog) {
    for (const c of input.catalog.collections) {
      if (c.handle && c.url) push(`${base}${c.url}`, { changeFrequency: "weekly", priority: 0.7 });
    }
    for (const p of input.catalog.products) {
      if (p.handle && p.url) push(`${base}${p.url}`, { changeFrequency: "weekly", priority: 0.8 });
    }
  }
  // Public custom pages served through the theme. (Requests is intentionally
  // excluded: it shows the signed-in shopper their own orders.)
  for (const page of ["/reviews", "/happy-customers"]) {
    push(`${base}${mount}${page}`, { changeFrequency: "monthly", priority: 0.4 });
  }
  for (const handle of input.policies ?? []) {
    if (handle) push(`${base}${mount}/policies/${handle}`, { changeFrequency: "yearly", priority: 0.3 });
  }
  if (input.posts) {
    push(`${base}/store/blog`, { changeFrequency: "weekly", priority: 0.5 });
    for (const post of input.posts) {
      if (!post.slug) continue;
      const updated = post.updatedAt ? new Date(post.updatedAt) : undefined;
      push(`${base}/store/blog/${post.slug}`, {
        lastModified: updated && !Number.isNaN(updated.getTime()) ? updated : undefined,
        changeFrequency: "monthly",
        priority: 0.6,
      });
    }
  }
  return out;
}

/** The last sitemap built from a catalog that was read in full. */
export type SitemapMemo = { at: number; entries: SitemapEntry[] };

/**
 * Which sitemap to serve. A sitemap built from a catalog that was read is
 * served and remembered. One built without it (the database could not be
 * read) is never remembered: the last complete one is served instead, and
 * only when there is none yet does the partial one go out — uncached, so the
 * next request tries again.
 */
export function chooseSitemap(
  fresh: SitemapEntry[],
  catalogRead: boolean,
  last: SitemapMemo | null,
  now: number,
): { entries: SitemapEntry[]; memo: SitemapMemo | null; servedFrom: "fresh" | "last-complete" | "partial" } {
  if (catalogRead) return { entries: fresh, memo: { at: now, entries: fresh }, servedFrom: "fresh" };
  if (last) return { entries: last.entries, memo: last, servedFrom: "last-complete" };
  return { entries: fresh, memo: null, servedFrom: "partial" };
}
