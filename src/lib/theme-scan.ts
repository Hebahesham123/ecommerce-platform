import "server-only";
import { getServerSupabase, isSupabaseConfigured } from "@/lib/supabase/server";
import { loadThemeFiles } from "@/lib/theme-render-service";
import { scanThemeFiles, scanThemeQuietly, type ScanResult } from "@/lib/theme-i18n-server";

/**
 * Register a theme's translatable keys (Translate & Adapt) after the theme's
 * files changed: an upload, a publish, a code-editor save or revert, or the
 * "Re-scan theme" button. Kept apart from theme-i18n-server, which the
 * renderer imports, so the renderer and the scanner don't import each other.
 */

/** Files whose change can change the keys or the lineage. */
export const scanAffects = (path: string): boolean =>
  /^locales\//i.test(path) || /^config\/settings_schema\.json$/i.test(path);

async function themeName(themeId: string): Promise<string> {
  try {
    const { data } = await getServerSupabase().from("themes").select("name").eq("id", themeId).maybeSingle();
    return String(data?.name ?? "theme");
  } catch {
    return "theme";
  }
}

/** For the hooks: never fails the upload/publish/save that called it. */
export async function rescanThemeQuietly(themeId: string, uploadName?: string): Promise<ScanResult | null> {
  if (!isSupabaseConfigured()) return null;
  try {
    const files = await loadThemeFiles(themeId, true);
    return await scanThemeQuietly(themeId, files, uploadName ?? (await themeName(themeId)));
  } catch (e) {
    console.error("[theme-scan]", (e as Error).message);
    return null;
  }
}

/** For the button: errors are the caller's to show (migration_missing, not_liquid). */
export async function rescanTheme(themeId: string): Promise<ScanResult> {
  const files = await loadThemeFiles(themeId, true);
  if (!files) throw new Error("not_liquid");
  return scanThemeFiles(themeId, files, await themeName(themeId));
}
