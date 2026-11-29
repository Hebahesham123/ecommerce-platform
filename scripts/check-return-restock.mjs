// Completing a return: whether the goods go back on the shelf.
//
// Two things here are easy to get wrong in a way nothing would notice:
// treating the choice as covering the replacements as well (which would
// oversell them), and losing the audit row's place inside the transaction
// that moves the stock.
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");
const sql = read("supabase/migrations/0069_return_restock_choice.sql").replace(/^\s*--.*$/gm, "");
const retActions = read("src/app/(admin)/returns/actions.ts");
const ordActions = read("src/app/(admin)/orders/actions.ts");
const list = read("src/app/(admin)/returns/returns-list.tsx");

let pass = 0, fail = 0;
const ok = (name, cond, extra = "") => {
  if (cond) { pass++; console.log("  ok   " + name); }
  else { fail++; console.log("  FAIL " + name + (extra ? "  -> " + extra : "")); }
};

// ---- the choice covers returns only ----------------------------------------
// Ends at the `if` that guards the restock, not at the return loop — the
// guard itself sits between the two and mentions p_restock, which made the
// first version of this check fail on correct code.
const replacementBlock = sql.slice(
  sql.indexOf("direction = 'replacement'"),
  sql.indexOf("if coalesce(p_restock, true) then"),
);
ok("replacements are deducted regardless of the choice", !replacementBlock.includes("p_restock"));
ok("the returned goods are behind the choice", /if coalesce\(p_restock, true\) then[\s\S]{0,200}direction = 'return'/.test(sql));
ok("replacements are still checked for stock first", /insufficient_stock/.test(sql));

// ---- defaults --------------------------------------------------------------
// An unchanged caller must behave exactly as before this migration.
ok("the parameter defaults to true", /p_restock boolean default true/.test(sql));
ok("a null is treated as true", (sql.match(/coalesce\(p_restock, true\)/g) || []).length >= 3);
ok("the screens default to restocking", /useState\(true\)/.test(read("src/app/(admin)/orders/order-detail-page.tsx")));

// ---- the audit, inside the transaction -------------------------------------
ok("the audit row is written in the function", /insert into admin_audit/.test(sql));
ok("it is written after the stock has moved, before returning",
   sql.indexOf("insert into admin_audit") > sql.indexOf("direction = 'return'")
   && sql.indexOf("insert into admin_audit") < sql.lastIndexOf("return v_req.id"));
ok("it records which way the choice went", /'restocked', coalesce\(p_restock, true\)/.test(sql));
ok("the summary says plainly when nothing was restocked", /NOT restocked/.test(sql));
ok("the actor is a parameter, not read from the row", /p_actor   text default null/.test(sql));

// ---- the function itself ---------------------------------------------------
ok("the old one-argument version is dropped",
   /drop function if exists public\.complete_return_request\(uuid\)/.test(sql));
ok("exactly one version is asserted", /expected exactly one complete_return_request/.test(sql));
ok("it is re-locked after being recreated",
   /revoke all on function public\.complete_return_request\(uuid, boolean, text\) from public, anon, authenticated/.test(sql)
   && /grant execute on function public\.complete_return_request\(uuid, boolean, text\) to service_role/.test(sql));
ok("completing twice still does nothing the second time", /inventory_applied_at is not null/.test(sql));
ok("the choice is recorded on the request", /restocked           = coalesce\(p_restock, true\)/.test(sql));

// ---- both call sites pass it -----------------------------------------------
ok("the Returns screen passes the choice and the actor",
   /p_restock: opts\?\.restock !== false/.test(retActions) && /p_actor: await currentActor\(\)/.test(retActions));
ok("the order page passes the choice and the actor",
   /p_restock: payload\.restock !== false/.test(ordActions) && /p_actor: await currentActor\(\)/.test(ordActions));
ok("the Returns screen asks which, not just whether", /Cancel = complete WITHOUT restocking/.test(list));
ok("backing out entirely is still possible", /they meant to back out entirely/.test(list));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
