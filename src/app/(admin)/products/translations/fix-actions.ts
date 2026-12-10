"use server";

import { requireAdmin } from "@/lib/admin-guard";
import { currentActor } from "@/lib/audit";
import { getServerSupabase, isSupabaseConfigured } from "@/lib/supabase/server";
import { invalidateCatalog, forgetProductDetail } from "@/lib/storefront-data";
import { bracketsIn, fixText, handleOf, type FixAction } from "@/lib/source-fix";
import { planProducts, type PlanItem } from "@/lib/translation-backfill";

/**
 * Products → Translations: bulk fixes for the source problems that block a
 * translation. Flagged products are grouped by their bracketed text, and one
 * fix is applied to a whole group: the product's title (products.title) and
 * its description (products.description and every variant's own copy).
 *
 * - Only products in the group change: membership is worked out again on the
 *   server when the fix is applied, from the same flagged list.
 * - Each fix is written to admin_audit first, with every old and new text,
 *   and nothing is changed if that record cannot be written: it is what
 *   Undo restores from (admin_audit is append-only, so an undo is its own
 *   entry pointing back at the fix).
 * - A product whose row would be copied onto variants that differ from it
 *   (the 0073 trigger) is left out rather than having those variants
 *   overwritten; so is a title change that would move the product's address.
 * - Every write checks the text is still what the preview read, so an edit
 *   made in the meantime is never overwritten.
 */

type R<T> = { ok: true; data: T } | { ok: false; error: string };

const FIX = "translations.bulk_fix";
const UNDO = "translations.bulk_fix_undo";
const SAMPLES = 2;

export type FixGroup = { key: string; sample: string; count: number; products: { id: string; name: string }[] };
export type FixGroups = { groups: FixGroup[]; other: PlanItem[] };

type Variant = { id: string; description: string | null };
type Texts = { title: string; description: string | null; variants: Variant[] };
type Change = { id: string; name: string; before: Texts; after: Texts; productRow: boolean };
export type FixSample = { id: string; name: string; before: { title: string; description: string }; after: { title: string; description: string } };
export type FixPreview = { total: number; changing: number; skipped: { id: string; name: string; reason: string }[]; samples: FixSample[] };
export type FixRecord = {
  id: number;
  at: string;
  actor: string | null;
  sample: string;
  action: FixAction;
  replacement: string;
  count: number;
  undone: boolean;
};

const str = (v: unknown) => (v == null ? "" : String(v));

type Loaded = {
  item: PlanItem;
  row: Record<string, unknown>;
  variants: Record<string, unknown>[];
};

/** The flagged products, with their own rows and variants. */
async function loadFlagged(): Promise<{ loaded: Loaded[]; flagged: PlanItem[] }> {
  const sb = getServerSupabase();
  const plan = await planProducts(sb);
  const ids = plan.flagged.map((f) => f.id);
  const rows = new Map<string, Record<string, unknown>>();
  const vars = new Map<string, Record<string, unknown>[]>();
  for (let i = 0; i < ids.length; i += 200) {
    const part = ids.slice(i, i + 200);
    const [{ data: ps, error: pe }, { data: vs, error: ve }] = await Promise.all([
      sb.from("products").select("id,handle,title,description,vendor,product_type,status,tags").in("id", part),
      sb.from("inventory_items").select("id,product_id,product_name,description,vendor,product_type,status,tags").in("product_id", part),
    ]);
    if (pe) throw new Error(pe.message);
    if (ve) throw new Error(ve.message);
    for (const p of ps ?? []) rows.set(String(p.id), p);
    for (const v of vs ?? []) {
      const k = String(v.product_id);
      if (!vars.has(k)) vars.set(k, []);
      vars.get(k)!.push(v);
    }
  }
  const loaded = plan.flagged.filter((f) => rows.has(f.id)).map((item) => ({ item, row: rows.get(item.id)!, variants: vars.get(item.id) ?? [] }));
  return { loaded, flagged: plan.flagged };
}

/** Every bracket key in a product's own title and descriptions. */
function keysOf(l: Loaded): Map<string, string> {
  const out = new Map<string, string>();
  for (const t of [str(l.row.title), str(l.row.description), ...l.variants.map((v) => str(v.description))])
    for (const b of bracketsIn(t)) if (!out.has(b.key)) out.set(b.key, b.raw);
  return out;
}

/** Postgres `is distinct from` for the columns the 0073 trigger copies; tags as JSON. */
const same = (a: unknown, b: unknown) => (a == null || b == null ? a == null && b == null : JSON.stringify(a) === JSON.stringify(b));
function variantsMatchRow(l: Loaded): boolean {
  return l.variants.every(
    (v) =>
      same(l.row.title, v.product_name) &&
      same(l.row.vendor, v.vendor) &&
      same(l.row.product_type, v.product_type) &&
      same(l.row.status, v.status) &&
      same(l.row.tags, v.tags),
  );
}

/** What one fix does to one product, or why it is left out. */
function changeFor(l: Loaded, key: string, action: FixAction, replacement: string): Change | { id: string; name: string; reason: string } {
  const before: Texts = {
    title: str(l.row.title),
    description: (l.row.description as string | null) ?? null,
    variants: l.variants.map((v) => ({ id: String(v.id), description: (v.description as string | null) ?? null })),
  };
  let title = fixText(before.title, key, action, replacement, true);
  let titleNote = "";
  if (title !== before.title && (!title.trim() || handleOf(title) !== str(l.row.handle))) {
    // A new address is a rename, with redirects: that stays in the editor.
    title = before.title;
    titleNote = "title_kept";
  }
  const fix = (d: string | null) => (d == null ? null : fixText(d, key, action, replacement));
  const after: Texts = { title, description: fix(before.description), variants: before.variants.map((v) => ({ id: v.id, description: fix(v.description) })) };
  const productRow = after.title !== before.title || after.description !== before.description;
  const variantsChange = after.variants.some((v, i) => v.description !== before.variants[i].description);
  if (!productRow && !variantsChange) return { id: l.item.id, name: l.item.name, reason: titleNote || "nothing_to_change" };
  // Writing the product row copies it onto the variants (0073): only where they already agree.
  if (productRow && !variantsMatchRow(l)) return { id: l.item.id, name: l.item.name, reason: "variants_differ" };
  return { id: l.item.id, name: l.item.name, before, after, productRow };
}

/** The group's products and what the fix does to each. */
async function planFix(key: string, action: FixAction, replacement: string) {
  const { loaded } = await loadFlagged();
  const members = loaded.filter((l) => keysOf(l).has(key));
  const changes: Change[] = [];
  const skipped: { id: string; name: string; reason: string }[] = [];
  for (const l of members) {
    const c = changeFor(l, key, action, replacement);
    if ("reason" in c) skipped.push(c);
    else changes.push(c);
  }
  return { members, changes, skipped };
}

const firstDesc = (t: Texts) => str(t.variants.find((v) => v.description)?.description ?? t.description);

function validFix(key: string, action: string, replacement: string): string | null {
  if (!key || key.length > 220) return "bad_group";
  if (!["unbracket", "delete_line", "replace"].includes(action)) return "bad_action";
  if (replacement.length > 500) return "replacement_too_long";
  return null;
}

// ---- actions -------------------------------------------------------------------

/** Flagged products grouped by bracketed text; the rest (ml mismatches…) as a plain list. */
export async function getFixGroups(): Promise<R<FixGroups>> {
  await requireAdmin();
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
  try {
    const { loaded, flagged } = await loadFlagged();
    const groups = new Map<string, { samples: Map<string, number>; products: { id: string; name: string }[] }>();
    const inGroup = new Set<string>();
    for (const l of loaded) {
      for (const [key, raw] of keysOf(l)) {
        if (!groups.has(key)) groups.set(key, { samples: new Map(), products: [] });
        const g = groups.get(key)!;
        g.samples.set(raw, (g.samples.get(raw) ?? 0) + 1);
        g.products.push({ id: l.item.id, name: l.item.name });
        inGroup.add(l.item.id);
      }
    }
    const out: FixGroup[] = [...groups].map(([key, g]) => ({
      key,
      // The way most products wrote it.
      sample: [...g.samples].sort((a, b) => b[1] - a[1])[0][0],
      count: g.products.length,
      products: g.products,
    }));
    out.sort((a, b) => b.count - a.count || a.key.localeCompare(b.key));
    return { ok: true, data: { groups: out, other: flagged.filter((f) => !inGroup.has(f.id)) } };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

/** Before and after for the first products of a group, and what would be left out. No writes. */
export async function previewFix(key: string, action: FixAction, replacement = ""): Promise<R<FixPreview>> {
  await requireAdmin();
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
  const bad = validFix(key, action, replacement);
  if (bad) return { ok: false, error: bad };
  try {
    const { members, changes, skipped } = await planFix(key, action, replacement);
    return {
      ok: true,
      data: {
        total: members.length,
        changing: changes.length,
        skipped,
        samples: changes.slice(0, SAMPLES).map((c) => ({
          id: c.id,
          name: c.name,
          before: { title: c.before.title, description: firstDesc(c.before) },
          after: { title: c.after.title, description: firstDesc(c.after) },
        })),
      },
    };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

/** Write one product's texts, checking each is still `from`. False when it changed meanwhile. */
async function writeTexts(id: string, from: Texts, to: Texts, productRow: boolean): Promise<boolean> {
  const sb = getServerSupabase();
  if (productRow) {
    let q = sb.from("products").update({ title: to.title, description: to.description }).eq("id", id).eq("title", from.title);
    q = from.description == null ? q.is("description", null) : q.eq("description", from.description);
    const { data, error } = await q.select("id");
    if (error) throw new Error(error.message);
    if (!data?.length) return false;
  }
  // After a product-row write the trigger has copied its description onto
  // every variant, so each one is written back to its own text.
  for (let i = 0; i < to.variants.length; i++) {
    const v = to.variants[i];
    const was = from.variants[i]?.description ?? null;
    if (!productRow && v.description === was) continue;
    let q = sb.from("inventory_items").update({ description: v.description }).eq("id", v.id);
    if (!productRow) q = was == null ? q.is("description", null) : q.eq("description", was);
    const { error } = await q;
    if (error) throw new Error(error.message);
  }
  return true;
}

/** Apply a fix to the whole group. Recorded first; nothing changes if the record fails. */
export async function applyFix(key: string, action: FixAction, replacement = ""): Promise<R<{ changed: number; skipped: number; id: number }>> {
  await requireAdmin();
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
  const bad = validFix(key, action, replacement);
  if (bad) return { ok: false, error: bad };
  try {
    const sb = getServerSupabase();
    const { changes, skipped } = await planFix(key, action, replacement);
    if (!changes.length) return { ok: false, error: "nothing_to_change" };
    const sample = bracketsIn([changes[0].before.title, firstDesc(changes[0].before)].join("\n")).find((b) => b.key === key)?.raw ?? `[${key}]`;
    const { data: rec, error: aerr } = await sb
      .from("admin_audit")
      .insert({
        actor: await currentActor(),
        action: FIX,
        subject: sample.slice(0, 200),
        summary: `Bulk fix "${sample}" (${action}${action === "replace" ? ` → "${replacement}"` : ""}) on ${changes.length} product(s)`.slice(0, 1000),
        before_data: changes.map((c) => ({ id: c.id, name: c.name, productRow: c.productRow, ...c.before })),
        after_data: changes.map((c) => ({ id: c.id, ...c.after })),
        meta: { key, sample, action, replacement, count: changes.length },
      })
      .select("id")
      .single();
    if (aerr || !rec) return { ok: false, error: `audit_failed: ${aerr?.message ?? "no id"}` };

    let changed = 0;
    let meanwhile = 0;
    for (const c of changes) {
      if (await writeTexts(c.id, c.before, c.after, c.productRow)) changed++;
      else meanwhile++;
    }
    invalidateCatalog();
    forgetProductDetail();
    return { ok: true, data: { changed, skipped: skipped.length + meanwhile, id: Number(rec.id) } };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

/** The last 20 bulk fixes, newest first, each marked once undone. */
export async function listFixes(): Promise<R<FixRecord[]>> {
  await requireAdmin();
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
  try {
    const sb = getServerSupabase();
    const [{ data: fixes, error }, { data: undos }] = await Promise.all([
      sb.from("admin_audit").select("id,at,actor,meta").eq("action", FIX).order("at", { ascending: false }).limit(20),
      sb.from("admin_audit").select("meta").eq("action", UNDO).order("at", { ascending: false }).limit(200),
    ]);
    if (error) return { ok: false, error: error.message };
    const undone = new Set((undos ?? []).map((u) => Number((u.meta as Record<string, unknown>)?.undoes)));
    return {
      ok: true,
      data: (fixes ?? []).map((f) => {
        const m = (f.meta ?? {}) as Record<string, unknown>;
        return {
          id: Number(f.id),
          at: String(f.at),
          actor: (f.actor as string | null) ?? null,
          sample: str(m.sample),
          action: str(m.action) as FixAction,
          replacement: str(m.replacement),
          count: Number(m.count) || 0,
          undone: undone.has(Number(f.id)),
        };
      }),
    };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

/**
 * Put back the texts a fix changed. A product edited since the fix keeps
 * its edit (each write checks the text is still the fix's), and is counted.
 */
export async function undoFix(id: number): Promise<R<{ restored: number; kept: number }>> {
  await requireAdmin();
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
  if (!Number.isInteger(id) || id <= 0) return { ok: false, error: "bad_id" };
  try {
    const sb = getServerSupabase();
    const { data: rec, error } = await sb.from("admin_audit").select("id,action,before_data,after_data,meta").eq("id", id).maybeSingle();
    if (error) return { ok: false, error: error.message };
    if (!rec || rec.action !== FIX) return { ok: false, error: "not_found" };
    const { data: already } = await sb.from("admin_audit").select("id").eq("action", UNDO).contains("meta", { undoes: id }).limit(1);
    if (already?.length) return { ok: false, error: "already_undone" };

    type Saved = Texts & { id: string; productRow?: boolean };
    const before = (rec.before_data ?? []) as Saved[];
    const after = new Map(((rec.after_data ?? []) as Saved[]).map((a) => [a.id, a]));
    // Recorded first, like the fix: a second Undo is refused even if this one stops halfway.
    const { error: aerr } = await sb.from("admin_audit").insert({
      actor: await currentActor(),
      action: UNDO,
      subject: str((rec.meta as Record<string, unknown>)?.sample).slice(0, 200),
      summary: `Undo of bulk fix #${id}`,
      meta: { undoes: id },
    });
    if (aerr) return { ok: false, error: `audit_failed: ${aerr.message}` };

    let restored = 0;
    let kept = 0;
    for (const b of before) {
      const a = after.get(b.id);
      if (!a) continue;
      if (await writeTexts(b.id, a, b, Boolean(b.productRow))) restored++;
      else kept++;
    }
    invalidateCatalog();
    forgetProductDetail();
    return { ok: true, data: { restored, kept } };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}
