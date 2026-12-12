"use client";

import { useState } from "react";
import { egp, num } from "@/lib/i18n";
import type { Insight } from "@/lib/analytics-reports";

/**
 * Shopify's Insights strip: a list of what has been moving over the last four
 * weeks on the left, the chosen one explained on the right with its four
 * weekly bars. Figures come from insightsAction (lib/analytics-reports).
 */

const ordinalEn = (n: number) => {
  const s = ["th", "st", "nd", "rd"];
  const v = n % 100;
  return n + (s[(v - 20) % 10] || s[v] || s[0]);
};

export function headline(i: Insight, ar: boolean, lang: "ar" | "en"): string {
  const name = ar ? i.ar : i.en;
  const weeks = Math.abs(i.streak);
  if (i.streak <= -2)
    return ar ? `${name} في انخفاض للأسبوع ${num(weeks, lang)} على التوالي` : `${name} are down for the ${ordinalEn(weeks)} week`;
  if (i.streak >= 2)
    return ar ? `${name} في ارتفاع للأسبوع ${num(weeks, lang)} على التوالي` : `${name} are up for the ${ordinalEn(weeks)} week`;
  if (i.changePct != null && i.changePct !== 0) {
    const p = num(Math.abs(i.changePct), lang);
    return i.changePct > 0
      ? ar ? `${name} ارتفعت ${p}% خلال ٤ أسابيع` : `${name} are up ${p}% over 4 weeks`
      : ar ? `${name} انخفضت ${p}% خلال ٤ أسابيع` : `${name} are down ${p}% over 4 weeks`;
  }
  return ar ? `${name}: بدون تغيير يُذكر` : `${name}: holding steady`;
}

function sentence(i: Insight, ar: boolean, lang: "ar" | "en"): string {
  const amount = i.unit === "money" ? egp(Math.abs(i.change), lang) : num(Math.abs(Math.round(i.change)), lang);
  const name = (ar ? i.ar : i.en).toLowerCase();
  let first: string;
  if (i.change === 0) first = ar ? "نفس مستوى ما قبل ٤ أسابيع." : "The same as four weeks ago.";
  else if (i.unit === "money")
    first = ar
      ? `حققتِ حوالي ${amount} ${i.change < 0 ? "أقل" : "أكثر"} من ${name} مقارنةً بما قبل ٤ أسابيع.`
      : `You earned about ${amount} ${i.change < 0 ? "less" : "more"} from ${name.replace(/^sales from /, "")} than you did 4 weeks ago.`;
  else
    first = ar
      ? `${amount} ${i.change < 0 ? "أقل" : "أكثر"} مما كانت عليه قبل ٤ أسابيع.`
      : `${amount} ${i.change < 0 ? "fewer" : "more"} than 4 weeks ago.`;
  if (i.key === "total_sales" || i.changePct == null || i.overallPct == null) return first;
  const a = num(Math.abs(i.changePct), lang);
  const b = num(Math.abs(i.overallPct), lang);
  const moved = (p: number) => (p < 0 ? (ar ? "انخفض" : "declined") : ar ? "ارتفع" : "grew");
  return (
    first +
    " " +
    (ar
      ? `هذا الجزء ${moved(i.changePct)} ${a}% مقابل ${moved(i.overallPct)} ${b}% لإجمالي مبيعاتك.`
      : `This ${moved(i.changePct)} ${a}% versus ${i.overallPct < 0 ? "a " + b + "% decline" : "a " + b + "% rise"} in your overall sales.`)
  );
}

export function InsightsPanel({
  data,
  ar,
  lang,
  loading,
}: {
  data: { weeks: { from: string; to: string }[]; items: Insight[] } | null;
  ar: boolean;
  lang: "ar" | "en";
  loading: boolean;
}) {
  const [pick, setPick] = useState(0);
  const [hover, setHover] = useState<number | null>(null);
  if (loading && !data) return <div className="card mb-4 h-40 animate-pulse" />;
  if (!data || !data.items.length) return null;
  const i = data.items[Math.min(pick, data.items.length - 1)];
  const max = Math.max(1, ...i.weeks);
  const fmt = (v: number) => (i.unit === "money" ? egp(v, lang) : num(Math.round(v), lang));
  const day = (iso: string) => new Date(iso).toLocaleDateString(ar ? "ar-EG" : "en-GB", { day: "numeric", month: "short" });
  const today = new Date().toLocaleDateString(ar ? "ar-EG" : "en-GB", { day: "numeric", month: "short", year: "numeric" });
  const shown = hover != null ? hover : null;

  return (
    <section className="card mb-4 grid gap-0 overflow-hidden lg:grid-cols-[minmax(0,1fr)_minmax(0,2.2fr)]">
      <ul className="max-h-64 overflow-y-auto border-b border-line p-2 lg:border-b-0 lg:border-e">
        {data.items.map((it, k) => {
          const down = it.streak < 0 || (it.streak === 0 && (it.changePct ?? 0) < 0);
          return (
            <li key={it.key}>
              <button
                onClick={() => setPick(k)}
                className={`flex w-full items-center gap-2.5 rounded-xl px-3 py-2.5 text-start text-sm transition ${
                  k === pick ? "bg-surface-page font-semibold text-ink" : "text-ink-muted hover:bg-surface-page"
                }`}
              >
                <span className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full border text-[11px] ${down ? "border-rose-300 text-rose-600" : "border-emerald-300 text-emerald-600"}`}>
                  {down ? "↓" : "↑"}
                </span>
                <span className="truncate">{ar ? it.ar : it.en}</span>
              </button>
            </li>
          );
        })}
      </ul>

      <div className="grid gap-4 p-4 md:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)]">
        <div className="min-w-0">
          <div className="text-xs text-ink-soft">{ar ? "ملاحظة" : "Insight"} · {today}</div>
          <h3 className="mt-1 text-lg font-semibold text-ink">{headline(i, ar, lang)}</h3>
          <p className="mt-2 text-sm leading-relaxed text-ink-muted">{sentence(i, ar, lang)}</p>
        </div>
        <div className="min-w-0">
          <div className="mb-1 h-4 text-end text-[11px] text-ink-muted">
            {shown != null ? `${day(data.weeks[shown].from)} – ${day(new Date(new Date(data.weeks[shown].to).getTime() - 1).toISOString())} · ${fmt(i.weeks[shown])}` : ""}
          </div>
          <div className="flex h-28 items-end gap-3" dir="ltr" onMouseLeave={() => setHover(null)} role="img" aria-label={i.weeks.map(fmt).join(", ")}>
            {i.weeks.map((v, k) => (
              <div key={k} className="flex h-full flex-1 items-end" onMouseEnter={() => setHover(k)}>
                <div
                  className={`w-full rounded-t-[4px] ${hover === k ? "bg-brand-700" : "bg-brand-500"}`}
                  style={{ height: v > 0 ? `${Math.max(4, (v / max) * 100)}%` : "2px" }}
                />
              </div>
            ))}
          </div>
          <div className="mt-1 flex justify-between text-[11px] text-ink-soft" dir="ltr">
            <span>{ar ? "الأسبوع ١" : "Week 1"}</span>
            <span>{ar ? "الأسبوع ٤" : "Week 4"}</span>
          </div>
        </div>
      </div>
    </section>
  );
}
