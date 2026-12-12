"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useI18n, egp, num } from "@/lib/i18n";
import { PageHeader } from "@/components/page-header";
import { Card, Badge } from "@/components/ui";
import { Pagination, usePagination } from "@/components/dashboard-ui";
import { IcCustomers, IcMail, IcPlus, IcTrash, IcX } from "@/components/icons";
import {
  FIELD_KIND,
  FIELD_LABELS,
  FIELD_LABELS_AR,
  LOYALTY_LEVELS,
  filterAudience,
  segmentTemplates,
  type AudienceCustomer,
  type RuleField,
  type RuleOp,
  type Segment,
  type SegmentRule,
} from "@/lib/segments";
import { listEmailAudience } from "../../email/audience-actions";
import { deleteSegmentAction, listSegmentsAction, saveSegmentAction } from "../../email/actions";

/**
 * Customers → Segments, the way Shopify does it: a list of saved segments with
 * how many customers each holds and what share of all customers that is, a
 * rule builder (all / any of the conditions) with a live count, and the
 * customers who match. The same segments are the audiences for email
 * campaigns (they are stored in email_segments).
 */

const FIELDS: RuleField[] = [
  "ordersCount",
  "totalSpent",
  "avgOrder",
  "lastOrderDays",
  "firstOrderDays",
  "customerSinceDays",
  "governorate",
  "city",
  "loyaltyLevel",
  "emailSubscribed",
  "hasEmail",
  "birthdayMonth",
];

const OPS: Record<"number" | "text" | "bool" | "level" | "month", { v: RuleOp; ar: string; en: string }[]> = {
  number: [
    { v: "gte", ar: "على الأقل", en: "at least" },
    { v: "lte", ar: "على الأكثر", en: "at most" },
    { v: "is", ar: "يساوي", en: "exactly" },
  ],
  text: [
    { v: "is", ar: "هي", en: "is" },
    { v: "not", ar: "ليست", en: "is not" },
  ],
  bool: [{ v: "is", ar: "", en: "" }],
  level: [
    { v: "is", ar: "هو", en: "is" },
    { v: "not", ar: "ليس", en: "is not" },
  ],
  month: [
    { v: "is", ar: "هو", en: "is" },
    { v: "not", ar: "ليس", en: "is not" },
  ],
};

const MONTHS_EN = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const MONTHS_AR = ["يناير", "فبراير", "مارس", "أبريل", "مايو", "يونيو", "يوليو", "أغسطس", "سبتمبر", "أكتوبر", "نوفمبر", "ديسمبر"];

function uuid(): string {
  try {
    return crypto.randomUUID();
  } catch {
    return "seg" + Date.now() + Math.floor(Math.random() * 1e6);
  }
}

const defaultRule = (field: RuleField): SegmentRule => {
  const kind = FIELD_KIND[field];
  if (kind === "bool") return { field, op: "is", value: true };
  if (kind === "level") return { field, op: "is", value: "muse" };
  if (kind === "month") return { field, op: "is", value: 0 };
  if (kind === "text") return { field, op: "is", value: "" };
  return { field, op: "gte", value: field === "ordersCount" ? 1 : 0 };
};

export default function SegmentsPage() {
  const { lang } = useI18n();
  const ar = lang === "ar";
  const [audience, setAudience] = useState<AudienceCustomer[]>([]);
  const [segments, setSegments] = useState<Segment[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [editing, setEditing] = useState<Segment | null>(null);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [showTemplates, setShowTemplates] = useState(false);

  useEffect(() => {
    Promise.all([listEmailAudience(), listSegmentsAction()]).then(([a, s]) => {
      if (a.ok) setAudience(a.data);
      if (s.ok) setSegments(s.data);
      setLoaded(true);
    });
  }, []);

  const total = audience.length;
  const pct = (n: number) => (total ? `${Math.round((n / total) * 1000) / 10}%` : "0%");
  const matched = useMemo(() => (editing ? filterAudience(audience, editing) : audience), [audience, editing]);
  const pg = usePagination(matched, { perPage: 25, resetKey: editing ? JSON.stringify(editing.rules) + editing.match : "all" });

  const governorates = useMemo(() => [...new Set(audience.map((c) => c.governorate).filter(Boolean) as string[])].sort(), [audience]);
  const cities = useMemo(() => [...new Set(audience.map((c) => c.city).filter(Boolean) as string[])].sort(), [audience]);

  function open(seg: Segment | null) {
    setNote(null);
    setDirty(false);
    setShowTemplates(false);
    setEditing(seg ? { ...seg, rules: seg.rules.map((r) => ({ ...r })) } : null);
  }
  function startNew(tpl?: ReturnType<typeof segmentTemplates>[number]) {
    open(null);
    setEditing({
      id: uuid(),
      name: tpl ? (ar ? tpl.nameAr : tpl.name) : ar ? "شريحة جديدة" : "New segment",
      match: tpl?.match ?? "all",
      rules: tpl ? tpl.rules.map((r) => ({ ...r })) : [defaultRule("ordersCount")],
      updatedAt: Date.now(),
    });
    setDirty(true);
  }
  const patch = (p: Partial<Segment>) => {
    setEditing((e) => (e ? { ...e, ...p } : e));
    setDirty(true);
  };
  const setRule = (i: number, r: SegmentRule) => patch({ rules: editing!.rules.map((x, k) => (k === i ? r : x)) });

  async function save() {
    if (!editing) return;
    setBusy(true);
    const seg = { ...editing, name: editing.name.trim() || (ar ? "شريحة بدون اسم" : "Untitled segment"), updatedAt: Date.now() };
    const r = await saveSegmentAction(seg);
    setBusy(false);
    if (!r.ok) return setNote({ ok: false, text: r.error });
    setSegments((prev) => (prev.some((s) => s.id === seg.id) ? prev.map((s) => (s.id === seg.id ? seg : s)) : [...prev, seg]));
    setEditing(seg);
    setDirty(false);
    setNote({ ok: true, text: ar ? "تم الحفظ" : "Saved" });
  }
  async function remove() {
    if (!editing || !segments.some((s) => s.id === editing.id)) return open(null);
    if (!window.confirm(ar ? `حذف «${editing.name}»؟` : `Delete “${editing.name}”?`)) return;
    const r = await deleteSegmentAction(editing.id);
    if (!r.ok) return setNote({ ok: false, text: r.error });
    setSegments((prev) => prev.filter((s) => s.id !== editing.id));
    open(null);
  }
  function exportCsv() {
    const rows = [["name", "phone", "email", "orders", "total_spent", "last_order", "governorate", "city", "loyalty_level"]];
    for (const c of matched)
      rows.push([c.name, c.phone, c.email ?? "", String(c.ordersCount), String(c.totalSpent), c.lastOrderDate ?? "", c.governorate ?? "", c.city ?? "", c.loyaltyLevel ?? ""]);
    const csv = "﻿" + rows.map((r) => r.map((v) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v)).join(",")).join("\n");
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    a.download = `${(editing?.name || "customers").replace(/[^\p{L}\p{N}]+/gu, "-")}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  const input = "rounded-lg border border-line bg-surface px-2.5 py-1.5 text-sm outline-none focus:border-brand-600";
  const L = (f: RuleField) => (ar ? FIELD_LABELS_AR[f] : FIELD_LABELS[f]);
  const isSaved = editing ? segments.some((s) => s.id === editing.id) : false;

  return (
    <>
      <PageHeader
        title={ar ? "شرائح العملاء" : "Customer segments"}
        subtitle={ar ? "جمّعي العملاء حسب ما يشترونه ومتى وأين، واستخدميهم في الحملات" : "Group customers by what, when and where they buy, and use them in campaigns"}
        primary={{ label: ar ? "إنشاء شريحة" : "Create segment", onClick: () => setShowTemplates((v) => !v), icon: <IcPlus className="h-4 w-4" /> }}
      />

      {showTemplates && (
        <Card className="mb-4 p-4">
          <div className="mb-2 flex items-center justify-between">
            <div className="text-sm font-semibold text-ink">{ar ? "ابدئي من قالب" : "Start from a template"}</div>
            <button onClick={() => startNew()} className="btn-outline h-8 px-3 text-xs">{ar ? "شريحة فارغة" : "Blank segment"}</button>
          </div>
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {segmentTemplates().map((t) => {
              const n = filterAudience(audience, t).length;
              return (
                <button key={t.key} onClick={() => startNew(t)} className="rounded-xl border border-line bg-surface p-3 text-start hover:border-brand-600">
                  <div className="text-sm font-medium text-ink">{ar ? t.nameAr : t.name}</div>
                  <div className="mt-0.5 text-xs text-ink-soft">
                    {num(n, lang)} {ar ? "عميل" : "customers"} · {pct(n)}
                  </div>
                </button>
              );
            })}
          </div>
        </Card>
      )}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[300px_1fr]">
        {/* ---- saved segments ---- */}
        <Card className="h-fit p-2">
          <button
            onClick={() => open(null)}
            className={`flex w-full items-center justify-between rounded-lg px-3 py-2 text-sm ${!editing ? "bg-brand-50 text-brand-700" : "text-ink-muted hover:bg-surface-hover"}`}
          >
            <span className="flex items-center gap-2"><IcCustomers className="h-4 w-4" /> {ar ? "كل العملاء" : "All customers"}</span>
            <span className="text-xs">{num(total, lang)}</span>
          </button>
          {segments.map((s) => {
            const n = filterAudience(audience, s).length;
            const active = editing?.id === s.id;
            return (
              <button
                key={s.id}
                onClick={() => open(s)}
                className={`flex w-full items-center justify-between gap-2 rounded-lg px-3 py-2 text-start text-sm ${active ? "bg-brand-50 text-brand-700" : "text-ink-muted hover:bg-surface-hover"}`}
              >
                <span className="min-w-0 truncate">{s.name}</span>
                <span className="shrink-0 text-xs">{num(n, lang)} · {pct(n)}</span>
              </button>
            );
          })}
          {loaded && segments.length === 0 && (
            <p className="px-3 py-2 text-xs text-ink-soft">{ar ? "لا توجد شرائح محفوظة بعد." : "No saved segments yet."}</p>
          )}
        </Card>

        <div className="min-w-0 space-y-4">
          {/* ---- the rule builder ---- */}
          {editing && (
            <Card className="p-4">
              <div className="mb-3 flex flex-wrap items-center gap-2">
                <input
                  value={editing.name}
                  onChange={(e) => patch({ name: e.target.value })}
                  className="min-w-0 flex-1 rounded-lg border border-transparent bg-transparent px-1 py-1 text-base font-semibold text-ink outline-none hover:border-line focus:border-brand-600"
                />
                {dirty && <Badge className="bg-amber-50 text-amber-700">{ar ? "غير محفوظ" : "Unsaved"}</Badge>}
                <button onClick={() => open(null)} className="btn-ghost h-8 w-8 p-0 text-ink-muted" aria-label="Close"><IcX className="h-4 w-4" /></button>
              </div>

              <div className="mb-2 flex items-center gap-2 text-sm text-ink-muted">
                {ar ? "العملاء الذين يطابقون" : "Customers who match"}
                <select value={editing.match} onChange={(e) => patch({ match: e.target.value as Segment["match"] })} className={input}>
                  <option value="all">{ar ? "كل" : "all"}</option>
                  <option value="any">{ar ? "أي من" : "any"}</option>
                </select>
                {ar ? "الشروط التالية" : "of these conditions"}
              </div>

              <div className="space-y-2">
                {editing.rules.map((r, i) => {
                  const kind = FIELD_KIND[r.field];
                  return (
                    <div key={i} className="flex flex-wrap items-center gap-2 rounded-xl bg-surface-page p-2">
                      <select value={r.field} onChange={(e) => setRule(i, defaultRule(e.target.value as RuleField))} className={`${input} min-w-[170px]`}>
                        {FIELDS.map((f) => (
                          <option key={f} value={f}>{L(f)}</option>
                        ))}
                      </select>
                      {kind !== "bool" && (
                        <select value={r.op} onChange={(e) => setRule(i, { ...r, op: e.target.value as RuleOp })} className={input}>
                          {OPS[kind].map((o) => (
                            <option key={o.v} value={o.v}>{ar ? o.ar : o.en}</option>
                          ))}
                        </select>
                      )}
                      {kind === "number" && (
                        <input type="number" min={0} value={Number(r.value)} onChange={(e) => setRule(i, { ...r, value: Number(e.target.value) || 0 })} className={`${input} w-28`} />
                      )}
                      {kind === "text" && (
                        <>
                          <input
                            list={`seg-list-${r.field}`}
                            value={String(r.value)}
                            onChange={(e) => setRule(i, { ...r, value: e.target.value })}
                            placeholder={r.field === "city" ? (ar ? "المدينة" : "City") : ar ? "المحافظة" : "Governorate"}
                            className={`${input} w-44`}
                          />
                          <datalist id={`seg-list-${r.field}`}>
                            {(r.field === "city" ? cities : governorates).map((g) => (
                              <option key={g} value={g} />
                            ))}
                          </datalist>
                        </>
                      )}
                      {kind === "bool" && (
                        <select value={String(r.value)} onChange={(e) => setRule(i, { ...r, value: e.target.value === "true" })} className={input}>
                          <option value="true">{ar ? "نعم" : "yes"}</option>
                          <option value="false">{ar ? "لا" : "no"}</option>
                        </select>
                      )}
                      {kind === "level" && (
                        <select value={String(r.value)} onChange={(e) => setRule(i, { ...r, value: e.target.value })} className={input}>
                          {LOYALTY_LEVELS.map((l) => (
                            <option key={l} value={l}>{l[0].toUpperCase() + l.slice(1)}</option>
                          ))}
                        </select>
                      )}
                      {kind === "month" && (
                        <select value={String(r.value)} onChange={(e) => setRule(i, { ...r, value: Number(e.target.value) })} className={input}>
                          <option value="0">{ar ? "هذا الشهر" : "this month"}</option>
                          {(ar ? MONTHS_AR : MONTHS_EN).map((m, k) => (
                            <option key={m} value={k + 1}>{m}</option>
                          ))}
                        </select>
                      )}
                      <button
                        onClick={() => patch({ rules: editing.rules.filter((_, k) => k !== i) })}
                        className="ms-auto rounded-md p-1 text-ink-soft hover:text-rose-600"
                        aria-label={ar ? "حذف الشرط" : "Remove condition"}
                      >
                        <IcX className="h-4 w-4" />
                      </button>
                    </div>
                  );
                })}
              </div>

              <button onClick={() => patch({ rules: [...editing.rules, defaultRule("totalSpent")] })} className="btn-ghost mt-2 h-8 gap-1 px-2 text-xs text-brand-700">
                <IcPlus className="h-3.5 w-3.5" /> {ar ? "إضافة شرط" : "Add condition"}
              </button>

              <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-line pt-3">
                <Badge className="bg-brand-50 text-brand-700">
                  {num(matched.length, lang)} {ar ? "عميل" : "customers"} · {pct(matched.length)} {ar ? "من العملاء" : "of customers"}
                </Badge>
                <div className="ms-auto flex flex-wrap gap-2">
                  {isSaved && (
                    <button onClick={remove} className="btn-ghost h-9 gap-1 px-3 text-sm text-rose-600"><IcTrash className="h-4 w-4" /> {ar ? "حذف" : "Delete"}</button>
                  )}
                  {isSaved && !dirty && (
                    <Link href="/email?tab=campaigns" className="btn-outline h-9 gap-1.5 px-3 text-sm"><IcMail className="h-4 w-4" /> {ar ? "حملة بريد لهذه الشريحة" : "Email this segment"}</Link>
                  )}
                  <button onClick={save} disabled={busy || !dirty} className="btn-primary h-9 px-4 text-sm disabled:opacity-50">{busy ? "…" : ar ? "حفظ الشريحة" : "Save segment"}</button>
                </div>
              </div>
              {note && <p className={`mt-2 text-sm ${note.ok ? "text-emerald-700" : "text-rose-600"}`}>{note.text}</p>}
            </Card>
          )}

          {/* ---- who matches ---- */}
          <Card className="overflow-hidden">
            <div className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-3">
              <div className="text-sm font-semibold text-ink">{editing ? editing.name : ar ? "كل العملاء" : "All customers"}</div>
              <span className="text-xs text-ink-soft">{num(matched.length, lang)} {ar ? "عميل" : "customers"}</span>
              <button onClick={exportCsv} disabled={!matched.length} className="btn-outline ms-auto h-8 px-3 text-xs">{ar ? "تصدير CSV" : "Export CSV"}</button>
            </div>
            <div className="overflow-x-auto">
              {!loaded ? (
                <p className="p-8 text-center text-sm text-ink-soft">{ar ? "جارٍ التحميل…" : "Loading…"}</p>
              ) : matched.length === 0 ? (
                <p className="p-8 text-center text-sm text-ink-soft">{ar ? "لا يوجد عملاء يطابقون هذه الشروط." : "No customers match these conditions."}</p>
              ) : (
                <table className="w-full min-w-[820px]">
                  <thead className="border-b border-line bg-surface-page">
                    <tr>
                      <th className="th">{ar ? "العميل" : "Customer"}</th>
                      <th className="th">{ar ? "البريد" : "Email"}</th>
                      <th className="th">{ar ? "الموقع" : "Location"}</th>
                      <th className="th text-end">{ar ? "الطلبات" : "Orders"}</th>
                      <th className="th text-end">{ar ? "الإنفاق" : "Amount spent"}</th>
                      <th className="th">{ar ? "آخر طلب" : "Last order"}</th>
                      <th className="th">{ar ? "المستوى" : "Level"}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {pg.items.map((c) => (
                      <tr key={c.phone} className="border-b border-line last:border-0 hover:bg-surface-page">
                        <td className="td">
                          <Link href={`/customers/${encodeURIComponent(c.phone)}`} className="font-medium text-ink hover:underline">{c.name}</Link>
                          <span className="ms-2 text-xs text-ink-soft" dir="ltr">{c.phone}</span>
                        </td>
                        <td className="td text-ink-muted" dir="ltr">
                          {c.email ?? "—"}
                          {c.email && c.emailSubscribed === false && <span className="ms-1 text-[11px] text-rose-600">({ar ? "غير مشترك" : "unsubscribed"})</span>}
                        </td>
                        <td className="td text-ink-muted">{[c.city, c.governorate].filter(Boolean).join(", ") || "—"}</td>
                        <td className="td text-end">{num(c.ordersCount, lang)}</td>
                        <td className="td text-end">{egp(c.totalSpent, lang)}</td>
                        <td className="td text-ink-muted">{c.lastOrderDate ?? "—"}</td>
                        <td className="td text-ink-muted">{c.loyaltyLevel ? c.loyaltyLevel[0].toUpperCase() + c.loyaltyLevel.slice(1) : "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
            {loaded && matched.length > 0 && <Pagination {...pg} />}
          </Card>
        </div>
      </div>
    </>
  );
}
