"use client";

import { egp, num } from "@/lib/i18n";
import type { MetaAds } from "@/lib/meta-ads";

/**
 * Marketing: what the Meta ads cost and returned in the period, beside what
 * the store itself recorded from Facebook and Instagram visits. Until the ad
 * account is connected (META_AD_ACCOUNT_ID + META_ADS_ACCESS_TOKEN on the
 * server) it says so and still shows the store's own Meta-attributed sales.
 */
export function MarketingPanel({
  ads,
  storeSales,
  storeOrders,
  ar,
  lang,
}: {
  ads: MetaAds | null;
  /** Sales of sessions that came from Facebook or Instagram (the store's own attribution). */
  storeSales: number;
  storeOrders: number;
  ar: boolean;
  lang: "ar" | "en";
}) {
  const money = (v: number, currency?: string | null) =>
    !currency || currency === "EGP" ? egp(v, lang) : `${currency} ${v.toLocaleString("en-US", { maximumFractionDigits: 2 })}`;
  const tile = (label: string, value: string, sub?: string) => (
    <div key={label} className="rounded-xl bg-surface-page px-3 py-2.5">
      <div className="text-[11px] font-medium text-ink-soft">{label}</div>
      <div className="mt-0.5 truncate text-lg font-semibold text-ink">{value}</div>
      {sub && <div className="truncate text-[11px] text-ink-muted">{sub}</div>}
    </div>
  );
  const own = [
    tile(ar ? "مبيعات من زيارات فيسبوك وإنستجرام" : "Sales from Facebook & Instagram visits", egp(storeSales, lang), `${num(storeOrders, lang)} ${ar ? "طلب" : "orders"}`),
  ];

  return (
    <section className="card mb-4 p-4">
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <h3 className="text-sm font-semibold text-ink">{ar ? "التسويق · إعلانات ميتا" : "Marketing · Meta ads"}</h3>
        {ads && ads.configured && ads.ok && ads.currency && <span className="text-[11px] text-ink-soft">{ads.currency}</span>}
      </div>

      {!ads ? (
        <div className="h-20 animate-pulse rounded-xl bg-surface-page" />
      ) : !ads.configured ? (
        <div className="grid gap-3 md:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
          <div className="rounded-xl border border-dashed border-line p-3 text-sm text-ink-muted">
            <div className="font-medium text-ink">{ar ? "حساب الإعلانات غير متصل بعد" : "Ad account not connected yet"}</div>
            <p className="mt-1 text-xs leading-relaxed">
              {ar
                ? "لعرض الإنفاق والوصول والنقرات والمشتريات والعائد على الإنفاق، أضيفي رقم الحساب الإعلاني ورمز الـ System User في:"
                : "To show spend, reach, clicks, purchases and return on ad spend, add the ad account ID and the System User token in:"}
            </p>
            <a href="/channels/meta" className="mt-1.5 inline-block text-xs font-medium text-brand-700 underline">
              {ar ? "القنوات ← ميتا" : "Channels → Meta"}
            </a>
          </div>
          <div className="grid gap-2">{own}</div>
        </div>
      ) : !ads.ok ? (
        <div className="grid gap-3 md:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
          <div className="rounded-xl bg-rose-50 p-3 text-sm text-rose-700">
            {ar ? "تعذّرت قراءة بيانات الإعلانات من ميتا: " : "Could not read the ad results from Meta: "}
            <span dir="ltr">{ads.error}</span>
          </div>
          <div className="grid gap-2">{own}</div>
        </div>
      ) : (
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
          {tile(ar ? "الإنفاق الإعلاني" : "Ad spend", money(ads.spend, ads.currency))}
          {tile(
            ar ? "العائد على الإنفاق (ميتا)" : "ROAS (Meta)",
            ads.roas == null ? "—" : `${num(ads.roas, lang)}×`,
            `${money(ads.purchaseValue, ads.currency)} ${ar ? "قيمة المشتريات" : "purchase value"}`,
          )}
          {tile(ar ? "المشتريات (ميتا)" : "Purchases (Meta)", num(ads.purchases, lang))}
          {tile(
            ar ? "العائد حسب المتجر" : "ROAS (store)",
            ads.spend > 0 && (!ads.currency || ads.currency === "EGP") ? `${num(Math.round((storeSales / ads.spend) * 100) / 100, lang)}×` : "—",
            ar ? "مبيعات زيارات ميتا ÷ الإنفاق" : "Meta-visit sales ÷ spend",
          )}
          {own}
          {tile(ar ? "مرات الظهور" : "Impressions", num(ads.impressions, lang), `${num(ads.reach, lang)} ${ar ? "وصول" : "reach"}`)}
          {tile(ar ? "النقرات" : "Clicks", num(ads.clicks, lang))}
          {tile(ar ? "نسبة النقر" : "CTR", ads.ctr == null ? "—" : `${num(Math.round(ads.ctr * 100) / 100, lang)}%`)}
          {tile(ar ? "تكلفة النقرة" : "Cost per click", ads.cpc == null ? "—" : money(ads.cpc, ads.currency))}
          {tile(
            ar ? "تكلفة الطلب (المتجر)" : "Cost per order (store)",
            storeOrders > 0 && (!ads.currency || ads.currency === "EGP") ? egp(ads.spend / storeOrders, lang) : "—",
          )}
        </div>
      )}
    </section>
  );
}
