/**
 * Which timeline entries are rows of their own.
 *
 * `getOrderTimeline` merges real rows from `order_events` with two kinds of
 * entry it *derives*: the order's own first line, and the payments ledger. A
 * derived entry is given a prefixed id because there is no row behind it —
 * "placed this order" is the order, and a payment line is a row in
 * `order_payments`. Editing one of those from the timeline would change
 * nothing, so they stay read-only.
 *
 * The fulfillment log used to be derived here too, and that was the bug
 * migration 0080 exists to fix: the line describing a fulfillment WAS the
 * fulfillment, so undoing one deleted the record that it had ever happened.
 * Since 0080, order_fulfill, order_unfulfill and the delivered mark each write
 * their own row, in the same transaction, hung off the ORDER rather than off
 * the fulfillment — so there is nothing for the undo to take away. The `ful-`
 * branch is still in getOrderTimeline for an install that has not applied 0080
 * yet, and is skipped once the row exists.
 *
 * The screen and the server action both ask this one function, so they can
 * never disagree about which entries offer an edit. (Nothing deletes a
 * timeline entry — since 0080 that is true of the database too, by trigger,
 * not only of the code. See the note where deleteOrderEvent used to be.)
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

const DERIVED = /^(placed|pay|ful)-/;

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

/**
 * Which kinds of line a person may correct.
 *
 * `isEditableEntry` above answers "is there a row behind this at all", which
 * is not the same question. Since 0080 the fulfilled / unfulfilled / delivered
 * lines ARE rows of their own — written by the database inside the same
 * transaction as the thing they record — so the id test alone would start
 * offering a pencil on them the day TIMELINE_EDITING_ENABLED goes true.
 *
 * A machine-written line is not someone's wording to correct; it is what
 * happened. Only a comment is typed by a person, so only a comment is theirs
 * to fix.
 */
const EDITABLE_TYPES = new Set(["comment"]);

export function isEditableType(type: string | null | undefined): boolean {
  return EDITABLE_TYPES.has((type ?? "").trim());
}

/**
 * The line for a change of tags.
 *
 * Tags are how orders get found later ("gift", "fragile", "call before"), and
 * until now changing them left no trace at all — the order simply had
 * different tags than it did yesterday, with nothing to say who changed them
 * or when. Both sides are named because the interesting part of a tag change
 * is usually what came off.
 */
export function tagsMessage(before: string[], after: string[]): string {
  const list = (t: string[]) => (t.length ? t.join(", ") : "none");
  return `Tags: ${list(before)} → ${list(after)}`;
}

/**
 * The line for a return taken in from the order screen.
 *
 * An exchange already writes its own (migration 0071, inside the transaction
 * that rewrites the order's lines), so this is for the plain return: items
 * came back, and some money may have gone with them.
 */
export function returnMessage(o: {
  reference: string;
  items: number;
  refunded?: number;
  restocked?: boolean;
}): string {
  const items = Math.max(0, Math.trunc(Number(o.items) || 0));
  const refunded = Math.max(0, Number(o.refunded) || 0);
  return (
    `Return ${o.reference} · ${items} item${items === 1 ? "" : "s"} sent back` +
    (refunded > 0 ? ` · ${refunded} refunded` : "") +
    (o.restocked === false ? " · not restocked" : "")
  );
}

/**
 * The line for a courier's own report.
 *
 * Delivery is the single most consequential thing that happens to an order,
 * and it is not the dashboard that says so — it comes from the courier
 * (migration 0078's `courier_reports_delivery` guard exists to keep it that
 * way). submitMyReport wrote the status onto the shipment and a row into the
 * courier log, and the order's own history said nothing at all: the one place
 * anyone looks to find out what happened to an order was silent about the
 * thing that happened to it.
 *
 * A re-submitted report is another line rather than a correction of the first.
 * That is the point of a record: the courier saying "failed" at six and
 * "delivered" at eight is two facts, and which came first matters.
 */
export function courierReportMessage(o: {
  courier?: string | null;
  status: string;
  cash?: number;
  method?: string | null;
  note?: string | null;
}): string {
  const who = (o.courier ?? "").trim();
  const status = (o.status ?? "").trim().replace(/_/g, " ") || "no status";
  const cash = Math.max(0, Number(o.cash) || 0);
  const method = (o.method ?? "").trim();
  const note = (o.note ?? "").trim();
  return (
    `Courier ${who || "report"}${who ? " reported" : ":"} ${status}` +
    (cash > 0 ? ` · ${cash} collected${method ? ` (${method})` : ""}` : "") +
    (note ? ` · ${note}` : "")
  );
}
