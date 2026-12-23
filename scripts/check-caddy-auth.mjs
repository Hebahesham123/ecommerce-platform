// Which proxied paths may strip the Authorization header, and which must not.
//
// This is NOT a substitute for `caddy validate` - that runs on the server, in
// the container, with the real env, and it is the check that decides whether
// the file is usable. This one pins the single decision the file encodes,
// because it is a decision that will be revisited: the dashboard password
// (step 1.1) goes away at 3.6 and staff logins (3.3) bring an Authorization
// header of their own, and whoever is holding the file then needs to know that
// /media must not see it and that the other three backends must.
//
// Getting it wrong in either direction is an outage:
//   stripped on /media      → nothing, which is the fix
//   NOT stripped on /media  → every product image 403s for anyone logged in
//   stripped on /rest/v1    → PostgREST sees no JWT, the whole dashboard 401s
//   stripped on :9443       → no S3 signature, every upload fails
//   stripped on the website → the mobile app's Bearer token vanishes, every
//                             signed-in app user is logged out
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
// Comments stripped: a rollback note that quotes a directive is not a
// directive, and a check that cannot tell the difference passes on prose.
const text = fs.readFileSync(path.join(ROOT, "infra/server/Caddyfile"), "utf8")
  .replace(/^\s*#.*$/gm, "");

let pass = 0, fail = 0;
const ok = (name, cond, extra = "") => {
  if (cond) { pass++; console.log("  ok   " + name); }
  else { fail++; console.log("  FAIL " + name + (extra ? "  -> " + extra : "")); }
};

/** The body of a block, by the line that opens it. Brace-counted, so a nested
 *  block or a placeholder inside it does not end the match early. */
function block(opener) {
  const at = text.indexOf(opener);
  if (at === -1) return null;
  let i = text.indexOf("{", at);
  if (i === -1) return null;
  let depth = 0;
  const start = i;
  for (; i < text.length; i++) {
    if (text[i] === "{") depth++;
    else if (text[i] === "}") {
      depth--;
      if (depth === 0) return text.slice(start, i + 1);
    }
  }
  return null;
}

const media = block("handle_path /media/*");
const uploads = block("{$DB_API_HOST}:9443");
const website = block("\thandle {");

ok("the /media block is still there to check", !!media);
ok("the upload block is still there to check", !!uploads);
ok("the website block is still there to check", !!website);

// ---- the fix ----------------------------------------------------------------
if (media) {
  ok("/media strips Authorization",
     /request_header -Authorization/.test(media));
  ok("it is stripped before the request leaves for the file store",
     media.indexOf("request_header -Authorization") < media.indexOf("reverse_proxy files:8333"));
  ok("and the file store is still what answers /media",
     /reverse_proxy files:8333/.test(media));
}

// ---- and the three that must keep it ---------------------------------------
// Each of these reads the header for real, so stripping it is an outage.
const rest = text.slice(text.indexOf("handle_path /rest/v1/*"));
ok("PostgREST keeps the header it reads the JWT from",
   !/request_header -Authorization/.test(rest.slice(0, rest.indexOf("}"))));
if (uploads) {
  ok("the S3 upload endpoint keeps the header its signatures live in",
     !/request_header -Authorization/.test(uploads));
}
if (website) {
  ok("the website keeps the mobile app's bearer token",
     !/request_header -Authorization/.test(website));
}
ok("Authorization is stripped in exactly one place",
   (text.match(/request_header -Authorization/g) ?? []).length === 1);

// ---- the other header the file sets on every request ------------------------
// X-Admin-User is never trusted from the client, which is what makes the audit
// log's actor worth reading. Step 3.3 moved where it comes from: the gate used
// to be a basic_auth password and the name was {http.auth.user.id}; it is now
// the website's own answer, copied off the forward_auth response. Either way
// the rule is the same — whatever arrived is thrown away first.
ok("X-Admin-User from the client is thrown away before the gate",
   /request_header -X-Admin-User/.test(text));
ok("X-Admin-User is set from the gate's answer, not from the client",
   /copy_headers X-Admin-User/.test(text));
ok("the admin gate asks the website who this is", /forward_auth @admin web:3000/.test(text));
ok("a dashboard action is checked at the gate too", /forward_auth @admin_action web:3000/.test(text));
ok("the gate asks the route that answers from the session cookie",
   (text.match(/uri \/api\/admin-auth\/verify\?kind=(page|action)/g) ?? []).length === 2);
// The order is the written order, or the directives after it would run on the
// way through and wipe the name the gate just set.
ok("the gate is inside a route block, so strip happens before ask",
   /route \{[\s\S]*request_header -X-Admin-User[\s\S]*forward_auth @admin web:3000/.test(text));
// The one shared password is gone, not merely bypassed: a live basic_auth on
// the dashboard would lock every staff member out, since it only knows the
// owner's password.
ok("no basic_auth is left in front of the dashboard",
   !/^\s*basic_auth @admin/m.test(text));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
