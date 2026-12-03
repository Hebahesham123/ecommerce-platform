/**
 * A discount somebody typed in: an amount in EGP, or a percentage of the goods.
 *
 * Shopify's "Add discount" asks which kind first, and the difference is not
 * cosmetic. An amount is a decision — 50 off, whatever happens next. A
 * percentage is a rule, and it has to be re-applied every time the lines move:
 * if 10% of a 500 basket were stored as "50", adding another 500 would leave
 * the customer with 10% of yesterday's order.
 *
 * So a percentage is kept as what was typed and the EGP is derived, never
 * stored as the answer. `discountAmountFrom` is the derivation, and it is a
 * deliberate mirror of `draft_discount_amount` in migration 0079 — the same
 * arithmetic has to run in the browser to preview a total and in the database
 * to save one, and a preview that disagrees with what is saved is worse than
 * no preview.
 *
 * Import-free on purpose, so scripts/check-discount.mjs runs these functions
 * rather than a copy of them.
 */

export type DiscountType = "fixed_amount" | "percentage";

/** What the merchant typed, and which kind it is. */
export type DiscountInput = { type: DiscountType; value: number };

export const DISCOUNT_TYPES: readonly DiscountType[] = ["fixed_amount", "percentage"];

/** Money is stored as numeric(12,2); keep every preview on the same grid. */
const round2 = (v: number) => Math.round((v + Number.EPSILON) * 100) / 100;

export function isDiscountType(v: unknown): v is DiscountType {
  return v === "fixed_amount" || v === "percentage";
}

/**
 * Anything unrecognised is an amount. The column defaults to `fixed_amount`
 * and every draft written before 0079 is one, so this is also what a row read
 * from an older database says.
 */
export function normalizeDiscountType(v: unknown): DiscountType {
  return isDiscountType(v) ? v : "fixed_amount";
}

/**
 * What may be stored in `discount_value`, matching the CHECK constraints in
 * 0079: never negative, and a percentage never above 100 — more than 100%
 * would be a negative subtotal wearing a disguise.
 */
export function clampDiscountValue(type: DiscountType, value: number): number {
  const v = Math.max(0, Number(value) || 0);
  return normalizeDiscountType(type) === "percentage" ? round2(Math.min(v, 100)) : round2(v);
}

/**
 * The EGP a discount comes to against a given subtotal.
 *
 * Mirrors `public.draft_discount_amount(p_type, p_value, p_subtotal)` in 0079,
 * including what it does NOT do: a fixed amount is not capped at the subtotal
 * here. The cap belongs to whoever is building a total — `editedTotals` for an
 * order, and the `greatest(0, …)` floor in the draft trigger — because a draft
 * is allowed to carry "100 off" while its lines are still being assembled.
 */
export function discountAmountFrom(
  type: DiscountType,
  value: number,
  subtotal: number,
): number {
  const v = Math.max(0, Number(value) || 0);
  const sub = Math.max(0, Number(subtotal) || 0);
  if (normalizeDiscountType(type) === "percentage") {
    return round2((sub * Math.min(v, 100)) / 100);
  }
  return round2(v);
}

/** The same thing for a `DiscountInput`, which is how the screens carry it. */
export function discountOf(input: DiscountInput, subtotal: number): number {
  return discountAmountFrom(input.type, input.value, subtotal);
}

/** The label on the kind selector. */
export function discountTypeLabel(type: DiscountType, ar: boolean): string {
  return normalizeDiscountType(type) === "percentage"
    ? ar ? "نسبة %" : "Percentage"
    : ar ? "مبلغ (جنيه)" : "Amount (EGP)";
}

/**
 * The discount in one token, for an audit line: `10%` or `500`.
 *
 * Not cosmetic. The audit used to record `discount 500 -> 10`, which after
 * this change could mean either a cut from 500 to 10 or a switch from 500 off
 * to 10 percent — opposite directions, and the second is bigger on any basket
 * over 5,000. `discount 500 -> 10%` cannot be read the wrong way.
 */
export function describeDiscount(type: DiscountType, value: number): string {
  const v = clampDiscountValue(type, value);
  return normalizeDiscountType(type) === "percentage" ? `${v}%` : String(v);
}
