// Every migration from 0071 lands in one transaction.
//
// psql runs a file statement by statement, each in its own transaction. So a
// migration that creates a function, then proves itself, and whose proof
// fails, has still created the function. 0071 did exactly that on its first
// apply: both functions were created, the self-test failed, and the claim
// that it "leaves nothing behind" was simply untrue.
//
// BEGIN/COMMIT belongs in the file rather than in a remembered `psql -1`,
// because the guarantee should not depend on how it is run.
//
// 0070 and earlier predate the rule and are already applied; re-editing them
// would change files that have run on the server without changing anything
// on it. The cutoff is deliberate, not laziness.
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DIR = path.join(ROOT, "supabase/migrations");
const FROM = 71;

let pass = 0, fail = 0;
const ok = (name, cond, extra = "") => {
  if (cond) { pass++; console.log("  ok   " + name); }
  else { fail++; console.log("  FAIL " + name + (extra ? "  -> " + extra : "")); }
};

const files = fs.readdirSync(DIR).filter((f) => f.endsWith(".sql")).sort();
const recent = files.filter((f) => Number(f.slice(0, 4)) >= FROM);

ok(`there are migrations at or after ${String(FROM).padStart(4, "0")}`, recent.length > 0, files.slice(-3).join(", "));

for (const f of recent) {
  const raw = fs.readFileSync(path.join(DIR, f), "utf8");
  const code = raw.replace(/^\s*--.*$/gm, "");

  ok(`${f} opens a transaction`, /^\s*begin;\s*$/m.test(code));
  ok(`${f} commits it`, /^\s*commit;\s*$/m.test(code));
  ok(`${f} opens and commits exactly once`,
     (code.match(/^\s*begin;\s*$/gm) || []).length === 1
     && (code.match(/^\s*commit;\s*$/gm) || []).length === 1);
  ok(`${f} begins before it commits`, code.search(/^\s*begin;\s*$/m) < code.search(/^\s*commit;\s*$/m));

  // Things Postgres refuses inside a transaction block. Catching them here
  // beats catching them when the migration aborts on the server.
  const forbidden = [
    [/create\s+index\s+concurrently/i, "CREATE INDEX CONCURRENTLY"],
    [/drop\s+index\s+concurrently/i, "DROP INDEX CONCURRENTLY"],
    [/\bvacuum\b/i, "VACUUM"],
    [/create\s+database/i, "CREATE DATABASE"],
    [/alter\s+system/i, "ALTER SYSTEM"],
  ];
  for (const [re, label] of forbidden) {
    ok(`${f} has no ${label}, which cannot run in a transaction`, !re.test(code));
  }

  // A migration that creates a SECURITY DEFINER function must close it in the
  // same file (the rule from 0063/0064).
  if (/security\s+definer/i.test(code)) {
    ok(`${f} revokes its security-definer function(s)`, /revoke all on function/i.test(code));
    ok(`${f} grants them to service_role`, /grant execute on function[\s\S]{0,200}service_role/i.test(code));
  }
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
