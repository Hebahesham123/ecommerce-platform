"use client";

import { Breadcrumb } from "@/components/page-header";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useI18n, egp, num } from "@/lib/i18n";
import { slotLabel } from "@/lib/offers";
import { IcCash, IcCourier, IcChevron, IcX, IcRedo, IcRefresh, IcEdit, IcMail, IcFile, IcLink, IcPlus, IcTrash } from "@/components/icons";
import { kindLabel, statusLabel } from "@/lib/returns";
import type { ReturnRequest } from "@/lib/returns";
import { variantLabel, type InventoryItem } from "@/lib/inventory";
import { Select } from "@/components/dashboard-ui";
import { listInventory } from "../inventory/actions";
import {
  getOrderDetail,
  getOrderReturns,
  getReturnableLines,
  getOrderTimeline,
  getOrderConversion,
  getMailerStatus,
  createOrderReturn,
  quoteLineDiscountCode,
  completeOrderReturn,
  cancelOrderReturn,
  previewReturnCompletion,
  type ReturnCompletionPreview,
  editOrder,
  updateOrderCustomer,
  addOrderComment,
  updateOrderTags,
  saveAdminNote,
  setOrderHold,
  cancelOrder,
  archiveOrder,
  restockOrder,
  markOrderPaid,
  sendOrderInvoice,
  fulfillOrder,
  undoFulfillment,
  markFulfillmentDelivered,
  type OrderDetail,
  type OrderFulfillmentRow,
  type OrderRemovedLine,
  type OrderReturnSummary,
  type TimelineEntry,
  type OrderConversion,
} from "./actions";
import type { ReturnableLine } from "@/lib/returns-service";
import { feesIn, editedTotals, discountLabel } from "@/lib/order-edit";
import { packingSlipHtml } from "@/lib/packing-slip";
import { createPaymobCheckout } from "../payments/actions";
import { getShipmentForOrder, assignOrderToCourier, confirmCourierReport, listCouriers, updateShipmentFees, setShipmentPayments } from "../couriers/actions";
import { SHIPMENT_STATUS, COLLECTION_METHODS, collectionMethodLabel, type Shipment, type Courier } from "@/lib/courier";
import type { Lang } from "@/lib/i18n";
import { channelLabel } from "@/lib/channel";
import { remainingOf, remainingTotal, fulfillmentName, courierSpeaksFor, canMarkDelivered } from "@/lib/fulfillment";
import { discountTypeLabel, type DiscountType } from "@/lib/discount";
import { Modal, Field, fieldClass } from "@/components/modal";
import { languageLabel } from "@/lib/order-notifications";
import {
  paymentMeta,
  fulfillMeta,
  methodLabel,
  orderErrorText,
  SummaryRow,
  StatusPill,
  type StatusMeta,
  PaymentModal,
  PAY_METHODS,
  FulfillModal,
  TimelineRow,
} from "./order-ui";

/**
 * The full-page order view — a Shopify-style order screen at its own URL.
 *
 * Everything the merchant does to an order lives here: fulfil (with holds),
 * collect / refund / mark-paid, send the invoice by email, return or exchange,
 * cancel, archive, restock, tag, note, and read the timeline. The right rail
 * carries the customer, their conversion history and the order's risk.
 */
export function OrderDetailPage({ orderNumber, basePath }: { orderNumber: string; basePath: string }) {
  const { t, lang } = useI18n();
  const ar = lang === "ar";
  const [d, setD] = useState<OrderDetail | null>(null);
  const [returns, setReturns] = useState<ReturnRequest[]>([]);
  /** The return / exchange being completed (its dialog is open). */
  const [completing, setCompleting] = useState<ReturnRequest | null>(null);
  /** An item whose Discount button was pressed: the editor opens on it. */
  const [discountLine, setDiscountLine] = useState<string | null>(null);
  const [timeline, setTimeline] = useState<TimelineEntry[]>([]);
  const [conv, setConv] = useState<OrderConversion | null>(null);
  const [shipment, setShipment] = useState<Shipment | null>(null);
  const [couriers, setCouriers] = useState<Courier[]>([]);
  const [mailerReady, setMailerReady] = useState(true);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState<string | null>(null);
  const [flash, setFlash] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [modal, setModal] = useState<null | "collect" | "refund" | "fulfill" | "return" | "cancel" | "conversion" | "assign" | "fees" | "edit" | "customer">(null);

  const load = useCallback(async () => {
    setLoading(true);
    const [detail, rq, tl, cv, mail, sh, cs] = await Promise.all([
      getOrderDetail(orderNumber),
      getOrderReturns(orderNumber),
      getOrderTimeline(orderNumber),
      getOrderConversion(orderNumber),
      getMailerStatus(),
      getShipmentForOrder(orderNumber),
      listCouriers(),
    ]);
    if (detail.ok) { setD(detail.data); setErr(null); } else setErr(detail.error);
    if (rq.ok) setReturns(rq.data);
    if (tl.ok) setTimeline(tl.data);
    if (cv.ok) setConv(cv.data);
    if (mail.ok) setMailerReady(mail.data.ready);
    if (sh.ok) setShipment(sh.data);
    if (cs.ok) setCouriers(cs.data);
    setLoading(false);
  }, [orderNumber]);
  useEffect(() => { load(); }, [load]);

  const flashOk = (msg: string) => { setFlash(msg); setErr(null); };
  const run = async (fn: () => Promise<{ ok: boolean; error?: string }>, ok: string) => {
    setBusy(true);
    const res = await fn();
    setBusy(false);
    if (res.ok) { flashOk(ok); await load(); }
    else setErr(res.error ?? "error");
  };

  const fmt = (s: string) =>
    new Date(s).toLocaleDateString(ar ? "ar-EG" : "en-US", { year: "numeric", month: "long", day: "numeric" });
  const fmtTime = (s: string) =>
    new Date(s).toLocaleString(ar ? "ar-EG" : "en-US", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

  const payStatus = d?.paymentStatus ?? "pending";
  const fulStatus = d?.fulfillmentStatus ?? "unfulfilled";
  const pm = paymentMeta(payStatus);
  const fm = fulfillMeta(fulStatus);
  const remaining = d ? remainingTotal(d.items) : 0;
  const cancelled = !!d?.cancelledAt;
  const archived = !!d?.archivedAt;
  const holdLabel = d?.fulfillmentHold === "in_progress" ? (ar ? "قيد التنفيذ" : "In progress")
    : d?.fulfillmentHold === "on_hold" ? (ar ? "معلّق" : "On hold") : null;

  return (
    <div className="mx-auto max-w-6xl" dir={ar ? "rtl" : "ltr"}>
      {/* Header */}
      <div className="mb-6 flex flex-wrap items-end justify-between gap-3">
        <div>
          <div className="no-print hidden sm:block">
            <Breadcrumb />
          </div>
          <Link href={basePath} className="inline-flex items-center gap-1 text-sm text-ink-muted hover:text-ink sm:hidden">
            <IcChevron className={`h-4 w-4 ${ar ? "rotate-0" : "rotate-180"}`} />
            {t("nav_orders")}
          </Link>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <h1 className="text-xl font-bold tracking-tight text-ink md:text-2xl">#{orderNumber}</h1>
            <StatusPill label={ar ? pm.ar : pm.en} tone={pm.tone} hollow={pm.hollow} />
            <StatusPill label={ar ? fm.ar : fm.en} tone={fm.tone} hollow={fm.hollow} />
            {holdLabel && <StatusPill label={holdLabel} tone="warning" />}
            {cancelled && <StatusPill label={ar ? "ملغي" : "Cancelled"} tone="critical" />}
            {archived && <StatusPill label={ar ? "مؤرشف" : "Archived"} tone="neutral" />}
            {d && (
              <span data-testid="order-language" title={ar ? "لغة العميل عند الطلب، وبها تُرسل رسائل الطلب" : "The customer's language when ordering; order messages are sent in it"}>
                <StatusPill
                  label={d.language ? `${ar ? "اللغة" : "Language"}: ${languageLabel(d.language, ar ? "ar" : "en")}` : ar ? "اللغة: الافتراضية" : "Language: default"}
                  tone="neutral"
                  hollow
                />
              </span>
            )}
          </div>
          {d && (
            <p className="mt-1 text-xs text-ink-soft">
              {/*
                This line was a two-way choice between the app and the website
                and nothing else, so every order taken on WhatsApp claimed to
                have come from the website. One label table now, all six.
              */}
              {fmt(d.createdAt)} · {channelLabel(d.channel, ar ? "ar" : "en")}
            </p>
          )}
        </div>
        {/* The action buttons do nothing on paper. */}
        {d && (
          <div className="no-print flex flex-wrap items-center gap-2">
            {!cancelled && (
              <button onClick={() => setModal("return")} className="btn-outline h-9">
                <IcRedo className="h-4 w-4" /> {ar ? "إرجاع/استبدال" : "Return or exchange"}
              </button>
            )}
            <DropMenu trigger={<span className="btn-outline h-9 cursor-pointer">{ar ? "المزيد" : "More actions"} <IcChevron className="h-4 w-4 rotate-90" /></span>}>
              {!cancelled && <MenuItem onClick={() => setModal("edit")}><IcEdit className="h-4 w-4" /> {ar ? "تعديل الطلب" : "Edit order"}</MenuItem>}
              {!cancelled && <MenuItem onClick={() => setModal("cancel")} danger><IcX className="h-4 w-4" /> {ar ? "إلغاء الطلب" : "Cancel order"}</MenuItem>}
              <MenuItem onClick={() => run(() => restockOrder(orderNumber), ar ? "أُعيد للمخزون" : "Restocked")}><IcRefresh className="h-4 w-4" /> {ar ? "إعادة للمخزون" : "Restock items"}</MenuItem>
              <MenuItem onClick={() => run(() => archiveOrder(orderNumber, !archived), archived ? (ar ? "أُلغيت الأرشفة" : "Unarchived") : (ar ? "تمت الأرشفة" : "Archived"))}>
                <IcFile className="h-4 w-4" /> {archived ? (ar ? "إلغاء الأرشفة" : "Unarchive") : (ar ? "أرشفة" : "Archive")}
              </MenuItem>
              <a href={`/store/order/${orderNumber}`} target="_blank" rel="noopener noreferrer" className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-start text-sm text-ink hover:bg-surface-page">
                <IcLink className="h-4 w-4" /> {ar ? "صفحة حالة الطلب" : "View order status page"}
              </a>
              <MenuItem onClick={() => window.print()}><IcFile className="h-4 w-4" /> {ar ? "طباعة الطلب" : "Print order page"}</MenuItem>
              <MenuItem onClick={() => d && openPackingSlip(d, ar)}><IcFile className="h-4 w-4" /> {ar ? "طباعة قسيمة التغليف" : "Print packing slip"}</MenuItem>
            </DropMenu>
          </div>
        )}
      </div>

      {err && <div className="mb-4 rounded-xl bg-amber-50 px-3 py-2.5 text-sm text-amber-800">{orderErrorText(err, ar)}</div>}
      {flash && <div className="mb-4 rounded-xl bg-emerald-50 px-3 py-2.5 text-sm text-emerald-800">{flash}</div>}

      <div className="grid gap-4 lg:grid-cols-3">
        {/* Main column */}
        <div className="space-y-4 lg:col-span-2">
          {/* Editing happens here, in the page, with the order still
              readable beneath it — fulfilment, what has been paid, the
              courier and the timeline are what decide whether an edit is
              sensible, and a dialog hid all four. */}
          {modal === "edit" && d && (
            <OrderEditorPanel
              orderNumber={orderNumber}
              ar={ar}
              lang={lang}
              detail={d}
              initialDiscountFor={discountLine}
              onClose={() => { setModal(null); setDiscountLine(null); }}
              onDone={async (entry, summary) => {
                setModal(null);
                setDiscountLine(null);
                if (entry) setTimeline((prev) => [entry, ...prev]);
                flashOk(summary);
                await load();
              }}
            />
          )}

          {/*
            Fulfillment, as cards rather than one list with an "undo" link.
            What is still to go out, then one card per shipment that went, then
            what was taken off the order — which is how the shop reads an order
            out loud over the phone.
          */}
          {/* Returns & exchanges: in progress first, with the items' pictures. */}
          {returns.length > 0 && (
            <ReturnsCard
              returns={returns}
              ar={ar}
              lang={lang}
              onComplete={(r) => setCompleting(r)}
              onCancel={async (r) => {
                if (!window.confirm(ar ? `إلغاء ${r.reference}؟ لم يتغير شيء بعد في المخزون أو المبلغ.` : `Cancel ${r.reference}? Nothing has moved in stock or money yet.`)) return;
                await run(() => cancelOrderReturn(r.id), ar ? `أُلغي ${r.reference}` : `${r.reference} cancelled`);
              }}
            />
          )}

          <FulfillmentCards
            onDiscount={cancelled ? undefined : (id) => { setDiscountLine(id); setModal("edit"); }}
            d={d}
            loading={loading}
            cancelled={cancelled}
            remaining={remaining}
            shipment={shipment}
            ar={ar}
            lang={lang}
            fm={fm}
            holdLabel={holdLabel}
            fmtTime={fmtTime}
            onFulfill={() => setModal("fulfill")}
            onHold={(h, msg) => run(() => setOrderHold(orderNumber, h), msg)}
            onUndo={undo}
            onDelivered={markDelivered}
            loadingText={t("loading")}
          />

          {/* Payment */}
          <div className="rounded-2xl border border-line bg-surface">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-3">
              <div className="flex items-center gap-2 text-sm font-semibold text-ink">
                <IcCash className="h-4 w-4 text-ink-soft" />
                <StatusPill label={ar ? pm.ar : pm.en} tone={pm.tone} hollow={pm.hollow} />
              </div>
              {d && (
                <div className="flex items-center gap-2">
                  <button
                    onClick={() => run(() => sendOrderInvoice(orderNumber), ar ? "تم إرسال الفاتورة" : "Invoice sent")}
                    disabled={busy}
                    className="btn-outline h-9 disabled:opacity-50"
                    title={mailerReady ? undefined : ar ? "لم يتم إعداد البريد بعد" : "Email not set up yet"}
                  >
                    <IcMail className="h-4 w-4" /> {ar ? "إرسال الفاتورة" : "Send invoice"}
                    {!mailerReady && <span className="ms-1 text-[10px] text-amber-600">●</span>}
                  </button>
                  {d.balance > 0 && !cancelled && (
                    <div className="flex">
                      <button onClick={() => setModal("collect")} className="btn-primary h-9 rounded-e-none">{ar ? "تحصيل الدفع" : "Collect payment"}</button>
                      <DropMenu trigger={<span className="btn-primary flex h-9 cursor-pointer items-center rounded-s-none border-s border-white/20 px-2"><IcChevron className="h-4 w-4 rotate-90" /></span>}>
                        <MenuItem onClick={payByCard}>{ar ? "بطاقة ائتمان (باي موب)" : "Credit card (Paymob)"}</MenuItem>
                        <MenuItem onClick={() => run(() => markOrderPaid(orderNumber), ar ? "تم التعليم كمدفوع" : "Marked as paid")}>{ar ? "تعليم كمدفوع" : "Mark as paid"}</MenuItem>
                      </DropMenu>
                    </div>
                  )}
                </div>
              )}
            </div>
            <div className="space-y-2 px-4 py-3 text-sm">
              <SummaryRow label={ar ? "الإجمالي الفرعي" : "Subtotal"} value={egp(d?.subtotal ?? 0, lang)} />
              {d && d.discountAmount > 0 && (
                <SummaryRow
                  label={`${ar ? "خصم" : "Discount"} · ${discountLabel(d, ar)}`}
                  value={`-${egp(d.discountAmount, lang)}`}
                  muted
                />
              )}
              <SummaryRow label={ar ? "الشحن" : "Shipping"} value={d && d.shipping > 0 ? egp(d.shipping, lang) : (ar ? "مجاني" : "Free")} muted />
              <div className="my-1 border-t border-line" />
              <SummaryRow label={ar ? "الإجمالي" : "Total"} value={egp(d?.total ?? 0, lang)} bold />
              <SummaryRow label={ar ? "المدفوع" : "Paid"} value={egp(d?.amountPaid ?? 0, lang)} muted />
              <SummaryRow label={ar ? "المتبقي" : "Balance"} value={egp(d?.balance ?? 0, lang)} bold />
            </div>

            {d && d.payments.length > 0 && (
              <div className="border-t border-line px-4 py-3">
                <div className="mb-2 text-xs font-medium uppercase tracking-wide text-ink-soft">{ar ? "سجل المدفوعات" : "Payment history"}</div>
                <ul className="space-y-1.5">
                  {d.payments.map((p) => (
                    <li key={p.id} className="flex items-center justify-between text-xs">
                      <span className="text-ink-muted">
                        {p.kind === "refund" ? (ar ? "استرجاع" : "Refund") : (ar ? "دفعة" : "Payment")} · {methodLabel(p.method, ar)} · {fmtTime(p.createdAt)}
                        {p.reference ? <span className="text-ink-soft" dir="ltr"> · {p.reference}</span> : null}
                      </span>
                      <span className={p.kind === "refund" ? "font-semibold text-rose-600" : "font-semibold text-emerald-600"}>
                        {p.kind === "refund" ? "−" : "+"}{egp(p.amount, lang)}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {d && d.amountPaid > 0 && (
              <div className="flex items-center justify-end gap-2 border-t border-line px-4 py-3">
                <button onClick={() => setModal("refund")} className="btn-outline h-9">{ar ? "استرجاع" : "Refund"}</button>
              </div>
            )}
          </div>

          {/* Courier / shipping — fees, settlement and the courier's report:
              operational, and none of it the customer's business. */}
          {d && (
            <div className="no-print rounded-2xl border border-line bg-surface">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-3">
                <div className="flex items-center gap-2 text-sm font-semibold text-ink">
                  <IcCourier className="h-4 w-4 text-ink-soft" />
                  {ar ? "المندوب" : "Courier"}
                  {shipment && <StatusPill label={ar ? SHIPMENT_STATUS[shipment.status].ar : SHIPMENT_STATUS[shipment.status].en} tone={SHIPMENT_STATUS[shipment.status].tone} />}
                </div>
                {!cancelled && (
                  <div className="flex items-center gap-2">
                    {shipment && (
                      <button onClick={() => setModal("fees")} className="btn-outline h-9">
                        {ar ? "الرسوم والوسوم" : "Fees & tags"}
                      </button>
                    )}
                    <button onClick={() => setModal("assign")} className="btn-outline h-9">
                      {shipment ? (ar ? "إعادة التعيين" : "Reassign") : (ar ? "تعيين مندوب" : "Assign courier")}
                    </button>
                  </div>
                )}
              </div>
              {!shipment ? (
                <div className="px-4 py-4 text-sm text-ink-soft">{ar ? "لم يُعيَّن مندوب لهذا الطلب بعد." : "No courier assigned to this order yet."}</div>
              ) : (
                <div className="space-y-3 px-4 py-3">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
                    <span className="font-medium text-ink">{shipment.courierName || "—"}</span>
                    <span className="text-ink-muted">{ar ? "الأجر" : "Fee"}: {egp(shipment.fee, lang)}</span>
                  </div>

                  {/* Pending report awaiting confirmation */}
                  {shipment.reportedStatus ? (
                    <div className="rounded-xl border border-amber-200 bg-amber-50 p-3">
                      <div className="mb-1 flex items-center gap-2 text-xs font-semibold text-amber-800">
                        {ar ? "تقرير المندوب — بانتظار التأكيد" : "Courier report — awaiting confirmation"}
                      </div>
                      <div className="text-sm text-amber-900">
                        {ar ? SHIPMENT_STATUS[shipment.reportedStatus].ar : SHIPMENT_STATUS[shipment.reportedStatus].en}
                        {(shipment.reportedStatus === "delivered" || shipment.reportedStatus === "partial") && <> · {ar ? "حصّل" : "collected"} {egp(shipment.reportedCash ?? 0, lang)} · {collectionMethodLabel(shipment.reportedMethod, ar)}</>}
                      </div>
                      {shipment.reportedNote && <div className="mt-0.5 text-xs text-amber-800/80">{shipment.reportedNote}</div>}
                      {shipment.reportedProofUrl && (
                        <a href={shipment.reportedProofUrl} target="_blank" rel="noopener noreferrer" className="mt-2 inline-block">
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img src={shipment.reportedProofUrl} alt="" className="h-16 w-16 rounded-lg border border-amber-200 object-cover" />
                        </a>
                      )}
                      <button
                        onClick={() => run(() => confirmCourierReport(orderNumber), ar ? "تم تأكيد التقرير" : "Report confirmed")}
                        disabled={busy}
                        className="btn-primary mt-2 h-8 px-4 text-xs disabled:opacity-50"
                      >
                        {ar ? "تأكيد التقرير" : "Confirm report"}
                      </button>
                    </div>
                  ) : shipment.confirmedAt ? (
                    <>
                      <div className="text-xs text-ink-soft">
                        {ar ? "آخر تأكيد" : "Confirmed"}: {new Date(shipment.confirmedAt).toLocaleString(ar ? "ar-EG" : "en-US", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}
                        {shipment.cashCollected > 0 && <> · {ar ? "حُصّل" : "collected"} {egp(shipment.cashCollected, lang)} · {collectionMethodLabel(shipment.collectedMethod, ar)}</>}
                      </div>
                      {shipment.proofUrl && (
                        <a href={shipment.proofUrl} target="_blank" rel="noopener noreferrer" className="mt-2 inline-block">
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img src={shipment.proofUrl} alt="" className="h-16 w-16 rounded-lg border border-line object-cover" />
                        </a>
                      )}
                    </>
                  ) : (
                    <div className="text-xs text-ink-soft">{ar ? "بانتظار تحديث المندوب من بوابته." : "Waiting for the courier to update from their portal."}</div>
                  )}

                  {/* Admin fees / split plan / tags / comment */}
                  {(() => {
                    const adminPlan = (shipment.payments ?? []).filter((p) => p.actor === "admin" && p.kind === "payment");
                    const hasAnything = shipment.holdFee > 0 || shipment.depositFee > 0 || shipment.tags.length > 0 || !!shipment.adminComment || adminPlan.length > 0;
                    if (!hasAnything) return null;
                    return (
                    <div className="space-y-2 rounded-xl border border-line bg-surface-page/60 p-3">
                      {(shipment.holdFee > 0 || shipment.depositFee > 0) && (
                        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
                          {shipment.holdFee > 0 && (
                            <span className="text-ink-muted">
                              {ar ? "رسوم حجز" : "Hold fee"}: <span className="font-semibold text-ink">{egp(shipment.holdFee, lang)}</span>
                              {shipment.holdActive ? (
                                <span className="ms-1 text-rose-600">{ar ? "(نشطة)" : "(active)"}</span>
                              ) : (
                                <span className="ms-1 text-emerald-600">{ar ? "(مُزالة)" : "(removed)"}</span>
                              )}
                            </span>
                          )}
                          {shipment.depositFee > 0 && (
                            <span className="text-ink-muted">
                              {ar ? "وديعة" : "Deposit"}: <span className="font-semibold text-ink">{egp(shipment.depositFee, lang)}</span>
                            </span>
                          )}
                        </div>
                      )}
                      {adminPlan.length > 0 && (
                        <div className="text-xs">
                          <div className="mb-1 font-medium text-ink-soft">{ar ? "خطة تقسيم الدفع" : "Split payment plan"}</div>
                          <div className="flex flex-wrap gap-1.5">
                            {adminPlan.map((p, i) => (
                              <span key={i} className="rounded-lg bg-surface px-2 py-1 text-ink-muted ring-1 ring-line">
                                {collectionMethodLabel(p.method, ar)}: <span className="font-semibold text-ink">{egp(p.amount, lang)}</span>
                              </span>
                            ))}
                          </div>
                        </div>
                      )}
                      {shipment.tags.length > 0 && (
                        <div className="flex flex-wrap gap-1.5">
                          {shipment.tags.map((tg) => (
                            <span key={tg} className="rounded-full bg-brand-50 px-2 py-0.5 text-[11px] font-medium text-brand-700">{tg}</span>
                          ))}
                        </div>
                      )}
                      {shipment.adminComment && <div className="text-xs text-ink-muted">{shipment.adminComment}</div>}
                    </div>
                    );
                  })()}

                  {/* Courier photo gallery */}
                  {shipment.images.length > 0 && (
                    <div className="flex flex-wrap gap-2">
                      {shipment.images.map((url) => (
                        <a key={url} href={url} target="_blank" rel="noopener noreferrer">
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img src={url} alt="" className="h-16 w-16 rounded-lg border border-line object-cover" />
                        </a>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {/* Timeline — staff comments: never printed. */}
          <div className="no-print">
            <TimelineCard
              orderNumber={orderNumber}
              ar={ar}
              entries={timeline}
              onPosted={(e) => setTimeline((prev) => [e, ...prev])}
              onChanged={(e) => setTimeline((prev) => prev.map((x) => (x.id === e.id ? e : x)))}
              fmtTime={fmtTime}
            />
          </div>
        </div>

        {/* Sidebar */}
        <div className="space-y-4">
          <div className="no-print">
            <NotesCard
              orderNumber={orderNumber}
              ar={ar}
              initial={d?.adminNote ?? ""}
              onLogged={(e) => setTimeline((prev) => [e, ...prev])}
              onSaved={(note) =>
                setD((prev) => (prev ? { ...prev, adminNote: note || null } : prev))
              }
            />
          </div>

          <div className="rounded-2xl border border-line bg-surface px-4 py-3">
            <div className="mb-2 flex items-center justify-between">
              <span className="text-sm font-semibold text-ink">{ar ? "العميل" : "Customer"}</span>
              {d && (
                <button
                  onClick={() => setModal("customer")}
                  title={ar ? "تعديل بيانات العميل" : "Edit customer details"}
                  aria-label={ar ? "تعديل بيانات العميل" : "Edit customer details"}
                  className="text-ink-soft hover:text-ink"
                >
                  <IcEdit className="h-4 w-4" />
                </button>
              )}
            </div>
            <div className="text-sm font-medium text-ink">{d?.customerName || "—"}</div>
            {conv && <div className="mt-0.5 text-sm text-brand-600">{ar ? `${num(conv.totalOrders, lang)} طلب` : `${conv.totalOrders} order${conv.totalOrders === 1 ? "" : "s"}`}</div>}
            <div className="mt-3 text-xs font-medium uppercase tracking-wide text-ink-soft">{ar ? "معلومات التواصل" : "Contact information"}</div>
            {d?.customerEmail ? <div className="mt-1 text-sm text-brand-600" dir="ltr">{d.customerEmail}</div> : <div className="mt-1 text-sm text-ink-soft">{ar ? "لا يوجد بريد" : "No email"}</div>}
            <div className="mt-0.5 text-sm text-ink-muted" dir="ltr">{d?.phone || ""}</div>

            <div className="mt-3 text-xs font-medium uppercase tracking-wide text-ink-soft">{ar ? "عنوان الشحن" : "Shipping address"}</div>
            <div className="mt-1 text-sm text-ink-muted">
              {[d?.address, d?.city, d?.governorate].filter(Boolean).join("، ") || "—"}
              {(d?.address || d?.city || d?.governorate) ? `، ${ar ? "مصر" : "Egypt"}` : ""}
            </div>
            {(d?.address || d?.city || d?.governorate) && (
              <a href={`https://www.google.com/maps/search/${encodeURIComponent([d?.address, d?.city, d?.governorate, "Egypt"].filter(Boolean).join(", "))}`} target="_blank" rel="noopener noreferrer" className="mt-1 inline-block text-sm text-brand-600 hover:underline">
                {ar ? "عرض الخريطة" : "View map"}
              </a>
            )}

            {(d?.preferredDeliveryDate || d?.preferredDeliverySlot) && (
              <>
                <div className="mt-3 text-xs font-medium uppercase tracking-wide text-ink-soft">{ar ? "موعد التوصيل المطلوب" : "Requested delivery"}</div>
                <div className="mt-1 text-sm font-medium text-ink">
                  {[
                    d?.preferredDeliveryDate ? new Date(d.preferredDeliveryDate).toLocaleDateString(ar ? "ar-EG" : "en-GB", { weekday: "long", day: "numeric", month: "short" }) : null,
                    slotLabel(d?.preferredDeliverySlot ?? null, ar ? "ar" : "en") || null,
                  ].filter(Boolean).join(" · ")}
                </div>
              </>
            )}
          </div>

          {/* Conversion summary — what this customer is worth: internal. */}
          {conv && (
            <div className="no-print rounded-2xl border border-line bg-surface px-4 py-3">
              <div className="mb-2 text-sm font-semibold text-ink">{ar ? "ملخّص التحويل" : "Conversion summary"}</div>
              <ul className="space-y-1.5 text-sm text-ink-muted">
                <li>🛍️ {ar ? `هذا طلبهم رقم ${num(conv.orderIndex, lang)}` : `This is their ${ordinal(conv.orderIndex)} order`}</li>
                <li>💳 {ar ? `أنفقوا ${egp(conv.totalSpent, lang)} إجمالاً` : `${egp(conv.totalSpent, lang)} spent across ${conv.totalOrders} order${conv.totalOrders === 1 ? "" : "s"}`}</li>
                {conv.firstOrderAt && <li>📅 {ar ? `أول طلب ${fmt(conv.firstOrderAt)}` : `First order ${fmt(conv.firstOrderAt)}`}</li>}
              </ul>
              <button onClick={() => setModal("conversion")} className="mt-2 text-sm text-brand-600 hover:underline">{ar ? "عرض التفاصيل" : "View conversion details"}</button>
            </div>
          )}

          {/* Order risk — a judgement about the customer. Never printed:
              handing someone a sheet that scores them is indefensible. */}
          {conv && (
            <div className="no-print rounded-2xl border border-line bg-surface px-4 py-3">
              <div className="mb-2 text-sm font-semibold text-ink">{ar ? "مخاطر الطلب" : "Order risk"}</div>
              <RiskBar risk={conv.risk} ar={ar} />
              <p className="mt-2 text-sm text-ink-muted">{conv.riskReason}</p>
            </div>
          )}

          {/* Tags — staff labels. */}
          {d && <div className="no-print"><TagsCard orderNumber={orderNumber} ar={ar} initial={d.tags} /></div>}
        </div>
      </div>

      {/* Modals */}
      {modal === "collect" && d && (
        <PaymentModal kind="payment" orderNumber={orderNumber} defaultAmount={d.balance} maxAmount={d.balance} ar={ar} lang={lang} onClose={() => setModal(null)} onDone={async () => { setModal(null); await load(); }} />
      )}
      {modal === "refund" && d && (
        <PaymentModal kind="refund" orderNumber={orderNumber} defaultAmount={d.amountPaid} maxAmount={d.amountPaid} ar={ar} lang={lang} onClose={() => setModal(null)} onDone={async () => { setModal(null); await load(); }} />
      )}
      {modal === "fulfill" && d && (
        <FulfillModal
          orderNumber={orderNumber}
          items={d.items}
          ar={ar}
          lang={lang}
          onClose={() => setModal(null)}
          onDone={async () => { setModal(null); await load(); }}
        />
      )}
      {modal === "cancel" && (
        <CancelModal orderNumber={orderNumber} ar={ar} onClose={() => setModal(null)} onDone={async (msg) => { setModal(null); flashOk(msg); await load(); }} />
      )}
      {modal === "conversion" && conv && (
        <ConversionModal conv={conv} ar={ar} lang={lang} fmt={fmt} onClose={() => setModal(null)} />
      )}
      {modal === "assign" && (
        <AssignCourierModal
          orderNumber={orderNumber}
          ar={ar}
          couriers={couriers}
          current={shipment}
          onClose={() => setModal(null)}
          onDone={async () => { setModal(null); flashOk(ar ? "تم تعيين المندوب" : "Courier assigned"); await load(); }}
        />
      )}
      {modal === "fees" && shipment && (
        <ShipmentFeesModal
          orderNumber={orderNumber}
          ar={ar}
          shipment={shipment}
          onClose={() => setModal(null)}
          onDone={async () => { setModal(null); flashOk(ar ? "تم الحفظ" : "Saved"); await load(); }}
        />
      )}
      {modal === "customer" && d && (
        <CustomerModal
          orderNumber={orderNumber}
          ar={ar}
          detail={d}
          onClose={() => setModal(null)}
          onDone={async (entry, summary) => {
            setModal(null);
            if (entry) setTimeline((prev) => [entry, ...prev]);
            flashOk(summary);
            await load();
          }}
        />
      )}
      {completing && (
        <CompleteReturnModal
          request={completing}
          ar={ar}
          lang={lang}
          onClose={() => setCompleting(null)}
          onDone={async (res) => {
            const ref = completing.reference;
            setCompleting(null);
            const parts = [
              `${ref} ${ar ? "اكتمل" : "completed"}`,
              res.refunded > 0 ? `${ar ? "استرجاع" : "refunded"} ${egp(res.refunded, lang)}` : null,
              res.owed > 0 ? `${ar ? "مستحق على العميل" : "customer owes"} ${egp(res.owed, lang)}` : null,
              `${ar ? "إجمالي الطلب" : "order total"} ${egp(res.total, lang)}`,
            ].filter(Boolean);
            flashOk(parts.join(" · "));
            await load();
          }}
        />
      )}
      {modal === "return" && d && (
        <ReturnModal
          orderNumber={orderNumber}
          ar={ar}
          lang={lang}
          onClose={() => setModal(null)}
          onDone={async (summary) => {
            setModal(null);
            const kindWord = summary.kind === "exchange" ? (ar ? "استبدال" : "Exchange") : (ar ? "إرجاع" : "Return");
            flashOk(
              ar
                ? `${kindWord} ${summary.reference} قيد التنفيذ · أكمليه عند وصول القطع`
                : `${kindWord} ${summary.reference} in progress · complete it when the items are back`,
            );
            await load();
          }}
        />
      )}
    </div>
  );

  async function undo(id: string) {
    // Undo can now be refused — a delivered fulfillment is a return, not an
    // undo — so the answer has to be read rather than assumed.
    const res = await undoFulfillment(id);
    if (!res.ok) {
      setErr(orderErrorText(res.error, ar));
      return;
    }
    flashOk(ar ? "تم التراجع" : "Fulfillment undone");
    await load();
  }

  async function markDelivered(id: string) {
    const res = await markFulfillmentDelivered(id);
    if (!res.ok) {
      setErr(orderErrorText(res.error, ar));
      return;
    }
    flashOk(ar ? "تم تعليمه كمُسلَّم" : "Marked delivered");
    await load();
  }
  async function payByCard() {
    setBusy(true);
    const res = await createPaymobCheckout(orderNumber);
    setBusy(false);
    if (res.ok) {
      window.open(res.data.url, "_blank", "noopener");
      flashOk(ar ? "تم فتح صفحة الدفع بالبطاقة" : "Opened Paymob card checkout");
    } else setErr(res.error);
  }
}

function ordinal(n: number): string {
  const s = ["th", "st", "nd", "rd"], v = n % 100;
  return n + (s[(v - 20) % 10] || s[v] || s[0]);
}

// Open the packing slip in its own window and print it. The sheet itself is
// built by packingSlipHtml, which is plain data in and HTML out so it can be
// rendered and checked without a browser.
function openPackingSlip(d: OrderDetail, ar: boolean) {
  const html = packingSlipHtml(
    {
      orderNumber: d.orderNumber,
      customerName: d.customerName,
      phone: d.phone,
      address: d.address,
      city: d.city,
      governorate: d.governorate,
      createdAt: d.createdAt,
      subtotal: d.subtotal,
      shipping: d.shipping,
      total: d.total,
      discountAmount: d.discountAmount,
      discountCode: d.discountCode,
      amountPaid: d.amountPaid,
      balance: d.balance,
      items: d.items.map((li) => ({
        productName: li.productName,
        variantTitle: li.variantTitle,
        sku: li.sku,
        price: li.price,
        quantity: li.quantity,
      })),
    },
    ar,
    {
      paymentLabel: methodLabel(d.paymentMethod, ar),
      deliveryLabel: [
        d.preferredDeliveryDate
          ? new Date(d.preferredDeliveryDate).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" })
          : null,
        slotLabel(d.preferredDeliverySlot ?? null, ar ? "ar" : "en") || null,
      ].filter(Boolean).join(" · "),
    },
  );

  const w = window.open("", "_blank", "width=800,height=900");
  if (!w) return;
  w.document.open();
  w.document.write(html);
  w.document.close();
}

// ---- Small dropdown menu primitive ------------------------------------------
function DropMenu({ trigger, children }: { trigger: ReactNode; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="relative">
      <div onClick={() => setOpen((o) => !o)}>{trigger}</div>
      {open && (
        <>
          <div className="fixed inset-0 z-40" onClick={() => setOpen(false)} />
          <div className="absolute z-50 mt-1 min-w-[210px] overflow-hidden rounded-xl border border-line bg-surface p-1 shadow-lg end-0" onClick={() => setOpen(false)}>
            {children}
          </div>
        </>
      )}
    </div>
  );
}
function MenuItem({ onClick, children, danger }: { onClick: () => void; children: ReactNode; danger?: boolean }) {
  return (
    <button onClick={onClick} className={`flex w-full items-center gap-2 rounded-lg px-3 py-2 text-start text-sm hover:bg-surface-page ${danger ? "text-rose-600" : "text-ink"}`}>
      {children}
    </button>
  );
}

function RiskBar({ risk, ar }: { risk: "low" | "medium" | "high"; ar: boolean }) {
  const map = { low: { w: "33%", c: "bg-emerald-500", label: ar ? "منخفض" : "Low" }, medium: { w: "66%", c: "bg-amber-500", label: ar ? "متوسط" : "Medium" }, high: { w: "100%", c: "bg-rose-500", label: ar ? "مرتفع" : "High" } }[risk];
  return (
    <div>
      <div className="h-1.5 w-full overflow-hidden rounded-full bg-surface-page"><div className={`h-full ${map.c}`} style={{ width: map.w }} /></div>
      <div className="mt-1 text-xs font-medium text-ink">{map.label}</div>
    </div>
  );
}

// ---- Notes card -------------------------------------------------------------
/**
 * The order's note: added to as often as the order needs, never rewritten.
 *
 * The box only ever takes the NEW line. What is already on the order is shown
 * above it and is not editable here, which is both the rule saveAdminNote
 * enforces and the only honest way to draw it — a textarea pre-filled with
 * text you are not allowed to change is a trap.
 *
 * Every state this can be in says so out loud. It used to fail silently: the
 * error was rendered in the branch that is hidden while you are typing, so a
 * refused save looked exactly like a save that did nothing.
 */
/**
 * Fulfillment, as Shopify shows it: what is still to go out, one card per
 * shipment that already went, and what was taken off the order.
 *
 * The only subtle part is who gets to say "delivered". The shop runs its own
 * couriers and courier_shipments.order_id is UNIQUE (0045) — ONE shipment per
 * ORDER, with nothing on it naming a fulfillment. So the courier can only be
 * said to be reporting on a particular box when the order has exactly one. Two
 * cards and one shipment, and showing the courier's status on both would be a
 * guess; neither claims it, and the manual button is offered instead. The same
 * rule is in order_fulfillment_mark_delivered, which is what actually enforces
 * it — src/lib/fulfillment.ts holds the one copy both sides read.
 */
function FulfillmentCards({
  d, loading, cancelled, remaining, shipment, ar, lang, fm, holdLabel, fmtTime,
  onFulfill, onHold, onUndo, onDelivered, loadingText, onDiscount,
}: {
  /** The item's Discount button; absent on a cancelled order. */
  onDiscount?: (lineId: string) => void;
  d: OrderDetail | null;
  loading: boolean;
  cancelled: boolean;
  remaining: number;
  shipment: Shipment | null;
  ar: boolean;
  lang: Lang;
  fm: StatusMeta;
  holdLabel: string | null;
  fmtTime: (s: string) => string;
  onFulfill: () => void;
  onHold: (hold: "in_progress" | "on_hold" | null, msg: string) => void;
  onUndo: (id: string) => void;
  onDelivered: (id: string) => void;
  loadingText: string;
}) {
  if (loading) {
    return (
      <div className="rounded-2xl border border-line bg-surface px-4 py-4 text-sm text-ink-soft">
        {loadingText}
      </div>
    );
  }
  if (!d) return null;

  const outstanding = d.items.filter((li) => remainingOf(li) > 0);
  const live = d.fulfillments.length;
  const speaks = courierSpeaksFor({ hasShipment: Boolean(shipment), liveFulfillments: live });

  return (
    <div className="space-y-4">
      {/* ---- still to go out ------------------------------------------- */}
      {outstanding.length > 0 && (
        <div className="rounded-2xl border border-line bg-surface">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-3">
            <div className="flex items-center gap-2 text-sm font-semibold text-ink">
              <IcCourier className="h-4 w-4 text-ink-soft" />
              <StatusPill label={ar ? "غير مُنفّذ" : "Unfulfilled"} tone="neutral" hollow />
              <span className="text-xs font-normal text-ink-soft">
                {ar ? `${num(remaining, lang)} قطعة` : `${remaining} item${remaining === 1 ? "" : "s"}`}
              </span>
              {holdLabel && <StatusPill label={holdLabel} tone="warning" />}
            </div>
            {!cancelled && (
              <div className="no-print flex">
                <button onClick={onFulfill} disabled={remaining === 0} className="btn-primary h-9 rounded-e-none disabled:opacity-50">
                  {ar ? "تعليم كمنفّذ" : "Mark as fulfilled"}
                </button>
                <DropMenu trigger={<span className="btn-primary flex h-9 cursor-pointer items-center rounded-s-none border-s border-white/20 px-2"><IcChevron className="h-4 w-4 rotate-90" /></span>}>
                  <MenuItem onClick={() => onHold("in_progress", ar ? "قيد التنفيذ" : "Marked in progress")}>{ar ? "تعليم قيد التنفيذ" : "Mark as in progress"}</MenuItem>
                  <MenuItem onClick={() => onHold("on_hold", ar ? "تم التعليق" : "Placed on hold")}>{ar ? "تعليق" : "Mark as on hold"}</MenuItem>
                  {d.fulfillmentHold && <MenuItem onClick={() => onHold(null, ar ? "أُزيل التعليق" : "Hold cleared")}>{ar ? "إزالة التعليق" : "Clear hold"}</MenuItem>}
                </DropMenu>
              </div>
            )}
          </div>
          {/*
            Remaining quantities only. The old card listed every line with
            "1 of 3 fulfilled" beside it, which reads as the order's history
            rather than as the pick list this card is for.
          */}
          <div className="divide-y divide-line">
            {outstanding.map((li) => (
              <LineRow
                key={li.id}
                name={li.productName}
                variantTitle={li.variantTitle}
                sku={li.sku}
                imageUrl={li.imageUrl}
                price={li.price}
                originalPrice={li.originalPrice}
                discountLabel={li.discountLabel}
                quantity={remainingOf(li)}
                onDiscount={onDiscount ? () => onDiscount(li.id) : undefined}
                lang={lang}
                ar={ar}
              />
            ))}
          </div>
        </div>
      )}

      {/* ---- one card per shipment that went --------------------------- */}
      {d.fulfillments.map((f) => (
        <FulfillmentCard
          key={f.id}
          f={f}
          orderNumber={d.orderNumber}
          items={d.items}
          speaks={speaks}
          hasShipment={Boolean(shipment)}
          liveFulfillments={live}
          shipment={shipment}
          cancelled={cancelled}
          onDiscount={onDiscount}
          ar={ar}
          lang={lang}
          fmtTime={fmtTime}
          onUndo={onUndo}
          onDelivered={onDelivered}
        />
      ))}

      {/* ---- nothing at all ------------------------------------------- */}
      {outstanding.length === 0 && d.fulfillments.length === 0 && (
        <div className="rounded-2xl border border-line bg-surface">
          <div className="flex items-center gap-2 border-b border-line px-4 py-3 text-sm font-semibold text-ink">
            <IcCourier className="h-4 w-4 text-ink-soft" />
            <StatusPill label={ar ? fm.ar : fm.en} tone={fm.tone} hollow={fm.hollow} />
          </div>
          <div className="px-4 py-4 text-sm text-ink-soft">{ar ? "لا توجد أصناف." : "No line items."}</div>
        </div>
      )}

      {/* ---- what was taken off the order ----------------------------- */}
      {d.removedItems.length > 0 && (
        <div className="rounded-2xl border border-line bg-surface opacity-70">
          <div className="flex items-center gap-2 border-b border-line px-4 py-3 text-sm font-semibold text-ink-soft">
            <IcCourier className="h-4 w-4 text-ink-soft" />
            {ar ? "مُزال" : "Removed"}
            <span className="text-xs font-normal text-ink-soft">
              {ar ? `${num(d.removedItems.length, lang)} سطر` : `${d.removedItems.length} line${d.removedItems.length === 1 ? "" : "s"}`}
            </span>
          </div>
          <div className="divide-y divide-line">
            {d.removedItems.map((r) => (
              <div key={r.id} className="grayscale">
                <LineRow
                  name={r.productName}
                  variantTitle={r.variantTitle}
                  sku={r.sku}
                  imageUrl={r.imageUrl}
                  price={r.price}
                  quantity={r.quantity}
                  lang={lang}
                  ar={ar}
                  struck
                  footnote={
                    r.fulfilledQuantity > 0
                      ? ar
                        ? `أُزيل ${fmtTime(r.removedAt)} · كان ${num(r.fulfilledQuantity, lang)} منه قد خرج`
                        : `Removed ${fmtTime(r.removedAt)} · ${r.fulfilledQuantity} of it had already gone out`
                      : ar
                        ? `أُزيل ${fmtTime(r.removedAt)}`
                        : `Removed ${fmtTime(r.removedAt)}`
                  }
                />
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

/** One fulfillment: #33-F1, what was in it, and who says it arrived. */
function FulfillmentCard({
  f, orderNumber, items, speaks, hasShipment, liveFulfillments, shipment, cancelled,
  ar, lang, fmtTime, onUndo, onDelivered, onDiscount,
}: {
  onDiscount?: (lineId: string) => void;
  f: OrderFulfillmentRow;
  orderNumber: string;
  items: OrderDetail["items"];
  speaks: boolean;
  hasShipment: boolean;
  liveFulfillments: number;
  shipment: Shipment | null;
  cancelled: boolean;
  ar: boolean;
  lang: Lang;
  fmtTime: (s: string) => string;
  onUndo: (id: string) => void;
  onDelivered: (id: string) => void;
}) {
  const units = f.items.reduce((s, i) => s + i.quantity, 0);
  // The courier's word where it is about this box, ours where we set it.
  const courierDelivered = speaks && shipment ? shipment.status === "delivered" : false;
  const delivered = Boolean(f.deliveredAt) || courierDelivered;
  const offerManual = !cancelled && canMarkDelivered(f, { hasShipment, liveFulfillments });

  return (
    <div className="rounded-2xl border border-line bg-surface">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-3">
        <div className="flex flex-wrap items-center gap-2 text-sm font-semibold text-ink">
          <IcCourier className="h-4 w-4 text-ink-soft" />
          <StatusPill
            label={delivered ? (ar ? "تم التسليم" : "Delivered") : ar ? "مُنفّذ" : "Fulfilled"}
            tone="success"
          />
          <span dir="ltr" className="text-sm font-semibold text-ink">{fulfillmentName(orderNumber, f.sequence)}</span>
          <span className="text-xs font-normal text-ink-soft">
            {fmtTime(f.createdAt)} · {ar ? `${num(units, lang)} قطعة` : `${units} item${units === 1 ? "" : "s"}`}
          </span>
        </div>
        {!cancelled && !f.deliveredAt && (
          <button onClick={() => onUndo(f.id)} className="no-print text-xs text-rose-500 hover:underline">
            {ar ? "تراجع" : "Undo"}
          </button>
        )}
      </div>

      <div className="divide-y divide-line">
        {f.items.map((fi, i) => {
          // The order line, for the picture and the variant — matched by name,
          // because a line removed later takes its id with it.
          const line = items.find((li) => li.productName === fi.productName);
          return (
            <LineRow
              key={`${f.id}-${i}`}
              name={fi.productName}
              variantTitle={line?.variantTitle ?? null}
              sku={line?.sku ?? null}
              imageUrl={line?.imageUrl ?? null}
              price={line?.price ?? 0}
              originalPrice={line?.originalPrice ?? null}
              discountLabel={line?.discountLabel ?? null}
              quantity={fi.quantity}
              onDiscount={onDiscount && line ? () => onDiscount(line.id) : undefined}
              lang={lang}
              ar={ar}
              hidePrice={!line}
            />
          );
        })}
      </div>

      {/* ---- who says it arrived -------------------------------------- */}
      <div className="border-t border-line px-4 py-3 text-xs">
        {f.tracking && (
          <div className="mb-2 text-ink-soft">
            {ar ? "مرجع" : "Reference"}: <span dir="ltr" className="text-ink">{f.tracking}</span>
          </div>
        )}

        {speaks && shipment ? (
          /* One fulfillment, one shipment: this card IS that shipment. */
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-ink-soft">{ar ? "المندوب" : "Courier"}:</span>
            <span className="font-medium text-ink">{shipment.courierName || (ar ? "غير معيَّن" : "Unassigned")}</span>
            <StatusPill
              label={ar ? SHIPMENT_STATUS[shipment.status].ar : SHIPMENT_STATUS[shipment.status].en}
              tone={SHIPMENT_STATUS[shipment.status].tone}
            />
            {shipment.reportedStatus && !shipment.confirmedAt && (
              <span className="text-amber-700">
                {ar ? "بانتظار التأكيد" : "awaiting confirmation"}
                {" · "}
                {ar ? SHIPMENT_STATUS[shipment.reportedStatus].ar : SHIPMENT_STATUS[shipment.reportedStatus].en}
              </span>
            )}
          </div>
        ) : hasShipment ? (
          /*
            Several fulfilments and one shipment. Saying which one the courier
            carried would be invention, so this says what is actually known and
            points at the card that owns it.
          */
          <div className="text-ink-soft">
            {ar
              ? "المندوب يتابع الطلب كشحنة واحدة، فلا يمكن ربط حالته بهذه الشحنة بالتحديد — انظري بطاقة المندوب بالأسفل."
              : "The courier tracks this order as a single shipment, so its status can't be pinned to this fulfillment — see the courier card below."}
          </div>
        ) : (
          <div className="text-ink-soft">
            {ar ? "لا يوجد مندوب لهذا الطلب." : "No courier on this order."}
          </div>
        )}

        {f.deliveredAt && (
          <div className="mt-2 text-ink-soft">
            {ar ? "سُلّم يدوياً" : "Marked delivered by hand"} · {fmtTime(f.deliveredAt)}
            {f.deliveredBy ? ` · ${f.deliveredBy}` : ""}
          </div>
        )}

        {offerManual && (
          <button onClick={() => onDelivered(f.id)} className="no-print btn-outline mt-2 h-8 px-3 text-xs">
            {ar ? "تعليم كمُسلَّم" : "Mark as delivered"}
          </button>
        )}
      </div>
    </div>
  );
}

/** One product row, shared by all three kinds of card. */
function LineRow({
  name, variantTitle, sku, imageUrl, price, quantity, lang, ar, struck, footnote, hidePrice, originalPrice, discountLabel, onDiscount,
}: {
  onDiscount?: () => void;
  originalPrice?: number | null;
  discountLabel?: string | null;
  name: string;
  variantTitle: string | null;
  sku: string | null;
  imageUrl: string | null;
  price: number;
  quantity: number;
  lang: Lang;
  ar: boolean;
  struck?: boolean;
  footnote?: string;
  hidePrice?: boolean;
}) {
  return (
    <div className="flex items-center gap-3 px-4 py-3">
      <div className="h-12 w-12 shrink-0 overflow-hidden rounded-lg border border-line bg-surface-page">
        {imageUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={imageUrl} alt="" className="h-full w-full object-cover" />
        ) : null}
      </div>
      <div className="min-w-0 flex-1">
        <div className={`line-clamp-1 text-sm font-medium text-ink ${struck ? "line-through" : ""}`}>{name}</div>
        <div className="text-xs text-ink-soft">
          {variantTitle ? `${variantTitle} · ` : ""}
          {sku ? <span dir="ltr">{sku}</span> : null}
        </div>
        {footnote && <div className="mt-0.5 text-xs text-ink-soft">{footnote}</div>}
        {onDiscount && (
          <button onClick={onDiscount} className="no-print mt-0.5 text-xs font-medium text-brand-700 hover:underline">
            {originalPrice != null && originalPrice > price ? (ar ? "تغيير الخصم" : "Change discount") : ar ? "+ خصم" : "+ Discount"}
          </button>
        )}
      </div>
      <div className="text-end text-sm">
        {hidePrice ? (
          <div className="text-ink-muted">×{num(quantity, lang)}</div>
        ) : (
          <>
            <div className="text-ink-muted">
              {originalPrice != null && originalPrice > price && <span className="me-1 text-xs text-ink-soft line-through">{egp(originalPrice, lang)}</span>}
              {egp(price, lang)} × {num(quantity, lang)}
            </div>
            {originalPrice != null && originalPrice > price && discountLabel && (
              <div className="text-[11px] font-medium text-emerald-700" dir="auto">{discountLabel}</div>
            )}
            <div className="font-semibold text-ink">{egp(price * quantity, lang)}</div>
          </>
        )}
      </div>
    </div>
  );
}

function NotesCard({ orderNumber, ar, initial, onLogged, onSaved }: {
  orderNumber: string;
  ar: boolean;
  initial: string;
  onLogged: (e: TimelineEntry) => void;
  /** Hand the saved text back so the page stops showing the old note. */
  onSaved: (note: string) => void;
}) {
  const [text, setText] = useState("");
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const existing = initial.trim();
  // The whole note is in the box, so it can be reworded or cleared. The
  // wording before the save is kept on the timeline by the action.
  const next = text.trim();

  function open() {
    setText(existing);
    setErr(null);
    setEditing(true);
  }

  function cancel() {
    setText("");
    setErr(null);
    setEditing(false);
  }

  async function save() {
    if (busy) return;
    if (next === existing) { cancel(); return; }
    setErr(null);
    setBusy(true);
    const res = await saveAdminNote(orderNumber, next);
    setBusy(false);
    if (!res.ok) { setErr(orderErrorText(res.error, ar)); return; }
    // The save records the change on the timeline; show it straight away
    // rather than making the merchant reload to see what they just did.
    if (res.data) onLogged(res.data);
    // And tell the page, or `initial` keeps the stale text.
    onSaved(next);
    setText("");
    setEditing(false);
    setSaved(true);
    setTimeout(() => setSaved(false), 1500);
  }

  return (
    <div className="rounded-2xl border border-line bg-surface px-4 py-3">
      <div className="mb-2 flex items-center justify-between">
        <span className="text-sm font-semibold text-ink">{ar ? "ملاحظة" : "Note"}</span>
        {!editing && (
          <button
            onClick={open}
            title={existing ? (ar ? "تعديل الملاحظة" : "Edit the note") : (ar ? "إضافة ملاحظة" : "Add a note")}
            aria-label={existing ? (ar ? "تعديل الملاحظة" : "Edit the note") : (ar ? "إضافة ملاحظة" : "Add a note")}
            className="text-ink-soft hover:text-ink"
          >
            <IcEdit className="h-4 w-4" />
          </button>
        )}
      </div>

      {!editing && (
        <p className="whitespace-pre-wrap text-sm text-ink-muted" dir="auto">
          {existing || (ar ? "لا توجد ملاحظة بعد." : "No note yet.")}
          {saved && <span className="ms-2 text-emerald-600">✓</span>}
        </p>
      )}

      {editing && (
        <div>
          <textarea
            value={text}
            onChange={(e) => setText(e.target.value)}
            rows={4}
            autoFocus
            dir="auto"
            placeholder={ar ? "اكتبي ملاحظة…" : "Write a note…"}
            className="w-full rounded-lg border border-line bg-surface px-3 py-2 text-sm outline-none focus:border-brand-600"
          />
          {existing && (
            <p className="mt-1 text-xs text-ink-soft">
              {ar
                ? "النص السابق يبقى محفوظاً في سجل الطلب."
                : "The previous wording stays in the order's history."}
            </p>
          )}
          {err && <p className="mt-1 text-xs text-rose-600">{err}</p>}
          <div className="mt-2 flex justify-end gap-2">
            <button onClick={cancel} className="btn-outline h-8 px-3 text-xs">
              {ar ? "إلغاء" : "Cancel"}
            </button>
            <button
              onClick={save}
              disabled={busy}
              className="btn-primary h-8 px-3 text-xs disabled:opacity-50"
            >
              {busy ? "…" : ar ? "حفظ" : "Save"}
            </button>
          </div>
        </div>
      )}

      {/* A refusal that arrives after the box has closed still has to land. */}
      {!editing && err && <p className="mt-1 text-xs text-rose-600">{err}</p>}
    </div>
  );
}

// ---- Tags card --------------------------------------------------------------
function TagsCard({ orderNumber, ar, initial }: { orderNumber: string; ar: boolean; initial: string[] }) {
  const [tags, setTags] = useState<string[]>(initial);
  const [input, setInput] = useState("");
  useEffect(() => { setTags(initial); }, [initial]);

  async function commit(next: string[]) {
    setTags(next);
    await updateOrderTags(orderNumber, next);
  }
  function add() {
    const v = input.trim();
    if (!v || tags.includes(v)) { setInput(""); return; }
    commit([...tags, v]);
    setInput("");
  }
  return (
    <div className="rounded-2xl border border-line bg-surface px-4 py-3">
      <div className="mb-2 text-sm font-semibold text-ink">{ar ? "الوسوم" : "Tags"}</div>
      <input
        value={input}
        onChange={(e) => setInput(e.target.value)}
        onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); add(); } }}
        placeholder={ar ? "أضيفي وسماً…" : "Add a tag…"}
        className="w-full rounded-lg border border-line bg-surface px-3 py-2 text-sm outline-none focus:border-brand-600"
      />
      {tags.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-1.5">
          {tags.map((tg) => (
            <span key={tg} className="inline-flex items-center gap-1 rounded-lg bg-surface-page px-2 py-1 text-xs text-ink">
              {tg}
              <button onClick={() => commit(tags.filter((x) => x !== tg))} className="text-ink-soft hover:text-rose-600"><IcX className="h-3 w-3" /></button>
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

// ---- Timeline card ----------------------------------------------------------
function TimelineCard({ orderNumber, ar, entries, onPosted, onChanged, fmtTime }: {
  orderNumber: string; ar: boolean; entries: TimelineEntry[];
  onPosted: (e: TimelineEntry) => void;
  onChanged: (e: TimelineEntry) => void;
  fmtTime: (s: string) => string;
}) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);

  async function post() {
    const body = text.trim();
    if (!body) return;
    setBusy(true);
    const res = await addOrderComment(orderNumber, body);
    setBusy(false);
    if (res.ok) { onPosted(res.data); setText(""); }
  }
  return (
    <div className="rounded-2xl border border-line bg-surface px-4 py-3">
      <div className="mb-2 text-sm font-semibold text-ink">{ar ? "المخطط الزمني" : "Timeline"}</div>
      <div className="rounded-xl border border-line p-3">
        <textarea value={text} onChange={(e) => setText(e.target.value)} rows={2} placeholder={ar ? "اترك تعليقاً…" : "Leave a comment…"} className="w-full resize-none bg-transparent text-sm outline-none" />
        <div className="mt-2 flex justify-end">
          <button onClick={post} disabled={busy || !text.trim()} className="btn-primary h-8 px-4 text-xs disabled:opacity-50">{ar ? "نشر" : "Post"}</button>
        </div>
      </div>
      <p className="mt-2 text-end text-xs text-ink-soft">{ar ? "يراها الموظفون فقط" : "Only you and other staff can see comments"}</p>
      <ul className="mt-3 space-y-3 border-t border-line pt-3">
        {entries.map((e) => (
          <TimelineRow
            key={e.id}
            orderNumber={orderNumber}
            ar={ar}
            entry={e}
            onChanged={onChanged}
            fmtTime={fmtTime}
          />
        ))}
        {entries.length === 0 && <li className="text-sm text-ink-soft">{ar ? "لا يوجد نشاط بعد." : "No activity yet."}</li>}
      </ul>
    </div>
  );
}




/**
 * One product in a search result.
 *
 * The thumbnail comes first because that is what a person actually matches
 * on — a list of four "Louis Vuitton Handbag..." rows, truncated before the
 * words that differ, is unusable without it. The variant sits with the name
 * and the SKU leads the second line, so two sizes of the same shoe are told
 * apart without opening anything.
 */
function PickerRow({ item, available, lang, ar, onAdd }: {
  item: InventoryItem;
  available: number;
  lang: "ar" | "en";
  ar: boolean;
  onAdd: () => void;
}) {
  return (
    <button
      onClick={onAdd}
      className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-start hover:bg-surface-page"
    >
      <div className="h-10 w-10 shrink-0 overflow-hidden rounded-lg border border-line bg-surface-page">
        {item.imageUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={item.imageUrl} alt="" className="h-full w-full object-cover" loading="lazy" />
        ) : null}
      </div>
      <div className="min-w-0 flex-1">
        <div className="line-clamp-2 text-sm text-ink">
          {item.productName}
          {variantLabel(item.variantTitle) ? <span className="text-ink-soft"> · {variantLabel(item.variantTitle)}</span> : null}
        </div>
        <div className="truncate text-xs text-ink-soft">
          {item.sku ? <span dir="ltr">{item.sku} · </span> : null}
          {egp(item.price ?? 0, lang)} · {ar ? `متاح ${num(available, lang)}` : `${available} in stock`}
        </div>
      </div>
      <span className="shrink-0 text-xs text-brand-600">{ar ? "إضافة" : "Add"}</span>
    </button>
  );
}

// ---- Customer details modal -------------------------------------------------
/**
 * Correct who the order is for and where it goes.
 *
 * The name, phone and address are this order's own: changing them here does
 * not rewrite where past parcels were sent. The email is the one field that
 * belongs to the customer's profile, because that is where invoices go, and
 * the modal says so rather than leaving the difference to be discovered.
 */
function CustomerModal({ orderNumber, ar, detail, onClose, onDone }: {
  orderNumber: string;
  ar: boolean;
  detail: OrderDetail;
  onClose: () => void;
  onDone: (entry: TimelineEntry | null, summary: string) => void;
}) {
  const [form, setForm] = useState({
    customerName: detail.customerName ?? "",
    email: detail.customerEmail ?? "",
    phone: detail.phone ?? "",
    governorate: detail.governorate ?? "",
    city: detail.city ?? "",
    address: detail.address ?? "",
  });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) =>
    setForm((f) => ({ ...f, [k]: e.target.value }));

  async function submit() {
    setBusy(true);
    setErr(null);
    const res = await updateOrderCustomer(orderNumber, form);
    setBusy(false);
    if (!res.ok) { setErr(orderErrorText(res.error, ar)); return; }
    onDone(
      res.data.entry,
      res.data.changes.length
        ? ar ? "حُدّثت بيانات العميل" : "Customer details updated"
        : ar ? "لا تغييرات" : "Nothing changed",
    );
  }

  return (
    <Modal
      title={ar ? "تعديل بيانات العميل" : "Edit customer details"}
      subtitle={`#${orderNumber}`}
      icon={IcEdit}
      size="sm"
      onClose={onClose}
      dir={ar ? "rtl" : "ltr"}
      footer={
        <>
          <button onClick={onClose} className="btn-outline h-9 px-4 text-sm">{ar ? "إلغاء" : "Cancel"}</button>
          <button onClick={submit} disabled={busy} className="btn-primary h-9 px-5 text-sm disabled:opacity-50">
            {busy ? "…" : ar ? "حفظ" : "Save"}
          </button>
        </>
      }
    >
      <div className="space-y-3">
        <Field label={ar ? "الاسم" : "Name"}>
          <input value={form.customerName} onChange={set("customerName")} className={fieldClass} />
        </Field>
        <div className="grid gap-2 sm:grid-cols-2">
          <Field label={ar ? "الهاتف" : "Phone"}>
            <input value={form.phone} onChange={set("phone")} dir="ltr" className={fieldClass} />
          </Field>
          <Field label={ar ? "البريد" : "Email"}>
            <input value={form.email} onChange={set("email")} dir="ltr" className={fieldClass} />
          </Field>
        </div>
        <div className="grid gap-2 sm:grid-cols-2">
          <Field label={ar ? "المحافظة" : "Governorate"}>
            <input value={form.governorate} onChange={set("governorate")} className={fieldClass} />
          </Field>
          <Field label={ar ? "المدينة" : "City"}>
            <input value={form.city} onChange={set("city")} className={fieldClass} />
          </Field>
        </div>
        <Field label={ar ? "العنوان" : "Address"}>
          <textarea value={form.address} onChange={set("address")} rows={2} className={fieldClass} />
        </Field>

        <p className="text-xs text-ink-soft">
          {ar
            ? "الاسم والهاتف والعنوان تخص هذا الطلب وحده. البريد يُحفظ في ملف العميل لأن الفواتير تُرسل إليه. الشحن لا يُعاد حسابه."
            : "Name, phone and address belong to this order alone. The email is saved on the customer's profile, because that is where invoices go. Shipping is not re-quoted."}
        </p>

        {err && <p className="text-sm text-rose-600">{err}</p>}
      </div>
    </Modal>
  );
}

// ---- Edit order modal -------------------------------------------------------
/**
 * Change what is on a placed order: quantities, prices, which products, and
 * the discount.
 *
 * Shipping is shown but not editable here, and the fees already folded into
 * the total are shown as one "fees" line so the arithmetic on screen is the
 * same arithmetic the database does — a merchant should not press Save and
 * find a different number than the one they were promised.
 *
 * A line that has already shipped can have its quantity raised but not
 * lowered, and cannot be removed: the order must not claim to hold less than
 * what physically left.
 */
function OrderEditorPanel({ orderNumber, ar, lang, detail, onClose, onDone, initialDiscountFor }: {
  orderNumber: string;
  ar: boolean;
  lang: "ar" | "en";
  detail: OrderDetail;
  /** Open this line's discount box straight away (the item's Discount button). */
  initialDiscountFor?: string | null;
  onClose: () => void;
  onDone: (entry: TimelineEntry | null, summary: string) => void;
}) {
  type Draft = {
    key: string;
    id?: string;
    itemId?: string;
    name: string;
    imageUrl: string | null;
    price: number;
    quantity: number;
    fulfilled: number;
    /** A line discount: the unit price before it, and its name. */
    originalPrice: number | null;
    discountLabel: string | null;
  };

  const [lines, setLines] = useState<Draft[]>(() =>
    detail.items.map((li) => ({
      key: li.id,
      id: li.id,
      name: li.productName,
      imageUrl: li.imageUrl,
      price: li.price,
      quantity: li.quantity,
      fulfilled: li.fulfilledQuantity,
      originalPrice: li.originalPrice,
      discountLabel: li.discountLabel,
    })),
  );
  // The line whose discount box is open, and what is typed in it.
  const [discFor, setDiscFor] = useState<string | null>(initialDiscountFor ?? null);
  // Another item's Discount pressed while the editor is open: switch to it.
  useEffect(() => {
    if (initialDiscountFor) setDiscFor(initialDiscountFor);
  }, [initialDiscountFor]);
  const [discKind, setDiscKind] = useState<"code" | "percentage" | "fixed">("code");
  const [discValue, setDiscValue] = useState("");
  const [discErr, setDiscErr] = useState<string | null>(null);
  const [discBusy, setDiscBusy] = useState(false);
  // The order stores the EGP it was given (order_edit takes a number), so an
  // existing order opens as the amount it already carries. The percentage is
  // a way of arriving at that number while the lines are still moving - pick
  // 10%, change a quantity, and the figure below follows.
  const [discountType, setDiscountType] = useState<DiscountType>("fixed_amount");
  const [discount, setDiscount] = useState<number>(detail.discountAmount);
  const [reason, setReason] = useState("");
  const [stock, setStock] = useState<InventoryItem[] | null>(null);
  const [search, setSearch] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  // A dialog announced itself by covering the screen. A card in a long page
  // does not, so it brings itself into view once.
  const panelRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    panelRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, []);

  async function ensureStock() {
    if (!stock) {
      const res = await listInventory();
      if (res.ok) setStock(res.data);
    }
  }
  const availableOf = (it: InventoryItem) => it.levels.reduce((sum, l) => sum + Math.max(0, l.available), 0);
  const searchResults = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q || !stock) return [];
    return stock
      .filter((it) => `${it.productName} ${it.variantTitle ?? ""} ${it.sku ?? ""}`.toLowerCase().includes(q))
      .slice(0, 25);
  }, [stock, search]);

  // One tested rule, shared with the database function — see lib/order-edit.
  const fees = feesIn({
    total: detail.total,
    subtotal: detail.subtotal,
    discount: detail.discountAmount,
    shipping: detail.shipping,
  });
  const { subtotal, discount: capped, total } = editedTotals({
    lines,
    discount: { type: discountType, value: discount },
    shipping: detail.shipping,
    fees,
  });
  const empty = lines.every((l) => l.quantity <= 0);

  const patch = (key: string, next: Partial<Draft>) =>
    setLines((prev) => prev.map((l) => (l.key === key ? { ...l, ...next } : l)));

  function addItem(it: InventoryItem) {
    setLines((prev) => {
      // Adding the same product twice adds to the line already there.
      const already = prev.find((l) => l.itemId === it.id);
      if (already) return prev.map((l) => (l.key === already.key ? { ...l, quantity: l.quantity + 1 } : l));
      return [
        ...prev,
        {
          key: "new-" + it.id + "-" + prev.length,
          itemId: it.id,
          name: it.productName,
          imageUrl: it.imageUrl ?? null,
          price: it.price ?? 0,
          quantity: 1,
          fulfilled: 0,
          originalPrice: null,
          discountLabel: null,
        },
      ];
    });
    setSearch("");
  }

  function openDiscount(key: string) {
    setDiscFor((cur) => (cur === key ? null : key));
    setDiscKind("code");
    setDiscValue("");
    setDiscErr(null);
  }
  function removeDiscount(l: Draft) {
    patch(l.key, { price: l.originalPrice ?? l.price, originalPrice: null, discountLabel: null });
  }
  async function applyDiscount(l: Draft) {
    const base = l.originalPrice ?? l.price;
    const qty = Math.max(1, l.quantity);
    const v = discValue.trim();
    if (!v) return;
    setDiscErr(null);
    if (discKind === "code") {
      setDiscBusy(true);
      const r = await quoteLineDiscountCode(orderNumber, { itemId: l.itemId ?? null, productName: l.name, unitPrice: base, quantity: qty }, v);
      setDiscBusy(false);
      if (!r.ok) return setDiscErr(orderErrorText(r.error, ar));
      patch(l.key, { price: r.data.unitPrice, originalPrice: base, discountLabel: r.data.label });
    } else {
      const amount = Number(v);
      if (!(amount > 0) || (discKind === "percentage" && amount > 100)) return setDiscErr(ar ? "قيمة غير صحيحة" : "Not a valid value");
      const unit = discKind === "percentage" ? base * (1 - amount / 100) : base - amount;
      patch(l.key, {
        price: Math.max(0, Math.round(unit * 100) / 100),
        originalPrice: base,
        discountLabel: discKind === "percentage" ? `${amount}%` : ar ? `−${amount} ج.م للقطعة` : `−${amount} EGP each`,
      });
    }
    setDiscFor(null);
    setDiscValue("");
  }

  async function submit() {
    setBusy(true);
    setErr(null);
    const res = await editOrder(orderNumber, {
      lines: lines
        .filter((l) => l.id || l.quantity > 0)
        .map((l) => ({
          id: l.id,
          itemId: l.itemId,
          productName: l.name,
          price: l.price,
          quantity: l.quantity,
          originalPrice: l.originalPrice != null && l.originalPrice > l.price ? l.originalPrice : null,
          discountLabel: l.originalPrice != null && l.originalPrice > l.price ? l.discountLabel : null,
        })),
      discount: capped,
      reason,
    });
    setBusy(false);
    if (!res.ok) { setErr(orderErrorText(res.error, ar)); return; }
    onDone(
      res.data.entry,
      res.data.changes.length
        ? `${ar ? "عُدّل الطلب" : "Order edited"} · ${ar ? "الإجمالي" : "total"} ${egp(res.data.total, lang)}`
        : ar ? "لا تغييرات" : "Nothing changed",
    );
  }

  return (
    <div
      ref={panelRef}
      className="rounded-2xl border-2 border-brand-600/40 bg-surface shadow-sm"
      dir={ar ? "rtl" : "ltr"}
    >
      {/* Its own heading, because unlike a dialog this sits among other
          cards and has to say what it is. */}
      <div className="flex items-center justify-between gap-2 border-b border-line px-4 py-3">
        <span className="flex items-center gap-2 text-sm font-semibold text-ink">
          <IcEdit className="h-4 w-4 text-ink-soft" />
          {ar ? "تعديل الطلب" : "Editing this order"}
        </span>
        <div className="flex items-center gap-2">
          <button onClick={onClose} className="btn-outline h-9 px-4 text-sm">{ar ? "إلغاء" : "Cancel"}</button>
          <button onClick={submit} disabled={busy || empty} className="btn-primary h-9 px-5 text-sm disabled:opacity-50">
            {busy ? "…" : ar ? "حفظ التعديل" : "Save changes"}
          </button>
        </div>
      </div>
      <div className="space-y-3 px-4 py-3">
        <div className="space-y-2">
          {lines.map((l) => (
            <div key={l.key} className="rounded-xl border border-line px-2 py-2">
            <div className="flex items-center gap-2">
              <div className="h-10 w-10 shrink-0 overflow-hidden rounded-lg border border-line bg-surface-page">
                {l.imageUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={l.imageUrl} alt="" className="h-full w-full object-cover" />
                ) : null}
              </div>
              <div className="min-w-0 flex-1">
                <div className="line-clamp-1 text-sm text-ink">{l.name}</div>
                {l.originalPrice != null && l.originalPrice > l.price && (
                  <div className="flex items-center gap-1.5 text-[11px]">
                    <span className="text-ink-soft line-through">{egp(l.originalPrice, lang)}</span>
                    <span className="rounded bg-emerald-50 px-1.5 py-0.5 font-medium text-emerald-700" dir="auto">{l.discountLabel}</span>
                    <button onClick={() => removeDiscount(l)} className="text-ink-soft hover:text-rose-600" aria-label={ar ? "إزالة الخصم" : "Remove discount"}>
                      <IcX className="h-3 w-3" />
                    </button>
                  </div>
                )}
                {l.fulfilled > 0 && (
                  <div className="text-[11px] text-amber-600">
                    {ar ? `شُحن ${num(l.fulfilled, lang)}` : `${l.fulfilled} already shipped`}
                  </div>
                )}
              </div>
              <button
                onClick={() => openDiscount(l.key)}
                className={`h-8 shrink-0 rounded-lg border px-2 text-xs ${discFor === l.key ? "border-brand-600 text-brand-700" : "border-line text-ink-muted hover:text-ink"}`}
              >
                {ar ? "خصم" : "Discount"}
              </button>
              <label className="shrink-0">
                <span className="sr-only">{ar ? "السعر" : "Price"}</span>
                <input
                  type="number"
                  min={0}
                  value={l.price}
                  onChange={(e) => patch(l.key, { price: Math.max(0, Number(e.target.value) || 0) })}
                  className="h-8 w-24 rounded-lg border border-line bg-surface px-2 text-sm outline-none focus:border-brand-600"
                />
              </label>
              <label className="shrink-0">
                <span className="sr-only">{ar ? "الكمية" : "Quantity"}</span>
                <input
                  type="number"
                  min={l.fulfilled}
                  value={l.quantity}
                  onChange={(e) =>
                    patch(l.key, { quantity: Math.max(l.fulfilled, Math.trunc(Number(e.target.value) || 0)) })
                  }
                  className="h-8 w-16 rounded-lg border border-line bg-surface px-2 text-sm outline-none focus:border-brand-600"
                />
              </label>
              <button
                onClick={() => setLines((prev) => prev.filter((x) => x.key !== l.key))}
                disabled={l.fulfilled > 0}
                title={l.fulfilled > 0 ? (ar ? "تم شحن هذا الصنف" : "This line has already shipped") : (ar ? "إزالة" : "Remove")}
                aria-label={ar ? "إزالة" : "Remove"}
                className="grid h-8 w-8 shrink-0 place-items-center rounded-lg border border-line text-ink-soft hover:text-rose-600 disabled:opacity-30"
              >
                <IcTrash className="h-4 w-4" />
              </button>
            </div>
            {discFor === l.key && (
              <div className="mt-2 flex flex-wrap items-center gap-2 rounded-lg bg-surface-page p-2">
                <select
                  value={discKind}
                  onChange={(e) => { setDiscKind(e.target.value as "code" | "percentage" | "fixed"); setDiscErr(null); }}
                  className="h-8 rounded-lg border border-line bg-surface px-2 text-xs"
                >
                  <option value="code">{ar ? "كود خصم" : "Discount code"}</option>
                  <option value="percentage">{ar ? "نسبة %" : "Percentage %"}</option>
                  <option value="fixed">{ar ? "مبلغ من كل قطعة" : "Amount off each"}</option>
                </select>
                <input
                  value={discValue}
                  onChange={(e) => setDiscValue(discKind === "code" ? e.target.value.toUpperCase() : e.target.value)}
                  onKeyDown={(e) => { if (e.key === "Enter") applyDiscount(l); }}
                  placeholder={discKind === "code" ? "SUMMER10" : discKind === "percentage" ? "10" : "500"}
                  type={discKind === "code" ? "text" : "number"}
                  className="h-8 w-32 rounded-lg border border-line bg-surface px-2 text-sm outline-none focus:border-brand-600"
                  dir="ltr"
                  autoFocus
                />
                <button onClick={() => applyDiscount(l)} disabled={discBusy || !discValue.trim()} className="btn-primary h-8 px-3 text-xs disabled:opacity-50">
                  {discBusy ? "…" : ar ? "تطبيق" : "Apply"}
                </button>
                <span className="text-[11px] text-ink-soft">
                  {ar ? `على ${egp(l.originalPrice ?? l.price, lang)} للقطعة` : `on ${egp(l.originalPrice ?? l.price, lang)} each`}
                </span>
                {discErr && <span className="w-full text-xs text-rose-600">{discErr}</span>}
              </div>
            )}
            </div>
          ))}
        </div>

        <div>
          <input
            value={search}
            onFocus={ensureStock}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={ar ? "أضيفي منتجاً…" : "Add a product…"}
            className="w-full rounded-lg border border-line bg-surface px-3 py-2 text-sm outline-none focus:border-brand-600"
          />
          {search && (
            <div className="mt-1 max-h-52 space-y-1 overflow-y-auto rounded-lg border border-line p-1">
              {!stock ? (
                <div className="px-2 py-2 text-sm text-ink-soft">…</div>
              ) : searchResults.length === 0 ? (
                <div className="px-2 py-2 text-sm text-ink-soft">{ar ? "لا نتائج" : "No matches"}</div>
              ) : (
                searchResults.map((it) => (
                  <PickerRow
                    key={it.id}
                    item={it}
                    available={availableOf(it)}
                    lang={lang}
                    ar={ar}
                    onAdd={() => addItem(it)}
                  />
                ))
              )}
            </div>
          )}
        </div>

        <div className="grid gap-2 sm:grid-cols-2">
          <Field label={ar ? "الخصم" : "Discount"}>
            <div className="flex gap-2">
              <Select
                value={discountType}
                ariaLabel={ar ? "نوع الخصم" : "Discount type"}
                onChange={(v) => {
                  setDiscountType(v as DiscountType);
                  // 500 carried into a percentage would be clamped to 100%,
                  // which gives the order away. The new kind starts empty.
                  setDiscount(0);
                }}
              >
                <option value="fixed_amount">{discountTypeLabel("fixed_amount", ar)}</option>
                <option value="percentage">{discountTypeLabel("percentage", ar)}</option>
              </Select>
              <input
                type="number"
                min={0}
                max={discountType === "percentage" ? 100 : undefined}
                value={discount}
                onChange={(e) =>
                  setDiscount(
                    discountType === "percentage"
                      ? Math.min(100, Math.max(0, Number(e.target.value) || 0))
                      : Math.max(0, Number(e.target.value) || 0),
                  )
                }
                className={fieldClass}
                aria-label={ar ? "قيمة الخصم" : "Discount value"}
              />
            </div>
          </Field>
          <Field label={ar ? "السبب (اختياري)" : "Reason (optional)"}>
            <input value={reason} onChange={(e) => setReason(e.target.value)} className={fieldClass} />
          </Field>
        </div>

        <div className="space-y-1.5 rounded-xl bg-surface-page px-3 py-2.5 text-sm">
          <SummaryRow label={ar ? "المجموع" : "Subtotal"} value={egp(subtotal, lang)} muted />
          {capped > 0 && (
            <SummaryRow
              label={
                discountType === "percentage"
                  ? `${ar ? "الخصم" : "Discount"} · ${discount}%`
                  : ar ? "الخصم" : "Discount"
              }
              value={"−" + egp(capped, lang)}
              muted
            />
          )}
          <SummaryRow label={ar ? "الشحن" : "Shipping"} value={egp(detail.shipping, lang)} muted />
          {fees > 0 && <SummaryRow label={ar ? "رسوم" : "Fees"} value={egp(fees, lang)} muted />}
          <SummaryRow label={ar ? "الإجمالي" : "Total"} value={egp(total, lang)} bold />
          {detail.amountPaid > 0 && total !== detail.total && (
            <p className="pt-1 text-xs text-amber-600">
              {ar
                ? `المدفوع ${egp(detail.amountPaid, lang)} — راجعي الفرق بعد الحفظ.`
                : `${egp(detail.amountPaid, lang)} already paid — settle the difference after saving.`}
            </p>
          )}
        </div>

        {empty && <p className="text-sm text-rose-600">{ar ? "لا بد من صنف واحد على الأقل." : "An order needs at least one line."}</p>}
        {err && <p className="text-sm text-rose-600">{err}</p>}
      </div>
    </div>
  );
}

// ---- Cancel modal -----------------------------------------------------------
function CancelModal({ orderNumber, ar, onClose, onDone }: { orderNumber: string; ar: boolean; onClose: () => void; onDone: (msg: string) => void }) {
  const [reason, setReason] = useState("");
  const [restock, setRestock] = useState(true);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function submit() {
    setBusy(true);
    const res = await cancelOrder(orderNumber, { reason, restock });
    setBusy(false);
    if (res.ok) onDone(`${ar ? "أُلغي الطلب" : "Order cancelled"}${res.data.restocked > 0 ? ` · ${ar ? "أُعيد" : "restocked"} ${res.data.restocked}` : ""}`);
    else setErr(res.error);
  }
  return (
    <Modal
      title={ar ? "إلغاء الطلب" : "Cancel order"}
      subtitle={`#${orderNumber}`}
      icon={IcX}
      accent="rose"
      size="sm"
      onClose={onClose}
      dir={ar ? "rtl" : "ltr"}
      footer={
        <>
          <button onClick={onClose} className="btn-outline h-9 px-4 text-sm">{ar ? "رجوع" : "Keep order"}</button>
          <button onClick={submit} disabled={busy} className="btn-primary h-9 px-5 text-sm disabled:opacity-50">{busy ? "…" : ar ? "تأكيد الإلغاء" : "Cancel order"}</button>
        </>
      }
    >
      <div className="space-y-3">
        <Field label={ar ? "السبب (اختياري)" : "Reason (optional)"}>
          <input value={reason} onChange={(e) => setReason(e.target.value)} className={fieldClass} />
        </Field>
        <label className="flex items-center gap-2 text-sm text-ink">
          <input type="checkbox" checked={restock} onChange={(e) => setRestock(e.target.checked)} /> {ar ? "إعادة الأصناف للمخزون" : "Restock the items"}
        </label>
        {err && <p className="text-sm text-rose-600">{orderErrorText(err, ar)}</p>}
      </div>
    </Modal>
  );
}

// ---- Conversion details modal -----------------------------------------------
function ConversionModal({ conv, ar, lang, fmt, onClose }: { conv: OrderConversion; ar: boolean; lang: "ar" | "en"; fmt: (s: string) => string; onClose: () => void }) {
  return (
    <Modal
      title={ar ? "تفاصيل التحويل" : "Conversion details"}
      icon={IcRedo}
      accent="sky"
      onClose={onClose}
      dir={ar ? "rtl" : "ltr"}
      footer={<button onClick={onClose} className="btn-outline h-9 px-4 text-sm">{ar ? "إغلاق" : "Close"}</button>}
    >
      <div className="grid grid-cols-2 gap-3 rounded-2xl bg-surface-page p-4 text-center">
        <div><div className="text-2xl font-bold text-ink">{num(conv.totalOrders, lang)}</div><div className="text-xs text-ink-soft">{ar ? "إجمالي الطلبات" : "Total orders"}</div></div>
        <div><div className="text-2xl font-bold text-ink">{egp(conv.totalSpent, lang)}</div><div className="text-xs text-ink-soft">{ar ? "إجمالي الإنفاق" : "Total spent"}</div></div>
      </div>
      <ul className="mt-4 space-y-3 text-sm">
        <li className="flex items-center justify-between"><span className="text-ink-muted">{ar ? "هذا الطلب" : "This order"}</span><span className="font-medium text-ink">{ar ? `رقم ${num(conv.orderIndex, lang)}` : ordinal(conv.orderIndex)}</span></li>
        {conv.firstOrderAt && <li className="flex items-center justify-between"><span className="text-ink-muted">{ar ? "أول طلب" : "First order"}</span><span className="font-medium text-ink">{fmt(conv.firstOrderAt)}</span></li>}
        {conv.lastOrderAt && <li className="flex items-center justify-between"><span className="text-ink-muted">{ar ? "آخر طلب" : "Latest order"}</span><span className="font-medium text-ink">{fmt(conv.lastOrderAt)}</span></li>}
      </ul>
    </Modal>
  );
}

// ---- Assign courier modal ---------------------------------------------------
function AssignCourierModal({ orderNumber, ar, couriers, current, onClose, onDone }: {
  orderNumber: string; ar: boolean; couriers: Courier[]; current: Shipment | null; onClose: () => void; onDone: () => void;
}) {
  const active = couriers.filter((c) => c.active);
  const [courierId, setCourierId] = useState(current?.courierId ?? active[0]?.id ?? "");
  const [fee, setFee] = useState(String(current?.fee ?? ""));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function save() {
    if (!courierId) { setErr(ar ? "اختاري مندوباً." : "Pick a courier."); return; }
    setBusy(true); setErr(null);
    const res = await assignOrderToCourier(orderNumber, courierId, Number(fee) || 0);
    setBusy(false);
    if (res.ok) onDone();
    else setErr(res.error === "courier_not_found" ? (ar ? "المندوب غير موجود." : "Courier not found.") : res.error === "migration_missing" ? (ar ? "شغّلي ترحيل 0045." : "Run migration 0045.") : (ar ? "تعذّر التعيين." : "Couldn't assign."));
  }

  return (
    <Modal
      title={ar ? "تعيين مندوب" : "Assign a courier"}
      subtitle={`#${orderNumber}`}
      icon={IcCourier}
      onClose={onClose}
      dir={ar ? "rtl" : "ltr"}
      footer={
        <>
          <button onClick={onClose} className="btn-outline h-9 px-4 text-sm">{ar ? "إلغاء" : "Cancel"}</button>
          <button onClick={save} disabled={busy} className="btn-primary h-9 px-5 text-sm disabled:opacity-50">{busy ? "…" : ar ? "تعيين" : "Assign"}</button>
        </>
      }
    >
      {active.length === 0 ? (
        <p className="text-sm text-ink-soft">{ar ? "لا يوجد مندوبون نشطون. أضيفيهم من صفحة المندوبين." : "No active couriers — add them from the Couriers page."}</p>
      ) : (
        <div className="space-y-3">
          <Field label={ar ? "المندوب" : "Courier"}>
            <select value={courierId} onChange={(e) => setCourierId(e.target.value)} className={fieldClass}>
              {active.map((c) => <option key={c.id} value={c.id}>{c.name}{c.zone ? ` · ${c.zone}` : ""}</option>)}
            </select>
          </Field>
          <Field label={ar ? "أجر التوصيل" : "Delivery fee"} hint={ar ? "يُخصم من صافي المحاسبة عند التأكيد" : "Netted off in accounting on confirm"}>
            <input value={fee} onChange={(e) => setFee(e.target.value.replace(/[^\d.]/g, ""))} inputMode="decimal" dir="ltr" className={fieldClass} />
          </Field>
          {err && <p className="text-sm text-rose-600">{err}</p>}
        </div>
      )}
    </Modal>
  );
}

// ---- Shipment fees / tags / comment modal -----------------------------------
function ShipmentFeesModal({ orderNumber, ar, shipment, onClose, onDone }: {
  orderNumber: string; ar: boolean; shipment: Shipment; onClose: () => void; onDone: () => void;
}) {
  const [holdFee, setHoldFee] = useState(String(shipment.holdFee || ""));
  const [holdActive, setHoldActive] = useState(shipment.holdActive);
  const [depositFee, setDepositFee] = useState(String(shipment.depositFee || shipment.depositPlanned || ""));
  const [tags, setTags] = useState<string[]>(shipment.tags);
  const [tagInput, setTagInput] = useState("");
  const [comment, setComment] = useState(shipment.adminComment ?? "");
  // The split-payment PLAN: amount + method rows, prefilled from the saved plan.
  const adminPlan = (shipment.payments ?? []).filter((p) => p.actor === "admin" && p.kind === "payment");
  const [parts, setParts] = useState<{ amount: string; method: string }[]>(
    adminPlan.length ? adminPlan.map((p) => ({ amount: String(p.amount), method: p.method })) : [{ amount: "", method: "cash" }],
  );
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const partsSum = parts.reduce((sum, p) => sum + (Number(p.amount) || 0), 0);

  function setPart(i: number, patch: Partial<{ amount: string; method: string }>) {
    setParts((prev) => prev.map((p, j) => (j === i ? { ...p, ...patch } : p)));
  }
  function addPart() { setParts((prev) => [...prev, { amount: "", method: "cash" }]); }
  function removePart(i: number) { setParts((prev) => (prev.length <= 1 ? prev : prev.filter((_, j) => j !== i))); }

  function addTag(raw: string) {
    const t = raw.trim();
    if (!t) return;
    setTags((prev) => (prev.includes(t) ? prev : [...prev, t]));
    setTagInput("");
  }

  async function save() {
    setBusy(true); setErr(null);
    const deposit = Number(depositFee) || 0;
    const res = await updateShipmentFees(orderNumber, {
      holdFee: Number(holdFee) || 0,
      holdActive,
      depositFee: deposit,
      tags,
      adminComment: comment,
    });
    const parsedParts = parts.map((p) => ({ amount: Number(p.amount) || 0, method: p.method })).filter((p) => p.amount > 0);
    const payRes = await setShipmentPayments(orderNumber, { parts: parsedParts, deposit });
    setBusy(false);
    // A split plan needs migration 0051; when the admin set no parts, don't let a
    // missing table block the existing fees-only save.
    let bad: { ok: false; error: string } | null = null;
    if (!res.ok) bad = res;
    else if (!payRes.ok && (parsedParts.length > 0 || payRes.error !== "migration_missing")) bad = payRes;
    if (!bad) onDone();
    else setErr(bad.error === "not_assigned" ? (ar ? "لا يوجد شحنة لهذا الطلب." : "No shipment for this order.") : bad.error === "migration_missing" ? (ar ? "شغّلي ترحيل 0050/0051." : "Run migration 0050/0051.") : (ar ? "تعذّر الحفظ." : "Couldn't save."));
  }

  return (
    <Modal
      title={ar ? "رسوم ووسوم الشحنة" : "Shipment fees & tags"}
      subtitle={`#${orderNumber}`}
      icon={IcCash}
      onClose={onClose}
      dir={ar ? "rtl" : "ltr"}
      footer={
        <>
          <button onClick={onClose} className="btn-outline h-9 px-4 text-sm">{ar ? "إلغاء" : "Cancel"}</button>
          <button onClick={save} disabled={busy} className="btn-primary h-9 px-5 text-sm disabled:opacity-50">{busy ? "…" : ar ? "حفظ" : "Save"}</button>
        </>
      }
    >
      <div className="space-y-3">
        <div className="grid grid-cols-2 gap-3">
          <Field label={ar ? "رسوم الحجز" : "Hold fee"}>
            <input value={holdFee} onChange={(e) => setHoldFee(e.target.value.replace(/[^\d.]/g, ""))} inputMode="decimal" dir="ltr" className={fieldClass} />
          </Field>
          <Field label={ar ? "الوديعة" : "Deposit fee"}>
            <input value={depositFee} onChange={(e) => setDepositFee(e.target.value.replace(/[^\d.]/g, ""))} inputMode="decimal" dir="ltr" className={fieldClass} />
          </Field>
        </div>
        <label className="flex items-center gap-2 text-sm text-ink">
          <input type="checkbox" checked={holdActive} onChange={(e) => setHoldActive(e.target.checked)} className="h-4 w-4 rounded border-line accent-brand-600" />
          {ar ? "الحجز نشط (يُخصم من المُسلَّم للمحاسبة)" : "Hold is active (netted off accounting hand-in)"}
        </label>

        {/* Split-payment plan: how the courier should collect, by method. */}
        <Field label={ar ? "خطة تقسيم الدفع (تظهر للمندوب)" : "Split payment plan (shown to the courier)"} hint={ar ? "اختياري — وزّع المبلغ على أكثر من طريقة" : "Optional — spread the amount across methods"}>
          <div className="space-y-2">
            {parts.map((p, i) => (
              <div key={i} className="flex items-center gap-2">
                <input
                  value={p.amount}
                  onChange={(e) => setPart(i, { amount: e.target.value.replace(/[^\d.]/g, "") })}
                  inputMode="decimal"
                  dir="ltr"
                  placeholder="0"
                  className={`${fieldClass} flex-1`}
                />
                <select value={p.method} onChange={(e) => setPart(i, { method: e.target.value })} className={`${fieldClass} w-32`}>
                  {COLLECTION_METHODS.map((m) => (
                    <option key={m.value} value={m.value}>{ar ? m.ar : m.en}</option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={() => removePart(i)}
                  disabled={parts.length <= 1}
                  className="grid h-9 w-9 shrink-0 place-items-center rounded-xl border border-line text-ink-soft disabled:opacity-30"
                  aria-label={ar ? "إزالة" : "Remove"}
                >
                  <IcTrash className="h-4 w-4" />
                </button>
              </div>
            ))}
            <div className="flex items-center justify-between">
              <button type="button" onClick={addPart} className="flex items-center gap-1 text-xs font-medium text-brand-600">
                <IcPlus className="h-3.5 w-3.5" /> {ar ? "إضافة طريقة" : "Add a method"}
              </button>
              {partsSum > 0 && <span className="text-xs text-ink-soft">{ar ? "الإجمالي" : "Total"}: <span className="font-semibold text-ink">{egp(partsSum, ar ? "ar" : "en")}</span></span>}
            </div>
          </div>
        </Field>

        <Field label={ar ? "الوسوم" : "Tags"}>
          {tags.length > 0 && (
            <div className="mb-2 flex flex-wrap gap-1.5">
              {tags.map((tg) => (
                <span key={tg} className="inline-flex items-center gap-1 rounded-full bg-brand-50 px-2.5 py-1 text-xs font-medium text-brand-700">
                  {tg}
                  <button type="button" onClick={() => setTags((prev) => prev.filter((x) => x !== tg))} aria-label={ar ? "إزالة" : "Remove"}>
                    <IcX className="h-3 w-3" />
                  </button>
                </span>
              ))}
            </div>
          )}
          <input
            value={tagInput}
            onChange={(e) => setTagInput(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter" || e.key === ",") { e.preventDefault(); addTag(tagInput); } }}
            onBlur={() => addTag(tagInput)}
            placeholder={ar ? "اكتب وسماً ثم Enter" : "Type a tag, press Enter"}
            className={fieldClass}
          />
        </Field>
        <Field label={ar ? "تعليق إداري" : "Admin comment"}>
          <textarea value={comment} onChange={(e) => setComment(e.target.value)} rows={2} className={fieldClass} />
        </Field>
        {err && <p className="text-sm text-rose-600">{err}</p>}
      </div>
    </Modal>
  );
}

// ---- Return / exchange modal ------------------------------------------------
function ReturnModal({ orderNumber, ar, lang, onClose, onDone }: {
  orderNumber: string; ar: boolean; lang: "ar" | "en"; onClose: () => void; onDone: (summary: OrderReturnSummary) => void;
}) {
  const [kind, setKind] = useState<"return" | "exchange">("return");
  // Restocking is chosen when the request is completed (CompleteReturnModal).
  const backToStock = true;
  const [lines, setLines] = useState<ReturnableLine[]>([]);
  const [qty, setQty] = useState<Record<string, number>>({});
  const [reason, setReason] = useState("");
  const [note, setNote] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const [stock, setStock] = useState<InventoryItem[] | null>(null);
  const [search, setSearch] = useState("");
  const [repl, setRepl] = useState<{ item: InventoryItem; qty: number }[]>([]);

  useEffect(() => {
    (async () => {
      const res = await getReturnableLines(orderNumber);
      if (res.ok) {
        const open = res.data.filter((l) => l.returnable > 0);
        setLines(open);
        // Each line starts at how many of it this order has to give back;
        // lower it, or set it to 0, for what is not coming back.
        setQty(Object.fromEntries(open.map((l) => [l.orderItemId, l.returnable])));
      } else setErr(res.error);
      setLoading(false);
    })();
  }, [orderNumber]);

  async function ensureStock() { if (!stock) { const res = await listInventory(); if (res.ok) setStock(res.data); } }
  const availableOf = (it: InventoryItem) => it.levels.reduce((s, l) => s + Math.max(0, l.available), 0);

  const searchResults = useMemo(() => {
    if (!stock) return [];
    const q = search.trim().toLowerCase();
    return stock
      .filter((it) => availableOf(it) > 0 && (it.status ?? "active") === "active")
      .filter((it) => !q || it.productName.toLowerCase().includes(q) || (it.sku ?? "").toLowerCase().includes(q) || (it.variantTitle ?? "").toLowerCase().includes(q))
      .slice(0, 8);
  }, [stock, search]);

  const returnedValue = lines.reduce((s, l) => s + (qty[l.orderItemId] ?? 0) * l.price, 0);
  const replacementValue = repl.reduce((s, r) => s + r.qty * (r.item.price ?? 0), 0);
  const diff = replacementValue - returnedValue;
  const chosenCount = lines.reduce((s, l) => s + (qty[l.orderItemId] ?? 0), 0);

  function addRepl(it: InventoryItem) {
    setRepl((prev) => {
      const found = prev.find((r) => r.item.id === it.id);
      if (found) return prev.map((r) => (r.item.id === it.id ? { ...r, qty: Math.min(r.qty + 1, availableOf(it)) } : r));
      return [...prev, { item: it, qty: 1 }];
    });
    setSearch("");
  }

  async function submit() {
    if (chosenCount <= 0) { setErr("no_items"); return; }
    if (kind === "exchange" && repl.length === 0) { setErr("no_replacement"); return; }
    setBusy(true);
    setErr(null);
    const res = await createOrderReturn(orderNumber, {
      restock: backToStock,
      kind,
      returnLines: lines.map((l) => ({ orderItemId: l.orderItemId, quantity: qty[l.orderItemId] ?? 0 })).filter((l) => l.quantity > 0),
      replacementLines: repl.map((r) => ({ itemId: r.item.id, quantity: r.qty })),
      reason,
      note,
    });
    setBusy(false);
    if (res.ok) onDone(res.data);
    else setErr(res.error);
  }

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/50 p-4" onClick={onClose}>
      <div className="flex max-h-[90vh] w-full max-w-lg flex-col rounded-2xl bg-surface" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between border-b border-line px-5 py-3.5">
          <div className="text-base font-semibold text-ink">{ar ? "إرجاع أو استبدال" : "Return or exchange"}</div>
          <button onClick={onClose} className="btn-ghost h-8 w-8 p-0"><IcX className="h-4 w-4" /></button>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4">
          <div className="inline-flex rounded-xl border border-line p-0.5">
            {(["return", "exchange"] as const).map((k) => (
              <button key={k} onClick={() => { setKind(k); if (k === "exchange") ensureStock(); }} className={`rounded-lg px-3 py-1.5 text-sm font-medium ${kind === k ? "bg-brand-600 text-white" : "text-ink-muted"}`}>
                {k === "return" ? (ar ? "إرجاع" : "Return") : (ar ? "استبدال" : "Exchange")}
              </button>
            ))}
          </div>

          <div>
            <div className="mb-1.5 text-xs font-medium uppercase tracking-wide text-ink-soft">{ar ? "الأصناف المُرتجعة" : "Items coming back"}</div>
            {loading ? <div className="text-sm text-ink-soft">…</div> : lines.length === 0 ? (
              <div className="rounded-lg bg-surface-page px-3 py-3 text-sm text-ink-soft">{ar ? "لا يوجد ما يُرتجع في هذا الطلب." : "Nothing left to return on this order."}</div>
            ) : (
              <div className="space-y-2">
                {lines.map((l) => (
                  <div key={l.orderItemId} className="flex items-center gap-3 rounded-lg bg-surface-page px-3 py-2">
                    <div className="min-w-0 flex-1">
                      <div className="line-clamp-1 text-sm text-ink">{l.productName}</div>
                      <div className="text-xs text-ink-soft">{egp(l.price, lang)} · {ar ? `متاح ${num(l.returnable, lang)}` : `${l.returnable} returnable`}</div>
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5">
                      <div className="flex items-center rounded-lg border border-line bg-surface">
                        <button type="button" onClick={() => setQty((q) => ({ ...q, [l.orderItemId]: Math.max(0, (q[l.orderItemId] ?? 0) - 1) }))} disabled={(qty[l.orderItemId] ?? 0) <= 0} className="h-8 w-8 text-ink-muted disabled:opacity-30" aria-label="−">−</button>
                        <input
                          type="number"
                          min={0}
                          max={l.returnable}
                          value={qty[l.orderItemId] ?? 0}
                          onChange={(e) => setQty((q) => ({ ...q, [l.orderItemId]: Math.max(0, Math.min(Math.floor(Number(e.target.value)) || 0, l.returnable)) }))}
                          className="w-10 bg-transparent py-1.5 text-center text-sm outline-none"
                        />
                        <button type="button" onClick={() => setQty((q) => ({ ...q, [l.orderItemId]: Math.min(l.returnable, (q[l.orderItemId] ?? 0) + 1) }))} disabled={(qty[l.orderItemId] ?? 0) >= l.returnable} className="h-8 w-8 text-ink-muted disabled:opacity-30" aria-label="+">+</button>
                      </div>
                      <span className="text-xs text-ink-soft">/ {num(l.returnable, lang)}</span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {kind === "exchange" && (
            <div>
              <div className="mb-1.5 text-xs font-medium uppercase tracking-wide text-ink-soft">{ar ? "البدائل" : "Replacements"}</div>
              {repl.length > 0 && (
                <div className="mb-2 space-y-2">
                  {repl.map((r) => (
                    <div key={r.item.id} className="flex items-center gap-3 rounded-lg bg-surface-page px-3 py-2">
                      <div className="min-w-0 flex-1">
                        <div className="line-clamp-1 text-sm text-ink">{r.item.productName}</div>
                        <div className="text-xs text-ink-soft">{egp(r.item.price ?? 0, lang)} · {ar ? `متاح ${num(availableOf(r.item), lang)}` : `${availableOf(r.item)} in stock`}</div>
                      </div>
                      <input type="number" min={1} max={availableOf(r.item)} value={r.qty} onChange={(e) => setRepl((prev) => prev.map((x) => x.item.id === r.item.id ? { ...x, qty: Math.max(1, Math.min(Number(e.target.value) || 1, availableOf(r.item))) } : x))} className="w-16 rounded-lg border border-line bg-surface px-2 py-1.5 text-center text-sm" />
                      <button onClick={() => setRepl((prev) => prev.filter((x) => x.item.id !== r.item.id))} className="text-rose-500"><IcX className="h-4 w-4" /></button>
                    </div>
                  ))}
                </div>
              )}
              <input value={search} onFocus={ensureStock} onChange={(e) => setSearch(e.target.value)} placeholder={ar ? "ابحثي عن منتج بديل…" : "Search a replacement product…"} className="w-full rounded-lg border border-line bg-surface px-3 py-2 text-sm outline-none focus:border-brand-600" />
              {search && (
                <div className="mt-1 max-h-52 space-y-1 overflow-y-auto rounded-lg border border-line p-1">
                  {!stock ? <div className="px-2 py-2 text-sm text-ink-soft">…</div> : searchResults.length === 0 ? <div className="px-2 py-2 text-sm text-ink-soft">{ar ? "لا نتائج" : "No matches"}</div> : (
                    searchResults.map((it) => (
                      <PickerRow
                        key={it.id}
                        item={it}
                        available={availableOf(it)}
                        lang={lang}
                        ar={ar}
                        onAdd={() => addRepl(it)}
                      />
                    ))
                  )}
                </div>
              )}
            </div>
          )}

          <div className="grid gap-2 sm:grid-cols-2">
            <label className="block"><span className="mb-1 block text-xs font-medium text-ink-muted">{ar ? "السبب" : "Reason"}</span><input value={reason} onChange={(e) => setReason(e.target.value)} className="w-full rounded-lg border border-line bg-surface px-3 py-2 text-sm outline-none focus:border-brand-600" /></label>
            <label className="block"><span className="mb-1 block text-xs font-medium text-ink-muted">{ar ? "ملاحظة" : "Note"}</span><input value={note} onChange={(e) => setNote(e.target.value)} className="w-full rounded-lg border border-line bg-surface px-3 py-2 text-sm outline-none focus:border-brand-600" /></label>
          </div>

          <div className="space-y-1.5 rounded-xl bg-surface-page px-3 py-2.5 text-sm">
            <SummaryRow label={ar ? "قيمة المُرتجع" : "Returned value"} value={egp(returnedValue, lang)} muted />
            {kind === "exchange" && <SummaryRow label={ar ? "قيمة البديل" : "Replacement value"} value={egp(replacementValue, lang)} muted />}
            {kind === "exchange" && diff !== 0 && (
              <SummaryRow label={diff > 0 ? (ar ? "الفرق على العميل" : "Difference, customer pays") : (ar ? "الفرق للعميل" : "Difference, back to customer")} value={egp(Math.abs(diff), lang)} bold />
            )}
            <p className="pt-1 text-xs text-ink-soft">
              {ar
                ? "المبلغ الفعلي يُحسب عند الإكمال من المدفوع والخصم."
                : "The exact money is settled on completion, from what was paid and the discount."}
            </p>
          </div>

          {err && <p className="text-xs text-rose-600">{orderErrorText(err, ar)}</p>}
        </div>

        <div className="flex items-center justify-between gap-2 border-t border-line px-5 py-3.5">
          <span className="text-xs text-ink-soft">{ar ? "لا يتغير المخزون ولا المبلغ حتى الإكمال." : "Stock and money don't change until you complete it."}</span>
          <div className="flex gap-2">
            <button onClick={onClose} className="btn-outline h-9 px-3 text-sm">{ar ? "إلغاء" : "Cancel"}</button>
            <button onClick={submit} disabled={busy || chosenCount <= 0} className="btn-primary h-9 px-4 text-sm disabled:opacity-50">{busy ? "…" : kind === "return" ? (ar ? "إنشاء إرجاع" : "Create return") : (ar ? "إنشاء استبدال" : "Create exchange")}</button>
          </div>
        </div>
      </div>
    </div>
  );
}

/** Returns and exchanges on this order: in progress first, each item with its picture. */
function ReturnsCard({ returns, ar, lang, onComplete, onCancel }: {
  returns: ReturnRequest[];
  ar: boolean;
  lang: "ar" | "en";
  onComplete: (r: ReturnRequest) => void;
  onCancel: (r: ReturnRequest) => void;
}) {
  const open = (r: ReturnRequest) => r.status === "pending" || r.status === "approved";
  const sorted = [...returns].sort((a, b) => Number(open(b)) - Number(open(a)));
  return (
    <div className="rounded-2xl border border-line bg-surface">
      <div className="flex items-center gap-2 border-b border-line px-4 py-3 text-sm font-semibold text-ink">
        <IcRedo className="h-4 w-4 text-ink-soft" /> {ar ? "المرتجعات والاستبدالات" : "Returns & exchanges"}
      </div>
      <ul className="divide-y divide-line">
        {sorted.map((r) => {
          const isOpen = open(r);
          const word = r.kind === "exchange" ? (ar ? "استبدال" : "Exchange") : (ar ? "إرجاع" : "Return");
          const label = isOpen
            ? ar ? `${word} قيد التنفيذ` : `${word} in progress`
            : statusLabel[r.status][ar ? "ar" : "en"];
          return (
            <li key={r.id} className={`px-4 py-3 ${isOpen ? "bg-amber-50/40" : ""}`}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <StatusPill label={label} tone={isOpen ? "warning" : r.status === "completed" ? "success" : "critical"} />
                  <span className="text-xs text-ink-muted" dir="ltr">{r.reference}</span>
                </div>
                {isOpen ? (
                  <div className="flex gap-2">
                    <button onClick={() => onCancel(r)} className="btn-ghost h-8 px-2.5 text-xs text-ink-muted">{ar ? "إلغاء" : "Cancel"}</button>
                    <button onClick={() => onComplete(r)} className="btn-primary h-8 px-3 text-xs">{ar ? "استلام وإكمال" : "Receive & complete"}</button>
                  </div>
                ) : r.completedAt ? (
                  <span className="text-xs text-ink-soft">{new Date(r.completedAt).toLocaleDateString(ar ? "ar-EG" : "en-GB", { day: "numeric", month: "short" })}</span>
                ) : null}
              </div>
              <div className="mt-2 space-y-1.5">
                {r.lines.map((li) => (
                  <div key={li.id} className="flex items-center gap-3">
                    <div className="h-11 w-11 shrink-0 overflow-hidden rounded-lg border border-line bg-surface-page">
                      {li.imageUrl ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img src={li.imageUrl} alt="" className="h-full w-full object-cover" />
                      ) : null}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="line-clamp-1 text-sm text-ink">{li.productName}</div>
                      <div className="text-xs text-ink-soft">
                        <span className={li.direction === "replacement" ? "text-emerald-700" : "text-rose-600"}>
                          {li.direction === "replacement" ? (ar ? "يُرسل بدلاً منه" : "Going out") : (ar ? "راجع" : "Coming back")}
                        </span>
                        {li.variantTitle ? ` · ${li.variantTitle}` : ""}
                      </div>
                    </div>
                    <div className="text-end text-xs text-ink-muted">
                      <div>{egp(li.price, lang)} × {num(li.quantity, lang)}</div>
                    </div>
                  </div>
                ))}
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/**
 * The goods are back: complete the request. Shows what the order will total
 * afterwards, what the customer has paid, and the refund (or what she will
 * still owe), worked out by the server the same way the database applies it.
 */
function CompleteReturnModal({ request, ar, lang, onClose, onDone }: {
  request: ReturnRequest;
  ar: boolean;
  lang: "ar" | "en";
  onClose: () => void;
  onDone: (res: { refunded: number; owed: number; total: number }) => void;
}) {
  const [p, setP] = useState<ReturnCompletionPreview | null>(null);
  const [restock, setRestock] = useState(true);
  const [recordRefund, setRecordRefund] = useState(true);
  const [method, setMethod] = useState("cash");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const token = useRef(`ret-${request.id}-${Date.now()}`);
  const hasReturns = request.lines.some((l) => l.direction === "return");

  useEffect(() => {
    previewReturnCompletion(request.id).then((r) => {
      if (r.ok) {
        setP(r.data);
        const known = PAY_METHODS.some((m) => m.value === r.data.paymentMethod);
        setMethod(known ? r.data.paymentMethod : "cash");
      } else setErr(r.error);
    });
  }, [request.id]);

  async function confirm() {
    setBusy(true);
    setErr(null);
    const res = await completeOrderReturn(request.id, {
      restock,
      refund: p && p.refundDue > 0 && recordRefund ? { method } : null,
      token: token.current,
    });
    setBusy(false);
    if (res.ok) onDone(res.data);
    else setErr(res.error);
  }

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/50 p-4" onClick={onClose}>
      <div className="flex max-h-[90vh] w-full max-w-lg flex-col rounded-2xl bg-surface" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between border-b border-line px-5 py-3.5">
          <div className="text-base font-semibold text-ink">
            {request.kind === "exchange" ? (ar ? "إكمال الاستبدال" : "Complete exchange") : (ar ? "إكمال الإرجاع" : "Complete return")}{" "}
            <span className="text-sm font-normal text-ink-muted" dir="ltr">{request.reference}</span>
          </div>
          <button onClick={onClose} className="btn-ghost h-8 w-8 p-0"><IcX className="h-4 w-4" /></button>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4">
          <div className="space-y-1.5">
            {request.lines.map((li) => (
              <div key={li.id} className="flex items-center gap-3 rounded-lg bg-surface-page px-3 py-2">
                <div className="h-10 w-10 shrink-0 overflow-hidden rounded-md border border-line bg-surface">
                  {li.imageUrl ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={li.imageUrl} alt="" className="h-full w-full object-cover" />
                  ) : null}
                </div>
                <div className="min-w-0 flex-1">
                  <div className="line-clamp-1 text-sm text-ink">{li.productName}</div>
                  <div className={`text-xs ${li.direction === "replacement" ? "text-emerald-700" : "text-rose-600"}`}>
                    {li.direction === "replacement" ? (ar ? "يُرسل بدلاً منه" : "Going out") : (ar ? "راجع" : "Coming back")} · × {num(li.quantity, lang)}
                  </div>
                </div>
                <div className="text-sm text-ink-muted">{egp(li.price * li.quantity, lang)}</div>
              </div>
            ))}
          </div>

          {hasReturns && (
            <label className="flex items-start gap-2 text-sm text-ink">
              <input type="checkbox" checked={restock} onChange={(e) => setRestock(e.target.checked)} className="mt-0.5 h-4 w-4 rounded border-line accent-brand-600" />
              <span>
                {ar ? "إعادة القطع الراجعة للمخزون" : "Put the returned items back into stock"}
                <span className="block text-xs text-ink-soft">
                  {ar ? "ألغي التحديد إذا رجعت مفتوحة أو تالفة ولا تصلح للبيع." : "Uncheck if they came back opened or damaged and can't be sold."}
                </span>
              </span>
            </label>
          )}

          {!p ? (
            <div className="h-24 animate-pulse rounded-xl bg-surface-page" />
          ) : (
            <div className="space-y-1.5 rounded-xl bg-surface-page px-3 py-2.5 text-sm">
              <SummaryRow label={ar ? "إجمالي الطلب الآن" : "Order total now"} value={egp(p.totalBefore, lang)} muted />
              <SummaryRow label={ar ? "إجمالي الطلب بعد الإكمال" : "Order total after"} value={egp(p.totalAfter, lang)} bold />
              <SummaryRow label={ar ? "مدفوع حتى الآن" : "Paid so far"} value={egp(p.paid, lang)} muted />
              {p.refundDue > 0 && <SummaryRow label={ar ? "يُرد للعميل" : "To refund"} value={egp(p.refundDue, lang)} bold />}
              {p.owedAfter > 0 && <SummaryRow label={ar ? "متبقي على العميل" : "Customer will owe"} value={egp(p.owedAfter, lang)} bold />}
              {p.refundDue === 0 && p.owedAfter === 0 && (
                <p className="text-xs text-ink-soft">{ar ? "لا يوجد مبلغ يُرد ولا مستحق." : "Nothing to refund and nothing owed."}</p>
              )}
            </div>
          )}

          {p && p.refundDue > 0 && (
            <div className="space-y-2 rounded-xl border border-line px-3 py-2.5">
              <label className="flex items-center gap-2 text-sm text-ink">
                <input type="checkbox" checked={recordRefund} onChange={(e) => setRecordRefund(e.target.checked)} className="h-4 w-4 rounded border-line accent-brand-600" />
                {ar ? `تسجيل رد ${egp(p.refundDue, lang)} الآن` : `Record the ${egp(p.refundDue, lang)} refund now`}
              </label>
              {recordRefund && (
                <select value={method} onChange={(e) => setMethod(e.target.value)} className="w-full rounded-lg border border-line bg-surface px-3 py-2 text-sm">
                  {PAY_METHODS.map((m) => (
                    <option key={m.value} value={m.value}>{ar ? m.ar : m.en}</option>
                  ))}
                </select>
              )}
              <p className="text-xs text-ink-soft">
                {ar
                  ? "يُسجَّل على الطلب ويُرسل للمحاسب: مدين مردودات المبيعات / دائن الخزينة أو البنك."
                  : "Recorded on the order and sent to the accountant: Debit sales returns / Credit cash or bank."}
              </p>
            </div>
          )}
          {p && p.owedAfter > 0 && (
            <p className="text-xs text-ink-soft">
              {ar ? "حصّلي المتبقي من «تحصيل دفعة» على الطلب." : "Collect the rest with “Collect payment” on the order."}
            </p>
          )}

          {err && <p className="text-xs text-rose-600">{orderErrorText(err, ar)}</p>}
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-line px-5 py-3.5">
          <button onClick={onClose} className="btn-outline h-9 px-3 text-sm">{ar ? "ليس الآن" : "Not now"}</button>
          <button onClick={confirm} disabled={busy || !p} className="btn-primary h-9 px-4 text-sm disabled:opacity-50">
            {busy ? "…" : ar ? "إكمال" : "Complete"}
          </button>
        </div>
      </div>
    </div>
  );
}
