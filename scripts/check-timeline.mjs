// Timeline entries: which ones may be edited or deleted.
//
// The interesting failure is not the regex itself, it is drift: getOrderTimeline
// invents ids for the entries it derives from the order, the payments and the
// fulfillments, and isEditableEntry has to reject every one of those prefixes.
// Rename `pay-` to `payment-` in one file and forget the other, and the screen
// starts offering a delete button that would throw at the database, or worse
// would match a real row. So the prefixes are read back out of the source and
// checked, rather than retyped here.
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import ts from "typescript";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function load(rel) {
  const src = fs.readFileSync(path.join(ROOT, rel), "utf8");
  const js = ts.transpileModule(src, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  return import("data:text/javascript;base64," + Buffer.from(js, "utf8").toString("base64"));
}

const { isEditableEntry, placedMessage } = await load("src/lib/order-timeline.ts");

let pass = 0;
let fail = 0;
const ok = (name, cond) => {
  if (cond) { pass++; console.log("  ok   " + name); }
  else { fail++; console.log("  FAIL " + name); }
};

// A real order_events row is a uuid, and those are editable.
ok("uuid is editable", isEditableEntry("3f0b1a52-9c4e-4d1f-b2a7-6e5d4c3b2a19"));
ok("empty id is not editable", !isEditableEntry(""));

// Every id the timeline derives must be refused.
ok("placed- refused", !isEditableEntry("placed-3f0b1a52-9c4e-4d1f-b2a7-6e5d4c3b2a19"));
ok("pay- refused", !isEditableEntry("pay-3f0b1a52-9c4e-4d1f-b2a7-6e5d4c3b2a19"));
ok("ful- refused", !isEditableEntry("ful-3f0b1a52-9c4e-4d1f-b2a7-6e5d4c3b2a19"));

// A uuid that merely starts with those letters is still a row.
ok("payload-like uuid still editable", isEditableEntry("payc1a52-9c4e-4d1f-b2a7-6e5d4c3b2a19"));

// ---- the drift check -------------------------------------------------------
// Pull the literal prefixes out of getOrderTimeline: `id: \`placed-${...}\`` etc.
const actions = fs.readFileSync(path.join(ROOT, "src/app/(admin)/orders/actions.ts"), "utf8");
const timeline = actions.slice(
  actions.indexOf("export async function getOrderTimeline"),
  actions.indexOf("/** Post a staff comment onto the timeline. */"),
);
if (!timeline) throw new Error("could not find getOrderTimeline in actions.ts");

const prefixes = [...timeline.matchAll(/id: `([a-z]+)-\$\{/g)].map((m) => m[1]);
ok("found the derived id prefixes in getOrderTimeline", prefixes.length >= 3);
for (const p of new Set(prefixes)) {
  ok(`derived prefix "${p}-" is refused by isEditableEntry`, !isEditableEntry(`${p}-abc`));
}

// And the one entry built from a real row must stay editable: it is pushed
// with the row's own id, no prefix.
ok(
  "order_events rows are pushed with a bare id",
  /id: s\(e\.id\),/.test(timeline),
);

// ---- the comment lock ------------------------------------------------------
// Off until staff sign-ins exist. The action is what enforces it; the missing
// pencil is only the signpost, so both are checked.
const lib = fs.readFileSync(path.join(ROOT, "src/lib/order-timeline.ts"), "utf8");
const actionsSrc = fs.readFileSync(path.join(ROOT, "src/app/(admin)/orders/actions.ts"), "utf8");
const uiSrc = fs.readFileSync(path.join(ROOT, "src/app/(admin)/orders/order-ui.tsx"), "utf8");

ok("the switch exists and is OFF",
   /export const TIMELINE_EDITING_ENABLED = false;/.test(lib));
ok("updateOrderEvent refuses before anything else",
   /updateOrderEvent[\s\S]{0,400}if \(!TIMELINE_EDITING_ENABLED\) return/.test(actionsSrc));
ok("it refuses with its own reason, not a generic error",
   /error: "comment_locked"/.test(actionsSrc));
ok("the screen gates the pencil on the same switch",
   /{TIMELINE_EDITING_ENABLED && editable/.test(uiSrc));
ok("both sides import it from one place",
   /TIMELINE_EDITING_ENABLED } from "@\/lib\/order-timeline"/.test(actionsSrc)
   && /TIMELINE_EDITING_ENABLED } from "@\/lib\/order-timeline"/.test(uiSrc));

// ---- who brought the order into being --------------------------------------
// Order #33 was typed in by staff from a WhatsApp conversation and its first
// timeline line read "mariam placed this order". That is the line read back
// when a customer disputes an order she does not remember making, so it has to
// say staff built it, and from which draft.
const line = (o) => placedMessage(o);

ok("a web order still reads as the customer's own",
   line({ customerName: "Mariam" }) === "Mariam placed this order");
ok("an order with no name on it still reads",
   line({}) === "Customer placed this order");
ok("a blank name is not printed as a blank",
   line({ customerName: "   " }) === "Customer placed this order");

const manual = line({ customerName: "Mariam", manual: true, draftNumber: "D-3", actor: "mariam" });
ok("a manual order names the draft", manual.includes("D-3"));
ok("…and who completed it", manual.includes("mariam"));
ok("…and says staff out loud, because until 3.3 the actor is a shared login",
   manual.includes("(staff)"));
// The whole point: it must not read as the customer having ordered herself,
// even when the dashboard login happens to be her own first name.
ok("it never claims the customer placed it", !/placed this order/.test(manual));
ok("the exact line", manual === "Created from draft D-3 by mariam (staff)");

ok("an unknown actor is still staff, not the customer",
   line({ customerName: "Mariam", manual: true, draftNumber: "D-3" })
     === "Created from draft D-3 by staff");
ok("and a draft that somehow cannot be read does not undo the rest",
   line({ customerName: "Mariam", manual: true, actor: "mariam" })
     === "Created by mariam (staff)");

// ---- the action uses it, rather than writing the line itself ----------------
ok("getOrderTimeline builds the first line through placedMessage",
   /message: placedMessage\(\{/.test(timeline));
ok("and no longer hard-codes the customer as the one who placed it",
   !/placed this order`/.test(timeline));
ok("manual is decided by the order's draft_order_id, not by anything passed in",
   /manual: Boolean\(draftId\)/.test(timeline));
ok("the draft's number is read through the foreign key",
   /draft_order_id, draft_orders\(draft_number\)/.test(timeline));
ok("the actor is read from the audit row the database wrote in the transaction",
   /\.eq\("action", "draft\.complete"\)/.test(timeline));
ok("a manual order's entry is attributed to staff",
   /actor: draftId \? "staff" : "system"/.test(timeline));
// That lookup must not be able to break an ordinary order's timeline on an
// install where 0076 has not been applied yet.
ok("the draft lookup is its own query, so a missing column cannot fail the page",
   /\.from\("store_orders"\)\s*\n\s*\.select\("draft_order_id/.test(timeline));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
