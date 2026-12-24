"use server";

import { requireAdmin, requireWrite } from "@/lib/admin-guard";
import { writeAudit } from "@/lib/audit";
import { getServerSupabase, isSupabaseConfigured } from "@/lib/supabase/server";
import { writeSettingKey } from "@/lib/store-settings-keys";
import {
  MACHINE_MODE_ROW,
  THEME_SETTING,
  cleanMachineMode,
  invalidateStoreLanguages,
  invalidateThemeTranslations,
  isMissingTable,
  machineMode,
  readStoreLanguages,
  storedLineage,
  supabaseRepo,
  themeSourceLanguage,
  type MachineMode,
} from "@/lib/theme-i18n-server";
import { LANGUAGE_NAMES, languageName, progressOf, themeStrings, validLanguageCode, type LanguageRow } from "@/lib/theme-i18n";
import { getPublishedThemeId, loadThemeFiles } from "@/lib/theme-render-service";

/**
 * Settings → Languages (store_locales, 0095). Add a language (unpublished, so
 * it can be translated before shoppers see it), publish or hide it, choose the
 * default. Every action starts with requireAdmin() and is audited.
 */

type R<T> = { ok: true; data: T } | { ok: false; error: string };

const errorOf = (e: unknown): string =>
  isMissingTable(e as { message?: string; code?: string }) ? "migration_missing" : (e as Error)?.message || String(e);

export type LanguagesView = {
  fromTable: boolean;
  rows: (LanguageRow & { name: string; endonym: string })[];
  known: { code: string; name: string; endonym: string }[];
};

export async function getLanguages(): Promise<R<LanguagesView>> {
  await requireAdmin("settings");
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
  try {
    invalidateStoreLanguages();
    const { rows, fromTable } = await readStoreLanguages();
    return {
      ok: true,
      data: {
        fromTable,
        rows: rows.map((l) => ({ ...l, ...languageName(l.code) })),
        known: Object.entries(LANGUAGE_NAMES).map(([code, n]) => ({ code, ...n })),
      },
    };
  } catch (e) {
    return { ok: false, error: errorOf(e) };
  }
}

async function done(action: string, summary: string, meta: Record<string, unknown>, before?: unknown, after?: unknown) {
  invalidateStoreLanguages();
  invalidateThemeTranslations();
  await writeAudit({ action, subject: String(meta.code ?? ""), summary, meta, before, after });
}

export async function addLanguage(code: string): Promise<R<{ code: string }>> {
  await requireWrite("settings");
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
  const c = String(code ?? "").trim().toLowerCase();
  if (!validLanguageCode(c)) return { ok: false, error: "bad_language" };
  try {
    const sb = getServerSupabase();
    const { data: rows, error: readErr } = await sb.from("store_locales").select("code, position");
    if (readErr) throw readErr;
    if ((rows ?? []).some((r) => r.code === c)) return { ok: false, error: "exists" };
    const position = Math.max(-1, ...(rows ?? []).map((r) => Number(r.position) || 0)) + 1;
    const { error } = await sb.from("store_locales").insert({ code: c, published: false, is_default: false, position });
    if (error) throw error;
    await done("languages.add", `Language ${c} added (unpublished)`, { code: c }, null, { code: c, published: false });
    return { ok: true, data: { code: c } };
  } catch (e) {
    return { ok: false, error: errorOf(e) };
  }
}

export async function setLanguagePublished(code: string, published: boolean): Promise<R<{ code: string }>> {
  await requireWrite("settings");
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
  const c = String(code ?? "").toLowerCase();
  if (!validLanguageCode(c)) return { ok: false, error: "bad_language" };
  try {
    const sb = getServerSupabase();
    const { data: row, error: readErr } = await sb.from("store_locales").select("code, published, is_default").eq("code", c).maybeSingle();
    if (readErr) throw readErr;
    if (!row) return { ok: false, error: "not_found" };
    if (row.is_default && !published) return { ok: false, error: "default_stays_published" };
    const { error } = await sb.from("store_locales").update({ published: Boolean(published) }).eq("code", c);
    if (error) throw error;
    await done(
      published ? "languages.publish" : "languages.unpublish",
      `Language ${c} ${published ? "published" : "unpublished"}`,
      { code: c },
      { published: row.published },
      { published: Boolean(published) },
    );
    return { ok: true, data: { code: c } };
  } catch (e) {
    return { ok: false, error: errorOf(e) };
  }
}

export async function setDefaultLanguage(code: string): Promise<R<{ code: string }>> {
  await requireWrite("settings");
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
  const c = String(code ?? "").toLowerCase();
  if (!validLanguageCode(c)) return { ok: false, error: "bad_language" };
  try {
    const sb = getServerSupabase();
    const { data: rows, error: readErr } = await sb.from("store_locales").select("code, published, is_default");
    if (readErr) throw readErr;
    const row = (rows ?? []).find((r) => r.code === c);
    if (!row) return { ok: false, error: "not_found" };
    if (!row.published) return { ok: false, error: "publish_first" };
    const before = (rows ?? []).find((r) => r.is_default)?.code ?? null;
    // The trigger (0095) demotes the old default.
    const { error } = await sb.from("store_locales").update({ is_default: true }).eq("code", c);
    if (error) throw error;
    await done("languages.default", `Default language ${before ?? "-"} → ${c}`, { code: c }, { default: before }, { default: c });
    return { ok: true, data: { code: c } };
  } catch (e) {
    return { ok: false, error: errorOf(e) };
  }
}

export async function removeLanguage(code: string): Promise<R<{ code: string }>> {
  await requireWrite("settings");
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
  const c = String(code ?? "").toLowerCase();
  if (!validLanguageCode(c)) return { ok: false, error: "bad_language" };
  try {
    const sb = getServerSupabase();
    const { data: row, error: readErr } = await sb.from("store_locales").select("code, is_default, published").eq("code", c).maybeSingle();
    if (readErr) throw readErr;
    if (!row) return { ok: false, error: "not_found" };
    if (row.is_default) return { ok: false, error: "default_stays" };
    // Its translations stay in content_translations: adding the language again brings them back.
    const { error } = await sb.from("store_locales").delete().eq("code", c);
    if (error) throw error;
    await done("languages.remove", `Language ${c} removed (its translations are kept)`, { code: c }, row, null);
    return { ok: true, data: { code: c } };
  } catch (e) {
    return { ok: false, error: errorOf(e) };
  }
}

// ---- machine translation (Translate & Adapt, phase 2) -------------------------------

export type MachineView = {
  mode: MachineMode;
  /** Per target language: how much of the theme (its keys and text settings) has a translation. */
  coverage: { code: string; name: string; endonym: string; translated: number; total: number; pct: number }[];
};

export async function getMachineTranslation(): Promise<R<MachineView>> {
  await requireAdmin("settings");
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
  try {
    invalidateThemeTranslations();
    const mode = await machineMode();
    const coverage: MachineView["coverage"] = [];
    const themeId = await getPublishedThemeId();
    const lineage = themeId ? await storedLineage(themeId) : null;
    if (lineage) {
      const { rows } = await readStoreLanguages();
      const files = themeId ? await loadThemeFiles(themeId) : null;
      const source = files ? themeSourceLanguage(files) : "en";
      const repo = supabaseRepo();
      for (const l of rows) {
        if (l.code === source) continue;
        const items = [
          ...(await themeStrings(repo, lineage, l.code)),
          ...(await themeStrings(repo, { type: THEME_SETTING, id: lineage }, l.code)),
        ];
        const p = progressOf(items);
        coverage.push({
          code: l.code,
          ...languageName(l.code),
          translated: p.translated,
          total: p.total,
          pct: p.total ? Math.round((p.translated / p.total) * 100) : 0,
        });
      }
    }
    return { ok: true, data: { mode, coverage } };
  } catch (e) {
    return { ok: false, error: errorOf(e) };
  }
}

export async function setMachineTranslation(mode: string): Promise<R<{ mode: MachineMode }>> {
  await requireWrite("settings");
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
  if (!["on", "fallback", "off"].includes(String(mode))) return { ok: false, error: "bad_mode" };
  try {
    const before = await machineMode();
    const next = cleanMachineMode({ mode });
    await writeSettingKey(getServerSupabase(), MACHINE_MODE_ROW, { mode: next });
    invalidateThemeTranslations();
    await writeAudit({
      action: "languages.machine_translation",
      subject: MACHINE_MODE_ROW,
      summary: `Machine translation: ${before} → ${next}`,
      before: { mode: before },
      after: { mode: next },
      meta: { code: MACHINE_MODE_ROW },
    });
    return { ok: true, data: { mode: next } };
  } catch (e) {
    return { ok: false, error: errorOf(e) };
  }
}
