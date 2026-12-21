import "server-only";

import { isSupabaseConfigured } from "@/lib/supabase/server";
import { sendMail } from "@/lib/mailer";
import { buildOrderMessage } from "@/lib/order-notifications-server";
import { invoiceBlockHtml } from "@/lib/order-notifications";

/**
 * Build and send an order's invoice to the customer, from the shop's mailbox,
 * in the order's language (store_orders.language; the store's default for an
 * order placed before it was recorded).
 *
 * The recipient is resolved server-side: the customer profile's email (by the
 * order's phone), so nothing the browser sends decides where an invoice goes.
 * Subject and greeting are the "Invoice" template (Settings → Notifications,
 * translated in Translate & Adapt); the table is a plain one that survives
 * every mail client, right-to-left in Arabic.
 */

type Row = Record<string, unknown>;

export async function sendOrderInvoiceEmail(
  orderNumber: string,
): Promise<{ ok: true; to: string; language: string } | { ok: false; error: string }> {
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
  try {
    const built = await buildOrderMessage("invoice", orderNumber, {}, (order, language, store) =>
      invoiceBlockHtml(order, (Array.isArray(order.store_order_items) ? order.store_order_items : []) as Row[], language, store.currency),
    );
    if (!built.ok) return { ok: false, error: built.error };
    const { message } = built;
    const res = await sendMail({ to: message.to, subject: message.subject, html: message.html, text: message.text });
    if (!res.ok) return { ok: false, error: res.error || "send_failed" };
    return { ok: true, to: message.to, language: message.language };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}
