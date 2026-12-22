import type { AppTheme } from "@/lib/app-theme";

/**
 * An app theme as a file, so it can leave the dashboard and come back.
 *
 * The website side has had this since themes were uploaded zips: download the
 * theme, keep it, re-upload it. An app theme is rows in a table rather than a
 * folder of Liquid, so "download the theme" has to mean something — this is
 * that meaning. One JSON file in a zip, which is enough to:
 *
 *   - keep a copy before a big edit, and put it back when the edit was wrong;
 *   - move a look from one brand's app to another's;
 *   - hand a theme to somebody who is not looking at this dashboard.
 *
 * Deliberately NOT the generated app project. That zip is already on the Code
 * screen, and it is the app, not the theme: it cannot be read back in, because
 * reading it back would mean parsing generated React Native to recover the
 * arrangement that produced it.
 *
 * Nothing here touches the database, so the round trip can be tested as a
 * round trip: export a theme, parse the file, and get the theme back.
 */

/** The one file inside the zip. The rest is a note for whoever opens it. */
export const THEME_FILE_NAME = "theme.json";
export const THEME_README_NAME = "README.txt";

/** What this file is, so an unrelated JSON cannot be mistaken for a theme. */
export const THEME_FILE_FORMAT = "beautybar.app-theme";

/**
 * The format's version.
 *
 * Bumped only when an older dashboard could no longer read a newer file. It is
 * not the theme's version: a theme gains settings constantly, and
 * `normalizeTheme` already fills in whatever a file does not name, which is
 * exactly the compatibility this number would otherwise have to carry.
 */
export const THEME_FILE_VERSION = 1;

export type AppThemeFile = {
  format: string;
  version: number;
  exportedAt: string;
  /** The theme's name, so an import can offer it rather than invent one. */
  name: string;
  /** Which app it came out of — a label for a human, never used to route. */
  app: string | null;
  theme: AppTheme;
};

export type ParsedThemeFile =
  | { ok: true; name: string; app: string | null; theme: unknown }
  | { ok: false; error: string };

/** The file's text, ready to put in a zip. */
export function buildThemeFile(
  theme: AppTheme,
  meta: { name: string; app?: string | null; exportedAt?: string },
): string {
  const file: AppThemeFile = {
    format: THEME_FILE_FORMAT,
    version: THEME_FILE_VERSION,
    exportedAt: meta.exportedAt ?? new Date().toISOString(),
    name: String(meta.name ?? "").trim() || "Theme",
    app: meta.app ? String(meta.app).trim() : null,
    theme,
  };
  return `${JSON.stringify(file, null, 2)}\n`;
}

/**
 * The reverse, for an uploaded file.
 *
 * The envelope is checked strictly — a wrong `format` is the difference
 * between "this is not a theme" and a screen full of defaults that looks like
 * a theme and is not hers. The theme itself is handed back as `unknown` on
 * purpose: `normalizeTheme` in `@/lib/app-theme` is the thing that decides
 * what a setting may contain, and having a second opinion here is how the two
 * would drift apart.
 */
export function parseThemeFile(text: string): ParsedThemeFile {
  let raw: unknown;
  try {
    raw = JSON.parse(String(text ?? ""));
  } catch {
    return { ok: false, error: "theme_file_unreadable" };
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, error: "theme_file_wrong_kind" };
  }
  const file = raw as Partial<AppThemeFile>;
  if (file.format !== THEME_FILE_FORMAT) return { ok: false, error: "theme_file_wrong_kind" };
  // Greater, not different: an older file still reads, and that is the whole
  // point of keeping one.
  if (Number(file.version) > THEME_FILE_VERSION) {
    return { ok: false, error: "theme_file_too_new" };
  }
  if (!file.theme || typeof file.theme !== "object" || Array.isArray(file.theme)) {
    return { ok: false, error: "theme_file_wrong_kind" };
  }
  return {
    ok: true,
    name: String(file.name ?? "").trim().slice(0, 60),
    app: file.app ? String(file.app).trim().slice(0, 60) : null,
    theme: file.theme,
  };
}

/**
 * `theme.json`, wherever it is in the zip.
 *
 * A merchant who unzips a theme, edits it and zips it again gets a folder
 * wrapper for free from every operating system's right-click menu, so
 * insisting on the file being at the root would refuse the one zip she is
 * most likely to make. The shallowest match wins, so a theme that happens to
 * contain a nested copy still imports the real one.
 */
export function pickThemeFile(paths: string[]): string | null {
  const list = (Array.isArray(paths) ? paths : [])
    .map((p) => String(p ?? ""))
    .filter((p) => !p.endsWith("/"))
    .filter((p) => !p.startsWith("__MACOSX/") && !p.includes("/__MACOSX/"))
    .filter((p) => p === THEME_FILE_NAME || p.endsWith(`/${THEME_FILE_NAME}`));
  if (list.length === 0) return null;
  list.sort((a, b) => a.split("/").length - b.split("/").length || (a < b ? -1 : 1));
  return list[0];
}

/** A name for an imported theme that is not already on screen. */
export function importedThemeName(existing: string[], wanted: string): string {
  const taken = new Set(
    (Array.isArray(existing) ? existing : []).map((n) => String(n ?? "").trim().toLowerCase()),
  );
  const base = String(wanted ?? "").trim().slice(0, 60) || "Imported theme";
  if (!taken.has(base.toLowerCase())) return base;
  for (let n = 2; n < 500; n += 1) {
    const next = `${base} (${n})`;
    if (!taken.has(next.toLowerCase())) return next;
  }
  return `${base} (${Date.now()})`;
}

/** The note that travels with the file, for whoever opens the zip. */
export function themeReadme(name: string, app: string | null): string {
  return [
    `${name}${app ? ` — ${app}` : ""}`,
    "",
    `This is an app theme exported from your dashboard: ${THEME_FILE_NAME} holds the`,
    "colours, the sections and their order, the tab bar and the screen settings.",
    "",
    "To put it back, or to give this look to another brand:",
    "  App -> Themes -> Import theme, and choose this zip.",
    "It arrives as a draft, so nothing reaches a phone until you publish it.",
    "",
    "It is not the app itself. For a project you can build and install, use",
    "Code -> Download on any theme.",
    "",
    "Editing theme.json by hand is fine. Anything it does not name, or names",
    "wrongly, falls back to the default for that setting rather than breaking",
    "the import.",
  ].join("\n");
}
