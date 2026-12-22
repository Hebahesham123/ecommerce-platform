"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useI18n } from "@/lib/i18n";
import { SettingsShell } from "@/components/settings-shell";
import { RichTextEditor } from "@/components/rich-text-editor";
import { Badge, Card } from "@/components/ui";
import { EMPTY_POLICY_DETAILS, POLICIES, POLICY_KEYS, countPlaceholders, isEmptyPolicy, type Policies, type PolicyDetails, type PolicyKey } from "@/lib/shop-policies";
import { getPoliciesView, policyTemplateAction, savePoliciesAction } from "./actions";
import { PolicyDetailsForm } from "./policy-details-form";

const LANG_NAME: Record<string, [string, string]> = { ar: ["العربية", "Arabic"], en: ["الإنجليزية", "English"] };

/**
 * Settings → Policies (Shopify's Settings > Policies): the store's return and
 * refund, shipping, privacy, terms of service and contact information pages,
 * in the store's default language. Empty ones aren't shown anywhere.
 */
export default function PoliciesPage() {
  const { lang } = useI18n();
  const ar = lang === "ar";
  const [saved, setSaved] = useState<Policies | null>(null);
  const [draft, setDraft] = useState<Policies | null>(null);
  const [language, setLanguage] = useState("en");
  const [details, setDetails] = useState<PolicyDetails>(EMPTY_POLICY_DETAILS);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const r = await getPoliciesView();
    if (!r.ok) return setError(r.error);
    setSaved(r.data.policies);
    setDraft(r.data.policies);
    setLanguage(r.data.language);
    setDetails(r.data.details);
  }, []);
  useEffect(() => {
    load();
  }, [load]);

  const dirty = Boolean(saved && draft && POLICY_KEYS.some((k) => saved[k] !== draft[k]));
  const set = (k: PolicyKey, v: string) => setDraft((d) => (d ? { ...d, [k]: v } : d));
  const rtl = language.toLowerCase().split("-")[0] === "ar";

  const fromTemplate = async (k: PolicyKey) => {
    if (draft && !isEmptyPolicy(draft[k]) && !window.confirm(ar ? "سيحل القالب محل النص الحالي. هل تريد المتابعة؟" : "The template replaces the current text. Continue?"))
      return;
    setError(null);
    const r = await policyTemplateAction(k);
    if (!r.ok) return setError(r.error);
    set(k, r.data);
    const left = countPlaceholders(r.data);
    setNotice(
      left
        ? ar
          ? `تمت تعبئة القالب من إعدادات المتجر. بقي ${left} من [الحقول المميّزة] يلزم استكمالها (أو إضافتها في «تفاصيل السياسات») ثم الحفظ.`
          : `Template filled from the store's settings. ${left} highlighted [placeholder${left === 1 ? "" : "s"}] left to fill in (or add them under Policy details), then save.`
        : ar
          ? "تمت تعبئة القالب من إعدادات المتجر. يلزم مراجعته ثم الحفظ."
          : "Template filled from the store's settings. Review it, then save.",
    );
  };

  const save = async () => {
    if (!draft) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    const r = await savePoliciesAction(draft);
    setBusy(false);
    if (!r.ok) return setError(r.error);
    setSaved(r.data);
    setDraft(r.data);
    setNotice(ar ? "تم الحفظ. الترجمات في «ترجمة المتجر» ← السياسات." : "Saved. Translations are in Translate & Adapt → Policies.");
  };

  const langName = LANG_NAME[language.split("-")[0]]?.[ar ? 0 : 1] ?? language;

  return (
    <SettingsShell>
      <div className="space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 className="text-lg font-semibold text-ink">{ar ? "السياسات" : "Policies"}</h1>
            <p className="mt-1 max-w-2xl text-sm text-ink-muted">
              {ar
                ? `تظهر السياسات المكتوبة في المتجر (/shop/policies/…) وفي تذييل صفحة إتمام الطلب. تُكتب بلغة المتجر الافتراضية (${langName})، وتُترجم في «ترجمة المتجر». السياسة الفارغة لا تظهر.`
                : `Written policies appear in the store (/shop/policies/…) and in the checkout footer. Write them in the store's default language (${langName}); translate them in Translate & Adapt. An empty policy isn't shown.`}
            </p>
          </div>
          <div className="flex gap-2">
            <Link href="/online-store/translate" className="btn-outline h-9 px-3 text-sm">
              {ar ? "الترجمة" : "Translate"}
            </Link>
            <button className="btn-primary h-9 px-4 text-sm" disabled={busy || !dirty} onClick={save}>
              {busy ? (ar ? "جارٍ الحفظ…" : "Saving…") : ar ? "حفظ" : "Save"}
            </button>
          </div>
        </div>
        {error && <div className="rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm text-rose-800">{error}</div>}
        {notice && <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-800">{notice}</div>}
        {draft && <PolicyDetailsForm ar={ar} initial={details} onSaved={setDetails} />}
        {!draft ? (
          !error && <div className="text-sm text-ink-muted">{ar ? "جارٍ التحميل…" : "Loading…"}</div>
        ) : (
          POLICIES.map((d) => {
            const empty = isEmptyPolicy(draft[d.key]);
            const live = saved && !isEmptyPolicy(saved[d.key]);
            const left = countPlaceholders(draft[d.key]);
            return (
              <Card key={d.key} className="p-4">
                <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <h2 className="text-sm font-semibold text-ink">{ar ? d.title.ar : d.title.en}</h2>
                    <Badge className={live ? "bg-emerald-50 text-emerald-700" : "bg-slate-100 text-ink-muted"}>
                      {live ? (ar ? "منشورة" : "Published") : ar ? "فارغة" : "Empty"}
                    </Badge>
                    {left > 0 && (
                      <Badge className="bg-amber-100 text-amber-900" data-testid={`placeholders-${d.key}`}>
                        {ar ? `${left} للاستكمال` : `${left} to fill in`}
                      </Badge>
                    )}
                  </div>
                  <div className="flex gap-2">
                    {live && (
                      <a href={`/shop/policies/${d.handle}`} target="_blank" rel="noreferrer" className="btn-ghost h-7 px-2 text-xs">
                        {ar ? "عرض" : "View"}
                      </a>
                    )}
                    <button className="btn-outline h-7 px-2 text-xs" onClick={() => fromTemplate(d.key)}>
                      {ar ? "إنشاء من قالب" : "Create from template"}
                    </button>
                  </div>
                </div>
                <RichTextEditor
                  value={draft[d.key]}
                  onChange={(v) => set(d.key, v)}
                  ar={ar}
                  dir={rtl ? "rtl" : "ltr"}
                  label={ar ? d.title.ar : d.title.en}
                  minHeight={empty ? 120 : 260}
                />
                <div className="mt-1 text-[11px] text-ink-muted" dir="ltr">
                  /shop/policies/{d.handle}
                </div>
              </Card>
            );
          })
        )}
      </div>
    </SettingsShell>
  );
}
