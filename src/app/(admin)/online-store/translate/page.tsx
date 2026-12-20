"use client";

import { Fragment, useCallback, useEffect, useRef, useState } from "react";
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
  type Kind,
  type StringPage,
  type TranslateOverview,
} from "./actions";
import {
  applyHardcodedText,
  previewHardcoded,
  revertHardcodedFile,
  scanHardcodedText,
  type HardApply,
  type HardPreview,
  type HardScan,
} from "./hardcoded-actions";
import { deleteGlossaryTerm, listGlossary, saveGlossaryTerm, type GlossaryTerm } from "./glossary-actions";
import { getCatalogProgress, type CatalogProgress } from "./catalog-actions";
import { CATALOG_LABEL, CatalogPanel } from "./catalog-panel";
import { CATALOG_KINDS, isCatalogKind, type CatalogKind } from "@/lib/catalog-i18n";

const PAGE = 50;

// Dashboard Arabic: neutral wording (verbal nouns on buttons), like the store's own.
function errorText(e: string, ar: boolean): string {
  const m: Record<string, [string, string]> = {
    migration_missing: [
      "جداول الترجمة غير موجودة بعد: يلزم تطبيق migrations 0095 و0096 على الخادم. المتجر يعمل كما هو حتى ذلك الحين.",
      "The translation tables don't exist yet: apply migrations 0095 and 0096 on the server. The store works as before until then.",
    ],
    not_configured: ["قاعدة البيانات غير متصلة.", "The database is not configured."],
    no_theme: ["لا يوجد قالب.", "No theme."],
    bad_kind: ["نوع غير معروف.", "Unknown type."],
    not_liquid: ["القالب المنشور ليس قالب Liquid.", "The published theme isn't a Liquid theme."],
    not_scanned: ["لم يُفحص القالب بعد: يلزم الضغط على «إعادة فحص القالب».", "The theme hasn't been scanned yet: press “Re-scan theme”."],
    cap_reached: ["تم الوصول إلى الحد اليومي للترجمة الآلية.", "Today's auto-translate cap is reached."],
    ai_off: ["الذكاء الاصطناعي غير مفعّل: يلزم تفعيله من الإعدادات.", "AI is off: turn it on in Settings."],
    bad_id: ["معرّف غير صالح.", "Invalid id."],
    describe_has_description: ["للمنتج وصف بالفعل؛ الأوصاف الموجودة لا تُستبدل.", "The product already has a description; existing descriptions are never replaced."],
    describe_described_meanwhile: ["أُضيف وصف للمنتج أثناء الكتابة؛ لم يُستبدل.", "A description was added meanwhile; it was kept."],
    describe_variants_differ: [
      "تعذّرت الكتابة: بيانات أحد المتغيرات تختلف عن المنتج (العنوان أو العلامة أو النوع أو الحالة أو الوسوم). يلزم توحيدها أولاً من «فحص نصوص المنتجات».",
      "Skipped: a variant differs from the product (title, vendor, type, status or tags). Align them first in Product text checks.",
    ],
    describe_no_answer: ["لم يُرجع الذكاء الاصطناعي وصفاً؛ لم يُحفظ شيء.", "The AI returned no description; nothing was saved."],
    describe_not_found: ["المنتج غير موجود.", "Product not found."],
    bad_cap: ["الحد اليومي رقم من 1 إلى 20000.", "The daily cap must be a number from 1 to 20000."],
    bad_lineage: ["اسم عائلة القالب غير صالح.", "Invalid theme family name."],
    bad_language: ["لغة غير صالحة.", "Invalid language."],
    not_found: ["النص غير موجود.", "Text not found."],
    exists: ["المصطلح موجود بالفعل.", "That term already exists."],
    empty: ["المصطلح والترجمة مطلوبان.", "Term and translation are required."],
    locale_unreadable: ["ملف اللغة الافتراضي للقالب غير صالح (JSON).", "The theme's default locale file isn't valid JSON."],
    bad_path: ["مسار ملف غير صالح.", "Invalid file path."],
    no_original: ["لا توجد نسخة أصلية محفوظة لهذا الملف.", "No original is kept for this file."],
    rejected_empty: ["الترجمة فارغة.", "The translation is empty."],
    rejected_placeholders: [
      "مرفوضة: يجب أن تبقى المتغيرات مثل {{ count }} كما هي.",
      "Rejected: placeholders like {{ count }} must stay exactly as they are.",
    ],
    rejected_html: ["مرفوضة: يجب أن تبقى وسوم HTML كما هي.", "Rejected: the HTML tags must stay as they are."],
    rejected_handle_taken: [
      "معرّف الرابط مستخدم لعنصر آخر بهذه اللغة؛ المطلوب معرّف مختلف.",
      "That URL handle is already used by another item in this language; a different one is needed.",
    ],
    rejected_handle_spaces: ["معرّف الرابط بلا مسافات؛ الشرطة (-) بدل المسافة.", "A URL handle has no spaces; use a hyphen (-) instead."],
    rejected_handle_uppercase: ["معرّف الرابط بأحرف صغيرة فقط.", "A URL handle is lowercase only."],
    rejected_handle_characters: [
      "معرّف الرابط: حروف وأرقام وشرطات (-) فقط، بلا تشكيل أو رموز.",
      "A URL handle has only letters, digits and hyphens (-), no diacritics or symbols.",
    ],
    rejected_handle_hyphens: ["معرّف الرابط لا يبدأ ولا ينتهي بشرطة، ولا يحوي شرطتين متتاليتين.", "A URL handle can't start or end with a hyphen or have two in a row."],
    rejected_handle_too_long: ["معرّف الرابط أطول من 120 حرفاً.", "A URL handle is at most 120 characters."],
    rejected_length: ["مرفوضة: الترجمة أطول بكثير من النص الأصلي.", "Rejected: much longer than the original."],
    rejected_gendered: [
      "مرفوضة: صيغة أمر بالمذكر؛ المطلوب صيغة محايدة (مصدر أو اسم).",
      "Rejected: a masculine command; neutral wording (a verbal noun or a noun) is required.",
    ],
  };
  return m[e] ? m[e][ar ? 0 : 1] : e;
}

const reasonText = (r: string, ar: boolean) =>
  errorText(`rejected_${r}`, ar) !== `rejected_${r}` ? errorText(`rejected_${r}`, ar) : r === "no_answer" ? (ar ? "لا رد من الذكاء الاصطناعي" : "no AI answer") : r;

const STATUS: Record<StringItem["status"], { ar: string; en: string; cls: string }> = {
  missing: { ar: "ناقصة", en: "Missing", cls: "bg-red-50 text-red-700" },
  outdated: { ar: "قديمة", en: "Outdated", cls: "bg-amber-50 text-amber-800" },
  machine: { ar: "آلية", en: "Machine", cls: "bg-sky-50 text-sky-700" },
  reviewed: { ar: "مراجَعة", en: "Reviewed", cls: "bg-emerald-50 text-emerald-700" },
};

const FILTERS: { id: StringFilter; ar: string; en: string }[] = [
  { id: "all", ar: "الكل", en: "All" },
  { id: "missing", ar: "ناقصة", en: "Missing" },
  { id: "outdated", ar: "قديمة", en: "Outdated" },
  { id: "machine", ar: "آلية", en: "Machine" },
  { id: "reviewed", ar: "مراجَعة", en: "Reviewed" },
  { id: "translated", ar: "مترجمة", en: "Translated" },
];

const KIND_LABEL: Record<Kind, { ar: string; en: string; hint: [string, string] }> = {
  keys: { ar: "محتوى القالب", en: "Theme content", hint: ["نصوص ملفات اللغة في القالب", "The theme's locale file text"] },
  settings: { ar: "إعدادات القالب", en: "Theme settings", hint: ["العناوين والنصوص المكتوبة في المخصِّص", "Headings and text typed in the customizer"] },
  menus: { ar: "القوائم", en: "Menus", hint: ["عناوين عناصر قوائم التنقل", "Navigation menu item titles"] },
  shop: { ar: "بيانات المتجر", en: "Store details", hint: ["اسم المتجر ووصفه", "The shop's name and description"] },
  policies: { ar: "السياسات", en: "Policies", hint: ["سياسات المتجر من الإعدادات ← السياسات", "The store's policies, from Settings > Policies"] },
};

type Rejected = { id: string; field: string; reason: string; value?: string };

/** Everything the hub translates: the store's catalogue, then the theme and the store's own text (Shopify's order). */
type HubKind = CatalogKind | Kind;
const HUB_KINDS: HubKind[] = [...CATALOG_KINDS, "keys", "settings", "menus", "shop", "policies"];
const isHubKind = (k: unknown): k is HubKind => HUB_KINDS.includes(k as HubKind);
type Tab = "translate" | "hardcoded" | "glossary";

export default function TranslateAdaptPage() {
  const { lang } = useI18n();
  const ar = lang === "ar";
  const [tab, setTab] = useState<Tab>("translate");
  const [ov, setOv] = useState<TranslateOverview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [locale, setLocale] = useState<string>("");
  const [lineage, setLineage] = useState("");
  // The theme picker: null = the published theme.
  const [themeId, setThemeId] = useState<string | null>(null);
  const catalogDirty = useRef(false);
  // ?type=products (the sidebar's link) opens that type.
  const [initialKind, setInitialKind] = useState<HubKind | null>(null);
  useEffect(() => {
    const t = new URLSearchParams(window.location.search).get("type");
    setInitialKind(isHubKind(t) ? t : "products");
  }, []);

  const loadOverview = useCallback(async () => {
    const r = await getTranslateOverview(themeId);
    if (!r.ok) return setError(r.error);
    setOv(r.data);
    setLocale((cur) => cur || r.data.targets[0]?.code || "");
  }, [themeId]);
  useEffect(() => {
    loadOverview();
  }, [loadOverview]);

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
      const r = await rescanCurrentTheme(ov?.theme?.id);
      if (!r.ok) return setError(r.error);
      const d = r.data;
      setNote(
        ar
          ? `تم الفحص: ${d.total} نص في ملفات اللغة (${d.added} جديد، ${d.changed} تغيّر، ${d.removed} حُذف)` +
              (d.settings ? `، ${d.settings.total} نص في الإعدادات` : "") +
              (d.store ? `، ${d.store.total} في القوائم وبيانات المتجر` : "") +
              "."
          : `Scanned: ${d.total} locale texts (${d.added} new, ${d.changed} changed, ${d.removed} gone)` +
              (d.settings ? `, ${d.settings.total} in settings` : "") +
              (d.store ? `, ${d.store.total} in menus and store details` : "") +
              ".",
      );
      await loadOverview();
    });

  const confirmLineage = () =>
    act(async () => {
      const r = await setThemeLineage(lineage, ov?.theme?.id);
      if (!r.ok) return setError(r.error);
      setNote(ar ? `القالب مرتبط الآن بعائلة «${r.data.lineage}»، ويشارك ترجماتها.` : `The theme now belongs to “${r.data.lineage}” and shares its translations.`);
      setLineage("");
      await loadOverview();
    });

  const TABS: { id: Tab; ar: string; en: string }[] = [
    { id: "translate", ar: "الترجمة", en: "Translate" },
    { id: "hardcoded", ar: "نص غير قابل للترجمة", en: "Untranslatable text" },
    { id: "glossary", ar: "المسرد", en: "Glossary" },
  ];

  return (
    <div>
      <PageHeader
        title={ar ? "الترجمة والتكييف" : "Translate & Adapt"}
        subtitle={
          ar
            ? "ترجمة نصوص القالب وإعداداته والقوائم إلى كل لغات المتجر. الترجمة الآلية تمر على ذاكرة الترجمة أولاً، ولا تكتب فوق أي تعديل يدوي."
            : "Translate the theme's text, its settings and the menus into every store language. Auto-translate checks the translation memory first and never overwrites a hand edit."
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
      {error && <Card className="mb-4 p-3 text-sm text-red-700">{errorText(error, ar)}</Card>}
      {note && <Card className="mb-4 p-3 text-sm text-emerald-800">{note}</Card>}
      {ov && !ov.migration && <Card className="mb-4 p-3 text-sm text-amber-800">{errorText("migration_missing", ar)}</Card>}
      {!ov && !error && <Card className="p-6 text-sm text-ink-soft">{ar ? "جارٍ التحميل…" : "Loading…"}</Card>}

      {ov && (
        <>
          {/* The theme and its family */}
          <Card className="mb-4 p-3">
            <div className="flex flex-wrap items-center justify-between gap-3 text-sm">
              <div>
                {ov.themes.length > 1 ? (
                  <label className="me-2 inline-flex items-center gap-2">
                    <span className="text-xs text-ink-muted">{ar ? "القالب:" : "Theme:"}</span>
                    <select
                      className="h-8 rounded-lg border border-line bg-surface px-2 text-sm font-semibold"
                      value={ov.theme?.id ?? ""}
                      disabled={busy}
                      onChange={(e) => {
                        if (catalogDirty.current && !window.confirm(ar ? "توجد تعديلات غير محفوظة. هل المتابعة دون حفظ؟" : "You have unsaved changes. Leave without saving?")) return;
                        catalogDirty.current = false;
                        setThemeId(e.target.value || null);
                      }}
                    >
                      {ov.themes.map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.name}
                          {t.published ? (ar ? " (المنشور)" : " (published)") : ar ? " (غير منشور)" : " (draft)"}
                        </option>
                      ))}
                    </select>
                  </label>
                ) : (
                  <span className="font-semibold text-ink">{ov.theme ? ov.theme.name : errorText("no_theme", ar)}</span>
                )}
                {ov.theme && (
                  <span className="ms-2 text-xs text-ink-muted">
                    {ar ? "العائلة: " : "Family: "}
                    <b>{ov.theme.lineage ?? (ar ? "لم يُفحص بعد" : "not scanned yet")}</b>
                    {" · "}
                    {ar ? "اللغة الأصلية: " : "Source language: "}
                    {ov.theme.sourceLanguage}
                  </span>
                )}
              </div>
              {ov.theme && ov.migration && (
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-xs">{ar ? "إصدار جديد من:" : "A new version of:"}</span>
                  <select className="h-8 rounded-lg border border-line bg-surface px-2 text-sm" value={lineage} disabled={busy} onChange={(e) => setLineage(e.target.value)}>
                    <option value="">{ar ? "اختيار…" : "Choose…"}</option>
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

          <div className="mb-4 flex flex-wrap gap-1 border-b border-line">
            {TABS.map((t) => (
              <button
                key={t.id}
                className={`-mb-px border-b-2 px-3 py-2 text-sm ${tab === t.id ? "border-brand-600 font-semibold text-ink" : "border-transparent text-ink-muted hover:text-ink"}`}
                onClick={() => setTab(t.id)}
              >
                {ar ? t.ar : t.en}
              </button>
            ))}
          </div>

          {tab === "translate" && initialKind && (
            <TranslateTab
              ar={ar}
              ov={ov}
              locale={locale}
              setLocale={setLocale}
              reloadOverview={loadOverview}
              setError={setError}
              setNote={setNote}
              initialKind={initialKind}
              dirtyRef={catalogDirty}
            />
          )}
          {tab === "hardcoded" && (
            <HardcodedTab ar={ar} enabled={Boolean(ov.migration && ov.theme)} themeId={ov.theme?.id ?? null} setError={setError} onApplied={loadOverview} />
          )}
          {tab === "glossary" && <GlossaryTab ar={ar} ov={ov} setError={setError} />}
        </>
      )}
    </div>
  );
}

// ============================================================================
// Translate tab
// ============================================================================

function TranslateTab({
  ar,
  ov,
  locale,
  setLocale,
  reloadOverview,
  setError,
  setNote,
  initialKind,
  dirtyRef,
}: {
  ar: boolean;
  ov: TranslateOverview;
  locale: string;
  setLocale: (l: string) => void;
  reloadOverview: () => Promise<void>;
  setError: (e: string | null) => void;
  setNote: (n: string | null) => void;
  initialKind: HubKind;
  /** Unsaved edits in an open product / collection / post. */
  dirtyRef: { current: boolean };
}) {
  const [kind, setKind] = useState<HubKind>(initialKind);
  // The theme's own text (keys / settings) is the picked theme's; the rest is the store's.
  const themeId = ov.theme?.id ?? null;
  const catalog = isCatalogKind(kind);
  const strKind: Kind = isCatalogKind(kind) ? "keys" : kind;
  const [catalogProgress, setCatalogProgress] = useState<CatalogProgress | null>(null);
  const loadCatalogProgress = useCallback(async () => {
    if (!locale || !ov.migration) return setCatalogProgress(null);
    const r = await getCatalogProgress(locale);
    if (r.ok) setCatalogProgress(r.data);
  }, [locale, ov.migration]);
  useEffect(() => {
    loadCatalogProgress();
  }, [loadCatalogProgress]);
  const onDirty = useCallback(
    (d: boolean) => {
      dirtyRef.current = d;
    },
    [dirtyRef],
  );
  /** Ask before leaving an item with unsaved edits. */
  const mayLeave = () => {
    if (!dirtyRef.current) return true;
    if (!window.confirm(ar ? "توجد تعديلات غير محفوظة. هل المتابعة دون حفظ؟" : "You have unsaved changes. Leave without saving?")) return false;
    dirtyRef.current = false;
    return true;
  };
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
  const [cap, setCap] = useState(String(ov.cap.daily_cap));
  const [busy, setBusy] = useState(false);
  const stop = useRef(false);

  const needsTheme = strKind === "keys" || strKind === "settings";
  const ready = !catalog && ov.migration && locale && (!needsTheme || ov.theme?.lineage);

  const loadList = useCallback(async () => {
    if (!ready) return setPage(null);
    const r = await listThemeStrings(locale, filter, search, offset, PAGE, strKind, themeId);
    if (r.ok) setPage(r.data);
    else setError(r.error);
  }, [locale, filter, search, offset, strKind, ready, setError, themeId]);
  useEffect(() => {
    const id = setTimeout(loadList, 250);
    return () => clearTimeout(id);
  }, [loadList]);
  useEffect(() => setCap(String(ov.cap.daily_cap)), [ov.cap.daily_cap]);

  const refresh = async () => {
    await Promise.all([reloadOverview(), loadList()]);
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

  const save = (item: StringItem) =>
    act(async () => {
      const r = await saveThemeString(locale, item.id, draft, strKind, themeId);
      if (!r.ok) return setError(r.error);
      setEditing(null);
      await refresh();
    });
  const approve = (ids: string[]) =>
    act(async () => {
      const r = await approveThemeStrings(locale, ids, strKind, themeId);
      if (!r.ok) return setError(r.error);
      setNote(ar ? `تمت مراجعة ${r.data.approved}.` : `${r.data.approved} approved.`);
      setSelected(new Set());
      await refresh();
    });
  const askEstimate = (pick: AutoPick) =>
    act(async () => {
      const r = await estimateThemeAuto(locale, pick, strKind, themeId);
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
      for (let round = 0; round < 500 && !stop.current; round++) {
        const r = await runThemeAuto(locale, pick, strKind, themeId);
        if (!r.ok) {
          setError(r.error);
          break;
        }
        total += r.data.translated;
        bad.push(...r.data.rejected);
        setRejected([...bad]);
        setProgress(ar ? `تُرجم ${total}، والمتبقي ${r.data.remaining}…` : `${total} translated, ${r.data.remaining} left…`);
        if (!r.data.remaining || !r.data.translated || r.data.capLeft <= 0) {
          if (r.data.aiOff && r.data.remaining)
            setNote(ar ? "الذكاء الاصطناعي غير مفعّل: استُخدمت ذاكرة الترجمة فقط." : "AI is off: only the translation memory was used.");
          else if (r.data.capLeft <= 0 && r.data.remaining) setError("cap_reached");
          break;
        }
      }
    } finally {
      setProgress(ar ? `انتهى: تُرجم ${total}.` : `Done: ${total} translated.`);
      setBusy(false);
      await refresh();
    }
  };

  const target = ov.targets.find((t) => t.code === locale);
  const prog = catalog ? null : (page?.progress ?? target?.kinds[strKind] ?? null);
  const items = page?.items ?? [];
  const selIds = [...selected];

  return (
    <div className="space-y-4">
      <Card className="p-3">
        <div className="mb-3 flex flex-wrap items-center gap-2 text-sm">
          <span>{ar ? "اللغة:" : "Language:"}</span>
          <select
            className="h-8 rounded-lg border border-line bg-surface px-2 text-sm"
            value={locale}
            disabled={busy}
            onChange={(e) => {
              if (!mayLeave()) return;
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
          {!ov.ai.enabled && (
            <span className="text-xs text-amber-800">
              {ar ? "الذكاء الاصطناعي غير مفعّل: الترجمة الآلية من الذاكرة فقط." : "AI is off: auto-translate uses the memory only."}
            </span>
          )}
        </div>
      </Card>

      <div className="grid gap-4 lg:grid-cols-[230px_minmax(0,1fr)]">
        {/* The resource types, each with translated / total (Shopify's left column). */}
        <nav className="space-y-1" aria-label={ar ? "أنواع المحتوى" : "Resource types"}>
          {HUB_KINDS.map((k) => {
            const isCat = isCatalogKind(k);
            const cp = isCat ? catalogProgress?.[k] : null;
            const p = isCat ? (cp ? { translated: cp.translated, total: cp.total } : null) : (target?.kinds[k as Kind] ?? null);
            const pct = p && p.total ? Math.round((p.translated / p.total) * 100) : 0;
            const name = isCat ? CATALOG_LABEL[k] : KIND_LABEL[k as Kind];
            const head = k === "keys" || k === "products";
            return (
              <Fragment key={k}>
                {head && (
                  <div className="px-1 pt-1 text-[11px] font-semibold uppercase tracking-wide text-ink-muted">
                    {k === "products" ? (ar ? "المتجر" : "Store") : ar ? "القالب والمتجر" : "Theme and store"}
                  </div>
                )}
                <button
                  className={`w-full rounded-lg border p-2 text-start ${kind === k ? "border-brand-600 bg-brand-50" : "border-line hover:bg-slate-50"}`}
                  onClick={() => {
                    if (kind === k || !mayLeave()) return;
                    setKind(k);
                    setOffset(0);
                    setSelected(new Set());
                    setEditing(null);
                    setEstimate(null);
                  }}
                  title={isCat ? undefined : ar ? KIND_LABEL[k as Kind].hint[0] : KIND_LABEL[k as Kind].hint[1]}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-ink">{ar ? name.ar : name.en}</span>
                    <span className="text-[11px] text-ink-muted">{p ? `${p.translated}/${p.total}` : "—"}</span>
                  </div>
                  <div className="mt-1 h-1.5 overflow-hidden rounded bg-slate-100">
                    <div className="h-1.5 bg-emerald-500" style={{ width: `${pct}%` }} />
                  </div>
                </button>
              </Fragment>
            );
          })}
        </nav>

        <div className="min-w-0 space-y-4">
          {catalog && locale && (
            <CatalogPanel
              ar={ar}
              kind={kind as CatalogKind}
              locale={locale}
              sourceLanguage={ov.policyLanguage}
              cap={ov.cap}
              aiEnabled={ov.ai.enabled}
              errorText={errorText}
              reasonText={reasonText}
              setError={setError}
              setNote={setNote}
              onChanged={loadCatalogProgress}
              onDirty={onDirty}
            />
          )}
          {prog && (
            <Card className="p-3 text-xs text-ink-muted">
              {ar
                ? `${prog.translated} من ${prog.total} مترجمة · ${prog.missing} ناقصة · ${prog.outdated} قديمة · ${prog.machine} آلية لم تُراجَع`
                : `${prog.translated} of ${prog.total} translated · ${prog.missing} missing · ${prog.outdated} outdated · ${prog.machine} machine, not reviewed`}
            </Card>
          )}
          {!catalog && !ready && ov.migration && needsTheme && !ov.theme?.lineage && (
            <Card className="p-3 text-sm text-amber-800">{errorText("not_scanned", ar)}</Card>
          )}

      {ready && (
        <Card className="p-3">
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <button className="btn-primary h-8 px-3 text-xs" disabled={busy || !prog?.missing} onClick={() => askEstimate({ missing: true })}>
              {ar ? "ترجمة آلية لكل الناقص" : "Auto-translate all missing"}
            </button>
            <button className="btn-outline h-8 px-3 text-xs" disabled={busy || !selIds.length} onClick={() => askEstimate({ ids: selIds })}>
              {ar ? `ترجمة آلية للمحدد (${selIds.length})` : `Auto-translate selected (${selIds.length})`}
            </button>
            <button className="btn-outline h-8 px-3 text-xs" disabled={busy || !selIds.length} onClick={() => approve(selIds)}>
              {ar ? `اعتماد المحدد (${selIds.length})` : `Approve selected (${selIds.length})`}
            </button>
            {busy && progress && (
              <button className="btn-outline h-8 px-3 text-xs text-red-700" onClick={() => (stop.current = true)}>
                {ar ? "إيقاف" : "Stop"}
              </button>
            )}
            <span className="ms-auto flex items-center gap-2 text-xs">
              <span>{ar ? "الحد اليومي (نصوص):" : "Daily cap (texts):"}</span>
              <input
                className="h-8 w-20 rounded-lg border border-line bg-surface px-2 text-xs"
                type="number"
                min={1}
                max={ov.cap.max}
                value={cap}
                disabled={busy}
                onChange={(e) => setCap(e.target.value)}
              />
              <button
                className="btn-outline h-8 px-2 text-xs"
                disabled={busy || cap === String(ov.cap.daily_cap)}
                onClick={() =>
                  act(async () => {
                    const r = await saveThemeCap(Number(cap));
                    if (!r.ok) return setError(r.error);
                    await reloadOverview();
                  })
                }
              >
                {ar ? "حفظ" : "Save"}
              </button>
              <span className="text-ink-muted">{ar ? `المستخدم اليوم: ${ov.cap.usedToday}` : `${ov.cap.usedToday} used today`}</span>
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
                    ? `${estimate.e.toAi} للذكاء الاصطناعي في ${estimate.e.requests} طلب، والتكلفة التقريبية $${estimate.e.usd.toFixed(4)} (${estimate.e.provider})`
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
              <ul className="space-y-0.5">
                {rejected.slice(0, 50).map((x) => (
                  <li key={x.id}>
                    <code>{x.field}</code>: {reasonText(x.reason, ar)}
                    {x.value ? <span className="text-red-600"> ({x.value})</span> : null}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </Card>
      )}

      {ready && (
        <Card className="p-0">
          <div className="flex flex-wrap items-center gap-2 border-b border-line p-2">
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
                className={`h-7 rounded-full px-3 text-xs ${filter === f.id ? "bg-ink text-white" : "border border-line"}`}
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
          <table className="w-full table-fixed text-sm">
            <colgroup>
              <col className="w-8" />
              <col className="w-[22%]" />
              <col />
              <col />
              <col className="w-24" />
            </colgroup>
            <thead>
              <tr className="text-xs text-ink-muted">
                <th className="p-1.5">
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
                </th>
                <th className="p-1.5 text-start font-medium">{ar ? "المفتاح" : "Key"}</th>
                <th className="p-1.5 text-start font-medium">{kind === "policies" ? ov.policyLanguage : (ov.theme?.sourceLanguage ?? "en")}</th>
                <th className="p-1.5 text-start font-medium">{locale}</th>
                <th className="p-1.5 text-start font-medium">{ar ? "الحالة" : "Status"}</th>
              </tr>
            </thead>
            <tbody>
              {items.map((i) => (
                <Fragment key={i.id}>
                  <tr
                    className={`cursor-pointer border-t border-line hover:bg-slate-50 ${editing === i.id ? "bg-brand-50" : ""}`}
                    onClick={() => {
                      if (editing === i.id) return setEditing(null);
                      setEditing(i.id);
                      setDraft(i.value ?? "");
                    }}
                  >
                    <td className="p-1.5" onClick={(e) => e.stopPropagation()}>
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
                    </td>
                    <td className="truncate p-1.5 font-mono text-[11px] text-ink-muted" dir="ltr" title={i.field}>
                      {i.field}
                    </td>
                    <td className="truncate p-1.5" dir="ltr" title={i.source}>
                      {i.source}
                    </td>
                    <td className="truncate p-1.5" dir="auto" title={i.value ?? ""}>
                      {i.value ?? <span className="text-ink-muted">—</span>}
                    </td>
                    <td className="p-1.5">
                      <Badge className={`${STATUS[i.status].cls} text-[10px]`}>{ar ? STATUS[i.status].ar : STATUS[i.status].en}</Badge>
                      {i.edited && i.value !== null && <span className="ms-1 text-[10px] text-ink-muted" title={ar ? "معدّلة يدوياً" : "Edited by hand"}>✎</span>}
                    </td>
                  </tr>
                  {editing === i.id && (
                    <tr className="border-t border-line bg-brand-50/40">
                      <td />
                      <td colSpan={4} className="p-2">
                        <div className="mb-1 whitespace-pre-wrap break-words text-xs text-ink-muted" dir="ltr">
                          {i.source}
                        </div>
                        <textarea
                          className="w-full rounded-lg border border-line bg-surface p-2 text-sm"
                          rows={Math.min(kind === "policies" ? 18 : 6, Math.max(1, Math.ceil(i.source.length / 70)))}
                          value={draft}
                          dir="auto"
                          autoFocus
                          onChange={(e) => setDraft(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) save(i);
                            if (e.key === "Escape") setEditing(null);
                          }}
                        />
                        <div className="mt-1 flex flex-wrap gap-2">
                          <button className="btn-primary h-7 px-2 text-xs" disabled={busy || !draft.trim()} onClick={() => save(i)}>
                            {ar ? "حفظ" : "Save"}
                          </button>
                          {i.status === "machine" && (
                            <button className="btn-outline h-7 px-2 text-xs" disabled={busy} onClick={() => approve([i.id])}>
                              {ar ? "اعتماد" : "Approve"}
                            </button>
                          )}
                          {/* As aiMaySend: never offered for a hand edit or a reviewed translation. */}
                          {(i.status === "missing" || (i.status === "outdated" && !i.edited && !i.reviewed)) && (
                            <button className="btn-outline h-7 px-2 text-xs" disabled={busy} onClick={() => askEstimate({ ids: [i.id] })}>
                              {ar ? "ترجمة آلية" : "Auto-translate"}
                            </button>
                          )}
                          <button className="btn-ghost h-7 px-2 text-xs" onClick={() => setEditing(null)}>
                            {ar ? "إلغاء" : "Cancel"}
                          </button>
                        </div>
                      </td>
                    </tr>
                  )}
                </Fragment>
              ))}
            </tbody>
          </table>
          {page && page.total > PAGE && (
            <div className="flex items-center justify-between border-t border-line p-2 text-xs">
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
      </div>
    </div>
  );
}

// ============================================================================
// Hardcoded text tab
// ============================================================================

function HardcodedTab({
  ar,
  enabled,
  themeId,
  setError,
  onApplied,
}: {
  ar: boolean;
  enabled: boolean;
  themeId: string | null;
  setError: (e: string | null) => void;
  onApplied: () => Promise<void>;
}) {
  const [scan, setScan] = useState<HardScan | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [preview, setPreview] = useState<HardPreview | null>(null);
  const [result, setResult] = useState<HardApply | null>(null);
  const [busy, setBusy] = useState(false);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } finally {
      setBusy(false);
    }
  };
  const find = () =>
    run(async () => {
      const r = await scanHardcodedText(themeId);
      if (!r.ok) return setError(r.error);
      setScan(r.data);
      setSelected(new Set());
      setPreview(null);
    });
  const showPreview = () =>
    run(async () => {
      const r = await previewHardcoded([...selected], themeId);
      if (!r.ok) return setError(r.error);
      setPreview(r.data);
    });
  const apply = () =>
    run(async () => {
      const r = await applyHardcodedText([...selected], themeId);
      if (!r.ok) return setError(r.error);
      setResult(r.data);
      setPreview(null);
      const again = await scanHardcodedText(themeId);
      if (again.ok) setScan(again.data);
      setSelected(new Set());
      await onApplied();
    });
  const revert = (path: string) =>
    run(async () => {
      if (!confirm(ar ? `استرجاع ${path} كما رُفع أول مرة؟` : `Put ${path} back as uploaded?`)) return;
      const r = await revertHardcodedFile(path, themeId);
      if (!r.ok) return setError(r.error);
      const again = await scanHardcodedText(themeId);
      if (again.ok) setScan(again.data);
      await onApplied();
    });

  const toggle = (ids: string[], on: boolean) => {
    const s = new Set(selected);
    for (const id of ids) on ? s.add(id) : s.delete(id);
    setSelected(s);
    setPreview(null);
  };

  return (
    <div className="space-y-4">
      <Card className="p-3 text-sm">
        <p className="text-xs text-ink-muted">
          {ar
            ? "نصوص مكتوبة مباشرة في ملفات Liquid (مثل «ADD TO CART») لا يمكن ترجمتها. هذه الأداة تحوّل المحدد منها إلى {{ 'key' | t }} وتضيف النص الإنجليزي إلى ملف اللغة، ثم يظهر في قائمة «محتوى القالب» للترجمة. كل ملف يُفحص قبل الحفظ وبعده، ويمكن استرجاعه كما رُفع."
            : "Text typed straight into the Liquid files (like “ADD TO CART”) can't be translated. This tool turns the selected text into {{ 'key' | t }} and adds the English to the locale file; it then shows under “Theme content”. Each file is checked before and after saving, and can be put back as uploaded."}
        </p>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <button className="btn-primary h-8 px-3 text-xs" disabled={busy || !enabled} onClick={find}>
            {ar ? "بحث عن النص غير القابل للترجمة" : "Find untranslatable text"}
          </button>
          {scan && (
            <>
              <span className="text-xs text-ink-muted">
                {ar ? `${scan.total} نص في ${scan.files.length} ملف` : `${scan.total} texts in ${scan.files.length} files`}
              </span>
              <button
                className="btn-outline h-8 px-3 text-xs"
                disabled={busy}
                onClick={() => toggle(scan.files.flatMap((f) => f.items.map((i) => i.id)), selected.size === 0)}
              >
                {selected.size ? (ar ? "إلغاء التحديد" : "Clear selection") : ar ? "تحديد الكل" : "Select all"}
              </button>
              <button className="btn-outline h-8 px-3 text-xs" disabled={busy || !selected.size} onClick={showPreview}>
                {ar ? `معاينة التغييرات (${selected.size})` : `Preview changes (${selected.size})`}
              </button>
            </>
          )}
        </div>
      </Card>

      {result && (
        <Card className="p-3 text-xs">
          <div className="font-semibold text-emerald-800">
            {ar
              ? `تم: ${result.applied.reduce((n, a) => n + a.count, 0)} نص في ${result.applied.length} ملف، و${result.keys} مفتاح جديد.`
              : `Done: ${result.applied.reduce((n, a) => n + a.count, 0)} texts in ${result.applied.length} files, ${result.keys} new keys.`}
          </div>
          {result.skipped.map((s) => (
            <div key={s.path} className="text-amber-800">
              {s.path}:{" "}
              {s.reason === "parse"
                ? ar
                  ? "لم يُحفظ: لا يمكن قراءة Liquid الناتج"
                  : "not saved: the new Liquid doesn't parse"
                : s.reason === "render"
                  ? ar
                    ? "لم يُحفظ: الصفحة تتعطل معه"
                    : "not saved: the page breaks with it"
                  : ar
                    ? "لم يُحفظ: الملف تغيّر بعد البحث"
                    : "not saved: the file changed since the scan"}
              {s.detail ? ` (${s.detail})` : ""}
            </div>
          ))}
          {result.rolledBack.length > 0 && (
            <div className="text-red-700">
              {ar ? "استُرجعت تلقائياً لأن الصفحة تعطلت بعد الحفظ: " : "Rolled back automatically (the page broke after saving): "}
              {result.rolledBack.join("، ")}
            </div>
          )}
          {result.applied.length > 0 && (
            <div className="mt-1 text-ink-muted">
              {ar ? "النصوص الجديدة موجودة الآن في تبويب «الترجمة» ← «محتوى القالب»." : "The new texts are now under Translate → Theme content."}
            </div>
          )}
        </Card>
      )}

      {preview && (
        <Card className="p-3">
          <div className="mb-2 flex flex-wrap items-center gap-2 text-sm">
            <span className="font-semibold">{ar ? "معاينة التغييرات" : "Preview"}</span>
            <span className="text-xs text-ink-muted">
              {ar
                ? `${preview.files.length} ملف، و${preview.keys.length} مفتاح يُضاف إلى ${preview.localePath}`
                : `${preview.files.length} files, ${preview.keys.length} keys added to ${preview.localePath}`}
            </span>
            <button className="btn-primary ms-auto h-8 px-3 text-xs" disabled={busy || !preview.files.length} onClick={apply}>
              {ar ? "تطبيق" : "Apply"}
            </button>
            <button className="btn-ghost h-8 px-3 text-xs" onClick={() => setPreview(null)}>
              {ar ? "إلغاء" : "Cancel"}
            </button>
          </div>
          {preview.stale.length > 0 && (
            <div className="mb-2 text-xs text-amber-800">
              {ar ? "ملفات تغيّرت بعد البحث (يلزم بحث جديد): " : "Files changed since the scan (scan again): "}
              {preview.stale.join("، ")}
            </div>
          )}
          <div className="max-h-[480px] space-y-3 overflow-auto">
            {preview.files.map((f) => (
              <div key={f.path}>
                <div className="mb-1 font-mono text-xs font-semibold" dir="ltr">
                  {f.path} ({f.count})
                </div>
                <pre className="overflow-x-auto rounded border border-line bg-slate-50 p-2 text-[11px] leading-5" dir="ltr">
                  {f.diff.map((d, n) => (
                    <div key={n} className={d.kind === "-" ? "bg-red-50 text-red-800" : d.kind === "+" ? "bg-emerald-50 text-emerald-800" : "text-ink-muted"}>
                      {String(d.line).padStart(4, " ")} {d.kind} {d.text}
                    </div>
                  ))}
                </pre>
              </div>
            ))}
            <div>
              <div className="mb-1 font-mono text-xs font-semibold" dir="ltr">
                {preview.localePath} (+{preview.keys.length})
              </div>
              <pre className="overflow-x-auto rounded border border-line bg-slate-50 p-2 text-[11px] leading-5 text-emerald-800" dir="ltr">
                {preview.keys.map((k) => `+ "${k.key}": ${JSON.stringify(k.text)}`).join("\n")}
              </pre>
            </div>
          </div>
        </Card>
      )}

      {scan && (
        <Card className="p-0">
          {scan.files.length === 0 && (
            <div className="p-4 text-sm text-ink-muted">{ar ? "لا يوجد نص غير قابل للترجمة." : "No untranslatable text found."}</div>
          )}
          {scan.files.map((f) => {
            const ids = f.items.map((i) => i.id);
            const all = ids.every((id) => selected.has(id));
            const isOpen = open.has(f.path);
            return (
              <div key={f.path} className="border-b border-line last:border-0">
                <div className="flex items-center gap-2 p-2 text-sm">
                  <input type="checkbox" aria-label={f.path} checked={all} onChange={(e) => toggle(ids, e.target.checked)} />
                  <button
                    className="flex-1 truncate text-start font-mono text-xs"
                    dir="ltr"
                    onClick={() => {
                      const s = new Set(open);
                      isOpen ? s.delete(f.path) : s.add(f.path);
                      setOpen(s);
                    }}
                  >
                    {isOpen ? "▾" : "▸"} {f.path}
                  </button>
                  <span className="text-xs text-ink-muted">
                    {ids.filter((id) => selected.has(id)).length}/{f.items.length}
                  </span>
                </div>
                {isOpen && (
                  <table className="w-full table-fixed text-xs">
                    <colgroup>
                      <col className="w-8" />
                      <col className="w-[28%]" />
                      <col className="w-14" />
                      <col />
                      <col className="w-[28%]" />
                    </colgroup>
                    <tbody>
                      {f.items.map((i) => (
                        <tr key={i.id} className="border-t border-line hover:bg-slate-50">
                          <td className="p-1.5">
                            <input type="checkbox" aria-label={i.text} checked={selected.has(i.id)} onChange={(e) => toggle([i.id], e.target.checked)} />
                          </td>
                          <td className="truncate p-1.5" dir="ltr" title={i.text}>
                            {i.text}
                            {i.kind === "attr" && <span className="ms-1 text-[10px] text-ink-muted">[{i.attr}]</span>}
                          </td>
                          <td className="p-1.5 font-mono text-ink-muted" dir="ltr">
                            :{i.line}
                          </td>
                          <td className="truncate p-1.5 font-mono text-[10px] text-ink-muted" dir="ltr" title={i.context}>
                            {i.context}
                          </td>
                          <td className="truncate p-1.5 font-mono text-[10px]" dir="ltr" title={i.key}>
                            {i.key}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            );
          })}
        </Card>
      )}

      {scan && scan.edited.length > 0 && (
        <Card className="p-3">
          <div className="mb-2 text-sm font-semibold">{ar ? "ملفات معدّلة (يمكن استرجاعها كما رُفعت)" : "Edited files (can be put back as uploaded)"}</div>
          <div className="space-y-1">
            {scan.edited.map((p) => (
              <div key={p} className="flex items-center gap-2 text-xs">
                <span className="flex-1 truncate font-mono" dir="ltr">
                  {p}
                </span>
                <button className="btn-outline h-7 px-2 text-xs" disabled={busy} onClick={() => revert(p)}>
                  {ar ? "استرجاع" : "Revert"}
                </button>
              </div>
            ))}
          </div>
        </Card>
      )}
    </div>
  );
}

// ============================================================================
// Glossary tab
// ============================================================================

function GlossaryTab({ ar, ov, setError }: { ar: boolean; ov: TranslateOverview; setError: (e: string | null) => void }) {
  const [locale, setLocale] = useState(ov.targets[0]?.code ?? "ar");
  const [terms, setTerms] = useState<GlossaryTerm[] | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [form, setForm] = useState({ term: "", translation: "", note: "" });
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const r = await listGlossary(locale);
    if (r.ok) setTerms(r.data);
    else setError(r.error);
  }, [locale, setError]);
  useEffect(() => {
    load();
  }, [load]);

  const save = async (previous?: string) => {
    setBusy(true);
    setError(null);
    const r = await saveGlossaryTerm(locale, form.term, form.translation, form.note, previous);
    if (!r.ok) setError(r.error);
    else {
      setEditing(null);
      setForm({ term: "", translation: "", note: "" });
      await load();
    }
    setBusy(false);
  };
  const remove = async (term: string) => {
    if (!confirm(ar ? `حذف «${term}» من المسرد؟` : `Remove “${term}” from the glossary?`)) return;
    setBusy(true);
    const r = await deleteGlossaryTerm(locale, term);
    if (!r.ok) setError(r.error);
    await load();
    setBusy(false);
  };
  const input = "h-8 rounded-lg border border-line bg-surface px-2 text-xs";

  return (
    <Card className="p-3">
      <div className="mb-2 flex flex-wrap items-center gap-2 text-sm">
        <span>{ar ? "اللغة:" : "Language:"}</span>
        <select className="h-8 rounded-lg border border-line bg-surface px-2 text-sm" value={locale} onChange={(e) => setLocale(e.target.value)}>
          {ov.targets.map((t) => (
            <option key={t.code} value={t.code}>
              {ar ? t.endonym : t.name} ({t.code})
            </option>
          ))}
        </select>
        <span className="text-xs text-ink-muted">
          {ar ? "يُرسَل المسرد مع كل طلب ترجمة آلية، وتُكتب مصطلحاته كما هي." : "The glossary goes with every auto-translate request; its terms are used as written."}
        </span>
      </div>
      <table className="w-full table-fixed text-xs">
        <thead>
          <tr className="text-ink-muted">
            <th className="w-[28%] p-1.5 text-start font-medium">{ar ? "المصطلح" : "Term"}</th>
            <th className="w-[28%] p-1.5 text-start font-medium">{ar ? "الترجمة" : "Translation"}</th>
            <th className="p-1.5 text-start font-medium">{ar ? "ملاحظة" : "Note"}</th>
            <th className="w-32 p-1.5" />
          </tr>
        </thead>
        <tbody>
          {(terms ?? []).map((g) =>
            editing === g.term ? (
              <tr key={g.term} className="border-t border-line bg-brand-50/40">
                <td className="p-1">
                  <input className={`${input} w-full`} dir="ltr" value={form.term} onChange={(e) => setForm({ ...form, term: e.target.value })} />
                </td>
                <td className="p-1">
                  <input className={`${input} w-full`} dir="auto" value={form.translation} onChange={(e) => setForm({ ...form, translation: e.target.value })} />
                </td>
                <td className="p-1">
                  <input className={`${input} w-full`} dir="auto" value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} />
                </td>
                <td className="p-1 text-end">
                  <button className="btn-primary h-7 px-2 text-xs" disabled={busy} onClick={() => save(g.term)}>
                    {ar ? "حفظ" : "Save"}
                  </button>
                  <button className="btn-ghost h-7 px-2 text-xs" onClick={() => setEditing(null)}>
                    {ar ? "إلغاء" : "Cancel"}
                  </button>
                </td>
              </tr>
            ) : (
              <tr key={g.term} className="border-t border-line">
                <td className="truncate p-1.5" dir="ltr">
                  {g.term}
                </td>
                <td className="truncate p-1.5" dir="auto">
                  {g.translation}
                </td>
                <td className="truncate p-1.5 text-ink-muted" dir="auto">
                  {g.note ?? ""}
                </td>
                <td className="p-1.5 text-end">
                  <button
                    className="btn-outline h-7 px-2 text-xs"
                    disabled={busy}
                    onClick={() => {
                      setEditing(g.term);
                      setForm({ term: g.term, translation: g.translation, note: g.note ?? "" });
                    }}
                  >
                    {ar ? "تعديل" : "Edit"}
                  </button>
                  <button className="btn-ghost h-7 px-2 text-xs text-red-700" disabled={busy} onClick={() => remove(g.term)}>
                    {ar ? "حذف" : "Delete"}
                  </button>
                </td>
              </tr>
            ),
          )}
          {editing === null && (
            <tr className="border-t border-line">
              <td className="p-1">
                <input
                  className={`${input} w-full`}
                  dir="ltr"
                  placeholder={ar ? "مثال: Cart" : "e.g. Cart"}
                  value={form.term}
                  onChange={(e) => setForm({ ...form, term: e.target.value })}
                />
              </td>
              <td className="p-1">
                <input
                  className={`${input} w-full`}
                  dir="auto"
                  placeholder={ar ? "مثال: سلة التسوق" : "e.g. سلة التسوق"}
                  value={form.translation}
                  onChange={(e) => setForm({ ...form, translation: e.target.value })}
                />
              </td>
              <td className="p-1">
                <input className={`${input} w-full`} dir="auto" value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} />
              </td>
              <td className="p-1 text-end">
                <button className="btn-primary h-7 px-2 text-xs" disabled={busy || !form.term.trim() || !form.translation.trim()} onClick={() => save()}>
                  {ar ? "إضافة" : "Add"}
                </button>
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </Card>
  );
}
