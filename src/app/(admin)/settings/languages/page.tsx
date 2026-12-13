"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useI18n } from "@/lib/i18n";
import { PageHeader } from "@/components/page-header";
import { Badge, Card } from "@/components/ui";
import { addLanguage, getLanguages, removeLanguage, setDefaultLanguage, setLanguagePublished, type LanguagesView } from "./actions";

function errorText(e: string, ar: boolean): string {
  const m: Record<string, [string, string]> = {
    migration_missing: [
      "جدول اللغات غير موجود بعد: طبّقي migration 0095 على الخادم. المتجر يعمل الآن بالإنجليزية (افتراضية) والعربية.",
      "The languages table doesn't exist yet: apply migration 0095 on the server. The store runs on English (default) and Arabic meanwhile.",
    ],
    not_configured: ["قاعدة البيانات غير متصلة.", "The database is not configured."],
    bad_language: ["كود اللغة غير صالح (مثال: fr أو pt-br).", "Invalid language code (e.g. fr or pt-br)."],
    exists: ["اللغة مضافة بالفعل.", "That language is already added."],
    not_found: ["اللغة غير موجودة.", "Language not found."],
    default_stays_published: ["اللغة الافتراضية لازم تفضل منشورة.", "The default language must stay published."],
    publish_first: ["انشري اللغة الأول قبل ما تخليها افتراضية.", "Publish the language before making it the default."],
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
            ? "اللغات التي يظهر بها المتجر. اللغة الجديدة تُضاف غير منشورة، فتترجميها أولاً ثم تنشريها."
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
                            {ar ? "اجعليها افتراضية" : "Make default"}
                          </button>
                        )}
                        {!l.is_default && (
                          <button
                            className="btn-ghost h-8 px-3 text-xs text-red-700"
                            disabled={busy}
                            onClick={() => {
                              if (confirm(ar ? `حذف ${l.endonym}؟ الترجمات تفضل محفوظة لو رجّعتيها.` : `Remove ${l.name}? Its translations are kept if you add it back.`))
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
      <p className="mt-4 text-xs text-ink-muted">
        {ar
          ? "العربية والعبرية والفارسية والأردية تظهر من اليمين لليسار. صفحات الدفع والحساب لسه بالعربي والإنجليزي بس في المرحلة دي."
          : "Arabic, Hebrew, Persian and Urdu show right-to-left. Checkout and account pages are still Arabic and English only in this phase."}
      </p>
    </div>
  );
}
