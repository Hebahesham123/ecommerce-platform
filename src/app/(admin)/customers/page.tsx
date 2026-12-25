"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useI18n, egp, num } from "@/lib/i18n";
import { labels, type PayMethod, type Lifecycle } from "@/lib/data";
import { listStoreOrders } from "../orders/actions";
import { PageHeader } from "@/components/page-header";
import { DataTable, type Column } from "@/components/data-table";
import { LifecycleBadge } from "@/components/status";
import { Card, Avatar, Badge } from "@/components/ui";
import {
  KpiRow,
  StatTile,
  Toolbar,
  SearchInput,
  Select,
  SegBtn,
  Pagination,
  usePagination,
} from "@/components/dashboard-ui";
import { IcCustomers, IcCash, IcUp, IcLocation, IcWhatsApp, IcX } from "@/components/icons";
import { getBrowsingNow, listAbandonedCarts, type AbandonedCart, type BrowsingNow } from "./tracking-actions";

// ---- Derived customer model --------------------------------------------
type Customer = {
  key: string;
  name: string;
  phone: string;
  governorate: string;
  ordersCount: number;
  totalSpent: number;
  lastDate: string;
  /** Where their most recent order stands. */
  lastStatus: Lifecycle;
  /** Orders still in flight — neither completed nor cancelled. */
  openCount: number;
  method: PayMethod;
  isRepeat: boolean;
};

type Segment = "all" | "repeat" | "new" | "vip";
type SortKey = "top_spenders" | "most_orders" | "recent";

/** One row of an order, as far as this page is concerned. */
type OrderRow = {
  customer: string;
  phone: string;
  governorate: string;
  total: number;
  date: string;
  createdAt: string;
  lifecycle: Lifecycle;
  method: PayMethod;
};

/** An order nobody is waiting on any more. Everything else is still in flight. */
const SETTLED: ReadonlySet<Lifecycle> = new Set<Lifecycle>(["completed", "cancelled"]);

/** Group orders into unique customers (by phone number) and
 *  roll up their order count, total spend, most recent order date, the status
 *  that order is sitting at, how many are still open, and the payment method
 *  they use most often. */
function buildCustomers(orders: OrderRow[]): Customer[] {
  const map = new Map<
    string,
    {
      name: string;
      phone: string;
      governorate: string;
      orders: number;
      spent: number;
      lastDate: string;
      lastAt: string;
      lastStatus: Lifecycle;
      open: number;
      methods: Record<PayMethod, number>;
    }
  >();
  for (const o of orders) {
    // One customer per phone number, whatever spelling the number, the name's
    // capitals or the governorate ("cairo" / "القاهرة") were typed in. A
    // placeholder number (all zeros, or too short to be real) belongs to
    // nobody, so those orders fall back to the name.
    const digits = String(o.phone ?? "").replace(/\D/g, "");
    const local = digits.replace(/^(0020|20|0)/, "");
    const realPhone = local.length >= 9 && /[1-9]/.test(local);
    const key = realPhone ? `phone:${local}` : `name:${o.customer.trim().toLowerCase()}`;
    const c = map.get(key) ?? {
      name: o.customer,
      phone: o.phone,
      governorate: o.governorate,
      orders: 0,
      spent: 0,
      lastDate: o.date,
      lastAt: o.createdAt,
      lastStatus: o.lifecycle,
      open: 0,
      methods: { cod: 0, card: 0, wallet: 0 },
    };
    c.orders += 1;
    c.spent += o.total;
    // Status follows the newest order, so it answers "where does this customer
    // stand right now" rather than whichever row happened to arrive last. The
    // comparison is on the full timestamp: same-day orders tie on the date
    // alone, and a tie would leave the status picked by the query's sort.
    if (o.createdAt > c.lastAt) {
      c.lastAt = o.createdAt;
      c.lastDate = o.date;
      c.lastStatus = o.lifecycle;
      // The newest order's name, number and governorate are the ones shown.
      c.name = o.customer;
      c.phone = o.phone;
      c.governorate = o.governorate;
    }
    if (!SETTLED.has(o.lifecycle)) c.open += 1;
    c.methods[o.method] += 1;
    map.set(key, c);
  }
  return [...map.entries()].map(([key, c]) => {
    const method = (Object.keys(c.methods) as PayMethod[]).sort(
      (a, b) => c.methods[b] - c.methods[a],
    )[0];
    return {
      key,
      name: c.name,
      phone: c.phone,
      governorate: c.governorate,
      ordersCount: c.orders,
      totalSpent: c.spent,
      lastDate: c.lastDate,
      lastStatus: c.lastStatus,
      openCount: c.open,
      method,
      isRepeat: c.orders > 1,
    };
  });
}

const segmentTone: Record<"vip" | "repeat" | "new", string> = {
  vip: "bg-violet-500/10 text-violet-600 dark:text-violet-400",
  repeat: "bg-sky-500/10 text-sky-600 dark:text-sky-400",
  new: "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400",
};

export default function CustomersPage() {
  const { t, lang } = useI18n();
  const ar = lang === "ar";

  /**
   * The shop's real customers, worked out from the orders they placed.
   *
   * This page used to be built from ten invented orders, so it listed ten
   * people who do not exist and never listed anyone who does. A customer list
   * that is wrong is worse than a short one: it is the list she would message.
   */
  const [rows, setRows] = useState<OrderRow[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    listStoreOrders()
      .then((res) => {
        if (res.ok) {
          setRows(
            res.data.map((o) => ({
              customer: o.customer,
              phone: o.phone,
              governorate: o.governorate,
              total: o.total,
              date: o.date,
              createdAt: o.createdAt,
              lifecycle: o.lifecycle,
              method: o.method,
            })),
          );
        }
      })
      .finally(() => setLoading(false));
  }, []);

  const customers = useMemo(() => buildCustomers(rows), [rows]);

  // Baskets left behind, and who is in the shop right now: the two lists an
  // offer is made from.
  const router = useRouter();
  const [abandoned, setAbandoned] = useState<AbandonedCart[] | null>(null);
  const [browsing, setBrowsing] = useState<BrowsingNow | null>(null);
  useEffect(() => {
    listAbandonedCarts(50).then((r) => setAbandoned(r.ok ? r.data : []));
    const load = () => getBrowsingNow().then((r) => r.ok && setBrowsing(r.data));
    load();
    const t = setInterval(load, 30000);
    return () => clearInterval(t);
  }, []);
  const profileHref = (phone: string) => `/customers/${encodeURIComponent(phone)}`;
  const since = (iso: string) => {
    const h = Math.max(0, (Date.now() - new Date(iso).getTime()) / 3600000);
    const rtf = new Intl.RelativeTimeFormat(ar ? "ar-EG" : "en", { numeric: "auto" });
    return h < 1 ? rtf.format(-Math.max(1, Math.round(h * 60)), "minute") : h < 48 ? rtf.format(-Math.round(h), "hour") : rtf.format(-Math.round(h / 24), "day");
  };

  // VIP = customers spending well above the average — a moving, data-driven bar
  // rather than a hardcoded number, so it stays meaningful as data changes.
  const vipThreshold = useMemo(() => {
    if (customers.length === 0) return Infinity;
    const avg = customers.reduce((s, c) => s + c.totalSpent, 0) / customers.length;
    return avg * 1.5;
  }, [customers]);

  const isVip = (c: Customer) => c.totalSpent >= vipThreshold;

  const governorates = useMemo(
    () => [...new Set(customers.map((c) => c.governorate))].sort((a, b) => a.localeCompare(b, ar ? "ar" : "en")),
    [customers, ar],
  );

  const topGovernorate = useMemo(() => {
    const counts = new Map<string, number>();
    for (const c of customers) counts.set(c.governorate, (counts.get(c.governorate) ?? 0) + 1);
    let best = "";
    let bestCount = 0;
    for (const [g, n] of counts) {
      if (n > bestCount) {
        best = g;
        bestCount = n;
      }
    }
    return { name: best, count: bestCount };
  }, [customers]);

  const [q, setQ] = useState("");
  const [gov, setGov] = useState("all");
  const [segment, setSegment] = useState<Segment>("all");
  const [sort, setSort] = useState<SortKey>("top_spenders");

  const filtered = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const rows = customers.filter((c) => {
      if (gov !== "all" && c.governorate !== gov) return false;
      if (segment === "repeat" && !c.isRepeat) return false;
      if (segment === "new" && c.isRepeat) return false;
      if (segment === "vip" && !isVip(c)) return false;
      if (needle) {
        const hay = `${c.name} ${c.phone}`.toLowerCase();
        if (!hay.includes(needle)) return false;
      }
      return true;
    });
    const sorted = [...rows];
    sorted.sort((a, b) => {
      switch (sort) {
        case "most_orders":
          return b.ordersCount - a.ordersCount || b.totalSpent - a.totalSpent;
        case "recent":
          return b.lastDate.localeCompare(a.lastDate) || b.totalSpent - a.totalSpent;
        default:
          return b.totalSpent - a.totalSpent;
      }
    });
    return sorted;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [customers, q, gov, segment, sort, vipThreshold]);

  const pg = usePagination(filtered, {
    perPage: 20,
    resetKey: `${q}|${gov}|${segment}|${sort}`,
  });

  const repeatCount = customers.filter((c) => c.isRepeat).length;
  const repeatShare = customers.length ? Math.round((repeatCount / customers.length) * 100) : 0;
  const avgSpend = customers.length
    ? Math.round(customers.reduce((s, c) => s + c.totalSpent, 0) / customers.length)
    : 0;

  const filtersActive = q !== "" || gov !== "all" || segment !== "all";
  function clearFilters() {
    setQ("");
    setGov("all");
    setSegment("all");
  }

  const sortLabels: Record<SortKey, string> = {
    top_spenders: ar ? "الأعلى إنفاقاً" : "Top spenders",
    most_orders: ar ? "الأكثر طلبات" : "Most orders",
    recent: ar ? "الأحدث نشاطاً" : "Most recent",
  };

  function formatDate(d: string) {
    return new Date(d).toLocaleDateString(ar ? "ar-EG" : "en-US", {
      day: "numeric",
      month: "short",
    });
  }

  function whatsappHref(phone: string) {
    const digits = phone.replace(/\D/g, "");
    return `https://wa.me/2${digits.replace(/^0/, "")}`;
  }

  // Ranked by use: who they are, what they have spent and how many orders -
  // everything else waits behind a tap on a phone.
  const columns: Column<(typeof pg.items)[number]>[] = [
    {
      key: "customer",
      header: t("col_customer"),
      rank: "title",
      cell: (c) => (
        <span className="flex items-center gap-3">
          <span className="hidden sm:block">
            <Avatar name={c.name} />
          </span>
          <span className="min-w-0">
            <span className="block truncate font-medium text-ink">{c.name}</span>
            <span className="block text-xs text-ink-soft" dir="ltr">
              {c.phone}
            </span>
          </span>
        </span>
      ),
    },
    {
      key: "spent",
      header: ar ? "إجمالي الإنفاق" : "Total spent",
      rank: "primary",
      cell: (c) => <span className="font-medium text-ink">{egp(c.totalSpent, lang)}</span>,
    },
    {
      key: "orders",
      header: t("nav_orders"),
      rank: "primary",
      cell: (c) => <span>{num(c.ordersCount, lang)} {ar ? "طلب" : "orders"}</span>,
    },
    {
      key: "governorate",
      header: t("col_governorate"),
      rank: "secondary",
      cell: (c) => <span className="text-ink-muted">{c.governorate}</span>,
      hideBelow: "lg",
    },
    {
      key: "last",
      header: ar ? "آخر طلب" : "Last order",
      rank: "secondary",
      cell: (c) => (
        <span className="text-ink-muted" dir="ltr">
          {formatDate(c.lastDate)}
        </span>
      ),
    },
    {
      key: "status",
      header: ar ? "حالة الطلب" : "Order status",
      rank: "secondary",
      cell: (c) => (
        <span className="flex flex-wrap items-center gap-1.5">
          <LifecycleBadge v={c.lastStatus} />
          {c.openCount > 1 && (
            <span className="text-xs text-ink-soft">
              {ar ? `+${num(c.openCount - 1, lang)} قيد التنفيذ` : `+${num(c.openCount - 1, lang)} open`}
            </span>
          )}
        </span>
      ),
    },
    {
      key: "segment",
      header: ar ? "الشريحة" : "Segment",
      rank: "secondary",
      cell: (c) => (
        <span className="flex flex-wrap items-center gap-1.5">
          {isVip(c) && <Badge className={segmentTone.vip}>VIP</Badge>}
          {c.isRepeat ? (
            <Badge className={segmentTone.repeat}>{ar ? "متكرر" : "Repeat"}</Badge>
          ) : (
            <Badge className={segmentTone.new}>{ar ? "جديد" : "New"}</Badge>
          )}
        </span>
      ),
      hideBelow: "xl",
    },
    {
      key: "whatsapp",
      header: "",
      align: "end",
      cell: (c) => (
        <a
          href={whatsappHref(c.phone)}
          target="_blank"
          rel="noreferrer"
          onClick={(e) => e.stopPropagation()}
          className="btn-ghost inline-flex h-8 w-8 items-center justify-center p-0 text-emerald-600 hover:bg-emerald-500/10 dark:text-emerald-400"
          aria-label="WhatsApp"
        >
          <IcWhatsApp className="h-4 w-4" />
        </a>
      ),
    },
  ];

  return (
    <>
      <PageHeader
        title={t("nav_customers")}
        subtitle={ar ? "ملفات العملاء وسجل الشراء" : "Customer profiles & purchase history"}
      />

      {/* ---- KPI tiles ---- */}
      <div className="mb-4">
        <KpiRow cols={4}>
          <StatTile
            icon={IcCustomers}
            label={ar ? "إجمالي العملاء" : "Total customers"}
            value={num(customers.length, lang)}
            accent="brand"
          />
          <StatTile
            icon={IcUp}
            label={ar ? "عملاء متكررون" : "Repeat customers"}
            value={`${num(repeatShare, lang)}%`}
            sub={`${num(repeatCount, lang)} ${ar ? "عميل" : "customers"}`}
            accent="sky"
            active={segment === "repeat"}
            onClick={() => setSegment(segment === "repeat" ? "all" : "repeat")}
          />
          <StatTile
            icon={IcCash}
            label={ar ? "متوسط إنفاق العميل" : "Avg. spend per customer"}
            value={egp(avgSpend, lang)}
            accent="emerald"
          />
          <StatTile
            icon={IcLocation}
            label={ar ? "أكثر محافظة" : "Top governorate"}
            value={topGovernorate.name || t("no_value")}
            sub={
              topGovernorate.count
                ? `${num(topGovernorate.count, lang)} ${ar ? "عميل" : "customers"}`
                : undefined
            }
            accent="amber"
          />
        </KpiRow>
      </div>

      {/* ---- Who to make an offer to ---- */}
      <div className="mb-4 grid gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <div className="flex items-center justify-between px-5 pt-4 pb-3">
            <h3 className="text-sm font-semibold text-ink">
              {ar ? "سلال متروكة" : "Abandoned carts"}
              {abandoned && abandoned.length > 0 && (
                <span className="ms-2 rounded-full bg-amber-500/10 px-2 py-0.5 text-xs text-amber-700">{num(abandoned.length, lang)}</span>
              )}
            </h3>
            <span className="text-xs text-ink-soft">{ar ? "بدون طلب منذ نصف ساعة على الأقل" : "No order for at least 30 minutes"}</span>
          </div>
          <div className="max-h-80 overflow-y-auto px-5 pb-4">
            {abandoned === null ? (
              <p className="text-sm text-ink-soft">{ar ? "جارٍ التحميل…" : "Loading…"}</p>
            ) : abandoned.length === 0 ? (
              <p className="text-sm text-ink-soft">{ar ? "لا توجد سلال متروكة الآن." : "No abandoned carts right now."}</p>
            ) : (
              <ul className="divide-y divide-line">
                {abandoned.map((c) => {
                  const body = (
                    <span className="flex items-center gap-3 py-2.5">
                      <span className="flex -space-x-2 rtl:space-x-reverse">
                        {c.items.slice(0, 3).map((l) => (
                          <span key={l.itemId} className="h-9 w-9 overflow-hidden rounded-lg border-2 border-surface bg-surface-page">
                            {l.imageUrl && (
                              // eslint-disable-next-line @next/next/no-img-element
                              <img src={l.imageUrl} alt="" className="h-full w-full object-cover" />
                            )}
                          </span>
                        ))}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-medium text-ink">
                          {c.name || c.phone || (ar ? "زائرة غير مسجلة" : "Guest (not signed in)")}
                        </span>
                        <span className="block truncate text-xs text-ink-soft">
                          {num(c.itemCount, lang)} {ar ? "قطعة" : "items"} · {since(c.updatedAt)}
                        </span>
                      </span>
                      <span className="text-sm font-semibold text-ink">{egp(c.subtotal, lang)}</span>
                    </span>
                  );
                  return (
                    <li key={c.visitorId}>
                      {c.phone ? (
                        <Link href={profileHref(c.phone)} className="block hover:bg-surface-page">
                          {body}
                        </Link>
                      ) : (
                        body
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </Card>

        <Card>
          <div className="flex items-center justify-between px-5 pt-4 pb-3">
            <h3 className="flex items-center gap-2 text-sm font-semibold text-ink">
              <span className="h-2 w-2 animate-pulse rounded-full bg-emerald-500" />
              {ar ? "يتصفحن الآن" : "Browsing now"}
            </h3>
            <span className="text-xs text-ink-soft">
              {browsing ? num(browsing.total, lang) : "–"} {ar ? "زائر" : "visitors"}
            </span>
          </div>
          <div className="max-h-80 overflow-y-auto px-5 pb-4">
            {browsing && browsing.known.length ? (
              <ul className="divide-y divide-line">
                {browsing.known.map((k) => (
                  <li key={k.phone}>
                    <Link href={profileHref(k.phone)} className="flex items-center justify-between py-2 text-sm hover:text-brand-700">
                      <span className="truncate text-ink">{k.name || k.phone}</span>
                      <span className="text-xs text-ink-soft">{since(k.lastSeen)}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-ink-soft">
                {ar ? "لا توجد عميلات معروفات يتصفحن الآن." : "No signed-in customers browsing right now."}
              </p>
            )}
          </div>
        </Card>
      </div>

      <Card className="overflow-hidden">
        {/* ---- Filter toolbar ---- */}
        <Toolbar>
          <SearchInput
            value={q}
            onChange={setQ}
            placeholder={ar ? "ابحث بالاسم أو رقم الهاتف…" : "Search by name or phone…"}
          />

          <Select value={gov} onChange={setGov}>
            <option value="all">{t("col_governorate")}: {t("filter_all")}</option>
            {governorates.map((g) => (
              <option key={g} value={g}>
                {g}
              </option>
            ))}
          </Select>

          <div className="flex flex-wrap gap-1.5">
            <SegBtn active={segment === "all"} onClick={() => setSegment("all")}>
              {t("filter_all")}
            </SegBtn>
            <SegBtn active={segment === "repeat"} onClick={() => setSegment("repeat")}>
              {ar ? "متكرر" : "Repeat"}
            </SegBtn>
            <SegBtn active={segment === "new"} onClick={() => setSegment("new")}>
              {ar ? "جديد" : "New"}
            </SegBtn>
            <SegBtn active={segment === "vip"} onClick={() => setSegment("vip")}>
              VIP
            </SegBtn>
          </div>

          <Select value={sort} onChange={(v) => setSort(v as SortKey)}>
            {(Object.keys(sortLabels) as SortKey[]).map((k) => (
              <option key={k} value={k}>
                {t("sort_label")}: {sortLabels[k]}
              </option>
            ))}
          </Select>

          {filtersActive && (
            <button
              onClick={clearFilters}
              className="btn-ghost h-9 gap-1 px-2.5 text-xs text-ink-muted"
            >
              <IcX className="h-3.5 w-3.5" /> {t("clear_filters")}
            </button>
          )}

          <span className="ms-auto text-xs text-ink-soft">
            {num(filtered.length, lang)} {t("results_word")}
          </span>
        </Toolbar>

        {/* ---- Rows: a table on a desktop, cards on a phone ---- */}
        <div className="p-0 sm:p-0">
          <DataTable
            flush
            rows={pg.items}
            columns={columns}
            getKey={(c) => c.key}
            onRowClick={(c) => router.push(profileHref(c.phone))}
            empty={
              <div className="flex flex-col items-center gap-3 py-8 text-center">
                <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-surface-page text-ink-muted">
                  <IcCustomers className="h-6 w-6" />
                </span>
                <div>
                  <div className="font-semibold text-ink">
                    {loading
                      ? ar ? "جارٍ التحميل…" : "Loading…"
                      : customers.length === 0
                        ? ar ? "لا يوجد عملاء بعد" : "No customers yet"
                        : ar ? "لا يوجد عملاء مطابقون" : "No matching customers"}
                  </div>
                  <p className="mt-1 text-sm text-ink-soft">
                    {loading
                      ? ""
                      : customers.length === 0
                        ? ar
                          ? "سيظهر العملاء هنا بمجرد وصول أول طلب."
                          : "Customers appear here as soon as the first order comes in."
                        : ar
                          ? "جرّب تعديل البحث أو الفلاتر."
                          : "Try adjusting your search or filters."}
                  </p>
                </div>
                {filtersActive && (
                  <button className="btn-outline mt-1" onClick={clearFilters}>
                    <IcX className="h-4 w-4" /> {t("clear_filters")}
                  </button>
                )}
              </div>
            }
          />
        </div>

        <Pagination {...pg} />
      </Card>
    </>
  );
}
