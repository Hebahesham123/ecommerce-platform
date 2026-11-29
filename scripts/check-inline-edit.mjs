// The order editor lives in the page, not over it.
//
// "Not a popup" is a property of where one JSX element sits — the kind of
// thing a later refactor undoes without anyone noticing, especially since
// wrapping an action in <Modal> is how every other action on this page
// works. So the position is asserted rather than assumed.
//
// Its own file rather than appended to check-order-edit, whose ok() compares
// values instead of truthiness; mixing the two conventions in one file is
// how the first attempt at this got written wrong.
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const page = fs.readFileSync(path.join(ROOT, "src/app/(admin)/orders/order-detail-page.tsx"), "utf8");
const panel = page.slice(page.indexOf("function OrderEditorPanel"));

let pass = 0, fail = 0;
const ok = (name, cond, extra = "") => {
  if (cond) { pass++; console.log("  ok   " + name); }
  else { fail++; console.log("  FAIL " + name + (extra ? "  -> " + extra : "")); }
};

ok("the editor exists", /function OrderEditorPanel/.test(page));
ok("nothing still calls it a modal", !/EditOrderModal/.test(page));
ok("it is a card in the flow, not a dialog", /<div\s*\n\s*ref=\{panelRef\}/.test(panel));
ok("it is not wrapped in <Modal>", !/<Modal[\s\S]{0,3000}Editing this order/.test(panel));
ok("it carries its own heading, since it sits among other cards",
   /Editing this order/.test(panel));
ok("Save and Cancel are in the card itself",
   /Editing this order[\s\S]{0,700}Save changes/.test(panel));
ok("it brings itself into view when it opens", /scrollIntoView/.test(panel));

// Where it renders matters as much as what it is: putting it among the
// dialogs at the bottom would read the same in a diff and be wrong on screen.
const mainCol = page.slice(page.indexOf("{/* Main column */}"), page.indexOf("{/* Fulfillment */}"));
ok("it renders at the top of the main column", mainCol.includes("<OrderEditorPanel"));
ok("it is not rendered among the dialogs",
   !page.slice(page.indexOf("{/* Modals */}")).includes("<OrderEditorPanel"));

// The order must stay readable while it is open — that is the whole point.
ok("the order's own cards are not hidden while editing",
   !/modal === "edit"[\s\S]{0,200}\?\s*null/.test(page));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
