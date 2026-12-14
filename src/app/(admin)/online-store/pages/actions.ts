"use server";

import { revalidatePath } from "next/cache";
import { requireAdmin } from "@/lib/admin-guard";
import { getServerSupabase, isSupabaseConfigured } from "@/lib/supabase/server";
import { invalidateStorePages, safeBody } from "@/lib/store-pages-server";
import {
  normalizeHandle,
  pageProblem,
  type PageKind,
  type StorePage,
} from "@/lib/store-pages";

export type PageResult<T = void> =
  | { ok: true; data: T }
  | { ok: false; error: string };

function mapError(message: string): string {
  return /relation .*store_pages.* does not exist|could not find the table/i.test(message)
    ? "migration_missing"
    : message;
}

function rowToPage(r: Record<string, unknown>): StorePage {
  return {
    id: String(r.id ?? ""),
    kind: (r.kind === "policy" ? "policy" : "page") as PageKind,
    handle: normalizeHandle(r.handle),
    title: String(r.title ?? ""),
    body: String(r.body ?? ""),
    published: Boolean(r.published),
    updatedAt: r.updated_at ? String(r.updated_at) : undefined,
  };
}

export async function listPages(): Promise<PageResult<StorePage[]>> {
  await requireAdmin();
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
  try {
    const supabase = getServerSupabase();
    const { data, error } = await supabase
      .from("store_pages")
      .select("id, kind, handle, title, body, published, updated_at")
      .order("kind", { ascending: true })
      .order("handle", { ascending: true });
    if (error) return { ok: false, error: mapError(error.message) };
    return { ok: true, data: (data ?? []).map((r) => rowToPage(r as Record<string, unknown>)) };
  } catch (e) {
    return { ok: false, error: mapError((e as Error).message) };
  }
}

/** Everything already taken, so pageProblem can see a clash before the index does. */
async function others(): Promise<{ id: string; kind: PageKind; handle: string }[]> {
  const res = await listPages();
  return res.ok ? res.data.map((p) => ({ id: p.id, kind: p.kind, handle: p.handle })) : [];
}

export async function savePage(input: {
  id?: string;
  kind: PageKind;
  handle: string;
  title: string;
  body: string;
  published: boolean;
}): Promise<PageResult<StorePage>> {
  await requireAdmin();
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };

  const handle = normalizeHandle(input.handle || input.title);
  const problem = pageProblem(
    { kind: input.kind, handle, title: input.title },
    await others(),
    input.id,
  );
  if (problem) return { ok: false, error: problem };

  try {
    const supabase = getServerSupabase();
    const row = {
      kind: input.kind,
      handle,
      title: String(input.title).trim(),
      // Sanitized on the way in as well as on the way out: the stored row is
      // what a later export or a direct read would hand on, and it should not
      // be carrying a script even if nothing renders it today.
      body: safeBody(input.body),
      published: Boolean(input.published),
    };
    const q = input.id
      ? supabase.from("store_pages").update(row).eq("id", input.id).select().single()
      : supabase.from("store_pages").insert(row).select().single();
    const { data, error } = await q;
    if (error) return { ok: false, error: mapError(error.message) };
    invalidateStorePages();
    revalidatePath("/online-store/pages");
    return { ok: true, data: rowToPage(data as Record<string, unknown>) };
  } catch (e) {
    return { ok: false, error: mapError((e as Error).message) };
  }
}

export async function deletePage(id: string): Promise<PageResult> {
  await requireAdmin();
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
  try {
    const supabase = getServerSupabase();
    const { error } = await supabase.from("store_pages").delete().eq("id", id);
    if (error) return { ok: false, error: mapError(error.message) };
    invalidateStorePages();
    revalidatePath("/online-store/pages");
    return { ok: true, data: undefined };
  } catch (e) {
    return { ok: false, error: mapError((e as Error).message) };
  }
}

export async function setPagePublished(
  id: string,
  published: boolean,
): Promise<PageResult> {
  await requireAdmin();
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
  try {
    const supabase = getServerSupabase();
    const { error } = await supabase
      .from("store_pages")
      .update({ published })
      .eq("id", id);
    if (error) return { ok: false, error: mapError(error.message) };
    invalidateStorePages();
    revalidatePath("/online-store/pages");
    return { ok: true, data: undefined };
  } catch (e) {
    return { ok: false, error: mapError((e as Error).message) };
  }
}
