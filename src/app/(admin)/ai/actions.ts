"use server";

import { revalidatePath } from "next/cache";
import { getServerSupabase, isSupabaseConfigured } from "@/lib/supabase/server";
import { aiEnabled, readAiConfig, invalidateAi } from "@/lib/ai";
import {
  generateSeoMeta,
  generateCopy,
  generateProductCopy,
  translateProductCopy,
  type BilingualProductCopy,
  type ContentKind,
  type LocalizedProductCopy,
  type ProductCopy,
  type ProductCopyInput,
  type TranslateCopyInput,
} from "@/lib/ai-content";
import { DEFAULT_AI, normalizeAi, type AiConfig, type AiProvider } from "@/lib/ai-types";
import { requireAdmin } from "@/lib/admin-guard";

export type AiActionResult = { ok: true } | { ok: false; error: string };

/** Whether AI is usable, and for which provider — drives the Generate buttons. */
export async function aiStatus(): Promise<{ enabled: boolean; provider: AiProvider }> {
  await requireAdmin();
  try {
    const cfg = await readAiConfig();
    return { enabled: await aiEnabled(), provider: cfg.provider };
  } catch {
    return { enabled: false, provider: "anthropic" };
  }
}

/** Generate a SEO title + description. Null when AI is off / fails. */
export async function aiSeoMeta(input: {
  kind: ContentKind;
  title?: string;
  context?: string;
  lang: "ar" | "en";
}): Promise<{ title: string; description: string } | null> {
  await requireAdmin();
  return generateSeoMeta(input);
}

/** Generate a block of copy. Null when AI is off / fails. */
export async function aiCopy(input: {
  kind: ContentKind;
  title?: string;
  context?: string;
  lang: "ar" | "en";
  instructions?: string;
}): Promise<string | null> {
  await requireAdmin();
  return generateCopy(input);
}

/** Read the stored AI config (provider + optional model). */
export async function getAiSettings(): Promise<AiConfig> {
  await requireAdmin();
  try {
    return await readAiConfig();
  } catch {
    return DEFAULT_AI;
  }
}

/** Merge-upsert the AI section into `store_settings.data.ai` (never stores keys). */
export async function saveAiSettings(cfg: AiConfig): Promise<AiActionResult> {
  await requireAdmin();
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
  try {
    const supabase = getServerSupabase();
    const { data: row } = await supabase
      .from("store_settings")
      .select("data")
      .eq("id", "default")
      .maybeSingle();
    const current = (row?.data as Record<string, unknown>) ?? {};
    const merged = { ...current, ai: normalizeAi(cfg) };
    const { error } = await supabase
      .from("store_settings")
      .upsert({ id: "default", data: merged }, { onConflict: "id" });
    if (error) return { ok: false, error: error.message };
    invalidateAi();
    revalidatePath("/seo");
    return { ok: true };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

/**
 * A product's description, SEO title and meta description in one go, from
 * everything the product form holds - name, brand, type, category, tags,
 * price, options and photos. The store's name comes from Settings.
 *
 * lang "both" answers { ar, en }, each language on its own (see
 * generateProductCopy); "ar" / "en" answer one flat set, as before.
 */
export async function aiProductCopy(
  input: Omit<ProductCopyInput, "storeName">,
): Promise<ProductCopy | BilingualProductCopy | null> {
  await requireAdmin();
  let storeName = "";
  try {
    if (isSupabaseConfigured()) {
      const { data } = await getServerSupabase().from("store_settings").select("data").eq("id", "default").maybeSingle();
      const all = (data?.data ?? {}) as Record<string, unknown>;
      const general = (all.general ?? {}) as Record<string, unknown>;
      storeName = String(general.store_name ?? all.store_name ?? "");
    }
  } catch {
    /* the copy is fine without the store's name */
  }
  return generateProductCopy({ ...input, storeName });
}

/** A product's copy from one language into the other. Null when AI is off / fails. */
export async function aiTranslateProductCopy(input: TranslateCopyInput): Promise<LocalizedProductCopy | null> {
  await requireAdmin();
  return translateProductCopy(input);
}
