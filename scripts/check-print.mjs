// What must never reach paper.
//
// "Print order page" prints the admin screen itself, so whether something is
// printed is decided by a class on a div — the easiest thing in the codebase
// to lose in an unrelated refactor, and the loss is silent. Nobody checks a
// printout for an absence. So each internal block is named here.
//
// The packing slip is checked the same way: it goes in the box, and the
// order's note field is also where staff write things not meant to be read
// by the person opening it.
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");

const page = read("src/app/(admin)/orders/order-detail-page.tsx");
const layout = read("src/app/(admin)/layout.tsx");
const css = read("src/app/globals.css");
const slip = read("src/lib/packing-slip.ts");

let pass = 0, fail = 0;
const ok = (name, cond, extra = "") => {
  if (cond) { pass++; console.log("  ok   " + name); }
  else { fail++; console.log("  FAIL " + name + (extra ? "  -> " + extra : "")); }
};

// The class has to actually do something, and win against whatever styles the
// element already carries.
ok("globals.css hides .no-print when printing",
   /@media print \{[^}]*\.no-print \{ display: none !important; \}/.test(css));

/**
 * The block at `marker` must be inside, or carry, a no-print.
 *
 * The window reaches backwards as well as forwards: some blocks hold the
 * class themselves, others sit inside a wrapper that opens on the line above.
 * Looking only forwards passes the first kind and fails the second, which is
 * a test that reports a leak where there is none — and would have been
 * "fixed" by deleting the assertion.
 */
const hidden = (label, marker) => {
  const i = page.indexOf(marker);
  if (i === -1) { fail++; console.log(`  FAIL ${label} — block not found (renamed?)`); return; }
  ok(label, page.slice(Math.max(0, i - 160), i + 400).includes("no-print"));
};

hidden("the timeline (staff comments) is not printed", "{/* Timeline");
hidden("the staff note is not printed", "<NotesCard");
hidden("tags are not printed", "<TagsCard");
hidden("the courier card is not printed", "{/* Courier / shipping");
hidden("the conversion summary is not printed", "{/* Conversion summary");
hidden("the order risk score is not printed", "{/* Order risk");
hidden("the action buttons are not printed", "{/* The action buttons do nothing on paper");

ok("the dashboard sidebar is not printed", /<aside className="no-print/.test(layout));

// ---- what SHOULD still print ----------------------------------------------
// A printed order with no items or no address would be useless; make sure the
// hiding never creeps onto them.
const visible = (label, marker) => {
  const i = page.indexOf(marker);
  if (i === -1) { fail++; console.log(`  FAIL ${label} — block not found`); return; }
  ok(label, !page.slice(i, i + 200).includes("no-print"));
};
visible("the items and money still print", "{/* Payment");
// The fulfillment block is a component now, so the marker is the call rather
// than the comment that used to sit above it. Same question: the cards must
// not be hidden from a printed order, only the buttons on them.
visible("the fulfillment state still prints", "<FulfillmentCards");

// ---- the packing slip ------------------------------------------------------
ok("the slip no longer takes a note at all", !/\bnote: string \| null;/.test(slip));
ok("the slip prints no note block", !/Customer note/.test(slip));
ok("the slip still prints what to collect", /Collect on delivery/.test(slip));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
