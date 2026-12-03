/**
 * Fulfillment cards: the rules the order page and the database both follow.
 *
 * Import-free on purpose, so scripts/check-fulfillment.mjs can run these
 * functions for real instead of re-stating them. Two of them mirror SQL and
 * say so, because a rule written twice is a rule that drifts:
 *
 *   • fulfillmentState  mirrors order_recompute_fulfillment (0028)
 *   • courierSpeaksFor  mirrors the guard in order_fulfillment_mark_delivered
 *
 * The screen asks these before it draws a button; the database asks the same
 * question again before it writes. The screen can be wrong without being
 * dangerous.
 */

export type FulfillLine = { quantity: number; fulfilledQuantity: number };

const int = (v: number | null | undefined): number => Math.max(0, Math.trunc(Number(v) || 0));

/** Units of this line still to go out. */
export function remainingOf(line: FulfillLine): number {
  return Math.max(0, int(line.quantity) - int(line.fulfilledQuantity));
}

/** Units still to go out across the whole order. */
export function remainingTotal(lines: readonly FulfillLine[]): number {
  return lines.reduce((sum, li) => sum + remainingOf(li), 0);
}

/**
 * The header badge. A deliberate mirror of order_recompute_fulfillment: it
 * sums the raw columns, so a line that somehow carries more fulfilled than
 * ordered reads as fulfilled here too, rather than the page and the database
 * disagreeing about the same order.
 */
export function fulfillmentState(
  lines: readonly FulfillLine[],
): "unfulfilled" | "partial" | "fulfilled" {
  const ordered = lines.reduce((sum, li) => sum + int(li.quantity), 0);
  const fulfilled = lines.reduce((sum, li) => sum + int(li.fulfilledQuantity), 0);
  if (ordered === 0 || fulfilled === 0) return "unfulfilled";
  if (fulfilled >= ordered) return "fulfilled";
  return "partial";
}

/**
 * What a fulfillment is called: `#33-F1`, `#33-F2`. The number is stored on
 * the row, not counted from the list, so undoing F1 leaves F2 called F2 and
 * the name in a WhatsApp message still points at the same shipment.
 */
export function fulfillmentName(orderNumber: string, sequence: number | null | undefined): string {
  const seq = Math.trunc(Number(sequence) || 0);
  const base = `#${String(orderNumber ?? "").replace(/^#/, "")}`;
  return seq > 0 ? `${base}-F${seq}` : base;
}

/**
 * Whether the courier system can be said to speak for one fulfillment.
 *
 * courier_shipments.order_id is UNIQUE (0045): the shop runs its own couriers
 * and tracks ONE shipment per order, with no fulfillment_id on it. So:
 *
 *   • one fulfillment + a shipment  → the shipment is unambiguously its own,
 *     and "delivered" comes from the courier's report.
 *   • two fulfillments + one shipment → the shipment covers the order, and
 *     nothing in the data says which box it was. Showing it on both cards
 *     would be a guess, so neither card claims it.
 *   • no shipment (collected from the shop) → nobody will ever report on it,
 *     which is the one case the manual button exists for.
 */
export function courierSpeaksFor(opts: { hasShipment: boolean; liveFulfillments: number }): boolean {
  return Boolean(opts.hasShipment) && Math.trunc(Number(opts.liveFulfillments) || 0) === 1;
}

/**
 * Whether to offer "Mark as delivered" on a card. Only where the courier
 * cannot answer for it, and never twice.
 */
export function canMarkDelivered(
  fulfillment: { deliveredAt?: string | null },
  opts: { hasShipment: boolean; liveFulfillments: number },
): boolean {
  if (fulfillment.deliveredAt) return false;
  return !courierSpeaksFor(opts);
}
