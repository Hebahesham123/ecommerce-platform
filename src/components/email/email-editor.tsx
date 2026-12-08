"use client";

import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { IcChevron, IcCopy, IcDesktop, IcEye, IcEyeOff, IcMobile, IcRedo, IcSearch, IcTrash, IcUndo, IcX } from "@/components/icons";
import {
  BLOCK_LABELS,
  SAMPLE_CONTEXT,
  SECTION_GROUPS,
  blockHtml,
  fillDynamicProducts,
  newBlock,
  uid,
  type EmailBlock,
  type EmailProduct,
  type EmailTemplate,
  type SectionKind,
} from "@/lib/email";
import { useSegments } from "@/lib/email-store";
import {
  audienceCountAction,
  dynamicProductsAction,
  getSenderAction,
  openDraftAction,
  saveCampaignDraftAction,
  syncCampaignAction,
  saveTemplateAction,
  sendCampaignAction,
  sendTestAction,
  shopInfoAction,
  type CampaignInput,
  type CampaignStatus,
  type DraftView,
  type SenderView,
} from "@/app/(admin)/email/actions";
import { errText } from "@/app/(admin)/email/email-errors";
import { EmailColors, SectionSettings } from "./section-settings";

/**
 * The email editor, laid out like a messaging app's: a top bar (device, undo,
 * send test, review), the selected section's settings on one side, and on the
 * other the email details (to, subject, preview text, from) above the email
 * itself, where every section can be selected, dragged, duplicated or removed
 * and new ones are added with "+".
 */

const L = (ar: boolean, en: string, a: string) => (ar ? a : en);
const BLUE = "#4a7bea";

type Device = "desktop" | "mobile";

// One request per template at a time, so a double mount can't make two drafts.
const opening = new Map<string, ReturnType<typeof openDraftAction>>();
function openDraft(templateId: string) {
  let p = opening.get(templateId);
  if (!p) {
    p = openDraftAction(templateId).finally(() => setTimeout(() => opening.delete(templateId), 2000));
    opening.set(templateId, p);
  }
  return p;
}

export function EmailEditor({ initial, ar }: { initial: EmailTemplate; ar: boolean }) {
  const router = useRouter();
  const [tpl, setTpl] = useState<EmailTemplate>(initial);
  const [selected, setSelected] = useState<string | null>(null);
  const [hover, setHover] = useState<string | null>(null);
  const [device, setDevice] = useState<Device>("desktop");
  const [status, setStatus] = useState<"saved" | "dirty" | "saving" | "error">("saved");
  const [saveError, setSaveError] = useState<string | null>(null);
  const [menuAt, setMenuAt] = useState<number | null>(null); // insert index for "Add section"
  const [dragId, setDragId] = useState<string | null>(null);
  const [dropAt, setDropAt] = useState<number | null>(null);
  const [detailsOpen, setDetailsOpen] = useState(true);
  const [segmentId, setSegmentId] = useState<string | null>(null);
  const [sender, setSender] = useState<SenderView | null>(null);
  const [dynamic, setDynamic] = useState<EmailProduct[]>([]);
  const [testOpen, setTestOpen] = useState(false);
  const [reviewOpen, setReviewOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [segments] = useSegments();
  const [campaign, setCampaign] = useState<DraftView | null>(null);
  const campaignRef = useRef<DraftView | null>(null);
  campaignRef.current = campaign;
  const nameRef = useRef<HTMLInputElement>(null);

  // ---- history (undo / redo) ----
  const past = useRef<EmailTemplate[]>([]);
  const future = useRef<EmailTemplate[]>([]);
  const lastPush = useRef(0);
  const [, force] = useState(0);
  const update = useCallback((next: EmailTemplate | ((t: EmailTemplate) => EmailTemplate)) => {
    setTpl((cur) => {
      const resolved = typeof next === "function" ? (next as (t: EmailTemplate) => EmailTemplate)(cur) : next;
      if (resolved === cur) return cur;
      // Typing makes many small changes; keep one undo step per pause.
      const now = Date.now();
      if (now - lastPush.current > 700) {
        past.current.push(cur);
        if (past.current.length > 100) past.current.shift();
      }
      lastPush.current = now;
      future.current = [];
      return resolved;
    });
    setStatus("dirty");
    force((n) => n + 1);
  }, []);
  const undo = useCallback(() => {
    const prev = past.current.pop();
    if (!prev) return;
    setTpl((cur) => {
      future.current.push(cur);
      return prev;
    });
    lastPush.current = 0;
    setStatus("dirty");
    force((n) => n + 1);
  }, []);
  const redo = useCallback(() => {
    const next = future.current.pop();
    if (!next) return;
    setTpl((cur) => {
      past.current.push(cur);
      return next;
    });
    lastPush.current = 0;
    setStatus("dirty");
    force((n) => n + 1);
  }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (el.closest("input, textarea, [contenteditable]")) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
        e.preventDefault();
        if (e.shiftKey) redo();
        else undo();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "y") {
        e.preventDefault();
        redo();
      } else if (e.key === "Escape") {
        setSelected(null);
        setMenuAt(null);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [undo, redo]);

  // ---- saving: a second after the last change ----
  const latest = useRef(tpl);
  latest.current = tpl;
  // The current campaign details, for the autosave (set below, once they're known).
  const inputRef = useRef<(code?: string) => CampaignInput>(() => ({ id: null, name: "", subject: "", preheader: "", templateId: null, segmentId: null, discountCode: "" }));
  const persist = useCallback(async (): Promise<boolean> => {
    const sending = latest.current;
    setStatus("saving");
    const r = await saveTemplateAction(sending);
    if (!r.ok) {
      setStatus("error");
      setSaveError(r.error);
      return false;
    }
    const c = campaignRef.current;
    if (c) {
      const s = await syncCampaignAction(inputRef.current(c.discountCode));
      if (!s.ok) {
        setStatus("error");
        setSaveError(s.error);
        return false;
      }
    }
    setSaveError(null);
    // Changed again while it was saving: the next autosave picks that up.
    setStatus(latest.current === sending ? "saved" : "dirty");
    return true;
  }, []);
  useEffect(() => {
    if (status !== "dirty") return;
    const t = setTimeout(() => void persist(), 1000);
    return () => clearTimeout(t);
  }, [tpl, status, persist]);
  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => {
      if (status === "dirty" || status === "saving") e.preventDefault();
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [status]);

  // Opening an email makes it a draft email (or reopens the one it already is).
  useEffect(() => {
    openDraft(initial.id).then((r) => {
      if (!r.ok) return;
      setCampaign(r.data);
      setSegmentId(r.data.segmentId);
    });
  }, [initial.id]);

  useEffect(() => {
    getSenderAction().then((r) => r.ok && setSender(r.data));
    dynamicProductsAction().then((r) => r.ok && setDynamic(r.data));
  }, []);

  // ---- section operations ----
  const blocks = tpl.blocks;
  const setBlocks = (fn: (bs: EmailBlock[]) => EmailBlock[]) => update((t) => ({ ...t, blocks: fn(t.blocks) }));
  const insert = (kind: SectionKind, at: number) => {
    const blk = newBlock(kind);
    setBlocks((bs) => [...bs.slice(0, at), blk, ...bs.slice(at)]);
    setSelected(blk.id);
    setMenuAt(null);
  };
  const duplicate = (id: string) => {
    const i = blocks.findIndex((b) => b.id === id);
    if (i < 0) return;
    const copy = { ...structuredClone(blocks[i]), id: uid() } as EmailBlock;
    setBlocks((bs) => [...bs.slice(0, i + 1), copy, ...bs.slice(i + 1)]);
    setSelected(copy.id);
  };
  const remove = (id: string) => {
    setBlocks((bs) => bs.filter((b) => b.id !== id || b.type === "footer"));
    if (selected === id) setSelected(null);
  };
  const move = (id: string, to: number) => {
    setBlocks((bs) => {
      const from = bs.findIndex((b) => b.id === id);
      if (from < 0 || bs[from].type === "footer" || (from === 0 && bs[0].type === "logo")) return bs;
      // Nothing goes above a header at the top, or below the footer.
      const min = bs[0]?.type === "logo" ? 1 : 0;
      const fi = bs.findIndex((b) => b.type === "footer");
      const max = fi < 0 ? bs.length : fi;
      const t = Math.min(max, Math.max(min, to));
      const next = [...bs];
      const [blk] = next.splice(from, 1);
      next.splice(t > from ? t - 1 : t, 0, blk);
      return next;
    });
  };
  const changeBlock = (b: EmailBlock) => setBlocks((bs) => bs.map((x) => (x.id === b.id ? b : x)));

  const sel = blocks.find((b) => b.id === selected) ?? null;
  const [shop, setShop] = useState<Record<string, string>>({});
  useEffect(() => {
    shopInfoAction().then((r) => r.ok && setShop(r.data));
  }, []);
  const ctx = useMemo(() => ({ ...SAMPLE_CONTEXT, ...shop, shop_name: shop.shop_name || sender?.fromName || SAMPLE_CONTEXT.shop_name }), [sender, shop]);
  const shown = useMemo(() => fillDynamicProducts(tpl, dynamic), [tpl, dynamic]);
  const width = device === "mobile" ? 375 : tpl.theme.width;
  const usesCode = JSON.stringify(tpl.blocks).includes("{{discount_code}}") || tpl.subject.includes("{{discount_code}}");
  const canUndo = past.current.length > 0;
  const canRedo = future.current.length > 0;

  async function back() {
    if (status !== "saved" && !(await persist())) return;
    router.push("/email?tab=templates");
  }

  const campaignInput = (discountCode = campaign?.discountCode ?? ""): CampaignInput => ({
    id: campaign?.id ?? null,
    name: tpl.name || tpl.subject || "Email",
    subject: tpl.subject,
    preheader: tpl.preheader,
    templateId: tpl.id,
    segmentId,
    discountCode,
  });
  inputRef.current = campaignInput;

  return (
    <div className="-mx-4 -my-5 flex min-h-[calc(100vh-4.5rem)] flex-col bg-surface-page md:-mx-6 md:-my-6">
      {/* ---- top bar ---- */}
      <div className="sticky top-0 z-30 flex flex-wrap items-center gap-2 border-b border-line bg-surface px-4 py-2.5">
        <button onClick={back} aria-label={L(ar, "Back", "رجوع")} className="btn-ghost h-9 w-9 p-0 text-ink-muted">
          <IcChevron className="h-4 w-4 rotate-180 rtl:rotate-0" />
        </button>
        <input
          ref={nameRef}
          value={tpl.name}
          onChange={(e) => update((t) => ({ ...t, name: e.target.value }))}
          className="min-w-0 max-w-xs flex-1 rounded-md bg-transparent px-2 py-1 text-[15px] font-semibold text-ink outline-none hover:bg-surface-hover focus:bg-surface-hover"
          aria-label={L(ar, "Template name", "اسم القالب")}
        />
        {campaign && <StatusBadge status={campaign.status} ar={ar} />}
        <span className={`text-sm ${status === "error" ? "text-rose-600" : "text-ink-muted"}`} title={saveError ?? undefined}>
          {status === "saving" ? L(ar, "Saving…", "جاري الحفظ…") : status === "dirty" ? L(ar, "Unsaved changes", "تعديلات مش متحفوظة") : status === "error" ? L(ar, "Not saved", "ما اتحفظش") : L(ar, "All changes saved", "كل التعديلات اتحفظت")}
        </span>

        <div className="ms-auto flex items-center gap-2">
          <div className="flex rounded-lg bg-surface-page p-0.5">
            {(["desktop", "mobile"] as Device[]).map((d) => (
              <button
                key={d}
                onClick={() => setDevice(d)}
                aria-pressed={device === d}
                title={d === "desktop" ? L(ar, "Desktop", "كمبيوتر") : L(ar, "Mobile", "موبايل")}
                className={`flex h-8 w-9 items-center justify-center rounded-md ${device === d ? "bg-surface text-ink shadow-sm" : "text-ink-muted hover:text-ink"}`}
              >
                {d === "desktop" ? <IcDesktop className="h-4 w-4" /> : <IcMobile className="h-4 w-4" />}
              </button>
            ))}
          </div>
          <div className="flex rounded-lg bg-surface-page p-0.5">
            <button onClick={undo} disabled={!canUndo} title={L(ar, "Undo", "تراجع")} className="flex h-8 w-9 items-center justify-center rounded-md text-ink hover:bg-surface disabled:text-ink-soft disabled:opacity-50">
              <IcUndo className="h-4 w-4" />
            </button>
            <button onClick={redo} disabled={!canRedo} title={L(ar, "Redo", "إعادة")} className="flex h-8 w-9 items-center justify-center rounded-md text-ink hover:bg-surface disabled:text-ink-soft disabled:opacity-50">
              <IcRedo className="h-4 w-4" />
            </button>
          </div>
          <div className="relative">
            <button onClick={() => setMoreOpen((o) => !o)} aria-label={L(ar, "More actions", "إجراءات أخرى")} className="flex h-9 w-9 items-center justify-center rounded-lg text-lg leading-none text-ink hover:bg-surface-hover">⋯</button>
            {moreOpen && (
              <Popover onClose={() => setMoreOpen(false)} className="end-0 top-11 w-52">
                <MenuItem onClick={() => { setMoreOpen(false); void persist(); }}>{L(ar, "Save now", "احفظ دلوقتي")}</MenuItem>
                <MenuItem onClick={() => { setMoreOpen(false); nameRef.current?.select(); }}>{L(ar, "Rename", "تغيير الاسم")}</MenuItem>
                <MenuItem onClick={() => { setMoreOpen(false); setSelected(null); }}>{L(ar, "Email colors", "ألوان الإيميل")}</MenuItem>
                <MenuItem onClick={() => { setMoreOpen(false); void back(); }}>{L(ar, "Back to templates", "الرجوع للقوالب")}</MenuItem>
              </Popover>
            )}
          </div>
          <div className="relative">
            <button onClick={() => setTestOpen((o) => !o)} className="h-9 rounded-full bg-surface-page px-4 text-sm font-semibold text-ink hover:bg-surface-hover">
              {L(ar, "Send test", "إرسال تجربة")}
            </button>
            {testOpen && (
              <SendTest
                ar={ar}
                onClose={() => setTestOpen(false)}
                onSend={async (to) => {
                  if (!(await persist())) return { ok: false, text: errText(saveError ?? "save_failed", ar) };
                  const r = await sendTestAction(campaignInput(SAMPLE_CONTEXT.discount_code), to);
                  return r.ok ? { ok: true, text: L(ar, `Test sent to ${to}`, `اتبعتت تجربة لـ ${to}`) } : { ok: false, text: errText(r.error, ar) };
                }}
              />
            )}
          </div>
          <button onClick={() => setReviewOpen(true)} className="h-9 rounded-full bg-black px-4 text-sm font-semibold text-white hover:bg-black/85">
            {L(ar, "Review", "مراجعة")}
          </button>
        </div>
      </div>

      {saveError && status === "error" && (
        <div className="bg-rose-50 px-4 py-2 text-sm text-rose-700">{L(ar, "Not saved: ", "ما اتحفظش: ")}{errText(saveError, ar)}</div>
      )}

      <div className="flex min-h-0 flex-1 flex-col gap-3 p-3 lg:flex-row">
        {/* ---- settings panel ---- */}
        <aside className="shrink-0 overflow-hidden rounded-2xl border border-line bg-surface lg:sticky lg:top-[4.25rem] lg:max-h-[calc(100vh-6rem)] lg:w-[340px] lg:overflow-y-auto">
          {sel ? (
            <SectionSettings key={sel.id} block={sel} onChange={changeBlock} onClose={() => setSelected(null)} ar={ar} />
          ) : (
            <EmailColors theme={tpl.theme} onChange={(theme) => update((t) => ({ ...t, theme }))} ar={ar} />
          )}
        </aside>

        {/* ---- details + canvas ---- */}
        <main className="relative min-w-0 flex-1 overflow-hidden rounded-2xl border border-line bg-surface" onClick={() => { setSelected(null); setMenuAt(null); }}>
          <div className="border-b border-line" onClick={(e) => e.stopPropagation()}>
            <button onClick={() => setDetailsOpen((o) => !o)} className="flex w-full items-center px-6 py-4 text-start">
              <span className="flex-1 text-[15px] font-semibold text-ink">{L(ar, "Email details", "تفاصيل الإيميل")}</span>
              <IcChevron className={`h-4 w-4 text-ink transition ${detailsOpen ? "-rotate-90" : "rotate-90"}`} />
            </button>
            {detailsOpen && (
              <div className="px-6 pb-2">
                <DetailRow label={L(ar, "To", "إلى")}>
                  <SegmentSelect ar={ar} value={segmentId} onChange={(v) => { setSegmentId(v); setStatus("dirty"); }} segments={segments} />
                </DetailRow>
                <DetailRow label={L(ar, "Subject", "الموضوع")}>
                  <input dir="auto" value={tpl.subject} onChange={(e) => update((t) => ({ ...t, subject: e.target.value }))} className="w-full bg-transparent py-1 text-sm text-ink outline-none" />
                </DetailRow>
                <DetailRow label={L(ar, "Preview text", "نص المعاينة")}>
                  <input dir="auto" value={tpl.preheader} onChange={(e) => update((t) => ({ ...t, preheader: e.target.value }))} className="w-full bg-transparent py-1 text-sm text-ink outline-none" />
                </DetailRow>
                <DetailRow label={L(ar, "From", "من")} last>
                  {sender?.configured ? (
                    <span className="text-sm text-ink">{sender.fromName ? `${sender.fromName} - ` : ""}{sender.fromEmail}</span>
                  ) : (
                    <a href="/email?tab=sender" className="text-sm text-brand-600 hover:underline">{L(ar, "Set up a sending address", "اضبطي إيميل الإرسال")}</a>
                  )}
                </DetailRow>
              </div>
            )}
          </div>

          <div className="relative px-4 pb-24 pt-8" onClickCapture={(e) => { if ((e.target as HTMLElement).closest("a")) e.preventDefault(); }}>
            <div
              className="relative mx-auto transition-[width] duration-200"
              style={{ width, maxWidth: "100%", background: shown.theme.cardBg, border: shown.theme.border ? `1px solid ${shown.theme.border}` : undefined, borderRadius: shown.theme.radius ?? 16 }}
              dir="ltr"
            >
              {blocks.length === 0 && (
                <div className="flex items-center gap-2 bg-rose-50 px-6 py-6 text-sm text-rose-800">
                  <span className="flex h-4 w-4 items-center justify-center rounded-full bg-rose-600 text-[10px] font-bold text-white">!</span>
                  {L(ar, "Add at least 1 section.", "ضيفي سكشن واحد على الأقل.")}
                </div>
              )}
              {shown.blocks.map((b, i) => {
                const isSel = selected === b.id;
                const isHover = hover === b.id && !dragId;
                const label = ar ? BLOCK_LABELS[b.type].ar : BLOCK_LABELS[b.type].en;
                // The header is fixed in place like Shopify's: it can only be hidden, not moved, copied or deleted.
                const isHeader = b.type === "logo";
                // The footer is fixed too, and can't even be hidden: it carries the unsubscribe link.
                const isFooter = b.type === "footer";
                const locked = isHeader || isFooter;
                return (
                  <Fragment key={b.id}>
                    {!(i === 0 && isHeader) && (
                      <Inserter ar={ar} open={menuAt === i} onOpen={() => setMenuAt(menuAt === i ? null : i)} onPick={(k) => insert(k, i)} onClose={() => setMenuAt(null)} dropHere={dropAt === i && dragId !== null} />
                    )}
                    <div
                      className="relative"
                      draggable={dragId === b.id}
                      onDragStart={(e) => {
                        e.dataTransfer.effectAllowed = "move";
                        e.dataTransfer.setData("text/plain", b.id);
                      }}
                      onDragEnd={() => {
                        setDragId(null);
                        setDropAt(null);
                      }}
                      onDragOver={(e) => {
                        if (!dragId) return;
                        e.preventDefault();
                        const r = e.currentTarget.getBoundingClientRect();
                        setDropAt(e.clientY < r.top + r.height / 2 ? i : i + 1);
                      }}
                      onDrop={(e) => {
                        e.preventDefault();
                        if (dragId && dropAt != null) move(dragId, dropAt);
                        setDragId(null);
                        setDropAt(null);
                      }}
                      onMouseEnter={() => setHover(b.id)}
                      onMouseLeave={() => setHover((h) => (h === b.id ? null : h))}
                      onClick={(e) => {
                        e.stopPropagation();
                        setSelected(b.id);
                        setMenuAt(null);
                      }}
                      style={{ opacity: dragId === b.id ? 0.4 : 1, cursor: "pointer" }}
                    >
                      {/* no-grid: keep the dashboard's table striping and cell borders out of the email. */}
                      <table className="no-grid" width="100%" cellPadding={0} cellSpacing={0} style={{ borderCollapse: "collapse", opacity: b.hidden ? 0.35 : 1 }}>
                        <tbody dangerouslySetInnerHTML={{ __html: blockHtml({ ...b, hidden: false }, shown.theme, ctx).replace(/<table /g, '<table class="no-grid" ') }} />
                      </table>
                      {(isSel || isHover) && (
                        <>
                          <div className="pointer-events-none absolute inset-0 z-10" style={{ boxShadow: `inset 0 0 0 2px ${BLUE}` }} />
                          <div className="absolute -top-6 left-0 z-20 flex h-6 items-center gap-1 rounded-t-md px-2 text-xs font-medium text-white" style={{ background: BLUE }}>
                            <svg viewBox="0 0 16 16" className="h-3 w-3" fill="none" stroke="currentColor" strokeWidth="1.4"><rect x="2.5" y="3" width="11" height="10" rx="1.5" /><path d="M2.5 6.5h11" /></svg>
                            {label}
                          </div>
                        </>
                      )}
                      {isHeader && (isSel || isHover || b.hidden) && (
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            changeBlock({ ...b, hidden: !b.hidden });
                          }}
                          title={b.hidden ? L(ar, "Show header", "إظهار الهيدر") : L(ar, "Hide header", "إخفاء الهيدر")}
                          className="absolute -right-12 top-2 z-20 flex h-9 w-9 items-center justify-center rounded-lg border border-line bg-surface text-ink shadow-sm hover:bg-surface-hover"
                        >
                          {b.hidden ? <IcEye className="h-4 w-4" /> : <IcEyeOff className="h-4 w-4" />}
                        </button>
                      )}
                      {isSel && !locked && (
                        <>
                          <button
                            onPointerDown={() => setDragId(b.id)}
                            onPointerUp={() => setDragId((d) => (d === b.id && dropAt == null ? null : d))}
                            onClick={(e) => e.stopPropagation()}
                            title={L(ar, "Drag to move", "اسحبي علشان تحركي")}
                            className="absolute -left-12 top-2 z-20 flex h-9 w-9 cursor-grab items-center justify-center rounded-lg border border-line bg-surface shadow-sm active:cursor-grabbing"
                          >
                            <svg viewBox="0 0 16 16" className="h-4 w-4" fill="currentColor"><circle cx="6" cy="4" r="1.2" /><circle cx="10" cy="4" r="1.2" /><circle cx="6" cy="8" r="1.2" /><circle cx="10" cy="8" r="1.2" /><circle cx="6" cy="12" r="1.2" /><circle cx="10" cy="12" r="1.2" /></svg>
                          </button>
                          <div className="absolute -right-[5.5rem] top-2 z-20 flex gap-2">
                            <button onClick={(e) => { e.stopPropagation(); duplicate(b.id); }} title={L(ar, "Duplicate", "نسخ")} className="flex h-9 w-9 items-center justify-center rounded-lg border border-line bg-surface text-ink shadow-sm hover:bg-surface-hover">
                              <IcCopy className="h-4 w-4" />
                            </button>
                            <button onClick={(e) => { e.stopPropagation(); remove(b.id); }} title={L(ar, "Delete", "حذف")} className="flex h-9 w-9 items-center justify-center rounded-lg border border-line bg-surface text-rose-600 shadow-sm hover:bg-rose-50">
                              <IcTrash className="h-4 w-4" />
                            </button>
                          </div>
                          <div className="absolute -left-12 top-12 z-20 flex flex-col gap-1">
                            <button disabled={i === 0 || (i === 1 && blocks[0]?.type === "logo")} onClick={(e) => { e.stopPropagation(); move(b.id, i - 1); }} title={L(ar, "Move up", "لفوق")} className="flex h-6 w-9 items-center justify-center rounded-md border border-line bg-surface text-xs text-ink shadow-sm disabled:opacity-30">▲</button>
                            <button disabled={i === blocks.length - 1 || blocks[i + 1]?.type === "footer"} onClick={(e) => { e.stopPropagation(); move(b.id, i + 2); }} title={L(ar, "Move down", "لتحت")} className="flex h-6 w-9 items-center justify-center rounded-md border border-line bg-surface text-xs text-ink shadow-sm disabled:opacity-30">▼</button>
                          </div>
                        </>
                      )}
                    </div>
                  </Fragment>
                );
              })}
              {blocks[blocks.length - 1]?.type !== "footer" && <Inserter ar={ar} open={menuAt === blocks.length && blocks.length > 0} onOpen={() => setMenuAt(menuAt === blocks.length ? null : blocks.length)} onPick={(k) => insert(k, blocks.length)} onClose={() => setMenuAt(null)} dropHere={dropAt === blocks.length && dragId !== null} />}
            </div>
          </div>

          <div className="absolute bottom-6 start-6 z-20" onClick={(e) => e.stopPropagation()}>
            <button
              onClick={() => setMenuAt(menuAt === -1 ? null : -1)}
              className="flex h-10 items-center gap-1.5 rounded-full px-4 text-sm font-semibold text-white shadow-md"
              style={{ background: "#3b6fe0" }}
            >
              <span className="text-lg leading-none">+</span> {L(ar, "Add section", "إضافة سكشن")}
            </button>
            {menuAt === -1 && (
              <AddSectionMenu
                ar={ar}
                className="bottom-12 start-0"
                onClose={() => setMenuAt(null)}
                onPick={(k) => {
                  // Before the footer when there is one, the way a new section is usually meant.
                  const f = blocks.findIndex((b) => b.type === "footer");
                  insert(k, f >= 0 ? f : blocks.length);
                }}
              />
            )}
          </div>
        </main>
      </div>

      {reviewOpen && (
        <ReviewDialog
          ar={ar}
          tpl={tpl}
          segmentName={segmentId ? segments.find((s) => s.id === segmentId)?.name ?? "" : L(ar, "All subscribers", "كل المشتركين")}
          segmentId={segmentId}
          sender={sender}
          usesCode={usesCode}
          onClose={() => setReviewOpen(false)}
          prepare={async () => (status === "saved" ? true : persist())}
          campaignInput={campaignInput}
          onStatus={(st, code) => setCampaign((c) => (c ? { ...c, status: st, discountCode: code } : c))}
        />
      )}
    </div>
  );
}

// ---- pieces ----------------------------------------------------------------------

/** Shopify's pill next to the email's name: Draft, Scheduled, Sending, Sent… */
function StatusBadge({ status, ar }: { status: CampaignStatus; ar: boolean }) {
  const look: Record<CampaignStatus, [string, string, string]> = {
    draft: ["Draft", "مسودة", "bg-sky-100 text-sky-800"],
    scheduled: ["Scheduled", "مجدول", "bg-amber-100 text-amber-800"],
    sending: ["Sending", "جاري الإرسال", "bg-violet-100 text-violet-800"],
    sent: ["Sent", "اتبعت", "bg-emerald-100 text-emerald-800"],
    failed: ["Failed", "فشل", "bg-rose-100 text-rose-700"],
    cancelled: ["Cancelled", "اتلغى", "bg-zinc-200 text-zinc-700"],
  };
  const [en, a, cls] = look[status] ?? look.draft;
  return <span className={`rounded-md px-2 py-0.5 text-xs font-medium ${cls}`}>{L(ar, en, a)}</span>;
}

function DetailRow({ label, children, last }: { label: string; children: ReactNode; last?: boolean }) {
  return (
    <div className={`flex min-h-[3.25rem] items-center gap-4 ${last ? "" : "border-b border-line"}`}>
      <span className="w-32 shrink-0 text-sm text-ink-muted">{label}</span>
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}

function SegmentSelect({ ar, value, onChange, segments }: { ar: boolean; value: string | null; onChange: (v: string | null) => void; segments: { id: string; name: string }[] }) {
  const [open, setOpen] = useState(false);
  const [count, setCount] = useState<number | null>(null);
  useEffect(() => {
    let live = true;
    setCount(null);
    audienceCountAction(value).then((r) => live && r.ok && setCount(r.data.recipients));
    return () => {
      live = false;
    };
  }, [value]);
  const name = value ? segments.find((s) => s.id === value)?.name ?? "" : L(ar, "All subscribers", "كل المشتركين");
  return (
    <div className="relative inline-block">
      <button onClick={() => setOpen((o) => !o)} className="flex items-center gap-1.5 py-1 text-sm text-ink">
        {name}
        <IcChevron className="h-3.5 w-3.5 rotate-90" />
        {count != null && <span className="ms-2 text-xs text-ink-soft">{L(ar, `${count} recipients`, `${count} مستلم`)}</span>}
      </button>
      {open && (
        <Popover onClose={() => setOpen(false)} className="start-0 top-9 max-h-72 w-64 overflow-y-auto">
          <MenuItem active={value === null} onClick={() => { onChange(null); setOpen(false); }}>{L(ar, "All subscribers", "كل المشتركين")}</MenuItem>
          {segments.map((s) => (
            <MenuItem key={s.id} active={value === s.id} onClick={() => { onChange(s.id); setOpen(false); }}>{s.name}</MenuItem>
          ))}
          <a href="/email?tab=audiences" className="block border-t border-line px-3 py-2 text-xs text-brand-600 hover:underline">{L(ar, "Manage segments", "إدارة الشرائح")}</a>
        </Popover>
      )}
    </div>
  );
}

function Popover({ children, onClose, className = "" }: { children: ReactNode; onClose: () => void; className?: string }) {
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
    <div ref={ref} onClick={(e) => e.stopPropagation()} className={`absolute z-40 rounded-xl border border-line bg-surface py-1 shadow-xl ${className}`}>
      {children}
    </div>
  );
}

function MenuItem({ children, onClick, active }: { children: ReactNode; onClick: () => void; active?: boolean }) {
  return (
    <button onClick={onClick} className={`block w-full px-3 py-2 text-start text-sm hover:bg-surface-hover ${active ? "font-semibold text-ink" : "text-ink"}`}>
      {children}
    </button>
  );
}

/** The thin blue line with a "+" between two sections. */
function Inserter({ ar, open, onOpen, onPick, onClose, dropHere }: { ar: boolean; open: boolean; onOpen: () => void; onPick: (k: SectionKind) => void; onClose: () => void; dropHere: boolean }) {
  return (
    <div className="relative z-20 h-0" onClick={(e) => e.stopPropagation()}>
      <div className={`group absolute inset-x-0 -top-2 flex h-4 items-center justify-center ${open ? "" : ""}`}>
        <div className={`absolute inset-x-0 top-1/2 h-0.5 -translate-y-1/2 ${open || dropHere ? "opacity-100" : "opacity-0 group-hover:opacity-100"}`} style={{ background: BLUE }} />
        {!dropHere && (
          <button
            onClick={onOpen}
            aria-label={L(ar, "Add section here", "إضافة سكشن هنا")}
            className={`relative flex h-6 w-6 items-center justify-center rounded-full text-base leading-none text-white shadow ${open ? "opacity-100" : "opacity-0 group-hover:opacity-100"}`}
            style={{ background: BLUE }}
          >
            +
          </button>
        )}
      </div>
      {open && <AddSectionMenu ar={ar} className="left-1/2 top-3 -translate-x-1/2" onPick={onPick} onClose={onClose} />}
    </div>
  );
}

const KIND_ICON: Record<string, ReactNode> = {
  text: <span className="font-serif text-[13px] font-semibold">Aa</span>,
  heading: <span className="font-serif text-[15px] font-bold">H</span>,
  button: <svg viewBox="0 0 20 20" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.5"><rect x="2.5" y="5" width="15" height="9" rx="2" /><path d="m11 11 4 5-2 .5-1 2z" fill="currentColor" /></svg>,
  image: <svg viewBox="0 0 20 20" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.5"><rect x="3" y="4" width="14" height="12" rx="2" /><circle cx="8" cy="8.5" r="1.3" /><path d="m4 15 4-4 3 3 2-2 3 3" /></svg>,
  video: <svg viewBox="0 0 20 20" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.5"><circle cx="10" cy="10" r="7" /><path d="m8.5 7 4 3-4 3z" fill="currentColor" /></svg>,
  countdown: <svg viewBox="0 0 20 20" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.5"><path d="M4 10a6 6 0 1 0 1.8-4.3M4 3v3.5h3.5M10 7v3l2 2" /></svg>,
  divider: <svg viewBox="0 0 20 20" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.8"><path d="M4 10h12" /></svg>,
  products: <svg viewBox="0 0 20 20" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.5"><path d="M3 10.5V4h6.5L17 11.5 10.5 18z" /><circle cx="6.5" cy="7.5" r="1" /></svg>,
  collection: <svg viewBox="0 0 20 20" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.5"><path d="M3 10.5V4h6.5L17 11.5 10.5 18z" /><path d="M6 2.5h5.5" /></svg>,
  express: <svg viewBox="0 0 20 20" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.5"><path d="M2 4h2.5l2 9h9l1.5-6H6M8 16.5h.01M14 16.5h.01M1 8h3M1.5 11h3" /></svg>,
  giftcard: <svg viewBox="0 0 20 20" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.5"><rect x="2.5" y="5" width="15" height="10" rx="2" /><path d="M10 5v10M2.5 10h15" /></svg>,
  discount: <svg viewBox="0 0 20 20" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.5"><circle cx="10" cy="10" r="7" /><path d="m7.5 12.5 5-5M7.8 7.8h.01M12.2 12.2h.01" /></svg>,
  imagetext: <svg viewBox="0 0 20 20" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.5"><rect x="2.5" y="5" width="6" height="10" rx="1" /><path d="M11 6h6.5M11 10h6.5M11 14h4" /></svg>,
  columns: <svg viewBox="0 0 20 20" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.5"><rect x="2.5" y="4" width="6.5" height="6" rx="1" /><rect x="11" y="4" width="6.5" height="6" rx="1" /><path d="M3 13.5h6M11.5 13.5h6M3 16h4M11.5 16h4" /></svg>,
  spacer: <svg viewBox="0 0 20 20" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.5"><path d="M3 3h14M3 17h14M10 6v8M7.5 8.5 10 6l2.5 2.5M7.5 11.5 10 14l2.5-2.5" /></svg>,
  html: <svg viewBox="0 0 20 20" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.6"><path d="m7 6-4 4 4 4M13 6l4 4-4 4" /></svg>,
  logo: <svg viewBox="0 0 20 20" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.5"><rect x="2.5" y="3.5" width="15" height="13" rx="2" /><path d="M2.5 8h15" /></svg>,
  footer: <svg viewBox="0 0 20 20" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.5"><rect x="2.5" y="3.5" width="15" height="13" rx="2" /><path d="M2.5 12h15" /></svg>,
};

/** Shopify's section picker: search, then groups that fold. */
function AddSectionMenu({ ar, onPick, onClose, className = "" }: { ar: boolean; onPick: (k: SectionKind) => void; onClose: () => void; className?: string }) {
  const [q, setQ] = useState("");
  const [closed, setClosed] = useState<Set<string>>(new Set());
  const query = q.trim().toLowerCase();
  return (
    <Popover onClose={onClose} className={`w-[21rem] py-0 ${className}`}>
      <div className="p-2.5">
        <div className="relative">
          <IcSearch className="pointer-events-none absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink" />
          <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder={L(ar, "Search sections", "ابحث في السكاشن")} className="h-10 w-full rounded-xl border border-line bg-surface ps-9 pe-3 text-sm outline-none focus:border-ink" />
        </div>
      </div>
      <div className="max-h-[22rem] overflow-y-auto px-2 pb-2">
        {SECTION_GROUPS.map((g) => {
          const items = g.items.filter((it) => !query || it.en.toLowerCase().includes(query) || it.ar.includes(q.trim()));
          if (!items.length) return null;
          const isClosed = closed.has(g.id) && !query;
          return (
            <div key={g.id} className="border-t border-line first:border-t-0">
              <button
                onClick={() => setClosed((s) => { const n = new Set(s); if (n.has(g.id)) n.delete(g.id); else n.add(g.id); return n; })}
                className="flex w-full items-center px-2 py-2.5 text-start text-sm font-semibold text-ink"
              >
                <span className="flex-1">{ar ? g.ar : g.en}</span>
                <IcChevron className={`h-4 w-4 transition ${isClosed ? "rotate-90" : "-rotate-90"}`} />
              </button>
              {!isClosed &&
                items.map((it) => (
                  <button key={it.kind} onClick={() => onPick(it.kind)} className="flex w-full items-center gap-3 rounded-lg px-2 py-2 text-start text-sm text-ink hover:bg-surface-hover">
                    <span className="flex h-5 w-5 items-center justify-center text-ink">{KIND_ICON[it.kind]}</span>
                    {ar ? it.ar : it.en}
                  </button>
                ))}
            </div>
          );
        })}
      </div>
    </Popover>
  );
}

function SendTest({ ar, onClose, onSend }: { ar: boolean; onClose: () => void; onSend: (to: string) => Promise<{ ok: boolean; text: string }> }) {
  const [to, setTo] = useState(() => (typeof window !== "undefined" ? localStorage.getItem("email_test_to") ?? "" : ""));
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  async function go() {
    setBusy(true);
    setNote(null);
    localStorage.setItem("email_test_to", to.trim());
    setNote(await onSend(to.trim()));
    setBusy(false);
  }
  return (
    <Popover onClose={onClose} className="end-0 top-11 w-80 p-4">
      <div className="mb-1 text-sm font-semibold text-ink">{L(ar, "Send test email", "إرسال إيميل تجربة")}</div>
      <p className="mb-3 text-xs text-ink-soft">{L(ar, "Sample customer details are used.", "بيتبعت ببيانات عميل تجريبية.")}</p>
      <form onSubmit={(e) => { e.preventDefault(); void go(); }} className="flex gap-2">
        <input type="email" required autoFocus value={to} onChange={(e) => setTo(e.target.value)} placeholder="name@example.com" dir="ltr" className="h-9 min-w-0 flex-1 rounded-lg border border-line bg-surface px-3 text-sm outline-none focus:border-ink" />
        <button disabled={busy || !to.trim()} className="h-9 shrink-0 rounded-full bg-black px-4 text-sm font-semibold text-white disabled:opacity-40">{busy ? "…" : L(ar, "Send", "إرسال")}</button>
      </form>
      {note && <p className={`mt-2 text-xs ${note.ok ? "text-emerald-700" : "text-rose-600"}`}>{note.text}</p>}
    </Popover>
  );
}

function toLocalInput(d: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

function ReviewDialog({
  ar,
  tpl,
  segmentName,
  segmentId,
  sender,
  usesCode,
  onClose,
  prepare,
  campaignInput,
  onStatus,
}: {
  ar: boolean;
  tpl: EmailTemplate;
  segmentName: string;
  segmentId: string | null;
  sender: SenderView | null;
  usesCode: boolean;
  onClose: () => void;
  prepare: () => Promise<boolean>;
  campaignInput: (code?: string) => CampaignInput;
  onStatus: (status: CampaignStatus, discountCode: string) => void;
}) {
  const router = useRouter();
  const [when, setWhen] = useState<"now" | "later">("now");
  const [at, setAt] = useState(() => toLocalInput(new Date(Date.now() + 60 * 60 * 1000)));
  const [code, setCode] = useState(() => campaignInput().discountCode);
  const [count, setCount] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  useEffect(() => {
    audienceCountAction(segmentId).then((r) => r.ok && setCount(r.data.recipients));
  }, [segmentId]);
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [onClose]);

  async function run(kind: "send" | "draft") {
    setBusy(true);
    setErr(null);
    if (!(await prepare())) {
      setBusy(false);
      return setErr(errText("save_failed", ar));
    }
    if (kind === "draft") {
      const r = await saveCampaignDraftAction(campaignInput(code));
      setBusy(false);
      if (r.ok) onStatus("draft", code);
      return r.ok ? setDone(L(ar, "Saved as a draft. You'll find it under Drafts.", "اتحفظ كمسودة. هتلاقيه في المسودات.")) : setErr(errText(r.error, ar));
    }
    const iso = when === "later" ? new Date(at).toISOString() : null;
    const r = await sendCampaignAction(campaignInput(code), iso);
    setBusy(false);
    if (!r.ok) return setErr(errText(r.error, ar));
    onStatus(r.data.scheduled ? "scheduled" : "sending", code);
    setDone(
      r.data.scheduled
        ? L(ar, `Scheduled for ${new Date(at).toLocaleString()} to ${r.data.recipients} recipients.`, `اتجدول ${new Date(at).toLocaleString("ar-EG")} لـ ${r.data.recipients} مستلم.`)
        : L(ar, `Sending to ${r.data.recipients} recipients.`, `جاري الإرسال لـ ${r.data.recipients} مستلم.`),
    );
  }

  const row = (label: string, value: ReactNode) => (
    <div className="flex gap-4 border-b border-line py-3 last:border-b-0">
      <span className="w-28 shrink-0 text-sm text-ink-muted">{label}</span>
      <span className="min-w-0 flex-1 text-sm text-ink">{value}</span>
    </div>
  );

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" onClick={onClose} role="dialog" aria-modal="true">
      <div className="flex max-h-[90vh] w-full max-w-lg flex-col overflow-hidden rounded-[22px] bg-surface shadow-2xl" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center border-b border-line bg-surface-page px-5 py-3.5">
          <h2 className="flex-1 text-[15px] font-semibold text-ink">{L(ar, "Review and send", "مراجعة وإرسال")}</h2>
          <button onClick={onClose} aria-label={L(ar, "Close", "إغلاق")} className="btn-ghost h-8 w-8 p-0"><IcX className="h-4 w-4" /></button>
        </div>
        {done ? (
          <div className="space-y-4 p-6 text-center">
            <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-emerald-100 text-xl text-emerald-700">✓</div>
            <p className="text-sm text-ink">{done}</p>
            <div className="flex justify-center gap-2">
              <button onClick={onClose} className="h-9 rounded-full bg-surface-page px-4 text-sm font-medium text-ink hover:bg-surface-hover">{L(ar, "Keep editing", "كمّلي تعديل")}</button>
              <button onClick={() => router.push("/email?tab=campaigns")} className="h-9 rounded-full bg-black px-4 text-sm font-semibold text-white">{L(ar, "View campaigns", "عرض الحملات")}</button>
            </div>
          </div>
        ) : (
          <>
            <div className="overflow-y-auto px-5 py-2">
              {row(L(ar, "To", "إلى"), <>{segmentName}{count != null && <span className="ms-2 text-ink-soft">({L(ar, `${count} recipients`, `${count} مستلم`)})</span>}</>)}
              {row(L(ar, "Subject", "الموضوع"), tpl.subject || <span className="text-rose-600">{L(ar, "Missing", "ناقص")}</span>)}
              {row(L(ar, "Preview text", "نص المعاينة"), tpl.preheader || <span className="text-ink-soft">—</span>)}
              {row(L(ar, "From", "من"), sender?.configured ? `${sender.fromName ? sender.fromName + " - " : ""}${sender.fromEmail}` : <span className="text-rose-600">{L(ar, "No sending address yet", "مفيش إيميل إرسال لسه")}</span>)}
              {usesCode && (
                <div className="border-b border-line py-3">
                  <label className="mb-1 block text-sm text-ink-muted">{L(ar, "Discount code for {{discount_code}}", "كود الخصم بدل {{discount_code}}")}</label>
                  <input value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} dir="ltr" placeholder="SAVE10" className="h-9 w-full rounded-lg border border-line bg-surface px-3 text-sm uppercase outline-none focus:border-ink" />
                </div>
              )}
              <div className="space-y-2 py-3">
                <div className="text-sm font-semibold text-ink">{L(ar, "When", "إمتى")}</div>
                <label className="flex cursor-pointer items-center gap-2 text-sm text-ink">
                  <input type="radio" checked={when === "now"} onChange={() => setWhen("now")} className="accent-black" />
                  {L(ar, "Send now", "ابعت دلوقتي")}
                </label>
                <label className="flex cursor-pointer items-center gap-2 text-sm text-ink">
                  <input type="radio" checked={when === "later"} onChange={() => setWhen("later")} className="accent-black" />
                  {L(ar, "Schedule for later", "جدولة لوقت معين")}
                </label>
                {when === "later" && (
                  <input type="datetime-local" value={at} min={toLocalInput(new Date())} onChange={(e) => setAt(e.target.value)} className="ms-6 h-9 rounded-lg border border-line bg-surface px-3 text-sm outline-none focus:border-ink" />
                )}
              </div>
              {err && <p className="mb-2 rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-700">{err}</p>}
            </div>
            <div className="flex items-center gap-2 border-t border-line px-5 py-3">
              <button onClick={() => run("draft")} disabled={busy} className="text-sm font-medium text-ink hover:underline disabled:opacity-40">{L(ar, "Save as draft", "حفظ كمسودة")}</button>
              <div className="ms-auto flex gap-2">
                <button onClick={onClose} className="h-9 rounded-full bg-surface-page px-4 text-sm font-medium text-ink hover:bg-surface-hover">{L(ar, "Cancel", "إلغاء")}</button>
                <button onClick={() => run("send")} disabled={busy} className="h-9 rounded-full bg-black px-4 text-sm font-semibold text-white disabled:opacity-40">
                  {busy ? "…" : when === "later" ? L(ar, "Schedule", "جدولة") : L(ar, "Send", "إرسال")}
                </button>
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
