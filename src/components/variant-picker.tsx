"use client";

import { useEffect, useMemo, useState } from "react";
import { useI18n, egp, num } from "@/lib/i18n";
import { listInventory } from "@/app/(admin)/inventory/actions";
import { totalAvailable, stockStatus, type InventoryItem } from "@/lib/inventory";
import { IcX, IcImage, IcSearch } from "@/components/icons";

/**
 * Pick a variant out of the catalogue.
 *
 * Shared on purpose: a draft order needs it, and so will anything else that
 * adds a line to something - the order editor's "add a product", a return, a
 * manual stock movement. It shows LIVE availability beside each row, because
 * the question being asked is always "can I sell this today", and a picker
 * that answers only "does this exist" sends somebody to promise a customer
 * something that is out of stock.
 *
 * It reads the whole inventory through listInventory, which is cached and is
 * the same call the products page makes, rather than adding a search endpoint
 * for one screen. 4,400 variants filter instantly in the browser; a shop with
 * ten times that should get a server-side search, and this is where it would
 * go.
 */

export type PickedVariant = {
  itemId: string;
  productName: string;
  variantTitle: string | null;
  sku: string | null;
  imageUrl: string | null;
  /** The catalogue price, which the caller may then override. */
  price: number;
  available: number;
  tracked: boolean;
};

export function VariantPicker({
  onPick,
  onClose,
  /** Ids already on the draft, shown as "added" rather than hidden. */
  alreadyPicked = [],
}: {
  onPick: (v: PickedVariant) => void;
  onClose: () => void;
  alreadyPicked?: string[];
}) {
  const { lang } = useI18n();
  const ar = lang === "ar";

  const [items, setItems] = useState<InventoryItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [onlyInStock, setOnlyInStock] = useState(false);

  useEffect(() => {
    listInventory()
      .then((res) => (res.ok ? setItems(res.data) : setError(res.error)))
      .catch((e) => setError((e as Error).message));
  }, []);

  const shown = useMemo(() => {
    if (!items) return [];
    const needle = q.trim().toLowerCase();
    const matches = items.filter((i) => {
      if (onlyInStock && i.tracked && totalAvailable(i) <= 0) return false;
      if (!needle) return true;
      return (
        i.productName.toLowerCase().includes(needle) ||
        (i.variantTitle ?? "").toLowerCase().includes(needle) ||
        (i.sku ?? "").toLowerCase().includes(needle)
      );
    });
    // A long list is not a search result. Without a needle this is the newest
    // first, which is what somebody adding a line usually wants.
    return matches.slice(0, needle ? 60 : 40);
  }, [items, q, onlyInStock]);

  const picked = new Set(alreadyPicked);

  return (
    <div
      className="fixed inset-0 z-[70] flex items-start justify-center bg-ink/40 p-4 pt-[8vh]"
      onClick={onClose}
      dir={ar ? "rtl" : "ltr"}
    >
      <div
        className="flex max-h-[80vh] w-full max-w-2xl flex-col rounded-2xl bg-surface shadow-pop"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-3 border-b border-line px-4 py-3">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-line bg-surface-page text-ink-soft">
            <IcSearch className="h-4 w-4" />
          </span>
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder={ar ? "اسم المنتج أو الكود" : "Product name or SKU"}
            className="inp border-0 bg-transparent px-0 focus:ring-0"
            autoFocus
          />
          <button onClick={onClose} className="btn-ghost h-8 w-8 shrink-0 p-0">
            <IcX className="h-4 w-4" />
          </button>
        </div>

        <label className="flex items-center gap-2 border-b border-line px-4 py-2 text-xs text-ink-soft">
          <input
            type="checkbox"
            checked={onlyInStock}
            onChange={(e) => setOnlyInStock(e.target.checked)}
            className="h-3.5 w-3.5 accent-[var(--brand)]"
          />
          {ar ? "المتاح فقط" : "In stock only"}
        </label>

        <div className="min-h-0 flex-1 overflow-y-auto">
          {error && <p className="p-4 text-sm text-rose-600">{error}</p>}
          {!items && !error && (
            <p className="p-4 text-sm text-ink-soft">{ar ? "جاري التحميل…" : "Loading…"}</p>
          )}
          {items && shown.length === 0 && (
            <p className="p-4 text-sm text-ink-soft">{ar ? "لا نتائج" : "Nothing matches"}</p>
          )}
          <ul className="divide-y divide-line">
            {shown.map((i) => {
              const avail = totalAvailable(i);
              const status = i.tracked ? stockStatus(avail) : "in_stock";
              const already = picked.has(i.id);
              // A tracked item with nothing left cannot be sold: shown, but not pickable.
              const soldOut = i.tracked && avail <= 0;
              return (
                <li key={i.id}>
                  <button
                    type="button"
                    disabled={already || soldOut}
                    onClick={() =>
                      onPick({
                        itemId: i.id,
                        productName: i.productName,
                        variantTitle: i.variantTitle,
                        sku: i.sku,
                        imageUrl: i.imageUrl,
                        price: i.price ?? 0,
                        available: avail,
                        tracked: i.tracked,
                      })
                    }
                    className="flex w-full items-center gap-3 px-4 py-2.5 text-start transition-colors hover:bg-surface-page disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <span className="flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-line bg-surface-page">
                      {i.imageUrl ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img src={i.imageUrl} alt="" className="h-full w-full object-cover" />
                      ) : (
                        <IcImage className="h-4 w-4 text-ink-soft" />
                      )}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium text-ink">
                        {i.productName}
                      </span>
                      <span className="block truncate text-xs text-ink-soft">
                        {[i.variantTitle, i.sku].filter(Boolean).join(" · ") || "—"}
                      </span>
                    </span>
                    <span className="shrink-0 text-end">
                      <span className="block text-sm font-semibold text-ink">
                        {egp(i.price ?? 0, lang)}
                      </span>
                      <span
                        className={`block text-xs ${
                          !i.tracked
                            ? "text-ink-soft"
                            : status === "out_stock"
                              ? "text-rose-600"
                              : status === "low_stock"
                                ? "text-amber-600"
                                : "text-emerald-600"
                        }`}
                      >
                        {already
                          ? ar
                            ? "مضاف"
                            : "added"
                          : !i.tracked
                            ? ar
                              ? "غير متتبع"
                              : "untracked"
                            : soldOut
                              ? ar
                                ? "نفد المخزون"
                                : "out of stock"
                              : `${num(avail, lang)} ${ar ? "متاح" : "available"}`}
                      </span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      </div>
    </div>
  );
}
