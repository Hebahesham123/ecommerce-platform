"use client";

import { ProductAnalyticsPanel } from "./product-analytics";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type Dispatch,
  type SetStateAction,
} from "react";
import { useI18n, egp, num } from "@/lib/i18n";
import {
  type InventoryItem,
  type Level,
  type Location,
  type ProductStatus,
  profit,
  margin,
  levelAt,
} from "@/lib/inventory";
import {
  createItems,
  updateItem,
  deleteItems,
  setLevel,
  setVariantImages,
  renameProduct,
} from "./actions";
import { ImagePicker } from "@/components/image-picker";
import { IcX, IcPlus, IcImage, IcTrash, IcLocation, IcUpload } from "@/components/icons";
import { AiGenerateButton } from "@/components/ai-generate-button";
import { aiProductCopy, aiTranslateProductCopy } from "@/app/(admin)/ai/actions";
import type { BilingualProductCopy, LocalizedProductCopy } from "@/lib/ai-content";
import { getProductSeo, saveProductSeo, getProductTranslations, saveProductTranslations } from "./seo-actions";
import { originalLangOf, type Locale, type ProductTranslations } from "@/lib/content-translations";

/** One language's text as the editor's tabs hold it. */
type LangText = { title: string; description: string; seoTitle: string; seoDescription: string };
const EMPTY_TEXT: LangText = { title: "", description: "", seoTitle: "", seoDescription: "" };
const sameText = (a: LangText, b: LangText) =>
  a.title === b.title && a.description === b.description && a.seoTitle === b.seoTitle && a.seoDescription === b.seoDescription;

type TFn = ReturnType<typeof useI18n>["t"];
type ProductOption = { name: string; values: string[] };
/** `compare` is the variant's own "before" price; empty means it takes the product's. */
type Override = { sku: string; price: string; compare: string; qty: string };
/** A variant being added to a product that already exists. */
type NewVariant = { key: string; title: string; sku: string; price: string; compare: string; qty: string };
/** Changes to another existing variant of the product, kept as typed. */
type VariantEdit = { title: string; sku: string; price: string; compare: string };

const MAX_OPTIONS = 3;

/** Cartesian product: [[S,M],[Red,Blue]] → [[S,Red],[S,Blue],[M,Red],[M,Blue]]. */
function cartesian(lists: string[][]): string[][] {
  return lists.reduce<string[][]>(
    (acc, list) => acc.flatMap((row) => list.map((v) => [...row, v])),
    [[]],
  );
}

function autoSku(name: string): string {
  const base = name
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, "-")
    .split("-")
    .filter(Boolean)
    .slice(0, 2)
    .join("-");
  const n = Math.floor(1000 + Math.random() * 9000);
  return `${base || "SKU"}-${n}`;
}

// =============================================================================
export function ProductEditor({
  item,
  locations,
  onClose,
  onSaved,
  siblings,
}: {
  item: InventoryItem;
  locations: Location[];
  onClose: () => void;
  onSaved: () => void;
  /**
   * Every variant of this product, when the editor was opened from a product
   * rather than from a single inventory row. The gallery is then the
   * product's, and each picture carries tick-boxes for the variants that show
   * it - a photo of one shade is uploaded once, not once per variant.
   */
  siblings?: InventoryItem[];
}) {
  const { t, lang } = useI18n();
  const ar = lang === "ar";
  const isNew = !item.id;
  const family = useMemo(
    () => (siblings ?? []).filter((s) => s.id),
    [siblings],
  );

  // The gallery belongs to the product, so it opens with every picture any of
  // its variants shows - the edited variant's own first, so the one the
  // merchant came to see is where they expect it.
  const [draft, setDraft] = useState<InventoryItem>(() => {
    if (family.length < 2) return item;
    const all: string[] = [...(item.images ?? [])];
    for (const s of family) for (const u of s.images ?? []) if (!all.includes(u)) all.push(u);
    return { ...item, images: all };
  });
  const [options, setOptions] = useState<ProductOption[]>([]);
  const [overrides, setOverrides] = useState<Record<string, Override>>({});
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  /** A second click (or Enter) while a save is running must not start another. */
  const savingRef = useRef(false);
  /**
   * Variants this editor has already inserted, by their key in the form (the
   * option combination, "single", or a new row's key), with the product the
   * database put them in. If a later step of Save fails, the next Save updates
   * these same rows instead of inserting the variants a second time.
   */
  const createdRef = useRef<{ ids: Record<string, string>; productId: string | null; name: string }>({
    ids: {},
    productId: null,
    name: "",
  });

  const defaultLoc = useMemo(
    () => locations.find((l) => l.isDefault) ?? locations[0],
    [locations],
  );

  const validOptions = options.filter(
    (o) => o.name.trim() && o.values.length > 0,
  );
  const combos: string[][] = validOptions.length
    ? cartesian(validOptions.map((o) => o.values))
    : [];
  const multiVariant = isNew && combos.length > 1;

  function set<K extends keyof InventoryItem>(k: K, v: InventoryItem[K]) {
    setDraft((d) => ({ ...d, [k]: v }));
  }

  // ---- Description & SEO -------------------------------------------------------
  const [seo, setSeo] = useState<{ seoTitle: string; seoDescription: string }>({ seoTitle: "", seoDescription: "" });
  const [seoLoaded, setSeoLoaded] = useState<{ seoTitle: string; seoDescription: string } | null>(null);
  useEffect(() => {
    if (!item.id) return;
    getProductSeo(item.id).then((r) => {
      if (r.ok) {
        setSeo(r.data);
        setSeoLoaded(r.data);
      }
    });
  }, [item.id]);

  // ---- Arabic / English tabs ---------------------------------------------------
  // The product's own name, description and SEO are its ORIGINAL text, in the
  // language it was written in; that language's tab edits them as before. The
  // other language's tab edits the stored translation (products.translations,
  // 0088), which the shop shows to shoppers browsing in that language.
  const [origLang] = useState<Locale>(() => originalLangOf(item.productName, item.description));
  const otherLang: Locale = origLang === "ar" ? "en" : "ar";
  const [langTab, setLangTab] = useState<Locale>(ar ? "ar" : "en");
  const [trAll, setTrAll] = useState<ProductTranslations>({});
  const [other, setOther] = useState<LangText>(EMPTY_TEXT);
  const [otherLoaded, setOtherLoaded] = useState<LangText>(EMPTY_TEXT);
  const [trMissing, setTrMissing] = useState(false);
  useEffect(() => {
    if (!item.id) return;
    getProductTranslations(item.id).then((r) => {
      if (!r.ok) {
        if (r.error === "migration_missing") setTrMissing(true);
        return;
      }
      setTrAll(r.data);
      const t = r.data[otherLang] ?? {};
      const loaded: LangText = {
        title: t.title ?? "",
        description: t.description ?? "",
        seoTitle: t.seo_title ?? "",
        seoDescription: t.seo_description ?? "",
      };
      setOther(loaded);
      setOtherLoaded(loaded);
    });
  }, [item.id, otherLang]);

  /** A tab's text: the original fields for the original language, the translation otherwise. */
  const textOf = (l: Locale): LangText =>
    l === origLang
      ? { title: draft.productName, description: draft.description ?? "", seoTitle: seo.seoTitle, seoDescription: seo.seoDescription }
      : other;
  /**
   * Write a tab. The original language's NAME is left alone: renaming a
   * product moves its address and every variant's name, which is a decision
   * for the name field at the top, not something a generate button does.
   */
  const putText = (l: Locale, v: Partial<LangText>, renameOriginal = false) => {
    if (l === origLang) {
      if (renameOriginal && v.title !== undefined) set("productName", v.title);
      if (v.description !== undefined) set("description", v.description);
      if (v.seoTitle !== undefined || v.seoDescription !== undefined)
        setSeo((x) => ({
          seoTitle: v.seoTitle ?? x.seoTitle,
          seoDescription: v.seoDescription ?? x.seoDescription,
        }));
    } else {
      setOther((x) => ({ ...x, ...v }));
    }
  };
  const fromCopy = (c: LocalizedProductCopy): LangText => ({
    title: c.title,
    description: c.description,
    seoTitle: c.seoTitle,
    seoDescription: c.seoDescription,
  });
  const hasAny = (t: LangText) => Boolean(t.description.trim() || t.seoTitle.trim() || t.seoDescription.trim());
  const langLabel = (l: Locale) => (l === "ar" ? "العربية" : "English");
  /** The options the AI is told about: the ones being created, or this product's variants. */
  const optionsText = isNew
    ? validOptions.map((o) => `${o.name}: ${o.values.join(", ")}`)
    : (() => {
        const titles = [...new Set(family.map((f) => (f.variantTitle ?? "").trim()).filter((x) => x && x !== "Default Title"))];
        return titles.length ? [`Variants: ${titles.join(", ")}`] : [];
      })();
  const aiInputs = [
    { label: ar ? "الاسم" : "Name", ok: Boolean(draft.productName.trim()), required: true },
    { label: ar ? "صورة" : "Photo", ok: draft.images.length > 0, required: true },
    { label: ar ? "السعر" : "Price", ok: draft.price != null, required: false },
    { label: ar ? "الماركة/المورّد" : "Brand / vendor", ok: Boolean(draft.vendor?.trim()), required: false },
    { label: ar ? "الفئة أو النوع" : "Category or type", ok: Boolean(draft.category?.trim() || draft.productType?.trim()), required: false },
    { label: ar ? "الوسوم" : "Tags", ok: (draft.tags ?? []).length > 0, required: false },
    { label: ar ? "التنويعات" : "Options", ok: optionsText.length > 0, required: false },
  ];
  const aiReady = aiInputs.filter((c) => c.required).every((c) => c.ok);

  // ---- variants of a product that already exists ----------------------------
  // The variants it has (the inventory page opens one without its family, so
  // the edited one stands alone there), the ones being added, the ones marked
  // for removal, and changes typed into the others. Nothing is written until
  // Save.
  const existing = useMemo(
    () => (isNew ? [] : family.length ? family : [item]),
    [isNew, family, item],
  );
  const [added, setAdded] = useState<NewVariant[]>([]);
  const [removed, setRemoved] = useState<string[]>([]);
  const [edits, setEdits] = useState<Record<string, VariantEdit>>({});
  const live = existing.filter((s) => !removed.includes(s.id));
  function editOf(s: InventoryItem): VariantEdit {
    return (
      edits[s.id] ?? {
        title: s.variantTitle ?? "",
        sku: s.sku ?? "",
        price: s.price != null ? String(s.price) : "",
        compare: s.compareAtPrice != null ? String(s.compareAtPrice) : "",
      }
    );
  }
  function setEdit(s: InventoryItem, patch: Partial<VariantEdit>) {
    setEdits((e) => ({ ...e, [s.id]: { ...editOf(s), ...patch } }));
  }
  /** The title a variant will have once saved. */
  function titleOf(s: InventoryItem): string {
    return (s.id === draft.id ? draft.variantTitle ?? "" : editOf(s).title).trim();
  }
  function addVariant() {
    const key = `new:${Date.now()}:${added.length}`;
    setAdded((a) => [...a, { key, title: "", sku: "", price: "", compare: "", qty: "" }]);
    // A new variant starts with every picture of the product ticked, so it is
    // never left without one; untick what it should not show.
    setAssigned((a) => {
      const next = { ...a };
      for (const u of draft.images) if (next[u]) next[u] = [...next[u], key];
      return next;
    });
  }
  function setAdd(key: string, patch: Partial<NewVariant>) {
    setAdded((a) => a.map((v) => (v.key === key ? { ...v, ...patch } : v)));
  }

  // ---- which variants show which picture ------------------------------------
  // Two shapes of the same question. A product being created has no variant
  // ids yet, so its combinations stand in for them; an existing product has
  // its variants, plus any being added. One variant means there is nothing to
  // ask.
  const existingTargets = [
    ...live.map((s) => ({
      key: s.id,
      label: titleOf(s) || (ar ? "افتراضي" : "Default"),
    })),
    ...added.map((v) => ({
      key: v.key,
      label: v.title.trim() || (ar ? "تنويعة جديدة" : "New variant"),
    })),
  ];
  const targets: { key: string; label: string }[] =
    isNew && combos.length > 1
      ? combos.map((c) => ({ key: c.join(" / "), label: c.join(" / ") }))
      : !isNew && existingTargets.length > 1
        ? existingTargets
        : [];

  const [assigned, setAssigned] = useState<Record<string, string[]>>(() => {
    const out: Record<string, string[]> = {};
    for (const s of isNew ? [] : family.length ? family : [item])
      for (const u of s.images ?? []) out[u] = [...(out[u] ?? []), s.id];
    return out;
  });

  /** Everything a picture is ticked for. A new picture starts on all of them. */
  function usedBy(url: string): string[] {
    return assigned[url] ?? targets.map((v) => v.key);
  }
  function toggleUse(url: string, key: string) {
    setAssigned((a) => {
      const now = a[url] ?? targets.map((v) => v.key);
      return {
        ...a,
        [url]: now.includes(key) ? now.filter((k) => k !== key) : [...now, key],
      };
    });
  }
  /** The gallery, in order, as one variant sees it. */
  function imagesFor(key: string): string[] {
    if (!targets.length) return draft.images;
    return draft.images.filter((u) => usedBy(u).includes(key));
  }
  function ov(key: string): Override {
    const o = overrides[key];
    return { sku: o?.sku ?? "", price: o?.price ?? "", compare: o?.compare ?? "", qty: o?.qty ?? "" };
  }
  function setOv(key: string, patch: Partial<Override>) {
    setOverrides((o) => ({ ...o, [key]: { ...ov(key), ...patch } }));
  }

  // ---- Media -----------------------------------------------------------------
  function addImage(url: string) {
    const u = url.trim();
    if (!u) return;
    setDraft((d) => {
      if (d.images.includes(u)) return d;
      const images = [...d.images, u];
      return { ...d, images, imageUrl: images[0] };
    });
  }
  function addImages(urls: string[]) {
    for (const u of urls) addImage(u);
  }
  function removeImage(url: string) {
    setDraft((d) => {
      const images = d.images.filter((x) => x !== url);
      return { ...d, images, imageUrl: images[0] ?? "" };
    });
    setAssigned((a) => {
      const next = { ...a };
      delete next[url];
      return next;
    });
  }
  function makePrimary(url: string) {
    setDraft((d) => {
      const images = [url, ...d.images.filter((x) => x !== url)];
      return { ...d, images, imageUrl: images[0] };
    });
  }

  // ---- Levels (single-variant inventory) ------------------------------------
  function levelFor(locationId: string) {
    return (
      draft.levels.find((l) => l.locationId === locationId) ?? {
        locationId,
        onHand: 0,
        committed: 0,
        incoming: 0,
        available: 0,
      }
    );
  }
  function setLevelField(locationId: string, onHand: number) {
    setDraft((d) => {
      const existing = d.levels.find((l) => l.locationId === locationId);
      const next = existing
        ? d.levels.map((l) =>
            l.locationId === locationId
              ? { ...l, onHand, available: onHand - l.committed }
              : l,
          )
        : [
            ...d.levels,
            { locationId, onHand, committed: 0, incoming: 0, available: onHand },
          ];
      return { ...d, levels: next };
    });
  }

  // ---- Recommendations -------------------------------------------------------
  const recs = useMemo(
    () => buildRecs(draft, combos, ar),
    [draft, combos, ar],
  );

  // ---- Unsaved changes -------------------------------------------------------
  // Everything the form edits, as it stood when it opened. The SEO and the
  // other language's text load later, so they are compared with what loaded.
  const snapshot = () => JSON.stringify([draft, options, overrides, added, removed, edits, assigned]);
  const openedAs = useRef<string | null>(null);
  useEffect(() => {
    openedAs.current = snapshot();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  function isDirty(): boolean {
    return (
      (openedAs.current !== null && snapshot() !== openedAs.current) ||
      seo.seoTitle !== (seoLoaded?.seoTitle ?? "") ||
      seo.seoDescription !== (seoLoaded?.seoDescription ?? "") ||
      !sameText(other, otherLoaded)
    );
  }
  /** X and Cancel: ask first, but only when something would be lost. */
  function requestClose() {
    if (
      isDirty() &&
      !window.confirm(
        ar
          ? "توجد تغييرات لم تُحفظ وستُفقد عند الإغلاق. متابعة الإغلاق؟"
          : "There are unsaved changes. Close and discard them?",
      )
    )
      return;
    onClose();
  }

  // ---- Pricing for every variant ----------------------------------------------
  const variantCount = isNew ? 0 : live.length + added.length;
  /** The price pair last copied to every variant; the note shows while it is still the one typed. */
  const [priceCopied, setPriceCopied] = useState<string | null>(null);
  const pricePair = `${draft.price ?? ""}|${draft.compareAtPrice ?? ""}`;
  /** Copy the Pricing section's price and compare-at price into every variant row. Written on Save. */
  function applyPriceToAll() {
    const price = draft.price == null ? "" : String(draft.price);
    const compare = draft.compareAtPrice == null ? "" : String(draft.compareAtPrice);
    setEdits((e) => {
      const next = { ...e };
      for (const s of live) if (s.id !== draft.id) next[s.id] = { ...editOf(s), price, compare };
      return next;
    });
    setAdded((a) => a.map((v) => ({ ...v, price, compare })));
    setPriceCopied(pricePair);
  }

  // ---- Save ------------------------------------------------------------------
  /**
   * Insert the variants not created yet and update the ones an earlier,
   * failed Save already created - with what the form says now, stock
   * included. Rows created earlier that are no longer in the form (a new
   * variant row cancelled, an option value removed) are deleted, after the
   * inserts so the product is never left empty in between.
   */
  async function writeVariants(
    rows: { key: string; item: InventoryItem; stock: { locationId: string; onHand: number }[] }[],
    pinTo: string | null,
  ): Promise<string | null> {
    const c = createdRef.current;
    for (const r of rows) {
      const id = c.ids[r.key];
      if (!id) continue;
      const u = await updateItem(id, r.item);
      if (!u.ok) return u.error;
      for (const s of r.stock) {
        const l = await setLevel(id, s.locationId, { onHand: s.onHand });
        if (!l.ok) return `stock_not_saved:${l.error}`;
      }
    }
    const missing = rows.filter((r) => !c.ids[r.key]);
    if (missing.length) {
      const res = await createItems(missing.map((r) => (pinTo ? { ...r.item, productId: pinTo } : r.item)));
      if (!res.ok) return res.error;
      // Recorded before anything else can fail, so a retry never inserts these again.
      missing.forEach((r, i) => {
        if (res.data.ids[i]) c.ids[r.key] = res.data.ids[i];
      });
      c.productId = c.productId ?? res.data.productIds.find(Boolean) ?? null;
      if (res.data.stockError) return `stock_not_saved:${res.data.stockError}`;
    }
    const keep = new Set(rows.map((r) => r.key));
    const gone = Object.keys(c.ids).filter((k) => !keep.has(k));
    if (gone.length) {
      const d = await deleteItems(gone.map((k) => c.ids[k]));
      if (!d.ok) return d.error;
      for (const k of gone) delete c.ids[k];
    }
    return null;
  }

  async function save() {
    if (savingRef.current) return;
    if (!draft.productName.trim()) {
      setErr("name_required");
      return;
    }
    savingRef.current = true;
    setSaving(true);
    setErr(null);
    try {
      await runSave();
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }

  async function runSave() {
    const withMedia: InventoryItem = {
      ...draft,
      imageUrl: draft.images[0] ?? draft.imageUrl ?? "",
    };

    /** One option combination of a new product, as it will be inserted. */
    const newVariantItem = (combo: string[], i: number): InventoryItem => {
      const key = combo.join(" / ");
      const o = ov(key);
      const qty = Math.max(0, Math.round(Number(o.qty) || 0));
      const own = imagesFor(key);
      return {
        ...withMedia,
        images: own,
        imageUrl: own[0] ?? "",
        variantTitle: key,
        sku: o.sku.trim() || (draft.sku?.trim() ? `${draft.sku.trim()}-${i + 1}` : null),
        price: o.price.trim() ? Number(o.price) : draft.price,
        compareAtPrice: o.compare.trim() ? Number(o.compare) : draft.compareAtPrice,
        levels:
          qty > 0 && defaultLoc
            ? [
                {
                  locationId: defaultLoc.id,
                  onHand: qty,
                  committed: 0,
                  incoming: 0,
                  available: qty,
                },
              ]
            : [],
      };
    };

    let savedId: string | null = isNew ? null : draft.id;
    if (isNew) {
      const c = createdRef.current;
      const newName = draft.productName.trim();
      // Renamed after an earlier attempt created the product: rename it the
      // way an existing product is renamed, so the variants move together.
      if (c.productId && c.name && newName !== c.name && Object.keys(c.ids).length) {
        const named = await renameProduct(c.productId, newName);
        if (!named.ok) return fail(named.error);
        c.name = newName;
      }
      const stockAt = (qty: number) => (defaultLoc ? [{ locationId: defaultLoc.id, onHand: qty }] : []);
      const rows = multiVariant
        ? combos.map((combo, i) => {
            const item = newVariantItem(combo, i);
            return { key: combo.join(" / "), item, stock: stockAt(item.levels[0]?.onHand ?? 0) };
          })
        : [
            {
              key: "single",
              item: combos.length === 1 ? { ...withMedia, variantTitle: combos[0].join(" / ") } : withMedia,
              stock: draft.levels.map((l: Level) => ({ locationId: l.locationId, onHand: l.onHand })),
            },
          ];
      const e = await writeVariants(rows, c.productId);
      // The name the product was created under, kept even when a later step
      // failed, so a rename before the retry goes through renameProduct.
      if (!c.name && Object.keys(c.ids).length) c.name = newName;
      if (e) return fail(e);
      const ids = rows.map((r) => c.ids[r.key]);
      savedId = ids[0] ?? null;
      // The pictures are stored on the product and linked to the variants
      // that show them, which is also what makes images/image_url above the
      // database's own projection rather than two copies that can disagree.
      const linked = await setVariantImages(rows.map((r, i) => ({ itemId: ids[i], urls: r.item.images })));
      if (!linked.ok) return fail(linked.error);
    } else {
      // Every variant needs a name the shopper can pick, and two with the
      // same name could not be told apart on the product page.
      const names = [...live.map((s) => titleOf(s)), ...added.map((v) => v.title.trim())];
      if (names.length > 1 && names.some((n) => !n || n.toLowerCase() === "default title"))
        return fail("variant_title_required");
      const lower = names.map((n) => n.toLowerCase());
      if (new Set(lower).size !== lower.length) return fail("variant_title_duplicate");
      // The name belongs to the product, not to this variant. Renaming it
      // here moves the title and the address together and the database keeps
      // the rest in step: every variant takes the new name, and the old
      // address keeps working as a redirect so links already shared on
      // WhatsApp or indexed by Google still resolve.
      //
      // Writing the new name onto this one row instead - which is what used
      // to happen - split it out of its product and left the others behind
      // under the old name.
      const newName = draft.productName.trim();
      if (draft.productId && newName && newName !== item.productName.trim()) {
        const named = await renameProduct(draft.productId, newName);
        if (!named.ok) return fail(named.error);
      }

      const own = imagesFor(draft.id);
      const res = await updateItem(draft.id, {
        ...withMedia,
        images: own,
        imageUrl: own[0] ?? "",
      });
      if (!res.ok) return fail(res.error);

      // The other variants' own changes. They carry the product's current
      // name, so the update cannot read as a move to another product.
      const productName = newName || item.productName;
      for (const s of live) {
        if (s.id === draft.id || !edits[s.id]) continue;
        const e = edits[s.id];
        const price = e.price.trim() === "" ? null : Number(e.price);
        const compare = e.compare.trim() === "" ? null : Number(e.compare);
        if (
          e.title.trim() === (s.variantTitle ?? "").trim() &&
          e.sku.trim() === (s.sku ?? "").trim() &&
          price === s.price &&
          compare === s.compareAtPrice
        )
          continue;
        const u = await updateItem(s.id, {
          ...s,
          productName,
          variantTitle: e.title.trim() || null,
          sku: e.sku.trim() || null,
          price,
          compareAtPrice: compare,
        });
        if (!u.ok) return fail(u.error);
      }

      // Variants taken off. Orders keep their own copy of what was sold.
      if (removed.length) {
        const d = await deleteItems(removed);
        if (!d.ok) return fail(d.error);
      }

      // Variants added, pinned to this product, with the pictures ticked for
      // them and their opening stock at the default location. Rows an
      // earlier, failed Save already inserted are updated, not inserted again.
      if (added.length || Object.keys(createdRef.current.ids).length) {
        const rows: InventoryItem[] = added.map((v, i) => {
          const pics = imagesFor(v.key);
          const qty = Math.max(0, Math.round(Number(v.qty) || 0));
          return {
            ...withMedia,
            productId: draft.productId,
            productName,
            images: pics,
            imageUrl: pics[0] ?? "",
            variantTitle: v.title.trim(),
            sku: v.sku.trim() || (draft.sku?.trim() ? `${draft.sku.trim()}-${live.length + i + 1}` : null),
            price: v.price.trim() ? Number(v.price) : draft.price,
            compareAtPrice: v.compare.trim() ? Number(v.compare) : draft.compareAtPrice,
            levels:
              qty > 0 && defaultLoc
                ? [{ locationId: defaultLoc.id, onHand: qty, committed: 0, incoming: 0, available: qty }]
                : [],
          };
        });
        const e = await writeVariants(
          rows.map((r, i) => ({
            key: added[i].key,
            item: r,
            stock: defaultLoc ? [{ locationId: defaultLoc.id, onHand: r.levels[0]?.onHand ?? 0 }] : [],
          })),
          draft.productId,
        );
        if (e) return fail(e);
        const l = await setVariantImages(
          rows.map((r, i) => ({ itemId: createdRef.current.ids[added[i].key], urls: r.images })),
        );
        if (!l.ok) return fail(l.error);
      }

      // Every variant of the product, because a tick moved on this screen
      // changes which pictures another variant shows. Only the ones that
      // actually differ are sent.
      const moved = (targets.length
        ? targets
            .filter((v) => live.some((s) => s.id === v.key))
            .map((v) => ({ itemId: v.key, urls: imagesFor(v.key) }))
        : [{ itemId: draft.id, urls: own }]
      ).filter((a) => {
        const before = family.find((s) => s.id === a.itemId)?.images ?? item.images ?? [];
        return (
          a.itemId === draft.id ||
          before.length !== a.urls.length ||
          before.some((u, i) => u !== a.urls[i])
        );
      });
      const linked = await setVariantImages(moved);
      if (!linked.ok) return fail(linked.error);

      for (const l of draft.levels) {
        const orig = item.levels.find((o) => o.locationId === l.locationId);
        if (!orig || orig.onHand !== l.onHand) {
          const r = await setLevel(draft.id, l.locationId, { onHand: l.onHand });
          if (!r.ok) return fail(`stock_not_saved:${r.error}`);
        }
      }
    }
    // The search snippet lives on the product, so it is written once the
    // product exists. Skipped when nothing changed.
    const seoChanged =
      seo.seoTitle !== (seoLoaded?.seoTitle ?? "") || seo.seoDescription !== (seoLoaded?.seoDescription ?? "");
    if (savedId && seoChanged) {
      const s = await saveProductSeo(savedId, seo);
      if (!s.ok) return fail(s.error);
    }
    // The other language's text, also on the product. The original
    // language's lives in the fields above, so a stored copy of it - which
    // would outrank them in the shop - is not kept.
    const otherChanged = !sameText(other, otherLoaded);
    if (savedId && (otherChanged || trAll[origLang])) {
      const next: ProductTranslations = {
        ...trAll,
        [otherLang]: {
          // The machine-translation stamps stay: an edit here no longer
          // matches ai_hash, so it is never replaced by a re-translation.
          ...(trAll[otherLang] ?? {}),
          title: other.title,
          description: other.description,
          seo_title: other.seoTitle,
          seo_description: other.seoDescription,
        },
      };
      delete next[origLang];
      const s = await saveProductTranslations(savedId, next);
      if (!s.ok) return fail(s.error);
    }
    onSaved();
  }
  function fail(error: string) {
    setErr(error);
  }

  /** The Save error as a sentence, shown under the sticky header next to the Save button. */
  function errorText(err: string): string {
    return (
      err === "name_required"
      ? ar
        ? "اسم المنتج مطلوب"
        : "Product name is required"
      : err === "variants_differ"
        ? ar
          ? "حُفظ المنتج، لكن لم تُحفظ الترجمة: تنويعات هذا المنتج تختلف عن بياناته، وحفظ الترجمة كان سيستبدل وصفها. يحتاج تطبيق migration 0089 على الخادم."
          : "The product was saved, but not its translation: its variants differ from the product, and saving the translation would have replaced their description. Migration 0089 needs applying on the server."
      : err === "variant_title_required"
        ? ar
          ? "كل تنويعة تحتاج اسماً (مثل: أحمر / M)"
          : "Every variant needs a name (e.g. Red / M)"
      : err === "variant_title_duplicate"
        ? ar
          ? "يوجد تنويعتان بنفس الاسم — يلزم تغيير أحدهما"
          : "Two variants have the same name — change one of them"
      : err === "name_has_no_letters"
        ? ar
          ? "الاسم لا يحتوي على حروف أو أرقام يمكن استخدامها في العنوان"
          : "That name has no letters or numbers to build an address from"
        : err.startsWith("handle_taken:")
          ? ar
            ? `هذا الاسم يعطي نفس عنوان المنتج "${err.slice("handle_taken:".length)}". يلزم اختيار اسم مختلف.`
            : `That name gives the same address as "${err.slice("handle_taken:".length)}". Choose a different name.`
          : err.startsWith("no_product_for_variant:")
            ? ar
              ? "هذه التنويعة غير مرتبطة بمنتج — يلزم حفظ المنتج أولاً"
              : "This variant is not attached to a product yet — save the product first"
            : err.startsWith("stock_not_saved:")
              ? ar
                ? `حُفظت التنويعات، لكن لم تُحفظ كمية المخزون (${err.slice("stock_not_saved:".length)}). يمكن الضغط على «حفظ» مرة أخرى للمحاولة، ولن تتكرر التنويعات.`
                : `The variants were saved, but not their stock (${err.slice("stock_not_saved:".length)}). Press Save again to retry; the variants will not be duplicated.`
            : err === "not_configured"
              ? t("supabase_missing")
              : err
    );
  }

  const picker = picking ? (
    <ImagePicker
      value=""
      ar={ar}
      title={ar ? "إضافة صور" : "Add pictures"}
      multiple
      onChangeMany={addImages}
      onChange={(url) => addImage(url)}
      onClose={() => setPicking(false)}
    />
  ) : null;

  const prof = profit(draft.price, draft.cost);
  const marg = margin(draft.price, draft.cost);

  return (
    <div className="fixed inset-0 z-50 overflow-y-auto bg-black/40">
      {picker}
      {/* Thin margins: on a laptop the backdrop was taking room the form
          needed. Still inset enough that the panel reads as a panel and the
          backdrop stays clickable to dismiss. */}
      <div className="flex min-h-full justify-center p-2 sm:p-4">
        <div className="w-full max-w-5xl xl:max-w-7xl 2xl:max-w-[1600px] rounded-2xl bg-surface-page shadow-xl">
          {/* Sticky header */}
          <div className="sticky top-0 z-10 rounded-t-2xl border-b border-line bg-surface/95 backdrop-blur">
          <div className="flex items-center justify-between gap-3 px-5 py-3">
            <div className="flex items-center gap-3">
              <button onClick={requestClose} className="btn-ghost h-9 w-9 p-0">
                <IcX className="h-4 w-4" />
              </button>
              <h2 className="text-base font-bold text-ink">
                {isNew ? t("new_product") : t("edit_product")}
              </h2>
            </div>
            <div className="flex flex-wrap items-center justify-end gap-2">
              {/* How a customer sees it: the saved product (not unsaved
                  edits) in the published theme, drafts included. */}
              {!isNew && item.id && (
                <>
                  <a
                    href={`/products/open?id=${encodeURIComponent(item.id)}&mode=preview`}
                    target="_blank"
                    rel="noopener"
                    className="btn-outline h-9"
                    title={
                      ar
                        ? "كما ستراه العميلة، حتى لو كان مسودة (آخر نسخة محفوظة)"
                        : "As the customer will see it, even as a draft (last saved version)"
                    }
                  >
                    {ar ? "معاينة" : "Preview"}
                  </a>
                </>
              )}
              <select
                value={draft.status}
                onChange={(e) => set("status", e.target.value as ProductStatus)}
                className="h-9 rounded-xl border border-line bg-surface px-3 text-sm text-ink outline-none focus:border-brand-600"
              >
                <option value="active">{t("st_active")}</option>
                <option value="draft">{t("st_draft")}</option>
                <option value="archived">{t("st_archived")}</option>
              </select>
              <button onClick={requestClose} className="btn-outline h-9">
                {t("cancel")}
              </button>
              <button onClick={save} disabled={saving} className="btn-primary h-9">
                {saving ? t("saving") : t("save_product")}
              </button>
            </div>
          </div>
          {/* Right under the Save button, so a failed save is seen without
              scrolling to the end of a long form. */}
          {err && (
            <p role="alert" className="border-t border-rose-200 bg-rose-50 px-5 py-2 text-sm text-rose-700">
              {errorText(err)}
            </p>
          )}
          </div>

          {/* How the product is doing: seen, added, bought, returned. */}
          {!isNew && item.productName.trim() && (
            <div className="px-4 pt-4 xl:px-6 xl:pt-6">
              <ProductAnalyticsPanel productName={item.productName} ar={ar} lang={lang} />
            </div>
          )}

          {/* Wider screens get more gap and padding as well as more width:
              a 1500px panel with 16px gutters reads as a spreadsheet. */}
          <div className="grid gap-4 p-4 lg:grid-cols-3 xl:gap-6 xl:p-6">
            {/* ---- Main column ---- */}
            <div className="space-y-4 lg:col-span-2">
              {/* Details */}
              <SectionCard title={t("sec_details")}>
                <Field label={t("fld_product_name")}>
                  <input
                    value={draft.productName}
                    onChange={(e) => set("productName", e.target.value)}
                    className="inp"
                  />
                </Field>
              </SectionCard>

              {/* Media */}
              <SectionCard title={t("sec_media")} hint={t("media_hint")}>
                <MediaGallery
                  images={draft.images}
                  onAdd={addImage}
                  onRemove={removeImage}
                  onPrimary={makePrimary}
                  onUpload={() => setPicking(true)}
                  variants={targets}
                  usedBy={usedBy}
                  onToggleUse={toggleUse}
                  ar={ar}
                  t={t}
                />
              </SectionCard>

              {/* Pricing */}
              <SectionCard title={t("sec_pricing")}>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3 xl:gap-4">
                  <Field label={t("fld_price")}>
                    <input
                      type="number"
                      value={draft.price ?? ""}
                      onChange={(e) =>
                        set("price", e.target.value === "" ? null : Number(e.target.value))
                      }
                      className="inp"
                    />
                  </Field>
                  <Field label={t("fld_compare_at")}>
                    <input
                      type="number"
                      value={draft.compareAtPrice ?? ""}
                      onChange={(e) =>
                        set(
                          "compareAtPrice",
                          e.target.value === "" ? null : Number(e.target.value),
                        )
                      }
                      className="inp"
                    />
                  </Field>
                  <Field label={t("fld_cost")}>
                    <input
                      type="number"
                      value={draft.cost ?? ""}
                      onChange={(e) =>
                        set("cost", e.target.value === "" ? null : Number(e.target.value))
                      }
                      className="inp"
                    />
                  </Field>
                </div>
                {variantCount > 1 && (
                  <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl bg-surface-page px-3 py-2 text-xs text-ink-soft">
                    <span>
                      {ar
                        ? `هذا السعر للتنويعة المفتوحة فقط: «${titleOf(draft) || "افتراضي"}». أسعار باقي التنويعات في جدول التنويعات.`
                        : `This price is for the open variant only: "${titleOf(draft) || "Default"}". The other variants' prices are in the Variants table.`}
                      {priceCopied === pricePair &&
                        (ar
                          ? " نُسخ السعر إلى كل التنويعات، ويُحفظ عند الضغط على «حفظ»."
                          : " Copied to every variant; it is written when you press Save.")}
                    </span>
                    <button type="button" onClick={applyPriceToAll} className="btn-outline h-8 px-3 text-xs">
                      {ar ? "تطبيق على كل التنويعات" : "Apply to all variants"}
                    </button>
                  </div>
                )}
                {(prof != null || marg != null) && (
                  <div className="mt-3 flex flex-wrap gap-2">
                    {prof != null && (
                      <span className="rounded-xl bg-surface-page px-3 py-2 text-sm">
                        <span className="text-ink-soft">{t("profit_label")}: </span>
                        <span className="font-semibold text-ink">{egp(prof, lang)}</span>
                      </span>
                    )}
                    {marg != null && (
                      <span className="rounded-xl bg-surface-page px-3 py-2 text-sm">
                        <span className="text-ink-soft">{t("margin_label")}: </span>
                        <span
                          className={`font-semibold ${marg < 20 ? "text-rose-600" : "text-emerald-600"}`}
                        >
                          {num(marg, lang)}%
                        </span>
                      </span>
                    )}
                  </div>
                )}
              </SectionCard>

              {/* Variants */}
              <SectionCard title={t("sec_variants2")}>
                {isNew ? (
                  <>
                    <OptionsBuilder
                      options={options}
                      setOptions={setOptions}
                      combos={combos}
                      t={t}
                      ar={ar}
                    />
                    {multiVariant && (
                      <div className="mt-3 overflow-x-auto">
                        <table className="w-full min-w-[500px] text-sm">
                          <thead>
                            <tr className="text-xs text-ink-soft">
                              <th className="px-2 py-2 text-start font-medium">
                                {t("variant_col")}
                              </th>
                              <th className="px-2 py-2 text-start font-medium">
                                {t("col_sku")}
                              </th>
                              <th className="px-2 py-2 text-end font-medium">
                                {t("fld_price")}
                              </th>
                              <th className="px-2 py-2 text-end font-medium">
                                {t("fld_compare_at")}
                              </th>
                              <th className="px-2 py-2 text-end font-medium">
                                {t("col_on_hand")}
                              </th>
                            </tr>
                          </thead>
                          <tbody>
                            {combos.map((combo, i) => {
                              const key = combo.join(" / ");
                              const o = ov(key);
                              return (
                                <tr key={key} className="border-t border-line">
                                  <td className="px-2 py-2 font-medium text-ink">
                                    {key}
                                  </td>
                                  <td className="px-2 py-2">
                                    <input
                                      value={o.sku}
                                      onChange={(e) => setOv(key, { sku: e.target.value })}
                                      placeholder={
                                        draft.sku?.trim() ? `${draft.sku.trim()}-${i + 1}` : ""
                                      }
                                      className="inp h-8"
                                      dir="ltr"
                                    />
                                  </td>
                                  <td className="px-2 py-2">
                                    <input
                                      type="number"
                                      value={o.price}
                                      onChange={(e) => setOv(key, { price: e.target.value })}
                                      placeholder={draft.price != null ? String(draft.price) : ""}
                                      className="inp h-8 w-20 text-end"
                                    />
                                  </td>
                                  <td className="px-2 py-2">
                                    <input
                                      type="number"
                                      min={0}
                                      value={o.compare}
                                      onChange={(e) => setOv(key, { compare: e.target.value })}
                                      placeholder={
                                        draft.compareAtPrice != null ? String(draft.compareAtPrice) : ""
                                      }
                                      className="inp h-8 w-20 text-end"
                                    />
                                  </td>
                                  <td className="px-2 py-2">
                                    <input
                                      type="number"
                                      min={0}
                                      value={o.qty}
                                      onChange={(e) => setOv(key, { qty: e.target.value })}
                                      className="inp h-8 w-16 text-end"
                                    />
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                        {defaultLoc && (
                          <p className="mt-2 text-xs text-ink-soft">
                            {ar
                              ? `الكمية تُسجَّل في: ${defaultLoc.name}. عدّلها لباقي المواقع من جدول المخزون.`
                              : `Quantity is added at: ${defaultLoc.name}. Adjust other locations in the inventory grid.`}
                          </p>
                        )}
                      </div>
                    )}
                  </>
                ) : (
                  <div className="space-y-3">
                    <p className="text-xs text-ink-soft">
                      {ar
                        ? "كل تنويعة لها اسمها وسعرها وصورها. اختاري صور كل تنويعة من علامات الصح تحت كل صورة في قسم الوسائط."
                        : "Each variant has its own name, price and pictures. Pick each variant's pictures with the ticks under every picture in Media."}
                    </p>
                    <div className="overflow-x-auto">
                      <table className="w-full min-w-[560px] text-sm">
                        <thead>
                          <tr className="text-xs text-ink-soft">
                            <th className="px-2 py-2 text-start font-medium">{t("variant_col")}</th>
                            <th className="px-2 py-2 text-start font-medium">{t("col_sku")}</th>
                            <th className="px-2 py-2 text-end font-medium">{t("fld_price")}</th>
                            <th className="px-2 py-2 text-end font-medium">{t("fld_compare_at")}</th>
                            <th className="px-2 py-2 text-end font-medium">{t("col_on_hand")}</th>
                            <th className="w-8" />
                          </tr>
                        </thead>
                        <tbody>
                          {live.map((s) => {
                            const mine = s.id === draft.id;
                            const e = editOf(s);
                            const pics = imagesFor(s.id).length;
                            const onHand = s.levels.reduce((n, l) => n + l.onHand, 0);
                            return (
                              <tr key={s.id} className="border-t border-line align-middle">
                                <td className="px-2 py-2">
                                  <input
                                    value={mine ? draft.variantTitle ?? "" : e.title}
                                    onChange={(ev) =>
                                      mine ? set("variantTitle", ev.target.value) : setEdit(s, { title: ev.target.value })
                                    }
                                    placeholder={ar ? "مثل: أحمر / M" : "e.g. Red / M"}
                                    className="inp h-8"
                                  />
                                  <div className="mt-1 text-[11px] text-ink-soft">
                                    {mine ? (ar ? "التنويعة المفتوحة · " : "Open variant · ") : ""}
                                    {ar ? `${num(pics, lang)} صورة` : `${pics} picture${pics === 1 ? "" : "s"}`}
                                  </div>
                                </td>
                                {mine ? (
                                  <>
                                    <td className="px-2 py-2 text-ink-soft" dir="ltr">{draft.sku || "—"}</td>
                                    <td className="px-2 py-2 text-end text-ink-soft">{draft.price ?? "—"}</td>
                                    <td className="px-2 py-2 text-end text-ink-soft">{draft.compareAtPrice ?? "—"}</td>
                                    <td className="px-2 py-2 text-end text-ink-soft">
                                      {num(draft.levels.reduce((n, l) => n + l.onHand, 0), lang)}
                                    </td>
                                    <td />
                                  </>
                                ) : (
                                  <>
                                    <td className="px-2 py-2">
                                      <input value={e.sku} onChange={(ev) => setEdit(s, { sku: ev.target.value })} className="inp h-8" dir="ltr" />
                                    </td>
                                    <td className="px-2 py-2">
                                      <input type="number" min={0} value={e.price} onChange={(ev) => setEdit(s, { price: ev.target.value })} className="inp h-8 w-20 text-end" />
                                    </td>
                                    <td className="px-2 py-2">
                                      <input type="number" min={0} value={e.compare} onChange={(ev) => setEdit(s, { compare: ev.target.value })} className="inp h-8 w-20 text-end" />
                                    </td>
                                    <td className="px-2 py-2 text-end text-ink-soft">{num(onHand, lang)}</td>
                                    <td className="px-1 py-2 text-end">
                                      <button
                                        type="button"
                                        title={ar ? "حذف التنويعة" : "Remove variant"}
                                        onClick={() => {
                                          const name = titleOf(s) || (ar ? "هذه التنويعة" : "this variant");
                                          if (window.confirm(ar ? `حذف "${name}" عند الحفظ؟` : `Remove "${name}" when you save?`))
                                            setRemoved((r) => [...r, s.id]);
                                        }}
                                        className="btn-ghost h-8 w-8 p-0 text-rose-600"
                                      >
                                        <IcTrash className="h-4 w-4" />
                                      </button>
                                    </td>
                                  </>
                                )}
                              </tr>
                            );
                          })}
                          {added.map((v) => {
                            const pics = imagesFor(v.key).length;
                            return (
                              <tr key={v.key} className="border-t border-line bg-emerald-50/40 align-middle">
                                <td className="px-2 py-2">
                                  <input
                                    autoFocus
                                    value={v.title}
                                    onChange={(ev) => setAdd(v.key, { title: ev.target.value })}
                                    placeholder={ar ? "مثل: أحمر / M" : "e.g. Red / M"}
                                    className="inp h-8"
                                  />
                                  <div className="mt-1 text-[11px] text-emerald-700">
                                    {ar ? "جديدة · " : "New · "}
                                    {ar ? `${num(pics, lang)} صورة` : `${pics} picture${pics === 1 ? "" : "s"}`}
                                  </div>
                                </td>
                                <td className="px-2 py-2">
                                  <input value={v.sku} onChange={(ev) => setAdd(v.key, { sku: ev.target.value })} className="inp h-8" dir="ltr" />
                                </td>
                                <td className="px-2 py-2">
                                  <input type="number" min={0} value={v.price} onChange={(ev) => setAdd(v.key, { price: ev.target.value })} placeholder={draft.price != null ? String(draft.price) : ""} className="inp h-8 w-20 text-end" />
                                </td>
                                <td className="px-2 py-2">
                                  <input type="number" min={0} value={v.compare} onChange={(ev) => setAdd(v.key, { compare: ev.target.value })} placeholder={draft.compareAtPrice != null ? String(draft.compareAtPrice) : ""} className="inp h-8 w-20 text-end" />
                                </td>
                                <td className="px-2 py-2">
                                  <input type="number" min={0} value={v.qty} onChange={(ev) => setAdd(v.key, { qty: ev.target.value })} className="inp h-8 w-16 text-end" />
                                </td>
                                <td className="px-1 py-2 text-end">
                                  <button
                                    type="button"
                                    title={ar ? "إلغاء" : "Cancel"}
                                    onClick={() => setAdded((a) => a.filter((x) => x.key !== v.key))}
                                    className="btn-ghost h-8 w-8 p-0"
                                  >
                                    <IcX className="h-4 w-4" />
                                  </button>
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                    <div className="flex flex-wrap items-center gap-3">
                      <button type="button" onClick={addVariant} className="btn-outline h-9 gap-1.5">
                        <IcPlus className="h-4 w-4" />
                        {ar ? "إضافة تنويعة" : "Add variant"}
                      </button>
                      {removed.length > 0 && (
                        <span className="text-xs text-rose-600">
                          {ar
                            ? `${num(removed.length, lang)} ستُحذف عند الحفظ · `
                            : `${removed.length} will be removed when you save · `}
                          <button type="button" className="underline" onClick={() => setRemoved([])}>
                            {ar ? "تراجع" : "Undo"}
                          </button>
                        </span>
                      )}
                    </div>
                    {added.length > 0 && defaultLoc && (
                      <p className="text-xs text-ink-soft">
                        {ar
                          ? `كمية التنويعات الجديدة تُسجَّل في: ${defaultLoc.name}.`
                          : `New variants' quantity is added at: ${defaultLoc.name}.`}
                      </p>
                    )}
                  </div>
                )}
              </SectionCard>

              {/* Description & SEO, after everything the AI can read */}
              <SectionCard title={ar ? "الوصف ومحركات البحث" : "Description & SEO"}>
                <div className="space-y-3">
                  {/* What the AI will use: photos and name are needed, the rest makes it better. */}
                  <div className="rounded-xl bg-surface-page p-3">
                    <div className="mb-2 text-xs font-medium text-ink-muted">
                      {ar ? "يستخدم الذكاء الاصطناعي ما أدخلته أعلاه:" : "The AI writes from what you entered above:"}
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {aiInputs.map((c) => (
                        <span
                          key={c.label}
                          className={`badge ${c.ok ? "bg-emerald-50 text-emerald-700" : c.required ? "bg-rose-50 text-rose-700" : "bg-slate-100 text-ink-muted"}`}
                        >
                          {c.ok ? "✓" : "○"} {c.label}
                          {!c.ok && c.required ? (ar ? " (مطلوب)" : " (required)") : ""}
                        </span>
                      ))}
                    </div>
                    <div className="mt-3 flex flex-wrap items-center gap-2">
                      <AiGenerateButton<BilingualProductCopy | "cancel">
                        ar={ar}
                        disabled={!aiReady}
                        disabledHint={
                          ar ? "أضيفي اسم المنتج وصورة واحدة على الأقل أولاً" : "Add the product name and at least one photo first"
                        }
                        label={ar ? "✨ اكتب اللغتين (عربي + English)" : "✨ Generate both (Arabic + English)"}
                        run={async () => {
                          const filled = hasAny(textOf("ar")) || hasAny(textOf("en"));
                          if (
                            filled &&
                            !window.confirm(
                              ar
                                ? "سيُستبدل الوصف وبيانات البحث في التبويبين. متابعة؟"
                                : "This replaces the description and SEO in both tabs. Continue?",
                            )
                          )
                            return "cancel";
                          const res = await aiProductCopy({
                            name: draft.productName,
                            vendor: draft.vendor,
                            productType: draft.productType,
                            category: draft.category,
                            tags: draft.tags ?? [],
                            price: draft.price,
                            compareAt: draft.compareAtPrice,
                            options: optionsText,
                            images: draft.images.slice(0, 4),
                            lang: "both",
                          });
                          return res && "ar" in res ? res : null;
                        }}
                        onResult={(r) => {
                          if (r === "cancel") return;
                          putText(origLang, fromCopy(r[origLang]));
                          putText(otherLang, fromCopy(r[otherLang]));
                        }}
                      />
                    </div>
                    <p className="mt-2 text-[11px] text-ink-soft">
                      {ar
                        ? "يكتب فقط ما أدخلتِه وما يظهر في الصور، ولا يخترع خامات أو مقاسات. أسماء الماركات تبقى بالحروف اللاتينية. راجعي النص قبل الحفظ."
                        : "It only states what you entered and what the photos show - no invented materials or sizes. Brand names stay in Latin letters. Read it before saving."}
                    </p>
                  </div>

                  {/* Arabic / English */}
                  <div className="flex items-center gap-1 rounded-xl bg-surface-page p-1" role="tablist">
                    {(["ar", "en"] as const).map((l) => (
                      <button
                        key={l}
                        type="button"
                        role="tab"
                        aria-selected={langTab === l}
                        onClick={() => setLangTab(l)}
                        className={`h-8 flex-1 rounded-lg text-xs font-medium ${
                          langTab === l ? "bg-surface text-ink shadow-sm" : "text-ink-muted hover:text-ink"
                        }`}
                      >
                        {langLabel(l)}
                        {l === origLang ? (ar ? " · الأصل" : " · original") : ""}
                        {hasAny(textOf(l)) ? " ✓" : ""}
                      </button>
                    ))}
                  </div>
                  <p className="text-[11px] text-ink-soft">
                    {langTab === origLang
                      ? ar
                        ? "هذا النص الأصلي للمنتج: يظهر في المتجر لهذه اللغة، وعندما لا توجد ترجمة للغة الأخرى."
                        : "The product's original text: shown in the shop for this language, and whenever the other language has none."
                      : ar
                        ? "ترجمة محفوظة: تظهر للعملاء الذين يتصفحون المتجر بهذه اللغة. اتركيها فارغة لعرض النص الأصلي."
                        : "A stored translation: shown to shoppers browsing in this language. Leave it empty to show the original."}
                  </p>
                  {trMissing && langTab !== origLang && (
                    <p className="rounded-lg bg-amber-50 px-3 py-2 text-[11px] text-amber-800">
                      {ar
                        ? "الترجمات تحتاج تطبيق migration 0088 على قاعدة البيانات أولاً؛ الحفظ سيفشل حتى يتم ذلك."
                        : "Translations need migration 0088 applied to the database first; saving will fail until it is."}
                    </p>
                  )}

                  {(() => {
                    const l = langTab;
                    const from: Locale = l === "ar" ? "en" : "ar";
                    const txt = textOf(l);
                    const dir = l === "ar" ? "rtl" : "ltr";
                    return (
                      <div key={l} className="space-y-3" dir={dir} lang={l}>
                        <div dir={ar ? "rtl" : "ltr"}>
                          <AiGenerateButton<LocalizedProductCopy | "cancel">
                            ar={ar}
                            disabled={!hasAny(textOf(from)) && !textOf(from).title.trim()}
                            disabledHint={ar ? `اكتبي النص ${langLabel(from)} أولاً` : `Write the ${langLabel(from)} text first`}
                            label={ar ? `🌐 ترجمة من ${langLabel(from)}` : `🌐 Translate from ${langLabel(from)}`}
                            run={async () => {
                              if (
                                hasAny(txt) &&
                                !window.confirm(
                                  ar
                                    ? `سيُستبدل النص ${langLabel(l)} بترجمة من ${langLabel(from)}. متابعة؟`
                                    : `This replaces the ${langLabel(l)} text with a translation from ${langLabel(from)}. Continue?`,
                                )
                              )
                                return "cancel";
                              const src = textOf(from);
                              return aiTranslateProductCopy({
                                from,
                                to: l,
                                title: src.title,
                                description: src.description,
                                seoTitle: src.seoTitle,
                                seoDescription: src.seoDescription,
                                vendor: draft.vendor,
                              });
                            }}
                            onResult={(r) => {
                              if (r !== "cancel") putText(l, fromCopy(r));
                            }}
                          />
                        </div>

                        <Field label={ar ? `اسم المنتج (${langLabel(l)})` : `Product name (${langLabel(l)})`}>
                          <input
                            value={txt.title}
                            onChange={(e) => putText(l, { title: e.target.value }, true)}
                            placeholder={l === origLang ? "" : draft.productName}
                            className="inp"
                          />
                          {l === origLang && (
                            <span className="mt-1 block text-[11px] text-ink-soft" dir={ar ? "rtl" : "ltr"}>
                              {ar
                                ? "نفس اسم المنتج في الأعلى: تغييره يغيّر رابط المنتج (ويبقى الرابط القديم يعمل)."
                                : "The same name as at the top: changing it changes the product's address (the old one keeps working)."}
                            </span>
                          )}
                        </Field>

                        <Field label={`${t("fld_description")} (${langLabel(l)})`}>
                          <textarea
                            value={txt.description}
                            onChange={(e) => putText(l, { description: e.target.value })}
                            rows={8}
                            className="inp h-auto resize-y py-2"
                          />
                        </Field>

                        <Field label={ar ? `عنوان الصفحة في جوجل (${langLabel(l)})` : `Page title / SEO title (${langLabel(l)})`}>
                          <input
                            value={txt.seoTitle}
                            onChange={(e) => putText(l, { seoTitle: e.target.value })}
                            placeholder={txt.title || draft.productName}
                            className="inp"
                          />
                          <span className={`mt-1 block text-[11px] ${txt.seoTitle.length > 70 ? "text-rose-600" : "text-ink-soft"}`}>
                            {txt.seoTitle.length} / 70
                          </span>
                        </Field>
                        <Field label={ar ? `الوصف في جوجل (${langLabel(l)})` : `Meta description (${langLabel(l)})`}>
                          <textarea
                            value={txt.seoDescription}
                            onChange={(e) => putText(l, { seoDescription: e.target.value })}
                            rows={3}
                            className="inp h-auto resize-y py-2"
                          />
                          <span className={`mt-1 block text-[11px] ${txt.seoDescription.length > 160 ? "text-rose-600" : "text-ink-soft"}`}>
                            {txt.seoDescription.length} / 160
                          </span>
                        </Field>

                        {/* How it looks in Google, in this language */}
                        <div className="rounded-xl border border-line p-3">
                          <div className="text-[11px] text-ink-soft">{ar ? "معاينة نتيجة البحث" : "Search result preview"}</div>
                          <div className="mt-1 truncate text-[15px] text-[#1a0dab]">
                            {(txt.seoTitle || txt.title || draft.productName || (ar ? "عنوان المنتج" : "Product title")).slice(0, 70)}
                          </div>
                          <div className="line-clamp-2 text-xs text-ink-muted">
                            {(txt.seoDescription || txt.description).replace(/\s+/g, " ").slice(0, 160) ||
                              (ar ? "سيظهر الوصف هنا." : "The description shows here.")}
                          </div>
                        </div>
                      </div>
                    );
                  })()}
                </div>
              </SectionCard>

              {/* Inventory (single variant) */}
              {!multiVariant && (
                <SectionCard title={t("sec_inventory")}>
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <Field label={t("fld_sku")}>
                      <div className="flex items-center gap-2">
                        <input
                          value={draft.sku ?? ""}
                          onChange={(e) => set("sku", e.target.value)}
                          className="inp"
                          dir="ltr"
                        />
                        <button
                          type="button"
                          onClick={() => set("sku", autoSku(draft.productName))}
                          className="btn-outline h-10 shrink-0 px-3 text-xs"
                        >
                          {t("generate_sku")}
                        </button>
                      </div>
                    </Field>
                    <Field label={t("fld_barcode")}>
                      <input
                        value={draft.barcode ?? ""}
                        onChange={(e) => set("barcode", e.target.value)}
                        className="inp"
                        dir="ltr"
                      />
                    </Field>
                  </div>
                  <label className="mt-3 flex items-center gap-2.5 text-sm text-ink">
                    <input
                      type="checkbox"
                      checked={draft.tracked}
                      onChange={(e) => set("tracked", e.target.checked)}
                      className="h-4 w-4 accent-brand-600"
                    />
                    {t("fld_tracked")}
                  </label>

                  <div className="mt-4">
                    <h4 className="mb-2 flex items-center gap-2 text-sm font-semibold text-ink">
                      <IcLocation className="h-4 w-4 text-ink-soft" />
                      {t("quantities_by_location")}
                    </h4>
                    {locations.length === 0 ? (
                      <p className="text-sm text-ink-soft">{t("no_locations")}</p>
                    ) : (
                      <div className="space-y-2">
                        {locations.map((l) => {
                          const lv = levelFor(l.id);
                          return (
                            <div
                              key={l.id}
                              className="flex items-center justify-between gap-3 rounded-xl border border-line px-3 py-2.5"
                            >
                              <div className="min-w-0">
                                <div className="truncate text-sm font-medium text-ink">
                                  {l.name}
                                </div>
                                <div className="text-xs text-ink-soft">
                                  {t("col_available")}:{" "}
                                  {num(lv.onHand - lv.committed, lang)}
                                </div>
                              </div>
                              <input
                                type="number"
                                min={0}
                                value={lv.onHand}
                                onChange={(e) =>
                                  setLevelField(
                                    l.id,
                                    Math.max(0, Number(e.target.value) || 0),
                                  )
                                }
                                className="inp h-9 w-20 text-end font-semibold"
                              />
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </SectionCard>
              )}
            </div>

            {/* ---- Side column ---- */}
            <div className="space-y-4">
              {/* Recommendations */}
              <SectionCard title={t("sec_recommendations")}>
                {recs.length === 0 ? (
                  <p className="text-sm text-emerald-600">
                    {ar ? "كل شيء يبدو رائعاً ✨" : "Everything looks great ✨"}
                  </p>
                ) : (
                  <ul className="space-y-2">
                    {recs.map((r, i) => (
                      <li key={i} className="flex items-start gap-2 text-sm">
                        <span
                          className={`mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full ${
                            r.tone === "warn"
                              ? "bg-rose-500"
                              : r.tone === "good"
                                ? "bg-emerald-500"
                                : "bg-amber-400"
                          }`}
                        />
                        <span className="text-ink-muted">{r.text}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </SectionCard>

              {/* Organization */}
              <SectionCard title={t("sec_organization")}>
                <div className="space-y-3">
                  <Field label={t("fld_category")}>
                    <input
                      value={draft.category ?? ""}
                      onChange={(e) => set("category", e.target.value)}
                      className="inp"
                    />
                  </Field>
                  <Field label={t("fld_product_type")}>
                    <input
                      value={draft.productType ?? ""}
                      onChange={(e) => set("productType", e.target.value)}
                      className="inp"
                    />
                  </Field>
                  <Field label={t("fld_vendor")}>
                    <input
                      value={draft.vendor ?? ""}
                      onChange={(e) => set("vendor", e.target.value)}
                      className="inp"
                    />
                  </Field>
                  <Field label={t("fld_tags")}>
                    <ChipInput
                      values={draft.tags}
                      onAdd={(v) =>
                        set("tags", draft.tags.includes(v) ? draft.tags : [...draft.tags, v])
                      }
                      onRemove={(v) => set("tags", draft.tags.filter((x) => x !== v))}
                      placeholder={t("fld_tags_ph")}
                    />
                  </Field>
                </div>
              </SectionCard>

              {/* Supplier mapping (order-relay / dropship flow) */}
              <SectionCard
                title={ar ? "المورّد (ربط الطلب)" : "Supplier mapping"}
                hint={
                  ar
                    ? "يُستخدم لإنشاء طلب مسودة على متجر المورّد وإرسال رابط الدفع للعميل."
                    : "Used to create a draft order on the supplier store and email the customer a checkout link."
                }
              >
                <div className="space-y-3">
                  <Field label={ar ? "معرّف تنويعة المورّد" : "Supplier variant ID"}>
                    <input
                      value={draft.supplierVariantId ?? ""}
                      onChange={(e) => set("supplierVariantId", e.target.value)}
                      className="inp"
                      dir="ltr"
                      placeholder="e.g. 44012345678901"
                    />
                  </Field>
                  <p className="-mt-1 text-xs text-ink-soft">
                    {ar
                      ? "إذا حُدِّد، يُستخدم مباشرةً (مطابقة دقيقة). اتركه فارغاً للبحث بالاسم."
                      : "If set, used directly (exact match). Leave empty to match by title search."}
                  </p>
                  <Field label={ar ? "رابط منتج المورّد" : "Supplier product URL"}>
                    <input
                      value={draft.supplierUrl ?? ""}
                      onChange={(e) => set("supplierUrl", e.target.value)}
                      className="inp"
                      dir="ltr"
                      placeholder="https://supplier.myshopify.com/products/..."
                    />
                  </Field>
                  <Field label={ar ? "كلمة البحث (اختياري)" : "Search term override (optional)"}>
                    <input
                      value={draft.supplierTitle ?? ""}
                      onChange={(e) => set("supplierTitle", e.target.value)}
                      className="inp"
                      placeholder={
                        ar ? "مثال: ساعة ذهبية" : "e.g. gold watch (no brand)"
                      }
                    />
                  </Field>
                </div>
              </SectionCard>
            </div>
          </div>

        </div>
      </div>
    </div>
  );
}

// ---- Recommendations engine -------------------------------------------------
type Rec = { tone: "warn" | "good" | "tip"; text: string };
function buildRecs(draft: InventoryItem, combos: string[][], ar: boolean): Rec[] {
  const r: Rec[] = [];
  const m = margin(draft.price, draft.cost);
  if (draft.images.length === 0)
    r.push({ tone: "tip", text: ar ? "أضف صورة واحدة على الأقل." : "Add at least one image." });
  if (!draft.description?.trim())
    r.push({ tone: "tip", text: ar ? "أضف وصفاً لتحسين الظهور في البحث." : "Add a description to improve SEO." });
  if (draft.price == null)
    r.push({ tone: "warn", text: ar ? "حدّد سعر البيع." : "Set a selling price." });
  if (draft.cost == null)
    r.push({ tone: "tip", text: ar ? "أضف تكلفة القطعة لرؤية الربح." : "Add cost per item to see profit." });
  if (m != null && m < 20)
    r.push({ tone: "warn", text: ar ? `هامش ربح منخفض (${m}%).` : `Low margin (${m}%).` });
  if (m != null && m >= 20)
    r.push({ tone: "good", text: ar ? `هامش ربح جيد (${m}%).` : `Healthy margin (${m}%).` });
  if (draft.compareAtPrice == null && draft.price != null)
    r.push({ tone: "tip", text: ar ? 'أضف "السعر قبل الخصم" لإظهار شارة تخفيض.' : "Add a compare-at price to show a sale badge." });
  if (draft.compareAtPrice != null && draft.price != null && draft.compareAtPrice <= draft.price)
    r.push({ tone: "warn", text: ar ? "السعر قبل الخصم يجب أن يكون أعلى من السعر." : "Compare-at price should be higher than the price." });
  if (!draft.sku?.trim() && combos.length <= 1)
    r.push({ tone: "tip", text: ar ? "أضف SKU لتتبّع المخزون." : "Add a SKU to track inventory." });
  if (combos.length > 1)
    r.push({ tone: "tip", text: ar ? `سيتم إنشاء ${combos.length} تنويعة.` : `${combos.length} variants will be created.` });
  if (draft.tags.length === 0)
    r.push({ tone: "tip", text: ar ? "أضف وسوماً لتنظيم المنتجات." : "Add tags to organize products." });
  return r;
}

// ---- Small building blocks --------------------------------------------------
function SectionCard({
  title,
  hint,
  children,
}: {
  title: string;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <div className="card p-4">
      <h3 className="text-sm font-semibold text-ink">{title}</h3>
      {hint && <p className="mt-0.5 text-xs text-ink-soft">{hint}</p>}
      <div className="mt-3">{children}</div>
    </div>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1 block text-xs font-medium text-ink-muted">{label}</span>
      {children}
    </label>
  );
}

/**
 * The product's pictures, and which variants show each one.
 *
 * A picture is uploaded once. Three shades of a lipstick that share a packshot
 * and have one photo each are four pictures in total, not twelve, and the
 * tick-boxes are how that is said. With one variant there is nothing to ask,
 * so the tiles stay as they were.
 */
function MediaGallery({
  images,
  onAdd,
  onRemove,
  onPrimary,
  onUpload,
  variants = [],
  usedBy,
  onToggleUse,
  ar = false,
  t,
}: {
  images: string[];
  onAdd: (url: string) => void;
  onRemove: (url: string) => void;
  onPrimary: (url: string) => void;
  onUpload?: () => void;
  variants?: { key: string; label: string }[];
  usedBy?: (url: string) => string[];
  onToggleUse?: (url: string, key: string) => void;
  ar?: boolean;
  t: TFn;
}) {
  const [url, setUrl] = useState("");
  const commit = () => {
    if (url.trim()) {
      onAdd(url);
      setUrl("");
    }
  };
  const ticking = variants.length > 1 && !!usedBy && !!onToggleUse;

  // With variants to tick, each picture gets a row of its own: the labels are
  // words ("Nude 04", "مقاس ٣٨"), and they do not fit under a thumbnail in a
  // six-column grid.
  if (ticking) {
    return (
      <div>
        <div className="mb-3 space-y-2">
          {images.map((img, i) => {
            const on = usedBy!(img);
            return (
              <div
                key={img}
                className="flex items-start gap-3 rounded-xl border border-line bg-surface p-2"
              >
                <div className="relative h-16 w-16 shrink-0 overflow-hidden rounded-lg bg-surface-page">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={img} alt="" className="h-full w-full object-cover" />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="mb-1.5 flex items-center gap-2">
                    <span className="text-xs font-semibold text-ink-soft">
                      {i === 0
                        ? t("media_primary")
                        : ar
                          ? `صورة ${i + 1}`
                          : `Image ${i + 1}`}
                    </span>
                    {i !== 0 && (
                      <button
                        type="button"
                        onClick={() => onPrimary(img)}
                        className="rounded-md border border-line px-1.5 py-0.5 text-[10px] font-medium text-ink-soft hover:text-ink"
                      >
                        {t("media_primary")}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => onRemove(img)}
                      className="ms-auto rounded-md p-1 text-rose-600 hover:bg-rose-50"
                      aria-label="remove image"
                    >
                      <IcTrash className="h-3.5 w-3.5" />
                    </button>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {variants.map((v) => {
                      const used = on.includes(v.key);
                      return (
                        <button
                          key={v.key}
                          type="button"
                          onClick={() => onToggleUse!(img, v.key)}
                          aria-pressed={used}
                          className={
                            used
                              ? "rounded-full bg-brand px-2 py-0.5 text-[11px] font-medium text-white"
                              : "rounded-full border border-line px-2 py-0.5 text-[11px] text-ink-soft hover:text-ink"
                          }
                        >
                          {v.label}
                        </button>
                      );
                    })}
                  </div>
                  {on.length === 0 && (
                    <p className="mt-1 text-[11px] text-amber-600">
                      {ar
                        ? "لا تظهر هذه الصورة في أي تنويعة"
                        : "No variant shows this picture"}
                    </p>
                  )}
                </div>
              </div>
            );
          })}
        </div>
        <AddImage onAdd={onAdd} onUpload={onUpload} t={t} />
      </div>
    );
  }

  return (
    <div>
      {images.length > 0 && (
        <div className="mb-3 grid grid-cols-3 gap-2 sm:grid-cols-4 xl:grid-cols-5 2xl:grid-cols-6">
          {images.map((img, i) => (
            <div
              key={img}
              className="group relative aspect-square overflow-hidden rounded-xl border border-line bg-surface-page"
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={img} alt="" className="h-full w-full object-cover" />
              {i === 0 && (
                <span className="absolute start-1 top-1 rounded-md bg-brand px-1.5 py-0.5 text-[10px] font-semibold text-white">
                  {t("media_primary")}
                </span>
              )}
              <div className="absolute inset-x-0 bottom-0 flex justify-between gap-1 bg-black/40 p-1 opacity-0 transition-opacity group-hover:opacity-100">
                {i !== 0 && (
                  <button
                    type="button"
                    onClick={() => onPrimary(img)}
                    className="rounded-md bg-surface/90 px-1.5 py-0.5 text-[10px] font-medium text-ink"
                  >
                    {t("media_primary")}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => onRemove(img)}
                  className="ms-auto rounded-md bg-surface/90 p-1 text-rose-600"
                  aria-label="remove image"
                >
                  <IcTrash className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
      <AddImage onAdd={onAdd} onUpload={onUpload} t={t} />
    </div>
  );
}

/** Upload one, pick one already uploaded, or paste a link. */
function AddImage({
  onAdd,
  onUpload,
  t,
}: {
  onAdd: (url: string) => void;
  onUpload?: () => void;
  t: TFn;
}) {
  const [url, setUrl] = useState("");
  const commit = () => {
    if (url.trim()) {
      onAdd(url);
      setUrl("");
    }
  };
  return (
    <div className="flex items-center gap-2">
      {onUpload ? (
        <button
          type="button"
          onClick={onUpload}
          className="btn-outline h-10 shrink-0 gap-1.5 px-3"
        >
          <IcUpload className="h-4 w-4" />
        </button>
      ) : (
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-line bg-surface-page text-ink-soft">
          <IcImage className="h-5 w-5" />
        </span>
      )}
      <input
        value={url}
        onChange={(e) => setUrl(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            commit();
          }
        }}
        placeholder={t("media_add")}
        className="inp"
        dir="ltr"
      />
      <button type="button" onClick={commit} className="btn-outline h-10 shrink-0 px-3">
        <IcPlus className="h-4 w-4" />
      </button>
    </div>
  );
}

function OptionsBuilder({
  options,
  setOptions,
  combos,
  t,
  ar,
}: {
  options: ProductOption[];
  setOptions: Dispatch<SetStateAction<ProductOption[]>>;
  combos: string[][];
  t: TFn;
  ar: boolean;
}) {
  const setName = (i: number, name: string) =>
    setOptions((o) => o.map((op, x) => (x === i ? { ...op, name } : op)));
  const addValue = (i: number, raw: string) => {
    const v = raw.trim();
    if (!v) return;
    setOptions((o) =>
      o.map((op, x) =>
        x === i && !op.values.includes(v) ? { ...op, values: [...op.values, v] } : op,
      ),
    );
  };
  const removeValue = (i: number, v: string) =>
    setOptions((o) =>
      o.map((op, x) => (x === i ? { ...op, values: op.values.filter((y) => y !== v) } : op)),
    );

  return (
    <div className="space-y-2">
      {options.map((op, i) => (
        <div key={i} className="space-y-2 rounded-xl border border-line p-3">
          <div className="flex items-center gap-2">
            <input
              value={op.name}
              onChange={(e) => setName(i, e.target.value)}
              placeholder={t("fld_option_name_ph")}
              className="inp h-9"
            />
            <button
              type="button"
              onClick={() => setOptions((o) => o.filter((_, x) => x !== i))}
              className="btn-ghost h-9 w-9 shrink-0 p-0 text-rose-600 hover:bg-rose-50"
              aria-label="remove option"
            >
              <IcX className="h-4 w-4" />
            </button>
          </div>
          <ChipInput
            values={op.values}
            onAdd={(v) => addValue(i, v)}
            onRemove={(v) => removeValue(i, v)}
            placeholder={t("fld_value_ph")}
          />
        </div>
      ))}
      {options.length < MAX_OPTIONS && (
        <button
          type="button"
          onClick={() => setOptions((o) => [...o, { name: "", values: [] }])}
          className="btn-outline h-9 w-full justify-center text-sm"
        >
          <IcPlus className="h-4 w-4" /> {t("add_option")}
        </button>
      )}
      {combos.length > 1 && (
        <p className="text-xs font-medium text-ink-soft">
          {ar ? `${combos.length} تنويعة` : `${combos.length} variants`}
        </p>
      )}
    </div>
  );
}

function ChipInput({
  values,
  onAdd,
  onRemove,
  placeholder,
}: {
  values: string[];
  onAdd: (v: string) => void;
  onRemove: (v: string) => void;
  placeholder: string;
}) {
  const [v, setV] = useState("");
  const commit = () => {
    if (v.trim()) {
      onAdd(v.trim());
      setV("");
    }
  };
  return (
    <div>
      {values.length > 0 && (
        <div className="mb-2 flex flex-wrap gap-1.5">
          {values.map((val) => (
            <span key={val} className="badge gap-1 bg-brand-50 text-brand-700">
              {val}
              <button
                type="button"
                onClick={() => onRemove(val)}
                className="text-brand-700/60 hover:text-brand-700"
                aria-label="remove"
              >
                <IcX className="h-3 w-3" />
              </button>
            </span>
          ))}
        </div>
      )}
      <input
        value={v}
        onChange={(e) => setV(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === ",") {
            e.preventDefault();
            commit();
          }
        }}
        onBlur={commit}
        placeholder={placeholder}
        className="inp h-9"
      />
    </div>
  );
}
