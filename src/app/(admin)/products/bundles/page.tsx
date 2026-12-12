"use client";

import { useEffect, useMemo, useState } from "react";
import { useI18n, egp, num } from "@/lib/i18n";
import { PageHeader } from "@/components/page-header";
import { Card, Badge } from "@/components/ui";
import { IcPlus, IcTrash, IcX, IcEye } from "@/components/icons";
import type { InventoryItem } from "@/lib/inventory";
import { listInventory } from "../../inventory/actions";
import { deleteBundle, listBundles, saveBundle, type Bundle, type BundleInput } from "./actions";

/**
 * Products → Bundles: put several products together and sell them as one, at
 * a price of your choosing. Stock follows the pieces; at checkout the bundle
 * becomes its pieces, each with its share of the price.
 */

const ERR: Record<string, { ar: string; en: string }> = {
  title_required: { ar: "اكتبي اسم الباقة.", en: "Give the bundle a name." },
  price_required: { ar: "حددي سعر الباقة.", en: "Set the bundle price." },
  two_items_required: { ar: "الباقة تحتاج قطعتين على الأقل.", en: "A bundle needs at least two pieces." },
  component_not_found: { ar: "أحد المنتجات لم يعد موجوداً.", en: "One of the products no longer exists." },
  bundle_in_bundle: { ar: "لا يمكن وضع باقة داخل باقة.", en: "A bundle can't contain another bundle." },
  migration_missing: { ar: "قاعدة البيانات تحتاج تحديثاً (0091).", en: "The database needs an update (0091)." },
};

type Draft = {
  itemId: string | null;
  title: string;
  description: string;
  price: string;
  status: "active" | "draft";
  imageUrl: string | null;
  parts: { item: { id: string; name: string; variant: string | null; sku: string | null; image: string | null; price: number; available: number; tracked: boolean }; quantity: number }[];
};

const empty = (): Draft => ({ itemId: null, title: "", description: "", price: "", status: "active", imageUrl: null, parts: [] });

export default function BundlesPage() {
  const { lang } = useI18n();
  const ar = lang === "ar";
  const [bundles, setBundles] = useState<Bundle[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [stock, setStock] = useState<InventoryItem[] | null>(null);
  const [search, setSearch] = useState("");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);

  const load = () =>
    listBundles().then((r) => {
      if (r.ok) setBundles(r.data);
      else {
        setBundles([]);
        setError(r.error);
      }
    });
  useEffect(() => {
    load();
  }, []);

  const ensureStock = () => {
    if (!stock) listInventory().then((r) => r.ok && setStock(r.data));
  };
  const availableOf = (it: InventoryItem) => it.levels.reduce((a, l) => a + Math.max(0, l.available), 0);
  const bundleIds = useMemo(() => new Set((bundles ?? []).map((b) => b.itemId)), [bundles]);

  const results = useMemo(() => {
    if (!stock || !search.trim()) return [];
    const q = search.trim().toLowerCase();
    return stock
      .filter((it) => (it.status ?? "active") === "active" && !bundleIds.has(it.id) && it.id !== draft?.itemId)
      .filter((it) => it.productName.toLowerCase().includes(q) || (it.sku ?? "").toLowerCase().includes(q) || (it.variantTitle ?? "").toLowerCase().includes(q))
      .slice(0, 10);
  }, [stock, search, bundleIds, draft?.itemId]);

  function edit(b?: Bundle) {
    setNote(null);
    ensureStock();
    setDraft(
      b
        ? {
            itemId: b.itemId,
            title: b.title,
            description: b.description,
            price: String(b.price),
            status: b.status === "draft" ? "draft" : "active",
            imageUrl: b.imageUrl,
            parts: b.components.map((c) => ({
              item: { id: c.itemId, name: c.productName, variant: c.variantTitle, sku: c.sku, image: c.imageUrl, price: c.price, available: c.available, tracked: c.tracked },
              quantity: c.quantity,
            })),
          }
        : empty(),
    );
  }

  function add(it: InventoryItem) {
    setDraft((d) => {
      if (!d) return d;
      const found = d.parts.find((p) => p.item.id === it.id);
      const parts = found
        ? d.parts.map((p) => (p.item.id === it.id ? { ...p, quantity: p.quantity + 1 } : p))
        : [
            ...d.parts,
            {
              item: { id: it.id, name: it.productName, variant: it.variantTitle, sku: it.sku, image: it.imageUrl, price: it.price ?? 0, available: availableOf(it), tracked: it.tracked !== false },
              quantity: 1,
            },
          ];
      return { ...d, parts, imageUrl: d.imageUrl ?? it.imageUrl };
    });
    setSearch("");
  }

  const listTotal = draft ? draft.parts.reduce((a, p) => a + p.item.price * p.quantity, 0) : 0;
  const price = draft ? Number(draft.price) || 0 : 0;
  const saving = listTotal > 0 && price > 0 && price < listTotal ? Math.round(((listTotal - price) / listTotal) * 100) : 0;
  const sets = draft?.parts.length
    ? Math.min(...draft.parts.map((p) => (p.item.tracked ? Math.floor(p.item.available / p.quantity) : 999)))
    : 0;

  async function save() {
    if (!draft) return;
    setBusy(true);
    setNote(null);
    const input: BundleInput = {
      itemId: draft.itemId,
      title: draft.title,
      description: draft.description,
      price,
      status: draft.status,
      imageUrl: draft.imageUrl,
      components: draft.parts.map((p) => ({ itemId: p.item.id, quantity: p.quantity })),
    };
    const r = await saveBundle(input);
    setBusy(false);
    if (!r.ok) return setNote({ ok: false, text: ERR[r.error]?.[ar ? "ar" : "en"] ?? r.error });
    setDraft(null);
    await load();
    setNote({ ok: true, text: ar ? "تم حفظ الباقة وهي معروضة في المتجر." : "Bundle saved and live on the store." });
  }

  async function remove() {
    if (!draft?.itemId) return setDraft(null);
    if (!window.confirm(ar ? `حذف الباقة «${draft.title}»؟ المنتجات نفسها لن تتأثر.` : `Delete the bundle “${draft.title}”? The products themselves stay.`)) return;
    const r = await deleteBundle(draft.itemId);
    if (!r.ok) return setNote({ ok: false, text: r.error });
    setDraft(null);
    load();
  }

  const input = "w-full rounded-lg border border-line bg-surface px-3 py-2 text-sm outline-none focus:border-brand-600";

  return (
    <>
      <PageHeader
        title={ar ? "الباقات" : "Bundles"}
        subtitle={ar ? "اجمعي عدة منتجات في باقة واحدة بسعر خاص" : "Sell several products together as one, at your own price"}
        primary={{ label: ar ? "إنشاء باقة" : "Create bundle", onClick: () => edit(), icon: <IcPlus className="h-4 w-4" /> }}
      />

      {error === "migration_missing" && (
        <Card className="mb-4 border-amber-200 bg-amber-50 p-3 text-sm text-amber-800">{ERR.migration_missing[ar ? "ar" : "en"]}</Card>
      )}
      {note && !draft && <p className={`mb-3 text-sm ${note.ok ? "text-emerald-700" : "text-rose-600"}`}>{note.text}</p>}

      {draft && (
        <Card className="mb-4 p-4">
          <div className="mb-3 flex items-center justify-between">
            <h3 className="text-sm font-semibold text-ink">{draft.itemId ? (ar ? "تعديل الباقة" : "Edit bundle") : ar ? "باقة جديدة" : "New bundle"}</h3>
            <button onClick={() => setDraft(null)} className="btn-ghost h-8 w-8 p-0 text-ink-muted"><IcX className="h-4 w-4" /></button>
          </div>

          <div className="grid gap-4 lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
            <div className="space-y-3">
              <label className="block">
                <span className="mb-1 block text-xs font-medium text-ink-muted">{ar ? "اسم الباقة" : "Bundle name"}</span>
                <input value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.target.value })} placeholder={ar ? "مثال: طقم السهرة" : "e.g. Evening set"} className={input} />
              </label>

              <div>
                <div className="mb-1 text-xs font-medium text-ink-muted">{ar ? "المنتجات داخل الباقة" : "Products in the bundle"}</div>
                <div className="space-y-2">
                  {draft.parts.map((p) => (
                    <div key={p.item.id} className="flex items-center gap-3 rounded-lg bg-surface-page px-3 py-2">
                      <div className="h-10 w-10 shrink-0 overflow-hidden rounded-md border border-line bg-surface">
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        {p.item.image ? <img src={p.item.image} alt="" className="h-full w-full object-cover" /> : null}
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="line-clamp-1 text-sm text-ink">{p.item.name}</div>
                        <div className="text-xs text-ink-soft">
                          {p.item.variant ? `${p.item.variant} · ` : ""}
                          {egp(p.item.price, lang)} · {p.item.tracked ? (ar ? `متاح ${num(p.item.available, lang)}` : `${p.item.available} in stock`) : ar ? "غير متتبع" : "not tracked"}
                        </div>
                      </div>
                      <input
                        type="number"
                        min={1}
                        max={99}
                        value={p.quantity}
                        onChange={(e) => setDraft({ ...draft, parts: draft.parts.map((x) => (x.item.id === p.item.id ? { ...x, quantity: Math.max(1, Math.min(99, Number(e.target.value) || 1)) } : x)) })}
                        className="w-16 rounded-lg border border-line bg-surface px-2 py-1.5 text-center text-sm"
                      />
                      <button onClick={() => setDraft({ ...draft, parts: draft.parts.filter((x) => x.item.id !== p.item.id) })} className="text-rose-500" aria-label="Remove">
                        <IcX className="h-4 w-4" />
                      </button>
                    </div>
                  ))}
                </div>
                <input value={search} onFocus={ensureStock} onChange={(e) => setSearch(e.target.value)} placeholder={ar ? "ابحثي عن منتج لإضافته…" : "Search a product to add…"} className={`${input} mt-2`} />
                {search && (
                  <div className="mt-1 max-h-60 space-y-1 overflow-y-auto rounded-lg border border-line p-1">
                    {!stock ? (
                      <div className="px-2 py-2 text-sm text-ink-soft">…</div>
                    ) : results.length === 0 ? (
                      <div className="px-2 py-2 text-sm text-ink-soft">{ar ? "لا نتائج" : "No matches"}</div>
                    ) : (
                      results.map((it) => (
                        <button key={it.id} onClick={() => add(it)} className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-start hover:bg-surface-page">
                          <div className="h-8 w-8 shrink-0 overflow-hidden rounded border border-line bg-surface">
                            {/* eslint-disable-next-line @next/next/no-img-element */}
                            {it.imageUrl ? <img src={it.imageUrl} alt="" className="h-full w-full object-cover" /> : null}
                          </div>
                          <span className="min-w-0 flex-1 truncate text-sm text-ink">
                            {it.productName}
                            {it.variantTitle ? <span className="text-ink-soft"> · {it.variantTitle}</span> : null}
                          </span>
                          <span className="text-xs text-ink-muted">{egp(it.price ?? 0, lang)}</span>
                        </button>
                      ))
                    )}
                  </div>
                )}
              </div>

              <label className="block">
                <span className="mb-1 block text-xs font-medium text-ink-muted">{ar ? "الوصف (اختياري)" : "Description (optional)"}</span>
                <textarea
                  value={draft.description}
                  onChange={(e) => setDraft({ ...draft, description: e.target.value })}
                  rows={3}
                  placeholder={ar ? "يُكتب تلقائياً بمحتوى الباقة إن تركتِه فارغاً" : "Left empty, it lists what's inside"}
                  className={input}
                />
              </label>
            </div>

            <div className="space-y-3">
              <div>
                <div className="mb-1 text-xs font-medium text-ink-muted">{ar ? "صورة الباقة" : "Bundle picture"}</div>
                <div className="flex flex-wrap gap-2">
                  {[...new Set(draft.parts.map((p) => p.item.image).filter(Boolean) as string[])].map((img) => (
                    <button
                      key={img}
                      onClick={() => setDraft({ ...draft, imageUrl: img })}
                      className={`h-16 w-16 overflow-hidden rounded-lg border-2 ${draft.imageUrl === img ? "border-brand-600" : "border-line"}`}
                    >
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={img} alt="" className="h-full w-full object-cover" />
                    </button>
                  ))}
                </div>
                <input
                  value={draft.imageUrl ?? ""}
                  onChange={(e) => setDraft({ ...draft, imageUrl: e.target.value || null })}
                  placeholder={ar ? "أو الصقي رابط صورة" : "or paste a picture link"}
                  className={`${input} mt-2`}
                  dir="ltr"
                />
              </div>

              <label className="block">
                <span className="mb-1 block text-xs font-medium text-ink-muted">{ar ? "سعر الباقة (ج.م)" : "Bundle price (EGP)"}</span>
                <input type="number" min={0} value={draft.price} onChange={(e) => setDraft({ ...draft, price: e.target.value })} className={input} />
              </label>

              <div className="space-y-1 rounded-xl bg-surface-page px-3 py-2.5 text-sm">
                <div className="flex justify-between text-ink-muted"><span>{ar ? "سعر القطع منفصلة" : "Pieces bought separately"}</span><span>{egp(listTotal, lang)}</span></div>
                <div className="flex justify-between font-semibold text-ink"><span>{ar ? "سعر الباقة" : "Bundle price"}</span><span>{egp(price, lang)}</span></div>
                {saving > 0 && <div className="flex justify-between text-emerald-700"><span>{ar ? "توفير العميل" : "Customer saves"}</span><span>{egp(listTotal - price, lang)} ({saving}%)</span></div>}
                {price > listTotal && listTotal > 0 && <div className="text-xs text-amber-700">{ar ? "السعر أعلى من سعر القطع منفصلة." : "Higher than the pieces cost separately."}</div>}
                <div className="flex justify-between text-ink-muted"><span>{ar ? "متاح للبيع الآن" : "Sellable now"}</span><span>{num(sets, lang)} {ar ? "باقة" : "sets"}</span></div>
              </div>

              <label className="block">
                <span className="mb-1 block text-xs font-medium text-ink-muted">{ar ? "الحالة" : "Status"}</span>
                <select value={draft.status} onChange={(e) => setDraft({ ...draft, status: e.target.value as Draft["status"] })} className={input}>
                  <option value="active">{ar ? "نشطة (معروضة في المتجر)" : "Active (on the store)"}</option>
                  <option value="draft">{ar ? "مسودة (مخفية)" : "Draft (hidden)"}</option>
                </select>
              </label>
            </div>
          </div>

          {note && <p className={`mt-3 text-sm ${note.ok ? "text-emerald-700" : "text-rose-600"}`}>{note.text}</p>}
          <div className="mt-4 flex items-center justify-between border-t border-line pt-3">
            {draft.itemId ? (
              <button onClick={remove} className="btn-ghost h-9 gap-1 px-3 text-sm text-rose-600"><IcTrash className="h-4 w-4" /> {ar ? "حذف" : "Delete"}</button>
            ) : (
              <span />
            )}
            <div className="flex gap-2">
              <button onClick={() => setDraft(null)} className="btn-outline h-9 px-3 text-sm">{ar ? "إلغاء" : "Cancel"}</button>
              <button onClick={save} disabled={busy} className="btn-primary h-9 px-4 text-sm">{busy ? "…" : ar ? "حفظ الباقة" : "Save bundle"}</button>
            </div>
          </div>
        </Card>
      )}

      {bundles === null ? (
        <div className="card h-32 animate-pulse" />
      ) : bundles.length === 0 ? (
        !draft && (
          <Card className="flex flex-col items-center gap-3 py-16 text-center">
            <div className="font-semibold text-ink">{ar ? "لا توجد باقات بعد" : "No bundles yet"}</div>
            <p className="max-w-sm text-sm text-ink-soft">
              {ar ? "اجمعي منتجين أو أكثر في باقة بسعر خاص — مثل حقيبة مع محفظة، أو عطر مع لوشن." : "Put two or more products together at a special price — a bag with a wallet, a perfume with a lotion."}
            </p>
            <button onClick={() => edit()} className="btn-primary h-9 px-4 text-sm"><IcPlus className="h-4 w-4" /> {ar ? "إنشاء باقة" : "Create bundle"}</button>
          </Card>
        )
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {bundles.map((b) => (
            <Card key={b.itemId} className="overflow-hidden">
              <button onClick={() => edit(b)} className="block w-full text-start">
                <div className="flex gap-3 p-3">
                  <div className="h-16 w-16 shrink-0 overflow-hidden rounded-lg border border-line bg-surface-page">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    {b.imageUrl ? <img src={b.imageUrl} alt="" className="h-full w-full object-cover" /> : null}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="line-clamp-1 text-sm font-semibold text-ink">{b.title}</div>
                    <div className="mt-0.5 text-sm">
                      <span className="font-medium text-ink">{egp(b.price, lang)}</span>
                      {b.compareAt > b.price && <span className="ms-2 text-xs text-ink-soft line-through">{egp(b.compareAt, lang)}</span>}
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-1.5">
                      <Badge className={b.status === "active" ? "bg-emerald-50 text-emerald-700" : "bg-slate-100 text-slate-600"}>
                        {b.status === "active" ? (ar ? "نشطة" : "Active") : b.status === "draft" ? (ar ? "مسودة" : "Draft") : ar ? "مؤرشفة" : "Archived"}
                      </Badge>
                      <Badge className={b.sellable > 0 ? "bg-sky-50 text-sky-700" : "bg-rose-50 text-rose-700"}>
                        {b.sellable > 0 ? (ar ? `${num(b.sellable, lang)} متاح` : `${b.sellable} sellable`) : ar ? "نفدت" : "Sold out"}
                      </Badge>
                    </div>
                  </div>
                </div>
                <div className="flex gap-1.5 border-t border-line px-3 py-2">
                  {b.components.slice(0, 6).map((c) => (
                    <div key={c.itemId} className="relative h-9 w-9 overflow-hidden rounded-md border border-line bg-surface-page" title={`${c.quantity}× ${c.productName}`}>
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      {c.imageUrl ? <img src={c.imageUrl} alt="" className="h-full w-full object-cover" /> : null}
                      {c.quantity > 1 && <span className="absolute bottom-0 end-0 rounded-tl bg-black/60 px-1 text-[10px] text-white">×{c.quantity}</span>}
                    </div>
                  ))}
                </div>
              </button>
              {b.status === "active" && b.handle && (
                <a href={`/shop/products/${encodeURIComponent(b.handle)}`} target="_blank" rel="noopener noreferrer" className="flex items-center gap-1 border-t border-line px-3 py-2 text-xs text-brand-700 hover:underline">
                  <IcEye className="h-3.5 w-3.5" /> {ar ? "عرض في المتجر" : "View on store"}
                </a>
              )}
            </Card>
          ))}
        </div>
      )}
    </>
  );
}
