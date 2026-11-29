// The auto-archive rule, read out of the migration.
//
// The SQL cannot be executed from here, and this rule is one where the wrong
// version is worse than none: "if paid and fulfilled, archive" re-buries an
// order every time a merchant unarchives it to work on it. So the shape of
// the condition is pinned here — transition, not state — along with the two
// exclusions that are easy to drop in a later edit.
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const sql = fs
  .readFileSync(path.join(ROOT, "supabase/migrations/0067_auto_archive_settled_orders.sql"), "utf8")
  .replace(/^\s*--.*$/gm, "");

let pass = 0, fail = 0;
const ok = (name, cond, extra = "") => {
  if (cond) { pass++; console.log("  ok   " + name); }
  else { fail++; console.log("  FAIL " + name + (extra ? "  -> " + extra : "")); }
};

ok("it fires before the row is written", /before update on public\.store_orders/.test(sql));
ok("it is per row", /for each row execute function public\.order_auto_archive/.test(sql));

// The heart of it: both halves of the condition, and the transition.
ok("settled means paid AND fulfilled",
   /payment_status, ''\) = 'paid'[\s\S]{0,80}fulfillment_status, ''\) = 'fulfilled'/.test(sql));
ok("it acts on BECOMING settled, not on being settled",
   /if now_settled\s*\n\s*and not was_settled/.test(sql));
ok("it never touches an already-archived order", /and new\.archived_at is null/.test(sql));
ok("it leaves cancelled orders alone", /and new\.cancelled_at is null/.test(sql));

// A trigger that raises takes the payment with it.
ok("the timeline note cannot fail the update",
   /insert into order_events[\s\S]{0,260}exception when others then\s*\n\s*null;/.test(sql));
ok("the archive is explained on the timeline", /Archived automatically/.test(sql));

// No new attack surface for 0064 to have to close.
ok("the trigger function is not SECURITY DEFINER",
   !/function public\.order_auto_archive[\s\S]{0,200}security definer/.test(sql));

// The self-test must cover the three behaviours, and leave nothing behind.
ok("the migration tests that settling archives", /self-test FAILED: a settled order was not archived/.test(sql));
ok("the migration tests that a manual unarchive sticks",
   /self-test FAILED: a manual unarchive was undone/.test(sql));
ok("the migration tests that cancelled is skipped", /self-test FAILED: a cancelled order was archived/.test(sql));
ok("the self-test rolls back", /__selftest_rollback__/.test(sql));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
