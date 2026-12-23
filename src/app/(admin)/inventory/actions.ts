"use server";

import { revalidatePath } from "next/cache";
import { getServerSupabase, isSupabaseConfigured } from "@/lib/supabase/server";
import { invalidateCatalog, forgetProductDetail } from "@/lib/storefront-data";
import { forgetProductRedirects } from "@/lib/product-redirects";
import type {
  InventoryItem,
  Level,
  Location,
  ProductStatus,
} from "@/lib/inventory";
import { requireAdmin } from "@/lib/admin-guard";

export type ActionResult<T = void> =
  | { ok: true; data: T }
  | { ok: false; error: string };

type Row = Record<string, unknown>;

const int = (v: unknown): number => (v == null ? 0 : Number(v));
const numOrNull = (v: unknown): number | null =>
  v == null ? null : Number(v);
const str = (v: unknown): string | null => (v == null ? null : String(v));

// ---- Row <-> domain mapping -------------------------------------------------
function rowToLocation(r: Row): Location {
  return {
    id: String(r.id),
    name: String(r.name ?? ""),
    code: str(r.code),
    address: str(r.address),
    city: str(r.city),
    governorate: str(r.governorate),
    country: String(r.country ?? "EG"),
    phone: str(r.phone),
    isActive: Boolean(r.is_active),
    isDefault: Boolean(r.is_default),
    fulfillsOnlineOrders: Boolean(r.fulfills_online_orders),
    createdAt: String(r.created_at ?? ""),
    updatedAt: String(r.updated_at ?? ""),
  };
}

function locationToRow(l: Location): Row {
  return {
    name: l.name.trim(),
    code: l.code?.trim() || null,
    address: l.address?.trim() || null,
    city: l.city?.trim() || null,
    governorate: l.governorate?.trim() || null,
    country: l.country?.trim() || "EG",
    phone: l.phone?.trim() || null,
    is_active: l.isActive,
    fulfills_online_orders: l.fulfillsOnlineOrders,
  };
}

function rowToLevel(r: Row): Level {
  const onHand = int(r.on_hand);
  const committed = int(r.committed);
  return {
    locationId: String(r.location_id),
    onHand,
    committed,
    incoming: int(r.incoming),
    available: r.available != null ? int(r.available) : onHand - committed,
  };
}

function rowToItem(r: Row): InventoryItem {
  const levels = Array.isArray(r.inventory_levels)
    ? (r.inventory_levels as Row[]).map(rowToLevel)
    : [];
  const strArr = (v: unknown): string[] =>
    Array.isArray(v) ? v.map((x) => String(x)) : [];
  const images = strArr(r.images);
  const imageUrl = str(r.image_url) ?? images[0] ?? null;
  return {
    id: String(r.id),
    productId: str(r.product_id),
    productName: String(r.product_name ?? ""),
    description: str(r.description),
    imageUrl,
    images: images.length ? images : imageUrl ? [imageUrl] : [],
    status: (String(r.status ?? "active") as ProductStatus),
    vendor: str(r.vendor),
    productType: str(r.product_type),
    tags: strArr(r.tags),
    variantTitle: str(r.variant_title),
    sku: str(r.sku),
    barcode: str(r.barcode),
    category: str(r.category),
    price: numOrNull(r.price),
    compareAtPrice: numOrNull(r.compare_at_price),
    cost: numOrNull(r.cost),
    tracked: Boolean(r.tracked),
    supplierVariantId: str(r.supplier_variant_id),
    supplierUrl: str(r.supplier_url),
    supplierTitle: str(r.supplier_title),
    levels,
    createdAt: String(r.created_at ?? ""),
    updatedAt: String(r.updated_at ?? ""),
  };
}

function itemToRow(i: InventoryItem): Row {
  const images = (i.images ?? [])
    .map((u) => u.trim())
    .filter(Boolean);
  return {
    product_name: i.productName.trim(),
    description: i.description?.trim() || null,
    image_url: (i.imageUrl?.trim() || images[0]) || null,
    images,
    status: i.status ?? "active",
    vendor: i.vendor?.trim() || null,
    product_type: i.productType?.trim() || null,
    tags: (i.tags ?? []).map((t) => t.trim()).filter(Boolean),
    variant_title: i.variantTitle?.trim() || null,
    sku: i.sku?.trim() || null,
    barcode: i.barcode?.trim() || null,
    category: i.category?.trim() || null,
    price: i.price,
    compare_at_price: i.compareAtPrice,
    cost: i.cost,
    tracked: i.tracked,
    supplier_variant_id: i.supplierVariantId?.trim() || null,
    supplier_url: i.supplierUrl?.trim() || null,
    supplier_title: i.supplierTitle?.trim() || null,
  };
}

// =============================================================================
// Locations
// =============================================================================
export async function listLocations(): Promise<ActionResult<Location[]>> {
  await requireAdmin();
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
  try {
    const supabase = getServerSupabase();
    const { data, error } = await supabase
      .from("locations")
      .select("*")
      .order("is_default", { ascending: false })
      .order("created_at", { ascending: true });
    if (error) return { ok: false, error: error.message };
    return { ok: true, data: (data ?? []).map(rowToLocation) };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

export async function createLocation(
  l: Location,
): Promise<ActionResult<{ id: string }>> {
  await requireAdmin();
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
  try {
    const supabase = getServerSupabase();
    const { data, error } = await supabase
      .from("locations")
      .insert(locationToRow(l))
      .select("id")
      .single();
    if (error) return { ok: false, error: error.message };
    revalidatePath("/inventory/locations");
    invalidateCatalog();
    revalidatePath("/inventory");
    return { ok: true, data: { id: String(data.id) } };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

export async function updateLocation(
  id: string,
  l: Location,
): Promise<ActionResult> {
  await requireAdmin();
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
  try {
    const supabase = getServerSupabase();
    const { error } = await supabase
      .from("locations")
      .update(locationToRow(l))
      .eq("id", id);
    if (error) return { ok: false, error: error.message };
    revalidatePath("/inventory/locations");
    return { ok: true, data: undefined };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

export async function deleteLocation(id: string): Promise<ActionResult> {
  await requireAdmin();
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
  try {
    const supabase = getServerSupabase();
    // Guard: never leave the store with zero locations.
    const { count } = await supabase
      .from("locations")
      .select("id", { count: "exact", head: true });
    if ((count ?? 0) <= 1) return { ok: false, error: "last_location" };
    const { error } = await supabase.from("locations").delete().eq("id", id);
    if (error) return { ok: false, error: error.message };
    revalidatePath("/inventory/locations");
    invalidateCatalog();
    revalidatePath("/inventory");
    return { ok: true, data: undefined };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

/** Make one location the default; clears the flag on all others first. */
export async function setDefaultLocation(id: string): Promise<ActionResult> {
  await requireAdmin();
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
  try {
    const supabase = getServerSupabase();
    // Clear existing default (partial unique index forbids two defaults).
    const clr = await supabase
      .from("locations")
      .update({ is_default: false })
      .eq("is_default", true);
    if (clr.error) return { ok: false, error: clr.error.message };
    const { error } = await supabase
      .from("locations")
      .update({ is_default: true })
      .eq("id", id);
    if (error) return { ok: false, error: error.message };
    revalidatePath("/inventory/locations");
    return { ok: true, data: undefined };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

export async function setLocationActive(
  id: string,
  active: boolean,
): Promise<ActionResult> {
  await requireAdmin();
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
  try {
    const supabase = getServerSupabase();
    const { error } = await supabase
      .from("locations")
      .update({ is_active: active })
      .eq("id", id);
    if (error) return { ok: false, error: error.message };
    revalidatePath("/inventory/locations");
    return { ok: true, data: undefined };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

// =============================================================================
// Inventory items + levels
// =============================================================================
// PostgREST caps a single response at 1000 rows, so a catalog larger than that
// has to be read page by page or the grid silently shows only the first slice.
const PAGE_SIZE = 1000;

/**
 * The catalogue, briefly remembered.
 *
 * Four screens - the overview, products, inventory and collections - each want
 * the whole catalogue, and a merchant moving between them was waiting for
 * four thousand rows to come down the wire every single time. The rows are
 * held for a few seconds instead, so the second screen opens at once, and any
 * write here drops the copy so nobody is shown a stale count.
 */
let cached: { at: number; items: InventoryItem[] } | null = null;
const CACHE_MS = 20_000;

/** Called by every write below: the next read goes back to the database. */
function forgetInventory() {
  cached = null;
}

export async function listInventory(): Promise<ActionResult<InventoryItem[]>> {
  await requireAdmin();
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
  if (cached && Date.now() - cached.at < CACHE_MS) return { ok: true, data: cached.items };
  try {
    const supabase = getServerSupabase();
    const read = (from: number) =>
      supabase
        .from("inventory_items")
        .select("*, inventory_levels(*)", { count: "exact" })
        .order("created_at", { ascending: true })
        // Variants created together share created_at, so without a
        // tie-breaker their order - and with it the product's main photo -
        // could change from one load to the next.
        .order("id", { ascending: true })
        .range(from, from + PAGE_SIZE - 1);

    // The first page also says how many there are, so the rest are fetched
    // together rather than one after another.
    const first = await read(0);
    if (first.error) return { ok: false, error: first.error.message };
    const rows = [...((first.data ?? []) as Row[])];
    const total = first.count ?? rows.length;
    if (total > PAGE_SIZE) {
      const rest = await Promise.all(
        Array.from({ length: Math.ceil((total - PAGE_SIZE) / PAGE_SIZE) }, (_, i) => read((i + 1) * PAGE_SIZE)),
      );
      for (const page of rest) {
        if (page.error) return { ok: false, error: page.error.message };
        rows.push(...((page.data ?? []) as Row[]));
      }
    }

    const items = rows.map(rowToItem);
    cached = { at: Date.now(), items };
    return { ok: true, data: items };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

/**
 * Write the starting stock of freshly created variants.
 *
 * An upsert, like setLevel: the seed trigger normally leaves a zero row per
 * location, but an update against a row that is not there changes nothing and
 * says nothing - which is how typed stock could vanish. Every failure is
 * collected and returned, so the caller can say so instead of showing 0.
 */
async function writeStartingLevels(
  supabase: ReturnType<typeof getServerSupabase>,
  rows: { id: string; levels: Level[] }[],
): Promise<string | undefined> {
  const failed: string[] = [];
  for (const r of rows) {
    for (const lv of r.levels) {
      if (lv.onHand === 0 && lv.committed === 0 && lv.incoming === 0) continue;
      const { error } = await supabase.from("inventory_levels").upsert(
        {
          item_id: r.id,
          location_id: lv.locationId,
          on_hand: Math.max(0, Math.round(lv.onHand)),
          committed: Math.max(0, Math.round(lv.committed)),
          incoming: Math.max(0, Math.round(lv.incoming)),
        },
        { onConflict: "item_id,location_id" },
      );
      if (error) failed.push(error.message);
    }
  }
  return failed.length ? [...new Set(failed)].join("; ") : undefined;
}

/**
 * `stockError` is set when the variant was created but its starting stock
 * could not be written: the id is real and must not be inserted again.
 */
export async function createItem(
  item: InventoryItem,
): Promise<ActionResult<{ id: string; productId: string | null; stockError?: string }>> {
  await requireAdmin();
  forgetInventory();
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
  try {
    const supabase = getServerSupabase();
    const { data, error } = await supabase
      .from("inventory_items")
      .insert(itemToRow(item))
      .select("id, product_id")
      .single();
    if (error) return { ok: false, error: error.message };
    const id = String(data.id);
    const productId = data.product_id == null ? null : String(data.product_id);
    // A DB trigger seeds a zero level per location; apply any provided starts.
    const stockError = await writeStartingLevels(supabase, [{ id, levels: item.levels }]);
    invalidateCatalog();
    revalidatePath("/inventory");
    return { ok: true, data: { id, productId, stockError } };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

/**
 * Create many items at once (Shopify-style: one row per option combination /
 * variant). Levels are auto-seeded to zero per location by a DB trigger; any
 * non-zero starting levels on the drafts are applied after insert.
 */
export async function createItems(
  items: InventoryItem[],
): Promise<
  ActionResult<{ count: number; ids: string[]; productIds: (string | null)[]; stockError?: string }>
> {
  await requireAdmin();
  forgetInventory();
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
  if (items.length === 0) return { ok: true, data: { count: 0, ids: [], productIds: [] } };
  try {
    const supabase = getServerSupabase();
    const { data, error } = await supabase
      .from("inventory_items")
      // A variant added to a product that already exists is pinned to it by
      // id. Matching by name alone would miss a product whose address was
      // changed by hand and start a second product beside it.
      .insert(
        items.map((i) =>
          i.productId ? { ...itemToRow(i), product_id: i.productId } : itemToRow(i),
        ),
      )
      .select("id, product_id");
    if (error) return { ok: false, error: error.message };
    const ids = (data ?? []).map((r) => String(r.id));
    const productIds = (data ?? []).map((r) => (r.product_id == null ? null : String(r.product_id)));

    // Apply any provided starting levels, matched by insert order.
    const stockError = await writeStartingLevels(
      supabase,
      ids.map((id, i) => ({ id, levels: items[i]?.levels ?? [] })),
    );
    invalidateCatalog();
    revalidatePath("/inventory");
    // The ids come back in insert order, so the caller can give each variant
    // the pictures it was ticked for.
    return { ok: true, data: { count: ids.length, ids, productIds, stockError } };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

export async function updateItem(
  id: string,
  item: InventoryItem,
): Promise<ActionResult> {
  await requireAdmin();
  forgetInventory();
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
  try {
    const supabase = getServerSupabase();
    const { error } = await supabase
      .from("inventory_items")
      .update(itemToRow(item))
      .eq("id", id);
    if (error) return { ok: false, error: error.message };
    invalidateCatalog();
    revalidatePath("/inventory");
    return { ok: true, data: undefined };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

/**
 * Delete several variants at once.
 *
 * Safe against order history by design: store_order_items keeps its own copy
 * of the name, sku, price and picture, and its link to the item is `on delete
 * set null`. So a sold product can be removed from the catalogue without
 * rewriting what a customer was charged for — the order still reads the same.
 */
export async function deleteItems(ids: string[]): Promise<ActionResult<number>> {
  await requireAdmin();
  forgetInventory();
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
  const clean = [...new Set(ids.filter(Boolean))];
  if (!clean.length) return { ok: true, data: 0 };
  try {
    const supabase = getServerSupabase();

    // Which products these variants belong to, read before they are gone.
    const { data: owners } = await supabase
      .from("inventory_items")
      .select("product_id")
      .in("id", clean);
    const touched = [
      ...new Set(
        (owners ?? [])
          .map((r) => (r.product_id == null ? "" : String(r.product_id)))
          .filter(Boolean),
      ),
    ];

    const { error } = await supabase.from("inventory_items").delete().in("id", clean);
    if (error) return { ok: false, error: error.message };
    await removeEmptyProducts(touched);
    invalidateCatalog();
    revalidatePath("/inventory");
    revalidatePath("/products");
    return { ok: true, data: clean.length };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

/** Move several variants to active, draft or archived in one go. */
export async function setItemsStatus(
  ids: string[],
  status: "active" | "draft" | "archived",
): Promise<ActionResult<number>> {
  await requireAdmin();
  forgetInventory();
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
  const clean = [...new Set(ids.filter(Boolean))];
  if (!clean.length) return { ok: true, data: 0 };
  try {
    const supabase = getServerSupabase();
    const { error } = await supabase
      .from("inventory_items")
      .update({ status })
      .in("id", clean);
    if (error) return { ok: false, error: error.message };
    invalidateCatalog();
    revalidatePath("/inventory");
    revalidatePath("/products");
    return { ok: true, data: clean.length };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

export async function deleteItem(id: string): Promise<ActionResult> {
  await requireAdmin();
  forgetInventory();
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
  try {
    const supabase = getServerSupabase();
    const { data: owner } = await supabase
      .from("inventory_items")
      .select("product_id")
      .eq("id", id)
      .maybeSingle();
    const { error } = await supabase.from("inventory_items").delete().eq("id", id);
    if (error) return { ok: false, error: error.message };
    await removeEmptyProducts(owner?.product_id ? [String(owner.product_id)] : []);
    invalidateCatalog();
    revalidatePath("/inventory");
    return { ok: true, data: undefined };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

/**
 * Set the stock of one item at one location. Upserts the level row so a
 * location added after the item still works. `available` is a generated
 * column, so we only write on_hand / committed / incoming.
 */
export async function setLevel(
  itemId: string,
  locationId: string,
  fields: { onHand?: number; committed?: number; incoming?: number },
): Promise<ActionResult> {
  await requireAdmin();
  forgetInventory();
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
  try {
    const supabase = getServerSupabase();
    const patch: Row = {};
    if (fields.onHand != null) patch.on_hand = Math.max(0, Math.round(fields.onHand));
    if (fields.committed != null)
      patch.committed = Math.max(0, Math.round(fields.committed));
    if (fields.incoming != null)
      patch.incoming = Math.max(0, Math.round(fields.incoming));

    const { error } = await supabase
      .from("inventory_levels")
      .upsert(
        { item_id: itemId, location_id: locationId, ...patch },
        { onConflict: "item_id,location_id" },
      );
    if (error) return { ok: false, error: error.message };
    invalidateCatalog();
    revalidatePath("/inventory");
    return { ok: true, data: undefined };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

// =============================================================================
// Products
// =============================================================================
/**
 * Delete the products among these that have no variants left.
 *
 * Deleting the last variant of a product has to take the product with it, or
 * the catalogue fills up with products that have nothing to sell: invisible on
 * the storefront, which builds itself from variants, but present in the
 * products list, in the editor's pickers and - worse - still holding the
 * handle, so a replacement product cannot be given the same address.
 *
 * The product row owns its pictures (product_images) and its old addresses
 * (product_handle_redirects) by ON DELETE CASCADE, so this is what removes
 * those too. Past orders are unaffected: store_order_items keeps its own copy
 * of the name, sku, price and picture and its link is ON DELETE SET NULL, so a
 * customer's order still reads exactly as it did.
 */
async function removeEmptyProducts(productIds: string[]): Promise<void> {
  const ids = [...new Set(productIds.filter(Boolean))];
  if (!ids.length) return;
  const supabase = getServerSupabase();

  // Ask which of them still have a variant, rather than deleting and relying
  // on a foreign key to refuse: inventory_items.product_id is ON DELETE
  // CASCADE, so a delete would take the remaining variants with it.
  const { data: alive } = await supabase
    .from("inventory_items")
    .select("product_id")
    .in("product_id", ids);
  const keep = new Set((alive ?? []).map((r) => String(r.product_id)));
  const gone = ids.filter((id) => !keep.has(id));
  if (gone.length) await supabase.from("products").delete().in("id", gone);
}

/**
 * Rename a product.
 *
 * The title and the address move together - a product called one thing and
 * living at another is its own kind of confusion - and the database keeps the
 * rest in step: a trigger renames the variants (so the orders list, the
 * packing slip and every courier sheet show the new name) and another keeps
 * the old handle working as a redirect, so links already shared on WhatsApp,
 * printed in adverts or indexed by Google still resolve.
 *
 * The handle is checked here rather than left to the unique constraint so the
 * merchant gets a sentence naming the product in the way, instead of a
 * Postgres error. The database still refuses it if two renames race.
 */
export async function renameProduct(
  productId: string,
  title: string,
): Promise<ActionResult<{ handle: string }>> {
  await requireAdmin();
  forgetInventory();
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
  const name = String(title ?? "").trim();
  if (!name) return { ok: false, error: "name_required" };

  // The same handle the database's own trigger would compute, Arabic included.
  const handle = name
    .toLowerCase()
    .replace(/[^a-z0-9\u0600-\u06ff]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (!handle) return { ok: false, error: "name_has_no_letters" };

  try {
    const supabase = getServerSupabase();

    const { data: clash } = await supabase
      .from("products")
      .select("id, title")
      .eq("handle", handle)
      .neq("id", productId)
      .maybeSingle();
    if (clash) return { ok: false, error: `handle_taken:${String(clash.title ?? "")}` };

    const { error } = await supabase
      .from("products")
      .update({ title: name, handle })
      .eq("id", productId);
    if (error) return { ok: false, error: error.message };

    invalidateCatalog();
    forgetProductDetail();
    forgetProductRedirects();
    revalidatePath("/inventory");
    revalidatePath("/products");
    return { ok: true, data: { handle } };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

// =============================================================================
// Images
// =============================================================================
/**
 * Which pictures a variant shows, and in what order.
 *
 * This is the only way the app writes images from 0073 onwards. A picture
 * belongs to the PRODUCT (product_images, one row per distinct URL) and a
 * variant links to the ones it shows (variant_images, with its own order), so
 * a photo used by five shades of a lipstick is stored once and uploaded once.
 *
 * inventory_items.images and .image_url are no longer written by hand: a
 * trigger rebuilds them from variant_images on every change. Every existing
 * reader — the storefront's buildProduct, the catalogue feed, app-preview, the
 * order editor's picker, the packing slip — keeps reading the same two columns
 * it always did, and they cannot drift, because nothing else sets them.
 *
 * Writing them directly would be the bug this replaces: the columns would say
 * one thing and variant_images another, and the next edit to either would
 * silently throw away whichever the trigger did not rebuild from.
 */
export async function setVariantImages(
  assignments: { itemId: string; urls: string[] }[],
): Promise<ActionResult<number>> {
  await requireAdmin();
  forgetInventory();
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };

  // Trim, drop blanks, drop a URL listed twice for the same variant: a variant
  // cannot link to one picture twice (variant_images is keyed on the pair) and
  // showing the same photo twice in a gallery is never what was meant.
  const clean = assignments
    .map((a) => ({
      itemId: String(a.itemId ?? "").trim(),
      urls: [...new Set((a.urls ?? []).map((u) => String(u ?? "").trim()).filter(Boolean))],
    }))
    .filter((a) => a.itemId);
  if (!clean.length) return { ok: true, data: 0 };

  try {
    const supabase = getServerSupabase();
    const ids = clean.map((a) => a.itemId);

    // Which product each variant belongs to. A variant with no product_id
    // cannot have product-level images, and after 0073 a trigger gives every
    // row one, so this is a real error rather than something to paper over.
    const { data: items, error: itemsErr } = await supabase
      .from("inventory_items")
      .select("id, product_id")
      .in("id", ids);
    if (itemsErr) return { ok: false, error: itemsErr.message };

    const productOf = new Map<string, string>();
    for (const r of items ?? []) {
      if (r.product_id) productOf.set(String(r.id), String(r.product_id));
    }
    const orphan = ids.filter((id) => !productOf.has(id));
    if (orphan.length) {
      return { ok: false, error: `no_product_for_variant:${orphan[0]}` };
    }

    // ---- the pictures themselves ------------------------------------------
    // One row per (product, url). Upsert, so a photo already on the product —
    // the usual case when a second variant is ticked for it — is reused rather
    // than stored again.
    const wanted = new Map<string, Set<string>>();
    for (const a of clean) {
      const product = productOf.get(a.itemId)!;
      if (!wanted.has(product)) wanted.set(product, new Set());
      for (const u of a.urls) wanted.get(product)!.add(u);
    }

    const imageId = new Map<string, string>(); // `${product}\u0000${url}` → id
    for (const [product, urls] of wanted) {
      if (!urls.size) continue;
      const list = [...urls];

      // Position is the product's own gallery order, which is only used when a
      // reader shows the product rather than a variant. Appending keeps the
      // order a merchant already arranged.
      const { data: have, error: haveErr } = await supabase
        .from("product_images")
        .select("id, url, position")
        .eq("product_id", product);
      if (haveErr) return { ok: false, error: haveErr.message };
      let next = Math.max(0, ...(have ?? []).map((r) => Number(r.position) || 0)) + 1;
      for (const r of have ?? []) imageId.set(`${product}\u0000${String(r.url)}`, String(r.id));

      const missing = list.filter((u) => !imageId.has(`${product}\u0000${u}`));
      if (missing.length) {
        const { data: made, error: makeErr } = await supabase
          .from("product_images")
          .upsert(
            missing.map((url) => ({ product_id: product, url, position: next++ })),
            { onConflict: "product_id,url" },
          )
          .select("id, url");
        if (makeErr) return { ok: false, error: makeErr.message };
        for (const r of made ?? []) imageId.set(`${product}\u0000${String(r.url)}`, String(r.id));
      }
    }

    // ---- which variant shows which ----------------------------------------
    // Replaced, not merged: the editor sends the whole list for each variant
    // it touched, so a picture un-ticked there has to lose its link. Deleting
    // first also fixes the order in one step instead of reconciling it.
    const { error: wipeErr } = await supabase.from("variant_images").delete().in("item_id", ids);
    if (wipeErr) return { ok: false, error: wipeErr.message };

    const links: { item_id: string; image_id: string; position: number }[] = [];
    for (const a of clean) {
      const product = productOf.get(a.itemId)!;
      a.urls.forEach((url, i) => {
        const id = imageId.get(`${product}\u0000${url}`);
        if (id) links.push({ item_id: a.itemId, image_id: id, position: i + 1 });
      });
    }
    if (links.length) {
      const { error: linkErr } = await supabase.from("variant_images").insert(links);
      if (linkErr) return { ok: false, error: linkErr.message };
    }

    // A picture no variant shows any more is left on the product on purpose:
    // it stays in the gallery the merchant arranged, and un-ticking every
    // variant should not throw an upload away.

    invalidateCatalog();
    forgetProductDetail();
    revalidatePath("/inventory");
    revalidatePath("/products");
    return { ok: true, data: links.length };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}
