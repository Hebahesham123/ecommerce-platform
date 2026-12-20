/**
 * Guards for the storefront's on-the-fly translation proxy (POST /shop/translate,
 * storefront-handler.ts). The injected Arabic translator sends the page's
 * visible Latin text there, and the server forwards it to a machine
 * translator. Pure, so scripts/check-translation-prompt.mjs can test it.
 *
 * - Only the store's own pages may call it: the Origin (or, failing that,
 *   the Referer) host must be the host the request came to.
 * - Per IP, at most TRANSLATE_LIMIT.max calls per minute (in memory: one
 *   server process, and a restart only forgets who was counted).
 * - Text that may be a customer's data, or is not words at all, is never sent
 *   on: it comes back unchanged. So are strings over MAX_TRANSLATE_LENGTH.
 * - Pages where customer data lives (account, checkout, orders, requests…)
 *   do not get the translator at all; they are translated in their own code.
 */

export const TRANSLATE_LIMIT = { max: 30, windowMs: 60_000 } as const;
export const MAX_TRANSLATE_LENGTH = 300;

/** Paths (under the mount) whose pages never get the in-browser translator. */
const NO_MACHINE_TRANSLATION = /^\/(?:account|checkout|cart\/checkout|order|orders|login|signup|requests|returns|exchange)(?:[/?#]|$)/i;

export function machineTranslationAllowed(path: string): boolean {
  return !NO_MACHINE_TRANSLATION.test(String(path ?? "/"));
}

type HeaderBag = { get(name: string): string | null };

const hostOf = (u: string | null): string | null => {
  if (!u) return null;
  try {
    return new URL(u).host.toLowerCase();
  } catch {
    return null;
  }
};

/** A host without a default port and without a leading "www.", so the same
 *  site compares equal however the proxy or the browser spelled it. */
const sameSite = (h: string): string =>
  h.trim().toLowerCase().replace(/:(?:80|443)$/, "").replace(/^www\./, "");

/**
 * Was this request sent by a page of this store? The Origin header when the
 * browser sends one, else the Referer; neither means no. Compared by host
 * (behind the proxy the request itself may say http while the page said https),
 * against every name the store may be reached by: the forwarded host the proxy
 * reports, the Host header, the request URL, and the configured store address
 * (NEXT_PUBLIC_SITE_URL, passed in as `siteUrl`). "www." and default ports
 * don't count as differences.
 */
export function fromOwnPage(headers: HeaderBag, requestUrl: string, siteUrl?: string | null): boolean {
  const raw = hostOf(headers.get("origin")) ?? hostOf(headers.get("referer"));
  if (!raw) return false;
  return isOwnHost(raw, headers, requestUrl, siteUrl);
}

/** Is this host one of the names the store is reached by (the forwarded host
 *  the proxy reports, the Host header, the request URL, the configured store
 *  address)? Behind the proxy the request URL alone is the internal address,
 *  so a page's own absolute URL would not match it. */
export function isOwnHost(host: string, headers: HeaderBag, requestUrl: string, siteUrl?: string | null): boolean {
  if (!host) return false;
  const own = new Set<string>();
  for (const h of [headers.get("x-forwarded-host"), headers.get("host"), hostOf(requestUrl), hostOf(siteUrl ?? null)]) {
    for (const part of String(h ?? "").split(",")) if (part.trim()) own.add(sameSite(part));
  }
  return own.has(sameSite(host));
}

/** The caller's address, as the proxy in front reports it. */
export function callerIp(headers: HeaderBag): string {
  const fwd = headers.get("x-forwarded-for");
  return ((fwd ? fwd.split(",")[0] : headers.get("x-real-ip")) ?? "").trim() || "unknown";
}

/** A fixed-window counter per key. `take(key)` is false once the key is over the limit. */
export function createRateLimiter(max: number, windowMs: number) {
  const seen = new Map<string, { start: number; count: number }>();
  return {
    take(key: string, now = Date.now()): boolean {
      if (seen.size > 20_000) for (const [k, v] of seen) if (now - v.start >= windowMs) seen.delete(k);
      const e = seen.get(key);
      if (!e || now - e.start >= windowMs) {
        seen.set(key, { start: now, count: 1 });
        return true;
      }
      e.count++;
      return e.count <= max;
    },
  };
}

const PRICE =
  /(?:EGP|LE|L\.E\.?|E£|ج\.?\s?م|[£$€])\s?\d|\d[\d,.\s]*\s?(?:EGP|LE\b|L\.E\.?|E£|ج\.?\s?م|[£$€])|\d+[.,]\d{2}\b/i;

/**
 * May this string go to the machine translator? No when it may be personal
 * data or an id (an "@", a phone-like run of 7+ digits, "#1234", a price),
 * when it has no letters at all, or when it is too long.
 */
export function translatable(s: string): boolean {
  const t = String(s ?? "").trim();
  if (!t || t.length > MAX_TRANSLATE_LENGTH) return false;
  if (!/\p{L}/u.test(t)) return false;
  if (t.includes("@")) return false;
  if (/(?:\d[\s-]?){7,}/.test(t)) return false;
  if (/#\s?\d/.test(t)) return false;
  if (PRICE.test(t)) return false;
  return true;
}
