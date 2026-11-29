// Every check script must be runnable with npm.
//
// This has now gone wrong twice the same way: a `sed` that adds the
// package.json line anchors on an entry added by a different branch, so on a
// branch cut from an earlier main it matches nothing and silently adds
// nothing. The test file lands, passes when run by hand, and is never run
// again by anyone — which is indistinguishable from not having written it.
//
// check:filters was unregistered from PR 5 until PR 7. check:reopen was
// unregistered from PR 10 until PR 11. This is the thing that notices.
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
const registered = new Set(
  Object.values(pkg.scripts ?? {}).map((cmd) => String(cmd).replace(/^node\s+/, "").trim()),
);

let pass = 0, fail = 0;
const ok = (name, cond, extra = "") => {
  if (cond) { pass++; console.log("  ok   " + name); }
  else { fail++; console.log("  FAIL " + name + (extra ? "  -> " + extra : "")); }
};

const files = fs
  .readdirSync(path.join(ROOT, "scripts"))
  .filter((f) => f.startsWith("check-") && f.endsWith(".mjs"))
  .sort();

ok("there are check scripts to check", files.length > 0);

for (const f of files) {
  ok(`scripts/${f} has an npm script`, registered.has(`scripts/${f}`),
     "add it to package.json, e.g. \"check:x\": \"node scripts/" + f + "\"");
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
