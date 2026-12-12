import "server-only";
import { getServerSupabase, isSupabaseConfigured } from "@/lib/supabase/server";

/**
 * The Analytics page's figures, computed in the database
 * (supabase/migrations/0058_analytics_sessions.sql) so the page stays fast as
 * visits grow: one call per question, not every row brought here to count.
 */

export type ReportChannel = "all" | "web" | "app";
export type Result<T> = { ok: true; data: T } | { ok: false; error: string };

export type Overview = {
  sessions: number;
  visitors: number;
  newVisitors: number;
  returningVisitors: number;
  pageviews: number;
  bounced: number;
  withProductView: number;
  addedToCart: number;
  reachedCheckout: number;
  converted: number;
  orders: number;
  sales: number;
  customers: number;
  returningOrders: number;
  /** Orders shipped or delivered (0060). */
  fulfilled?: number;
  cancelledOrders?: number;
  refundCount?: number;
  /** Shopify's sales breakdown (0060): gross − discounts − reversals = net; + shipping = total. */
  breakdown?: { gross: number; discounts: number; reversals: number; cancelled: number; refunded: number; net: number; shipping: number; total: number };
  series: { day: string; sessions: number; converted?: number; orders: number; sales: number }[];
};

export type CohortRow = { cohort: string; customers: number; months: { k: number; customers: number }[] };
export type SellThroughRow = { name: string; image: string | null; units: number; on_hand: number; rate: number | null };

/** A row of a breakdown: sessions (and how many of them got to the bag and bought), or orders. */
export type Slice = { key: string; sessions?: number; carts?: number; orders: number; sales: number };
export type ProductRow = { name: string; image: string | null; views: number; adds: number; units: number; sales: number };
export type Live = {
  visitors: number;
  web: number;
  app: number;
  carts: number;
  checkouts: number;
  ordered: number;
  pages: { key: string; sessions: number }[];
  sources: { key: string; sessions: number }[];
  cities: { key: string; sessions: number }[];
};

export type Breakdowns = {
  sessionsBy: Record<"source" | "network" | "campaign" | "landing" | "device" | "browser" | "os" | "city" | "country" | "referrer", Slice[]>;
  salesBy: Record<"source" | "network" | "campaign" | "city" | "channel" | "referrer" | "governorate", Slice[]>;
};

const missing = (msg: string) => /analytics_(overview|breakdown|sales_by|products|live)|analytics_sessions|attr_source/.test(msg);
const fail = (msg: string): { ok: false; error: string } => ({ ok: false, error: missing(msg) ? "migration_missing" : msg });

const numbers = (o: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(o).map(([k, v]) => [k, typeof v === "string" && /^-?\d+(\.\d+)?$/.test(v) ? Number(v) : v]));

async function rpc<T>(fn: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await getServerSupabase().rpc(fn, args);
  if (error) throw new Error(error.message);
  return data as T;
}

function cleanSlices(rows: unknown): Slice[] {
  return (Array.isArray(rows) ? rows : []).map((r) => {
    const o = numbers(r as Record<string, unknown>) as Record<string, unknown>;
    return {
      key: String(o.key ?? ""),
      sessions: o.sessions === undefined ? undefined : Number(o.sessions) || 0,
      carts: o.carts === undefined ? undefined : Number(o.carts) || 0,
      orders: Number(o.orders) || 0,
      sales: Number(o.sales) || 0,
    };
  });
}

export type Compare = "period" | "year";

/**
 * This period and the one it is compared with, for the deltas and the dashed
 * line: the period of the same length just before it, or the same dates a
 * year earlier - Shopify's two comparisons.
 */
export async function getOverview(
  from: string,
  to: string,
  channel: ReportChannel,
  compare: Compare = "period",
): Promise<Result<{ now: Overview; before: Overview }>> {
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
  const span = new Date(to).getTime() - new Date(from).getTime();
  const yearBack = (iso: string) => {
    const d = new Date(iso);
    d.setFullYear(d.getFullYear() - 1);
    return d.toISOString();
  };
  const prevFrom = compare === "year" ? yearBack(from) : new Date(new Date(from).getTime() - span).toISOString();
  const prevTo = compare === "year" ? yearBack(to) : from;
  try {
    const [now, before] = await Promise.all([
      rpc<Record<string, unknown>>("analytics_overview", { p_from: from, p_to: to, p_channel: channel }),
      rpc<Record<string, unknown>>("analytics_overview", { p_from: prevFrom, p_to: prevTo, p_channel: channel }),
    ]);
    const shape = (o: Record<string, unknown>): Overview => {
      const n = numbers(o) as Record<string, unknown>;
      const b = o.breakdown ? (numbers(o.breakdown as Record<string, unknown>) as Record<string, number>) : null;
      return {
        ...(n as unknown as Overview),
        breakdown: b
          ? {
              gross: Number(b.gross) || 0,
              discounts: Number(b.discounts) || 0,
              reversals: Number(b.reversals) || 0,
              cancelled: Number(b.cancelled) || 0,
              refunded: Number(b.refunded) || 0,
              net: Number(b.net) || 0,
              shipping: Number(b.shipping) || 0,
              total: Number(b.total) || 0,
            }
          : undefined,
        series: (Array.isArray(o.series) ? o.series : []).map((d) => {
          const x = numbers(d as Record<string, unknown>) as Record<string, unknown>;
          return { day: String(x.day), sessions: Number(x.sessions) || 0, converted: Number(x.converted) || 0, orders: Number(x.orders) || 0, sales: Number(x.sales) || 0 };
        }),
      };
    };
    return { ok: true, data: { now: shape(now), before: shape(before) } };
  } catch (e) {
    return fail(e instanceof Error ? e.message : "failed");
  }
}

export async function getBreakdowns(from: string, to: string, channel: ReportChannel): Promise<Result<Breakdowns>> {
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
  const sessionDims = ["source", "network", "campaign", "landing", "device", "browser", "os", "city", "country", "referrer"] as const;
  const salesDims = ["source", "network", "campaign", "city", "channel", "referrer", "governorate"] as const;
  try {
    const [sessions, sales] = await Promise.all([
      Promise.all(sessionDims.map((d) => rpc<unknown>("analytics_breakdown", { p_dim: d, p_from: from, p_to: to, p_channel: channel, p_limit: 25 }))),
      Promise.all(salesDims.map((d) => rpc<unknown>("analytics_sales_by", { p_dim: d, p_from: from, p_to: to, p_channel: channel, p_limit: 25 }))),
    ]);
    return {
      ok: true,
      data: {
        sessionsBy: Object.fromEntries(sessionDims.map((d, i) => [d, cleanSlices(sessions[i])])) as Breakdowns["sessionsBy"],
        salesBy: Object.fromEntries(salesDims.map((d, i) => [d, cleanSlices(sales[i])])) as Breakdowns["salesBy"],
      },
    };
  } catch (e) {
    return fail(e instanceof Error ? e.message : "failed");
  }
}

export async function getTopProducts(from: string, to: string, channel: ReportChannel): Promise<Result<ProductRow[]>> {
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
  try {
    const rows = await rpc<unknown>("analytics_products", { p_from: from, p_to: to, p_channel: channel, p_limit: 25 });
    return {
      ok: true,
      data: (Array.isArray(rows) ? rows : []).map((r) => {
        const o = numbers(r as Record<string, unknown>) as Record<string, unknown>;
        return {
          name: String(o.name ?? ""),
          image: (o.image as string | null) ?? null,
          views: Number(o.views) || 0,
          adds: Number(o.adds) || 0,
          units: Number(o.units) || 0,
          sales: Number(o.sales) || 0,
        };
      }),
    };
  } catch (e) {
    return fail(e instanceof Error ? e.message : "failed");
  }
}

export async function getLive(): Promise<Result<Live>> {
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
  try {
    const o = await rpc<Record<string, unknown>>("analytics_live", { p_minutes: 5 });
    const n = numbers(o) as Record<string, unknown>;
    const list = (v: unknown) =>
      (Array.isArray(v) ? v : []).map((r) => ({ key: String((r as { key?: unknown }).key ?? ""), sessions: Number((r as { sessions?: unknown }).sessions) || 0 }));
    return {
      ok: true,
      data: {
        visitors: Number(n.visitors) || 0,
        web: Number(n.web) || 0,
        app: Number(n.app) || 0,
        carts: Number(n.carts) || 0,
        checkouts: Number(n.checkouts) || 0,
        ordered: Number(n.ordered) || 0,
        pages: list(o.pages),
        sources: list(o.sources),
        cities: list(o.cities),
      },
    };
  } catch (e) {
    return fail(e instanceof Error ? e.message : "failed");
  }
}

/* ------------------------------------------------------------------ */
/* Visitors and their journeys (supabase/migrations/0059)             */
/* ------------------------------------------------------------------ */

export type VisitorRow = {
  visitor_id: string;
  phone: string | null;
  name: string | null;
  first_seen: string;
  last_seen: string;
  first_landing: string | null;
  first_source: string | null;
  first_network: string | null;
  first_utm_campaign: string | null;
  last_source: string | null;
  last_network: string | null;
  channel: string | null;
  device: string | null;
  os: string | null;
  city: string | null;
  sessions: number;
  pageviews: number;
  seconds: number;
  searches: number;
  clicks: number;
  orders: number;
};

export type Journey = {
  visitors: (Omit<VisitorRow, "name" | "orders"> & {
    first_referrer: string | null;
    first_utm_source: string | null;
    first_utm_medium: string | null;
    first_click_id: string | null;
    last_utm_campaign: string | null;
    platform: string | null;
    browser: string | null;
    country: string | null;
    region: string | null;
  })[];
  sessions: {
    session_id: string;
    visitor_id: string;
    channel: string;
    started_at: string;
    last_seen: string;
    pageviews: number;
    landing_path: string | null;
    source: string;
    network: string | null;
    utm_campaign: string | null;
    referrer_host: string | null;
    device: string | null;
    browser: string | null;
    city: string | null;
    product_views: number;
    added_to_cart: boolean;
    reached_checkout: boolean;
    ordered: boolean;
    order_number: string | null;
    revenue: number;
    seconds: number;
  }[];
  pages: { id: string; session_id: string; channel: string; path: string | null; title: string | null; entered_at: string; seconds: number; scroll: number }[];
  searches: { created_at: string; channel: string; term: string | null; results: number | null; path: string | null }[];
  clicks: { created_at: string; channel: string; label: string | null; important: boolean; target: string | null; path: string | null }[];
};

export type SearchRow = { term: string; searches: number; visitors: number; empty: number };
export type ClickRow = { label: string; important: boolean; clicks: number; visitors: number };
export type PageTimeRow = { path: string; views: number; visitors: number; avg_seconds: number | null; seconds: number; avg_scroll: number | null };

const missingJourney = (msg: string) => /analytics_(journey|visitor_list|top_searches|top_clicks|page_time)|analytics_visitors|analytics_pageviews/.test(msg);
const failJourney = (msg: string): { ok: false; error: string } => ({ ok: false, error: missingJourney(msg) ? "migration_missing" : msg });

/** Numbers that arrive as text (counts, money) made numbers again, all the way down. */
function deep<T>(v: unknown): T {
  if (Array.isArray(v)) return v.map((x) => deep(x)) as T;
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, deep(x)])) as T;
  if (typeof v === "string" && /^-?\d+(\.\d+)?$/.test(v) && v.length < 16) return Number(v) as T;
  return v as T;
}

export async function getVisitorList(input: {
  from: string;
  to: string;
  channel: ReportChannel;
  who: "all" | "known" | "anonymous";
  search: string;
  limit: number;
  offset: number;
}): Promise<Result<{ total: number; rows: VisitorRow[] }>> {
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
  try {
    const r = await rpc<{ total: number; rows: VisitorRow[] }>("analytics_visitor_list", {
      p_from: input.from,
      p_to: input.to,
      p_channel: input.channel,
      p_who: input.who,
      p_search: input.search.trim().slice(0, 60),
      p_limit: input.limit,
      p_offset: input.offset,
    });
    const d = deep<{ total: number; rows: VisitorRow[] }>(r);
    // Ids and phones stay text even when they look like numbers.
    const rows = ((r as { rows?: VisitorRow[] }).rows ?? []).map((raw, i) => ({ ...d.rows[i], visitor_id: raw.visitor_id, phone: raw.phone }));
    return { ok: true, data: { total: Number(d.total) || 0, rows } };
  } catch (e) {
    return failJourney(e instanceof Error ? e.message : "failed");
  }
}

/** One visitor id, or every id a customer's phone has been seen on. */
export async function getJourney(visitorIds: string[]): Promise<Result<Journey>> {
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
  const ids = [...new Set(visitorIds.map((v) => v.slice(0, 64)).filter(Boolean))].slice(0, 50);
  if (!ids.length) return { ok: true, data: { visitors: [], sessions: [], pages: [], searches: [], clicks: [] } };
  try {
    const r = await rpc<Journey>("analytics_journey", { p_visitors: ids });
    const d = deep<Journey>(r);
    d.visitors = d.visitors.map((v, i) => ({ ...v, visitor_id: r.visitors[i].visitor_id, phone: r.visitors[i].phone }));
    d.sessions = d.sessions.map((x, i) => ({ ...x, session_id: r.sessions[i].session_id, visitor_id: r.sessions[i].visitor_id, order_number: r.sessions[i].order_number }));
    d.searches = d.searches.map((x, i) => ({ ...x, term: r.searches[i].term }));
    d.clicks = d.clicks.map((x, i) => ({ ...x, label: r.clicks[i].label }));
    return { ok: true, data: d };
  } catch (e) {
    return failJourney(e instanceof Error ? e.message : "failed");
  }
}

/** Every visitor id a phone has been seen on (in any of the spellings orders were saved with). */
export async function visitorIdsForPhone(phones: string[]): Promise<string[]> {
  if (!isSupabaseConfigured() || !phones.length) return [];
  const { data } = await getServerSupabase().from("shopper_visitors").select("visitor_id").in("phone", phones).limit(50);
  return (data ?? []).map((r) => String((r as { visitor_id: string }).visitor_id));
}

export async function getTopSearches(from: string, to: string, channel: ReportChannel): Promise<Result<SearchRow[]>> {
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
  try {
    const r = await rpc<SearchRow[]>("analytics_top_searches", { p_from: from, p_to: to, p_channel: channel, p_limit: 30 });
    return { ok: true, data: deep<SearchRow[]>(r).map((x, i) => ({ ...x, term: String(r[i].term ?? "") })) };
  } catch (e) {
    return failJourney(e instanceof Error ? e.message : "failed");
  }
}

export async function getTopClicks(from: string, to: string, channel: ReportChannel, importantOnly: boolean): Promise<Result<ClickRow[]>> {
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
  try {
    const r = await rpc<ClickRow[]>("analytics_top_clicks", { p_from: from, p_to: to, p_channel: channel, p_important_only: importantOnly, p_limit: 30 });
    return { ok: true, data: deep<ClickRow[]>(r).map((x, i) => ({ ...x, label: String(r[i].label ?? "") })) };
  } catch (e) {
    return failJourney(e instanceof Error ? e.message : "failed");
  }
}

export async function getPageTime(from: string, to: string, channel: ReportChannel): Promise<Result<PageTimeRow[]>> {
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
  try {
    const r = await rpc<PageTimeRow[]>("analytics_page_time", { p_from: from, p_to: to, p_channel: channel, p_limit: 30 });
    return { ok: true, data: deep<PageTimeRow[]>(r).map((x, i) => ({ ...x, path: String(r[i].path ?? "") })) };
  } catch (e) {
    return failJourney(e instanceof Error ? e.message : "failed");
  }
}

/* ---- Cohorts and sell-through (0060) ---- */

export async function getCohorts(months = 8): Promise<Result<CohortRow[]>> {
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
  try {
    const r = await rpc<unknown>("analytics_cohorts", { p_months: months });
    return {
      ok: true,
      data: (Array.isArray(r) ? r : []).map((c) => {
        const x = c as { cohort: string; customers: unknown; months?: { k: unknown; customers: unknown }[] };
        return {
          cohort: String(x.cohort),
          customers: Number(x.customers) || 0,
          months: (x.months ?? []).map((m) => ({ k: Number(m.k) || 0, customers: Number(m.customers) || 0 })),
        };
      }),
    };
  } catch (e) {
    return fail(e instanceof Error ? e.message : "failed");
  }
}

export async function getSellThrough(from: string, to: string, channel: ReportChannel): Promise<Result<SellThroughRow[]>> {
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
  try {
    const r = await rpc<unknown>("analytics_sell_through", { p_from: from, p_to: to, p_channel: channel, p_limit: 20 });
    return {
      ok: true,
      data: (Array.isArray(r) ? r : []).map((row) => {
        const x = row as Record<string, unknown>;
        return {
          name: String(x.name ?? ""),
          image: (x.image as string | null) ?? null,
          units: Number(x.units) || 0,
          on_hand: Number(x.on_hand) || 0,
          rate: x.rate === null || x.rate === undefined ? null : Number(x.rate),
        };
      }),
    };
  } catch (e) {
    return fail(e instanceof Error ? e.message : "failed");
  }
}

// ---- Insights ------------------------------------------------------------------
/**
 * Shopify-style insights: what has been moving, week by week, over the last
 * four complete weeks - sales from new and from returning customers, add-to-
 * cart sessions, completed checkouts, sessions, and fulfillments to the
 * busiest governorate. Each carries its four weekly values, how many weeks in
 * a row it has moved the same way, and the store's overall sales change over
 * the same weeks for comparison. The page words and orders them.
 */
export type Insight = {
  key: string;
  en: string;
  ar: string;
  unit: "money" | "count";
  weeks: number[];
  /** Positive: up this many weeks in a row; negative: down. 0 when flat. */
  streak: number;
  change: number;
  changePct: number | null;
  /** Total sales change over the same four weeks, for "versus N% overall". */
  overallPct: number | null;
};

export async function getInsights(): Promise<Result<{ weeks: { from: string; to: string }[]; items: Insight[] }>> {
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
  try {
    const DAY = 86_400_000;
    const end = new Date();
    end.setUTCHours(0, 0, 0, 0);
    const weeks = [3, 2, 1, 0].map((i) => ({
      from: new Date(end.getTime() - (i + 1) * 7 * DAY).toISOString(),
      to: new Date(end.getTime() - i * 7 * DAY).toISOString(),
    }));
    const ov = await Promise.all(
      weeks.map((w) => rpc<Record<string, unknown>>("analytics_overview", { p_from: w.from, p_to: w.to, p_channel: "all" })),
    );
    const n = (o: Record<string, unknown>, k: string) => Number(o[k]) || 0;

    // Orders of the four weeks, and each customer's first order ever.
    const supabase = getServerSupabase();
    const { data: orders } = await supabase
      .from("store_orders")
      .select("created_at,total,phone,governorate,fulfillment_status,cancelled_at,lifecycle")
      .gte("created_at", weeks[0].from)
      .lt("created_at", weeks[3].to)
      .limit(20000);
    const kept = ((orders ?? []) as Record<string, unknown>[]).filter(
      (o) => !o.cancelled_at && !/cancel|void/i.test(String(o.lifecycle ?? "")),
    );
    const phones = [...new Set(kept.map((o) => String(o.phone ?? "")).filter(Boolean))];
    const firstOrder = new Map<string, string>();
    for (let i = 0; i < phones.length; i += 300) {
      const { data } = await supabase
        .from("store_orders")
        .select("phone,created_at")
        .in("phone", phones.slice(i, i + 300))
        .order("created_at", { ascending: true });
      for (const r of (data ?? []) as Record<string, unknown>[]) {
        const p = String(r.phone ?? "");
        if (p && !firstOrder.has(p)) firstOrder.set(p, String(r.created_at));
      }
    }
    const weekOf = (iso: string) => weeks.findIndex((w) => iso >= w.from && iso < w.to);
    const newSales = [0, 0, 0, 0];
    const returningSales = [0, 0, 0, 0];
    const govCount = new Map<string, number[]>();
    for (const o of kept) {
      const created = new Date(String(o.created_at)).toISOString();
      const w = weekOf(created);
      if (w < 0) continue;
      const total = Number(o.total) || 0;
      const p = String(o.phone ?? "");
      const first = firstOrder.get(p);
      const isNew = !p || !first || new Date(first).toISOString() >= weeks[w].from;
      (isNew ? newSales : returningSales)[w] += total;
      if (String(o.fulfillment_status ?? "") === "fulfilled") {
        const g = String(o.governorate ?? "").trim();
        if (g) {
          const arr = govCount.get(g) ?? [0, 0, 0, 0];
          arr[w] += 1;
          govCount.set(g, arr);
        }
      }
    }
    const sum = (v: number[]) => v.reduce((s, x) => s + x, 0);
    const topGov = [...govCount.entries()].sort((a, b) => sum(b[1]) - sum(a[1]))[0];

    const salesWeeks = ov.map((o) => n(o, "sales"));
    const pctOf = (a: number, b: number) => (a > 0 ? Math.round(((b - a) / a) * 1000) / 10 : null);
    const overallPct = pctOf(salesWeeks[0], salesWeeks[3]);
    const streakOf = (v: number[]) => {
      let st = 0;
      for (let i = v.length - 1; i > 0; i--) {
        const d = v[i] - v[i - 1];
        if (d === 0) break;
        if (st === 0) st = d > 0 ? 1 : -1;
        else if (d > 0 !== st > 0) break;
        else st += st > 0 ? 1 : -1;
      }
      return st;
    };
    const make = (key: string, en: string, ar: string, unit: Insight["unit"], v: number[]): Insight => ({
      key,
      en,
      ar,
      unit,
      weeks: v.map((x) => Math.round(x * 100) / 100),
      streak: streakOf(v),
      change: Math.round((v[3] - v[0]) * 100) / 100,
      changePct: pctOf(v[0], v[3]),
      overallPct,
    });
    const items: Insight[] = [
      make("new_sales", "Sales from new customers", "المبيعات من عملاء جدد", "money", newSales),
      make("returning_sales", "Sales from returning customers", "المبيعات من عملاء عائدين", "money", returningSales),
      make("carts", "Add-to-cart sessions", "زيارات أضافت للسلة", "count", ov.map((o) => n(o, "addedToCart"))),
      make("checkouts", "Completed checkouts", "طلبات مكتملة", "count", ov.map((o) => n(o, "converted") || n(o, "orders"))),
      make("sessions", "Sessions", "الزيارات", "count", ov.map((o) => n(o, "sessions"))),
      make("total_sales", "Total sales", "إجمالي المبيعات", "money", salesWeeks),
    ];
    if (topGov) items.push(make("fulfil", "Fulfillments to " + topGov[0], "طلبات مشحونة إلى " + topGov[0], "count", topGov[1]));
    // The ones that have kept moving, or moved most, first.
    const weight = (i: Insight) => Math.abs(i.streak) * 20 + Math.min(Math.abs(i.changePct ?? 0), 200);
    items.sort((a, b) => weight(b) - weight(a));
    return { ok: true, data: { weeks, items } };
  } catch (e) {
    return fail(e instanceof Error ? e.message : "failed");
  }
}
