"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Card } from "@/components/ui";
import { forgetCustomer } from "../forget-actions";

/** "Delete customer data": for a customer who asked (/store/data-deletion). */
export function ForgetCustomer({ phone, name, ar }: { phone: string; name: string | null; ar: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function run() {
    const who = name || phone;
    const typed = window.prompt(
      ar
        ? `حذف كل بيانات ${who} نهائياً؟\n\nالطلبات تبقى للحسابات لكن بدون الاسم والرقم والعنوان. الحساب والنقاط والسلة والسجل تُحذف ولا يمكن استرجاعها.\n\nاكتبي DELETE للتأكيد:`
        : `Delete all of ${who}'s data for good?\n\nOrders stay for the accounts, without the name, phone or address. The account, points, cart and history are deleted and cannot be brought back.\n\nType DELETE to confirm:`,
    );
    if (typed?.trim().toUpperCase() !== "DELETE") return;
    setBusy(true);
    setErr(null);
    const res = await forgetCustomer(phone);
    setBusy(false);
    if (!res.ok) {
      setErr(
        res.error === "migration_missing"
          ? ar ? "قاعدة البيانات تحتاج الملف 0103_customer_forget.sql أولاً." : "The database needs 0103_customer_forget.sql first."
          : res.error === "invalid_phone"
            ? ar ? "رقم الهاتف غير صالح." : "This phone number isn't valid."
            : res.error,
      );
      return;
    }
    window.alert(
      ar
        ? `تم. ${res.data.ordersAnonymised} طلب بدون بيانات شخصية الآن، و${res.data.rowsDeleted} سجل حُذف.`
        : `Done. ${res.data.ordersAnonymised} order(s) no longer carry personal details, and ${res.data.rowsDeleted} record(s) were deleted.`,
    );
    router.push("/customers");
  }

  return (
    <Card className="mt-6 border-rose-200 p-5">
      <h2 className="text-sm font-semibold text-rose-700">{ar ? "حذف بيانات العميل" : "Delete customer data"}</h2>
      <p className="mt-1 text-sm text-ink-muted">
        {ar
          ? "عندما يطلب العميل حذف بياناته. الطلبات تبقى للمبيعات والحسابات لكن بدون الاسم والرقم والعنوان؛ أما الحساب والنقاط والسلة وسجل التصفح والتقييمات فتُحذف."
          : "When the customer asks for their data to be deleted. Orders stay for sales and accounting, without the name, phone or address; the account, points, cart, browsing history and reviews are deleted."}
      </p>
      {err && <p className="mt-2 text-sm text-rose-600">{err}</p>}
      <button className="btn-outline mt-3 border-rose-300 text-rose-700 disabled:opacity-60" disabled={busy} onClick={() => void run()}>
        {busy ? "…" : ar ? "حذف بيانات العميل" : "Delete customer data"}
      </button>
    </Card>
  );
}
