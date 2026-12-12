import "server-only";

import { headers } from "next/headers";
import { isAdminRequest } from "@/lib/admin-guard";
import { getAppTheme, getThemeById } from "@/lib/app-theme-service";
import type { AppTheme } from "@/lib/app-theme";

/**
 * Which app is asking, and which of its themes to answer with.
 *
 * Three endpoints need this and they must agree, or the home screen and the
 * theme it is drawn with could come from two different apps.
 *
 * ---
 *
 * **Which app.** `x-app-id`, which a generated project sends on every request
 * (api.ts), or `?app=` for the preview, which is a browser page rather than a
 * phone. Neither is required and neither is trusted for anything: an id picks
 * which public theme to answer with, and resolveBrand turns anything it does
 * not recognise — including nothing at all — into the default app. That is
 * what keeps every build already on a phone working: those were generated
 * before this header existed and send no id.
 *
 * **Which theme.** `?theme=` names a draft, and it is honoured only for a
 * request that carries the dashboard login. A draft is an unannounced
 * campaign: the Ramadan prices, the sale that starts on Thursday. Guessing a
 * row id is unlikely and "unlikely" is not a permission, so a shopper asking
 * for one gets the live theme exactly as if they had not asked.
 */

/** The app id a request names, or null for "whichever is the default". */
export function askedAppId(request?: Request): string | null {
  if (!request) return null;
  try {
    const header = request.headers.get("x-app-id");
    if (header && header.trim()) return header.trim();
    const asked = new URL(request.url).searchParams.get("app");
    return asked && asked.trim() ? asked.trim() : null;
  } catch {
    return null;
  }
}

/** The theme id a request names, which only an admin gets to choose. */
export function askedThemeId(request?: Request): string | null {
  if (!request) return null;
  try {
    const asked = new URL(request.url).searchParams.get("theme");
    return asked && asked.trim() ? asked.trim() : null;
  } catch {
    return null;
  }
}

/**
 * The theme this request should be answered with.
 *
 * Falling through to getAppTheme is the important part, and it happens in
 * three cases that all mean the same thing: no theme was named, a theme was
 * named by someone who is not signed in to the dashboard, or a theme was
 * named that is not there any more. In every one of them the answer is the
 * app's live theme rather than an error.
 */
export async function themeForRequest(request?: Request): Promise<AppTheme> {
  const draft = askedThemeId(request);
  if (draft && (await isAdminRequest())) {
    const theme = await getThemeById(draft);
    if (theme) return theme;
  }
  return getAppTheme(askedAppId(request));
}

/**
 * The same question for a server component, which has no Request to read.
 *
 * Only the header is available here; a page's own query string is not this
 * module's business.
 */
export async function appIdFromHeaders(): Promise<string | null> {
  try {
    const value = (await headers()).get("x-app-id");
    return value && value.trim() ? value.trim() : null;
  } catch {
    return null;
  }
}
