// Every exported admin action refuses a caller who did not get past the login.
//
// A server action is not a page. It is a POST to any URL carrying a
// Next-Action header whose id ships in the public page bundle, so Caddy's
// password on /orders guards the HTML with the button on it, not the action
// that cancels the order. The guard has to be in the action.
//
// This fails the build-time checks if any of the 235 of them loses it, which
// is the realistic way it would happen: someone adds the 236th and copies a
// neighbour that was written before this PR.
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ADMIN = path.join(ROOT, "src/app/(admin)");

let pass = 0, fail = 0;
const ok = (name, cond, extra = "") => {
  if (cond) { pass++; console.log("  ok   " + name); }
  else { fail++; console.log("  FAIL " + name + (extra ? "  -> " + extra : "")); }
};

function walk(dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...walk(p));
    else if (e.isFile() && p.endsWith(".ts")) out.push(p);
  }
  return out;
}

/**
 * Every exported action in a file, with its body.
 *
 * The body's opening brace is found by scanning rather than by regex, because
 * both the parameters and the return type can contain the characters a regex
 * would stop at: `function f(input: {\n  a: string;\n})` opens a brace that
 * is not the body, and `Promise<ActionResult<{ a: X; b: Y }>>` contains a
 * brace AND a semicolon inside angle brackets. A regex here reports a dozen
 * perfectly guarded actions as unguarded, which is worse than no check: it
 * teaches whoever sees the output to ignore it.
 */
function actionsIn(text) {
  const found = [];
  const re = /^export async function\s+([A-Za-z0-9_$]+)\s*\(/gm;
  let m;
  while ((m = re.exec(text)) !== null) {
    let i = m.index + m[0].length - 1;

    let paren = 0;
    for (; i < text.length; i++) {
      if (text[i] === "(") paren++;
      else if (text[i] === ")") { paren--; if (paren === 0) { i++; break; } }
    }

    let angle = 0, typeBrace = 0, open = -1;
    for (; i < text.length; i++) {
      const c = text[i];
      if (c === "<") angle++;
      else if (c === ">") { if (angle > 0) angle--; }
      else if (c === "{") {
        if (angle === 0 && typeBrace === 0) { open = i; break; }
        typeBrace++;
      } else if (c === "}") { if (typeBrace > 0) typeBrace--; }
      else if (c === ";" && angle === 0 && typeBrace === 0) break;
    }
    if (open === -1) continue; // an overload signature: no body to guard

    let depth = 0, end = text.length;
    for (let j = open; j < text.length; j++) {
      if (text[j] === "{") depth++;
      else if (text[j] === "}") { depth--; if (depth === 0) { end = j; break; } }
    }
    found.push({ name: m[1], body: text.slice(open + 1, end) });
  }
  return found;
}

// ---- every admin action ------------------------------------------------------
const files = walk(ADMIN).filter((f) =>
  /^\s*["']use server["']/.test(fs.readFileSync(f, "utf8").slice(0, 400)),
);

ok("the admin action files are where this expects them", files.length >= 30,
   `${files.length} found`);

const unguarded = [];
const late = [];
const noImport = [];
let counted = 0;

// Anything that reads or writes. The guard has to come before the first of
// them, or it is decoration.
const EFFECTS = [
  "getServerSupabase(",
  "isSupabaseConfigured(",
  "revalidatePath(",
  "writeAudit(",
  "fetch(",
];

for (const f of files) {
  const text = fs.readFileSync(f, "utf8");
  const rel = path.relative(ROOT, f).replace(/\\/g, "/");
  const found = actionsIn(text);
  counted += found.length;

  if (found.length && !/from "@\/lib\/admin-guard"/.test(text)) noImport.push(rel);

  for (const a of found) {
    // Step 3.3 gave the guard a section and a direction. An action may now say
    // requireAdmin(section) to read, requireWrite(section) to change something,
    // requireAnySection([...]) when it belongs to more than one screen, or
    // requireOwner() on the Users screen. What none of them may do is skip it.
    const at = ["requireAdmin(", "requireWrite(", "requireAnySection(", "requireOwner(", "requireViewer("]
      .map((g) => a.body.indexOf(g))
      .filter((i) => i !== -1)
      .sort((x, y) => x - y)[0] ?? -1;
    if (at === -1) {
      unguarded.push(`${rel}:${a.name}`);
      continue;
    }
    const firstEffect = EFFECTS
      .map((e) => a.body.indexOf(e))
      .filter((i) => i !== -1)
      .sort((x, y) => x - y)[0];
    if (firstEffect !== undefined && firstEffect < at) late.push(`${rel}:${a.name}`);
  }
}

ok("every exported admin action calls requireAdmin()", unguarded.length === 0,
   unguarded.slice(0, 8).join(", ") + (unguarded.length > 8 ? ` (+${unguarded.length - 8})` : ""));
ok("none of them does any work first", late.length === 0,
   late.slice(0, 8).join(", "));
ok("every file with actions imports the guard", noImport.length === 0,
   noImport.join(", "));
ok("the count has not quietly dropped", counted >= 235, `${counted} actions`);

// ---- the guard itself --------------------------------------------------------
const guard = fs.readFileSync(path.join(ROOT, "src/lib/admin-guard.ts"), "utf8");

ok("it reads the header Caddy overwrites", /get\("x-admin-user"\)/.test(guard));
ok("an empty value is a refusal, not a pass", /throw new Error\("not_authorised"\)/.test(guard));
ok("it is server-only", /import "server-only"/.test(guard));

// The local bypass is the one thing here that could become a hole. NODE_ENV is
// "production" in the built image, so this cannot be turned on by setting an
// environment variable on the server - which is exactly why it is not a flag.
ok("the local bypass is keyed on NODE_ENV === development",
   /process\.env\.NODE_ENV === "development"/.test(guard));
ok("and on nothing else that could be set on the server",
   !/ADMIN_GUARD|SKIP_AUTH|DISABLE_AUTH|AUTH_ENABLED/.test(guard));

// Everything above rests on Caddy overwriting the header, which is a fact
// about the server and not about everywhere this code can run. The Vercel
// copies have no Caddy and read the same production database, so there the
// header is whatever a client typed. The dashboard is not meant to run there
// at all, so the guard refuses before it reads anything.
ok("the guard refuses outright on Vercel",
   guard.includes('if (process.env.VERCEL) throw new Error("not_authorised");'));
ok("it refuses there before working out who this is",
   guard.indexOf("process.env.VERCEL") < guard.indexOf("await currentViewer()"));
ok("and before the development bypass",
   guard.indexOf("process.env.VERCEL") < guard.indexOf('process.env.NODE_ENV === "development"'));

// ---- 3.3 ---------------------------------------------------------------------
// The point of a function call in 235 places rather than a matcher in the
// Caddyfile: when real staff logins land, this module changes and nothing else
// does. The audit log's actor comes from the same reader for the same reason.
const audit = fs.readFileSync(path.join(ROOT, "src/lib/audit.ts"), "utf8");
ok("the audit log names the actor from the same reader",
   /adminUser\(\)/.test(audit) && !/get\("x-admin-user"\)/.test(audit));

// ---- scope -------------------------------------------------------------------
// requireAdmin on a customer or courier action would lock out the people it is
// for. They need their own rule, which is not this one.
const others = ["src/app/store", "src/app/courier"]
  .flatMap((d) => walk(path.join(ROOT, d)))
  .filter((f) => /^\s*["']use server["']/.test(fs.readFileSync(f, "utf8").slice(0, 400)));
const leaked = others.filter((f) => /admin-guard/.test(fs.readFileSync(f, "utf8")));
ok("no customer or courier action requires an admin", leaked.length === 0,
   leaked.map((f) => path.relative(ROOT, f)).join(", "));

// ---- the header stays trustworthy -------------------------------------------
// All of the above rests on Caddy overwriting X-Admin-User rather than passing
// a client's through. check:caddy pins it too; it is repeated here because
// this is the file that explains why it matters.
// Comments are stripped first. A rollback note that quotes the old directive
// would otherwise answer this question with text that Caddy never reads — and
// it did, the first time this file was run after the gate changed.
const caddy = fs.readFileSync(path.join(ROOT, "infra/server/Caddyfile"), "utf8")
  .replace(/^\s*#.*$/gm, "");
ok("Caddy throws away any X-Admin-User the client sent",
   /request_header -X-Admin-User/.test(caddy));
ok("and sets it from the gate's own answer instead",
   /copy_headers X-Admin-User/.test(caddy));
ok("it is set, not added, so a client value cannot survive",
   !/request_header \+X-Admin-User/.test(caddy));
ok("the old shared password is not still in front of the dashboard",
   !/basic_auth @admin/.test(caddy));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
