"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useI18n } from "@/lib/i18n";
import { PageHeader } from "@/components/page-header";
import { Badge, Card } from "@/components/ui";
import { IcProducts } from "@/components/icons";
import type { ItemResult, PlanItem } from "@/lib/translation-backfill";
import {
  fillSeoBatch,
  getTranslationReport,
  nextToTranslate,
  translateOne,
  type SectionReport,
  type TranslationReport,
} from "./actions";

type Kind = "products" | "collections";

/** Translations running at once: each is its own request, so none waits on the others. */
const PARALLEL = 3;

const editorHref = (kind: Kind, it: { id: string; handle: string }) =>
  kind === "products" ? `/products?edit=${encodeURIComponent(it.id)}` : `/collections?edit=${encodeURIComponent(it.handle || it.id)}`;

function errorText(e: string, ar: boolean): string {
  const m: Record<string, [string, string]> = {
    ai_off: ["الذكاء الاصطناعي غير مفعّل: أضيفي مفتاح ANTHROPIC_API_KEY على الخادم.", "AI is off: set ANTHROPIC_API_KEY on the server."],
    migration_missing: ["عمود الترجمات غير موجود: طبّقي migration 0088 أولاً.", "The translations column is missing: apply migration 0088 first."],
    not_configured: ["قاعدة البيانات غير متصلة.", "The database is not configured."],
  };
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
    variants_differ: [
      "لم يُحفظ: تنويعاته تختلف عن بيانات المنتج، والحفظ كان سيستبدل وصفها. يحتاج migration 0089.",
      "Not saved: its variants differ from the product, and saving would replace their description. Needs migration 0089.",
    ],
  };
  if (!r) return "";
  return m[r] ? m[r][ar ? 0 : 1] : r;
}

export default function TranslationsPage() {
  const { lang } = useI18n();
  const ar = lang === "ar";
  const [report, setReport] = useState<TranslationReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  async function load() {
    setLoading(true);
    const r = await getTranslationReport();
    if (r.ok) {
      setReport(r.data);
      setError(null);
    } else setError(r.error);
    setLoading(false);
  }
  useEffect(() => {
    load();
  }, []);

  return (
    <div>
      <PageHeader
        title={ar ? "الترجمات" : "Translations"}
        subtitle={
          ar
            ? "ترجمة المنتجات والمجموعات التي ليس لها نص باللغة الأخرى. لا يُستبدل أي نص مترجم موجود."
            : "Translate products and collections that have no text in the other language. An existing translation is never replaced."
        }
        actions={
          <Link href="/products" className="btn-outline">
            <IcProducts className="h-4 w-4" /> {ar ? "المنتجات" : "Products"}
          </Link>
        }
      />
      {error && <Card className="mb-4 p-4 text-sm text-red-700">{errorText(error, ar)}</Card>}
      {loading && !report && <Card className="p-6 text-sm text-ink-soft">{ar ? "جارٍ التحميل…" : "Loading…"}</Card>}
      {report && !report.aiEnabled && (
        <Card className="mb-4 p-4 text-sm text-amber-800">{errorText("ai_off", ar)}</Card>
      )}
      {report && (
        <div className="space-y-6">
          <Section kind="products" data={report.products} aiOn={report.aiEnabled} ar={ar} onChanged={load} />
          <Section kind="collections" data={report.collections} aiOn={report.aiEnabled} ar={ar} onChanged={load} />
        </div>
      )}
    </div>
  );
}

function Section({ kind, data, aiOn, ar, onChanged }: { kind: Kind; data: SectionReport; aiOn: boolean; ar: boolean; onChanged: () => void }) {
  const [includeFlagged, setIncludeFlagged] = useState(false);
  const [busy, setBusy] = useState<null | "translate" | "seo">(null);
  const [results, setResults] = useState<ItemResult[]>([]);
  const [pending, setPending] = useState<PlanItem[]>([]);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  /** What the results table shows: translations or SEO fills. */
  const [mode, setMode] = useState<"translate" | "seo">("translate");
  const products = kind === "products";

  async function translateNext() {
    setBusy("translate");
    setMode("translate");
    setNote(null);
    setResults([]);
    const next = await nextToTranslate(kind, includeFlagged);
    if (!next.ok) {
      setNote({ ok: false, text: errorText(next.error, ar) });
      setBusy(null);
      return;
    }
    if (!next.data.length) {
      setNote({ ok: true, text: ar ? "لا يوجد ما يحتاج ترجمة." : "Nothing left to translate." });
      setBusy(null);
      return;
    }
    setPending(next.data);
    // One request per item, PARALLEL at a time; each result shows as it lands.
    const queue = [...next.data];
    const worker = async () => {
      for (let it = queue.shift(); it; it = queue.shift()) {
        const item = it;
        const r = await translateOne(kind, item.id, includeFlagged).catch((e: unknown) => ({ ok: false as const, error: String(e) }));
        const res: ItemResult = r.ok
          ? r.data
          : { id: item.id, handle: item.handle, name: item.name, to: item.to, status: "failed", reason: errorText(r.error, ar) };
        setResults((rs) => [...rs, res]);
        setPending((ps) => ps.filter((p) => p.id !== item.id));
      }
    };
    await Promise.all(Array.from({ length: Math.min(PARALLEL, queue.length) }, worker));
    setBusy(null);
    onChanged();
  }

  async function fillSeo() {
    setBusy("seo");
    setMode("seo");
    setNote(null);
    setResults([]);
    const all: ItemResult[] = [];
    // A batch per request until none are left (or a batch makes no progress).
    for (let round = 0; round < 50; round++) {
      const r = await fillSeoBatch();
      if (!r.ok) {
        setNote({ ok: false, text: errorText(r.error, ar) });
        break;
      }
      all.push(...r.data.results);
      setResults([...all]);
      if (!r.data.remaining || !r.data.results.some((x) => x.status === "ok")) break;
    }
    const ok = all.filter((x) => x.status === "ok").length;
    setNote((n) => n ?? { ok: true, text: ar ? `تمت إضافة SEO لـ ${ok} ترجمة.` : `SEO filled on ${ok} translation(s).` });
    setBusy(null);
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
      <h2 className="mb-3 text-base font-semibold text-ink">
        {products ? (ar ? "المنتجات" : "Products") : ar ? "المجموعات" : "Collections"}
      </h2>

      <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-4">
        {stat(ar ? "مترجمة" : "Translated", data.translated, "text-emerald-700")}
        {stat(ar ? "تحتاج ترجمة" : "Need translating", data.needed, data.needed ? "text-amber-700" : "text-ink")}
        {stat(ar ? "مشاكل في النص الأصلي" : "Source problems", data.flagged.length, data.flagged.length ? "text-red-700" : "text-ink")}
        {products
          ? stat(ar ? "ترجمات بدون SEO" : "Translations missing SEO", data.seoMissing, data.seoMissing ? "text-amber-700" : "text-ink")
          : stat(ar ? "بدون نص" : "No text", data.empty)}
      </div>

      <div className="mb-4 flex flex-wrap items-center gap-3">
        <button className="btn-primary" disabled={!!busy || !aiOn} onClick={translateNext}>
          {busy === "translate"
            ? ar ? "جارٍ الترجمة…" : "Translating…"
            : ar ? "ترجمة الـ 10 التالية" : "Translate next 10"}
        </button>
        {products && (
          <button className="btn-outline" disabled={!!busy || !data.seoMissing} onClick={fillSeo}>
            {busy === "seo" ? (ar ? "جارٍ الإضافة…" : "Filling…") : ar ? "إضافة SEO الناقص" : "Fill missing SEO"}
          </button>
        )}
        <label className="flex items-center gap-2 text-sm text-ink-soft">
          <input type="checkbox" checked={includeFlagged} disabled={!!busy} onChange={(e) => setIncludeFlagged(e.target.checked)} />
          {ar ? "تضمين ما فيه مشاكل في النص الأصلي" : "Include items with source problems"}
        </label>
      </div>

      {note && <p className={`mb-3 text-sm ${note.ok ? "text-emerald-700" : "text-red-700"}`}>{note.text}</p>}

      {(results.length > 0 || pending.length > 0) && (
        <div className="mb-4 overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-start text-xs text-ink-muted">
                <th className="py-1 text-start font-medium">{products ? (ar ? "المنتج" : "Product") : ar ? "المجموعة" : "Collection"}</th>
                <th className="py-1 text-start font-medium">{ar ? "النتيجة" : "Result"}</th>
                <th className="py-1 text-start font-medium">{mode === "seo" ? (ar ? "عنوان SEO" : "SEO title") : ar ? "العنوان الجديد" : "New title"}</th>
              </tr>
            </thead>
            <tbody>
              {results.map((r) => (
                <tr key={`${r.id}-${r.status}`} className="border-t border-line align-top">
                  <td className="py-2 pe-3">
                    <Link href={editorHref(kind, r)} className="text-brand hover:underline">{r.name || r.handle}</Link>
                  </td>
                  <td className="py-2 pe-3">
                    {r.status === "ok" ? (
                      <Badge className="bg-emerald-50 text-emerald-700">{ar ? "تم" : "OK"}</Badge>
                    ) : r.status === "skipped" ? (
                      <Badge className="bg-slate-100 text-slate-700">{ar ? "تخطّي" : "Skipped"}</Badge>
                    ) : (
                      <Badge className="bg-red-50 text-red-700">{ar ? "فشل" : "Failed"}</Badge>
                    )}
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
              {pending.map((p) => (
                <tr key={`p-${p.id}`} className="border-t border-line text-ink-soft">
                  <td className="py-2 pe-3">{p.name || p.handle}</td>
                  <td className="py-2 pe-3" colSpan={2}>{ar ? "قيد الترجمة…" : "Translating…"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {data.flagged.length > 0 && (
        <div>
          <h3 className="mb-1 text-sm font-semibold text-ink">{ar ? "مشاكل في النص الأصلي" : "Source problems"}</h3>
          <p className="mb-2 text-xs text-ink-soft">
            {ar
              ? "تُتخطّى عند الترجمة حتى يُصلَح النص (أو فعّلي الخيار أعلاه)، حتى لا يُنسخ الخطأ إلى اللغة الأخرى."
              : "Skipped when translating until the text is fixed (or tick the option above), so the mistake is not copied into the other language."}
          </p>
          <ul className="divide-y divide-line rounded-lg border border-line text-sm">
            {data.flagged.map((f) => (
              <li key={f.id} className="flex flex-wrap items-start justify-between gap-2 px-3 py-2">
                <Link href={editorHref(kind, f)} className="text-brand hover:underline">{f.name || f.handle}</Link>
                <span className="text-xs text-red-700" dir="ltr">{f.problems.join("; ")}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </Card>
  );
}
