"use server";

import JSZip from "jszip";
import { revalidatePath } from "next/cache";
import { requireAdmin, requireWrite } from "@/lib/admin-guard";
import type { ActionResult } from "@/lib/orders";
import type { Brand, ThemeRow } from "@/lib/app-brands";
import { normalizeTheme } from "@/lib/app-theme";
import type { PresetKey } from "@/lib/app-theme-presets";
import {
  buildThemeFile,
  importedThemeName,
  parseThemeFile,
  pickThemeFile,
  themeReadme,
  THEME_FILE_NAME,
  THEME_README_NAME,
} from "@/lib/app-theme-file";
import { asciiFileSlug } from "@/lib/theme-download";
import {
  brandOfTheme,
  createBrand,
  createTheme,
  deleteBrand,
  deleteTheme,
  getThemeById,
  listBrands,
  listThemes,
  publishTheme,
  renameBrand,
  renameTheme,
  setBrandBundleId,
  setDefaultBrand,
} from "@/lib/app-theme-service";

/**
 * The App → Themes screen: the apps, their themes, and what can be done to
 * each.
 *
 * Every one of these guards on requireAdmin() rather than on the button being
 * on screen. A server action is a POST endpoint whose id ships in the public
 * bundle, so a hidden button is not a rule — and "delete this app" is about
 * the most consequential thing on this page.
 *
 * The refusals (the last app, the default app, a live theme) are decided in
 * `@/lib/app-brands` and applied in the service, not here, so the screen and
 * the endpoint can never disagree about what is allowed.
 */

export type AppThemesData = { brands: Brand[]; themes: ThemeRow[] };

export async function loadAppThemes(): Promise<ActionResult<AppThemesData>> {
  await requireAdmin("app");
  try {
    const [brands, themes] = await Promise.all([listBrands(), listThemes(null)]);
    return { ok: true, data: { brands, themes } };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

export async function addBrand(
  name: string,
  preset?: PresetKey | null,
): Promise<ActionResult<{ brandId: string }>> {
  await requireWrite("app");
  const res = await createBrand(name, { preset: preset ?? null });
  if (!res.ok) return res;
  revalidatePath("/app/themes");
  return { ok: true, data: { brandId: res.data.brandId } };
}

export async function renameAppBrand(id: string, name: string): Promise<ActionResult> {
  await requireWrite("app");
  const res = await renameBrand(id, name);
  if (!res.ok) return res;
  revalidatePath("/app/themes");
  return { ok: true, data: undefined };
}

export async function setAppBundleId(id: string, bundleId: string): Promise<ActionResult> {
  await requireWrite("app");
  const res = await setBrandBundleId(id, bundleId);
  if (!res.ok) return res;
  revalidatePath("/app/themes");
  return { ok: true, data: undefined };
}

export async function makeDefaultBrand(id: string): Promise<ActionResult> {
  await requireWrite("app");
  const res = await setDefaultBrand(id);
  if (!res.ok) return res;
  revalidatePath("/app/themes");
  return { ok: true, data: undefined };
}

export async function removeBrand(id: string): Promise<ActionResult> {
  await requireWrite("app");
  const res = await deleteBrand(id);
  if (!res.ok) return res;
  revalidatePath("/app/themes");
  return { ok: true, data: undefined };
}

export async function addTheme(
  appId: string,
  preset?: PresetKey | null,
): Promise<ActionResult<{ themeId: string }>> {
  await requireWrite("app");
  const res = await createTheme(appId, { preset: preset ?? null });
  if (!res.ok) return res;
  revalidatePath("/app/themes");
  return { ok: true, data: { themeId: res.data.themeId } };
}

export async function renameAppTheme(id: string, name: string): Promise<ActionResult> {
  await requireWrite("app");
  const res = await renameTheme(id, name);
  if (!res.ok) return res;
  revalidatePath("/app/themes");
  return { ok: true, data: undefined };
}

export async function publishAppTheme(id: string): Promise<ActionResult> {
  await requireWrite("app");
  const res = await publishTheme(id);
  if (!res.ok) return res;
  revalidatePath("/app/themes");
  revalidatePath("/app/theme");
  return { ok: true, data: undefined };
}

export async function removeAppTheme(id: string): Promise<ActionResult> {
  await requireWrite("app");
  const res = await deleteTheme(id);
  if (!res.ok) return res;
  revalidatePath("/app/themes");
  return { ok: true, data: undefined };
}

// =============================================================================
// Out of the dashboard, and back in
// =============================================================================

/**
 * One theme as a zip she can keep.
 *
 * Base64 through the action rather than a route, which is the opposite of the
 * website side's download — and for a reason, not by accident. A website theme
 * is a folder of files that can run to megabytes of photography; an app theme
 * is some settings and a list of sections, a few kilobytes even for a crowded
 * one. At that size a value is simpler than a stream, and the Code screen's
 * project download already works this way.
 */
export async function exportAppTheme(
  themeId: string,
): Promise<ActionResult<{ name: string; base64: string }>> {
  await requireAdmin("app");
  const id = String(themeId ?? "").trim();
  if (!id) return { ok: false, error: "theme_not_found" };
  try {
    const [theme, rows, brand] = await Promise.all([
      getThemeById(id),
      listThemes(null),
      brandOfTheme(id),
    ]);
    if (!theme) return { ok: false, error: "theme_not_found" };
    const row = rows.find((t) => t.id === id);
    const label = row?.name ?? "Theme";

    const zip = new JSZip();
    zip.file(THEME_FILE_NAME, buildThemeFile(theme, { name: label, app: brand?.name ?? null }));
    zip.file(THEME_README_NAME, themeReadme(label, brand?.name ?? null));
    const base64 = await zip.generateAsync({ type: "base64" });

    /*
     * Named for the app and the theme both: two brands each with a theme
     * called "Default" would otherwise produce two files called
     * default-theme.zip, and the second would land as "default-theme (1).zip"
     * with nothing to say which app it came from.
     *
     * An Arabic name leaves nothing behind, since a file name has to survive
     * being typed at a shell — so a part that reduces to nothing is dropped
     * rather than replaced with a word that says less than silence. Both gone
     * means "app-theme.zip", which is at least true.
     */
    const parts = [asciiFileSlug(brand?.name ?? "", ""), asciiFileSlug(label, "")].filter(Boolean);
    const name = `${[...new Set(parts)].join("-") || "app"}-theme.zip`;
    return { ok: true, data: { name, base64 } };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

/**
 * A theme file, back in as a new draft.
 *
 * Always a new row, never an overwrite: an import is how a wrong edit gets
 * undone, so it must not itself be the thing that loses work. It arrives
 * unpublished for the same reason the Add buttons do — nothing reaches a phone
 * until she publishes it.
 *
 * Everything in the file goes through `normalizeTheme`, which is the editor's
 * own validator. A hand-edited `theme.json` with a colour that is not a colour
 * gets the default for that setting; it does not get to write it.
 */
export async function importAppTheme(
  appId: string,
  form: FormData,
): Promise<ActionResult<{ themeId: string }>> {
  await requireWrite("app");
  const brandId = String(appId ?? "").trim();
  if (!brandId) return { ok: false, error: "brand_not_found" };
  try {
    const file = form.get("file");
    if (!(file instanceof File)) return { ok: false, error: "no_file" };
    // A theme file is kilobytes. Anything of this size is the app project zip
    // or the wrong file altogether, and saying so beats unzipping it to find
    // out.
    if (file.size > 4_000_000) return { ok: false, error: "theme_file_too_big" };

    let text: string;
    if (/\.json$/i.test(file.name)) {
      // The bare theme.json, for anyone who unzipped it first.
      text = await file.text();
    } else {
      let zip: JSZip;
      try {
        zip = await JSZip.loadAsync(await file.arrayBuffer());
      } catch {
        return { ok: false, error: "theme_file_unreadable" };
      }
      const path = pickThemeFile(Object.keys(zip.files));
      if (!path) return { ok: false, error: "theme_file_wrong_kind" };
      text = await zip.files[path].async("string");
    }

    const parsed = parseThemeFile(text);
    if (!parsed.ok) return { ok: false, error: parsed.error };

    const existing = await listThemes(brandId);
    const name = importedThemeName(
      existing.map((t) => t.name),
      parsed.name,
    );
    const res = await createTheme(brandId, { name, from: normalizeTheme(parsed.theme) });
    if (!res.ok) return res;
    revalidatePath("/app/themes");
    return { ok: true, data: { themeId: res.data.themeId } };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}
