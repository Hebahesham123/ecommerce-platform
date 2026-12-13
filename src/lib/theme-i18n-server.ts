import "server-only";
import { aiComplete, aiEnabled } from "@/lib/ai";
import { getServerSupabase, isSupabaseConfigured } from "@/lib/supabase/server";
import {
  FALLBACK_LANGUAGES,
  THEME_KEY,
  cleanLanguages,
  defaultLocaleFile,
  extractThemeKeys,
  registerThemeKeys,
  themeLineage,
  translationMap,
  type AiCall,
  type FileMap,
  type GlossaryRow,
  type I18nRepo,
  type LanguageRow,
  type MemoryRow,
  type NewSource,
  type SourceRow,
  type TranslationRow,
} from "@/lib/theme-i18n";

/**
 * The database side of Translate & Adapt (phase 1). Every read here survives
 * 0095/0096 not being applied yet: languages fall back to English + Arabic,
 * stored theme translations to none, so the storefront renders exactly as
 * before. Writes report `migration_missing` instead.
 */

type DbError = { code?: string; message?: string } | null | undefined;

/** The table (or column) isn't there: the migration hasn't been applied. */
export function isMissingTable(e: DbError): boolean {
  if (!e) return false;
  return (
    e.code === "42P01" ||
    e.code === "PGRST205" ||
    e.code === "42703" ||
    /relation .* does not exist|could not find the table|column .* does not exist|could not find the .* column/i.test(e.message ?? "")
  );
}

export class MigrationMissing extends Error {
  constructor() {
    super("migration_missing");
  }
}

function fail(e: DbError): never {
  if (isMissingTable(e)) throw new MigrationMissing();
  throw new Error(e?.message || "db_error");
}

/** PostgREST answers at most 1000 rows (db-max-rows); read page by page. */
const PAGE = 1000;

// ---- the repo ---------------------------------------------------------------------

export function supabaseRepo(): I18nRepo {
  const sb = getServerSupabase();
  return {
    async listSources(resourceType, resourceId) {
      const out: SourceRow[] = [];
      for (let from = 0; ; from += PAGE) {
        const { data, error } = await sb
          .from("translation_sources")
          .select("id, resource_type, resource_id, field, source_text, source_hash, removed_at")
          .eq("resource_type", resourceType)
          .eq("resource_id", resourceId)
          .order("field")
          .range(from, from + PAGE - 1);
        if (error) fail(error);
        out.push(...((data ?? []) as SourceRow[]));
        if (!data || data.length < PAGE) break;
      }
      return out;
    },
    async upsertSources(rows: NewSource[]) {
      for (let i = 0; i < rows.length; i += 500) {
        const { error } = await sb
          .from("translation_sources")
          .upsert(rows.slice(i, i + 500), { onConflict: "resource_type,resource_id,field" });
        if (error) fail(error);
      }
    },
    async markRemoved(ids, at) {
      for (let i = 0; i < ids.length; i += 200) {
        const { error } = await sb.from("translation_sources").update({ removed_at: at }).in("id", ids.slice(i, i + 200));
        if (error) fail(error);
      }
    },
    async listTranslations(resourceType, resourceId, locale) {
      const out: TranslationRow[] = [];
      for (let from = 0; ; from += PAGE) {
        const { data, error } = await sb
          .from("content_translations")
          .select("source_id, locale, value, source_hash, ai_hash, status, updated_by, translation_sources!inner(resource_type, resource_id)")
          .eq("locale", locale)
          .eq("translation_sources.resource_type", resourceType)
          .eq("translation_sources.resource_id", resourceId)
          .order("source_id")
          .range(from, from + PAGE - 1);
        if (error) fail(error);
        for (const r of (data ?? []) as Record<string, unknown>[]) {
          out.push({
            source_id: String(r.source_id),
            locale: String(r.locale),
            value: String(r.value ?? ""),
            source_hash: String(r.source_hash ?? ""),
            ai_hash: (r.ai_hash as string | null) ?? null,
            status: r.status === "reviewed" ? "reviewed" : "machine",
            updated_by: (r.updated_by as string | null) ?? null,
          });
        }
        if (!data || data.length < PAGE) break;
      }
      return out;
    },
    async saveTranslations(rows) {
      for (let i = 0; i < rows.length; i += 500) {
        const { error } = await sb.from("content_translations").upsert(
          rows.slice(i, i + 500).map((r) => ({
            source_id: r.source_id,
            locale: r.locale,
            value: r.value,
            source_hash: r.source_hash,
            ai_hash: r.ai_hash,
            status: r.status,
            updated_by: r.updated_by ?? null,
          })),
          { onConflict: "source_id,locale" },
        );
        if (error) fail(error);
      }
    },
    async memoryGet(locale, hashes) {
      const out: MemoryRow[] = [];
      for (let i = 0; i < hashes.length; i += 200) {
        const { data, error } = await sb
          .from("translation_memory")
          .select("locale, source_hash, source_text, value, origin")
          .eq("locale", locale)
          .in("source_hash", hashes.slice(i, i + 200));
        if (error) fail(error);
        out.push(...((data ?? []) as MemoryRow[]));
      }
      return out;
    },
    async memoryPut(rows) {
      // A person's translation is never replaced by the AI's in the memory.
      const ai = rows.filter((r) => r.origin === "ai");
      const human = rows.filter((r) => r.origin === "human");
      if (human.length) {
        const { error } = await sb.from("translation_memory").upsert(human, { onConflict: "locale,source_hash" });
        if (error) fail(error);
      }
      if (ai.length) {
        const { error } = await sb
          .from("translation_memory")
          .upsert(ai, { onConflict: "locale,source_hash", ignoreDuplicates: true });
        if (error) fail(error);
      }
    },
    async glossary(locale) {
      const { data, error } = await sb.from("translation_glossary").select("term, translation").eq("locale", locale);
      if (error) fail(error);
      return (data ?? []) as GlossaryRow[];
    },
  };
}

// ---- languages ------------------------------------------------------------------

const LANG_TTL_MS = 60_000;

/**
 * The caches below live on globalThis, one set per server process: Next
 * bundles the /shop route and the admin's server actions separately, each
 * with its own copy of this module, so a module-level cache cleared by a save
 * in the dashboard would stay stale on the storefront until it expired.
 */
type Caches = {
  lang: { at: number; rows: LanguageRow[]; fromTable: boolean } | null;
  lineage: Map<string, { at: number; lineage: string | null }>;
  map: Map<string, { at: number; map: Record<string, string> }>;
};
const caches: Caches = ((globalThis as { __themeI18nCaches?: Caches }).__themeI18nCaches ??= {
  lang: null,
  lineage: new Map(),
  map: new Map(),
});

export function invalidateStoreLanguages(): void {
  caches.lang = null;
}

/** The store's languages, cached for a minute. Without 0095: English default + Arabic. */
export async function getStoreLanguages(): Promise<LanguageRow[]> {
  return (await readStoreLanguages()).rows;
}

export async function readStoreLanguages(): Promise<{ rows: LanguageRow[]; fromTable: boolean }> {
  const cached = caches.lang;
  if (cached && Date.now() - cached.at < LANG_TTL_MS) return cached;
  let value: { rows: LanguageRow[]; fromTable: boolean } = { rows: FALLBACK_LANGUAGES.map((l) => ({ ...l })), fromTable: false };
  if (isSupabaseConfigured()) {
    try {
      const { data, error } = await getServerSupabase()
        .from("store_locales")
        .select("code, is_default, published, position")
        .order("position");
      if (!error && data?.length) value = { rows: cleanLanguages(data), fromTable: true };
    } catch {
      /* fall back */
    }
  }
  caches.lang = { at: Date.now(), ...value };
  return value;
}

// ---- the theme's lineage ----------------------------------------------------------


/** The lineage stored for a theme, or null (not scanned yet, or no 0096). */
export async function storedLineage(themeId: string): Promise<string | null> {
  const hit = caches.lineage.get(themeId);
  if (hit && Date.now() - hit.at < LANG_TTL_MS) return hit.lineage;
  let lineage: string | null = null;
  if (isSupabaseConfigured()) {
    try {
      const { data, error } = await getServerSupabase().from("themes").select("lineage").eq("id", themeId).maybeSingle();
      if (!error) lineage = (data?.lineage as string | null) ?? null;
    } catch {
      /* none */
    }
  }
  caches.lineage.set(themeId, { at: Date.now(), lineage });
  return lineage;
}

// ---- what `t` reads ----------------------------------------------------------------

const MAP_TTL_MS = 5 * 60_000;

/** Drop the cached translations (after any save, scan or lineage change). */
export function invalidateThemeTranslations(): void {
  caches.map.clear();
  caches.lineage.clear();
}

/** The language a theme is written in: its default locale file's name ("en"). */
export function themeSourceLanguage(files: FileMap): string {
  const f = defaultLocaleFile(files);
  const m = f?.match(/^locales\/([\w-]+?)(?:\.default)?\.json$/i);
  return (m?.[1] ?? "en").toLowerCase();
}

/**
 * Stored translations of a theme's keys into `language`, flat key → text,
 * cached per (theme, language) for five minutes and cleared on every save.
 * {} when the theme is in that language already, has no lineage yet, or the
 * tables are missing.
 */
export async function themeTranslationsFor(themeId: string, files: FileMap, language: string): Promise<Record<string, string>> {
  if (!isSupabaseConfigured() || !language || language === themeSourceLanguage(files)) return {};
  const lineage = await storedLineage(themeId);
  if (!lineage) return {};
  const key = `${lineage}|${language}`;
  const hit = caches.map.get(key);
  if (hit && Date.now() - hit.at < MAP_TTL_MS) return hit.map;
  let map: Record<string, string> = {};
  try {
    map = await translationMap(supabaseRepo(), lineage, language);
  } catch {
    map = {};
  }
  caches.map.set(key, { at: Date.now(), map });
  return map;
}

// ---- scanning ------------------------------------------------------------------------

export type ScanResult = {
  lineage: string;
  suggested: string;
  file: string | null;
  total: number;
  added: number;
  changed: number;
  restored: number;
  removed: number;
  unchanged: number;
};

/**
 * Register a theme's locale keys. The lineage is the one already stored on the
 * theme (the merchant may have confirmed another), else the theme's own
 * declared name; it is stored on the theme the first time. Throws
 * MigrationMissing without 0096.
 */
export async function scanThemeFiles(themeId: string, files: FileMap, uploadName: string): Promise<ScanResult> {
  const sb = getServerSupabase();
  const suggested = themeLineage(files, uploadName);
  const { data, error } = await sb.from("themes").select("lineage").eq("id", themeId).maybeSingle();
  if (error) fail(error);
  let lineage = (data?.lineage as string | null) ?? null;
  if (!lineage) {
    lineage = suggested;
    const { error: upErr } = await sb.from("themes").update({ lineage }).eq("id", themeId);
    if (upErr) fail(upErr);
  }
  const { file, keys } = extractThemeKeys(files);
  const counts = await registerThemeKeys(supabaseRepo(), lineage, keys, new Date());
  invalidateThemeTranslations();
  return { lineage, suggested, file, ...counts };
}

/** Scan, but never fail the caller (upload, publish and file save call this). */
export async function scanThemeQuietly(themeId: string, files: FileMap | null, uploadName: string): Promise<ScanResult | null> {
  if (!files || !isSupabaseConfigured()) return null;
  try {
    return await scanThemeFiles(themeId, files, uploadName);
  } catch (e) {
    if (!(e instanceof MigrationMissing)) console.error("[theme-i18n] scan failed:", (e as Error).message);
    return null;
  }
}

// ---- the AI ----------------------------------------------------------------------------

/** ai.ts for short strings (the fast model), or null when AI is off. */
export async function themeAi(): Promise<AiCall | null> {
  if (!(await aiEnabled())) return null;
  return (req) => aiComplete({ system: req.system, prompt: req.prompt, maxTokens: req.maxTokens, fast: true, timeoutMs: 60_000 });
}

export { THEME_KEY };
