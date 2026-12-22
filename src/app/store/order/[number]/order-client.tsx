"use client";

import { use, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useI18n, storeEgp, num } from "@/lib/i18n";
import { getOrderByNumber, setOrderExperience, payOrderByCard } from "../../actions";
import { DELIVERY_SLOTS } from "@/lib/offers";
import { STOREFRONT_HOME } from "@/lib/storefront";
import { metaTrack } from "@/lib/meta-client";
import { metaContentId } from "@/lib/meta-ids";

type OrderRow = Record<string, unknown>;
function ymd(d: Date) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export default function OrderClient({ params }: { params: Promise<{ number: string }> }) {
  const { number } = use(params);
  const { lang, setLang } = useI18n();
  const ar = lang === "ar";

  const [order, setOrder] = useState<OrderRow | null>(null);
  const [loading, setLoading] = useState(true);
  const [days, setDays] = useState<Date[]>([]);
  const [dDate, setDDate] = useState<string | null>(null);
  const [dSlot, setDSlot] = useState<string | null>(null);
  const [dSaved, setDSaved] = useState(false);
  const [rating, setRating] = useState(0);
  const [hover, setHover] = useState(0);
  const [rSaved, setRSaved] = useState(false);
  const [paying, setPaying] = useState(false);
  const [payErr, setPayErr] = useState(false);
  // What Paymob said on the way back (?success=true|false), or that the
  // payment could not be opened at checkout (?pay=unavailable).
  const [back, setBack] = useState<{ success: string | null; unavailable: boolean }>({ success: null, unavailable: false });
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    setBack({ success: q.get("success"), unavailable: q.get("pay") === "unavailable" });
  }, []);

  useEffect(() => {
    (async () => {
      const res = await getOrderByNumber(number);
      if (res.ok) {
        setOrder(res.data);
        reportPurchase(res.data);
        // The page is shown in the language the order was placed in (0101);
        // an order from before it has none and keeps the page's language.
        const own = String(res.data.language ?? "").toLowerCase().split("-")[0];
        if (own === "ar" || own === "en") setLang(own);
      }
      setLoading(false);
    })();
  }, [number, setLang]);

  useEffect(() => {
    const base = new Date();
    const out: Date[] = [];
    for (let i = 1; i <= 5; i++) { const d = new Date(base); d.setDate(base.getDate() + i); out.push(d); }
    setDays(out);
  }, []);

  const items = (order?.store_order_items as OrderRow[]) ?? [];
  const subtotal = Number(order?.subtotal ?? 0);
  const total = Number(order?.total ?? 0);
  const discount = Math.max(0, subtotal - total);
  const fullName = String(order?.customer_name ?? "");
  const firstName = fullName.trim().split(/\s+/)[0] || "";
  const displayName = firstName ? firstName.charAt(0).toUpperCase() + firstName.slice(1) : (ar ? "عزيزتي" : "there");
  const phone = String(order?.phone ?? "");
  const isCard = String(order?.payment_method ?? "") === "card";
  const paid = total > 0 && Number(order?.amount_paid ?? 0) >= total - 0.009;
  const awaitingCard = Boolean(order) && isCard && !paid;

  // Paymob reports the payment to the server a moment after it sends the
  // shopper back, so a successful return is re-read until it shows up.
  useEffect(() => {
    if (!awaitingCard || back.success !== "true") return;
    let tries = 0;
    const id = window.setInterval(async () => {
      tries += 1;
      const res = await getOrderByNumber(number);
      if (res.ok) setOrder(res.data);
      if (tries >= 10) window.clearInterval(id);
    }, 3000);
    return () => window.clearInterval(id);
  }, [awaitingCard, back.success, number]);

  async function payNow() {
    setPaying(true);
    setPayErr(false);
    const res = await payOrderByCard(number);
    if (res.ok) {
      window.location.assign(res.data.url);
      return;
    }
    setPaying(false);
    if (res.error === "already_paid") {
      const again = await getOrderByNumber(number);
      if (again.ok) setOrder(again.data);
      return;
    }
    setPayErr(true);
  }

  const delivery = useMemo(() => {
    const created = order?.created_at ? new Date(String(order.created_at)) : new Date();
    const fmt = (d: Date) => d.toLocaleDateString(ar ? "ar-EG" : "en-GB", { weekday: "short", day: "numeric", month: "short" });
    const d1 = new Date(created); d1.setDate(created.getDate() + 2);
    const d2 = new Date(created); d2.setDate(created.getDate() + 4);
    return `${fmt(d1)} – ${fmt(d2)}`;
  }, [order, ar]);

  async function saveDelivery() {
    if (!dDate || !dSlot) return;
    const res = await setOrderExperience(number, { deliveryDate: dDate, deliverySlot: dSlot });
    if (res.ok) setDSaved(true);
  }
  async function saveRating(r: number) {
    setRating(r);
    const res = await setOrderExperience(number, { rating: r });
    if (res.ok) setRSaved(true);
  }

  if (loading) return <div className="py-20 text-center text-slate-400">{ar ? "جارٍ التحميل…" : "Loading…"}</div>;

  return (
    <div className="mx-auto max-w-2xl py-6">
      {/* VIP hero */}
      <div className="relative overflow-hidden rounded-3xl bg-gradient-to-br from-rose-500 to-pink-600 px-8 py-12 text-center text-white shadow-[0_24px_60px_-24px_rgba(225,29,72,0.65)]">
        {/* soft decorative glows (no emoji clutter) */}
        <div className="pointer-events-none absolute -end-16 -top-16 h-56 w-56 rounded-full bg-white/10 blur-2xl" />
        <div className="pointer-events-none absolute -bottom-20 -start-10 h-56 w-56 rounded-full bg-white/10 blur-2xl" />
        <div className="relative">
          <span className="inline-flex items-center gap-2 rounded-full border border-white/25 bg-white/10 px-4 py-1.5 text-[11px] font-semibold uppercase tracking-[0.18em] backdrop-blur">
            <span className="text-amber-200">✦</span>{ar ? "عميلة مميّزة" : "VIP member"}
          </span>
          <div className="relative mx-auto mt-7 h-20 w-20">
            <div className="absolute inset-0 rounded-full bg-white/25 blur-md" />
            <div className="relative flex h-20 w-20 items-center justify-center rounded-full bg-white shadow-lg">
              <svg viewBox="0 0 24 24" className="h-9 w-9 text-rose-600" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><path d="M20 6 9 17l-5-5" /></svg>
            </div>
          </div>
          <h1 className="mt-6 text-3xl font-extrabold tracking-tight sm:text-4xl">
            {ar ? `شكراً لكِ، ${displayName}` : `Thank you, ${displayName}`}
          </h1>
          <p className="mx-auto mt-3 max-w-md text-[15px] leading-relaxed text-white/85">
            {ar ? "أنتِ من أعزّ عميلاتنا، وطلبك يحظى بأولوية خاصة — جهّزناه بعناية فائقة." : "You're one of our most valued customers. Your order gets priority care — prepared just for you."}
          </p>
          <div className="mt-7 inline-flex items-center gap-2 rounded-full border border-white/20 bg-white/10 px-4 py-2 text-sm backdrop-blur">
            <span className="text-white/70">{ar ? "رقم الطلب" : "Order"}</span>
            <span className="font-mono font-semibold tracking-wide">#{number}</span>
          </div>
        </div>
      </div>

      {/* Card payment still owed */}
      {awaitingCard && (
        <div className="mt-4 rounded-2xl border border-indigo-200 bg-white p-5 shadow-sm">
          {back.success === "true" ? (
            <p className="text-sm font-semibold text-slate-700">
              {ar ? "جارٍ تأكيد الدفع… ثوانٍ وتظهر هنا." : "Confirming your payment… it will show here in a few seconds."}
            </p>
          ) : (
            <>
              <h2 className="text-base font-bold text-slate-900">
                💳 {ar ? "الدفع بالبطاقة لم يكتمل بعد" : "Your card payment isn't complete yet"}
              </h2>
              <p className="mt-0.5 text-sm text-slate-500">
                {back.success === "false"
                  ? ar ? "لم تتم عملية الدفع. يمكنك المحاولة مرة أخرى." : "The payment didn't go through. You can try again."
                  : back.unavailable
                    ? ar ? "تعذّر فتح صفحة الدفع وقت الطلب. جرّبي الآن." : "The payment page couldn't open when you ordered. Try again now."
                    : ar ? "طلبك محفوظ، ويتم تجهيزه بعد الدفع." : "Your order is saved and will be prepared once it's paid."}
              </p>
              <button
                onClick={payNow}
                disabled={paying}
                className="mt-4 w-full rounded-xl bg-indigo-700 py-2.5 text-sm font-semibold text-white transition hover:bg-indigo-800 disabled:opacity-50"
              >
                {paying ? (ar ? "جارٍ الفتح…" : "Opening…") : ar ? `ادفعي ${storeEgp(Math.max(0, total - Number(order?.amount_paid ?? 0)), lang)} بالبطاقة` : `Pay ${storeEgp(Math.max(0, total - Number(order?.amount_paid ?? 0)), lang)} by card`}
              </button>
              {payErr && (
                <p className="mt-2 text-center text-sm text-rose-600">
                  {ar ? "الدفع بالبطاقة غير متاح حالياً. تواصلي معنا لإتمام الطلب." : "Card payment isn't available right now. Please contact us to complete your order."}
                </p>
              )}
            </>
          )}
        </div>
      )}

      {/* Preferred delivery date & time */}
      <div className="mt-4 rounded-2xl border border-rose-100 bg-white p-5 shadow-sm">
        <h2 className="flex items-center gap-2 text-base font-bold text-slate-900">🚚 {ar ? "متى تحبّي نوصّل طلبك؟" : "When would you like it delivered?"}</h2>
        <p className="mt-0.5 text-sm text-slate-500">{ar ? "اختاري اليوم والوقت الأنسب لكِ — والباقي علينا." : "Pick the day & time that suits you best — we'll handle the rest."}</p>
        {!dSaved ? (
          <>
            <div className="mt-3 flex flex-wrap gap-2">
              {days.map((d) => {
                const v = ymd(d);
                const active = dDate === v;
                return (
                  <button key={v} onClick={() => setDDate(v)} className={`rounded-xl border-2 px-3 py-2 text-center text-xs transition ${active ? "border-rose-500 bg-rose-50 text-rose-700" : "border-slate-200 text-slate-700 hover:border-rose-200"}`}>
                    <div className="font-semibold">{d.toLocaleDateString(ar ? "ar-EG" : "en-GB", { weekday: "short" })}</div>
                    <div className="text-slate-400">{d.toLocaleDateString(ar ? "ar-EG" : "en-GB", { day: "numeric", month: "short" })}</div>
                  </button>
                );
              })}
            </div>
            <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
              {DELIVERY_SLOTS.map((s) => {
                const active = dSlot === s.id;
                return (
                  <button key={s.id} onClick={() => setDSlot(s.id)} className={`rounded-xl border-2 px-2 py-2 text-center text-xs font-medium transition ${active ? "border-rose-500 bg-rose-50 text-rose-700" : "border-slate-200 text-slate-700 hover:border-rose-200"}`}>
                    {ar ? s.ar : s.en}
                  </button>
                );
              })}
            </div>
            <button onClick={saveDelivery} disabled={!dDate || !dSlot} className="mt-4 w-full rounded-xl bg-rose-600 py-2.5 text-sm font-semibold text-white transition hover:bg-rose-700 disabled:opacity-50">
              {ar ? "تأكيد موعد التوصيل" : "Confirm delivery time"}
            </button>
          </>
        ) : (
          <div className="mt-3 rounded-xl bg-emerald-50 p-4 text-center text-sm font-semibold text-emerald-700">
            ✓ {ar ? "تم! سنوصّل طلبك في الموعد الذي اخترتيه 💚" : "Done! We'll deliver at the time you chose 💚"}
          </div>
        )}
      </div>

      {/* Star rating */}
      <div className="mt-4 rounded-2xl border border-amber-100 bg-white p-5 text-center shadow-sm">
        <h2 className="text-base font-bold text-slate-900">⭐ {ar ? "كيف كانت تجربتك معنا؟" : "How was your experience?"}</h2>
        <p className="mt-0.5 text-sm text-slate-500">{ar ? "رأيك يهمّنا جداً — قيّمي متجرنا" : "Your opinion means the world to us — rate our store"}</p>
        <div className="mt-3 flex items-center justify-center gap-2">
          {[1, 2, 3, 4, 5].map((i) => {
            const on = (hover || rating) >= i;
            return (
              <button
                key={i}
                onClick={() => saveRating(i)}
                onMouseEnter={() => setHover(i)}
                onMouseLeave={() => setHover(0)}
                aria-label={`${i} stars`}
                className={`text-4xl transition-transform hover:scale-110 ${on ? "text-amber-400" : "text-slate-300"}`}
              >
                ★
              </button>
            );
          })}
        </div>
        {rSaved && (
          <p className="mt-3 text-sm font-semibold text-rose-600">
            {rating >= 4 ? (ar ? "شكراً لك من القلب! 💖 سعداء بإسعادك." : "Thank you so much! 💖 We're thrilled you loved it.") : (ar ? "شكراً لتقييمك — سنعمل على أن نكون أفضل لكِ. 💗" : "Thanks for the feedback — we'll do even better for you. 💗")}
          </p>
        )}
      </div>

      {/* Order details */}
      {order && (
        <div className="mt-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-900">{ar ? "تفاصيل الطلب" : "Order details"}</h2>
            <span className="text-xs text-slate-500">🚚 {ar ? "الوصول المتوقع" : "Arrives"} {delivery}</span>
          </div>
          <div className="space-y-3">
            {items.map((i, idx) => (
              <div key={idx} className="flex items-center gap-3">
                <div className="h-12 w-12 shrink-0 overflow-hidden rounded-lg border border-slate-200 bg-slate-50">
                  {i.image_url ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={String(i.image_url)} alt="" className="h-full w-full object-cover" />
                  ) : null}
                </div>
                <div className="min-w-0 flex-1">
                  <div className="line-clamp-1 text-sm font-medium text-slate-900">{String(i.product_name)}</div>
                  <div className="text-xs text-slate-500">{i.variant_title ? `${i.variant_title} · ` : ""}{num(Number(i.quantity), lang)} ×</div>
                </div>
                <div className="text-sm font-semibold text-slate-900">{storeEgp(Number(i.price) * Number(i.quantity), lang)}</div>
              </div>
            ))}
          </div>
          <div className="mt-4 space-y-1.5 border-t border-slate-200 pt-3 text-sm">
            <div className="flex justify-between text-slate-600"><span>{ar ? "الإجمالي الفرعي" : "Subtotal"}</span><span>{storeEgp(subtotal, lang)}</span></div>
            {discount > 0 && <div className="flex justify-between text-emerald-600"><span>{ar ? "الخصم" : "Discount"}</span><span>−{storeEgp(discount, lang)}</span></div>}
            <div className="flex justify-between text-slate-600"><span>{ar ? "الشحن" : "Shipping"}</span><span className="font-medium uppercase text-emerald-600">{ar ? "مجاني" : "Free"}</span></div>
            <div className="flex justify-between border-t border-slate-200 pt-2 text-base font-bold text-slate-900"><span>{ar ? "الإجمالي" : "Total"}</span><span>{storeEgp(total, lang)}</span></div>
            <div className="flex justify-between pt-1 text-xs text-slate-400"><span>{ar ? "الدفع" : "Payment"}</span><span>{isCard ? (paid ? `💳 ${ar ? "مدفوع بالبطاقة" : "Paid by card"}` : `💳 ${ar ? "بطاقة — بانتظار الدفع" : "Card — awaiting payment"}`) : `💵 ${ar ? "عند الاستلام" : "Cash on delivery"}`}</span></div>
          </div>
          <div className="mt-3 rounded-xl bg-slate-50 p-3 text-sm text-slate-600">
            <span className="font-medium text-slate-900">{fullName}</span> · <span dir="ltr">{phone}</span>
            <div className="text-xs text-slate-400">{[order.address, order.city, order.governorate].filter(Boolean).join("، ")}</div>
          </div>
        </div>
      )}

      <div className="mt-5 flex flex-col items-center gap-2">
        <Link href={STOREFRONT_HOME} className="inline-flex rounded-xl bg-rose-600 px-6 py-3 text-base font-semibold text-white shadow-md transition hover:bg-rose-700">{ar ? "متابعة التسوّق" : "Continue shopping"}</Link>
        <span className="text-xs text-slate-400">{ar ? "احتفظي برقم الطلب للمتابعة" : "Keep your order number for tracking"}</span>
      </div>
    </div>
  );
}

/**
 * Meta Purchase from the browser, once per order and only on the visit right
 * after it was placed. The event id is the order number: the same id the
 * server sent when the order was created (lib/meta-purchase), so Meta counts
 * one purchase, matched with the browser's signals too.
 */
function reportPurchase(order: Record<string, unknown> | null) {
  try {
    if (!order) return;
    const n = String(order.order_number ?? "");
    const created = new Date(String(order.created_at ?? 0)).getTime();
    if (!n || !(Date.now() - created < 6 * 3600_000)) return;
    const key = "bb_meta_purchase_" + n;
    if (localStorage.getItem(key)) return;
    localStorage.setItem(key, "1");
    const lines = ((order.store_order_items as Record<string, unknown>[]) ?? []).map((i) => ({
      id: metaContentId(i.sku as string | null, String(i.item_id || i.product_name || "")),
      quantity: Number(i.quantity) || 1,
      item_price: Number(i.price) || 0,
    }));
    metaTrack(
      "Purchase",
      {
        content_type: "product",
        content_ids: [...new Set(lines.map((l) => l.id))],
        contents: lines,
        num_items: lines.reduce((a, l) => a + l.quantity, 0),
        value: Number(order.total) || 0,
        currency: "EGP",
        order_id: n,
      },
      n,
    );
  } catch {
    /* tracking never breaks the page */
  }
}
