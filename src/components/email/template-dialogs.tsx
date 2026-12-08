"use client";

import { useEffect, useMemo, useState, type ReactNode } from "react";
import { IcX } from "@/components/icons";
import { STARTER_META, starterTemplates, uid, type EmailBlock, type EmailTemplate, type UtmParams } from "@/lib/email";
import { listTemplatesAction } from "@/app/(admin)/email/actions";
import { EmailThumb } from "@/app/(admin)/email/templates-gallery";

/**
 * The editor's ⋯ dialogs: Edit UTM parameters, Save as template, and Change
 * template (pick one, then confirm, because it replaces the email's content).
 */

const L = (ar: boolean, en: string, a: string) => (ar ? a : en);
const inputCls = "h-10 w-full rounded-lg border border-line bg-surface px-3 text-sm text-ink outline-none focus:border-brand-600";

/** The campaign name as a utm_campaign value (same rule as the send). */
export const utmSlug = (s: string) =>
  s
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60) || "email";

function Modal({ title, onClose, children, footer, wide, ar }: { title: string; onClose: () => void; children: ReactNode; footer: ReactNode; wide?: boolean; ar: boolean }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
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

export function UtmDialog({ value, emailName, onSave, onClose, ar }: { value: UtmParams | undefined; emailName: string; onSave: (u: UtmParams) => void; onClose: () => void; ar: boolean }) {
  const [u, setU] = useState<UtmParams>({ enabled: value?.enabled !== false, source: value?.source ?? "", medium: value?.medium ?? "", campaign: value?.campaign ?? "" });
  const field = (key: "source" | "medium" | "campaign", label: string, placeholder: string) => (
    <label className="block">
      <span className="mb-1 block text-[13px] text-ink-muted">{label}</span>
      <input
        value={u[key] ?? ""}
        disabled={!u.enabled}
        onChange={(e) => setU({ ...u, [key]: e.target.value.replace(/\s+/g, "-").slice(0, 80) })}
        placeholder={placeholder}
        dir="ltr"
        className={`${inputCls} disabled:opacity-50`}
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
          <button
            onClick={() => {
              const clean = (s?: string) => (s ?? "").trim() || undefined;
              onSave({ enabled: u.enabled, source: clean(u.source), medium: clean(u.medium), campaign: clean(u.campaign) });
            }}
            className={btnBlack}
          >
            {L(ar, "Save", "حفظ")}
          </button>
        </>
      }
    >
      <div className="space-y-4">
        <p className="text-sm text-ink-muted">
          {L(ar, "These tags are added to every link in the email when it's sent, so visits from it show up in Analytics. Links that already have UTM tags of their own keep just those.", "التاجز دي بتتضاف لكل رابط في الإيميل وقت الإرسال، علشان الزيارات اللي جاية منه تظهر في التحليلات. الروابط اللي فيها UTM بتاعها بتفضل زي ما هي من غير تغيير.")}
        </p>
        <label className="flex cursor-pointer items-center gap-2 text-sm text-ink">
          <input type="checkbox" checked={u.enabled} onChange={(e) => setU({ ...u, enabled: e.target.checked })} className="h-4 w-4 accent-black" />
          {L(ar, "Add UTM parameters to links", "إضافة UTM للروابط")}
        </label>
        {field("source", "utm_source", "email")}
        {field("medium", "utm_medium", "email")}
        {field("campaign", "utm_campaign", utmSlug(emailName))}
        <p className="text-xs text-ink-soft">{L(ar, "Empty fields use the value shown in grey. Orders from the email are counted on the Marketing page either way.", "الخانات الفاضية بتاخد القيمة اللي باينة بالرمادي. الطلبات اللي جاية من الإيميل بتتحسب في صفحة التسويق في الحالتين.")}</p>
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
