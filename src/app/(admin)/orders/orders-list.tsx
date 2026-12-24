"use client";

import { useCallback, useEffect, useMemo, useState, type MouseEvent as ReactMouseEvent } from "react";
import { useRouter } from "next/navigation";
import { useI18n, egp, num } from "@/lib/i18n";
import {
  labels,
  type Order,
  type PayMethod,
} from "@/lib/data";
import { listStoreOrders } from "./actions";
import { createDraftOrder } from "../draft-orders/actions";
import {
  getOrderDetail,
  getOrderTimeline,
  getOrderListMarks,
  fulfillOrder,
  type OrderDetail,
  type OrderListMarks,
  type TimelineEntry,
} from "./actions";
import { paymentMeta, fulfillMeta, methodLabel, TimelineRow } from "./order-ui";
import { PageHeader } from "@/components/page-header";
import { DataTable, type Column } from "@/components/data-table";
import { Card } from "@/components/ui";
import {
  StatusPill,
  ViewTabs,
  Checkbox,
  Toolbar,
  SearchInput,
  Select,
  Pagination,
  usePagination,
  type PillTone,
} from "@/components/dashboard-ui";
import { IcFile, IcX, IcCash, IcCourier, IcChat, IcAlert, IcOrders } from "@/components/icons";
import { LifecycleBadge } from "@/components/status";
import { ChannelBadge } from "@/components/channel-badge";
import { CHANNELS, CHANNEL_LABELS, type Channel } from "@/lib/channel";
import { inDateWindow, matchesDiscount, type DateKey } from "@/lib/order-filters";
import { languageLabel } from "@/lib/order-notifications";

/**
 * The orders list, mounted twice.
 *
 * Once at /orders showing everything, and once at /app/orders with the channel
 * pinned. Deliberately one component rather than two pages: a forked copy of a
 * list this size stops matching the original within a month, and the merchant
 * ends up with two screens that disagree about the same orders.
 *
 * When `lockChannel` is set the channel stops being a filter and becomes the
 * page's subject — the picker goes away, and clearing the filters cannot
 * escape it.
 *
 * A row opens the order's own page (/orders/1007). The payment and fulfillment
 * pills are their own click: they open a small popover — the items, the history,
 * and a button through to the full page — so a merchant can glance at "what's in
 * this" without leaving the list.
 */

type Tab = "all" | "unfulfilled" | "unpaid" | "open" | "attention";
type SortKey = "newest" | "oldest" | "total_high" | "total_low";


type OrderFlag = NonNullable<Order["flag"]>;
const flagPill: Record<OrderFlag, PillTone> = {
  fake_cod: "critical",
  return: "neutral",
  unpaid_delivered: "warning",
};

// Table row = an order plus the extra columns the Shopify-style list shows.
type Row = Order & {
  itemsCount: number;
  channel: Channel;
  tags: string[];
  city: string;
  discountAmount: number;
  discountCode: string | null;
  /** The full timestamp. `date` is only the day, which cannot tell two
   *  orders placed an hour apart from each other. */
  createdAt: string;
  /** The shopper's language when ordering (0101); null for an older order. */
  language: string | null;
};

type Pop = { order: Row; kind: "payment" | "fulfillment" | "timeline"; x: number; y: number };

export function OrdersList({ lockChannel }: { lockChannel?: Channel } = {}) {
  const { t, lang } = useI18n();
  const router = useRouter();
  const basePath = lockChannel ? "/app/orders" : "/orders";
  const [tab, setTab] = useState<Tab>("all");
  const [q, setQ] = useState("");
  const [payment, setPayment] = useState<string>("all");
  const [fulfillment, setFulfillment] = useState<string>("all");
  const [method, setMethod] = useState<"all" | PayMethod>("all");
  const [channel, setChannel] = useState<"all" | Channel>(lockChannel ?? "all");
  const [sort, setSort] = useState<SortKey>("newest");
  // "any" / "none" / a specific code.
  const [discount, setDiscount] = useState<string>("all");
  const [dateRange, setDateRange] = useState<DateKey>("all");
  // Arriving from the home page's "View these orders", the same period.
  useEffect(() => {
    const r = new URLSearchParams(window.location.search).get("range");
    if (r && ["today", "yesterday", "7d", "30d", "month"].includes(r)) setDateRange(r as DateKey);
  }, []);
  const [tag, setTag] = useState<string>("all");
  // "all", "none" (an order from before languages were saved) or a language code.
  const [language, setLanguage] = useState<string>("all");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [pop, setPop] = useState<Pop | null>(null);
  // "Create order" works like Shopify's: it opens a new draft order, where
  // the products and customer are picked and the draft is turned into an order.
  const [creating, setCreating] = useState(false);
  const [createErr, setCreateErr] = useState<string | null>(null);
  async function startOrder() {
    setCreating(true);
    setCreateErr(null);
    const res = await createDraftOrder({});
    setCreating(false);
    if (!res.ok) {
      setCreateErr(res.error);
      return;
    }
    router.push(`/draft-orders/${res.data.id}`);
  }
  const [placed, setPlaced] = useState<Row[]>([]);
  // order number -> the note and comment count the row draws beside the number.
  const [marks, setMarks] = useState<Record<string, OrderListMarks>>({});

  const reload = useCallback(async () => {
    const res = await listStoreOrders();
    if (res.ok) {
      setPlaced(
        res.data.map((o): Row => ({
          id: o.id,
          customer: o.customer,
          phone: o.phone,
          governorate: o.governorate,
          total: o.total,
          method: o.method,
          lifecycle: o.lifecycle,
          payment: o.payment,
          fulfillment: o.fulfillment,
          date: o.date,
          createdAt: o.createdAt,
          city: o.city,
          discountAmount: o.discountAmount,
          discountCode: o.discountCode,
          itemsCount: o.itemsCount,
          channel: o.channel,
          tags: o.tags,
          language: o.language ?? null,
        })),
      );
    }
  }, []);

  useEffect(() => {
    reload();
  }, [reload]);

  // One lookup per page of orders, after the rows themselves are in.
  useEffect(() => {
    if (!placed.length) return;
    let alive = true;
    (async () => {
      const res = await getOrderListMarks(placed.map((o) => o.id));
      if (alive && res.ok) setMarks(res.data);
    })();
    return () => {
      alive = false;
    };
  }, [placed]);

  // Orders that were actually placed, and nothing else.
  const orders = placed;

  // Offer only what exists: a filter that can return nothing is a dead end.
  const codesOnPage = useMemo(
    () => Array.from(new Set(orders.map((o) => o.discountCode).filter(Boolean) as string[])).sort(),
    [orders],
  );
  const tagsOnPage = useMemo(
    () => Array.from(new Set(orders.flatMap((o) => o.tags))).sort(),
    [orders],
  );
  // The languages orders were placed in (0101); none before it.
  const languagesOnPage = useMemo(
    () => Array.from(new Set(orders.map((o) => ("language" in o ? (o as Row).language : null)).filter((l): l is string => Boolean(l)))).sort(),
    [orders],
  );

  const ar = lang === "ar";
  const fmtDate = (d: string) =>
    new Date(d).toLocaleDateString(ar ? "ar-EG" : "en-US", {
      month: "short",
      day: "numeric",
    });

  /**
   * The day and the clock time an order came in.
   *
   * "Nov 4" cannot separate two orders an hour apart, and on a busy morning
   * that is most of the list. Today and yesterday are named rather than
   * dated, because that is how anyone reading a list of today's orders
   * thinks about them.
   */
  const fmtWhen = (iso: string): { day: string; time: string } => {
    const d = new Date(iso);
    if (isNaN(d.getTime())) return { day: "", time: "" };
    const time = d.toLocaleTimeString(ar ? "ar-EG" : "en-US", { hour: "numeric", minute: "2-digit" });
    const now = new Date();
    const yesterday = new Date(now);
    yesterday.setDate(now.getDate() - 1);
    const sameDay = (a: Date, b: Date) => a.toDateString() === b.toDateString();
    if (sameDay(d, now)) return { day: ar ? "اليوم" : "Today", time };
    if (sameDay(d, yesterday)) return { day: ar ? "أمس" : "Yesterday", time };
    return { day: fmtDate(iso), time };
  };

  const flagLabel = (f: OrderFlag) =>
    f === "fake_cod"
      ? ar
        ? "اشتباه وهمي"
        : "Suspected fake"
      : f === "unpaid_delivered"
        ? ar
          ? "سُلّم بدون تحصيل"
          : "Unpaid, delivered"
        : ar
          ? "مرتجع"
          : "Return";

  const openPill = (o: Row, kind: Pop["kind"], e: ReactMouseEvent<HTMLElement>) => {
    e.stopPropagation();
    const r = e.currentTarget.getBoundingClientRect();
    // Clamp so a pill near the right edge doesn't push the card off-screen.
    const x = Math.min(r.left, window.innerWidth - 340);
    setPop({ order: o, kind, x: Math.max(8, x), y: r.bottom + 6 });
  };

  // What each tab would show, counted over every order. The tabs and the cards
  // above the table read from the same numbers so they can never disagree.
  const counts = useMemo(() => {
    const today = new Date().toDateString();
    let todayN = 0, todaySales = 0, unfulfilled = 0, unpaid = 0, unpaidSum = 0, open = 0, attention = 0;
    for (const o of orders) {
      const live = o.lifecycle !== "cancelled";
      if (new Date(o.createdAt || o.date).toDateString() === today) {
        todayN += 1;
        if (live) todaySales += o.total;
      }
      if (o.fulfillment === "unfulfilled") unfulfilled += 1;
      if (o.payment === "pending") {
        unpaid += 1;
        if (live) unpaidSum += o.total;
      }
      if (o.lifecycle !== "completed" && o.lifecycle !== "cancelled") open += 1;
      if (o.flag) attention += 1;
    }
    return { all: orders.length, todayN, todaySales, unfulfilled, unpaid, unpaidSum, open, attention };
  }, [orders]);

  const tabs: { key: Tab; label: string; count: string }[] = [
    { key: "all", label: t("filter_all"), count: num(counts.all, lang) },
    { key: "unfulfilled", label: t("f_unfulfilled"), count: num(counts.unfulfilled, lang) },
    { key: "unpaid", label: t("p_pending"), count: num(counts.unpaid, lang) },
    { key: "open", label: ar ? "مفتوحة" : "Open", count: num(counts.open, lang) },
    { key: "attention", label: t("needs_attention"), count: num(counts.attention, lang) },
  ];

  const filtered = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const rows = orders.filter((o) => {
      if (tab === "unfulfilled" && o.fulfillment !== "unfulfilled") return false;
      if (tab === "unpaid" && o.payment !== "pending") return false;
      if (tab === "open" && (o.lifecycle === "completed" || o.lifecycle === "cancelled"))
        return false;
      if (tab === "attention" && !o.flag) return false;

      if (!matchesDiscount(discount, o)) return false;
      if (tag !== "all" && !o.tags.includes(tag)) return false;
      if (!inDateWindow(o.createdAt || o.date, dateRange)) return false;
      if (payment !== "all" && o.payment !== payment) return false;
      if (fulfillment !== "all" && o.fulfillment !== fulfillment) return false;
      if (method !== "all" && o.method !== method) return false;
      if (channel !== "all" && o.channel !== channel) return false;
      if (language !== "all" && (language === "none" ? Boolean(o.language) : o.language !== language)) return false;
      if (needle) {
        const hay = `${o.id} ${o.customer} ${o.phone} ${o.governorate}`.toLowerCase();
        if (!hay.includes(needle)) return false;
      }
      return true;
    });
    const sorted = [...rows];
    sorted.sort((a, b) => {
      switch (sort) {
        case "oldest":
          return (a.createdAt || a.date).localeCompare(b.createdAt || b.date);
        case "total_high":
          return b.total - a.total;
        case "total_low":
          return a.total - b.total;
        default:
          return (b.createdAt || b.date).localeCompare(a.createdAt || a.date) || Number(b.id) - Number(a.id);
      }
    });
    return sorted;
  }, [orders, tab, q, payment, fulfillment, method, channel, sort, discount, dateRange, tag, language]);

  const pg = usePagination(filtered, {
    perPage: 20,
    resetKey: `${tab}|${q}|${payment}|${fulfillment}|${method}|${channel}|${sort}|${language}`,
  });

  const filtersActive =
    q !== "" ||
    payment !== "all" ||
    fulfillment !== "all" ||
    method !== "all" ||
    language !== "all" ||
    (!lockChannel && channel !== "all");
  const allSelected = pg.items.length > 0 && pg.items.every((o) => selected.has(o.id));
  const someSelected = pg.items.some((o) => selected.has(o.id));

  function toggleAll() {
    setSelected(() => {
      if (allSelected) return new Set();
      return new Set(pg.items.map((o) => o.id));
    });
  }
  function toggleOne(id: string) {
    setSelected((prev) => {
      const n = new Set(prev);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  }

  const columns: Column<(typeof pg.items)[number]>[] = [
    {
      key: "order",
      header: t("col_order"),
      rank: "title",
      cell: (o) => (
        <span className="flex items-center gap-1.5">
          <span className="font-semibold text-ink">#{o.id}</span>
          {/* Note first, then the comment bubble — the pair Shopify shows. The
              note's own text is the tooltip, which beats a sentence saying one
              exists. Clicking it falls through to the row and opens the order,
              where the note can be changed. */}
          {marks[o.id]?.note && (
            <span
              title={(ar ? "ملاحظة: " : "Note: ") + marks[o.id].note}
              aria-label={ar ? "هذا الطلب به ملاحظة" : "This order has a note"}
              className="inline-flex text-ink-soft"
            >
              <IcFile className="h-3.5 w-3.5" />
            </span>
          )}
          {(marks[o.id]?.comments ?? 0) > 0 && (
            <span
              role="button"
              tabIndex={0}
              onClick={(e) => openPill(o, "timeline", e)}
              title={ar ? "هذا الطلب به تعليقات على المخطط الزمني." : "This order has timeline comments."}
              aria-label={ar ? "عرض تعليقات المخطط الزمني" : "Show timeline comments"}
              className="inline-flex cursor-pointer rounded-md text-ink-soft outline-none ring-brand-500/40 hover:text-ink focus-visible:ring-2"
            >
              <IcChat className="h-3.5 w-3.5" />
            </span>
          )}
          {/* Our own marker, and no longer a second document icon meaning
              something else entirely. It finally says what it is on hover. */}
          {o.flag && (
            <span title={flagLabel(o.flag)} aria-label={flagLabel(o.flag)} className="inline-flex text-amber-600">
              <IcAlert className="h-3.5 w-3.5" />
            </span>
          )}
          <span className="font-normal text-ink-muted sm:hidden">· {o.customer}</span>
        </span>
      ),
    },
    {
      key: "date",
      header: t("col_date"),
      rank: "secondary",
      cell: (o) => {
        // Shopify: "Today at 3:42 PM", "Dec 10 at 2:30 PM".
        const w = fmtWhen(o.createdAt || o.date);
        return <span className="text-ink-muted">{w.day}{w.time ? (ar ? ` ${w.time}` : ` at ${w.time}`) : ""}</span>;
      },
    },
    {
      key: "customer",
      header: t("col_customer"),
      rank: "secondary",
      // Shopify shows the name only; the phone is a hover away.
      cell: (o) => (
        <span className="text-ink" title={o.phone || undefined}>
          {o.customer || <span className="text-ink-soft">{ar ? "بدون عميل" : "No customer"}</span>}
        </span>
      ),
    },
    ...(lockChannel
      ? []
      : [
          {
            key: "channel",
            header: t("col_channel"),
            rank: "secondary" as const,
            cell: (o: (typeof pg.items)[number]) => <ChannelBadge value={o.channel} />,
          },
        ]),
    {
      key: "total",
      header: t("col_total"),
      rank: "primary",
      align: "end",
      cell: (o) => <span className="text-ink">{egp(o.total, lang)}</span>,
    },
    {
      key: "payment",
      header: ar ? "حالة الدفع" : "Payment status",
      rank: "primary",
      cell: (o) => {
        const m = paymentMeta(String(o.payment));
        return (
          <span
            role="button"
            tabIndex={0}
            onClick={(e) => openPill(o, "payment", e)}
            className="inline-flex cursor-pointer rounded-full outline-none ring-brand-500/40 focus-visible:ring-2"
            title={ar ? "عرض تفاصيل الدفع" : "Payment details"}
          >
            <StatusPill label={ar ? m.ar : m.en} tone={m.tone} hollow={m.hollow} />
          </span>
        );
      },
    },
    {
      key: "fulfillment",
      header: ar ? "حالة التنفيذ" : "Fulfillment status",
      rank: "secondary",
      cell: (o) => {
        const m = fulfillMeta(String(o.fulfillment));
        return (
          <span
            role="button"
            tabIndex={0}
            onClick={(e) => openPill(o, "fulfillment", e)}
            className="inline-flex cursor-pointer rounded-full outline-none ring-brand-500/40 focus-visible:ring-2"
            title={ar ? "عرض تفاصيل التنفيذ" : "Fulfillment details"}
          >
            <StatusPill label={ar ? m.ar : m.en} tone={m.tone} hollow={m.hollow} />
          </span>
        );
      },
    },
    {
      key: "items",
      header: ar ? "الأصناف" : "Items",
      rank: "secondary",
      cell: (o) => (
        <span className="text-ink-muted">
          {num(o.itemsCount, lang)} {ar ? "صنف" : o.itemsCount === 1 ? "item" : "items"}
        </span>
      ),
      hideBelow: "lg",
    },
    {
      key: "destination",
      header: ar ? "التوصيل" : "Delivery",
      rank: "secondary",
      cell: (o) => (
        <span className="flex items-center gap-2">
          <span className="min-w-0 text-ink-muted">
            {[o.city, o.governorate].filter(Boolean).join(", ") || "—"}
          </span>
          {o.flag && <StatusPill label={flagLabel(o.flag)} tone={flagPill[o.flag]} />}
        </span>
      ),
      hideBelow: "lg",
    },
    {
      key: "tags",
      header: ar ? "الوسوم" : "Tags",
      rank: "secondary",
      cell: (o) =>
        o.tags.length ? (
          <span className="flex flex-wrap gap-1">
            {o.tags.slice(0, 3).map((tg) => (
              <span key={tg} className="rounded-md bg-surface-page px-1.5 py-0.5 text-[11px] text-ink-muted">{tg}</span>
            ))}
            {o.tags.length > 3 && <span className="text-[11px] text-ink-soft">+{o.tags.length - 3}</span>}
          </span>
        ) : (
          <span className="text-ink-soft">—</span>
        ),
      hideBelow: "lg",
    },
    {
      key: "status",
      header: ar ? "حالة الطلب" : "Order status",
      rank: "secondary",
      cell: (o) => <LifecycleBadge v={o.lifecycle} />,
    },
  ];

  return (
    <>
      <PageHeader
        title={
          lockChannel
            ? `${t("nav_orders")} — ${CHANNEL_LABELS[lockChannel][ar ? "ar" : "en"]}`
            : t("nav_orders")
        }
        subtitle={
          lockChannel === "app"
            ? ar
              ? "الطلبات القادمة من التطبيق فقط"
              : "Orders placed in the app only"
            : ar
              ? "إدارة ومتابعة الطلبات"
              : "Manage & track orders"
        }
        actions={<button className="btn-outline h-10">{t("export")}</button>}
        primary={{
          label: creating ? (ar ? "جاري الإنشاء…" : "Starting…") : ar ? "إنشاء طلب" : "Create order",
          onClick: () => void startOrder(),
          disabled: creating,
        }}
      />
      {createErr && <p className="mb-3 text-sm text-rose-600">{createErr}</p>}

      {/* At a glance. Each card is also a shortcut to the tab it counts. */}
      <div className="mb-3 grid grid-cols-2 gap-3 lg:grid-cols-4">
        {(
          [
            { key: "all", icon: IcOrders, tint: "bg-brand-500/10 text-brand-600", label: ar ? "طلبات اليوم" : "Today's orders", value: num(counts.todayN, lang), sub: egp(counts.todaySales, lang) },
            { key: "unfulfilled", icon: IcCourier, tint: "bg-yellow-500/10 text-yellow-600", label: ar ? "بانتظار الشحن" : "Waiting to ship", value: num(counts.unfulfilled, lang), sub: ar ? "غير منفّذة" : "unfulfilled" },
            { key: "unpaid", icon: IcCash, tint: "bg-amber-500/10 text-amber-600", label: ar ? "لم يُحصّل بعد" : "Not collected yet", value: egp(counts.unpaidSum, lang), sub: `${num(counts.unpaid, lang)} ${ar ? "طلب" : "orders"}` },
            { key: "attention", icon: IcAlert, tint: "bg-rose-500/10 text-rose-600", label: t("needs_attention"), value: num(counts.attention, lang), sub: ar ? "تحتاج مراجعة" : "to review" },
          ] as const
        ).map((c) => {
          const Icon = c.icon;
          const on = tab === c.key && c.key !== "all";
          return (
            <button
              key={c.key + c.label}
              type="button"
              onClick={() => setTab(c.key as Tab)}
              className={`card flex items-center gap-2.5 p-3 text-start sm:gap-3 sm:p-4 transition-shadow hover:shadow-md ${on ? "ring-2 ring-brand-500/40" : ""}`}
            >
              <span className={`grid h-9 w-9 shrink-0 place-items-center rounded-full sm:h-11 sm:w-11 ${c.tint}`}>
                <Icon className="h-5 w-5" />
              </span>
              <span className="min-w-0">
                <span className="block truncate text-xs font-medium text-ink-soft">{c.label}</span>
                <span className="block truncate text-base font-bold tabular-nums text-ink sm:text-xl">{c.value}</span>
                <span className="block truncate text-xs text-ink-muted">{c.sub}</span>
              </span>
            </button>
          );
        })}
      </div>

      <Card className="overflow-hidden">
        {/* Tabs */}
        <div className="flex items-center gap-2 border-b border-line px-3 py-2">
          <ViewTabs tabs={tabs} active={tab} onChange={(k) => setTab(k as Tab)} />
        </div>

        {/* Toolbar or bulk bar */}
        {someSelected ? (
          <div className="flex items-center gap-3 border-b border-line bg-brand-50/50 px-3 py-2.5">
            <span className="text-sm font-medium text-ink">
              {num([...selected].length, lang)} {ar ? "محدد" : "selected"}
            </span>
            <button
              onClick={async () => {
                const ids = [...selected];
                // One press, one token per order: pressing the bulk button
                // twice asks for the same shipments, not a second set.
                const press = `b-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
                for (const id of ids) await fulfillOrder(id, { token: `${press}:${id}` });
                setSelected(new Set());
                await reload();
              }}
              className="btn-outline h-8 px-3 text-xs"
            >
              {ar ? "تعليم كمنفّذ" : "Mark fulfilled"}
            </button>
            <button className="btn-outline h-8 px-3 text-xs">{t("export")}</button>
            <button onClick={() => setSelected(new Set())} className="btn-ghost ms-auto h-8 px-2 text-xs">
              <IcX className="h-3.5 w-3.5" /> {ar ? "إلغاء التحديد" : "Clear"}
            </button>
          </div>
        ) : (
          <Toolbar>
            <SearchInput value={q} onChange={setQ} placeholder={t("search")} />
            <Select value={payment} onChange={(v) => setPayment(v)}>
              <option value="all">{t("col_payment")}</option>
              {["pending", "partially_paid", "paid", "partially_refunded", "refunded"].map((p) => {
                const m = paymentMeta(p);
                return <option key={p} value={p}>{ar ? m.ar : m.en}</option>;
              })}
            </Select>
            <Select value={fulfillment} onChange={(v) => setFulfillment(v)}>
              <option value="all">{t("col_fulfillment")}</option>
              {["unfulfilled", "partial", "fulfilled"].map((f) => {
                const m = fulfillMeta(f);
                return <option key={f} value={f}>{ar ? m.ar : m.en}</option>;
              })}
            </Select>
            <Select value={method} onChange={(v) => setMethod(v as "all" | PayMethod)}>
              <option value="all">{ar ? "طريقة الدفع" : "Method"}</option>
              {(["cod", "card", "wallet"] as PayMethod[]).map((m) => (
                <option key={m} value={m}>{t(labels.methodKey[m])}</option>
              ))}
            </Select>
            {!lockChannel && (
              <Select value={channel} onChange={(v) => setChannel(v as "all" | Channel)}>
                <option value="all">{t("col_channel")}</option>
                {CHANNELS.map((ch) => (
                  <option key={ch} value={ch}>{CHANNEL_LABELS[ch][ar ? "ar" : "en"]}</option>
                ))}
              </Select>
            )}
            <Select value={discount} onChange={(v) => setDiscount(v)}>
              <option value="all">{ar ? "الخصم" : "Discount"}</option>
              <option value="any">{ar ? "عليه خصم" : "With a discount"}</option>
              <option value="none">{ar ? "بدون خصم" : "No discount"}</option>
              {codesOnPage.map((c) => (
                <option key={c} value={c}>{c}</option>
              ))}
            </Select>
            <Select value={dateRange} onChange={(v) => setDateRange(v as DateKey)}>
              <option value="all">{t("col_date")}</option>
              <option value="today">{ar ? "اليوم" : "Today"}</option>
              <option value="yesterday">{ar ? "أمس" : "Yesterday"}</option>
              <option value="7d">{ar ? "آخر ٧ أيام" : "Last 7 days"}</option>
              <option value="30d">{ar ? "آخر ٣٠ يوماً" : "Last 30 days"}</option>
              <option value="month">{ar ? "هذا الشهر" : "This month"}</option>
            </Select>
            {languagesOnPage.length > 0 && (
              <Select value={language} onChange={(v) => setLanguage(v)}>
                <option value="all">{ar ? "اللغة" : "Language"}</option>
                {languagesOnPage.map((l) => (
                  <option key={l} value={l}>{languageLabel(l, ar ? "ar" : "en")}</option>
                ))}
                <option value="none">{ar ? "بدون لغة محفوظة (الافتراضية)" : "No language saved (default)"}</option>
              </Select>
            )}
            {tagsOnPage.length > 0 && (
              <Select value={tag} onChange={(v) => setTag(v)}>
                <option value="all">{ar ? "الوسوم" : "Tags"}</option>
                {tagsOnPage.map((tg) => (
                  <option key={tg} value={tg}>{tg}</option>
                ))}
              </Select>
            )}
            <Select value={sort} onChange={(v) => setSort(v as SortKey)}>
              <option value="newest">{t("sort_label")}: {ar ? "الأحدث" : "Newest"}</option>
              <option value="oldest">{ar ? "الأقدم" : "Oldest"}</option>
              <option value="total_high">{ar ? "الأعلى قيمة" : "Total high → low"}</option>
              <option value="total_low">{ar ? "الأقل قيمة" : "Total low → high"}</option>
            </Select>
            {filtersActive && (
              <button
                onClick={() => {
                  setPayment("all");
                  setFulfillment("all");
                  setMethod("all");
                  setChannel(lockChannel ?? "all");
                  setLanguage("all");
                  setQ("");
                }}
                className="btn-ghost h-9 gap-1 px-2.5 text-xs text-ink-muted"
              >
                <IcX className="h-3.5 w-3.5" /> {t("clear_filters")}
              </button>
            )}
            <span className="ms-auto text-xs text-ink-soft">
              {num(filtered.length, lang)} {t("results_word")}
              {/* The same sum the home page shows for the same period:
                  cancelled orders are listed but not counted as sales. */}
              {" · "}
              {ar ? "المبيعات" : "Sales"} {egp(filtered.reduce((n, o) => n + (o.lifecycle === "cancelled" ? 0 : o.total), 0), lang)}
              {(() => {
                const c = filtered.filter((o) => o.lifecycle === "cancelled").length;
                return c > 0 ? (ar ? ` (${num(c, lang)} ملغي غير محسوب)` : ` (${c} cancelled not counted)`) : null;
              })()}
            </span>
          </Toolbar>
        )}

        {/* Rows: a table on a desktop, cards a thumb can open on a phone */}
        <DataTable
          flush
          rows={pg.items}
          columns={columns}
          getKey={(o) => o.id}
          onRowClick={(o) => router.push(`${basePath}/${o.id}`)}
          selectable={(o) => <Checkbox checked={selected.has(o.id)} onChange={() => toggleOne(o.id)} />}
          selectAll={<Checkbox checked={allSelected} indeterminate={someSelected} onChange={toggleAll} />}
          empty={
            <div className="py-10 text-center">
              <div className="font-semibold text-ink">{ar ? "لا توجد طلبات مطابقة" : "No matching orders"}</div>
              <p className="mt-1 text-sm text-ink-soft">
                {ar ? "جرّب تعديل الفلاتر." : "Try adjusting your filters."}
              </p>
            </div>
          }
        />

        <Pagination {...pg} />
      </Card>

      {pop?.kind === "timeline" && (
        <TimelinePopover
          pop={pop}
          basePath={basePath}
          ar={ar}
          onCount={(orderNumber, count) =>
            setMarks((prev) => ({ ...prev, [orderNumber]: { ...(prev[orderNumber] ?? { note: "" }), comments: count } }))
          }
          onClose={() => setPop(null)}
        />
      )}
      {pop && pop.kind !== "timeline" && (
        <StatusPopover
          pop={pop}
          basePath={basePath}
          ar={ar}
          lang={lang}
          onClose={() => setPop(null)}
        />
      )}
    </>
  );
}

// ---- Status popover (list "peek", with a way through to the full page) -------
function StatusPopover({
  pop,
  basePath,
  ar,
  lang,
  onClose,
}: {
  pop: Pop;
  basePath: string;
  ar: boolean;
  lang: "ar" | "en";
  onClose: () => void;
}) {
  const { t } = useI18n();
  const router = useRouter();
  const [d, setD] = useState<OrderDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const o = pop.order;

  useEffect(() => {
    let alive = true;
    (async () => {
      const res = await getOrderDetail(o.id);
      if (!alive) return;
      if (res.ok) setD(res.data);
      setLoading(false);
    })();
    return () => {
      alive = false;
    };
  }, [o.id]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const fmtTime = (s: string) =>
    new Date(s).toLocaleString(ar ? "ar-EG" : "en-US", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

  const pm = paymentMeta(d?.paymentStatus ?? String(o.payment));
  const fm = fulfillMeta(d?.fulfillmentStatus ?? String(o.fulfillment));

  return (
    <>
      {/* Outside-click catcher */}
      <div className="fixed inset-0 z-40" onClick={onClose} />
      <div
        className="fixed z-50 w-[320px] max-w-[calc(100vw-16px)] overflow-hidden rounded-2xl border border-line bg-surface shadow-xl"
        style={{ left: pop.x, top: Math.min(pop.y, window.innerHeight - 340) }}
        dir={ar ? "rtl" : "ltr"}
      >
        <div className="flex items-center justify-between border-b border-line px-4 py-2.5">
          <div className="flex items-center gap-2 text-sm font-semibold text-ink">
            {pop.kind === "payment" ? <IcCash className="h-4 w-4 text-ink-soft" /> : <IcCourier className="h-4 w-4 text-ink-soft" />}
            #{o.id}
          </div>
          <StatusPill
            label={pop.kind === "payment" ? (ar ? pm.ar : pm.en) : ar ? fm.ar : fm.en}
            tone={pop.kind === "payment" ? pm.tone : fm.tone}
            hollow={pop.kind === "payment" ? pm.hollow : fm.hollow}
          />
        </div>

        <div className="max-h-[240px] overflow-y-auto px-4 py-3 text-sm">
          {loading ? (
            <div className="py-4 text-center text-ink-soft">{t("loading")}</div>
          ) : !d ? (
            <div className="py-4 text-center text-ink-soft">{ar ? "تعذّر التحميل" : "Couldn't load"}</div>
          ) : pop.kind === "payment" ? (
            <>
              <div className="space-y-1.5">
                <PopRow label={ar ? "الإجمالي" : "Total"} value={egp(d.total, lang)} bold />
                <PopRow label={ar ? "المدفوع" : "Paid"} value={egp(d.amountPaid, lang)} />
                <PopRow label={ar ? "المتبقي" : "Balance"} value={egp(d.balance, lang)} bold />
              </div>
              {d.payments.length > 0 && (
                <div className="mt-3 border-t border-line pt-2">
                  <div className="mb-1.5 text-xs font-medium uppercase tracking-wide text-ink-soft">
                    {ar ? "سجل المدفوعات" : "Payment history"}
                  </div>
                  <ul className="space-y-1">
                    {d.payments.map((p) => (
                      <li key={p.id} className="flex items-center justify-between text-xs">
                        <span className="text-ink-muted">
                          {p.kind === "refund" ? (ar ? "استرجاع" : "Refund") : (ar ? "دفعة" : "Payment")} · {methodLabel(p.method, ar)} · {fmtTime(p.createdAt)}
                        </span>
                        <span className={p.kind === "refund" ? "font-semibold text-rose-600" : "font-semibold text-emerald-600"}>
                          {p.kind === "refund" ? "−" : "+"}{egp(p.amount, lang)}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </>
          ) : (
            <>
              <div className="space-y-2">
                {d.items.map((li) => {
                  const remaining = li.quantity - li.fulfilledQuantity;
                  return (
                    <div key={li.id} className="flex items-center gap-2">
                      <div className="h-9 w-9 shrink-0 overflow-hidden rounded-lg border border-line bg-surface-page">
                        {li.imageUrl ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img src={li.imageUrl} alt="" className="h-full w-full object-cover" />
                        ) : null}
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="line-clamp-1 text-xs font-medium text-ink">{li.productName}</div>
                        <div className="text-[11px]">
                          {remaining === 0 ? (
                            <span className="text-emerald-600">{ar ? "تم التنفيذ" : "Fulfilled"} ✓</span>
                          ) : (
                            <span className="text-amber-600">
                              {ar
                                ? `${num(li.fulfilledQuantity, lang)} من ${num(li.quantity, lang)}`
                                : `${li.fulfilledQuantity} of ${li.quantity}`}
                            </span>
                          )}
                        </div>
                      </div>
                      <span className="text-xs text-ink-muted">× {num(li.quantity, lang)}</span>
                    </div>
                  );
                })}
              </div>
              {d.fulfillments.length > 0 && (
                <div className="mt-3 border-t border-line pt-2">
                  <div className="mb-1.5 text-xs font-medium uppercase tracking-wide text-ink-soft">
                    {ar ? "سجل التنفيذ" : "Fulfillment history"}
                  </div>
                  <ul className="space-y-1">
                    {d.fulfillments.map((f) => (
                      <li key={f.id} className="text-xs text-ink-muted">
                        {f.items.reduce((s, i) => s + i.quantity, 0)} {ar ? "قطعة" : "items"} · {fmtTime(f.createdAt)}
                        {f.tracking ? <span className="text-ink-soft" dir="ltr"> · {f.tracking}</span> : null}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </>
          )}
        </div>

        <div className="border-t border-line p-2">
          <button
            onClick={() => router.push(`${basePath}/${o.id}`)}
            className="btn-primary h-9 w-full justify-center text-sm"
          >
            {ar ? "عرض تفاصيل الطلب" : "View order details"}
          </button>
        </div>
      </div>
    </>
  );
}


// ---- Timeline popover (the comment bubble on a list row) --------------------
/**
 * The order's timeline, read and corrected without leaving the list.
 *
 * It renders the same TimelineRow as the order page, so an edit here behaves
 * exactly as it does there. The count is still reported back after a change,
 * because an edit can turn the list's idea of this order stale.
 */
function TimelinePopover({
  pop,
  basePath,
  ar,
  onCount,
  onClose,
}: {
  pop: Pop;
  basePath: string;
  ar: boolean;
  onCount: (orderNumber: string, count: number) => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const router = useRouter();
  const [entries, setEntries] = useState<TimelineEntry[] | null>(null);
  const o = pop.order;

  useEffect(() => {
    let alive = true;
    (async () => {
      const res = await getOrderTimeline(o.id);
      if (alive) setEntries(res.ok ? res.data : []);
    })();
    return () => {
      alive = false;
    };
  }, [o.id]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const apply = (next: TimelineEntry[]) => {
    setEntries(next);
    onCount(o.id, next.filter((e) => e.type === "comment").length);
  };

  const fmtTime = (s: string) =>
    new Date(s).toLocaleString(ar ? "ar-EG" : "en-US", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

  return (
    <>
      <div className="fixed inset-0 z-40" onClick={onClose} />
      <div
        className="fixed z-50 w-[340px] max-w-[calc(100vw-16px)] overflow-hidden rounded-2xl border border-line bg-surface shadow-xl"
        style={{ left: pop.x, top: Math.min(pop.y, window.innerHeight - 340) }}
        dir={ar ? "rtl" : "ltr"}
      >
        <div className="flex items-center justify-between border-b border-line px-4 py-2.5">
          <div className="flex items-center gap-2 text-sm font-semibold text-ink">
            <IcChat className="h-4 w-4 text-ink-soft" />
            #{o.id}
          </div>
          <span className="text-xs text-ink-soft">{ar ? "المخطط الزمني" : "Timeline"}</span>
        </div>

        <div className="max-h-[260px] overflow-y-auto px-4 py-3">
          {entries === null ? (
            <div className="py-4 text-center text-sm text-ink-soft">{t("loading")}</div>
          ) : entries.length === 0 ? (
            <div className="py-4 text-center text-sm text-ink-soft">{ar ? "لا يوجد نشاط بعد." : "No activity yet."}</div>
          ) : (
            <ul className="space-y-3">
              {entries.map((e) => (
                <TimelineRow
                  key={e.id}
                  orderNumber={o.id}
                  ar={ar}
                  entry={e}
                  onChanged={(next) => apply(entries.map((x) => (x.id === next.id ? next : x)))}
                  fmtTime={fmtTime}
                />
              ))}
            </ul>
          )}
        </div>

        <div className="border-t border-line p-2">
          <button
            onClick={() => router.push(`${basePath}/${o.id}`)}
            className="btn-primary h-9 w-full justify-center text-sm"
          >
            {ar ? "عرض تفاصيل الطلب" : "View order details"}
          </button>
        </div>
      </div>
    </>
  );
}

function PopRow({ label, value, bold }: { label: string; value: string; bold?: boolean }) {
  return (
    <div className="flex items-center justify-between">
      <span className="text-ink-muted">{label}</span>
      <span className={bold ? "font-semibold text-ink" : "text-ink"}>{value}</span>
    </div>
  );
}
