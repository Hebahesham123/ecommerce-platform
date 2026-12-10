"use server";

import { requireAdmin } from "@/lib/admin-guard";
import { aiEnabled } from "@/lib/ai";
import { translateProductCopy } from "@/lib/ai-content";
import { getServerSupabase, isSupabaseConfigured } from "@/lib/supabase/server";
import {
  fillMissingSeo,
  MIGRATION_MISSING,
  planCollections,
  planProducts,
  translateCollection,
  translateProduct,
  type ItemResult,
  type PlanItem,
} from "@/lib/translation-backfill";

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
  };
}

/** The report: counts and the source-problems lists. No AI, no writes. */
export async function getTranslationReport(): Promise<R<TranslationReport>> {
  await requireAdmin();
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
  try {
    const sb = getServerSupabase();
    const [products, collections, ai] = await Promise.all([planProducts(sb), planCollections(sb), aiEnabled()]);
    return { ok: true, data: { aiEnabled: ai, products: section(products), collections: section(collections) } };
  } catch (e) {
    return { ok: false, error: errorOf(e) };
  }
}

/** The next products (or collections) to translate, for one "Translate next 10" press. */
export async function nextToTranslate(kind: "products" | "collections", includeFlagged: boolean): Promise<R<PlanItem[]>> {
  await requireAdmin();
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
  try {
    const sb = getServerSupabase();
    const plan = kind === "products" ? await planProducts(sb, { includeFlagged }) : await planCollections(sb, { includeFlagged });
    return { ok: true, data: plan.todo.slice(0, BATCH) };
  } catch (e) {
    return { ok: false, error: errorOf(e) };
  }
}

/** Translate and save one product or collection. Never overwrites an existing translation. */
export async function translateOne(kind: "products" | "collections", id: string, includeFlagged: boolean): Promise<R<ItemResult>> {
  await requireAdmin();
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

/** Fill the empty SEO fields of earlier product translations (no AI), SEO_BATCH at a time. */
export async function fillSeoBatch(): Promise<R<{ results: ItemResult[]; remaining: number }>> {
  await requireAdmin();
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
  try {
    const sb = getServerSupabase();
    const plan = await planProducts(sb);
    const results = await fillMissingSeo(sb, plan.seoMissing, SEO_BATCH);
    const done = results.filter((r) => r.status !== "failed").length;
    return { ok: true, data: { results, remaining: Math.max(0, plan.seoMissing.length - done) } };
  } catch (e) {
    return { ok: false, error: errorOf(e) };
  }
}
