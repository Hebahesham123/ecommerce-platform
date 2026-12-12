/**
 * Apps, and the themes inside them.
 *
 * The app side used to have one of everything (0023: "A store has one app").
 * Now it has two levels: a *brand* is an app's identity — the dashboard label
 * and the bundle id the stores know it by — and a *theme* is one look inside
 * that app, of which one is live and the rest are drafts.
 *
 * Every rule that decides which of them is the right one lives here, with no
 * imports, so the rules can be tested without a database and the same answer
 * is given on the server, in an action and in the editor. The questions are
 * small and the wrong answer to any of them is an app going dark or a draft
 * reaching a phone, which is exactly the sort of thing worth pinning down in
 * one place.
 */

export type Brand = {
  id: string;
  name: string;
  /** com.something.app, or null to let the generator derive one. */
  bundleId: string | null;
  isDefault: boolean;
  createdAt?: string;
};

export type ThemeRow = {
  id: string;
  appId: string;
  name: string;
  isLive: boolean;
  updatedAt?: string;
  createdAt?: string;
};

/**
 * What the generator needs to know about which app it is building.
 *
 * Only identity: the id the generated client puts on every request, and the
 * bundle id the stores know the app by. Nothing about the *look* is in here on
 * purpose — that all stays in the theme's own settings, which is what lets a
 * seasonal theme change the logo and the name rather than only the colours.
 */
export type AppIdentity = {
  id: string;
  name?: string | null;
  bundleId?: string | null;
};

/** A name a package manager, an Android id and a URL will all accept. */
export function brandSlug(name: string): string {
  const cleaned = String(name ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return cleaned || "app";
}

/**
 * Which app is being asked about.
 *
 * The named one, else the default, else the first — and that order matters in
 * both directions. An app already installed on a phone sends no id at all
 * (every build before this change, and every build whose generated api.ts
 * predates it), so no id has to mean "the one app this store has always had",
 * never "no app". An id nobody recognises means the same: a phone whose brand
 * has since been deleted still opens on the shop's own theme rather than on
 * nothing.
 */
export function resolveBrand(brands: Brand[], askedId?: string | null): Brand | null {
  const list = Array.isArray(brands) ? brands : [];
  if (!list.length) return null;
  const asked = String(askedId ?? "").trim();
  if (asked) {
    const found = list.find((b) => b.id === asked);
    if (found) return found;
  }
  return list.find((b) => b.isDefault) ?? list[0];
}

/**
 * The theme an app is showing.
 *
 * The database keeps one live per app by trigger, so finding two means
 * something went around it; the newest wins rather than whichever the query
 * happened to return first, so at least the answer is stable.
 */
export function liveThemeOf(themes: ThemeRow[]): ThemeRow | null {
  const live = (Array.isArray(themes) ? themes : []).filter((t) => t.isLive);
  if (!live.length) return null;
  if (live.length === 1) return live[0];
  return [...live].sort((a, b) => String(b.updatedAt ?? "").localeCompare(String(a.updatedAt ?? "")))[0];
}

export type Refusal = { ok: true } | { ok: false; error: string };

/**
 * Deleting an app.
 *
 * Refused for the last one and for the default one. The last one would leave
 * the installed apps with no theme to read; the default one is what every
 * phone that sends no id falls back to, so taking it away would point those
 * phones at some other brand's look. Making another app the default first is
 * one click, and it says what is about to happen.
 */
export function canDeleteBrand(brands: Brand[], id: string): Refusal {
  const list = Array.isArray(brands) ? brands : [];
  const brand = list.find((b) => b.id === id);
  if (!brand) return { ok: false, error: "brand_not_found" };
  if (list.length <= 1) return { ok: false, error: "last_brand" };
  if (brand.isDefault) return { ok: false, error: "default_brand" };
  return { ok: true };
}

/**
 * Deleting a theme.
 *
 * The live one is refused: an app with nothing live is an app that opens on
 * whatever the code falls back to rather than on the shop. Publishing another
 * one first is the way to retire it, and that is also the moment to look at
 * what replaces it.
 */
export function canDeleteTheme(themes: ThemeRow[], id: string): Refusal {
  const list = Array.isArray(themes) ? themes : [];
  const theme = list.find((t) => t.id === id);
  if (!theme) return { ok: false, error: "theme_not_found" };
  const siblings = list.filter((t) => t.appId === theme.appId);
  if (siblings.length <= 1) return { ok: false, error: "last_theme" };
  if (theme.isLive) return { ok: false, error: "live_theme" };
  return { ok: true };
}

/** "Default" → "Default (copy)" → "Default (copy 2)", never a name already taken. */
export function duplicateName(existing: string[], from: string): string {
  const taken = new Set(
    (Array.isArray(existing) ? existing : []).map((n) => String(n ?? "").trim().toLowerCase()),
  );
  const base = String(from ?? "").trim() || "Theme";
  const first = `${base} (copy)`;
  if (!taken.has(first.toLowerCase())) return first;
  for (let n = 2; n < 500; n += 1) {
    const next = `${base} (copy ${n})`;
    if (!taken.has(next.toLowerCase())) return next;
  }
  return `${base} (copy ${Date.now()})`;
}

/** A name for a new app that is not one of the names already on screen. */
export function newBrandName(existing: string[], wanted?: string | null): string {
  const taken = new Set(
    (Array.isArray(existing) ? existing : []).map((n) => String(n ?? "").trim().toLowerCase()),
  );
  const base = String(wanted ?? "").trim() || "New app";
  if (!taken.has(base.toLowerCase())) return base;
  for (let n = 2; n < 500; n += 1) {
    const next = `${base} ${n}`;
    if (!taken.has(next.toLowerCase())) return next;
  }
  return `${base} ${Date.now()}`;
}

/**
 * A bundle id, or null.
 *
 * Null is a real answer and not a failure: the generator derives one from the
 * store name, which is what it did before there was anywhere to keep one, so
 * a brand nobody has typed an id for still downloads a project that builds.
 * What is rejected is a *nearly* valid id — Apple and Google both refuse
 * anything but letters, digits and dots, and an id cannot be changed after
 * publishing, so a typo saved here is a typo forever.
 */
export function normalizeBundleId(raw: unknown): string | null {
  const text = String(raw ?? "").trim();
  if (!text) return null;
  return /^[a-zA-Z][a-zA-Z0-9]*(\.[a-zA-Z][a-zA-Z0-9]*){2,}$/.test(text) ? text : null;
}

/** True when text was typed but is not a usable bundle id, so saying so is right. */
export function isBadBundleId(raw: unknown): boolean {
  const text = String(raw ?? "").trim();
  return text.length > 0 && normalizeBundleId(text) === null;
}
