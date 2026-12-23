import "server-only";
import { getServerSupabase, isSupabaseConfigured } from "@/lib/supabase/server";
import { BLOCK_META, normalizeTheme, type AppTheme } from "@/lib/app-theme";
import { seedFromWebsite } from "@/lib/app-theme-seed";
import { APP_PRESETS, presetTheme, type PresetKey } from "@/lib/app-theme-presets";
import { getCatalog } from "@/lib/storefront-data";
import {
  canDeleteBrand,
  canDeleteTheme,
  duplicateName,
  liveThemeOf,
  normalizeBundleId,
  resolveBrand,
  type Brand,
  type ThemeRow,
} from "@/lib/app-brands";

/**
 * Reading and writing the apps' themes.
 *
 * Cached for a minute, like the catalogue, because every app that opens asks
 * for it and none of them need a round trip to the database to learn the
 * accent colour. Saving clears the cache, so the editor's Save is visible on
 * the next app launch rather than a minute later.
 *
 * Since 0094 there is more than one app and more than one theme in each, so
 * the one-slot cache is a Map — keyed by the *resolved* brand, never by the
 * id a phone sent. An id is a public header: keying on what arrives would let
 * anyone grow this Map a request at a time.
 */

const CACHE_MS = 60_000;
let themeCache = new Map<string, { at: number; value: AppTheme }>();
let brandsCache: { at: number; value: Brand[] } | null = null;

/**
 * Everything a theme is, versus what the table had before 0026 and 0094.
 *
 * PostgREST rejects the whole request when it is asked for a column that is
 * not there, so a store that has not run the migration yet would lose its
 * theme to a select it cannot satisfy. Every shape is tried, newest first.
 */
const ALL_COLUMNS = "settings,blocks,tabs,screens";
const PRE_0026_COLUMNS = "settings,blocks";
const BRAND_COLUMNS = "id,name,bundle_id,is_default,created_at";
const THEME_META = "id,app_id,name,is_live,updated_at,created_at";

/** True when the only thing wrong was asking for a column this store has not got. */
function missingColumn(error: { code?: string; message?: string } | null): boolean {
  if (!error) return false;
  const code = String(error.code ?? "");
  const message = String(error.message ?? "");
  return (
    code === "42703" ||
    code === "PGRST204" ||
    /column .* does not exist|could not find the .* column/i.test(message)
  );
}

/** True when the table or the relationship itself is not there yet. */
function missingTable(error: { code?: string; message?: string } | null): boolean {
  if (!error) return false;
  const code = String(error.code ?? "");
  const message = String(error.message ?? "");
  return (
    code === "42P01" ||
    code === "PGRST205" ||
    /relation .* does not exist|could not find the table/i.test(message)
  );
}

/** Either of those: this build is ahead of this store's database. */
function notMigrated(error: { code?: string; message?: string } | null): boolean {
  return missingColumn(error) || missingTable(error);
}

export function invalidateAppTheme(appId?: string | null) {
  const id = String(appId ?? "").trim();
  if (!id) {
    themeCache = new Map();
    brandsCache = null;
    return;
  }
  themeCache.delete(id);
}

/** Clears the list of apps, without throwing away every theme that is cached. */
export function invalidateAppBrands() {
  brandsCache = null;
}

const brandOf = (r: Record<string, unknown>): Brand => ({
  id: String(r.id ?? ""),
  name: String(r.name ?? "") || "App",
  bundleId: normalizeBundleId(r.bundle_id),
  isDefault: Boolean(r.is_default),
  createdAt: r.created_at ? String(r.created_at) : undefined,
});

const themeRowOf = (r: Record<string, unknown>): ThemeRow => ({
  id: String(r.id ?? ""),
  appId: String(r.app_id ?? ""),
  name: String(r.name ?? "") || "Default",
  isLive: Boolean(r.is_live),
  updatedAt: r.updated_at ? String(r.updated_at) : undefined,
  createdAt: r.created_at ? String(r.created_at) : undefined,
});

/**
 * The one app a store had before 0094.
 *
 * Returned rather than an empty list when the table is not there, so every
 * screen and every route reads the same way whether or not the migration has
 * run. Nothing can be added or renamed in this state — the actions say so —
 * but the app that exists keeps working, which is the only part a shopper
 * can see.
 */
const LEGACY_BRAND: Brand = {
  id: "default",
  name: "App",
  bundleId: null,
  isDefault: true,
};

export async function listBrands(): Promise<Brand[]> {
  if (brandsCache && Date.now() - brandsCache.at < CACHE_MS) return brandsCache.value;
  if (!isSupabaseConfigured()) return [LEGACY_BRAND];
  try {
    const db = getServerSupabase();
    const { data, error } = await db
      .from("app_brands")
      .select(BRAND_COLUMNS)
      .order("is_default", { ascending: false })
      .order("created_at", { ascending: true });
    /*
     * Three different failures, and only two of them may be remembered.
     *
     * No table yet, or a store with no row, is a *durable* condition: the
     * store has the single app 0023 gave it and will have it until somebody
     * runs 0094. Worth caching, so it does not pay for a failed query on
     * every app launch, and a minute later it asks again, which is how it
     * notices the migration landing.
     *
     * Anything else — a dropped connection, a pool timeout, PostgREST
     * restarting — is a blip, and caching the fallback through a blip would
     * tell a store that genuinely has two apps that it has one, for a whole
     * minute, with the second brand's phones answered by the first brand's
     * theme. So the answer is still the safe one and it is not remembered.
     */
    if (error && !notMigrated(error)) return [LEGACY_BRAND];

    const list = error
      ? []
      : (data ?? []).map((r) => brandOf(r as Record<string, unknown>)).filter((b) => b.id);
    const value = list.length ? list : [LEGACY_BRAND];
    brandsCache = { at: Date.now(), value };
    return value;
  } catch {
    return [LEGACY_BRAND];
  }
}

/** Every theme of one app, newest change first, or of every app when asked for none. */
export async function listThemes(appId?: string | null): Promise<ThemeRow[]> {
  if (!isSupabaseConfigured()) return [];
  try {
    const db = getServerSupabase();
    let q = db.from("app_theme").select(THEME_META);
    const id = String(appId ?? "").trim();
    if (id) q = q.eq("app_id", id);
    const { data, error } = await q.order("created_at", { ascending: true });
    if (error) {
      // Before 0094 there is one theme and it has no name of its own.
      if (notMigrated(error)) {
        const { data: one } = await db.from("app_theme").select("id,updated_at").eq("id", "default").maybeSingle();
        if (!one) return [];
        return [
          {
            id: "default",
            appId: "default",
            name: "Default",
            isLive: true,
            updatedAt: (one as { updated_at?: string }).updated_at,
          },
        ];
      }
      return [];
    }
    return (data ?? []).map((r) => themeRowOf(r as Record<string, unknown>)).filter((t) => t.id);
  } catch {
    return [];
  }
}

/** Reads the columns a theme is made of, by row id. */
async function readTheme(id: string): Promise<AppTheme | null> {
  const db = getServerSupabase();
  let { data, error } = await db.from("app_theme").select(ALL_COLUMNS).eq("id", id).maybeSingle();
  if (missingColumn(error)) {
    ({ data, error } = await db.from("app_theme").select(PRE_0026_COLUMNS).eq("id", id).maybeSingle());
  }
  if (error || !data) return null;
  return normalizeTheme(data);
}

export async function getThemeById(id: string): Promise<AppTheme | null> {
  if (!isSupabaseConfigured()) return null;
  try {
    return await readTheme(String(id ?? "").trim());
  } catch {
    return null;
  }
}

/**
 * Which theme a given app is showing, as a row id.
 *
 * Null means this store has not run 0094, so there is one theme and its id is
 * the word 'default' — the caller falls back to reading that row directly
 * rather than guessing a brand that does not exist.
 */
async function liveThemeId(appId?: string | null): Promise<string | null> {
  const brands = await listBrands();
  const brand = resolveBrand(brands, appId);
  if (!brand) return null;
  const themes = await listThemes(brand.id);
  const live = liveThemeOf(themes) ?? themes[0] ?? null;
  return live?.id ?? null;
}

/**
 * The theme an app should draw itself with.
 *
 * `appId` is what the installed app said it was, which is usually nothing: no
 * header means the default app, so every build already on a phone keeps
 * working exactly as it did. An id nobody recognises means the same thing,
 * deliberately — a phone whose brand has since been deleted opens on the
 * shop's own theme rather than on an empty screen.
 */
export async function getAppTheme(appId?: string | null): Promise<AppTheme> {
  // A store with no row, or no database at all, still gets a working app.
  if (!isSupabaseConfigured()) return normalizeTheme(null);

  try {
    const brands = await listBrands();
    const brand = resolveBrand(brands, appId);
    const key = brand?.id ?? "default";

    const hit = themeCache.get(key);
    if (hit && Date.now() - hit.at < CACHE_MS) return hit.value;

    const themeId = (await liveThemeId(appId)) ?? "default";
    const saved = await readTheme(themeId);

    // A saved theme is the merchant's arrangement and always wins. Once they
    // have pressed Save the website stops being consulted, or an edit on one
    // side would silently undo an edit on the other.
    //
    // "Saved" means having blocks, not merely having a row: the migration
    // creates one with an empty screen, and treating that as a deliberate
    // choice would mean a store that ran the migration could never be seeded.
    // Deleting every block is not a state anyone wants to keep, either.
    if (saved && saved.blocks.length) {
      themeCache.set(key, { at: Date.now(), value: saved });
      return saved;
    }

    // Nothing saved yet — so start from the website's own home page rather
    // than an empty screen. The merchant has already decided what belongs on
    // their front page; making them rebuild it is asking for a job they have
    // done. A missing table lands here too, which is right: the app should not
    // go dark because a migration has not run.
    const seeded = await seedFromWebsite(brand?.name || (await shopName()));
    const value = seeded ?? normalizeTheme(null);
    themeCache.set(key, { at: Date.now(), value });
    return value;
  } catch {
    return normalizeTheme(null);
  }
}

/** The shop's own name, so the seeded theme is not branded "BeautyBar" by default. */
async function shopName(): Promise<string | undefined> {
  try {
    const catalog = await getCatalog("");
    return catalog.shop.name || undefined;
  } catch {
    return undefined;
  }
}

/**
 * Whatever this build does not recognise, kept exactly where it was.
 *
 * Two versions of this dashboard can be open at once - a laptop on the live
 * site, a phone on a deploy that is one commit newer - and the older one
 * cannot draw a section type it has never heard of, nor a setting it has no
 * field for. That is fine; it must not also *delete* them. Normalising drops
 * what it cannot name, so a save from the older build would quietly take the
 * newer merchant's work with it.
 *
 * So the row that is already there is read first, and anything in it this
 * build cannot name is carried across: unknown blocks back into the position
 * they held, unknown settings and screen keys back onto their objects. An
 * unknown block is invisible in an older editor, so it cannot have been the
 * thing the merchant just deleted - putting it back is always right.
 */
export function carryForward(
  clean: AppTheme,
  existing: { settings?: unknown; blocks?: unknown; screens?: unknown } | null,
): { settings: Record<string, unknown>; blocks: unknown[]; screens: Record<string, unknown> } {
  const settings: Record<string, unknown> = { ...clean.settings };
  const screens: Record<string, unknown> = { ...(clean.screens as unknown as Record<string, unknown>) };
  const blocks: unknown[] = [...clean.blocks];
  if (!existing) return { settings, blocks, screens };

  // Settings and screens: keys this build never wrote stay as they were.
  const was = (existing.settings ?? {}) as Record<string, unknown>;
  for (const [k, v] of Object.entries(was)) {
    if (!(k in settings)) settings[k] = v;
  }
  const wasScreens = (existing.screens ?? {}) as Record<string, unknown>;
  for (const [key, value] of Object.entries(wasScreens)) {
    if (!(key in screens)) {
      screens[key] = value;
      continue;
    }
    if (value && typeof value === "object" && screens[key] && typeof screens[key] === "object") {
      const mine = screens[key] as Record<string, unknown>;
      for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
        if (!(k in mine)) mine[k] = v;
      }
    }
  }

  // Blocks: the ones whose type is not in this build's registry, back in place.
  const before = Array.isArray(existing.blocks) ? (existing.blocks as Record<string, unknown>[]) : [];
  const known = new Set(Object.keys(BLOCK_META));
  const kept = new Set(clean.blocks.map((b) => b.id));
  before.forEach((raw, i) => {
    const type = String(raw?.type ?? "");
    const id = String(raw?.id ?? "");
    if (!type || known.has(type) || kept.has(id)) return;
    // Anchor it to the block it used to follow, so reordering upstream does
    // not strand it at the top.
    const anchor = String(before[i - 1]?.id ?? "");
    const at = anchor ? blocks.findIndex((b) => (b as { id?: string })?.id === anchor) : -1;
    const where = at >= 0 ? at + 1 : Math.min(i, blocks.length);
    blocks.splice(where, 0, raw);
  });

  return { settings, blocks, screens };
}

/**
 * Saving one theme.
 *
 * `themeId` names which one. Left off it means the default app's live theme,
 * which is both what the editor means when it has not been given a theme and
 * what the one row before 0094 was.
 */
export async function saveAppTheme(
  theme: AppTheme,
  themeId?: string | null,
): Promise<{ ok: true } | { ok: false; error: string }> {
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
  try {
    // Normalised on the way in as well as out: the editor is the only writer
    // today, but a theme that can only be trusted because of who wrote it is
    // one bad call away from reaching an app.
    const clean = normalizeTheme(theme);
    const db = getServerSupabase();

    const id = String(themeId ?? "").trim() || (await liveThemeId(null)) || "default";

    // What is already stored, so nothing this build cannot name is lost.
    let existing: { settings?: unknown; blocks?: unknown; screens?: unknown } | null = null;
    try {
      const { data } = await db
        .from("app_theme")
        .select("settings,blocks,screens")
        .eq("id", id)
        .maybeSingle();
      existing = (data as typeof existing) ?? null;
    } catch {
      // A store without the screens column, or without the row: saving the
      // merchant's work matters more than carrying anything across.
    }
    const carried = carryForward(clean, existing);

    const row = {
      id,
      settings: carried.settings,
      blocks: carried.blocks,
      updated_at: new Date().toISOString(),
    };

    // A theme that is already stored is UPDATED in place. Since 0094 every
    // theme belongs to an app (app_id is NOT NULL), and an upsert proposes a
    // whole new row first, so one without app_id was refused before Postgres
    // ever reached the conflict: every save failed. Updating never touches
    // app_id, so the theme stays with the app it belongs to. Only a theme that
    // does not exist yet is inserted, into the store's first app.
    let stored = false;
    try {
      const { data: hit } = await db.from("app_theme").select("id").eq("id", id).maybeSingle();
      stored = Boolean(hit);
    } catch {
      stored = false;
    }
    const write = async (values: Record<string, unknown>) => {
      if (stored) {
        const { error: e } = await db.from("app_theme").update(values).eq("id", id);
        return e;
      }
      let { error: e } = await db
        .from("app_theme")
        .upsert({ ...values, app_id: (await listBrands())[0]?.id ?? "default" }, { onConflict: "id" });
      // A store before 0094 has no app_id column: the row needs none there.
      if (missingColumn(e)) ({ error: e } = await db.from("app_theme").upsert(values, { onConflict: "id" }));
      return e;
    };
    let error = await write({ ...row, tabs: clean.tabs, screens: carried.screens });
    // Before 0026 there is nowhere to put the tab bar or the screen wording.
    // Saving the rest is far better than refusing to save at all, so the brand
    // and the blocks still land and the two that cannot be kept are dropped —
    // the same as before the columns existed.
    if (missingColumn(error)) {
      error = await write(row);
    }
    if (error) {
      // Only a missing table or column means "run the migration"; any other
      // error is shown as it is, so it is never mistaken for one again.
      return { ok: false, error: notMigrated(error) ? "migration_missing" : error.message };
    }
    // Every app could be showing this theme; which one it is costs a query to
    // learn and the cache is a minute long either way.
    invalidateAppTheme();
    return { ok: true };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

// =============================================================================
// Apps
// =============================================================================

type Result<T = undefined> = { ok: true; data: T } | { ok: false; error: string };

const fail = (error: string): { ok: false; error: string } => ({ ok: false, error });

/**
 * A new app, starting from the look the store already has — or from a preset.
 *
 * Copied rather than empty: the merchant has arranged a home screen once and
 * asking her to do it again for a second brand is asking for a job she has
 * done. Renaming it afterwards is one field; building it is an afternoon.
 *
 * A preset wins over the copy, because a second BRAND is the one case where
 * copying is wrong: Montre built from BeautyBar starts as BeautyBar's wording
 * and colours waiting to be deleted field by field.
 */
export async function createBrand(
  name: string,
  opts?: { copyFromThemeId?: string | null; preset?: PresetKey | null },
): Promise<Result<{ brandId: string; themeId: string }>> {
  if (!isSupabaseConfigured()) return fail("not_configured");
  const label = String(name ?? "").trim();
  if (!label) return fail("name_required");
  try {
    const db = getServerSupabase();
    const { data, error } = await db
      .from("app_brands")
      .insert({ name: label })
      .select("id")
      .maybeSingle();
    if (error || !data) return fail(notMigrated(error) ? "migration_missing" : error?.message ?? "insert_failed");
    const brandId = String((data as { id: string }).id);

    // A preset is already a whole theme; otherwise, whatever it is copying
    // from, under the new app's own name.
    const preset = presetTheme(opts?.preset);
    let source: AppTheme | null = preset;
    if (!source) {
      const sourceId = String(opts?.copyFromThemeId ?? "").trim() || (await liveThemeId(null));
      source = sourceId ? await readTheme(sourceId) : null;
    }
    const made = await insertTheme(brandId, "Default", source, true);
    if (!made.ok) return made;

    invalidateAppBrands();
    invalidateAppTheme();
    return { ok: true, data: { brandId, themeId: made.data } };
  } catch (e) {
    return fail((e as Error).message);
  }
}

export async function renameBrand(id: string, name: string): Promise<Result> {
  if (!isSupabaseConfigured()) return fail("not_configured");
  const label = String(name ?? "").trim();
  if (!label) return fail("name_required");
  try {
    const { error } = await getServerSupabase()
      .from("app_brands")
      .update({ name: label })
      .eq("id", String(id ?? "").trim());
    if (error) return fail(notMigrated(error) ? "migration_missing" : error.message);
    invalidateAppBrands();
    return { ok: true, data: undefined };
  } catch (e) {
    return fail((e as Error).message);
  }
}

/**
 * The bundle id, or clearing it.
 *
 * Validated rather than trusted: this is the one value in a generated project
 * that can never be changed after the app is published, so a near-miss saved
 * here is a near-miss in the stores forever. Empty clears it, which is a real
 * choice — the generator then derives one from the store name, as it always
 * did.
 */
export async function setBrandBundleId(id: string, bundleId: string): Promise<Result> {
  if (!isSupabaseConfigured()) return fail("not_configured");
  const raw = String(bundleId ?? "").trim();
  const value = raw ? normalizeBundleId(raw) : null;
  if (raw && !value) return fail("bad_bundle_id");
  try {
    const { error } = await getServerSupabase()
      .from("app_brands")
      .update({ bundle_id: value })
      .eq("id", String(id ?? "").trim());
    if (error) return fail(notMigrated(error) ? "migration_missing" : error.message);
    invalidateAppBrands();
    return { ok: true, data: undefined };
  } catch (e) {
    return fail((e as Error).message);
  }
}

/** Which app a request with no id of its own gets. */
export async function setDefaultBrand(id: string): Promise<Result> {
  if (!isSupabaseConfigured()) return fail("not_configured");
  const target = String(id ?? "").trim();
  if (!target) return fail("brand_not_found");
  try {
    const brands = await listBrands();
    if (!brands.some((b) => b.id === target)) return fail("brand_not_found");
    const { error } = await getServerSupabase()
      .from("app_brands")
      .update({ is_default: true })
      .eq("id", target);
    if (error) return fail(notMigrated(error) ? "migration_missing" : error.message);
    invalidateAppBrands();
    invalidateAppTheme();
    return { ok: true, data: undefined };
  } catch (e) {
    return fail((e as Error).message);
  }
}

export async function deleteBrand(id: string): Promise<Result> {
  if (!isSupabaseConfigured()) return fail("not_configured");
  const target = String(id ?? "").trim();
  try {
    // The rule is the same one the screen shows, applied again here: a server
    // action is a public endpoint, so the button being hidden is not a rule.
    const refusal = canDeleteBrand(await listBrands(), target);
    if (!refusal.ok) return fail(refusal.error);
    const { error } = await getServerSupabase().from("app_brands").delete().eq("id", target);
    if (error) return fail(notMigrated(error) ? "migration_missing" : error.message);
    invalidateAppBrands();
    invalidateAppTheme();
    return { ok: true, data: undefined };
  } catch (e) {
    return fail((e as Error).message);
  }
}

// =============================================================================
// Themes inside one app
// =============================================================================

/** The insert itself, shared by "add a theme" and "add an app". */
async function insertTheme(
  appId: string,
  name: string,
  from: AppTheme | null,
  live: boolean,
): Promise<Result<string>> {
  const db = getServerSupabase();
  const clean = from ? normalizeTheme(from) : normalizeTheme(null);
  const row: Record<string, unknown> = {
    app_id: appId,
    name,
    is_live: live,
    settings: clean.settings,
    blocks: clean.blocks,
  };
  let { data, error } = await db
    .from("app_theme")
    .insert({ ...row, tabs: clean.tabs, screens: clean.screens })
    .select("id")
    .maybeSingle();
  // Before 0026, as everywhere else: the brand and the blocks still land.
  if (missingColumn(error)) {
    ({ data, error } = await db.from("app_theme").insert(row).select("id").maybeSingle());
  }
  if (error || !data) {
    return fail(notMigrated(error) ? "migration_missing" : error?.message ?? "insert_failed");
  }
  return { ok: true, data: String((data as { id: string }).id) };
}

/**
 * A second theme for one app.
 *
 * A copy of what that app is showing, as a draft. Starting from the live look
 * is what a seasonal theme is: the shop, with the season on top. It is created
 * unpublished, so nothing reaches a phone until she publishes it.
 */
export async function createTheme(
  appId: string,
  opts?: {
    name?: string | null;
    copyFromThemeId?: string | null;
    preset?: PresetKey | null;
    /**
     * A theme that came from outside the database — an imported file.
     *
     * Wins over a preset and over copying the live theme, because a caller
     * holding an actual theme has already decided what the new row should be.
     * It is passed through `normalizeTheme` by `insertTheme`, exactly like
     * every other source, so an edited file cannot write a setting the editor
     * would refuse.
     */
    from?: AppTheme | null;
  },
): Promise<Result<{ themeId: string }>> {
  if (!isSupabaseConfigured()) return fail("not_configured");
  const brandId = String(appId ?? "").trim();
  if (!brandId) return fail("brand_not_found");
  try {
    const brands = await listBrands();
    if (!brands.some((b) => b.id === brandId)) return fail("brand_not_found");

    const themes = await listThemes(brandId);
    const given = opts?.from ?? null;
    const preset = given ? null : presetTheme(opts?.preset);
    const sourceId =
      given || preset
        ? ""
        : String(opts?.copyFromThemeId ?? "").trim() || liveThemeOf(themes)?.id || themes[0]?.id || "";
    const source = given ?? preset ?? (sourceId ? await readTheme(sourceId) : null);
    // A preset names itself; a copy is named after what it copied.
    const sourceName = preset
      ? (APP_PRESETS[opts?.preset as PresetKey]?.en ?? "Theme")
      : (themes.find((t) => t.id === sourceId)?.name ?? "Theme");
    const name =
      String(opts?.name ?? "").trim() ||
      duplicateName(
        themes.map((t) => t.name),
        sourceName,
      );

    const made = await insertTheme(brandId, name, source, false);
    if (!made.ok) return made;
    return { ok: true, data: { themeId: made.data } };
  } catch (e) {
    return fail((e as Error).message);
  }
}

export async function renameTheme(id: string, name: string): Promise<Result> {
  if (!isSupabaseConfigured()) return fail("not_configured");
  const label = String(name ?? "").trim();
  if (!label) return fail("name_required");
  try {
    const { error } = await getServerSupabase()
      .from("app_theme")
      .update({ name: label })
      .eq("id", String(id ?? "").trim());
    if (error) return fail(notMigrated(error) ? "migration_missing" : error.message);
    return { ok: true, data: undefined };
  } catch (e) {
    return fail((e as Error).message);
  }
}

/**
 * Publishing a draft.
 *
 * One UPDATE: the trigger from 0094 unpublishes that app's other themes, and
 * only that app's, inside the same statement. Doing it in two statements from
 * here would leave a moment with no live theme at all, which is a moment a
 * phone can open in.
 */
export async function publishTheme(id: string): Promise<Result> {
  if (!isSupabaseConfigured()) return fail("not_configured");
  const target = String(id ?? "").trim();
  if (!target) return fail("theme_not_found");
  try {
    const { error } = await getServerSupabase()
      .from("app_theme")
      .update({ is_live: true })
      .eq("id", target);
    if (error) return fail(notMigrated(error) ? "migration_missing" : error.message);
    invalidateAppTheme();
    return { ok: true, data: undefined };
  } catch (e) {
    return fail((e as Error).message);
  }
}

export async function deleteTheme(id: string): Promise<Result> {
  if (!isSupabaseConfigured()) return fail("not_configured");
  const target = String(id ?? "").trim();
  try {
    const all = await listThemes(null);
    const refusal = canDeleteTheme(all, target);
    if (!refusal.ok) return fail(refusal.error);
    const { error } = await getServerSupabase().from("app_theme").delete().eq("id", target);
    if (error) return fail(notMigrated(error) ? "migration_missing" : error.message);
    invalidateAppTheme();
    return { ok: true, data: undefined };
  } catch (e) {
    return fail((e as Error).message);
  }
}

/** The app a theme belongs to, for the generator and the zip's name. */
export async function brandOfTheme(themeId?: string | null): Promise<Brand | null> {
  const brands = await listBrands();
  const id = String(themeId ?? "").trim();
  if (!id) return resolveBrand(brands, null);
  const themes = await listThemes(null);
  const theme = themes.find((t) => t.id === id);
  return resolveBrand(brands, theme?.appId ?? null);
}
