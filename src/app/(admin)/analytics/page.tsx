"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { ResponsiveContainer, AreaChart, Area, CartesianGrid, XAxis, YAxis, Tooltip } from "recharts";
import { useI18n, num, egp } from "@/lib/i18n";
import { PageHeader } from "@/components/page-header";
import { KpiCard, Panel, ChartFrame, chartAxis } from "@/components/analytics-ui";
import { CHART, useIsDark } from "@/lib/chart-theme";
import type { Breakdowns, ClickRow, CohortRow, Live, Overview, PageTimeRow, ProductRow, SearchRow, SellThroughRow, Slice } from "@/lib/analytics-reports";
import { breakdownsAction, clicksAction, cohortsAction, insightsAction, liveAction, metaAdsAction, overviewAction, pageTimeAction, productsAction, searchesAction, sellThroughAction } from "./report-actions";
import type { Insight } from "@/lib/analytics-reports";
import type { MetaAds } from "@/lib/meta-ads";
import { InsightsPanel } from "./insights-panel";
import { MarketingPanel } from "./marketing-panel";
import { duration } from "@/components/journey-view";
import { channelLabel } from "@/lib/channel";

/**
 * Analytics: the shop's figures the way a shop owner reads them — what sold,
 * how many came, from where, how far they got, and which of them bought.
 *
 * Every number is counted from the shop's own records: visits from the
 * storefront's and the app's own beacons, sales from the orders. Where a visit
 * came from is read from the page it came from, the campaign tags and ad click
 * id it arrived with, and the in-app browser of the social app it was opened
 * in; an order is credited to the visit that bought, or to the last visit
 * before it that did not come straight in (an Instagram ad that brought her,
 * even if she typed the address to come back and buy).
 */

type Preset = "today" | "yesterday" | "7d" | "30d" | "90d" | "month" | "custom";

const PRESETS: { key: Preset; en: string; ar: string }[] = [
  { key: "today", en: "Today", ar: "اليوم" },
  { key: "yesterday", en: "Yesterday", ar: "أمس" },
  { key: "7d", en: "Last 7 days", ar: "آخر ٧ أيام" },
  { key: "30d", en: "Last 30 days", ar: "آخر ٣٠ يوماً" },
  { key: "90d", en: "Last 90 days", ar: "آخر ٩٠ يوماً" },
  { key: "month", en: "This month", ar: "هذا الشهر" },
  { key: "custom", en: "Custom", ar: "مخصص" },
];

const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

function rangeOf(p: Preset, custom: { from: string; to: string }): { from: Date; to: Date } {
  const today = startOfDay(new Date());
  switch (p) {
    case "today":
      return { from: today, to: addDays(today, 1) };
    case "yesterday":
      return { from: addDays(today, -1), to: today };
    case "7d":
      return { from: addDays(today, -6), to: addDays(today, 1) };
    case "90d":
      return { from: addDays(today, -89), to: addDays(today, 1) };
    case "month":
      return { from: new Date(today.getFullYear(), today.getMonth(), 1), to: addDays(today, 1) };
    case "custom": {
      const f = custom.from ? new Date(custom.from + "T00:00:00") : addDays(today, -29);
      const t = custom.to ? addDays(new Date(custom.to + "T00:00:00"), 1) : addDays(today, 1);
      return t > f ? { from: f, to: t } : { from: f, to: addDays(f, 1) };
    }
    default:
      return { from: addDays(today, -29), to: addDays(today, 1) };
  }
}

const SOURCE: Record<string, { en: string; ar: string }> = {
  direct: { en: "Direct", ar: "مباشر" },
  search: { en: "Search", ar: "محركات البحث" },
  social: { en: "Social", ar: "السوشيال ميديا" },
  paid: { en: "Paid ads", ar: "إعلانات مدفوعة" },
  email: { en: "Email", ar: "البريد" },
  whatsapp: { en: "WhatsApp", ar: "واتساب" },
  referral: { en: "Other sites", ar: "مواقع أخرى" },
  sms: { en: "SMS", ar: "رسائل SMS" },
  "": { en: "Unknown", ar: "غير معروف" },
};

const NETWORK: Record<string, { name: string; color: string; ink?: string }> = {
  instagram: { name: "Instagram", color: "#E1306C" },
  facebook: { name: "Facebook", color: "#1877F2" },
  tiktok: { name: "TikTok", color: "#111111" },
  snapchat: { name: "Snapchat", color: "#FFFC00", ink: "#111" },
  google: { name: "Google", color: "#4285F4" },
  youtube: { name: "YouTube", color: "#FF0000" },
  whatsapp: { name: "WhatsApp", color: "#25D366" },
  x: { name: "X (Twitter)", color: "#111111" },
  pinterest: { name: "Pinterest", color: "#E60023" },
  linkedin: { name: "LinkedIn", color: "#0A66C2" },
  threads: { name: "Threads", color: "#111111" },
  telegram: { name: "Telegram", color: "#26A5E4" },
  bing: { name: "Bing", color: "#008373" },
};

const pct = (a: number, b: number) => (b > 0 ? (a / b) * 100 : 0);
const pctText = (v: number, lang: "ar" | "en") => `${num(Math.round(v * 10) / 10, lang)}%`;
const delta = (a: number, b: number) => (b > 0 ? Math.round(((a - b) / b) * 100) : a > 0 ? 100 : 0);

function NetworkBadge({ k }: { k: string }) {
  const n = NETWORK[k];
  if (!n) return <span className="text-ink">{k || "—"}</span>;
  return (
    <span className="inline-flex items-center gap-2">
      <span className="grid h-5 w-5 place-items-center rounded-md text-[10px] font-bold" style={{ background: n.color, color: n.ink ?? "#fff" }}>
        {n.name[0]}
      </span>
      <span className="text-ink">{n.name}</span>
    </span>
  );
}

/** A ranked list with a bar behind each row: small, readable, no chart library needed. */
function BarList({ rows, format, empty }: { rows: { label: React.ReactNode; value: number; note?: string }[]; format: (n: number) => string; empty: string }) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  if (!rows.length) return <p className="px-4 pb-4 text-sm text-ink-soft">{empty}</p>;
  return (
    <ul className="space-y-1.5 px-4 pb-4">
      {rows.map((r, i) => (
        <li key={i} className="relative overflow-hidden rounded-lg">
          <div className="absolute inset-y-0 start-0 rounded-lg bg-brand-50 dark:bg-brand-500/10" style={{ width: `${(r.value / max) * 100}%` }} />
          <div className="relative flex items-center justify-between gap-3 px-2.5 py-1.5 text-sm">
            <span className="min-w-0 truncate">{r.label}</span>
            <span className="shrink-0 tabular-nums text-ink">
              {format(r.value)}
              {r.note && <span className="ms-1.5 text-xs text-ink-soft">{r.note}</span>}
            </span>
          </div>
        </li>
      ))}
    </ul>
  );
}

/** Sessions joined to sales for the same keys: a row per source / network / campaign. */
function joinRows(sessions: Slice[], sales: Slice[]) {
  const keys = new Set([...sessions.map((s) => s.key), ...sales.map((s) => s.key)]);
  return [...keys]
    .map((key) => {
      const s = sessions.find((x) => x.key === key);
      const o = sales.find((x) => x.key === key);
      return { key, sessions: s?.sessions ?? 0, carts: s?.carts ?? 0, converted: s?.orders ?? 0, orders: o?.orders ?? 0, sales: o?.sales ?? 0 };
    })
    .sort((a, b) => b.sales - a.sales || b.sessions - a.sessions);
}

function Table({
  head,
  rows,
  empty,
}: {
  head: { label: string; end?: boolean }[];
  rows: React.ReactNode[][];
  empty: string;
}) {
  if (!rows.length) return <p className="px-4 pb-4 text-sm text-ink-soft">{empty}</p>;
  return (
    <div className="overflow-x-auto px-1 pb-2">
      <table className="w-full min-w-[520px] text-sm">
        <thead>
          <tr className="border-b border-line text-[11px] uppercase tracking-wide text-ink-soft">
            {head.map((h, i) => (
              <th key={i} className={`px-3 py-2 font-semibold ${h.end ? "text-end" : "text-start"}`}>
                {h.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i} className="border-b border-line last:border-0">
              {r.map((c, j) => (
                <td key={j} className={`px-3 py-2 ${head[j]?.end ? "text-end tabular-nums" : ""}`}>
                  {c}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default function AnalyticsOverviewPage() {
  const { lang } = useI18n();
  const ar = lang === "ar";
  const dark = useIsDark();
  const [preset, setPreset] = useState<Preset>("30d");
  const [custom, setCustom] = useState({ from: "", to: "" });
  const [channel, setChannel] = useState<"all" | "web" | "app">("all");
  const [data, setData] = useState<{ now: Overview; before: Overview } | null>(null);
  const [parts, setParts] = useState<Breakdowns | null>(null);
  const [products, setProducts] = useState<ProductRow[] | null>(null);
  const [live, setLive] = useState<Live | null>(null);
  const [searches, setSearches] = useState<SearchRow[] | null>(null);
  const [clicks, setClicks] = useState<ClickRow[] | null>(null);
  const [pageTime, setPageTime] = useState<PageTimeRow[] | null>(null);
  const [cohorts, setCohorts] = useState<CohortRow[] | null>(null);
  const [sellThrough, setSellThrough] = useState<SellThroughRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  /** Shopify's comparison: the period just before, the same dates last year, or none. */
  const [compare, setCompare] = useState<"period" | "year" | "none">("period");
  const showCmp = compare !== "none";
  const [refreshedAt, setRefreshedAt] = useState<Date | null>(null);
  const [insights, setInsights] = useState<{ weeks: { from: string; to: string }[]; items: Insight[] } | null>(null);
  const [insightsLoading, setInsightsLoading] = useState(true);
  const [ads, setAds] = useState<MetaAds | null>(null);

  const range = useMemo(() => rangeOf(preset, custom), [preset, custom]);

  const load = useCallback(async () => {
    setLoading(true);
    const from = range.from.toISOString();
    const to = range.to.toISOString();
    const [o, b, p] = await Promise.all([
      overviewAction(from, to, channel, compare === "year" ? "year" : "period"),
      breakdownsAction(from, to, channel),
      productsAction(from, to, channel),
    ]);
    setLoading(false);
    setRefreshedAt(new Date());
    metaAdsAction(from, to).then(setAds).catch(() => setAds({ configured: false }));
    if (!o.ok) {
      setError(o.error);
      return;
    }
    setError(null);
    setData(o.data);
    setParts(b.ok ? b.data : null);
    setProducts(p.ok ? p.data : []);
    // Searches, presses and time on page (0059); empty until that file has been run.
    const [sr, cl, pt] = await Promise.all([searchesAction(from, to, channel), clicksAction(from, to, channel, true), pageTimeAction(from, to, channel)]);
    setSearches(sr.ok ? sr.data : []);
    setClicks(cl.ok ? cl.data : []);
    setPageTime(pt.ok ? pt.data : []);
    // Cohorts and sell-through (0060).
    const [co, st] = await Promise.all([cohortsAction(), sellThroughAction(from, to, channel)]);
    setCohorts(co.ok ? co.data : []);
    setSellThrough(st.ok ? st.data : []);
  }, [range, channel, compare]);

  // The last four weeks do not depend on the period picked; read once.
  useEffect(() => {
    insightsAction()
      .then((r) => setInsights(r.ok ? r.data : null))
      .finally(() => setInsightsLoading(false));
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  // Live: refreshed every 30 seconds while the page is open.
  useEffect(() => {
    let on = true;
    const tick = () => liveAction().then((r) => on && r.ok && setLive(r.data));
    tick();
    const t = setInterval(tick, 30000);
    return () => {
      on = false;
      clearInterval(t);
    };
  }, []);

  const now = data?.now;
  const before = data?.before;
  const money = (n: number) => egp(n, lang);
  const count = (n: number) => num(n, lang);
  const conv = now ? pct(now.converted, now.sessions) : 0;
  const convBefore = before ? pct(before.converted, before.sessions) : 0;
  const aov = now && now.orders ? now.sales / now.orders : 0;
  const aovBefore = before && before.orders ? before.sales / before.orders : 0;
  const retRate = now ? pct(now.returningOrders, now.orders) : 0;
  const retBefore = before ? pct(before.returningOrders, before.orders) : 0;

  // Each day beside the same day of the period before (dashed), as Shopify draws it.
  const series = (now?.series ?? []).map((d, i) => {
    const p = before?.series[i];
    return {
      label: new Date(d.day + "T00:00:00").toLocaleDateString(ar ? "ar-EG" : "en-GB", { day: "numeric", month: "short" }),
      sales: d.sales,
      sessions: d.sessions,
      orders: d.orders,
      aov: d.orders ? d.sales / d.orders : 0,
      conv: d.sessions ? ((d.converted ?? 0) / d.sessions) * 100 : 0,
      prevSales: p?.sales ?? 0,
      prevSessions: p?.sessions ?? 0,
      prevAov: p && p.orders ? p.sales / p.orders : 0,
      prevConv: p && p.sessions ? ((p.converted ?? 0) / p.sessions) * 100 : 0,
    };
  });
  const bd = now?.breakdown;
  const bdBefore = before?.breakdown;
  const totalSales = bd ? bd.total : now?.sales ?? 0;
  const totalBefore = bdBefore ? bdBefore.total : before?.sales ?? 0;
  const prevLabel = compare === "year" ? (ar ? "السنة السابقة" : "Previous year") : ar ? "الفترة السابقة" : "Previous period";
  /** A change against the comparison, or nothing when comparison is off. */
  const vs = (a: number, b: number) => (showCmp ? delta(a, b) : undefined);

  /** A day-by-day line with the previous period dashed behind it. */
  const timeChart = (keyNow: string, keyPrev: string, color: string, fmt: (n: number) => string, empty: boolean) => (
    <ChartFrame empty={empty} emptyText={noData}>
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart data={series} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
          <CartesianGrid vertical={false} stroke="rgba(148,148,168,0.16)" />
          <XAxis dataKey="label" {...chartAxis} interval="preserveStartEnd" minTickGap={24} />
          <YAxis {...chartAxis} width={56} tickFormatter={(v) => fmt(Number(v))} />
          <Tooltip
            content={({ active, payload, label: l }) =>
              active && payload?.length ? (
                <div className="rounded-xl border border-line bg-surface px-3 py-2 text-xs">
                  <div className="font-semibold text-ink">{String(l)}</div>
                  <div className="mt-0.5 text-ink">{fmt(Number(payload.find((p) => p.dataKey === keyNow)?.value ?? 0))}</div>
                  <div className="text-ink-soft">
                    {prevLabel}: {fmt(Number(payload.find((p) => p.dataKey === keyPrev)?.value ?? 0))}
                  </div>
                </div>
              ) : null
            }
          />
          {showCmp && <Area type="monotone" dataKey={keyPrev} stroke={color} strokeOpacity={0.45} strokeDasharray="4 4" strokeWidth={1.5} fill="none" />}
          <Area type="monotone" dataKey={keyNow} stroke={color} strokeWidth={2} fill={color} fillOpacity={0.1} />
        </AreaChart>
      </ResponsiveContainer>
    </ChartFrame>
  );
  const violet = CHART.violet[dark ? "dark" : "light"];
  const blue = CHART.blue[dark ? "dark" : "light"];

  const funnel = now
    ? [
        { label: ar ? "الزيارات" : "Sessions", value: now.sessions },
        { label: ar ? "شاهدت منتجاً" : "Viewed a product", value: now.withProductView },
        { label: ar ? "أضافت للسلة" : "Added to cart", value: now.addedToCart },
        { label: ar ? "وصلت للدفع" : "Reached checkout", value: now.reachedCheckout },
        { label: ar ? "اشترت" : "Purchased", value: now.converted },
      ]
    : [];

  const sourceRows = parts ? joinRows(parts.sessionsBy.source, parts.salesBy.source) : [];
  const networkRows = parts ? joinRows(parts.sessionsBy.network, parts.salesBy.network).filter((r) => r.key) : [];
  const campaignRows = parts ? joinRows(parts.sessionsBy.campaign, parts.salesBy.campaign).filter((r) => r.key) : [];
  const noData = ar ? "لا توجد بيانات في هذه الفترة بعد." : "No data for this period yet.";
  const label = (k: string) => (SOURCE[k] ? (ar ? SOURCE[k].ar : SOURCE[k].en) : k);

  const chartTooltip = (fmt: (n: number) => string) =>
    function Tip({ active, payload, label: l }: { active?: boolean; payload?: { value?: unknown }[]; label?: unknown }) {
      return active && payload?.length ? (
        <div className="rounded-xl border border-line bg-surface px-3 py-2 text-xs">
          <div className="font-semibold text-ink">{String(l)}</div>
          <div className="mt-0.5 text-ink-muted">{fmt(Number(payload[0].value))}</div>
        </div>
      ) : null;
    };

  return (
    <>
      <PageHeader
        title={ar ? "التحليلات" : "Analytics"}
        subtitle={ar ? "المبيعات والزيارات ومصادرها، من الموقع والتطبيق" : "Sales, sessions and where they come from — website and app"}
      />

      {/* ---- period and channel ---- */}
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <div className="flex flex-wrap gap-1 rounded-xl border border-line bg-surface p-1">
          {PRESETS.map((p) => (
            <button
              key={p.key}
              onClick={() => setPreset(p.key)}
              className={`rounded-lg px-2.5 py-1.5 text-xs font-medium transition ${
                preset === p.key ? "bg-brand-50 text-brand-700" : "text-ink-muted hover:text-ink"
              }`}
            >
              {ar ? p.ar : p.en}
            </button>
          ))}
        </div>
        {preset === "custom" && (
          <div className="flex items-center gap-1.5 text-xs">
            <input type="date" className="h-8 rounded-lg border border-line bg-surface px-2" value={custom.from || ymd(range.from)} onChange={(e) => setCustom((c) => ({ ...c, from: e.target.value }))} />
            <span className="text-ink-soft">→</span>
            <input type="date" className="h-8 rounded-lg border border-line bg-surface px-2" value={custom.to || ymd(addDays(range.to, -1))} onChange={(e) => setCustom((c) => ({ ...c, to: e.target.value }))} />
          </div>
        )}
        <div className="ms-auto flex gap-1 rounded-xl border border-line bg-surface p-1">
          {(["all", "web", "app"] as const).map((c) => (
            <button
              key={c}
              onClick={() => setChannel(c)}
              className={`rounded-lg px-2.5 py-1.5 text-xs font-medium transition ${channel === c ? "bg-brand-50 text-brand-700" : "text-ink-muted hover:text-ink"}`}
            >
              {c === "all" ? (ar ? "الكل" : "All") : c === "web" ? (ar ? "الموقع" : "Website") : ar ? "التطبيق" : "App"}
            </button>
          ))}
        </div>
        <select
          value={compare}
          onChange={(e) => setCompare(e.target.value as "period" | "year" | "none")}
          className="h-9 rounded-xl border border-line bg-surface px-2 text-xs text-ink"
          aria-label={ar ? "المقارنة" : "Compare to"}
        >
          <option value="period">{ar ? "مقارنة بالفترة السابقة" : "Compare: previous period"}</option>
          <option value="year">{ar ? "مقارنة بالسنة السابقة" : "Compare: previous year"}</option>
          <option value="none">{ar ? "بدون مقارنة" : "No comparison"}</option>
        </select>
        <button
          onClick={() => load()}
          className="h-9 rounded-xl border border-line bg-surface px-3 text-xs text-ink-muted hover:text-ink"
          title={ar ? "تحديث" : "Refresh"}
        >
          ↻{" "}
          {refreshedAt
            ? (ar ? "حُدّث " : "Refreshed ") + refreshedAt.toLocaleTimeString(ar ? "ar-EG" : "en-US", { hour: "numeric", minute: "2-digit" })
            : ar ? "تحديث" : "Refresh"}
        </button>
      </div>

      {error && (
        <div className="card mb-4 p-4 text-sm text-rose-600">
          {error === "migration_missing"
            ? ar
              ? "شغّلي ملف قاعدة البيانات 0058_analytics_sessions.sql في Supabase مرة واحدة، وستبدأ الزيارات الجديدة في الظهور هنا."
              : "Run the database file 0058_analytics_sessions.sql in Supabase once. New visits start appearing here straight away."
            : error}
        </div>
      )}

      {/* ---- live ---- */}
      <section className="card mb-4 flex flex-wrap items-center gap-x-6 gap-y-2 px-4 py-3 text-sm">
        <span className="flex items-center gap-2 font-semibold text-ink">
          <span className="relative flex h-2.5 w-2.5">
            <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-60" />
            <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-emerald-500" />
          </span>
          {ar ? "الآن" : "Right now"}: {count(live?.visitors ?? 0)} {ar ? "زائر" : "visitors"}
        </span>
        <span className="text-ink-muted">{ar ? "الموقع" : "Website"} {count(live?.web ?? 0)} · {ar ? "التطبيق" : "App"} {count(live?.app ?? 0)}</span>
        <span className="text-ink-muted">{ar ? "في السلة" : "In cart"} {count(live?.carts ?? 0)}</span>
        <span className="text-ink-muted">{ar ? "في الدفع" : "At checkout"} {count(live?.checkouts ?? 0)}</span>
        <span className="text-ink-muted">{ar ? "اشتروا" : "Purchased"} {count(live?.ordered ?? 0)}</span>
        {live && live.sources.length > 0 && (
          <span className="text-ink-muted">
            {ar ? "من" : "From"}: {live.sources.slice(0, 4).map((s) => `${NETWORK[s.key]?.name ?? label(s.key)} ${count(s.sessions)}`).join(" · ")}
          </span>
        )}
        <span className="text-[11px] text-ink-soft">{ar ? "آخر ٥ دقائق، يتحدث كل ٣٠ ثانية" : "Last 5 minutes, refreshes every 30s"}</span>
      </section>

      {/* ---- Insights: what has been moving over the last four weeks ---- */}
      <InsightsPanel data={insights} ar={ar} lang={lang} loading={insightsLoading} />

      {/* ---- the headline numbers ---- */}
      <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <KpiCard loading={loading && !now} label={ar ? "إجمالي المبيعات قبل الخصومات" : "Gross sales"} value={money(bd?.gross ?? 0)} delta={bd && bdBefore ? vs(bd.gross, bdBefore.gross) : undefined} spark={series.map((d) => d.sales)} />
        <KpiCard loading={loading && !now} label={ar ? "صافي إجمالي المبيعات" : "Total sales"} value={money(totalSales)} delta={now && before ? vs(totalSales, totalBefore) : undefined} spark={series.map((d) => d.sales)} />
        <KpiCard loading={loading && !now} label={ar ? "الطلبات" : "Orders"} value={count(now?.orders ?? 0)} delta={now && before ? vs(now.orders, before.orders) : undefined} spark={series.map((d) => d.orders)} />
        <KpiCard loading={loading && !now} label={ar ? "طلبات تم شحنها" : "Orders fulfilled"} value={count(now?.fulfilled ?? 0)} delta={now && before ? vs(now.fulfilled ?? 0, before.fulfilled ?? 0) : undefined} />
        <KpiCard loading={loading && !now} label={ar ? "الزيارات" : "Sessions"} value={count(now?.sessions ?? 0)} delta={now && before ? vs(now.sessions, before.sessions) : undefined} spark={series.map((d) => d.sessions)} />
        <KpiCard loading={loading && !now} label={ar ? "معدل التحويل" : "Conversion rate"} value={pctText(conv, lang)} delta={now && before ? vs(conv, convBefore) : undefined} spark={series.map((d) => d.conv)} />
        <KpiCard loading={loading && !now} label={ar ? "متوسط قيمة الطلب" : "Average order value"} value={money(aov)} delta={now && before ? vs(aov, aovBefore) : undefined} spark={series.map((d) => d.aov)} />
        <KpiCard loading={loading && !now} label={ar ? "عملاء عائدون" : "Returning customer rate"} value={pctText(retRate, lang)} delta={now && before ? vs(retRate, retBefore) : undefined} />
      </div>

      {/* ---- sales over time, and how they add up ---- */}
      <div className="mb-4 grid gap-4 lg:grid-cols-3">
        <Panel title={ar ? "إجمالي المبيعات عبر الوقت" : "Total sales over time"} className="lg:col-span-2">
          {timeChart("sales", "prevSales", violet, money, !now?.sales && !before?.sales)}
        </Panel>
        <Panel title={ar ? "تفصيل المبيعات" : "Total sales breakdown"}>
          <div className="space-y-0.5 px-4 pb-4 text-sm">
            {(
              [
                [ar ? "إجمالي المبيعات" : "Gross sales", bd?.gross ?? 0, ""],
                [ar ? "الخصومات" : "Discounts", -(bd?.discounts ?? 0), ""],
                [
                  ar ? "مرتجعات وإلغاءات" : "Sales reversals",
                  -(bd?.reversals ?? 0),
                  bd ? (ar ? "إلغاء " + money(bd.cancelled) + " · استرداد " + money(bd.refunded) : "cancelled " + money(bd.cancelled) + " · refunded " + money(bd.refunded)) : "",
                ],
                [ar ? "صافي المبيعات" : "Net sales", bd?.net ?? 0, "strong"],
                [ar ? "رسوم الشحن" : "Shipping charges", bd?.shipping ?? 0, ""],
                [ar ? "رسوم المرتجعات" : "Return fees", null, ""],
                [ar ? "الضرائب" : "Taxes", null, ""],
                [ar ? "صافي إجمالي المبيعات" : "Total sales", bd?.total ?? 0, "strong"],
              ] as [string, number | null, string][]
            ).map(([k, v, note]) => (
              <div key={k} className={"flex items-center justify-between rounded-lg px-2 py-1.5 " + (note === "strong" ? "bg-surface-hover font-semibold" : "")}>
                <span className="text-ink-muted">
                  {k}
                  {note && note !== "strong" && <span className="block text-[11px] text-ink-soft">{note}</span>}
                </span>
                <span className="tabular-nums text-ink">{v === null ? <span className="text-xs text-ink-soft">{ar ? "غير مسجلة" : "not tracked"}</span> : money(v)}</span>
              </div>
            ))}
          </div>
        </Panel>
      </div>

      {/* ---- sessions, order value and conversion over time ---- */}
      <div className="mb-4 grid gap-4 lg:grid-cols-3">
        <Panel title={ar ? "الزيارات عبر الوقت" : "Sessions over time"}>{timeChart("sessions", "prevSessions", blue, count, !now?.sessions && !before?.sessions)}</Panel>
        <Panel title={ar ? "متوسط قيمة الطلب عبر الوقت" : "Average order value over time"}>{timeChart("aov", "prevAov", violet, money, !now?.orders && !before?.orders)}</Panel>
        <Panel title={ar ? "معدل التحويل عبر الوقت" : "Conversion rate over time"}>
          {timeChart("conv", "prevConv", blue, (n) => pctText(n, lang), !now?.sessions && !before?.sessions)}
        </Panel>
      </div>

      {/* ---- funnel and customers ---- */}
      <div className="mb-4 grid gap-4 lg:grid-cols-3">
        <Panel title={ar ? "مسار التحويل" : "Conversion funnel"} className="lg:col-span-2">
          {!now?.sessions ? (
            <p className="px-4 pb-4 text-sm text-ink-soft">{noData}</p>
          ) : (
            <div className="grid grid-cols-5 gap-2 px-4 pb-4">
              {funnel.map((f, i) => {
                const share = pct(f.value, funnel[0].value);
                const fromPrev = i ? pct(f.value, funnel[i - 1].value) : 100;
                return (
                  <div key={f.label} className="flex flex-col">
                    <div className="text-[11px] font-medium text-ink-soft">{f.label}</div>
                    <div className="mt-1 text-lg font-bold tabular-nums text-ink">{count(f.value)}</div>
                    <div className="mt-2 flex h-28 items-end rounded-lg bg-surface-hover">
                      <div className="w-full rounded-lg bg-brand-500/80" style={{ height: `${Math.max(2, share)}%` }} />
                    </div>
                    <div className="mt-1.5 text-xs tabular-nums text-ink">{pctText(share, lang)}</div>
                    {i > 0 && <div className="text-[11px] tabular-nums text-ink-soft">{ar ? "من السابقة" : "of previous"} {pctText(fromPrev, lang)}</div>}
                  </div>
                );
              })}
            </div>
          )}
        </Panel>
        <Panel title={ar ? "الزوار والعملاء" : "Visitors & customers"}>
          <div className="space-y-3 px-4 pb-4 text-sm">
            {[
              [ar ? "زوار جدد" : "New visitors", now?.newVisitors ?? 0],
              [ar ? "زوار عائدون" : "Returning visitors", now?.returningVisitors ?? 0],
              [ar ? "مشاهدات الصفحات" : "Pageviews", now?.pageviews ?? 0],
              [ar ? "زيارات بصفحة واحدة" : "Bounced sessions", now?.bounced ?? 0],
              [ar ? "عملاء طلبوا" : "Customers who ordered", now?.customers ?? 0],
              [ar ? "طلبات من عملاء عائدين" : "Orders from returning customers", now?.returningOrders ?? 0],
            ].map(([k, v]) => (
              <div key={String(k)} className="flex items-center justify-between">
                <span className="text-ink-muted">{k}</span>
                <span className="font-semibold tabular-nums text-ink">{count(Number(v))}</span>
              </div>
            ))}
          </div>
        </Panel>
      </div>

      {/* ---- marketing: Meta ads beside the store's own Meta-attributed sales ---- */}
      <MarketingPanel
        ads={ads}
        storeSales={(parts?.salesBy.network ?? []).filter((r) => r.key === "facebook" || r.key === "instagram").reduce((s2, r) => s2 + r.sales, 0)}
        storeOrders={(parts?.salesBy.network ?? []).filter((r) => r.key === "facebook" || r.key === "instagram").reduce((s2, r) => s2 + r.orders, 0)}
        ar={ar}
        lang={lang}
      />

      {/* ---- social ---- */}
      <Panel title={ar ? "السوشيال ميديا والمنصات" : "Social media & platforms"} className="mb-4">
        <Table
          empty={noData}
          head={[
            { label: ar ? "المنصة" : "Platform" },
            { label: ar ? "الزيارات" : "Sessions", end: true },
            { label: ar ? "أضافت للسلة" : "Added to cart", end: true },
            { label: ar ? "الطلبات" : "Orders", end: true },
            { label: ar ? "التحويل" : "Conversion", end: true },
            { label: ar ? "المبيعات" : "Sales", end: true },
          ]}
          rows={networkRows.map((r) => [
            <NetworkBadge key="n" k={r.key} />,
            count(r.sessions),
            count(r.carts),
            count(r.orders),
            pctText(pct(r.orders, r.sessions), lang),
            money(r.sales),
          ])}
        />
        <p className="px-4 pb-3 text-[11px] text-ink-soft">
          {ar
            ? "الطلب يُنسب للزيارة التي اشترت، أو لآخر زيارة قبلها جاءت من مصدر (مثلاً إعلان إنستجرام) حتى لو رجعت العميلة مباشرة لتشتري."
            : "An order is credited to the visit that bought — or, if she came straight back to buy, to the last visit before it that came from somewhere (e.g. an Instagram ad)."}
        </p>
      </Panel>

      <div className="mb-4 grid gap-4 lg:grid-cols-2">
        <Panel title={ar ? "حسب مصدر الزيارة" : "By traffic source"}>
          <Table
            empty={noData}
            head={[
              { label: ar ? "المصدر" : "Source" },
              { label: ar ? "الزيارات" : "Sessions", end: true },
              { label: ar ? "الطلبات" : "Orders", end: true },
              { label: ar ? "المبيعات" : "Sales", end: true },
            ]}
            rows={sourceRows.map((r) => [<span key="s" className="text-ink">{label(r.key)}</span>, count(r.sessions), count(r.orders), money(r.sales)])}
          />
        </Panel>
        <Panel title={ar ? "الحملات (UTM)" : "Campaigns (UTM)"}>
          <Table
            empty={ar ? "لا توجد زيارات بروابط حملات. أضيفي ?utm_campaign=اسم_الحملة لروابط إعلاناتك." : "No visits with campaign links yet. Add ?utm_campaign=name to your ad links."}
            head={[
              { label: ar ? "الحملة" : "Campaign" },
              { label: ar ? "الزيارات" : "Sessions", end: true },
              { label: ar ? "الطلبات" : "Orders", end: true },
              { label: ar ? "المبيعات" : "Sales", end: true },
            ]}
            rows={campaignRows.map((r) => [<span key="c" className="text-ink">{r.key}</span>, count(r.sessions), count(r.orders), money(r.sales)])}
          />
        </Panel>
      </div>

      {/* ---- pages and products ---- */}
      <div className="mb-4 grid gap-4 lg:grid-cols-2">
        <Panel title={ar ? "أهم صفحات الدخول" : "Top landing pages"}>
          <Table
            empty={noData}
            head={[
              { label: ar ? "الصفحة" : "Page" },
              { label: ar ? "الزيارات" : "Sessions", end: true },
              { label: ar ? "للسلة" : "To cart", end: true },
              { label: ar ? "التحويل" : "Conversion", end: true },
            ]}
            rows={(parts?.sessionsBy.landing ?? []).map((r) => [
              <span key="p" className="block max-w-[260px] truncate font-mono text-xs text-ink" dir="ltr">
                {r.key || "/"}
              </span>,
              count(r.sessions ?? 0),
              pctText(pct(r.carts ?? 0, r.sessions ?? 0), lang),
              pctText(pct(r.orders, r.sessions ?? 0), lang),
            ])}
          />
        </Panel>
        <Panel title={ar ? "أهم المنتجات" : "Top products"}>
          <Table
            empty={noData}
            head={[
              { label: ar ? "المنتج" : "Product" },
              { label: ar ? "مشاهدات" : "Views", end: true },
              { label: ar ? "للسلة" : "Added", end: true },
              { label: ar ? "بيعت" : "Sold", end: true },
              { label: ar ? "المبيعات" : "Sales", end: true },
            ]}
            rows={(products ?? []).map((p) => [
              <span key="n" className="flex items-center gap-2">
                {p.image ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={p.image} alt="" className="h-8 w-8 shrink-0 rounded-md bg-white object-contain" />
                ) : (
                  <span className="h-8 w-8 shrink-0 rounded-md bg-surface-hover" />
                )}
                <span className="max-w-[200px] truncate text-ink">{p.name}</span>
              </span>,
              count(p.views),
              count(p.adds),
              count(p.units),
              money(p.sales),
            ])}
          />
        </Panel>
      </div>

      {/* ---- what they looked for, pressed and read ---- */}
      <div className="mb-4 grid gap-4 lg:grid-cols-3">
        <Panel title={ar ? "أكثر ما بحثوا عنه" : "Top searches"}>
          <Table
            empty={ar ? "لا توجد عمليات بحث في هذه الفترة." : "No searches in this period."}
            head={[
              { label: ar ? "الكلمات" : "Search" },
              { label: ar ? "مرات" : "Times", end: true },
              { label: ar ? "بدون نتائج" : "No results", end: true },
            ]}
            rows={(searches ?? []).map((r) => [
              <span key="t" className="text-ink" dir="auto">{r.term}</span>,
              count(r.searches),
              r.empty ? <span key="e" className="text-rose-600">{count(r.empty)}</span> : "—",
            ])}
          />
        </Panel>
        <Panel title={ar ? "الأزرار المهمة الأكثر ضغطاً" : "Important buttons pressed"}>
          <Table
            empty={ar ? "لا توجد ضغطات مهمة في هذه الفترة." : "No important presses in this period."}
            head={[
              { label: ar ? "الزر" : "Button" },
              { label: ar ? "ضغطات" : "Presses", end: true },
              { label: ar ? "زوار" : "Visitors", end: true },
            ]}
            rows={(clicks ?? []).map((r) => [<span key="l" className="text-ink" dir="auto">{r.label}</span>, count(r.clicks), count(r.visitors)])}
          />
        </Panel>
        <Panel title={ar ? "الوقت على الصفحات" : "Time on page"}>
          <Table
            empty={noData}
            head={[
              { label: ar ? "الصفحة" : "Page" },
              { label: ar ? "مشاهدات" : "Views", end: true },
              { label: ar ? "متوسط الوقت" : "Avg. time", end: true },
              { label: ar ? "تمرير" : "Scroll", end: true },
            ]}
            rows={(pageTime ?? []).map((r) => [
              <span key="p" className="block max-w-[160px] truncate font-mono text-xs text-ink" dir="ltr">{r.path || "/"}</span>,
              count(r.views),
              r.avg_seconds ? duration(r.avg_seconds, ar) : "—",
              r.avg_scroll ? pctText(r.avg_scroll, lang) : "—",
            ])}
          />
        </Panel>
      </div>

      {/* ---- devices and places ---- */}
      <div className="mb-4 grid gap-4 lg:grid-cols-3">
        <Panel title={ar ? "الأجهزة" : "Devices"}>
          <BarList
            empty={noData}
            format={count}
            rows={(parts?.sessionsBy.device ?? []).map((r) => ({
              label: r.key === "mobile" ? (ar ? "موبايل" : "Mobile") : r.key === "tablet" ? (ar ? "تابلت" : "Tablet") : r.key === "desktop" ? (ar ? "كمبيوتر" : "Desktop") : r.key || "—",
              value: r.sessions ?? 0,
              note: pctText(pct(r.sessions ?? 0, now?.sessions ?? 0), lang),
            }))}
          />
        </Panel>
        <Panel title={ar ? "المتصفحات" : "Browsers"}>
          <BarList empty={noData} format={count} rows={(parts?.sessionsBy.browser ?? []).slice(0, 8).map((r) => ({ label: r.key || "—", value: r.sessions ?? 0 }))} />
        </Panel>
        <Panel title={ar ? "أنظمة التشغيل" : "Operating systems"}>
          <BarList empty={noData} format={count} rows={(parts?.sessionsBy.os ?? []).slice(0, 8).map((r) => ({ label: r.key || "—", value: r.sessions ?? 0 }))} />
        </Panel>
      </div>

      <div className="mb-4 grid gap-4 lg:grid-cols-3">
        <Panel title={ar ? "الزيارات حسب المدينة" : "Sessions by city"}>
          <BarList empty={noData} format={count} rows={(parts?.sessionsBy.city ?? []).slice(0, 10).map((r) => ({ label: r.key || (ar ? "غير معروف" : "Unknown"), value: r.sessions ?? 0 }))} />
        </Panel>
        <Panel title={ar ? "المبيعات حسب المدينة" : "Sales by city"}>
          <BarList empty={noData} format={money} rows={(parts?.salesBy.city ?? []).slice(0, 10).map((r) => ({ label: r.key || (ar ? "غير معروف" : "Unknown"), value: r.sales, note: `${count(r.orders)} ${ar ? "طلب" : "orders"}` }))} />
        </Panel>
        <Panel title={ar ? "مواقع أرسلت زيارات" : "Referring sites"}>
          <BarList empty={noData} format={count} rows={(parts?.sessionsBy.referrer ?? []).filter((r) => r.key).slice(0, 10).map((r) => ({ label: <span dir="ltr">{r.key}</span>, value: r.sessions ?? 0 }))} />
        </Panel>
      </div>

      <div className="mb-4 grid gap-4 lg:grid-cols-2">
        <Panel title={ar ? "المبيعات حسب الموقع المُحيل" : "Total sales by referrer"}>
          <BarList
            empty={noData}
            format={money}
            rows={(parts?.salesBy.referrer ?? []).map((r) => ({
              label: r.key ? <span dir="ltr">{r.key}</span> : ar ? "بدون موقع مُحيل (مباشر أو تطبيق)" : "No referrer (direct or app)",
              value: r.sales,
              note: count(r.orders) + " " + (ar ? "طلب" : "orders"),
            }))}
          />
        </Panel>
        <Panel title={ar ? "المبيعات حسب المحافظة" : "Total sales by governorate"}>
          <BarList
            empty={noData}
            format={money}
            rows={(parts?.salesBy.governorate ?? []).slice(0, 12).map((r) => ({ label: r.key || (ar ? "غير معروف" : "Unknown"), value: r.sales, note: count(r.orders) + " " + (ar ? "طلب" : "orders") }))}
          />
        </Panel>
      </div>

      <div className="mb-4 grid gap-4 lg:grid-cols-2">
        <Panel title={ar ? "المنتجات حسب معدل البيع من المتاح" : "Products by sell-through rate"}>
          <Table
            empty={noData}
            head={[
              { label: ar ? "المنتج" : "Product" },
              { label: ar ? "بيع" : "Sold", end: true },
              { label: ar ? "متبقٍ" : "On hand", end: true },
              { label: ar ? "معدل البيع" : "Sell-through", end: true },
            ]}
            rows={(sellThrough ?? []).map((p) => [
              <span key="n" className="block max-w-[220px] truncate text-ink">{p.name}</span>,
              count(p.units),
              count(p.on_hand),
              p.rate === null ? "—" : pctText(p.rate, lang),
            ])}
          />
          <p className="px-4 pb-3 text-[11px] text-ink-soft">
            {ar ? "ما بيع في الفترة ÷ (ما بيع + المتاح في المخزون الآن)." : "Sold in the period ÷ (sold + on hand now)."}
          </p>
        </Panel>
        <Panel title={ar ? "تحليل مجموعات العملاء" : "Customer cohort analysis"}>
          {!cohorts?.length ? (
            <p className="px-4 pb-4 text-sm text-ink-soft">{noData}</p>
          ) : (
            <div className="overflow-x-auto px-4 pb-4">
              <table className="w-full text-xs">
                <thead>
                  <tr className="text-ink-soft">
                    <th className="py-1 text-start font-semibold">{ar ? "المجموعة" : "Cohort"}</th>
                    <th className="py-1 text-end font-semibold">{ar ? "عملاء" : "Customers"}</th>
                    {Array.from({ length: Math.max(...cohorts.map((c) => c.months.length)) }, (_, k) => (
                      <th key={k} className="px-1 py-1 text-center font-semibold">
                        {(ar ? "شهر " : "M") + k}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {cohorts.map((c) => (
                    <tr key={c.cohort}>
                      <td className="whitespace-nowrap py-1 text-ink">
                        {new Date(c.cohort + "T00:00:00").toLocaleDateString(ar ? "ar-EG" : "en-GB", { month: "short", year: "numeric" })}
                      </td>
                      <td className="py-1 text-end tabular-nums text-ink">{count(c.customers)}</td>
                      {c.months.map((m) => {
                        const share = pct(m.customers, c.customers);
                        return (
                          <td key={m.k} className="px-0.5 py-0.5">
                            <div
                              className="rounded px-1 py-1 text-center tabular-nums"
                              style={{ background: "rgba(124,58,237," + Math.min(0.85, share / 40 + (share ? 0.06 : 0)) + ")", color: share > 20 ? "#fff" : undefined }}
                              title={count(m.customers) + " " + (ar ? "عميل" : "customers")}
                            >
                              {pctText(share, lang)}
                            </div>
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className="mt-2 text-[11px] text-ink-soft">
                {ar ? "العملاء حسب شهر أول طلب، ونسبة من طلب مرة أخرى في كل شهر بعده." : "Customers by the month of their first order, and the share who ordered again in each month after."}
              </p>
            </div>
          )}
        </Panel>
      </div>

      <Panel title={ar ? "المبيعات حسب القناة" : "Sales by channel"} className="mb-4">
        <BarList
          empty={noData}
          format={money}
          rows={(parts?.salesBy.channel ?? []).map((r) => ({
            // The breakdown groups by whatever is in store_orders.channel, so
            // it has always had a WhatsApp row once drafts existed — this label
            // was calling it "Website" and folding the revenue into the wrong
            // line of the one report that answers "where do sales come from".
            label: channelLabel(r.key, ar ? "ar" : "en"),
            value: r.sales,
            note: `${count(r.orders)} ${ar ? "طلب" : "orders"}`,
          }))}
        />
      </Panel>
    </>
  );
}
