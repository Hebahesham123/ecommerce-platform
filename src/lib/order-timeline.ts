/**
 * Which timeline entries are rows of their own.
 *
 * `getOrderTimeline` merges three sources into one list: real rows from
 * `order_events` (comments, holds, cancels, invoices, courier notes), and
 * entries it *derives* from the order itself, from the payments ledger and
 * from the fulfillment log. A derived entry is given a prefixed id because
 * there is no row behind it — "placed this order" is the order, and a payment
 * line is a row in `order_payments`. Editing one of those from the timeline
 * would change nothing, so they stay read-only; refunds and undo-fulfillment
 * are the flows that change them.
 *
 * The screen and the server action both ask this one function, so they can
 * never disagree about which entries offer an edit. (Nothing deletes a
 * timeline entry — see the note where deleteOrderEvent used to be.)
 */
/**
 * Whether a timeline line can be corrected at all.
 *
 * Off until the dashboard has staff sign-ins (security plan 3.1/3.3). The
 * rule was always meant to be "whoever wrote it may correct it", and with no
 * sign-in there is no whoever — every edit would be anonymous and
 * indistinguishable from anyone else's. Nobody editing is the honest version
 * of that.
 *
 * Both sides read this one constant: the screen draws no pencil, and
 * updateOrderEvent refuses regardless of what the screen offers. Turning it
 * on restores both at once, and the author check goes in beside it.
 */
export const TIMELINE_EDITING_ENABLED = false;

const DERIVED = /^(placed|pay|ful|aud)-/;

export function isEditableEntry(id: string): boolean {
  return id.length > 0 && !DERIVED.test(id);
}

/**
 * The first line of an order's timeline — who brought it into being.
 *
 * For a web or app order that is the customer, and "<name> placed this order"
 * is the plain truth. For an order completed from a draft it is false twice
 * over: she never opened the shop, and a month later nobody reading the
 * timeline can tell this order from a self-service one. That matters beyond
 * tidiness — it is the record consulted when a customer disputes an order she
 * does not remember making, and it was answering that question wrongly.
 *
 * So a manual order names the draft it was built from and the member of staff
 * who completed it, and says "staff" in as many words. Until staff sign-ins
 * exist (security plan 3.3) the actor is the shared dashboard login, which can
 * perfectly well be a person's first name and read as the customer's — the
 * suffix is what stops that, and it can come out when real accounts arrive.
 *
 * Pure, and exported from here rather than written inline in the action, so a
 * test can hold it to all four cases without a database.
 */
export function placedMessage(o: {
  customerName?: string | null;
  /** The order carries a draft_order_id: staff built it, a shopper did not. */
  manual?: boolean;
  draftNumber?: string | null;
  actor?: string | null;
}): string {
  if (!o.manual) {
    return `${(o.customerName ?? "").trim() || "Customer"} placed this order`;
  }
  // The draft cannot normally be missing - store_orders.draft_order_id is a
  // restricting foreign key, so a completed draft cannot be deleted. If it
  // somehow is, the line still must not claim the customer placed the order.
  const draft = (o.draftNumber ?? "").trim();
  const who = (o.actor ?? "").trim();
  return (
    `Created${draft ? ` from draft ${draft}` : ""}` +
    ` by ${who ? `${who} (staff)` : "staff"}`
  );
}
