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

const {
  courierReportMessage,
  isEditableEntry,
  isEditableType,
  placedMessage,
  returnMessage,
  tagsMessage,
} = await load("src/lib/order-timeline.ts");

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
// Written to survive the import being wrapped over several lines, which is
// what happened when isEditableType joined it: the claim is that both sides
// take it from the one module, not that they say so on one line.
const importsSwitch = (src) =>
  /import \{[^}]*\bTIMELINE_EDITING_ENABLED\b[^}]*\}\s*from "@\/lib\/order-timeline"/s.test(src);
ok("both sides import it from one place",
   importsSwitch(actionsSrc) && importsSwitch(uiSrc));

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

// ---- a machine-written line is not someone's wording to correct -------------
// Since 0080 the fulfilled line is a row of its own, so the id test that used
// to be the whole answer now says "editable" about the database's own account
// of what happened. Type is the second half of the question.
ok("a comment is its author's to fix", isEditableType("comment"));
for (const t of ["placed", "fulfilled", "unfulfilled", "delivered", "payment",
                 "refund", "return", "exchanged", "tags", "note_edited",
                 "cancelled", "archived", "restocked", "invoice_sent"]) {
  ok(`a ${t} line is not editable`, !isEditableType(t));
}
ok("no type at all is not editable", !isEditableType(undefined));
ok("an empty type is not editable", !isEditableType(""));
// A real row AND a hand-written line: both halves, or no pencil.
ok("a fulfilled row is a row but still not editable",
   isEditableEntry("3f0b1a52-9c4e-4d1f-b2a7-6e5d4c3b2a19") && !isEditableType("fulfilled"));

// ---- the lines the actions write -------------------------------------------
ok("a tag change names both sides",
   tagsMessage(["gift", "fragile"], ["gift"]) === "Tags: gift, fragile → gift");
ok("the first tag on an order reads from none",
   tagsMessage([], ["gift"]) === "Tags: none → gift");
ok("…and clearing them reads to none",
   tagsMessage(["gift"], []) === "Tags: gift → none");

ok("a return names its reference and what came back",
   returnMessage({ reference: "R-1", items: 2 }) === "Return R-1 · 2 items sent back");
ok("one item is one item",
   returnMessage({ reference: "R-1", items: 1 }) === "Return R-1 · 1 item sent back");
ok("money going back is on the line",
   returnMessage({ reference: "R-1", items: 1, refunded: 250 })
     === "Return R-1 · 1 item sent back · 250 refunded");
ok("a refund of nothing is not mentioned",
   !returnMessage({ reference: "R-1", items: 1, refunded: 0 }).includes("refunded"));
ok("stock deliberately not put back is worth saying",
   returnMessage({ reference: "R-1", items: 1, restocked: false }).includes("not restocked"));
ok("restocking is the normal case and goes unsaid",
   !returnMessage({ reference: "R-1", items: 1, restocked: true }).includes("restocked"));

// ---- THE BUG: the line used to be the fulfillment --------------------------
// "I make fulfilled, a comment appears; when I delete the fulfilled, the
// comment is deleted." It was derived from order_fulfillments, so undoing the
// fulfillment removed the only trace of it. These are the two halves of the
// fix: the database writes a row, and getOrderTimeline stops inventing one
// over the top of it.
const mig = fs.readFileSync(path.join(ROOT, "supabase/migrations/0080_order_timeline_events.sql"), "utf8");
const body = (name) => {
  const at = mig.indexOf(`create or replace function public.${name}(`);
  if (at < 0) throw new Error(`0080 does not define ${name}`);
  // Each function ends at its dollar-quote delimiter. Built rather than
  // typed: a single-dollar typo here slices to the end of the file instead,
  // and every assertion below then reads the whole migration and passes.
  const end = mig.indexOf("end " + "$".repeat(2) + ";", at);
  if (end < 0) throw new Error(`cannot find the end of ${name}`);
  return mig.slice(at, end);
};

for (const fn of ["order_fulfill", "order_unfulfill", "order_fulfillment_mark_delivered"]) {
  ok(`${fn} writes its own timeline row`, /insert into order_events/.test(body(fn)));
}
ok("fulfilling names the card the screen shows (#<order>-F<n>)",
   /format\('Fulfilled #%s-F%s/.test(body("order_fulfill")));
ok("undoing is a line of its own, not a change to the first",
   /format\('Undid fulfillment #%s-F%s/.test(body("order_unfulfill")));
ok("delivered by hand says so",
   /delivered by hand/.test(body("order_fulfillment_mark_delivered")));

// The row has to hang off the ORDER. Hung off the fulfillment it would cascade
// away with it and nothing would have changed.
ok("the undo line belongs to the order, not the fulfillment it describes",
   /values \(\s*\n?\s*v_f\.order_id, 'staff', 'unfulfilled'/.test(body("order_unfulfill")));
ok("…and so does the fulfilled line",
   /values \(\s*\n?\s*v_order\.id, 'staff', 'fulfilled'/.test(body("order_fulfill")));

// Undoing must touch no timeline row at all — not delete one, not rewrite one.
ok("undoing does not delete a timeline row",
   !/delete from (public\.)?order_events/.test(body("order_unfulfill")));
ok("nothing anywhere in the tree deletes a timeline row",
   !/delete from (public\.)?order_events/.test(
     fs.readdirSync(path.join(ROOT, "supabase/migrations"))
       .map((f) => fs.readFileSync(path.join(ROOT, "supabase/migrations", f), "utf8"))
       .join("\n")
       // 0080's own self-test deliberately tries to, and requires a refusal.
       .replace(/delete from order_events where order_id = v_oid;/g, ""),
   ));

// ---- append-only, and the one layer that survives a restore ----------------
ok("the trigger refuses a delete", /before delete on public\.order_events/.test(mig));
ok("…and a truncate", /before truncate on public\.order_events/.test(mig));
ok("the message says why", /order_events is append-only/.test(mig));
// 02-after-restore.sql re-grants everything to service_role and the dump is
// restored --no-privileges, so the REVOKE is the layer that does NOT last.
// The trigger is schema, so it does. Both are written; only one is relied on.
ok("delete is not granted back to the server",
   /grant select, insert, update on table public\.order_events to service_role;/.test(mig)
   && !/grant[^;]*delete[^;]*on table public\.order_events/.test(mig));
// An order must still be deletable: the cascade fires once the parent is gone,
// which is how it is told apart from someone deleting one line.
ok("an order can still be deleted, timeline and all",
   /not exists \(select 1 from public\.store_orders where id = old\.order_id\)/.test(mig));

// ---- the history the derived line was carrying ------------------------------
ok("existing fulfillments get the row they never had",
   /insert into public\.order_events[\s\S]{0,900}from public\.order_fulfillments f/.test(mig));
ok("the backfill keeps each line at the time it happened",
   /f\.created_at\s*\nfrom public\.order_fulfillments/.test(mig));
ok("running it twice adds nothing",
   /where not exists \(\s*\n\s*select 1 from public\.order_events e/.test(mig));

// ---- and the self-test asks the question the bug was ------------------------
ok("the self-test undoes a fulfillment and requires the line to survive",
   /ok_survives/.test(mig)
   && /undoing a fulfillment still erases the record that it happened/.test(mig));
ok("…and requires the undo to leave a line of its own", /ok_undo_line/.test(mig));
ok("…and that a timeline entry cannot be deleted", /ok_no_delete/.test(mig));
ok("…and that deleting an order still works", /ok_cascade/.test(mig));

// ---- the screen stops inventing a line over the row ------------------------
ok("the derived fulfilled line is skipped once a row exists",
   /if \(recorded\.has\(s\(f\.id\)\)\) continue;/.test(timeline));
ok("…and `recorded` is read from the fulfilled rows' own meta",
   /s\(e\.type\) === "fulfilled"/.test(timeline)
   && /fulfillment_id/.test(timeline));
// It must stay, though: on an install without 0080 there are fulfillments and
// no rows, and the order's history is not where you learn that.
ok("the derived line is still there for an install without 0080",
   /id: `ful-\$\{s\(f\.id\)\}`/.test(timeline));

// ---- the actions that used to leave no trace -------------------------------
ok("a tag change is recorded", /type: "tags"/.test(actionsSrc) && /tagsMessage\(before, clean\)/.test(actionsSrc));
ok("…and only when something actually moved", /if \(!same\)/.test(actionsSrc));
ok("…with the old set read before the write", /loadOrder\(supabase, orderNumber, "id,tags"\)/.test(actionsSrc));
ok("a return is recorded", /type: "return"/.test(actionsSrc) && /returnMessage\(\{/.test(actionsSrc));
ok("…but not an exchange, which writes its own inside 0071's transaction",
   /if \(created\.data\.kind !== "exchange"\) \{/.test(actionsSrc));

// ---- and the edit gate reads both halves -----------------------------------
ok("updateOrderEvent refuses a machine-written line",
   /if \(!isEditableType\(s\(row\.type\)\)\) return \{ ok: false, error: "entry_not_editable" \};/.test(actionsSrc));
ok("…after reading the row, so the type is the row's and not the caller's",
   actionsSrc.indexOf("const row = found as Row;") < actionsSrc.indexOf("if (!isEditableType(s(row.type)))"));
ok("the screen gates the pencil on both halves",
   /isEditableEntry\(entry\.id\) && isEditableType\(entry\.type\)/.test(uiSrc));


// ---- the courier's report, on the order's own history -----------------------
// Delivery is the most consequential thing that happens to an order and the
// courier is the one who says it (0078's courier_reports_delivery guard keeps
// it that way). submitMyReport wrote it onto the shipment and into the courier
// log, and the order's timeline said nothing.
ok("a report names the courier and what they said",
   courierReportMessage({ courier: "Ahmed", status: "delivered" })
     === "Courier Ahmed reported delivered");
ok("the status reads as words, not as a column value",
   courierReportMessage({ courier: "Ahmed", status: "out_for_delivery" })
     === "Courier Ahmed reported out for delivery");
ok("money collected is on the line, with how",
   courierReportMessage({ courier: "Ahmed", status: "delivered", cash: 450, method: "cash" })
     === "Courier Ahmed reported delivered · 450 collected (cash)");
ok("collecting nothing is not mentioned",
   !courierReportMessage({ courier: "Ahmed", status: "failed", cash: 0 }).includes("collected"));
// A failed delivery's reason is the whole value of reading this back later.
ok("the courier's reason is kept on the line",
   courierReportMessage({ courier: "Ahmed", status: "failed", note: "nobody home" })
     === "Courier Ahmed reported failed · nobody home");
ok("a report with no courier name still reads",
   courierReportMessage({ status: "delivered" }) === "Courier report: delivered");
ok("a report with no status at all still reads",
   courierReportMessage({ courier: "Ahmed", status: "" }) === "Courier Ahmed reported no status");

const courierSrc = fs.readFileSync(path.join(ROOT, "src/app/courier/actions.ts"), "utf8");
ok("submitMyReport writes the line", /type: "courier_report"/.test(courierSrc));
ok("…through the one builder, not a sentence typed here",
   /message: courierReportMessage\(\{/.test(courierSrc)
   && /courierReportMessage } from "@\/lib\/order-timeline"/.test(courierSrc));
ok("…against the order the shipment belongs to",
   /\.eq\("order_number", s\(ship\.order_number\)\)/.test(courierSrc));
// The shipment keeps the report either way: a timeline hiccup must not lose a
// courier's delivery.
ok("…and cannot fail the report",
   /the timeline is a log; the report is already on the shipment/.test(courierSrc));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
