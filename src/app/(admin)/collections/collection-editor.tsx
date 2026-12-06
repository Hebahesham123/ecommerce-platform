"use client";

import { useEffect, useMemo, useState } from "react";
import { useI18n, egp, num } from "@/lib/i18n";
import {
  collectionHandle,
  describeConditions,
  matchesCollection,
  needsNoValue,
  PRODUCT_SORTS,
  RELATION_LABELS,
  relationsFor,
  RULE_COLUMNS,
  ruleTypeKey,
  sortProducts,
  tagCounts,
  type Collection,
  type CollectionRule,
  type CollectionRuleType,
  type MatchableVariant,
  type ProductSort,
  type RuleColumn,
} from "@/lib/collections";
import { type InventoryItem, totalAvailable } from "@/lib/inventory";
import { saveCollection } from "./actions";
import {
  Checkbox,
  SearchInput,
  Pagination,
  usePagination,
} from "@/components/dashboard-ui";
import { IcX, IcImage, IcSearch, IcTrash, IcPlus } from "@/components/icons";
import { AiGenerateButton } from "@/components/ai-generate-button";
import { aiCopy } from "@/app/(admin)/ai/actions";

/** A pickable product: the inventory items that share one product_name. */
export type PickerProduct = {
  productName: string;
  /** Same as productName; the field the collection matcher reads. */
  title: string;
  itemId: string;
  image: string | null;
  category: string | null;
  productType: string | null;
  vendor: string | null;
  tags: string[];
  status: string;
  variants: number;
  /** Per variant, for price / compare-at / stock / variant-title conditions. */
  variantInfo: MatchableVariant[];
  available: number;
  price: number | null;
  createdAt: string;
};

export function groupPickerProducts(items: InventoryItem[]): PickerProduct[] {
  const map = new Map<string, InventoryItem[]>();
  for (const it of items) {
    const key = it.productName.trim();
    if (!key) continue;
    if (!map.has(key)) map.set(key, []);
    map.get(key)!.push(it);
  }
  const out: PickerProduct[] = [];
  for (const [productName, group] of map) {
    const prices = group.map((g) => g.price).filter((p): p is number => p != null);
    const withImg = group.find((g) => g.imageUrl) ?? group[0];
    out.push({
      productName,
      title: productName,
      itemId: group[0].id,
      image: withImg.imageUrl,
      // Product-level facts from the first variant that has one, as the shop reads them.
      category: group.map((g) => g.category).find(Boolean) ?? null,
      // The type the shop shows: its own, else the category (storefront-data).
      productType: group.map((g) => g.productType).find(Boolean) ?? group.map((g) => g.category).find(Boolean) ?? null,
      vendor: group.map((g) => g.vendor).find(Boolean) ?? null,
      tags: [...new Set(group.flatMap((g) => g.tags))],
      status: group[0].status,
      variants: group.length,
      variantInfo: group.map((g) => ({
        title: g.variantTitle,
        price: g.price,
        compareAt: g.compareAtPrice,
        inventory: g.tracked ? totalAvailable(g) : null,
      })),
      available: group.reduce((s, g) => s + totalAvailable(g), 0),
      price: prices.length ? Math.min(...prices) : null,
      createdAt: group.map((g) => g.createdAt).sort()[0] ?? "",
    });
  }
  return out.sort((a, b) => a.productName.localeCompare(b.productName));
}

const TYPES: CollectionRuleType[] = ["smart", "manual"];

/** A picker product as the collection matcher reads it. */
export function matchable(p: PickerProduct) {
  return { ...p, variants: p.variantInfo };
}

export function CollectionEditor({
  collection,
  catalog,
  onClose,
  onSaved,
}: {
  collection: Collection;
  catalog: PickerProduct[];
  onClose: () => void;
  onSaved: (c: Collection) => void;
}) {
  const { t, lang } = useI18n();
  const ar = lang === "ar";
  const isNew = !collection.id;

  const [title, setTitle] = useState(collection.title);
  const [handle, setHandle] = useState(collection.handle);
  const [handleEdited, setHandleEdited] = useState(Boolean(collection.handle));
  const [description, setDescription] = useState(collection.description ?? "");
  const [imageUrl, setImageUrl] = useState(collection.imageUrl ?? "");
  const [isPublished, setIsPublished] = useState(collection.isPublished);
  const [ruleType, setRuleType] = useState<CollectionRuleType>(
    collection.ruleType === "manual" ? "manual" : "smart",
  );
  const [rules, setRules] = useState<CollectionRule[]>(
    collection.rules.length ? collection.rules : [{ column: "tag", relation: "equals", condition: "" }],
  );
  const [disjunctive, setDisjunctive] = useState(collection.disjunctive);
  const [productsSort, setProductsSort] = useState<ProductSort>(collection.productsSort);
  const [picked, setPicked] = useState<string[]>(
    collection.products.map((p) => p.productName),
  );
  const [q, setQ] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** Feedback after pulling a tag's products in. */
  const [justAdded, setJustAdded] = useState<{ tag: string; count: number } | null>(null);

  // Keep the handle in step with the title until the user edits it by hand.
  useEffect(() => {
    if (!handleEdited) setHandle(collectionHandle(title));
  }, [title, handleEdited]);

  const byName = useMemo(
    () => new Map(catalog.map((p) => [p.productName, p])),
    [catalog],
  );

  /** Suggestions for a condition's value, taken from the real catalog. */
  const suggestions = useMemo(() => {
    const by: Partial<Record<RuleColumn, string[]>> = {};
    const add = (k: RuleColumn, v: string | null | undefined) => {
      const t = (v ?? "").trim();
      if (!t) return;
      (by[k] ??= []).push(t);
    };
    for (const p of catalog) {
      add("type", p.productType);
      add("category", p.category);
      add("vendor", p.vendor);
      for (const tg of p.tags) add("tag", tg);
      for (const v of p.variantInfo) add("variant_title", v.title);
    }
    const out: Partial<Record<RuleColumn, string[]>> = {};
    for (const [k, list] of Object.entries(by)) out[k as RuleColumn] = [...new Set(list)].sort();
    return out;
  }, [catalog]);

  /** Every tag with a product count, for the manual "add by tag" chips. */
  const tags = useMemo(() => tagCounts(catalog), [catalog]);

  /** The conditions that are complete enough to test. */
  const usable = useMemo(
    () => rules.filter((r) => needsNoValue(r.relation) || r.condition.trim()),
    [rules],
  );

  /** What the collection will actually contain once saved, in its order. */
  const preview = useMemo(() => {
    const members =
      ruleType === "manual"
        ? picked.map((n) => byName.get(n)).filter((p): p is PickerProduct => Boolean(p))
        : catalog.filter((p) =>
            matchesCollection(matchable(p), { ruleType: "smart", rules: usable, disjunctive }),
          );
    return sortProducts(members, productsSort, (p) => ({
      title: p.productName,
      price: p.price,
      createdAt: p.createdAt,
    }));
  }, [ruleType, usable, disjunctive, picked, byName, catalog, productsSort]);

  function setRule(i: number, patch: Partial<CollectionRule>) {
    setRules((cur) =>
      cur.map((r, j) => {
        if (j !== i) return r;
        const next = { ...r, ...patch };
        // A new field may not offer the old relation ("contains" on a tag).
        if (!relationsFor(next.column).includes(next.relation)) next.relation = relationsFor(next.column)[0];
        return next;
      }),
    );
  }

  /** Pull every product carrying a tag into the manual selection. */
  function addByTag(tag: string) {
    const matching = catalog
      .filter((p) => p.tags.some((t) => t.toLowerCase() === tag.toLowerCase()))
      .map((p) => p.productName);
    setPicked((cur) => {
      const added = matching.filter((n) => !cur.includes(n));
      setJustAdded(added.length ? { tag, count: added.length } : { tag, count: 0 });
      return [...cur, ...added];
    });
  }

  const shown = useMemo(() => {
    const needle = q.trim().toLowerCase();
    if (!needle) return catalog;
    return catalog.filter((p) =>
      `${p.productName} ${p.category ?? ""} ${p.vendor ?? ""} ${p.tags.join(" ")}`
        .toLowerCase()
        .includes(needle),
    );
  }, [catalog, q]);

  // The picker shows one page of the catalog at a time; "select all" below
  // still applies to every search match, not just the visible page.
  const pickerPg = usePagination(shown, { perPage: 20, resetKey: q });

  function toggle(productName: string) {
    setPicked((cur) =>
      cur.includes(productName)
        ? cur.filter((n) => n !== productName)
        : [...cur, productName],
    );
  }

  const allShownPicked = shown.length > 0 && shown.every((p) => picked.includes(p.productName));

  function toggleAllShown() {
    setPicked((cur) => {
      if (allShownPicked) {
        const drop = new Set(shown.map((p) => p.productName));
        return cur.filter((n) => !drop.has(n));
      }
      const add = shown.map((p) => p.productName).filter((n) => !cur.includes(n));
      return [...cur, ...add];
    });
  }

  async function onSave() {
    setSaving(true);
    setError(null);
    const res = await saveCollection({
      id: collection.id || undefined,
      title,
      handle,
      description,
      imageUrl,
      isPublished,
      sortOrder: collection.sortOrder,
      ruleType,
      rules: ruleType === "manual" ? [] : usable,
      disjunctive,
      productsSort,
      products: picked.map((name) => ({
        productName: name,
        itemId: byName.get(name)?.itemId ?? null,
      })),
    });
    setSaving(false);
    if (res.ok) onSaved(res.data);
    else {
      const msgs: Record<string, string> = {
        title_required: ar ? "الاسم مطلوب" : "A title is required",
        rule_value_required: ar ? "أضف شرطاً واحداً على الأقل" : "Add at least one condition",
        migration_missing: ar
          ? "شغّل الترحيل 0010_collections.sql في Supabase أولاً"
          : "Run migration 0010_collections.sql in Supabase first",
        not_configured: t("supabase_missing"),
      };
      setError(msgs[res.error] ?? res.error);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex bg-ink/50 backdrop-blur-sm">
      <div className="ms-auto flex h-full w-full max-w-3xl flex-col bg-surface shadow-pop">
        {/* Header */}
        <div className="flex items-center gap-3 border-b border-line px-5 py-4">
          <div className="min-w-0 flex-1">
            <h2 className="truncate text-lg font-bold text-ink">
              {isNew ? t("coll_new") : title || t("coll_edit")}
            </h2>
            <p className="text-xs text-ink-soft">
              {ar ? "يظهر في القالب على" : "Appears in the theme at"}{" "}
              <code className="rounded bg-surface-page px-1.5 py-0.5 font-mono text-[11px]">
                /shop/collections/{handle || "…"}
              </code>
            </p>
          </div>
          <button className="btn-ghost" onClick={onClose}>
            <IcX className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 space-y-5 overflow-y-auto p-5">
          {error && (
            <div className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm text-rose-700">
              {error}
            </div>
          )}

          {/* Basics */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field label={t("coll_title")}>
              <input
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder={ar ? "مثال: عروض الصيف" : "e.g. Summer sale"}
                className={inputCls}
              />
            </Field>
            <Field label={t("coll_handle")}>
              <input
                value={handle}
                onChange={(e) => {
                  setHandleEdited(true);
                  setHandle(collectionHandle(e.target.value));
                }}
                className={`${inputCls} font-mono text-xs`}
              />
            </Field>
          </div>

          <Field label={t("coll_description")}>
            <div className="space-y-1.5">
              <div className="flex justify-end">
                <AiGenerateButton
                  ar={ar}
                  disabled={!title.trim()}
                  disabledHint={ar ? "أدخل اسم المجموعة أولاً" : "Enter a collection title first"}
                  run={() =>
                    aiCopy({
                      kind: "collection",
                      title,
                      context:
                        ruleType === "manual"
                          ? preview.slice(0, 20).map((p) => p.productName).join(", ")
                          : describeConditions(usable, disjunctive, false),
                      lang: ar ? "ar" : "en",
                      instructions: ar
                        ? "اكتب وصفًا موجزًا وجذابًا للمجموعة في فقرة واحدة"
                        : "an engaging one-paragraph collection description",
                    })
                  }
                  onResult={(text) => setDescription(text)}
                />
              </div>
              <textarea
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                rows={2}
                className={`${inputCls} h-auto py-2`}
              />
            </div>
          </Field>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-[1fr_auto]">
            <Field label={t("coll_image")}>
              <div className="flex items-center gap-2">
                <span className="flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-surface-page text-ink-soft">
                  {imageUrl ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={imageUrl} alt="" className="h-full w-full object-cover" />
                  ) : (
                    <IcImage className="h-4 w-4" />
                  )}
                </span>
                <input
                  value={imageUrl}
                  onChange={(e) => setImageUrl(e.target.value)}
                  placeholder="https://…"
                  className={inputCls}
                />
              </div>
            </Field>
            <Field label={t("coll_visibility")}>
              <button
                onClick={() => setIsPublished((v) => !v)}
                className={`h-9 rounded-xl px-3 text-sm font-medium transition-colors ${
                  isPublished
                    ? "bg-emerald-50 text-emerald-700"
                    : "bg-slate-100 text-ink-muted"
                }`}
              >
                {isPublished ? t("coll_published") : t("coll_hidden")}
              </button>
            </Field>
          </div>

          {/* Collection type, as Shopify asks it */}
          <div>
            <div className="mb-1.5 text-xs font-medium text-ink-muted">{t("coll_type")}</div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {TYPES.map((r) => (
                <button
                  key={r}
                  onClick={() => {
                    setRuleType(r);
                    if (isNew) setProductsSort(r === "manual" ? "manual" : "best-selling");
                  }}
                  className={`rounded-xl border p-3 text-start transition-colors ${
                    ruleType === r ? "border-brand-600 bg-brand-50/60" : "border-line hover:bg-surface-hover"
                  }`}
                >
                  <span className="block text-sm font-semibold text-ink">{t(ruleTypeKey[r])}</span>
                  <span className="block text-xs text-ink-soft">
                    {r === "manual"
                      ? ar ? "تختار المنتجات واحداً واحداً." : "Add products to this collection one by one."
                      : ar ? "تُضاف المنتجات المطابقة للشروط تلقائياً، الحالية والجديدة." : "Existing and future products that match the conditions are added automatically."}
                  </span>
                </button>
              ))}
            </div>
          </div>

          {ruleType !== "manual" && (
            <div className="rounded-xl border border-line p-3">
              <div className="mb-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
                <span className="font-medium text-ink">{ar ? "الشروط" : "Conditions"}</span>
                <span className="text-ink-muted">{ar ? "يجب أن تطابق المنتجات:" : "Products must match:"}</span>
                <label className="inline-flex items-center gap-1.5 text-ink">
                  <input type="radio" checked={!disjunctive} onChange={() => setDisjunctive(false)} />
                  {ar ? "كل الشروط" : "all conditions"}
                </label>
                <label className="inline-flex items-center gap-1.5 text-ink">
                  <input type="radio" checked={disjunctive} onChange={() => setDisjunctive(true)} />
                  {ar ? "أي شرط" : "any condition"}
                </label>
              </div>

              <div className="space-y-2">
                {rules.map((r, i) => {
                  const list = suggestions[r.column] ?? [];
                  const numeric =
                    r.column === "variant_price" ||
                    r.column === "variant_compare_at_price" ||
                    r.column === "variant_inventory";
                  return (
                    <div key={i} className="grid grid-cols-1 gap-2 sm:grid-cols-[1fr_1fr_1fr_auto]">
                      <select
                        value={r.column}
                        onChange={(e) => setRule(i, { column: e.target.value as RuleColumn })}
                        className={inputCls}
                      >
                        {RULE_COLUMNS.map((c) => (
                          <option key={c.column} value={c.column}>{ar ? c.ar : c.en}</option>
                        ))}
                      </select>
                      <select
                        value={r.relation}
                        onChange={(e) => setRule(i, { relation: e.target.value as CollectionRule["relation"] })}
                        className={inputCls}
                      >
                        {relationsFor(r.column).map((rel) => (
                          <option key={rel} value={rel}>{RELATION_LABELS[rel][ar ? "ar" : "en"]}</option>
                        ))}
                      </select>
                      {needsNoValue(r.relation) ? (
                        <span />
                      ) : (
                        <span>
                          <input
                            value={r.condition}
                            onChange={(e) => setRule(i, { condition: e.target.value })}
                            type={numeric ? "number" : "text"}
                            list={list.length ? `cond-${i}` : undefined}
                            placeholder={numeric ? "0" : ar ? "القيمة" : "Value"}
                            className={inputCls}
                          />
                          {list.length > 0 && (
                            <datalist id={`cond-${i}`}>
                              {list.slice(0, 300).map((o) => (
                                <option key={o} value={o} />
                              ))}
                            </datalist>
                          )}
                        </span>
                      )}
                      <button
                        className="btn-ghost h-9 px-2 text-rose-500 disabled:opacity-40"
                        onClick={() => setRules((cur) => cur.filter((_, j) => j !== i))}
                        disabled={rules.length === 1}
                        title={ar ? "حذف الشرط" : "Remove condition"}
                      >
                        <IcTrash className="h-4 w-4" />
                      </button>
                    </div>
                  );
                })}
              </div>
              <button
                className="btn-outline mt-2 h-8 px-3 text-xs"
                onClick={() => setRules((cur) => [...cur, { column: "tag", relation: "equals", condition: "" }])}
              >
                <IcPlus className="h-3.5 w-3.5" /> {ar ? "إضافة شرط آخر" : "Add another condition"}
              </button>
            </div>
          )}

          <Field label={ar ? "ترتيب المنتجات" : "Sort products"}>
            <select
              value={productsSort}
              onChange={(e) => setProductsSort(e.target.value as ProductSort)}
              className={inputCls}
            >
              {PRODUCT_SORTS.map((o) => (
                <option key={o.value} value={o.value}>{ar ? o.ar : o.en}</option>
              ))}
            </select>
          </Field>

          {/* Fill the collection straight from a tag, then fine-tune by hand. */}
          {ruleType === "manual" && tags.length > 0 && (
            <div className="rounded-xl border border-line bg-surface-page p-2.5">
              <div className="mb-1.5 flex items-center gap-2">
                <span className="text-xs font-medium text-ink-muted">
                  {ar ? "أضف كل منتجات وسم" : "Add every product with a tag"}
                </span>
                {justAdded && (
                  <span
                    className={`badge text-[10px] ${
                      justAdded.count
                        ? "bg-emerald-50 text-emerald-700"
                        : "bg-slate-100 text-ink-muted"
                    }`}
                  >
                    {justAdded.count
                      ? ar
                        ? `أُضيف ${justAdded.count}`
                        : `added ${justAdded.count}`
                      : ar
                        ? "كلها مضافة"
                        : "already added"}
                  </span>
                )}
              </div>
              <div className="flex flex-wrap gap-1.5">
                {tags.map(({ tag, count }) => (
                  <button
                    key={tag}
                    onClick={() => addByTag(tag)}
                    className="badge bg-surface px-2.5 py-1 text-xs text-ink-muted transition-colors hover:bg-brand-50 hover:text-brand-700"
                    title={ar ? `أضف ${count} منتج` : `Add ${count} products`}
                  >
                    <IcPlus className="h-3 w-3" />
                    {tag}
                    <span className="text-ink-soft">{count}</span>
                  </button>
                ))}
              </div>
              <p className="mt-1.5 text-[11px] text-ink-soft">
                {ar
                  ? "تُضاف المنتجات للقائمة ويمكنك ترتيبها أو حذف أي منها. للتحديث التلقائي اختر «تلقائية»."
                  : "Products are copied into the list — reorder or remove any of them. For a collection that updates itself, choose Automated."}
              </p>
            </div>
          )}

          {/* Product picker */}
          {ruleType === "manual" ? (
            <div className="overflow-hidden rounded-xl border border-line">
              <div className="flex flex-wrap items-center gap-2 border-b border-line bg-surface-page p-2.5">
                <SearchInput
                  value={q}
                  onChange={setQ}
                  placeholder={ar ? "ابحث في المنتجات…" : "Search products…"}
                />
                <button className="btn-ghost h-9 px-3 text-xs" onClick={toggleAllShown}>
                  {allShownPicked ? t("coll_deselect_all") : t("coll_select_all")}
                </button>
                <span className="badge bg-brand-50 text-brand-700">
                  {num(picked.length, lang)} {t("coll_selected")}
                </span>
              </div>

              <div className="max-h-[320px] overflow-y-auto">
                {shown.length === 0 ? (
                  <div className="flex flex-col items-center gap-2 py-10 text-center text-sm text-ink-soft">
                    <IcSearch className="h-5 w-5" />
                    {catalog.length === 0
                      ? t("coll_no_products")
                      : ar
                        ? "لا توجد نتائج"
                        : "No results"}
                  </div>
                ) : (
                  pickerPg.items.map((p) => {
                    const on = picked.includes(p.productName);
                    return (
                      <button
                        key={p.productName}
                        onClick={() => toggle(p.productName)}
                        className={`flex w-full items-center gap-3 border-b border-line px-3 py-2.5 text-start transition-colors last:border-b-0 ${
                          on ? "bg-brand-50/50" : "hover:bg-surface-hover"
                        }`}
                      >
                        <Checkbox checked={on} onChange={() => toggle(p.productName)} />
                        <span className="flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-surface-page text-ink-soft">
                          {p.image ? (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img src={p.image} alt="" className="h-full w-full object-cover" />
                          ) : (
                            <IcImage className="h-4 w-4" />
                          )}
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-sm font-medium text-ink">
                            {p.productName}
                          </span>
                          <span className="block truncate text-xs text-ink-soft">
                            {[p.category, p.vendor].filter(Boolean).join(" · ") || "—"}
                            {p.variants > 1 && ` · ${num(p.variants, lang)} ${t("coll_variants")}`}
                          </span>
                        </span>
                        <span className="shrink-0 text-end">
                          <span className="block text-sm font-semibold text-ink">
                            {p.price != null ? egp(p.price, lang) : "—"}
                          </span>
                          <span className="block text-xs text-ink-soft">
                            {num(p.available, lang)} {t("coll_in_stock_short")}
                          </span>
                        </span>
                      </button>
                    );
                  })
                )}
              </div>

              <Pagination {...pickerPg} perPageOptions={[10, 20, 50]} />
            </div>
          ) : (
            <div className="rounded-xl border border-line bg-surface-page p-3">
              <div className="mb-2 text-xs font-medium text-ink-muted">
                {t("coll_preview")} · {num(preview.length, lang)}
              </div>
              {preview.length === 0 ? (
                <p className="py-4 text-center text-sm text-ink-soft">{t("coll_no_matches")}</p>
              ) : (
                <ul className="space-y-1">
                  {preview.slice(0, 12).map((p) => (
                    <li key={p.productName} className="truncate text-sm text-ink">
                      {p.productName}
                    </li>
                  ))}
                  {preview.length > 12 && (
                    <li className="text-xs text-ink-soft">
                      + {num(preview.length - 12, lang)}…
                    </li>
                  )}
                </ul>
              )}
            </div>
          )}

          {/* Chosen products, in the order the theme will show them */}
          {ruleType === "manual" && picked.length > 0 && (
            <div>
              <div className="mb-1.5 text-xs font-medium text-ink-muted">
                {t("coll_order_hint")}
              </div>
              <ul className="space-y-1">
                {picked.map((name, i) => (
                  <li
                    key={name}
                    className="flex items-center gap-2 rounded-lg bg-surface-page px-3 py-1.5 text-sm"
                  >
                    <span className="w-5 text-xs text-ink-soft">{i + 1}</span>
                    <span className="min-w-0 flex-1 truncate text-ink">{name}</span>
                    <button
                      className="text-ink-soft hover:text-ink"
                      onClick={() => setPicked((c) => move(c, i, i - 1))}
                      disabled={i === 0}
                      title={ar ? "لأعلى" : "Move up"}
                    >
                      ↑
                    </button>
                    <button
                      className="text-ink-soft hover:text-ink"
                      onClick={() => setPicked((c) => move(c, i, i + 1))}
                      disabled={i === picked.length - 1}
                      title={ar ? "لأسفل" : "Move down"}
                    >
                      ↓
                    </button>
                    <button
                      className="text-rose-500 hover:text-rose-700"
                      onClick={() => toggle(name)}
                    >
                      <IcTrash className="h-3.5 w-3.5" />
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center gap-2 border-t border-line px-5 py-3">
          <span className="text-xs text-ink-soft">
            {num(preview.length, lang)} {t("coll_products_in")}
          </span>
          <button className="btn-ghost ms-auto" onClick={onClose}>
            {t("cancel")}
          </button>
          <button
            className="btn-primary disabled:opacity-60"
            onClick={onSave}
            disabled={saving || !title.trim()}
          >
            {saving ? t("processing") : t("save")}
          </button>
        </div>
      </div>
    </div>
  );
}

const inputCls =
  "h-9 w-full rounded-xl border border-line bg-surface-page px-3 text-sm text-ink outline-none focus:border-brand-600 focus:bg-surface";

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1.5 block text-xs font-medium text-ink-muted">{label}</span>
      {children}
    </label>
  );
}

function move<T>(arr: T[], from: number, to: number): T[] {
  if (to < 0 || to >= arr.length) return arr;
  const next = [...arr];
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item);
  return next;
}
