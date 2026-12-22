import type { MetadataRoute } from "next";
import { getStorefrontCatalog } from "@/lib/theme-render-service";
import { catalogReadFailed } from "@/lib/storefront-data";
import { listPublishedPosts } from "@/lib/blog";
import { filledPolicies } from "@/lib/shop-policies";
import { loadPolicies } from "@/lib/shop-policies-server";
import { chooseSitemap, sitemapEntries, type SitemapInput, type SitemapMemo } from "@/lib/sitemap-entries";
import { getStoreLanguages } from "@/lib/theme-i18n-server";
import { getLocalizedHandles } from "@/lib/localized-handles-server";

// Built on each request, never at build time: one build serves every store on
// the platform, and `next build` runs without the database secrets, so a
// prerendered sitemap held no store's products and no store's address. The
// catalog itself is cached in memory (storefront-data), so a crawler's request
// costs little.
export const dynamic = "force-dynamic";

const MOUNT = "/shop";

/** Request-independent site origin, no trailing slash. "" when none is known. */
function baseUrl(): string {
  // Bracket access: read at request time, never baked into the shared build.
  const env = process.env["NEXT_PUBLIC_SITE_URL"];
  if (env) return env.replace(/\/+$/, "");
  const vercel = process.env.VERCEL_URL;
  if (vercel) return `https://${vercel.replace(/\/+$/, "")}`;
  return "";
}

// The last sitemap built from a catalog that was read in full, served when
// the database can't be read. A partial one is never remembered.
const memoHolder = globalThis as { __sitemapMemo?: SitemapMemo | null };

/**
 * The storefront sitemap: the home page, every published collection and
 * product, the public custom pages, the policies that have text and the blog.
 * Handles come from the same catalog the storefront renders from, so the
 * sitemap can never drift from what is actually served.
 */
export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  // A catalog that could not be read in full (catalogReadFailed) still lends
  // what it has, but the result is not remembered as the store's sitemap.
  let catalog: SitemapInput["catalog"] = null;
  let catalogRead = false;
  try {
    const c = await getStorefrontCatalog(MOUNT);
    catalogRead = !catalogReadFailed(c);
    catalog = {
      collections: c.collections.map((x) => ({ handle: x.handle, url: x.url })),
      products: [...c.productByHandle.values()].map((p) => ({ handle: p.handle, url: p.url })),
    };
  } catch {
    catalog = null;
  }

  // The store's policies that have text (Settings > Policies); an empty one is
  // a 404 on the storefront, so it is left out here too.
  let policies: string[] | null = null;
  try {
    policies = filledPolicies(await loadPolicies()).map((d) => d.handle);
  } catch {
    policies = null;
  }

  // The native blog. A blog table that was never migrated just leaves it out.
  let posts: SitemapInput["posts"] = null;
  try {
    posts = (await listPublishedPosts()).map((p) => ({ slug: p.slug, updatedAt: p.updatedAt }));
  } catch {
    posts = null;
  }

  // Localized URLs: every page in every published language, with alternates.
  // Either read failing leaves the sitemap in one language, as before.
  const languages = await getStoreLanguages().catch(() => undefined);
  const handles = await getLocalizedHandles().catch(() => null);

  const fresh = sitemapEntries({ base: baseUrl(), mount: MOUNT, now: new Date(), catalog, policies, posts, languages, handles });
  const chosen = chooseSitemap(fresh, catalogRead, memoHolder.__sitemapMemo ?? null, Date.now());
  memoHolder.__sitemapMemo = chosen.memo;
  return chosen.entries;
}
