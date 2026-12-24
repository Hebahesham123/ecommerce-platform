// A hand-typed discount: an amount, or a percentage.
//
// The one that can cost money is the percentage, and it can cost it two ways.
// If the EGP were stored as the answer, 10% of a 500 basket would stay "50"
// after another 500 was added, and the shop would eat the difference the other
// way round when a line came off. And if the preview here disagreed with what
// the database saves, the merchant would agree one figure with a customer on
// WhatsApp and charge another.
//
// So the arithmetic is written twice on purpose - src/lib/discount.ts for the
// preview, draft_discount_amount in 0079 for the save - and the first half of
// this file pins down the behaviour both have to share, down to the rounding.
import fs from "fs";
import path from "path";
import ts from "typescript";
import { fileURLToPath, pathToFileURL } from "url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
// Normalised on the way in: git checks these files out with CRLF on Windows,
// and an assertion matching across a line break must not depend on that.
const read = (p) =>
  fs.readFileSync(path.join(ROOT, p), "utf8").split("\r\n").join("\n");

// discount.ts imports nothing, so node runs the real module.
const {
  discountAmountFrom, discountOf, clampDiscountValue,
  normalizeDiscountType, isDiscountType, describeDiscount, DISCOUNT_TYPES,
} = await import(pathToFileURL(path.join(ROOT, "src/lib/discount.ts")).href);

// order-edit.ts imports it, which a data: URL cannot resolve, so both go in a
// temp dir with the alias pointed at the neighbour.
const compile = (rel) =>
  ts.transpileModule(
    read(rel).replace(/from\s+"@\/lib\/([a-z0-9-]+)"/g, (_m, n) => `from "./${n}.mjs"`),
    { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } },
  ).outputText;

const tmp = path.join(ROOT, "node_modules", ".cache", "discount-check");
fs.mkdirSync(tmp, { recursive: true });
fs.writeFileSync(path.join(tmp, "discount.mjs"), compile("src/lib/discount.ts"));
fs.writeFileSync(path.join(tmp, "order-edit.mjs"), compile("src/lib/order-edit.ts"));
const { editedTotals } = await import(pathToFileURL(path.join(tmp, "order-edit.mjs")).href);

let pass = 0, fail = 0;
const is = (name, got, want) => {
  if (JSON.stringify(got) === JSON.stringify(want)) { pass++; console.log("  ok   " + name); }
  else { fail++; console.log(`  FAIL ${name}\n         got  ${JSON.stringify(got)}\n         want ${JSON.stringify(want)}`); }
};
const ok = (name, cond, extra = "") => {
  if (cond) { pass++; console.log("  ok   " + name); }
  else { fail++; console.log("  FAIL " + name + (extra ? "  -> " + extra : "")); }
};

console.log("\nwhat a discount comes to\n");

is("10% of 500 is 50", discountAmountFrom("percentage", 10, 500), 50);
is("an amount is itself, whatever the basket", discountAmountFrom("fixed_amount", 75, 500), 75);
is("0% is nothing", discountAmountFrom("percentage", 0, 500), 0);
is("100% is the lot", discountAmountFrom("percentage", 100, 500), 500);
// The self-test in 0079 asserts exactly this pair, so the two sides agree on
// a case a merchant will hit on their first percentage.
is("10% of 1000 is 100", discountAmountFrom("percentage", 10, 1000), 100);
is("a percentage of nothing is nothing", discountAmountFrom("percentage", 10, 0), 0);

// Mirrors `least(greatest(coalesce(p_value,0),0),100)` in the SQL.
is("over 100% is treated as 100", discountAmountFrom("percentage", 150, 500), 500);
is("a negative percentage is nothing", discountAmountFrom("percentage", -5, 500), 0);
is("a negative amount is nothing", discountAmountFrom("fixed_amount", -5, 500), 0);
is("rubbish is nothing", discountAmountFrom("percentage", NaN, 500), 0);
is("a negative subtotal is not a credit", discountAmountFrom("percentage", 10, -500), 0);

// round(..., 2) in SQL, the same grid here. 12.5% of 333.33 is 41.66625.
is("the piastre is the floor, rounded not truncated",
   discountAmountFrom("percentage", 12.5, 333.33), 41.67);
is("a third of a pound does not drift",
   discountAmountFrom("percentage", 33.33, 300), 99.99);
// The column is numeric(12,2) whichever kind it came from, so an amount has
// to land on the same grid as a percentage. Only the percentage cases above
// used to say so, which let a mutation drop the rounding from the amount
// branch alone and pass.
is("an amount is rounded to the piastre too",
   discountAmountFrom("fixed_amount", 10.555, 500), 10.56);
is("…including through the pair the screens carry",
   discountOf({ type: "fixed_amount", value: 0.125 }, 500), 0.13);

is("discountOf takes the pair the screens carry",
   discountOf({ type: "percentage", value: 20 }, 250), 50);

console.log("\nwhat may be stored\n");

// Mirrors the CHECK constraints in 0079.
is("a percentage stops at 100", clampDiscountValue("percentage", 150), 100);
is("an amount has no ceiling", clampDiscountValue("fixed_amount", 99999), 99999);
is("neither may be negative", clampDiscountValue("percentage", -1), 0);
is("…nor an amount", clampDiscountValue("fixed_amount", -1), 0);

is("a known kind is kept", normalizeDiscountType("percentage"), "percentage");
// A database from before 0079 has no column at all, and the default is an
// amount - so null, undefined and nonsense all have to read as one.
is("a missing kind is an amount", normalizeDiscountType(null), "fixed_amount");
is("…and so is undefined", normalizeDiscountType(undefined), "fixed_amount");
is("…and so is nonsense", normalizeDiscountType("buy_x_get_y"), "fixed_amount");
is("the kinds are the two the CHECK allows", [...DISCOUNT_TYPES], ["fixed_amount", "percentage"]);
ok("and the guard agrees with them", DISCOUNT_TYPES.every(isDiscountType) && !isDiscountType("half"));

// The audit used to say `discount 500 -> 10`, which now has two opposite
// readings. This is the one that cannot be misread.
is("an amount reads as a number", describeDiscount("fixed_amount", 500), "500");
is("a percentage says so", describeDiscount("percentage", 10), "10%");

console.log("\nthe edited order's total\n");

const lines = (...pairs) => pairs.map(([price, quantity]) => ({ price, quantity }));

is("a percentage comes off the goods, not the shipping",
   editedTotals({ lines: lines([100, 3]), discount: { type: "percentage", value: 10 }, shipping: 50, fees: 20 }),
   { subtotal: 300, discount: 30, total: 340 });
// The whole reason a percentage is not stored as its EGP: change the lines
// and the figure has to move.
is("…and it follows the lines",
   editedTotals({ lines: lines([100, 6]), discount: { type: "percentage", value: 10 }, shipping: 50, fees: 20 }),
   { subtotal: 600, discount: 60, total: 610 });
is("an amount does not follow the lines",
   editedTotals({ lines: lines([100, 6]), discount: { type: "fixed_amount", value: 30 }, shipping: 50, fees: 20 }),
   { subtotal: 600, discount: 30, total: 640 });
is("100% leaves the shipping and the fee to pay",
   editedTotals({ lines: lines([100, 2]), discount: { type: "percentage", value: 100 }, shipping: 50, fees: 20 }),
   { subtotal: 200, discount: 200, total: 70 });
is("an amount over the basket is still capped at the goods",
   editedTotals({ lines: lines([100, 1]), discount: { type: "fixed_amount", value: 999 }, shipping: 50, fees: 0 }),
   { subtotal: 100, discount: 100, total: 50 });
// Every existing caller passes a bare number; that must keep meaning EGP.
is("a plain number is still the EGP",
   editedTotals({ lines: lines([100, 3]), discount: 50, shipping: 50, fees: 0 }),
   { subtotal: 300, discount: 50, total: 300 });

console.log("\nthe migration\n");

const mig = read("supabase/migrations/0079_draft_discount_percentage.sql");

ok("it runs as one transaction", /^begin;$/m.test(mig) && /^commit;$/m.test(mig));
ok("the draft keeps the kind and what was typed",
   /add column if not exists discount_type\s+text\s+not null default 'fixed_amount'/.test(mig)
   && /add column if not exists discount_value numeric\(12,2\) not null default 0/.test(mig));
ok("only the two kinds are allowed",
   /check \(discount_type in \('fixed_amount', 'percentage'\)\)/.test(mig));
ok("a percentage over 100 is refused by the database, not just the screen",
   /check \(discount_value >= 0 and \(discount_type <> 'percentage' or discount_value <= 100\)\)/.test(mig));
ok("the EGP is derived by one function",
   /create or replace function public\.draft_discount_amount\(p_type text, p_value numeric, p_subtotal numeric\)/.test(mig));
// Both sides have to call it, or a percentage would be right when the
// discount changes and stale when a line does.
ok("…called when the draft changes",
   /new\.discount_amount := public\.draft_discount_amount\(new\.discount_type, new\.discount_value, v_sub\);/.test(mig));
ok("…and when a line changes",
   /set subtotal\s+= v_sub,\n\s*discount_amount = public\.draft_discount_amount\(d\.discount_type, d\.discount_value, v_sub\)/.test(mig));
ok("drafts written before it keep the amount they had",
   /update public\.draft_orders\n\s*set discount_value = discount_amount/.test(mig));
ok("and code that only knows discount_amount still works",
   /if new\.discount_type = 'fixed_amount' then/.test(mig));

ok("it tests itself", /self-test FAILED/.test(mig));
ok("…that a percentage follows the lines",
   /a percentage discount did not follow the lines/.test(mig));
ok("…that an amount does not",
   /a fixed discount moved with the lines/.test(mig));
ok("…that over 100% is refused",
   /a discount over 100%% was accepted/.test(mig));
ok("…and that the derived EGP cannot be typed over",
   /the EGP of a percentage could be typed over/.test(mig));

console.log("\nthe draft order's action\n");

const actions = read("src/app/(admin)/draft-orders/actions.ts");

ok("updateDraftOrder is behind the guard",
   /export async function updateDraftOrder\([\s\S]{0,600}?await require(?:Admin|Write|AnySection|Owner)\([^)]*\)/.test(actions));
// The EGP is the trigger's to compute. A caller that could still set it
// could put any number on the draft and the percentage would be a lie.
ok("the derived EGP is no longer settable from outside",
   !/row\.discount_amount = /.test(actions));
ok("the kind and the value are written together",
   /row\.discount_type = type;\n\s*row\.discount_value = clampDiscountValue\(type, value\);/.test(actions));
ok("a percentage over 100 is refused before the write",
   /if \(type === "percentage" && value > 100\) return \{ ok: false, error: "discount_over_100" \};/.test(actions));
ok("a negative value is refused",
   /if \(!\(value >= 0\)\) return \{ ok: false, error: "discount_cannot_be_negative" \};/.test(actions));
ok("the audit says which kind it was, both sides of the change",
   /describeDiscount\(normalizeDiscountType\(b\.discount_type\), num\(b\.discount_value\)\)/.test(actions)
   && /describeDiscount\(normalizeDiscountType\(row\.discount_type\), num\(row\.discount_value\)\)/.test(actions));
ok("a draft read from a database without the columns still loads",
   /r\.discount_value === undefined \|\| r\.discount_value === null/.test(actions));

console.log("\nboth screens, the same way round\n");

const draftPage = read("src/app/(admin)/draft-orders/[id]/page.tsx");
const orderPage = read("src/app/(admin)/orders/order-detail-page.tsx");

for (const [name, page] of [["the draft order", draftPage], ["the order editor", orderPage]]) {
  ok(`${name} asks which kind first`,
     /<option value="fixed_amount">/.test(page) && /<option value="percentage">/.test(page));
  // Carrying 500 into a percentage would clamp to 100% and give the order
  // away. Both screens start the new kind empty instead.
  ok(`${name} does not carry the old number into the new kind`,
     /discountValue: 0/.test(page) || /setDiscount\(0\);/.test(page));
  ok(`${name} caps the box at 100 on a percentage`,
     /=== "percentage" \? 100 : undefined/.test(page));
}

ok("the draft sends the kind with the value, so the CHECK cannot refuse half of it",
   /discountType: draft\.discountType,\n\s*discountValue: Number\(e\.target\.value\),/.test(draftPage));
ok("the draft shows what a percentage comes to",
   /draft\.discountType === "percentage" && \(/.test(draftPage));

ok("the editor previews with the shared rule rather than its own",
   /discount: \{ type: discountType, value: discount \},/.test(orderPage));
// order_edit takes a number, so the percentage is resolved before saving -
// and `capped` is what editedTotals worked out, not what was typed.
ok("…and saves the EGP that preview arrived at",
   /discount: capped,/.test(orderPage));
ok("the editor names the percentage next to the figure it produced",
   /\$\{ar \? "الخصم" : "Discount"\} · \$\{discount\}%/.test(orderPage));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
