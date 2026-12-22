/**
 * A mailbox password as pasted into Marketing → Email → Sender, cleaned of
 * what a copy-and-paste adds and the mail server would count as part of it:
 *
 *   - invisible characters (zero-width space / joiner, word joiner, BOM),
 *     which never belong in a password;
 *   - no-break and narrow spaces (what a web page's "abcd efgh ijkl mnop"
 *     often copies as) are read as plain spaces;
 *   - spaces, tabs and line breaks at either end;
 *   - an app password shown in four groups of four letters (Google's
 *     "abcd efgh ijkl mnop", 16 letters) loses the spaces between the groups:
 *     the password is the 16 letters.
 *
 * Anything else, spaces inside a password included, is kept exactly as typed.
 * Pure: also used when the saved value is read, so a password saved before
 * this with one of those characters works without being typed again.
 */
export function cleanSmtpPassword(raw: unknown): string {
  let p = raw == null ? "" : String(raw);
  p = p.replace(/[\u200B-\u200D\u2060\uFEFF]/g, "");
  p = p.replace(/[\u00A0\u2007\u202F]/g, " ");
  p = p.replace(/^[\s]+|[\s]+$/g, "");
  if (/^[A-Za-z]{4}(?:[ \t]+[A-Za-z]{4}){3}$/.test(p)) p = p.replace(/[ \t]+/g, "");
  return p;
}
