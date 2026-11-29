// Refunds: capped, recorded once, audited with the money.
//
// The SQL cannot run from here, so what is pinned is the shape of the three
// things that make a refund safe, each of which looks removable to someone
// who does not know why it is there:
//
//   the row lock  — without it two refunds read the same balance and both pass
//   the token     — without it a double click is two refunds
//   the audit's position — outside the transaction it can report failure for
//                          money that already moved, which invites the retry
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");
const sql = read("supabase/migrations/0070_refund_idempotent_audited.sql").replace(/^\s*--.*$/gm, "");
const actions = read("src/app/(admin)/orders/actions.ts");
const ui = read("src/app/(admin)/orders/order-ui.tsx");

let pass = 0, fail = 0;
const ok = (name, cond, extra = "") => {
  if (cond) { pass++; console.log("  ok   " + name); }
  else { fail++; console.log("  FAIL " + name + (extra ? "  -> " + extra : "")); }
};

// ---- the lock --------------------------------------------------------------
ok("the order row is locked before anything is read",
   /select \* into v_order from public\.store_orders where order_number = p_order_number for update/.test(sql));
ok("the balance is read after the lock, not before",
   sql.indexOf("for update") < sql.indexOf("coalesce(sum(amount) filter (where kind='payment')"));

// ---- the cap ---------------------------------------------------------------
ok("a refund larger than what was collected is refused", /refund_exceeds_paid/.test(sql));
ok("the cap counts earlier refunds too",
   /filter \(where kind='payment'\),0\) - coalesce\(sum\(amount\) filter \(where kind='refund'\),0\)/.test(sql));
ok("zero and negative are refused", /p_amount <= 0 then raise exception 'invalid_amount'/.test(sql));

// ---- the token -------------------------------------------------------------
ok("a repeat with the same token returns instead of inserting",
   /where order_id = v_order\.id and idempotency_key = btrim\(p_token\)[\s\S]{0,400}'repeated', true/.test(sql));
ok("the database also refuses a duplicate outright",
   /create unique index if not exists order_payments_idem_idx[\s\S]{0,200}where idempotency_key is not null/.test(sql));
ok("the index is partial, so old rows do not clash", /where idempotency_key is not null/.test(sql));
ok("the token is checked before the amount is validated",
   sql.indexOf("idempotency_key = btrim(p_token)") < sql.indexOf("invalid_amount"));

// ---- the audit -------------------------------------------------------------
ok("the audit row is written inside the function", /insert into admin_audit/.test(sql));
ok("it is written after the money, before returning",
   sql.indexOf("insert into admin_audit") > sql.indexOf("order_recompute_payment")
   && sql.indexOf("insert into admin_audit") < sql.lastIndexOf("return jsonb_build_object"));
ok("refunds and payments are told apart in the log",
   /then 'order\.refund' else 'order\.payment'/.test(sql));
ok("the reason is kept", /'reason', nullif\(btrim\(coalesce\(p_note, ''\)\), ''\)/.test(sql));

// ---- the function ----------------------------------------------------------
ok("the six-argument version is dropped",
   /drop function if exists public\.order_record_payment\(text, text, numeric, text, text, text\)/.test(sql));
ok("exactly one version is asserted", /expected exactly one order_record_payment/.test(sql));
ok("it is re-locked after being recreated",
   /revoke all on function public\.order_record_payment\(text, text, numeric, text, text, text, text, text\)\s*\n?\s*from public, anon, authenticated/.test(sql));

// ---- the self-test covers all four cases -----------------------------------
for (const [label, needle] of [
  ["a refund within the collected amount", "a refund within the collected amount did not record"],
  ["exactly one audit row per refund", "wrote no audit row (or more than one)"],
  ["a refund over the balance", "larger than the balance was allowed"],
  ["two refunds exceeding the collected amount", "two refunds were allowed to exceed"],
  ["the same refund twice", "the same refund was recorded twice"],
]) {
  ok(`the migration tests ${label}`, sql.includes(needle));
}
ok("the self-test rolls back", /__selftest_rollback__/.test(sql));

// ---- the app ---------------------------------------------------------------
ok("the refund action passes a token and an actor",
   /p_token: input\.token \|\| null/.test(actions) && /p_actor: await currentActor\(\)/.test(actions));
ok("recording a payment does too", /p_kind: "payment"[\s\S]{0,300}p_token: input\.token \|\| null/.test(actions));
ok("mark-as-paid sends a stable token", /token: `markpaid:/.test(actions));
ok("the form makes one token per opening, lazily",
   /const \[token\] = useState\(\(\) =>/.test(ui));
ok("both buttons send it", /note, token \}\)/.test(ui));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
