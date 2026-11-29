import "server-only";

import { getServerSupabase, isSupabaseConfigured } from "@/lib/supabase/server";

/**
 * Where an old product handle now points.
 *
 * A product's address follows its title, and the address it used to have is
 * kept in product_handle_redirects so links already shared on WhatsApp and
 * Instagram, printed in adverts, or indexed by Google keep working.
 *
 * The row stores a product_id, not a destination — so what comes back here
 * is always a handle belonging to a real product of this shop, and the
 * caller builds the path. There is nowhere for an external host to enter,
 * which is a stronger guarantee than validating one away: an open redirect
 * on a storefront is a phishing tool with the shop's own domain on it.
 *
 * It also means there is no chain to follow. Rename a product twice and both
 * old handles point at the product, whose handle is whatever it is now, so
 * every lookup is one hop and no cycle can form.
 */

/** Cached briefly: a 404 on a renamed product is cheap to get wrong, and
 *  these change only when a merchant renames something. */
let cache: { at: number; map: Map<string, string> } | null = null;
const CACHE_MS = 30_000;

async function load(): Promise<Map<string, string>> {
  if (cache && Date.now() - cache.at < CACHE_MS) return cache.map;

  const map = new Map<string, string>();
  if (!isSupabaseConfigured()) return map;

  try {
    const { data } = await getServerSupabase()
      .from("product_handle_redirects")
      .select("from_handle, products(handle)");

    for (const row of (data ?? []) as { from_handle?: unknown; products?: { handle?: unknown } | null }[]) {
      const from = String(row.from_handle ?? "").trim();
      const to = String(row.products?.handle ?? "").trim();
      // A product that redirects to itself would be a loop; the database
      // deletes those on rename, and this ignores one that slipped through.
      if (from && to && from !== to) map.set(from, to);
    }
    cache = { at: Date.now(), map };
  } catch {
    // A missing table (before the migration) or an unreachable database is
    // not a reason to fail a page: there is simply no redirect.
    return map;
  }
  return map;
}

/**
 * The handle this one was renamed to, or null.
 *
 * Returns a bare handle, never a path or a URL, so a caller cannot be
 * tricked into sending a shopper off-site by what is in the table.
 */
export async function redirectedHandle(handle: string): Promise<string | null> {
  const from = String(handle ?? "").trim();
  if (!from) return null;
  const to = (await load()).get(from) ?? null;
  // Belt and braces: whatever is in the column, only a plain handle leaves
  // this function. No slashes, no scheme, no host.
  if (!to || /[/\\:]/.test(to)) return null;
  return to;
}

/** Called after a rename so the next request sees it. */
export function forgetProductRedirects(): void {
  cache = null;
}
