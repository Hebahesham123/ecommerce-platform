"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { useI18n, egp, num } from "@/lib/i18n";
import { PageHeader } from "@/components/page-header";
import { Card } from "@/components/ui";
import { DataTable, type Column } from "@/components/data-table";
import { StatusPill, Toolbar, SearchInput, Select, type PillTone } from "@/components/dashboard-ui";
import { IcPlus } from "@/components/icons";
import { CHANNEL_LABELS, MANUAL_CHANNELS, type Channel } from "@/lib/channel";
import { createDraftOrder, listDraftOrders, type DraftOrder } from "./actions";

export default function DraftOrdersPage() {
  const { lang } = useI18n();
  const ar = lang === "ar";
  const router = useRouter();

  const [drafts, setDrafts] = useState<DraftOrder[]>([]);
  const [loading, setLoading] = useState(true);
  const [q, setQ] = useState("");
  const [channel, setChannel] = useState<"all" | Channel>("all");
  const [state, setState] = useState<"all" | "open" | "completed">("open");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    const res = await listDraftOrders();
    setLoading(false);
    if (res.ok) setDrafts(res.data);
    else setErr(res.error);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const shown = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return drafts.filter((d) => {
      if (channel !== "all" && d.channel !== channel) return false;
      if (state === "open" && d.completedOrderNumber) return false;
      if (state === "completed" && !d.completedOrderNumber) return false;
      if (!needle) return true;
      return (
        d.draftNumber.toLowerCase().includes(needle) ||
        d.customerName.toLowerCase().includes(needle) ||
        d.phone.includes(needle)
      );
    });
  }, [drafts, q, channel, state]);

  const open = drafts.filter((d) => !d.completedOrderNumber);

  async function start() {
    setBusy(true);
    setErr(null);
    const res = await createDraftOrder({});
    setBusy(false);
    if (!res.ok) {
      setErr(res.error);
      return;
    }
    router.push(`/draft-orders/${res.data.id}`);
  }

  const columns: Column<DraftOrder>[] = [
    {
      key: "number",
      header: ar ? "المسودة" : "Draft",
      rank: "title",
      cell: (d) => (
        <span className="min-w-0">
          <span className="block font-medium text-ink">{d.draftNumber}</span>
          <span className="block truncate text-xs text-ink-soft">
            {d.customerName || (ar ? "بدون اسم" : "no name yet")}
          </span>
        </span>
      ),
    },
    {
      key: "total",
      header: ar ? "الإجمالي" : "Total",
      rank: "primary",
      align: "end",
      cell: (d) => (
        <span className="font-semibold text-ink">
          {egp(d.total, lang)}
          <span className="block text-xs font-normal text-ink-soft">
            {num(d.lines.length, lang)} {ar ? "سطر" : d.lines.length === 1 ? "line" : "lines"}
          </span>
        </span>
      ),
    },
    {
      key: "channel",
      header: ar ? "المصدر" : "From",
      rank: "primary",
      cell: (d) => (
        <span className="text-ink-muted">{CHANNEL_LABELS[d.channel]?.[ar ? "ar" : "en"] ?? d.channel}</span>
      ),
    },
    {
      key: "state",
      header: ar ? "الحالة" : "State",
      rank: "primary",
      cell: (d) =>
        d.completedOrderNumber ? (
          <StatusPill
            label={`${ar ? "طلب" : "order"} ${d.completedOrderNumber}`}
            tone={"success" as PillTone}
          />
        ) : (
          <StatusPill label={ar ? "مفتوحة" : "open"} tone={"info" as PillTone} />
        ),
    },
    {
      key: "created",
      header: ar ? "أنشئت" : "Started",
      rank: "secondary",
      cell: (d) => <span className="text-ink-muted">{d.createdAt.slice(0, 10)}</span>,
      hideBelow: "lg",
    },
  ];

  return (
    <>
      <PageHeader
        title={ar ? "مسودات الطلبات" : "Draft orders"}
        subtitle={
          loading
            ? undefined
            : ar
              ? `${num(open.length, lang)} مفتوحة · ${egp(open.reduce((s, d) => s + d.total, 0), lang)}`
              : `${num(open.length, lang)} open · ${egp(open.reduce((s, d) => s + d.total, 0), lang)}`
        }
        primary={{
          label: ar ? "مسودة جديدة" : "New draft",
          onClick: () => void start(),
          icon: <IcPlus className="h-4 w-4" />,
        }}
      />

      {err && <p className="mb-3 text-sm text-rose-600">{err}</p>}
      {busy && <p className="mb-3 text-sm text-ink-soft">{ar ? "جاري الإنشاء…" : "Starting…"}</p>}

      <Card className="overflow-hidden">
        <Toolbar>
          <SearchInput
            value={q}
            onChange={setQ}
            placeholder={ar ? "رقم المسودة أو العميلة" : "Draft number or customer"}
          />
          <Select value={state} onChange={(v) => setState(v as typeof state)}>
            <option value="open">{ar ? "المفتوحة" : "Open"}</option>
            <option value="completed">{ar ? "المكتملة" : "Completed"}</option>
            <option value="all">{ar ? "الكل" : "All"}</option>
          </Select>
          <Select value={channel} onChange={(v) => setChannel(v as typeof channel)}>
            <option value="all">{ar ? "كل المصادر" : "All sources"}</option>
            {MANUAL_CHANNELS.map((c) => (
              <option key={c} value={c}>
                {CHANNEL_LABELS[c][ar ? "ar" : "en"]}
              </option>
            ))}
          </Select>
        </Toolbar>

        <DataTable<DraftOrder>
          columns={columns}
          rows={shown}
          getKey={(d) => d.id}
          onRowClick={(d) => router.push(`/draft-orders/${d.id}`)}
          empty={
            loading
              ? ar
                ? "جاري التحميل…"
                : "Loading…"
              : ar
                ? "لا مسودات"
                : "No drafts yet"
          }
          flush
        />
      </Card>
    </>
  );
}
