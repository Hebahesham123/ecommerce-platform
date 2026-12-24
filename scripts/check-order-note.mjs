// The order's staff note: editable, with every earlier wording kept on the
// timeline - and a refused save never silent.
//
// The note was append-only until the owner asked for it to be editable
// (2026-12-06). What protects the record now is the timeline row every save
// writes with the wording before and after, and nothing deletes a timeline
// row. The first half of this file holds the rule to its transitions; the
// second reads the action and the screen, because "nothing happened" was once
// a drawing bug (the error was rendered in the branch hidden while typing).
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { pathToFileURL } from "url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
// Normalised on the way in: git checks these files out with CRLF on Windows,
// and an assertion matching across a line break must not depend on that.
const read = (p) =>
  fs.readFileSync(path.join(ROOT, p), "utf8").split("\r\n").join("\n");

// order-note.ts imports nothing, so node runs the real module.
const { appendNote, noteChange } =
  await import(pathToFileURL(path.join(ROOT, "src/lib/order-note.ts")).href);

let pass = 0, fail = 0;
const is = (name, got, want) => {
  if (JSON.stringify(got) === JSON.stringify(want)) { pass++; console.log("  ok   " + name); }
  else { fail++; console.log(`  FAIL ${name}\n         got  ${JSON.stringify(got)}\n         want ${JSON.stringify(want)}`); }
};
const ok = (name, cond, extra = "") => {
  if (cond) { pass++; console.log("  ok   " + name); }
  else { fail++; console.log("  FAIL " + name + (extra ? "  -> " + extra : "")); }
};

console.log("\nadding a line (still used by other callers)\n");

is("the first note is just the note", appendNote("", "Collecting Thursday"), "Collecting Thursday");
is("a second note goes under the first",
   appendNote("Collecting Thursday", "Charge the sale price"),
   "Collecting Thursday\n\nCharge the sale price");
is("an empty addition changes nothing", appendNote("A", "   "), "A");
is("null is survivable", appendNote(null, null), "");

console.log("\nwhat a save does\n");

is("writing the first note is adding", noteChange("", "A"), "added");
is("adding under it is adding", noteChange("A", "A\n\nB"), "added");
is("the same text again is not an error", noteChange("A", "A"), "unchanged");
is("…nor is the same text with stray whitespace", noteChange("A", "  A \n"), "unchanged");
is("nothing to nothing", noteChange("", ""), "unchanged");
is("rewording what is there is an edit", noteChange("Collect Thursday", "Collect Friday"), "edited");
is("deleting the first line is an edit", noteChange("A\n\nB", "B"), "edited");
is("inserting above is an edit", noteChange("B", "A\n\nB"), "edited");
is("clearing the note is its own case", noteChange("A", ""), "cleared");

console.log("\nthe action keeps what the note used to say\n");

const actions = read("src/app/(admin)/orders/actions.ts");
ok("saveAdminNote asks the shared rule",
   /const change = noteChange\(before, after\);/.test(actions));
ok("…and no longer refuses an edit", !/error: "note_locked"/.test(actions));
ok("the same text again is a no-op, not a second timeline entry",
   /if \(change === "unchanged"\) return \{ ok: true, data: null \};/.test(actions));
ok("the action checks the admin first",
   /export async function saveAdminNote[\s\S]{0,200}await require(?:Admin|Write|AnySection|Owner)\([^)]*\)/.test(actions));
ok("both wordings are kept on the timeline",
   /meta: \{ note_before: before, note_after: after/.test(actions));
ok("an edit and a removal say so on the timeline",
   /"Note removed"/.test(actions) && /"Note edited"/.test(actions));

console.log("\nthe screen\n");

const ui = read("src/app/(admin)/orders/order-detail-page.tsx");
ok("a refusal is shown while the box is still open",
   /\{err && <p className="mt-1 text-xs text-rose-600">\{err\}<\/p>\}[\s\S]{0,400}onClick=\{save\}/.test(ui));
ok("…and still lands if the box has closed",
   /\{!editing && err && <p className="mt-1 text-xs text-rose-600">\{err\}<\/p>\}/.test(ui));
ok("a slow save says so instead of looking dead",
   /setBusy\(true\);[\s\S]{0,200}await saveAdminNote/.test(ui));
ok("the page is told the new text", /^\s{4}onSaved\(next\);$/m.test(ui));
ok("…and updates the order it is holding",
   /onSaved=\{\(note\) =>\s*\n?\s*setD\(\(prev\) => \(prev \? \{ \.\.\.prev, adminNote: note \|\| null \} : prev\)\)/.test(ui));

const cardStart = ui.indexOf("function NotesCard(");
const card = cardStart < 0 ? "" : ui.slice(cardStart, ui.indexOf("\nfunction ", cardStart + 1));
ok("the card was found", card.length > 400, String(card.length));
ok("the box opens holding the whole note, so it can be edited",
   /setText\(existing\)/.test(card) && /value=\{text\}/.test(card));
ok("the edit control is always there", /\{!editing && \(\s*\n\s*<button/.test(card));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
