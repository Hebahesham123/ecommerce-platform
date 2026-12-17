"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Badge, Card } from "@/components/ui";
import { RichTextEditor } from "@/components/rich-text-editor";
import { fieldLabel, type CatalogKind, type FieldStatus, type ItemFilter, type ItemStatus } from "@/lib/catalog-i18n";
import {
  approveCatalogFields,
  estimateCatalogAuto,
  estimateDescriptions,
  getCatalogAutoSetting,
  getCatalogItem,
  listCatalogItems,
  runCatalogAuto,
  saveCatalogAutoSetting,
  saveCatalogItem,
  writeCatalogDescription,
  type CatalogEstimate,
  type DescribeEstimate,
  type DescribeOutcome,
  type CatalogItem,
  type CatalogPage,
  type CatalogScope,
} from "./catalog-actions";

/**
 * Products, collections and blog posts in Translate & Adapt: a searchable list
 * of items, and one item at a time side by side (the original read-only on the
 * left, the translation on the right, one row per field). Dashboard Arabic is
 * gender-neutral: verbal nouns and nouns on buttons, never a command.
 */

const PAGE = 25;
const RTL = ["ar", "he", "fa", "ur"];
const dirOf = (code: string): "rtl" | "ltr" => (RTL.includes(code.split("-")[0]) ? "rtl" : "ltr");

export const CATALOG_LABEL: Record<CatalogKind, { ar: string; en: string; one: [string, string] }> = {
  products: { ar: "المنتجات", en: "Products", one: ["منتج", "product"] },
  collections: { ar: "المجموعات", en: "Collections", one: ["مجموعة", "collection"] },
  blog: { ar: "مقالات المدونة", en: "Blog posts", one: ["مقال", "post"] },
  notifications: { ar: "الإشعارات", en: "Notifications", one: ["إشعار", "notification"] },
};

const FIELD_STATUS: Record<FieldStatus, { ar: string; en: string; cls: string }> = {
  missing: { ar: "غير مترجم", en: "Untranslated", cls: "bg-red-50 text-red-700" },
  outdated: { ar: "قديم", en: "Outdated", cls: "bg-amber-50 text-amber-800" },
  machine: { ar: "مترجم", en: "Translated", cls: "bg-sky-50 text-sky-700" },
  reviewed: { ar: "مراجَع", en: "Reviewed", cls: "bg-emerald-50 text-emerald-700" },
  native: { ar: "بهذه اللغة أصلاً", en: "Already in this language", cls: "bg-slate-100 text-ink-muted" },
};

const ITEM_STATUS: Record<ItemStatus, { ar: string; en: string; cls: string }> = {
  untranslated: { ar: "غير مترجم", en: "Untranslated", cls: "bg-red-50 text-red-700" },
  outdated: { ar: "قديم", en: "Outdated", cls: "bg-amber-50 text-amber-800" },
  translated: { ar: "مترجم", en: "Translated", cls: "bg-emerald-50 text-emerald-700" },
};

const FILTERS: { id: ItemFilter; ar: string; en: string }[] = [
  { id: "all", ar: "الكل", en: "All" },
  { id: "untranslated", ar: "غير مترجم", en: "Untranslated" },
  { id: "outdated", ar: "قديم", en: "Outdated" },
];

type Props = {
  ar: boolean;
  kind: CatalogKind;
  locale: string;
  sourceLanguage: string;
  cap: { usedToday: number; daily_cap: number };
  aiEnabled: boolean;
  errorText: (e: string, ar: boolean) => string;
  reasonText: (r: string, ar: boolean) => string;
  setError: (e: string | null) => void;
  setNote: (n: string | null) => void;
  /** Counts changed (a save, an auto-translate run). */
  onChanged: () => void;
  /** Unsaved edits in the open item: the hub asks before leaving. */
  onDirty: (dirty: boolean) => void;
};

export function CatalogPanel(props: Props) {
  const { ar, kind, locale, onDirty } = props;
  const [openId, setOpenId] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);

  useEffect(() => {
    onDirty(dirty);
  }, [dirty, onDirty]);
  // A new type or language closes the item (the hub already asked about unsaved edits).
  useEffect(() => {
    setOpenId(null);
    setDirty(false);
  }, [kind, locale]);
  // Leaving the page with unsaved edits: the browser asks.
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  const leave = useCallback(() => {
    if (dirty && !window.confirm(ar ? "توجد تعديلات غير محفوظة. هل المتابعة دون حفظ؟" : "You have unsaved changes. Leave without saving?")) return false;
    setDirty(false);
    return true;
  }, [dirty, ar]);

  // The catalogue is written in the store's default language: nothing to translate into it.
  if (locale === props.sourceLanguage)
    return (
      <Card className="p-4 text-sm text-ink-muted">
        {ar
          ? "هذه لغة المتجر الافتراضية، وهي لغة النص الأصلي: لا يوجد ما يُترجم إليها."
          : "This is the store's default language, the one the originals are written in: there is nothing to translate into it."}
      </Card>
    );
  if (openId)
    return (
      <ItemEditor
        {...props}
        id={openId}
        onBack={() => {
          if (leave()) setOpenId(null);
        }}
        onDirtyChange={setDirty}
      />
    );
  return <ItemList {...props} onOpen={(id) => setOpenId(id)} />;
}

// ============================================================================
// The list
// ============================================================================

function ItemList(props: Props & { onOpen: (id: string) => void }) {
  const { ar, kind, locale, setError, setNote, onChanged, reasonText } = props;
  const [filter, setFilter] = useState<ItemFilter>("all");
  const [search, setSearch] = useState("");
  const [offset, setOffset] = useState(0);
  const [page, setPage] = useState<CatalogPage | null>(null);
  const [loading, setLoading] = useState(false);
  const [estimate, setEstimate] = useState<CatalogEstimate | null>(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<string | null>(null);
  const [rejected, setRejected] = useState<{ id: string; field: string; reason: string }[]>([]);
  const stop = useRef(false);

  const load = useCallback(async () => {
    setLoading(true);
    const r = await listCatalogItems(kind, locale, filter, search, offset, PAGE);
    setLoading(false);
    if (r.ok) setPage(r.data);
    else setError(r.error);
  }, [kind, locale, filter, search, offset, setError]);
  useEffect(() => {
    const t = setTimeout(load, 250);
    return () => clearTimeout(t);
  }, [load]);
  useEffect(() => {
    setOffset(0);
    setEstimate(null);
    setRejected([]);
    setProgress(null);
  }, [kind, locale]);

  const label = CATALOG_LABEL[kind];
  const prog = page?.progress;

  // Write descriptions: the next DESCRIBE_BATCH products with none, one per request.
  const [describe, setDescribe] = useState<DescribeEstimate | null>(null);
  const describeSkip = useRef<Set<string>>(new Set());
  const askDescribe = async () => {
    setBusy(true);
    setError(null);
    const r = await estimateDescriptions([...describeSkip.current]);
    setBusy(false);
    if (!r.ok) return setError(r.error);
    setDescribe(r.data);
  };
  const runDescribe = async () => {
    if (!describe) return;
    const ids = describe.next;
    setDescribe(null);
    setBusy(true);
    setError(null);
    setNote(null);
    stop.current = false;
    let written = 0;
    let skipped = 0;
    try {
      for (let i = 0; i < ids.length && !stop.current; i++) {
        setProgress(ar ? `كتابة الأوصاف: ${i + 1} من ${ids.length}…` : `Writing descriptions: ${i + 1} of ${ids.length}…`);
        const r = await writeCatalogDescription(ids[i].id, locale);
        if (!r.ok) {
          setError(r.error);
          break;
        }
        if (r.data.status === "ok") written++;
        else {
          skipped++;
          describeSkip.current.add(ids[i].id);
        }
        if (r.data.status === "failed" && r.data.reason === "ai_off") {
          setError("ai_off");
          break;
        }
        if (r.data.capLeft < 2 && i < ids.length - 1) {
          setError("cap_reached");
          break;
        }
      }
    } finally {
      setProgress(ar ? `انتهى: كُتب ${written} وصف، وتُخطي ${skipped}.` : `Done: ${written} description(s) written, ${skipped} skipped.`);
      setBusy(false);
      onChanged();
      await load();
    }
  };

  const askAll = async () => {
    setBusy(true);
    setError(null);
    const r = await estimateCatalogAuto(kind, locale, { all: true });
    setBusy(false);
    if (!r.ok) return setError(r.error);
    setEstimate(r.data);
  };

  const runAll = async () => {
    setEstimate(null);
    setBusy(true);
    setError(null);
    setNote(null);
    setRejected([]);
    stop.current = false;
    let total = 0;
    const bad: { id: string; field: string; reason: string }[] = [];
    const exclude = new Set<string>();
    try {
      for (let round = 0; round < 500 && !stop.current; round++) {
        const scope: CatalogScope = { all: true, exclude: [...exclude] };
        const r = await runCatalogAuto(kind, locale, scope);
        if (!r.ok) {
          setError(r.error);
          break;
        }
        total += r.data.translated;
        for (const x of r.data.rejected) {
          bad.push(x);
          exclude.add(x.id);
        }
        setRejected([...bad]);
        setProgress(ar ? `تُرجم ${total} حقلاً، والمتبقي ${r.data.remaining}…` : `${total} fields translated, ${r.data.remaining} left…`);
        if (!r.data.remaining || (!r.data.translated && !r.data.rejected.length) || r.data.capLeft <= 0) {
          if (r.data.aiOff && r.data.remaining) setNote(ar ? "الذكاء الاصطناعي غير مفعّل: استُخدمت ذاكرة الترجمة فقط." : "AI is off: only the translation memory was used.");
          else if (r.data.capLeft <= 0 && r.data.remaining) setError("cap_reached");
          break;
        }
      }
    } finally {
      setProgress(ar ? `انتهى: تُرجم ${total} حقلاً.` : `Done: ${total} fields translated.`);
      setBusy(false);
      onChanged();
      await load();
    }
  };

  return (
    <div className="space-y-4">
      <Card className="p-3">
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <div className="me-auto">
            <div className="font-semibold text-ink">{ar ? label.ar : label.en}</div>
            {prog && (
              <div className="text-xs text-ink-muted">
                {ar
                  ? `${prog.translated} من ${prog.total} مترجم بالكامل · ${prog.untranslated} غير مترجم · ${prog.outdated} قديم`
                  : `${prog.translated} of ${prog.total} fully translated · ${prog.untranslated} untranslated · ${prog.outdated} outdated`}
              </div>
            )}
          </div>
          <button className="btn-primary h-8 px-3 text-xs" disabled={busy || !prog?.sendable} onClick={askAll}>
            {ar ? "ترجمة آلية لكل غير المترجم" : "Auto-translate all untranslated"}
          </button>
          {kind === "products" && (
            <button
              className="btn-outline h-8 px-3 text-xs"
              disabled={busy}
              onClick={askDescribe}
              title={ar ? "كتابة وصف بالذكاء الاصطناعي بلغتين للمنتجات التي بلا وصف فقط" : "AI-written description in both languages, only for products with none"}
            >
              {ar ? "كتابة الأوصاف (الـ 10 التالية)" : "Write descriptions (next 10)"}
            </button>
          )}
          {busy && progress && (
            <button className="btn-outline h-8 px-3 text-xs text-red-700" onClick={() => (stop.current = true)}>
              {ar ? "إيقاف" : "Stop"}
            </button>
          )}
        </div>
        {(kind === "products" || kind === "collections") && <AutoOnSave ar={ar} setError={setError} />}
        {progress && <div className="mt-2 text-xs text-ink-muted">{progress}</div>}
        {estimate && (
          <EstimateBox
            ar={ar}
            e={estimate}
            busy={busy}
            onRun={runAll}
            onCancel={() => setEstimate(null)}
          />
        )}
        {describe && <DescribeBox ar={ar} e={describe} busy={busy} onRun={runDescribe} onCancel={() => setDescribe(null)} />}
        {rejected.length > 0 && <RejectedBox ar={ar} rows={rejected} reasonText={reasonText} />}
      </Card>

      <Card className="p-0">
        <div className="flex flex-wrap items-center gap-2 border-b border-line p-2">
          <input
            className="h-8 w-56 rounded-lg border border-line bg-surface px-2 text-sm"
            placeholder={ar ? "بحث بالعنوان أو الرابط…" : "Search title or handle…"}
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
          <span className="ms-auto text-xs text-ink-muted">
            {loading ? (ar ? "جارٍ التحميل…" : "Loading…") : page ? (ar ? `${page.total} نتيجة` : `${page.total} results`) : ""}
          </span>
        </div>
        {page && !page.items.length && !loading && (
          <div className="p-6 text-center text-sm text-ink-muted">{ar ? "لا توجد عناصر." : "Nothing here."}</div>
        )}
        <ul>
          {(page?.items ?? []).map((i) => (
            <li key={i.id}>
              <button className="flex w-full items-center gap-3 border-t border-line p-2.5 text-start text-sm hover:bg-slate-50" onClick={() => props.onOpen(i.id)}>
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium text-ink" dir="auto">
                    {i.label}
                  </span>
                  <span className="block truncate text-[11px] text-ink-muted" dir="ltr">
                    {i.handle}
                  </span>
                </span>
                <span className="text-[11px] text-ink-muted">
                  {i.translated}/{i.fields}
                </span>
                <Badge className={`${ITEM_STATUS[i.status].cls} text-[10px]`}>{ar ? ITEM_STATUS[i.status].ar : ITEM_STATUS[i.status].en}</Badge>
                {i.status !== "outdated" && i.outdated > 0 && (
                  <Badge className={`${ITEM_STATUS.outdated.cls} text-[10px]`}>{ar ? ITEM_STATUS.outdated.ar : ITEM_STATUS.outdated.en}</Badge>
                )}
              </button>
            </li>
          ))}
        </ul>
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
    </div>
  );
}

function EstimateBox({ ar, e, busy, onRun, onCancel }: { ar: boolean; e: CatalogEstimate; busy: boolean; onRun: () => void; onCancel: () => void }) {
  const over = e.toAi > e.capLeft;
  return (
    <div className="mt-3 rounded-lg border border-brand-200 bg-brand-50 p-3 text-sm">
      <div className="font-semibold">{ar ? "قبل التشغيل" : "Before running"}</div>
      <ul className="mt-1 list-disc ps-5 text-xs">
        <li>{ar ? `${e.fields} حقل في ${e.items} عنصر، ${e.words} كلمة` : `${e.fields} fields in ${e.items} item(s), ${e.words} words`}</li>
        <li>{ar ? `${e.fromMemory} من ذاكرة الترجمة (مجاناً، لا تُحسب من الحد)` : `${e.fromMemory} from the translation memory (free, not counted)`}</li>
        <li>
          {ar
            ? `${e.toAi} نص يُرسل للذكاء الاصطناعي من الحد اليومي، والتكلفة التقريبية $${e.usd.toFixed(4)} (${e.provider})`
            : `${e.toAi} text(s) to the AI, counted against the daily cap, about $${e.usd.toFixed(4)} (${e.provider})`}
        </li>
        <li className={over ? "text-amber-800" : ""}>
          {ar ? `المتبقي من حد اليوم: ${e.capLeft}` : `Left in today's cap: ${e.capLeft}`}
          {over && (ar ? " - يتوقف التشغيل عند الوصول إلى الحد ويُستكمل غداً." : " - the run stops at the cap; the rest can run tomorrow.")}
        </li>
        <li>{ar ? "الترجمات المراجَعة أو المعدّلة يدوياً لا تُستبدل أبداً." : "Reviewed or hand-edited translations are never replaced."}</li>
        {!e.aiEnabled && <li className="text-amber-800">{ar ? "الذكاء الاصطناعي غير مفعّل: الذاكرة فقط." : "AI is off: memory only."}</li>}
      </ul>
      <div className="mt-2 flex gap-2">
        <button className="btn-primary h-8 px-3 text-xs" disabled={busy || !e.fields} onClick={onRun}>
          {ar ? "تشغيل" : "Run"}
        </button>
        <button className="btn-ghost h-8 px-3 text-xs" onClick={onCancel}>
          {ar ? "إلغاء" : "Cancel"}
        </button>
      </div>
    </div>
  );
}

function DescribeBox({ ar, e, busy, onRun, onCancel }: { ar: boolean; e: DescribeEstimate; busy: boolean; onRun: () => void; onCancel: () => void }) {
  const over = e.cost > e.capLeft;
  return (
    <div className="mt-3 rounded-lg border border-brand-200 bg-brand-50 p-3 text-sm">
      <div className="font-semibold">{ar ? "قبل كتابة الأوصاف" : "Before writing descriptions"}</div>
      <ul className="mt-1 list-disc ps-5 text-xs">
        <li>
          {ar
            ? `${e.next.length} منتج في هذه الدفعة، من ${e.total} منتج بلا وصف`
            : `${e.next.length} product(s) in this run, of ${e.total} with no description`}
        </li>
        {e.next.length > 0 && (
          <li dir="auto" className="text-ink-muted">
            {e.next.map((x) => x.label).join(" · ")}
          </li>
        )}
        <li>
          {ar
            ? "وصف بلغة المنتج يُحفظ في المنتج نفسه، ووصف باللغة الأخرى يُحفظ ترجمةً آلية قابلة للاعتماد. يُوصف فقط ما هو مكتوب عن المنتج."
            : "A description in the product's own language is saved on the product, and one in the other language as a machine translation you can approve. Only what is written about the product is described."}
        </li>
        <li className={over ? "text-amber-800" : ""}>
          {ar ? `من الحد اليومي: ${e.cost} (المتبقي اليوم: ${e.capLeft})` : `From the daily cap: ${e.cost} (left today: ${e.capLeft})`}
          {over && (ar ? " - يتوقف التشغيل عند الوصول إلى الحد." : " - the run stops at the cap.")}
        </li>
        <li>{ar ? "الأوصاف الموجودة لا تُستبدل أبداً." : "Existing descriptions are never replaced."}</li>
        {!e.aiEnabled && <li className="text-amber-800">{ar ? "الذكاء الاصطناعي غير مفعّل." : "AI is off."}</li>}
      </ul>
      <div className="mt-2 flex gap-2">
        <button className="btn-primary h-8 px-3 text-xs" disabled={busy || !e.next.length || !e.aiEnabled || e.capLeft < 2} onClick={onRun}>
          {ar ? "تشغيل" : "Run"}
        </button>
        <button className="btn-ghost h-8 px-3 text-xs" onClick={onCancel}>
          {ar ? "إلغاء" : "Cancel"}
        </button>
      </div>
    </div>
  );
}

function RejectedBox({ ar, rows, reasonText }: { ar: boolean; rows: { id: string; field: string; reason: string }[]; reasonText: (r: string, ar: boolean) => string }) {
  return (
    <div className="mt-3 rounded-lg border border-red-200 bg-red-50 p-3 text-xs text-red-800">
      <div className="mb-1 font-semibold">{ar ? `ترجمات مرفوضة (${rows.length}) - لم يُحفظ منها شيء:` : `Rejected translations (${rows.length}) - none were saved:`}</div>
      <ul className="space-y-0.5">
        {rows.slice(0, 50).map((x, n) => (
          <li key={`${x.id}|${x.field}|${n}`}>
            {fieldLabel(x.field, ar)}: {reasonText(x.reason, ar)}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** The per-store setting: auto-translate new and edited products and collections (off by default). */
function AutoOnSave({ ar, setError }: { ar: boolean; setError: (e: string | null) => void }) {
  const [state, setState] = useState<{ enabled: boolean; since: string | null } | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    getCatalogAutoSetting().then((r) => (r.ok ? setState(r.data) : null));
  }, []);
  if (!state) return null;
  return (
    <label className="mt-3 flex items-start gap-2 rounded-lg border border-line p-2 text-xs">
      <input
        type="checkbox"
        className="mt-0.5"
        checked={state.enabled}
        disabled={busy}
        onChange={async (e) => {
          setBusy(true);
          const r = await saveCatalogAutoSetting(e.target.checked);
          setBusy(false);
          if (!r.ok) return setError(r.error);
          setState(r.data);
        }}
      />
      <span>
        <span className="font-semibold text-ink">
          {ar ? "ترجمة آلية للمنتجات والمجموعات الجديدة والمعدّلة عند الحفظ" : "Auto-translate new and edited products and collections on save"}
        </span>
        <span className="block text-ink-muted">
          {ar
            ? "خلال دقائق من الحفظ، إلى كل لغات المتجر، ضمن الحد اليومي نفسه. الترجمات المراجَعة أو المعدّلة يدوياً لا تُستبدل. المنتجات الموجودة قبل التفعيل لا تُترجم تلقائياً إلا بعد تعديلها."
            : "Within minutes of saving, into every store language, within the same daily cap. Reviewed or hand-edited translations are never replaced. Products that existed before this was turned on are only translated once edited."}
        </span>
      </span>
    </label>
  );
}

// ============================================================================
// One item, side by side
// ============================================================================

function ItemEditor(props: Props & { id: string; onBack: () => void; onDirtyChange: (d: boolean) => void }) {
  const { ar, kind, locale, sourceLanguage, setError, setNote, errorText, reasonText, onChanged, onDirtyChange } = props;
  const [item, setItem] = useState<CatalogItem | null>(null);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [estimate, setEstimate] = useState<CatalogEstimate | null>(null);
  const [rejected, setRejected] = useState<{ id: string; field: string; reason: string }[]>([]);

  const load = useCallback(async () => {
    const r = await getCatalogItem(kind, props.id, locale);
    if (!r.ok) return setError(r.error);
    setItem(r.data);
    setDrafts({});
  }, [kind, props.id, locale, setError]);
  useEffect(() => {
    load();
  }, [load]);

  const changed = item ? item.fields.filter((f) => f.field in drafts && drafts[f.field] !== (f.value ?? "")).map((f) => f.field) : [];
  const dirty = changed.length > 0;
  useEffect(() => {
    onDirtyChange(dirty);
  }, [dirty, onDirtyChange]);

  const save = async () => {
    if (!item || !dirty) return;
    setBusy(true);
    setError(null);
    setNote(null);
    const values: Record<string, string> = {};
    for (const f of changed) values[f] = drafts[f];
    const r = await saveCatalogItem(kind, item.id, locale, values);
    setBusy(false);
    if (!r.ok) return setError(r.error);
    if (r.data.rejected.length) {
      setRejected(r.data.rejected.map((x) => ({ id: item.id, ...x })));
      setError(errorText(`rejected_${r.data.rejected[0].reason}`, ar));
    } else setRejected([]);
    setNote(ar ? `حُفظ ${r.data.saved.length + r.data.cleared.length} حقل.` : `${r.data.saved.length + r.data.cleared.length} field(s) saved.`);
    const keep: Record<string, string> = {};
    for (const x of r.data.rejected) if (x.field in values) keep[x.field] = values[x.field];
    await load();
    setDrafts(keep);
    onChanged();
  };

  const askAuto = async () => {
    if (!item) return;
    setBusy(true);
    setError(null);
    const r = await estimateCatalogAuto(kind, locale, { id: item.id });
    setBusy(false);
    if (!r.ok) return setError(r.error);
    setEstimate(r.data);
  };
  const runAuto = async () => {
    if (!item) return;
    setEstimate(null);
    setBusy(true);
    setError(null);
    setNote(null);
    const r = await runCatalogAuto(kind, locale, { id: item.id });
    setBusy(false);
    if (!r.ok) return setError(r.error);
    setRejected(r.data.rejected);
    if (r.data.aiOff && !r.data.translated) setNote(ar ? "الذكاء الاصطناعي غير مفعّل: استُخدمت ذاكرة الترجمة فقط." : "AI is off: only the translation memory was used.");
    else setNote(ar ? `تُرجم ${r.data.translated} حقل آلياً.` : `${r.data.translated} field(s) auto-translated.`);
    // Typed edits in other fields stay; the filled fields show their new text.
    const keep = { ...drafts };
    await load();
    setDrafts(keep);
    onChanged();
  };
  const describeOne = async () => {
    if (!item || dirty) return;
    setBusy(true);
    setError(null);
    setNote(null);
    const r = await writeCatalogDescription(item.id, locale);
    setBusy(false);
    if (!r.ok) return setError(r.error);
    const d: DescribeOutcome = r.data;
    if (d.status !== "ok") return setError(d.reason === "ai_off" ? "ai_off" : `describe_${d.reason ?? "failed"}`);
    const n = (d.translated?.fields.length ?? 0) + (d.alsoTranslated?.fields ?? 0);
    setNote(ar ? `كُتب الوصف وحُفظ في المنتج، وحُفظت ${n} ترجمة آلية.` : `Description written and saved on the product; ${n} machine translation(s) saved.`);
    await load();
    onChanged();
  };
  const approve = async (fields: string[]) => {
    if (!item) return;
    setBusy(true);
    const r = await approveCatalogFields(kind, item.id, locale, fields);
    setBusy(false);
    if (!r.ok) return setError(r.error);
    await load();
    onChanged();
  };

  const dir = dirOf(locale);
  const srcDir = dirOf(sourceLanguage);
  const autoable = item?.fields.filter((f) => f.auto && !(f.field in drafts)).length ?? 0;
  const machine = item?.fields.filter((f) => f.status === "machine").map((f) => f.field) ?? [];
  const noDescription = kind === "products" && !!item && !item.fields.some((f) => f.field === "description");

  return (
    <div className="space-y-4">
      <Card className="p-3">
        <div className="flex flex-wrap items-center gap-2">
          <button className="btn-ghost h-8 px-2 text-xs" onClick={props.onBack}>
            {ar ? "→ العودة إلى القائمة" : "← Back to list"}
          </button>
          <div className="min-w-0 flex-1">
            <div className="truncate font-semibold text-ink" dir="auto">
              {item?.label ?? "…"}
            </div>
            <div className="truncate text-[11px] text-ink-muted" dir="ltr">
              {item?.handle}
            </div>
          </div>
          {dirty && <span className="text-xs text-amber-800">{ar ? "تعديلات غير محفوظة" : "Unsaved changes"}</span>}
          {noDescription && (
            <button
              className="btn-outline h-8 px-3 text-xs"
              disabled={busy || dirty}
              onClick={describeOne}
              title={ar ? "وصف بالذكاء الاصطناعي بلغة المنتج يُحفظ في المنتج، وباللغة الأخرى ترجمةً آلية" : "AI description: in the product's language on the product, in the other language as a machine translation"}
            >
              {ar ? "كتابة الوصف" : "Write description"}
            </button>
          )}
          <button className="btn-outline h-8 px-3 text-xs" disabled={busy || !autoable} onClick={askAuto} title={ar ? "يملأ الحقول الفارغة والقديمة غير المراجَعة فقط" : "Fills only empty and outdated fields that nobody reviewed or edited"}>
            {ar ? `ترجمة آلية (${autoable})` : `Auto-translate (${autoable})`}
          </button>
          {machine.length > 0 && (
            <button className="btn-outline h-8 px-3 text-xs" disabled={busy || dirty} onClick={() => approve(machine)}>
              {ar ? "اعتماد الترجمة الآلية" : "Approve machine translations"}
            </button>
          )}
          <button className="btn-primary h-8 px-3 text-xs" disabled={busy || !dirty} onClick={save}>
            {ar ? "حفظ" : "Save"}
          </button>
        </div>
        {estimate && <EstimateBox ar={ar} e={estimate} busy={busy} onRun={runAuto} onCancel={() => setEstimate(null)} />}
        {rejected.length > 0 && <RejectedBox ar={ar} rows={rejected} reasonText={reasonText} />}
      </Card>

      {item && (
        <Card className="p-0">
          <div className="grid grid-cols-2 gap-0 border-b border-line text-xs font-medium text-ink-muted">
            <div className="p-2">{ar ? `الأصل (${sourceLanguage})` : `Original (${sourceLanguage})`}</div>
            <div className="border-s border-line p-2">{ar ? `الترجمة (${locale})` : `Translation (${locale})`}</div>
          </div>
          {item.fields.map((f) => {
            const value = f.field in drafts ? drafts[f.field] : (f.value ?? "");
            const st = FIELD_STATUS[f.status];
            const edited = f.field in drafts && drafts[f.field] !== (f.value ?? "");
            return (
              <div key={f.field} className="grid grid-cols-2 gap-0 border-t border-line first:border-t-0">
                <div className="min-w-0 p-2">
                  <div className="mb-1 flex items-center gap-2 text-[11px] font-semibold text-ink-muted">
                    {fieldLabel(f.field, ar)}
                    <Badge className={`${st.cls} text-[10px]`}>{ar ? st.ar : st.en}</Badge>
                    {f.edited && f.value !== null && !f.reviewed && (
                      <span className="text-[10px]" title={ar ? "معدّلة يدوياً" : "Edited by hand"}>
                        ✎
                      </span>
                    )}
                  </div>
                  {f.rich ? (
                    <div
                      className="max-h-80 overflow-auto rounded-lg bg-slate-50 p-2 text-sm [&_h2]:font-semibold [&_h3]:font-semibold [&_li]:my-0.5 [&_ol]:list-decimal [&_ol]:ps-5 [&_p]:mb-2 [&_ul]:list-disc [&_ul]:ps-5"
                      dir={srcDir}
                      // Sanitized on the server (sanitize-html).
                      dangerouslySetInnerHTML={{ __html: f.sourceHtml ?? "" }}
                    />
                  ) : (
                    <div className="whitespace-pre-wrap break-words rounded-lg bg-slate-50 p-2 text-sm" dir={srcDir}>
                      {f.source}
                    </div>
                  )}
                </div>
                <div className={`min-w-0 border-s border-line p-2 ${edited ? "bg-amber-50/40" : ""}`}>
                  <div className="mb-1 flex items-center gap-2 text-[11px] text-ink-muted">
                    {f.status === "outdated" && (
                      <span className="text-amber-800">{ar ? "تغيّر الأصل بعد هذه الترجمة" : "The original changed after this translation"}</span>
                    )}
                    {f.status === "native" && <span>{ar ? "الأصل مكتوب بهذه اللغة" : "The original is written in this language"}</span>}
                  </div>
                  {f.rich ? (
                    <RichTextEditor
                      ar={ar}
                      dir={dir}
                      label={fieldLabel(f.field, ar)}
                      value={value}
                      minHeight={160}
                      onChange={(html) => setDrafts((d) => ({ ...d, [f.field]: html }))}
                    />
                  ) : f.field === "seo_description" || f.field === "excerpt" || f.source.length > 90 ? (
                    <textarea
                      className="w-full rounded-lg border border-line bg-surface p-2 text-sm"
                      rows={f.field === "message" ? 10 : 3}
                      dir={dir}
                      value={value}
                      aria-label={fieldLabel(f.field, ar)}
                      onChange={(e) => setDrafts((d) => ({ ...d, [f.field]: e.target.value }))}
                    />
                  ) : (
                    <input
                      className="h-9 w-full rounded-lg border border-line bg-surface px-2 text-sm"
                      dir={dir}
                      value={value}
                      aria-label={fieldLabel(f.field, ar)}
                      onChange={(e) => setDrafts((d) => ({ ...d, [f.field]: e.target.value }))}
                    />
                  )}
                </div>
              </div>
            );
          })}
          {!item.fields.length && <div className="p-6 text-center text-sm text-ink-muted">{ar ? "لا يوجد نص للترجمة." : "No text to translate."}</div>}
        </Card>
      )}
    </div>
  );
}
