"use client";

import { use, useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useI18n, egp, num } from "@/lib/i18n";
import { PageHeader } from "@/components/page-header";
import { Card } from "@/components/ui";
import { Select } from "@/components/dashboard-ui";
import { IcPlus, IcTrash, IcImage } from "@/components/icons";
import { VariantPicker, type PickedVariant } from "@/components/variant-picker";
import { listInventory } from "@/app/(admin)/inventory/actions";
import { totalAvailable } from "@/lib/inventory";
import { CHANNEL_LABELS, MANUAL_CHANNELS, type Channel } from "@/lib/channel";
import { discountTypeLabel, type DiscountType } from "@/lib/discount";
import {
  completeDraftOrder,
  deleteDraftOrder,
  getDraftOrder,
  removeDraftLine,
  setDraftLine,
  updateDraftOrder,
  type DraftOrder,
} from "../actions";

/** What the catalogue says about a line's product right now. */
type Live = { available: number; tracked: boolean; price: number };

/** The customer's text fields, as typed (or filled by the browser) on screen. */
const CUSTOMER_FIELDS = ["customerName", "phone", "email", "governorate", "city", "address", "note"] as const;
type CustomerField = (typeof CUSTOMER_FIELDS)[number];
type CustomerForm = Record<CustomerField, string>;

export default function DraftOrderPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const { lang } = useI18n();
  const ar = lang === "ar";
  const router = useRouter();

  const [draft, setDraft] = useState<DraftOrder | null>(null);
  const [live, setLive] = useState<Map<string, Live>>(new Map());
  const [err, setErr] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const [picking, setPicking] = useState(false);
  // What is on screen. The browser's autofill changes these without the field
  // ever being focused, so saving only on blur lost it — kept here instead,
  // and everything unsaved is written before the order is completed.
  const [form, setForm] = useState<CustomerForm | null>(null);

  const load = useCallback(async () => {
    const res = await getDraftOrder(id);
    if (res.ok) setDraft(res.data);
    else setErr(res.error);
  }, [id]);

  useEffect(() => {
    void load();
  }, [load]);

  // Filled once from the saved draft; after that the screen is the truth.
  const draftId = draft?.id;
  useEffect(() => {
    if (!draft || form) return;
    setForm(Object.fromEntries(CUSTOMER_FIELDS.map((f) => [f, String(draft[f] ?? "")])) as CustomerForm);
  }, [draftId]); // eslint-disable-line react-hooks/exhaustive-deps

  /** The customer fields that differ from what the server has. */
  function unsaved(): Partial<CustomerForm> {
    if (!draft || !form) return {};
    const out: Partial<CustomerForm> = {};
    for (const f of CUSTOMER_FIELDS) if (form[f] !== String(draft[f] ?? "")) out[f] = form[f];
    return out;
  }

  /** One customer field: kept on screen as typed, saved when she leaves it. */
  function bind(f: CustomerField) {
    return {
      value: form?.[f] ?? String(draft?.[f] ?? ""),
      onChange: (e: React.ChangeEvent<HTMLInputElement>) => {
        const value = e.target.value;
        setForm((cur) => ({ ...(cur ?? ({} as CustomerForm)), [f]: value }));
      },
      onBlur: (e: React.FocusEvent<HTMLInputElement>) => {
        if (e.target.value !== String(draft?.[f] ?? "")) void patch({ [f]: e.target.value });
      },
    };
  }

  // The catalogue, once, for availability and for "the price has moved since
  // you added this". The picker loads the same cached call.
  useEffect(() => {
    listInventory().then((res) => {
      if (!res.ok) return;
      const m = new Map<string, Live>();
      for (const i of res.data) {
        m.set(i.id, { available: totalAvailable(i), tracked: i.tracked, price: i.price ?? 0 });
      }
      setLive(m);
    });
  }, []);

  const completed = Boolean(draft?.completedOrderNumber);

  const short = useMemo(() => {
    if (!draft) return [];
    return draft.lines.filter((l) => {
      if (!l.itemId) return false;
      const k = live.get(l.itemId);
      return k?.tracked && k.available < l.quantity;
    });
  }, [draft, live]);

  async function patch(p: Parameters<typeof updateDraftOrder>[1]) {
    if (!draft || completed) return;
    setErr(null);
    const res = await updateDraftOrder(draft.id, p);
    if (!res.ok) {
      setErr(res.error);
      return;
    }
    setSaved(true);
    setTimeout(() => setSaved(false), 1500);
    await load();
  }

  async function addLine(v: PickedVariant) {
    if (!draft) return;
    setPicking(false);
    if (v.tracked && v.available <= 0) {
      setErr("out_of_stock");
      return;
    }
    setErr(null);
    const res = await setDraftLine(draft.id, {
      itemId: v.itemId,
      productName: v.productName,
      variantTitle: v.variantTitle,
      sku: v.sku,
      imageUrl: v.imageUrl,
      unitPrice: v.price,
      quantity: 1,
    });
    if (!res.ok) setErr(res.error);
    await load();
  }

  async function changeLine(lineId: string, p: { unitPrice?: number; quantity?: number }) {
    if (!draft) return;
    // No more than is in stock: the order would be refused at completion anyway.
    if (p.quantity != null) {
      const line = draft.lines.find((l) => l.id === lineId);
      const k = line?.itemId ? live.get(line.itemId) : undefined;
      if (k?.tracked && p.quantity > k.available) {
        setErr(`only_available:${k.available}`);
        await load();
        return;
      }
    }
    setErr(null);
    const res = await setDraftLine(draft.id, { lineId, ...p });
    if (!res.ok) setErr(res.error);
    await load();
  }

  async function dropLine(lineId: string) {
    if (!draft) return;
    const res = await removeDraftLine(draft.id, lineId);
    if (!res.ok) setErr(res.error);
    await load();
  }

  async function complete() {
    if (!draft) return;
    if (short.length) {
      setErr("short_stock");
      return;
    }
    const question = ar
      ? `تحويل ${draft.draftNumber} إلى طلب حقيقي بقيمة ${egp(draft.total, lang)}؟ سيتم حجز المخزون.`
      : `Turn ${draft.draftNumber} into a real order for ${egp(draft.total, lang)}? The stock will be reserved.`;
    if (!window.confirm(question)) return;

    setBusy(true);
    setErr(null);
    // Whatever is on screen but not yet saved (autofill, or a field still
    // focused) is written first, so the order gets exactly what she sees.
    const pending = unsaved();
    if (Object.keys(pending).length) {
      const saved = await updateDraftOrder(draft.id, pending);
      if (!saved.ok) {
        setBusy(false);
        setErr(saved.error);
        return;
      }
    }
    const res = await completeDraftOrder(draft.id);
    setBusy(false);
    if (!res.ok) {
      setErr(res.error);
      await load();
      return;
    }
    await load();
  }

  async function remove() {
    if (!draft) return;
    const question = ar
      ? `حذف ${draft.draftNumber} نهائياً؟`
      : `Delete ${draft.draftNumber} for good?`;
    if (!window.confirm(question)) return;
    const res = await deleteDraftOrder(draft.id);
    if (!res.ok) {
      setErr(res.error);
      return;
    }
    router.push("/draft-orders");
  }

  if (!draft) {
    return (
      <>
        <PageHeader title={ar ? "مسودة" : "Draft"} />
        <p className="text-sm text-ink-soft">{err ?? (ar ? "جاري التحميل…" : "Loading…")}</p>
      </>
    );
  }

  return (
    <>
      <PageHeader
        title={draft.draftNumber}
        subtitle={
          completed
            ? ar
              ? `تم تحويلها إلى الطلب ${draft.completedOrderNumber}`
              : `Completed as order ${draft.completedOrderNumber}`
            : ar
              ? `${num(draft.lines.length, lang)} سطر · ${egp(draft.total, lang)}`
              : `${num(draft.lines.length, lang)} line(s) · ${egp(draft.total, lang)}`
        }
        actions={
          <>
            <Link href="/draft-orders" className="btn-outline">
              {ar ? "كل المسودات" : "All drafts"}
            </Link>
            {!completed && (
              <button className="btn-outline text-rose-600" onClick={() => void remove()}>
                <IcTrash className="h-4 w-4" /> {ar ? "حذف" : "Delete"}
              </button>
            )}
          </>
        }
        primary={
          completed
            ? {
                label: ar ? "فتح الطلب" : "Open the order",
                onClick: () => router.push(`/orders?q=${draft.completedOrderNumber}`),
              }
            : {
                label: busy ? (ar ? "…" : "…") : ar ? "تحويل إلى طلب" : "Complete the order",
                onClick: () => void complete(),
              }
        }
      />

      {err && (
        <p className="mb-3 text-sm text-rose-600">
          {err.startsWith("draft_already_completed:")
            ? ar
              ? `هذه المسودة أصبحت الطلب ${err.split(":")[1]} بالفعل`
              : `This draft is already order ${err.split(":")[1]}`
            : err === "empty_draft"
              ? ar
                ? "أضيفي سطراً واحداً على الأقل"
                : "Add at least one line first"
              : err === "customer_name_required"
                ? ar
                  ? "اسم العميلة مطلوب"
                  : "The customer's name is needed"
                : err === "phone_required"
                  ? ar
                    ? "رقم العميلة مطلوب"
                    : "The customer's phone is needed"
                  : err === "out_of_stock"
                    ? ar
                      ? "هذا المنتج نفد من المخزون — لا يمكن إضافته"
                      : "This product is out of stock — it can't be added"
                  : err.startsWith("only_available:")
                    ? ar
                      ? `المتاح ${err.split(":")[1]} فقط`
                      : `Only ${err.split(":")[1]} in stock`
                  : err === "short_stock"
                    ? ar
                      ? "أحد الأسطر أكثر من المتاح — قلّلي الكمية أو احذفيه أولاً"
                      : "A line asks for more than is in stock — lower it or remove it first"
                  : err.startsWith("insufficient_stock")
                    ? ar
                      ? "المخزون لا يكفي لأحد الأسطر — لم يتم إنشاء الطلب"
                      : "A line is short of stock — no order was created"
                    : err}
        </p>
      )}
      {saved && <p className="mb-3 text-sm text-emerald-600">{ar ? "تم الحفظ" : "Saved"}</p>}

      {completed && (
        <Card className="mb-4 border-emerald-200 bg-emerald-50 p-4">
          <p className="text-sm text-ink">
            {ar
              ? `هذه المسودة أصبحت الطلب ${draft.completedOrderNumber}. لا يمكن تعديلها أو حذفها.`
              : `This draft became order ${draft.completedOrderNumber}. It can no longer be edited or deleted.`}
          </p>
        </Card>
      )}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        {/* ---- the lines ---- */}
        <Card className="p-4 lg:col-span-2">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="text-sm font-semibold text-ink">{ar ? "الأسطر" : "Lines"}</h2>
            {!completed && (
              <button className="btn-outline h-9" onClick={() => setPicking(true)}>
                <IcPlus className="h-4 w-4" /> {ar ? "إضافة منتج" : "Add a product"}
              </button>
            )}
          </div>

          {draft.lines.length === 0 ? (
            <p className="py-6 text-center text-sm text-ink-soft">
              {ar ? "لا أسطر بعد" : "No lines yet"}
            </p>
          ) : (
            <ul className="divide-y divide-line">
              {draft.lines.map((l) => {
                const k = l.itemId ? live.get(l.itemId) : undefined;
                const isShort = k?.tracked && k.available < l.quantity;
                // Two different things worth saying, and they are not the same:
                // she charged something other than the catalogue, or the
                // catalogue has moved since she added the line.
                const overridden =
                  l.cataloguePrice != null && l.unitPrice !== l.cataloguePrice;
                const catalogueMoved =
                  k != null && l.cataloguePrice != null && k.price !== l.cataloguePrice;
                return (
                  <li key={l.id} className="flex items-start gap-3 py-3">
                    <span className="flex h-11 w-11 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-line bg-surface-page">
                      {l.imageUrl ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img src={l.imageUrl} alt="" className="h-full w-full object-cover" />
                      ) : (
                        <IcImage className="h-4 w-4 text-ink-soft" />
                      )}
                    </span>

                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium text-ink">
                        {l.productName}
                      </span>
                      <span className="block truncate text-xs text-ink-soft">
                        {[l.variantTitle, l.sku].filter(Boolean).join(" · ") || "—"}
                      </span>
                      <span className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-xs">
                        {k == null ? (
                          <span className="text-ink-soft">
                            {ar ? "غير موجود في الكتالوج" : "not in the catalogue"}
                          </span>
                        ) : !k.tracked ? (
                          <span className="text-ink-soft">{ar ? "غير متتبع" : "untracked"}</span>
                        ) : (
                          <span className={isShort ? "text-rose-600" : "text-emerald-600"}>
                            {num(k.available, lang)} {ar ? "متاح" : "available"}
                          </span>
                        )}
                        {overridden && (
                          <span className="text-amber-600">
                            {ar
                              ? `السعر معدّل (الكتالوج ${egp(l.cataloguePrice!, lang)})`
                              : `price overridden (catalogue ${egp(l.cataloguePrice!, lang)})`}
                          </span>
                        )}
                        {catalogueMoved && (
                          <span className="text-amber-600">
                            {ar
                              ? `تغيّر سعر الكتالوج إلى ${egp(k!.price, lang)}`
                              : `catalogue price is now ${egp(k!.price, lang)}`}
                          </span>
                        )}
                      </span>
                    </span>

                    <span className="flex shrink-0 items-center gap-2">
                      <input
                        type="number"
                        min="1"
                        defaultValue={l.quantity}
                        disabled={completed}
                        onBlur={(e) => {
                          const v = Math.round(Number(e.target.value));
                          // Refused (too many, or not a number): the box shows the saved quantity again.
                          if (!(v > 0) || (k?.tracked && v > k.available)) e.target.value = String(l.quantity);
                          if (v > 0 && v !== l.quantity) void changeLine(l.id, { quantity: v });
                        }}
                        className="inp h-9 w-16 text-center"
                        aria-label={ar ? "الكمية" : "Quantity"}
                      />
                      <input
                        type="number"
                        min="0"
                        step="0.01"
                        defaultValue={l.unitPrice}
                        disabled={completed}
                        onBlur={(e) => {
                          const v = Number(e.target.value);
                          if (v >= 0 && v !== l.unitPrice) void changeLine(l.id, { unitPrice: v });
                        }}
                        className="inp h-9 w-24 text-end"
                        aria-label={ar ? "السعر" : "Price"}
                      />
                      {!completed && (
                        <button
                          className="btn-ghost h-9 w-9 p-0 text-rose-600"
                          onClick={() => void dropLine(l.id)}
                          aria-label="remove line"
                        >
                          <IcTrash className="h-4 w-4" />
                        </button>
                      )}
                    </span>
                  </li>
                );
              })}
            </ul>
          )}

          {short.length > 0 && !completed && (
            <p className="mt-3 rounded-xl bg-rose-50 p-3 text-xs text-rose-700">
              {ar
                ? `${short.length} سطر بكمية أكبر من المتاح. قلّلي الكمية أو احذفي السطر قبل تحويل المسودة إلى طلب.`
                : `${short.length} line(s) ask for more than is in stock. Lower the quantity or remove the line before completing the order.`}
            </p>
          )}
        </Card>

        {/* ---- the customer, the money ---- */}
        <div className="space-y-4">
          <Card className="p-4">
            <h2 className="mb-3 text-sm font-semibold text-ink">
              {ar ? "العميلة" : "Customer"}
            </h2>
            <Field label={ar ? "الاسم" : "Name"}>
              <input
                {...bind("customerName")}
                disabled={completed}
                className="inp"
              />
            </Field>
            <Field label={ar ? "الموبايل" : "Phone"}>
              <input
                {...bind("phone")}
                disabled={completed}
                className="inp"
                dir="ltr"
              />
            </Field>
            <Field label={ar ? "البريد (اختياري)" : "Email (optional)"}>
              <input
                {...bind("email")}
                disabled={completed}
                className="inp"
                dir="ltr"
              />
            </Field>
            <Field label={ar ? "المحافظة" : "Governorate"}>
              <input
                {...bind("governorate")}
                disabled={completed}
                className="inp"
              />
            </Field>
            <Field label={ar ? "المدينة" : "City"}>
              <input
                {...bind("city")}
                disabled={completed}
                className="inp"
              />
            </Field>
            <Field label={ar ? "العنوان" : "Address"}>
              <input
                {...bind("address")}
                disabled={completed}
                className="inp"
              />
            </Field>
            <Field label={ar ? "ملاحظة" : "Note"}>
              <input
                {...bind("note")}
                disabled={completed}
                className="inp"
              />
            </Field>
            <Field label={ar ? "المصدر" : "Came from"}>
              <Select
                value={draft.channel}
                onChange={(v) => void patch({ channel: v as Channel })}
              >
                {MANUAL_CHANNELS.map((c) => (
                  <option key={c} value={c}>
                    {CHANNEL_LABELS[c][ar ? "ar" : "en"]}
                  </option>
                ))}
              </Select>
            </Field>
          </Card>

          <Card className="p-4">
            <h2 className="mb-3 text-sm font-semibold text-ink">{ar ? "الحساب" : "Money"}</h2>

            {/*
              Shopify asks which kind first, and so does this. The kind and
              the number go to the server together: the CHECK in 0079 refuses
              a value above 100 on a percentage, so switching "500 off" to a
              percentage has to move both in one write or the first one is
              rejected on its own.
            */}
            <Field label={ar ? "الخصم" : "Discount"}>
              <div className="flex gap-2">
                <Select
                  value={draft.discountType}
                  disabled={completed}
                  onChange={(v) => {
                    const type = v as DiscountType;
                    // Carrying 500 across to a percentage would be refused,
                    // and silently clamping it to 100% would give the order
                    // away. Starting the new kind empty is the honest move.
                    void patch({ discountType: type, discountValue: 0 });
                  }}
                >
                  <option value="fixed_amount">{discountTypeLabel("fixed_amount", ar)}</option>
                  <option value="percentage">{discountTypeLabel("percentage", ar)}</option>
                </Select>
                <input
                  key={draft.discountType}
                  type="number"
                  min="0"
                  max={draft.discountType === "percentage" ? 100 : undefined}
                  step="0.01"
                  defaultValue={draft.discountValue}
                  disabled={completed}
                  onBlur={(e) =>
                    void patch({
                      discountType: draft.discountType,
                      discountValue: Number(e.target.value),
                    })
                  }
                  className="inp"
                  aria-label={ar ? "قيمة الخصم" : "Discount value"}
                />
              </div>
              {draft.discountType === "percentage" && (
                <p className="mt-1 text-xs text-ink-soft">
                  {ar
                    ? `${draft.discountValue}% من ${egp(draft.subtotal, lang)} = ${egp(draft.discountAmount, lang)} — تتغيّر مع الأسطر.`
                    : `${draft.discountValue}% of ${egp(draft.subtotal, lang)} is ${egp(draft.discountAmount, lang)} — it moves with the lines.`}
                </p>
              )}
            </Field>
            <Field label={ar ? "سبب الخصم" : "Why the discount"}>
              <input
                defaultValue={draft.discountReason ?? ""}
                disabled={completed}
                onBlur={(e) => void patch({ discountReason: e.target.value })}
                className="inp"
                placeholder={ar ? "مثال: العلبة مخدوشة" : "e.g. the lid was dented"}
              />
            </Field>
            <Field label={ar ? "الشحن (جنيه)" : "Shipping (EGP)"}>
              <input
                type="number"
                min="0"
                step="0.01"
                defaultValue={draft.shipping}
                disabled={completed}
                onBlur={(e) => void patch({ shipping: Number(e.target.value) })}
                className="inp"
              />
            </Field>

            <dl className="mt-4 space-y-1.5 border-t border-line pt-3 text-sm">
              <Row label={ar ? "المجموع" : "Subtotal"} value={egp(draft.subtotal, lang)} />
              {draft.discountAmount > 0 && (
                <Row label={ar ? "الخصم" : "Discount"} value={`−${egp(draft.discountAmount, lang)}`} />
              )}
              <Row label={ar ? "الشحن" : "Shipping"} value={egp(draft.shipping, lang)} />
              <Row
                label={ar ? "الإجمالي" : "Total"}
                value={egp(draft.total, lang)}
                strong
              />
            </dl>
            <p className="mt-2 text-xs text-ink-soft">
              {ar
                ? "الإجمالي محسوب في قاعدة البيانات من الأسطر — لا يمكن كتابته."
                : "The total is computed in the database from the lines; it cannot be typed."}
            </p>
          </Card>
        </div>
      </div>

      {picking && (
        <VariantPicker
          onPick={(v) => void addLine(v)}
          onClose={() => setPicking(false)}
          alreadyPicked={draft.lines.map((l) => l.itemId ?? "").filter(Boolean)}
        />
      )}
    </>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="mb-2.5 block text-xs font-medium text-ink-soft">
      {label}
      <span className="mt-1 block">{children}</span>
    </label>
  );
}

function Row({
  label,
  value,
  strong = false,
}: {
  label: string;
  value: string;
  strong?: boolean;
}) {
  return (
    <div className="flex items-center justify-between">
      <dt className={strong ? "font-semibold text-ink" : "text-ink-muted"}>{label}</dt>
      <dd className={strong ? "font-semibold text-ink" : "text-ink"}>{value}</dd>
    </div>
  );
}
