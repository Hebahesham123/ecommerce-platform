"use client";

import { useCallback, useEffect, useState } from "react";
import { Card, Badge } from "@/components/ui";
import { num, useI18n } from "@/lib/i18n";
import { errText } from "./email-errors";
import { checkDomainAction, getTransportAction, saveTransportAction, setupDomainAction, type TransportView } from "./actions";

/**
 * Sender tab → Sending domain: the store's own domain on Amazon SES.
 *
 *   1. Enter the domain → SES creates the identity; we list the DNS records.
 *   2. Add them at the DNS host → Check → Verified.
 *   3. Pick a From address on the domain and switch campaigns to SES.
 *
 * Until all three are done (or while the server has no SES keys) campaigns
 * keep going out through the mailbox above. Below it, the bulk-sender rules
 * Gmail and Yahoo enforce, checked for this store.
 */

const WARMUP_DAYS = 14;
const input = "h-10 w-full rounded-lg border border-line bg-surface px-3 text-sm text-ink outline-none focus:border-brand-600";

export function SendingDomainCard({ ar, onChanged }: { ar: boolean; onChanged: () => void }) {
  const { lang } = useI18n();
  const L = (en: string, a: string) => (ar ? a : en);
  const [v, setV] = useState<TransportView | null>(null);
  const [domain, setDomain] = useState("");
  const [from, setFrom] = useState("");
  const [driver, setDriver] = useState<"smtp" | "ses">("smtp");
  const [busy, setBusy] = useState<"" | "setup" | "check" | "save">("");
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);

  const take = useCallback((d: TransportView) => {
    setV(d);
    setDomain(d.settings.domain);
    setFrom(d.settings.fromEmail || (d.settings.domain ? `news@${d.settings.domain}` : ""));
    setDriver(d.settings.driver);
  }, []);
  useEffect(() => {
    getTransportAction().then((r) => r.ok && take(r.data));
  }, [take]);

  async function run(kind: "setup" | "check" | "save") {
    setBusy(kind);
    setNote(null);
    const r = kind === "setup" ? await setupDomainAction(domain) : kind === "check" ? await checkDomainAction() : await saveTransportAction({ driver, fromEmail: from });
    setBusy("");
    if (!r.ok) return setNote({ ok: false, text: errText(r.error, ar) });
    take(r.data);
    if (kind === "save") onChanged();
    setNote({
      ok: true,
      text:
        kind === "setup"
          ? L("Domain added. Add the records below at your DNS host, then press Check.", "الدومين اتضاف. السجلات اللي تحت بتتضاف عند مزوّد الـ DNS، وبعدها زرار «تحقق».")
          : kind === "check"
            ? r.data.domain?.verified
              ? L("Verified.", "اتأكد.")
              : L("Not verified yet. DNS changes can take up to 72 hours.", "لسه متأكدش. تغييرات الـ DNS ممكن تاخد لحد 72 ساعة.")
            : L("Saved.", "اتحفظ."),
    });
  }

  if (!v) return null;
  const s = v.settings;
  const verified = v.domain ? v.domain.verified : !!s.verifiedAt && !s.unverifiedSince;
  const fromOk = !!from && !!s.domain && (from.split("@")[1] === s.domain || (from.split("@")[1] ?? "").endsWith(`.${s.domain}`));
  const copy = (t: string) => void navigator.clipboard?.writeText(t).catch(() => {});
  const mark = (ok: boolean | null) =>
    ok === true ? <span className="text-emerald-600" aria-label="ok">✓</span> : ok === false ? <span className="text-rose-600" aria-label="missing">✕</span> : <span className="text-ink-soft" aria-label="unknown">–</span>;
  const CHECK: Record<string, [string, string, string, string]> = {
    spf: ["SPF", "SPF", "Lets inboxes check the mail really comes from your domain.", "بيخلّي صناديق البريد تتأكد إن الإيميل طالع فعلاً من الدومين بتاعك."],
    dkim: ["DKIM", "DKIM", "Signs every email with your domain's key.", "بيوقّع كل إيميل بمفتاح الدومين بتاعك."],
    dmarc: ["DMARC", "DMARC", "Tells inboxes what to do with mail that fails SPF/DKIM. Required by Gmail and Yahoo for bulk senders.", "بيقول لصناديق البريد تعمل إيه في الإيميل اللي يفشل في SPF/DKIM. مطلوب من Gmail وYahoo للإرسال بالجملة."],
    unsubscribe: ["One-click unsubscribe", "إلغاء الاشتراك بضغطة", "Every campaign email carries the List-Unsubscribe headers.", "كل إيميل حملة فيه هيدرز List-Unsubscribe."],
    complaints: ["Spam complaint rate under 0.1%", "نسبة الشكاوى أقل من 0.1%", "Last 30 days. Above 0.3%, Gmail starts rejecting mail.", "آخر 30 يوم. لو عدّت 0.3% Gmail بيبدأ يرفض الإيميلات."],
  };

  return (
    <Card className="mt-4 p-4" >
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="flex-1 text-[15px] font-semibold text-ink">{L("Sending domain", "دومين الإرسال")}</h3>
        <Badge className={v.active === "ses" ? "bg-emerald-50 text-emerald-700" : "bg-surface-page text-ink-muted"}>
          {v.active === "ses" ? L("Campaigns send through Amazon SES", "الحملات بتطلع من Amazon SES") : L("Campaigns send through your mailbox", "الحملات بتطلع من بريد المتجر")}
        </Badge>
      </div>
      <p className="mt-1 text-sm text-ink-muted">
        {L(
          "Send campaigns from your own domain through Amazon SES: fast enough for big lists, and inboxes trust it. Until the domain is verified, campaigns keep using the mailbox above.",
          "إرسال الحملات من الدومين بتاعك عن طريق Amazon SES: سريع كفاية للقوائم الكبيرة وصناديق البريد بتثق فيه. لحد ما الدومين يتأكد، الحملات بتفضل تطلع من البريد اللي فوق.",
        )}
      </p>

      {!v.sesAvailable && (
        <div className="mt-3 rounded-lg bg-surface-page px-3 py-2.5 text-sm text-ink-muted">{errText("ses_not_configured", ar)}</div>
      )}
      {v.sesAvailable && v.account && !v.account.productionAccess && (
        <div className="mt-3 rounded-lg bg-amber-50 px-3 py-2.5 text-sm text-amber-800">
          {L(
            "The SES account is still in its sandbox: only verified addresses and the SES mailbox simulator receive email, up to 200 a day.",
            "حساب SES لسه في الـ sandbox: الإيميلات بتوصل بس للعناوين المتأكدة ولعناوين الـ mailbox simulator، لحد 200 في اليوم.",
          )}
        </div>
      )}

      {/* 1. domain */}
      <div className="mt-4 flex flex-wrap items-end gap-2">
        <label className="block min-w-[16rem] flex-1">
          <span className="mb-1 block text-xs font-medium text-ink-muted">{L("Domain", "الدومين")}</span>
          <input value={domain} onChange={(e) => setDomain(e.target.value)} placeholder="beautybar.com" dir="ltr" className={input} disabled={!v.sesAvailable} />
        </label>
        <button onClick={() => run("setup")} disabled={!v.sesAvailable || !domain.trim() || busy !== "" || domain.trim().toLowerCase() === s.domain} className="btn-primary h-10 px-4 text-sm disabled:opacity-40">
          {busy === "setup" ? "…" : s.domain ? L("Change domain", "تغيير الدومين") : L("Set up domain", "إضافة الدومين")}
        </button>
      </div>

      {/* 2. records */}
      {s.domain && v.domain && (
        <div className="mt-4">
          <div className="mb-2 flex items-center gap-2">
            <span className="text-sm font-semibold text-ink" dir="ltr">{s.domain}</span>
            <Badge className={verified ? "bg-emerald-50 text-emerald-700" : "bg-amber-50 text-amber-800"}>{verified ? L("Verified", "متأكد") : L("Pending", "في الانتظار")}</Badge>
            <span className="flex-1" />
            <button onClick={() => run("check")} disabled={busy !== ""} className="btn-outline h-8 px-3 text-xs">{busy === "check" ? "…" : L("Check", "تحقق")}</button>
          </div>
          <p className="mb-2 text-xs text-ink-soft">{L("Add these records at your DNS host (where you bought the domain, or Cloudflare).", "السجلات دي بتتضاف عند مزوّد الـ DNS (المكان اللي الدومين اتشرى منه، أو Cloudflare).")}</p>
          <div className="overflow-x-auto rounded-lg border border-line">
            <table className="w-full min-w-[640px] text-xs" dir="ltr">
              <thead>
                <tr className="border-b border-line bg-surface-page text-ink-soft">
                  <th className="px-3 py-2 text-start font-medium">Type</th>
                  <th className="px-3 py-2 text-start font-medium">Name</th>
                  <th className="px-3 py-2 text-start font-medium">Value</th>
                  <th className="w-8 px-3 py-2"></th>
                </tr>
              </thead>
              <tbody>
                {v.domain.records.map((r) => (
                  <tr key={`${r.type}${r.name}${r.value}`} className="border-b border-line last:border-0">
                    <td className="px-3 py-2 font-medium text-ink">{r.type}</td>
                    <td className="px-3 py-2"><button onClick={() => copy(r.name)} title={L("Copy", "نسخ")} className="break-all text-start font-mono text-ink hover:underline">{r.name}</button></td>
                    <td className="px-3 py-2"><button onClick={() => copy(r.value)} title={L("Copy", "نسخ")} className="break-all text-start font-mono text-ink hover:underline">{r.value}</button></td>
                    <td className="px-3 py-2 text-center">{mark(r.ok)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* 3. From + provider */}
      {s.domain && (
        <div className="mt-4 grid gap-3 sm:grid-cols-2">
          <label className="block">
            <span className="mb-1 block text-xs font-medium text-ink-muted">{L("From address", "عنوان المُرسِل")}</span>
            <input value={from} onChange={(e) => setFrom(e.target.value.trim())} placeholder={`news@${s.domain}`} dir="ltr" className={`${input} ${from && !fromOk ? "border-rose-500" : ""}`} />
            {from && !fromOk && <span className="mt-1 block text-xs text-rose-600">{errText("from_not_on_domain", ar)}</span>}
          </label>
          <fieldset>
            <legend className="mb-1 block text-xs font-medium text-ink-muted">{L("Send campaigns with", "إرسال الحملات عن طريق")}</legend>
            <div className="flex flex-col gap-1.5 text-sm text-ink">
              <label className="flex items-center gap-2"><input type="radio" checked={driver === "smtp"} onChange={() => setDriver("smtp")} /> {L("Store mailbox (SMTP)", "بريد المتجر (SMTP)")}</label>
              <label className={`flex items-center gap-2 ${verified ? "" : "opacity-50"}`}>
                <input type="radio" checked={driver === "ses"} disabled={!verified} onChange={() => setDriver("ses")} /> Amazon SES
                {!verified && <span className="text-xs text-ink-soft">({L("after the domain is verified", "بعد ما الدومين يتأكد")})</span>}
              </label>
            </div>
          </fieldset>
          <div className="sm:col-span-2">
            <button onClick={() => run("save")} disabled={busy !== "" || (driver === "ses" && (!verified || !fromOk)) || (driver === s.driver && from === s.fromEmail)} className="btn-primary h-9 px-4 text-sm disabled:opacity-40">
              {busy === "save" ? "…" : L("Save", "حفظ")}
            </button>
          </div>
        </div>
      )}

      {/* warm-up */}
      {v.warmup && (
        <div className="mt-4 rounded-lg bg-surface-page px-3 py-2.5 text-sm text-ink-muted">
          {v.warmup.cap != null
            ? L(
                `Warm-up: day ${v.warmup.day} of ${WARMUP_DAYS}. Today's limit is ${num(v.warmup.cap, lang)} emails (${num(v.warmup.sentToday, lang)} sent). A campaign over the limit continues by itself the next day.`,
                `فترة التسخين: يوم ${v.warmup.day} من ${WARMUP_DAYS}. حد النهارده ${num(v.warmup.cap, lang)} إيميل (اتبعت ${num(v.warmup.sentToday, lang)}). الحملة اللي تعدّي الحد بتكمّل لوحدها تاني يوم.`,
              )
            : L("Warm-up finished: no daily limit beyond the SES account's own.", "فترة التسخين خلصت: مفيش حد يومي غير حد حساب SES نفسه.")}
        </div>
      )}

      {note && <p role="status" className={`mt-3 text-sm ${note.ok ? "text-emerald-700" : "text-rose-600"}`}>{note.text}</p>}

      {/* bulk-sender rules */}
      <div className="mt-5 border-t border-line pt-4">
        <h4 className="text-sm font-semibold text-ink">{L("Bulk sender requirements (Gmail and Yahoo)", "شروط الإرسال بالجملة (Gmail وYahoo)")}</h4>
        <ul className="mt-2 space-y-2">
          {v.checklist.map((c) => {
            const [en, a, den, dar] = CHECK[c.key];
            return (
              <li key={c.key} className="flex items-start gap-2.5 text-sm">
                <span className="mt-0.5 w-4 text-center">{mark(c.ok)}</span>
                <span className="min-w-0 flex-1">
                  <span className="font-medium text-ink">{ar ? a : en}</span>
                  <span className="block text-xs text-ink-soft">
                    {ar ? dar : den}
                    {c.detail && <bdi className="ms-1.5 font-mono" dir="ltr">({c.detail})</bdi>}
                  </span>
                </span>
              </li>
            );
          })}
        </ul>
      </div>
    </Card>
  );
}
