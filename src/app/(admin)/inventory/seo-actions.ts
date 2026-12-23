"use server";

import { getServerSupabase, isSupabaseConfigured } from "@/lib/supabase/server";
import { requireAdmin, requireWrite } from "@/lib/admin-guard";
import { invalidateCatalog } from "@/lib/storefront-data";
import { LOCALES, cleanProductTranslations, type ProductTranslations } from "@/lib/content-translations";
import { productRowWriteIsSafe, VARIANTS_DIFFER } from "@/lib/translation-backfill";
import { PRODUCT, entryRows, saveEntryTranslations } from "@/lib/catalog-i18n";
import { cleanRich, importLegacyFor, loadEntry, projectEntry } from "@/lib/catalog-i18n-server";
import { supabaseRepo } from "@/lib/theme-i18n-server";

/**
 * A product's search snippet: the title and description Google shows. They
 * belong to the product (products.seo_title / seo_description, 0084), not to a
 * variant, so they are read and written through any one of its variants.
 * Empty means "use the product's own title and description", as in Shopify.
 */
export type ProductSeo = { seoTitle: string; seoDescription: string };

async function productIdOf(itemId: string): Promise<string | null> {
  const { data } = await getServerSupabase().from("inventory_items").select("product_id").eq("id", itemId).maybeSingle();
  return (data?.product_id as string | null) ?? null;
}

export async function getProductSeo(itemId: string): Promise<{ ok: true; data: ProductSeo } | { ok: false; error: string }> {
  await requireAdmin("products");
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
  try {
    const pid = await productIdOf(itemId);
    if (!pid) return { ok: true, data: { seoTitle: "", seoDescription: "" } };
    const { data, error } = await getServerSupabase()
      .from("products")
      .select("seo_title,seo_description")
      .eq("id", pid)
      .maybeSingle();
    if (error) return { ok: false, error: error.message };
    return {
      ok: true,
      data: { seoTitle: String(data?.seo_title ?? ""), seoDescription: String(data?.seo_description ?? "") },
    };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

export async function saveProductSeo(
  itemId: string,
  seo: ProductSeo,
): Promise<{ ok: true } | { ok: false; error: string }> {
  await requireWrite("products");
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
  try {
    const pid = await productIdOf(itemId);
    if (!pid) return { ok: false, error: "no_product_for_variant" };
    const { error } = await getServerSupabase()
      .from("products")
      .update({
        seo_title: seo.seoTitle.trim().slice(0, 120) || null,
        seo_description: seo.seoDescription.trim().slice(0, 320) || null,
      })
      .eq("id", pid);
    if (error) return { ok: false, error: error.message };
    invalidateCatalog();
    return { ok: true };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

/**
 * The product's stored Arabic / English text (products.translations, 0088),
 * read and written through any one of its variants like the SEO above.
 * "migration_missing" until 0088 is applied, so the editor can say so rather
 * than lose what was typed.
 */
const missingColumn = (msg: string) => /translations/i.test(msg) && /column|exist|schema/i.test(msg);

export async function getProductTranslations(
  itemId: string,
): Promise<{ ok: true; data: ProductTranslations } | { ok: false; error: string }> {
  await requireAdmin("products");
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
  try {
    const pid = await productIdOf(itemId);
    if (!pid) return { ok: true, data: {} };
    const { data, error } = await getServerSupabase().from("products").select("translations").eq("id", pid).maybeSingle();
    if (error) return { ok: false, error: missingColumn(error.message) ? "migration_missing" : error.message };
    return { ok: true, data: cleanProductTranslations(data?.translations) };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

/**
 * The editor's language tabs write through Translate & Adapt (0096, one row
 * per field): each changed field is a person's translation (reviewed, so
 * auto-translate never replaces it), an emptied one is cleared, and the
 * product's column is projected for the storefront. A line whose original is
 * empty (an Arabic SEO title for a product without one) has nothing to
 * translate from: it goes into the column as typed, as before.
 */
export async function saveProductTranslations(
  itemId: string,
  translations: ProductTranslations,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const who = await requireWrite("products");
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
  try {
    const pid = await productIdOf(itemId);
    if (!pid) return { ok: false, error: "no_product_for_variant" };
    // Before 0089 this update also copied the product row onto every variant
    // (translation-backfill.ts explains); refused where that would change one.
    if (!(await productRowWriteIsSafe(getServerSupabase(), pid))) return { ok: false, error: VARIANTS_DIFFER };
    const entry = await loadEntry("products", pid);
    if (!entry) return { ok: false, error: "no_product_for_variant" };
    const repo = supabaseRepo();
    await importLegacyFor("products", [entry], repo);
    const wanted = cleanProductTranslations(translations);
    const rejected: string[] = [];
    const now = new Date();
    for (const l of LOCALES) {
      const { trByField } = await entryRows(repo, PRODUCT, pid, l);
      const values: Record<string, string> = {};
      for (const k of ["title", "description", "seo_title", "seo_description"] as const) {
        if (!entry.fields[k]) continue;
        const v = wanted[l]?.[k] ?? "";
        if (v !== (trByField.get(k)?.value ?? "")) values[k] = v;
      }
      if (!Object.keys(values).length) continue;
      const r = await saveEntryTranslations(repo, PRODUCT, entry, l, values, who, now, cleanRich);
      rejected.push(...r.rejected.map((x) => x.reason));
    }
    await projectEntry("products", entry, repo);
    // Lines with no original: straight into the column.
    const column = cleanProductTranslations(entry.legacy) as Record<string, Record<string, unknown>>;
    let extra = false;
    for (const l of LOCALES) {
      for (const k of ["title", "description", "seo_title", "seo_description"] as const) {
        if (entry.fields[k]) continue;
        const v = wanted[l]?.[k] ?? "";
        if ((column[l]?.[k] ?? "") === v) continue;
        column[l] = { ...(column[l] ?? {}) };
        if (v) column[l][k] = v;
        else delete column[l][k];
        extra = true;
      }
    }
    if (extra) {
      const { error } = await getServerSupabase().from("products").update({ translations: cleanProductTranslations(column) }).eq("id", pid);
      if (error) return { ok: false, error: missingColumn(error.message) ? "migration_missing" : error.message };
    }
    invalidateCatalog();
    if (rejected.length) return { ok: false, error: `rejected_${rejected[0]}` };
    return { ok: true };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}
