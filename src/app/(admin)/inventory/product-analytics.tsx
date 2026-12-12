"use client";

import { useEffect, useState } from "react";
import { egp, num } from "@/lib/i18n";
import { getProductAnalytics, type Period, type ProductAnalytics } from "../products/analytics-actions";

/**
 * A product's performance, on its own page in the dashboard: seen, added to a
 * bag, bought, returned, earned, and how long its stock lasts. The numbers are
 * read when the panel opens and when the period changes.
 */
export function ProductAnalyticsPanel({ productName, ar, lang }: { productName: string; ar: boolean; lang: "ar" | "en" }) {
  const [period, setPeriod] = useState<Period>(30);
  const [data, setData] = useState<ProductAnalytics | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let live = true;
    setLoading(true);
    setErr(null);
    getProductAnalytics(productName, period).then((r) => {
      if (!live) return;
      setLoading(false);
      if (r.ok) setData(r.data);
      else setErr(r.error);
    });
    return () => {
      live = false;
    };
  }, [productName, period]);

  const periods: { v: Period; label: string }[] = [
    { v: 7, label: ar ? "٧ أيام" : "7 days" },
    { v: 30, label: ar ? "٣٠ يوم" : "30 days" },
    { v: 90, label: ar ? "٩٠ يوم" : "90 days" },
    { v: 0, label: ar ? "الكل" : "All time" },
  ];
  const pct = (v: number | null) => (v == null ? "—" : `${num(v, lang)}%`);
  const date = (iso: string | null) =>
    iso ? new Date(iso).toLocaleDateString(ar ? "ar-EG" : "en-GB", { day: "numeric", month: "short", year: "numeric" }) : "—";
  const channelName = (c: string) =>
    ({ web: ar ? "الموقع" : "Website", app: ar ? "التطبيق" : "App", shop: ar ? "المتجر" : "Shop", whatsapp: "WhatsApp", manual: ar ? "يدوي" : "Manual" })[c] ?? c;

  return (
    <div className="rounded-2xl border border-line bg-surface p-4">
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <h3 className="text-sm font-semibold text-ink">{ar ? "أداء المنتج" : "Performance"}</h3>
        <div className="ms-auto flex gap-1">
          {periods.map((p) => (
            <button
              key={p.v}
              type="button"
              onClick={() => setPeriod(p.v)}
              className={`h-7 rounded-lg px-2.5 text-xs font-medium transition-colors ${
                period === p.v ? "bg-brand-600 text-white" : "bg-surface-page text-ink-muted hover:bg-surface-hover"
              }`}
            >
              {p.label}
            </button>
          ))}
        </div>
      </div>

      {err && <p className="text-sm text-rose-600">{err}</p>}
      {!err && (loading && !data ? (
        <p className="py-8 text-center text-sm text-ink-soft">{ar ? "جارٍ التحميل…" : "Loading…"}</p>
      ) : data ? (
        <div className={loading ? "opacity-60 transition-opacity" : "transition-opacity"}>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <Tile label={ar ? "المشاهدات" : "Views"} value={num(data.views, lang)} sub={`${num(data.visitors, lang)} ${ar ? "زائر" : "visitors"}`} />
            <Tile label={ar ? "أُضيف للسلة" : "Added to bag"} value={num(data.addToCart, lang)} sub={`${pct(data.cartRate)} ${ar ? "من الزوار" : "of visitors"}`} />
            <Tile label={ar ? "الطلبات" : "Orders"} value={num(data.orders, lang)} sub={`${pct(data.conversion)} ${ar ? "تحويل" : "conversion"}`} />
            <Tile label={ar ? "القطع المباعة" : "Units sold"} value={num(data.units, lang)} sub={data.avgPrice != null ? `${ar ? "متوسط" : "avg"} ${egp(data.avgPrice, lang)}` : "—"} />
            <Tile label={ar ? "المبيعات" : "Sales"} value={egp(data.revenue, lang)} />
            <Tile
              label={ar ? "المرتجعات" : "Returns"}
              value={num(data.returnsUnits, lang)}
              sub={data.returnsUnits ? `${egp(data.returnsValue, lang)} · ${pct(data.returnRate)}` : undefined}
            />
            <Tile
              label={ar ? "المخزون" : "In stock"}
              value={data.stock == null ? (ar ? "غير متتبَّع" : "Not tracked") : num(data.stock, lang)}
              sub={
                data.daysOfStock != null
                  ? ar ? `يكفي ~${num(data.daysOfStock, lang)} يوم` : `~${num(data.daysOfStock, lang)} days at this pace`
                  : undefined
              }
            />
            <Tile label={ar ? "آخر بيع" : "Last sold"} value={date(data.lastSoldAt)} sub={data.firstSoldAt ? `${ar ? "أول بيع" : "first"} ${date(data.firstSoldAt)}` : undefined} />
          </div>

          <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-2">
            <Bars title={ar ? "المشاهدات يومياً" : "Views per day"} points={data.daily.map((d) => ({ date: d.date, v: d.views }))} ar={ar} lang={lang} />
            <Bars title={ar ? "القطع المباعة يومياً" : "Units sold per day"} points={data.daily.map((d) => ({ date: d.date, v: d.units }))} ar={ar} lang={lang} />
          </div>

          <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-2">
            <Table
              title={ar ? "حسب التنويعة" : "By variant"}
              head={[ar ? "التنويعة" : "Variant", ar ? "مباع" : "Sold", ar ? "المبيعات" : "Sales", ar ? "المخزون" : "Stock"]}
              rows={data.byVariant.map((v) => [v.title, num(v.units, lang), egp(v.revenue, lang), v.stock == null ? "—" : num(v.stock, lang)])}
              empty={ar ? "لا توجد تنويعات" : "No variants"}
            />
            <Table
              title={ar ? "حسب القناة" : "By channel"}
              head={[ar ? "القناة" : "Channel", ar ? "طلبات" : "Orders", ar ? "قطع" : "Units", ar ? "المبيعات" : "Sales"]}
              rows={data.byChannel.map((c) => [channelName(c.channel), num(c.orders, lang), num(c.units, lang), egp(c.revenue, lang)])}
              empty={ar ? "لا مبيعات في هذه الفترة" : "No sales in this period"}
            />
          </div>
          <p className="mt-3 text-[11px] text-ink-soft">
            {ar
              ? "المشاهدات من صفحات المنتج في المتجر والموقع والتطبيق. الطلبات الملغاة لا تُحتسب."
              : "Views are product page visits on the shop, website and app. Cancelled orders are not counted."}
          </p>
        </div>
      ) : null)}
    </div>
  );
}

function Tile({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="rounded-xl bg-surface-page px-3 py-2.5">
      <div className="text-[11px] font-medium text-ink-soft">{label}</div>
      <div className="mt-0.5 truncate text-lg font-semibold text-ink">{value}</div>
      {sub && <div className="truncate text-[11px] text-ink-muted">{sub}</div>}
    </div>
  );
}

/** One measure per chart: thin bars from the baseline, a hover readout, no legend. */
function Bars({ title, points, ar, lang }: { title: string; points: { date: string; v: number }[]; ar: boolean; lang: "ar" | "en" }) {
  const [hover, setHover] = useState<number | null>(null);
  const max = Math.max(1, ...points.map((p) => p.v));
  const total = points.reduce((s, p) => s + p.v, 0);
  const shown = hover != null ? points[hover] : null;
  const day = (d: string) => new Date(d + "T00:00:00").toLocaleDateString(ar ? "ar-EG" : "en-GB", { day: "numeric", month: "short" });
  return (
    <div className="rounded-xl border border-line p-3">
      <div className="mb-2 flex items-baseline justify-between gap-2 text-xs">
        <span className="font-medium text-ink">{title}</span>
        <span className="text-ink-muted">
          {shown ? `${day(shown.date)} · ${num(shown.v, lang)}` : `${ar ? "المجموع" : "Total"} ${num(total, lang)}`}
        </span>
      </div>
      <div className="flex h-20 items-end gap-[2px]" dir="ltr" onMouseLeave={() => setHover(null)} role="img" aria-label={`${title}: ${total}`}>
        {points.map((p, i) => (
          <div
            key={p.date}
            className="flex h-full flex-1 cursor-default items-end"
            onMouseEnter={() => setHover(i)}
            title={`${day(p.date)}: ${p.v}`}
          >
            <div
              className={`w-full rounded-t-[4px] ${hover === i ? "bg-brand-700" : "bg-brand-500"}`}
              style={{ height: p.v > 0 ? `${Math.max(4, (p.v / max) * 100)}%` : "0" }}
            />
          </div>
        ))}
      </div>
      <div className="mt-1 flex justify-between text-[10px] text-ink-soft" dir="ltr">
        <span>{points[0] ? day(points[0].date) : ""}</span>
        <span>{points.length ? day(points[points.length - 1].date) : ""}</span>
      </div>
    </div>
  );
}

function Table({ title, head, rows, empty }: { title: string; head: string[]; rows: string[][]; empty: string }) {
  return (
    <div className="overflow-hidden rounded-xl border border-line">
      <div className="border-b border-line bg-surface-page px-3 py-2 text-xs font-medium text-ink">{title}</div>
      {rows.length === 0 ? (
        <p className="px-3 py-4 text-center text-xs text-ink-soft">{empty}</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead>
              <tr className="text-ink-soft">
                {head.map((h, i) => (
                  <th key={i} className={`whitespace-nowrap px-3 py-1.5 font-medium ${i ? "text-end" : "text-start"}`}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r, i) => (
                <tr key={i} className="border-t border-line">
                  {r.map((c, j) => (
                    <td key={j} className={`whitespace-nowrap px-3 py-1.5 ${j ? "text-end text-ink-muted" : "max-w-[12rem] truncate text-ink"}`}>{c}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
