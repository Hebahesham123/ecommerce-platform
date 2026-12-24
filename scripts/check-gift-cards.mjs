// Gift cards: the properties that make a balance safe to move.
//
// This reads the files. `npm run test:migration` is what actually executes
// 0074 and proves the behaviour — the 0073 lesson. What is pinned here is the
// set of decisions that look optional to a later reader and are not: the lock
// ORDER, the derived idempotency keys, the absence of a pepper, and the fact
// that a code never reaches a log.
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

const sqlRaw = read("supabase/migrations/0074_gift_cards.sql");
const sql = sqlRaw.replace(/^\s*--.*$/gm, "");
const lib = read("src/lib/gift-cards.ts");
const admin = read("src/app/(admin)/gift-cards/actions.ts");
const customer = read("src/app/store/gift-card-actions.ts");
const redeemLib = read("src/lib/gift-card-redeem.ts");
const limiter = read("src/lib/rate-limit.ts");
const storeActions = read("src/app/store/actions.ts");

// ---- the ledger is the balance ---------------------------------------------
ok("there is a ledger", /create table if not exists public\.gift_card_movements/.test(sql));
ok("the balance is a signed sum, not a field to edit",
   /amount          numeric\(12,2\) not null check \(amount <> 0\)/.test(sql)
   && /remaining = coalesce\(\(\s*select sum\(m\.amount\)/.test(sql));
ok("the sign has to match the kind",
   /gift_card_movements_sign_matches_kind/.test(sql));
ok("the ledger cannot be rewritten",
   /before update or delete on public\.gift_card_movements/.test(sql));
ok("a card's ledger cannot be deleted with the card",
   /references public\.gift_cards \(id\) on delete restrict/.test(sql));
ok("there is no status column to disagree with the balance",
   !/\bstatus\s+text/.test(sql) && /giftCardStatus/.test(lib));

// ---- the lock order is the point -------------------------------------------
// Locking only the card let two cards redeemed at once both read the same
// outstanding total and overpay the order. Order first, then card, everywhere.
const redeemFn = sql.slice(sql.indexOf("function public.gift_card_redeem"));
const orderLockAt = redeemFn.indexOf("from store_orders where order_number = p_order_number for update");
const cardLockAt = redeemFn.indexOf("from gift_cards where code_hash = btrim(p_code_hash) for update");
ok("redeeming locks the order", orderLockAt > 0);
ok("redeeming locks the card", cardLockAt > 0);
ok("the ORDER is locked before the card", orderLockAt > 0 && orderLockAt < cardLockAt);
ok("outstanding is computed after both locks",
   redeemFn.indexOf("v_outstanding := greatest(0, v_order.total") > cardLockAt);
ok("the refund path locks the order first too",
   /from store_orders where order_number = p_order_number for update/.test(
     sql.slice(sql.indexOf("function public.gift_card_refund_for_order"))));

// ---- idempotency -----------------------------------------------------------
ok("one movement per key per card",
   /create unique index if not exists gift_card_movements_key_idx/.test(sql));
ok("a redemption's key is the order, not something a client sends",
   /v_key := 'order:' \|\| v_order\.order_number;/.test(sql));
ok("a second submit returns what the first did",
   /'repeat', true/.test(sql));
ok("a refund's key is the refund, so two partial refunds are two refunds",
   /v_key := 'refund:' \|\| btrim\(p_refund_token\);/.test(sql));
ok("the order's own refund row carries the same token",
   /'gc-' \|\| v_key/.test(sql));
ok("two cards on one order cannot collide on the payment row",
   /'gc:' \|\| v_card\.id::text \|\| ':' \|\| v_key/.test(sql));

// ---- partial use, and never past the edges ---------------------------------
ok("a redemption is capped by the order and by the card",
   /v_take := least\(coalesce\(p_amount, v_outstanding\), v_outstanding, v_card\.remaining\)/.test(sql));
ok("a refund cannot exceed what the cards paid on that order",
   /refund_exceeds_card_payments/.test(sql));
ok("an adjustment cannot take a card below zero", /would_go_negative/.test(sql));
ok("a disabled card refuses a redemption", /raise exception 'gift_card_disabled'/.test(sql));
ok("an expired card refuses a redemption", /raise exception 'gift_card_expired'/.test(sql));

// ---- a lowered total gives the money back ----------------------------------
// An order edit or an exchange can leave a card having paid more than the
// order now costs. Written as an invariant, so running it twice credits
// nothing and a second change to the total corrects itself.
ok("there is a settle-overpayment path",
   /function public\.gift_card_settle_overpayment/.test(sql));
ok("it is an invariant, not an event",
   sql.includes("v_target := greatest(0, least(v_cards_paid, v_order.total - v_other))"));
ok("it runs at commit, not on every intermediate total",
   /create constraint trigger gift_cards_settle_overpayment/.test(sql)
   && /deferrable initially deferred/.test(sql));
ok("money it cannot return is recorded rather than kept quietly",
   /giftcard\.overpayment_stranded/.test(sql));

// ---- audited in the same transaction ---------------------------------------
for (const action of [
  "giftcard.issue", "giftcard.redeem", "giftcard.refund",
  "giftcard.adjust", "giftcard.replace", "giftcard.overpayment_returned",
]) {
  ok(`${action} writes an audit row`, sqlRaw.includes(`'${action}'`));
}
ok("every money function is SECURITY DEFINER with the search_path pinned",
   (sql.match(/security definer set search_path = public/g) ?? []).length >= 6);
ok("and every one of them is revoked from anon and authenticated",
   (sql.match(/revoke all on function public\.gift_card/g) ?? []).length >= 7);
ok("and granted only to service_role",
   (sql.match(/grant execute on function public\.gift_card/g) ?? []).length >= 6);
ok("the tables are closed to anon and authenticated",
   /revoke all on table public\.%I from public, anon, authenticated/.test(sql));

// ---- the code --------------------------------------------------------------
ok("the code is random, not sequential", /randomBytes/.test(lib));
ok("it is sampled without modulo bias",
   /const limit = Math\.floor\(256 \/ ALPHABET\.length\) \* ALPHABET\.length;/.test(lib)
   && /if \(b >= limit\) continue;/.test(lib));
ok("ambiguous characters are left out", !/[OIL0U1]/.test(
   (lib.match(/const ALPHABET = "([^"]+)"/) ?? ["", ""])[1]));
ok("only a hash is stored", /createHash\("sha256"\)/.test(lib));
ok("there is no pepper to lose or rotate",
   !/STORE_SESSION_SECRET|signingSecret|GIFT_CARD/.test(lib));
ok("the plaintext never becomes a database parameter",
   /p_code_hash/.test(sql) && !/p_code\b(?!_)/.test(sql));
ok("the full code is returned by issuing, once",
   /code: formatGiftCardCode\(code\)/.test(admin));
ok("a lost code is replaced, not recovered", /gift_card_replace/.test(sql) && /replaceGiftCard/.test(admin));
ok("the balance moves and the old card dies in one transaction",
   /update gift_cards set disabled_at = now\(\) where id = v_old\.id;/.test(sql));

// ---- masked wherever it is recorded ----------------------------------------
ok("there is a mask for a code", /export function maskGiftCode/.test(read("src/lib/mask.ts")));
ok("the audit rows carry only the last four",
   /••••%s/.test(sqlRaw) && !/p_code_hash.*summary/.test(sqlRaw));
ok("no gift card code is ever logged",
   !/console\.(log|error|warn)\([^)]*code(?!_hash)/i.test(admin + customer + redeemLib));
ok("the admin list shows a masked phone, not the number",
   /customerPhone: maskPhone/.test(admin));

// ---- who may do what -------------------------------------------------------
ok("every admin gift card action requires an admin",
   (admin.match(/await require(?:Admin|Write|AnySection|Owner)\([^)]*\)/g) ?? []).length >= 8);
ok("the customer action returns a balance and nothing else",
   /last4: String\(row\.code_last4 \?\? ""\)/.test(customer)
   && !/card_id|customer_phone|issued_by/.test(customer.split("export async function giftCardBalance")[1] ?? ""));
ok("a balance lookup is rate limited",
   /hitStrict\(\s*`gc:check:ip:\$\{ip\}`/.test(customer));
ok("and store-wide as well, against a distributed attempt",
   /hitStrict\(\s*"gc:check:all"/.test(customer));
ok("offering a code at checkout is rate limited too",
   /hitStrict\(\s*`gc:redeem:ip:\$\{ip\}`/.test(redeemLib));

// A code is worth money and a wrong guess costs nothing, so unlike checkout
// this refuses when the limiter itself is down.
ok("the gift card limiter fails CLOSED", /export async function hitStrict/.test(limiter)
   && /return false;/.test(limiter.slice(limiter.indexOf("export async function hitStrict"))));
ok("the ordinary limiter still fails open, for checkout",
   /A broken limiter must never stop real customers/.test(limiter));

// ---- spending it is not an endpoint of its own ------------------------------
ok("redeeming lives outside a \"use server\" file",
   !/^"use server"/.test(redeemLib) && /import "server-only"/.test(redeemLib));
ok("the order and the redemption happen in one request",
   /const spent = await redeemGiftCardForOrder\(res\.data\.orderNumber, code\);/.test(storeActions));
ok("the card is spent after the order exists, never before",
   storeActions.indexOf("await grantOrderView(res.data.orderNumber)") <
     storeActions.indexOf("const spent = await redeemGiftCardForOrder"));
ok("the app's checkout uses the same path",
   /redeemGiftCardForOrder/.test(read("src/app/api/storefront/orders/route.ts")));

// ---- an expiry is the END of a Cairo day -----------------------------------
// A card was issued on 30 November expiring 3 November: nothing checked the
// date, and a date input sends midnight UTC at the START of the day, so even a
// correct date died a day early for the customer.
const expiry = read("supabase/migrations/0075_gift_card_expiry_cairo.sql");
const dates = read("src/lib/gift-card-dates.ts");

ok("the function takes a DATE, not a timestamp the caller converted",
   /p_expires_on     date default null/.test(expiry));
ok("the old timestamptz signature is dropped, not left beside it",
   /drop function if exists public\.gift_card_issue\(text, text, numeric, timestamptz, text, text, text\);/.test(expiry));
ok("a date becomes the last second of that day in Cairo",
   expiry.includes("((p_expires_on + 1)::timestamp - interval '1 second')")
   && expiry.includes("at time zone 'Africa/Cairo'"));
ok("today is measured in Cairo, not UTC",
   expiry.includes("v_today := (now() at time zone 'Africa/Cairo')::date;"));
ok("an expiry of today or earlier is refused",
   /if p_expires_on <= v_today then/.test(expiry));
ok("and the table refuses a card expiring before it was issued",
   /check \(expires_at is null or expires_at > created_at\) not valid/.test(expiry));
ok("existing bad rows are reported, not silently redated",
   /expire before they were issued/.test(expiry));

// Three layers, because the first two can be skipped. The form is a
// suggestion, the action is a POST endpoint, and only the database is
// unavoidable.
ok("the form cannot offer a day that would be refused",
   /min=\{cairoTomorrow\(\)\}/.test(read("src/app/(admin)/gift-cards/page.tsx")));
ok("the action refuses it too",
   /if \(!isExpiryAllowed\(input\.expiresAt\)\)/.test(admin));
// The IMPORT, not the word: the file's own comment says why it is deliberately
// not server-only, and a check that cannot tell those apart punishes writing
// the reason down.
ok("the date helpers are client-safe, and the code helpers are not",
   !/^import "server-only"/m.test(dates) && /^import "server-only"/m.test(lib));
ok("nothing reimplements the timezone conversion in JavaScript",
   !/\+ 2|\+ 3|7200000|10800000/.test(dates));
ok("the list shows the Cairo day, not a sliced ISO string",
   /formatGiftCardExpiry\(c\.expiresAt/.test(read("src/app/(admin)/gift-cards/page.tsx")));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
