// A static file must not share a prefix with a page behind the password, and a
// page behind the password must actually be behind it.
//
// Both halves of that came from one bug. public/payments/*.png is served at
// /payments/visa.png, and Caddy's @admin matcher protects /payments/* for the
// dashboard's Payments page — so a customer at checkout got a browser password
// prompt for the payment logos, on the storefront, in Incognito. Nothing in
// the app was wrong; the URL space was.
//
// Checking the inverse found the second one immediately: /gift-cards was a
// dashboard page with no entry in the matcher at all.
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

let pass = 0, fail = 0;
const ok = (name, cond, extra = "") => {
  if (cond) { pass++; console.log("  ok   " + name); }
  else { fail++; console.log("  FAIL " + name + (extra ? "  -> " + extra : "")); }
};

// ---- what the password covers ------------------------------------------------
const caddy = fs.readFileSync(path.join(ROOT, "infra/server/Caddyfile"), "utf8");
const at = caddy.indexOf("@admin {");
// To the end of THAT block, not to basic_auth: @admin_action sits in between,
// and its "not path /store /store/*" is an exclusion. Reading it as a list of
// guarded prefixes made the check believe the storefront needed a password.
const end = caddy.indexOf("\n\t}", at);
ok("the @admin matcher is where this expects it", at > 0 && end > at);
const block = caddy.slice(at, end);

/** The prefixes protected with a wildcard: /payments/* -> "payments". */
const guarded = new Set(
  block
    .split("\n")
    .filter((l) => /^\s*path\s/.test(l)) // a "not path" line excludes; it does not guard
    .flatMap((l) => [...l.matchAll(/\/([a-z0-9-]+)\/\*/g)].map((m) => m[1])),
);
ok("it guards a plausible number of prefixes", guarded.size >= 30, `${guarded.size}`);

// ---- 1. nothing static may live under one -----------------------------------
const PUBLIC = path.join(ROOT, "public");
const publicTop = fs
  .readdirSync(PUBLIC, { withFileTypes: true })
  .map((e) => e.name);

const collide = publicTop.filter((name) => guarded.has(name));
ok("no public/ entry sits under a protected path", collide.length === 0,
   collide.map((c) => `public/${c} is served at /${c}/… which asks for the password`).join("; "));

// A file directly in public/ is served at /<name>, and `path /` matches only
// the root itself, so those are safe — but a FOLDER is not, which is the case
// worth stating.
ok("the payment logos are out of the way",
   fs.existsSync(path.join(PUBLIC, "img/payments")) && !fs.existsSync(path.join(PUBLIC, "payments")));

const payments = fs.readFileSync(path.join(ROOT, "src/lib/payments.ts"), "utf8");
ok("and the code points at where they are now",
   payments.includes('logo: "/img/payments/') && !payments.includes('logo: "/payments/'));

// ---- 2. and every dashboard page must be under one --------------------------
// The inverse check. A page the matcher does not name is a dashboard page
// anyone can open: the actions on it still refuse (requireAdmin), so no data
// escapes, but the shell loads for strangers and that is not the arrangement.
const ADMIN = path.join(ROOT, "src/app/(admin)");
function hasPage(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.isFile() && e.name === "page.tsx") return true;
    if (e.isDirectory() && hasPage(path.join(dir, e.name))) return true;
  }
  return false;
}

// Only folders that actually produce a route. (admin)/ai holds server actions
// and no page, so there is no URL for Caddy to guard - and the actions are
// covered by requireAdmin either way.
const routes = fs
  .readdirSync(ADMIN, { withFileTypes: true })
  .filter((e) => e.isDirectory() && !e.name.startsWith("_") && !e.name.startsWith("("))
  .filter((e) => hasPage(path.join(ADMIN, e.name)))
  .map((e) => e.name);

const unguarded = routes.filter((r) => !guarded.has(r));
ok("every dashboard route is behind the password", unguarded.length === 0,
   unguarded.map((r) => `/${r}`).join(", "));

// ---- 3. the storefront's own static prefixes --------------------------------
// Not from public/, but served to customers all the same.
for (const prefix of ["_next", "media", "shop", "store", "courier"]) {
  ok(`/${prefix}/ is not behind the password`, !guarded.has(prefix));
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
