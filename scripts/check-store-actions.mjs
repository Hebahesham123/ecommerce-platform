// A customer action may not hand over somebody else's data.
//
// src/app/store/* is reachable without the dashboard password, by design:
// Caddy exempts Next-Action posts to /store/* so that shoppers can check out.
// That makes every exported action in there a public endpoint, and four of
// them were answering questions they should not have:
//
//   listStoreOrders   every order, with every customer's name and phone,
//                     to anyone who read the page bundle for its action id
//   getStoreStats     order and customer counts
//   getOrderByNumber  any order by its short, sequential-looking number
//   getCustomer       any customer's profile, given their phone
//
// The first two were admin-only and moved to (admin), where requireAdmin
// covers them (check:admin-guard). The other two have customer callers and so
// need a customer rule: you may see your own.
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");

let pass = 0, fail = 0;
const ok = (name, cond, extra = "") => {
  if (cond) { pass++; console.log("  ok   " + name); }
  else { fail++; console.log("  FAIL " + name + (extra ? "  -> " + extra : "")); }
};

const store = read("src/app/store/actions.ts");
const adminOrders = read("src/app/(admin)/orders/actions.ts");
const session = read("src/lib/store-session.ts");

// ---- the two that were never customer-facing -------------------------------
for (const fn of ["listStoreOrders", "getStoreStats"]) {
  ok(`${fn} is gone from the customer module`,
     !new RegExp(`export async function ${fn}\\b`).test(store));
  ok(`${fn} is an admin action now`,
     new RegExp(`export async function ${fn}\\b`).test(adminOrders));
}
// Its guard is check:admin-guard's business, but the import has to be there
// for that to mean anything.
ok("the admin module it moved into requires an admin",
   /from "@\/lib\/admin-guard"/.test(adminOrders));
ok("no customer page imports them back across the boundary",
   !/listStoreOrders|getStoreStats/.test(read("src/app/store/checkout/checkout-client.tsx")));

// ---- an order belongs to somebody ------------------------------------------
ok("reading an order asks whose it is",
   /if \(!\(await ownsOrder\(String\(data\.phone \?\? ""\), orderNumber\)\)\)/.test(store));
ok("changing an order asks the same question",
   /if \(!\(await ownsOrder\(String\(own\.phone \?\? ""\), orderNumber\)\)\)/.test(store));
ok("a refusal is indistinguishable from a missing order",
   (store.match(/error: "order_not_found"/g) ?? []).length >= 4);

// Three ways in, one for each real caller. Losing any of them breaks a
// shopper rather than opening a hole, which is why they are pinned too.
ok("the session cookie entitles a signed-in shopper",
   /const session = await getSessionPhone\(\);/.test(store));
ok("a bearer token entitles the mobile app",
   /phoneFromToken\(bearerTokenOf\(await headers\(\)\)\)/.test(store));
ok("the one-order grant entitles the confirmation page",
   /return mayViewOrder\(orderNumber\);/.test(store));
ok("phone variants are honoured, for orders written before normalisation",
   /const owner = phoneVariants\(phone\);/.test(store));

// ---- the grant is a grant, not a session -----------------------------------
// The property, not the shape: the grant is given for the order that was just
// created, and only when it was created.
ok("placing an order grants reading that one order",
   store.includes("await grantOrderView(res.data.orderNumber)"));
ok("and only when the order was actually created",
   store.indexOf("if (!res.ok) return res;") <
     store.indexOf("await grantOrderView(res.data.orderNumber)"));
ok("placing an order does NOT sign anybody in",
   !/placeOrder[\s\S]{0,400}setSession\(/.test(store));
ok("the grant names one order and carries its own expiry",
   session.includes("store.set(ORDER_COOKIE, `${n}.${expiresAt}.${sign(ORDER_PAYLOAD(n, expiresAt))}`"));
ok("it expires in hours, not the session's 30 days",
   session.includes("const ORDER_MAX_AGE = 60 * 60 * 2;"));
ok("it only matches the order it names",
   session.includes("if (number !== want) return false;"));

// A cookie's max-age is a request to the browser, not a rule. The expiry has
// to be inside what was signed and checked on every use, or a value copied
// out of the cookie jar is a permanent key to that order.
ok("the expiry is enforced on the server, not left to the browser",
   session.includes("if (!Number.isFinite(until) || until <= Date.now()) return false;"));
ok("the expiry is part of what is signed, so it cannot be moved",
   session.includes("const ORDER_PAYLOAD = (orderNumber: string, expiresAt: string) =>")
   && session.includes("`order:${orderNumber}:${expiresAt}`"));
ok("the signature is checked against the exact string that was signed",
   session.includes("return sigMatches(sig, sign(ORDER_PAYLOAD(number, expiresAt)));"));

// ---- domain-separated signatures -------------------------------------------
// A session and a grant are both an HMAC from the same key. Without a prefix
// naming what each is for, the only thing keeping them apart is which cookie
// they arrived in - the caller's choice, not a guarantee.
ok("a session signature says it is a session",
   session.includes("const SESSION_PAYLOAD = (phone: string) => `session:${phone}`;"));
ok("the session cookie is signed with it",
   session.includes("sign(SESSION_PAYLOAD(phone))"));
ok("and verified against it",
   session.includes("if (!sigMatches(sig, sign(SESSION_PAYLOAD(phone)))) return null;"));
ok("nothing is signed over a bare value any more",
   !/sign\((phone|n|number)\)/.test(session));

// ---- a profile is for its owner --------------------------------------------
// "Is this number known" is safe to answer: it tells a caller nothing they
// could not learn by trying to place an order. The profile is not.
ok("whether a number is verified is still answered",
   /data: \{ verified: false, profile: null \}/.test(store));
ok("but the profile only goes to the session it belongs to",
   /profile: isOwner \? await readProfile\(ph\) : null/.test(store));
ok("and ownership means the session, not the phone that was typed",
   /const isOwner = sessionPhone === ph;/.test(store));

// ---- one place reads the signing key ---------------------------------------
// Three identities are signed with STORE_SESSION_SECRET - the shopper's
// cookie, the app's bearer token, the courier's cookie - and the rule for it
// was written out once per module. Three copies of a security decision is
// three chances to get the next change to it wrong.
{
  const signing = read("src/lib/signing-secret.ts");
  const token = read("src/lib/api/token.ts");
  const courier = read("src/lib/courier-session.ts");

  ok("there is one reader for the signing key",
     signing.includes("export function signingSecret(): string"));
  ok("it keeps the rule 1.7 set: present, and at least 32 characters",
     signing.includes("if (!s || s.length < 32)")
     && signing.includes('throw new Error("STORE_SESSION_SECRET must be set (at least 32 characters)")'));
  // The CODE, not the prose: signing-secret.ts names the old fallback in a
  // comment explaining why it is gone, and a check that cannot tell those
  // apart is a check that punishes writing down the reason.
  ok("no signing path reads the database key",
     ![signing, session, token, courier].some((s) =>
       s.includes("process.env.SUPABASE_SERVICE_ROLE_KEY")));
  for (const [name, src] of [
    ["the shopper's session", session],
    ["the mobile app's token", token],
    ["the courier's session", courier],
  ]) {
    ok(`${name} reads it through the shared reader`,
       src.includes("signingSecret()") && !src.includes("function secret(): string"));
  }
  // The read paths catch, so without this a missing secret is silent: the site
  // looks healthy while nobody can sign in and nothing says why.
  ok("a missing secret says so in the log, once",
     signing.includes("let announced = false;") && signing.includes("[signing]"));
}

// ---- an order is never lost over a cookie ----------------------------------
// grantOrderView is awaited AFTER the order has been written, so anything that
// throws there reports a failure for an order that exists and was paid for.
{
  const grant = session.slice(session.indexOf("export async function grantOrderView"));
  const body = grant.slice(0, grant.indexOf("\n}"));
  ok("granting the order view cannot fail the order", body.includes("} catch (e) {"));
  ok("and it says so rather than failing silently", body.includes("[store-session]"));
}

// ---- the dead action is gone -----------------------------------------------
// It had no callers, and an exported server action with no callers is a public
// endpoint maintained for nobody; it wrote a birthday for any verified phone.
ok("setCustomerBirthday is deleted, not merely guarded",
   !/setCustomerBirthday/.test(store));
ok("and nothing still calls it",
   !fs.readdirSync(path.join(ROOT, "src/app/store"), { recursive: true })
     .filter((f) => typeof f === "string" && /\.(ts|tsx)$/.test(f))
     .some((f) => fs.readFileSync(path.join(ROOT, "src/app/store", f), "utf8").includes("setCustomerBirthday")));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
