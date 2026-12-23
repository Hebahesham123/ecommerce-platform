"use server";

import { requireAdmin, requireWrite } from "@/lib/admin-guard";
import { currentActor } from "@/lib/audit";
import { getServerSupabase, isSupabaseConfigured } from "@/lib/supabase/server";
import { invalidateCatalog, forgetProductDetail } from "@/lib/storefront-data";
import { bracketFamily, bracketsIn, changeFor, changeHunks, keysOf, type Change, type FixAction, type FixProduct, type Seg, type Skip, type Texts } from "@/lib/source-fix";
import { planProducts, syncIsScoped, type PlanItem } from "@/lib/translation-backfill";

/**
 * Products → Translations: bulk fixes for the source problems that block a
 * translation. Flagged products are grouped by their bracketed text, and one
 * fix is applied to a whole group.
 *
 * What is written depends on whether migration 0089 is applied
 * (products_sync_is_scoped()):
 * - With 0089, descriptions are fixed where the store reads them: each
 *   variant's own description (inventory_items), row by row. The products row
 *   is not written for a description fix, so nothing is copied onto the
 *   variants. It is written only for a title fix (or when no variant has a
 *   description of its own, so the row's is the one shown), and then only
 *   where the variants already agree with it - writing the row copies it onto
 *   them; otherwise the title is kept and the descriptions are still fixed.
 * - Without 0089 (every products update is copied onto the variants), the
 *   behaviour is unchanged: the product row and the variants are written,
 *   and products whose variants differ from their row are left out.
 *
 * - Only products in the group change: membership is worked out again on the
 *   server when the fix is applied.
 * - Each fix is written to admin_audit first, with every old and new text,
 *   and nothing is changed if that record cannot be written: it is what
 *   Undo restores from (admin_audit is append-only, so an undo is its own
 *   entry pointing back at the fix).
 * - A title change that would move the product's address is not made.
 * - Every write checks the text is still what the preview read, so an edit
 *   made in the meantime is never overwritten.
 */

type R<T> = { ok: true; data: T } | { ok: false; error: string };

const FIX = "translations.bulk_fix";
const UNDO = "translations.bulk_fix_undo";
const SAMPLES = 3;

export type FixGroup = { key: string; sample: string; count: number; related: boolean; products: { id: string; name: string }[] };
export type FixGroups = { groups: FixGroup[]; other: PlanItem[] };

export type FixSample = {
  id: string;
  name: string;
  /** Where the title changes, ±120 characters around each change. */
  title: Seg[][];
  /** Where the description changes (the first one that does). */
  description: Seg[][];
  /** How many variants' descriptions change; whether the products row is written. */
  variants: number;
  productRow: boolean;
  note?: string;
};
export type FixPreview = {
  total: number;
  changing: number;
  /** 0089 applied: descriptions are written on the variants only. */
  scoped: boolean;
  skipped: Skip[];
  /** Products that change, but not completely (title kept…). */
  partial: Skip[];
  samples: FixSample[];
};
export type FixRecord = {
  id: number;
  at: string;
  actor: string | null;
  sample: string;
  /** FixAction, or "delete_line" for fixes made before it was replaced. */
  action: string;
  replacement: string;
  count: number;
  undone: boolean;
};

const str = (v: unknown) => (v == null ? "" : String(v));

type Loaded = FixProduct & { item: PlanItem };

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

/** The group's products and what the fix does to each. */
async function planFix(key: string, action: FixAction, replacement: string) {
  const scoped = await syncIsScoped(getServerSupabase());
  const { loaded } = await loadFlagged();
  const members = loaded.filter((l) => keysOf(l, scoped).has(key));
  const changes: Change[] = [];
  const skipped: Skip[] = [];
  for (const l of members) {
    const c = changeFor(l, key, action, replacement, scoped);
    if ("reason" in c) skipped.push(c);
    else changes.push(c);
  }
  return { scoped, members, changes, skipped };
}

const firstDesc = (t: Texts) => str(t.variants.find((v) => v.description)?.description ?? t.description);

/** The first description the change alters, before and after: a variant's, else the row's. */
function changedDesc(c: Change): [string, string] {
  const i = c.after.variants.findIndex((v, j) => v.description !== c.before.variants[j].description);
  if (i >= 0) return [str(c.before.variants[i].description), str(c.after.variants[i].description)];
  return [str(c.before.description), str(c.after.description)];
}

function validFix(key: string, action: string, replacement: string): string | null {
  if (!key || key.length > 220) return "bad_group";
  if (!["unbracket", "delete_sentence", "replace"].includes(action)) return "bad_action";
  if (replacement.length > 500) return "replacement_too_long";
  return null;
}

// ---- actions -------------------------------------------------------------------

/**
 * Flagged products grouped by bracketed text; the rest (ml mismatches…) as a
 * plain list. Related groups (same text before the first "/" or ",") are
 * listed together, the family with the biggest group first.
 */
export async function getFixGroups(): Promise<R<FixGroups>> {
  await requireAdmin("products");
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
  try {
    const scoped = await syncIsScoped(getServerSupabase());
    const { loaded, flagged } = await loadFlagged();
    const groups = new Map<string, { samples: Map<string, number>; products: { id: string; name: string }[] }>();
    const inGroup = new Set<string>();
    for (const l of loaded) {
      for (const [key, raw] of keysOf(l, scoped)) {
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
      related: false,
      products: g.products,
    }));
    const biggest = new Map<string, number>();
    for (const g of out) biggest.set(bracketFamily(g.key), Math.max(biggest.get(bracketFamily(g.key)) ?? 0, g.count));
    out.sort((a, b) => {
      const fa = bracketFamily(a.key);
      const fb = bracketFamily(b.key);
      return biggest.get(fb)! - biggest.get(fa)! || fa.localeCompare(fb) || b.count - a.count || a.key.localeCompare(b.key);
    });
    for (let i = 1; i < out.length; i++) out[i].related = bracketFamily(out[i].key) === bracketFamily(out[i - 1].key);
    return { ok: true, data: { groups: out, other: flagged.filter((f) => !inGroup.has(f.id)) } };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

/** What would change for the first products of a group, and what would be left out and why. No writes. */
export async function previewFix(key: string, action: FixAction, replacement = ""): Promise<R<FixPreview>> {
  await requireAdmin("products");
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
  const bad = validFix(key, action, replacement);
  if (bad) return { ok: false, error: bad };
  try {
    const { scoped, members, changes, skipped } = await planFix(key, action, replacement);
    return {
      ok: true,
      data: {
        total: members.length,
        changing: changes.length,
        scoped,
        skipped,
        partial: changes.filter((c) => c.note).map((c) => ({ id: c.id, name: c.name, reason: c.note! })),
        samples: changes.slice(0, SAMPLES).map((c) => {
          const [db, da] = changedDesc(c);
          return {
            id: c.id,
            name: c.name,
            title: changeHunks(c.before.title, c.after.title),
            description: changeHunks(db, da),
            variants: c.after.variants.filter((v, j) => v.description !== c.before.variants[j].description).length,
            productRow: c.productRow,
            note: c.note,
          };
        }),
      },
    };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

/**
 * Write one product's texts, checking each is still `from`. False when any
 * of them changed meanwhile (those are left as they are).
 * The products row is written only when `productRow`, and only the columns
 * that change; after such a write the trigger has copied the row onto every
 * variant, so each variant is written back to its own text.
 */
async function writeTexts(id: string, from: Texts, to: Texts, productRow: boolean): Promise<boolean> {
  const sb = getServerSupabase();
  let wroteRow = false;
  if (productRow) {
    const patch: Record<string, unknown> = {};
    if (to.title !== from.title) patch.title = to.title;
    if (to.description !== from.description) patch.description = to.description;
    if (Object.keys(patch).length) {
      let q = sb.from("products").update(patch).eq("id", id).eq("title", from.title);
      q = from.description == null ? q.is("description", null) : q.eq("description", from.description);
      const { data, error } = await q.select("id");
      if (error) throw new Error(error.message);
      if (!data?.length) return false;
      wroteRow = true;
    }
  }
  let all = true;
  for (let i = 0; i < to.variants.length; i++) {
    const v = to.variants[i];
    const was = from.variants[i]?.description ?? null;
    if (!wroteRow && v.description === was) continue;
    let q = sb.from("inventory_items").update({ description: v.description }).eq("id", v.id);
    if (!wroteRow) q = was == null ? q.is("description", null) : q.eq("description", was);
    const { data, error } = await q.select("id");
    if (error) throw new Error(error.message);
    if (!data?.length) all = false;
  }
  return all;
}

/** Apply a fix to the whole group. Recorded first; nothing changes if the record fails. */
export async function applyFix(key: string, action: FixAction, replacement = ""): Promise<R<{ changed: number; skipped: number; id: number }>> {
  await requireWrite("products");
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
  const bad = validFix(key, action, replacement);
  if (bad) return { ok: false, error: bad };
  try {
    const sb = getServerSupabase();
    const { scoped, changes, skipped } = await planFix(key, action, replacement);
    if (!changes.length) return { ok: false, error: "nothing_to_change" };
    const sample = bracketsIn([changes[0].before.title, firstDesc(changes[0].before), str(changes[0].before.description)].join("\n")).find((b) => b.key === key)?.raw ?? `[${key}]`;
    const { data: rec, error: aerr } = await sb
      .from("admin_audit")
      .insert({
        actor: await currentActor(),
        action: FIX,
        subject: sample.slice(0, 200),
        summary: `Bulk fix "${sample}" (${action}${action === "replace" ? ` → "${replacement}"` : ""}) on ${changes.length} product(s)`.slice(0, 1000),
        before_data: changes.map((c) => ({ id: c.id, name: c.name, productRow: c.productRow, ...c.before })),
        after_data: changes.map((c) => ({ id: c.id, ...c.after })),
        meta: { key, sample, action, replacement, count: changes.length, scoped },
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
  await requireAdmin("products");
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
          action: str(m.action),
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
  await requireWrite("products");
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
