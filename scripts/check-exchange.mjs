// An exchange rewrites the order it belongs to.
//
// The dangerous part is the money being counted twice: the order's total now
// moves with the swap, so the old automatic refund has to be gone. One
// without the other is a shop that refunds a customer and also drops what
// they owe. Both halves are pinned here.
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");
const sql = read("supabase/migrations/0071_exchange_in_place.sql").replace(/^\s*--.*$/gm, "");
const actions = read("src/app/(admin)/orders/actions.ts");

let pass = 0, fail = 0;
const ok = (name, cond, extra = "") => {
  if (cond) { pass++; console.log("  ok   " + name); }
  else { fail++; console.log("  FAIL " + name + (extra ? "  -> " + extra : "")); }
};

// ---- the money is counted once ---------------------------------------------
ok("the app no longer auto-refunds an exchange",
   /created\.data\.kind !== "exchange" && created\.data\.refundAmount > 0/.test(actions));
ok("a plain return still refunds", /refundAmount > 0/.test(actions));
ok("the order's total is recomputed from its lines",
   /select coalesce\(sum\(price \* quantity\), 0\) into v_subtotal/.test(sql));
// The new total must still carry delivery and the fees folded into the old
// one (the COD fee, tax) — recomputing from lines alone would quietly drop
// them, which is the same trap order_edit had.
ok("shipping and the carried fees survive the swap",
   /\+ coalesce\(v_order\.shipping, 0\) \+ v_extras/.test(sql));
ok("the carried fees are derived, not invented",
   /v_extras := greatest\(\s*\n\s*0,\s*\n\s*coalesce\(v_order\.total, 0\)/.test(sql));
ok("the discount can never exceed the new subtotal",
   /least\(coalesce\(v_order\.discount_amount, 0\), v_subtotal\)/.test(sql));
ok("the payment status follows the new total", /perform order_recompute_payment\(v_order\.id\)/.test(sql));

// ---- the lines -------------------------------------------------------------
ok("returned units come off their line", /set quantity = v_item\.quantity - v_take/.test(sql));
ok("a line emptied by the swap is removed", /delete from store_order_items where id = v_item\.id/.test(sql));
ok("fulfilled units come down with them",
   /fulfilled_quantity = greatest\(0, coalesce\(fulfilled_quantity, 0\) - v_take\)/.test(sql));
ok("it can never take off more than the line holds", /least\(v_line\.quantity, v_item\.quantity\)/.test(sql));
ok("replacements go on as real order lines", /insert into store_order_items/.test(sql));
ok("a replacement counts as fulfilled, since it ships with the swap",
   /v_line\.quantity,\s*\n\s*v_line\.quantity\)/.test(sql));
ok("the Default Title placeholder is not copied onto the order", /default title/.test(sql));

// ---- it only applies to exchanges ------------------------------------------
ok("only an exchange rewrites the order",
   /if v_req\.kind = 'exchange' then\s*\n\s*v_swap := exchange_apply_to_order\(p_request\)/.test(sql));
ok("the order row is locked while it is rewritten",
   /select \* into v_order from store_orders where id = v_req\.order_id for update/.test(sql));

// ---- still one transaction, still audited ----------------------------------
ok("the swap is folded into the same audit row", /'swap',       v_swap/.test(sql));
ok("the audit records the total on both sides",
   /'order_total', v_swap->'was_total'/.test(sql) && /'order_total', v_swap->'total'/.test(sql));
ok("the timeline note cannot fail the exchange",
   /insert into order_events[\s\S]{0,300}exception when others then\s*\n\s*null;/.test(sql));
ok("completing twice still does nothing the second time", /inventory_applied_at is not null/.test(sql));

// ---- the function surface --------------------------------------------------
ok("the previous complete_return_request is dropped",
   /drop function if exists public\.complete_return_request\(uuid, boolean, text\)/.test(sql));
ok("exactly one version is asserted", /expected exactly one complete_return_request/.test(sql));
for (const fn of ["exchange_apply_to_order", "complete_return_request"]) {
  ok(`${fn} is revoked from anon`,
     new RegExp(`revoke all on function public\\.${fn}\\([^)]*\\) from public, anon, authenticated`).test(sql));
}

// ---- the self-test ---------------------------------------------------------
// It builds its own products, stock, order and request, so it behaves the same
// on an empty database as on a full one — and a money migration should not
// rely on the live catalogue happening to contain the right shape.
ok("the migration tests itself", /__selftest_rollback__/.test(sql));
ok("it builds its own order rather than borrowing one",
   /insert into store_orders[\s\S]{0,400}__selftest__/.test(sql));
ok("and its own products", /insert into inventory_items[\s\S]{0,200}__selftest_old__/.test(sql));
ok("it creates its own stock for the replacement", /insert into inventory_levels/.test(sql));
for (const [label, needle] of [
  ["the order is rewritten", "the order was not rewritten"],
  ["fulfilled_quantity follows the swap", "fulfilled_quantity did not follow"],
  ["no automatic refund is recorded", "an automatic refund was recorded"],
  ["exactly one audit row", "wrote no audit row (or more than one)"],
  ["completing twice changes nothing", "completing the same exchange twice changed something"],
]) {
  ok(`the self-test checks ${label}`, sql.includes(needle));
}

// amount_paid is derived from order_payments, so a fixture that sets the
// number without the row is a fiction the exchange correctly erases.
ok("the self-test pays with a payment row, not just a number",
   sql.includes("insert into order_payments (order_id, order_number, kind, amount, method)"));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
