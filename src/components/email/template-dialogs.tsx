"use client";

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { IcX } from "@/components/icons";
import { STARTER_META, UTM_MAX, resolveUtm, starterTemplates, uid, type EmailBlock, type EmailTemplate, type UtmDefaults, type UtmParams } from "@/lib/email";
import { getUtmDefaultsAction, listTemplatesAction, staffEmailAction } from "@/app/(admin)/email/actions";
import { EmailThumb } from "@/app/(admin)/email/templates-gallery";

/**
 * The editor's ⋯ dialogs: Edit UTM parameters, Save as template, and Change
 * template (pick one, then confirm, because it replaces the email's content).
 */

const L = (ar: boolean, en: string, a: string) => (ar ? a : en);
const inputCls = "h-10 w-full rounded-lg border border-line bg-surface px-3 text-sm text-ink outline-none focus:border-brand-600";

function Modal({ title, onClose, children, footer, wide, ar }: { title: string; onClose: () => void; children: ReactNode; footer: ReactNode; wide?: boolean; ar: boolean }) {
  // One listener for the dialog's life, reading the latest onClose. Re-adding it
  // whenever onClose changes loses the key: Escape also deselects the section,
  // which re-renders the editor in the middle of that same keydown, and a
  // listener swapped during dispatch is never called.
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && close.current();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" onClick={onClose} role="dialog" aria-modal="true" aria-label={title} dir={ar ? "rtl" : "ltr"}>
      <div className={`flex max-h-[90vh] w-full flex-col overflow-hidden rounded-2xl bg-surface shadow-2xl ${wide ? "max-w-5xl" : "max-w-md"}`} onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center border-b border-line px-5 py-4">
          <h2 className="min-w-0 flex-1 truncate text-[16px] font-semibold text-ink">{title}</h2>
          <button onClick={onClose} aria-label={L(ar, "Close", "إغلاق")} className="flex h-8 w-8 items-center justify-center rounded-lg text-ink-muted hover:bg-surface-hover">
            <IcX className="h-4 w-4" />
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">{children}</div>
        <div className="flex justify-end gap-2 border-t border-line px-5 py-3.5">{footer}</div>
      </div>
    </div>
  );
}

const btnGrey = "h-9 rounded-full bg-surface-page px-4 text-sm font-medium text-ink hover:bg-surface-hover";
const btnBlack = "h-9 rounded-full bg-black px-4 text-sm font-semibold text-white hover:bg-black/85 disabled:opacity-40";

// ---- UTM ---------------------------------------------------------------------------

/**
 * Edit UTM parameters: the three values this email's links will really get,
 * pre-filled (its own, else the store's defaults, else email / email /
 * <name>_<campaign id>). Save is on once something changed.
 */
export function UtmDialog({ value, emailName, campaignId, onSave, onClose, ar }: { value: UtmParams | undefined; emailName: string; campaignId: string | null; onSave: (u: UtmParams) => void; onClose: () => void; ar: boolean }) {
  const [defaults, setDefaults] = useState<UtmDefaults | null>(null);
  useEffect(() => {
    getUtmDefaultsAction().then((r) => setDefaults(r.ok ? r.data : {}));
  }, []);
  const start = useMemo(() => (defaults ? resolveUtm(value, defaults, emailName, campaignId) : null), [defaults, value, emailName, campaignId]);
  const [u, setU] = useState<{ source: string; medium: string; campaign: string } | null>(null);
  useEffect(() => {
    if (start && !u) setU(start);
  }, [start, u]);
  const changed = Boolean(u && start && (u.source !== start.source || u.medium !== start.medium || u.campaign !== start.campaign));
  const field = (key: "source" | "medium" | "campaign", label: string) => (
    <label className="block">
      <span className="mb-1 flex items-center text-[13px] text-ink-muted">
        <span className="flex-1">{label}</span>
        <span className="tabular-nums text-xs text-ink-soft">{(u?.[key] ?? "").length}/{UTM_MAX}</span>
      </span>
      <input
        value={u?.[key] ?? ""}
        disabled={!u}
        maxLength={UTM_MAX}
        onChange={(e) => u && setU({ ...u, [key]: e.target.value.replace(/\s+/g, "-").slice(0, UTM_MAX) })}
        dir="ltr"
        className={inputCls}
      />
    </label>
  );
  return (
    <Modal
      ar={ar}
      title={L(ar, "Edit UTM parameters", "تعديل UTM")}
      onClose={onClose}
      footer={
        <>
          <button onClick={onClose} className={btnGrey}>{L(ar, "Cancel", "إلغاء")}</button>
          <button disabled={!changed} onClick={() => u && onSave({ source: u.source.trim(), medium: u.medium.trim(), campaign: u.campaign.trim() })} className={btnBlack}>
            {L(ar, "Save", "حفظ")}
          </button>
        </>
      }
    >
      <div className="space-y-4">
        <p className="rounded-lg bg-surface-page px-3 py-2.5 text-sm text-ink-muted">
          {L(ar, "Editing the UTM values affects this email only. To change default UTMs for all emails, visit ", "تعديل قيم UTM بيأثر على الإيميل ده بس. علشان تغيّري القيم الافتراضية لكل الإيميلات، روحي ")}
          <a href="/email?tab=sender#utm" target="_blank" className="font-medium text-blue-600 hover:underline">{L(ar, "email settings", "إعدادات الإيميل")}</a>.
        </p>
        {field("source", "utm_source")}
        {field("medium", "utm_medium")}
        {field("campaign", "utm_campaign")}
      </div>
    </Modal>
  );
}

// ---- Save as template --------------------------------------------------------------

export function SaveTemplateDialog({ defaultName, onSave, onClose, ar }: { defaultName: string; onSave: (name: string) => Promise<string | null>; onClose: () => void; ar: boolean }) {
  const [name, setName] = useState(defaultName);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <Modal
      ar={ar}
      title={L(ar, "Save as template", "حفظ كقالب")}
      onClose={onClose}
      footer={
        <>
          <button onClick={onClose} className={btnGrey}>{L(ar, "Cancel", "إلغاء")}</button>
          <button
            disabled={busy || !name.trim()}
            onClick={async () => {
              setBusy(true);
              const err = await onSave(name.trim());
              setBusy(false);
              if (err) setError(err);
            }}
            className={btnBlack}
          >
            {busy ? "…" : L(ar, "Save", "حفظ")}
          </button>
        </>
      }
    >
      <label className="block">
        <span className="mb-1 block text-[13px] text-ink-muted">{L(ar, "Template name", "اسم القالب")}</span>
        <input value={name} onChange={(e) => setName(e.target.value.slice(0, 200))} autoFocus className={inputCls} />
      </label>
      <p className="mt-3 text-xs text-ink-soft">{L(ar, "Saves this email's sections and colors. It shows under Templates → Your templates, ready for new emails.", "بيحفظ سكاشن الإيميل وألوانه. هيظهر في القوالب ← قوالبك، جاهز للإيميلات الجديدة.")}</p>
      {error && <p className="mt-3 rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-700">{error}</p>}
    </Modal>
  );
}

// ---- Change template ---------------------------------------------------------------

/**
 * The email with another template's sections and colors. Its name, subject,
 * preview text, From name and UTM tags stay; so do the footer's social links
 * when the new footer has none.
 */
export function withTemplate(cur: EmailTemplate, src: EmailTemplate): EmailTemplate {
  const oldFooter = cur.blocks.find((b) => b.type === "footer") as Extract<EmailBlock, { type: "footer" }> | undefined;
  const blocks = structuredClone(src.blocks).map((b) => {
    const nb = { ...b, id: uid() } as EmailBlock;
    if (nb.type === "footer" && oldFooter && !Object.keys(nb.socials ?? {}).length && !nb.facebook && !nb.instagram && !nb.tiktok) {
      return { ...nb, socials: oldFooter.socials, facebook: oldFooter.facebook, instagram: oldFooter.instagram, tiktok: oldFooter.tiktok };
    }
    return nb;
  });
  return {
    ...cur,
    blocks,
    theme: { ...src.theme, fromName: cur.theme.fromName, utm: cur.theme.utm, savedTemplate: undefined },
  };
}

export function ChangeTemplateDialog({ onPick, onClose, ar }: { onPick: (t: EmailTemplate) => void; onClose: () => void; ar: boolean }) {
  const starters = useMemo(() => starterTemplates(), []);
  const [saved, setSaved] = useState<EmailTemplate[] | null>(null);
  const [choice, setChoice] = useState<{ t: EmailTemplate; name: string } | null>(null);
  useEffect(() => {
    listTemplatesAction().then((r) => setSaved(r.ok ? r.data.filter((t) => t.theme.savedTemplate) : []));
  }, []);
  const name = (t: EmailTemplate) => (ar ? STARTER_META[t.id]?.ar ?? t.name : t.name);
  const sorted = [...starters].sort((a, b) => (STARTER_META[a.id]?.rank ?? 99) - (STARTER_META[b.id]?.rank ?? 99));
  if (choice)
    return (
      <Modal
        ar={ar}
        title={L(ar, "Change template?", "تغيير القالب؟")}
        onClose={() => setChoice(null)}
        footer={
          <>
            <button onClick={() => setChoice(null)} className={btnGrey}>{L(ar, "Cancel", "إلغاء")}</button>
            <button onClick={() => onPick(choice.t)} className="h-9 rounded-full bg-rose-600 px-4 text-sm font-semibold text-white hover:bg-rose-700">
              {L(ar, "Change template", "تغيير القالب")}
            </button>
          </>
        }
      >
        <p className="text-sm text-ink">
          {L(ar, `Your email's sections and colors will be replaced with "${choice.name}". The subject, preview text and UTM parameters stay. You can undo this.`, `سكاشن الإيميل وألوانه هتتبدل بـ «${choice.name}». الموضوع ونص المعاينة والـ UTM هيفضلوا زي ما هم. وتقدري ترجعي بـ «تراجع».`)}
        </p>
      </Modal>
    );
  const tile = (t: EmailTemplate, n: string) => (
    <button key={t.id} onClick={() => setChoice({ t, name: n })} className="overflow-hidden rounded-xl border border-line bg-surface text-start hover:shadow-md">
      <EmailThumb template={t} />
      <div className="truncate border-t border-line px-3 py-2.5 text-sm text-ink">{n}</div>
    </button>
  );
  return (
    <Modal ar={ar} wide title={L(ar, "Change template", "تغيير القالب")} onClose={onClose} footer={<button onClick={onClose} className={btnGrey}>{L(ar, "Cancel", "إلغاء")}</button>}>
      {saved && saved.length > 0 && (
        <>
          <div className="mb-2 text-sm font-semibold text-ink">{L(ar, "Your templates", "قوالبك")}</div>
          <div className="mb-6 grid grid-cols-2 gap-4 md:grid-cols-4">{saved.map((t) => tile(t, t.name))}</div>
        </>
      )}
      <div className="mb-2 text-sm font-semibold text-ink">{L(ar, "Templates", "القوالب")}</div>
      <div className="grid grid-cols-2 gap-4 md:grid-cols-4">{sorted.map((t) => tile(t, name(t)))}</div>
    </Modal>
  );
}

// ---- Send test ----------------------------------------------------------------------

const EMAIL_RE = /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/;
export const TEST_MAX = 5;

/**
 * Send test email: a chip input. Enter, comma, space or a paste turns what was
 * typed into chips; × or Backspace on an empty input removes one. Pre-filled
 * with the signed-in staff member's address when the login is an email, else
 * with the addresses used last time on this browser.
 */
export function SendTestDialog({ onSend, onClose, ar }: { onSend: (to: string[]) => Promise<{ ok: boolean; text: string }>; onClose: () => void; ar: boolean }) {
  const [chips, setChips] = useState<string[]>(() => {
    try {
      return (localStorage.getItem("email_test_to") ?? "").split(/[\s,;]+/).filter((x) => EMAIL_RE.test(x)).slice(0, TEST_MAX);
    } catch {
      return [];
    }
  });
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  useEffect(() => {
    let live = true;
    void staffEmailAction().then((me) => {
      if (live && me && EMAIL_RE.test(me)) setChips((c) => (c.includes(me) ? c : [me, ...c].slice(0, TEST_MAX)));
    }).catch(() => {});
    return () => { live = false; };
  }, []);
  function commit(raw: string) {
    const parts = raw.split(/[\s,;]+/).map((x) => x.trim()).filter(Boolean);
    if (!parts.length) return;
    setChips((c) => {
      const next = [...c];
      for (const p of parts) if (!next.includes(p)) next.push(p);
      return next;
    });
    setDraft("");
    setNote(null);
  }
  const all = draft.trim() ? [...chips, ...draft.split(/[\s,;]+/).filter(Boolean)] : chips;
  const bad = all.filter((x) => !EMAIL_RE.test(x));
  const tooMany = all.length > TEST_MAX;
  async function go() {
    if (draft.trim()) commit(draft);
    if (!all.length || bad.length || tooMany) return;
    setBusy(true);
    setNote(null);
    try { localStorage.setItem("email_test_to", all.join(",")); } catch {}
    const r = await onSend(all);
    setBusy(false);
    setNote(r);
  }
  return (
    <Modal
      ar={ar}
      title={L(ar, "Send test email", "إرسال إيميل تجربة")}
      onClose={onClose}
      footer={
        <>
          <button onClick={onClose} className={btnGrey}>{L(ar, "Cancel", "إلغاء")}</button>
          <button onClick={() => void go()} disabled={busy || !all.length || bad.length > 0 || tooMany} className={btnBlack}>{busy ? "…" : L(ar, "Send", "إرسال")}</button>
        </>
      }
    >
      <label htmlFor="test-to" className="mb-1.5 block text-sm font-medium text-ink">{L(ar, "Email addresses", "الإيميلات")}</label>
      <div className={`flex min-h-10 flex-wrap items-center gap-1.5 rounded-lg border bg-surface px-2 py-1.5 focus-within:border-brand-600 ${bad.length || tooMany ? "border-rose-500" : "border-line"}`} dir="ltr">
        {chips.map((c) => (
          <span key={c} className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[13px] ${EMAIL_RE.test(c) ? "bg-surface-page text-ink" : "bg-rose-50 text-rose-700"}`}>
            {c}
            <button type="button" aria-label={L(ar, `Remove ${c}`, `شيل ${c}`)} onClick={() => { setChips((x) => x.filter((y) => y !== c)); setNote(null); }} className="flex h-4 w-4 items-center justify-center rounded text-ink-muted hover:bg-surface-hover hover:text-ink">
              <IcX className="h-3 w-3" />
            </button>
          </span>
        ))}
        <input
          id="test-to"
          autoFocus
          value={draft}
          onChange={(e) => { setDraft(e.target.value); setNote(null); }}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === "," || e.key === ";" || (e.key === " " && draft.trim())) {
              e.preventDefault();
              if (e.key === "Enter" && !draft.trim()) void go();
              else commit(draft);
            } else if (e.key === "Backspace" && !draft && chips.length) setChips((c) => c.slice(0, -1));
          }}
          onBlur={() => commit(draft)}
          onPaste={(e) => {
            const t = e.clipboardData.getData("text");
            if (/[\s,;]/.test(t)) { e.preventDefault(); commit(draft + t); }
          }}
          placeholder={chips.length ? "" : "name@example.com"}
          className="h-7 min-w-[8rem] flex-1 bg-transparent px-1 text-sm text-ink outline-none"
        />
      </div>
      <p className={`mt-1.5 text-xs ${bad.length || tooMany ? "text-rose-600" : "text-ink-soft"}`}>
        {bad.length
          ? L(ar, `Not a valid email: ${bad[0]}`, `إيميل مش صحيح: ${bad[0]}`)
          : tooMany
            ? L(ar, `Send up to ${TEST_MAX} emails at once — remove ${all.length - TEST_MAX}.`, `لحد ${TEST_MAX} إيميلات في المرة — شيلي ${all.length - TEST_MAX}.`)
            : L(ar, `Send up to ${TEST_MAX} emails at once`, `ابعتي لحد ${TEST_MAX} إيميلات في المرة`)}
      </p>
      <p className="mt-1 text-xs text-ink-soft">{L(ar, "Sample customer details fill the personalization.", "البيانات الشخصية بتتملي ببيانات عميل تجريبية.")}</p>
      {note && <p role="status" className={`mt-3 rounded-lg px-3 py-2 text-sm ${note.ok ? "bg-emerald-50 text-emerald-800" : "bg-rose-50 text-rose-700"}`}>{note.text}</p>}
    </Modal>
  );
}
