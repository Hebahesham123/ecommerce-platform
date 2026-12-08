import "server-only";
import crypto from "crypto";
import type { UtmParams } from "@/lib/email";

/**
 * The links inside a marketing email, the way Shopify Email does them:
 *
 *  - every link goes through /api/email/c/<token>, which records the click and
 *    redirects; the destination is signed so the redirect cannot be pointed
 *    anywhere else (no open redirect);
 *  - every web link also carries the email's UTM tags (⋯ → Edit UTM
 *    parameters; by default utm_source=email / utm_medium=email /
 *    utm_campaign=<campaign>), so visits show up under the campaign in
 *    Analytics; a link with UTM tags of its own keeps those;
 *  - a 1×1 image at the end records the open (/api/email/o/<token>);
 *  - the unsubscribe link (/api/email/u/<token>) is the recipient's own and
 *    needs nothing else to work.
 *
 * The token is random per recipient per campaign; the signing key is
 * EMAIL_LINK_SECRET, or one derived from this deployment's own database key
 * when that is not set. With neither there is no key, and signing fails
 * rather than using one every deployment would share.
 */

function secret(): string {
  const own = (process.env.EMAIL_LINK_SECRET ?? "").trim();
  if (own) return own;
  const base = (process.env.DATABASE_API_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || "").trim();
  if (!base) throw new Error("Email links can't be signed: set EMAIL_LINK_SECRET (or the database key).");
  return crypto.createHmac("sha256", base).update("email-links/v1").digest("hex");
}

export function newToken(): string {
  return crypto.randomBytes(18).toString("base64url");
}

export function signLink(token: string, url: string): string {
  return crypto.createHmac("sha256", secret()).update(`${token}\n${url}`).digest("base64url").slice(0, 22);
}

export function verifyLink(token: string, url: string, sig: string): boolean {
  const want = Buffer.from(signLink(token, url));
  const got = Buffer.from(String(sig ?? ""));
  return want.length === got.length && crypto.timingSafeEqual(want, got);
}

/**
 * The public address of this store, for links inside emails: the
 * deployment's NEXT_PUBLIC_SITE_URL. Never another store's: without it,
 * sending is refused (see sendBlocker), and in development it is the local
 * server.
 */
export function siteBase(): string {
  const raw = (process.env.NEXT_PUBLIC_SITE_URL ?? "").trim().replace(/\/+$/, "");
  if (raw) return raw;
  return process.env.NODE_ENV === "production" ? "" : `http://localhost:${process.env.PORT || 3000}`;
}

/**
 * Why marketing email can't go out from this deployment yet, as an error code
 * (email-errors.ts), or null: no public address for its links, or no key to
 * sign them with.
 */
export function sendBlocker(): string | null {
  if (!siteBase()) return "site_url_missing";
  try {
    secret();
  } catch {
    return "link_secret_missing";
  }
  return null;
}

const hostOf = (u: string | undefined) => {
  try {
    return u ? new URL(u.trim()).hostname.toLowerCase() : "";
  } catch {
    return "";
  }
};

/**
 * The hosts api/email/image may read pictures from: this store's own site,
 * its media storage (S3_PUBLIC_URL) and its own Supabase project. Pictures
 * anywhere else (stock photos, other sites) are sent as they are.
 */
export function cropHosts(): string[] {
  const hosts = [
    siteBase(),
    process.env.S3_PUBLIC_URL,
    process.env.R2_PUBLIC_URL,
    process.env.NEXT_PUBLIC_SUPABASE_URL,
    process.env.DATABASE_API_URL,
  ].map(hostOf);
  return [...new Set(hosts.filter(Boolean))];
}

export const unsubscribeUrl = (token: string) => `${siteBase()}/api/email/u/${encodeURIComponent(token)}`;
export const openPixelUrl = (token: string) => `${siteBase()}/api/email/o/${encodeURIComponent(token)}`;

function clickUrl(token: string, dest: string): string {
  const u = Buffer.from(dest).toString("base64url");
  return `${siteBase()}/api/email/c/${encodeURIComponent(token)}?u=${u}&s=${signLink(token, dest)}`;
}

export function decodeDest(u: string): string {
  try {
    return Buffer.from(String(u ?? ""), "base64url").toString("utf8");
  } catch {
    return "";
  }
}

const slug = (s: string) =>
  s
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60) || "email";

/** The tags an email's links get: its own settings, or email / email / <campaign name>. Null when turned off. */
export function utmTags(utm: UtmParams | undefined, campaign: string): Record<"utm_source" | "utm_medium" | "utm_campaign", string> | null {
  if (utm?.enabled === false) return null;
  return {
    utm_source: (utm?.source ?? "").trim() || "email",
    utm_medium: (utm?.medium ?? "").trim() || "email",
    utm_campaign: (utm?.campaign ?? "").trim() || slug(campaign),
  };
}

/** A link with the UTM tags added. A link that has UTM tags of its own keeps just those. */
export function withUtm(dest: string, tags: Record<string, string> | null): string {
  if (!tags) return dest;
  try {
    const u = new URL(dest);
    if ([...u.searchParams.keys()].some((k) => k.toLowerCase().startsWith("utm_"))) return dest;
    for (const [k, v] of Object.entries(tags)) if (v) u.searchParams.set(k, v);
    return u.toString();
  } catch {
    return dest;
  }
}

/**
 * Make a rendered email trackable: wrap every web link, add the UTM tags, add
 * the open pixel. Unsubscribe and mailto/tel links are left untouched.
 */
export function trackEmailHtml(html: string, token: string, campaign: string, utm?: UtmParams): string {
  const unsub = unsubscribeUrl(token);
  const tags = utmTags(utm, campaign);
  const out = html.replace(/href="([^"]+)"/gi, (m, raw: string) => {
    const href = raw.replace(/&amp;/g, "&");
    if (!/^https?:\/\//i.test(href) || href === unsub) return m;
    const dest = withUtm(href, tags);
    return `href="${clickUrl(token, dest).replace(/&/g, "&amp;")}"`;
  });
  const pixel = `<img src="${openPixelUrl(token)}" width="1" height="1" alt="" style="display:block;width:1px;height:1px;border:0;opacity:0">`;
  return out.includes("</body>") ? out.replace("</body>", `${pixel}</body>`) : out + pixel;
}

/** A plain-text part for clients (and spam filters) that want one. */
export function htmlToText(html: string): string {
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, "")
    .replace(/<div style="display:none[\s\S]*?<\/div>/i, "")
    .replace(/<a [^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi, (_m, href, text) => `${String(text).replace(/<[^>]+>/g, "").trim()} (${String(href).replace(/&amp;/g, "&")})`)
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|h\d|tr|li)>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
