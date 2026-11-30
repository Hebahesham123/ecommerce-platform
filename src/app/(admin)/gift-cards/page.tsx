"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useI18n, egp, num, type Lang } from "@/lib/i18n";
import { PageHeader } from "@/components/page-header";
import { Card } from "@/components/ui";
import { DataTable, type Column } from "@/components/data-table";
import {
  StatusPill,
  Toolbar,
  SearchInput,
  Select,
  type PillTone,
} from "@/components/dashboard-ui";
import { IcPlus, IcX, IcTrash } from "@/components/icons";
import {
  adjustGiftCard,
  giftCardHistory,
  issueGiftCard,
  listGiftCards,
  replaceGiftCard,
  setGiftCardDisabled,
  type GiftCard,
  type GiftCardMovement,
} from "./actions";
import { cairoTomorrow, formatGiftCardExpiry } from "@/lib/gift-card-dates";
import type { GiftCardStatus } from "@/lib/gift-cards";

const tone: Record<GiftCardStatus, PillTone> = {
  active: "success",
  spent: "neutral",
  expired: "warning",
  disabled: "neutral",
};

export default function GiftCardsPage() {
  const { lang } = useI18n();
  const ar = lang === "ar";

  const [cards, setCards] = useState<GiftCard[]>([]);
  const [loading, setLoading] = useState(true);
  const [q, setQ] = useState("");
  const [status, setStatus] = useState<"all" | GiftCardStatus>("all");
  const [note, setNote] = useState<{ tone: "ok" | "err"; text: string } | null>(null);

  const [issuing, setIssuing] = useState(false);
  /** Shown once, then gone for good — nothing stores it. */
  const [fresh, setFresh] = useState<{ code: string; last4: string } | null>(null);

  const [open, setOpen] = useState<GiftCard | null>(null);
  const [history, setHistory] = useState<GiftCardMovement[] | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    const res = await listGiftCards();
    setLoading(false);
    if (res.ok) setCards(res.data);
    else setNote({ tone: "err", text: res.error });
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const shown = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return cards.filter((c) => {
      if (status !== "all" && c.status !== status) return false;
      if (!needle) return true;
      return (
        c.last4.toLowerCase().includes(needle) ||
        (c.note ?? "").toLowerCase().includes(needle) ||
        c.customerPhone.includes(needle)
      );
    });
  }, [cards, q, status]);

  const totals = useMemo(
    () => ({
      outstanding: cards
        .filter((c) => c.status === "active")
        .reduce((s, c) => s + c.remaining, 0),
      count: cards.filter((c) => c.status === "active").length,
    }),
    [cards],
  );

  async function onIssue(form: { amount: number; expiresAt: string; phone: string; note: string }) {
    setNote(null);
    const res = await issueGiftCard({
      amount: form.amount,
      expiresAt: form.expiresAt || null,
      customerPhone: form.phone || null,
      note: form.note || null,
    });
    if (!res.ok) {
      setNote({
        tone: "err",
        text: res.error.startsWith("expiry_must_be_after_today")
          ? ar
            ? `تاريخ الانتهاء يجب أن يكون ${res.error.split(":")[1] ?? ""} أو بعده`
            : `The expiry has to be ${res.error.split(":")[1] ?? "tomorrow"} or later`
          : res.error,
      });
      return;
    }
    setIssuing(false);
    setFresh({ code: res.data.code, last4: res.data.last4 });
    await load();
  }

  async function onReplace(card: GiftCard) {
    const question = ar
      ? `إصدار كود جديد لبطاقة ••••${card.last4} ونقل ${card.remaining} جنيه إليه؟ الكود القديم سيتوقف.`
      : `Issue a new code for ••••${card.last4} and move ${card.remaining} EGP to it? The old code stops working.`;
    if (!window.confirm(question)) return;
    const res = await replaceGiftCard(card.id);
    if (!res.ok) {
      setNote({ tone: "err", text: res.error });
      return;
    }
    setOpen(null);
    setFresh({ code: res.data.code, last4: res.data.last4 });
    await load();
  }

  async function onDisable(card: GiftCard) {
    const res = await setGiftCardDisabled(card.id, !card.disabledAt);
    if (!res.ok) {
      setNote({ tone: "err", text: res.error });
      return;
    }
    setOpen(null);
    await load();
  }

  async function onAdjust(card: GiftCard) {
    const raw = window.prompt(
      ar ? "تعديل الرصيد (بالسالب للخصم)" : "Adjust the balance (negative to take off)",
      "0",
    );
    if (raw == null) return;
    const amount = Number(raw);
    if (!Number.isFinite(amount) || amount === 0) return;
    const why = window.prompt(ar ? "السبب" : "Reason") ?? "";
    if (!why.trim()) {
      setNote({ tone: "err", text: ar ? "السبب مطلوب" : "A reason is required" });
      return;
    }
    const res = await adjustGiftCard(card.id, amount, why);
    if (!res.ok) {
      setNote({ tone: "err", text: res.error });
      return;
    }
    setOpen(null);
    await load();
  }

  async function openCard(card: GiftCard) {
    setOpen(card);
    setHistory(null);
    const res = await giftCardHistory(card.id);
    setHistory(res.ok ? res.data : []);
  }

  const columns: Column<GiftCard>[] = [
    {
      key: "code",
      header: ar ? "البطاقة" : "Card",
      rank: "title",
      cell: (c) => (
        <span className="font-mono font-medium text-ink">••••{c.last4}</span>
      ),
    },
    {
      key: "remaining",
      header: ar ? "الرصيد" : "Balance",
      rank: "primary",
      align: "end",
      cell: (c) => (
        <span className="font-semibold text-ink">
          {egp(c.remaining, lang)}
          {c.remaining !== c.initialBalance && (
            <span className="block text-xs font-normal text-ink-soft">
              {ar ? "من" : "of"} {egp(c.initialBalance, lang)}
            </span>
          )}
        </span>
      ),
    },
    {
      key: "status",
      header: ar ? "الحالة" : "Status",
      rank: "primary",
      cell: (c) => (
        <StatusPill
          label={
            ar
              ? { active: "سارية", spent: "مستهلكة", expired: "منتهية", disabled: "موقوفة" }[c.status]
              : c.status
          }
          tone={tone[c.status]}
        />
      ),
    },
    {
      key: "expires",
      header: ar ? "تنتهي" : "Expires",
      rank: "secondary",
      // Formatted in Cairo, not sliced off the ISO string: an expiry stored
      // as 21:59:59Z is the right date by luck in winter and the wrong one in
      // summer, when Cairo is UTC+3.
      cell: (c) => (
        <span className="text-ink-muted">
          {c.expiresAt
            ? formatGiftCardExpiry(c.expiresAt, ar ? "ar" : "en")
            : ar
              ? "لا تنتهي"
              : "never"}
        </span>
      ),
      hideBelow: "md",
    },
    {
      key: "customer",
      header: ar ? "العميلة" : "Customer",
      rank: "secondary",
      cell: (c) => <span className="text-ink-muted">{c.customerPhone || "—"}</span>,
      hideBelow: "lg",
    },
  ];

  return (
    <>
      <PageHeader
        title={ar ? "بطاقات الهدايا" : "Gift cards"}
        subtitle={
          loading
            ? undefined
            : ar
              ? `${num(totals.count, lang)} بطاقة سارية · ${egp(totals.outstanding, lang)} غير مستهلكة`
              : `${num(totals.count, lang)} active · ${egp(totals.outstanding, lang)} outstanding`
        }
        primary={{
          label: ar ? "إصدار بطاقة" : "Issue a card",
          onClick: () => setIssuing(true),
          icon: <IcPlus className="h-4 w-4" />,
        }}
      />

      {note && (
        <p
          className={`mb-3 text-sm ${note.tone === "ok" ? "text-emerald-600" : "text-rose-600"}`}
        >
          {note.text}
        </p>
      )}

      <Card className="overflow-hidden">
        <Toolbar>
          <SearchInput
            value={q}
            onChange={setQ}
            placeholder={ar ? "آخر ٤ أرقام أو ملاحظة" : "Last 4, or a note"}
          />
          <Select value={status} onChange={(v) => setStatus(v as typeof status)}>
            <option value="all">{ar ? "كل الحالات" : "All statuses"}</option>
            <option value="active">{ar ? "سارية" : "Active"}</option>
            <option value="spent">{ar ? "مستهلكة" : "Spent"}</option>
            <option value="expired">{ar ? "منتهية" : "Expired"}</option>
            <option value="disabled">{ar ? "موقوفة" : "Disabled"}</option>
          </Select>
        </Toolbar>

        <DataTable<GiftCard>
          columns={columns}
          rows={shown}
          getKey={(c) => c.id}
          onRowClick={(c) => void openCard(c)}
          empty={loading ? (ar ? "جاري التحميل…" : "Loading…") : ar ? "لا بطاقات بعد" : "No gift cards yet"}
          flush
        />
      </Card>

      {issuing && <IssueDialog ar={ar} onClose={() => setIssuing(false)} onIssue={onIssue} />}

      {fresh && (
        <CodeOnceDialog ar={ar} code={fresh.code} onClose={() => setFresh(null)} />
      )}

      {open && (
        <CardDialog
          ar={ar}
          lang={lang}
          card={open}
          history={history}
          onClose={() => setOpen(null)}
          onAdjust={() => onAdjust(open)}
          onReplace={() => onReplace(open)}
          onDisable={() => onDisable(open)}
        />
      )}
    </>
  );
}

function IssueDialog({
  ar,
  onClose,
  onIssue,
}: {
  ar: boolean;
  onClose: () => void;
  onIssue: (f: { amount: number; expiresAt: string; phone: string; note: string }) => Promise<void>;
}) {
  const [amount, setAmount] = useState("");
  const [expiresAt, setExpiresAt] = useState("");
  const [phone, setPhone] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);

  return (
    <Shell ar={ar} title={ar ? "إصدار بطاقة هدية" : "Issue a gift card"} onClose={onClose}>
      <label className="block text-sm font-medium text-ink">
        {ar ? "القيمة (جنيه)" : "Amount (EGP)"}
        <input
          type="number"
          min="1"
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
          className="inp mt-1"
          autoFocus
        />
      </label>
      <label className="mt-3 block text-sm font-medium text-ink">
        {ar ? "تنتهي في (اختياري)" : "Expires on (optional)"}
        {/* min is tomorrow in CAIRO, which is the day the merchant is looking
            at. The same rule is checked again in the action and a third time
            in gift_card_issue, because a date input is a suggestion: the
            action is a POST endpoint and the database is the only place a
            rule cannot be skipped. */}
        <input
          type="date"
          min={cairoTomorrow()}
          value={expiresAt}
          onChange={(e) => setExpiresAt(e.target.value)}
          className="inp mt-1"
        />
        <span className="mt-1 block text-xs font-normal text-ink-soft">
          {ar
            ? "تنتهي في آخر اليوم المختار بتوقيت القاهرة. اتركيه فارغاً فلا تنتهي."
            : "Valid until the end of that day, Cairo time. Leave it empty and it never expires."}
        </span>
      </label>
      <label className="mt-3 block text-sm font-medium text-ink">
        {ar ? "لمن (اختياري)" : "For whom (optional)"}
        <input
          value={phone}
          onChange={(e) => setPhone(e.target.value)}
          className="inp mt-1"
          dir="ltr"
          placeholder="01xxxxxxxxx"
        />
        <span className="mt-1 block text-xs font-normal text-ink-soft">
          {ar
            ? "للتسجيل فقط — أي شخص يملك الكود يمكنه استخدامه"
            : "A label only — whoever holds the code can spend it"}
        </span>
      </label>
      <label className="mt-3 block text-sm font-medium text-ink">
        {ar ? "ملاحظة" : "Note"}
        <input value={note} onChange={(e) => setNote(e.target.value)} className="inp mt-1" />
      </label>

      <div className="mt-5 flex justify-end gap-2">
        <button className="btn-outline" onClick={onClose}>
          {ar ? "إلغاء" : "Cancel"}
        </button>
        <button
          className="btn-primary"
          disabled={busy || !(Number(amount) > 0)}
          onClick={async () => {
            setBusy(true);
            await onIssue({ amount: Number(amount), expiresAt, phone, note });
            setBusy(false);
          }}
        >
          {ar ? "إصدار" : "Issue"}
        </button>
      </div>
    </Shell>
  );
}

/**
 * The code, once.
 *
 * Nothing keeps it — not the database, which holds only a hash, and not this
 * page once it closes. If it is lost before it reaches the customer, the card
 * is replaced rather than recovered, which is what the Replace button on a
 * card does.
 */
function CodeOnceDialog({ ar, code, onClose }: { ar: boolean; code: string; onClose: () => void }) {
  const [copied, setCopied] = useState(false);
  return (
    <Shell ar={ar} title={ar ? "الكود — مرة واحدة" : "The code — shown once"} onClose={onClose}>
      <p className="text-sm text-ink-soft">
        {ar
          ? "انسخي الكود الآن وأرسليه للعميلة. لن يظهر مرة أخرى: المحفوظ لدينا بصمة فقط."
          : "Copy it now and send it to the customer. It will not be shown again — only a fingerprint of it is stored."}
      </p>
      <p className="my-4 select-all rounded-xl border border-line bg-surface-page px-4 py-3 text-center font-mono text-lg font-semibold tracking-widest text-ink">
        {code}
      </p>
      <div className="flex justify-end gap-2">
        <button
          className="btn-outline"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(code);
              setCopied(true);
            } catch {
              /* a browser that refuses the clipboard still shows the code above */
            }
          }}
        >
          {copied ? (ar ? "تم النسخ" : "Copied") : ar ? "نسخ" : "Copy"}
        </button>
        <button className="btn-primary" onClick={onClose}>
          {ar ? "تم" : "Done"}
        </button>
      </div>
    </Shell>
  );
}

function CardDialog({
  ar,
  lang,
  card,
  history,
  onClose,
  onAdjust,
  onReplace,
  onDisable,
}: {
  ar: boolean;
  lang: Lang;
  card: GiftCard;
  history: GiftCardMovement[] | null;
  onClose: () => void;
  onAdjust: () => void;
  onReplace: () => void;
  onDisable: () => void;
}) {
  const kindLabel: Record<GiftCardMovement["kind"], string> = ar
    ? { issue: "إصدار", redeem: "استخدام", refund: "إرجاع", adjust: "تعديل" }
    : { issue: "issued", redeem: "spent", refund: "refunded", adjust: "adjusted" };

  return (
    <Shell ar={ar} title={`••••${card.last4}`} onClose={onClose}>
      <div className="flex items-baseline justify-between">
        <span className="text-2xl font-bold text-ink">{egp(card.remaining, lang)}</span>
        <span className="text-sm text-ink-soft">
          {ar ? "من" : "of"} {egp(card.initialBalance, lang)}
        </span>
      </div>

      <p className="mt-4 text-xs font-semibold uppercase tracking-wide text-ink-soft">
        {ar ? "كل حركة" : "Every movement"}
      </p>
      <div className="mt-2 max-h-64 overflow-y-auto rounded-xl border border-line">
        {history == null ? (
          <p className="p-3 text-sm text-ink-soft">{ar ? "جاري التحميل…" : "Loading…"}</p>
        ) : history.length === 0 ? (
          <p className="p-3 text-sm text-ink-soft">{ar ? "لا حركات" : "Nothing yet"}</p>
        ) : (
          <ul className="divide-y divide-line">
            {history.map((m) => (
              <li key={m.id} className="flex items-center gap-3 px-3 py-2 text-sm">
                <span className="w-20 shrink-0 text-ink-soft">{kindLabel[m.kind]}</span>
                <span
                  className={`w-24 shrink-0 font-medium ${m.amount < 0 ? "text-rose-600" : "text-emerald-600"}`}
                >
                  {m.amount < 0 ? "−" : "+"}
                  {egp(Math.abs(m.amount), lang)}
                </span>
                <span className="min-w-0 flex-1 truncate text-ink-muted">
                  {m.orderNumber ? `#${m.orderNumber}` : (m.note ?? "")}
                </span>
                <span className="shrink-0 text-xs text-ink-soft">
                  {m.createdAt.slice(0, 10)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="mt-5 flex flex-wrap justify-end gap-2">
        <button className="btn-outline" onClick={onAdjust}>
          {ar ? "تعديل الرصيد" : "Adjust"}
        </button>
        {!card.disabledAt && card.remaining > 0 && (
          <button className="btn-outline" onClick={onReplace}>
            {ar ? "كود جديد" : "Replace code"}
          </button>
        )}
        <button
          className={card.disabledAt ? "btn-outline" : "btn-outline text-rose-600"}
          onClick={onDisable}
        >
          {card.disabledAt ? (
            ar ? "إعادة التشغيل" : "Re-enable"
          ) : (
            <>
              <IcTrash className="h-4 w-4" /> {ar ? "إيقاف" : "Disable"}
            </>
          )}
        </button>
      </div>
    </Shell>
  );
}

function Shell({
  ar,
  title,
  children,
  onClose,
}: {
  ar: boolean;
  title: string;
  children: React.ReactNode;
  onClose: () => void;
}) {
  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center bg-ink/40 p-4"
      onClick={onClose}
      dir={ar ? "rtl" : "ltr"}
    >
      <div
        className="w-full max-w-md rounded-2xl bg-surface p-5 shadow-pop"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-lg font-bold text-ink">{title}</h2>
          <button onClick={onClose} className="btn-ghost h-8 w-8 p-0">
            <IcX className="h-4 w-4" />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}
