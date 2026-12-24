"use server";

import { requireAdmin, requireWrite } from "@/lib/admin-guard";
import { writeAudit } from "@/lib/audit";
import { aiEnabled } from "@/lib/ai";
import { generateProductCopy, translateProductCopy } from "@/lib/ai-content";
import { cleanProductTranslations, isArabicText } from "@/lib/content-translations";
import { invalidateCatalog } from "@/lib/storefront-data";
import { getServerSupabase, isSupabaseConfigured } from "@/lib/supabase/server";
import {
  fillMissingSeo,
  MIGRATION_MISSING,
  VARIANTS_DIFFER,
  planCollections,
  planProducts,
  retranslateCollection,
  retranslateProduct,
  translateCollection,
  translateProduct,
  type ItemResult,
  type PlanItem,
} from "@/lib/translation-backfill";
import { CONFIG_ROW, STATUS_ROW, MAX_DAILY_CAP, SWEEP_BATCH, SWEEP_EVERY_MS, cleanConfig, cleanStatus, type SweepConfig, type SweepStatus } from "@/lib/translation-sweep";
import { readSweepRow, writeSweepRow } from "@/lib/translation-sweep-server";

/**
 * Products → Translations: the translation backfill from the dashboard, for a
 * server whose image has no dev tools to run scripts/translate-products.mjs.
 * Both run src/lib/translation-backfill.ts.
 *
 * Each translate call is ONE product or collection, so a request carries one
 * AI call (two at most, when the claim guard retries) and stays far inside
 * the proxy's 120 s timeout; the page runs "next 10" as ten of these, a few at
 * a time, and shows each result as it lands.
 */

type R<T> = { ok: true; data: T } | { ok: false; error: string };

export type SectionReport = {
  checked: number;
  translated: number;
  /** To translate, flagged ones left out (they are in `flagged`). */
  needed: number;
  empty: number;
  seoMissing: number;
  flagged: PlanItem[];
  /** Products only: no description anywhere (product row and every variant). */
  noDescription: PlanItem[];
  /** Machine translations whose original changed since; still as the AI wrote them. */
  stale: number;
  /** Out of date, but edited by hand since: listed, never re-translated. */
  staleEdited: PlanItem[];
};

export type TranslationReport = { aiEnabled: boolean; products: SectionReport; collections: SectionReport };

/** Per AI call: two calls (a claim-guard retry) still finish well under 120 s. */
const AI_TIMEOUT_MS = 45_000;
/** One "next" press. */
const BATCH = 10;
/** "Fill missing SEO" per request: database writes only, no AI. */
const SEO_BATCH = 200;

function errorOf(e: unknown): string {
  const m = e instanceof Error ? e.message : String(e);
  return m === MIGRATION_MISSING ? "migration_missing" : m;
}

function section(p: Awaited<ReturnType<typeof planProducts>>): SectionReport {
  return {
    checked: p.checked,
    translated: p.translated,
    needed: p.todo.filter((t) => !t.problems.length).length,
    empty: p.empty,
    seoMissing: p.seoMissing.length,
    flagged: p.flagged,
    noDescription: p.noDescription,
    stale: p.stale.length,
    staleEdited: p.staleEdited,
  };
}

/** The report: counts and the source-problems lists. No AI, no writes. */
export async function getTranslationReport(): Promise<R<TranslationReport>> {
  await requireAdmin("products");
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
  try {
    const sb = getServerSupabase();
    const [products, collections, ai] = await Promise.all([planProducts(sb), planCollections(sb), aiEnabled()]);
    return { ok: true, data: { aiEnabled: ai, products: section(products), collections: section(collections) } };
  } catch (e) {
    return { ok: false, error: errorOf(e) };
  }
}

/**
 * The next products (or collections) to translate: one "Translate next 10"
 * press, or one refill of "Translate all", which passes the ids it has
 * already tried so a failed or skipped item is not handed out again.
 */
export async function nextToTranslate(
  kind: "products" | "collections",
  includeFlagged: boolean,
  exclude: string[] = [],
): Promise<R<{ items: PlanItem[]; remaining: number }>> {
  await requireAdmin("products");
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
  try {
    const sb = getServerSupabase();
    const plan = kind === "products" ? await planProducts(sb, { includeFlagged }) : await planCollections(sb, { includeFlagged });
    const skip = new Set(exclude.slice(0, 20_000));
    const left = plan.todo.filter((t) => !skip.has(t.id));
    return { ok: true, data: { items: left.slice(0, BATCH), remaining: left.length } };
  } catch (e) {
    return { ok: false, error: errorOf(e) };
  }
}

/** Translate and save one product or collection. Never overwrites an existing translation. */
export async function translateOne(kind: "products" | "collections", id: string, includeFlagged: boolean): Promise<R<ItemResult>> {
  await requireWrite("products");
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
  if (!/^[0-9a-f-]{36}$/i.test(id)) return { ok: false, error: "bad_id" };
  if (!(await aiEnabled())) return { ok: false, error: "ai_off" };
  try {
    const sb = getServerSupabase();
    const opts = { includeFlagged, timeoutMs: AI_TIMEOUT_MS };
    const r = kind === "products"
      ? await translateProduct(sb, id, translateProductCopy, opts)
      : await translateCollection(sb, id, translateProductCopy, opts);
    return { ok: true, data: r };
  } catch (e) {
    return { ok: false, error: errorOf(e) };
  }
}

/**
 * Fill the empty SEO fields of earlier product translations (no AI),
 * SEO_BATCH at a time. `exclude` = ids already tried in this run, so a
 * product that was skipped is not handed out again ahead of the rest.
 */
export async function fillSeoBatch(exclude: string[] = []): Promise<R<{ results: ItemResult[]; remaining: number }>> {
  await requireWrite("products");
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
  try {
    const sb = getServerSupabase();
    const plan = await planProducts(sb);
    const skip = new Set(exclude.slice(0, 20_000));
    const left = plan.seoMissing.filter((t) => !skip.has(t.id));
    const results = await fillMissingSeo(sb, left, SEO_BATCH);
    return { ok: true, data: { results, remaining: Math.max(0, left.length - results.length) } };
  } catch (e) {
    return { ok: false, error: errorOf(e) };
  }
}

// ---- products with no description ---------------------------------------------

/** The store's name for the copy prompt, as the editor's Generate button reads it. */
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

/** The next products with no description, skipping ids already tried in this run. */
export async function nextWithoutDescription(exclude: string[] = []): Promise<R<{ items: PlanItem[]; remaining: number }>> {
  await requireAdmin("products");
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
  try {
    const plan = await planProducts(getServerSupabase());
    const skip = new Set(exclude.slice(0, 20_000));
    const left = plan.noDescription.filter((t) => !skip.has(t.id));
    return { ok: true, data: { items: left.slice(0, BATCH), remaining: left.length } };
  } catch (e) {
    return { ok: false, error: errorOf(e) };
  }
}

const SYNC_COLS = "title,description,vendor,product_type,status,tags";
const same = (a: unknown, b: unknown) => (a == null || b == null ? a == null && b == null : JSON.stringify(a) === JSON.stringify(b));
const blank = (v: unknown) => !String(v ?? "").trim();

/**
 * Write one product's description with generateProductCopy (lang "both"):
 * the product's own language becomes its description (English, unless its
 * name is Arabic) and the other language its translation. Only for a product
 * with no description in its row or any variant, checked again just before
 * the write; an existing translation or SEO field is never replaced.
 */
export async function writeDescriptionOne(id: string): Promise<R<ItemResult>> {
  await requireWrite("products");
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
  if (!/^[0-9a-f-]{36}$/i.test(id)) return { ok: false, error: "bad_id" };
  if (!(await aiEnabled())) return { ok: false, error: "ai_off" };
  try {
    const sb = getServerSupabase();
    const load = async () => {
      const [{ data: p, error: pe }, { data: vs, error: ve }] = await Promise.all([
        sb.from("products").select(`id,handle,${SYNC_COLS},seo_title,seo_description,translations`).eq("id", id).maybeSingle(),
        sb
          .from("inventory_items")
          .select("id,product_name,description,vendor,product_type,status,tags,category,price,compare_at_price,image_url,variant_title")
          .eq("product_id", id),
      ]);
      if (pe) throw new Error(pe.message);
      if (ve) throw new Error(ve.message);
      return { p: p as Record<string, unknown> | null, vs: (vs ?? []) as Record<string, unknown>[] };
    };
    const { p, vs } = await load();
    if (!p) return { ok: true, data: { id, handle: "", name: "", to: "ar", status: "skipped", reason: "not_found" } };
    const title = String(p.title ?? "").trim();
    const orig: "ar" | "en" = isArabicText(title) ? "ar" : "en";
    const other: "ar" | "en" = orig === "ar" ? "en" : "ar";
    const base = { id, handle: String(p.handle ?? ""), name: title || String(p.handle ?? ""), to: other };
    const described = (row: Record<string, unknown> | null, rows: Record<string, unknown>[]) =>
      !blank(row?.description) || rows.some((v) => !blank(v.description));
    if (described(p, vs)) return { ok: true, data: { ...base, status: "skipped", reason: "has_description" } };
    // Setting the description copies the product row onto its variants (0073):
    // only where they already agree on everything else.
    const agree = vs.every(
      (v) =>
        same(p.title, v.product_name) &&
        same(p.vendor, v.vendor) &&
        same(p.product_type, v.product_type) &&
        same(p.status, v.status) &&
        same(p.tags, v.tags),
    );
    if (!agree) return { ok: true, data: { ...base, status: "skipped", reason: VARIANTS_DIFFER } };

    const first = vs[0] ?? {};
    const prices = vs.map((v) => Number(v.price)).filter((n) => Number.isFinite(n) && n > 0);
    const compare = vs.map((v) => Number(v.compare_at_price)).filter((n) => Number.isFinite(n) && n > 0);
    const variantNames = [...new Set(vs.map((v) => String(v.variant_title ?? "").trim()).filter((t) => t && t !== "Default Title"))];
    const images = [...new Set(vs.map((v) => String(v.image_url ?? "")).filter((u) => /^https:\/\//.test(u)))].slice(0, 2);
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
      timeoutMs: AI_TIMEOUT_MS,
      imageFallback: false,
    });
    if (!copy || !copy[orig].description) return { ok: true, data: { ...base, status: "failed", reason: "no_answer" } };

    // Again, just before writing: a description typed meanwhile wins.
    const now = await load();
    if (!now.p || described(now.p, now.vs)) return { ok: true, data: { ...base, status: "skipped", reason: "described_meanwhile" } };
    const tr = cleanProductTranslations(now.p.translations);
    const had = tr[other] ?? {};
    const mine = copy[other];
    const next = {
      ...tr,
      [other]: {
        title: had.title || mine.title,
        description: had.description || mine.description,
        seo_title: had.seo_title || mine.seoTitle,
        seo_description: had.seo_description || mine.seoDescription,
      },
    };
    const { data: done, error } = await sb
      .from("products")
      .update({
        description: copy[orig].description,
        seo_title: blank(now.p.seo_title) ? copy[orig].seoTitle : now.p.seo_title,
        seo_description: blank(now.p.seo_description) ? copy[orig].seoDescription : now.p.seo_description,
        translations: cleanProductTranslations(next),
      })
      .eq("id", id)
      .or("description.is.null,description.eq.")
      .select("id");
    if (error) return { ok: true, data: { ...base, status: "failed", reason: error.message } };
    if (!done?.length) return { ok: true, data: { ...base, status: "skipped", reason: "described_meanwhile" } };
    invalidateCatalog();
    return { ok: true, data: { ...base, status: "ok", title: had.title || mine.title } };
  } catch (e) {
    return { ok: false, error: errorOf(e) };
  }
}

// ---- out-of-date translations ----------------------------------------------------

/** The next out-of-date machine translations (original changed, translation untouched). */
export async function nextOutOfDate(
  kind: "products" | "collections",
  exclude: string[] = [],
): Promise<R<{ items: PlanItem[]; remaining: number }>> {
  await requireAdmin("products");
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
  try {
    const sb = getServerSupabase();
    const plan = kind === "products" ? await planProducts(sb) : await planCollections(sb);
    const skip = new Set(exclude.slice(0, 20_000));
    const left = plan.stale.filter((t) => !skip.has(t.id));
    return { ok: true, data: { items: left.slice(0, BATCH), remaining: left.length } };
  } catch (e) {
    return { ok: false, error: errorOf(e) };
  }
}

/** Re-translate one out-of-date item; one edited by hand (or changed meanwhile) is left as it is. */
export async function retranslateOne(kind: "products" | "collections", id: string): Promise<R<ItemResult>> {
  await requireWrite("products");
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
  if (!/^[0-9a-f-]{36}$/i.test(id)) return { ok: false, error: "bad_id" };
  if (!(await aiEnabled())) return { ok: false, error: "ai_off" };
  try {
    const sb = getServerSupabase();
    const opts = { timeoutMs: AI_TIMEOUT_MS };
    const r = kind === "products"
      ? await retranslateProduct(sb, id, translateProductCopy, opts)
      : await retranslateCollection(sb, id, translateProductCopy, opts);
    if (r.status === "ok") invalidateCatalog();
    return { ok: true, data: r };
  } catch (e) {
    return { ok: false, error: errorOf(e) };
  }
}

// ---- automatic translation (lib/translation-sweep) --------------------------------

export type AutoTranslate = { config: SweepConfig; status: SweepStatus; batch: number; everyMinutes: number; maxCap: number };

export async function getAutoTranslate(): Promise<R<AutoTranslate>> {
  await requireAdmin("products");
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
  try {
    const [config, status] = await Promise.all([readSweepRow(CONFIG_ROW), readSweepRow(STATUS_ROW)]);
    return {
      ok: true,
      data: {
        config: cleanConfig(config),
        status: cleanStatus(status, new Date()),
        batch: SWEEP_BATCH,
        everyMinutes: SWEEP_EVERY_MS / 60_000,
        maxCap: MAX_DAILY_CAP,
      },
    };
  } catch (e) {
    return { ok: false, error: errorOf(e) };
  }
}

export async function saveAutoTranslate(enabled: boolean, dailyCap: number): Promise<R<SweepConfig>> {
  await requireWrite("products");
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
  const cap = Math.round(Number(dailyCap));
  if (!Number.isFinite(cap) || cap < 1 || cap > MAX_DAILY_CAP) return { ok: false, error: "bad_cap" };
  try {
    const before = cleanConfig(await readSweepRow(CONFIG_ROW));
    const next = cleanConfig({ enabled: enabled === true, daily_cap: cap });
    await writeSweepRow(CONFIG_ROW, next);
    await writeAudit({
      action: "translations.auto_settings",
      subject: "auto-translate",
      summary: `Automatic translation ${next.enabled ? "on" : "off"}, ${next.daily_cap} a day`,
      before,
      after: next,
    }).catch(() => {});
    return { ok: true, data: next };
  } catch (e) {
    return { ok: false, error: errorOf(e) };
  }
}
