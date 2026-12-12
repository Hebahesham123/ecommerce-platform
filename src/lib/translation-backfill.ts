/**
 * Filling products.translations / collections.translations (0088) for what has
 * none yet - shared by scripts/translate-products.mjs and the dashboard's
 * Products → Translations page, so both decide the same way.
 *
 * - A product's own columns are its ORIGINAL text; its language is decided as
 *   the product editor decides it (originalLangOf), and the OTHER language is
 *   what gets filled.
 * - Nothing that already has a translation in that language is touched, and
 *   every write re-reads the row first, so text typed in the editor meanwhile
 *   wins.
 * - A product whose own text has template leftovers (sourceProblems) is
 *   reported and skipped unless includeFlagged, so a mistake is not copied
 *   into the other language.
 * - A translation made before SEO was written gets its empty SEO fields
 *   filled from it, without the AI.
 * - Every machine translation keeps the hash of the original it was made
 *   from (source_hash) and of the text the AI wrote (ai_hash). When the
 *   original changes it is "out of date" and can be made again - but only
 *   while nobody has edited it; an edited one is listed, never replaced.
 *
 * No server-only imports: the database client and the translate function are
 * passed in, so the script can compile and run this file on its own.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { LocalizedProductCopy, TranslateCopyInput } from "@/lib/ai-content";
import { fillSeo, sourceProblems } from "@/lib/ai-copy-rules";
import {
  cleanCollectionTranslations,
  cleanProductTranslations,
  originalLangOf,
  sourceHash,
  textHash,
  type CollectionText,
  type ProductText,
} from "@/lib/content-translations";

type Lang = "ar" | "en";
type Translate = (input: TranslateCopyInput) => Promise<LocalizedProductCopy | null>;

export type PlanOptions = { onlyLang?: Lang | null; handle?: string | null; includeFlagged?: boolean };

/** One item the plan lists: enough to show it and link to its editor. */
export type PlanItem = { id: string; handle: string; name: string; from: Lang; to: Lang; problems: string[] };

export type Plan = {
  checked: number;
  /** Already has text in the other language. */
  translated: number;
  /** No title and no description to translate from. */
  empty: number;
  /** Left out by onlyLang. */
  otherLang: number;
  /** Still to translate, in order; flagged ones only when includeFlagged. */
  todo: PlanItem[];
  /** Source problems, whether or not includeFlagged. */
  flagged: PlanItem[];
  /** Translated earlier, but seo_title or seo_description is empty. */
  seoMissing: PlanItem[];
  /** Products only: no description in the product row or any variant. */
  noDescription: PlanItem[];
  /** Machine translations whose original changed since, still as the AI wrote them: can be made again. */
  stale: PlanItem[];
  /** Out of date too, but edited by hand since: listed, never replaced. */
  staleEdited: PlanItem[];
};

/** Is this stored translation out of date, and was it edited since the AI wrote it? Untouched without a source_hash. */
export function staleness(t: (ProductText | CollectionText) | undefined, srcHash: string): "fresh" | "stale" | "stale_edited" {
  if (!t?.source_hash || t.source_hash === srcHash) return "fresh";
  return t.ai_hash && t.ai_hash === textHash(t) ? "stale" : "stale_edited";
}

/** A machine translation as it is saved: cleaned, with its two stamps. */
function stamped<T extends ProductText | CollectionText>(text: T, srcHash: string, clean: (raw: unknown) => Partial<Record<Lang, T>>): T {
  const t = clean({ ar: text }).ar ?? ({} as T);
  return { ...t, source_hash: srcHash, ai_hash: textHash(t) };
}

export type ItemResult = {
  id: string;
  handle: string;
  name: string;
  to: Lang;
  status: "ok" | "failed" | "skipped";
  /** Why it failed or was skipped. */
  reason?: string;
  /** The title it got, in `to`. */
  title?: string;
  /** What was saved, for the audit log. */
  written?: ProductText | CollectionText;
};

const str = (v: unknown) => (v == null ? "" : String(v));

/** Every row of a query, a thousand at a time. */
async function allRows<T>(build: () => { range: (a: number, b: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }> }): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await build().range(from, from + 999);
    if (error) throw new Error(error.message);
    out.push(...(data ?? []));
    if (!data || data.length < 1000) return out;
  }
}

// ---- writing to a products row without rewriting its variants ----------------
// Until 0089, ANY update of a products row - translations included - made the
// products_sync_columns trigger (0073) copy title, description, vendor, type,
// status and tags onto every variant. Where the product row was empty or older
// than its variants, saving a translation erased or rewound the description
// the shop shows. 0089 scopes the trigger to real changes of those columns and
// adds products_sync_is_scoped(); until it answers, a products row is written
// only when the copy would change nothing.

/** Refused when 0089 is missing and the write would rewrite this product's variants. */
export const VARIANTS_DIFFER = "variants_differ";

const scoped = new WeakMap<object, { yes: boolean; at: number }>();
/** Is 0089 applied? Per client: remembered once true, asked again at most once a minute while false. */
export async function syncIsScoped(sb: SupabaseClient): Promise<boolean> {
  const seen = scoped.get(sb);
  if (seen && (seen.yes || Date.now() - seen.at < 60_000)) return seen.yes;
  let yes = false;
  try {
    const { data, error } = await sb.rpc("products_sync_is_scoped");
    yes = !error && data === true;
  } catch {
    yes = false;
  }
  scoped.set(sb, { yes, at: Date.now() });
  return yes;
}

const SYNCED: [product: string, variant: string][] = [
  ["title", "product_name"],
  ["description", "description"],
  ["vendor", "vendor"],
  ["product_type", "product_type"],
  ["status", "status"],
  ["tags", "tags"],
];
/** Postgres `is distinct from` for these columns: null equals only null; tags compared as JSON. */
const same = (a: unknown, b: unknown) => (a == null || b == null ? a == null && b == null : JSON.stringify(a) === JSON.stringify(b));

/**
 * May this product's row be updated without touching its variants? True when
 * 0089 is applied, or when every variant already matches the product row on
 * the columns the old trigger copies.
 */
export async function productRowWriteIsSafe(sb: SupabaseClient, productId: string): Promise<boolean> {
  if (await syncIsScoped(sb)) return true;
  const [{ data: p, error: pe }, { data: vs, error: ve }] = await Promise.all([
    sb.from("products").select(SYNCED.map((c) => c[0]).join(",")).eq("id", productId).maybeSingle<Record<string, unknown>>(),
    sb.from("inventory_items").select(SYNCED.map((c) => c[1]).join(",")).eq("product_id", productId),
  ]);
  if (pe || ve || !p) return false;
  return ((vs ?? []) as unknown as Record<string, unknown>[]).every((v) => SYNCED.every(([pc, vc]) => same(p[pc], v[vc])));
}

/** Thrown when 0088 is not applied, so callers can say so plainly. */
export const MIGRATION_MISSING = "migration_missing";
const missingColumn = (e: unknown) => /translations/i.test(e instanceof Error ? e.message : String(e));

// ---- products ----------------------------------------------------------------
type ProductRow = {
  id: string;
  handle: string | null;
  title: string | null;
  description: string | null;
  seo_title: string | null;
  seo_description: string | null;
  translations: unknown;
};
type Source = { description: string; vendor: string | null };

/** The original description lives on the variants: the first one that has one. */
async function productSources(sb: SupabaseClient, ids: string[]): Promise<Map<string, Source>> {
  const out = new Map<string, Source>();
  for (let i = 0; i < ids.length; i += 200) {
    const { data, error } = await sb.from("inventory_items").select("product_id,description,vendor").in("product_id", ids.slice(i, i + 200));
    if (error) throw new Error(error.message);
    for (const r of (data ?? []) as { product_id: string; description: string | null; vendor: string | null }[]) {
      const d = str(r.description).trim();
      const had = out.get(r.product_id);
      if (!had) out.set(r.product_id, { description: d, vendor: r.vendor ?? null });
      else {
        if (!had.description && d) had.description = d;
        if (!had.vendor && r.vendor) had.vendor = r.vendor;
      }
    }
  }
  return out;
}

/** The variants' description, else the product row's own (products.description, 0073). */
function withRowDescription(s: Source | undefined, p: ProductRow): Source {
  const v = s ?? { description: "", vendor: null };
  return v.description ? v : { ...v, description: str(p.description).trim() };
}

const PRODUCT_COLS = "id,handle,title,description,seo_title,seo_description,translations";

function productProblems(p: ProductRow, s: Source): string[] {
  return sourceProblems([p.title, s.description, p.seo_title, p.seo_description].filter(Boolean).join("\n"));
}

/** What the backfill would do for products: counts and lists, no AI, no writes. */
export async function planProducts(sb: SupabaseClient, opts: PlanOptions = {}): Promise<Plan> {
  let products: ProductRow[];
  try {
    products = await allRows<ProductRow>(() => {
      let q = sb.from("products").select(PRODUCT_COLS).order("created_at");
      if (opts.handle) q = q.eq("handle", opts.handle);
      return q;
    });
  } catch (e) {
    if (missingColumn(e)) throw new Error(MIGRATION_MISSING);
    throw e;
  }
  const sources = await productSources(sb, products.map((p) => p.id));
  const plan: Plan = { checked: 0, translated: 0, empty: 0, otherLang: 0, todo: [], flagged: [], seoMissing: [], noDescription: [], stale: [], staleEdited: [] };
  for (const p of products) {
    plan.checked++;
    const s = withRowDescription(sources.get(p.id), p);
    const from = originalLangOf(p.title ?? "", s.description) as Lang;
    const to: Lang = from === "ar" ? "en" : "ar";
    const item: PlanItem = { id: p.id, handle: str(p.handle), name: str(p.title).trim() || str(p.handle), from, to, problems: [] };
    if (!s.description && !str(p.description).trim() && str(p.title).trim()) plan.noDescription.push(item);
    if (opts.onlyLang && to !== opts.onlyLang) {
      plan.otherLang++;
      continue;
    }
    const tr = cleanProductTranslations(p.translations)[to];
    if (tr?.title || tr?.description) {
      plan.translated++;
      if (!tr.seo_title || !tr.seo_description) plan.seoMissing.push(item);
      const st = staleness(tr, sourceHash(p.title, s.description));
      if (st === "stale") plan.stale.push(item);
      else if (st === "stale_edited") plan.staleEdited.push(item);
      continue;
    }
    if (!str(p.title).trim() && !s.description) {
      plan.empty++;
      continue;
    }
    item.problems = productProblems(p, s);
    if (item.problems.length) {
      plan.flagged.push(item);
      if (!opts.includeFlagged) continue;
    }
    plan.todo.push(item);
  }
  return plan;
}

/**
 * Translate one product and save it. Reads the product fresh, so it is safe to
 * call with an id from an older plan: an existing translation is never
 * overwritten, and a flagged product is skipped unless includeFlagged.
 */
export async function translateProduct(
  sb: SupabaseClient,
  id: string,
  translate: Translate,
  opts: { includeFlagged?: boolean; timeoutMs?: number } = {},
): Promise<ItemResult> {
  return productTranslation(sb, id, translate, opts, false);
}

/**
 * Make an out-of-date machine translation again: only when the original
 * changed since it was made AND the translation is still exactly as the AI
 * wrote it. One edited by hand is skipped ("edited_by_hand"), as is one that
 * changes while the AI works.
 */
export async function retranslateProduct(
  sb: SupabaseClient,
  id: string,
  translate: Translate,
  opts: { includeFlagged?: boolean; timeoutMs?: number } = {},
): Promise<ItemResult> {
  return productTranslation(sb, id, translate, opts, true);
}

async function productTranslation(
  sb: SupabaseClient,
  id: string,
  translate: Translate,
  opts: { includeFlagged?: boolean; timeoutMs?: number },
  redo: boolean,
): Promise<ItemResult> {
  const { data: p, error } = await sb.from("products").select(PRODUCT_COLS).eq("id", id).maybeSingle<ProductRow>();
  if (error) return { id, handle: "", name: "", to: "ar", status: "failed", reason: missingColumn(error.message) ? MIGRATION_MISSING : error.message };
  if (!p) return { id, handle: "", name: "", to: "ar", status: "skipped", reason: "not_found" };
  const s = withRowDescription((await productSources(sb, [id])).get(id), p);
  const from = originalLangOf(p.title ?? "", s.description) as Lang;
  const to: Lang = from === "ar" ? "en" : "ar";
  const base = { id, handle: str(p.handle), name: str(p.title).trim() || str(p.handle), to };
  const srcHash = sourceHash(p.title, s.description);
  const had = cleanProductTranslations(p.translations)[to];
  if (!redo && (had?.title || had?.description)) return { ...base, status: "skipped", reason: "already_translated" };
  if (redo) {
    const st = staleness(had, srcHash);
    if (st === "fresh") return { ...base, status: "skipped", reason: "up_to_date" };
    if (st === "stale_edited") return { ...base, status: "skipped", reason: "edited_by_hand" };
  }
  if (!str(p.title).trim() && !s.description) return { ...base, status: "skipped", reason: "nothing_to_translate" };
  const problems = productProblems(p, s);
  if (problems.length && !opts.includeFlagged) return { ...base, status: "skipped", reason: problems.join("; ") };
  // Before the AI call, so a product that cannot be saved costs nothing.
  if (!(await productRowWriteIsSafe(sb, id))) return { ...base, status: "skipped", reason: VARIANTS_DIFFER };

  const out = await translate({
    from,
    to,
    title: str(p.title),
    description: s.description,
    seoTitle: str(p.seo_title),
    seoDescription: str(p.seo_description),
    vendor: s.vendor,
    timeoutMs: opts.timeoutMs,
  });
  if (!out || (!out.title && !out.description)) return { ...base, status: "failed", reason: "no_answer" };

  // Re-read just before writing, so text typed in the editor meanwhile wins.
  const { data: now } = await sb.from("products").select("translations").eq("id", id).maybeSingle<{ translations: unknown }>();
  const current = cleanProductTranslations(now?.translations ?? p.translations);
  const changed = redo
    ? textHash(current[to]) !== textHash(had) || current[to]?.source_hash !== had?.source_hash
    : Boolean(current[to]?.title || current[to]?.description);
  if (changed) return { ...base, status: "skipped", reason: "translated_meanwhile" };
  // Again: the variants may have been edited while the AI worked.
  if (!(await productRowWriteIsSafe(sb, id))) return { ...base, status: "skipped", reason: VARIANTS_DIFFER };
  const text = stamped<ProductText>(
    { title: out.title, description: out.description, seo_title: out.seoTitle, seo_description: out.seoDescription },
    srcHash,
    cleanProductTranslations,
  );
  const next = { ...current, [to]: text };
  const { error: werr } = await sb.from("products").update({ translations: cleanProductTranslations(next) }).eq("id", id);
  if (werr) return { ...base, status: "failed", reason: werr.message };
  return { ...base, status: "ok", title: out.title, written: text };
}

/**
 * Fill the empty SEO fields of earlier translations, from the translation
 * itself (no AI). At most `limit` per call; an SEO field someone typed stays.
 */
export async function fillMissingSeo(sb: SupabaseClient, items: PlanItem[], limit = items.length): Promise<ItemResult[]> {
  const results: ItemResult[] = [];
  for (const it of items.slice(0, limit)) {
    const base = { id: it.id, handle: it.handle, name: it.name, to: it.to };
    const { data: now, error } = await sb.from("products").select("translations").eq("id", it.id).maybeSingle<{ translations: unknown }>();
    if (error) {
      results.push({ ...base, status: "failed", reason: error.message });
      continue;
    }
    const current = cleanProductTranslations(now?.translations);
    const cur = current[it.to];
    if (!cur || (cur.seo_title && cur.seo_description)) {
      results.push({ ...base, status: "skipped", reason: "nothing_missing" });
      continue;
    }
    if (!(await productRowWriteIsSafe(sb, it.id))) {
      results.push({ ...base, status: "skipped", reason: VARIANTS_DIFFER });
      continue;
    }
    const seo = fillSeo({ title: cur.title ?? "", description: cur.description ?? "", seoTitle: cur.seo_title ?? "", seoDescription: cur.seo_description ?? "" });
    const filled: ProductText = { ...cur, seo_title: cur.seo_title || seo.seoTitle, seo_description: cur.seo_description || seo.seoDescription };
    // Filling SEO is not an edit: a translation still as the AI wrote it stays so.
    if (cur.ai_hash && cur.ai_hash === textHash(cur)) filled.ai_hash = textHash(cleanProductTranslations({ ar: filled }).ar);
    const next = { ...current, [it.to]: filled };
    const { error: werr } = await sb.from("products").update({ translations: cleanProductTranslations(next) }).eq("id", it.id);
    results.push(werr ? { ...base, status: "failed", reason: werr.message } : { ...base, status: "ok", title: seo.seoTitle });
  }
  return results;
}

// ---- collections -------------------------------------------------------------
type CollectionRow = { id: string; handle: string | null; title: string | null; description: string | null; translations: unknown };
const COLLECTION_COLS = "id,handle,title,description,translations";

/** The same plan for collections (title and description; they have no SEO here). */
export async function planCollections(sb: SupabaseClient, opts: PlanOptions = {}): Promise<Plan> {
  let rows: CollectionRow[];
  try {
    rows = await allRows<CollectionRow>(() => sb.from("collections").select(COLLECTION_COLS).order("sort_order"));
  } catch (e) {
    if (missingColumn(e)) throw new Error(MIGRATION_MISSING);
    throw e;
  }
  const plan: Plan = { checked: 0, translated: 0, empty: 0, otherLang: 0, todo: [], flagged: [], seoMissing: [], noDescription: [], stale: [], staleEdited: [] };
  for (const c of rows) {
    plan.checked++;
    const from = originalLangOf(c.title ?? "", c.description ?? "") as Lang;
    const to: Lang = from === "ar" ? "en" : "ar";
    const item: PlanItem = { id: c.id, handle: str(c.handle), name: str(c.title).trim() || str(c.handle), from, to, problems: [] };
    if (opts.onlyLang && to !== opts.onlyLang) {
      plan.otherLang++;
      continue;
    }
    const tr = cleanCollectionTranslations(c.translations)[to];
    if (tr?.title || tr?.description) {
      plan.translated++;
      const st = staleness(tr, sourceHash(c.title, c.description));
      if (st === "stale") plan.stale.push(item);
      else if (st === "stale_edited") plan.staleEdited.push(item);
      continue;
    }
    if (!str(c.title).trim()) {
      plan.empty++;
      continue;
    }
    item.problems = sourceProblems([c.title, c.description].filter(Boolean).join("\n"));
    if (item.problems.length) {
      plan.flagged.push(item);
      if (!opts.includeFlagged) continue;
    }
    plan.todo.push(item);
  }
  return plan;
}

/** Translate one collection and save it; the same guarantees as translateProduct. */
export async function translateCollection(
  sb: SupabaseClient,
  id: string,
  translate: Translate,
  opts: { includeFlagged?: boolean; timeoutMs?: number } = {},
): Promise<ItemResult> {
  return collectionTranslation(sb, id, translate, opts, false);
}

/** Make an out-of-date collection translation again; the same rules as retranslateProduct. */
export async function retranslateCollection(
  sb: SupabaseClient,
  id: string,
  translate: Translate,
  opts: { includeFlagged?: boolean; timeoutMs?: number } = {},
): Promise<ItemResult> {
  return collectionTranslation(sb, id, translate, opts, true);
}

async function collectionTranslation(
  sb: SupabaseClient,
  id: string,
  translate: Translate,
  opts: { includeFlagged?: boolean; timeoutMs?: number },
  redo: boolean,
): Promise<ItemResult> {
  const { data: c, error } = await sb.from("collections").select(COLLECTION_COLS).eq("id", id).maybeSingle<CollectionRow>();
  if (error) return { id, handle: "", name: "", to: "ar", status: "failed", reason: missingColumn(error.message) ? MIGRATION_MISSING : error.message };
  if (!c) return { id, handle: "", name: "", to: "ar", status: "skipped", reason: "not_found" };
  const from = originalLangOf(c.title ?? "", c.description ?? "") as Lang;
  const to: Lang = from === "ar" ? "en" : "ar";
  const base = { id, handle: str(c.handle), name: str(c.title).trim() || str(c.handle), to };
  const srcHash = sourceHash(c.title, c.description);
  const had = cleanCollectionTranslations(c.translations)[to];
  if (!redo && (had?.title || had?.description)) return { ...base, status: "skipped", reason: "already_translated" };
  if (redo) {
    const st = staleness(had, srcHash);
    if (st === "fresh") return { ...base, status: "skipped", reason: "up_to_date" };
    if (st === "stale_edited") return { ...base, status: "skipped", reason: "edited_by_hand" };
  }
  if (!str(c.title).trim()) return { ...base, status: "skipped", reason: "nothing_to_translate" };
  const problems = sourceProblems([c.title, c.description].filter(Boolean).join("\n"));
  if (problems.length && !opts.includeFlagged) return { ...base, status: "skipped", reason: problems.join("; ") };

  const out = await translate({ from, to, title: str(c.title), description: str(c.description), fillSeo: false, timeoutMs: opts.timeoutMs });
  if (!out || !out.title) return { ...base, status: "failed", reason: "no_answer" };
  const { data: now } = await sb.from("collections").select("translations").eq("id", id).maybeSingle<{ translations: unknown }>();
  const current = cleanCollectionTranslations(now?.translations ?? c.translations);
  const changed = redo
    ? textHash(current[to]) !== textHash(had) || current[to]?.source_hash !== had?.source_hash
    : Boolean(current[to]?.title || current[to]?.description);
  if (changed) return { ...base, status: "skipped", reason: "translated_meanwhile" };
  const text = stamped<CollectionText>({ title: out.title, description: out.description }, srcHash, cleanCollectionTranslations);
  const next = { ...current, [to]: text };
  const { error: werr } = await sb.from("collections").update({ translations: cleanCollectionTranslations(next) }).eq("id", id);
  if (werr) return { ...base, status: "failed", reason: werr.message };
  return { ...base, status: "ok", title: out.title, written: text };
}
