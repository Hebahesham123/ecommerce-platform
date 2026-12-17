"use client";

import { useEffect, useState } from "react";
import { Card } from "@/components/ui";
import { readPolicyDetails, type PolicyDetails } from "@/lib/shop-policies";
import { savePolicyDetailsAction } from "./actions";

const inputCls =
  "h-10 w-full rounded-xl border border-line bg-surface-page px-3 text-sm outline-none transition focus:border-brand-600 focus:bg-surface focus:ring-2 focus:ring-brand-100";

type Form = Record<keyof PolicyDetails, string>;

const toForm = (d: PolicyDetails): Form =>
  Object.fromEntries(Object.entries(d).map(([k, v]) => [k, v === null ? "" : String(v)])) as Form;

type L = { ar: string; en: string };
const NUMBER_FIELDS: { key: keyof PolicyDetails; label: L; unit?: L }[] = [
  { key: "returnWindowDays", label: { ar: "مدة الإرجاع", en: "Return window" }, unit: { ar: "يوم", en: "days" } },
  { key: "refundDays", label: { ar: "مدة استرداد المبلغ", en: "Refund time" }, unit: { ar: "يوم عمل", en: "business days" } },
  { key: "returnFeeOriginal", label: { ar: "رسوم الإرجاع: استرداد إلى وسيلة الدفع", en: "Return fee: refund to original payment" } },
  { key: "returnFeeStoreCredit", label: { ar: "رسوم الإرجاع: استرداد رصيدًا في المتجر", en: "Return fee: refund as store credit" } },
  { key: "deliveryDaysMin", label: { ar: "مدة التوصيل (من)", en: "Delivery time (from)" }, unit: { ar: "يوم عمل", en: "business days" } },
  { key: "deliveryDaysMax", label: { ar: "مدة التوصيل (إلى)", en: "Delivery time (to)" }, unit: { ar: "يوم عمل", en: "business days" } },
];
const CHOICE_FIELDS: { key: keyof PolicyDetails; label: L; options: [string, L][] }[] = [
  {
    key: "returnShippingPaidBy",
    label: { ar: "تكلفة شحن الإرجاع", en: "Who pays return shipping" },
    options: [
      ["customer", { ar: "العميل", en: "The customer" }],
      ["store", { ar: "المتجر", en: "The store" }],
      ["store_if_faulty", { ar: "المتجر إذا كان المنتج تالفًا أو خاطئًا، وإلا العميل", en: "The store if the item is faulty or wrong, else the customer" }],
    ],
  },
  { key: "exchanges", label: { ar: "الاستبدال", en: "Exchanges" }, options: [["yes", { ar: "متاح", en: "Offered" }], ["no", { ar: "غير متاح", en: "Not offered" }]] },
  {
    key: "finalSaleReturnable",
    label: { ar: "إرجاع منتجات التخفيض النهائي", en: "Final-sale items returnable" },
    options: [["yes", { ar: "ممكن", en: "Yes" }], ["no", { ar: "غير ممكن", en: "No" }]],
  },
];
const TEXT_FIELDS: { key: keyof PolicyDetails; label: L; help?: L }[] = [
  { key: "legalName", label: { ar: "الاسم القانوني", en: "Legal name" }, help: { ar: "فارغ: الاسم القانوني من «عام»", en: "Empty: the legal name from General" } },
  { key: "address", label: { ar: "العنوان", en: "Address" }, help: { ar: "فارغ: العنوان من «عام»", en: "Empty: the address from General" } },
  { key: "governingLaw", label: { ar: "القانون الواجب التطبيق (الدولة)", en: "Governing law (country)" } },
];

/**
 * Settings → Policies → Policy details: what only the merchant knows, for
 * "Create from template". Saving changes no policy text; a field left empty
 * is a highlighted [placeholder] in the next template.
 */
export function PolicyDetailsForm({ ar, initial, onSaved }: { ar: boolean; initial: PolicyDetails; onSaved?: (d: PolicyDetails) => void }) {
  const [saved, setSaved] = useState<Form>(() => toForm(initial));
  const [form, setForm] = useState<Form>(() => toForm(initial));
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  useEffect(() => {
    setSaved(toForm(initial));
    setForm(toForm(initial));
  }, [initial]);

  const dirty = (Object.keys(form) as (keyof Form)[]).some((k) => form[k] !== saved[k]);
  const set = (k: keyof Form, v: string) => setForm((f) => ({ ...f, [k]: v }));
  const label = (l: L) => (ar ? l.ar : l.en);

  const save = async () => {
    setBusy(true);
    setMsg(null);
    const r = await savePolicyDetailsAction(readPolicyDetails(form));
    setBusy(false);
    if (!r.ok) return setMsg({ ok: false, text: r.error });
    setSaved(toForm(r.data));
    setForm(toForm(r.data));
    onSaved?.(r.data);
    setMsg({ ok: true, text: ar ? "تم الحفظ. تُستخدم في «إنشاء من قالب»." : "Saved. Used by “Create from template”." });
  };

  return (
    <Card className="p-4">
      <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="text-sm font-semibold text-ink">{ar ? "تفاصيل السياسات" : "Policy details"}</h2>
          <p className="mt-0.5 max-w-2xl text-xs text-ink-muted">
            {ar
              ? "تملأ القوالب هذه التفاصيل، مع مناطق الشحن ورسومه وحد الشحن المجاني من «الشحن» ووسائل الدفع من «المدفوعات». الحقل الفارغ يظهر في القالب [بين أقواس] مميّزًا. الحفظ هنا لا يغيّر نص أي سياسة."
              : "Templates fill these in, with shipping zones, fees and the free-shipping threshold from Shipping and the payment methods from Payments. An empty field shows in the template as a highlighted [placeholder]. Saving here doesn't change any policy's text."}
          </p>
        </div>
        <button className="btn-primary h-8 px-3 text-xs" disabled={busy || !dirty} onClick={save} data-testid="policy-details-save">
          {busy ? (ar ? "جارٍ الحفظ…" : "Saving…") : ar ? "حفظ التفاصيل" : "Save details"}
        </button>
      </div>
      {msg && (
        <div className={`mb-3 rounded-lg border p-2 text-xs ${msg.ok ? "border-emerald-200 bg-emerald-50 text-emerald-800" : "border-rose-200 bg-rose-50 text-rose-800"}`}>
          {msg.text}
        </div>
      )}
      <div className="grid gap-3 sm:grid-cols-2">
        {NUMBER_FIELDS.map((f) => (
          <label key={f.key} className="block">
            <span className="mb-1 block text-xs font-medium text-ink">
              {label(f.label)}
              {f.unit ? <span className="text-ink-muted"> ({label(f.unit)})</span> : null}
            </span>
            <input
              type="number"
              min={0}
              inputMode="decimal"
              dir="ltr"
              className={inputCls}
              value={form[f.key]}
              onChange={(e) => set(f.key, e.target.value)}
              name={f.key}
            />
          </label>
        ))}
        {CHOICE_FIELDS.map((f) => (
          <label key={f.key} className="block">
            <span className="mb-1 block text-xs font-medium text-ink">{label(f.label)}</span>
            <select className={inputCls} value={form[f.key]} onChange={(e) => set(f.key, e.target.value)} name={f.key}>
              <option value="">{ar ? "— غير محدد —" : "— Not set —"}</option>
              {f.options.map(([v, l]) => (
                <option key={v} value={v}>
                  {label(l)}
                </option>
              ))}
            </select>
          </label>
        ))}
        {TEXT_FIELDS.map((f) => (
          <label key={f.key} className="block">
            <span className="mb-1 block text-xs font-medium text-ink">{label(f.label)}</span>
            <input type="text" className={inputCls} value={form[f.key]} onChange={(e) => set(f.key, e.target.value)} name={f.key} />
            {f.help ? <span className="mt-0.5 block text-[11px] text-ink-muted">{label(f.help)}</span> : null}
          </label>
        ))}
      </div>
    </Card>
  );
}
