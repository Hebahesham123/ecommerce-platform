"use client";

import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { IcChevron, IcCopy, IcDesktop, IcEye, IcEyeOff, IcMobile, IcRedo, IcSearch, IcTrash, IcUndo, IcX } from "@/components/icons";
import {
  SAMPLE_CONTEXT,
  applyBranding,
  blockLabel,
  catalogRefs,
  dynamicKeys,
  type CatalogStatus,
  SECTION_GROUPS,
  blockHtml,
  DEFAULT_TIMEZONE,
  emailDir,
  tzLabel,
  wallTimeToEpoch,
  fillDynamicProducts,
  newBlock,
  uid,
  validateEmail,
  type EmailIssue,
  type EmailBlock,
  type EmailProduct,
  type EmailTemplate,
  type SectionKind,
  needsEmailSanitizer,
} from "@/lib/email";
import { useSegments } from "@/lib/email-store";
import {
  audienceCountAction,
  catalogStatusAction,
  dynamicProductsAction,
  getBrandAction,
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
import { htmlToMarkup } from "./inline-edit";
import { useEmailSanitizer } from "./use-email-sanitizer";
import { ChangeTemplateDialog, SaveTemplateDialog, SendTestDialog, UtmDialog, withTemplate } from "./template-dialogs";
import { EmailThumb } from "@/app/(admin)/email/templates-gallery";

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
  const [dynamic, setDynamic] = useState<Record<string, EmailProduct[]>>({});
  // What the store says now about the products and discounts this email uses (for its errors and warnings).
  const [catalog, setCatalog] = useState<CatalogStatus | null>(null);
  // A section that was just added and opens its picker straight away (collection, express checkout).
  const [justAdded, setJustAdded] = useState<string | null>(null);
  const [testOpen, setTestOpen] = useState(false);
  const [reviewOpen, setReviewOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [dialog, setDialog] = useState<"utm" | "save" | "change" | null>(null);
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
  }, []);

  // ---- section operations ----
  const blocks = tpl.blocks;
  const setBlocks = (fn: (bs: EmailBlock[]) => EmailBlock[]) => update((t) => ({ ...t, blocks: fn(t.blocks) }));
  const [toast, setToast] = useState<string | null>(null);
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 2500);
    return () => clearTimeout(t);
  }, [toast]);
  const insert = (kind: SectionKind, at: number) => {
    const blk = newBlock(kind, dir, shop.shop_timezone || DEFAULT_TIMEZONE);
    setBlocks((bs) => {
      // Never below the footer.
      const fi = bs.findIndex((b) => b.type === "footer");
      const i = fi >= 0 ? Math.min(at, fi) : at;
      return [...bs.slice(0, i), blk, ...bs.slice(i)];
    });
    setSelected(blk.id);
    setJustAdded(kind === "express" || kind === "collection" || kind === "imagetext" ? blk.id : null);
    setMenuAt(null);
    setToast(L(ar, "Section added.", "اتضاف السكشن."));
  };
  /** Where the "Add section" button puts a new section: after the selected one, else just above the footer. */
  const insertAt = () => {
    const si = blocks.findIndex((b) => b.id === selected);
    if (si >= 0 && blocks[si].type !== "footer") return si + 1;
    const f = blocks.findIndex((b) => b.type === "footer");
    return f >= 0 ? f : blocks.length;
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

  // The lists "Dynamic" sections show, fetched again when a section's rule changes.
  const dynKeys = dynamicKeys(tpl).join("|");
  useEffect(() => {
    const keys = dynKeys ? dynKeys.split("|") : [];
    if (!keys.length) return;
    dynamicProductsAction(keys).then((r) => r.ok && setDynamic((d) => ({ ...d, ...r.data })));
  }, [dynKeys]);
  const refs = catalogRefs(tpl);
  const refsKey = `${refs.products.join(",")}|${refs.discounts.join(",")}`;
  useEffect(() => {
    if (refsKey === "|") return setCatalog({ products: {}, discounts: {} });
    const t = setTimeout(() => {
      const [p, d] = refsKey.split("|");
      catalogStatusAction({ products: p ? p.split(",") : [], discounts: d ? d.split(",") : [] }).then((r) => r.ok && setCatalog(r.data));
    }, 300);
    return () => clearTimeout(t);
  }, [refsKey]);
  async function applyBrand() {
    const r = await getBrandAction();
    if (!r.ok) return setToast(errText(r.error, ar));
    update((t) => applyBranding(t, r.data));
    setToast(L(ar, "Branding applied.", "اتطبّق البراند."));
  }
  const [shop, setShop] = useState<Record<string, string>>({});
  useEffect(() => {
    shopInfoAction().then((r) => r.ok && setShop(r.data));
  }, []);
  // Loaded, and Settings → General → Timezone is empty: times are in DEFAULT_TIMEZONE, and the editor says so.
  const tzMissing = "shop_timezone" in shop && !shop.shop_timezone;
  const shown = useMemo(() => fillDynamicProducts(tpl, dynamic), [tpl, dynamic]);
  // sanitize-html is downloaded only once the email has a Custom Liquid section; re-renders when it arrives.
  useEmailSanitizer(needsEmailSanitizer(shown));
  // The email's own text direction (right-to-left for Arabic), not the dashboard's.
  const dir = emailDir(shown);
  const ctx = useMemo(
    () => ({ ...SAMPLE_CONTEXT, ...shop, shop_name: shop.shop_name || sender?.fromName || SAMPLE_CONTEXT.shop_name, __edit: "1", __mobile: device === "mobile" ? "1" : "", __dir: dir }),
    [sender, shop, device, dir],
  );
  // Strict from the first Review click on: the banner then shows what Review needs.
  // Recomputed from the shown template, so Undo and Redo re-validate too.
  const [strict, setStrict] = useState(false);
  const issues = useMemo(() => validateEmail(shown, { segmentId, subject: tpl.subject, catalog, strict }), [shown, segmentId, tpl.subject, catalog, strict]);
  /** The banner's lines: identical errors once, with a count. */
  const issueGroups = useMemo(() => {
    const m = new Map<string, EmailIssue[]>();
    for (const x of issues.errors) m.set(x.code, [...(m.get(x.code) ?? []), x]);
    return [...m.entries()].map(([code, list]) => ({ code, list }));
  }, [issues.errors]);
  const cycle = useRef<Record<string, number>>({});
  const bannerRef = useRef<HTMLDivElement>(null);
  const [bannerFlash, setBannerFlash] = useState(0);
  function review() {
    const strictErrors = validateEmail(shown, { segmentId, subject: tpl.subject, catalog, strict: true }).errors;
    setStrict(true);
    if (strictErrors.length === 0) {
      setReviewOpen(true);
      return;
    }
    setBannerFlash((n) => n + 1);
    requestAnimationFrame(() => bannerRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }));
  }
  /** First click goes to the first section with this error, the next click to the next one. */
  function goToGroup(code: string, list: EmailIssue[]) {
    const k = cycle.current[code] ?? 0;
    cycle.current[code] = (k + 1) % list.length;
    goToIssue(list[k % list.length]);
  }
  const issuesOf = (id: string) => [...issues.errors, ...issues.warnings].filter((x) => x.blockId === id);
  const goToIssue = (x: EmailIssue) => {
    if (x.blockId) {
      setSelected(x.blockId);
      document.getElementById(`blk-${x.blockId}`)?.scrollIntoView({ behavior: "smooth", block: "center" });
    } else {
      setDetailsOpen(true);
      setSelected(null);
    }
  };
  const fromName = tpl.theme.fromName ?? "";

  async function duplicateEmail() {
    if (status !== "saved" && !(await persist())) return;
    const id = crypto.randomUUID();
    const r = await saveTemplateAction({ ...structuredClone(tpl), id, name: `${tpl.name || "Email"} ${L(ar, "copy", "(نسخة)")}`, updatedAt: Date.now() });
    if (!r.ok) return setToast(errText(r.error, ar));
    router.push(`/email/editor/${id}`);
  }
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
          <button disabled title={L(ar, "AI helper (coming soon)", "مساعد الذكاء الاصطناعي (قريبًا)")} className="flex h-9 w-9 items-center justify-center rounded-lg text-ink-soft opacity-60">
            <svg viewBox="0 0 20 20" className="h-4 w-4" fill="currentColor"><path d="M10 2l1.6 4.4L16 8l-4.4 1.6L10 14l-1.6-4.4L4 8l4.4-1.6zM15.5 12.5l.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8z" /></svg>
          </button>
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
                {/* Shopify's five, in its order. Save, rename and colors are on the page; Brand settings is on the Email page. */}
                <MenuItem icon={MENU_ICONS.duplicate} onClick={() => { setMoreOpen(false); void duplicateEmail(); }}>{L(ar, "Duplicate email", "نسخ الإيميل")}</MenuItem>
                <MenuItem icon={MENU_ICONS.save} onClick={() => { setMoreOpen(false); setDialog("save"); }}>{L(ar, "Save as template", "حفظ كقالب")}</MenuItem>
                <MenuItem icon={MENU_ICONS.change} onClick={() => { setMoreOpen(false); setDialog("change"); }}>{L(ar, "Change template", "تغيير القالب")}</MenuItem>
                <MenuItem icon={MENU_ICONS.utm} onClick={() => { setMoreOpen(false); setDialog("utm"); }}>{L(ar, "Edit UTM parameters", "تعديل UTM")}</MenuItem>
                <MenuItem icon={MENU_ICONS.brand} onClick={() => { setMoreOpen(false); void applyBrand(); }}>{L(ar, "Apply template branding", "تطبيق البراند على الإيميل")}</MenuItem>
              </Popover>
            )}
          </div>
          <button onClick={() => setTestOpen(true)} className="h-9 rounded-full bg-surface-page px-4 text-sm font-semibold text-ink hover:bg-surface-hover">
            {L(ar, "Send test", "إرسال تجربة")}
          </button>
          <button onClick={review} className="h-9 rounded-full bg-black px-4 text-sm font-semibold text-white hover:bg-black/85">
            {L(ar, "Review", "مراجعة")}
          </button>
        </div>
      </div>

      {testOpen && (
        <SendTestDialog
          ar={ar}
          onClose={() => setTestOpen(false)}
          onSend={async (to) => {
            if (!(await persist())) return { ok: false, text: errText(saveError ?? "save_failed", ar) };
            const r = await sendTestAction(campaignInput(SAMPLE_CONTEXT.discount_code), to.join(","));
            if (!r.ok) return { ok: false, text: errText(r.error, ar) };
            const sent = L(ar, `Test sent to ${r.data.sent} address(es).`, `اتبعتت التجربة لـ ${r.data.sent} إيميل.`);
            return { ok: true, text: r.data.viaMailbox ? `${sent} ${errText("test_via_mailbox", ar)}` : sent };
          }}
        />
      )}

      {dialog === "utm" && (
        <UtmDialog
          ar={ar}
          value={tpl.theme.utm}
          emailName={tpl.name || tpl.subject || "Email"}
          campaignId={campaign?.id ?? null}
          onClose={() => setDialog(null)}
          onSave={(utm) => {
            update((t) => ({ ...t, theme: { ...t.theme, utm } }));
            setDialog(null);
            setToast(L(ar, "UTM parameters saved.", "اتحفظت الـ UTM."));
          }}
        />
      )}
      {dialog === "save" && (
        <SaveTemplateDialog
          ar={ar}
          defaultName={tpl.name || L(ar, "My template", "قالبي")}
          onClose={() => setDialog(null)}
          onSave={async (name) => {
            // A copy, kept with the templates: later edits to this email don't change it. A template
            // is sections and colours: this email's From name and UTM tags stay with this email.
            const theme = { ...structuredClone(tpl.theme), savedTemplate: true };
            delete theme.utm;
            delete theme.fromName;
            const copy: EmailTemplate = { ...structuredClone(tpl), id: crypto.randomUUID(), name, theme, updatedAt: Date.now() };
            const r = await saveTemplateAction(copy);
            if (!r.ok) return errText(r.error, ar);
            setDialog(null);
            setToast(L(ar, "Template saved.", "اتحفظ القالب."));
            return null;
          }}
        />
      )}
      {dialog === "change" && (
        <ChangeTemplateDialog
          ar={ar}
          onClose={() => setDialog(null)}
          onPick={(src) => {
            update((t) => withTemplate(t, src));
            setSelected(null);
            setDialog(null);
            setToast(L(ar, "Template changed.", "اتغيّر القالب."));
          }}
        />
      )}

      {saveError && status === "error" && (
        <div className="bg-rose-50 px-4 py-2 text-sm text-rose-700">{L(ar, "Not saved: ", "ما اتحفظش: ")}{errText(saveError, ar)}</div>
      )}

      <div className="flex min-h-0 flex-1 flex-col gap-3 p-3 lg:flex-row">
        {/* ---- settings panel ---- */}
        <aside className="shrink-0 overflow-hidden rounded-2xl border border-line bg-surface lg:sticky lg:top-[4.25rem] lg:max-h-[calc(100vh-6rem)] lg:w-[340px] lg:overflow-y-auto">
          {sel ? (
            <SectionSettings key={sel.id} block={sel} onChange={changeBlock} onClose={() => setSelected(null)} ar={ar} autoPick={justAdded === sel.id} onPicked={() => setJustAdded(null)} tz={shop.shop_timezone || undefined} tzMissing={tzMissing} dir={dir} />
          ) : (
            <EmailColors theme={tpl.theme} onChange={(theme) => update((t) => ({ ...t, theme }))} ar={ar} />
          )}
        </aside>

        {/* ---- details + canvas ---- */}
        <main className="relative min-w-0 flex-1 overflow-hidden rounded-2xl border border-line bg-surface" onClick={() => { setSelected(null); setMenuAt(null); }}>
          {issues.errors.length > 0 && (
            <div key={bannerFlash} ref={bannerRef} className={`scroll-mt-4 border-b border-rose-200 bg-rose-50 px-6 py-3 ${bannerFlash ? "animate-[pulse_0.6s_ease-in-out_2]" : ""}`} onClick={(e) => e.stopPropagation()} role="alert">
              <div className="flex items-center gap-2 text-sm font-semibold text-rose-800">
                <span className="flex h-4 w-4 items-center justify-center rounded-full bg-rose-600 text-[10px] font-bold text-white">!</span>
                {L(
                  ar,
                  `To send this email, ${issues.errors.length} change${issues.errors.length === 1 ? "" : "s"} need${issues.errors.length === 1 ? "s" : ""} to be made.`,
                  `علشان تبعتي الإيميل ده، محتاجة ${issues.errors.length} ${issues.errors.length === 1 ? "تعديل" : "تعديلات"}.`,
                )}
              </div>
              <ul className="mt-1.5 list-disc space-y-0.5 ps-9 text-sm text-rose-800">
                {issueGroups.map((g) => (
                  <li key={g.code}>
                    <button onClick={() => goToGroup(g.code, g.list)} className="text-start underline-offset-2 hover:underline">
                      {errText(g.code, ar)}
                      {g.list.length > 1 ? ` (${g.list.length})` : ""}
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
          <div className="border-b border-line" onClick={(e) => e.stopPropagation()}>
            <button onClick={() => setDetailsOpen((o) => !o)} className="flex w-full items-center px-6 py-4 text-start">
              <span className="flex-1 text-[15px] font-semibold text-ink">{L(ar, "Email details", "تفاصيل الإيميل")}</span>
              <IcChevron className={`h-4 w-4 text-ink transition ${detailsOpen ? "-rotate-90" : "rotate-90"}`} />
            </button>
            {detailsOpen && (
              <div className="px-6 pb-2">
                <DetailRow label={L(ar, "To", "إلى")}>
                  <SegmentSelect ar={ar} value={segmentId} onChange={(v) => { setSegmentId(v); setStatus("dirty"); }} segments={segments} />
                  {strict && !segmentId && <p className="pb-1 text-xs font-medium text-rose-600">{errText("choose_segment", ar)}</p>}
                </DetailRow>
                <DetailRow label={L(ar, "Subject", "الموضوع")}>
                  <input dir="auto" value={tpl.subject} onChange={(e) => update((t) => ({ ...t, subject: e.target.value }))} className="w-full bg-transparent py-1 text-sm text-ink outline-none" />
                </DetailRow>
                <DetailRow label={L(ar, "Preview text", "نص المعاينة")}>
                  <input dir="auto" value={tpl.preheader} onChange={(e) => update((t) => ({ ...t, preheader: e.target.value }))} className="w-full bg-transparent py-1 text-sm text-ink outline-none" />
                </DetailRow>
                <DetailRow label={L(ar, "From", "من")} last>
                  {sender?.configured ? (
                    <div className="flex items-center gap-1 text-sm text-ink">
                      <input
                        dir="auto"
                        value={fromName}
                        placeholder={sender.fromName || L(ar, "Store name", "اسم المتجر")}
                        onChange={(e) => update((t) => ({ ...t, theme: { ...t.theme, fromName: e.target.value.slice(0, 80) } }))}
                        aria-label={L(ar, "From name", "اسم المُرسِل")}
                        className="w-40 min-w-0 rounded bg-transparent py-1 outline-none placeholder:text-ink hover:bg-surface-hover focus:bg-surface-hover"
                      />
                      <span className="text-ink-muted">– {sender.fromEmail}</span>
                    </div>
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
                const label = blockLabel(b, ar);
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
                      id={`blk-${b.id}`}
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
                      {b.hidden ? (
                        <div className="flex items-center justify-center gap-2 bg-zinc-100 py-3 text-sm text-ink-soft" dir={ar ? "rtl" : "ltr"}>
                          <IcEyeOff className="h-4 w-4" />
                          {L(ar, `${label} hidden`, `${label} مخفي`)}
                        </div>
                      ) : (
                        <CanvasBlock
                          html={blockHtml({ ...b, hidden: false }, shown.theme, ctx).replace(/<table /g, '<table class="no-grid" ')}
                          editable={isSel && INLINE_EDIT.has(b.type)}
                          ar={ar}
                          dir={dir}
                          onCommit={(path, text) => {
                            const cur = blocks.find((x) => x.id === b.id);
                            const next = cur && setPath(cur, path, text);
                            if (next) changeBlock(next);
                          }}
                        />
                      )}
                      {(() => {
                        const own = issuesOf(b.id);
                        const err = own.find((x) => x.level === "error");
                        if (!own.length) return null;
                        return (
                          <>
                            {err && <div className="pointer-events-none absolute inset-0 z-10" style={{ boxShadow: "inset 0 0 0 2px #e11d48" }} />}
                            {own.map((x, k) => (
                              <div key={k} dir={ar ? "rtl" : "ltr"} className={`flex items-center gap-2 px-4 py-2 text-xs ${x.level === "error" ? "bg-rose-50 text-rose-800" : "bg-amber-50 text-amber-800"}`}>
                                <span className={`flex h-4 w-4 shrink-0 items-center justify-center rounded-full text-[10px] font-bold text-white ${x.level === "error" ? "bg-rose-600" : "bg-amber-500"}`}>!</span>
                                {errText(x.code, ar)}
                              </div>
                            ))}
                          </>
                        );
                      })()}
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
                          <div className="absolute -right-[8.5rem] top-2 z-20 flex gap-2">
                            <button onClick={(e) => { e.stopPropagation(); changeBlock({ ...b, hidden: !b.hidden } as EmailBlock); }} title={b.hidden ? L(ar, "Show", "إظهار") : L(ar, "Hide", "إخفاء")} className="flex h-9 w-9 items-center justify-center rounded-lg border border-line bg-surface text-ink shadow-sm hover:bg-surface-hover">
                              {b.hidden ? <IcEye className="h-4 w-4" /> : <IcEyeOff className="h-4 w-4" />}
                            </button>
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
                onPick={(k) => insert(k, insertAt())}
              />
            )}
          </div>
        </main>
      </div>

      {toast && (
        <div role="status" className="fixed bottom-6 left-1/2 z-[80] -translate-x-1/2 rounded-lg bg-zinc-900 px-4 py-2.5 text-sm text-white shadow-lg">{toast}</div>
      )}

      {reviewOpen && (
        <ReviewDialog
          ar={ar}
          tpl={tpl}
          errors={issues.errors}
          warnings={issues.warnings}
          onJump={goToIssue}
          tz={shop.shop_timezone || DEFAULT_TIMEZONE}
          tzMissing={tzMissing}
          status={campaign?.status ?? null}
          scheduledAt={campaign?.scheduledAt ?? null}
          segmentName={segmentName(segmentId, segments, ar)}
          segmentId={segmentId}
          sender={sender}
          usesCode={usesCode}
          onClose={() => setReviewOpen(false)}
          prepare={async () => (status === "saved" ? true : persist())}
          campaignInput={campaignInput}
          onStatus={(st, code, at) => setCampaign((c) => (c ? { ...c, status: st, discountCode: code, scheduledAt: at } : c))}
        />
      )}
    </div>
  );
}

// ---- pieces ----------------------------------------------------------------------

/** Sections whose text is typed straight into the canvas. */
const INLINE_EDIT = new Set<EmailBlock["type"]>(["text", "heading", "button", "imagetext", "columns"]);

/**
 * The section with the text at a [data-edit] path changed ("text", "buttonText",
 * "items.1.text"), or null when nothing changed.
 */
function setPath(b: EmailBlock, path: string, value: string): EmailBlock | null {
  const [key, idx, sub] = path.split(".");
  const rec = b as unknown as Record<string, unknown>;
  if (idx === undefined) {
    if (typeof rec[key] !== "string" || rec[key] === value) return null;
    return { ...b, [key]: value } as EmailBlock;
  }
  const list = rec[key];
  const i = Number(idx);
  if (!Array.isArray(list) || !list[i] || !sub || list[i][sub] === value) return null;
  return { ...b, [key]: list.map((x, j) => (j === i ? { ...x, [sub]: value } : x)) } as EmailBlock;
}

/** The toolbar's {x} Personalization menu: [merge tag, English, Arabic]. */
const PERSONALIZATION: [string, string, string][] = [
  ["{{first_name}}", "First name", "الاسم الأول"],
  ["{{last_name}}", "Last name", "اسم العيلة"],
  ["{{email}}", "Email", "الإيميل"],
  ["{{city}}", "City", "المدينة"],
  ["{{governorate}}", "State/Province", "المحافظة"],
  ["{{country}}", "Country", "الدولة"],
];

/**
 * One section on the canvas. When `editable`, its [data-edit] text can be typed
 * into directly (bold / italic / link from the little toolbar for rich text);
 * the change is saved when the text loses focus.
 */
function CanvasBlock({ html, editable, onCommit, ar, dir }: { html: string; editable: boolean; onCommit: (path: string, text: string) => void; ar: boolean; dir: "ltr" | "rtl" }) {
  const ref = useRef<HTMLTableSectionElement>(null);
  const commit = useRef(onCommit);
  commit.current = onCommit;
  // Which kind of text has focus: rich (paragraphs, with the toolbar) or plain (button labels).
  const [focused, setFocused] = useState<"" | "rich" | "plain">("");
  // The HTML is written here, not with dangerouslySetInnerHTML: React re-applied that on
  // unrelated renders, which threw away the contenteditable text being typed.
  useLayoutEffect(() => {
    if (ref.current) ref.current.innerHTML = html;
  }, [html]);
  useEffect(() => {
    const root = ref.current;
    if (!root || !editable) return;
    const els = Array.from(root.querySelectorAll<HTMLElement>("[data-edit]"));
    const off: (() => void)[] = [];
    for (const el of els) {
      const rich = el.dataset.rich === "1";
      el.contentEditable = "true";
      el.style.outline = "none";
      el.style.cursor = "text";
      const onFocus = () => setFocused(rich ? "rich" : "plain");
      const onBlur = () => {
        setFocused("");
        commit.current(el.dataset.edit || "text", rich ? htmlToMarkup(el) : (el.textContent ?? "").replace(/\s+/g, " ").trim());
      };
      const onKey = (e: KeyboardEvent) => {
        if (!rich && e.key === "Enter") {
          e.preventDefault();
          el.blur();
        }
        e.stopPropagation(); // keep the editor's undo shortcuts out of typing
      };
      el.addEventListener("focus", onFocus);
      el.addEventListener("blur", onBlur);
      el.addEventListener("keydown", onKey);
      off.push(() => {
        el.removeEventListener("focus", onFocus);
        el.removeEventListener("blur", onBlur);
        el.removeEventListener("keydown", onKey);
        el.contentEditable = "false";
        el.style.cursor = "";
      });
    }
    return () => off.forEach((f) => f());
  }, [editable, html]);
  const cmd = (name: string, arg?: string) => (e: React.MouseEvent) => {
    e.preventDefault(); // keep the text focused
    setMenu("");
    if (name === "createLink") {
      // Inside a link already: the button removes it.
      const at = window.getSelection()?.anchorNode;
      if ((at instanceof Element ? at : at?.parentElement)?.closest("a")) {
        document.execCommand("unlink");
        return;
      }
      const url = window.prompt(L(ar, "Link (https://…)", "الرابط (https://…)"), "https://");
      if (url && /^(https?:\/\/|mailto:|tel:)/i.test(url.trim())) document.execCommand("createLink", false, url.trim());
      return;
    }
    document.execCommand(name, false, arg);
  };
  const [menu, setMenu] = useState<"" | "vars" | "ai">("");
  useEffect(() => {
    if (focused !== "rich") setMenu("");
  }, [focused]);
  const tb = "flex h-7 min-w-7 items-center justify-center rounded px-1 text-ink hover:bg-surface-hover";
  return (
    <>
      {editable && focused === "rich" && (
        <div className="absolute -top-10 right-0 z-30 flex items-center gap-0.5 rounded-lg border border-line bg-surface p-1 shadow-md" dir="ltr" onMouseDown={(e) => e.preventDefault()}>
          <button onMouseDown={cmd("bold")} title={L(ar, "Bold", "عريض")} aria-label={L(ar, "Bold", "عريض")} className={`${tb} font-bold`}>B</button>
          <button onMouseDown={cmd("italic")} title={L(ar, "Italic", "مائل")} aria-label={L(ar, "Italic", "مائل")} className={`${tb} italic`}>I</button>
          <button onMouseDown={cmd("createLink")} title={L(ar, "Link", "رابط")} aria-label={L(ar, "Link", "رابط")} className={tb}>🔗</button>
          <button onMouseDown={cmd("insertUnorderedList")} title={L(ar, "Bulleted list", "قائمة نقط")} aria-label={L(ar, "Bulleted list", "قائمة نقط")} className={tb}>
            <svg viewBox="0 0 20 20" className="h-4 w-4" fill="currentColor"><circle cx="4" cy="5" r="1.5" /><circle cx="4" cy="10" r="1.5" /><circle cx="4" cy="15" r="1.5" /><rect x="8" y="4" width="10" height="2" rx="1" /><rect x="8" y="9" width="10" height="2" rx="1" /><rect x="8" y="14" width="10" height="2" rx="1" /></svg>
          </button>
          <button onMouseDown={cmd("insertOrderedList")} title={L(ar, "Numbered list", "قائمة مرقمة")} aria-label={L(ar, "Numbered list", "قائمة مرقمة")} className={tb}>
            <svg viewBox="0 0 20 20" className="h-4 w-4" fill="currentColor"><text x="1" y="7" fontSize="6" fontWeight="700">1</text><text x="1" y="12.5" fontSize="6" fontWeight="700">2</text><text x="1" y="18" fontSize="6" fontWeight="700">3</text><rect x="8" y="4" width="10" height="2" rx="1" /><rect x="8" y="9" width="10" height="2" rx="1" /><rect x="8" y="14" width="10" height="2" rx="1" /></svg>
          </button>
          <span className="mx-0.5 h-5 w-px bg-line" />
          <div className="relative">
            <button onMouseDown={(e) => { e.preventDefault(); setMenu((m) => (m === "vars" ? "" : "vars")); }} aria-expanded={menu === "vars"} className={`${tb} gap-1 text-xs font-medium`}>
              <span className="font-mono">{"{x}"}</span>
              {L(ar, "Personalization", "تخصيص")}
            </button>
            {menu === "vars" && (
              <div role="menu" className="absolute end-0 top-8 z-40 w-44 rounded-lg border border-line bg-surface p-1 shadow-lg" dir={ar ? "rtl" : "ltr"}>
                {PERSONALIZATION.map(([tag, en, a]) => (
                  <button key={tag} role="menuitem" onMouseDown={cmd("insertText", tag)} className="block w-full rounded-md px-2.5 py-1.5 text-start text-sm text-ink hover:bg-surface-hover">{L(ar, en, a)}</button>
                ))}
              </div>
            )}
          </div>
          <div className="relative">
            <button onMouseDown={(e) => { e.preventDefault(); setMenu((m) => (m === "ai" ? "" : "ai")); }} aria-expanded={menu === "ai"} className={`${tb} gap-1 text-xs font-medium`}>
              ✦ {L(ar, "Ask for changes", "اطلبي تعديل")}
            </button>
            {menu === "ai" && (
              <div className="absolute end-0 top-8 z-40 w-52 rounded-lg border border-line bg-surface p-3 text-xs text-ink-muted shadow-lg" dir={ar ? "rtl" : "ltr"}>
                <div className="mb-1 font-semibold text-ink">{L(ar, "Coming soon", "قريبًا")}</div>
                {L(ar, "Ask for content changes to this text.", "هتقدري تطلبي تعديلات على النص ده.")}
              </div>
            )}
          </div>
        </div>
      )}
      {/* no-grid: keep the dashboard's table striping and cell borders out of the email. */}
      <table className="no-grid" dir={dir} width="100%" cellPadding={0} cellSpacing={0} style={{ borderCollapse: "collapse" }}>
        <tbody ref={ref} />
      </table>
    </>
  );
}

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

/** "To": nothing chosen yet (null), every subscriber ("all"), or a saved segment. */
const ALL = "all";
function segmentName(id: string | null, segments: { id: string; name: string }[], ar: boolean): string {
  if (!id) return L(ar, "Select segment", "اختاري الشريحة");
  if (id === ALL) return L(ar, "All subscribers", "كل المشتركين");
  return segments.find((s) => s.id === id)?.name ?? L(ar, "Select segment", "اختاري الشريحة");
}

function SegmentSelect({ ar, value, onChange, segments }: { ar: boolean; value: string | null; onChange: (v: string | null) => void; segments: { id: string; name: string }[] }) {
  const [open, setOpen] = useState(false);
  const [count, setCount] = useState<number | null>(null);
  useEffect(() => {
    let live = true;
    setCount(null);
    if (value) audienceCountAction(value).then((r) => live && r.ok && setCount(r.data.recipients));
    return () => {
      live = false;
    };
  }, [value]);
  const name = segmentName(value, segments, ar);
  return (
    <div className="relative inline-block">
      <button onClick={() => setOpen((o) => !o)} className="flex items-center gap-1.5 py-1 text-sm text-ink">
        {name}
        <IcChevron className="h-3.5 w-3.5 rotate-90" />
        {count != null && <span className="ms-2 text-xs text-ink-soft">{L(ar, `${count} recipients`, `${count} مستلم`)}</span>}
      </button>
      {open && (
        <Popover onClose={() => setOpen(false)} className="start-0 top-9 max-h-72 w-64 overflow-y-auto">
          <MenuItem active={value === ALL} onClick={() => { onChange(ALL); setOpen(false); }}>{L(ar, "All subscribers", "كل المشتركين")}</MenuItem>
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

const svg = (d: ReactNode) => (
  <svg viewBox="0 0 20 20" className="h-4 w-4 shrink-0 text-ink-muted" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    {d}
  </svg>
);
/** The ⋯ menu's icons. */
const MENU_ICONS = {
  duplicate: svg(<><rect x="6.5" y="6.5" width="10" height="10" rx="1.5" /><path d="M13.5 6.5V4.5a1.5 1.5 0 0 0-1.5-1.5H4.5A1.5 1.5 0 0 0 3 4.5V12a1.5 1.5 0 0 0 1.5 1.5h2" /></>),
  save: svg(<path d="M5.5 3h9a1 1 0 0 1 1 1v13l-5.5-3.5L4.5 17V4a1 1 0 0 1 1-1Z" />),
  change: svg(<><rect x="3" y="3" width="14" height="14" rx="1.5" /><path d="M3 8h14M8 8v9" /></>),
  utm: svg(<><path d="M8.5 11.5a3 3 0 0 0 4.2 0l2.6-2.6a3 3 0 0 0-4.2-4.2l-.8.8" /><path d="M11.5 8.5a3 3 0 0 0-4.2 0l-2.6 2.6a3 3 0 0 0 4.2 4.2l.8-.8" /></>),
  brand: svg(<><path d="M10 17a7 7 0 1 1 7-7c0 1.7-1.3 2.5-2.5 2.5H12a1.5 1.5 0 0 0-1 2.6c.6.6.2 1.9-1 1.9Z" /><circle cx="6.5" cy="9" r=".8" /><circle cx="9" cy="6" r=".8" /><circle cx="12.5" cy="6.5" r=".8" /></>),
};

function MenuItem({ children, onClick, active, icon }: { children: ReactNode; onClick: () => void; active?: boolean; icon?: ReactNode }) {
  return (
    <button onClick={onClick} className={`flex w-full items-center gap-2.5 px-3 py-2 text-start text-sm hover:bg-surface-hover ${active ? "font-semibold text-ink" : "text-ink"}`}>
      {icon}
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

/** Today's date and a time on the store's clocks (`plusMin` from now, rounded up to 15 minutes). */
function wallClock(tz: string, plusMin = 0): { date: string; time: string } {
  const at = Math.ceil((Date.now() + plusMin * 60_000) / 900_000) * 900_000;
  try {
    const parts = new Intl.DateTimeFormat("en-CA", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }).formatToParts(new Date(at));
    const v = (t: string) => parts.find((x) => x.type === t)?.value ?? "00";
    return { date: `${v("year")}-${v("month")}-${v("day")}`, time: `${v("hour")}:${v("minute")}` };
  } catch {
    const d = new Date(at);
    return { date: d.toISOString().slice(0, 10), time: d.toISOString().slice(11, 16) };
  }
}

/** A moment as the store's clocks show it: "Tue 9 Dec 2026, 18:30 EET". */
function storeTime(iso: string, tz: string, ar: boolean): string {
  try {
    const s = new Date(iso).toLocaleString(ar ? "ar-EG" : "en-GB", { timeZone: tz, weekday: "short", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
    return `${s} ${tzLabel(tz, new Date(iso).getTime())}`;
  } catch {
    return new Date(iso).toLocaleString();
  }
}

/**
 * Review: what goes out, to whom and from whom (with a small preview), what
 * has to be fixed first and what to look at, then Send now or Schedule (a date
 * and a time on the store's clocks). An email that is already scheduled shows
 * when, and can be moved or unscheduled; the send uses the email as it was
 * when it was scheduled, so later changes need "Update schedule".
 */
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
  errors,
  warnings,
  onJump,
  tz,
  tzMissing,
  status,
  scheduledAt,
}: {
  ar: boolean;
  tpl: EmailTemplate;
  errors: EmailIssue[];
  warnings: EmailIssue[];
  onJump: (x: EmailIssue) => void;
  segmentName: string;
  segmentId: string | null;
  sender: SenderView | null;
  usesCode: boolean;
  onClose: () => void;
  prepare: () => Promise<boolean>;
  campaignInput: (code?: string) => CampaignInput;
  onStatus: (status: CampaignStatus, discountCode: string, scheduledAt: string | null) => void;
  tz: string;
  tzMissing: boolean;
  status: CampaignStatus | null;
  scheduledAt: string | null;
}) {
  const router = useRouter();
  const isScheduled = status === "scheduled" && Boolean(scheduledAt);
  const [when, setWhen] = useState<"now" | "later">(isScheduled ? "later" : "now");
  const [day, setDay] = useState(() => {
    if (isScheduled && scheduledAt) {
      const d = new Date(scheduledAt);
      const parts = new Intl.DateTimeFormat("en-CA", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }).formatToParts(d);
      const v = (t: string) => parts.find((x) => x.type === t)?.value ?? "00";
      return { date: `${v("year")}-${v("month")}-${v("day")}`, time: `${v("hour")}:${v("minute")}` };
    }
    return wallClock(tz, 60);
  });
  const [code, setCode] = useState(() => campaignInput().discountCode);
  const [count, setCount] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  useEffect(() => {
    audienceCountAction(segmentId).then((r) => r.ok && setCount(r.data.recipients));
  }, [segmentId]);
  // Registered once (see the dialogs' Modal): Escape also deselects, and a
  // listener re-added during that keydown would miss it.
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === "Escape" && close.current();
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, []);

  const atMs = wallTimeToEpoch(`${day.date}T${day.time}`, tz);
  const past = when === "later" && (!Number.isFinite(atMs) || atMs < Date.now() + 60_000);
  const today = wallClock(tz).date;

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
      if (r.ok) onStatus("draft", code, null);
      return r.ok
        ? setDone(isScheduled ? L(ar, "Unscheduled. It's a draft again.", "اتلغت الجدولة، ورجع مسودة.") : L(ar, "Saved as a draft. You'll find it under Drafts.", "اتحفظ كمسودة. هتلاقيه في المسودات."))
        : setErr(errText(r.error, ar));
    }
    const iso = when === "later" ? new Date(atMs).toISOString() : null;
    const r = await sendCampaignAction(campaignInput(code), iso);
    setBusy(false);
    if (!r.ok) return setErr(errText(r.error, ar));
    onStatus(r.data.scheduled ? "scheduled" : "sending", code, iso);
    setDone(
      r.data.scheduled && iso
        ? L(ar, `Scheduled for ${storeTime(iso, tz, false)} to ${r.data.recipients} recipients.`, `اتجدول ${storeTime(iso, tz, true)} لـ ${r.data.recipients} مستلم.`)
        : L(ar, `Sending to ${r.data.recipients} recipients.`, `جاري الإرسال لـ ${r.data.recipients} مستلم.`),
    );
  }

  const row = (label: string, value: ReactNode) => (
    <div className="flex gap-4 border-b border-line py-2.5 last:border-b-0">
      <span className="w-28 shrink-0 text-sm text-ink-muted">{label}</span>
      <span className="min-w-0 flex-1 break-words text-sm text-ink">{value}</span>
    </div>
  );
  const issueList = (list: EmailIssue[], tone: "error" | "warning") => (
    <ul className="mt-1 space-y-1">
      {list.map((x, k) => (
        <li key={k}>
          <button
            type="button"
            onClick={() => {
              onClose();
              onJump(x);
            }}
            className={`text-start underline-offset-2 hover:underline ${tone === "error" ? "text-rose-800" : "text-amber-800"}`}
          >
            • {errText(x.code, ar)}
          </button>
        </li>
      ))}
    </ul>
  );
  const sections = tpl.blocks.filter((b) => !b.hidden).length;
  const inputCls = "h-9 rounded-lg border border-line bg-surface px-3 text-sm outline-none focus:border-ink";

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" onClick={onClose} role="dialog" aria-modal="true" aria-label={L(ar, "Review", "مراجعة")}>
      <div className="flex max-h-[92vh] w-full max-w-3xl flex-col overflow-hidden rounded-[22px] bg-surface shadow-2xl" onClick={(e) => e.stopPropagation()}>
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
            <div className="flex min-h-0 flex-1 gap-5 overflow-y-auto px-5 py-3">
              <div className="hidden w-44 shrink-0 sm:block">
                <div className="overflow-hidden rounded-xl border border-line">
                  <EmailThumb template={tpl} />
                </div>
                <p className="mt-1.5 text-center text-xs text-ink-soft">{L(ar, `${sections} sections`, `${sections} سكشن`)}</p>
              </div>
              <div className="min-w-0 flex-1">
                {isScheduled && scheduledAt && (
                  <div className="mb-2 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900">
                    {L(
                      ar,
                      `Scheduled for ${storeTime(scheduledAt, tz, false)}. It goes out exactly as it was when you scheduled it: the content, subject, preview text, audience and discount code. Changes you make now are kept in the email but not sent, unless you click Update schedule.`,
                      `متجدول ${storeTime(scheduledAt, tz, true)}. هيتبعت بالظبط زي ما كان وقت الجدولة: المحتوى والموضوع ونص المعاينة والجمهور وكود الخصم. أي تعديل دلوقتي بيتحفظ في الإيميل بس مش هيتبعت، إلا لو دوستي «تحديث الجدولة».`,
                    )}
                  </div>
                )}
                {row(L(ar, "Email", "الإيميل"), tpl.name || "—")}
                {row(L(ar, "To", "إلى"), <>{segmentName}{count != null && <span className="ms-2 text-ink-soft">({L(ar, `${count} recipients`, `${count} مستلم`)})</span>}</>)}
                {row(L(ar, "Subject", "الموضوع"), tpl.subject || <span className="text-rose-600">{L(ar, "Missing", "ناقص")}</span>)}
                {row(L(ar, "Preview text", "نص المعاينة"), tpl.preheader || <span className="text-ink-soft">—</span>)}
                {row(L(ar, "From", "من"), sender?.configured ? `${tpl.theme.fromName || sender.fromName ? (tpl.theme.fromName || sender.fromName) + " - " : ""}${sender.fromEmail}` : <span className="text-rose-600">{L(ar, "No sending address yet", "مفيش إيميل إرسال لسه")}</span>)}
                {usesCode && (
                  <div className="border-b border-line py-2.5">
                    <label className="mb-1 block text-sm text-ink-muted">{L(ar, "Discount code for {{discount_code}}", "كود الخصم بدل {{discount_code}}")}</label>
                    <input value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} dir="ltr" placeholder="SAVE10" className={`${inputCls} w-full uppercase`} />
                  </div>
                )}
                {errors.length > 0 && (
                  <div className="mt-3 rounded-lg bg-rose-50 px-3 py-2 text-sm">
                    <div className="font-semibold text-rose-800">{L(ar, `To send this email, ${errors.length} changes need to be made:`, `علشان تبعتي الإيميل ده، محتاجة ${errors.length} تعديلات:`)}</div>
                    {issueList(errors, "error")}
                  </div>
                )}
                {warnings.length > 0 && (
                  <div className="mt-3 rounded-lg bg-amber-50 px-3 py-2 text-sm">
                    <div className="font-semibold text-amber-900">{L(ar, "Worth a look before sending:", "حاجات تستاهل تبصّي عليها قبل الإرسال:")}</div>
                    {issueList(warnings, "warning")}
                  </div>
                )}
                <div className="space-y-2 py-3">
                  <div className="text-sm font-semibold text-ink">{L(ar, "When", "إمتى")}</div>
                  <label className="flex cursor-pointer items-center gap-2 text-sm text-ink">
                    <input type="radio" checked={when === "now"} onChange={() => setWhen("now")} className="accent-black" />
                    {L(ar, "Send now", "ابعتي دلوقتي")}
                  </label>
                  <label className="flex cursor-pointer items-center gap-2 text-sm text-ink">
                    <input type="radio" checked={when === "later"} onChange={() => setWhen("later")} className="accent-black" />
                    {L(ar, "Schedule", "جدولة")}
                  </label>
                  {when === "later" && (
                    <div className="ms-6 flex flex-wrap items-end gap-3">
                      <label className="block">
                        <span className="mb-1 block text-xs text-ink-muted">{L(ar, "Date", "التاريخ")}</span>
                        <input type="date" value={day.date} min={today} onChange={(e) => e.target.value && setDay((d) => ({ ...d, date: e.target.value }))} className={inputCls} />
                      </label>
                      <label className="block">
                        <span className="mb-1 block text-xs text-ink-muted">{L(ar, `Time (${tzLabel(tz)})`, `الوقت (${tzLabel(tz)})`)}</span>
                        <input type="time" value={day.time} step={300} onChange={(e) => e.target.value && setDay((d) => ({ ...d, time: e.target.value }))} className={inputCls} />
                      </label>
                      {tzMissing && <p className="w-full text-xs text-amber-700">{L(ar, "Your store's timezone isn't set, so times are in UTC. Set it in Settings → General.", "المنطقة الزمنية للمتجر مش متظبطة، فالأوقات بتوقيت UTC. ظبطيها من الإعدادات ← عام.")}</p>}
                      {past && <p className="w-full text-xs text-rose-600">{L(ar, "Pick a time from a minute from now.", "اختاري وقت بعد دقيقة من دلوقتي على الأقل.")}</p>}
                    </div>
                  )}
                </div>
                {err && <p className="mb-2 rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-700">{err}</p>}
              </div>
            </div>
            <div className="flex items-center gap-2 border-t border-line px-5 py-3">
              <button onClick={() => run("draft")} disabled={busy} className="text-sm font-medium text-ink hover:underline disabled:opacity-40">
                {isScheduled ? L(ar, "Unschedule", "إلغاء الجدولة") : L(ar, "Save as draft", "حفظ كمسودة")}
              </button>
              <div className="ms-auto flex gap-2">
                <button onClick={onClose} className="h-9 rounded-full bg-surface-page px-4 text-sm font-medium text-ink hover:bg-surface-hover">{L(ar, "Cancel", "إلغاء")}</button>
                <button onClick={() => run("send")} disabled={busy || errors.length > 0 || past} className="h-9 rounded-full bg-black px-4 text-sm font-semibold text-white disabled:opacity-40">
                  {busy ? "…" : when === "later" ? (isScheduled ? L(ar, "Update schedule", "تحديث الجدولة") : L(ar, "Schedule", "جدولة")) : L(ar, "Send now", "ابعتي دلوقتي")}
                </button>
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
