"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useI18n } from "@/lib/i18n";
import { PageHeader } from "@/components/page-header";
import { Badge, Card } from "@/components/ui";
import { IcProducts } from "@/components/icons";
import type { ItemResult, PlanItem } from "@/lib/translation-backfill";
import type { FixAction, Seg } from "@/lib/source-fix";
import {
  fillSeoBatch,
  getAutoTranslate,
  getTranslationReport,
  nextOutOfDate,
  nextToTranslate,
  nextWithoutDescription,
  retranslateOne,
  saveAutoTranslate,
  translateOne,
  writeDescriptionOne,
  type AutoTranslate,
  type SectionReport,
  type TranslationReport,
} from "./actions";
import { applyFix, getFixGroups, listFixes, previewFix, undoFix, type FixGroups, type FixPreview, type FixRecord } from "./fix-actions";

type Kind = "products" | "collections";
type R<T> = { ok: true; data: T } | { ok: false; error: string };
type Next = (exclude: string[]) => Promise<R<{ items: PlanItem[]; remaining: number }>>;

/** Items running at once: each is its own request, so none waits on the others. */
const PARALLEL = 3;
/** Rows kept in a results table. */
const MAX_ROWS = 200;

const editorHref = (kind: Kind, it: { id: string; handle: string }) =>
  kind === "products" ? `/products?edit=${encodeURIComponent(it.id)}` : `/collections?edit=${encodeURIComponent(it.handle || it.id)}`;

function errorText(e: string, ar: boolean): string {
  const m: Record<string, [string, string]> = {
    ai_off: ["الذكاء الاصطناعي غير مفعّل: يلزم إضافة مفتاح ANTHROPIC_API_KEY على الخادم.", "AI is off: set ANTHROPIC_API_KEY on the server."],
    migration_missing: ["عمود الترجمات غير موجود: يلزم تطبيق migration 0088 أولاً.", "The translations column is missing: apply migration 0088 first."],
    not_configured: ["قاعدة البيانات غير متصلة.", "The database is not configured."],
    nothing_to_change: ["لا يوجد ما يتغيّر في هذه المجموعة.", "Nothing in this group would change."],
    already_undone: ["تم التراجع عن هذا الإصلاح من قبل.", "This fix was already undone."],
    bad_cap: ["الحد اليومي لازم يكون رقم من 1 لـ 1000.", "The daily cap must be a number from 1 to 1000."],
    cap_reached: ["وصل للحد اليومي.", "Daily cap reached."],
  };
  if (e.startsWith("audit_failed")) return ar ? "لم يُحفظ سجل الإصلاح، فلم يتغيّر شيء." : "The fix could not be recorded, so nothing was changed.";
  return m[e] ? m[e][ar ? 0 : 1] : e;
}

function reasonText(r: string | undefined, ar: boolean): string {
  const m: Record<string, [string, string]> = {
    already_translated: ["مترجم بالفعل", "already translated"],
    translated_meanwhile: ["تُرجم أثناء العمل، لم يُغيَّر", "translated meanwhile; left as is"],
    no_answer: ["لم يصل رد من الذكاء الاصطناعي", "no answer from the AI"],
    nothing_to_translate: ["لا يوجد نص للترجمة", "nothing to translate"],
    not_found: ["غير موجود", "not found"],
    nothing_missing: ["لا ينقصه شيء", "nothing missing"],
    has_description: ["له وصف بالفعل", "already has a description"],
    described_meanwhile: ["أُضيف وصف أثناء العمل، لم يُغيَّر", "described meanwhile; left as is"],
    title_kept: ["العنوان لم يتغيّر: كان سيغيّر رابط المنتج", "title kept: it would change the product's address"],
    nothing_to_change: ["لا يتغيّر شيء", "nothing changes"],
    up_to_date: ["الترجمة محدّثة بالفعل", "already up to date"],
    edited_by_hand: ["اتعدّلت يدوياً بعد الترجمة الآلية، فما اتغيّرتش", "edited by hand since; left as is"],
    variants_differ: [
      "لم يُحفظ: تنويعاته تختلف عن بيانات المنتج، والحفظ كان سيستبدل وصفها. يحتاج migration 0089.",
      "Not saved: its variants differ from the product, and saving would replace their description. Needs migration 0089.",
    ],
    variants_differ_title: [
      "العنوان لم يتغيّر: تنويعاته تختلف عن بيانات المنتج (الماركة/النوع/الحالة/الوسوم/الاسم)، وحفظ العنوان كان سينسخها عليها. يلزم تصحيح العنوان من المحرر.",
      "Title kept: its variants differ from the product (vendor/type/status/tags/name), and saving the title would copy those onto them. Fix the title in the editor.",
    ],
    too_much: [
      "لم يُحذف: الجملة التي فيها القوس أكثر من 60% من الوصف. يلزم تعديله يدوياً.",
      "Not deleted: the sentence holding the bracket is more than 60% of the description. Edit it by hand.",
    ],
  };
  if (!r) return "";
  return m[r] ? m[r][ar ? 0 : 1] : r;
}

// ---- running items one request each ----------------------------------------------

type RunState = {
  running: boolean;
  stopping: boolean;
  total: number;
  counts: { ok: number; failed: number; skipped: number };
  results: (ItemResult & { retry?: boolean })[];
  pending: PlanItem[];
  note: { ok: boolean; text: string } | null;
};
const IDLE: RunState = { running: false, stopping: false, total: 0, counts: { ok: 0, failed: 0, skipped: 0 }, results: [], pending: [], note: null };

/**
 * One request per item, PARALLEL at a time. `all` keeps asking for more
 * (passing what it has tried, so nothing is handed out twice) until none are
 * left; Stop lets the items in flight finish. In `all`, failed items get one
 * more try at the end.
 */
function useRunner(ar: boolean) {
  const [s, setS] = useState<RunState>(IDLE);
  const stop = useRef(false);

  const run = useCallback(
    async (all: boolean, next: Next, one: (it: PlanItem) => Promise<R<ItemResult>>, onDone: () => void) => {
      stop.current = false;
      setS({ ...IDLE, running: true });
      const first = await next([]);
      if (!first.ok) {
        setS({ ...IDLE, note: { ok: false, text: errorText(first.error, ar) } });
        return;
      }
      if (!first.data.items.length) {
        setS({ ...IDLE, note: { ok: true, text: ar ? "لا يوجد ما يحتاج عملاً." : "Nothing left to do." } });
        return;
      }
      const tried = new Set<string>();
      const status = new Map<string, ItemResult["status"]>();
      const queue: PlanItem[] = [];
      const add = (items: PlanItem[]) => {
        const fresh = items.filter((i) => !tried.has(i.id));
        fresh.forEach((i) => tried.add(i.id));
        queue.push(...fresh);
        return fresh.length;
      };
      add(first.data.items);
      let exhausted = !all;
      let refill: Promise<void> | null = null;
      const total = all ? first.data.remaining : first.data.items.length;
      setS((x) => ({ ...x, total, pending: [...queue] }));

      const counts = () => {
        const c = { ok: 0, failed: 0, skipped: 0 };
        for (const v of status.values()) c[v]++;
        return c;
      };
      const take = async (): Promise<PlanItem | null> => {
        for (;;) {
          if (stop.current) return null;
          const it = queue.shift();
          if (it) return it;
          if (exhausted) return null;
          refill ??= (async () => {
            const r = await next([...tried]);
            if (!r.ok || !add(r.data.items)) exhausted = true;
            refill = null;
          })();
          await refill;
        }
      };
      const work = async (it: PlanItem, retry: boolean) => {
        const r = await one(it).catch((e: unknown) => ({ ok: false as const, error: String(e) }));
        const res: ItemResult = r.ok
          ? r.data
          : { id: it.id, handle: it.handle, name: it.name, to: it.to, status: "failed", reason: errorText(r.error, ar) };
        status.set(it.id, res.status);
        setS((x) => ({
          ...x,
          counts: counts(),
          total: Math.max(x.total, status.size),
          results: [{ ...res, retry }, ...x.results].slice(0, MAX_ROWS),
          pending: x.pending.filter((p) => p.id !== it.id).concat(queue.filter((q) => !x.pending.some((p) => p.id === q.id))),
        }));
        return res.status;
      };
      const failed: PlanItem[] = [];
      const pool = async (source: () => Promise<PlanItem | null>, retry: boolean) => {
        for (let it = await source(); it; it = await source()) if ((await work(it, retry)) === "failed" && !retry) failed.push(it);
      };
      await Promise.all(Array.from({ length: PARALLEL }, () => pool(take, false)));
      if (all && !stop.current && failed.length) {
        const again = [...failed];
        const takeAgain = async () => (stop.current ? null : again.shift() ?? null);
        await Promise.all(Array.from({ length: Math.min(PARALLEL, again.length) }, () => pool(takeAgain, true)));
      }
      const c = counts();
      setS((x) => ({
        ...x,
        running: false,
        stopping: false,
        pending: [],
        counts: c,
        note: {
          ok: !c.failed,
          text: stop.current
            ? ar ? "تم الإيقاف." : "Stopped."
            : ar ? `انتهى: ${c.ok} تم، ${c.failed} فشل، ${c.skipped} تخطّي.` : `Done: ${c.ok} ok, ${c.failed} failed, ${c.skipped} skipped.`,
        },
      }));
      onDone();
    },
    [ar],
  );
  const halt = () => {
    stop.current = true;
    setS((x) => ({ ...x, stopping: true }));
  };
  return { s, setS, run, halt };
}

function Progress({ s, ar }: { s: RunState; ar: boolean }) {
  const done = s.counts.ok + s.counts.failed + s.counts.skipped;
  if (!s.running && !done) return null;
  const pct = s.total ? Math.min(100, Math.round((done / s.total) * 100)) : 0;
  return (
    <div className="mb-3">
      <div className="mb-1 flex flex-wrap justify-between gap-2 text-xs text-ink-soft">
        <span>
          {done} / {s.total}
        </span>
        <span>
          <span className="text-emerald-700">{ar ? "تم" : "OK"} {s.counts.ok}</span> ·{" "}
          <span className="text-red-700">{ar ? "فشل" : "Failed"} {s.counts.failed}</span> ·{" "}
          <span>{ar ? "تخطّي" : "Skipped"} {s.counts.skipped}</span>
        </span>
      </div>
      <div className="h-2 w-full overflow-hidden rounded-full bg-slate-100">
        <div className="h-full bg-brand transition-all" style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

function Results({ kind, s, ar, titleHead }: { kind: Kind; s: RunState; ar: boolean; titleHead: string }) {
  if (!s.results.length && !s.pending.length) return null;
  return (
    <div className="mb-4 max-h-[28rem] overflow-auto">
      <table className="w-full text-sm">
        <thead>
          <tr className="text-xs text-ink-muted">
            <th className="py-1 text-start font-medium">{kind === "products" ? (ar ? "المنتج" : "Product") : ar ? "المجموعة" : "Collection"}</th>
            <th className="py-1 text-start font-medium">{ar ? "النتيجة" : "Result"}</th>
            <th className="py-1 text-start font-medium">{titleHead}</th>
          </tr>
        </thead>
        <tbody>
          {s.pending.slice(0, 10).map((p) => (
            <tr key={`p-${p.id}`} className="border-t border-line text-ink-soft">
              <td className="py-2 pe-3">{p.name || p.handle}</td>
              <td className="py-2 pe-3" colSpan={2}>
                {ar ? "قيد العمل…" : "Working…"}
              </td>
            </tr>
          ))}
          {s.results.map((r, i) => (
            <tr key={`${r.id}-${i}`} className="border-t border-line align-top">
              <td className="py-2 pe-3">
                <Link href={editorHref(kind, r)} className="text-brand hover:underline">
                  {r.name || r.handle}
                </Link>
              </td>
              <td className="py-2 pe-3">
                {r.status === "ok" ? (
                  <Badge className="bg-emerald-50 text-emerald-700">{ar ? "تم" : "OK"}</Badge>
                ) : r.status === "skipped" ? (
                  <Badge className="bg-slate-100 text-slate-700">{ar ? "تخطّي" : "Skipped"}</Badge>
                ) : (
                  <Badge className="bg-red-50 text-red-700">{ar ? "فشل" : "Failed"}</Badge>
                )}
                {r.retry && <span className="ms-1 text-xs text-ink-muted">{ar ? "(إعادة)" : "(retry)"}</span>}
                {r.reason && <div className="mt-1 text-xs text-ink-soft">{reasonText(r.reason, ar)}</div>}
              </td>
              <td className="py-2" dir={r.to === "ar" ? "rtl" : "ltr"}>
                {r.title && (
                  <>
                    <span className="me-1 text-xs text-ink-muted">{r.to === "ar" ? "عربي" : "EN"}</span>
                    {r.title}
                  </>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// ---- the page ----------------------------------------------------------------------

export default function TranslationsPage() {
  const { lang } = useI18n();
  const ar = lang === "ar";
  const [report, setReport] = useState<TranslationReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    const r = await getTranslationReport();
    if (r.ok) {
      setReport(r.data);
      setError(null);
    } else setError(r.error);
    setLoading(false);
  }, []);
  useEffect(() => {
    load();
  }, [load]);

  return (
    <div>
      <PageHeader
        title={ar ? "فحص نصوص المنتجات" : "Product text checks"}
        subtitle={
          ar
            ? "مشكلات في النص الأصلي للمنتجات تمنع ترجمتها. الترجمة نفسها انتقلت إلى «الترجمة والتكييف»."
            : "Problems in the products' original text that keep them from being translated. Translating itself has moved to Translate & Adapt."
        }
        actions={
          <Link href="/products" className="btn-outline">
            <IcProducts className="h-4 w-4" /> {ar ? "المنتجات" : "Products"}
          </Link>
        }
      />
      {/* Products and collections are translated in the hub now (0096, one
          row per field). The old translate / re-translate / description
          buttons and the old automatic sweep wrote products.translations
          directly, so they are no longer shown: the hub writes that column. */}
      <Card className="mb-4 flex flex-wrap items-center justify-between gap-3 p-4 text-sm">
        <span>
          {ar
            ? "ترجمة المنتجات والمجموعات (والترجمة الآلية عند الحفظ) أصبحت في «الترجمة والتكييف»، مع حالة كل حقل."
            : "Translating products and collections (and auto-translate on save) is now in Translate & Adapt, with each field's status."}
        </span>
        <Link href="/online-store/translate?type=products" className="btn-primary">
          {ar ? "فتح الترجمة والتكييف" : "Open Translate & Adapt"}
        </Link>
      </Card>
      {error && <Card className="mb-4 p-4 text-sm text-red-700">{errorText(error, ar)}</Card>}
      {loading && !report && <Card className="p-6 text-sm text-ink-soft">{ar ? "جارٍ التحميل…" : "Loading…"}</Card>}
      {report &&
        (report.products.flagged.length > 0 ? (
          <FixPanel ar={ar} onChanged={load} />
        ) : (
          <Card className="p-4 text-sm text-ink-soft">{ar ? "لا توجد مشكلات في النص الأصلي." : "No problems found in the original text."}</Card>
        ))}
    </div>
  );
}

function Section({ kind, data, aiOn, ar, onChanged }: { kind: Kind; data: SectionReport; aiOn: boolean; ar: boolean; onChanged: () => void }) {
  const [includeFlagged, setIncludeFlagged] = useState(false);
  const [mode, setMode] = useState<"translate" | "seo" | "redo">("translate");
  const { s, setS, run, halt } = useRunner(ar);
  const products = kind === "products";

  const translate = (all: boolean) => {
    setMode("translate");
    run(
      all,
      (exclude) => nextToTranslate(kind, includeFlagged, exclude),
      (it) => translateOne(kind, it.id, includeFlagged),
      onChanged,
    );
  };

  const redo = () => {
    setMode("redo");
    run(
      false,
      (exclude) => nextOutOfDate(kind, exclude),
      (it) => retranslateOne(kind, it.id),
      onChanged,
    );
  };

  async function fillSeo() {
    setMode("seo");
    setS({ ...IDLE, running: true, total: data.seoMissing });
    const tried: string[] = [];
    const all: ItemResult[] = [];
    let note: RunState["note"] = null;
    for (let round = 0; round < 50; round++) {
      const r = await fillSeoBatch(tried);
      if (!r.ok) {
        note = { ok: false, text: errorText(r.error, ar) };
        break;
      }
      all.push(...r.data.results);
      tried.push(...r.data.results.map((x) => x.id));
      const counts = { ok: 0, failed: 0, skipped: 0 };
      for (const x of all) counts[x.status]++;
      setS((x) => ({ ...x, counts, results: [...all].reverse().slice(0, MAX_ROWS) }));
      if (!r.data.results.length || !r.data.remaining) break;
    }
    const ok = all.filter((x) => x.status === "ok").length;
    setS((x) => ({ ...x, running: false, note: note ?? { ok: true, text: ar ? `تمت إضافة SEO لـ ${ok} ترجمة.` : `SEO filled on ${ok} translation(s).` } }));
    onChanged();
  }

  const stat = (label: string, value: number, tone = "text-ink") => (
    <div className="rounded-lg border border-line p-3">
      <div className="text-xs text-ink-muted">{label}</div>
      <div className={`mt-1 text-xl font-semibold ${tone}`}>{value}</div>
    </div>
  );

  return (
    <Card className="p-4">
      <h2 className="mb-3 text-base font-semibold text-ink">{products ? (ar ? "المنتجات" : "Products") : ar ? "المجموعات" : "Collections"}</h2>

      <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-4">
        {stat(ar ? "مترجمة" : "Translated", data.translated, "text-emerald-700")}
        {stat(ar ? "تحتاج ترجمة" : "Need translating", data.needed, data.needed ? "text-amber-700" : "text-ink")}
        {stat(ar ? "مشاكل في النص الأصلي" : "Source problems", data.flagged.length, data.flagged.length ? "text-red-700" : "text-ink")}
        {products
          ? stat(ar ? "ترجمات بدون SEO" : "Translations missing SEO", data.seoMissing, data.seoMissing ? "text-amber-700" : "text-ink")
          : stat(ar ? "بدون نص" : "No text", data.empty)}
      </div>

      <div className="mb-4 flex flex-wrap items-center gap-3">
        <button className="btn-primary" disabled={s.running || !aiOn} onClick={() => translate(false)}>
          {ar ? "ترجمة الـ 10 التالية" : "Translate next 10"}
        </button>
        <button className="btn-outline" disabled={s.running || !aiOn} onClick={() => translate(true)}>
          {ar ? "ترجمة الكل" : "Translate all"}
        </button>
        {s.running && mode === "translate" && (
          <button className="btn-outline text-red-700" disabled={s.stopping} onClick={halt}>
            {s.stopping ? (ar ? "جارٍ الإيقاف…" : "Stopping…") : ar ? "إيقاف" : "Stop"}
          </button>
        )}
        {products && (
          <button className="btn-outline" disabled={s.running || !data.seoMissing} onClick={fillSeo}>
            {ar ? "إضافة SEO الناقص" : "Fill missing SEO"}
          </button>
        )}
        <label className="flex items-center gap-2 text-sm text-ink-soft">
          <input type="checkbox" checked={includeFlagged} disabled={s.running} onChange={(e) => setIncludeFlagged(e.target.checked)} />
          {ar ? "تضمين ما فيه مشاكل في النص الأصلي" : "Include items with source problems"}
        </label>
      </div>

      <div className="mb-4 flex flex-wrap items-center gap-3 rounded-lg border border-line p-3 text-sm">
        <span>
          {ar ? "ترجمات قديمة (اتغيّر الأصل بعد الترجمة): " : "Translations out of date (original changed since): "}
          <b className={data.stale ? "text-amber-700" : ""}>{data.stale}</b>
          {data.staleEdited.length > 0 && (
            <span className="text-ink-muted">{ar ? ` · ${data.staleEdited.length} منها اتعدّل يدوياً` : ` · ${data.staleEdited.length} more edited by hand`}</span>
          )}
        </span>
        <button className="btn-outline h-8 px-3 text-xs" disabled={s.running || !aiOn || !data.stale} onClick={redo}>
          {ar ? "إعادة ترجمة القديمة (الـ 10 التالية)" : "Re-translate out-of-date (next 10)"}
        </button>
      </div>
      {data.staleEdited.length > 0 && (
        <details className="mb-4 text-sm">
          <summary className="cursor-pointer text-xs text-ink-soft">
            {ar
              ? `${data.staleEdited.length} ترجمة قديمة اتعدّلت يدوياً: مش هتتغيّر تلقائياً، والمراجعة من المحرر`
              : `${data.staleEdited.length} out-of-date translation(s) edited by hand: never replaced, review them in the editor`}
          </summary>
          <ul className="mt-1 max-h-48 overflow-auto ps-4">
            {data.staleEdited.map((f) => (
              <li key={f.id}>
                <Link href={editorHref(kind, f)} className="text-brand hover:underline">
                  {f.name || f.handle}
                </Link>
              </li>
            ))}
          </ul>
        </details>
      )}

      <Progress s={s} ar={ar} />
      {s.note && <p className={`mb-3 text-sm ${s.note.ok ? "text-emerald-700" : "text-red-700"}`}>{s.note.text}</p>}
      <Results kind={kind} s={s} ar={ar} titleHead={mode === "seo" ? (ar ? "عنوان SEO" : "SEO title") : ar ? "العنوان الجديد" : "New title"} />

      {!products && data.flagged.length > 0 && <FlaggedList kind={kind} items={data.flagged} ar={ar} />}
    </Card>
  );
}

// ---- automatic translation (lib/translation-sweep) -----------------------------------

function AutoTranslateCard({ ar }: { ar: boolean }) {
  const [d, setD] = useState<AutoTranslate | null>(null);
  const [cap, setCap] = useState("50");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const load = useCallback(async () => {
    const r = await getAutoTranslate();
    if (r.ok) {
      setD(r.data);
      setCap(String(r.data.config.daily_cap));
    } else setNote({ ok: false, text: errorText(r.error, ar) });
  }, [ar]);
  useEffect(() => {
    load();
  }, [load]);

  async function save(enabled: boolean) {
    setBusy(true);
    const r = await saveAutoTranslate(enabled, Number(cap));
    setBusy(false);
    if (!r.ok) return setNote({ ok: false, text: errorText(r.error, ar) });
    setNote({ ok: true, text: ar ? "اتحفظ." : "Saved." });
    await load();
  }

  if (!d) return note ? <Card className="mb-4 p-4 text-sm text-red-700">{note.text}</Card> : null;
  const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString(ar ? "ar-EG" : "en-GB") : ar ? "لم يعمل بعد" : "not run yet");
  return (
    <Card className="mb-6 p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-ink">{ar ? "الترجمة التلقائية" : "Automatic translation"}</h2>
          <p className="text-xs text-ink-soft">
            {ar
              ? `كل ${d.everyMinutes} دقائق يترجم حتى ${d.batch} منتجات/مجموعات جديدة مالهاش ترجمة. ما بيغيّرش أي ترجمة موجودة، وبيتخطّى اللي فيه مشاكل في النص الأصلي.`
              : `Every ${d.everyMinutes} minutes it translates up to ${d.batch} new products/collections that have none. It never replaces a translation and skips items with source problems.`}
          </p>
        </div>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" role="switch" aria-label={ar ? "تشغيل الترجمة التلقائية" : "Automatic translation on"} checked={d.config.enabled} disabled={busy} onChange={(e) => save(e.target.checked)} />
          <span className={d.config.enabled ? "font-semibold text-emerald-700" : "text-ink-muted"}>{d.config.enabled ? (ar ? "شغّالة" : "On") : ar ? "مقفولة" : "Off"}</span>
        </label>
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-2 text-sm">
        <span>{ar ? "الحد اليومي:" : "Daily cap:"}</span>
        <input
          className="h-8 w-24 rounded-lg border border-line bg-surface px-2 text-sm"
          type="number"
          min={1}
          max={d.maxCap}
          value={cap}
          disabled={busy}
          onChange={(e) => setCap(e.target.value)}
        />
        <button className="btn-outline h-8 px-3 text-xs" disabled={busy || cap === String(d.config.daily_cap)} onClick={() => save(d.config.enabled)}>
          {ar ? "حفظ" : "Save"}
        </button>
      </div>
      <p className="mt-3 text-sm text-ink" data-testid="auto-translate-status">
        {ar ? "اتترجم النهاردة: " : "Translated today: "}
        <b>
          {d.status.translated} / {d.config.daily_cap}
        </b>
        {d.status.attempts !== d.status.translated && (
          <span className="text-ink-muted">{ar ? ` (محاولات: ${d.status.attempts})` : ` (attempts: ${d.status.attempts})`}</span>
        )}
        {" · "}
        {ar ? "آخر تشغيل: " : "Last run: "}
        {when(d.status.last_run_at)}
        {d.status.last_result ? ` (${d.status.last_result})` : ""}
      </p>
      {d.status.last_error && (
        <p className="mt-1 text-xs text-red-700">
          {ar ? "آخر خطأ: " : "Last error: "}
          {errorText(d.status.last_error, ar)} — {when(d.status.last_error_at)}
        </p>
      )}
      {note && <p className={`mt-2 text-xs ${note.ok ? "text-emerald-700" : "text-red-700"}`}>{note.text}</p>}
    </Card>
  );
}

function FlaggedList({ kind, items, ar, title }: { kind: Kind; items: PlanItem[]; ar: boolean; title?: string }) {
  return (
    <div>
      <h3 className="mb-1 text-sm font-semibold text-ink">{title ?? (ar ? "مشاكل في النص الأصلي" : "Source problems")}</h3>
      <ul className="max-h-72 divide-y divide-line overflow-auto rounded-lg border border-line text-sm">
        {items.map((f) => (
          <li key={f.id} className="flex flex-wrap items-start justify-between gap-2 px-3 py-2">
            <Link href={editorHref(kind, f)} className="text-brand hover:underline">
              {f.name || f.handle}
            </Link>
            <span className="text-xs text-red-700" dir="ltr">
              {f.problems.join("; ")}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

// ---- bulk fixes for source problems --------------------------------------------------

const ACTIONS: { id: FixAction; ar: string; en: string }[] = [
  { id: "unbracket", ar: "إزالة الأقواس مع إبقاء النص", en: "Remove brackets, keep text" },
  { id: "delete_sentence", ar: "حذف الجملة", en: "Delete the sentence" },
  { id: "replace", ar: "استبدال بـ…", en: "Replace with…" },
];
/** Names of actions no longer offered, for fixes already in the list. */
const OLD_ACTIONS: Record<string, [string, string]> = { delete_line: ["حذف السطر كله", "Delete the whole line"] };

/** Changed places only: removed text in red, added in green, a little context around. */
function Hunks({ hunks }: { hunks: Seg[][] }) {
  return (
    <div className="space-y-1">
      {hunks.map((h, i) => (
        <div key={i} className="whitespace-pre-wrap break-words rounded border border-line bg-white p-2 text-xs leading-5" dir="auto">
          {h.map((s, j) =>
            s.t === "del" ? (
              <del key={j} className="rounded bg-red-100 text-red-800">
                {s.s}
              </del>
            ) : s.t === "add" ? (
              <ins key={j} className="rounded bg-emerald-100 text-emerald-800 no-underline">
                {s.s}
              </ins>
            ) : (
              <span key={j} className="text-ink-soft">
                {s.s}
              </span>
            ),
          )}
        </div>
      ))}
    </div>
  );
}

/** Products left out (or changed only in part), counted by reason, each with its reason. */
function ReasonList({ items, ar, title, tone }: { items: { id: string; name: string; reason: string }[]; ar: boolean; title: string; tone: string }) {
  const counts = new Map<string, number>();
  for (const k of items) counts.set(k.reason, (counts.get(k.reason) ?? 0) + 1);
  return (
    <div className={`mb-2 rounded-lg border p-2 text-xs ${tone}`}>
      <div className="mb-1 font-medium">{title}</div>
      <ul className="mb-1 ps-4">
        {[...counts].map(([r, n]) => (
          <li key={r}>
            <b>{n}</b> — {reasonText(r, ar)}
          </li>
        ))}
      </ul>
      <ul className="max-h-48 overflow-auto border-t border-current/10 pt-1 ps-4">
        {items.map((k) => (
          <li key={k.id}>
            <Link href={editorHref("products", { id: k.id, handle: "" })} className="text-brand hover:underline">
              {k.name}
            </Link>
            <span className="text-ink-muted"> — {reasonText(k.reason, ar)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function FixPanel({ ar, onChanged }: { ar: boolean; onChanged: () => void }) {
  const [groups, setGroups] = useState<FixGroups | null>(null);
  const [fixes, setFixes] = useState<FixRecord[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<{ key: string; action: FixAction; replacement: string } | null>(null);
  const [preview, setPreview] = useState<FixPreview | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);

  const load = useCallback(async () => {
    const [g, f] = await Promise.all([getFixGroups(), listFixes()]);
    if (g.ok) setGroups(g.data);
    else setError(g.error);
    if (f.ok) setFixes(f.data);
  }, []);
  useEffect(() => {
    load();
  }, [load]);

  async function showPreview(key: string, action: FixAction, replacement: string) {
    setOpen({ key, action, replacement });
    setPreview(null);
    setNote(null);
    if (action === "replace" && !replacement.trim()) return;
    setBusy(true);
    const r = await previewFix(key, action, replacement);
    setBusy(false);
    if (r.ok) setPreview(r.data);
    else setNote({ ok: false, text: errorText(r.error, ar) });
  }

  async function apply() {
    if (!open || !preview) return;
    const msg = ar
      ? `سيتغيّر ${preview.changing} منتج. يمكن التراجع من «آخر الإصلاحات». متابعة؟`
      : `${preview.changing} product(s) will change. You can undo it from "Last bulk fixes". Continue?`;
    if (!window.confirm(msg)) return;
    setBusy(true);
    const r = await applyFix(open.key, open.action, open.replacement);
    setBusy(false);
    if (!r.ok) return setNote({ ok: false, text: errorText(r.error, ar) });
    setNote({
      ok: true,
      text: ar ? `تم: تغيّر ${r.data.changed} منتج، وتُرك ${r.data.skipped}.` : `Done: ${r.data.changed} changed, ${r.data.skipped} left as they were.`,
    });
    setOpen(null);
    setPreview(null);
    await load();
    onChanged();
  }

  async function undo(f: FixRecord) {
    if (!window.confirm(ar ? `التراجع عن إصلاح ${f.sample} على ${f.count} منتج؟` : `Undo the fix of ${f.sample} on ${f.count} product(s)?`)) return;
    setBusy(true);
    const r = await undoFix(f.id);
    setBusy(false);
    if (!r.ok) return setNote({ ok: false, text: errorText(r.error, ar) });
    setNote({
      ok: true,
      text: ar
        ? `تم التراجع عن ${r.data.restored} منتج${r.data.kept ? `؛ ${r.data.kept} عُدّل بعد الإصلاح فبقي كما هو` : ""}.`
        : `Restored ${r.data.restored}${r.data.kept ? `; ${r.data.kept} edited since the fix, left as is` : ""}.`,
    });
    await load();
    onChanged();
  }

  const actionName = (a: string) => ACTIONS.find((x) => x.id === a)?.[ar ? "ar" : "en"] ?? OLD_ACTIONS[a]?.[ar ? 0 : 1] ?? a;

  return (
    <Card className="p-4">
      <h2 className="mb-1 text-base font-semibold text-ink">{ar ? "إصلاح النص الأصلي دفعة واحدة" : "Fix source text in bulk"}</h2>
      <p className="mb-3 text-xs text-ink-soft">
        {ar
          ? "المنتجات التي فيها نص بين أقواس، مجمّعة حسب النص (المجموعات المتشابهة متجاورة). الإصلاح يغيّر اسم المنتج ووصف كل تنويعة لمنتجات المجموعة فقط، ويُسجَّل ويمكن التراجع عنه. «حذف الجملة» يحذف أصغر جزء فيه القوس فقط: بند «• » أو الجملة."
          : "Products with bracketed text, grouped by that text (similar groups next to each other). A fix changes the name and each variant's description of that group's products only, is recorded, and can be undone. \"Delete the sentence\" removes only the smallest piece holding the bracket: its \"• \" item or its sentence."}
      </p>
      {error && <p className="mb-3 text-sm text-red-700">{errorText(error, ar)}</p>}
      {note && <p className={`mb-3 text-sm ${note.ok ? "text-emerald-700" : "text-red-700"}`}>{note.text}</p>}
      {!groups && !error && <p className="text-sm text-ink-soft">{ar ? "جارٍ التحميل…" : "Loading…"}</p>}

      {groups && (
        <div className="space-y-3">
          {groups.groups.length === 0 && <p className="text-sm text-ink-soft">{ar ? "لا يوجد نص بين أقواس." : "No bracketed text."}</p>}
          {groups.groups.map((g) => (
            <div key={g.key} className={`rounded-lg border border-line p-3 ${g.related ? "-mt-1 ms-6 border-dashed" : ""}`}>
              {g.related && <div className="mb-1 text-[11px] text-ink-muted">{ar ? "↳ قريبة من المجموعة السابقة (مجموعة منفصلة)" : "↳ similar to the group above (a separate group)"}</div>}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <code className="rounded bg-slate-50 px-2 py-1 text-sm" dir="ltr">
                  {g.sample}
                </code>
                <span className="text-xs text-ink-muted">{ar ? `${g.count} منتج` : `${g.count} product(s)`}</span>
              </div>
              <details className="mt-2 text-sm">
                <summary className="cursor-pointer text-xs text-ink-soft">{ar ? "المنتجات" : "Products"}</summary>
                <ul className="mt-1 max-h-48 overflow-auto ps-4">
                  {g.products.map((p) => (
                    <li key={p.id}>
                      <Link href={editorHref("products", { id: p.id, handle: "" })} className="text-brand hover:underline">
                        {p.name}
                      </Link>
                    </li>
                  ))}
                </ul>
              </details>
              <div className="mt-2 flex flex-wrap gap-2">
                {ACTIONS.map((a) => (
                  <button
                    key={a.id}
                    className={`btn-outline h-8 px-3 text-xs ${open?.key === g.key && open.action === a.id ? "ring-2 ring-brand" : ""}`}
                    disabled={busy}
                    onClick={() => showPreview(g.key, a.id, a.id === "replace" ? open?.replacement ?? "" : "")}
                  >
                    {ar ? a.ar : a.en}
                  </button>
                ))}
              </div>

              {open?.key === g.key && (
                <div className="mt-3 rounded-lg bg-slate-50 p-3">
                  {open.action === "replace" && (
                    <div className="mb-3 flex flex-wrap gap-2">
                      <input
                        className="h-8 min-w-[16rem] flex-1 rounded-lg border border-line bg-surface px-3 text-sm outline-none focus:border-brand-600"
                        dir="auto"
                        placeholder={ar ? "النص الجديد (فارغ = حذف النص بين الأقواس)" : "New text (empty = remove the bracketed text)"}
                        value={open.replacement}
                        onChange={(e) => setOpen({ ...open, replacement: e.target.value })}
                      />
                      <button className="btn-outline h-8 px-3 text-xs" disabled={busy} onClick={() => showPreview(g.key, "replace", open.replacement)}>
                        {ar ? "معاينة" : "Preview"}
                      </button>
                    </div>
                  )}
                  {busy && <p className="text-sm text-ink-soft">{ar ? "جارٍ التحضير…" : "Preparing…"}</p>}
                  {preview && (
                    <>
                      <p className="mb-2 text-sm text-ink">
                        {ar
                          ? `${actionName(open.action)}: سيتغيّر ${preview.changing} من ${preview.total} منتج.`
                          : `${actionName(open.action)}: ${preview.changing} of ${preview.total} product(s) will change.`}
                      </p>
                      <p className="mb-2 text-xs text-ink-muted">
                        {preview.scoped
                          ? ar
                            ? "migration 0089 مطبّق: الوصف يُكتب في كل تنويعة على حدة، ولا يُكتب صف المنتج إلا إذا تغيّر العنوان."
                            : "Migration 0089 is applied: descriptions are written on each variant; the product row only when the title changes."
                          : ar
                            ? "migration 0089 غير مطبّق: يُكتب صف المنتج، ولا يُغيَّر منتج تختلف تنويعاته عنه."
                            : "Migration 0089 is not applied: the product row is written, and products whose variants differ from it are left out."}
                      </p>
                      {preview.samples.map((x) => (
                        <div key={x.id} className="mb-3">
                          <div className="mb-1 text-xs font-medium text-ink">
                            <Link href={editorHref("products", { id: x.id, handle: "" })} className="hover:underline">
                              {x.name}
                            </Link>
                            <span className="ms-2 font-normal text-ink-muted">
                              {ar ? `وصف ${x.variants} تنويعة` : `${x.variants} variant description(s)`}
                              {x.productRow ? (ar ? " + صف المنتج" : " + product row") : ""}
                            </span>
                          </div>
                          {x.title.length > 0 && (
                            <div className="mb-1">
                              <div className="text-[11px] text-ink-muted">{ar ? "العنوان" : "Title"}</div>
                              <Hunks hunks={x.title} />
                            </div>
                          )}
                          {x.description.length > 0 && (
                            <div>
                              <div className="text-[11px] text-ink-muted">{ar ? "الوصف (الأجزاء التي تتغيّر فقط)" : "Description (changed parts only)"}</div>
                              <Hunks hunks={x.description} />
                            </div>
                          )}
                          {x.note && <div className="mt-1 text-[11px] text-amber-700">{reasonText(x.note, ar)}</div>}
                        </div>
                      ))}
                      {preview.skipped.length > 0 && (
                        <ReasonList
                          items={preview.skipped}
                          ar={ar}
                          tone="border-red-200 bg-red-50/50 text-red-900"
                          title={ar ? `${preview.skipped.length} لن يتغيّر:` : `${preview.skipped.length} will not change:`}
                        />
                      )}
                      {preview.partial.length > 0 && (
                        <ReasonList
                          items={preview.partial}
                          ar={ar}
                          tone="border-amber-200 bg-amber-50/50 text-amber-900"
                          title={ar ? `${preview.partial.length} يتغيّر وصفه فقط:` : `${preview.partial.length} change in part:`}
                        />
                      )}
                      <div className="flex gap-2">
                        <button className="btn-primary h-8 px-3 text-xs" disabled={busy || !preview.changing} onClick={apply}>
                          {ar ? `تطبيق على ${preview.changing} منتج` : `Apply to ${preview.changing}`}
                        </button>
                        <button
                          className="btn-ghost h-8 px-3 text-xs"
                          onClick={() => {
                            setOpen(null);
                            setPreview(null);
                          }}
                        >
                          {ar ? "إلغاء" : "Cancel"}
                        </button>
                      </div>
                    </>
                  )}
                </div>
              )}
            </div>
          ))}

          {groups.other.length > 0 && (
            <FlaggedList kind="products" items={groups.other} ar={ar} title={ar ? "تحتاج تعديلاً يدوياً" : "Fix by hand"} />
          )}
        </div>
      )}

      {fixes.length > 0 && (
        <div className="mt-4">
          <h3 className="mb-1 text-sm font-semibold text-ink">{ar ? "آخر 20 إصلاحاً" : "Last 20 bulk fixes"}</h3>
          <ul className="divide-y divide-line rounded-lg border border-line text-sm">
            {fixes.map((f) => (
              <li key={f.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                <span>
                  <code dir="ltr">{f.sample}</code> — {actionName(f.action)}
                  {f.action === "replace" ? ` «${f.replacement}»` : ""} · {ar ? `${f.count} منتج` : `${f.count} product(s)`}
                  <span className="ms-2 text-xs text-ink-muted">{new Date(f.at).toLocaleString(ar ? "ar-EG" : "en-GB")}</span>
                </span>
                {f.undone ? (
                  <Badge className="bg-slate-100 text-slate-700">{ar ? "تم التراجع" : "Undone"}</Badge>
                ) : (
                  <button className="btn-outline h-7 px-2 text-xs" disabled={busy} onClick={() => undo(f)}>
                    {ar ? "تراجع" : "Undo"}
                  </button>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
    </Card>
  );
}

// ---- products with no description ------------------------------------------------------

function NoDescription({ data, aiOn, ar, onChanged }: { data: SectionReport; aiOn: boolean; ar: boolean; onChanged: () => void }) {
  const { s, run } = useRunner(ar);
  if (!data.noDescription.length && !s.results.length) return null;
  return (
    <Card className="p-4">
      <h2 className="mb-1 text-base font-semibold text-ink">
        {ar ? "بدون وصف" : "No description"} <span className="text-sm font-normal text-ink-muted">({data.noDescription.length})</span>
      </h2>
      <p className="mb-3 text-xs text-ink-soft">
        {ar
          ? "منتجات ليس لها وصف في أي تنويعة. «كتابة الأوصاف» تكتب الوصف بلغة المنتج (الإنجليزية عادةً) والترجمة بالأخرى، ولا يستبدل وصفاً موجوداً."
          : "Products with no description in any variant. “Write descriptions” writes the description in the product's language (usually English) and the translation in the other, and never replaces an existing description."}
      </p>
      <div className="mb-3 flex flex-wrap gap-3">
        <button
          className="btn-primary"
          disabled={s.running || !aiOn || !data.noDescription.length}
          onClick={() => run(false, (exclude) => nextWithoutDescription(exclude), (it) => writeDescriptionOne(it.id), onChanged)}
        >
          {ar ? "كتابة الأوصاف (الـ 10 التالية)" : "Write descriptions (next 10)"}
        </button>
      </div>
      <Progress s={s} ar={ar} />
      {s.note && <p className={`mb-3 text-sm ${s.note.ok ? "text-emerald-700" : "text-red-700"}`}>{s.note.text}</p>}
      <Results kind="products" s={s} ar={ar} titleHead={ar ? "العنوان بالترجمة" : "Translated title"} />
      {data.noDescription.length > 0 && (
        <ul className="max-h-72 divide-y divide-line overflow-auto rounded-lg border border-line text-sm">
          {data.noDescription.map((p) => (
            <li key={p.id} className="px-3 py-2">
              <Link href={editorHref("products", p)} className="text-brand hover:underline">
                {p.name}
              </Link>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
