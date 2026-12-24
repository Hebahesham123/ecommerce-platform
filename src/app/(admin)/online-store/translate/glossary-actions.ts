"use server";

import { requireAdmin, requireWrite } from "@/lib/admin-guard";
import { writeAudit } from "@/lib/audit";
import { getServerSupabase, isSupabaseConfigured } from "@/lib/supabase/server";
import { ensureGlossarySeed, isMissingTable } from "@/lib/theme-i18n-server";
import { validLanguageCode } from "@/lib/theme-i18n";

/**
 * The glossary (translation_glossary, 0096): the store's own terms and how
 * they are written in each language. Sent with every auto-translate request.
 * Arabic starts with the cart and checkout terms (seeded once; a deleted
 * term stays deleted).
 */

type R<T> = { ok: true; data: T } | { ok: false; error: string };
const errorOf = (e: unknown): string =>
  isMissingTable(e as { message?: string; code?: string }) ? "migration_missing" : (e as Error)?.message || String(e);

export type GlossaryTerm = { term: string; translation: string; note: string | null };

const clean = (s: unknown, max: number) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, max);

export async function listGlossary(locale: string): Promise<R<GlossaryTerm[]>> {
  await requireAdmin("online_store");
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
  if (!validLanguageCode(locale)) return { ok: false, error: "bad_language" };
  try {
    await ensureGlossarySeed();
    const { data, error } = await getServerSupabase()
      .from("translation_glossary")
      .select("term, translation, note")
      .eq("locale", locale)
      .order("term");
    if (error) throw error;
    return { ok: true, data: (data ?? []) as GlossaryTerm[] };
  } catch (e) {
    return { ok: false, error: errorOf(e) };
  }
}

/** Add a term, or edit one (`previous` is its old spelling when renamed). */
export async function saveGlossaryTerm(
  locale: string,
  term: string,
  translation: string,
  note: string,
  previous?: string,
): Promise<R<GlossaryTerm>> {
  await requireWrite("online_store");
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
  if (!validLanguageCode(locale)) return { ok: false, error: "bad_language" };
  const t = clean(term, 120);
  const tr = clean(translation, 200);
  const n = clean(note, 300) || null;
  if (!t || !tr) return { ok: false, error: "empty" };
  const prev = previous ? clean(previous, 120) : "";
  try {
    const sb = getServerSupabase();
    const { data: before } = await sb
      .from("translation_glossary")
      .select("term, translation, note")
      .eq("locale", locale)
      .eq("term", prev || t)
      .maybeSingle();
    if (prev && prev !== t) {
      const { data: clash } = await sb.from("translation_glossary").select("term").eq("locale", locale).eq("term", t).maybeSingle();
      if (clash) return { ok: false, error: "exists" };
      const { error: delErr } = await sb.from("translation_glossary").delete().eq("locale", locale).eq("term", prev);
      if (delErr) throw delErr;
    }
    const { error } = await sb.from("translation_glossary").upsert({ locale, term: t, translation: tr, note: n }, { onConflict: "locale,term" });
    if (error) throw error;
    await writeAudit({
      action: "translations.glossary_save",
      subject: `${locale}:${t}`,
      summary: `Glossary (${locale}): "${t}" = "${tr}"`,
      before: before ?? null,
      after: { term: t, translation: tr, note: n },
      meta: { locale },
    });
    return { ok: true, data: { term: t, translation: tr, note: n } };
  } catch (e) {
    return { ok: false, error: errorOf(e) };
  }
}

export async function deleteGlossaryTerm(locale: string, term: string): Promise<R<{ term: string }>> {
  await requireWrite("online_store");
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
  if (!validLanguageCode(locale)) return { ok: false, error: "bad_language" };
  const t = clean(term, 120);
  try {
    const sb = getServerSupabase();
    const { data: before } = await sb.from("translation_glossary").select("term, translation, note").eq("locale", locale).eq("term", t).maybeSingle();
    if (!before) return { ok: false, error: "not_found" };
    const { error } = await sb.from("translation_glossary").delete().eq("locale", locale).eq("term", t);
    if (error) throw error;
    await writeAudit({
      action: "translations.glossary_delete",
      subject: `${locale}:${t}`,
      summary: `Glossary (${locale}): "${t}" removed`,
      before,
      after: null,
      meta: { locale },
    });
    return { ok: true, data: { term: t } };
  } catch (e) {
    return { ok: false, error: errorOf(e) };
  }
}
