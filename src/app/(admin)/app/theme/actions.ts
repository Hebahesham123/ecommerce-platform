"use server";

import JSZip from "jszip";
import { revalidatePath } from "next/cache";
import {
  brandOfTheme,
  getAppTheme,
  getThemeById,
  listBrands,
  listThemes,
  saveAppTheme,
} from "@/lib/app-theme-service";
import { brandSlug, liveThemeOf, resolveBrand, type AppIdentity } from "@/lib/app-brands";
import { getCatalog } from "@/lib/storefront-data";
import { generateApp, type GeneratedFile } from "@/lib/app-theme-codegen";
import { headers } from "next/headers";
import type { AppTheme } from "@/lib/app-theme";
import type { ActionResult } from "@/lib/orders";
import { requireAdmin, requireWrite } from "@/lib/admin-guard";

const imageOf = (v: unknown): string | null => {
  if (!v) return null;
  if (typeof v === "string") return v;
  const src = (v as Record<string, unknown>).src ?? (v as Record<string, unknown>).url;
  return typeof src === "string" && src ? src : null;
};

/**
 * The theme editor's two jobs: load what to edit, and save what was edited.
 *
 * `collections` and `menus` come back with the theme because every block that
 * points at something points at one of those, and a dropdown that has to fetch
 * its own options is a dropdown that is empty for the first half-second.
 */

export type ThemeEditorData = {
  theme: AppTheme;
  /**
   * Which theme is open, and whose.
   *
   * Sent back rather than assumed from the URL because the URL can leave it
   * off — the sidebar link and every bookmark do — and in that case the answer
   * is "the default app's live theme", which only the server can work out.
   * The editor needs the resolved id to save to the right row.
   */
  themeId: string;
  themeName: string;
  appId: string;
  appName: string;
  isLive: boolean;
  collections: { handle: string; title: string; count: number; image: string | null }[];
  menus: { handle: string; title: string }[];
};

/**
 * Which theme the editor is pointed at.
 *
 * No id means the default app's live theme, which is what /app/theme meant
 * before there was more than one of either — so the sidebar link, and any
 * bookmark anyone has, still open the thing they always opened.
 */
async function resolveEditorTarget(themeId?: string | null) {
  const asked = String(themeId ?? "").trim();
  const brands = await listBrands();
  const all = await listThemes(null);
  const wanted = asked ? all.find((t) => t.id === asked) : null;
  const brand = resolveBrand(brands, wanted?.appId ?? null);
  const mine = all.filter((t) => t.appId === (brand?.id ?? ""));
  const theme = wanted ?? liveThemeOf(mine) ?? mine[0] ?? null;
  return { brand, theme };
}

export async function loadThemeEditor(themeId?: string | null): Promise<ActionResult<ThemeEditorData>> {
  await requireAdmin("app");
  try {
    const { brand, theme: row } = await resolveEditorTarget(themeId);
    // An id that names a real row is read directly, so a draft opens as the
    // draft. Anything else falls back to the live theme, which is also what
    // seeds a store that has never saved one.
    const [theme, catalog] = await Promise.all([
      (row ? await getThemeById(row.id) : null) ?? getAppTheme(brand?.id),
      getCatalog(""),
    ]);
    return {
      ok: true,
      data: {
        theme,
        themeId: row?.id ?? "",
        themeName: row?.name ?? "Default",
        appId: brand?.id ?? "default",
        appName: brand?.name ?? "App",
        isLive: row?.isLive ?? true,
        collections: catalog.collections
          .filter((c) => c.handle !== "all")
          .map((c) => ({
            handle: String(c.handle),
            title: String(c.title),
            count: Number(c.products_count ?? 0),
            // The editor shows this where a card has no image of its own, so
            // inheriting a collection's picture is visible rather than magic.
            image: imageOf(c.featured_image ?? c.image),
          })),
        menus: catalog.menus.map((m) => ({ handle: m.handle, title: m.title })),
      },
    };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

export async function saveTheme(theme: AppTheme, themeId?: string | null): Promise<ActionResult> {
  await requireWrite("app");
  // The same resolution as loading: saving with no id writes the row that was
  // opened with no id, never a different one.
  const res = await saveAppTheme(theme, themeId);
  if (!res.ok) return { ok: false, error: res.error };
  revalidatePath("/app/theme");
  revalidatePath("/app/themes");
  return { ok: true, data: undefined };
}

/**
 * The app's code, as of a given theme.
 *
 * Generated rather than stored: there is no folder of app files to fix, the
 * way a website theme has Liquid to fix, so arranging a section is what writes
 * the code for it. Taking the draft as an argument means the code page can
 * show what an unsaved edit would produce, which is the whole point of showing
 * it at all.
 */
/**
 * The whole project as one file, ready to unzip and install.
 *
 * Reading the code on screen is useful for seeing what a section produces;
 * it is no use at all for actually having an app. This is the same files,
 * zipped, so the folder that comes out is one `npm install` from running on
 * a phone.
 *
 * Base64 rather than a stream: a server action returns a value, and the app
 * is a few hundred kilobytes of text — small enough that the simple thing is
 * also the right one.
 */
export async function downloadApp(
  theme: AppTheme,
  themeId?: string | null,
): Promise<ActionResult<{ name: string; base64: string }>> {
  await requireAdmin("app");
  const made = await generatedFiles(theme, themeId);
  if (!made.ok) return made;
  try {
    const zip = new JSZip();
    for (const f of made.data) zip.file(f.path, f.contents);

    /*
     * The shop's own logo as the splash screen.
     *
     * It is already uploaded, it is already the thing customers recognise,
     * and a splash is exactly what a wordmark is for: centred on a colour
     * while the app starts. Asking a merchant to produce a second copy of a
     * picture the shop is already using is asking her to do the computer's
     * job.
     *
     * The icon is deliberately not done this way. An icon is a square read at
     * the size of a fingernail, and a wide wordmark squeezed into one is
     * unreadable — worse than Expo's placeholder, which at least looks
     * deliberate.
     */
    const logo = theme.settings.logoUrl;
    if (logo) {
      try {
        const res = await fetch(logo, { signal: AbortSignal.timeout(8000) });
        const type = res.headers.get("content-type") ?? "";
        const bytes = res.ok && type.startsWith("image/") ? await res.arrayBuffer() : null;
        // A logo larger than this is not a logo, and a zip is not a good
        // place to discover that.
        if (bytes && bytes.byteLength > 0 && bytes.byteLength < 4_000_000) {
          zip.file("assets/splash.png", bytes);

          // Name it, now that it is actually there.
          const appJson = made.data.find((f) => f.path === "app.json");
          if (appJson) {
            const config = JSON.parse(appJson.contents) as {
              expo: { splash?: Record<string, unknown> };
            };
            config.expo.splash = {
              ...(config.expo.splash ?? {}),
              image: "./assets/splash.png",
            };
            zip.file("app.json", `${JSON.stringify(config, null, 2)}
`);
          }
        }
      } catch {
        // No logo in the zip, and the build still succeeds on Expo's own
        // placeholder. A download that fails because a picture would not
        // load is a worse outcome than a plain splash screen.
      }
    }

    // Somewhere for the pictures the build needs, with a note rather than an
    // empty folder a zip would drop on the way out.
    zip.file(
      "assets/README.txt",
      [
        "Nothing here is required to build. app.json names no icon and no",
        "splash image on purpose, so the first build cannot fail on a missing",
        "file — Expo uses its own placeholder in your accent colour.",
        "",
        "When you are ready to look like yourself rather than like Expo, put",
        "these here and name them in app.json:",
        "",
        "  icon.png     1024x1024, no transparency",
        "  splash.png   about 1284x2778, your logo centred",
      ].join("\n"),
    );

    const base64 = await zip.generateAsync({ type: "base64" });
    // Named after the app rather than the theme's store name, so two brands'
    // downloads do not land in the same folder with the same name. The theme's
    // own name is the fallback, which is what it was before brands existed.
    const brand = await brandOfTheme(themeId);
    const name = brandSlug(brand?.name || theme.settings.storeName || "shop");
    return { ok: true, data: { name: `${name}-app.zip`, base64 } };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

export async function generatedFiles(
  theme: AppTheme,
  themeId?: string | null,
): Promise<ActionResult<GeneratedFile[]>> {
  await requireAdmin("app");
  try {
    // The base URL is this deployment's, so the generated api.ts points at the
    // store the merchant is actually looking at rather than a placeholder.
    const h = await headers();
    const host = h.get("x-forwarded-host") ?? h.get("host") ?? "localhost:3000";
    const proto = h.get("x-forwarded-proto") ?? (host.startsWith("localhost") ? "http" : "https");

    /*
     * Which app this project is.
     *
     * The id goes into api.ts so the built app says which theme it wants on
     * every request, and the bundle id into app.json. Both are left out for a
     * store that has not run 0094 — there is one app there, and a header
     * naming an app that does not exist resolves to it anyway, but generating
     * a file that mentions a brand the store has never had is a lie about what
     * it is reading.
     */
    const brand = await brandOfTheme(themeId);
    const app: AppIdentity | undefined = brand
      ? { id: brand.id, name: brand.name, bundleId: brand.bundleId }
      : undefined;
    return { ok: true, data: generateApp(theme, `${proto}://${host}/api/storefront`, app) };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}
