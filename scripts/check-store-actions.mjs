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
ok("placing an order grants reading that one order",
   /if \(res\.ok\) await grantOrderView\(res\.data\.orderNumber\);/.test(store));
ok("placing an order does NOT sign anybody in",
   !/placeOrder[\s\S]{0,400}setSession\(/.test(store));
ok("the grant names one order and is signed",
   /store\.set\(ORDER_COOKIE, `\$\{n\}\.\$\{sign\(n\)\}`/.test(session));
ok("it expires in hours, not the session's 30 days",
   /const ORDER_MAX_AGE = 60 \* 60 \* 2;/.test(session));
ok("it only matches the order it names",
   /if \(number !== want\) return false;/.test(session));
ok("and only with a valid signature",
   /return sigMatches\(sig, sign\(number\)\);/.test(session));

// ---- a profile is for its owner --------------------------------------------
// "Is this number known" is safe to answer: it tells a caller nothing they
// could not learn by trying to place an order. The profile is not.
ok("whether a number is verified is still answered",
   /data: \{ verified: false, profile: null \}/.test(store));
ok("but the profile only goes to the session it belongs to",
   /profile: isOwner \? await readProfile\(ph\) : null/.test(store));
ok("and ownership means the session, not the phone that was typed",
   /const isOwner = sessionPhone === ph;/.test(store));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
