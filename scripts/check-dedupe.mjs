// 0072 deletes product rows, so what it refuses to do matters more than
// what it does.
//
// It is also the first migration that destroys anything. The protections —
// no deletion of a row with an order or a return behind it, stock announced
// before it goes, the keeper chosen by a rule rather than a list of ids —
// are each one line, and each looks removable to someone tidying up.
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const raw = fs.readFileSync(path.join(ROOT, "supabase/migrations/0072_merge_colliding_product_names.sql"), "utf8");
const sql = raw.replace(/^\s*--.*$/gm, "");

let pass = 0, fail = 0;
const ok = (name, cond, extra = "") => {
  if (cond) { pass++; console.log("  ok   " + name); }
  else { fail++; console.log("  FAIL " + name + (extra ? "  -> " + extra : "")); }
};

// ---- nothing referenced is destroyed ---------------------------------------
// Four of the five tables pointing at inventory_items are ON DELETE SET
// NULL, so the database would blank the link rather than complain — a
// collection left holding a line that points at nothing. Each is checked by
// name, because "the code matches its own header comment" is exactly what
// went wrong here the first time.
for (const [table, what] of [
  ["store_order_items", "an order"],
  ["return_request_items", "a return"],
  ["live_stream_products", "a live"],
]) {
  ok(`it refuses when ${what} points at a row it would delete`,
     new RegExp(`exists \\(select 1 from ${table}\\s+where item_id = r\\.id\\)`).test(sql),
     `no check for ${table}`);
}
// Each refusal named individually rather than counted: a count has to be
// edited every time a case is added, and the edit is the moment someone
// changes the number instead of reading why it moved.
for (const msg of [
  `"%" is on an order`,
  `"%" is on a return`,
  `"%" is in a live`,
  `"%" is the only copy of this product in collection`,
]) {
  ok(`it raises for: ${msg}`, sql.includes(`raise exception '0072: ${msg}`));
}

// ---- collections are the exception, and conditionally -----------------------
// collection_products is unique on (collection_id, product_name), so the two
// spellings are two rows and the collection lists the product twice today.
// Removing the losing entry is the point. Removing the ONLY entry would take
// the product out of the collection, so that still refuses.
ok("a duplicate collection link is deleted, not refused",
   /delete from collection_products where id = r\.link_id/.test(sql));
ok("it only deletes where the keeper is in that same collection",
   /where x\.collection_id = r\.collection_id[\s\S]{0,200}btrim\(x\.product_name\) = r\.keeper_name/.test(sql));
ok("it ignores the link it is about to remove when looking",
   /x\.id <> r\.link_id/.test(sql));
ok("it also matches the keeper through item_id, not only the stored name",
   /btrim\(xi\.product_name\) = r\.keeper_name/.test(sql));
ok("it refuses when the doomed row is the only copy in that collection",
   /is the only copy of this product in collection/.test(sql));
ok("every removed link is announced", /listed this product twice/.test(sql));
ok("the summary counts the links as well as the rows",
   /duplicate collection link\(s\) and % duplicate variant row\(s\)/.test(sql));

// inventory_levels is the deliberate exception: ON DELETE CASCADE, so the
// stock rows go with the variant. That is why the stock is announced.
ok("inventory_levels is not checked, because stock goes with the row",
   !/exists \(select 1 from inventory_levels\s+where item_id = r\.id\)/.test(sql));
ok("the file says why inventory_levels is different",
   /inventory_levels       ON DELETE CASCADE/.test(raw));

// ---- the stock is announced before it goes ---------------------------------
ok("every deleted row's stock is printed", /% on hand/.test(sql));
ok("non-zero stock is called out separately", /unit\(s\) of stock are being deleted/.test(sql));

// ---- the keeper is computed, not listed ------------------------------------
ok("ranked by variants, then stock, then images, then byte order",
   /order by p\.variants desc, p\.stock desc, p\.images desc, p\.name collate "C" asc/.test(sql));
ok("only ranks below the first are deleted", /where c\.rank > 1/.test(sql));
ok("a group decided on name order alone is announced",
   /decided on name order alone/.test(sql));

// No uuid may appear anywhere: ids differ between the server and any copy of
// it, so a hard-coded one is both wrong and silently wrong.
const uuids = raw.match(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi) || [];
ok("no row id is hard-coded", uuids.length === 0, uuids.slice(0, 3).join(", "));
// Nor may a product name be, which would be the same mistake in prose.
ok("no product name is hard-coded",
   !/product_name\s*=\s*'/.test(sql) && !/name\s+in\s*\(\s*'/.test(sql));

// ---- it proves the thing the next migration needs --------------------------
ok("the self-test re-runs the collision query", /having count\(distinct name\) > 1/.test(sql));
ok("it fails loudly if any handle is still shared",
   /0072 self-test FAILED: % handle\(s\) are still claimed/.test(sql));
ok("it says so when there is nothing to do", /no colliding product names/.test(sql));

// ---- the transaction -------------------------------------------------------
ok("it is one transaction", /^\s*begin;\s*$/m.test(sql) && /^\s*commit;\s*$/m.test(sql));
ok("the working table disappears with it", /on commit drop/.test(sql));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
