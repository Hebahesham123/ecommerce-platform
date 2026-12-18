import "server-only";
import sanitizeHtml from "sanitize-html";
import { getServerSupabase, isSupabaseConfigured } from "@/lib/supabase/server";
import {
  findPage,
  normalizeHandle,
  parsePagePath,
  type PageKind,
  type StorePage,
} from "@/lib/store-pages";

const TTL_MS = 60_000;

let cache: { at: number; value: StorePage[] } | null = null;
let inflight: Promise<StorePage[]> | null = null;

export function invalidateStorePages(): void {
  cache = null;
  inflight = null;
}

/**
 * The table lands with 0100. Until it is applied, every lookup here must
 * answer "no pages" rather than throw -- a deploy that reaches the server
 * before the migration does must not take the shop down, and the storefront's
 * own 404 for /pages/about is exactly what it did before this existed.
 */
function notMigrated(error: { message?: string; code?: string } | null): boolean {
  const m = String(error?.message ?? "").toLowerCase();
  return (
    error?.code === "42P01" ||
    /relation .*store_pages.* does not exist/.test(m) ||
    /could not find the table/.test(m)
  );
}

function rowToPage(r: Record<string, unknown>): StorePage {
  return {
    id: String(r.id ?? ""),
    kind: (r.kind === "policy" ? "policy" : "page") as PageKind,
    handle: normalizeHandle(r.handle),
    title: String(r.title ?? ""),
    body: String(r.body ?? ""),
    published: Boolean(r.published),
    updatedAt: r.updated_at ? String(r.updated_at) : undefined,
  };
}

/** Every page, cached briefly. Small table, read on every storefront request. */
export async function listStorePages(): Promise<StorePage[]> {
  if (!isSupabaseConfigured()) return [];
  if (cache && Date.now() - cache.at < TTL_MS) return cache.value;
  if (inflight) return inflight;

  inflight = (async () => {
    try {
      const supabase = getServerSupabase();
      const { data, error } = await supabase
        .from("store_pages")
        .select("id, kind, handle, title, body, published, updated_at")
        .order("kind", { ascending: true })
        .order("handle", { ascending: true });
      if (error) {
        // Only a missing table is cached as "no pages". Anything else -- a
        // dropped connection, a PostgREST restart -- must NOT be remembered
        // for a minute, or a blip turns every page on the shop into a 404
        // long after it is over.
        if (notMigrated(error)) {
          cache = { at: Date.now(), value: [] };
          return [];
        }
        return [];
      }
      const value = (data ?? []).map((r) => rowToPage(r as Record<string, unknown>));
      cache = { at: Date.now(), value };
      return value;
    } catch {
      return [];
    } finally {
      inflight = null;
    }
  })();
  return inflight;
}

/**
 * What the shopper is allowed to see.
 *
 * A page's body is HTML the merchant wrote in the dashboard. It is sanitized
 * on save, and again here: a row written before the rule tightened, or by hand
 * in the database, must not be able to put a script on the shop front.
 */
export function safeBody(html: unknown): string {
  return sanitizeHtml(String(html ?? ""), {
    allowedTags: [
      ...sanitizeHtml.defaults.allowedTags,
      "img", "h1", "h2", "figure", "figcaption", "iframe",
    ],
    allowedAttributes: {
      ...sanitizeHtml.defaults.allowedAttributes,
      a: ["href", "name", "target", "rel", "title"],
      img: ["src", "alt", "title", "width", "height", "loading"],
      iframe: ["src", "title", "width", "height", "allow", "allowfullscreen", "loading"],
      "*": ["class", "dir", "style"],
    },
    allowedSchemes: ["http", "https", "mailto", "tel"],
    transformTags: {
      // A page is merchant content; an outbound link should not hand the new
      // tab a handle on the shop's window.
      a: sanitizeHtml.simpleTransform("a", { rel: "noopener" }, true),
    },
  });
}

/**
 * The page behind "/pages/about" or "/policies/refund-policy", ready for the
 * theme's layout, or null when there is none and the caller should 404.
 */
export async function pageForPath(
  path: string,
): Promise<{ title: string; body: string } | null> {
  const ask = parsePagePath(path);
  if (!ask) return null;
  const hit = findPage(await listStorePages(), ask);
  if (!hit) return null;
  return { title: hit.title, body: safeBody(hit.body) };
}
