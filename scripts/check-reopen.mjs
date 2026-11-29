// Reopening an archived order when the customer gets in touch.
//
// The part that needs pinning is the verification. store_requests.order_number
// is free text on a form open to the whole internet, so matching on it alone
// would let a typo reopen a stranger's order and let anyone reopen every
// order in the shop. The phone check is the only thing preventing that, and
// it is one line somebody could reasonably think was redundant.
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const sql = fs
  .readFileSync(path.join(ROOT, "supabase/migrations/0068_reopen_on_customer_request.sql"), "utf8")
  .replace(/^\s*--.*$/gm, "");

let pass = 0, fail = 0;
const ok = (name, cond, extra = "") => {
  if (cond) { pass++; console.log("  ok   " + name); }
  else { fail++; console.log("  FAIL " + name + (extra ? "  -> " + extra : "")); }
};

// ---- the verification ------------------------------------------------------
ok("a support request matches on the order number AND the phone",
   /where order_number = btrim\(new\.order_number\)\s*\n\s*and phone_tail\(phone\) = v_tail/.test(sql));
ok("a request with no usable phone does nothing",
   /if v_tail is null then\s*\n\s*return new;/.test(sql));
ok("a request with no order number does nothing",
   /if coalesce\(btrim\(new\.order_number\), ''\) = '' then\s*\n\s*return new;/.test(sql));
ok("the signed-in phone is preferred over the typed one",
   /coalesce\(phone_tail\(new\.session_phone\), phone_tail\(new\.phone\)\)/.test(sql));

// ---- the phone comparison --------------------------------------------------
ok("phones are compared on digits only", /regexp_replace\(coalesce\(p_phone, ''\), '\\D', '', 'g'\)/.test(sql));
ok("too few digits is null, not a loose match", /< p_len then null/.test(sql));
ok("it compares the tail, where the country code is not", /right\(regexp_replace/.test(sql));

// ---- returns need no verification ------------------------------------------
ok("a return request reopens by order_id", /perform order_reopen\(new\.order_id/.test(sql));

// ---- it must never break the customer's submission -------------------------
ok("reopening cannot fail the request that triggered it",
   /\nexception when others then\s*\n\s*null;\s*\nend \$\$;/.test(sql));
ok("the timeline note cannot fail it either",
   /insert into order_events[\s\S]{0,200}exception when others then\s*\n\s*null;/.test(sql));
ok("both triggers fire after the row is in", (sql.match(/after insert on public\./g) || []).length === 2);

// ---- only an archived order is touched -------------------------------------
ok("an order that is not archived is left alone", /and archived_at is not null/.test(sql));

// ---- new functions are not left on the public API --------------------------
for (const fn of ["phone_tail", "order_reopen"]) {
  ok(`${fn} is revoked from anon`,
     new RegExp(`revoke all on function public\\.${fn}\\([^)]*\\) from public, anon, authenticated`).test(sql));
}
ok("neither new function is SECURITY DEFINER", !/security definer/.test(sql));

// ---- the self-test covers the three cases ----------------------------------
ok("it tests the customer reopening their own order",
   /FAILED: a request from the customer did not reopen/.test(sql));
ok("it tests that a WRONG phone does not reopen", /FAILED: a request with the WRONG phone reopened/.test(sql));
ok("it tests reopening from a return", /FAILED: a return request did not reopen/.test(sql));
ok("the self-test rolls back", /__selftest_rollback__/.test(sql));

// ---- the self-test must not fail the migration ----------------------------
// Its inserts run for real before the rollback, so a missing NOT NULL column
// aborts the whole migration on the server. These are the ones without a
// default on return_requests; omitting them is how this very file first
// would have failed.
const returnInsert = sql.slice(
  sql.indexOf("insert into return_requests"),
  sql.indexOf("insert into return_requests") + 400,
);
for (const col of ["order_created_at", "window_expires_at", "reference", "kind", "order_id", "order_number", "phone"]) {
  ok(`the return_requests insert supplies ${col}`, returnInsert.includes(col));
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
