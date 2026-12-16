import "server-only";
import { getServerSupabase, isSupabaseConfigured } from "@/lib/supabase/server";
import { getCatalog, type MenuItemDef } from "@/lib/storefront-data";
import { loadCustomization, loadThemeFiles } from "@/lib/theme-render-service";
import { extractThemeKeys, type LineageKeep } from "@/lib/theme-i18n";
import { scanThemeFiles, scanThemeQuietly, type ScanExtras, type ScanResult } from "@/lib/theme-i18n-server";
import { extractSettingTexts, translatableSettingText } from "@/lib/theme-settings-text";
import { loadPolicies, registerPolicies } from "@/lib/shop-policies-server";

/**
 * Register a theme's translatable text (Translate & Adapt) after the theme's
 * files changed: an upload, a publish, a code-editor save or revert, a
 * customizer save, or the "Re-scan theme" button. Kept apart from
 * theme-i18n-server, which the renderer imports, so the renderer and the
 * scanner don't import each other.
 *
 * Phase 1: the locale keys. Phase 2 adds the text settings (sections, blocks,
 * global settings, with the merchant's customizer overrides), the navigation
 * menus' titles, and the shop's name and description.
 */

/** Files whose change can change what is registered. */
export const scanAffects = (path: string): boolean =>
  /^locales\//i.test(path) ||
  /^config\/settings_(schema|data)\.json$/i.test(path) ||
  /^templates\/[^/]+\.json$/i.test(path) ||
  /^sections\/[^/]+\.(json|liquid)$/i.test(path);

async function themeName(themeId: string): Promise<string> {
  try {
    const { data } = await getServerSupabase().from("themes").select("name").eq("id", themeId).maybeSingle();
    return String(data?.name ?? "theme");
  } catch {
    return "theme";
  }
}

/** Menu item titles, field "<menu> › <title>" (a title shared within a menu is one text). */
export function menuTexts(menus: { handle: string; items: MenuItemDef[] }[]): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (handle: string, items: MenuItemDef[]) => {
    for (const i of items) {
      const t = String(i.title ?? "").trim();
      if (translatableSettingText(t)) out[`${handle} › ${t}`.slice(0, 300)] = t;
      walk(handle, i.children ?? []);
    }
  };
  for (const m of menus) walk(m.handle, m.items);
  // The renderer's own menu while none is built in Navigation.
  if (!menus.length) {
    out["main-menu › Home"] = "Home";
    out["main-menu › Shop all"] = "Shop all";
  }
  return out;
}

/**
 * The fields of every OTHER theme of the lineage (the published one while a
 * draft is scanned, and the other way round), each from its own latest files
 * and customizer settings: a field is removed only when no theme of the
 * lineage has it. A sibling that can't be read turns removal off for that part
 * instead of guessing (a sibling always has Liquid files: only their scan
 * gives a theme a lineage).
 */
export function lineageKeep(themeId: string): (lineage: string) => Promise<{ keys: LineageKeep; settings: LineageKeep }> {
  return async (lineage) => {
    const { data, error } = await getServerSupabase().from("themes").select("id").eq("lineage", lineage).neq("id", themeId);
    if (error) throw new Error(error.message);
    const keys: LineageKeep = { also: {} };
    const settings: LineageKeep = { also: {} };
    for (const row of data ?? []) {
      const id = String(row.id);
      let files: Record<string, string> | null = null;
      try {
        files = await loadThemeFiles(id);
      } catch (e) {
        console.error("[theme-scan] sibling files:", (e as Error).message);
      }
      if (!files) {
        keys.noRemove = settings.noRemove = true;
        continue;
      }
      Object.assign(keys.also!, extractThemeKeys(files).keys);
      try {
        Object.assign(settings.also!, extractSettingTexts(files, await loadCustomization(id)));
      } catch (e) {
        console.error("[theme-scan] sibling settings:", (e as Error).message);
        settings.noRemove = true;
      }
    }
    return { keys, settings };
  };
}

/** The phase-2 extras for one theme. Never throws: a part that can't be read is left out. */
async function scanExtras(themeId: string, files: Record<string, string>): Promise<ScanExtras> {
  const extras: ScanExtras = { lineageKeep: lineageKeep(themeId) };
  try {
    extras.settings = extractSettingTexts(files, await loadCustomization(themeId));
  } catch (e) {
    console.error("[theme-scan] settings:", (e as Error).message);
  }
  try {
    const catalog = await getCatalog("");
    extras.menus = menuTexts(catalog.menus);
    const shop: Record<string, string> = {};
    if (translatableSettingText(catalog.shop.name) && catalog.shop.name !== "Store") shop.name = catalog.shop.name;
    if (translatableSettingText(catalog.shop.description)) shop.description = catalog.shop.description;
    extras.shop = shop;
  } catch (e) {
    console.error("[theme-scan] store text:", (e as Error).message);
  }
  return extras;
}

/** For the hooks: never fails the upload/publish/save that called it. */
export async function rescanThemeQuietly(themeId: string, uploadName?: string, fresh = true): Promise<ScanResult | null> {
  if (!isSupabaseConfigured()) return null;
  try {
    // fresh: the files just changed. A customizer save changes no file, so
    // the cached files are fine there.
    const files = await loadThemeFiles(themeId, fresh);
    if (!files) return null;
    const r = await scanThemeQuietly(themeId, files, uploadName ?? (await themeName(themeId)), await scanExtras(themeId, files));
    await registerPolicies(await loadPolicies());
    return r;
  } catch (e) {
    console.error("[theme-scan]", (e as Error).message);
    return null;
  }
}

/** For the button: errors are the caller's to show (migration_missing, not_liquid). */
export async function rescanTheme(themeId: string): Promise<ScanResult> {
  const files = await loadThemeFiles(themeId, true);
  if (!files) throw new Error("not_liquid");
  const r = await scanThemeFiles(themeId, files, await themeName(themeId), await scanExtras(themeId, files));
  // The store's policies too (Settings > Policies): ones typed before they were translatable get registered here.
  await registerPolicies(await loadPolicies());
  return r;
}
