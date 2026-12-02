// The order's staff note: added to, never rewritten - and never silently.
//
// Two bugs sat on top of each other here. The note was written ONCE, so a
// second instruction two days later had nowhere to go; and the refusal was
// rendered in the branch that is hidden while you are typing, so a refused
// save looked exactly like a save that did nothing. The first half of this
// file holds the rule to the four transitions it has to get right; the second
// reads the screen, because "nothing happened" was a drawing bug.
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

console.log("\nadding a line\n");

is("the first note is just the note", appendNote("", "Collecting Thursday"), "Collecting Thursday");
is("a second note goes under the first",
   appendNote("Collecting Thursday", "Charge the sale price"),
   "Collecting Thursday\n\nCharge the sale price");
// The reported bug, in one line: a third must work exactly like a second.
is("and a third under that",
   appendNote("A\n\nB", "C"),
   "A\n\nB\n\nC");
is("whitespace around the addition is not kept", appendNote("A", "   B   "), "A\n\nB");
is("an empty addition changes nothing", appendNote("A", "   "), "A");
is("an empty addition to an empty note is empty", appendNote("", ""), "");
is("null is survivable", appendNote(null, null), "");

console.log("\nwhat a save is allowed to do\n");

is("writing the first note is adding", noteChange("", "A"), "added");
is("adding under it is adding", noteChange("A", "A\n\nB"), "added");
is("adding under two is adding", noteChange("A\n\nB", "A\n\nB\n\nC"), "added");
// A double-click sends the same text twice. That is not an error: it asks for
// the state the order is already in.
is("the same text again is not an error", noteChange("A", "A"), "unchanged");
is("…nor is the same text with stray whitespace", noteChange("A", "  A \n"), "unchanged");
is("nothing to nothing", noteChange("", ""), "unchanged");

// The record property: what is written stays written.
is("rewording what is there is refused", noteChange("Collect Thursday", "Collect Friday"), "rewrites");
is("deleting the first line is refused", noteChange("A\n\nB", "B"), "rewrites");
is("clearing the note is refused", noteChange("A", ""), "rewrites");
is("inserting above is refused", noteChange("B", "A\n\nB"), "rewrites");
is("changing one character is refused", noteChange("A\n\nB", "A\n\nB2".replace("A", "a")), "rewrites");

console.log("\nthe action enforces it, the screen does not just hide it\n");

const actions = read("src/app/(admin)/orders/actions.ts");
ok("saveAdminNote asks the shared rule",
   /const change = noteChange\(before, after\);/.test(actions));
ok("…and refuses a rewrite", /if \(change === "rewrites"\) return \{ ok: false, error: "note_locked" \};/.test(actions));
ok("…before it writes anything",
   actions.indexOf('error: "note_locked"') < actions.indexOf('.update({ admin_note:'));
ok("the same text again is a no-op, not a second timeline entry",
   /if \(change === "unchanged"\) return \{ ok: true, data: null \};/.test(actions));
ok("the guard runs on the server, not only in the screen",
   /export async function saveAdminNote[\s\S]{0,200}await requireAdmin\(\)/.test(actions));
ok("both wordings are kept on the timeline",
   /meta: \{ note_before: before, note_after: after \}/.test(actions));

const ui = read("src/app/(admin)/orders/order-detail-page.tsx");
// The actual "I press save and nothing happens": err was only rendered in the
// branch that is hidden while the textarea is open.
ok("a refusal is shown while the box is still open",
   /\{err && <p className="mt-1 text-xs text-rose-600">\{err\}<\/p>\}[\s\S]{0,400}onClick=\{save\}/.test(ui));
ok("…and still lands if the box has closed",
   /\{!editing && err && <p className="mt-1 text-xs text-rose-600">\{err\}<\/p>\}/.test(ui));
ok("a slow save says so instead of looking dead",
   /setBusy\(true\);[\s\S]{0,200}await saveAdminNote/.test(ui) && /disabled=\{busy \|\| !addition\.trim\(\)\}/.test(ui));
ok("saving an empty addition is not offered", /if \(!addition\.trim\(\) \|\| busy\) return;/.test(ui));

// The second half of "nothing changes": the page kept the old note, so the
// next addition was appended to text that was one line out of date.
// As a statement, not as the word appearing somewhere: a commented-out call
// would satisfy a looser pattern and leave the page holding the old note.
ok("the page is told the new text", /^\s{4}onSaved\(next\);$/m.test(ui));
ok("…and updates the order it is holding",
   /onSaved=\{\(note\) =>\s*\n?\s*setD\(\(prev\) => \(prev \? \{ \.\.\.prev, adminNote: note \|\| null \} : prev\)\)/.test(ui));

// The box must not pretend the old text is editable. Scoped to the card, so
// an unrelated `note` field in another modal cannot answer for it.
const cardStart = ui.indexOf("function NotesCard(");
const card = cardStart < 0 ? "" : ui.slice(cardStart, ui.indexOf("\nfunction ", cardStart + 1));
ok("the card was found", card.length > 400, String(card.length));
ok("the box takes the new line only, never the whole note",
   /value=\{addition\}/.test(card) && !/value=\{note\}/.test(card));
ok("what is already written is drawn outside the box, not inside it",
   /\{existing \|\| \(ar \? "لا توجد ملاحظة بعد\." : "No note yet\."\)\}/.test(card));
ok("the screen builds the value with the same function the action checks",
   /const next = appendNote\(existing, addition\);/.test(ui));
ok("the add control is always there, however many notes exist",
   /\{!editing && \(\s*\n\s*<button/.test(ui) && !/!editing && !locked/.test(ui));
ok("nothing is written once any more", !/const locked = initial\.trim\(\)\.length > 0;/.test(ui));

const errors = read("src/app/(admin)/orders/order-ui.tsx");
ok("the refusal says what to do instead, in both languages",
   /note_locked: \{[\s\S]{0,300}can only be added to/.test(errors)
   && /note_locked: \{[\s\S]{0,300}الإضافة إلى الملاحظة/.test(errors));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
