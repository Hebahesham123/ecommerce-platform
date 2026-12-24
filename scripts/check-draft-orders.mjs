// Draft orders: the properties that keep a manual order honest.
//
// `npm run test:migration -- 0076` is what proves the behaviour. What is
// pinned here is the set of decisions that look like details and are not:
// where `manual` may come from, where the draft id is written, and which
// effects a manual order must not fire.
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
// Line endings normalised on the way in. Git is configured to check these
// files out with CRLF on Windows, and several assertions below match across a
// line break - so without this the check passes or fails depending on which
// machine cloned the repo, which is worse than not having it.
const read = (p) =>
  fs.readFileSync(path.join(ROOT, p), "utf8").split("\r\n").join("\n");

let pass = 0, fail = 0;
const ok = (name, cond, extra = "") => {
  if (cond) { pass++; console.log("  ok   " + name); }
  else { fail++; console.log("  FAIL " + name + (extra ? "  -> " + extra : "")); }
};

const sqlRaw = read("supabase/migrations/0076_draft_orders.sql");
const sql = sqlRaw.replace(/^\s*--.*$/gm, "");
const orders = read("src/lib/orders.ts");
const actions = read("src/app/(admin)/draft-orders/actions.ts");
const channel = read("src/lib/channel.ts");

// ---- a draft is not an order ------------------------------------------------
ok("drafts live in their own tables",
   /create table if not exists public\.draft_orders/.test(sql)
   && /create table if not exists public\.draft_order_items/.test(sql));
ok("a draft has no completed flag to disagree with reality",
   !/completed_at|completed_order_id|is_draft/.test(sql));
ok("completion is derived from an order pointing at the draft",
   /completedOrderNumber/.test(actions) && /store_orders_draft_order_id_fkey/.test(actions));
ok("drafts have their own numbers, so order numbers keep no gaps",
   /create sequence if not exists public\.draft_order_number_seq/.test(sql));

// ---- C: prices ---------------------------------------------------------------
ok("a line cannot pay the customer",
   /unit_price      numeric\(12,2\) not null check \(unit_price >= 0\)/.test(sql));
ok("zero is allowed, for a free gift", !/unit_price > 0/.test(sql));
ok("the catalogue price is kept beside the charged one",
   /catalogue_price numeric\(12,2\)/.test(sql));
ok("an override is recorded rather than inferred",
   /price_override/.test(actions) && /catalogue \$\{/.test(actions.replace(/\\/g, "")) === false
     ? /price_override: overrode/.test(actions)
     : /price_override/.test(actions));
ok("the action refuses a negative price before the database has to",
   /price_cannot_be_negative/.test(actions));

// ---- totals belong to the lines ---------------------------------------------
ok("totals are computed by trigger",
   /create trigger draft_orders_recompute/.test(sql)
   && /create trigger draft_order_items_resum/.test(sql));
ok("and cannot be set from outside: they are overwritten, not rejected",
   /new\.subtotal := v_sub;/.test(sql) && /new\.total    := greatest\(0, v_sub - new\.discount_amount \+ new\.shipping\);/.test(sql));

// ---- B: double completion and stock ------------------------------------------
// The whole mechanism. draft_order_id is written INSIDE place_store_order, in
// the same transaction as the stock deduction, so a second completion collides
// on the unique index and the deduction rolls back with it. A column stamped
// by a later UPDATE would leave the stock gone and only the label refused.
ok("the draft id is unique on store_orders",
   /create unique index if not exists store_orders_draft_order_id_key/.test(sql));
const fn = sql.slice(sql.indexOf("create function public.place_store_order"));
const deductAt = fn.indexOf("update inventory_levels set on_hand = on_hand - v_take");
const insertAt = fn.indexOf("insert into store_orders (");
const stampAt = fn.indexOf("p_draft_order_id\n  ) returning id into v_order_id");
ok("the stock deduction and the order insert are in one function", deductAt > 0 && insertAt > deductAt);
ok("and the draft id is written by that same insert", stampAt > insertAt);
ok("nothing stamps it afterwards with an UPDATE",
   !/update store_orders[\s\S]{0,120}draft_order_id/.test(orders));
ok("the self-test proves a duplicate completion leaves the stock alone",
   /stock_kept := v_stock2 = v_stock1;/.test(sqlRaw)
   && /DUPLICATE COMPLETION TOOK STOCK TWICE/.test(sqlRaw));
ok("a completed draft cannot be deleted from under its order",
   /on delete restrict/.test(sql) && /draft_already_completed/.test(actions));

// ---- 1: where `manual` may come from -----------------------------------------
// The actor is the only thing standing in for the verification check, so it
// must come from requireAdmin() and from nowhere a client can reach.
ok("completion takes the actor from requireAdmin",
   /const actor = await require(?:Admin|Write|AnySection|Owner)\([^)]*\);/.test(actions)
   && /manual: \{\n        actor,/.test(actions));

const callers = {
  "src/app/store/actions.ts": "the storefront's placeOrder",
  "src/app/api/storefront/orders/route.ts": "the app's order route",
  "src/app/store/checkout/checkout-client.tsx": "the checkout page",
};
for (const [file, what] of Object.entries(callers)) {
  ok(`${what} cannot pass manual`, !/\bmanual\s*:/.test(read(file)));
}
ok("only the draft completion action passes it",
   (orders.match(/opts\.manual/g) ?? []).length > 0
   && /manual: \{/.test(actions));
ok("and it is never read from a payload",
   !/payload\.manual|body\.manual|input\.manual/.test(orders + actions));

// ---- the verification bypass, and its limit ----------------------------------
ok("an admin may place an order for an unverified number",
   /if \(!verified && opts\.viewerPhone !== ph && !opts\.manual\)/.test(orders));
ok("but the number is NOT written into verified_phones",
   !/verified_phones[\s\S]{0,200}(insert|upsert)/.test(orders));

// ---- A: effects that read the admin's request --------------------------------
// On completion the current request is the admin's browser. These three would
// attribute a customer's purchase to a member of staff.
ok("the Meta purchase event is skipped for a manual order",
   /if \(!opts\.manual\) \{\n    \/\/ Tell Meta/.test(orders));
// The CALL, not the import at the top of the file.
ok("so is the GA4 event, which would otherwise invent a client id",
   orders.indexOf("await sendGa4Purchase({") > orders.indexOf("if (!opts.manual) {"));
ok("and the hesitation-popup conversion, which reads bb_vid",
   /if \(opts\.channel === "web" && !opts\.manual\)/.test(orders));
ok("no visitor id is borrowed from the admin's cookies",
   /let shopperVisitor = opts\.manual \? null : \(opts\.visitorId \?\? null\)/.test(orders));

// Kept, because they are about the customer and the order, not the browser.
ok("the stock lock is kept", /place_store_order/.test(orders));
ok("the shopper's timeline is kept, keyed on the phone",
   /await recordShopperOrder\(\{/.test(orders));
ok("the n8n relay is kept", /await fireOrderRelay\(/.test(orders));
ok("the loyalty award is kept", /await awardOrderSignatures\(/.test(orders));

// ---- 3: the channels ----------------------------------------------------------
for (const c of ["whatsapp", "instagram", "phone", "in_store"]) {
  ok(`${c} is a channel`, new RegExp(`"${c}"`).test(channel));
}
ok("normalizeChannel no longer collapses them to the website",
   /\(CHANNELS as string\[\]\)\.includes\(s\)/.test(channel));
ok("every channel has a label in both languages",
   /whatsapp: \{ ar: "واتساب", en: "WhatsApp" \}/.test(channel));
ok("web and app cannot be picked on a draft",
   /MANUAL_CHANNELS/.test(channel) && /channel_not_manual/.test(actions));

// ---- the paperwork ------------------------------------------------------------
ok("completing a draft is audited inside the order's transaction",
   /insert into admin_audit[\s\S]{0,200}'draft\.complete'/.test(sql));
ok("creating, editing and deleting one are audited too",
   /"draft\.create"/.test(actions) && /"draft\.edit"/.test(actions) && /"draft\.delete"/.test(actions));
ok("a deleted draft's contents survive in the audit row",
   /before_data: \{/.test(actions) && /lines: current\.data\.lines\.map/.test(actions));
ok("phones are masked in the audit summaries", /maskPhone/.test(actions));
ok("every draft action requires an admin",
   (actions.match(/await require(?:Admin|Write|AnySection|Owner)\([^)]*\)/g) ?? []).length >= 8);
ok("the tables are closed to anon and authenticated",
   /revoke all on table public\.%I from public, anon, authenticated/.test(sql));

// ---- the screens -------------------------------------------------------------
const list = read("src/app/(admin)/draft-orders/page.tsx");
const editor = read("src/app/(admin)/draft-orders/[id]/page.tsx");
const picker = read("src/components/variant-picker.tsx");

// The picker is shared rather than built into this one screen: a return, the
// order editor's "add a product" and a manual stock movement all want it.
ok("the variant picker is a shared component",
   /export function VariantPicker/.test(picker)
   && /from "@\/components\/variant-picker"/.test(editor));
ok("it shows live availability, not just existence",
   /totalAvailable\(i\)/.test(picker) && /available/.test(picker));
ok("it reads the catalogue through the cached action, with no new endpoint",
   /listInventory\(\)/.test(picker) && !/\.rpc\(/.test(picker));
ok("an untracked item is not shown as out of stock",
   /!i\.tracked/.test(picker));

// A line's two different price stories. Conflating them would tell the
// merchant she changed a price when the catalogue moved under her.
ok("the editor says when SHE overrode the price",
   /const overridden =/.test(editor) && /price overridden \(catalogue/.test(editor));
ok("and separately when the CATALOGUE moved since the line was added",
   /const catalogueMoved =/.test(editor) && /catalogue price is now/.test(editor));
ok("a line short of stock is called out before completion is attempted",
   /const isShort = k\?\.tracked && k\.available < l\.quantity;/.test(editor)
   && /Stock is only reserved when you complete/.test(editor));

ok("the totals are shown as computed, not as an input",
   /it cannot be typed/.test(editor)
   && !/onBlur=\{\(e\) => void patch\(\{ total/.test(editor));
ok("the discount asks for a reason beside the amount",
   /discountReason/.test(editor) && /the lid was dented/.test(editor));
ok("only the manual channels can be picked",
   /MANUAL_CHANNELS\.map/.test(editor) && /MANUAL_CHANNELS\.map/.test(list));

// A completed draft is a historical record: the order points at it.
ok("a completed draft cannot be edited from the screen",
   /disabled=\{completed\}/.test(editor) && /const completed = Boolean\(draft\?\.completedOrderNumber\)/.test(editor));
ok("and cannot be deleted from it either",
   /\{!completed && \(\n              <button className="btn-outline text-rose-600"/.test(editor));
ok("completion warns about short stock before asking",
   /Warning: \$\{short\.length\} line\(s\) do not have enough stock/.test(editor));
ok("a refused completion says no order was created",
   /no order was created/.test(editor));

// Both screens are pages, so Caddy must guard them - check:public-paths holds
// that, and this is the reminder of why it matters here.
ok("the route is behind the dashboard password",
   /path \/draft-orders \/draft-orders\/\*/.test(read("infra/server/Caddyfile")));
ok("and it is reachable from the sidebar",
   /"\/draft-orders"/.test(read("src/components/sidebar.tsx")));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
