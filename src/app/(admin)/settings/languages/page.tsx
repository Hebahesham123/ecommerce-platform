"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useI18n } from "@/lib/i18n";
import { PageHeader } from "@/components/page-header";
import { Badge, Card } from "@/components/ui";
import {
  addLanguage,
  getLanguages,
  getMachineTranslation,
  removeLanguage,
  setDefaultLanguage,
  setLanguagePublished,
  setMachineTranslation,
  type LanguagesView,
  type MachineView,
} from "./actions";

function errorText(e: string, ar: boolean): string {
  const m: Record<string, [string, string]> = {
    migration_missing: [
      "جدول اللغات غير موجود بعد: يلزم تطبيق migration 0095 على الخادم. المتجر يعمل الآن بالإنجليزية (افتراضية) والعربية.",
      "The languages table doesn't exist yet: apply migration 0095 on the server. The store runs on English (default) and Arabic meanwhile.",
    ],
    not_configured: ["قاعدة البيانات غير متصلة.", "The database is not configured."],
    bad_language: ["كود اللغة غير صالح (مثال: fr أو pt-br).", "Invalid language code (e.g. fr or pt-br)."],
    exists: ["اللغة مضافة بالفعل.", "That language is already added."],
    not_found: ["اللغة غير موجودة.", "Language not found."],
    default_stays_published: ["يجب أن تبقى اللغة الافتراضية منشورة.", "The default language must stay published."],
    publish_first: ["يلزم نشر اللغة قبل تعيينها كافتراضية.", "Publish the language before making it the default."],
    default_stays: ["لا يمكن حذف اللغة الافتراضية.", "The default language can't be removed."],
  };
  return m[e] ? m[e][ar ? 0 : 1] : e;
}

export default function LanguagesPage() {
  const { lang } = useI18n();
  const ar = lang === "ar";
  const [view, setView] = useState<LanguagesView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [code, setCode] = useState("");

  const load = useCallback(async () => {
    const r = await getLanguages();
    if (r.ok) setView(r.data);
    else setError(r.error);
  }, []);
  useEffect(() => {
    load();
  }, [load]);

  const run = async (fn: () => Promise<{ ok: boolean; error?: string }>) => {
    setBusy(true);
    setError(null);
    const r = await fn();
    if (!r.ok) setError(r.error ?? "error");
    await load();
    setBusy(false);
  };

  const used = new Set(view?.rows.map((r) => r.code) ?? []);
  const known = (view?.known ?? []).filter((k) => !used.has(k.code));

  return (
    <div>
      <PageHeader
        title={ar ? "اللغات" : "Languages"}
        subtitle={
          ar
            ? "اللغات التي يظهر بها المتجر. تُضاف اللغة الجديدة غير منشورة، لتُترجَم أولاً ثم تُنشَر."
            : "The languages your store shows. A new language starts unpublished, so you can translate it first, then publish it."
        }
        actions={
          <Link href="/online-store/translate" className="btn-outline">
            {ar ? "الترجمة والتكييف" : "Translate & Adapt"}
          </Link>
        }
      />
      {error && <Card className="mb-4 p-4 text-sm text-red-700">{errorText(error, ar)}</Card>}
      {view && !view.fromTable && <Card className="mb-4 p-4 text-sm text-amber-800">{errorText("migration_missing", ar)}</Card>}
      {!view && !error && <Card className="p-6 text-sm text-ink-soft">{ar ? "جارٍ التحميل…" : "Loading…"}</Card>}
      {view && (
        <Card className="p-0">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-line text-start text-xs text-ink-muted">
                <th className="px-4 py-2 text-start">{ar ? "اللغة" : "Language"}</th>
                <th className="px-4 py-2 text-start">{ar ? "الحالة" : "Status"}</th>
                <th className="px-4 py-2 text-end" />
              </tr>
            </thead>
            <tbody>
              {view.rows.map((l) => (
                <tr key={l.code} className="border-b border-line last:border-0">
                  <td className="px-4 py-3">
                    <div className="font-medium text-ink">
                      {ar ? l.endonym : l.name} <span className="text-xs text-ink-muted">({l.code})</span>
                    </div>
                  </td>
                  <td className="px-4 py-3">
                    <div className="flex flex-wrap gap-1">
                      {l.is_default && <Badge className="bg-brand-50 text-brand-700">{ar ? "افتراضية" : "Default"}</Badge>}
                      {l.published ? (
                        <Badge className="bg-emerald-50 text-emerald-700">{ar ? "منشورة" : "Published"}</Badge>
                      ) : (
                        <Badge className="bg-slate-100 text-ink-muted">{ar ? "غير منشورة" : "Unpublished"}</Badge>
                      )}
                    </div>
                  </td>
                  <td className="px-4 py-3">
                    {view.fromTable && (
                      <div className="flex flex-wrap justify-end gap-2">
                        {!l.is_default && (
                          <button className="btn-outline h-8 px-3 text-xs" disabled={busy} onClick={() => run(() => setLanguagePublished(l.code, !l.published))}>
                            {l.published ? (ar ? "إخفاء" : "Unpublish") : ar ? "نشر" : "Publish"}
                          </button>
                        )}
                        {!l.is_default && l.published && (
                          <button className="btn-outline h-8 px-3 text-xs" disabled={busy} onClick={() => run(() => setDefaultLanguage(l.code))}>
                            {ar ? "تعيين كافتراضية" : "Make default"}
                          </button>
                        )}
                        {!l.is_default && (
                          <button
                            className="btn-ghost h-8 px-3 text-xs text-red-700"
                            disabled={busy}
                            onClick={() => {
                              if (confirm(ar ? `حذف ${l.endonym}؟ تبقى ترجماتها محفوظة عند إضافتها مرة أخرى.` : `Remove ${l.name}? Its translations are kept if you add it back.`))
                                run(() => removeLanguage(l.code));
                            }}
                          >
                            {ar ? "حذف" : "Remove"}
                          </button>
                        )}
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {view.fromTable && (
            <div className="flex flex-wrap items-center gap-2 border-t border-line p-4 text-sm">
              <span>{ar ? "إضافة لغة:" : "Add a language:"}</span>
              <input
                className="h-8 w-40 rounded-lg border border-line bg-surface px-2 text-sm"
                list="known-languages"
                placeholder={ar ? "fr أو pt-br" : "fr or pt-br"}
                value={code}
                disabled={busy}
                onChange={(e) => setCode(e.target.value)}
              />
              <datalist id="known-languages">
                {known.map((k) => (
                  <option key={k.code} value={k.code}>
                    {ar ? k.endonym : k.name}
                  </option>
                ))}
              </datalist>
              <button
                className="btn-primary h-8 px-3 text-xs"
                disabled={busy || !code.trim()}
                onClick={() =>
                  run(async () => {
                    const r = await addLanguage(code);
                    if (r.ok) setCode("");
                    return r;
                  })
                }
              >
                {ar ? "إضافة" : "Add"}
              </button>
            </div>
          )}
        </Card>
      )}
      {view?.fromTable && <MachineCard ar={ar} />}
      <p className="mt-4 text-xs text-ink-muted">
        {ar
          ? "العربية والعبرية والفارسية والأردية تظهر من اليمين لليسار. صفحات الدفع والحساب ما زالت بالعربية والإنجليزية فقط في هذه المرحلة."
          : "Arabic, Hebrew, Persian and Urdu show right-to-left. Checkout and account pages are still Arabic and English only in this phase."}
      </p>
    </div>
  );
}

const MODES: { id: "fallback" | "on" | "off"; ar: [string, string]; en: [string, string] }[] = [
  {
    id: "fallback",
    ar: ["احتياطية (مستحسن)", "يترجم المترجم الآلي في المتصفح النص الذي ليست له ترجمة محفوظة فقط، ولا تُمَس الترجمات المحفوظة."],
    en: ["Fallback (recommended)", "The in-browser translator only touches text that has no stored translation. Yours are left alone."],
  },
  {
    id: "on",
    ar: ["تشغيل", "يترجم المترجم الآلي كل نص ما زال بلغة القالب الأصلية، حتى ما له ترجمة محفوظة بحروف لاتينية."],
    en: ["On", "The in-browser translator works on all text still in the theme's language, stored translations included."],
  },
  {
    id: "off",
    ar: ["إيقاف", "لا ترجمة آلية في المتصفح: تظهر الترجمات المحفوظة فقط، ولا يُرسَل أي نص إلى أي خدمة."],
    en: ["Off", "No in-browser translation at all: only stored translations show, and no text is sent anywhere."],
  },
];

function MachineCard({ ar }: { ar: boolean }) {
  const [view, setView] = useState<MachineView | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    const r = await getMachineTranslation();
    if (r.ok) setView(r.data);
    else setError(r.error);
  }, []);
  useEffect(() => {
    load();
  }, [load]);
  const choose = async (mode: string) => {
    setBusy(true);
    setError(null);
    const r = await setMachineTranslation(mode);
    if (!r.ok) setError(r.error);
    await load();
    setBusy(false);
  };
  return (
    <Card className="mt-6 p-4">
      <div className="text-sm font-semibold text-ink">{ar ? "الترجمة الآلية في المتجر" : "Machine translation on the store"}</div>
      <p className="mt-1 text-xs text-ink-muted">
        {ar
          ? "عند اختيار لغة في المتجر، يمكن ترجمة النص الذي ليست له ترجمة محفوظة آلياً في المتصفح (العربية فقط حالياً)."
          : "When a shopper picks a language, text with no stored translation can be machine-translated in the browser (Arabic only for now)."}
      </p>
      {error && <div className="mt-2 text-xs text-red-700">{errorText(error, ar)}</div>}
      <div className="mt-3 space-y-2">
        {MODES.map((m) => (
          <label key={m.id} className="flex cursor-pointer items-start gap-2 text-sm">
            <input
              type="radio"
              name="machine-mode"
              className="mt-1"
              checked={view?.mode === m.id}
              disabled={busy || !view}
              onChange={() => choose(m.id)}
            />
            <span>
              <span className="font-medium text-ink">{ar ? m.ar[0] : m.en[0]}</span>
              <span className="block text-xs text-ink-muted">{ar ? m.ar[1] : m.en[1]}</span>
            </span>
          </label>
        ))}
      </div>
      {view && view.coverage.length > 0 && (
        <div className="mt-4 border-t border-line pt-3">
          <div className="mb-2 text-xs font-semibold text-ink-muted">{ar ? "تغطية ترجمة القالب" : "Theme translation coverage"}</div>
          <div className="space-y-1.5">
            {view.coverage.map((c) => (
              <div key={c.code} className="flex items-center gap-2 text-xs">
                <span className="w-24 shrink-0">{ar ? c.endonym : c.name}</span>
                <div className="h-1.5 flex-1 overflow-hidden rounded bg-slate-100">
                  <div className="h-1.5 bg-emerald-500" style={{ width: `${c.pct}%` }} />
                </div>
                <span className="w-28 shrink-0 text-end tabular-nums text-ink-muted">
                  {c.pct}% ({c.translated}/{c.total})
                </span>
              </div>
            ))}
          </div>
          <Link href="/online-store/translate" className="mt-2 inline-block text-xs text-brand-600 hover:underline">
            {ar ? "متابعة الترجمة ←" : "Continue translating →"}
          </Link>
        </div>
      )}
    </Card>
  );
}
