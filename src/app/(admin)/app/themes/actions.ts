"use server";

import { revalidatePath } from "next/cache";
import { requireAdmin } from "@/lib/admin-guard";
import type { ActionResult } from "@/lib/orders";
import type { Brand, ThemeRow } from "@/lib/app-brands";
import type { PresetKey } from "@/lib/app-theme-presets";
import {
  createBrand,
  createTheme,
  deleteBrand,
  deleteTheme,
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
  await requireAdmin();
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
  await requireAdmin();
  const res = await createBrand(name, { preset: preset ?? null });
  if (!res.ok) return res;
  revalidatePath("/app/themes");
  return { ok: true, data: { brandId: res.data.brandId } };
}

export async function renameAppBrand(id: string, name: string): Promise<ActionResult> {
  await requireAdmin();
  const res = await renameBrand(id, name);
  if (!res.ok) return res;
  revalidatePath("/app/themes");
  return { ok: true, data: undefined };
}

export async function setAppBundleId(id: string, bundleId: string): Promise<ActionResult> {
  await requireAdmin();
  const res = await setBrandBundleId(id, bundleId);
  if (!res.ok) return res;
  revalidatePath("/app/themes");
  return { ok: true, data: undefined };
}

export async function makeDefaultBrand(id: string): Promise<ActionResult> {
  await requireAdmin();
  const res = await setDefaultBrand(id);
  if (!res.ok) return res;
  revalidatePath("/app/themes");
  return { ok: true, data: undefined };
}

export async function removeBrand(id: string): Promise<ActionResult> {
  await requireAdmin();
  const res = await deleteBrand(id);
  if (!res.ok) return res;
  revalidatePath("/app/themes");
  return { ok: true, data: undefined };
}

export async function addTheme(
  appId: string,
  preset?: PresetKey | null,
): Promise<ActionResult<{ themeId: string }>> {
  await requireAdmin();
  const res = await createTheme(appId, { preset: preset ?? null });
  if (!res.ok) return res;
  revalidatePath("/app/themes");
  return { ok: true, data: { themeId: res.data.themeId } };
}

export async function renameAppTheme(id: string, name: string): Promise<ActionResult> {
  await requireAdmin();
  const res = await renameTheme(id, name);
  if (!res.ok) return res;
  revalidatePath("/app/themes");
  return { ok: true, data: undefined };
}

export async function publishAppTheme(id: string): Promise<ActionResult> {
  await requireAdmin();
  const res = await publishTheme(id);
  if (!res.ok) return res;
  revalidatePath("/app/themes");
  revalidatePath("/app/theme");
  return { ok: true, data: undefined };
}

export async function removeAppTheme(id: string): Promise<ActionResult> {
  await requireAdmin();
  const res = await deleteTheme(id);
  if (!res.ok) return res;
  revalidatePath("/app/themes");
  return { ok: true, data: undefined };
}
