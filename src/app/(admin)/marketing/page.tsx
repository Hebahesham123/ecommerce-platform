"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { ResponsiveContainer, BarChart, Bar, XAxis, YAxis, Tooltip } from "recharts";
import { useI18n, egp, num } from "@/lib/i18n";
import { PageHeader } from "@/components/page-header";
import { DataTable, type Column } from "@/components/data-table";
import { Card, SectionHeader } from "@/components/ui";
import { StatTile, KpiRow } from "@/components/dashboard-ui";
import { IcWhatsApp, IcMarketing, IcCash, IcAlert, IcCopy, IcLink, IcSend, IcRefresh, IcUp } from "@/components/icons";
import { listAbandonedCarts, type AbandonedCart } from "../customers/tracking-actions";
import {
  broadcastWhatsApp,
  marketingOverview,
  whatsappSetup,
  type BroadcastResult,
  type CampaignRow,
  type MarketingOverview,
  type WhatsAppSetup,
} from "./actions";

/**
 * Marketing, from real records only: campaigns are the utm_campaign of the
 * links people arrived on (make them with the link builder below), sources are
 * where visits came from, abandoned carts are baskets left without an order,
 * and the broadcast sends an approved WhatsApp template once the WhatsApp
 * Cloud API is connected on the server.
 */

const SOURCE_LABEL: Record<string, { ar: string; en: string }> = {
  direct: { ar: "مباشر", en: "Direct" },
  search: { ar: "بحث", en: "Search" },
  social: { ar: "سوشيال", en: "Social" },
  paid: { ar: "إعلانات", en: "Paid ads" },
  email: { ar: "بريد إلكتروني", en: "Email" },
  whatsapp: { ar: "واتساب", en: "WhatsApp" },
  referral: { ar: "مواقع أخرى", en: "Referral" },
  sms: { ar: "رسائل SMS", en: "SMS" },
};

const SOURCES_FOR_LINKS = [
  { v: "whatsapp", m: "message", ar: "واتساب", en: "WhatsApp" },
  { v: "instagram", m: "social", ar: "إنستجرام", en: "Instagram" },
  { v: "facebook", m: "social", ar: "فيسبوك", en: "Facebook" },
  { v: "tiktok", m: "social", ar: "تيك توك", en: "TikTok" },
  { v: "email", m: "email", ar: "بريد إلكتروني", en: "Email" },
  { v: "sms", m: "sms", ar: "رسالة SMS", en: "SMS" },
  { v: "influencer", m: "referral", ar: "مؤثر/ة", en: "Influencer" },
];

const slug = (s: string) =>
  s
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);

function ago(iso: string, ar: boolean): string {
  const m = Math.max(1, Math.round((Date.now() - new Date(iso).getTime()) / 60000));
  if (m < 60) return ar ? `منذ ${m} دقيقة` : `${m}m ago`;
  const h = Math.round(m / 60);
  if (h < 24) return ar ? `منذ ${h} ساعة` : `${h}h ago`;
  const d = Math.round(h / 24);
  return ar ? `منذ ${d} يوم` : `${d}d ago`;
}

export default function MarketingPage() {
  const { t, lang } = useI18n();
  const ar = lang === "ar";

  const [days, setDays] = useState(30);
  const [data, setData] = useState<MarketingOverview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [carts, setCarts] = useState<AbandonedCart[] | null>(null);
  const [wa, setWa] = useState<WhatsAppSetup | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    const [o, c] = await Promise.all([marketingOverview(days), listAbandonedCarts(100)]);
    setLoading(false);
    if (o.ok) setData(o.data);
    else setError(o.error);
    setCarts(c.ok ? c.data : []);
  }, [days]);

  useEffect(() => {
    load();
  }, [load]);
  useEffect(() => {
    whatsappSetup().then(setWa).catch(() => setWa({ configured: false, missing: [] }));
  }, []);

  const campaignSales = (data?.campaigns ?? []).reduce((s, c) => s + c.sales, 0);
  const campaignVisits = (data?.campaigns ?? []).reduce((s, c) => s + c.sessions, 0);
  const messaging = (data?.channels ?? []).filter((c) => ["whatsapp", "email", "sms"].includes(c.key));
  const messagingSales = messaging.reduce((s, c) => s + c.sales, 0);
  const withItems = carts ?? [];
  const cartValue = withItems.reduce((s, c) => s + c.subtotal, 0);
  const reachable = withItems.filter((c) => c.phone).length;

  const chart = (data?.campaigns ?? []).slice(0, 10).map((c) => ({
    label: c.name.length > 16 ? `${c.name.slice(0, 15)}…` : c.name,
    sales: c.sales,
  }));

  const columns: Column<CampaignRow>[] = [
    { key: "name", header: ar ? "الحملة" : "Campaign", rank: "title", cell: (c) => <span className="font-medium text-ink">{c.name}</span> },
    { key: "sales", header: ar ? "المبيعات" : "Sales", rank: "primary", align: "end", cell: (c) => <span className="font-medium text-ink">{egp(c.sales, lang)}</span> },
    { key: "orders", header: ar ? "الطلبات" : "Orders", rank: "primary", align: "end", cell: (c) => num(c.orders, lang) },
    { key: "sessions", header: ar ? "الزيارات" : "Visits", rank: "secondary", align: "end", cell: (c) => num(c.sessions, lang) },
    { key: "carts", header: ar ? "إضافات للسلة" : "Added to cart", rank: "secondary", align: "end", cell: (c) => num(c.carts, lang), hideBelow: "lg" },
    {
      key: "conv",
      header: ar ? "معدل التحويل" : "Conversion",
      rank: "secondary",
      align: "end",
      cell: (c) => `${num(Math.round(c.conversion * 1000) / 10, lang)}%`,
    },
  ];

  return (
    <>
      <PageHeader
        title={t("nav_marketing")}
        subtitle={ar ? "الحملات والقنوات والسلات المتروكة — من بيانات متجرك الفعلية" : "Campaigns, channels and abandoned carts — from your store's real data"}
        primary={{ label: t("whatsapp_broadcast"), href: "#broadcast", icon: <IcSend className="h-4 w-4" /> }}
      />

      <div className="mb-4 flex flex-wrap items-center gap-2">
        <select
          value={days}
          onChange={(e) => setDays(Number(e.target.value))}
          className="h-9 rounded-xl border border-line bg-surface px-2 text-xs text-ink"
          aria-label={ar ? "الفترة" : "Period"}
        >
          {[7, 30, 90, 365].map((d) => (
            <option key={d} value={d}>
              {ar ? `آخر ${d} يوم` : `Last ${d} days`}
            </option>
          ))}
        </select>
        <button onClick={() => load()} className="btn-outline h-9 gap-1.5 px-3 text-xs">
          <IcRefresh className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
          {ar ? "تحديث" : "Refresh"}
        </button>
        {error && <span className="text-xs text-rose-600">{error}</span>}
      </div>

      {/* ---- KPI tiles ---- */}
      <div className="mb-4">
        <KpiRow cols={5}>
          <StatTile icon={IcMarketing} label={ar ? "حملات لها زيارات" : "Campaigns with visits"} value={num(data?.campaigns.length ?? 0, lang)} accent="violet" />
          <StatTile icon={IcCash} label={ar ? "مبيعات الحملات" : "Campaign sales"} value={egp(campaignSales, lang)} accent="brand" />
          <StatTile icon={IcUp} label={ar ? "زيارات الحملات" : "Campaign visits"} value={num(campaignVisits, lang)} accent="sky" />
          <StatTile icon={IcWhatsApp} label={ar ? "مبيعات واتساب والبريد وSMS" : "Sales from WhatsApp, email & SMS"} value={egp(messagingSales, lang)} accent="emerald" />
          <StatTile icon={IcAlert} label={t("abandoned_carts")} value={num(withItems.length, lang)} accent="rose" />
        </KpiRow>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        {/* ---- Campaign performance ---- */}
        <Card className="lg:col-span-2">
          <SectionHeader
            title={ar ? "أداء الحملات (المبيعات)" : "Campaign performance (sales)"}
            action={<span className="text-lg font-bold text-ink">{egp(campaignSales, lang)}</span>}
          />
          {chart.length === 0 ? (
            <div className="mx-5 mb-5 rounded-xl border border-dashed border-line p-5 text-sm text-ink-muted">
              <div className="font-medium text-ink">{ar ? "لا توجد زيارات من حملات بعد" : "No campaign visits yet"}</div>
              <p className="mt-1 text-xs leading-relaxed">
                {ar
                  ? "الحملة تُحسب عندما يدخل الشخص من رابط عليه اسم الحملة. استخدمي «منشئ روابط الحملات» بالأسفل لكل رسالة واتساب أو منشور أو إعلان، وستظهر هنا الزيارات والطلبات والمبيعات لكل حملة."
                  : "A campaign is counted when someone arrives on a link tagged with its name. Use the campaign link builder below for every WhatsApp message, post or ad, and each campaign's visits, orders and sales show up here."}
              </p>
            </div>
          ) : (
            <div className="h-56 w-full px-2 pb-2" dir="ltr">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={chart} margin={{ top: 8, right: 12, left: 12, bottom: 0 }}>
                  <XAxis dataKey="label" tickLine={false} axisLine={false} tick={{ fontSize: 11, fill: "#94a3b8" }} interval={0} />
                  <YAxis hide />
                  <Tooltip
                    cursor={{ fill: "#f6f7f9" }}
                    contentStyle={{ borderRadius: 12, border: "1px solid #e7eaee", fontSize: 12, boxShadow: "0 8px 30px rgba(15,23,42,0.12)" }}
                    formatter={(v: number) => [egp(v, lang), ar ? "المبيعات" : "Sales"]}
                  />
                  <Bar dataKey="sales" fill="#7c3aed" radius={[4, 4, 0, 0]} maxBarSize={40} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-line px-5 py-3">
            <span className="text-xs text-ink-soft">{ar ? "المبيعات حسب مصدر الزيارة:" : "Sales by where the visit came from:"}</span>
            {(data?.channels ?? []).filter((c) => c.sales > 0 || c.sessions > 0).slice(0, 8).map((c) => (
              <span key={c.key} className="flex items-center gap-1.5 text-xs text-ink-muted">
                {(SOURCE_LABEL[c.key] ?? { ar: c.key, en: c.key })[ar ? "ar" : "en"]}
                <span className="font-semibold text-ink">{egp(c.sales, lang)}</span>
              </span>
            ))}
          </div>
        </Card>

        <BroadcastCard wa={wa} ar={ar} lang={lang} />
      </div>

      <LinkBuilder ar={ar} />

      {/* ---- Campaigns table ---- */}
      <Card className="mt-4 overflow-hidden">
        <SectionHeader title={t("campaigns")} />
        <DataTable
          flush
          rows={data?.campaigns ?? []}
          columns={columns}
          getKey={(c) => c.name}
          empty={
            <div className="py-8 text-center text-sm text-ink-soft">
              {loading ? (ar ? "جارٍ التحميل…" : "Loading…") : ar ? "لا توجد حملات في هذه الفترة" : "No campaigns in this period"}
            </div>
          }
        />
      </Card>

      {/* ---- Abandoned carts ---- */}
      <Card className="mt-4">
        <SectionHeader
          title={t("abandoned_carts")}
          action={
            <span className="text-sm text-ink-muted">
              {ar ? "بقيمة" : "Worth"} <span className="font-semibold text-ink">{egp(cartValue, lang)}</span>
              {" · "}
              {num(reachable, lang)} {ar ? "لديهم رقم" : "with a phone"}
            </span>
          }
        />
        {carts === null ? (
          <div className="mx-5 mb-5 h-16 animate-pulse rounded-xl bg-surface-page" />
        ) : withItems.length === 0 ? (
          <p className="py-12 text-center text-sm text-ink-soft">{ar ? "لا توجد سلات متروكة الآن" : "No abandoned carts right now"}</p>
        ) : (
          <ul className="divide-y divide-line px-2 pb-2">
            {withItems.map((a) => (
              <CartRow key={a.visitorId} a={a} ar={ar} lang={lang} />
            ))}
          </ul>
        )}
        <div className="border-t border-line px-5 py-3 text-center text-xs text-ink-soft">
          {ar
            ? "سلة متروكة = منتجات في السلة بدون طلب لمدة ٣٠ دقيقة على الأقل. «تذكير» يفتح واتساب برسالة جاهزة للعميل."
            : "Abandoned = items in the bag and no order for at least 30 minutes. “Remind” opens WhatsApp with a ready message to the customer."}
        </div>
      </Card>
    </>
  );
}

function CartRow({ a, ar, lang }: { a: AbandonedCart; ar: boolean; lang: "ar" | "en" }) {
  const who = a.name || a.phone || (ar ? "زائر بدون رقم" : "Guest without a phone");
  const items = a.items.map((i) => i.name).filter(Boolean);
  const href = useMemo(() => {
    if (!a.phone) return null;
    const names = a.items.map((i) => i.name).filter(Boolean);
    const digits = a.phone.replace(/\D/g, "").replace(/^0(?=1\d{9}$)/, "20");
    const first = (a.name ?? "").split(/\s+/)[0];
    const link = typeof window !== "undefined" ? `${window.location.origin}/shop/cart` : "";
    const list = names.slice(0, 3).join(ar ? "، " : ", ");
    const msg = ar
      ? `أهلاً${first ? " " + first : ""} 🤍 لاحظنا إنك سبتي ${list || "منتجات"} في سلتك. لسه محجوزة لك، تقدري تكملي طلبك من هنا: ${link}`
      : `Hi${first ? " " + first : ""} 🤍 you left ${list || "some items"} in your bag. They're still waiting for you — finish your order here: ${link}`;
    return `https://wa.me/${digits}?text=${encodeURIComponent(msg)}`;
  }, [a, ar]);

  return (
    <li className="flex items-center gap-3 px-3 py-3">
      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-rose-50 text-sm font-semibold text-rose-600">
        {who.charAt(0).toUpperCase()}
      </span>
      <div className="min-w-0 flex-1">
        <div className="truncate text-sm font-medium text-ink">
          {who}
          {a.name && a.phone && <span className="ms-2 text-xs font-normal text-ink-soft" dir="ltr">{a.phone}</span>}
        </div>
        <div className="truncate text-xs text-ink-soft">
          {num(a.itemCount, lang)} {ar ? "منتج" : "items"} · {ago(a.updatedAt, ar)} · {a.channel === "app" ? (ar ? "التطبيق" : "App") : ar ? "الموقع" : "Website"}
          {items.length > 0 && ` · ${items.slice(0, 2).join(", ")}${items.length > 2 ? "…" : ""}`}
        </div>
      </div>
      <span className="text-sm font-semibold text-ink">{egp(a.subtotal, lang)}</span>
      {href ? (
        <a href={href} target="_blank" rel="noopener noreferrer" className="btn-outline h-8 gap-1.5 px-2.5 text-xs">
          <IcWhatsApp className="h-3.5 w-3.5 text-emerald-500" />
          {ar ? "تذكير" : "Remind"}
        </a>
      ) : (
        <span className="w-[74px] text-center text-[11px] text-ink-soft">{ar ? "بدون رقم" : "No phone"}</span>
      )}
    </li>
  );
}

function LinkBuilder({ ar }: { ar: boolean }) {
  const [url, setUrl] = useState("");
  const [source, setSource] = useState(SOURCES_FOR_LINKS[0].v);
  const [name, setName] = useState("");
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    setUrl((u) => u || `${window.location.origin}/shop`);
  }, []);

  const built = useMemo(() => {
    const c = slug(name);
    if (!c || !url.trim()) return "";
    try {
      const u = new URL(url.trim());
      const s = SOURCES_FOR_LINKS.find((x) => x.v === source) ?? SOURCES_FOR_LINKS[0];
      u.searchParams.set("utm_source", s.v);
      u.searchParams.set("utm_medium", s.m);
      u.searchParams.set("utm_campaign", c);
      return u.toString();
    } catch {
      return "";
    }
  }, [url, source, name]);

  const input = "h-10 w-full rounded-xl border border-line bg-surface-page px-3 text-sm outline-none focus:border-brand-600 focus:bg-surface";
  return (
    <Card className="mt-4">
      <SectionHeader title={ar ? "منشئ روابط الحملات" : "Campaign link builder"} />
      <div className="grid gap-3 px-5 pb-5 md:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_minmax(0,1.4fr)]">
        <label className="text-xs text-ink-muted">
          {ar ? "الصفحة (منتج، مجموعة، أو الرئيسية)" : "Page (a product, collection or the home page)"}
          <input value={url} onChange={(e) => setUrl(e.target.value)} className={`${input} mt-1`} dir="ltr" />
        </label>
        <label className="text-xs text-ink-muted">
          {ar ? "أين ستنشرين الرابط" : "Where you'll share it"}
          <select value={source} onChange={(e) => setSource(e.target.value)} className={`${input} mt-1`}>
            {SOURCES_FOR_LINKS.map((s) => (
              <option key={s.v} value={s.v}>
                {ar ? s.ar : s.en}
              </option>
            ))}
          </select>
        </label>
        <label className="text-xs text-ink-muted">
          {ar ? "اسم الحملة" : "Campaign name"}
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder={ar ? "مثال: تخفيضات الشتاء" : "e.g. Winter sale"} className={`${input} mt-1`} />
        </label>
        <div className="flex items-center gap-2 md:col-span-3">
          <div className="min-w-0 flex-1 truncate rounded-xl bg-surface-page px-3 py-2.5 font-mono text-xs text-ink" dir="ltr">
            {built || (ar ? "اكتبي اسم الحملة لإنشاء الرابط" : "Type a campaign name to make the link")}
          </div>
          <button
            disabled={!built}
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(built);
                setCopied(true);
                setTimeout(() => setCopied(false), 1800);
              } catch {
                /* clipboard blocked: the link is on screen to copy by hand */
              }
            }}
            className="btn-primary h-10 gap-1.5 px-3 text-xs"
          >
            {copied ? <IcLink className="h-4 w-4" /> : <IcCopy className="h-4 w-4" />}
            {copied ? (ar ? "تم النسخ" : "Copied") : ar ? "نسخ الرابط" : "Copy link"}
          </button>
        </div>
      </div>
    </Card>
  );
}

function BroadcastCard({ wa, ar, lang }: { wa: WhatsAppSetup | null; ar: boolean; lang: "ar" | "en" }) {
  const [pick, setPick] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<BroadcastResult | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const templates = wa && wa.configured && wa.ok ? wa.templates : [];
  const chosen = templates.find((x) => `${x.name}|${x.language}` === pick) ?? null;
  const audience = wa && wa.configured ? wa.audience : 0;

  const hour = Number(new Intl.DateTimeFormat("en-GB", { hour: "numeric", hour12: false, timeZone: "Africa/Cairo" }).format(new Date()));
  const quiet = hour < 9 || hour >= 21;

  async function send() {
    if (!chosen) return;
    const ok = window.confirm(
      ar
        ? `إرسال القالب «${chosen.name}» إلى ${audience} عميل على واتساب؟ لا يمكن التراجع.`
        : `Send the template "${chosen.name}" to ${audience} customers on WhatsApp? This can't be undone.`,
    );
    if (!ok) return;
    setBusy(true);
    setErr(null);
    setResult(null);
    const r = await broadcastWhatsApp(chosen.name, chosen.language);
    setBusy(false);
    if (r.ok) setResult(r.data);
    else setErr(r.error);
  }

  return (
    <div id="broadcast" className="scroll-mt-4">
      <Card>
        <SectionHeader title={ar ? "رسالة واتساب جماعية" : "WhatsApp broadcast"} />
        <div className="space-y-3 px-5 pb-5">
          {!wa ? (
            <div className="h-24 animate-pulse rounded-xl bg-surface-page" />
          ) : !wa.configured ? (
            <div className="rounded-xl border border-dashed border-line p-3 text-sm text-ink-muted">
              <div className="font-medium text-ink">{ar ? "واتساب بيزنس غير متصل بعد" : "WhatsApp Business not connected yet"}</div>
              <p className="mt-1 text-xs leading-relaxed">
                {ar
                  ? "الإرسال الجماعي يستخدم WhatsApp Cloud API بقوالب معتمدة من ميتا. أضيفي هذه القيم في إعدادات الخادم:"
                  : "Broadcasts go through the WhatsApp Cloud API using templates Meta has approved. Set these values on the server:"}
              </p>
              <ul className="mt-1.5 space-y-0.5 font-mono text-[11px] text-ink" dir="ltr">
                {(wa.missing.length ? wa.missing : ["WHATSAPP_ACCESS_TOKEN", "WHATSAPP_PHONE_NUMBER_ID", "WHATSAPP_BUSINESS_ACCOUNT_ID"]).map((m) => (
                  <li key={m}>{m}</li>
                ))}
              </ul>
              <p className="mt-2 text-xs">
                {ar ? "حتى ذلك الحين، زر «تذكير» في السلات المتروكة يفتح واتساب من جهازك." : "Until then, “Remind” on abandoned carts opens WhatsApp on your own device."}
              </p>
            </div>
          ) : !wa.ok ? (
            <div className="rounded-xl bg-rose-50 p-3 text-xs text-rose-700">
              {ar ? "تعذّر قراءة القوالب من واتساب: " : "Could not read the templates from WhatsApp: "}
              <span dir="ltr">{wa.error}</span>
            </div>
          ) : (
            <>
              <select
                value={pick}
                onChange={(e) => {
                  setPick(e.target.value);
                  setResult(null);
                }}
                className="h-10 w-full rounded-xl border border-line bg-surface-page px-3 text-sm"
              >
                <option value="">{ar ? "اختاري قالباً معتمداً…" : "Choose an approved template…"}</option>
                {templates.map((x) => (
                  <option key={`${x.name}|${x.language}`} value={`${x.name}|${x.language}`}>
                    {x.name} · {x.language} · {x.category.toLowerCase()}
                  </option>
                ))}
              </select>
              {chosen && <p className="whitespace-pre-line rounded-xl bg-surface-page p-3 text-xs text-ink">{chosen.body}</p>}
              {templates.length === 0 && (
                <p className="text-xs text-ink-muted">
                  {ar ? "لا توجد قوالب معتمدة قابلة للإرسال الجماعي (نص فقط، ومتغير واحد على الأكثر للاسم)." : "No approved templates that can be broadcast (text only, at most one variable, for the name)."}
                </p>
              )}
              {wa.skipped > 0 && (
                <p className="text-[11px] text-ink-soft">
                  {ar ? `تم تجاهل ${wa.skipped} قالب يحتاج صورة أو متغيرات أخرى.` : `${wa.skipped} templates skipped: they need an image or other variables.`}
                </p>
              )}
            </>
          )}

          <div className={`flex items-center gap-3 rounded-xl p-3 ${quiet ? "bg-amber-50/70" : "bg-emerald-50/60"}`}>
            <span className="text-base">{quiet ? "🌙" : "☀️"}</span>
            <span className={`text-xs font-medium ${quiet ? "text-amber-800" : "text-emerald-800"}`}>
              {quiet
                ? ar
                  ? "الوقت الآن خارج ساعات الإرسال المناسبة (٩ص–٩م بتوقيت القاهرة)"
                  : "It's outside good sending hours now (9am–9pm Cairo)"
                : ar
                  ? "ساعات إرسال مناسبة (٩ص–٩م بتوقيت القاهرة)"
                  : "Good sending hours (9am–9pm Cairo)"}
            </span>
          </div>

          <button className="btn-primary w-full" disabled={!chosen || busy || audience === 0} onClick={send}>
            <IcWhatsApp className="h-4 w-4" />
            {busy ? (ar ? "جارٍ الإرسال…" : "Sending…") : ar ? `إرسال إلى ${num(audience, lang)} عميل` : `Send to ${num(audience, lang)} customers`}
          </button>
          {result && (
            <p className="text-center text-xs font-medium text-emerald-700">
              {ar ? `أُرسلت ${num(result.sent, lang)} · فشلت ${num(result.failed, lang)}` : `${num(result.sent, lang)} sent · ${num(result.failed, lang)} failed`}
              {result.firstError && (
                <span className="mt-1 block font-normal text-rose-600" dir="ltr">
                  {result.firstError}
                </span>
              )}
            </p>
          )}
          {err && (
            <p className="text-center text-xs text-rose-600" dir="ltr">
              {err}
            </p>
          )}
        </div>
      </Card>
    </div>
  );
}
