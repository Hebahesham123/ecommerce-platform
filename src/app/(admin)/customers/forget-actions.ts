"use server";

import { getServerSupabase, isSupabaseConfigured } from "@/lib/supabase/server";
import { requireAdmin } from "@/lib/admin-guard";
import { writeAudit } from "@/lib/audit";

type Result = { ok: true; data: { ordersAnonymised: number; rowsDeleted: number } } | { ok: false; error: string };

/**
 * Delete a customer's personal data when they ask (the /store/data-deletion
 * request). Orders stay for the books with the person taken out of them;
 * everything else tied to the number is deleted. All in one database
 * transaction (customer_forget, migration 0103).
 */
export async function forgetCustomer(phone: string): Promise<Result> {
  await requireAdmin();
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
  try {
    const { data, error } = await getServerSupabase().rpc("customer_forget", { p_phone: String(phone ?? "").slice(0, 40) });
    if (error) {
      if (/invalid_phone/.test(error.message)) return { ok: false, error: "invalid_phone" };
      if (/customer_forget|function/i.test(error.message) && /not find|does not exist|schema cache/i.test(error.message))
        return { ok: false, error: "migration_missing" };
      return { ok: false, error: error.message };
    }
    const r = (data ?? {}) as { orders_anonymised?: number; rows_deleted?: number };
    const digits = String(phone).replace(/\D/g, "");
    // The audit keeps that it happened, never whose number it was.
    await writeAudit({
      action: "customer.data_deleted",
      subject: `…${digits.slice(-3)}`,
      summary: `Customer data deleted on request (${r.orders_anonymised ?? 0} orders anonymised, ${r.rows_deleted ?? 0} records deleted)`,
    }).catch(() => {});
    return { ok: true, data: { ordersAnonymised: Number(r.orders_anonymised ?? 0), rowsDeleted: Number(r.rows_deleted ?? 0) } };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}
