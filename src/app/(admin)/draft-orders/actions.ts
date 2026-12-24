"use server";

import { revalidatePath } from "next/cache";
import { getServerSupabase, isSupabaseConfigured } from "@/lib/supabase/server";
import { requireAdmin, requireWrite } from "@/lib/admin-guard";
import { placeOrderCore } from "@/lib/orders";
import { normalizeChannel, MANUAL_CHANNELS, type Channel } from "@/lib/channel";
import { normalizePhone } from "@/lib/phone";
import { maskPhone } from "@/lib/mask";
import {
  normalizeDiscountType,
  clampDiscountValue,
  describeDiscount,
  type DiscountType,
} from "@/lib/discount";

export type ActionResult<T = void> =
  | { ok: true; data: T }
  | { ok: false; error: string };

export type DraftLine = {
  id: string;
  itemId: string | null;
  productName: string;
  variantTitle: string | null;
  sku: string | null;
  imageUrl: string | null;
  unitPrice: number;
  /** What the catalogue said when the line was added, if it is still known. */
  cataloguePrice: number | null;
  quantity: number;
};

export type DraftOrder = {
  id: string;
  draftNumber: string;
  customerName: string;
  phone: string;
  email: string;
  governorate: string;
  city: string;
  address: string;
  note: string;
  channel: Channel;
  paymentMethod: string | null;
  /** The EGP it comes to. Derived in the database, never typed. */
  discountAmount: number;
  /** Which kind the merchant chose, and what they typed. */
  discountType: DiscountType;
  discountValue: number;
  discountReason: string | null;
  shipping: number;
  subtotal: number;
  total: number;
  /** Derived: an order pointing at this draft IS completion. */
  completedOrderNumber: string | null;
  createdBy: string | null;
  createdAt: string;
  lines: DraftLine[];
};

type Row = Record<string, unknown>;
const num = (v: unknown): number => Number(v ?? 0);
const str = (v: unknown): string => (v == null ? "" : String(v));
const orNull = (v: unknown): string | null => (v == null ? null : String(v));

function toLine(r: Row): DraftLine {
  return {
    id: str(r.id),
    itemId: orNull(r.item_id),
    productName: str(r.product_name),
    variantTitle: orNull(r.variant_title),
    sku: orNull(r.sku),
    imageUrl: orNull(r.image_url),
    unitPrice: num(r.unit_price),
    cataloguePrice: r.catalogue_price == null ? null : num(r.catalogue_price),
    quantity: num(r.quantity),
  };
}

function toDraft(r: Row): DraftOrder {
  const orders = Array.isArray(r.store_orders) ? (r.store_orders as Row[]) : [];
  return {
    id: str(r.id),
    draftNumber: str(r.draft_number),
    customerName: str(r.customer_name),
    phone: str(r.phone),
    email: str(r.email),
    governorate: str(r.governorate),
    city: str(r.city),
    address: str(r.address),
    note: str(r.note),
    channel: normalizeChannel(r.channel),
    paymentMethod: orNull(r.payment_method),
    discountAmount: num(r.discount_amount),
    // A database from before 0079 has neither column; both read as an
    // amount of whatever discount_amount already said.
    discountType: normalizeDiscountType(r.discount_type),
    discountValue: r.discount_value === undefined || r.discount_value === null
      ? num(r.discount_amount)
      : num(r.discount_value),
    discountReason: orNull(r.discount_reason),
    shipping: num(r.shipping),
    subtotal: num(r.subtotal),
    total: num(r.total),
    // Derived rather than stored: a column saying "completed" is a second
    // truth, and the bug it produces is a draft that can be completed twice.
    completedOrderNumber: orders.length ? str(orders[0].order_number) : null,
    createdBy: orNull(r.created_by),
    createdAt: str(r.created_at),
    lines: (Array.isArray(r.draft_order_items) ? (r.draft_order_items as Row[]) : [])
      .map(toLine)
      .sort((a, b) => a.productName.localeCompare(b.productName)),
  };
}

const SELECT =
  "*, draft_order_items(*), store_orders!store_orders_draft_order_id_fkey(order_number)";

/** Write an audit row for something that is not money. */
async function note(
  actor: string,
  action: string,
  subject: string,
  summary: string,
  meta: Row = {},
): Promise<void> {
  try {
    await getServerSupabase()
      .from("admin_audit")
      .insert({ actor, action, subject, summary, meta });
  } catch {
    // A draft edit is not money. Losing its audit row must not lose the edit;
    // the completion audit, which IS money, is written by the database inside
    // the order's own transaction.
  }
}

// =============================================================================
// Reading
// =============================================================================
export async function listDraftOrders(): Promise<ActionResult<DraftOrder[]>> {
  await requireAdmin("orders");
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
  try {
    const { data, error } = await getServerSupabase()
      .from("draft_orders")
      .select(SELECT)
      .order("created_at", { ascending: false })
      .limit(300);
    if (error) return { ok: false, error: error.message };
    return { ok: true, data: (data ?? []).map((r) => toDraft(r as Row)) };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

export async function getDraftOrder(id: string): Promise<ActionResult<DraftOrder>> {
  await requireAdmin("orders");
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
  try {
    const { data, error } = await getServerSupabase()
      .from("draft_orders")
      .select(SELECT)
      .eq("id", id)
      .maybeSingle();
    if (error) return { ok: false, error: error.message };
    if (!data) return { ok: false, error: "draft_not_found" };
    return { ok: true, data: toDraft(data as Row) };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

// =============================================================================
// Building one
// =============================================================================
export async function createDraftOrder(input: {
  channel?: Channel;
  customerName?: string;
  phone?: string;
}): Promise<ActionResult<{ id: string; draftNumber: string }>> {
  const actor = await requireWrite("orders");
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
  const channel = input.channel && MANUAL_CHANNELS.includes(input.channel)
    ? input.channel
    : "whatsapp";
  try {
    const { data, error } = await getServerSupabase()
      .from("draft_orders")
      .insert({
        channel,
        customer_name: input.customerName?.trim() || null,
        phone: input.phone ? normalizePhone(input.phone) : null,
        created_by: actor,
      })
      .select("id, draft_number")
      .single();
    if (error) return { ok: false, error: error.message };
    const row = data as Row;
    await note(actor, "draft.create", str(row.draft_number),
      `started draft ${str(row.draft_number)} from ${channel}`,
      { draft_order_id: str(row.id), channel });
    revalidatePath("/draft-orders");
    return { ok: true, data: { id: str(row.id), draftNumber: str(row.draft_number) } };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

/**
 * The customer, the channel, the note, the discount, the shipping.
 *
 * Totals are not here and cannot be: the triggers in 0076 compute subtotal and
 * total from the lines on every write, so there is no field for a caller to
 * put a number in.
 */
export async function updateDraftOrder(
  id: string,
  patch: {
    customerName?: string;
    phone?: string;
    email?: string;
    governorate?: string;
    city?: string;
    address?: string;
    note?: string;
    channel?: Channel;
    paymentMethod?: string | null;
    discountType?: DiscountType;
    discountValue?: number;
    discountReason?: string | null;
    shipping?: number;
  },
): Promise<ActionResult> {
  const actor = await requireWrite("orders");
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };

  const row: Row = {};
  if (patch.customerName !== undefined) row.customer_name = patch.customerName.trim() || null;
  if (patch.phone !== undefined) row.phone = patch.phone ? normalizePhone(patch.phone) : null;
  if (patch.email !== undefined) row.email = patch.email.trim() || null;
  if (patch.governorate !== undefined) row.governorate = patch.governorate.trim() || null;
  if (patch.city !== undefined) row.city = patch.city.trim() || null;
  if (patch.address !== undefined) row.address = patch.address.trim() || null;
  if (patch.note !== undefined) row.note = patch.note.trim() || null;
  if (patch.paymentMethod !== undefined) row.payment_method = patch.paymentMethod || null;
  if (patch.channel !== undefined) {
    if (!MANUAL_CHANNELS.includes(patch.channel)) return { ok: false, error: "channel_not_manual" };
    row.channel = patch.channel;
  }
  // The EGP is derived by the trigger in 0079, so there is nothing to set:
  // a caller sends the kind and the number that was typed. Sending them
  // together matters — the CHECK refuses a value over 100 on a percentage,
  // so switching from "500 off" to a percentage has to move both at once.
  if (patch.discountType !== undefined || patch.discountValue !== undefined) {
    const type = normalizeDiscountType(patch.discountType ?? "fixed_amount");
    const value = Number(patch.discountValue ?? 0);
    if (!(value >= 0)) return { ok: false, error: "discount_cannot_be_negative" };
    if (type === "percentage" && value > 100) return { ok: false, error: "discount_over_100" };
    row.discount_type = type;
    row.discount_value = clampDiscountValue(type, value);
  }
  if (patch.discountReason !== undefined) row.discount_reason = patch.discountReason || null;
  if (patch.shipping !== undefined) {
    if (!(Number(patch.shipping) >= 0)) return { ok: false, error: "shipping_cannot_be_negative" };
    row.shipping = Number(patch.shipping);
  }
  if (!Object.keys(row).length) return { ok: true, data: undefined };

  try {
    const supabase = getServerSupabase();
    const { data: before } = await supabase
      .from("draft_orders")
      .select("draft_number, discount_amount, discount_type, discount_value, shipping, channel, phone")
      .eq("id", id)
      .maybeSingle();
    if (!before) return { ok: false, error: "draft_not_found" };

    const { error } = await supabase.from("draft_orders").update(row).eq("id", id);
    if (error) return { ok: false, error: error.message };

    // What moved, not a dump of the row, and the phone masked.
    const moved: string[] = [];
    const b = before as Row;
    if (row.discount_value !== undefined) {
      const was = describeDiscount(normalizeDiscountType(b.discount_type), num(b.discount_value));
      const now = describeDiscount(normalizeDiscountType(row.discount_type), num(row.discount_value));
      if (was !== now) moved.push(`discount ${was} -> ${now}`);
    }
    if (row.shipping !== undefined && num(row.shipping) !== num(b.shipping)) {
      moved.push(`shipping ${num(b.shipping)} -> ${num(row.shipping)}`);
    }
    if (row.channel !== undefined && row.channel !== b.channel) {
      moved.push(`channel ${str(b.channel)} -> ${str(row.channel)}`);
    }
    if (row.phone !== undefined && str(row.phone) !== str(b.phone)) {
      moved.push(`phone ${maskPhone(str(b.phone))} -> ${maskPhone(str(row.phone))}`);
    }
    const others = Object.keys(row).filter(
      (k) => !["discount_type", "discount_value", "shipping", "channel", "phone"].includes(k),
    );
    if (others.length) moved.push(others.join(", ") + " edited");

    await note(actor, "draft.edit", str(b.draft_number),
      `edited draft ${str(b.draft_number)}: ${moved.join("; ") || "no change"}`,
      { draft_order_id: id });

    revalidatePath("/draft-orders");
    return { ok: true, data: undefined };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

/**
 * Add or change a line.
 *
 * The catalogue price is recorded beside the charged one, so the draft can say
 * "this was 250 when you added it" without guessing which number was
 * deliberate — and so an override is visible in the audit rather than inferred
 * from a total that does not add up.
 */
export async function setDraftLine(
  draftId: string,
  input: {
    lineId?: string;
    itemId?: string | null;
    productName?: string;
    variantTitle?: string | null;
    sku?: string | null;
    imageUrl?: string | null;
    unitPrice?: number;
    quantity?: number;
  },
): Promise<ActionResult<{ lineId: string }>> {
  const actor = await requireWrite("orders");
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };

  const price = input.unitPrice === undefined ? undefined : Number(input.unitPrice);
  if (price !== undefined && !(price >= 0)) {
    return { ok: false, error: "price_cannot_be_negative" };
  }
  const qty = input.quantity === undefined ? undefined : Math.round(Number(input.quantity));
  if (qty !== undefined && !(qty > 0)) return { ok: false, error: "quantity_must_be_positive" };

  try {
    const supabase = getServerSupabase();
    const { data: draft } = await supabase
      .from("draft_orders")
      .select("draft_number")
      .eq("id", draftId)
      .maybeSingle();
    if (!draft) return { ok: false, error: "draft_not_found" };

    // What the catalogue says right now, for the "price changed" note and so a
    // line added by id does not need its name typed.
    let cataloguePrice: number | null = null;
    let fromCatalogue: Row | null = null;
    if (input.itemId) {
      const { data } = await supabase
        .from("inventory_items")
        .select("product_name, variant_title, sku, image_url, price")
        .eq("id", input.itemId)
        .maybeSingle();
      fromCatalogue = (data ?? null) as Row | null;
      if (fromCatalogue) cataloguePrice = num(fromCatalogue.price);
    }

    if (input.lineId) {
      const row: Row = {};
      if (price !== undefined) row.unit_price = price;
      if (qty !== undefined) row.quantity = qty;
      const { data: beforeLine } = await supabase
        .from("draft_order_items")
        .select("product_name, unit_price, catalogue_price, quantity")
        .eq("id", input.lineId)
        .maybeSingle();
      const { error } = await supabase
        .from("draft_order_items")
        .update(row)
        .eq("id", input.lineId)
        .eq("draft_id", draftId);
      if (error) return { ok: false, error: error.message };

      const bl = (beforeLine ?? {}) as Row;
      const overrode =
        price !== undefined && bl.catalogue_price != null && price !== num(bl.catalogue_price);
      await note(actor, "draft.edit", str((draft as Row).draft_number),
        `changed ${str(bl.product_name)} on draft ${str((draft as Row).draft_number)}: ` +
          [
            price !== undefined && price !== num(bl.unit_price)
              ? `price ${num(bl.unit_price)} -> ${price}` +
                (overrode ? ` (catalogue ${num(bl.catalogue_price)})` : "")
              : null,
            qty !== undefined && qty !== num(bl.quantity)
              ? `quantity ${num(bl.quantity)} -> ${qty}`
              : null,
          ]
            .filter(Boolean)
            .join("; ") || "no change",
        { draft_order_id: draftId, line_id: input.lineId, price_override: overrode });

      revalidatePath("/draft-orders");
      return { ok: true, data: { lineId: input.lineId } };
    }

    const name = input.productName?.trim() || str(fromCatalogue?.product_name);
    if (!name) return { ok: false, error: "product_name_required" };
    const charged = price ?? cataloguePrice ?? 0;

    const { data, error } = await supabase
      .from("draft_order_items")
      .insert({
        draft_id: draftId,
        item_id: input.itemId || null,
        product_name: name,
        variant_title: input.variantTitle ?? orNull(fromCatalogue?.variant_title),
        sku: input.sku ?? orNull(fromCatalogue?.sku),
        image_url: input.imageUrl ?? orNull(fromCatalogue?.image_url),
        unit_price: charged,
        catalogue_price: cataloguePrice,
        quantity: qty ?? 1,
      })
      .select("id")
      .single();
    if (error) return { ok: false, error: error.message };

    const overrode = cataloguePrice != null && charged !== cataloguePrice;
    await note(actor, "draft.edit", str((draft as Row).draft_number),
      `added ${name} × ${qty ?? 1} at ${charged} to draft ${str((draft as Row).draft_number)}` +
        (overrode ? ` (catalogue ${cataloguePrice})` : ""),
      { draft_order_id: draftId, price_override: overrode, catalogue_price: cataloguePrice });

    revalidatePath("/draft-orders");
    return { ok: true, data: { lineId: str((data as Row).id) } };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

export async function removeDraftLine(draftId: string, lineId: string): Promise<ActionResult> {
  const actor = await requireWrite("orders");
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
  try {
    const supabase = getServerSupabase();
    const { data: line } = await supabase
      .from("draft_order_items")
      .select("product_name, draft_orders(draft_number)")
      .eq("id", lineId)
      .maybeSingle();
    const { error } = await supabase
      .from("draft_order_items")
      .delete()
      .eq("id", lineId)
      .eq("draft_id", draftId);
    if (error) return { ok: false, error: error.message };

    const l = (line ?? {}) as Row;
    await note(actor, "draft.edit",
      str((l.draft_orders as Row | null)?.draft_number),
      `removed ${str(l.product_name)} from draft ${str((l.draft_orders as Row | null)?.draft_number)}`,
      { draft_order_id: draftId, line_id: lineId });

    revalidatePath("/draft-orders");
    return { ok: true, data: undefined };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

/**
 * Throw a draft away.
 *
 * A hard delete: no money has moved, and a soft-deleted draft is another row
 * every reader has to remember to exclude. The contents go into the audit row,
 * so a draft deleted by mistake can be read back out of the log.
 *
 * A COMPLETED draft cannot be deleted - the database refuses it, because the
 * order points at it and would lose its provenance.
 */
export async function deleteDraftOrder(id: string): Promise<ActionResult> {
  const actor = await requireWrite("orders");
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
  try {
    const supabase = getServerSupabase();
    const current = await getDraftOrder(id);
    if (!current.ok) return { ok: false, error: current.error };
    if (current.data.completedOrderNumber) return { ok: false, error: "draft_already_completed" };

    const { error } = await supabase.from("draft_orders").delete().eq("id", id);
    if (error) return { ok: false, error: error.message };

    await supabase.from("admin_audit").insert({
      actor,
      action: "draft.delete",
      subject: current.data.draftNumber,
      summary: `deleted draft ${current.data.draftNumber} (${current.data.lines.length} line(s), ${current.data.total} EGP)`,
      before_data: {
        draft_number: current.data.draftNumber,
        total: current.data.total,
        customer: maskPhone(current.data.phone),
        lines: current.data.lines.map((l) => ({
          product: l.productName,
          quantity: l.quantity,
          price: l.unitPrice,
        })),
      },
      meta: { draft_order_id: id },
    });

    revalidatePath("/draft-orders");
    return { ok: true, data: undefined };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

// =============================================================================
// Completion
// =============================================================================
/**
 * Turn a draft into a real order.
 *
 * THE ONLY PLACE IN THE CODEBASE THAT PASSES `manual` TO placeOrderCore, and
 * the actor comes from requireAdmin() on the line above - never from an
 * argument, a payload or a header. check:draft-orders asserts that the web
 * order route, the app order route and the storefront's placeOrder cannot
 * reach it.
 *
 * Everything that makes an order an order still happens, because this calls
 * the same function the website does: the stock lock, the order number, the
 * customer's timeline, the n8n relay, the loyalty award. What is skipped is
 * everything that reads the CURRENT request - the Meta purchase event, the GA4
 * event, the hesitation-popup conversion - because on completion that request
 * is the admin's browser, and attributing a customer's purchase to a member of
 * staff would corrupt the ad audiences the shop pays for.
 *
 * Double completion is refused by the database, not by a check here: the
 * draft's id is written onto the order inside the same transaction that
 * deducts the stock, so a second attempt collides on a unique index and the
 * deduction rolls back with it.
 */
export async function completeDraftOrder(
  id: string,
): Promise<ActionResult<{ orderNumber: string }>> {
  const actor = await requireWrite("orders");
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };

  const current = await getDraftOrder(id);
  if (!current.ok) return { ok: false, error: current.error };
  const draft = current.data;

  if (draft.completedOrderNumber) {
    return { ok: false, error: `draft_already_completed:${draft.completedOrderNumber}` };
  }
  if (!draft.lines.length) return { ok: false, error: "empty_draft" };
  if (!draft.customerName.trim()) return { ok: false, error: "customer_name_required" };
  if (!draft.phone.trim()) return { ok: false, error: "phone_required" };

  const res = await placeOrderCore(
    {
      customerName: draft.customerName,
      phone: draft.phone,
      email: draft.email || null,
      governorate: draft.governorate,
      city: draft.city,
      address: draft.address,
      note: draft.note,
      paymentMethod: draft.paymentMethod,
      items: draft.lines.map((l) => ({
        itemId: l.itemId ?? "",
        productName: l.productName,
        variantTitle: l.variantTitle,
        sku: l.sku,
        imageUrl: l.imageUrl,
        price: l.unitPrice,
        quantity: l.quantity,
      })),
    },
    {
      channel: draft.channel,
      // No shopper authenticated this: an admin did, on her behalf.
      viewerPhone: null,
      manual: {
        actor,
        draftOrderId: draft.id,
        shipping: draft.shipping,
        discount: draft.discountAmount,
      },
    },
  );
  if (!res.ok) return { ok: false, error: res.error };

  revalidatePath("/draft-orders");
  revalidatePath("/orders");
  return { ok: true, data: { orderNumber: res.data.orderNumber } };
}
