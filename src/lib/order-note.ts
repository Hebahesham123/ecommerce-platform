/**
 * The order's staff note: added to, never rewritten.
 *
 * A note is the record of what was agreed with a customer — "she'll collect
 * on Thursday", "charge the second pair at the sale price" — and a record
 * that can be rewritten afterwards is not much of a record. It used to be
 * written ONCE for that reason, which protected the record at the cost of the
 * thing a note is for: an order picks up a second instruction two days later,
 * and there was nowhere to put it.
 *
 * Appending protects the same thing. Everything already written has to still
 * be there, character for character, at the front of what is being saved, so
 * a line can be added as often as the order needs and nothing is ever lost.
 * Correcting a wording stays refused: until staff sign-ins exist (security
 * plan 3.3) an edit would be anonymous and indistinguishable from anyone
 * else's, which is the same reason TIMELINE_EDITING_ENABLED is off. A
 * correction goes in as a further line, and both readings stay visible.
 *
 * Deliberately import-free, so the rule can be exercised by a test directly
 * rather than only through a screen and a database.
 */

/** What a save would make the note, given what is on the order already. */
export function appendNote(existing: string | null | undefined, addition: string | null | undefined): string {
  const base = (existing ?? "").trim();
  const add = (addition ?? "").trim();
  if (!add) return base;
  return base ? `${base}\n\n${add}` : add;
}

/**
 * Whether a save may go through.
 *
 * - `added`     — there is new text at the end; write it and log it.
 * - `unchanged` — the same text again, which a double-click produces. Not an
 *                 error: it asks for the state the order is already in.
 * - `rewrites`  — something already written would be altered or removed.
 *                 Clearing a note lands here too, because "" starts with
 *                 nothing.
 */
export function noteChange(
  before: string | null | undefined,
  after: string | null | undefined,
): "added" | "unchanged" | "rewrites" {
  const b = (before ?? "").trim();
  const a = (after ?? "").trim();
  if (a === b) return "unchanged";
  if (b && !a.startsWith(b)) return "rewrites";
  return "added";
}
