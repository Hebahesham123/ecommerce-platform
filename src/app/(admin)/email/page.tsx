"use client";

import { Suspense, useCallback, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import { useI18n, num, egp } from "@/lib/i18n";
import { PageHeader } from "@/components/page-header";
import { Card, Badge } from "@/components/ui";
import {
  KpiRow,
  StatTile,
  Pagination,
  usePagination,
} from "@/components/dashboard-ui";
import { IcInbox, IcCustomers, IcSend, IcX } from "@/components/icons";
import {
  renderEmailHtml,
  SAMPLE_CONTEXT,
  type EmailTemplate,
  needsEmailSanitizer,
} from "@/lib/email";
import { useEmailSanitizer } from "@/components/email/use-email-sanitizer";
import {
  filterAudience,
  FIELD_LABELS,
  type AudienceCustomer,
  type Segment,
  type SegmentRule,
  type RuleField,
} from "@/lib/segments";
import { useTemplates, useSegments } from "@/lib/email-store";
import { TemplatesGallery } from "./templates-gallery";
import { SendingDomainCard } from "./sending-domain";
import { errText } from "./email-errors";
import { listEmailAudience } from "./audience-actions";
import {
  audienceCountAction,
  cancelCampaignAction,
  deleteCampaignAction,
  getSenderAction,
  listCampaignsAction,
  resubscribeAction,
  saveCampaignDraftAction,
  saveSenderAction,
  getUtmDefaultsAction,
  saveUtmDefaultsAction,
  sendCampaignAction,
  sendTestAction,
  suppressionsAction,
  testSenderAction,
  type CampaignInput,
  type CampaignStatus,
  type CampaignView,
  type SenderView,
} from "./actions";

type Tab = "campaigns" | "templates" | "audiences" | "sender";

function uuid(): string {
  try {
    return crypto.randomUUID();
  } catch {
    return "t" + Date.now() + Math.floor(Math.random() * 1e6);
  }
}

export default function EmailPage() {
  return (
    <Suspense fallback={null}>
      <EmailInner />
    </Suspense>
  );
}

function EmailInner() {
  const { lang } = useI18n();
  const ar = lang === "ar";
  const search = useSearchParams();
  const initialTab = (search.get("tab") as Tab) || "campaigns";
  const [tab, setTab] = useState<Tab>(["campaigns", "templates", "audiences", "sender"].includes(initialTab) ? initialTab : "campaigns");
  const [sender, setSender] = useState<SenderView | null>(null);
  const loadSender = useCallback(() => {
    getSenderAction().then((r) => r.ok && setSender(r.data));
  }, []);
  useEffect(() => {
    loadSender();
  }, [loadSender]);

  const [audience, setAudience] = useState<AudienceCustomer[]>([]);
  const [audienceLoaded, setAudienceLoaded] = useState(false);
  useEffect(() => {
    (async () => {
      const res = await listEmailAudience();
      if (res.ok) setAudience(res.data);
      setAudienceLoaded(true);
    })();
  }, []);

  const emailable = audience.filter((c) => c.email).length;

  const tabs: { id: Tab; label: string }[] = [
    { id: "campaigns", label: ar ? "الحملات" : "Campaigns" },
    { id: "templates", label: ar ? "القوالب" : "Templates" },
    { id: "audiences", label: ar ? "الجماهير" : "Audiences" },
    { id: "sender", label: ar ? "المُرسِل" : "Sender" },
  ];

  return (
    <>
      <PageHeader
        title={ar ? "التسويق بالبريد" : "Email marketing"}
        subtitle={ar ? "قوالب وشرائح وحملات بريدية" : "Templates, segments & email campaigns"}
        actions={<a href="/email/brand" className="btn-outline">{ar ? "إعدادات البراند" : "Brand settings"}</a>}
      />

      <div className="mb-4">
        <KpiRow cols={3}>
          <StatTile icon={IcCustomers} label={ar ? "عملاء" : "Customers"} value={num(audience.length, lang)} accent="brand" />
          <StatTile icon={IcInbox} label={ar ? "لديهم بريد" : "Reachable by email"} value={num(emailable, lang)} accent="sky" />
          <StatTile
            icon={IcSend}
            label={ar ? "بريد الإرسال" : "Sending from"}
            value={sender?.sesFrom ? sender.sesFrom : sender?.configured ? sender.fromEmail || sender.user : ar ? "غير متصل" : "Not connected"}
            accent={sender?.sesFrom || sender?.configured ? "emerald" : "amber"}
          />
        </KpiRow>
      </div>

      <div className="mb-4 flex gap-1 rounded-xl border border-line bg-surface p-1">
        {tabs.map((tb) => (
          <button
            key={tb.id}
            onClick={() => setTab(tb.id)}
            className={`flex-1 rounded-lg px-3 py-2 text-sm font-medium transition-colors ${
              tab === tb.id ? "bg-brand-50 text-brand-700" : "text-ink-muted hover:bg-surface-hover"
            }`}
          >
            {tb.label}
          </button>
        ))}
      </div>

      {tab === "templates" && <TemplatesGallery ar={ar} />}
      {tab === "audiences" && (
        <>
          <AudiencesTab ar={ar} audience={audience} loaded={audienceLoaded} />
          <UnsubscribedCard ar={ar} />
        </>
      )}
      {tab === "campaigns" && <CampaignsTab ar={ar} senderReady={Boolean(sender?.configured || sender?.sesFrom)} />}
      {tab === "sender" && (
        <>
          <SenderTab ar={ar} sender={sender} onSaved={loadSender} />
          <SendingDomainCard ar={ar} onChanged={loadSender} />
          <UtmDefaultsCard ar={ar} />
        </>
      )}
    </>
  );
}

// ---- Audiences / Segments ---------------------------------------------------
const FIELDS: RuleField[] = ["totalSpent", "ordersCount", "lastOrderDays", "governorate", "hasEmail"];

function AudiencesTab({ ar, audience, loaded }: { ar: boolean; audience: AudienceCustomer[]; loaded: boolean }) {
  const [segments, setSegments] = useSegments();
  const [activeId, setActiveId] = useState<string>("__all");

  const active = segments.find((s) => s.id === activeId) ?? null;
  const matched = useMemo(() => {
    if (activeId === "__all") return audience;
    return active ? filterAudience(audience, active) : audience;
  }, [audience, active, activeId]);
  const emailable = matched.filter((c) => c.email).length;
  // Paging replaces the old silent slice(0, 500): every match is now reachable.
  const pg = usePagination(matched, { perPage: 20, resetKey: activeId });

  function saveSegment(seg: Segment) {
    setSegments((prev) => {
      const i = prev.findIndex((s) => s.id === seg.id);
      if (i >= 0) {
        const copy = [...prev];
        copy[i] = seg;
        return copy;
      }
      return [seg, ...prev];
    });
    setActiveId(seg.id);
  }
  function removeSegment(id: string) {
    setSegments((prev) => prev.filter((s) => s.id !== id));
    if (activeId === id) setActiveId("__all");
  }

  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-[280px_1fr]">
      {/* left: segment list + builder */}
      <div className="space-y-3">
        <Card className="p-2">
          <button
            onClick={() => setActiveId("__all")}
            className={`flex w-full items-center justify-between rounded-lg px-3 py-2 text-sm ${activeId === "__all" ? "bg-brand-50 text-brand-700" : "text-ink-muted hover:bg-surface-hover"}`}
          >
            <span>{ar ? "كل العملاء" : "All customers"}</span>
            <span className="text-xs">{num(audience.length, ar ? "ar" : "en")}</span>
          </button>
          {segments.map((s) => {
            const count = filterAudience(audience, s).length;
            return (
              <div key={s.id} className={`group flex items-center gap-1 rounded-lg px-1 ${activeId === s.id ? "bg-brand-50" : "hover:bg-surface-hover"}`}>
                <button onClick={() => setActiveId(s.id)} className={`flex flex-1 items-center justify-between px-2 py-2 text-start text-sm ${activeId === s.id ? "text-brand-700" : "text-ink-muted"}`}>
                  <span className="min-w-0 truncate">{s.name}</span>
                  <span className="text-xs">{num(count, ar ? "ar" : "en")}</span>
                </button>
                <button onClick={() => removeSegment(s.id)} className="px-1 text-rose-400 opacity-0 group-hover:opacity-100" aria-label="Delete"><IcX className="h-3.5 w-3.5" /></button>
              </div>
            );
          })}
        </Card>

        <SegmentBuilder ar={ar} audience={audience} onSave={saveSegment} editing={active} />
      </div>

      {/* right: matched customers */}
      <Card className="overflow-hidden">
        <div className="flex flex-wrap items-center gap-3 border-b border-line px-4 py-3">
          <div className="text-sm font-semibold text-ink">{active ? active.name : ar ? "كل العملاء" : "All customers"}</div>
          <Badge className="bg-sky-50 text-sky-700">{num(matched.length, ar ? "ar" : "en")} {ar ? "مطابق" : "matched"}</Badge>
          <Badge className="bg-emerald-50 text-emerald-700">{num(emailable, ar ? "ar" : "en")} {ar ? "لديهم بريد" : "with email"}</Badge>
        </div>
        <div className="max-h-[520px] overflow-auto">
          {!loaded ? (
            <p className="p-8 text-center text-sm text-ink-soft">{ar ? "جارٍ التحميل…" : "Loading…"}</p>
          ) : matched.length === 0 ? (
            <p className="p-8 text-center text-sm text-ink-soft">{ar ? "لا يوجد عملاء مطابقون" : "No matching customers"}</p>
          ) : (
            <table className="w-full min-w-[560px] text-sm">
              <thead>
                <tr className="border-b border-line text-xs text-ink-soft">
                  <th className="px-4 py-2 text-start font-medium">{ar ? "العميل" : "Customer"}</th>
                  <th className="px-3 py-2 text-start font-medium">{ar ? "البريد" : "Email"}</th>
                  <th className="px-3 py-2 text-start font-medium">{ar ? "طلبات" : "Orders"}</th>
                  <th className="px-3 py-2 text-start font-medium">{ar ? "الإنفاق" : "Spent"}</th>
                </tr>
              </thead>
              <tbody>
                {pg.items.map((c) => (
                  <tr key={c.phone} className="border-b border-line last:border-0 hover:bg-surface-page">
                    <td className="px-4 py-2.5">
                      <div className="font-medium text-ink">{c.name}</div>
                      <div className="text-xs text-ink-soft" dir="ltr">{c.phone}</div>
                    </td>
                    <td className="px-3 py-2.5 text-ink-muted" dir="ltr">
                      {c.email ?? <span className="text-ink-soft">—</span>}
                    </td>
                    <td className="px-3 py-2.5 text-ink">{num(c.ordersCount, ar ? "ar" : "en")}</td>
                    <td className="px-3 py-2.5 font-medium text-ink">{num(c.totalSpent, ar ? "ar" : "en")}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>

        {loaded && <Pagination {...pg} />}
      </Card>
    </div>
  );
}

function SegmentBuilder({
  ar,
  audience,
  onSave,
  editing,
}: {
  ar: boolean;
  audience: AudienceCustomer[];
  onSave: (s: Segment) => void;
  editing: Segment | null;
}) {
  const [name, setName] = useState("");
  const [match, setMatch] = useState<"all" | "any">("all");
  const [rules, setRules] = useState<SegmentRule[]>([{ field: "totalSpent", op: "gte", value: 500 }]);

  useEffect(() => {
    if (editing) {
      setName(editing.name);
      setMatch(editing.match);
      setRules(editing.rules.length ? editing.rules : [{ field: "totalSpent", op: "gte", value: 0 }]);
    }
  }, [editing]);

  const preview = filterAudience(audience, { match, rules });

  function setRule(i: number, patch: Partial<SegmentRule>) {
    setRules((prev) => prev.map((r, idx) => (idx === i ? { ...r, ...patch } : r)));
  }
  function save() {
    const seg: Segment = {
      id: editing ? editing.id : uuid(),
      name: name.trim() || (ar ? "شريحة جديدة" : "New segment"),
      match,
      rules,
      updatedAt: Date.now(),
    };
    onSave(seg);
    if (!editing) {
      setName("");
      setRules([{ field: "totalSpent", op: "gte", value: 500 }]);
    }
  }

  return (
    <Card className="p-3">
      <div className="mb-2 text-sm font-semibold text-ink">{editing ? (ar ? "تعديل الشريحة" : "Edit segment") : ar ? "شريحة مخصّصة" : "Build a segment"}</div>
      <input
        className="mb-2 w-full rounded-lg border border-line bg-surface px-3 py-2 text-sm outline-none focus:border-brand-600"
        placeholder={ar ? "اسم الشريحة" : "Segment name"}
        value={name}
        onChange={(e) => setName(e.target.value)}
      />
      <div className="mb-2 flex items-center gap-2 text-xs text-ink-muted">
        {ar ? "طابق" : "Match"}
        <select value={match} onChange={(e) => setMatch(e.target.value as "all" | "any")} className="rounded-lg border border-line bg-surface px-2 py-1 text-xs">
          <option value="all">{ar ? "كل" : "all"}</option>
          <option value="any">{ar ? "أي" : "any"}</option>
        </select>
        {ar ? "الشروط" : "of the rules"}
      </div>

      <div className="space-y-2">
        {rules.map((r, i) => (
          <div key={i} className="flex items-center gap-1.5">
            <select value={r.field} onChange={(e) => setRule(i, { field: e.target.value as RuleField })} className="min-w-0 flex-1 rounded-lg border border-line bg-surface px-2 py-1.5 text-xs">
              {FIELDS.map((f) => (
                <option key={f} value={f}>{FIELD_LABELS[f]}</option>
              ))}
            </select>
            {r.field === "hasEmail" ? (
              <select value={String(r.value)} onChange={(e) => setRule(i, { op: "is", value: e.target.value === "true" })} className="rounded-lg border border-line bg-surface px-2 py-1.5 text-xs">
                <option value="true">{ar ? "نعم" : "yes"}</option>
                <option value="false">{ar ? "لا" : "no"}</option>
              </select>
            ) : r.field === "governorate" ? (
              <input value={String(r.value)} onChange={(e) => setRule(i, { op: "is", value: e.target.value })} placeholder={ar ? "المحافظة" : "e.g. Cairo"} className="w-24 rounded-lg border border-line bg-surface px-2 py-1.5 text-xs" />
            ) : (
              <>
                <select value={r.op} onChange={(e) => setRule(i, { op: e.target.value as "gte" | "lte" })} className="rounded-lg border border-line bg-surface px-1.5 py-1.5 text-xs">
                  <option value="gte">≥</option>
                  <option value="lte">≤</option>
                </select>
                <input type="number" value={Number(r.value)} onChange={(e) => setRule(i, { value: Number(e.target.value) || 0 })} className="w-20 rounded-lg border border-line bg-surface px-2 py-1.5 text-xs" />
              </>
            )}
            <button onClick={() => setRules((prev) => prev.filter((_, idx) => idx !== i))} className="px-1 text-rose-400" aria-label="Remove"><IcX className="h-3.5 w-3.5" /></button>
          </div>
        ))}
      </div>

      <button onClick={() => setRules((prev) => [...prev, { field: "ordersCount", op: "gte", value: 1 }])} className="btn-ghost mt-2 h-7 px-2 text-xs text-brand-600">+ {ar ? "شرط" : "Add rule"}</button>

      <div className="mt-3 flex items-center justify-between border-t border-line pt-3">
        <span className="text-xs text-ink-muted">{num(preview.length, ar ? "ar" : "en")} {ar ? "مطابق" : "match"}</span>
        <button onClick={save} className="btn-primary h-8 px-3 text-xs">{editing ? (ar ? "تحديث" : "Update") : ar ? "حفظ الشريحة" : "Save segment"}</button>
      </div>
    </Card>
  );
}

// ---- Campaigns --------------------------------------------------------------

const STATUS: Record<CampaignStatus, { ar: string; en: string; tone: string }> = {
  draft: { ar: "مسودة", en: "Draft", tone: "bg-slate-100 text-slate-600" },
  scheduled: { ar: "مجدولة", en: "Scheduled", tone: "bg-sky-50 text-sky-700" },
  sending: { ar: "جارٍ الإرسال", en: "Sending", tone: "bg-amber-50 text-amber-700" },
  sent: { ar: "مُرسلة", en: "Sent", tone: "bg-emerald-50 text-emerald-700" },
  failed: { ar: "فشلت", en: "Failed", tone: "bg-rose-50 text-rose-700" },
  cancelled: { ar: "أُلغيت", en: "Cancelled", tone: "bg-slate-100 text-slate-500" },
};

const pct = (a: number, b: number) => (b > 0 ? `${Math.round((a / b) * 1000) / 10}%` : "—");

const EMPTY_INPUT: CampaignInput = { id: null, name: "", subject: "", preheader: "", templateId: null, segmentId: null, discountCode: "" };

function CampaignsTab({ ar, senderReady }: { ar: boolean; senderReady: boolean }) {
  const lang = ar ? "ar" : "en";
  const [templates] = useTemplates();
  const [segments] = useSegments();
  const [campaigns, setCampaigns] = useState<CampaignView[]>([]);
  const [days, setDays] = useState(7);
  const [loaded, setLoaded] = useState(false);
  const [form, setForm] = useState<CampaignInput | null>(null);
  const [when, setWhen] = useState("");
  const [testTo, setTestTo] = useState("");
  const [count, setCount] = useState<{ recipients: number; audience: number; suppressed: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [preview, setPreview] = useState<EmailTemplate | null>(null);
  useEmailSanitizer(needsEmailSanitizer(preview));

  const reload = useCallback(async () => {
    const r = await listCampaignsAction();
    if (r.ok) {
      setCampaigns(r.data.campaigns);
      setDays(r.data.attributionDays);
    }
    setLoaded(true);
  }, []);
  useEffect(() => {
    reload();
  }, [reload]);
  // While something is going out, keep the numbers moving.
  const live = campaigns.some((c) => c.status === "sending" || c.status === "scheduled");
  useEffect(() => {
    if (!live) return;
    const t = setInterval(reload, 8000);
    return () => clearInterval(t);
  }, [live, reload]);

  const segmentId = form?.segmentId ?? null;
  useEffect(() => {
    if (!form) return;
    setCount(null);
    audienceCountAction(segmentId).then((r) => r.ok && setCount(r.data));
  }, [form ? "open" : "closed", segmentId]); // eslint-disable-line react-hooks/exhaustive-deps

  const pg = usePagination(campaigns, { perPage: 20 });
  const tpl = templates.find((t) => t.id === form?.templateId) ?? null;
  const patch = (p: Partial<CampaignInput>) => setForm((f) => (f ? { ...f, ...p } : f));

  function open(c?: CampaignView) {
    setNote(null);
    setWhen(c?.scheduledAt ? toLocalInput(c.scheduledAt) : "");
    setForm(
      c
        ? { id: c.id, name: c.name, subject: c.subject, preheader: c.preheader, templateId: c.templateId, segmentId: c.segmentId, discountCode: c.discountCode }
        : { ...EMPTY_INPUT },
    );
  }

  async function run(kind: "draft" | "send" | "schedule" | "test") {
    if (!form) return;
    setBusy(true);
    setNote(null);
    const input = { ...form, subject: form.subject || tpl?.subject || "", preheader: form.preheader || tpl?.preheader || "" };
    try {
      if (kind === "test") {
        const r = await sendTestAction(input, testTo);
        setNote(
          r.ok
            ? { ok: true, text: `${ar ? `أُرسلت رسالة تجريبية إلى ${testTo}` : `Test sent to ${testTo}`}${r.data.viaMailbox ? ` ${errText("test_via_mailbox", ar)}` : ""}` }
            : { ok: false, text: errText(r.error, ar) },
        );
        return;
      }
      if (kind === "draft") {
        const r = await saveCampaignDraftAction(input);
        if (!r.ok) return setNote({ ok: false, text: errText(r.error, ar) });
        setForm(null);
        await reload();
        return;
      }
      const at = kind === "schedule" ? (when ? new Date(when).toISOString() : "") : null;
      if (kind === "schedule" && !at) return setNote({ ok: false, text: ar ? "اختاري وقت الإرسال." : "Pick a send time." });
      const n = count?.recipients ?? 0;
      const sure = window.confirm(
        kind === "send"
          ? ar ? `إرسال «${input.name || input.subject}» الآن إلى ${n} مستلم؟` : `Send "${input.name || input.subject}" now to ${n} recipients?`
          : ar ? `جدولة الإرسال إلى ${n} مستلم؟` : `Schedule this campaign for ${n} recipients?`,
      );
      if (!sure) return;
      const r = await sendCampaignAction(input, at);
      if (!r.ok) return setNote({ ok: false, text: errText(r.error, ar) });
      setForm(null);
      await reload();
    } finally {
      setBusy(false);
    }
  }

  async function cancel(id: string) {
    if (!window.confirm(ar ? "إيقاف هذه الحملة؟ من لم تصله الرسالة بعد لن تصله." : "Stop this campaign? Anyone not sent to yet won't get it.")) return;
    await cancelCampaignAction(id);
    reload();
  }
  async function remove(id: string) {
    if (!window.confirm(ar ? "حذف هذه المسودة؟" : "Delete this draft?")) return;
    await deleteCampaignAction(id);
    reload();
  }

  const segName = (id: string | null) => (id ? segments.find((s) => s.id === id)?.name ?? "—" : ar ? "كل المشتركين" : "All subscribers");
  const input = "w-full rounded-lg border border-line bg-surface px-3 py-2 text-sm outline-none focus:border-brand-600";

  return (
    <>
      {!senderReady && (
        <div className="mb-4 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
          {ar
            ? "لم يتم إعداد بريد الإرسال بعد. يمكنك تجهيز الحملات والقوالب الآن، والإرسال يعمل بمجرد إضافة البريد في تبويب «المُرسِل»."
            : "No sending mailbox yet. You can prepare campaigns and templates now; sending works as soon as you add the mailbox in the Sender tab."}
        </div>
      )}

      {form && (
        <Card className="mb-4 p-4">
          <div className="mb-3 flex items-center justify-between">
            <h3 className="text-sm font-semibold text-ink">{form.id ? (ar ? "تعديل الحملة" : "Edit campaign") : ar ? "حملة جديدة" : "New campaign"}</h3>
            <button onClick={() => setForm(null)} className="btn-ghost h-8 w-8 p-0 text-ink-muted"><IcX className="h-4 w-4" /></button>
          </div>
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            <label className="block">
              <span className="mb-1 block text-xs font-medium text-ink-muted">{ar ? "اسم الحملة (داخلي)" : "Campaign name (internal)"}</span>
              <input value={form.name} onChange={(e) => patch({ name: e.target.value })} className={input} />
            </label>
            <label className="block">
              <span className="mb-1 block text-xs font-medium text-ink-muted">{ar ? "القالب" : "Template"}</span>
              <select value={form.templateId ?? ""} onChange={(e) => patch({ templateId: e.target.value || null })} className={input}>
                <option value="">{ar ? "اختاري قالباً" : "Choose a template"}</option>
                {templates.filter((t) => !t.theme.savedTemplate).map((t) => (<option key={t.id} value={t.id}>{t.name}</option>))}
              </select>
            </label>
            <label className="block">
              <span className="mb-1 block text-xs font-medium text-ink-muted">{ar ? "الموضوع" : "Subject"}</span>
              <input value={form.subject} onChange={(e) => patch({ subject: e.target.value })} placeholder={tpl?.subject || ""} className={input} />
            </label>
            <label className="block">
              <span className="mb-1 block text-xs font-medium text-ink-muted">{ar ? "نص المعاينة (يظهر بعد الموضوع)" : "Preview text (shown after the subject)"}</span>
              <input value={form.preheader} onChange={(e) => patch({ preheader: e.target.value })} placeholder={tpl?.preheader || ""} className={input} />
            </label>
            <label className="block">
              <span className="mb-1 block text-xs font-medium text-ink-muted">{ar ? "الجمهور" : "Audience"}</span>
              <select value={form.segmentId ?? ""} onChange={(e) => patch({ segmentId: e.target.value || null })} className={input}>
                <option value="">{ar ? "كل المشتركين" : "All subscribers"}</option>
                {segments.map((s) => (<option key={s.id} value={s.id}>{s.name}</option>))}
              </select>
            </label>
            <label className="block">
              <span className="mb-1 block text-xs font-medium text-ink-muted">{ar ? "كود الخصم ({{discount_code}})" : "Discount code ({{discount_code}})"}</span>
              <input value={form.discountCode} onChange={(e) => patch({ discountCode: e.target.value.toUpperCase() })} placeholder="WELCOME10" className={input} dir="ltr" />
            </label>
          </div>

          <div className="mt-3 flex flex-wrap items-center gap-3 rounded-xl bg-surface-page p-3">
            <Badge className="bg-emerald-50 text-emerald-700">
              {count ? num(count.recipients, lang) : "…"} {ar ? "مستلم" : "recipients"}
            </Badge>
            {count && (
              <span className="text-xs text-ink-soft">
                {ar
                  ? `من ${num(count.audience, lang)} في الجمهور · المستبعدون: بدون بريد أو ألغوا الاشتراك (${num(count.suppressed, lang)})`
                  : `of ${count.audience} in the audience · left out: no email, or unsubscribed (${count.suppressed})`}
              </span>
            )}
            {tpl && (
              <button onClick={() => setPreview(tpl)} className="btn-outline ms-auto h-8 px-3 text-xs">{ar ? "معاينة" : "Preview"}</button>
            )}
          </div>

          <div className="mt-3 grid gap-3 md:grid-cols-2">
            <div className="flex items-center gap-2">
              <input value={testTo} onChange={(e) => setTestTo(e.target.value)} placeholder={ar ? "بريدك لرسالة تجريبية" : "Your email, for a test"} className={input} dir="ltr" />
              <button onClick={() => run("test")} disabled={busy || !testTo || !form.templateId || !senderReady} className="btn-outline h-9 shrink-0 px-3 text-xs">
                {ar ? "إرسال تجربة" : "Send test"}
              </button>
            </div>
            <div className="flex items-center gap-2">
              <input type="datetime-local" value={when} onChange={(e) => setWhen(e.target.value)} className={input} />
              <button onClick={() => run("schedule")} disabled={busy || !senderReady} className="btn-outline h-9 shrink-0 px-3 text-xs">
                {ar ? "جدولة" : "Schedule"}
              </button>
            </div>
          </div>

          {note && <p className={`mt-3 text-sm ${note.ok ? "text-emerald-700" : "text-rose-600"}`}>{note.text}</p>}

          <div className="mt-3 flex items-center justify-end gap-2">
            <button onClick={() => run("draft")} disabled={busy} className="btn-outline h-9 px-3 text-sm">{ar ? "حفظ كمسودة" : "Save draft"}</button>
            <button onClick={() => run("send")} disabled={busy || !senderReady || !form.templateId || !count?.recipients} className="btn-primary h-9 gap-1.5 px-4 text-sm disabled:opacity-40">
              <IcSend className="h-4 w-4" /> {busy ? (ar ? "جارٍ…" : "Working…") : ar ? "إرسال الآن" : "Send now"}
            </button>
          </div>
        </Card>
      )}

      <Card className="overflow-hidden">
        <div className="flex items-center justify-between px-4 py-3">
          <h3 className="text-sm font-semibold text-ink">{ar ? "الحملات" : "Campaigns"}</h3>
          <div className="flex items-center gap-2">
            <button onClick={reload} className="btn-ghost h-9 px-2 text-xs text-ink-muted">{ar ? "تحديث" : "Refresh"}</button>
            {!form && <button onClick={() => open()} className="btn-primary h-9 px-3 text-sm">+ {ar ? "حملة جديدة" : "New campaign"}</button>}
          </div>
        </div>
        {!loaded ? (
          <p className="py-12 text-center text-sm text-ink-soft">{ar ? "جارٍ التحميل…" : "Loading…"}</p>
        ) : campaigns.length === 0 ? (
          <div className="flex flex-col items-center gap-3 py-16 text-center">
            <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-brand-50 text-brand-600"><IcInbox className="h-6 w-6" /></span>
            <div>
              <div className="font-semibold text-ink">{ar ? "لا توجد حملات بعد" : "No campaigns yet"}</div>
              <p className="mt-1 text-sm text-ink-soft">{ar ? "اختاري قالباً وجمهوراً وأرسلي حملتك الأولى." : "Pick a template and an audience, and send your first campaign."}</p>
            </div>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[980px] text-sm">
              <thead>
                <tr className="border-b border-line text-xs text-ink-soft">
                  <th className="th text-start">{ar ? "الحملة" : "Campaign"}</th>
                  <th className="th text-start">{ar ? "الحالة" : "Status"}</th>
                  <th className="th text-start">{ar ? "الجمهور" : "Audience"}</th>
                  <th className="th text-end">{ar ? "أُرسلت" : "Delivered"}</th>
                  <th className="th text-end">{ar ? "فُتحت" : "Opened"}</th>
                  <th className="th text-end">{ar ? "نُقرت" : "Clicked"}</th>
                  <th className="th text-end">{ar ? "طلبات" : "Orders"}</th>
                  <th className="th text-end">{ar ? "مبيعات" : "Sales"}</th>
                  <th className="th"></th>
                </tr>
              </thead>
              <tbody>
                {pg.items.map((c) => {
                  const s = c.stats;
                  const st = STATUS[c.status] ?? STATUS.draft;
                  return (
                    <tr key={c.id} className="border-b border-line last:border-0 hover:bg-surface-page">
                      <td className="td">
                        <div className="max-w-[16rem] truncate font-medium text-ink">{c.name}</div>
                        <div className="max-w-[16rem] truncate text-xs text-ink-soft">{c.subject}</div>
                      </td>
                      <td className="td">
                        <Badge className={st.tone}>{st[ar ? "ar" : "en"]}</Badge>
                        <div className="mt-0.5 text-[11px] text-ink-soft">
                          {c.status === "scheduled" && c.scheduledAt
                            ? new Date(c.scheduledAt).toLocaleString(ar ? "ar-EG" : "en-GB", { dateStyle: "medium", timeStyle: "short" })
                            : c.status === "sending"
                              ? `${num(s.delivered + s.failed, lang)} / ${num(s.recipients, lang)}`
                              : c.sentAt
                                ? new Date(c.sentAt).toLocaleDateString(ar ? "ar-EG" : "en-GB", { dateStyle: "medium" })
                                : ""}
                        </div>
                        {c.status === "sending" && c.pausedUntil && Date.parse(c.pausedUntil) > Date.now() && c.lastError && c.lastError !== "daily_limit_reached" ? (
                          // The provider refuses to send: retried with a growing pause, failed after 24 hours.
                          <div className="max-w-[14rem] text-[11px] text-rose-600" title={c.lastError}>
                            <div className="truncate">{errText(c.lastError, ar)}</div>
                            <div className="text-amber-700">
                              {ar ? "محاولة تانية " : "Retrying "}
                              {new Date(c.pausedUntil).toLocaleString(ar ? "ar-EG" : "en-GB", { hour: "2-digit", minute: "2-digit" })}
                            </div>
                          </div>
                        ) : c.status === "sending" && c.pausedUntil && Date.parse(c.pausedUntil) > Date.now() ? (
                          <div className="max-w-[14rem] text-[11px] text-amber-700" title={errText("daily_limit_reached", ar)}>
                            {ar ? "بيكمّل " : "Continues "}
                            {new Date(c.pausedUntil).toLocaleString(ar ? "ar-EG" : "en-GB", { weekday: "short", hour: "2-digit", minute: "2-digit" })}
                            {ar ? " (التسخين)" : " (warm-up)"}
                          </div>
                        ) : c.lastError && (c.status === "failed" || c.status === "sending") && (
                          <div className="line-clamp-2 max-w-[14rem] text-[11px] text-rose-600" title={c.lastError}>{errText(c.lastError, ar)}</div>
                        )}
                      </td>
                      <td className="td text-ink-muted">{segName(c.segmentId)}</td>
                      <td className="td text-end text-ink">
                        {num(s.delivered, lang)}
                        {s.failed > 0 && <span className="ms-1 text-[11px] text-rose-600">({num(s.failed, lang)} {ar ? "فشل" : "failed"})</span>}
                        {(s.bounced > 0 || s.complained > 0) && (
                          <div className="text-[11px] text-ink-soft">
                            {num(s.bounced, lang)} {ar ? "ارتد" : "bounced"} · {num(s.complained, lang)} {ar ? "شكوى" : s.complained === 1 ? "complaint" : "complaints"}
                          </div>
                        )}
                      </td>
                      <td className="td text-end">{pct(s.opened, s.delivered)}</td>
                      <td className="td text-end">{pct(s.clicked, s.delivered)}</td>
                      <td className="td text-end">{num(s.orders, lang)}</td>
                      <td className="td text-end font-medium text-ink">{egp(s.sales, lang)}</td>
                      <td className="td text-end">
                        {(c.status === "draft" || c.status === "failed" || c.status === "cancelled") && (
                          <button onClick={() => open(c)} className="btn-outline h-8 px-2 text-xs">{ar ? "تعديل" : "Edit"}</button>
                        )}
                        {(c.status === "scheduled" || c.status === "sending") && (
                          <button onClick={() => cancel(c.id)} className="btn-outline h-8 px-2 text-xs">{ar ? "إيقاف" : "Stop"}</button>
                        )}
                        {(c.status === "draft" || c.status === "cancelled" || c.status === "failed") && (
                          <button onClick={() => remove(c.id)} className="btn-ghost h-8 w-8 p-0 text-rose-500" aria-label="Delete"><IcX className="h-3.5 w-3.5" /></button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        <div className="border-t border-line px-4 py-2 text-[11px] text-ink-soft">
          {ar
            ? `«فُتحت» تُحسب عند تحميل الصور أو النقر. «الطلبات والمبيعات» = طلبات من نقروا على الرسالة خلال ${days} أيام من النقر (آخر نقرة).`
            : `Opens count when images load or a link is clicked. Orders & sales = orders by people who clicked, within ${days} days of their last click.`}
        </div>
        <Pagination {...pg} />
      </Card>

      {preview && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" onClick={() => setPreview(null)}>
          <div className="flex h-[85vh] w-full max-w-md flex-col overflow-hidden rounded-2xl bg-surface" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between border-b border-line px-4 py-2">
              <span className="text-sm font-semibold text-ink">{preview.name}</span>
              <button onClick={() => setPreview(null)} className="btn-ghost h-8 w-8 p-0"><IcX className="h-4 w-4" /></button>
            </div>
            <iframe
              title="preview"
              srcDoc={renderEmailHtml(preview, { ...SAMPLE_CONTEXT, discount_code: form?.discountCode || SAMPLE_CONTEXT.discount_code })}
              className="flex-1 border-0 bg-white"
            />
          </div>
        </div>
      )}
    </>
  );
}

function toLocalInput(iso: string): string {
  const d = new Date(iso);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

// ---- Sender (the store's mailbox) -------------------------------------------
const PRESETS = [
  { id: "outlook", label: "Outlook / Microsoft 365", host: "smtp.office365.com", port: 587 },
  { id: "gmail", label: "Gmail / Google Workspace", host: "smtp.gmail.com", port: 587 },
  { id: "hostinger", label: "Hostinger email", host: "smtp.hostinger.com", port: 465 },
  { id: "zoho", label: "Zoho Mail", host: "smtp.zoho.com", port: 587 },
  { id: "other", label: "Other (SMTP)", host: "", port: 587 },
];

function SenderTab({ ar, sender, onSaved }: { ar: boolean; sender: SenderView | null; onSaved: () => void }) {
  const [host, setHost] = useState("");
  const [port, setPort] = useState(587);
  const [user, setUser] = useState("");
  const [pass, setPass] = useState("");
  const [fromEmail, setFromEmail] = useState("");
  const [fromName, setFromName] = useState("");
  const [testTo, setTestTo] = useState("");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    if (!sender) return;
    setHost(sender.host);
    setPort(sender.port);
    setUser(sender.user);
    setFromEmail(sender.fromEmail);
    setFromName(sender.fromName);
  }, [sender]);

  const preset = PRESETS.find((p) => p.host === host)?.id ?? "other";
  const input = "w-full rounded-lg border border-line bg-surface px-3 py-2 text-sm outline-none focus:border-brand-600";

  async function save() {
    setBusy(true);
    setNote(null);
    const r = await saveSenderAction({ host, port, user, pass, fromEmail: fromEmail || user, fromName });
    setBusy(false);
    if (!r.ok) return setNote({ ok: false, text: errText(r.error, ar) });
    setPass("");
    setNote({ ok: true, text: ar ? "تم الحفظ. يمكن إرسال رسالة تجريبية للتأكد من أن البريد يعمل." : "Saved. Send a test to make sure it works." });
    onSaved();
  }
  // Test what is on screen (saved or not): an empty password field means the saved one.
  async function test() {
    setBusy(true);
    setNote(null);
    const r = await testSenderAction(testTo, { host, port, user, pass, fromEmail: fromEmail || user, fromName });
    setBusy(false);
    if (!r.ok) return setNote({ ok: false, text: errText(r.error, ar) });
    const unsaved = r.data.unsaved ? (ar ? " هذه البيانات لم تُحفظ بعد: يلزم الضغط على «حفظ» لاستخدامها في الإرسال." : " These settings aren't saved yet: press Save to send with them.") : "";
    setNote({ ok: true, text: (ar ? `أُرسلت رسالة تجريبية إلى ${testTo}. يمكن التحقق من صندوق الوارد (والرسائل غير المرغوب فيها).` : `Sent to ${testTo} — check the inbox (and spam).`) + unsaved });
  }

  return (
    <Card className="p-4">
      <div className="mb-1 flex items-center gap-2">
        <h3 className="text-sm font-semibold text-ink">{ar ? "بريد الإرسال" : "Sending mailbox"}</h3>
        {sender?.configured ? (
          <Badge className="bg-emerald-50 text-emerald-700">{ar ? "متصل" : "Connected"}</Badge>
        ) : (
          <Badge className="bg-amber-50 text-amber-700">{ar ? "غير متصل" : "Not connected"}</Badge>
        )}
      </div>
      <p className="mb-4 text-xs leading-relaxed text-ink-soft">
        {ar
          ? "الرسائل تُرسل من بريد المتجر نفسه. مع Gmail، أو Outlook مع التحقق بخطوتين، يلزم استخدام «كلمة مرور التطبيق» (16 حرفاً) وليس كلمة مرور الحساب، واسم المستخدم هو عنوان البريد نفسه. زر «اختبار» يجرّب البيانات المكتوبة هنا حتى قبل الحفظ."
          : "Emails go out from the store's own mailbox. For Gmail, or Outlook with two-step sign-in, use an app password (16 letters), not the account password; the username is the email address itself. Test tries what's typed here, even before you save."}
      </p>
      <div className="grid gap-3 md:grid-cols-2">
        <label className="block md:col-span-2">
          <span className="mb-1 block text-xs font-medium text-ink-muted">{ar ? "مزوّد البريد" : "Email provider"}</span>
          <select
            value={preset}
            onChange={(e) => {
              const p = PRESETS.find((x) => x.id === e.target.value)!;
              setHost(p.host);
              setPort(p.port);
            }}
            className={input}
          >
            {PRESETS.map((p) => (<option key={p.id} value={p.id}>{p.label}</option>))}
          </select>
        </label>
        <label className="block">
          <span className="mb-1 block text-xs font-medium text-ink-muted">SMTP host</span>
          <input value={host} onChange={(e) => setHost(e.target.value.trim())} className={input} dir="ltr" />
        </label>
        <label className="block">
          <span className="mb-1 block text-xs font-medium text-ink-muted">Port</span>
          <select value={port} onChange={(e) => setPort(Number(e.target.value))} className={input}>
            <option value={587}>587 (STARTTLS)</option>
            <option value={465}>465 (SSL)</option>
            <option value={2525}>2525</option>
            <option value={25}>25</option>
          </select>
        </label>
        <label className="block">
          <span className="mb-1 block text-xs font-medium text-ink-muted">{ar ? "البريد (اسم المستخدم)" : "Email address (username)"}</span>
          <input value={user} onChange={(e) => setUser(e.target.value.trim())} placeholder="hello@yourstore.com" className={input} dir="ltr" name="smtp-username" autoComplete="off" data-1p-ignore data-lpignore="true" />
        </label>
        <label className="block">
          <span className="mb-1 block text-xs font-medium text-ink-muted">{ar ? "كلمة المرور" : "Password"}</span>
          <input
            type="password"
            value={pass}
            onChange={(e) => setPass(e.target.value)}
            placeholder={sender?.hasPassword ? (ar ? "محفوظة — ترك الحقل فارغاً يُبقي عليها" : "Saved — leave empty to keep it") : ""}
            className={input}
            name="smtp-app-password"
            autoComplete="new-password"
            data-1p-ignore
            data-lpignore="true"
            dir="ltr"
          />
        </label>
        <label className="block">
          <span className="mb-1 block text-xs font-medium text-ink-muted">{ar ? "اسم المُرسِل" : "Sender name"}</span>
          <input value={fromName} onChange={(e) => setFromName(e.target.value)} placeholder={ar ? "اسم متجرك" : "Your store's name"} className={input} />
        </label>
        <label className="block">
          <span className="mb-1 block text-xs font-medium text-ink-muted">{ar ? "بريد المُرسِل (إن كان مختلفاً)" : "From address (if different)"}</span>
          <input value={fromEmail} onChange={(e) => setFromEmail(e.target.value.trim())} placeholder={user || "hello@yourstore.com"} className={input} dir="ltr" />
        </label>
      </div>
      <div className="mt-4 flex flex-wrap items-center gap-2">
        <button onClick={save} disabled={busy || !host || !user} className="btn-primary h-9 px-4 text-sm">{ar ? "حفظ" : "Save"}</button>
        <div className="ms-auto flex items-center gap-2">
          <input value={testTo} onChange={(e) => setTestTo(e.target.value)} placeholder={ar ? "إرسال تجربة إلى…" : "Send a test to…"} className={`${input} w-56`} dir="ltr" />
          <button onClick={test} disabled={busy || !testTo || !host || !user || !(pass || sender?.hasPassword)} className="btn-outline h-9 px-3 text-sm">{ar ? "اختبار" : "Test"}</button>
        </div>
      </div>
      {note && <p className={`mt-3 text-sm ${note.ok ? "text-emerald-700" : "text-rose-600"}`} dir="auto">{note.text}</p>}
      <div className="mt-4 rounded-xl bg-surface-page p-3 text-xs leading-relaxed text-ink-muted">
        {ar
          ? "كل رسالة تسويقية فيها رابط إلغاء اشتراك، وزر «إلغاء الاشتراك» الذي تعرضه Gmail وOutlook. من يلغي الاشتراك أو يرتد بريده لا تصله أي حملة بعدها. الإرسال بمعدل ٣٠ رسالة في الدقيقة لحماية سمعة البريد."
          : "Every marketing email carries an unsubscribe link and the one-click Unsubscribe that Gmail and Outlook show. Anyone who unsubscribes, or whose address bounces, gets no further campaigns. Sending runs at 30 emails a minute to protect the mailbox's reputation."}
      </div>
    </Card>
  );
}

/** Default UTMs: utm_source and utm_medium for every email without its own (⋯ → Edit UTM parameters). */
function UtmDefaultsCard({ ar }: { ar: boolean }) {
  const [saved, setSaved] = useState<{ source: string; medium: string } | null>(null);
  const [v, setV] = useState({ source: "", medium: "" });
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  useEffect(() => {
    getUtmDefaultsAction().then((r) => {
      const d = { source: (r.ok && r.data.source) || "email", medium: (r.ok && r.data.medium) || "email" };
      setSaved(d);
      setV(d);
    });
  }, []);
  const input = "h-10 w-full rounded-lg border border-line bg-surface px-3 text-sm text-ink outline-none focus:border-brand-600";
  const changed = saved && (v.source !== saved.source || v.medium !== saved.medium);
  const field = (k: "source" | "medium") => (
    <label className="block">
      <span className="mb-1 flex text-xs font-medium text-ink-muted">
        <span className="flex-1">utm_{k}</span>
        <span className="tabular-nums text-ink-soft">{v[k].length}/200</span>
      </span>
      <input value={v[k]} maxLength={200} onChange={(e) => setV({ ...v, [k]: e.target.value.replace(/\s+/g, "-").slice(0, 200) })} className={input} dir="ltr" />
    </label>
  );
  return (
    <div id="utm" className="scroll-mt-4">
    <Card className="mt-4 p-4">
      <h3 className="text-[15px] font-semibold text-ink">{ar ? "قيم UTM الافتراضية" : "Default UTMs"}</h3>
      <p className="mt-1 text-sm text-ink-muted">
        {ar
          ? "بتتضاف لروابط كل الإيميلات، علشان الزيارات تظهر في التحليلات. utm_campaign بيبقى اسم الإيميل ورقم الحملة. ويمكن تغييرها لإيميل واحد من ⋯ ← تعديل UTM."
          : "Added to the links of every email so visits show up in Analytics. utm_campaign is the email's name and campaign ID. Change them for one email from ⋯ → Edit UTM parameters."}
      </p>
      <div className="mt-3 grid gap-3 sm:grid-cols-2">
        {field("source")}
        {field("medium")}
      </div>
      <div className="mt-3 flex items-center gap-3">
        <button
          disabled={!changed}
          onClick={async () => {
            const r = await saveUtmDefaultsAction({ source: v.source.trim(), medium: v.medium.trim() });
            if (r.ok) setSaved({ ...v });
            setNote(r.ok ? { ok: true, text: ar ? "اتحفظ." : "Saved." } : { ok: false, text: r.error });
          }}
          className="btn-primary h-9 px-4 text-sm disabled:opacity-40"
        >
          {ar ? "حفظ" : "Save"}
        </button>
        {note && <span className={`text-sm ${note.ok ? "text-emerald-700" : "text-rose-600"}`}>{note.text}</span>}
      </div>
    </Card>
    </div>
  );
}

function UnsubscribedCard({ ar }: { ar: boolean }) {
  const [rows, setRows] = useState<{ email: string; reason: string; at: string }[] | null>(null);
  const load = useCallback(() => {
    suppressionsAction().then((r) => setRows(r.ok ? r.data : []));
  }, []);
  useEffect(() => {
    load();
  }, [load]);
  if (!rows || rows.length === 0) return null;
  return (
    <Card className="mt-4 overflow-hidden">
      <div className="border-b border-line px-4 py-3 text-sm font-semibold text-ink">
        {ar ? "لا تُرسل لهم حملات" : "Not sent marketing email"} <span className="text-xs font-normal text-ink-soft">({rows.length})</span>
      </div>
      <ul className="max-h-72 divide-y divide-line overflow-auto">
        {rows.map((r) => (
          <li key={r.email} className="flex items-center gap-3 px-4 py-2 text-sm">
            <span className="min-w-0 flex-1 truncate text-ink" dir="ltr">{r.email}</span>
            <Badge className="bg-slate-100 text-slate-600">
              {r.reason === "unsubscribed" ? (ar ? "ألغى الاشتراك" : "Unsubscribed") : r.reason === "bounced" ? (ar ? "بريد مرتد" : "Bounced") : r.reason}
            </Badge>
            {r.reason !== "unsubscribed" && (
              <button
                onClick={async () => {
                  await resubscribeAction(r.email);
                  load();
                }}
                className="btn-ghost h-7 px-2 text-xs text-brand-600"
              >
                {ar ? "إعادة" : "Restore"}
              </button>
            )}
          </li>
        ))}
      </ul>
    </Card>
  );
}
