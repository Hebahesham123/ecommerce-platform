"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  ResponsiveContainer, ComposedChart, Area, Bar, CartesianGrid, XAxis, YAxis, Tooltip,
  PieChart, Pie, Cell,
} from "recharts";
import { lifecycleHex, labels } from "@/lib/data";
import { LifecycleBadge } from "@/components/status";
import { useI18n, egp, num } from "@/lib/i18n";
import {
  type InventoryItem, totalAvailable, stockStatus, LOW_STOCK_THRESHOLD,
} from "@/lib/inventory";
import { listInventory } from "../inventory/actions";
import { getLowStockThreshold } from "../settings/stock-actions";
import { listStoreOrders, type PlacedOrder } from "../orders/actions";
import { PageHeader } from "@/components/page-header";
import { KpiCard, Panel, ChartFrame, chartAxis } from "@/components/analytics-ui";
import { dateWindow, inDateWindow, type DateKey } from "@/lib/order-filters";

/**
 * The overview.
 *
 * Every figure on this page is the merchant's own orders and stock, counted
 * here - there is no sample series behind the chart and no placeholder revenue
 * when a store is quiet. A new store sees zeroes and an empty chart, which is
 * the truth, rather than a demo that flatters it.
 */

/**
 * The periods the page can show - the same ones, with the same edges, as the
 * date filter on the Orders list, so a figure here can be checked there.
 */
type Range = Exclude<DateKey, "all">;
const RANGES: { key: Range; ar: string; en: string }[] = [
  { key: "today", ar: "اليوم", en: "Today" },
  { key: "yesterday", ar: "أمس", en: "Yesterday" },
  { key: "7d", ar: "آخر ٧ أيام", en: "Last 7 days" },
  { key: "30d", ar: "آخر ٣٠ يوماً", en: "Last 30 days" },
  { key: "month", ar: "هذا الشهر", en: "This month" },
];
const DAY_MS = 86400000;

/** A moment's calendar day in the shop's own time, as YYYY-MM-DD. */
function localDay(at: Date): string {
  return `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, "0")}-${String(at.getDate()).padStart(2, "0")}`;
}

/** Every calendar day from `from` up to `to` (exclusive), oldest first. */
function daysBetween(from: number, to: number): string[] {
  const out: string[] = [];
  const d = new Date(from);
  while (d.getTime() < to && out.length < 62) {
    out.push(localDay(d));
    d.setDate(d.getDate() + 1);
  }
  return out;
}

const dayOf = (iso: string) => localDay(new Date(iso));

/** How much this period is up or down on the one before it. */
function delta(now: number, before: number): number | undefined {
  if (!before) return undefined;
  return Math.round(((now - before) / before) * 100);
}

export default function DashboardPage() {
  const { t, lang } = useI18n();
  const ar = lang === "ar";

  const [items, setItems] = useState<InventoryItem[]>([]);

  // The merchant's own "running low" line, from Settings -> Notifications.
  // Starts at the shipped default so the first paint matches what the page
  // showed before, then settles on their number.
  const [lowAt, setLowAt] = useState(LOW_STOCK_THRESHOLD);
  useEffect(() => {
    getLowStockThreshold()
      .then(setLowAt)
      // A badge colour is never worth an error boundary.
      .catch(() => {});
  }, []);
  const [placed, setPlaced] = useState<PlacedOrder[]>([]);
  const [loading, setLoading] = useState(true);

  // Orders first, on their own: the figures at the top of the page should not
  // wait on a catalogue of a thousand products to finish loading.
  useEffect(() => {
    listStoreOrders()
      .then((ord) => ord.ok && setPlaced(ord.data))
      // Overview is the one page everybody lands on, so a member who has no
      // Orders is refused here rather than redirected. The figures that read
      // orders simply stay at zero; they are not an error.
      .catch(() => {})
      // A failed read still ends the wait: a skeleton that never resolves
      // reads as a broken page.
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    listInventory()
      .then((inv) => inv.ok && setItems(inv.data))
      .catch(() => {});
  }, []);

  const live = useMemo(() => placed.filter((o) => o.lifecycle !== "cancelled"), [placed]);

  const [range, setRange] = useState<Range>("30d");
  // The window, its end capped at the end of today, and the same length just
  // before it for the up/down figures.
  const win = useMemo(() => {
    const w = dateWindow(range)!;
    const now = new Date();
    const endOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime() + DAY_MS;
    const to = Math.min(w.to, endOfToday);
    return { from: w.from, to, prevFrom: w.from - (to - w.from) };
  }, [range]);
  const days = useMemo(() => daysBetween(win.from, win.to), [win]);
  const series = useMemo(() => {
    const byDay = new Map(days.map((d) => [d, { sales: 0, orders: 0, phones: new Set<string>() }]));
    for (const o of live) {
      const slot = byDay.get(dayOf(o.createdAt || o.date));
      if (!slot) continue;
      slot.sales += o.total;
      slot.orders += 1;
      slot.phones.add(o.phone);
    }
    return days.map((d) => {
      const v = byDay.get(d)!;
      return {
        day: d,
        label: new Date(d).toLocaleDateString(ar ? "ar-EG" : "en-GB", { day: "numeric", month: "short" }),
        sales: v.sales,
        orders: v.orders,
        aov: v.orders ? Math.round(v.sales / v.orders) : 0,
        customers: v.phones.size,
      };
    });
  }, [days, live, ar]);

  // This period against the one just before it, so a delta means something.
  const stats = useMemo(() => {
    const inWindow = (o: PlacedOrder, from: number, to: number) => {
      const at = new Date(o.createdAt || o.date).getTime();
      return at >= from && at < to;
    };
    const nowOrders = live.filter((o) => inDateWindow(o.createdAt || o.date, range));
    const prevOrders = live.filter((o) => inWindow(o, win.prevFrom, win.from));
    const sum = (list: PlacedOrder[]) => list.reduce((s, o) => s + o.total, 0);
    const revenue = sum(nowOrders);
    const prevRevenue = sum(prevOrders);
    const aov = nowOrders.length ? Math.round(revenue / nowOrders.length) : 0;
    const prevAov = prevOrders.length ? Math.round(prevRevenue / prevOrders.length) : 0;
    const customers = new Set(nowOrders.map((o) => o.phone)).size;
    const prevCustomers = new Set(prevOrders.map((o) => o.phone)).size;
    return {
      revenue,
      revenueDelta: delta(revenue, prevRevenue),
      orders: nowOrders.length,
      ordersDelta: delta(nowOrders.length, prevOrders.length),
      aov,
      aovDelta: delta(aov, prevAov),
      customers,
      customersDelta: delta(customers, prevCustomers),
      allRevenue: sum(live),
      allOrders: live.length,
    };
  }, [live, range, win]);

  // Every order in the window by where it stands, cancelled included: the
  // donut is about the pipeline, not the takings.
  const byStatus = useMemo(() => {
    const counts = new Map<PlacedOrder["lifecycle"], number>();
    for (const o of placed) {
      if (!inDateWindow(o.createdAt || o.date, range)) continue;
      counts.set(o.lifecycle, (counts.get(o.lifecycle) ?? 0) + 1);
    }
    const order: PlacedOrder["lifecycle"][] = ["placed", "confirmed", "packed", "shipped", "completed", "cancelled"];
    return order
      .map((k) => ({ key: k, name: t(labels.lifecycleKey[k]), value: counts.get(k) ?? 0, color: lifecycleHex[k] }))
      .filter((r) => r.value > 0);
  }, [placed, range, t]);
  const statusTotal = byStatus.reduce((n, r) => n + r.value, 0);

  const stock = useMemo(() => {
    const low = items.filter((i) => stockStatus(totalAvailable(i), lowAt) === "low_stock");
    const out = items.filter((i) => totalAvailable(i) <= 0);
    return { low, out, needs: [...out, ...low].slice(0, 5) };
  }, [items, lowAt]);

  const recentCustomers = useMemo(() => {
    const seen = new Map<string, { name: string; gov: string; total: number }>();
    for (const o of live) if (!seen.has(o.phone)) seen.set(o.phone, { name: o.customer, gov: o.governorate, total: o.total });
    return [...seen.values()].slice(0, 5);
  }, [live]);

  const period = RANGES.find((r) => r.key === range)![ar ? "ar" : "en"];

  return (
    <>
      <PageHeader
        title={t("nav_overview")}
        subtitle={
          ar
            ? `${period} · ${num(stats.allOrders, lang)} طلب بإجمالي ${egp(stats.allRevenue, lang)} منذ البداية.`
            : `${period} · ${num(stats.allOrders, lang)} orders worth ${egp(stats.allRevenue, lang)} all time.`
        }
        actions={
          <>
          <select
            value={range}
            onChange={(e) => setRange(e.target.value as Range)}
            className="inp h-10 w-auto"
            aria-label={ar ? "الفترة" : "Period"}
          >
            {RANGES.map((r) => (
              <option key={r.key} value={r.key}>{ar ? r.ar : r.en}</option>
            ))}
          </select>
          <Link href={`/orders?range=${range}`} className="btn-outline h-10">
            {ar ? "عرض هذه الطلبات" : "View these orders"}
          </Link>
          <Link href="/shop" className="btn-outline h-10">
            {ar ? "زيارة المتجر" : "Visit store"}
          </Link>
          </>
        }
        primary={{ label: ar ? "إضافة منتج" : "Add product", href: "/inventory?new=1" }}
      />

      <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        <KpiCard label={t("kpi_revenue")} value={egp(stats.revenue, lang)} delta={stats.revenueDelta} note={period} loading={loading} spark={series.map((d) => d.sales)} tone="brand" />
        <KpiCard label={t("kpi_orders")} value={num(stats.orders, lang)} delta={stats.ordersDelta} note={period} loading={loading} spark={series.map((d) => d.orders)} tone="sky" />
        <KpiCard label={t("kpi_aov")} value={egp(stats.aov, lang)} delta={stats.aovDelta} note={period} loading={loading} spark={series.map((d) => d.aov)} tone="amber" />
        <KpiCard label={ar ? "العملاء" : "Customers"} value={num(stats.customers, lang)} delta={stats.customersDelta} note={period} loading={loading} spark={series.map((d) => d.customers)} tone="emerald" />
      </div>

      <div className="mt-3 grid grid-cols-1 gap-3 lg:grid-cols-3">
        <Panel
          className="lg:col-span-2"
          title={ar ? "الإيرادات" : "Revenue"}
          action={
            <span className="flex items-center gap-3 text-xs text-ink-muted">
              <span className="flex items-center gap-1"><span className="h-2 w-2 rounded-full bg-[#7a67e8]" />{ar ? "الإيرادات" : "Revenue"}</span>
              <span className="flex items-center gap-1"><span className="h-2 w-2 rounded-full bg-[#0ea5e9]" />{ar ? "الطلبات" : "Orders"}</span>
              <span className="text-sm font-semibold text-ink">{egp(stats.revenue, lang)}</span>
            </span>
          }
        >
          <ChartFrame empty={stats.orders === 0} emptyText={ar ? "لا طلبات في هذه الفترة." : "No orders in this period."}>
            <ResponsiveContainer width="100%" height="100%">
              <ComposedChart data={series} margin={{ top: 8, right: 4, left: 0, bottom: 0 }}>
                <CartesianGrid vertical={false} stroke="rgba(148,148,168,0.16)" />
                <XAxis dataKey="label" {...chartAxis} interval="preserveStartEnd" />
                <YAxis yAxisId="egp" {...chartAxis} width={48} tickFormatter={(v) => new Intl.NumberFormat(ar ? "ar-EG" : "en", { notation: "compact", maximumFractionDigits: 1 }).format(Number(v))} />
                <YAxis yAxisId="n" orientation="right" {...chartAxis} width={28} allowDecimals={false} />
                <Tooltip
                  cursor={{ fill: "rgba(148,148,168,0.08)" }}
                  content={({ active, payload, label }) =>
                    active && payload?.length ? (
                      <div className="rounded-md border border-line bg-surface px-3 py-2 text-xs shadow-pop">
                        <div className="font-semibold text-ink">{label}</div>
                        <div className="mt-1 flex items-center gap-1.5 text-ink-muted">
                          <span className="h-2 w-2 rounded-full" style={{ background: "#7a67e8" }} />
                          {ar ? "الإيرادات" : "Revenue"}: <b className="text-ink">{egp(Number(payload.find((p) => p.dataKey === "sales")?.value ?? 0), lang)}</b>
                        </div>
                        <div className="mt-0.5 flex items-center gap-1.5 text-ink-muted">
                          <span className="h-2 w-2 rounded-full" style={{ background: "#0ea5e9" }} />
                          {ar ? "الطلبات" : "Orders"}: <b className="text-ink">{num(Number(payload.find((p) => p.dataKey === "orders")?.value ?? 0), lang)}</b>
                        </div>
                      </div>
                    ) : null
                  }
                />
                <Bar yAxisId="n" dataKey="orders" isAnimationActive={false} fill="#0ea5e9" fillOpacity={0.35} radius={[3, 3, 0, 0]} maxBarSize={22} />
                <Area yAxisId="egp" type="monotone" dataKey="sales" isAnimationActive={false} stroke="#7a67e8" strokeWidth={2.5} fill="#7a67e8" fillOpacity={0.12} activeDot={{ r: 4 }} />
              </ComposedChart>
            </ResponsiveContainer>
          </ChartFrame>
        </Panel>

        <Panel
          title={ar ? "المخزون" : "Stock to watch"}
          action={
            <Link href="/inventory" className="text-sm font-medium text-brand-600 hover:underline">
              {t("view_all")}
            </Link>
          }
        >
          <div className="grid grid-cols-2 gap-2 px-4 pb-1">
            <div className="rounded-xl border border-line px-3 py-2.5">
              <div className="kpi-label">{ar ? "قارب على النفاد" : "Low stock"}</div>
              <div className="mt-1 text-xl font-semibold text-ink">{num(stock.low.length, lang)}</div>
            </div>
            <div className="rounded-xl border border-line px-3 py-2.5">
              <div className="kpi-label">{ar ? "نفد" : "Out of stock"}</div>
              <div className="mt-1 text-xl font-semibold text-ink">{num(stock.out.length, lang)}</div>
            </div>
          </div>
          {stock.needs.length === 0 ? (
            <p className="px-4 py-4 text-sm text-ink-soft">{ar ? "كل المنتجات متوفرة." : "Everything is in stock."}</p>
          ) : (
            <ul className="px-2 py-2">
              {stock.needs.map((i) => (
                <li key={i.id} className="flex items-center gap-2 rounded-xl px-2 py-2 hover:bg-surface-hover">
                  <span className="min-w-0 flex-1 truncate text-sm text-ink">{i.productName}</span>
                  <span className={`badge ${totalAvailable(i) <= 0 ? "bg-rose-500/10 text-rose-600" : "bg-amber-500/10 text-amber-600"}`}>
                    {num(totalAvailable(i), lang)}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </div>

      <div className="mt-3 grid grid-cols-1 gap-3 lg:grid-cols-3">
        <Panel title={ar ? "الطلبات حسب الحالة" : "Orders by status"}>
          {statusTotal === 0 ? (
            <p className="px-4 py-4 text-sm text-ink-soft">{ar ? "لا طلبات في هذه الفترة." : "No orders in this period."}</p>
          ) : (
            <div className="px-4 pb-4">
              <div className="relative mx-auto h-44 w-44" dir="ltr">
                <ResponsiveContainer width="100%" height="100%">
                  <PieChart>
                    <Pie data={byStatus} dataKey="value" nameKey="name" innerRadius="68%" outerRadius="100%" paddingAngle={2} stroke="none">
                      {byStatus.map((r) => <Cell key={r.key} fill={r.color} />)}
                    </Pie>
                  </PieChart>
                </ResponsiveContainer>
                <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
                  <div className="text-2xl font-bold text-ink">{num(statusTotal, lang)}</div>
                  <div className="text-[11px] text-ink-soft">{ar ? "طلب" : "orders"}</div>
                </div>
              </div>
              <ul className="mt-4 space-y-2">
                {byStatus.map((r) => (
                  <li key={r.key} className="flex items-center gap-2 text-sm">
                    <LifecycleBadge v={r.key} />
                    <span className="mx-2 flex h-1.5 flex-1 overflow-hidden rounded-full bg-surface-page">
                      <span className="block h-full rounded-full" style={{ width: `${(r.value / statusTotal) * 100}%`, background: r.color }} />
                    </span>
                    <span className="w-8 text-end font-semibold tabular-nums text-ink">{num(r.value, lang)}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </Panel>
        <Panel
          title={t("recent_orders")}
          action={<Link href="/orders" className="text-sm font-medium text-brand-600 hover:underline">{t("view_all")}</Link>}
        >
          {live.length === 0 ? (
            <p className="px-4 py-4 text-sm text-ink-soft">{ar ? "لا توجد طلبات بعد." : "No orders yet."}</p>
          ) : (
            <ul className="px-2 pb-2">
              {live.slice(0, 6).map((o) => (
                <li key={o.id} className="flex items-center gap-3 rounded-xl px-2 py-2.5 hover:bg-surface-hover">
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-surface-page text-sm font-semibold text-ink-muted">
                    {o.customer.trim().charAt(0)}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-sm font-medium text-ink">{o.customer}</div>
                    <div className="text-xs text-ink-soft">#{o.id} · {o.governorate}</div>
                  </div>
                  <span className="flex flex-col items-end gap-1">
                    <span className="text-sm font-semibold tabular-nums text-ink">{egp(o.total, lang)}</span>
                    <LifecycleBadge v={o.lifecycle} />
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Panel>

        <Panel
          title={ar ? "أحدث العملاء" : "Recent customers"}
          action={<Link href="/customers" className="text-sm font-medium text-brand-600 hover:underline">{t("view_all")}</Link>}
        >
          {recentCustomers.length === 0 ? (
            <p className="px-4 py-4 text-sm text-ink-soft">{ar ? "لا يوجد عملاء بعد." : "No customers yet."}</p>
          ) : (
            <ul className="px-2 pb-2">
              {recentCustomers.map((cust, i) => (
                <li key={i} className="flex items-center gap-3 rounded-xl px-2 py-2.5 hover:bg-surface-hover">
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-surface-page text-sm font-semibold text-ink-muted">
                    {cust.name.trim().charAt(0)}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-sm font-medium text-ink">{cust.name}</div>
                    <div className="text-xs text-ink-soft">{cust.gov}</div>
                  </div>
                  <span className="text-sm font-semibold text-ink">{egp(cust.total, lang)}</span>
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </div>
    </>
  );
}
