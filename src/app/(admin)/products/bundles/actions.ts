"use server";

import { requireAdmin } from "@/lib/admin-guard";
import { getServerSupabase, isSupabaseConfigured } from "@/lib/supabase/server";
import { handleize, invalidateCatalog } from "@/lib/storefront-data";
import { bundleStock } from "@/lib/bundles";
import { writeAudit } from "@/lib/audit";
import { getStoreName } from "@/lib/store-name-server";

/**
 * Products → Bundles: make a product out of other products.
 *
 * Saving a bundle writes an ordinary product (products + one inventory_items
 * variant, untracked: it has no stock of its own) and its components in
 * bundle_components (0091). The storefront then sells it like any product,
 * its stock comes from the components, and checkout turns it into the pieces
 * (lib/bundles).
 */

type R<T = void> = { ok: true; data: T } | { ok: false; error: string };
type Row = Record<string, unknown>;
const n = (v: unknown) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const s = (v: unknown) => (v == null ? "" : String(v));

export type BundleComponent = {
  itemId: string;
  quantity: number;
  productName: string;
  variantTitle: string | null;
  sku: string | null;
  imageUrl: string | null;
  price: number;
  available: number;
  tracked: boolean;
};

export type Bundle = {
  itemId: string;
  productId: string | null;
  handle: string;
  title: string;
  description: string;
  status: "active" | "draft" | "archived";
  price: number;
  /** What the pieces cost bought separately (shown struck through). */
  compareAt: number;
  imageUrl: string | null;
  components: BundleComponent[];
  /** Sets that can be sold now. */
  sellable: number;
};

const missingTable = (m: string) => /bundle_components/i.test(m) && /(does not exist|schema cache|relation)/i.test(m);

export async function listBundles(): Promise<R<Bundle[]>> {
  await requireAdmin();
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
  const sb = getServerSupabase();
  const { data: comps, error } = await sb.from("bundle_components").select("bundle_item_id,component_item_id,quantity,sort").order("sort");
  if (error) return { ok: false, error: missingTable(error.message) ? "migration_missing" : error.message };
  const rows = (comps ?? []) as Row[];
  if (!rows.length) return { ok: true, data: [] };
  const bundleIds = [...new Set(rows.map((r) => s(r.bundle_item_id)))];
  const compIds = [...new Set(rows.map((r) => s(r.component_item_id)))];
  const [{ data: items }, stock] = await Promise.all([
    sb
      .from("inventory_items")
      .select("id,product_id,product_name,variant_title,sku,image_url,price,compare_at_price,status,tracked,description,products(handle,title,description,status),inventory_levels(on_hand,committed)")
      .in("id", [...bundleIds, ...compIds]),
    bundleStock(bundleIds),
  ]);
  const byId = new Map(((items ?? []) as Row[]).map((r) => [s(r.id), r]));
  const out: Bundle[] = [];
  for (const id of bundleIds) {
    const b = byId.get(id);
    if (!b) continue;
    const p = (b.products ?? {}) as Row;
    const components: BundleComponent[] = rows
      .filter((r) => s(r.bundle_item_id) === id)
      .map((r) => {
        const c = byId.get(s(r.component_item_id)) ?? {};
        const levels = Array.isArray(c.inventory_levels) ? (c.inventory_levels as Row[]) : [];
        return {
          itemId: s(r.component_item_id),
          quantity: n(r.quantity),
          productName: s(c.product_name),
          variantTitle: c.variant_title && c.variant_title !== "Default Title" ? s(c.variant_title) : null,
          sku: (c.sku as string) ?? null,
          imageUrl: (c.image_url as string) ?? null,
          price: n(c.price),
          available: levels.reduce((a, l) => a + Math.max(0, n(l.on_hand) - n(l.committed)), 0),
          tracked: c.tracked === undefined ? true : Boolean(c.tracked),
        };
      });
    out.push({
      itemId: id,
      productId: (b.product_id as string) ?? null,
      handle: s(p.handle),
      title: s(p.title) || s(b.product_name),
      description: s(p.description ?? b.description),
      status: (["active", "draft", "archived"].includes(s(p.status ?? b.status)) ? s(p.status ?? b.status) : "active") as Bundle["status"],
      price: n(b.price),
      compareAt: n(b.compare_at_price),
      imageUrl: (b.image_url as string) ?? null,
      components,
      sellable: stock.get(id) ?? 0,
    });
  }
  return { ok: true, data: out.sort((a, b) => a.title.localeCompare(b.title)) };
}

export type BundleInput = {
  itemId?: string | null;
  title: string;
  description: string;
  price: number;
  status: "active" | "draft";
  imageUrl: string | null;
  components: { itemId: string; quantity: number }[];
};

/** One line of a bundle's automatic description. */
const includeLine = (quantity: unknown, name: unknown, variant: unknown) =>
  `• ${s(quantity)}× ${s(name)}${variant && variant !== "Default Title" ? ` (${s(variant)})` : ""}`;
const autoDescription = (lines: string[]) => `يحتوي على:\n${lines.join("\n")}`;
/**
 * The same text, whatever order its lines are in: bundle_components has no
 * fixed order when it is read back, so neither has the text built from it.
 */
const sameLines = (a: string, b: string) => {
  const norm = (t: string) =>
    t
      .replace(/\r/g, "")
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean)
      .sort()
      .join("\n");
  return norm(a) === norm(b);
};

/** The automatic description the bundle had before this save, from its stored components. */
async function previousAutoDescription(itemId: string): Promise<string | null> {
  const sb = getServerSupabase();
  const { data: old } = await sb.from("bundle_components").select("component_item_id,quantity").eq("bundle_item_id", itemId);
  const rows = (old ?? []) as Row[];
  if (!rows.length) return null;
  const { data: items } = await sb
    .from("inventory_items")
    .select("id,product_name,variant_title")
    .in("id", rows.map((r) => s(r.component_item_id)));
  const byId = new Map(((items ?? []) as Row[]).map((r) => [s(r.id), r]));
  return autoDescription(
    rows.map((r) => {
      const c = byId.get(s(r.component_item_id)) ?? {};
      return includeLine(r.quantity, c.product_name, c.variant_title);
    }),
  );
}

async function uniqueHandle(base: string, ownProductId: string | null): Promise<string> {
  const sb = getServerSupabase();
  const root = handleize(base) || "bundle";
  for (let i = 0; i < 50; i++) {
    const h = i === 0 ? root : `${root}-${i + 1}`;
    const { data } = await sb.from("products").select("id").eq("handle", h).maybeSingle();
    if (!data || s(data.id) === ownProductId) return h;
  }
  return `${root}-${Date.now().toString(36)}`;
}

export async function saveBundle(input: BundleInput): Promise<R<{ itemId: string; handle: string }>> {
  await requireAdmin();
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
  const title = s(input.title).trim().slice(0, 200);
  const price = Math.round(n(input.price) * 100) / 100;
  const parts = new Map<string, number>();
  for (const c of input.components ?? []) {
    const q = Math.max(1, Math.min(99, Math.round(n(c.quantity))));
    if (c.itemId) parts.set(c.itemId, (parts.get(c.itemId) ?? 0) + q);
  }
  if (!title) return { ok: false, error: "title_required" };
  if (!(price > 0)) return { ok: false, error: "price_required" };
  if (parts.size < 2 && [...parts.values()].every((q) => q < 2)) return { ok: false, error: "two_items_required" };

  const sb = getServerSupabase();
  try {
    // Components must be real, sellable, and not bundles themselves.
    const { data: compRows } = await sb.from("inventory_items").select("id,product_name,variant_title,price,status").in("id", [...parts.keys()]);
    const comps = (compRows ?? []) as Row[];
    if (comps.length !== parts.size) return { ok: false, error: "component_not_found" };
    if (input.itemId && parts.has(input.itemId)) return { ok: false, error: "bundle_in_bundle" };
    const { data: nested } = await sb.from("bundle_components").select("bundle_item_id").in("bundle_item_id", [...parts.keys()]).limit(1);
    if (nested?.length) return { ok: false, error: "bundle_in_bundle" };
    const listTotal = comps.reduce((a, c) => a + n(c.price) * (parts.get(s(c.id)) ?? 1), 0);

    const auto = autoDescription(comps.map((c) => includeLine(parts.get(s(c.id)), c.product_name, c.variant_title)));
    // Written for the merchant when the field is empty, and rewritten when it
    // still holds the text written for the previous components (a quantity
    // or a piece changed). Anything a person typed is kept as it is.
    const typed = s(input.description).trim();
    const before = typed && input.itemId ? await previousAutoDescription(input.itemId) : null;
    const description = !typed || (before && sameLines(typed, before)) ? auto : typed;

    let itemId = input.itemId ?? null;
    let productId: string | null = null;
    if (itemId) {
      const { data: cur } = await sb.from("inventory_items").select("product_id").eq("id", itemId).maybeSingle();
      if (!cur) return { ok: false, error: "bundle_not_found" };
      productId = (cur.product_id as string) ?? null;
    }
    const handle = await uniqueHandle(title, productId);

    if (!productId) {
      const { data: p, error: pErr } = await sb
        .from("products")
        // The shop itself is a bundle's vendor (Settings → General): one build serves every store.
        .insert({ handle, title, description, status: input.status, product_type: "Bundle", vendor: (await getStoreName()) || null })
        .select("id")
        .single();
      if (pErr) return { ok: false, error: pErr.message };
      productId = s(p.id);
    } else {
      const { error: pErr } = await sb.from("products").update({ title, description, status: input.status }).eq("id", productId);
      if (pErr) return { ok: false, error: pErr.message };
    }

    const itemRow = {
      product_id: productId,
      product_name: title,
      variant_title: null,
      price,
      compare_at_price: listTotal > price ? Math.round(listTotal * 100) / 100 : null,
      tracked: false,
      status: input.status,
      image_url: input.imageUrl || null,
      category: "Bundles",
      product_type: "Bundle",
      description,
    };
    if (!itemId) {
      const { data: it, error: iErr } = await sb
        .from("inventory_items")
        .insert({ ...itemRow, sku: `BUNDLE-${Date.now().toString(36).toUpperCase()}` })
        .select("id")
        .single();
      if (iErr) return { ok: false, error: iErr.message };
      itemId = s(it.id);
    } else {
      const { error: iErr } = await sb.from("inventory_items").update(itemRow).eq("id", itemId);
      if (iErr) return { ok: false, error: iErr.message };
    }

    // Replace the component list.
    await sb.from("bundle_components").delete().eq("bundle_item_id", itemId);
    const { error: cErr } = await sb.from("bundle_components").insert(
      [...parts.entries()].map(([component, quantity], i) => ({ bundle_item_id: itemId, component_item_id: component, quantity, sort: i })),
    );
    if (cErr) return { ok: false, error: missingTable(cErr.message) ? "migration_missing" : /bundle_in_bundle/.test(cErr.message) ? "bundle_in_bundle" : cErr.message };

    invalidateCatalog();
    await writeAudit({
      action: input.itemId ? "bundle.update" : "bundle.create",
      subject: title,
      summary: `Bundle "${title}" at ${price} EGP: ${[...parts.values()].reduce((a, q) => a + q, 0)} pieces`,
      meta: { itemId, components: [...parts.entries()] },
    }).catch(() => {});
    return { ok: true, data: { itemId: itemId!, handle } };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

/** Take a bundle off sale and remove it. Its components are untouched. */
export async function deleteBundle(itemId: string): Promise<R> {
  await requireAdmin();
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
  const sb = getServerSupabase();
  const { data: item } = await sb.from("inventory_items").select("product_id,product_name").eq("id", itemId).maybeSingle();
  if (!item) return { ok: false, error: "bundle_not_found" };
  await sb.from("bundle_components").delete().eq("bundle_item_id", itemId);
  // Past orders hold the components, never the bundle variant, so the bundle
  // product can go; archive it rather than delete in case anything links it.
  await sb.from("inventory_items").update({ status: "archived" }).eq("id", itemId);
  if (item.product_id) await sb.from("products").update({ status: "archived" }).eq("id", s(item.product_id));
  invalidateCatalog();
  await writeAudit({ action: "bundle.delete", subject: s(item.product_name), summary: `Bundle "${s(item.product_name)}" archived` }).catch(() => {});
  return { ok: true, data: undefined };
}
