import "server-only";
import { getServerSupabase } from "@/lib/supabase/server";
import { invalidateCatalog } from "@/lib/storefront-data";
import { productRowWriteIsSafe } from "@/lib/translation-backfill";
import { readSweepRow, writeSweepRow } from "@/lib/translation-sweep-server";
import { MigrationMissing, isMissingTable, readStoreLanguages, supabaseRepo, themeAi } from "@/lib/theme-i18n-server";
import { safeBlogHtml } from "@/lib/safe-html";
import { aiEnabled } from "@/lib/ai";
import { generateProductCopy } from "@/lib/ai-content";
import { isArabicText } from "@/lib/content-translations";
import { CONFIG_ROW as OLD_SWEEP_ROW } from "@/lib/translation-sweep";
import { forgetLocalizedHandles, isHandleFree } from "@/lib/localized-handles-server";
import type { HandleType } from "@/lib/localized-urls";
import { getSettingsSection } from "@/lib/settings-server";
import { EVENT_LABEL, ORDER_EVENTS, builtInTemplate, cleanTemplate, type OrderEvent } from "@/lib/order-notifications";
import {
  BLOG_POST,
  CATALOG_AUTO_ROW,
  COLLECTION,
  PRODUCT,
  RES_TYPE,
  autoTranslateEntries,
  blogFields,
  changedSince,
  carryOverAuto,
  cleanCatalogAuto,
  collectionFields,
  saveMachineTranslations,
  diffSources,
  fieldStates,
  importLegacy,
  needsImport,
  notificationFields,
  saveEntryTranslations,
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
        handle: str(r.handle),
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
    fields: collectionFields({ handle: str(r.handle), title: str(r.title), description: str(r.description), seo_title: str(r.seo_title), seo_description: str(r.seo_description) }),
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
    fields: blogFields({ handle: str(r.slug), title: str(r.title), excerpt: str(r.excerpt), body: str(r.body), seo_title: str(r.seo_title), seo_description: str(r.seo_description) }),
  }));
}

/** Where Settings → Notifications keeps the default language's templates (lib/order-notifications-server). */
const TEMPLATES_KEY = "notification_templates";

/**
 * The order notification templates as hub items: one per event, its original
 * the store's own default-language text (Settings → Notifications) or, when
 * none is saved, the built-in text in that language (English otherwise).
 */
async function loadNotifications(ids?: string[]): Promise<CatalogEntry[]> {
  const raw = (await getSettingsSection(TEMPLATES_KEY).catch(() => ({}))) as Record<string, unknown>;
  const def = await catalogSourceLanguage();
  return ORDER_EVENTS.filter((e) => !ids || ids.includes(e)).map((e) => {
    const t = cleanTemplate(raw[e]) ?? builtInTemplate(e, def) ?? builtInTemplate(e, "en");
    return { id: e, handle: e, label: EVENT_LABEL[e][def.startsWith("ar") ? "ar" : "en"], fields: notificationFields(t ?? {}) };
  });
}

/**
 * The built-in text of a language the store didn't write its own for goes in
 * as a reviewed translation, the first time the hub shows that language: only
 * where nothing is stored yet and the original is still the built-in default
 * (so a store's own wording is never "translated" with unrelated text, and
 * auto-translate leaves the written Arabic alone).
 */
async function seedBuiltInNotifications(entries: CatalogEntry[], locale: string, have: Map<string, Map<string, unknown>>): Promise<boolean> {
  const def = await catalogSourceLanguage();
  if (locale === def) return false;
  const repo = supabaseRepo();
  let wrote = false;
  for (const e of entries) {
    const mine = builtInTemplate(e.id as OrderEvent, locale);
    const orig = builtInTemplate(e.id as OrderEvent, def) ?? builtInTemplate(e.id as OrderEvent, "en");
    if (!mine || !orig) continue;
    const values: Record<string, string> = {};
    for (const f of ["subject", "message"] as const) if (!have.get(e.id)?.has(f) && e.fields[f] === orig[f]) values[f] = mine[f];
    if (!Object.keys(values).length) continue;
    const r = await saveEntryTranslations(repo, NOTIFICATION_RES, e, locale, values, "system:built-in", new Date(), (x) => x);
    if (r.saved.length) wrote = true;
  }
  return wrote;
}
const NOTIFICATION_RES = "notification";

export async function loadEntries(kind: CatalogKind, ids?: string[]): Promise<CatalogEntry[]> {
  if (kind === "notifications") return loadNotifications(ids);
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
  if (kind === "notifications") return (ORDER_EVENTS as readonly string[]).includes(id) ? ((await loadNotifications([id]))[0] ?? null) : null;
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
  if (kind === "products" || kind === "collections") await importLegacyFor(kind, entries);
  let trs = await typeTranslations(RES_TYPE[kind], locale);
  if (kind === "notifications" && (await seedBuiltInNotifications(entries, locale, trs).catch(() => false))) trs = await typeTranslations(RES_TYPE[kind], locale);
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
  await carryOverOldSweep().catch((e) => console.error("[catalog-i18n] carry-over:", (e as Error).message));
  return cleanCatalogAuto(await readSweepRow(CATALOG_AUTO_ROW).catch(() => null));
}

/**
 * Once: the old product sweep's "auto-translate" ON becomes the new setting ON
 * (carryOverAuto), with today's catalogue registered first so only what is
 * added or edited from now on counts as new. Never when the new setting was
 * ever saved (ON or OFF), never on a read error.
 */
async function carryOverOldSweep() {
  const now = await readSweepRow(CATALOG_AUTO_ROW);
  if (now !== null && now !== undefined) return;
  const next = carryOverAuto(now, await readSweepRow(OLD_SWEEP_ROW), new Date());
  if (!next) return;
  await baselineCatalog();
  await writeSweepRow(CATALOG_AUTO_ROW, { ...next, since: new Date().toISOString() });
  const { error } = await getServerSupabase().from("admin_audit").insert({
    actor: "system",
    action: "translations.catalog_auto_setting",
    summary: "Auto-translate new and edited products and collections: on (carried over from the old product auto-translate setting)",
    after_data: next,
  });
  if (error) console.error("[catalog-i18n] audit row not written:", error.message);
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
          handleFree: handleFreeFor(type, locale),
        });
        await spendCap(cap.day, cap.usedToday, r.aiStrings);
        if (r.handles) forgetLocalizedHandles();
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

// ---- AI-written descriptions ---------------------------------------------------------

const SYNC_COLS = "title,description,vendor,product_type,status,tags";
const same = (a: unknown, b: unknown) => (a == null || b == null ? a == null && b == null : JSON.stringify(a) === JSON.stringify(b));
const blank = (v: unknown) => !String(v ?? "").trim();

async function storeName(): Promise<string> {
  try {
    const { data } = await getServerSupabase().from("store_settings").select("data").eq("id", "default").maybeSingle();
    const all = (data?.data ?? {}) as Record<string, unknown>;
    const general = (all.general ?? {}) as Record<string, unknown>;
    return String(general.store_name ?? all.store_name ?? "");
  } catch {
    return "";
  }
}

export type DescribeResult = {
  id: string;
  name: string;
  status: "ok" | "skipped" | "failed";
  reason?: string;
  /** The AI was asked (counts against the daily cap). */
  aiCalled: boolean;
  /** The original's language (written to the product) and the translated fields saved. */
  source?: "ar" | "en";
  translated?: { locale: string; fields: string[] };
};

/**
 * The old "Write descriptions" tool (Products → Translations), unchanged in
 * what it writes: generateProductCopy in both languages, the same prompt and
 * rules ("describe only what is written"). Only for a product with no
 * description in its row or any variant, checked again just before writing.
 *  - the original's language (Arabic when its name is, else English) goes on
 *    the product: its description, and its SEO title / description where empty;
 *  - the other language goes through the hub as MACHINE translations of the
 *    fields that have none yet (title, description, SEO), then the column the
 *    storefront reads is projected.
 */
export async function writeProductDescription(id: string, who: string, repo: I18nRepo = supabaseRepo()): Promise<DescribeResult> {
  const sb = getServerSupabase();
  const load = async () => {
    const [{ data: p, error: pe }, { data: vs, error: ve }] = await Promise.all([
      sb.from("products").select(`id,handle,${SYNC_COLS},seo_title,seo_description`).eq("id", id).maybeSingle(),
      sb
        .from("inventory_items")
        .select("id,product_name,description,vendor,product_type,status,tags,category,price,compare_at_price,image_url,variant_title")
        .eq("product_id", id),
    ]);
    if (pe) throw new Error(pe.message);
    if (ve) throw new Error(ve.message);
    return { p: p as Row | null, vs: (vs ?? []) as Row[] };
  };
  const { p, vs } = await load();
  if (!p) return { id, name: "", status: "skipped", reason: "not_found", aiCalled: false };
  const title = str(p.title).trim();
  const base = { id, name: title || str(p.handle) };
  const described = (row: Row | null, rows: Row[]) => !blank(row?.description) || rows.some((v) => !blank(v.description));
  if (described(p, vs)) return { ...base, status: "skipped", reason: "has_description", aiCalled: false };
  // Setting the description copies the product row onto its variants (0073):
  // only where they already agree on everything else.
  const agree = vs.every(
    (v) => same(p.title, v.product_name) && same(p.vendor, v.vendor) && same(p.product_type, v.product_type) && same(p.status, v.status) && same(p.tags, v.tags),
  );
  if (!agree) return { ...base, status: "skipped", reason: "variants_differ", aiCalled: false };
  if (!(await aiEnabled())) return { ...base, status: "failed", reason: "ai_off", aiCalled: false };

  const orig: "ar" | "en" = isArabicText(title) ? "ar" : "en";
  const other: "ar" | "en" = orig === "ar" ? "en" : "ar";
  const first = vs[0] ?? {};
  const prices = vs.map((v) => Number(v.price)).filter((n) => Number.isFinite(n) && n > 0);
  const compare = vs.map((v) => Number(v.compare_at_price)).filter((n) => Number.isFinite(n) && n > 0);
  const variantNames = [...new Set(vs.map((v) => str(v.variant_title).trim()).filter((t) => t && t !== "Default Title"))];
  const images = [...new Set(vs.map((v) => str(v.image_url)).filter((u) => /^https:\/\//.test(u)))].slice(0, 2);
  const copy = await generateProductCopy({
    name: title,
    vendor: (p.vendor as string | null) ?? null,
    productType: (p.product_type as string | null) ?? null,
    category: (first.category as string | null) ?? null,
    tags: Array.isArray(p.tags) ? (p.tags as unknown[]).map(String) : [],
    price: prices.length ? Math.min(...prices) : null,
    compareAt: compare.length ? Math.max(...compare) : null,
    options: variantNames.length ? [`Variants: ${variantNames.slice(0, 20).join(", ")}`] : [],
    images,
    lang: "both",
    storeName: await storeName(),
    timeoutMs: 45_000,
    imageFallback: false,
  });
  if (!copy || !copy[orig].description) return { ...base, status: "failed", reason: "no_answer", aiCalled: true };

  // Again, just before writing: a description typed meanwhile wins.
  const now = await load();
  if (!now.p || described(now.p, now.vs)) return { ...base, status: "skipped", reason: "described_meanwhile", aiCalled: true };
  const { data: done, error } = await sb
    .from("products")
    .update({
      description: copy[orig].description,
      seo_title: blank(now.p.seo_title) ? copy[orig].seoTitle : now.p.seo_title,
      seo_description: blank(now.p.seo_description) ? copy[orig].seoDescription : now.p.seo_description,
    })
    .eq("id", id)
    .or("description.is.null,description.eq.")
    .select("id");
  if (error) return { ...base, status: "failed", reason: error.message, aiCalled: true };
  if (!done?.length) return { ...base, status: "skipped", reason: "described_meanwhile", aiCalled: true };
  invalidateCatalog();

  // The other language: machine translations in the hub, then the column.
  const entry = await loadEntry("products", id);
  let translated: DescribeResult["translated"];
  if (entry) {
    const mine = copy[other];
    const fields = await saveMachineTranslations(
      repo,
      PRODUCT,
      entry,
      other,
      { title: mine.title, description: mine.description, seo_title: mine.seoTitle, seo_description: mine.seoDescription },
      who,
      new Date(),
    );
    translated = { locale: other, fields };
    await projectEntry("products", entry, repo).catch((e) => console.error("[catalog-i18n] projection:", (e as Error).message));
  }
  return { ...base, status: "ok", aiCalled: true, source: orig, translated };
}

// ---- translated URL handles -------------------------------------------------------------

/** The uniqueness check auto-translate and the editor use for a translated handle. */
export function handleFreeFor(type: string, locale: string) {
  return (entry: Pick<CatalogEntry, "handle" | "fields">, handle: string) =>
    isHandleFree(type as HandleType, locale, entry.fields.handle ?? entry.handle, handle);
}
