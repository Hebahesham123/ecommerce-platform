/**
 * Naming and sizing a theme download.
 *
 * Kept away from the route that serves it so it can be tested without a
 * database, a storage bucket or a request — the rules here are the ones that
 * decide what lands in the merchant's Downloads folder, and that is worth
 * pinning down.
 *
 * Nothing in this file imports anything. That is on purpose: the check script
 * loads it straight through the TypeScript transpiler.
 */

/**
 * The most a theme download may weigh.
 *
 * A zip is built in memory before a byte of it is sent, so this is a real
 * ceiling rather than a policy — the dev server runs on a 2 GB heap and a
 * theme full of uncompressed hero photography would take it down rather than
 * fail. 250 MB is far above any theme (Shopify's own Dawn is about 5 MB) and
 * far below the heap.
 */
export const MAX_THEME_ZIP_BYTES = 250 * 1024 * 1024;

/** Files a theme does not need, and that only ever arrived by accident. */
export function isJunkPath(p: string): boolean {
  const path = String(p ?? "");
  return (
    path.startsWith("__MACOSX/") ||
    path.includes("/__MACOSX/") ||
    path.endsWith(".DS_Store") ||
    path.includes("/.git/") ||
    path.startsWith(".git/") ||
    /(^|\/)Thumbs\.db$/i.test(path)
  );
}

/**
 * A stored object's path, as it should appear inside the zip.
 *
 * Storage keys are `<prefix>/layout/theme.liquid`; the zip wants
 * `layout/theme.liquid`, so that unzipping gives a theme folder rather than a
 * folder named after a UUID. Returns "" for anything not actually under the
 * prefix, which the caller drops.
 */
export function zipEntryPath(prefix: string, full: string): string {
  const base = String(prefix ?? "").replace(/^\/+|\/+$/g, "");
  const path = String(full ?? "").replace(/^\/+/, "");
  if (!base) return path;
  if (path === base) return "";
  if (!path.startsWith(`${base}/`)) return "";
  return path.slice(base.length + 1);
}

/**
 * An ASCII file name, for the `filename=` half of Content-Disposition.
 *
 * Her theme names are Arabic as often as not, and a raw Arabic name in that
 * header is not a name a browser can read — RFC 6266 says the plain form is
 * ASCII. So the plain form gets a transliteration-free fallback and the real
 * name travels in `filename*`, which every browser since IE9 prefers. A name
 * with no ASCII in it at all becomes "theme", which is a worse name than hers
 * and a far better one than a corrupt download.
 */
export function asciiFileSlug(name: string, fallback = "theme"): string {
  const slug = String(name ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60)
    .replace(/-+$/g, "");
  return slug || fallback;
}

/**
 * The Content-Disposition value for a download.
 *
 * Both forms, always: the ASCII one so an old client gets something, and the
 * UTF-8 one so a current client gets her actual theme name. Quotes, newlines
 * and semicolons are stripped from the ASCII half rather than escaped — a
 * header is not the place to find out whether a theme name contained a quote.
 */
export function attachmentHeader(fileName: string): string {
  const safe = String(fileName ?? "")
    .replace(/[\r\n"\\;]/g, "")
    .trim();
  const ascii = /^[\x20-\x7e]+$/.test(safe) ? safe : `${asciiFileSlug(safe)}.zip`;
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(safe || ascii)}`;
}

/** `Montre ساعات` -> `Montre ساعات.zip`, with a name for the unnamed. */
export function themeZipName(name: string): string {
  const clean = String(name ?? "").trim().replace(/\.zip$/i, "");
  return `${clean || "theme"}.zip`;
}

/**
 * Why a download cannot happen, in a word the screen can translate, or null.
 *
 * Checked against the sizes the storage listing already reports, so an
 * oversized theme is refused before anything is fetched rather than part-way
 * through.
 */
export function downloadProblem(files: { size: number }[]): string | null {
  const list = Array.isArray(files) ? files : [];
  if (list.length === 0) return "theme_empty";
  const total = list.reduce((sum, f) => sum + (Number(f?.size) || 0), 0);
  if (total > MAX_THEME_ZIP_BYTES) return "theme_too_big";
  return null;
}
