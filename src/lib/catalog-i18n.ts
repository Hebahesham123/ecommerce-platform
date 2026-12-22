/**
 * Translate & Adapt for the catalogue: products, collections and blog posts,
 * one field per translation_sources row (0096) with its own source hash, so a
 * changed title turns only the title's translation "outdated".
 *
 *   resource_type  "product" | "collection" | "blog_post"
 *   resource_id    the row's id
 *   field          title, description, body, excerpt, seo_title,
 *                  seo_description, option<n>.name, option_value.<hash>
 *
 * Same rules as the theme's text (lib/theme-i18n.ts), with the same helpers:
 * auto-translate fills only missing fields and outdated ones still exactly as
 * the AI wrote them (aiMaySend); a reviewed or hand-edited translation is never
 * overwritten. The memory, the glossary and the daily cap are the theme's.
 *
 * The storefront keeps reading products.translations / collections.translations
 * (0088): after every write the item's translations are projected there for the
 * storefront's languages (ar, en), so the shop needs no second read. The
 * projection only overwrites what 0096 holds; anything else already in the
 * column (an SEO line written for an empty source) stays as it was.
 *
 * Pure: the database sits behind I18nRepo and the AI behind AiCall, so
 * scripts/check-translate-hub.mjs runs it in memory.
 */
import {
  LOCALES,
  cleanCollectionTranslations,
  cleanProductTranslations,
  isArabicText,
  sourceHash as legacySourceHash,
  textHash as legacyTextHash,
  type CollectionTranslations,
  type Locale,
  type ProductTranslations,
} from "@/lib/content-translations";
import { descriptionHtml } from "@/lib/description-html";
import { HANDLE_MAX, handleProblem, slugifyHandle } from "@/lib/localized-urls";
import { BRAND_RULE, NO_ADDED_CLAIMS_RULE, uiRulesFor } from "@/lib/ai-copy-rules";
import {
  aiMayRewrite,
  aiMaySend,
  baseLanguage,
  checkTranslation,
  keepEdges,
  languageName,
  registerThemeKeys,
  sourceHashOf,
  translateDocuments,
  translateTexts,
  type AiCall,
  type GlossaryRow,
  type I18nRepo,
  type Res,
  type SourceRow,
  type StringStatus,
  type TranslationRow,
} from "@/lib/theme-i18n";

// =============================================================================
// Kinds and fields
// =============================================================================

export const PRODUCT = "product";
export const COLLECTION = "collection";
export const BLOG_POST = "blog_post";
/** Order notification templates (Settings → Notifications): one item per event, fields subject + message. */
export const NOTIFICATION = "notification";

export type CatalogKind = "products" | "collections" | "blog" | "notifications";
export const CATALOG_KINDS: readonly CatalogKind[] = ["products", "collections", "blog", "notifications"];
export const RES_TYPE: Record<CatalogKind, string> = { products: PRODUCT, collections: COLLECTION, blog: BLOG_POST, notifications: NOTIFICATION };
export const isCatalogKind = (k: unknown): k is CatalogKind => CATALOG_KINDS.includes(k as CatalogKind);

/** One product, collection or post, as the hub sees it: its translatable text. */
export type CatalogEntry = {
  id: string;
  handle: string;
  /** The name shown in the list (the original title). */
  label: string;
  /** field → original text; empty fields are left out. */
  fields: Record<string, string>;
  /** products.translations / collections.translations as stored (0088). */
  legacy?: unknown;
};

/** Long text, edited in the rich-text editor and translated paragraph by paragraph. */
export const RICH_FIELDS: ReadonlySet<string> = new Set(["description", "body"]);
export const isRich = (field: string): boolean => RICH_FIELDS.has(field);

/** The longest a stored translation may be, per field. */
export function fieldLimit(field: string): number {
  if (isRich(field)) return 20000;
  if (field === "seo_title") return 120;
  if (field === "seo_description" || field === "excerpt") return 1000;
  if (field === HANDLE_FIELD) return HANDLE_MAX;
  if (field === "message") return 5000;
  return 255;
}

/**
 * The item's URL handle in a language (localized URLs: /shop/ar/products/<handle>).
 * Optional: not counted in the progress (an item is translated without one),
 * never sent to the AI, and auto-translate only suggests one from the
 * translated title when there is none (it never changes a live address).
 */
export const HANDLE_FIELD = "handle";
/** Fields that don't count towards an item being translated. */
export const OPTIONAL_FIELDS: ReadonlySet<string> = new Set([HANDLE_FIELD]);

const OPTION_NAME = /^option(\d+)\.name$/;
const OPTION_VALUE = /^option_value\.[0-9a-f]{8}$/;
export const optionValueField = (value: string): string => `option_value.${sourceHashOf(value)}`;

const ORDER = ["title", "description", "body", "excerpt", "seo_title", "seo_description", HANDLE_FIELD];
function fieldRank(f: string): number {
  const i = ORDER.indexOf(f);
  if (i >= 0) return i;
  const m = OPTION_NAME.exec(f);
  if (m) return 100 + Number(m[1]);
  return OPTION_VALUE.test(f) ? 1000 : 2000;
}
export const sortFields = (a: string, b: string): number => fieldRank(a) - fieldRank(b) || a.localeCompare(b);

/** A field's label in the editor. */
export function fieldLabel(field: string, ar: boolean): string {
  const fixed: Record<string, [string, string]> = {
    title: ["Title", "العنوان"],
    description: ["Description", "الوصف"],
    body: ["Content", "المحتوى"],
    excerpt: ["Excerpt", "المقتطف"],
    seo_title: ["SEO title", "عنوان محركات البحث"],
    seo_description: ["SEO description", "وصف محركات البحث"],
    handle: ["URL handle", "معرّف الرابط"],
    subject: ["Subject", "الموضوع"],
    message: ["Message", "نص الرسالة"],
  };
  if (fixed[field]) return fixed[field][ar ? 1 : 0];
  const m = OPTION_NAME.exec(field);
  if (m) return ar ? `اسم الخيار ${m[1]}` : `Option ${m[1]} name`;
  if (OPTION_VALUE.test(field)) return ar ? "قيمة خيار" : "Option value";
  return field;
}

const put = (out: Record<string, string>, k: string, v: unknown) => {
  const s = typeof v === "string" ? v.trim() : "";
  if (s) out[k] = s;
};

/** The variant title a product with no options carries. */
const DEFAULT_VARIANT = /^default title$/i;

export function productFields(p: {
  /** The original URL handle (the "handle" field's source). */
  handle?: string | null;
  title?: string | null;
  description?: string | null;
  seo_title?: string | null;
  seo_description?: string | null;
  /** product_options rows. */
  options?: { position: number; name: string }[];
  /** The variants' titles (the storefront's option values). */
  values?: (string | null)[];
}): Record<string, string> {
  const out: Record<string, string> = {};
  put(out, "title", p.title);
  put(out, "description", p.description);
  put(out, "seo_title", p.seo_title);
  put(out, "seo_description", p.seo_description);
  put(out, HANDLE_FIELD, p.handle);
  for (const o of p.options ?? []) if (o.name && !/^title$/i.test(o.name.trim())) put(out, `option${Math.max(1, Math.floor(o.position) || 1)}.name`, o.name);
  for (const v of p.values ?? []) {
    const s = String(v ?? "").trim();
    if (s && !DEFAULT_VARIANT.test(s)) out[optionValueField(s)] = s;
  }
  return out;
}

export function collectionFields(c: { handle?: string | null; title?: string | null; description?: string | null; seo_title?: string | null; seo_description?: string | null }) {
  const out: Record<string, string> = {};
  put(out, "title", c.title);
  put(out, "description", c.description);
  put(out, "seo_title", c.seo_title);
  put(out, "seo_description", c.seo_description);
  put(out, HANDLE_FIELD, c.handle);
  return out;
}

export function blogFields(b: { handle?: string | null; title?: string | null; excerpt?: string | null; body?: string | null; seo_title?: string | null; seo_description?: string | null }) {
  const out: Record<string, string> = {};
  put(out, "title", b.title);
  put(out, "excerpt", b.excerpt);
  put(out, "body", b.body);
  put(out, "seo_title", b.seo_title);
  put(out, "seo_description", b.seo_description);
  put(out, HANDLE_FIELD, b.handle);
  return out;
}

/** A notification template: its subject and message ({{ placeholders }} kept as written). */
export function notificationFields(t: { subject?: string | null; message?: string | null }) {
  const out: Record<string, string> = {};
  put(out, "subject", t.subject);
  put(out, "message", t.message);
  return out;
}

// =============================================================================
// Status
// =============================================================================

/** "native": no translation, and the original is already in this language
 *  (an Arabic product in an English store, viewed in Arabic). Counts as done
 *  and is never sent to the AI. */
export type FieldStatus = StringStatus | "native";

export type FieldState = {
  field: string;
  source: string;
  value: string | null;
  status: FieldStatus;
  edited: boolean;
  reviewed: boolean;
  rich: boolean;
};

/** Whether `text` is already written in `locale`. Only Arabic can be told from its letters. */
export const alreadyIn = (locale: string, text: string): boolean => baseLanguage(locale) === "ar" && isArabicText(text);

/** One field's state from the LIVE original text and its stored translation. */
export function fieldState(field: string, source: string, tr: Pick<TranslationRow, "value" | "source_hash" | "ai_hash" | "status"> | undefined, locale: string): FieldState {
  const rich = isRich(field);
  if (!tr) return { field, source, value: null, status: alreadyIn(locale, source) ? "native" : "missing", edited: false, reviewed: false, rich };
  return {
    field,
    source,
    value: tr.value,
    status: tr.source_hash !== sourceHashOf(source) ? "outdated" : tr.status,
    // As themeStrings: no AI hash (typed by hand) or a value the AI didn't write.
    edited: !tr.ai_hash || tr.ai_hash !== sourceHashOf(tr.value),
    reviewed: tr.status === "reviewed",
    rich,
  };
}

export function fieldStates(fields: Record<string, string>, trByField: Map<string, TranslationRow>, locale: string): FieldState[] {
  return Object.keys(fields)
    .sort(sortFields)
    .map((f) => fieldState(f, fields[f], trByField.get(f), locale));
}

export type ItemStatus = "translated" | "untranslated" | "outdated";

export type ItemSummary = {
  id: string;
  handle: string;
  label: string;
  fields: number;
  translated: number;
  missing: number;
  outdated: number;
  /** Fields auto-translate would send (aiMaySend, not native). */
  sendable: number;
  status: ItemStatus;
};

const done = (s: FieldStatus) => s === "machine" || s === "reviewed" || s === "native";

/** May auto-translate send this field? Missing, or outdated and still as the AI wrote it. */
export const mayAutoTranslate = (s: FieldState): boolean =>
  s.field !== HANDLE_FIELD && s.status !== "native" && aiMaySend(s as FieldState & { status: StringStatus });

export function summarize(entry: Pick<CatalogEntry, "id" | "handle" | "label">, states: FieldState[]): ItemSummary {
  let translated = 0;
  let missing = 0;
  let outdated = 0;
  let sendable = 0;
  for (const s of states) {
    if (OPTIONAL_FIELDS.has(s.field)) continue;
    if (done(s.status)) translated++;
    else if (s.status === "missing") missing++;
    else outdated++;
    if (mayAutoTranslate(s)) sendable++;
  }
  return {
    id: entry.id,
    handle: entry.handle,
    label: entry.label,
    fields: states.filter((s) => !OPTIONAL_FIELDS.has(s.field)).length,
    translated,
    missing,
    outdated,
    sendable,
    status: missing ? "untranslated" : outdated ? "outdated" : "translated",
  };
}

/** A resource type's progress: items fully translated / all items, as on Shopify. */
export function kindProgress(items: ItemSummary[]) {
  const c = { total: items.length, translated: 0, untranslated: 0, outdated: 0, fields: 0, fieldsTranslated: 0, sendable: 0 };
  for (const i of items) {
    if (i.status === "translated") c.translated++;
    if (i.missing) c.untranslated++;
    if (i.outdated) c.outdated++;
    c.fields += i.fields;
    c.fieldsTranslated += i.translated;
    c.sendable += i.sendable;
  }
  return c;
}

export type ItemFilter = "all" | "untranslated" | "outdated";

export function filterItems(items: ItemSummary[], filter: ItemFilter, search: string): ItemSummary[] {
  const q = search.trim().toLowerCase();
  return items.filter(
    (i) =>
      (filter === "all" || (filter === "untranslated" ? i.missing > 0 : i.outdated > 0)) &&
      (!q || i.label.toLowerCase().includes(q) || i.handle.toLowerCase().includes(q)),
  );
}

// =============================================================================
// One item against the repository
// =============================================================================

const resFor = (type: string, id: string): Res => ({ type, id });

/** Register the item's live fields (new ones added, changed ones re-hashed, gone ones marked removed). */
export async function syncEntry(repo: I18nRepo, type: string, entry: CatalogEntry, now: Date) {
  return registerThemeKeys(repo, resFor(type, entry.id), entry.fields, now);
}

/** The item's sources (live) and translations in one language, keyed by field. */
export async function entryRows(repo: I18nRepo, type: string, id: string, locale: string) {
  const [sources, trs] = await Promise.all([repo.listSources(type, id), repo.listTranslations(type, id, locale)]);
  const live = sources.filter((s) => !s.removed_at);
  const byId = new Map(trs.map((t) => [t.source_id, t]));
  const sourceByField = new Map(live.map((s) => [s.field, s]));
  const trByField = new Map<string, TranslationRow>();
  for (const s of live) {
    const t = byId.get(s.id);
    if (t) trByField.set(s.field, t);
  }
  return { sourceByField, trByField };
}

export async function entryStates(repo: I18nRepo, type: string, entry: CatalogEntry, locale: string): Promise<FieldState[]> {
  const { trByField } = await entryRows(repo, type, entry.id, locale);
  return fieldStates(entry.fields, trByField, locale);
}

export type SaveResult = {
  saved: string[];
  cleared: string[];
  rejected: { field: string; reason: string }[];
  /** The translated handle this save replaced or cleared: its old address now 301s. */
  movedHandle?: string;
};

/** Is this translated handle free for the item (not another item's, in this language)? */
export type HandleFree = (handle: string) => Promise<boolean>;

/**
 * A person's translations of one item (only the fields sent). Short fields are
 * checked like the theme's text and go into the memory; rich fields are
 * sanitized (`clean`, sanitize-html) and only limited in length. Saved as
 * reviewed: auto-translate never touches them again.
 */
export async function saveEntryTranslations(
  repo: I18nRepo,
  type: string,
  entry: CatalogEntry,
  locale: string,
  values: Record<string, string>,
  who: string,
  now: Date,
  clean: (html: string) => string,
  opts: { handleFree?: HandleFree } = {},
): Promise<SaveResult> {
  await syncEntry(repo, type, entry, now);
  const { sourceByField, trByField } = await entryRows(repo, type, entry.id, locale);
  const rows: TranslationRow[] = [];
  const memory: { locale: string; source_hash: string; source_text: string; value: string; origin: "human" }[] = [];
  const out: SaveResult = { saved: [], cleared: [], rejected: [] };
  const clear: string[] = [];
  for (const [field, raw] of Object.entries(values)) {
    const s = sourceByField.get(field);
    if (!s) {
      out.rejected.push({ field, reason: "not_found" });
      continue;
    }
    if (field === HANDLE_FIELD) {
      // A URL: checked as one (handleProblem, unique in its language), never
      // put in the translation memory, and the address it replaces 301s.
      const prev = trByField.get(field);
      const h = String(raw ?? "").trim();
      if (!h) {
        if (prev && repo.deleteTranslations) {
          clear.push(s.id);
          out.cleared.push(field);
          out.movedHandle = prev.value;
        }
        continue;
      }
      const problem = handleProblem(h);
      if (problem) {
        out.rejected.push({ field, reason: `handle_${problem}` });
        continue;
      }
      if (opts.handleFree && !(await opts.handleFree(h))) {
        out.rejected.push({ field, reason: "handle_taken" });
        continue;
      }
      if (prev && prev.value === h && prev.status === "reviewed" && prev.source_hash === s.source_hash) continue;
      rows.push({ source_id: s.id, locale, value: h, source_hash: s.source_hash, ai_hash: prev?.ai_hash ?? null, status: "reviewed", updated_by: who });
      if (prev && prev.value !== h) out.movedHandle = prev.value;
      out.saved.push(field);
      continue;
    }
    const rich = isRich(field);
    const v = rich ? clean(String(raw ?? "")).trim() : keepEdges(s.source_text, String(raw ?? ""));
    if (!v.trim()) {
      // An empty field clears its translation (the original shows again).
      if (trByField.has(field) && repo.deleteTranslations) {
        clear.push(s.id);
        out.cleared.push(field);
      } else if (trByField.has(field)) out.rejected.push({ field, reason: "empty" });
      continue;
    }
    if (v.length > fieldLimit(field)) {
      out.rejected.push({ field, reason: "length" });
      continue;
    }
    if (!rich) {
      const c = checkTranslation(s.source_text, v);
      if (!c.ok) {
        out.rejected.push({ field, reason: c.reason });
        continue;
      }
    }
    const prev = trByField.get(field);
    if (prev && prev.value === v && prev.status === "reviewed" && prev.source_hash === s.source_hash) continue;
    rows.push({ source_id: s.id, locale, value: v, source_hash: s.source_hash, ai_hash: prev?.ai_hash ?? null, status: "reviewed", updated_by: who });
    if (!rich) memory.push({ locale, source_hash: s.source_hash, source_text: s.source_text, value: v, origin: "human" });
    out.saved.push(field);
  }
  if (rows.length) await repo.saveTranslations(rows);
  if (clear.length) await repo.deleteTranslations!(clear, locale);
  if (memory.length) await repo.memoryPut(memory);
  return out;
}

/** Machine → reviewed for these fields of one item (current machine translations only). */
export async function approveEntryFields(repo: I18nRepo, type: string, entry: CatalogEntry, locale: string, fields: string[], who: string) {
  const { trByField } = await entryRows(repo, type, entry.id, locale);
  const want = new Set(fields);
  const rows = fieldStates(entry.fields, trByField, locale)
    .filter((s) => want.has(s.field) && s.status === "machine")
    .map((s) => ({ ...trByField.get(s.field)!, status: "reviewed" as const, updated_by: who }));
  if (rows.length) await repo.saveTranslations(rows);
  return rows.length;
}

// =============================================================================
// Auto-translate
// =============================================================================

/** The AI's rules for catalogue text (titles, SEO lines, option names and values). */
export function catalogRules(locale: string, from: string, glossary: GlossaryRow[], documents = false): string {
  const lang = languageName(locale).name;
  const src = languageName(from || "en").name;
  const rules = [
    documents
      ? `You translate product, collection and article descriptions of an online store from ${src} into ${lang}. Each string is one paragraph, heading or list of a description.`
      : `You translate the catalogue of an online store from ${src} into ${lang}: product and collection titles, option names and values (sizes, colours), search-result titles and descriptions.`,
    `Translate faithfully: keep every fact, size, number and amount; add nothing, leave nothing out.`,
    `Keep every HTML tag and its attributes exactly as written; translate only the text between tags.`,
    documents
      ? `Keep the length close to the original.`
      : `Keep titles and option values short, close to the length of the original. A search title stays under 60 characters, a search description under 160.`,
    ...(baseLanguage(locale) === "ar" ? uiRulesFor(locale) : []),
    NO_ADDED_CLAIMS_RULE,
    BRAND_RULE.replace(/In Arabic text/, `In ${lang} text`),
  ];
  if (glossary.length)
    rules.push(`Use these translations for the store's own terms, exactly: ` + glossary.map((g) => `"${g.term}" = "${g.translation}"`).join("; ") + `.`);
  rules.push(`Answer with a JSON array of strings only: one translation per input string, in the same order, the same count.`);
  return rules.map((r) => `- ${r}`).join("\n");
}

/** A rich field's original as HTML (plain-text descriptions get their paragraphs and lists). */
export const richSource = (text: string): string => descriptionHtml(text);

export type AutoResult = {
  translated: number;
  fromMemory: number;
  fromAi: number;
  aiCalls: number;
  /** Strings sent to the AI (memory hits are free): what the daily cap counts. */
  aiStrings: number;
  rejected: { id: string; field: string; reason: string; value?: string }[];
  /** Outdated, but reviewed or hand-edited: left for a person. */
  kept: { id: string; field: string }[];
  skippedCap: number;
  /** Items that got at least one new translation (to project). */
  touched: string[];
  /** URL handles suggested from the translated title (fields that had none). */
  handles: number;
};

/**
 * Auto-translate items: every field mayAutoTranslate allows (or only `only`'s
 * fields per item), at most `capLeft` fields in all. Reviewed and hand-edited
 * translations are never overwritten; a rejected AI answer writes nothing.
 */
export async function autoTranslateEntries(
  repo: I18nRepo,
  ai: AiCall | null,
  type: string,
  entries: CatalogEntry[],
  locale: string,
  opts: {
    from: string;
    capLeft: number;
    who: string;
    now: Date;
    only?: Record<string, string[]>;
    /** Uniqueness of a suggested handle for an item (localized-handles-server); without it, none is suggested. */
    handleFree?: (entry: CatalogEntry, handle: string) => Promise<boolean>;
  },
): Promise<AutoResult> {
  type Job = { id: string; field: string; source: SourceRow; text: string; rich: boolean };
  const jobs: Job[] = [];
  // Items whose handle has no translation yet: one may be suggested from the title.
  const wantHandle: { entry: CatalogEntry; source: SourceRow; title: string | null }[] = [];
  const kept: AutoResult["kept"] = [];
  let budget = Math.max(0, opts.capLeft);
  let skippedCap = 0;
  for (const e of entries) {
    await syncEntry(repo, type, e, opts.now);
    const { sourceByField, trByField } = await entryRows(repo, type, e.id, locale);
    const only = opts.only?.[e.id] ? new Set(opts.only[e.id]) : null;
    const hs = sourceByField.get(HANDLE_FIELD);
    if (opts.handleFree && hs && e.fields[HANDLE_FIELD] && !trByField.has(HANDLE_FIELD) && (!only || only.has(HANDLE_FIELD)))
      wantHandle.push({ entry: e, source: hs, title: trByField.get("title")?.value ?? null });
    for (const st of fieldStates(e.fields, trByField, locale)) {
      if (only && !only.has(st.field)) continue;
      if (st.status === "outdated" && !aiMayRewrite(st)) {
        kept.push({ id: e.id, field: st.field });
        continue;
      }
      if (!mayAutoTranslate(st)) continue;
      const source = sourceByField.get(st.field);
      if (!source) continue;
      if (budget <= 0) {
        skippedCap++;
        continue;
      }
      budget--;
      jobs.push({ id: e.id, field: st.field, source, text: st.rich ? richSource(st.source) : st.source, rich: st.rich });
    }
  }
  const glossary = await repo.glossary(locale);
  const deps = { ai, memoryGet: repo.memoryGet.bind(repo), memoryPut: repo.memoryPut.bind(repo), glossary };
  const short = jobs.filter((j) => !j.rich).map((j) => j.text);
  const docs = jobs.filter((j) => j.rich).map((j) => j.text);
  const r1 = short.length
    ? await translateTexts(short, locale, { ...deps, rules: catalogRules(locale, opts.from, glossary) })
    : { done: [], rejected: [], aiCalls: 0 };
  const r2 = docs.length
    ? await translateDocuments(docs, locale, opts.from, { ...deps, rules: catalogRules(locale, opts.from, glossary, true) })
    : { done: [], rejected: [], aiCalls: 0 };
  const okShort = new Map(r1.done.map((d) => [d.text, d]));
  const okDoc = new Map(r2.done.map((d) => [d.text, d]));
  const badShort = new Map(r1.rejected.map((x) => [x.text, x]));
  const badDoc = new Map(r2.rejected.map((x) => [x.text, x]));
  const rows: TranslationRow[] = [];
  const rejected: AutoResult["rejected"] = [];
  const touched = new Set<string>();
  let fromMemory = 0;
  let fromAi = 0;
  for (const j of jobs) {
    const d = (j.rich ? okDoc : okShort).get(j.text);
    if (!d || d.value.length > fieldLimit(j.field)) {
      const why = (j.rich ? badDoc : badShort).get(j.text);
      rejected.push({ id: j.id, field: j.field, reason: d ? "length" : (why?.reason ?? "no_answer"), value: why?.value });
      continue;
    }
    rows.push({ source_id: j.source.id, locale, value: d.value, source_hash: j.source.source_hash, ai_hash: sourceHashOf(d.value), status: "machine", updated_by: opts.who });
    touched.add(j.id);
    if (d.from === "memory") fromMemory++;
    else fromAi++;
  }
  // Handles: from the translated title (this run's, else the stored one), only
  // where there is none, only when valid and free. Never from the AI directly.
  let handles = 0;
  const suggested = new Set<string>();
  for (const w of wantHandle) {
    const job = jobs.find((j) => j.id === w.entry.id && j.field === "title");
    const fresh = job ? rows.find((r) => r.source_id === job.source.id)?.value : undefined;
    const slug = slugifyHandle(fresh ?? w.title ?? "");
    if (!slug || slug === w.entry.fields[HANDLE_FIELD] || handleProblem(slug) || suggested.has(slug)) continue;
    if (!(await opts.handleFree!(w.entry, slug))) continue;
    rows.push({ source_id: w.source.id, locale, value: slug, source_hash: w.source.source_hash, ai_hash: sourceHashOf(slug), status: "machine", updated_by: opts.who });
    touched.add(w.entry.id);
    suggested.add(slug);
    handles++;
  }
  if (rows.length) await repo.saveTranslations(rows);
  // Memory hits are free; everything else that was sent counts, answered or not.
  const memoryJobs = jobs.filter((j) => (j.rich ? okDoc : okShort).get(j.text)?.from === "memory").length;
  return {
    translated: rows.length - handles,
    fromMemory,
    fromAi,
    aiCalls: r1.aiCalls + r2.aiCalls,
    aiStrings: ai ? jobs.length - memoryJobs : 0,
    rejected,
    kept,
    skippedCap,
    touched: [...touched],
    handles,
  };
}

// =============================================================================
// The 0088 column: import from it once, project into it after every write
// =============================================================================

const LEGACY_KEYS: Record<string, readonly string[]> = {
  [PRODUCT]: ["title", "description", "seo_title", "seo_description"],
  [COLLECTION]: ["title", "description"],
};

/** The prefix of a source hash that can never match a live one: a legacy
 *  translation made from text that has changed since (shown as outdated). */
export const STALE_PREFIX = "legacy-";

/**
 * Rows for the translations stored in products.translations /
 * collections.translations that 0096 doesn't hold yet. Never replaces a row
 * that exists. Per language:
 *  - made from the current original (its source_hash stamp matches, or it has
 *    none: the old model treated those as never out of date) → current,
 *    else → outdated;
 *  - still exactly as the AI wrote it (ai_hash stamp matches) → machine,
 *    with the field's own AI hash; else (typed or edited by hand) → reviewed,
 *    so auto-translate never replaces it.
 * A field whose original is empty has no source: it stays in the column.
 */
export function legacyRows(
  type: string,
  legacyRaw: unknown,
  fields: Record<string, string>,
  sourceByField: Map<string, SourceRow>,
  existing: (sourceId: string, locale: string) => boolean,
): TranslationRow[] {
  const keys = LEGACY_KEYS[type];
  if (!keys) return [];
  const legacy = (type === PRODUCT ? cleanProductTranslations(legacyRaw) : cleanCollectionTranslations(legacyRaw)) as Partial<
    Record<Locale, Record<string, string | undefined>>
  >;
  const stamp = legacySourceHash(fields.title ?? "", fields.description ?? "");
  const rows: TranslationRow[] = [];
  for (const l of LOCALES) {
    const t = legacy[l];
    if (!t) continue;
    const current = !t.source_hash || t.source_hash === stamp;
    const byAi = Boolean(t.ai_hash) && t.ai_hash === legacyTextHash(t);
    for (const k of keys) {
      const value = t[k];
      const s = sourceByField.get(k);
      if (!value || !s || existing(s.id, l)) continue;
      rows.push({
        source_id: s.id,
        locale: l,
        value,
        source_hash: current ? s.source_hash : `${STALE_PREFIX}${t.source_hash}`,
        ai_hash: byAi ? sourceHashOf(value) : null,
        status: byAi ? "machine" : "reviewed",
        updated_by: "import:0088",
      });
    }
  }
  return rows;
}

/** Import one item's 0088 translations into 0096 (idempotent). Returns the rows written. */
export async function importLegacy(repo: I18nRepo, type: string, entry: CatalogEntry, now: Date): Promise<number> {
  if (!LEGACY_KEYS[type] || !entry.legacy) return 0;
  await syncEntry(repo, type, entry, now);
  const sources = (await repo.listSources(type, entry.id)).filter((s) => !s.removed_at);
  const sourceByField = new Map(sources.map((s) => [s.field, s]));
  const have = new Set<string>();
  for (const l of LOCALES) for (const t of await repo.listTranslations(type, entry.id, l)) have.add(`${t.source_id}|${l}`);
  const rows = legacyRows(type, entry.legacy, entry.fields, sourceByField, (id, l) => have.has(`${id}|${l}`));
  if (rows.length) await repo.saveTranslations(rows);
  return rows.length;
}

/** Whether an item's 0088 column holds a translation 0096 hasn't imported yet. */
export function needsImport(type: string, legacyRaw: unknown, fields: Record<string, string>, has: (field: string, locale: string) => boolean): boolean {
  const keys = LEGACY_KEYS[type];
  if (!keys || !legacyRaw) return false;
  const legacy = (type === PRODUCT ? cleanProductTranslations(legacyRaw) : cleanCollectionTranslations(legacyRaw)) as Partial<
    Record<Locale, Record<string, string | undefined>>
  >;
  return LOCALES.some((l) => keys.some((k) => legacy[l]?.[k] && fields[k] && !has(k, l)));
}

/**
 * The 0088 column after a write: the stored column with each field 0096 holds
 * for ar / en put in (outdated ones too: the old wording is better than none
 * until someone updates it, as on Shopify), and the option names and values as
 * one map original → translation. A language whose text changed loses its old
 * backfill stamps, which described the text before.
 */
export function projectLegacy(
  type: string,
  legacyRaw: unknown,
  fields: Record<string, string>,
  byLocale: Partial<Record<string, Record<string, string>>>,
  /** The column's translations were imported into 0096 first (importLegacy):
   *  a field with an original but no 0096 value was cleared on purpose. */
  imported = true,
): ProductTranslations | CollectionTranslations {
  const keys = LEGACY_KEYS[type] ?? [];
  const base = (type === PRODUCT ? cleanProductTranslations(legacyRaw) : cleanCollectionTranslations(legacyRaw)) as Record<
    string,
    Record<string, unknown>
  >;
  const out: Record<string, Record<string, unknown>> = {};
  for (const l of LOCALES) {
    const entry: Record<string, unknown> = { ...(base[l] ?? {}) };
    const vals = byLocale[l] ?? {};
    let changed = false;
    for (const k of keys) {
      const v = vals[k];
      if (v && entry[k] !== v) {
        entry[k] = v;
        changed = true;
      } else if (!v && fields[k] && entry[k] && imported) {
        // The field has an original and 0096 holds no translation of it
        // (imported before, then cleared by a person): not in the column either.
        delete entry[k];
        changed = true;
      }
    }
    if (type === PRODUCT) {
      const options: Record<string, string> = {};
      for (const [f, v] of Object.entries(vals)) if ((OPTION_NAME.test(f) || OPTION_VALUE.test(f)) && fields[f] && v) options[fields[f]] = v;
      if (Object.keys(options).length) entry.options = options;
      else delete entry.options;
    }
    if (changed) {
      delete entry.source_hash;
      delete entry.ai_hash;
    }
    if (Object.keys(entry).some((k) => k !== "source_hash" && k !== "ai_hash")) out[l] = entry;
  }
  return type === PRODUCT ? cleanProductTranslations(out) : cleanCollectionTranslations(out);
}

/** The values of one item per storefront language, for projectLegacy. */
export async function storefrontValues(repo: I18nRepo, type: string, id: string): Promise<Partial<Record<Locale, Record<string, string>>>> {
  const out: Partial<Record<Locale, Record<string, string>>> = {};
  for (const l of LOCALES) {
    const { trByField } = await entryRows(repo, type, id, l);
    const vals: Record<string, string> = {};
    for (const [f, t] of trByField) if (t.value) vals[f] = t.value;
    if (Object.keys(vals).length) out[l] = vals;
  }
  return out;
}

// =============================================================================
// Every item at once (the automatic translation's sweep)
// =============================================================================

export type StoredSource = SourceRow & { last_seen_at?: string | null };

/**
 * Bring a whole type's sources up to date in one pass (registerThemeKeys does
 * one item; this does them all from one read): new and changed fields are
 * upserted with last_seen_at = now, fields and items that are gone are marked
 * removed. Returns the writes and the ids of the items that changed.
 */
export function diffSources(type: string, entries: CatalogEntry[], existing: StoredSource[], now: Date) {
  const at = now.toISOString();
  const byItem = new Map<string, Map<string, StoredSource>>();
  for (const s of existing) {
    let m = byItem.get(s.resource_id);
    if (!m) byItem.set(s.resource_id, (m = new Map()));
    m.set(s.field, s);
  }
  const upserts: (Omit<SourceRow, "id"> & { last_seen_at: string })[] = [];
  const removed: string[] = [];
  const changed = new Set<string>();
  const live = new Set<string>();
  for (const e of entries) {
    live.add(e.id);
    const have = byItem.get(e.id) ?? new Map<string, StoredSource>();
    for (const [field, text] of Object.entries(e.fields)) {
      const hash = sourceHashOf(text);
      const old = have.get(field);
      if (old && old.source_hash === hash && !old.removed_at) continue;
      upserts.push({ resource_type: type, resource_id: e.id, field, source_text: text, source_hash: hash, removed_at: null, last_seen_at: at });
      changed.add(e.id);
    }
    for (const [field, s] of have) if (!s.removed_at && !(field in e.fields)) removed.push(s.id);
  }
  for (const [id, m] of byItem) if (!live.has(id)) for (const s of m.values()) if (!s.removed_at) removed.push(s.id);
  return { upserts, removed, changed: [...changed] };
}

/** Items changed since `since`: any live source written at or after it. */
export function changedSince(existing: StoredSource[], since: string): Set<string> {
  const t = Date.parse(since);
  const out = new Set<string>();
  if (!Number.isFinite(t)) return out;
  for (const s of existing) if (!s.removed_at && s.last_seen_at && Date.parse(s.last_seen_at) >= t) out.add(s.resource_id);
  return out;
}

/** The setting "auto-translate new and edited products and collections" (off by default). */
export const CATALOG_AUTO_ROW = "catalog_auto_translate";
export type CatalogAutoConfig = { enabled: boolean; since: string | null };
export function cleanCatalogAuto(raw: unknown): CatalogAutoConfig {
  const o = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const since = typeof o.since === "string" && Number.isFinite(Date.parse(o.since)) ? o.since : null;
  return { enabled: o.enabled === true && Boolean(since), since };
}

// =============================================================================
// AI-written descriptions (the old "Write descriptions" tool, in the hub)
// =============================================================================

/** What one written description costs against the daily cap: one text per language. */
export const DESCRIBE_COST = 2;
/** Products per bulk "write descriptions" run. */
export const DESCRIBE_BATCH = 10;

/** A product the tool may write for: no description of its own (the tool never replaces one). */
export const needsDescription = (e: Pick<CatalogEntry, "fields">): boolean => !e.fields.description;

/**
 * The AI's text in the other language, saved as MACHINE translations: shown as
 * translated, approvable, and protected by the reviewed / hand-edited rule like
 * any other machine translation. Only fields with no translation yet are
 * filled (as the old tool did: an existing translation is never replaced).
 */
export async function saveMachineTranslations(
  repo: I18nRepo,
  type: string,
  entry: CatalogEntry,
  locale: string,
  values: Record<string, string>,
  who: string,
  now: Date,
): Promise<string[]> {
  await syncEntry(repo, type, entry, now);
  const { sourceByField, trByField } = await entryRows(repo, type, entry.id, locale);
  const rows: TranslationRow[] = [];
  for (const [field, raw] of Object.entries(values)) {
    const v = String(raw ?? "").trim();
    const s = sourceByField.get(field);
    if (!v || !s || trByField.has(field) || v.length > fieldLimit(field)) continue;
    rows.push({ source_id: s.id, locale, value: v, source_hash: s.source_hash, ai_hash: sourceHashOf(v), status: "machine", updated_by: who });
  }
  if (rows.length) await repo.saveTranslations(rows);
  return rows.map((r) => [...sourceByField].find(([, s]) => s.id === r.source_id)![0]);
}

// =============================================================================
// The old product sweep's setting
// =============================================================================

/**
 * The old "auto-translate products" setting (store_settings key
 * "translation_sweep", lib/translation-sweep) carried over once: if the new
 * setting has never been saved and the old one is ON, the new one starts ON
 * from now (only products and collections added or edited from then on).
 * Anything else, null: nothing to carry, or the merchant already decided.
 */
export function carryOverAuto(newRaw: unknown, oldRaw: unknown, now: Date): (CatalogAutoConfig & { carried_from: string }) | null {
  if (newRaw !== null && newRaw !== undefined) return null;
  const old = (oldRaw && typeof oldRaw === "object" ? oldRaw : {}) as Record<string, unknown>;
  if (old.enabled !== true) return null;
  return { enabled: true, since: now.toISOString(), carried_from: "translation_sweep" };
}
