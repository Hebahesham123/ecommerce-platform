"use server";

import { requireAdmin, requireWrite } from "@/lib/admin-guard";
import { writeAudit } from "@/lib/audit";
import { isSupabaseConfigured } from "@/lib/supabase/server";
import { resolveThemeId } from "@/lib/theme-pick";
import {
  liquidParseErrors,
  loadThemeFiles,
  purgeThemeBundle,
  themeRenderFailures,
} from "@/lib/theme-render-service";
import { editedPaths, themePrefix, undoThemeWrite, writeThemeFile, type WriteResult } from "@/lib/theme-file-write";
import { invalidateThemeTranslations } from "@/lib/theme-i18n-server";
import { defaultLocaleFile, flattenLocale } from "@/lib/theme-i18n";
import { rescanThemeQuietly } from "@/lib/theme-scan";
import { HARDCODED_DIRS, addLocaleKeys, applyHardcoded, lineDiff, scanHardcoded, type HardItem } from "@/lib/theme-hardcoded";
import { revertThemeFile } from "../themes/[id]/code/actions";

/**
 * "Find untranslatable text" (Translate & Adapt, phase 2): hardcoded words in
 * the published theme's Liquid become {{ 'key' | t }} with the English in the
 * default locale file. Every change goes through theme_file_edits (the code
 * editor's history), so Revert puts the uploaded file back. Every action
 * starts with requireAdmin(); every write is in admin_audit.
 */

type R<T> = { ok: true; data: T } | { ok: false; error: string };
const errorOf = (e: unknown) => (e as Error)?.message || String(e);

const MAX_ITEMS = 3000;

type Loaded = { themeId: string; files: Record<string, string>; localePath: string; existing: Record<string, string> };

/** The picked theme (Translate & Adapt's theme picker), else the published one. */
async function load(pick?: string | null): Promise<Loaded> {
  const themeId = await resolveThemeId(pick);
  if (!themeId) throw new Error("no_theme");
  const files = await loadThemeFiles(themeId, true);
  if (!files) throw new Error("not_liquid");
  const localePath = defaultLocaleFile(files) ?? "locales/en.default.json";
  let existing: Record<string, string> = {};
  try {
    const txt = (files[localePath] ?? "").replace(/^﻿?\s*\/\*[\s\S]*?\*\//, "");
    existing = txt.trim() ? flattenLocale(JSON.parse(txt)) : {};
  } catch {
    throw new Error("locale_unreadable");
  }
  return { themeId, files, localePath, existing };
}

// ---- the list ---------------------------------------------------------------------------

export type HardRow = Pick<HardItem, "id" | "path" | "line" | "kind" | "attr" | "text" | "context" | "key"> & { vars: number };
export type HardScan = {
  total: number;
  files: { path: string; items: HardRow[] }[];
  /** Liquid files changed since upload (their original is kept: Revert works). */
  edited: string[];
  localePath: string;
};

const row = (i: HardItem): HardRow => ({
  id: i.id,
  path: i.path,
  line: i.line,
  kind: i.kind,
  attr: i.attr,
  text: i.text,
  context: i.context,
  key: i.key,
  vars: i.vars.length,
});

export async function scanHardcodedText(pick?: string | null): Promise<R<HardScan>> {
  await requireAdmin("online_store");
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
  try {
    const { themeId, files, localePath, existing } = await load(pick);
    const items = scanHardcoded(files, existing);
    const byFile = new Map<string, HardRow[]>();
    for (const i of items.slice(0, MAX_ITEMS)) {
      if (!byFile.has(i.path)) byFile.set(i.path, []);
      byFile.get(i.path)!.push(row(i));
    }
    const edited = [...(await editedPaths(themeId))].filter((p) => HARDCODED_DIRS.test(p)).sort();
    return {
      ok: true,
      data: { total: items.length, files: [...byFile].map(([path, its]) => ({ path, items: its })), edited, localePath },
    };
  } catch (e) {
    return { ok: false, error: errorOf(e) };
  }
}

// ---- preview ------------------------------------------------------------------------------

type Plan = {
  themeId: string;
  files: Record<string, string>;
  localePath: string;
  byFile: Map<string, HardItem[]>;
  /** Files whose items no longer match the stored file (edited meanwhile). */
  stale: string[];
};

async function plan(ids: string[], pick?: string | null): Promise<Plan> {
  const { themeId, files, localePath, existing } = await load(pick);
  const want = new Set((Array.isArray(ids) ? ids : []).map(String).slice(0, MAX_ITEMS));
  const all = scanHardcoded(files, existing);
  const found = new Set(all.map((i) => i.id));
  const byFile = new Map<string, HardItem[]>();
  for (const i of all) {
    if (!want.has(i.id)) continue;
    if (!byFile.has(i.path)) byFile.set(i.path, []);
    byFile.get(i.path)!.push(i);
  }
  const stale = [...new Set([...want].filter((id) => !found.has(id)).map((id) => id.slice(0, id.lastIndexOf("@"))))];
  return { themeId, files, localePath, byFile, stale };
}

export type HardPreview = {
  files: { path: string; count: number; diff: ReturnType<typeof lineDiff> }[];
  keys: { key: string; text: string }[];
  localePath: string;
  stale: string[];
};

export async function previewHardcoded(ids: string[], pick?: string | null): Promise<R<HardPreview>> {
  await requireAdmin("online_store");
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
  try {
    const p = await plan(ids, pick);
    const out: HardPreview = { files: [], keys: [], localePath: p.localePath, stale: p.stale };
    const keys = new Map<string, string>();
    for (const [path, items] of p.byFile) {
      const after = applyHardcoded(p.files[path], items);
      out.files.push({ path, count: items.length, diff: lineDiff(p.files[path], after).slice(0, 400) });
      for (const i of items) keys.set(i.key, i.text);
    }
    out.keys = [...keys].map(([key, text]) => ({ key, text }));
    return { ok: true, data: out };
  } catch (e) {
    return { ok: false, error: errorOf(e) };
  }
}

// ---- apply ------------------------------------------------------------------------------

export type HardApply = {
  applied: { path: string; count: number }[];
  /** Not written: parse (the new Liquid does not parse), render (the page
   *  breaks with it), stale (the file changed since the scan). */
  skipped: { path: string; reason: "parse" | "render" | "stale"; detail?: string }[];
  /** Written, then put back: the page broke after the write. */
  rolledBack: string[];
  keys: number;
};

const newFailures = (before: string[], after: string[]) => after.filter((m) => !before.includes(m));

export async function applyHardcodedText(ids: string[], pick?: string | null): Promise<R<HardApply>> {
  const who = await requireWrite("online_store");
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
  try {
    const p = await plan(ids, pick);
    const result: HardApply = { applied: [], skipped: p.stale.map((path) => ({ path, reason: "stale" as const })), rolledBack: [], keys: 0 };
    if (!p.byFile.size) return { ok: true, data: result };

    // 1. The new content of every file, and the Liquid parse check.
    const next = new Map<string, string>();
    for (const [path, items] of p.byFile) {
      try {
        next.set(path, applyHardcoded(p.files[path], items));
      } catch (e) {
        result.skipped.push({ path, reason: "stale", detail: errorOf(e) });
      }
    }
    const parseErrors = await liquidParseErrors(p.themeId, Object.fromEntries(next));
    for (const [path, detail] of Object.entries(parseErrors)) {
      next.delete(path);
      result.skipped.push({ path, reason: "parse", detail });
    }
    const localeFor = (paths: string[]) => {
      const entries: Record<string, string> = {};
      for (const path of paths) for (const i of p.byFile.get(path) ?? []) entries[i.key] = i.text;
      return addLocaleKeys(p.files[p.localePath] ?? "", entries);
    };

    // 2. Render with the changes unsaved: a file that breaks the page is dropped.
    const baseline = await themeRenderFailures(p.themeId);
    const overrides = () => ({ ...Object.fromEntries(next), [p.localePath]: localeFor([...next.keys()]) });
    if (next.size && newFailures(baseline, await themeRenderFailures(p.themeId, { overrides: overrides() })).length) {
      for (const path of [...next.keys()]) {
        const one = { [path]: next.get(path)!, [p.localePath]: localeFor([path]) };
        const broke = newFailures(baseline, await themeRenderFailures(p.themeId, { overrides: one }));
        if (broke.length) {
          next.delete(path);
          result.skipped.push({ path, reason: "render", detail: broke.join("; ") });
        }
      }
    }
    if (!next.size) return { ok: true, data: result };

    // 3. Write: the locale file first (extra keys are harmless), then the Liquid.
    const prefix = await themePrefix(p.themeId);
    const writes: { path: string; previous: string; w: WriteResult }[] = [];
    const localeText = localeFor([...next.keys()]);
    writes.push({ path: p.localePath, previous: p.files[p.localePath] ?? "", w: await writeThemeFile(p.themeId, p.localePath, localeText, prefix) });
    for (const [path, content] of next) {
      writes.push({ path, previous: p.files[path], w: await writeThemeFile(p.themeId, path, content, prefix) });
    }
    await purgeThemeBundle(p.themeId);

    // 4. Render again from storage; anything new broken → every Liquid write put back.
    const after = newFailures(baseline, await themeRenderFailures(p.themeId, { fresh: true }));
    if (after.length) {
      for (const w of writes.slice(1).reverse()) {
        await undoThemeWrite(p.themeId, w.path, w.previous, w.w, prefix);
        result.rolledBack.push(w.path);
      }
      await purgeThemeBundle(p.themeId);
    } else {
      for (const path of next.keys()) result.applied.push({ path, count: p.byFile.get(path)!.length });
      result.keys = new Set([...next.keys()].flatMap((path) => p.byFile.get(path)!.map((i) => i.key))).size;
    }

    // 5. The new keys join the theme's translatable text.
    await rescanThemeQuietly(p.themeId);
    invalidateThemeTranslations();
    await writeAudit({
      action: "translations.hardcoded_apply",
      subject: p.themeId,
      summary: `Hardcoded text made translatable: ${result.applied.reduce((n, a) => n + a.count, 0)} text(s) in ${result.applied.length} file(s)` +
        (result.skipped.length ? `, ${result.skipped.length} skipped` : "") +
        (result.rolledBack.length ? `, ${result.rolledBack.length} rolled back` : ""),
      meta: { theme_id: p.themeId, by: who, ...result, localePath: p.localePath },
    });
    return { ok: true, data: result };
  } catch (e) {
    return { ok: false, error: errorOf(e) };
  }
}

// ---- revert ------------------------------------------------------------------------------

/** Put one Liquid file back exactly as uploaded (the keys added to the locale
 *  file stay: unused keys are harmless, and other files may use them). */
export async function revertHardcodedFile(path: string, pick?: string | null): Promise<R<{ path: string }>> {
  await requireWrite("online_store");
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
  const clean = String(path ?? "");
  if (!HARDCODED_DIRS.test(clean)) return { ok: false, error: "bad_path" };
  try {
    const themeId = await resolveThemeId(pick);
    if (!themeId) return { ok: false, error: "no_theme" };
    const r = await revertThemeFile(themeId, clean);
    if (!r.ok) return { ok: false, error: r.error };
    await rescanThemeQuietly(themeId);
    invalidateThemeTranslations();
    await writeAudit({
      action: "translations.hardcoded_revert",
      subject: clean,
      summary: `Theme file ${clean} put back as uploaded`,
      meta: { theme_id: themeId, path: clean },
    });
    return { ok: true, data: { path: clean } };
  } catch (e) {
    return { ok: false, error: errorOf(e) };
  }
}
