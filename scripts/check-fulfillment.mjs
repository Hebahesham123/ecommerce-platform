// Fulfillments as cards: numbered once, never fulfilled twice, and honest
// about who says a box arrived.
//
// The rules worth testing here are the ones that cost money if they are
// wrong. "Fulfil 1 of 3" pressed twice used to make two shipments of one —
// each legitimate as far as the clamp could see — so the token is checked in
// the migration, in the action that sends it and in the modal that makes it.
// And because the courier system tracks ONE shipment per ORDER
// (courier_shipments.order_id is unique), the second half of this file is
// about the screen never claiming the courier said something about a box it
// cannot know about.
import fs from "fs";
import path from "path";
import { fileURLToPath, pathToFileURL } from "url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
// Normalised on the way in: git checks these files out with CRLF on Windows,
// and an assertion matching across a line break must not depend on that.
const read = (p) =>
  fs.readFileSync(path.join(ROOT, p), "utf8").split("\r\n").join("\n");

// fulfillment.ts imports nothing, so node runs the real module.
const { remainingOf, remainingTotal, fulfillmentState, fulfillmentName, courierSpeaksFor, canMarkDelivered } =
  await import(pathToFileURL(path.join(ROOT, "src/lib/fulfillment.ts")).href);

let pass = 0, fail = 0;
const is = (name, got, want) => {
  if (JSON.stringify(got) === JSON.stringify(want)) { pass++; console.log("  ok   " + name); }
  else { fail++; console.log(`  FAIL ${name}\n         got  ${JSON.stringify(got)}\n         want ${JSON.stringify(want)}`); }
};
const ok = (name, cond, extra = "") => {
  if (cond) { pass++; console.log("  ok   " + name); }
  else { fail++; console.log("  FAIL " + name + (extra ? "  -> " + extra : "")); }
};

console.log("\nwhat is left to send\n");

is("a line part-sent has the rest left", remainingOf({ quantity: 3, fulfilledQuantity: 1 }), 2);
is("a line fully sent has nothing left", remainingOf({ quantity: 3, fulfilledQuantity: 3 }), 0);
// Belt and braces: the column is clamped in SQL, but a stale page should not
// render a negative quantity into the fulfil modal's number box.
is("more sent than ordered is not negative", remainingOf({ quantity: 3, fulfilledQuantity: 5 }), 0);
is("the order's remainder is the sum",
   remainingTotal([{ quantity: 3, fulfilledQuantity: 1 }, { quantity: 2, fulfilledQuantity: 0 }]), 4);
is("an empty order has nothing left", remainingTotal([]), 0);

console.log("\nthe badge, by the same arithmetic as the database\n");

is("nothing sent", fulfillmentState([{ quantity: 2, fulfilledQuantity: 0 }]), "unfulfilled");
is("some sent", fulfillmentState([{ quantity: 3, fulfilledQuantity: 1 }]), "partial");
is("all sent", fulfillmentState([{ quantity: 3, fulfilledQuantity: 3 }]), "fulfilled");
is("one line done, one not, is partial",
   fulfillmentState([{ quantity: 1, fulfilledQuantity: 1 }, { quantity: 1, fulfilledQuantity: 0 }]), "partial");
is("no lines at all", fulfillmentState([]), "unfulfilled");

console.log("\nthe name on the card\n");

is("the first is F1", fulfillmentName("33", 1), "#33-F1");
is("the third is F3", fulfillmentName("33", 3), "#33-F3");
// The order number is shown as #33 on the page, so a stored "#33" must not
// come out as "##33-F1".
is("an order number that already has a hash keeps one", fulfillmentName("#33", 2), "#33-F2");
is("a legacy row with no number is just the order", fulfillmentName("33", 0), "#33");
is("…and so is one with no number at all", fulfillmentName("33", null), "#33");

console.log("\nwho is allowed to say a box arrived\n");

// One fulfillment and one shipment: the shipment is unambiguously this box.
is("one fulfillment, one shipment — the courier speaks",
   courierSpeaksFor({ hasShipment: true, liveFulfillments: 1 }), true);
// Two fulfilments and one shipment: nothing in the data says which box it
// was. This is the case the feature could have faked and does not.
is("two fulfilments, one shipment — nobody claims it",
   courierSpeaksFor({ hasShipment: true, liveFulfillments: 2 }), false);
is("no shipment — the courier cannot speak",
   courierSpeaksFor({ hasShipment: false, liveFulfillments: 1 }), false);

is("collected from the shop: the manual button is the only way",
   canMarkDelivered({ deliveredAt: null }, { hasShipment: false, liveFulfillments: 1 }), true);
is("a courier is reporting on it: no manual button",
   canMarkDelivered({ deliveredAt: null }, { hasShipment: true, liveFulfillments: 1 }), false);
is("one of two boxes on one shipment: manual, because the courier cannot say",
   canMarkDelivered({ deliveredAt: null }, { hasShipment: true, liveFulfillments: 2 }), true);
is("already delivered: not offered twice",
   canMarkDelivered({ deliveredAt: "2026-12-03T10:00:00Z" }, { hasShipment: false, liveFulfillments: 1 }), false);

console.log("\nthe migration\n");

const mig = read("supabase/migrations/0078_fulfillment_cards.sql");

ok("it runs as one transaction", /^begin;$/m.test(mig) && /^commit;$/m.test(mig));
ok("the order row is locked before anything is counted",
   /where order_number = p_order_number for update/.test(mig));
ok("each line is locked too, so two fulfilments cannot read the same remainder",
   /where id = nullif\(v_item->>'order_item_id',''\)::uuid and order_id = v_order\.id\n\s*for update;/.test(mig));
ok("a quantity above what is left is cut down to what is left",
   /v_take := least\(coalesce\(\(v_item->>'quantity'\)::int, 0\), v_row\.quantity - v_row\.fulfilled_quantity\);/.test(mig));
ok("fulfilling nothing is refused, and leaves no empty fulfillment",
   /delete from public\.order_fulfillments where id = v_fid;\n\s*raise exception 'nothing_to_fulfill';/.test(mig));

// THE DOUBLE CLICK. Three things have to be true together: the column, the
// index that makes it a rule, and the early return that uses it.
ok("a fulfillment remembers the request that made it", /add column if not exists request_token text/.test(mig));
ok("…one request can only make one fulfillment",
   /create unique index if not exists order_fulfillments_token_idx[\s\S]{0,160}where request_token is not null/.test(mig));
// As the branch that actually runs, not as a lookup sitting in the file:
// disabling the `if` above it left the SELECT and the early return exactly
// where they were, and a looser pattern passed that mutation.
ok("…and a repeat returns the first instead of making a second",
   /if v_token is not null then\n\s*select \* into v_existing from public\.order_fulfillments\n\s*where order_id = v_order\.id and request_token = v_token;\n\s*if found then[\s\S]{0,400}'repeated', true/.test(mig));

ok("the number is stored on the row, not counted from the list",
   /add column if not exists sequence\s+integer/.test(mig)
   && /select coalesce\(max\(sequence\), 0\) \+ 1 into v_seq/.test(mig));
ok("…and no two cards on an order can share one",
   /create unique index if not exists order_fulfillments_seq_idx[\s\S]{0,160}where sequence is not null/.test(mig));
ok("existing fulfilments are numbered by the order they happened",
   /row_number\(\) over \(partition by order_id order by created_at, id\)/.test(mig));

// Her rule: audited in the same transaction, which for a definer function
// means inside the function body.
for (const [fn, action] of [
  ["order_fulfill", "order.fulfill"],
  ["order_unfulfill", "order.unfulfill"],
  ["order_fulfillment_mark_delivered", "order.fulfillment_delivered"],
]) {
  const body = mig.slice(mig.indexOf(`function public.${fn}(`));
  const end = body.indexOf("end $$;");
  ok(`${fn} writes its own audit row`,
     end > 0 && /insert into admin_audit \(actor, action, subject, summary, before_data, after_data, meta\)/.test(body.slice(0, end))
     && body.slice(0, end).includes(`'${action}'`));
  ok(`${fn} takes the actor from the caller`,
     new RegExp(`function public\\.${fn}\\(`).test(mig) && /p_actor\s+text default null/.test(mig));
}
ok("fulfilling records what the order was before and what it became",
   /jsonb_build_object\('fulfillment_status', v_was\),\n\s*jsonb_build_object\('fulfillment_status', v_order\.fulfillment_status\)/.test(mig));

ok("delivered is a time, not another status value",
   /add column if not exists delivered_at\s+timestamptz/.test(mig)
   && !/check \(status in \('fulfilled','cancelled','delivered'\)\)/.test(mig));
ok("the courier owns delivery where the shipment is about one box",
   /if v_ship and v_live = 1 then\n\s*raise exception 'courier_reports_delivery';/.test(mig));
ok("a delivered fulfillment cannot be undone",
   /if v_f\.delivered_at is not null then\n\s*raise exception 'fulfillment_delivered';/.test(mig));
ok("pressing delivered twice is not an error",
   /return jsonb_build_object\('ok', true, 'delivered_at', v_f\.delivered_at, 'repeated', true\);/.test(mig));

// The older signatures go, rather than staying reachable. This is the lesson
// 0070 wrote down: an overload with no token and no audit is the one failure
// the migration exists to remove.
ok("the version with no token and no audit is dropped",
   /drop function if exists public\.order_fulfill\(text, jsonb, text, text, text\);/.test(mig)
   && /drop function if exists public\.order_unfulfill\(uuid\);/.test(mig));
ok("…and exactly one of each is left",
   /expected exactly one %, found %/.test(mig));

console.log("\nthe removed lines, and what records them\n");

ok("there is a table for what left the order",
   /create table if not exists public\.store_order_removed_items/.test(mig));
ok("it keeps how much of the line had already gone out",
   /fulfilled_quantity integer not null default 0/.test(mig));
ok("a removal is recorded as the line is deleted, in the same transaction",
   /before delete on public\.store_order_items\n\s*for each row execute function public\.store_order_item_removed\(\);/.test(mig));
// The one that would have poisoned the table: deleting an order cascades to
// its lines, and that is not a line being removed from an order.
ok("deleting a whole order is told apart from removing a line from one",
   /if not exists \(select 1 from public\.store_orders where id = old\.order_id\) then\n\s*return old;/.test(mig));
ok("the history cannot be edited or deleted",
   /before update or delete on public\.store_order_removed_items/.test(mig)
   && /before truncate on public\.store_order_removed_items/.test(mig));
ok("…and anon and authenticated have no way to it at all",
   /revoke all on table public\.store_order_removed_items from public, anon, authenticated;/.test(mig));
ok("the sequence is granted too, or inserting would fail on a restore",
   /grant usage, select on sequence public\.store_order_removed_items_id_seq to service_role;/.test(mig));

console.log("\nthe new functions are not a public API\n");

for (const sig of [
  "public.order_fulfill(text, jsonb, text, text, text, text)",
  "public.order_unfulfill(uuid, text)",
  "public.order_fulfillment_mark_delivered(uuid, text)",
]) {
  const esc = sig.replace(/[.()]/g, (c) => "\\" + c);
  ok(`${sig.replace("public.", "")} is revoked from public, anon and authenticated`,
     new RegExp(`revoke all on function ${esc}\\s*\\n?\\s*from public, anon, authenticated`).test(mig));
  ok(`…and granted to service_role`,
     new RegExp(`grant execute on function ${esc}\\s*\\n?\\s*to service_role`).test(mig));
}

ok("the migration tests itself", /self-test FAILED/.test(mig));
ok("…including the double click", /the same token fulfilled twice/.test(mig));
ok("…and the over-fulfil refusal", /a quantity above what was left was accepted/.test(mig));
ok("…and that deleting an order does not fake removals",
   /deleting an order recorded its lines as removed/.test(mig));

console.log("\nthe actions, behind the guard\n");

const actions = read("src/app/(admin)/orders/actions.ts");

for (const fn of ["fulfillOrder", "undoFulfillment", "markFulfillmentDelivered"]) {
  ok(`${fn} is behind requireAdmin`,
     new RegExp(`export async function ${fn}\\([\\s\\S]{0,400}?await require(?:Admin|Write|AnySection)\\(`).test(actions));
  ok(`${fn} names the actor for the audit`,
     new RegExp(`export async function ${fn}\\([\\s\\S]{0,1600}?p_actor: await currentActor\\(\\)`).test(actions));
}
ok("the token the caller made is what reaches the database",
   /p_token: input\?\.token \|\| null,/.test(actions));
ok("there is no carrier to send any more",
   !/p_carrier/.test(actions));
ok("the refusals have words of their own",
   /"fulfillment_delivered", "courier_reports_delivery",/.test(actions));
ok("the page is given the F-number and the delivery",
   /sequence: n\(f\.sequence\),/.test(actions)
   && /deliveredAt: sn\(f\.delivered_at\),/.test(actions));
ok("the cards are listed in their numbered order",
   /\}\)\)\.sort\(\(a, b\) => a\.sequence - b\.sequence\),/.test(actions));
ok("what was removed is read for the greyed-out card",
   /from\("store_order_removed_items"\)/.test(actions));

console.log("\nthe screen\n");

const ui = read("src/app/(admin)/orders/order-detail-page.tsx");

ok("there is a card per fulfillment, not one history list",
   /<FulfillmentCard\b/.test(ui) && !/Fulfillment history/.test(ui));
ok("the unfulfilled card offers only what is left",
   /quantity=\{remainingOf\(li\)\}/.test(ui));
ok("the card is named with the shared rule, not a local count",
   /\{fulfillmentName\(orderNumber, f\.sequence\)\}/.test(ui));
ok("the removed lines are drawn, struck through",
   /d\.removedItems\.map/.test(ui) && /struck/.test(ui));
ok("the manual delivered button is asked for, not assumed",
   /const offerManual = !cancelled && canMarkDelivered\(f, \{ hasShipment, liveFulfillments \}\);/.test(ui));
ok("…and the courier's status is only shown where it is about this box",
   /\{speaks && shipment \? \(/.test(ui));
// The bug this would reintroduce: undo can now be refused, and the old code
// flashed success either way.
ok("a refused undo says so instead of claiming success",
   /const res = await undoFulfillment\(id\);\n\s*if \(!res\.ok\) \{/.test(ui));
ok("a refused delivered does too",
   /const res = await markFulfillmentDelivered\(id\);\n\s*if \(!res\.ok\) \{/.test(ui));

const modal = read("src/app/(admin)/orders/order-ui.tsx");
ok("the fulfil modal makes one token per opening",
   /const token = useRef\(/.test(modal) && /\{ items: chosen, tracking, token \}/.test(modal));
ok("…and asks for no carrier",
   !/setCarrier/.test(modal));

const list = read("src/app/(admin)/orders/orders-list.tsx");
ok("the bulk button is one press, however many orders",
   /const press = /.test(list) && /token: `\$\{press\}:\$\{id\}`/.test(list));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
