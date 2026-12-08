import { deriveStatus, type Discount } from "./discounts";

/**
 * What a discount section says about the discount it was given: a title
 * ("20% off your order") and its requirements ("Minimum purchase of 500 EGP ·
 * Ends 31 Dec 2026"), the way Shopify fills them in.
 */
const money = (n: number) => `${Math.round(n).toLocaleString("en-US")} EGP`;

export function discountTitle(d: Discount): string {
  const v = d.value ?? 0;
  const off = d.valueType === "percentage" ? `${v}% off` : `${money(v)} off`;
  switch (d.discountType) {
    case "free_shipping":
      return "Free shipping";
    case "buy_x_get_y":
      return d.getIsFree ? "Buy more, get one free" : `Buy more, get ${d.getValueType === "percentage" ? `${d.getValue ?? 0}%` : money(d.getValue ?? 0)} off`;
    case "amount_off_order":
      return `${off} your order`;
    default:
      return d.appliesTo === "all" ? `${off} everything` : `${off} selected products`;
  }
}

export function discountRequirements(d: Discount): string {
  const parts: string[] = [];
  if (d.minRequirement === "minimum_amount" && d.minAmount) parts.push(`Minimum purchase of ${money(d.minAmount)}`);
  if (d.minRequirement === "minimum_quantity" && d.minQuantity) parts.push(`Minimum of ${d.minQuantity} items`);
  if (d.usageLimitOncePerCustomer) parts.push("One use per customer");
  if (d.endsAt) parts.push(`Ends ${new Date(d.endsAt).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}`);
  return parts.join(" · ");
}

/** Whether shoppers can use it now (active and inside its dates). */
export function discountLive(d: Pick<Discount, "status" | "startsAt" | "endsAt">): boolean {
  return deriveStatus(d.startsAt, d.endsAt, d.status) === "active";
}
