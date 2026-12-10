"use client";

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { IcChevron, IcX } from "@/components/icons";
import {
  starterTemplates,
  renderEmailHtml,
  newBlock,
  SAMPLE_CONTEXT,
  STARTER_CATEGORIES,
  FEATURED_COLLECTIONS,
  STARTER_META,
  DEFAULT_THEME,
  type EmailTemplate,
  type StarterCategory,
  needsEmailSanitizer,
} from "@/lib/email";
import { useEmailSanitizer } from "@/components/email/use-email-sanitizer";
import { useTemplates } from "@/lib/email-store";
import { createTemplateAction, listCampaignsAction, type CampaignView } from "./actions";

/**
 * Email → Templates, laid out like Shopify Messaging's template library:
 * Featured / Templates / Your emails down the side, a count and a sort above a
 * grid of tall email previews, and a preview dialog with Cancel / Select.
 */

type View = "all" | StarterCategory | "saved" | "sent" | "drafts";
type Sort = "featured" | "az" | "za";
const PER_PAGE = 12;
const L = (ar: boolean, en: string, a: string) => (ar ? a : en);

function uuid(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) return crypto.randomUUID();
  return "t-" + Math.random().toString(36).slice(2) + Date.now().toString(36);
}

type Card = { key: string; template: EmailTemplate; name: string; meta?: string; onOpen: () => void; menu?: { label: string; onClick: () => void; danger?: boolean }[] };

export function TemplatesGallery({ ar }: { ar: boolean }) {
  const router = useRouter();
  const [templates, setTemplates, ready] = useTemplates();
  const [campaigns, setCampaigns] = useState<CampaignView[] | null>(null);
  const [view, setView] = useState<View>("all");
  const [sort, setSort] = useState<Sort>("featured");
  const [page, setPage] = useState(0);
  const [preview, setPreview] = useState<{ template: EmailTemplate; name: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    listCampaignsAction().then((r) => setCampaigns(r.ok ? r.data.campaigns : []));
  }, []);
  useEffect(() => setPage(0), [view, sort]);

  const starters = useMemo(() => starterTemplates(), []);
  const starterName = (t: EmailTemplate) => (ar ? STARTER_META[t.id]?.ar ?? t.name : t.name);
  const byId = useMemo(() => new Map(templates.map((t) => [t.id, t])), [templates]);
  const fmt = (iso: string | number) => new Date(iso).toLocaleDateString(ar ? "ar-EG" : "en-GB", { day: "numeric", month: "short", year: "numeric" });

  async function create(from: EmailTemplate, name: string) {
    setBusy(true);
    setError(null);
    const id = uuid();
    // A copy of a saved template is an email, not another saved template.
    const t: EmailTemplate = { ...structuredClone(from), id, name, theme: { ...from.theme, savedTemplate: undefined }, updatedAt: Date.now() };
    // Saved before the editor opens it, so the editor finds it.
    const r = await createTemplateAction(t);
    setBusy(false);
    if (!r.ok) return setError(r.error);
    setTemplates((prev) => [r.data, ...prev]);
    router.push(`/email/editor/${id}`);
  }
  function codeYourOwn() {
    const blank = starters.find((s) => s.id === "blank");
    const theme = blank?.theme ?? DEFAULT_THEME;
    void create({ id: "", name: "", subject: "", preheader: "", theme, blocks: [newBlock("html"), newBlock("footer")], updatedAt: 0 }, L(ar, "Custom code email", "إيميل بكود مخصص"));
  }
  function duplicate(t: EmailTemplate) {
    setTemplates((prev) => [{ ...structuredClone(t), id: uuid(), name: `${t.name} ${L(ar, "copy", "(نسخة)")}`, updatedAt: Date.now() }, ...prev]);
  }
  function remove(t: EmailTemplate) {
    if (!window.confirm(L(ar, `Delete "${t.name}"? This can't be undone.`, `حذف القالب «${t.name}»؟`))) return;
    setTemplates((prev) => prev.filter((x) => x.id !== t.id));
  }

  // ---- what the grid shows ----
  const cards: Card[] = useMemo(() => {
    const sortBy = <T,>(list: T[], name: (x: T) => string, featured: (x: T) => number) =>
      [...list].sort((a, b) => (sort === "az" ? name(a).localeCompare(name(b)) : sort === "za" ? name(b).localeCompare(name(a)) : featured(a) - featured(b)));

    if (view === "saved") {
      // Templates saved from the editor (⋯ → Save as template). Choosing one starts a new email from it.
      const saved = templates.filter((t) => t.theme.savedTemplate);
      return sortBy(saved, (t) => t.name, (t) => -t.updatedAt).map((t) => ({
        key: t.id,
        template: t,
        name: t.name || L(ar, "Untitled", "بدون اسم"),
        meta: L(ar, "Saved ", "اتحفظ ") + fmt(t.updatedAt),
        onOpen: () => setPreview({ template: t, name: t.name }),
        menu: [
          { label: L(ar, "Use template", "استخدام القالب"), onClick: () => void create(t, t.name) },
          { label: L(ar, "Preview", "معاينة"), onClick: () => setPreview({ template: t, name: t.name }) },
          { label: L(ar, "Duplicate", "نسخ"), onClick: () => duplicate(t) },
          { label: L(ar, "Delete", "حذف"), onClick: () => remove(t), danger: true },
        ],
      }));
    }
    if (view === "sent" || view === "drafts") {
      const want = view === "sent" ? ["sent", "sending"] : ["draft", "scheduled"];
      const list = (campaigns ?? []).filter((c) => want.includes(c.status));
      return sortBy(list, (c) => c.name, (c) => -new Date(c.sentAt ?? c.createdAt).getTime()).flatMap((c) => {
        const t = c.templateId ? byId.get(c.templateId) : undefined;
        if (!t || t.theme.savedTemplate) return [];
        const meta =
          c.status === "scheduled" && c.scheduledAt
            ? L(ar, "Scheduled ", "مجدول ") + fmt(c.scheduledAt)
            : c.status === "draft"
              ? L(ar, "Draft · ", "مسودة · ") + fmt(c.createdAt)
              : L(ar, "Sent ", "اتبعت ") + fmt(c.sentAt ?? c.createdAt);
        return [{ key: c.id, template: { ...t, subject: c.subject || t.subject }, name: c.name, meta, onOpen: () => router.push(`/email/editor/${t.id}`) }];
      });
    }
    const list = starters.filter((t) => view === "all" || STARTER_META[t.id]?.categories.includes(view));
    return sortBy(list, starterName, (t) => STARTER_META[t.id]?.rank ?? 99).map((t) => ({
      key: t.id,
      template: t,
      name: starterName(t),
      onOpen: () => setPreview({ template: t, name: starterName(t) }),
    }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view, sort, templates, campaigns, starters, ar]);

  const total = cards.length;
  const pages = Math.max(1, Math.ceil(total / PER_PAGE));
  const shown = cards.slice(page * PER_PAGE, page * PER_PAGE + PER_PAGE);
  const loading = (view === "saved" && !ready) || ((view === "sent" || view === "drafts") && (!campaigns || !ready));

  const nav = (id: View, label: string) => (
    <button
      key={id}
      onClick={() => setView(id)}
      className={`flex w-full items-center gap-2 rounded-lg py-1.5 pe-3 ps-2 text-start text-[15px] ${view === id ? "bg-surface-hover font-semibold text-ink" : "text-ink hover:bg-surface-hover"}`}
    >
      <span className="w-4 shrink-0 text-center text-sm">{view === id ? "✓" : ""}</span>
      <span className="truncate">{label}</span>
    </button>
  );
  const heading = (t: string) => <div className="mb-1 mt-5 px-2 text-sm text-ink-muted first:mt-0">{t}</div>;
  const noun = view === "sent" || view === "drafts" ? L(ar, "emails", "إيميل") : L(ar, "templates", "قالب");

  return (
    <div className="flex flex-col gap-6 rounded-2xl border border-line bg-surface p-4 md:flex-row md:p-6">
      <nav className="shrink-0 md:w-60">
        {heading(L(ar, "Featured", "مميزة"))}
        {FEATURED_COLLECTIONS.map((c) => nav(c.id, ar ? c.ar : c.en))}
        {heading(L(ar, "Templates", "القوالب"))}
        {nav("all", L(ar, "All", "الكل"))}
        {STARTER_CATEGORIES.map((c) => nav(c.id, ar ? c.ar : c.en))}
        {heading(L(ar, "Your emails", "إيميلاتك"))}
        {nav("saved", L(ar, "Your templates", "قوالبك"))}
        {nav("sent", L(ar, "Recently sent", "اتبعتت مؤخرًا"))}
        {nav("drafts", L(ar, "Drafts", "المسودات"))}
        <button onClick={codeYourOwn} disabled={busy} className="flex w-full items-center gap-2 rounded-lg py-1.5 pe-3 ps-2 text-start text-[15px] text-ink hover:bg-surface-hover">
          <span className="w-4 shrink-0" />
          {L(ar, "Code your own", "اكتب الكود بنفسك")}
        </button>
      </nav>

      <section className="min-w-0 flex-1">
        <div className="mb-4 flex items-center gap-3">
          <div className="text-[15px] text-ink-muted">
            {total === 0 ? `0 ${noun}` : `${page * PER_PAGE + 1}-${Math.min(total, (page + 1) * PER_PAGE)} ${L(ar, "of", "من")} ${total} ${noun}`}
          </div>
          <label className="relative ms-auto">
            <select
              value={sort}
              onChange={(e) => setSort(e.target.value as Sort)}
              className="h-10 appearance-none rounded-xl border border-line bg-surface pe-9 ps-4 text-[15px] text-ink outline-none hover:bg-surface-hover focus:border-ink"
            >
              <option value="featured">{view === "saved" || view === "sent" || view === "drafts" ? L(ar, "Most recent", "الأحدث") : L(ar, "Featured", "مميزة")}</option>
              <option value="az">{L(ar, "Name A–Z", "الاسم أ–ي")}</option>
              <option value="za">{L(ar, "Name Z–A", "الاسم ي–أ")}</option>
            </select>
            <svg viewBox="0 0 16 16" className="pointer-events-none absolute end-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink" fill="none" stroke="currentColor" strokeWidth="1.5"><path d="m5 6 3-3 3 3M5 10l3 3 3-3" /></svg>
          </label>
        </div>

        {error && <p className="mb-3 rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-700">{error}</p>}

        {loading ? (
          <p className="py-24 text-center text-sm text-ink-soft">{L(ar, "Loading…", "جاري التحميل…")}</p>
        ) : total === 0 ? (
          <div className="flex flex-col items-center gap-2 py-24 text-center">
            <div className="text-[15px] font-semibold text-ink">
              {view === "sent" ? L(ar, "Nothing sent yet", "مفيش حاجة اتبعتت لسه") : view === "drafts" ? L(ar, "No drafts", "مفيش مسودات") : L(ar, "No saved templates yet", "مفيش قوالب محفوظة لسه")}
            </div>
            <p className="max-w-xs text-sm text-ink-soft">
              {view === "saved"
                ? L(ar, "In the email editor, use ⋯ → Save as template and it shows up here.", "في محرر الإيميل، استخدمي ⋯ ← حفظ كقالب، وهيظهر هنا.")
                : L(ar, "Pick a template, make it yours, and it shows up here.", "اختاري قالب وعدّليه، وهيظهر هنا.")}
            </p>
            <button onClick={() => setView("all")} className="mt-2 h-9 rounded-full bg-black px-4 text-sm font-semibold text-white">{L(ar, "Browse templates", "تصفح القوالب")}</button>
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-6 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
            {shown.map((c) => (
              <Tile key={c.key} card={c} ar={ar} />
            ))}
          </div>
        )}

        {pages > 1 && (
          <div className="mt-6 inline-flex overflow-hidden rounded-xl bg-surface-page">
            <button disabled={page === 0} onClick={() => setPage((p) => p - 1)} aria-label={L(ar, "Previous", "السابق")} className="flex h-9 w-9 items-center justify-center text-ink hover:bg-surface-hover disabled:text-ink-soft disabled:opacity-50">
              <IcChevron className="h-4 w-4 rotate-180 rtl:rotate-0" />
            </button>
            <button disabled={page >= pages - 1} onClick={() => setPage((p) => p + 1)} aria-label={L(ar, "Next", "التالي")} className="flex h-9 w-9 items-center justify-center border-s border-line text-ink hover:bg-surface-hover disabled:text-ink-soft disabled:opacity-50">
              <IcChevron className="h-4 w-4 rtl:rotate-180" />
            </button>
          </div>
        )}
      </section>

      {preview && (
        <PreviewDialog
          ar={ar}
          template={preview.template}
          name={preview.name}
          busy={busy}
          onClose={() => setPreview(null)}
          onSelect={() => create(preview.template, preview.name)}
        />
      )}
    </div>
  );
}

// ---- pieces -----------------------------------------------------------------

function Tile({ card, ar }: { card: Card; ar: boolean }) {
  const [menu, setMenu] = useState(false);
  return (
    <div className="group relative overflow-hidden rounded-xl border border-line bg-surface shadow-[0_1px_2px_rgba(0,0,0,.06)] transition-shadow hover:shadow-[0_6px_18px_rgba(0,0,0,.12)]">
      <button onClick={card.onOpen} className="block w-full text-start" aria-label={card.name}>
        <EmailThumb template={card.template} />
        <div className="border-t border-line px-5 py-4">
          <div className="truncate text-[16px] text-ink">{card.name}</div>
          {card.meta && <div className="mt-0.5 truncate text-xs text-ink-soft">{card.meta}</div>}
        </div>
      </button>
      {card.menu && (
        <div className="absolute end-2 top-2">
          <button
            onClick={() => setMenu((m) => !m)}
            aria-label={L(ar, "More actions", "إجراءات أخرى")}
            className={`flex h-8 w-8 items-center justify-center rounded-lg bg-white/95 text-lg leading-none text-ink shadow ${menu ? "" : "opacity-0 group-hover:opacity-100 focus:opacity-100"}`}
          >
            ⋯
          </button>
          {menu && (
            <MenuPop onClose={() => setMenu(false)}>
              {card.menu.map((m) => (
                <button key={m.label} onClick={() => { setMenu(false); m.onClick(); }} className={`block w-full px-3 py-2 text-start text-sm hover:bg-surface-hover ${m.danger ? "text-rose-600" : "text-ink"}`}>
                  {m.label}
                </button>
              ))}
            </MenuPop>
          )}
        </div>
      )}
    </div>
  );
}

function MenuPop({ children, onClose }: { children: ReactNode; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    const id = setTimeout(() => document.addEventListener("mousedown", onDown), 0);
    return () => {
      clearTimeout(id);
      document.removeEventListener("mousedown", onDown);
    };
  }, [onClose]);
  return (
    <div ref={ref} className="absolute end-0 top-9 z-20 w-40 rounded-xl border border-line bg-surface py-1 shadow-xl">
      {children}
    </div>
  );
}

/** The top of the email, scaled to the card's width (like Shopify's tall previews). */
export function EmailThumb({ template }: { template: EmailTemplate }) {
  const box = useRef<HTMLSpanElement>(null);
  const [scale, setScale] = useState(0.6);
  const width = template.theme.width || 600;
  const sanitizer = useEmailSanitizer(needsEmailSanitizer(template));
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setScale(e.contentRect.width / width));
    ro.observe(el);
    return () => ro.disconnect();
  }, [width]);
  // Shown edge to edge: no outer page colour or padding around the email.
  const html = useMemo(
    () =>
      renderEmailHtml({ ...template, theme: { ...template.theme, pageBg: template.theme.cardBg, radius: 0, border: "" } }, SAMPLE_CONTEXT).replace(
        'style="padding:24px 12px"',
        'style="padding:0"',
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `sanitizer` changes once the Custom Liquid cleaner has loaded
    [template, sanitizer],
  );
  return (
    <span ref={box} dir="ltr" className="relative block aspect-[1/1.02] overflow-hidden" style={{ background: template.theme.cardBg }}>
      <iframe
        title=""
        srcDoc={html}
        tabIndex={-1}
        loading="lazy"
        scrolling="no"
        style={{ width, height: Math.ceil(width * 1.02) + 4, transform: `scale(${scale})` }}
        className="pointer-events-none absolute left-0 top-0 origin-top-left border-0"
      />
    </span>
  );
}

function PreviewDialog({ ar, template, name, busy, onClose, onSelect }: { ar: boolean; template: EmailTemplate; name: string; busy: boolean; onClose: () => void; onSelect: () => void }) {
  const sanitizer = useEmailSanitizer(needsEmailSanitizer(template));
  // eslint-disable-next-line react-hooks/exhaustive-deps -- `sanitizer` changes once the Custom Liquid cleaner has loaded
  const html = useMemo(() => renderEmailHtml({ ...template, theme: { ...template.theme, pageBg: "#ffffff" } }, SAMPLE_CONTEXT), [template, sanitizer]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-3 sm:p-8" onClick={onClose} role="dialog" aria-modal="true" aria-label={name}>
      <div className="flex h-full max-h-[90vh] w-full max-w-6xl flex-col overflow-hidden rounded-[22px] bg-surface shadow-2xl" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center border-b border-line bg-[#f1f1f1] px-5 py-4 dark:bg-surface-page">
          <h2 className="min-w-0 flex-1 truncate text-[17px] text-ink">{name}</h2>
          <button onClick={onClose} aria-label={L(ar, "Close", "إغلاق")} className="flex h-8 w-8 items-center justify-center rounded-lg text-ink-muted hover:bg-black/5">
            <IcX className="h-4 w-4" />
          </button>
        </div>
        <iframe title={name} srcDoc={html} className="min-h-0 w-full flex-1 border-0 bg-white" />
        <div className="flex justify-end gap-2 border-t border-line px-5 py-3.5">
          <button onClick={onClose} className="h-9 rounded-full bg-[#ebebeb] px-4 text-sm font-medium text-ink hover:bg-[#e0e0e0] dark:bg-surface-page">
            {L(ar, "Cancel", "إلغاء")}
          </button>
          <button onClick={onSelect} disabled={busy} className="h-9 rounded-full bg-[#2b2b2b] px-4 text-sm font-semibold text-white shadow hover:bg-black disabled:opacity-50">
            {busy ? "…" : L(ar, "Select", "اختيار")}
          </button>
        </div>
      </div>
    </div>
  );
}
