"use client";

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { IcSearch, IcX, IcChevron } from "@/components/icons";
import { giftCardProductsAction, pickerCollectionsAction, pickerProductsAction } from "@/app/(admin)/email/actions";
import { listDiscounts } from "@/app/(admin)/discounts/actions";
import type { PickerProduct } from "@/lib/email-picker";
import type { Discount } from "@/lib/discounts";
import { discountLive, discountTitle } from "@/lib/email-discount";

/**
 * The email editor's pickers, Shopify style: products (search by title, ID,
 * barcode or SKU, drafts badged, a maximum per section), collections (up to 9,
 * with their product counts), discounts, and the gift card list.
 */

const L = (ar: boolean, en: string, a: string) => (ar ? a : en);
const inputCls = "h-9 w-full rounded-lg border border-line bg-surface px-3 text-sm text-ink outline-none focus:border-brand-600";

export type PickerCollection = { id: string; handle: string; title: string; image: string; href: string; count: number; published: boolean };

function Modal({ title, onClose, children, footer }: { title: string; onClose: () => void; children: ReactNode; footer?: ReactNode }) {
  // One listener for the dialog's life, reading the latest onClose. Re-adding it
  // whenever onClose changes loses the key: Escape also deselects the section,
  // which re-renders the editor in the middle of that same keydown, and a
  // listener swapped during dispatch is never called.
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && close.current();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  return createPortal(
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/50 p-4" onClick={onClose}>
      <div role="dialog" aria-label={title} className="flex max-h-[80vh] w-full max-w-lg flex-col overflow-hidden rounded-2xl bg-surface shadow-2xl" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center border-b border-line bg-surface-page px-5 py-3">
          <div className="flex-1 text-[15px] font-semibold text-ink">{title}</div>
          <button onClick={onClose} aria-label="Close" className="btn-ghost h-8 w-8 p-0"><IcX className="h-4 w-4" /></button>
        </div>
        {children}
        {footer}
      </div>
    </div>,
    document.body,
  );
}

function Thumb({ src }: { src: string }) {
  return (
    <span className="h-10 w-10 shrink-0 overflow-hidden rounded-md border border-line bg-surface-page">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      {src ? <img src={src} alt="" className="h-full w-full object-cover" /> : null}
    </span>
  );
}

function StatusBadge({ status, ar }: { status: string; ar: boolean }) {
  if (status === "active") return null;
  const label = status === "draft" ? L(ar, "Draft", "مسودة") : status === "archived" ? L(ar, "Archived", "مؤرشف") : status;
  return <span className="rounded-full bg-sky-100 px-2 py-0.5 text-[11px] font-medium text-sky-800">{label}</span>;
}

type SearchBy = "all" | "title" | "id" | "barcode" | "sku";

/** The picker's "Add filter +" filters. */
type FilterKind = "category" | "collection" | "status" | "type" | "tag" | "vendor";
const FILTERS: { kind: FilterKind; en: string; ar: string }[] = [
  { kind: "category", en: "Categories", ar: "الفئات" },
  { kind: "collection", en: "Collection", ar: "المجموعة" },
  { kind: "status", en: "Status", ar: "الحالة" },
  { kind: "type", en: "Types", ar: "الأنواع" },
  { kind: "tag", en: "Tags", ar: "التاجز" },
  { kind: "vendor", en: "Vendors", ar: "الموردين" },
];
/** A product's values for a filter. */
function filterValues(p: PickerProduct, k: FilterKind): string[] {
  switch (k) {
    case "category":
      return p.category ? [p.category] : [];
    case "collection":
      return p.collections ?? [];
    case "status":
      return [p.status || "active"];
    case "type":
      return p.productType ? [p.productType] : [];
    case "tag":
      return p.tags ?? [];
    case "vendor":
      return p.vendor ? [p.vendor] : [];
  }
}
const statusName = (v: string, ar: boolean) => (v === "active" ? L(ar, "Active", "نشط") : v === "draft" ? L(ar, "Draft", "مسودة") : v === "archived" ? L(ar, "Archived", "مؤرشف") : v);

/** "Add filter +" and its chips: each chip picks one value, × removes it. */
function PickerFilters({ ar, list, value, onChange }: { ar: boolean; list: PickerProduct[]; value: Partial<Record<FilterKind, string>>; onChange: (v: Partial<Record<FilterKind, string>>) => void }) {
  const [menu, setMenu] = useState(false);
  const options = (k: FilterKind) => [...new Set(list.flatMap((p) => filterValues(p, k)))].sort((a, b) => a.localeCompare(b));
  const unused = FILTERS.filter((f) => !(f.kind in value));
  return (
    <div className="flex flex-wrap items-center gap-2 border-b border-line px-3 py-2">
      {FILTERS.filter((f) => f.kind in value).map((f) => (
        <span key={f.kind} className="flex items-center gap-1 rounded-full border border-line bg-surface-page py-0.5 pe-1 ps-3 text-xs text-ink">
          {L(ar, f.en, f.ar)}:
          <select
            value={value[f.kind] ?? ""}
            onChange={(e) => onChange({ ...value, [f.kind]: e.target.value })}
            aria-label={L(ar, f.en, f.ar)}
            className="max-w-[10rem] bg-transparent text-xs font-medium text-ink outline-none"
          >
            <option value="">{L(ar, "Any", "أي")}</option>
            {options(f.kind).map((o) => (
              <option key={o} value={o}>{f.kind === "status" ? statusName(o, ar) : o}</option>
            ))}
          </select>
          <button
            onClick={() => {
              const next = { ...value };
              delete next[f.kind];
              onChange(next);
            }}
            aria-label={L(ar, `Remove ${f.en} filter`, `شيل فلتر ${f.ar}`)}
            className="flex h-5 w-5 items-center justify-center rounded-full text-ink-muted hover:bg-surface-hover"
          >
            <IcX className="h-3 w-3" />
          </button>
        </span>
      ))}
      {unused.length > 0 && (
        <div className="relative">
          <button onClick={() => setMenu((m) => !m)} aria-expanded={menu} className="h-7 rounded-full border border-dashed border-line px-3 text-xs font-medium text-ink hover:bg-surface-hover">
            {L(ar, "Add filter +", "إضافة فلتر +")}
          </button>
          {menu && (
            <div role="menu" className="absolute start-0 top-8 z-10 w-44 rounded-lg border border-line bg-surface p-1 shadow-lg">
              {unused.map((f) => (
                <button key={f.kind} role="menuitem" onClick={() => { onChange({ ...value, [f.kind]: "" }); setMenu(false); }} className="block w-full rounded-md px-2.5 py-1.5 text-start text-sm text-ink hover:bg-surface-hover">
                  {L(ar, f.en, f.ar)}
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function matches(p: PickerProduct, q: string, by: SearchBy): boolean {
  const s = q.trim().toLowerCase();
  if (!s) return true;
  const title = p.title.toLowerCase().includes(s);
  const id = p.id.toLowerCase() === s || p.variants.some((v) => v.id.toLowerCase() === s);
  const barcode = p.variants.some((v) => v.barcode.toLowerCase().includes(s));
  const sku = p.variants.some((v) => v.sku.toLowerCase().includes(s));
  switch (by) {
    case "title":
      return title;
    case "id":
      return id;
    case "barcode":
      return barcode;
    case "sku":
      return sku;
    default:
      return title || id || barcode || sku;
  }
}

/**
 * Choose products. `max` is how many the section can hold in all; `taken` are
 * the ones it already has (shown ticked and counted). Returns only new picks.
 */
export function ProductPicker({
  ar,
  max,
  taken = [],
  title,
  onPick,
  onClose,
}: {
  ar: boolean;
  max: number;
  taken?: string[];
  title?: string;
  onPick: (p: PickerProduct[]) => void;
  onClose: () => void;
}) {
  const [list, setList] = useState<PickerProduct[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [by, setBy] = useState<SearchBy>("all");
  const [picked, setPicked] = useState<string[]>([]);
  const [filters, setFilters] = useState<Partial<Record<FilterKind, string>>>({});
  useEffect(() => {
    pickerProductsAction().then((r) => (r.ok ? setList(r.data) : setErr(r.error)));
  }, []);
  const shown = useMemo(
    () =>
      (list ?? []).filter(
        (p) => matches(p, q, by) && (Object.entries(filters) as [FilterKind, string][]).every(([k, v]) => !v || filterValues(p, k).includes(v)),
      ),
    [list, q, by, filters],
  );
  const count = taken.length + picked.length;
  const single = max === 1;
  const toggle = (id: string) =>
    setPicked((s) => (s.includes(id) ? s.filter((x) => x !== id) : single ? [id] : count >= max ? s : [...s, id]));
  return (
    <Modal
      title={title ?? (single ? L(ar, "Select product", "اختيار منتج") : L(ar, "Add products", "إضافة منتجات"))}
      onClose={onClose}
      footer={
        <div className="flex items-center gap-2 border-t border-line px-5 py-3">
          <span className="flex-1 text-sm text-ink-muted">{L(ar, `${single ? picked.length : count}/${max} selected`, `${single ? picked.length : count}/${max} متختار`)}</span>
          <button onClick={onClose} className="h-9 rounded-full bg-surface-page px-4 text-sm font-medium text-ink hover:bg-surface-hover">{L(ar, "Cancel", "إلغاء")}</button>
          <button
            disabled={picked.length === 0}
            onClick={() => onPick(picked.map((id) => (list ?? []).find((p) => p.id === id)).filter((p): p is PickerProduct => Boolean(p)))}
            className="h-9 rounded-full bg-black px-4 text-sm font-semibold text-white disabled:opacity-40"
          >
            {single ? L(ar, "Select", "اختيار") : L(ar, "Add", "إضافة")}
          </button>
        </div>
      }
    >
      <div className="flex gap-2 border-b border-line p-3">
        <div className="relative flex-1">
          <IcSearch className="pointer-events-none absolute start-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-soft" />
          <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder={L(ar, "Search products", "ابحث عن منتج")} className={`${inputCls} ps-8`} />
        </div>
        <label className="flex shrink-0 items-center gap-1.5 text-xs text-ink-muted">
          {L(ar, "Search by", "البحث بـ")}
          <select value={by} onChange={(e) => setBy(e.target.value as SearchBy)} className="h-9 rounded-lg border border-line bg-surface px-2 text-sm text-ink" aria-label={L(ar, "Search by", "البحث بـ")}>
            <option value="all">{L(ar, "All", "الكل")}</option>
            <option value="title">{L(ar, "Product title", "اسم المنتج")}</option>
            <option value="id">{L(ar, "Product ID", "رقم المنتج")}</option>
            <option value="barcode">{L(ar, "Barcode", "الباركود")}</option>
            <option value="sku">SKU</option>
          </select>
        </label>
      </div>
      {list && <PickerFilters ar={ar} list={list} value={filters} onChange={setFilters} />}
      <div className="min-h-[12rem] flex-1 overflow-y-auto">
        {err ? (
          <p className="p-6 text-center text-sm text-rose-600">{err}</p>
        ) : !list ? (
          <p className="p-6 text-center text-sm text-ink-soft">{L(ar, "Loading…", "جاري التحميل…")}</p>
        ) : shown.length === 0 ? (
          <p className="p-6 text-center text-sm text-ink-soft">{L(ar, "No results found", "مفيش نتايج")}</p>
        ) : (
          shown.map((p) => {
            const already = taken.includes(p.id);
            const on = already || picked.includes(p.id);
            const full = !on && !single && count >= max;
            return (
              <label key={p.id} className={`flex items-center gap-3 border-b border-line px-5 py-2.5 ${already || full ? "cursor-not-allowed opacity-60" : "cursor-pointer hover:bg-surface-hover"}`}>
                <input type={single ? "radio" : "checkbox"} checked={on} disabled={already || full} onChange={() => toggle(p.id)} className="h-4 w-4 accent-black" />
                <Thumb src={p.image} />
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-2">
                    <span className="truncate text-sm text-ink">{p.title}</span>
                    <StatusBadge status={p.status} ar={ar} />
                  </span>
                  {p.availability !== "available" && p.status === "active" && (
                    <span className="text-xs text-amber-700">{p.availability === "partial" ? L(ar, "Some variants sold out", "بعض المقاسات خلصت") : L(ar, "Sold out", "خلص من المخزون")}</span>
                  )}
                </span>
                <span className="text-xs text-ink-soft">{p.price != null ? `${p.price} EGP` : ""}</span>
              </label>
            );
          })
        )}
      </div>
    </Modal>
  );
}

/** Choose up to `max` collections in all (`taken` are already in the section). */
export function CollectionsPicker({ ar, max, taken = [], onPick, onClose }: { ar: boolean; max: number; taken?: string[]; onPick: (c: PickerCollection[]) => void; onClose: () => void }) {
  const [list, setList] = useState<PickerCollection[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [picked, setPicked] = useState<string[]>([]);
  useEffect(() => {
    pickerCollectionsAction().then((r) => (r.ok ? setList(r.data) : setErr(r.error)));
  }, []);
  const shown = (list ?? []).filter((c) => !q || c.title.toLowerCase().includes(q.toLowerCase()));
  const count = taken.length + picked.length;
  const toggle = (id: string) => setPicked((s) => (s.includes(id) ? s.filter((x) => x !== id) : count >= max ? s : [...s, id]));
  return (
    <Modal
      title={L(ar, "Select collections", "اختيار مجموعات")}
      onClose={onClose}
      footer={
        <div className="flex items-center gap-2 border-t border-line px-5 py-3">
          <span className="flex-1 text-sm text-ink-muted">{L(ar, `${count}/${max} selected`, `${count}/${max} متختار`)}</span>
          <button onClick={onClose} className="h-9 rounded-full bg-surface-page px-4 text-sm font-medium text-ink hover:bg-surface-hover">{L(ar, "Cancel", "إلغاء")}</button>
          <button
            disabled={picked.length === 0}
            onClick={() => onPick(picked.map((id) => (list ?? []).find((c) => c.id === id)).filter((c): c is PickerCollection => Boolean(c)))}
            className="h-9 rounded-full bg-black px-4 text-sm font-semibold text-white disabled:opacity-40"
          >
            {L(ar, "Add", "إضافة")}
          </button>
        </div>
      }
    >
      <div className="border-b border-line p-3">
        <div className="relative">
          <IcSearch className="pointer-events-none absolute start-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-soft" />
          <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder={L(ar, "Search collections", "ابحث عن مجموعة")} className={`${inputCls} ps-8`} />
        </div>
      </div>
      <div className="min-h-[12rem] flex-1 overflow-y-auto">
        {err ? (
          <p className="p-6 text-center text-sm text-rose-600">{err}</p>
        ) : !list ? (
          <p className="p-6 text-center text-sm text-ink-soft">{L(ar, "Loading…", "جاري التحميل…")}</p>
        ) : shown.length === 0 ? (
          <div className="p-6 text-center text-sm text-ink-soft">
            {L(ar, "No results found", "مفيش نتايج")}{" "}
            <a href="/collections" target="_blank" className="text-brand-600 hover:underline">{L(ar, "Create a collection", "اعملي مجموعة")}</a>
          </div>
        ) : (
          shown.map((c) => {
            const already = taken.includes(c.id);
            const on = already || picked.includes(c.id);
            const full = !on && count >= max;
            return (
              <label key={c.id} className={`flex items-center gap-3 border-b border-line px-5 py-2.5 ${already || full ? "cursor-not-allowed opacity-60" : "cursor-pointer hover:bg-surface-hover"}`}>
                <input type="checkbox" checked={on} disabled={already || full} onChange={() => toggle(c.id)} className="h-4 w-4 accent-black" />
                <Thumb src={c.image} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm text-ink">{c.title}</span>
                  <span className="text-xs text-ink-soft">
                    {L(ar, `${c.count} product${c.count === 1 ? "" : "s"}`, `${c.count} منتج`)}
                    {!c.published && <span className="ms-2 text-amber-600">{L(ar, "Hidden from the store", "مخفية من المتجر")}</span>}
                  </span>
                </span>
              </label>
            );
          })
        )}
      </div>
    </Modal>
  );
}

/** Choose one code discount. */
export function DiscountPicker({ ar, current, onPick, onClose }: { ar: boolean; current?: string; onPick: (d: Discount) => void; onClose: () => void }) {
  const [list, setList] = useState<Discount[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [q, setQ] = useState("");
  useEffect(() => {
    listDiscounts().then((r) => (r.ok ? setList(r.data.filter((d) => d.method === "code" && d.code)) : setErr(r.error)));
  }, []);
  const shown = (list ?? []).filter((d) => !q || `${d.code} ${d.title}`.toLowerCase().includes(q.toLowerCase()));
  return (
    <Modal title={L(ar, "Select discount", "اختيار خصم")} onClose={onClose}>
      <div className="border-b border-line p-3">
        <div className="relative">
          <IcSearch className="pointer-events-none absolute start-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-soft" />
          <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder={L(ar, "Search discounts", "ابحث عن خصم")} className={`${inputCls} ps-8`} />
        </div>
      </div>
      <div className="min-h-[12rem] flex-1 overflow-y-auto">
        {err ? (
          <p className="p-6 text-center text-sm text-rose-600">{err}</p>
        ) : !list ? (
          <p className="p-6 text-center text-sm text-ink-soft">{L(ar, "Loading…", "جاري التحميل…")}</p>
        ) : shown.length === 0 ? (
          <div className="p-6 text-center text-sm text-ink-soft">
            {L(ar, "No results found", "مفيش نتايج")}{" "}
            <a href="/discounts" target="_blank" className="text-brand-600 hover:underline">{L(ar, "Create a discount", "اعملي خصم")}</a>
          </div>
        ) : (
          shown.map((d) => {
            const live = discountLive(d);
            return (
              <button
                key={d.id}
                onClick={() => live && onPick(d)}
                disabled={!live}
                className={`flex w-full items-center gap-3 border-b border-line px-5 py-2.5 text-start ${live ? "hover:bg-surface-hover" : "cursor-not-allowed opacity-60"} ${current === d.id ? "bg-surface-hover" : ""}`}
              >
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-mono text-sm font-semibold text-ink">{d.code}</span>
                  <span className="block truncate text-xs text-ink-soft">{discountTitle(d)}</span>
                </span>
                {!live && <span className="rounded-full bg-surface-page px-2 py-0.5 text-[11px] text-ink-muted">{d.status === "draft" ? L(ar, "Draft", "مسودة") : L(ar, "Not active", "مش شغال")}</span>}
                {current === d.id && <span className="text-sm">✓</span>}
              </button>
            );
          })
        )}
      </div>
    </Modal>
  );
}

/** Shopify's "Select gift card" page in the panel: the gift card products, with Done. */
export function GiftCardPanel({ ar, current, onPick, onDone }: { ar: boolean; current?: string; onPick: (p: PickerProduct) => void; onDone: () => void }) {
  const [list, setList] = useState<PickerProduct[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [q, setQ] = useState("");
  useEffect(() => {
    giftCardProductsAction().then((r) => (r.ok ? setList(r.data) : setErr(r.error)));
  }, []);
  const shown = (list ?? []).filter((p) => !q || p.title.toLowerCase().includes(q.toLowerCase()));
  return (
    <div>
      <div className="flex items-center gap-2 border-b border-line px-3 py-4">
        <button onClick={onDone} aria-label={L(ar, "Back", "رجوع")} className="btn-ghost h-8 w-8 p-0 text-ink">
          <IcChevron className="h-4 w-4 rotate-180 rtl:rotate-0" />
        </button>
        <h2 className="min-w-0 flex-1 truncate text-[15px] font-semibold text-ink">{L(ar, "Select gift card", "اختيار كارت هدية")}</h2>
        <button onClick={onDone} className="h-8 rounded-full bg-black px-3 text-sm font-semibold text-white">{L(ar, "Done", "تم")}</button>
      </div>
      <div className="border-b border-line p-3">
        <div className="relative">
          <IcSearch className="pointer-events-none absolute start-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-soft" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={L(ar, "Search gift cards", "ابحث عن كارت هدية")} className={`${inputCls} ps-8`} />
        </div>
      </div>
      {err ? (
        <p className="p-6 text-center text-sm text-rose-600">{err}</p>
      ) : !list ? (
        <p className="p-6 text-center text-sm text-ink-soft">{L(ar, "Loading…", "جاري التحميل…")}</p>
      ) : shown.length === 0 ? (
        <div className="space-y-2 p-6 text-center">
          <p className="text-sm font-medium text-ink">{L(ar, "No results found", "مفيش نتايج")}</p>
          <p className="text-xs text-ink-soft">{L(ar, "Gift cards are products whose type is “Gift card”.", "كروت الهدايا هي منتجات نوعها «Gift card».")}</p>
          <a href="/products" target="_blank" className="inline-block text-sm font-medium text-brand-600 hover:underline">{L(ar, "Create a gift card", "اعملي كارت هدية")}</a>
        </div>
      ) : (
        shown.map((p) => (
          <label key={p.id} className="flex cursor-pointer items-center gap-3 border-b border-line px-5 py-2.5 hover:bg-surface-hover">
            <input type="radio" name="giftcard" checked={current === p.id} onChange={() => onPick(p)} className="h-4 w-4 accent-black" />
            <Thumb src={p.image} />
            <span className="flex min-w-0 flex-1 items-center gap-2">
              <span className="truncate text-sm text-ink">{p.title}</span>
              <StatusBadge status={p.status} ar={ar} />
            </span>
            <span className="text-xs text-ink-soft">{p.price != null ? `${p.price} EGP` : ""}</span>
          </label>
        ))
      )}
    </div>
  );
}
