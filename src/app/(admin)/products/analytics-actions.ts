"use server";

import { getServerSupabase, isSupabaseConfigured } from "@/lib/supabase/server";
import { requireAdmin } from "@/lib/admin-guard";

/**
 * One product's performance, for its page in the dashboard: how often it was
 * seen, added to a bag, bought and returned, what it earned, and how long the
 * stock will last at the current pace.
 *
 * Read from what the store already records:
 *   views      site_events pageviews of its pages (/shop/products/<handle>,
 *              /store/product/<variant id>) + the app's product_view events
 *   carts      shopper_events add_to_cart (website, app, and the theme shop)
 *   sales      store_order_items of orders that were not cancelled
 *   returns    return_request_items going back to the store
 *
 * A product is its variants: matched by their ids, and by the product's name
 * for order lines and events written without one.
 */

type Row = Record<string, unknown>;
export type Period = 7 | 30 | 90 | 0;

export type ProductAnalytics = {
  period: Period;
  views: number;
  visitors: number;
  addToCart: number;
  cartVisitors: number;
  orders: number;
  units: number;
  revenue: number;
  avgPrice: number | null;
  /** Orders with this product / visitors who saw it. */
  conversion: number | null;
  /** Visitors who added it / visitors who saw it. */
  cartRate: number | null;
  returnsUnits: number;
  returnsValue: number;
  returnRate: number | null;
  firstSoldAt: string | null;
  lastSoldAt: string | null;
  stock: number | null;
  /** Days the stock lasts at the last 30 days' pace; null when nothing sold. */
  daysOfStock: number | null;
  byVariant: { title: string; units: number; revenue: number; stock: number | null }[];
  byChannel: { channel: string; orders: number; units: number; revenue: number }[];
  daily: { date: string; views: number; units: number }[];
};

const DAY = 86_400_000;
const n = (v: unknown) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const lc = (v: unknown) => String(v ?? "").trim().toLowerCase();
const cancelled = (o: Row) => Boolean(o.cancelled_at) || /cancel|void/i.test(String(o.lifecycle ?? ""));

/** All rows of a query, a thousand at a time. */
async function all<T = Row>(build: (from: number, to: number) => PromiseLike<{ data: unknown; error: unknown }>): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; from < 50_000; from += 1000) {
    const { data, error } = await build(from, from + 999);
    if (error || !Array.isArray(data)) break;
    out.push(...(data as T[]));
    if (data.length < 1000) break;
  }
  return out;
}

export async function getProductAnalytics(
  productName: string,
  period: Period = 30,
): Promise<{ ok: true; data: ProductAnalytics } | { ok: false; error: string }> {
  await requireAdmin("products");
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
  const name = productName.trim();
  if (!name) return { ok: false, error: "no_product" };

  try {
    const supabase = getServerSupabase();
    const now = Date.now();
    const since = period ? new Date(now - period * DAY).toISOString() : null;
    const inPeriod = (iso: unknown) => !since || String(iso ?? "") >= since;

    // ---- The product: its variants, stock and address ------------------------
    const { data: variants, error: vErr } = await supabase
      .from("inventory_items")
      .select("id,variant_title,tracked,product_id,products(handle),inventory_levels(on_hand,committed)")
      .eq("product_name", name);
    if (vErr) return { ok: false, error: vErr.message };
    const vs = (variants ?? []) as Row[];
    const ids = vs.map((v) => String(v.id));
    const handle = String((vs.find((v) => v.products)?.products as Row | undefined)?.handle ?? "");
    const stockOf = (v: Row) => {
      if (v.tracked === false) return null;
      const levels = Array.isArray(v.inventory_levels) ? (v.inventory_levels as Row[]) : [];
      return levels.reduce((s, l) => s + n(l.on_hand) - n(l.committed), 0);
    };
    const tracked = vs.filter((v) => v.tracked !== false);
    const stock = tracked.length ? tracked.reduce((s, v) => s + (stockOf(v) ?? 0), 0) : null;

    // ---- Views ----------------------------------------------------------------
    const paths = [
      ...ids.map((id) => `/store/product/${id}`),
      ...(handle ? [`/shop/products/${handle}`, `/shop/products/${encodeURIComponent(handle)}`] : []),
    ];
    const pageviews = paths.length
      ? await all((f, t) => {
          let q = supabase.from("site_events").select("visitor_id,created_at").eq("kind", "pageview").in("path", [...new Set(paths)]);
          if (since) q = q.gte("created_at", since);
          return q.range(f, t);
        })
      : [];
    // The app has no page addresses; it reports the product it opened.
    const appViews = ids.length
      ? await all((f, t) => {
          let q = supabase.from("shopper_events").select("visitor_id,created_at").eq("type", "product_view").eq("channel", "app").in("product_id", ids);
          if (since) q = q.gte("created_at", since);
          return q.range(f, t);
        })
      : [];
    const viewRows = [...pageviews, ...appViews];
    const viewers = new Set(viewRows.map((r) => String(r.visitor_id ?? "")).filter(Boolean));

    // ---- Added to bag --------------------------------------------------------
    const cartRows = new Map<string, Row>();
    const addRows = async (col: "product_id" | "product_name", vals: string[]) => {
      if (!vals.length) return;
      const rows = await all((f, t) => {
        let q = supabase.from("shopper_events").select("id,visitor_id,quantity,created_at").eq("type", "add_to_cart").in(col, vals);
        if (since) q = q.gte("created_at", since);
        return q.range(f, t);
      });
      for (const r of rows) cartRows.set(String(r.id), r);
    };
    await addRows("product_id", ids);
    await addRows("product_name", [name]);
    const carts = [...cartRows.values()];
    const cartVisitors = new Set(carts.map((r) => String(r.visitor_id ?? "")).filter(Boolean));

    // ---- Sales ---------------------------------------------------------------
    const lineRows = new Map<string, Row>();
    const sel = "id,order_id,item_id,variant_title,price,quantity,store_orders(created_at,cancelled_at,lifecycle,channel)";
    const byIds = ids.length ? await all((f, t) => supabase.from("store_order_items").select(sel).in("item_id", ids).range(f, t)) : [];
    const byName = await all((f, t) => supabase.from("store_order_items").select(sel).eq("product_name", name).range(f, t));
    for (const r of [...byIds, ...byName]) lineRows.set(String(r.id), r);
    const kept = [...lineRows.values()].filter((l) => {
      const o = (l.store_orders as Row | null) ?? null;
      return o && !cancelled(o);
    });
    const orderOf = (l: Row) => l.store_orders as Row;
    const sold = kept.filter((l) => inPeriod(orderOf(l).created_at));

    const units = sold.reduce((s, l) => s + n(l.quantity), 0);
    const revenue = Math.round(sold.reduce((s, l) => s + n(l.price) * n(l.quantity), 0) * 100) / 100;
    const orderIds = new Set(sold.map((l) => String(l.order_id)));
    const soldDates = kept.map((l) => String(orderOf(l).created_at)).sort();

    const variantTitle = new Map(vs.map((v) => [String(v.id), String(v.variant_title ?? "")]));
    const vMap = new Map<string, { title: string; units: number; revenue: number; stock: number | null }>();
    for (const v of vs) {
      const title = String(v.variant_title ?? "").trim() || "Default";
      vMap.set(title, vMap.get(title) ?? { title, units: 0, revenue: 0, stock: stockOf(v) });
    }
    for (const l of sold) {
      const title = (String(l.variant_title ?? "") || variantTitle.get(String(l.item_id)) || "").trim() || "Default";
      const e = vMap.get(title) ?? { title, units: 0, revenue: 0, stock: null };
      e.units += n(l.quantity);
      e.revenue = Math.round((e.revenue + n(l.price) * n(l.quantity)) * 100) / 100;
      vMap.set(title, e);
    }

    const cMap = new Map<string, { channel: string; orders: Set<string>; units: number; revenue: number }>();
    for (const l of sold) {
      const ch = String(orderOf(l).channel ?? "web") || "web";
      const e = cMap.get(ch) ?? { channel: ch, orders: new Set<string>(), units: 0, revenue: 0 };
      e.orders.add(String(l.order_id));
      e.units += n(l.quantity);
      e.revenue = Math.round((e.revenue + n(l.price) * n(l.quantity)) * 100) / 100;
      cMap.set(ch, e);
    }

    // ---- Returns -------------------------------------------------------------
    const retSel = "id,quantity,price,return_requests(status,created_at,kind)";
    const retRows = new Map<string, Row>();
    const r1 = ids.length ? await all((f, t) => supabase.from("return_request_items").select(retSel).eq("direction", "return").in("item_id", ids).range(f, t)) : [];
    const r2 = await all((f, t) => supabase.from("return_request_items").select(retSel).eq("direction", "return").eq("product_name", name).range(f, t));
    for (const r of [...r1, ...r2]) retRows.set(String(r.id), r);
    const returns = [...retRows.values()].filter((r) => {
      const req = (r.return_requests as Row | null) ?? null;
      return req && !/reject|cancel/i.test(String(req.status ?? "")) && inPeriod(req.created_at);
    });
    const returnsUnits = returns.reduce((s, r) => s + n(r.quantity), 0);
    const returnsValue = Math.round(returns.reduce((s, r) => s + n(r.price) * n(r.quantity), 0) * 100) / 100;

    // ---- Pace and the daily picture ------------------------------------------
    const last30 = kept
      .filter((l) => String(orderOf(l).created_at) >= new Date(now - 30 * DAY).toISOString())
      .reduce((s, l) => s + n(l.quantity), 0);
    const daysOfStock = stock != null && last30 > 0 ? Math.round(stock / (last30 / 30)) : null;

    const span = period || 90;
    const dayKey = (iso: unknown) => String(iso ?? "").slice(0, 10);
    const daily: ProductAnalytics["daily"] = [];
    const idx = new Map<string, number>();
    for (let i = span - 1; i >= 0; i--) {
      const d = new Date(now - i * DAY).toISOString().slice(0, 10);
      idx.set(d, daily.length);
      daily.push({ date: d, views: 0, units: 0 });
    }
    for (const r of viewRows) {
      const k = idx.get(dayKey(r.created_at));
      if (k != null) daily[k].views += 1;
    }
    for (const l of kept) {
      const k = idx.get(dayKey(orderOf(l).created_at));
      if (k != null) daily[k].units += n(l.quantity);
    }

    const rate = (a: number, b: number) => (b > 0 ? Math.round((a / b) * 1000) / 10 : null);
    return {
      ok: true,
      data: {
        period,
        views: viewRows.length,
        visitors: viewers.size,
        addToCart: carts.reduce((s, r) => s + Math.max(1, n(r.quantity)), 0),
        cartVisitors: cartVisitors.size,
        orders: orderIds.size,
        units,
        revenue,
        avgPrice: units > 0 ? Math.round((revenue / units) * 100) / 100 : null,
        conversion: rate(orderIds.size, viewers.size),
        cartRate: rate(cartVisitors.size, viewers.size),
        returnsUnits,
        returnsValue,
        returnRate: rate(returnsUnits, units),
        firstSoldAt: soldDates[0] ?? null,
        lastSoldAt: soldDates[soldDates.length - 1] ?? null,
        stock,
        daysOfStock,
        byVariant: [...vMap.values()].sort((a, b) => b.units - a.units || a.title.localeCompare(b.title)),
        byChannel: [...cMap.values()]
          .map((c) => ({ channel: c.channel, orders: c.orders.size, units: c.units, revenue: c.revenue }))
          .sort((a, b) => b.revenue - a.revenue),
        daily,
      },
    };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}
