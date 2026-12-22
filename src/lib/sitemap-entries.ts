import type { MetadataRoute } from "next";
import { alternates, blogPath, tableFor, type LocalizedHandles } from "@/lib/localized-urls";
import { defaultLanguage, publishedLanguages, type LanguageRow } from "@/lib/theme-i18n";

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
  /**
   * Localized URLs: the store's languages and translated handles. With more
   * than one published language every page is listed in each of them, with
   * the others (and x-default) as xhtml:link alternates. Absent: one language.
   */
  languages?: LanguageRow[];
  handles?: LocalizedHandles | null;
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
  const add = (url: string, extra: Omit<SitemapEntry, "url"> = {}) => {
    if (out.length >= MAX_SITEMAP_URLS || seen.has(url)) return;
    seen.add(url);
    out.push({ url, ...extra });
  };
  const languages = input.languages ?? [];
  const multi = publishedLanguages(languages).length > 1;
  // A storefront page (`${base}${mount}<path>`) in every language, each listing the others.
  const push = (url: string, extra: Omit<SitemapEntry, "url"> = {}) => {
    const inShop = url.startsWith(`${base}${mount}`) ? url.slice(base.length + mount.length) || "/" : null;
    if (!multi || inShop === null) return add(url, extra);
    const alts = alternates(inShop, mount, languages, input.handles);
    const links: Record<string, string> = Object.fromEntries(Object.entries(alts).map(([k, v]) => [k, `${base}${v}`]));
    // The default language's addresses are the ones listed before, unchanged ("/shop" for the home page).
    const def = defaultLanguage(languages);
    links[def] = links["x-default"] = alts[def] === `${mount}${inShop === "/" ? "/" : inShop}` || inShop === "/" ? url : links[def];
    for (const l of publishedLanguages(languages)) add(links[l.code], { ...extra, alternates: { languages: links } });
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
    // The blog is its own pages (/store/blog), with the same language subfolders.
    const blog = (slug: string | null, extra: Omit<SitemapEntry, "url">) => {
      if (!multi) return add(`${base}${blogPath(null, slug)}`, extra);
      const def = defaultLanguage(languages);
      const links: Record<string, string> = {};
      for (const l of publishedLanguages(languages)) {
        const local = slug ? (tableFor(input.handles, "blog_post", l.code).toLocal.get(slug) ?? slug) : null;
        links[l.code] = `${base}${blogPath(l.code === def ? null : l.code, local)}`;
      }
      links["x-default"] = links[def];
      for (const l of publishedLanguages(languages)) add(links[l.code], { ...extra, alternates: { languages: links } });
    };
    blog(null, { changeFrequency: "weekly", priority: 0.5 });
    for (const post of input.posts) {
      if (!post.slug) continue;
      const updated = post.updatedAt ? new Date(post.updatedAt) : undefined;
      blog(post.slug, {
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
