"use server";

import { rescanThemeQuietly } from "@/lib/theme-scan";
import { revalidatePath } from "next/cache";
import { getServerSupabase, isSupabaseConfigured } from "@/lib/supabase/server";
import {
  getThemeMap,
  loadCustomization,
  renderStorefront,
  invalidateThemeBundle,
  invalidateCustomization,
} from "@/lib/theme-render-service";
import { policyLinkTargets } from "@/lib/shop-policies-server";
import { getCatalog } from "@/lib/storefront-data";
import {
  EMPTY_CUSTOMIZATION,
  type FoundLink,
  type ThemeCustomization,
  type ThemeMap,
} from "@/lib/theme-schema";

import type { LinkTargets } from "@/components/link-picker";
import { requireAdmin, requireWrite } from "@/lib/admin-guard";

export type ActionResult<T = void> =
  | { ok: true; data: T }
  | { ok: false; error: string };

export type CustomizerData = {
  themeName: string;
  map: ThemeMap;
  customization: ThemeCustomization;
  targets: LinkTargets;
};

function mapError(message: string): string {
  return /relation .*theme_customizations.* does not exist|could not find the table/i.test(
    message,
  )
    ? "migration_missing"
    : message;
}

/**
 * Say where it broke, not just what broke.
 *
 * A merchant's uploaded theme failed this screen with the bare words
 * "object is not iterable (cannot read property Symbol(Symbol.iterator))".
 * That names no file and no line, the stack died in the catch below, and the
 * same sentence can come from the theme's JSON, the bundle, or the catalogue
 * — which left reading code as the only way to guess, and guessing is what it
 * cost. The frame goes on the card; the whole stack goes to the server log.
 */
function withWhere(e: unknown, context: Record<string, unknown>): string {
  const err = e as Error;
  console.error("[customizer] failed", { ...context, message: err?.message, stack: err?.stack });
  const frame = (err?.stack ?? "")
    .split("\n")
    .slice(1)
    .find((l) => /lib[\\/](theme-|storefront-|bundles)/.test(l));
  const where = frame ? ` (${frame.trim().replace(/^at\s+/, "")})` : "";
  return `${mapError(String(err?.message ?? e))}${where}`;
}

export async function loadCustomizer(themeId: string): Promise<ActionResult<CustomizerData>> {
  await requireAdmin("online_store");
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
  try {
    const supabase = getServerSupabase();
    const { data: row } = await supabase
      .from("themes")
      .select("name")
      .eq("id", themeId)
      .maybeSingle();

    /*
     * Three separate loads, each named.
     *
     * They fail in very different ways -- the theme's own JSON, the stored
     * customization, the shop's catalogue -- and the catch at the bottom used
     * to report all three identically. When a theme broke this screen with
     * "object is not iterable", the message could not even say whether the
     * theme was involved, and the catalogue is shared with every other theme.
     */
    const step = async <T>(name: string, run: () => Promise<T>): Promise<T> => {
      try {
        return await run();
      } catch (e) {
        throw new Error(`${name}: ${withWhere(e, { themeId, step: name })}`);
      }
    };

    const customization = await step("customization", () => loadCustomization(themeId));
    const res = await step("theme", () => getThemeMap(themeId, customization));
    if ("error" in res) return { ok: false, error: `theme: ${res.error}` };

    const catalog = await step("catalog", () => getCatalog(""));
    return {
      ok: true,
      data: {
        themeName: String(row?.name ?? "Theme"),
        map: res.map,
        customization,
        targets: {
          collections: catalog.collections.map((c) => ({
            handle: c.handle,
            title: c.title,
            count: c.products_count,
          })),
          products: catalog.products.map((p) => ({
            handle: p.handle,
            title: String(p.title),
          })),
          // Policies with text (Settings → Policies), as Shopify's link picker offers them.
          policies: await policyLinkTargets(),
        },
      },
    };
  } catch (e) {
    return { ok: false, error: withWhere(e, { themeId }) };
  }
}

export async function saveCustomization(
  themeId: string,
  customization: ThemeCustomization,
): Promise<ActionResult> {
  await requireWrite("online_store");
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
  try {
    const supabase = getServerSupabase();
    const { error } = await supabase.from("theme_customizations").upsert(
      {
        theme_id: themeId,
        settings: customization.settings ?? {},
        sections: customization.sections ?? {},
        links: (customization.links ?? []).filter((l) => l.from && l.to),
      },
      { onConflict: "theme_id" },
    );
    if (error) return { ok: false, error: mapError(error.message) };
    // Rendered output is derived from these values — drop any cached bundle.
    invalidateThemeBundle(themeId);
    invalidateCustomization(themeId);
    // Translate & Adapt: text typed in the customizer is registered for translation.
    await rescanThemeQuietly(themeId, undefined, false);
    revalidatePath(`/online-store/themes/${themeId}/customize`);
    return { ok: true, data: undefined };
  } catch (e) {
    return { ok: false, error: withWhere(e, { themeId }) };
  }
}

export async function resetCustomization(themeId: string): Promise<ActionResult> {
  await requireWrite("online_store");
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
  try {
    const supabase = getServerSupabase();
    const { error } = await supabase
      .from("theme_customizations")
      .delete()
      .eq("theme_id", themeId);
    if (error) return { ok: false, error: mapError(error.message) };
    invalidateThemeBundle(themeId);
    invalidateCustomization(themeId);
    await rescanThemeQuietly(themeId, undefined, false);
    revalidatePath(`/online-store/themes/${themeId}/customize`);
    return { ok: true, data: undefined };
  } catch (e) {
    return { ok: false, error: withWhere(e, { themeId }) };
  }
}

/**
 * Render one storefront page and report the anchors it contains, so buttons
 * the theme hardcodes (no schema setting behind them) can still be re-pointed.
 */
export async function scanPageLinks(
  themeId: string,
  path: string,
): Promise<ActionResult<FoundLink[]>> {
  await requireAdmin("online_store");
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
  try {
    let found: FoundLink[] = [];
    await renderStorefront({
      themeId,
      mount: `/online-store/themes/${themeId}/preview`,
      path: path || "/",
      query: {},
      cartLines: [],
      // Scan the theme's own hrefs, i.e. before any overrides are applied.
      customization: EMPTY_CUSTOMIZATION,
      collectLinks: (links) => {
        found = links;
      },
    });
    return { ok: true, data: found };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}
