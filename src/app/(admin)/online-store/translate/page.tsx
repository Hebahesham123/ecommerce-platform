"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useI18n } from "@/lib/i18n";
import { PageHeader } from "@/components/page-header";
import { Badge, Card } from "@/components/ui";
import type { StringFilter, StringItem } from "@/lib/theme-i18n";
import {
  approveThemeStrings,
  estimateThemeAuto,
  getTranslateOverview,
  listThemeStrings,
  rescanCurrentTheme,
  runThemeAuto,
  saveThemeCap,
  saveThemeString,
  setThemeLineage,
  type AutoEstimate,
  type AutoPick,
  type StringPage,
  type TranslateOverview,
} from "./actions";

const PAGE = 50;

function errorText(e: string, ar: boolean): string {
  const m: Record<string, [string, string]> = {
    migration_missing: [
      "جداول الترجمة غير موجودة بعد: طبّقي migrations 0095 و0096 على الخادم. المتجر يعمل كما هو حتى ذلك الحين.",
      "The translation tables don't exist yet: apply migrations 0095 and 0096 on the server. The store works as before until then.",
    ],
    not_configured: ["قاعدة البيانات غير متصلة.", "The database is not configured."],
    no_theme: ["لا يوجد قالب منشور.", "No published theme."],
    not_liquid: ["القالب المنشور ليس قالب Liquid.", "The published theme isn't a Liquid theme."],
    not_scanned: ["القالب لم يُفحص بعد: اضغطي «إعادة فحص القالب».", "The theme hasn't been scanned yet: press “Re-scan theme”."],
    cap_reached: ["وصل للحد اليومي للترجمة الآلية.", "Today's auto-translate cap is reached."],
    bad_cap: ["الحد اليومي لازم يكون رقم من 1 لـ 20000.", "The daily cap must be a number from 1 to 20000."],
    bad_lineage: ["اسم القالب الأصلي غير صالح.", "Invalid theme family name."],
    bad_language: ["لغة غير صالحة.", "Invalid language."],
    not_found: ["النص غير موجود.", "Text not found."],
    rejected_empty: ["الترجمة فاضية.", "The translation is empty."],
    rejected_placeholders: [
      "مرفوضة: لازم تفضل المتغيرات زي {{ count }} زي ما هي.",
      "Rejected: placeholders like {{ count }} must stay exactly as they are.",
    ],
    rejected_html: ["مرفوضة: لازم تفضل وسوم HTML زي ما هي.", "Rejected: the HTML tags must stay as they are."],
    rejected_length: ["مرفوضة: الترجمة أطول بكثير من النص الأصلي.", "Rejected: much longer than the original."],
  };
  return m[e] ? m[e][ar ? 0 : 1] : e;
}

const reasonText = (r: string, ar: boolean) =>
  errorText(`rejected_${r}`, ar) !== `rejected_${r}` ? errorText(`rejected_${r}`, ar) : r === "no_answer" ? (ar ? "لا رد من الذكاء الاصطناعي" : "no AI answer") : r;

const STATUS: Record<StringItem["status"], { ar: string; en: string; cls: string }> = {
  missing: { ar: "ناقصة", en: "Missing", cls: "bg-red-50 text-red-700" },
  outdated: { ar: "قديمة", en: "Outdated", cls: "bg-amber-50 text-amber-800" },
  machine: { ar: "آلية - لم تُراجع", en: "Machine, not reviewed", cls: "bg-sky-50 text-sky-700" },
  reviewed: { ar: "تمت المراجعة", en: "Reviewed", cls: "bg-emerald-50 text-emerald-700" },
};

const FILTERS: { id: StringFilter; ar: string; en: string }[] = [
  { id: "all", ar: "الكل", en: "All" },
  { id: "missing", ar: "ناقصة", en: "Missing" },
  { id: "outdated", ar: "قديمة", en: "Outdated" },
  { id: "machine", ar: "آلية", en: "Machine" },
  { id: "reviewed", ar: "تمت المراجعة", en: "Reviewed" },
  { id: "translated", ar: "مترجمة", en: "Translated" },
];

type Rejected = { id: string; field: string; reason: string; value?: string };

export default function TranslateAdaptPage() {
  const { lang } = useI18n();
  const ar = lang === "ar";
  const [ov, setOv] = useState<TranslateOverview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [locale, setLocale] = useState<string>("");
  const [filter, setFilter] = useState<StringFilter>("all");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState<StringPage | null>(null);
  const [offset, setOffset] = useState(0);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [estimate, setEstimate] = useState<{ pick: AutoPick; e: AutoEstimate } | null>(null);
  const [progress, setProgress] = useState<string | null>(null);
  const [rejected, setRejected] = useState<Rejected[]>([]);
  const [cap, setCap] = useState("");
  const [lineage, setLineage] = useState("");
  const stop = useRef(false);

  const loadOverview = useCallback(async () => {
    const r = await getTranslateOverview();
    if (!r.ok) return setError(r.error);
    setOv(r.data);
    setCap(String(r.data.cap.daily_cap));
    setLocale((cur) => cur || r.data.targets[0]?.code || "");
  }, []);

  const loadList = useCallback(async () => {
    if (!locale || !ov?.migration || !ov.theme?.lineage) return setPage(null);
    const r = await listThemeStrings(locale, filter, search, offset, PAGE);
    if (r.ok) setPage(r.data);
    else setError(r.error);
  }, [locale, filter, search, offset, ov]);

  useEffect(() => {
    loadOverview();
  }, [loadOverview]);
  useEffect(() => {
    const id = setTimeout(loadList, 250);
    return () => clearTimeout(id);
  }, [loadList]);

  const refresh = async () => {
    await Promise.all([loadOverview(), loadList()]);
  };

  const act = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    setNote(null);
    try {
      await fn();
    } finally {
      setBusy(false);
    }
  };

  const rescan = () =>
    act(async () => {
      const r = await rescanCurrentTheme();
      if (!r.ok) return setError(r.error);
      setNote(
        ar
          ? `تم الفحص: ${r.data.total} نص (${r.data.added} جديد، ${r.data.changed} اتغيّر، ${r.data.removed} اتشال).`
          : `Scanned: ${r.data.total} texts (${r.data.added} new, ${r.data.changed} changed, ${r.data.removed} gone).`,
      );
      await refresh();
    });

  const confirmLineage = () =>
    act(async () => {
      const r = await setThemeLineage(lineage);
      if (!r.ok) return setError(r.error);
      setNote(ar ? `القالب مربوط الآن بـ «${r.data.lineage}».` : `The theme now belongs to “${r.data.lineage}”.`);
      setLineage("");
      await refresh();
    });

  const save = (item: StringItem) =>
    act(async () => {
      const r = await saveThemeString(locale, item.id, draft);
      if (!r.ok) return setError(r.error);
      setEditing(null);
      await refresh();
    });

  const approve = (ids: string[]) =>
    act(async () => {
      const r = await approveThemeStrings(locale, ids);
      if (!r.ok) return setError(r.error);
      setNote(ar ? `تمت مراجعة ${r.data.approved}.` : `${r.data.approved} approved.`);
      setSelected(new Set());
      await refresh();
    });

  const askEstimate = (pick: AutoPick) =>
    act(async () => {
      const r = await estimateThemeAuto(locale, pick);
      if (!r.ok) return setError(r.error);
      setEstimate({ pick, e: r.data });
    });

  const runAuto = async (pick: AutoPick) => {
    setEstimate(null);
    setBusy(true);
    setError(null);
    setRejected([]);
    stop.current = false;
    let total = 0;
    const bad: Rejected[] = [];
    try {
      // One round per request; stop when nothing is left, nothing moved, or the cap is used.
      for (let round = 0; round < 500 && !stop.current; round++) {
        const r = await runThemeAuto(locale, pick);
        if (!r.ok) {
          setError(r.error);
          break;
        }
        total += r.data.translated;
        bad.push(...r.data.rejected);
        setRejected([...bad]);
        setProgress(ar ? `تُرجم ${total}، متبقي ${r.data.remaining}…` : `${total} translated, ${r.data.remaining} left…`);
        if (!r.data.remaining || !r.data.translated || r.data.capLeft <= 0) {
          if (r.data.aiOff && r.data.remaining)
            setNote(ar ? "الذكاء الاصطناعي غير مفعّل: اتترجم من الذاكرة بس." : "AI is off: only the translation memory was used.");
          else if (r.data.capLeft <= 0 && r.data.remaining) setError("cap_reached");
          break;
        }
      }
    } finally {
      setProgress(ar ? `خلصت: تُرجم ${total}.` : `Done: ${total} translated.`);
      setBusy(false);
      await refresh();
    }
  };

  const target = ov?.targets.find((t) => t.code === locale);
  const prog = page?.progress ?? target?.progress ?? null;
  const items = page?.items ?? [];
  const selIds = [...selected];

  return (
    <div>
      <PageHeader
        title={ar ? "الترجمة والتكييف" : "Translate & Adapt"}
        subtitle={
          ar
            ? "ترجمي نصوص القالب لكل لغة في المتجر. الترجمة الآلية تمر على ذاكرة الترجمة أولاً، ولا تكتب فوق تعديل يدوي."
            : "Translate the theme's text into every store language. Auto-translate checks the translation memory first and never overwrites a hand edit."
        }
        actions={
          <>
            <Link href="/settings/languages" className="btn-outline">
              {ar ? "اللغات" : "Languages"}
            </Link>
            <button className="btn-outline" disabled={busy || !ov?.migration} onClick={rescan}>
              {ar ? "إعادة فحص القالب" : "Re-scan theme"}
            </button>
          </>
        }
      />
      {error && <Card className="mb-4 p-4 text-sm text-red-700">{errorText(error, ar)}</Card>}
      {note && <Card className="mb-4 p-4 text-sm text-emerald-800">{note}</Card>}
      {ov && !ov.migration && <Card className="mb-4 p-4 text-sm text-amber-800">{errorText("migration_missing", ar)}</Card>}
      {ov && !ov.ai.enabled && (
        <Card className="mb-4 p-4 text-sm text-amber-800">
          {ar
            ? "الذكاء الاصطناعي غير مفعّل: الترجمة الآلية هتستخدم ذاكرة الترجمة بس. التعديل اليدوي شغّال."
            : "AI is off: auto-translate will only use the translation memory. Manual editing works."}
        </Card>
      )}
      {!ov && !error && <Card className="p-6 text-sm text-ink-soft">{ar ? "جارٍ التحميل…" : "Loading…"}</Card>}

      {ov && (
        <div className="space-y-6">
          {/* The theme and its family */}
          <Card className="p-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="text-sm font-semibold text-ink">{ov.theme ? ov.theme.name : errorText("no_theme", ar)}</div>
                {ov.theme && (
                  <div className="mt-1 text-xs text-ink-muted">
                    {ar ? "عائلة القالب: " : "Theme family: "}
                    <b>{ov.theme.lineage ?? (ar ? "لم يُفحص بعد" : "not scanned yet")}</b>
                    {" · "}
                    {ar ? "لغة القالب الأصلية: " : "Source language: "}
                    {ov.theme.sourceLanguage}
                  </div>
                )}
              </div>
              {ov.theme && ov.migration && (
                <div className="flex flex-wrap items-center gap-2 text-sm">
                  <span>{ar ? "ده إصدار جديد من:" : "This is a new version of:"}</span>
                  <select
                    className="h-8 rounded-lg border border-line bg-surface px-2 text-sm"
                    value={lineage}
                    disabled={busy}
                    onChange={(e) => setLineage(e.target.value)}
                  >
                    <option value="">{ar ? "اختاري…" : "Choose…"}</option>
                    {[...new Set([...ov.lineages, ov.theme.suggested])]
                      .filter((l) => l !== ov.theme?.lineage)
                      .map((l) => (
                        <option key={l} value={l}>
                          {l}
                        </option>
                      ))}
                  </select>
                  <button className="btn-outline h-8 px-3 text-xs" disabled={busy || !lineage} onClick={confirmLineage}>
                    {ar ? "تأكيد" : "Confirm"}
                  </button>
                </div>
              )}
            </div>
          </Card>

          {/* Language and resource types */}
          <Card className="p-4">
            <div className="mb-3 flex flex-wrap items-center gap-2 text-sm">
              <span>{ar ? "اللغة:" : "Language:"}</span>
              <select
                className="h-8 rounded-lg border border-line bg-surface px-2 text-sm"
                value={locale}
                disabled={busy}
                onChange={(e) => {
                  setLocale(e.target.value);
                  setOffset(0);
                  setSelected(new Set());
                }}
              >
                {ov.targets.map((t) => (
                  <option key={t.code} value={t.code}>
                    {ar ? t.endonym : t.name} ({t.code}){t.published ? "" : ar ? " - غير منشورة" : " - unpublished"}
                  </option>
                ))}
              </select>
            </div>
            <div className="grid gap-3 md:grid-cols-3">
              <div className="rounded-lg border border-line p-3">
                <div className="text-sm font-semibold text-ink">{ar ? "محتوى القالب" : "Theme content"}</div>
                {prog ? (
                  <>
                    <div className="mt-2 h-2 overflow-hidden rounded bg-slate-100">
                      <div className="h-2 bg-emerald-500" style={{ width: `${prog.total ? Math.round((prog.translated / prog.total) * 100) : 0}%` }} />
                    </div>
                    <div className="mt-2 text-xs text-ink-muted">
                      {ar
                        ? `${prog.translated} من ${prog.total} مترجمة · ${prog.missing} ناقصة · ${prog.outdated} قديمة · ${prog.machine} آلية لم تُراجع`
                        : `${prog.translated} of ${prog.total} translated · ${prog.missing} missing · ${prog.outdated} outdated · ${prog.machine} machine, not reviewed`}
                    </div>
                  </>
                ) : (
                  <div className="mt-2 text-xs text-ink-muted">{ar ? "لا توجد بيانات بعد." : "No data yet."}</div>
                )}
              </div>
              <Link href="/products/translations" className="rounded-lg border border-line p-3 hover:bg-slate-50">
                <div className="text-sm font-semibold text-ink">{ar ? "المنتجات" : "Products"}</div>
                <div className="mt-2 text-xs text-ink-muted">{ar ? "تُدار من صفحة الترجمات ←" : "Managed on the Translations page →"}</div>
              </Link>
              <Link href="/products/translations" className="rounded-lg border border-line p-3 hover:bg-slate-50">
                <div className="text-sm font-semibold text-ink">{ar ? "المجموعات" : "Collections"}</div>
                <div className="mt-2 text-xs text-ink-muted">{ar ? "تُدار من صفحة الترجمات ←" : "Managed on the Translations page →"}</div>
              </Link>
            </div>
          </Card>

          {/* Auto-translate and the cap */}
          {ov.migration && ov.theme?.lineage && locale && (
            <Card className="p-4">
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <button className="btn-primary" disabled={busy || !prog?.missing} onClick={() => askEstimate({ missing: true })}>
                  {ar ? "ترجمة كل الناقص آلياً" : "Auto-translate all missing"}
                </button>
                <button className="btn-outline" disabled={busy || !selIds.length} onClick={() => askEstimate({ ids: selIds })}>
                  {ar ? `ترجمة المحدد آلياً (${selIds.length})` : `Auto-translate selected (${selIds.length})`}
                </button>
                <button className="btn-outline" disabled={busy || !selIds.length} onClick={() => approve(selIds)}>
                  {ar ? `اعتماد المحدد (${selIds.length})` : `Approve selected (${selIds.length})`}
                </button>
                {busy && progress && (
                  <button className="btn-outline text-red-700" onClick={() => (stop.current = true)}>
                    {ar ? "إيقاف" : "Stop"}
                  </button>
                )}
                <span className="ms-auto flex items-center gap-2">
                  <span>{ar ? "الحد اليومي (نصوص):" : "Daily cap (texts):"}</span>
                  <input
                    className="h-8 w-24 rounded-lg border border-line bg-surface px-2 text-sm"
                    type="number"
                    min={1}
                    max={ov.cap.max}
                    value={cap}
                    disabled={busy}
                    onChange={(e) => setCap(e.target.value)}
                  />
                  <button
                    className="btn-outline h-8 px-3 text-xs"
                    disabled={busy || cap === String(ov.cap.daily_cap)}
                    onClick={() =>
                      act(async () => {
                        const r = await saveThemeCap(Number(cap));
                        if (!r.ok) return setError(r.error);
                        await loadOverview();
                      })
                    }
                  >
                    {ar ? "حفظ" : "Save"}
                  </button>
                  <span className="text-xs text-ink-muted">
                    {ar ? `استُخدم اليوم ${ov.cap.usedToday}` : `${ov.cap.usedToday} used today`}
                  </span>
                </span>
              </div>
              {progress && <div className="mt-2 text-xs text-ink-muted">{progress}</div>}

              {estimate && (
                <div className="mt-3 rounded-lg border border-brand-200 bg-brand-50 p-3 text-sm">
                  <div className="font-semibold">{ar ? "قبل التشغيل" : "Before running"}</div>
                  <ul className="mt-1 list-disc ps-5 text-xs">
                    <li>{ar ? `${estimate.e.strings} نص، ${estimate.e.words} كلمة` : `${estimate.e.strings} texts, ${estimate.e.words} words`}</li>
                    <li>{ar ? `${estimate.e.fromMemory} من ذاكرة الترجمة (مجاناً)` : `${estimate.e.fromMemory} from the translation memory (free)`}</li>
                    <li>
                      {ar
                        ? `${estimate.e.toAi} للذكاء الاصطناعي في ${estimate.e.requests} طلب، التكلفة التقريبية $${estimate.e.usd.toFixed(4)} (${estimate.e.provider})`
                        : `${estimate.e.toAi} to the AI in ${estimate.e.requests} request(s), about $${estimate.e.usd.toFixed(4)} (${estimate.e.provider})`}
                    </li>
                    <li>{ar ? `المتبقي من حد اليوم: ${estimate.e.capLeft}` : `Left in today's cap: ${estimate.e.capLeft}`}</li>
                    {!estimate.e.aiEnabled && <li className="text-amber-800">{ar ? "الذكاء الاصطناعي غير مفعّل: الذاكرة فقط." : "AI is off: memory only."}</li>}
                  </ul>
                  <div className="mt-2 flex gap-2">
                    <button className="btn-primary h-8 px-3 text-xs" disabled={busy || !estimate.e.strings} onClick={() => runAuto(estimate.pick)}>
                      {ar ? "تشغيل" : "Run"}
                    </button>
                    <button className="btn-ghost h-8 px-3 text-xs" onClick={() => setEstimate(null)}>
                      {ar ? "إلغاء" : "Cancel"}
                    </button>
                  </div>
                </div>
              )}

              {rejected.length > 0 && (
                <div className="mt-3 rounded-lg border border-red-200 bg-red-50 p-3 text-xs text-red-800">
                  <div className="mb-1 font-semibold">{ar ? `ترجمات مرفوضة (${rejected.length}) - لم يُحفظ منها شيء:` : `Rejected translations (${rejected.length}) - none were saved:`}</div>
                  <ul className="space-y-1">
                    {rejected.slice(0, 50).map((x) => (
                      <li key={x.id}>
                        <code>{x.field}</code>: {reasonText(x.reason, ar)}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </Card>
          )}

          {/* The list */}
          {ov.migration && ov.theme?.lineage && locale && (
            <Card className="p-0">
              <div className="flex flex-wrap items-center gap-2 border-b border-line p-3">
                <input
                  className="h-8 w-56 rounded-lg border border-line bg-surface px-2 text-sm"
                  placeholder={ar ? "بحث في المفتاح أو النص…" : "Search key or text…"}
                  value={search}
                  onChange={(e) => {
                    setSearch(e.target.value);
                    setOffset(0);
                  }}
                />
                {FILTERS.map((f) => (
                  <button
                    key={f.id}
                    className={`h-8 rounded-full px-3 text-xs ${filter === f.id ? "bg-ink text-white" : "border border-line"}`}
                    onClick={() => {
                      setFilter(f.id);
                      setOffset(0);
                    }}
                  >
                    {ar ? f.ar : f.en}
                  </button>
                ))}
                <span className="ms-auto text-xs text-ink-muted">{page ? (ar ? `${page.total} نتيجة` : `${page.total} results`) : ""}</span>
              </div>
              <div className="grid grid-cols-[2rem_1fr_1fr] gap-0 text-xs font-semibold text-ink-muted">
                <div className="p-2">
                  <input
                    type="checkbox"
                    aria-label={ar ? "تحديد الكل في الصفحة" : "Select all on this page"}
                    checked={items.length > 0 && items.every((i) => selected.has(i.id))}
                    onChange={(e) => {
                      const s = new Set(selected);
                      for (const i of items) e.target.checked ? s.add(i.id) : s.delete(i.id);
                      setSelected(s);
                    }}
                  />
                </div>
                <div className="p-2">{ov.theme.sourceLanguage}</div>
                <div className="p-2">{locale}</div>
              </div>
              {items.map((i) => (
                <div key={i.id} className="grid grid-cols-[2rem_1fr_1fr] gap-0 border-t border-line text-sm">
                  <div className="p-2">
                    <input
                      type="checkbox"
                      aria-label={i.field}
                      checked={selected.has(i.id)}
                      onChange={(e) => {
                        const s = new Set(selected);
                        e.target.checked ? s.add(i.id) : s.delete(i.id);
                        setSelected(s);
                      }}
                    />
                  </div>
                  <div className="min-w-0 p-2" dir="ltr">
                    <div className="truncate font-mono text-[11px] text-ink-muted">{i.field}</div>
                    <div className="whitespace-pre-wrap break-words">{i.source}</div>
                  </div>
                  <div className="min-w-0 p-2">
                    <div className="mb-1 flex flex-wrap items-center gap-1">
                      <Badge className={STATUS[i.status].cls}>{ar ? STATUS[i.status].ar : STATUS[i.status].en}</Badge>
                      {i.edited && i.value !== null && <Badge className="bg-slate-100 text-ink-muted">{ar ? "معدّلة يدوياً" : "Edited by hand"}</Badge>}
                    </div>
                    {editing === i.id ? (
                      <>
                        <textarea
                          className="w-full rounded-lg border border-line bg-surface p-2 text-sm"
                          rows={Math.min(8, Math.max(2, Math.ceil(i.source.length / 50)))}
                          value={draft}
                          dir="auto"
                          onChange={(e) => setDraft(e.target.value)}
                        />
                        <div className="mt-1 flex gap-2">
                          <button className="btn-primary h-7 px-2 text-xs" disabled={busy || !draft.trim()} onClick={() => save(i)}>
                            {ar ? "حفظ" : "Save"}
                          </button>
                          <button className="btn-ghost h-7 px-2 text-xs" onClick={() => setEditing(null)}>
                            {ar ? "إلغاء" : "Cancel"}
                          </button>
                        </div>
                      </>
                    ) : (
                      <>
                        <div className="whitespace-pre-wrap break-words" dir="auto">
                          {i.value ?? <span className="text-ink-muted">—</span>}
                        </div>
                        <div className="mt-1 flex flex-wrap gap-2">
                          <button
                            className="btn-outline h-7 px-2 text-xs"
                            disabled={busy}
                            onClick={() => {
                              setEditing(i.id);
                              setDraft(i.value ?? "");
                            }}
                          >
                            {ar ? "تعديل" : "Edit"}
                          </button>
                          {i.status === "machine" && (
                            <button className="btn-outline h-7 px-2 text-xs" disabled={busy} onClick={() => approve([i.id])}>
                              {ar ? "اعتماد" : "Approve"}
                            </button>
                          )}
                          {(i.status === "missing" || (i.status === "outdated" && !i.edited)) && (
                            <button className="btn-outline h-7 px-2 text-xs" disabled={busy} onClick={() => askEstimate({ ids: [i.id] })}>
                              {ar ? "ترجمة آلية" : "Auto-translate"}
                            </button>
                          )}
                        </div>
                      </>
                    )}
                  </div>
                </div>
              ))}
              {page && page.total > PAGE && (
                <div className="flex items-center justify-between border-t border-line p-3 text-xs">
                  <button className="btn-outline h-7 px-2 text-xs" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE))}>
                    {ar ? "السابق" : "Previous"}
                  </button>
                  <span>
                    {offset + 1}–{Math.min(offset + PAGE, page.total)} / {page.total}
                  </span>
                  <button className="btn-outline h-7 px-2 text-xs" disabled={offset + PAGE >= page.total} onClick={() => setOffset(offset + PAGE)}>
                    {ar ? "التالي" : "Next"}
                  </button>
                </div>
              )}
            </Card>
          )}
        </div>
      )}
    </div>
  );
}
