"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useI18n, egp, num } from "@/lib/i18n";
import { collectionHandle } from "@/lib/collections";
import {
  type InventoryItem,
  type Location,
  type ProductStatus,
  stockStatus, LOW_STOCK_THRESHOLD,
  totalAvailable,
  emptyItem,
} from "@/lib/inventory";
import { deleteItems, listInventory, listLocations, setItemsStatus } from "../inventory/actions";
import { getLowStockThreshold } from "../settings/stock-actions";
import { ProductEditor } from "../inventory/product-editor";
import { ProductImport } from "@/components/product-import";
import { PageHeader } from "@/components/page-header";
import { DataTable, type Column } from "@/components/data-table";
import { Card, Badge } from "@/components/ui";
import {
  KpiStrip,
  ViewTabs,
  StatusPill,
  Checkbox,
  Toolbar,
  SearchInput,
  Select,
  SegBtn,
  Pagination,
  usePagination,
  type PillTone,
} from "@/components/dashboard-ui";
import { IcPlus, IcInventory, IcImage, IcUpload, IcTrash, IcX } from "@/components/icons";

type StatusTab = "all" | ProductStatus;
type StockFilter = "all" | "in_stock" | "low_stock" | "out_stock";
type SortKey = "name_az" | "price_high" | "avail_high";
type View = "list" | "grid";

const statusPill: Record<ProductStatus, PillTone> = {
  active: "success",
  draft: "info",
  archived: "neutral",
};

// A product groups one or more variants (inventory items) sharing a name.
type Product = {
  key: string;
  name: string;
  image: string | null;
  category: string;
  vendor: string | null;
  productType: string | null;
  status: ProductStatus;
  variants: number;
  available: number;
  priceMin: number | null;
  priceMax: number | null;
  items: InventoryItem[];
};

function groupProducts(items: InventoryItem[]): Product[] {
  const map = new Map<string, InventoryItem[]>();
  for (const it of items) {
    const k = it.productName.trim() || it.id;
    if (!map.has(k)) map.set(k, []);
    map.get(k)!.push(it);
  }
  const out: Product[] = [];
  for (const [key, group] of map) {
    const prices = group.map((g) => g.price).filter((p): p is number => p != null);
    const available = group.reduce((s, g) => s + totalAvailable(g), 0);
    const first = group.find((g) => g.imageUrl) ?? group[0];
    out.push({
      key,
      name: group[0].productName,
      image: first.imageUrl ?? null,
      category: group[0].category ?? "—",
      vendor: group[0].vendor ?? null,
      productType: group[0].productType ?? null,
      status: group[0].status ?? "active",
      variants: group.length,
      available,
      priceMin: prices.length ? Math.min(...prices) : null,
      priceMax: prices.length ? Math.max(...prices) : null,
      items: group,
    });
  }
  return out;
}


export default function ProductsPage() {
  const { t, lang } = useI18n();
  const ar = lang === "ar";
  const router = useRouter();
  const [items, setItems] = useState<InventoryItem[]>([]);

  // The merchant's own "running low" line, from Settings -> Notifications.
  // Starts at the shipped default so the first paint matches what the page
  // showed before, then settles on their number.
  const [lowAt, setLowAt] = useState(LOW_STOCK_THRESHOLD);
  useEffect(() => {
    getLowStockThreshold()
      .then(setLowAt)
      // A badge colour is never worth an error boundary.
      .catch(() => {});
  }, []);
  const [locations, setLocations] = useState<Location[]>([]);
  const [loading, setLoading] = useState(true);

  const [tab, setTab] = useState<StatusTab>("all");
  const [q, setQ] = useState("");
  const [category, setCategory] = useState("all");
  const [stock, setStock] = useState<StockFilter>("all");
  const [sort, setSort] = useState<SortKey>("name_az");
  const [view, setView] = useState<View>("list");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [editItem, setEditItem] = useState<InventoryItem | null>(null);
  /** The product's other variants, so one upload can be ticked onto several. */
  const [editFamily, setEditFamily] = useState<InventoryItem[]>([]);
  const [importing, setImporting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ tone: "ok" | "err"; text: string } | null>(null);

  async function load() {
    const [inv, locs] = await Promise.all([listInventory(), listLocations()]);
    if (inv.ok) setItems(inv.data);
    if (locs.ok) setLocations(locs.data);
    setLoading(false);
  }
  useEffect(() => {
    load();
  }, []);

  // Open the full product editor for a product (its representative variant).
  function openProduct(p: Product) {
    if (p.items[0]) {
      setEditItem(p.items[0]);
      setEditFamily(p.items);
    } else router.push("/inventory");
  }

  const allProducts = useMemo(
    // Real products, or none. This used to fall back to a demo catalogue when
    // the list was empty — including the moment before the first fetch lands,
    // so every visit opened on six invented products and 50% sell-through,
    // then blinked to the real 1,293. A number that is wrong for a second is
    // still a number someone read.
    () => groupProducts(items),
    [items],
  );

  // /products?edit=<product id> opens that product's editor straight away
  // (Products → Translations links here), as /collections?edit= does.
  const openedFromQuery = useRef(false);
  useEffect(() => {
    if (openedFromQuery.current || loading || allProducts.length === 0) return;
    const wanted = new URLSearchParams(window.location.search).get("edit");
    if (!wanted) return;
    openedFromQuery.current = true;
    const hit = allProducts.find((p) => p.items.some((i) => i.productId === wanted || i.id === wanted));
    if (hit) openProduct(hit);
    // openProduct only sets state; running again on its identity would reopen a closed editor.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading, allProducts]);

  const categories = useMemo(() => {
    const s = new Set<string>();
    for (const p of allProducts) if (p.category?.trim() && p.category !== "—") s.add(p.category.trim());
    return [...s].sort();
  }, [allProducts]);

  const withStatus = (p: Product) => stockStatus(p.available, lowAt);

  const kpi = useMemo(() => {
    let inStock = 0, low = 0, out = 0;
    for (const p of allProducts) {
      const st = withStatus(p);
      if (st === "out_stock") out += 1;
      else if (st === "low_stock") low += 1;
      else inStock += 1;
    }
    // The share of products in the "In stock" tile beside it - a stock
    // figure, not sales. (Sell-through, from orders, is in Analytics.)
    const inStockShare = allProducts.length ? Math.round((inStock / allProducts.length) * 100) : 0;
    return { total: allProducts.length, inStock, low, out, inStockShare };
  }, [allProducts]);

  const tabs: { key: StatusTab; label: string }[] = [
    { key: "all", label: t("filter_all") },
    { key: "active", label: t("st_active") },
    { key: "draft", label: t("st_draft") },
    { key: "archived", label: t("st_archived") },
  ];

  const filtered = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const visible = allProducts.filter((p) => {
      if (tab !== "all" && p.status !== tab) return false;
      if (category !== "all" && p.category !== category) return false;
      if (stock !== "all" && withStatus(p) !== stock) return false;
      if (needle) {
        const hay = `${p.name} ${p.category} ${p.vendor ?? ""} ${p.productType ?? ""}`.toLowerCase();
        if (!hay.includes(needle)) return false;
      }
      return true;
    });
    const sorted = [...visible];
    sorted.sort((a, b) => {
      switch (sort) {
        case "price_high":
          return (b.priceMax ?? 0) - (a.priceMax ?? 0);
        case "avail_high":
          return b.available - a.available;
        default:
          return a.name.localeCompare(b.name, ar ? "ar" : "en");
      }
    });
    return sorted;
  }, [allProducts, tab, q, category, stock, sort, ar, lowAt]);

  // Only the current page is rendered, so a large catalog stays fast to paint.
  const pg = usePagination(filtered, {
    perPage: 20,
    resetKey: `${tab}|${q}|${category}|${stock}|${sort}|${view}`,
  });

  const filtersActive = q !== "" || category !== "all" || stock !== "all";
  // Bulk selection acts on the visible page, the way every list app behaves.
  const allSelected = pg.items.length > 0 && pg.items.every((p) => selected.has(p.key));
  const someSelected = pg.items.some((p) => selected.has(p.key));

  /**
   * What the ticked rows actually are, underneath.
   *
   * A row on this page is a product — a name several variants share — but the
   * table underneath stores variants. So "delete two products" is "delete the
   * five rows those two names cover", and the count shown says so.
   */
  const chosen = useMemo(
    () => allProducts.filter((p) => selected.has(p.key)),
    [allProducts, selected],
  );
  const chosenIds = useMemo(
    () => chosen.flatMap((p) => p.items.map((i) => i.id).filter((id): id is string => Boolean(id))),
    [chosen],
  );

  async function afterBulk(res: { ok: boolean; error?: string }, done: string) {
    if (!res.ok) {
      setNote({ tone: "err", text: res.error ?? "failed" });
      return;
    }
    setSelected(new Set());
    await load();
    setNote({ tone: "ok", text: done });
  }

  async function bulkStatus(status: "active" | "draft" | "archived") {
    if (!chosenIds.length) return;
    setBusy(true);
    setNote(null);
    const res = await setItemsStatus(chosenIds, status);
    setBusy(false);
    await afterBulk(
      res,
      ar
        ? `تم تحديث ${chosen.length} منتج`
        : `${chosen.length} product${chosen.length === 1 ? "" : "s"} updated`,
    );
  }

  async function bulkDelete() {
    if (!chosenIds.length) return;
    // Deleting a product is not undoable, and the row on screen hides how many
    // variants go with it, so the question names both.
    const question = ar
      ? `حذف ${chosen.length} منتج (${chosenIds.length} خيار) نهائياً؟ الطلبات السابقة تحتفظ بسجلها.`
      : `Delete ${chosen.length} product${chosen.length === 1 ? "" : "s"} (${chosenIds.length} variant${chosenIds.length === 1 ? "" : "s"}) for good? Past orders keep their record.`;
    if (!window.confirm(question)) return;
    setBusy(true);
    setNote(null);
    const res = await deleteItems(chosenIds);
    setBusy(false);
    await afterBulk(
      res,
      ar
        ? `تم حذف ${chosen.length} منتج`
        : `${chosen.length} product${chosen.length === 1 ? "" : "s"} deleted`,
    );
  }

  const invTone = (st: string) =>
    st === "out_stock" ? "text-rose-600" : st === "low_stock" ? "text-amber-600" : "text-ink-muted";
  const priceLabel = (p: Product) =>
    p.priceMin == null
      ? "—"
      : p.priceMin === p.priceMax
        ? egp(p.priceMin, lang)
        : `${egp(p.priceMin, lang)} – ${egp(p.priceMax!, lang)}`;
  const invLabel = (p: Product) =>
    `${num(p.available, lang)} ${ar ? "بالمخزون" : "in stock"}${p.variants > 1 ? ` · ${num(p.variants, lang)} ${ar ? "تنويعة" : "variants"}` : ""}`;

  // Ranked by use: the picture and name make the card, price and stock sit on
  // its face, and status, category and vendor wait behind a tap.
  const columns: Column<(typeof pg.items)[number]>[] = [
    {
      key: "product",
      header: t("col_product"),
      rank: "title",
      cell: (p) => (
        <span className="flex items-center gap-3">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-line bg-surface-page">
            {p.image ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={p.image} alt="" className="h-full w-full object-cover" />
            ) : (
              <IcImage className="h-4 w-4 text-ink-soft" />
            )}
          </span>
          <span className="min-w-0">
            <span className="block max-w-[22rem] truncate font-medium text-ink" title={p.name}>{p.name}</span>
          </span>
        </span>
      ),
    },
    {
      key: "status",
      header: t("col_status"),
      rank: "secondary",
      cell: (p) => <StatusPill label={t(`st_${p.status}`)} tone={statusPill[p.status]} />,
    },
    {
      key: "inventory",
      header: t("nav_inventory"),
      rank: "primary",
      cell: (p) => <span className={invTone(withStatus(p))}>{invLabel(p)}</span>,
    },
    {
      key: "price",
      header: t("col_price"),
      rank: "primary",
      align: "end",
      cell: (p) => <span className="font-semibold text-ink">{priceLabel(p)}</span>,
    },
    {
      key: "category",
      header: t("fld_category"),
      rank: "secondary",
      cell: (p) =>
        p.category && p.category !== "—" ? (
          // Categories drive collections, so open the matching one.
          <a
            href={`/collections?edit=${encodeURIComponent(collectionHandle(p.category))}`}
            onClick={(e) => e.stopPropagation()}
            className="badge bg-slate-100 text-ink-muted transition-colors hover:bg-brand-50 hover:text-brand-700"
            title={lang === "ar" ? "تعديل التصنيف" : "Edit this collection"}
          >
            {p.category}
          </a>
        ) : (
          <Badge className="bg-slate-100 text-ink-muted">{p.category}</Badge>
        ),
      hideBelow: "lg",
    },
    {
      key: "type",
      header: t("fld_product_type"),
      rank: "secondary",
      cell: (p) => <span className="text-ink-muted">{p.productType?.trim() || "—"}</span>,
      hideBelow: "lg",
    },
    {
      key: "vendor",
      header: t("fld_vendor"),
      rank: "secondary",
      cell: (p) => <span className="text-ink-muted">{p.vendor?.trim() || "—"}</span>,
      hideBelow: "lg",
    },
    {
      // How a customer sees it, in the published theme, drafts too.
      // See /products/open.
      key: "open",
      header: "",
      rank: "secondary",
      align: "end",
      cell: (p) => {
        const id = p.items[0]?.id;
        if (!id) return null;
        const href = (mode: "preview") => `/products/open?id=${encodeURIComponent(id)}&mode=${mode}`;
        return (
          <span className="inline-flex gap-1 whitespace-nowrap" onClick={(e) => e.stopPropagation()}>
            <a href={href("preview")} target="_blank" rel="noopener" className="btn-ghost h-7 px-2 text-xs">
              {ar ? "معاينة" : "Preview"}
            </a>
          </span>
        );
      },
    },
  ];

  return (
    <>
      <PageHeader
        title={t("nav_products")}
        subtitle={ar ? "الكتالوج، التنويعات، والمخزون" : "Catalog, variants & inventory"}
        actions={
          <>
            <button className="btn-outline" onClick={() => setImporting(true)}>
              <IcUpload className="h-4 w-4" /> {ar ? "استيراد" : "Import"}
            </button>
            <button className="btn-outline" onClick={() => router.push("/inventory")}>
              <IcInventory className="h-4 w-4" /> {t("manage_inventory")}
            </button>
          </>
        }
        primary={{
          label: t("add_product"),
          onClick: () => {
            setEditItem(emptyItem());
            setEditFamily([]);
          },
          icon: <IcPlus className="h-4 w-4" />,
        }}
      />

      <div className="mb-4">
        <KpiStrip
          period={<span>{ar ? "الكتالوج" : "Catalog"}</span>}
          segments={[
            { label: t("kpi_products"), value: loading ? "—" : num(kpi.total, lang), tone: "brand" },
            { label: ar ? "نسبة المنتجات المتوفرة" : "Products in stock", value: loading ? "—" : `${kpi.inStockShare}%`, tone: "emerald" },
            { label: t("in_stock"), value: loading ? "—" : num(kpi.inStock, lang), tone: "emerald", active: stock === "in_stock", onClick: () => setStock(stock === "in_stock" ? "all" : "in_stock") },
            { label: t("low_stock"), value: loading ? "—" : num(kpi.low, lang), tone: "slate", active: stock === "low_stock", onClick: () => setStock(stock === "low_stock" ? "all" : "low_stock") },
            { label: t("out_stock"), value: loading ? "—" : num(kpi.out, lang), tone: "rose", active: stock === "out_stock", onClick: () => setStock(stock === "out_stock" ? "all" : "out_stock") },
          ]}
        />
      </div>

      <Card className="overflow-hidden">
        <div className="flex items-center gap-2 border-b border-line px-3 py-2">
          <ViewTabs tabs={tabs} active={tab} onChange={(k) => setTab(k as StatusTab)} />
          <div className="ms-auto flex gap-1">
            <SegBtn active={view === "list"} onClick={() => setView("list")}>{ar ? "قائمة" : "List"}</SegBtn>
            <SegBtn active={view === "grid"} onClick={() => setView("grid")}>{ar ? "شبكة" : "Grid"}</SegBtn>
          </div>
        </div>

        <Toolbar>
          <SearchInput value={q} onChange={setQ} placeholder={t("search")} />
          {categories.length > 0 && (
            <Select value={category} onChange={setCategory}>
              <option value="all">{t("all_categories")}</option>
              {categories.map((c) => (<option key={c} value={c}>{c}</option>))}
            </Select>
          )}
          <Select value={stock} onChange={(v) => setStock(v as StockFilter)}>
            <option value="all">{t("filter_stock")}: {t("filter_all")}</option>
            <option value="in_stock">{t("in_stock")}</option>
            <option value="low_stock">{t("low_stock")}</option>
            <option value="out_stock">{t("out_stock")}</option>
          </Select>
          <Select value={sort} onChange={(v) => setSort(v as SortKey)}>
            <option value="name_az">{t("sort_label")}: {t("sort_name_az")}</option>
            <option value="price_high">{t("sort_price_high")}</option>
            <option value="avail_high">{t("sort_avail_high")}</option>
          </Select>
          {filtersActive && (
            <button onClick={() => { setQ(""); setCategory("all"); setStock("all"); }} className="btn-ghost h-9 px-2.5 text-xs text-ink-muted">
              {t("clear_filters")}
            </button>
          )}
          <span className="ms-auto text-xs text-ink-soft">{loading ? "…" : `${num(filtered.length, lang)} ${t("results_word")}`}</span>
        </Toolbar>

        {/*
          The bar that appears once something is ticked. Archive sits before
          Delete and reads as the ordinary choice, because it is: a product that
          stops being sold usually needs to stop appearing, not to stop having
          existed — and archiving is the half of that you can take back.
        */}
        {chosen.length > 0 && (
          <div className="flex flex-wrap items-center gap-2 border-b border-line bg-brand-50/60 px-5 py-2.5">
            <span className="text-xs font-semibold text-ink">
              {ar
                ? `${num(chosen.length, lang)} محدد`
                : `${num(chosen.length, lang)} selected`}
              {chosenIds.length !== chosen.length && (
                <span className="font-normal text-ink-soft">
                  {ar
                    ? ` · ${num(chosenIds.length, lang)} خيار`
                    : ` · ${num(chosenIds.length, lang)} variants`}
                </span>
              )}
            </span>

            <button
              onClick={() => bulkStatus("archived")}
              disabled={busy || !chosenIds.length}
              className="btn-outline h-8 px-3 text-xs disabled:opacity-50"
            >
              {ar ? "أرشفة" : "Archive"}
            </button>
            <button
              onClick={() => bulkStatus("active")}
              disabled={busy || !chosenIds.length}
              className="btn-ghost h-8 px-3 text-xs disabled:opacity-50"
            >
              {ar ? "تفعيل" : "Activate"}
            </button>
            <button
              onClick={bulkDelete}
              disabled={busy || !chosenIds.length}
              className="btn-ghost h-8 gap-1.5 px-3 text-xs text-rose-600 hover:bg-rose-50 disabled:opacity-50"
            >
              <IcTrash className="h-3.5 w-3.5" />
              {ar ? "حذف" : "Delete"}
            </button>

            <button
              onClick={() => setSelected(new Set())}
              className="btn-ghost ms-auto h-8 gap-1 px-2 text-xs text-ink-muted"
            >
              <IcX className="h-3.5 w-3.5" />
              {ar ? "إلغاء التحديد" : "Clear"}
            </button>
          </div>
        )}

        {note && (
          <div
            className={`border-b border-line px-5 py-2 text-xs ${
              note.tone === "ok" ? "bg-emerald-50 text-emerald-800" : "bg-rose-50 text-rose-700"
            }`}
          >
            {note.text}
          </div>
        )}

        {view === "list" ? (
          loading ? (
            <div className="py-16 text-center text-sm text-ink-soft">{t("loading")}</div>
          ) : (
            <DataTable
              flush
              rows={pg.items}
              columns={columns}
              getKey={(p) => p.key}
              onRowClick={(p) => openProduct(p)}
              selectable={(p) => (
                <Checkbox
                  checked={selected.has(p.key)}
                  onChange={() =>
                    setSelected((prev) => {
                      const n = new Set(prev);
                      if (n.has(p.key)) n.delete(p.key);
                      else n.add(p.key);
                      return n;
                    })
                  }
                />
              )}
              selectAll={
                <Checkbox
                  checked={allSelected}
                  indeterminate={someSelected}
                  onChange={() => setSelected(allSelected ? new Set() : new Set(pg.items.map((p) => p.key)))}
                />
              }
              empty={
                <div className="py-10 text-center text-sm text-ink-soft">
                  {allProducts.length === 0
                    ? ar ? "لا توجد منتجات بعد" : "No products yet"
                    : ar ? "لا توجد منتجات مطابقة" : "No matching products"}
                </div>
              }
            />
          )
        ) : (
          <div className="grid grid-cols-1 gap-4 p-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
            {pg.items.map((p) => (
              <div key={p.key} onClick={() => openProduct(p)}
                className="cursor-pointer overflow-hidden rounded-2xl border border-line bg-surface transition-shadow hover:shadow-pop">
                <div className="flex aspect-square items-center justify-center overflow-hidden bg-surface-page">
                  {p.image ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={p.image} alt={p.name} className="h-full w-full object-cover" />
                  ) : (<span className="text-4xl">🛍️</span>)}
                </div>
                <div className="p-3">
                  <div className="flex items-start justify-between gap-2">
                    <h3 className="line-clamp-2 min-h-[2.5rem] text-sm font-semibold text-ink">{p.name}</h3>
                    <StatusPill label={t(`st_${p.status}`)} tone={statusPill[p.status]} />
                  </div>
                  <div className="mt-2 flex items-center justify-between">
                    <span className="font-bold text-ink">{priceLabel(p)}</span>
                    <span className={`text-xs font-medium ${invTone(withStatus(p))}`}>{num(p.available, lang)} {ar ? "متوفر" : "avail"}</span>
                  </div>
                </div>
              </div>
            ))}
            {!loading && filtered.length === 0 && (
              <div className="col-span-full py-16 text-center text-sm text-ink-soft">
                {allProducts.length === 0
                  ? ar
                    ? "لا توجد منتجات بعد"
                    : "No products yet"
                  : ar
                    ? "لا توجد منتجات مطابقة"
                    : "No matching products"}
              </div>
            )}
          </div>
        )}

        {!loading && <Pagination {...pg} />}
      </Card>

      {editItem && (
        <ProductEditor
          item={editItem}
          siblings={editFamily}
          locations={locations}
          onClose={() => setEditItem(null)}
          onSaved={() => {
            setEditItem(null);
            load();
          }}
        />
      )}

      {importing && (
        <ProductImport
          locations={locations}
          onClose={() => setImporting(false)}
          onImported={load}
        />
      )}
    </>
  );
}
