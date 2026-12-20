"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useI18n } from "@/lib/i18n";
import { SettingsShell } from "@/components/settings-shell";
import { SettingsForm } from "@/components/settings-form";
import { Badge, Card } from "@/components/ui";
import { PLACEHOLDERS, isRtlLanguage, type OrderEvent, type Template } from "@/lib/order-notifications";
import { getNotificationsView, previewNotification, resetNotificationTemplate, saveNotificationTemplate, type NotificationsView } from "./actions";

const LANG_NAME: Record<string, [string, string]> = { ar: ["العربية", "Arabic"], en: ["الإنجليزية", "English"], fr: ["الفرنسية", "French"], de: ["الألمانية", "German"], es: ["الإسبانية", "Spanish"], tr: ["التركية", "Turkish"] };
const langName = (code: string, ar: boolean) => LANG_NAME[code.split("-")[0]]?.[ar ? 0 : 1] ?? code;

function errorText(e: string, ar: boolean): string {
  if (e === "empty") return ar ? "الموضوع ونص الرسالة مطلوبان." : "Subject and message are both required.";
  if (e.startsWith("unknown_placeholder:"))
    return ar ? `متغير غير معروف: ${e.split(":")[1]}. المتغيرات المتاحة مذكورة أسفل النص.` : `Unknown placeholder: ${e.split(":")[1]}. The available ones are listed under the text.`;
  if (e === "rejected_placeholders")
    return ar ? "يلزم أن تحتوي الترجمة على المتغيرات {{ … }} نفسها الموجودة في نص اللغة الافتراضية." : "A translation needs the same {{ placeholders }} as the default language's text.";
  if (e === "rejected_length") return ar ? "النص أطول من المسموح." : "The text is too long.";
  if (e === "not_configured") return ar ? "قاعدة البيانات غير متصلة." : "The database isn't connected.";
  return e;
}

/**
 * Settings → Notifications: the switches (which messages go out, and whether
 * they go out automatically) and the text of each customer message about an
 * order, per store language. Each message is sent in the order's language.
 */
export default function NotificationsSettingsPage() {
  const { lang } = useI18n();
  const ar = lang === "ar";
  const [view, setView] = useState<NotificationsView | null>(null);
  const [language, setLanguage] = useState<string | undefined>(undefined);
  const [event, setEvent] = useState<OrderEvent>("order_confirmation");
  const [draft, setDraft] = useState<Template | null>(null);
  const [preview, setPreview] = useState<{ subject: string; html: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async (l?: string) => {
    const r = await getNotificationsView(l);
    if (!r.ok) return setError(r.error);
    setView(r.data);
    setLanguage(r.data.language);
  }, []);
  useEffect(() => {
    load();
  }, [load]);

  const current = view?.templates.find((t) => t.event === event) ?? null;
  useEffect(() => {
    setDraft(current ? { ...current.template } : null);
    setPreview(null);
  }, [current]);

  const dirty = Boolean(current && draft && (draft.subject !== current.template.subject || draft.message !== current.template.message));
  const dir = language && isRtlLanguage(language) ? "rtl" : "ltr";

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await fn();
    } finally {
      setBusy(false);
    }
  };

  const save = () =>
    run(async () => {
      if (!draft || !language) return;
      const r = await saveNotificationTemplate(event, language, draft);
      if (!r.ok) return setError(errorText(r.error, ar));
      await load(language);
      setNotice(ar ? "تم الحفظ." : "Saved.");
    });

  const reset = () =>
    run(async () => {
      if (!language) return;
      if (!window.confirm(ar ? "سيُستبدل النص الحالي بالنص الافتراضي. متابعة؟" : "The current text is replaced with the built-in text. Continue?")) return;
      const r = await resetNotificationTemplate(event, language);
      if (!r.ok) return setError(errorText(r.error, ar));
      await load(language);
      setNotice(ar ? "تمت استعادة النص الافتراضي." : "Back to the built-in text.");
    });

  const showPreview = () =>
    run(async () => {
      if (!language) return;
      const r = await previewNotification(event, language, draft);
      if (!r.ok) return setError(errorText(r.error, ar));
      setPreview({ subject: r.data.subject, html: r.data.html });
    });

  const originBadge = (o: string) =>
    o === "store"
      ? { cls: "bg-emerald-50 text-emerald-700", t: ar ? "نص المتجر" : "Store's text" }
      : o === "translation"
        ? { cls: "bg-sky-50 text-sky-700", t: ar ? "ترجمة" : "Translation" }
        : { cls: "bg-slate-100 text-ink-muted", t: ar ? "النص الافتراضي" : "Built-in text" };

  return (
    <SettingsShell>
      <div className="space-y-4">
        <SettingsForm sectionKey="notifications" />
        <Card className="p-4" id="templates">
          <div className="mb-3 flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold text-ink">{ar ? "نصوص رسائل الطلبات" : "Order message templates"}</h2>
              <p className="mt-1 max-w-2xl text-sm text-ink-muted">
                {ar
                  ? "تُرسل كل رسالة بلغة الطلب. عند غياب نص بلغة الطلب يُستخدم نص اللغة الافتراضية. الترجمات متاحة أيضاً في «ترجمة المتجر» ← الإشعارات."
                  : "Each message is sent in the order's language; with no text in that language, the default language's text is used. Translations are also in Translate & Adapt → Notifications."}
              </p>
            </div>
            <Link href="/online-store/translate?type=notifications" className="btn-outline h-9 px-3 text-sm">
              {ar ? "الترجمة" : "Translate"}
            </Link>
          </div>
          {error && <div className="mb-3 rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm text-rose-800">{error}</div>}
          {notice && <div className="mb-3 rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-800">{notice}</div>}
          {!view ? (
            !error && <div className="text-sm text-ink-muted">{ar ? "جارٍ التحميل…" : "Loading…"}</div>
          ) : (
            <div className="grid gap-4 lg:grid-cols-[220px_1fr]">
              <div className="space-y-3">
                <label className="block text-xs font-medium text-ink-muted">
                  {ar ? "اللغة" : "Language"}
                  <select
                    className="mt-1 h-9 w-full rounded-lg border border-line bg-surface px-2 text-sm"
                    value={language}
                    data-testid="notification-language"
                    onChange={(e) => {
                      setLanguage(e.target.value);
                      load(e.target.value);
                    }}
                  >
                    {view.languages.map((l) => (
                      <option key={l.code} value={l.code}>
                        {langName(l.code, ar)}
                        {l.primary ? (ar ? " (الافتراضية)" : " (default)") : ""}
                      </option>
                    ))}
                  </select>
                </label>
                <ul className="space-y-1" data-testid="notification-events">
                  {view.templates.map((t) => {
                    const b = originBadge(t.origin);
                    return (
                      <li key={t.event}>
                        <button
                          className={`w-full rounded-lg px-2 py-1.5 text-start text-sm ${t.event === event ? "bg-slate-100 font-medium text-ink" : "text-ink-muted hover:bg-slate-50"}`}
                          onClick={() => setEvent(t.event)}
                        >
                          <span className="block">{ar ? t.label.ar : t.label.en}</span>
                          <Badge className={`mt-0.5 ${b.cls}`}>{b.t}</Badge>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </div>
              {draft && current && (
                <div className="space-y-3">
                  <label className="block text-xs font-medium text-ink-muted">
                    {ar ? "الموضوع" : "Subject"}
                    <input
                      className="mt-1 h-9 w-full rounded-lg border border-line bg-surface px-2 text-sm"
                      dir={dir}
                      value={draft.subject}
                      data-testid="notification-subject"
                      onChange={(e) => setDraft({ ...draft, subject: e.target.value })}
                    />
                  </label>
                  <label className="block text-xs font-medium text-ink-muted">
                    {ar ? "نص الرسالة" : "Message"}
                    <textarea
                      className="mt-1 w-full rounded-lg border border-line bg-surface p-2 text-sm leading-6"
                      rows={12}
                      dir={dir}
                      value={draft.message}
                      data-testid="notification-message"
                      onChange={(e) => setDraft({ ...draft, message: e.target.value })}
                    />
                  </label>
                  <div className="text-[11px] text-ink-muted" dir="ltr">
                    {PLACEHOLDERS.map((p) => `{{ ${p} }}`).join("  ")}
                  </div>
                  <p className="text-[11px] text-ink-muted">
                    {ar ? "السطر الذي يحتوي على متغير فارغ (مثل رقم التتبع) لا يظهر في الرسالة." : "A line whose placeholder is empty (a tracking number, say) is left out of the message."}
                  </p>
                  <div className="flex flex-wrap gap-2">
                    <button className="btn-primary h-9 px-4 text-sm" disabled={busy || !dirty} onClick={save}>
                      {busy ? (ar ? "جارٍ الحفظ…" : "Saving…") : ar ? "حفظ" : "Save"}
                    </button>
                    <button className="btn-outline h-9 px-3 text-sm" disabled={busy} onClick={showPreview} data-testid="notification-preview-btn">
                      {ar ? "معاينة" : "Preview"}
                    </button>
                    <button className="btn-ghost h-9 px-3 text-sm" disabled={busy} onClick={reset}>
                      {ar ? "استعادة النص الافتراضي" : "Reset to built-in text"}
                    </button>
                  </div>
                  {preview && (
                    <div className="rounded-lg border border-line" data-testid="notification-preview">
                      <div className="border-b border-line px-3 py-2 text-sm" dir={dir}>
                        <span className="text-ink-muted">{ar ? "الموضوع: " : "Subject: "}</span>
                        <span className="font-medium text-ink">{preview.subject}</span>
                      </div>
                      <iframe title={ar ? "معاينة الرسالة" : "Message preview"} className="h-[520px] w-full rounded-b-lg bg-white" sandbox="" srcDoc={preview.html} />
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </Card>
      </div>
    </SettingsShell>
  );
}
