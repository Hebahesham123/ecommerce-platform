import "server-only";
import { getServerSupabase } from "@/lib/supabase/server";
import { invalidateCatalog } from "@/lib/storefront-data";
import { productRowWriteIsSafe } from "@/lib/translation-backfill";
import { readSweepRow, writeSweepRow } from "@/lib/translation-sweep-server";
import { MigrationMissing, isMissingTable, readStoreLanguages, supabaseRepo, themeAi } from "@/lib/theme-i18n-server";
import { safeBlogHtml } from "@/lib/safe-html";
import {
  BLOG_POST,
  CATALOG_AUTO_ROW,
  COLLECTION,
  PRODUCT,
  RES_TYPE,
  autoTranslateEntries,
  blogFields,
  changedSince,
  cleanCatalogAuto,
  collectionFields,
  diffSources,
  fieldStates,
  importLegacy,
  needsImport,
  productFields,
  projectLegacy,
  storefrontValues,
  summarize,
  type CatalogEntry,
  type CatalogKind,
  type FieldState,
  type ItemSummary,
  type StoredSource,
} from "@/lib/catalog-i18n";
import {
  THEME_CAP_ROW,
  THEME_CAP_STATUS_ROW,
  cleanThemeCap,
  cleanThemeCapStatus,
  defaultLanguage,
  type I18nRepo,
  type TranslationRow,
} from "@/lib/theme-i18n";

/**
 * The database side of lib/catalog-i18n.ts: reading products, collections and
 * blog posts as CatalogEntry, the bulk status of a whole type, the one-time
 * import of the 0088 column, the projection back into it, and the sweep behind
 * "auto-translate new and edited products and collections".
 */

const PAGE = 1000;
const fail = (e: { message?: string; code?: string }) => {
  if (isMissingTable(e)) throw new MigrationMissing();
  throw new Error(e.message ?? "database_error");
};
const missingColumn = (e: { message?: string } | null) => Boolean(e && /translations|seo_title|seo_description/i.test(e.message ?? "") && /column|exist|schema/i.test(e.message ?? ""));

async function pages<T>(q: (from: number, to: number) => PromiseLike<{ data: unknown; error: { message?: string } | null }>): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await q(from, from + PAGE - 1);
    if (error) throw Object.assign(new Error(error.message), error);
    const rows = (data ?? []) as T[];
    out.push(...rows);
    if (rows.length < PAGE) break;
  }
  return out;
}

type Row = Record<string, unknown>;
const str = (v: unknown) => (v == null ? "" : String(v));

// ---- reading the catalogue --------------------------------------------------------------

async function loadProducts(ids?: string[]): Promise<CatalogEntry[]> {
  const sb = getServerSupabase();
  const read = (cols: string) =>
    pages<Row>((a, b) => {
      let q = sb.from("products").select(cols).order("id").range(a, b);
      if (ids) q = q.in("id", ids);
      return q;
    });
  let rows: Row[];
  try {
    rows = await read("id,handle,title,description,seo_title,seo_description,translations");
  } catch (e) {
    if (!missingColumn(e as Error)) throw e;
    rows = await read("id,handle,title,description,seo_title,seo_description");
  }
  const [options, variants] = await Promise.all([
    pages<Row>((a, b) => {
      let q = sb.from("product_options").select("product_id,name,position").order("product_id").order("position").range(a, b);
      if (ids) q = q.in("product_id", ids);
      return q;
    }).catch(() => [] as Row[]),
    pages<Row>((a, b) => {
      let q = sb.from("inventory_items").select("id,product_id,variant_title").order("id").range(a, b);
      if (ids) q = q.in("product_id", ids);
      return q;
    }),
  ]);
  const optionsOf = new Map<string, { position: number; name: string }[]>();
  for (const o of options) {
    const k = str(o.product_id);
    optionsOf.set(k, [...(optionsOf.get(k) ?? []), { position: Number(o.position) || 1, name: str(o.name) }]);
  }
  const valuesOf = new Map<string, string[]>();
  for (const v of variants) {
    const k = str(v.product_id);
    if (k) valuesOf.set(k, [...(valuesOf.get(k) ?? []), str(v.variant_title)]);
  }
  return rows.map((r) => {
    const id = str(r.id);
    return {
      id,
      handle: str(r.handle),
      label: str(r.title) || str(r.handle),
      fields: productFields({
        title: str(r.title),
        description: str(r.description),
        seo_title: str(r.seo_title),
        seo_description: str(r.seo_description),
        options: optionsOf.get(id),
        values: valuesOf.get(id),
      }),
      legacy: r.translations ?? null,
    };
  });
}

async function loadCollections(ids?: string[]): Promise<CatalogEntry[]> {
  const sb = getServerSupabase();
  const read = (cols: string) =>
    pages<Row>((a, b) => {
      let q = sb.from("collections").select(cols).order("sort_order").order("id").range(a, b);
      if (ids) q = q.in("id", ids);
      return q;
    });
  let rows: Row[];
  try {
    rows = await read("id,handle,title,description,translations");
  } catch (e) {
    if (!missingColumn(e as Error)) throw e;
    rows = await read("id,handle,title,description");
  }
  // Collections have no SEO title / description in this platform (yet): only
  // the title and description are translatable. collectionFields takes them
  // as soon as the columns exist.
  return rows.map((r) => ({
    id: str(r.id),
    handle: str(r.handle),
    label: str(r.title) || str(r.handle),
    fields: collectionFields({ title: str(r.title), description: str(r.description), seo_title: str(r.seo_title), seo_description: str(r.seo_description) }),
    legacy: r.translations ?? null,
  }));
}

async function loadPosts(ids?: string[]): Promise<CatalogEntry[]> {
  const sb = getServerSupabase();
  const rows = await pages<Row>((a, b) => {
    let q = sb.from("blog_posts").select("id,slug,title,excerpt,body,seo_title,seo_description").order("created_at", { ascending: false }).range(a, b);
    if (ids) q = q.in("id", ids);
    return q;
  });
  return rows.map((r) => ({
    id: str(r.id),
    handle: str(r.slug),
    label: str(r.title) || str(r.slug),
    fields: blogFields({ title: str(r.title), excerpt: str(r.excerpt), body: str(r.body), seo_title: str(r.seo_title), seo_description: str(r.seo_description) }),
  }));
}

export async function loadEntries(kind: CatalogKind, ids?: string[]): Promise<CatalogEntry[]> {
  try {
    if (kind === "products") return await loadProducts(ids);
    if (kind === "collections") return await loadCollections(ids);
    return await loadPosts(ids);
  } catch (e) {
    if (isMissingTable(e as { message?: string; code?: string })) {
      // A store without a blog (0052) simply has no posts.
      if (kind === "blog") return [];
      throw new MigrationMissing();
    }
    throw e;
  }
}

export async function loadEntry(kind: CatalogKind, id: string): Promise<CatalogEntry | null> {
  if (!/^[0-9a-f-]{8,64}$/i.test(id)) return null;
  return (await loadEntries(kind, [id]))[0] ?? null;
}

// ---- a whole type's translations ------------------------------------------------------

/** resource id → field → translation, for one type and language (live sources only). */
export async function typeTranslations(type: string, locale: string): Promise<Map<string, Map<string, TranslationRow>>> {
  const sb = getServerSupabase();
  let rows: Row[];
  try {
    rows = await pages<Row>((a, b) =>
      sb
        .from("content_translations")
        .select("source_id, locale, value, source_hash, ai_hash, status, updated_by, translation_sources!inner(resource_type, resource_id, field, removed_at)")
        .eq("locale", locale)
        .eq("translation_sources.resource_type", type)
        .is("translation_sources.removed_at", null)
        .order("source_id")
        .range(a, b),
    );
  } catch (e) {
    fail(e as Error);
    throw e;
  }
  const out = new Map<string, Map<string, TranslationRow>>();
  for (const r of rows) {
    const s = r.translation_sources as Row | Row[] | null;
    const src = (Array.isArray(s) ? s[0] : s) ?? {};
    const id = str(src.resource_id);
    let m = out.get(id);
    if (!m) out.set(id, (m = new Map()));
    m.set(str(src.field), {
      source_id: str(r.source_id),
      locale: str(r.locale),
      value: str(r.value),
      source_hash: str(r.source_hash),
      ai_hash: (r.ai_hash as string | null) ?? null,
      status: r.status === "reviewed" ? "reviewed" : "machine",
      updated_by: (r.updated_by as string | null) ?? null,
    });
  }
  return out;
}

async function typeSources(type: string): Promise<StoredSource[]> {
  const sb = getServerSupabase();
  try {
    return await pages<StoredSource>((a, b) =>
      sb
        .from("translation_sources")
        .select("id, resource_type, resource_id, field, source_text, source_hash, removed_at, last_seen_at")
        .eq("resource_type", type)
        .order("id")
        .range(a, b),
    );
  } catch (e) {
    fail(e as Error);
    throw e;
  }
}

// ---- the 0088 column ------------------------------------------------------------------

/**
 * Import every item whose 0088 column holds a translation 0096 doesn't yet
 * (idempotent: an existing row is never replaced). Runs when the hub lists
 * products or collections, so the old translations are there the first time.
 */
export async function importLegacyFor(kind: CatalogKind, entries: CatalogEntry[], repo: I18nRepo = supabaseRepo()): Promise<{ items: number; rows: number }> {
  const type = RES_TYPE[kind];
  if (type !== PRODUCT && type !== COLLECTION) return { items: 0, rows: 0 };
  const withLegacy = entries.filter((e) => e.legacy && typeof e.legacy === "object" && Object.keys(e.legacy as object).length);
  if (!withLegacy.length) return { items: 0, rows: 0 };
  const [ar, en] = await Promise.all([typeTranslations(type, "ar"), typeTranslations(type, "en")]);
  const has = (id: string) => (field: string, l: string) => Boolean((l === "ar" ? ar : en).get(id)?.has(field));
  const todo = withLegacy.filter((e) => needsImport(type, e.legacy, e.fields, has(e.id)));
  let rows = 0;
  const now = new Date();
  for (const e of todo) rows += await importLegacy(repo, type, e, now);
  return { items: todo.length, rows };
}

/**
 * Write an item's translations into its 0088 column for the storefront.
 * Products are guarded like every other write of that column (0089: a write
 * to the product row must not rewrite its variants). Returns whether written.
 */
export async function projectEntry(kind: CatalogKind, entry: CatalogEntry, repo: I18nRepo = supabaseRepo()): Promise<boolean> {
  const type = RES_TYPE[kind];
  if (type !== PRODUCT && type !== COLLECTION) return false;
  const sb = getServerSupabase();
  // Whatever the column holds that 0096 doesn't yet comes in first, so the
  // projection never drops a translation nobody imported.
  await importLegacy(repo, type, entry, new Date());
  const next = projectLegacy(type, entry.legacy, entry.fields, await storefrontValues(repo, type, entry.id));
  if (JSON.stringify(next) === JSON.stringify(entry.legacy ?? {})) return false;
  if (type === PRODUCT && !(await productRowWriteIsSafe(sb, entry.id))) return false;
  const { error } = await sb.from(type === PRODUCT ? "products" : "collections").update({ translations: next }).eq("id", entry.id);
  if (error) {
    if (missingColumn(error)) return false;
    throw new Error(error.message);
  }
  entry.legacy = next;
  invalidateCatalog();
  return true;
}

// ---- the list --------------------------------------------------------------------------

/** Every item of a type with its fields' states, from three reads (no per-item queries). */
export async function typeStates(kind: CatalogKind, locale: string): Promise<{ entry: CatalogEntry; states: FieldState[] }[]> {
  const entries = await loadEntries(kind);
  if (kind !== "blog") await importLegacyFor(kind, entries);
  const trs = await typeTranslations(RES_TYPE[kind], locale);
  return entries.map((e) => ({ entry: e, states: fieldStates(e.fields, trs.get(e.id) ?? new Map(), locale) }));
}

export async function summaries(kind: CatalogKind, locale: string): Promise<ItemSummary[]> {
  return (await typeStates(kind, locale)).map(({ entry, states }) => summarize(entry, states));
}

// ---- the daily cap (shared with the theme) -------------------------------------------------

export async function capState(now = new Date()) {
  const cfg = cleanThemeCap(await readSweepRow(THEME_CAP_ROW).catch(() => null));
  const st = cleanThemeCapStatus(await readSweepRow(THEME_CAP_STATUS_ROW).catch(() => null), now);
  return { daily_cap: cfg.daily_cap, usedToday: st.strings, left: Math.max(0, cfg.daily_cap - st.strings), day: st.day };
}

export async function spendCap(day: string, usedBefore: number, strings: number) {
  if (strings > 0) await writeSweepRow(THEME_CAP_STATUS_ROW, { day, strings: usedBefore + strings });
}

/** The language the catalogue is written in: the store's default. */
export async function catalogSourceLanguage(): Promise<string> {
  try {
    return defaultLanguage((await readStoreLanguages()).rows);
  } catch {
    return "en";
  }
}

/** A rich field as stored: HTML is sanitized (sanitize-html, the blog's
 *  rules); plain text (the product editor's text box) stays plain text, which
 *  the storefront escapes when it turns it into paragraphs. */
export const cleanRich = (text: string): string => (/<[a-z!/]/i.test(text) ? safeBlogHtml(text) : text);

// ---- the setting and its sweep ------------------------------------------------------------

export async function readCatalogAuto() {
  return cleanCatalogAuto(await readSweepRow(CATALOG_AUTO_ROW).catch(() => null));
}

/** Bring a type's sources in line with the live catalogue. Returns its sources after. */
async function syncType(kind: CatalogKind, entries: CatalogEntry[]): Promise<StoredSource[]> {
  const type = RES_TYPE[kind];
  const repo = supabaseRepo();
  const now = new Date();
  const before = await typeSources(type);
  const d = diffSources(type, entries, before, now);
  if (d.upserts.length) await repo.upsertSources(d.upserts);
  if (d.removed.length) await repo.markRemoved(d.removed, now.toISOString());
  return d.upserts.length || d.removed.length ? typeSources(type) : before;
}

/** Turning the setting on registers today's catalogue first, so only what is added or edited AFTER counts as new. */
export async function baselineCatalog() {
  for (const kind of ["products", "collections"] as const) await syncType(kind, await loadEntries(kind));
}

/** Fields per sweep run, at most (the daily cap applies too). */
const SWEEP_FIELDS = 80;
let sweeping = false;

/**
 * The five-minute tick: when the setting is on, auto-translate the products
 * and collections added or edited since it was turned on, into every
 * non-default store language, within the shared daily cap. Reviewed and
 * hand-edited translations are never touched (autoTranslateEntries). Never throws.
 */
export async function sweepCatalog(): Promise<{ ran: boolean; reason?: string; translated?: number }> {
  if (sweeping) return { ran: false, reason: "busy" };
  sweeping = true;
  try {
    const cfg = await readCatalogAuto();
    if (!cfg.enabled || !cfg.since) return { ran: false, reason: "off" };
    const ai = await themeAi();
    const { rows: languages } = await readStoreLanguages();
    const from = defaultLanguage(languages);
    const targets = languages.map((l) => l.code).filter((c) => c !== from);
    if (!targets.length) return { ran: false, reason: "no_languages" };
    const repo = supabaseRepo();
    const sb = getServerSupabase();
    let translated = 0;
    for (const kind of ["products", "collections"] as const) {
      const entries = await loadEntries(kind);
      const sources = await syncType(kind, entries);
      const changed = changedSince(sources, cfg.since);
      if (!changed.size) continue;
      const type = RES_TYPE[kind];
      for (const locale of targets) {
        const cap = await capState();
        if (cap.left <= 0) return { ran: true, reason: "cap_reached", translated };
        const trs = await typeTranslations(type, locale);
        const todo = entries.filter((e) => changed.has(e.id) && summarize(e, fieldStates(e.fields, trs.get(e.id) ?? new Map(), locale)).sendable > 0);
        if (!todo.length) continue;
        const pick: CatalogEntry[] = [];
        let n = 0;
        for (const e of todo) {
          if (n >= SWEEP_FIELDS) break;
          pick.push(e);
          n += summarize(e, fieldStates(e.fields, trs.get(e.id) ?? new Map(), locale)).sendable;
        }
        const r = await autoTranslateEntries(repo, ai, type, pick, locale, {
          from,
          capLeft: Math.min(SWEEP_FIELDS, cap.left),
          who: "auto:catalog",
          now: new Date(),
        });
        await spendCap(cap.day, cap.usedToday, r.aiStrings);
        for (const id of r.touched) {
          const e = pick.find((x) => x.id === id);
          if (e) await projectEntry(kind, e, repo).catch((err) => console.error("[catalog-i18n] projection:", (err as Error).message));
        }
        translated += r.translated;
        if (r.translated || r.rejected.length) {
          const { error } = await sb.from("admin_audit").insert({
            actor: "system",
            action: "translations.catalog_auto",
            subject: kind,
            summary: `${r.translated} ${kind} field(s) auto-translated into ${locale} on save (${r.fromMemory} from memory, ${r.fromAi} by AI, ${r.rejected.length} rejected)`,
            meta: { kind, locale, translated: r.translated, rejected: r.rejected.length, aiCalls: r.aiCalls, items: r.touched.length },
          });
          if (error) console.error("[catalog-i18n] audit row not written:", error.message);
        }
      }
    }
    return { ran: true, translated };
  } catch (e) {
    if (!(e instanceof MigrationMissing)) console.error("[catalog-i18n] sweep:", (e as Error).message);
    return { ran: false, reason: "error" };
  } finally {
    sweeping = false;
  }
}

// ---- the storefront's blog -------------------------------------------------------------

/** A post's stored translations in one language (outdated ones too), field → value. {} on any problem. */
export async function postTranslations(postIds: string[], locale: string): Promise<Map<string, Record<string, string>>> {
  const out = new Map<string, Record<string, string>>();
  if (!postIds.length) return out;
  try {
    const trs = await typeTranslations(BLOG_POST, locale);
    for (const id of postIds) {
      const m = trs.get(id);
      if (!m) continue;
      const o: Record<string, string> = {};
      for (const [f, t] of m) if (t.value) o[f] = t.value;
      out.set(id, o);
    }
  } catch {
    // No 0096, or a hiccup: the posts show in their own language.
  }
  return out;
}
