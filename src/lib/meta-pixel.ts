import "server-only";
import { pixelBaseCode } from "@/lib/meta";
import { getMetaConfig, invalidateMetaConfig } from "@/lib/meta-config";

/**
 * The one place that decides which Meta Pixel this store fires.
 *
 * It used to be two places: the theme renderer read `meta_connection`, while
 * the root layout carried an id hardcoded in source. A merchant pasting their
 * own id into the dashboard would still have someone else's pixel firing on
 * every /store page — which makes "just paste your id" a lie.
 *
 * Read through lib/meta-config (cached a minute, dropped when the dashboard
 * saves), so switching Meta accounts takes effect on the next page view.
 */

/** Forget the cached settings (call after the pixel or tokens change). */
export function invalidatePixelSnippet(): void {
  invalidateMetaConfig();
}

/** The <script> block to inject, or "" when no pixel is configured or enabled. */
export async function getPixelSnippet(): Promise<string> {
  try {
    const cfg = await getMetaConfig();
    if (!cfg.pixelEnabled || !/^\d{8,20}$/.test(cfg.pixelId)) return "";
    return pixelBaseCode(cfg.pixelId, { capi: cfg.capiEnabled });
  } catch {
    return "";
  }
}

/**
 * Meta's domain verification tag (Business settings -> Brand safety ->
 * Domains -> "Meta-tag"). Belongs in <head>; "" when not set.
 */
export async function getDomainVerificationCode(): Promise<string> {
  try {
    const code = (await getMetaConfig()).domainVerification;
    return /^[a-z0-9]{10,64}$/i.test(code) ? code : "";
  } catch {
    return "";
  }
}
