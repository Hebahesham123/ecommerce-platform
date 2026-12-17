import "server-only";
import { getServerSupabase } from "@/lib/supabase/server";
import { isMissingTable } from "@/lib/theme-i18n-server";
import {
  EMPTY_HANDLES,
  HANDLE_TYPES,
  emptyTable,
  handleTaken,
  tableFor,
  type HandleTable,
  type HandleType,
  type LocalizedHandles,
} from "@/lib/localized-urls";

/**
 * The translated URL handles (the hub's "handle" field, 0096) and the old
 * addresses of changed ones (0100), for the storefront: one read of each,
 * cached a minute and dropped on every hub save (forgetLocalizedHandles).
 * Any read error (tables not there yet) → no translated handles, which is the
 * storefront as it was.
 */

type Row = Record<string, unknown>;
const str = (v: unknown) => (v == null ? "" : String(v));
const PAGE = 1000;
const TTL_MS = 60_000;

type Memo = { at: number; value: LocalizedHandles; pending?: Promise<LocalizedHandles> };
const G = globalThis as unknown as { __localizedHandles?: Memo; __localizedHandlesVersion?: number };

async function pages(q: (a: number, b: number) => PromiseLike<{ data: unknown; error: { message?: string; code?: string } | null }>): Promise<Row[]> {
  const out: Row[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await q(from, from + PAGE - 1);
    if (error) throw Object.assign(new Error(error.message), error);
    const rows = (data ?? []) as Row[];
    out.push(...rows);
    if (rows.length < PAGE) break;
  }
  return out;
}

/** resource id → its current original handle, per type. */
async function originals(): Promise<Record<HandleType, Map<string, string>>> {
  const sb = getServerSupabase();
  const read = async (table: string, col: string) => {
    try {
      const rows = await pages((a, b) => sb.from(table).select(`id,${col}`).order("id").range(a, b));
      return new Map(rows.map((r) => [str(r.id), str(r[col])]));
    } catch {
      return new Map<string, string>();
    }
  };
  const [product, collection, blog_post] = await Promise.all([read("products", "handle"), read("collections", "handle"), read("blog_posts", "slug")]);
  return { product, collection, blog_post };
}

export async function readLocalizedHandles(): Promise<LocalizedHandles> {
  const sb = getServerSupabase();
  let trs: Row[];
  try {
    trs = await pages((a, b) =>
      sb
        .from("content_translations")
        .select("locale, value, source_id, translation_sources!inner(resource_type, resource_id, field, removed_at)")
        .eq("translation_sources.field", "handle")
        .is("translation_sources.removed_at", null)
        .order("source_id")
        .order("locale")
        .range(a, b),
    );
  } catch (e) {
    if (!isMissingTable(e as { message?: string; code?: string })) console.error("[localized-handles] translations:", (e as Error).message);
    return EMPTY_HANDLES;
  }
  let moved: Row[] = [];
  try {
    moved = await pages((a, b) =>
      sb.from("localized_handle_redirects").select("resource_type, locale, from_handle, resource_id").order("resource_type").order("locale").order("from_handle").range(a, b),
    );
  } catch {
    // 0100 not applied: no redirects of changed translated handles yet.
  }
  if (!trs.length && !moved.length) return { ...EMPTY_HANDLES, version: nextVersion() };
  const orig = await originals();
  const out: LocalizedHandles = { version: nextVersion(), byType: { product: {}, collection: {}, blog_post: {} } };
  const table = (type: HandleType, locale: string): HandleTable => (out.byType[type][locale] ??= emptyTable());
  for (const r of trs) {
    const s = r.translation_sources as Row | Row[] | null;
    const src = (Array.isArray(s) ? s[0] : s) ?? {};
    const type = str(src.resource_type) as HandleType;
    if (!HANDLE_TYPES.includes(type)) continue;
    const o = orig[type].get(str(src.resource_id));
    const h = str(r.value).trim();
    if (!o || !h || h === o) continue;
    const t = table(type, str(r.locale));
    // First come keeps it (the hub refuses duplicates; this is only a guard).
    if (t.toOrig.has(h)) continue;
    t.toLocal.set(o, h);
    t.toOrig.set(h, o);
  }
  for (const r of moved) {
    const type = str(r.resource_type) as HandleType;
    if (!HANDLE_TYPES.includes(type)) continue;
    const o = orig[type].get(str(r.resource_id));
    const from = str(r.from_handle);
    if (!o || !from) continue;
    const t = table(type, str(r.locale));
    if (!t.toOrig.has(from) && from !== o) t.moved.set(from, o);
  }
  return out;
}

function nextVersion(): number {
  G.__localizedHandlesVersion = (G.__localizedHandlesVersion ?? 0) + 1;
  return G.__localizedHandlesVersion;
}

/** The translated handles, cached a minute (one read at a time). */
export async function getLocalizedHandles(): Promise<LocalizedHandles> {
  const m = G.__localizedHandles;
  if (m && Date.now() - m.at < TTL_MS) return m.value;
  if (m?.pending) return m.pending;
  const pending = readLocalizedHandles()
    .then((value) => {
      G.__localizedHandles = { at: Date.now(), value };
      return value;
    })
    .catch(() => {
      G.__localizedHandles = { at: Date.now(), value: EMPTY_HANDLES };
      return EMPTY_HANDLES;
    });
  G.__localizedHandles = { at: m?.at ?? 0, value: m?.value ?? EMPTY_HANDLES, pending };
  return pending;
}

export function forgetLocalizedHandles(): void {
  G.__localizedHandles = undefined;
}

/**
 * Is `handle` free for item `id` (original handle `orig`) of `type` in
 * `locale`? Read fresh (not the cache): not another item's translated handle
 * there, and not another item's original handle.
 */
export async function isHandleFree(type: HandleType, locale: string, orig: string, handle: string): Promise<boolean> {
  forgetLocalizedHandles();
  const h = await getLocalizedHandles();
  const t = tableFor(h, type, locale);
  if (handleTaken(handle, orig, t, [])) return false;
  const sb = getServerSupabase();
  const [table, col] = type === "product" ? ["products", "handle"] : type === "collection" ? ["collections", "handle"] : ["blog_posts", "slug"];
  const { data, error } = await sb.from(table).select(col).eq(col, handle).limit(2);
  if (error) throw new Error(error.message);
  return !((data ?? []) as unknown as Row[]).some((r) => str(r[col]) !== orig);
}

/**
 * Keep a replaced translated handle as a redirect (0100). A missing table is
 * not an error: the change still saves, the old address simply stops working,
 * which is what any address did before localized URLs.
 */
export async function keepOldHandle(type: HandleType, locale: string, fromHandle: string, resourceId: string, newHandle: string | null): Promise<void> {
  if (!fromHandle || fromHandle === newHandle) return;
  const sb = getServerSupabase();
  try {
    // The new handle is not a redirect any more (it may have been this item's, or another's).
    if (newHandle) await sb.from("localized_handle_redirects").delete().eq("resource_type", type).eq("locale", locale).eq("from_handle", newHandle);
    const { error } = await sb
      .from("localized_handle_redirects")
      .upsert({ resource_type: type, locale, from_handle: fromHandle, resource_id: resourceId }, { onConflict: "resource_type,locale,from_handle" });
    if (error && !isMissingTable(error)) console.error("[localized-handles] redirect not kept:", error.message);
  } catch (e) {
    console.error("[localized-handles] redirect not kept:", (e as Error).message);
  }
  forgetLocalizedHandles();
}
