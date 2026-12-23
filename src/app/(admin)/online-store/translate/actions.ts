"use server";

import { requireAdmin, requireWrite } from "@/lib/admin-guard";
import { readAiConfig } from "@/lib/ai";
import { writeAudit } from "@/lib/audit";
import { getServerSupabase, isSupabaseConfigured } from "@/lib/supabase/server";
import { getPublishedThemeId, loadThemeFiles } from "@/lib/theme-render-service";
import { listThemeChoices, resolveThemeId, type ThemeChoice } from "@/lib/theme-pick";
import {
  MENU_ITEM,
  MigrationMissing,
  SHOP_TEXT,
  THEME_KEY,
  THEME_SETTING,
  ensureGlossarySeed,
  invalidateThemeTranslations,
  isMissingTable,
  readStoreLanguages,
  supabaseRepo,
  themeAi,
  themeSourceLanguage,
} from "@/lib/theme-i18n-server";
import { rescanTheme } from "@/lib/theme-scan";
import { policySourceLanguage } from "@/lib/shop-policies-server";
import { readSweepRow, writeSweepRow } from "@/lib/translation-sweep-server";
import {
  MAX_THEME_DAILY_CAP,
  THEME_CAP_ROW,
  THEME_CAP_STATUS_ROW,
  approveTranslations,
  defaultLanguage,
  SHOP_POLICY,
  aiMaySend,
  autoTranslateTheme,
  cleanThemeCap,
  cleanThemeCapStatus,
  estimateCost,
  filterStrings,
  languageName,
  progressOf,
  saveHumanTranslation,
  slugLineage,
  themeLineage,
  themeStrings,
  translateTexts,
  validLanguageCode,
  type LanguageRow,
  type Res,
  type SourceRow,
  type StringFilter,
  type StringItem,
} from "@/lib/theme-i18n";

/**
 * Translate & Adapt, phase 1: the theme's own text (its locale keys) in every
 * store language. Every action starts with requireAdmin() and every write is
 * recorded in admin_audit.
 */

type R<T> = { ok: true; data: T } | { ok: false; error: string };

const errorOf = (e: unknown): string =>
  e instanceof MigrationMissing ? "migration_missing" : isMissingTable(e as { message?: string }) ? "migration_missing" : (e as Error)?.message || String(e);

/** Strings auto-translated per request; the screen asks again for the next ones. */
const PER_REQUEST = 80;

type ThemeInfo = { id: string; name: string; lineage: string | null; suggested: string; sourceLanguage: string; published: boolean };

/** The theme being translated: `themeId` (the theme picker), else the published one. */
async function currentTheme(themeId?: string | null): Promise<ThemeInfo | null> {
  const id = await resolveThemeId(themeId);
  if (!id) return null;
  const sb = getServerSupabase();
  const { data, error } = await sb.from("themes").select("id, name, lineage").eq("id", id).maybeSingle();
  if (error && !isMissingTable(error)) throw new Error(error.message);
  let row = data as { id: string; name: string; lineage?: string | null } | null;
  if (!row) {
    // themes.lineage missing (no 0096): read what is there.
    const { data: plain } = await sb.from("themes").select("id, name").eq("id", id).maybeSingle();
    row = plain as { id: string; name: string } | null;
  }
  if (!row) return null;
  const files = await loadThemeFiles(id);
  return {
    id,
    published: id === (await getPublishedThemeId()),
    name: String(row.name ?? ""),
    lineage: (row.lineage as string | null) ?? null,
    suggested: files ? themeLineage(files, String(row.name ?? "")) : slugLineage(String(row.name ?? "theme")),
    sourceLanguage: files ? themeSourceLanguage(files) : "en",
  };
}

async function requireLineage(themeId?: string | null): Promise<{ theme: ThemeInfo; lineage: string }> {
  const theme = await currentTheme(themeId);
  if (!theme) throw new Error("no_theme");
  if (!theme.lineage) throw new Error("not_scanned");
  return { theme, lineage: theme.lineage };
}

/** What the screen translates: the theme's locale keys, its text settings,
 *  the navigation menus, the shop's name and description, and the store's
 *  policies (Settings > Policies, written in the store's default language). */
export type Kind = "keys" | "settings" | "menus" | "shop" | "policies";
const KINDS: Kind[] = ["keys", "settings", "menus", "shop", "policies"];
const kindOf = (k: unknown): Kind => (KINDS.includes(k as Kind) ? (k as Kind) : "keys");

async function resFor(kind: Kind, themeId?: string | null): Promise<Res> {
  if (kind === "menus") return { type: MENU_ITEM, id: "" };
  if (kind === "shop") return { type: SHOP_TEXT, id: "" };
  if (kind === "policies") return { type: SHOP_POLICY, id: "" };
  const { lineage } = await requireLineage(themeId);
  return { type: kind === "settings" ? THEME_SETTING : THEME_KEY, id: lineage };
}

async function capState(now = new Date()) {
  const cfg = cleanThemeCap(await readSweepRow(THEME_CAP_ROW).catch(() => null));
  const st = cleanThemeCapStatus(await readSweepRow(THEME_CAP_STATUS_ROW).catch(() => null), now);
  return { daily_cap: cfg.daily_cap, usedToday: st.strings, left: Math.max(0, cfg.daily_cap - st.strings), day: st.day };
}

// ---- the overview --------------------------------------------------------------------

export type TargetLanguage = {
  code: string;
  name: string;
  endonym: string;
  published: boolean;
  progress: ReturnType<typeof progressOf> | null;
  /** Progress of each kind (null: not scanned yet / no 0096). */
  kinds: Record<Kind, ReturnType<typeof progressOf> | null>;
};

export type TranslateOverview = {
  migration: boolean;
  languagesFromTable: boolean;
  languages: LanguageRow[];
  theme: ThemeInfo | null;
  /** Every theme of the store (the theme picker), the published one first. */
  themes: ThemeChoice[];
  /** The language the policies are written in (the store's default). */
  policyLanguage: string;
  lineages: string[];
  targets: TargetLanguage[];
  ai: { enabled: boolean; provider: "anthropic" | "openai" };
  cap: { daily_cap: number; usedToday: number; max: number };
};

export async function getTranslateOverview(themeId?: string | null): Promise<R<TranslateOverview>> {
  await requireAdmin("online_store");
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
  try {
    const { rows: languages, fromTable } = await readStoreLanguages();
    const theme = await currentTheme(themeId);
    const themes = await listThemeChoices();
    const sb = getServerSupabase();
    let migration = true;
    let lineages: string[] = [];
    {
      const { data, error } = await sb.from("themes").select("lineage").not("lineage", "is", null);
      if (error) migration = !isMissingTable(error);
      else lineages = [...new Set((data ?? []).map((r) => String(r.lineage)))].sort();
      const probe = await sb.from("translation_sources").select("id").limit(1);
      if (probe.error && isMissingTable(probe.error)) migration = false;
    }
    const repo = supabaseRepo();
    const targets: TargetLanguage[] = [];
    const policySource = await policySourceLanguage();
    // Nothing is translated into the language it is written in: the theme's
    // own (with a theme), else the store's default (the catalogue's language).
    const sourceOf = theme?.sourceLanguage ?? defaultLanguage(languages);
    for (const l of languages) {
      if (l.code === sourceOf) continue;
      const n = languageName(l.code);
      const kinds: TargetLanguage["kinds"] = { keys: null, settings: null, menus: null, shop: null, policies: null };
      if (migration) {
        if (theme?.lineage) {
          kinds.keys = progressOf(await themeStrings(repo, theme.lineage, l.code));
          kinds.settings = progressOf(await themeStrings(repo, { type: THEME_SETTING, id: theme.lineage }, l.code));
        }
        kinds.menus = progressOf(await themeStrings(repo, { type: MENU_ITEM, id: "" }, l.code));
        kinds.shop = progressOf(await themeStrings(repo, { type: SHOP_TEXT, id: "" }, l.code));
        // The policies are written in the store's default language: nothing to translate into it.
        if (l.code !== policySource) kinds.policies = progressOf(await themeStrings(repo, { type: SHOP_POLICY, id: "" }, l.code));
      }
      targets.push({ code: l.code, name: n.name, endonym: n.endonym, published: l.published, progress: kinds.keys, kinds });
    }
    const [aiFn, cfg, cap] = await Promise.all([themeAi(), readAiConfig().catch(() => ({ provider: "anthropic" as const })), capState()]);
    return {
      ok: true,
      data: {
        migration,
        languagesFromTable: fromTable,
        languages,
        theme,
        themes,
        policyLanguage: policySource,
        lineages,
        targets,
        ai: { enabled: Boolean(aiFn), provider: cfg.provider === "openai" ? "openai" : "anthropic" },
        cap: { daily_cap: cap.daily_cap, usedToday: cap.usedToday, max: MAX_THEME_DAILY_CAP },
      },
    };
  } catch (e) {
    return { ok: false, error: errorOf(e) };
  }
}

// ---- the list -------------------------------------------------------------------------

export type StringPage = { items: StringItem[]; total: number; progress: ReturnType<typeof progressOf> };

export async function listThemeStrings(
  locale: string,
  filter: StringFilter,
  search: string,
  offset: number,
  limit: number,
  kind: Kind = "keys",
  themeId?: string | null,
): Promise<R<StringPage>> {
  await requireAdmin("online_store");
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
  if (!validLanguageCode(locale)) return { ok: false, error: "bad_language" };
  try {
    const all = await themeStrings(supabaseRepo(), await resFor(kindOf(kind), themeId), locale);
    const hits = filterStrings(all, filter, String(search ?? "").slice(0, 200));
    const from = Math.max(0, Math.floor(offset) || 0);
    const n = Math.min(200, Math.max(1, Math.floor(limit) || 50));
    return { ok: true, data: { items: hits.slice(from, from + n), total: hits.length, progress: progressOf(all) } };
  } catch (e) {
    return { ok: false, error: errorOf(e) };
  }
}

// ---- one string by hand ---------------------------------------------------------------

export async function saveThemeString(locale: string, sourceId: string, value: string, kind: Kind = "keys", themeId?: string | null): Promise<R<{ status: string }>> {
  const who = await requireWrite("online_store");
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
  if (!validLanguageCode(locale)) return { ok: false, error: "bad_language" };
  try {
    const res = await resFor(kindOf(kind), themeId);
    const lineage = res.id;
    const { data, error } = await getServerSupabase()
      .from("translation_sources")
      .select("id, resource_type, resource_id, field, source_text, source_hash, removed_at")
      .eq("id", sourceId)
      .maybeSingle();
    if (error) throw error;
    const source = data as SourceRow | null;
    if (!source || source.resource_type !== res.type || source.resource_id !== res.id) return { ok: false, error: "not_found" };
    const repo = supabaseRepo();
    const before = (await repo.listTranslations(res.type, res.id, locale)).find((t) => t.source_id === sourceId)?.value ?? null;
    const r = await saveHumanTranslation(repo, source, locale, String(value ?? ""), who);
    if (!r.ok) return { ok: false, error: `rejected_${r.reason}` };
    invalidateThemeTranslations();
    await writeAudit({
      action: "translations.theme_save",
      subject: source.field,
      summary: `Theme text "${source.field}" in ${locale} saved by hand`,
      before: before === null ? null : { value: before },
      after: { value: String(value).trim() },
      meta: { lineage, kind: res.type, locale, source_id: sourceId },
    });
    return { ok: true, data: { status: "reviewed" } };
  } catch (e) {
    return { ok: false, error: errorOf(e) };
  }
}

export async function approveThemeStrings(locale: string, ids: string[], kind: Kind = "keys", themeId?: string | null): Promise<R<{ approved: number }>> {
  const who = await requireWrite("online_store");
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
  if (!validLanguageCode(locale)) return { ok: false, error: "bad_language" };
  try {
    const res = await resFor(kindOf(kind), themeId);
    const lineage = res.id;
    const list = (Array.isArray(ids) ? ids : []).map(String).slice(0, 5000);
    const approved = await approveTranslations(supabaseRepo(), res, locale, list, who);
    if (approved) {
      invalidateThemeTranslations();
      await writeAudit({
        action: "translations.theme_approve",
        subject: lineage,
        summary: `${approved} theme text translation(s) in ${locale} approved`,
        meta: { lineage, kind: res.type, locale, count: approved },
      });
    }
    return { ok: true, data: { approved } };
  } catch (e) {
    return { ok: false, error: errorOf(e) };
  }
}

// ---- auto-translate ------------------------------------------------------------------------

export type AutoPick = { ids: string[] } | { missing: true };

function pickOf(p: AutoPick): AutoPick {
  return p && "ids" in p && Array.isArray(p.ids) ? { ids: p.ids.map(String).slice(0, 5000) } : { missing: true };
}

/** Which strings a pick would send: the missing ones, and outdated ones still
 *  exactly as the AI wrote them and never reviewed (aiMaySend, as autoTranslateTheme). */
function chosenFor(items: StringItem[], pick: AutoPick): StringItem[] {
  const want = "ids" in pick ? new Set(pick.ids) : null;
  return items.filter((i) => (want ? want.has(i.id) : i.status === "missing") && aiMaySend(i));
}

export type AutoEstimate = {
  strings: number;
  words: number;
  fromMemory: number;
  toAi: number;
  requests: number;
  usd: number;
  provider: "anthropic" | "openai";
  capLeft: number;
  aiEnabled: boolean;
};

export async function estimateThemeAuto(locale: string, pick: AutoPick, kind: Kind = "keys", themeId?: string | null): Promise<R<AutoEstimate>> {
  await requireAdmin("online_store");
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
  if (!validLanguageCode(locale)) return { ok: false, error: "bad_language" };
  try {
    const res = await resFor(kindOf(kind), themeId);
    const repo = supabaseRepo();
    const chosen = chosenFor(await themeStrings(repo, res, locale), pickOf(pick));
    const texts = chosen.map((i) => i.source);
    // The memory answers for free: only what it doesn't know costs an AI call.
    const mem = await translateTexts(texts, locale, {
      ai: null,
      memoryGet: (l, h) => repo.memoryGet(l, h),
      memoryPut: async () => {},
      glossary: [],
    });
    const known = new Set(mem.done.map((d) => d.text));
    const aiTexts = [...new Set(texts.filter((t) => !known.has(t)))];
    const cfg = await readAiConfig().catch(() => ({ provider: "anthropic" as const }));
    const provider = cfg.provider === "openai" ? "openai" : "anthropic";
    const cost = estimateCost(aiTexts, provider);
    const cap = await capState();
    return {
      ok: true,
      data: {
        strings: chosen.length,
        words: estimateCost(texts, provider).words,
        fromMemory: chosen.filter((i) => known.has(i.source)).length,
        toAi: aiTexts.length,
        requests: cost.requests,
        usd: cost.usd,
        provider,
        capLeft: cap.left,
        aiEnabled: Boolean(await themeAi()),
      },
    };
  } catch (e) {
    return { ok: false, error: errorOf(e) };
  }
}

export type AutoRun = Awaited<ReturnType<typeof autoTranslateTheme>> & { remaining: number; capLeft: number; aiOff: boolean };

/**
 * One round of auto-translation: up to PER_REQUEST strings (the screen asks
 * again until nothing is left), memory first, within today's cap. Rejected
 * AI answers are reported and nothing is written for them.
 */
export async function runThemeAuto(locale: string, pick: AutoPick, kind: Kind = "keys", themeId?: string | null): Promise<R<AutoRun>> {
  const who = await requireWrite("online_store");
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
  if (!validLanguageCode(locale)) return { ok: false, error: "bad_language" };
  try {
    const res = await resFor(kindOf(kind), themeId);
    const lineage = res.id;
    const now = new Date();
    const cap = await capState(now);
    if (cap.left <= 0) return { ok: false, error: "cap_reached" };
    const ai = await themeAi();
    const repo = supabaseRepo();
    // The Arabic glossary starts with the cart and checkout terms (once).
    await ensureGlossarySeed().catch(() => {});
    const from = res.type === SHOP_POLICY ? await policySourceLanguage() : "en";
    const r = await autoTranslateTheme(repo, ai, res, locale, pickOf(pick), Math.min(PER_REQUEST, cap.left), who, from);
    const used = cap.usedToday + r.aiStrings;
    if (r.aiStrings) await writeSweepRow(THEME_CAP_STATUS_ROW, { day: cap.day, strings: used });
    if (r.translated) invalidateThemeTranslations();
    if (r.translated || r.rejected.length) {
      await writeAudit({
        action: "translations.theme_auto",
        subject: lineage,
        summary: `${r.translated} theme text(s) auto-translated into ${locale} (${r.fromMemory} from memory, ${r.fromAi} by AI, ${r.rejected.length} rejected)`,
        meta: { lineage, kind: res.type, locale, translated: r.translated, fromMemory: r.fromMemory, fromAi: r.fromAi, rejected: r.rejected.length, aiCalls: r.aiCalls },
      });
    }
    const after = chosenFor(await themeStrings(repo, res, locale), pickOf(pick));
    // A string the AI answered badly stays missing: don't count it as work left this round.
    const rejectedIds = new Set(r.rejected.map((x) => x.id));
    return {
      ok: true,
      data: {
        ...r,
        remaining: after.filter((i) => !rejectedIds.has(i.id)).length,
        capLeft: Math.max(0, cap.daily_cap - used),
        aiOff: !ai,
      },
    };
  } catch (e) {
    return { ok: false, error: errorOf(e) };
  }
}

export async function saveThemeCap(cap: number): Promise<R<{ daily_cap: number }>> {
  await requireWrite("online_store");
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
  const n = Math.floor(Number(cap));
  if (!(n >= 1 && n <= MAX_THEME_DAILY_CAP)) return { ok: false, error: "bad_cap" };
  try {
    const before = cleanThemeCap(await readSweepRow(THEME_CAP_ROW).catch(() => null));
    await writeSweepRow(THEME_CAP_ROW, { daily_cap: n });
    await writeAudit({
      action: "translations.theme_cap",
      summary: `Theme text daily cap ${before.daily_cap} → ${n}`,
      before,
      after: { daily_cap: n },
    });
    return { ok: true, data: { daily_cap: n } };
  } catch (e) {
    return { ok: false, error: errorOf(e) };
  }
}

// ---- the theme ------------------------------------------------------------------------

export async function rescanCurrentTheme(themeId?: string | null): Promise<R<Awaited<ReturnType<typeof rescanTheme>>>> {
  await requireWrite("online_store");
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
  try {
    const id = await resolveThemeId(themeId);
    if (!id) return { ok: false, error: "no_theme" };
    const r = await rescanTheme(id);
    await writeAudit({
      action: "translations.theme_scan",
      subject: r.lineage,
      summary: `Theme scanned: ${r.total} keys (${r.added} new, ${r.changed} changed, ${r.removed} gone)`,
      meta: { theme_id: id, ...r },
    });
    return { ok: true, data: r };
  } catch (e) {
    return { ok: false, error: errorOf(e) };
  }
}

/** "This theme is a new version of …": move the chosen theme (default: the
 *  live one) to another lineage (an existing one keeps its translations) and
 *  scan it there. */
export async function setThemeLineage(lineage: string, themeId?: string | null): Promise<R<Awaited<ReturnType<typeof rescanTheme>>>> {
  await requireWrite("online_store");
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
  if (!String(lineage ?? "").trim()) return { ok: false, error: "bad_lineage" };
  const clean = slugLineage(String(lineage));
  try {
    const id = await resolveThemeId(themeId);
    if (!id) return { ok: false, error: "no_theme" };
    const sb = getServerSupabase();
    const { data: row, error: readErr } = await sb.from("themes").select("lineage").eq("id", id).maybeSingle();
    if (readErr) throw readErr;
    const { error } = await sb.from("themes").update({ lineage: clean }).eq("id", id);
    if (error) throw error;
    invalidateThemeTranslations();
    const r = await rescanTheme(id);
    await writeAudit({
      action: "translations.theme_lineage",
      subject: clean,
      summary: `Theme set as a version of "${clean}"`,
      before: { lineage: (row?.lineage as string | null) ?? null },
      after: { lineage: clean },
      meta: { theme_id: id },
    });
    return { ok: true, data: r };
  } catch (e) {
    return { ok: false, error: errorOf(e) };
  }
}
