/**
 * The order's staff note: editable, and every version kept.
 *
 * A note is the record of what was agreed with a customer — "she'll collect
 * on Thursday", "charge the second pair at the sale price". The owner asked
 * for it to be editable like any note (2026-12-06), so it is: reworded,
 * shortened or cleared. What makes that safe is the order's timeline, not a
 * lock on the box: every save writes an order_events row carrying the wording
 * before and after, and nothing deletes a timeline row. So the note shows the
 * current text, and the history still shows every earlier one and when it
 * changed.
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
 * What a save does to the note, which decides the line it leaves on the
 * timeline.
 *
 * - `added`     — the old text is all still there, with more after it.
 * - `unchanged` — the same text again, which a double-click produces. Not an
 *                 error, and no second timeline line.
 * - `edited`    — something already written was reworded or taken out.
 * - `cleared`   — the note was emptied.
 */
export function noteChange(
  before: string | null | undefined,
  after: string | null | undefined,
): "added" | "unchanged" | "edited" | "cleared" {
  const b = (before ?? "").trim();
  const a = (after ?? "").trim();
  if (a === b) return "unchanged";
  if (b && !a) return "cleared";
  if (b && !a.startsWith(b)) return "edited";
  return "added";
}
