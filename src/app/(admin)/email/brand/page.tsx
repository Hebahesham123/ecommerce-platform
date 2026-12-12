"use client";

import { useEffect, useState, type ReactNode } from "react";
import { PageHeader } from "@/components/page-header";
import { useI18n } from "@/lib/i18n";
import { DEFAULT_BRAND, type EmailBrand } from "@/lib/email";
import { SOCIAL_NETWORKS } from "@/lib/social-icons";
import { ColorRow, FontSelect, ImageField } from "@/components/email/section-settings";
import { getBrandAction, saveBrandAction } from "../actions";
import { errText } from "../email-errors";

/**
 * Marketing → Email → Brand settings: the logo, name, colours, fonts, shop
 * details and social links every email can use. New emails' footers take the
 * social links; "Apply template branding" in the editor's ⋯ menu puts all of it
 * on an email; the footer's shop details read the name/address/phone/email here
 * first (then Settings → General).
 */
const inputCls = "h-9 w-full rounded-lg border border-line bg-surface px-3 text-sm text-ink outline-none focus:border-brand-600";

function Card({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <section className="rounded-2xl border border-line bg-surface p-5">
      <h2 className="text-[15px] font-semibold text-ink">{title}</h2>
      {hint && <p className="mt-1 text-sm text-ink-soft">{hint}</p>}
      <div className="mt-4 space-y-4">{children}</div>
    </section>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1.5 block text-sm font-medium text-ink">{label}</span>
      {children}
    </label>
  );
}

export default function EmailBrandPage() {
  const { lang } = useI18n();
  const ar = lang === "ar";
  const L = (en: string, a: string) => (ar ? a : en);
  const [brand, setBrand] = useState<EmailBrand | null>(null);
  const [state, setState] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    getBrandAction().then((r) => (r.ok ? setBrand(r.data) : (setBrand({ ...DEFAULT_BRAND }), setErr(r.error))));
  }, []);
  if (!brand) return <div className="py-24 text-center text-sm text-ink-soft">{L("Loading…", "جاري التحميل…")}</div>;
  const set = (patch: Partial<EmailBrand>) => {
    setBrand({ ...brand, ...patch });
    setState("idle");
  };
  async function save() {
    if (!brand) return;
    setState("saving");
    const r = await saveBrandAction(brand);
    if (r.ok) {
      setBrand(r.data);
      setState("saved");
      setErr(null);
    } else {
      setState("error");
      setErr(r.error);
    }
  }
  return (
    <>
      <PageHeader
        title={L("Brand settings", "إعدادات البراند")}
        subtitle={L("Used by your emails: new footers, the footer's shop details, and “Apply template branding”.", "بتستخدمها الإيميلات: الفوترز الجديدة، بيانات المتجر في الفوتر، و«تطبيق البراند».")}
        actions={<a href="/email?tab=templates" className="btn-outline">{L("Back to email", "الرجوع للإيميل")}</a>}
      />
      <div className="mx-auto grid max-w-3xl gap-4 pb-24">
        <Card title={L("Logo and name", "اللوجو والاسم")}>
          <ImageField label={L("Logo", "اللوجو")} value={brand.logo} onChange={(logo) => set({ logo })} ar={ar} />
          <Field label={L("Logo width (px)", "عرض اللوجو (px)")}>
            <input type="number" min={40} max={400} value={brand.logoWidth} onChange={(e) => set({ logoWidth: Number(e.target.value) })} className={inputCls} />
          </Field>
          <Field label={L("Store name", "اسم المتجر")}>
            <input value={brand.storeName} onChange={(e) => set({ storeName: e.target.value })} placeholder={L("From Settings → General when empty", "من الإعدادات ← عام لو فاضي")} className={inputCls} />
          </Field>
        </Card>
        <Card title={L("Colors", "الألوان")}>
          <ColorRow label={L("Buttons and accents", "الزراير والتمييز")} value={brand.primary} onChange={(primary) => set({ primary })} />
          <ColorRow label={L("Button text", "نص الزراير")} value={brand.onPrimary} onChange={(onPrimary) => set({ onPrimary })} />
          <ColorRow label={L("Text", "النص")} value={brand.text} onChange={(text) => set({ text })} />
          <ColorRow label={L("Background", "الخلفية")} value={brand.background} onChange={(background) => set({ background })} />
        </Card>
        <Card title={L("Fonts", "الخطوط")}>
          <div>
            <div className="mb-1.5 text-sm font-medium text-ink">{L("Headings", "العناوين")}</div>
            <FontSelect value={brand.headingFont} onChange={(headingFont) => set({ headingFont })} ar={ar} />
          </div>
          <div>
            <div className="mb-1.5 text-sm font-medium text-ink">{L("Body text", "النص")}</div>
            <FontSelect value={brand.bodyFont} onChange={(bodyFont) => set({ bodyFont })} ar={ar} />
          </div>
        </Card>
        <Card title={L("Shop information", "بيانات المتجر")} hint={L("Shown in email footers. Empty fields use Settings → General.", "بتظهر في فوتر الإيميل. الخانات الفاضية بتاخد من الإعدادات ← عام.")}>
          <Field label={L("Address", "العنوان")}><input value={brand.address} onChange={(e) => set({ address: e.target.value })} className={inputCls} /></Field>
          <Field label={L("Phone number", "رقم التليفون")}><input value={brand.phone} onChange={(e) => set({ phone: e.target.value })} dir="ltr" className={inputCls} /></Field>
          <Field label={L("Email", "الإيميل")}><input value={brand.email} onChange={(e) => set({ email: e.target.value })} dir="ltr" className={inputCls} /></Field>
        </Card>
        <Card title={L("Social media", "السوشيال ميديا")} hint={L("New emails' footers start with these links.", "فوتر الإيميلات الجديدة بيبدأ باللينكات دي.")}>
          <div className="grid gap-3 sm:grid-cols-2">
            {SOCIAL_NETWORKS.map((n) => (
              <label key={n.key} className="block">
                <span className="mb-1 flex items-center gap-2 text-sm font-medium text-ink">
                  <svg viewBox="0 0 24 24" className="h-4 w-4 text-ink-muted" fill="currentColor" aria-hidden><path d={n.path} /></svg>
                  {n.label}
                </span>
                <input
                  value={brand.socials[n.key] ?? ""}
                  onChange={(e) => set({ socials: { ...brand.socials, [n.key]: e.target.value } })}
                  placeholder={n.placeholder}
                  dir="ltr"
                  className={inputCls}
                />
              </label>
            ))}
          </div>
        </Card>
      </div>
      <div className="fixed inset-x-0 bottom-0 z-20 border-t border-line bg-surface/95 px-4 py-3 backdrop-blur">
        <div className="mx-auto flex max-w-3xl items-center gap-3">
          <span className={`flex-1 text-sm ${state === "error" ? "text-rose-600" : "text-ink-muted"}`}>
            {state === "saved" ? L("Saved.", "اتحفظ.") : state === "error" ? errText(err ?? "", ar) : err ? errText(err, ar) : ""}
          </span>
          <button onClick={save} disabled={state === "saving"} className="h-9 rounded-full bg-black px-5 text-sm font-semibold text-white disabled:opacity-50">
            {state === "saving" ? L("Saving…", "جاري الحفظ…") : L("Save", "حفظ")}
          </button>
        </div>
      </div>
    </>
  );
}
