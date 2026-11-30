/**
 * Gift card dates.
 *
 * Deliberately NOT server-only, unlike the rest of the gift card library: the
 * issue form needs the earliest allowed date to set the picker's `min`, and the
 * list needs to show an expiry as the Cairo day it ends on. Neither touches a
 * code, a hash or a secret, so neither needs to be kept off the client — and
 * importing the module that does would drag node:crypto into the browser
 * bundle, which is how this file came to exist.
 */

/**
 * Dates are Cairo days, not UTC ones.
 *
 * The shop is in Cairo and so is whoever reads "expires 1 December". Between
 * midnight and 02:00 Cairo (03:00 in summer) UTC is still on the previous day,
 * so a naive new Date() can call today yesterday - and a card issued at 01:00
 * for "tomorrow" would be refused as being today.
 *
 * Only the comparison happens here. The AUTHORITATIVE conversion - a date to
 * the last second of that day - is in 0075, because Postgres owns the timezone
 * database and Egypt's DST changes are already in it. Doing it twice, in two
 * languages, is how the two answers start to differ.
 */
const CAIRO = "Africa/Cairo";

/** Today in Cairo, as YYYY-MM-DD. */
export function cairoToday(): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: CAIRO,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

/** The earliest expiry a card may be given: tomorrow in Cairo, as YYYY-MM-DD. */
export function cairoTomorrow(): string {
  const d = new Date(cairoToday() + "T12:00:00Z");
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

/**
 * Is this date far enough out to be worth issuing?
 *
 * String comparison is exact for YYYY-MM-DD and sidesteps every parsing
 * question: both sides are already the same calendar's days.
 */
export function isExpiryAllowed(date: string | null | undefined): boolean {
  const d = String(date ?? "").trim();
  if (!d) return true; // no expiry is always fine
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return false;
  return d >= cairoTomorrow();
}

/**
 * The stored instant, shown as the Cairo day it ends on.
 *
 * Slicing the ISO string would show the UTC day, which for an expiry stored as
 * 21:59:59Z is the right date by luck and the wrong one in summer.
 */
export function formatGiftCardExpiry(
  at: string | null | undefined,
  lang: "ar" | "en" = "en",
): string {
  if (!at) return "";
  const d = new Date(at);
  if (Number.isNaN(d.getTime())) return "";
  return new Intl.DateTimeFormat(lang === "ar" ? "ar-EG" : "en-GB", {
    timeZone: CAIRO,
    year: "numeric",
    month: "short",
    day: "numeric",
  }).format(d);
}
