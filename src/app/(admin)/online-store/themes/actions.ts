"use server";

import JSZip from "jszip";
import { revalidatePath } from "next/cache";
import { getServerSupabase, isSupabaseConfigured } from "@/lib/supabase/server";
import * as storage from "@/lib/storage";
import { mimeForPath, pickEntry, type Theme, type ThemeStatus } from "@/lib/themes";
import { purgeThemeBundle, invalidatePublishedTheme } from "@/lib/theme-render-service";
import { requireAdmin, requireWrite } from "@/lib/admin-guard";
import { rescanThemeQuietly } from "@/lib/theme-scan";

const BUCKET = "themes";

type Row = Record<string, unknown>;

function rowToTheme(r: Row): Theme {
  const numOrNull = (v: unknown): number | null =>
    v === null || v === undefined ? null : Number(v);
  return {
    id: String(r.id),
    name: String(r.name ?? ""),
    version: (r.version as string) ?? null,
    status: (r.status as ThemeStatus) ?? "unpublished",
    isCurrent: Boolean(r.is_current),
    previewUrl: (r.preview_url as string) ?? null,
    entryPath: (r.entry_path as string) ?? null,
    storagePath: (r.storage_path as string) ?? null,
    sourceKind: (r.source_kind as "zip" | "html") ?? "zip",
    sizeBytes: numOrNull(r.size_bytes),
    fileCount: Number(r.file_count ?? 0),
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
  };
}

export type ThemeResult<T = void> =
  | { ok: true; data: T }
  | { ok: false; error: string };

function cleanEntryPath(p: string): string {
  return p.replace(/^\.?\//, "");
}
function isJunk(p: string): boolean {
  return (
    p.startsWith("__MACOSX/") ||
    p.endsWith("/.DS_Store") ||
    p.endsWith(".DS_Store") ||
    p.includes("/.git/")
  );
}

// ---- Reads ------------------------------------------------------------------
export async function listThemes(): Promise<ThemeResult<Theme[]>> {
  await requireAdmin("online_store");
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
  try {
    const supabase = getServerSupabase();
    const { data, error } = await supabase
      .from("themes")
      .select("*")
      .order("is_current", { ascending: false })
      .order("created_at", { ascending: false });
    if (error) return { ok: false, error: error.message };
    return { ok: true, data: (data ?? []).map(rowToTheme) };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

// ---- Upload + extract -------------------------------------------------------
export async function uploadTheme(form: FormData): Promise<ThemeResult<Theme>> {
  await requireWrite("online_store");
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
  try {
    const file = form.get("file");
    if (!(file instanceof File)) return { ok: false, error: "no_file" };
    const supabase = getServerSupabase();

    const themeId = crypto.randomUUID();
    const baseName = file.name.replace(/\.(zip|html?)$/i, "") || "theme";
    const isZip =
      /\.zip$/i.test(file.name) ||
      file.type.includes("zip") ||
      file.type === "application/x-zip-compressed";

    let entryPath: string | null = null;
    let fileCount = 0;

    if (isZip) {
      const zip = await JSZip.loadAsync(await file.arrayBuffer());
      const entries = Object.values(zip.files).filter(
        (e) => !e.dir && !isJunk(e.name),
      );
      if (entries.length === 0) return { ok: false, error: "empty_zip" };

      const paths: string[] = [];
      for (const entry of entries) {
        const rel = cleanEntryPath(entry.name);
        if (!rel) continue;
        const bytes = await entry.async("uint8array");
        const { error: upErr } = await storage.upload(BUCKET, `${themeId}/${rel}`, bytes, {
          contentType: mimeForPath(rel),
          upsert: true,
          // Theme assets are immutable per URL (edits bust via the ?v= token
          // the renderer appends), so let browsers/CDN keep them for a year.
          cacheControl: "31536000",
        });
        if (upErr) return { ok: false, error: upErr };
        paths.push(rel);
      }
      fileCount = paths.length;
      entryPath = pickEntry(paths);
    } else if (/\.html?$/i.test(file.name) || file.type.includes("html")) {
      const rel = "index.html";
      const bytes = new Uint8Array(await file.arrayBuffer());
      const { error: upErr } = await storage.upload(BUCKET, `${themeId}/${rel}`, bytes, {
        contentType: "text/html; charset=utf-8",
        upsert: true,
        cacheControl: "31536000",
      });
      if (upErr) return { ok: false, error: upErr };
      entryPath = rel;
      fileCount = 1;
    } else {
      return { ok: false, error: "unsupported_type" };
    }

    const previewUrl = entryPath
      ? storage.publicUrl(BUCKET, `${themeId}/${entryPath}`)
      : null;

    const { data, error } = await supabase
      .from("themes")
      .insert({
        id: themeId,
        name: baseName,
        status: "unpublished",
        is_current: false,
        preview_url: previewUrl,
        entry_path: entryPath,
        storage_path: themeId,
        source_kind: isZip ? "zip" : "html",
        size_bytes: file.size,
        file_count: fileCount,
      })
      .select("*")
      .single();
    if (error) {
      await removeFolder(themeId);
      return { ok: false, error: error.message };
    }
    await purgeThemeBundle(themeId);
    // Translate & Adapt: register the theme's translatable keys (quietly; an
    // upload never fails on this, and without 0096 it does nothing).
    await rescanThemeQuietly(themeId, baseName);
    // A first upload (with nothing published yet) becomes the storefront's
    // fallback theme, so drop the cached published-theme id too.
    invalidatePublishedTheme();
    revalidatePath("/online-store/themes");
    return { ok: true, data: rowToTheme(data) };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

// ---- Publish / unpublish ----------------------------------------------------
export async function publishTheme(id: string): Promise<ThemeResult> {
  await requireWrite("online_store");
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
  try {
    const supabase = getServerSupabase();
    // The DB trigger demotes any other current theme automatically.
    const { error } = await supabase
      .from("themes")
      .update({ is_current: true, status: "published" })
      .eq("id", id);
    if (error) return { ok: false, error: error.message };
    // The live storefront resolves its theme through a cached lookup — force it
    // to pick up the newly published theme on the next request.
    invalidatePublishedTheme();
    // Translate & Adapt: the live theme's keys are the ones the dashboard lists.
    await rescanThemeQuietly(id);
    revalidatePath("/online-store/themes");
    return { ok: true, data: undefined };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

export async function renameTheme(id: string, name: string): Promise<ThemeResult> {
  await requireWrite("online_store");
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
  try {
    const supabase = getServerSupabase();
    const { error } = await supabase
      .from("themes")
      .update({ name: name.trim() })
      .eq("id", id);
    if (error) return { ok: false, error: error.message };
    revalidatePath("/online-store/themes");
    return { ok: true, data: undefined };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

// ---- Inspect (list files for the theme inspector) --------------------------
export type ThemeFile = { path: string; url: string; size: number };

export async function listThemeFiles(
  id: string,
): Promise<ThemeResult<{ files: ThemeFile[] }>> {
  await requireAdmin("online_store");
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
  try {
    const supabase = getServerSupabase();
    const { data: row } = await supabase
      .from("themes")
      .select("storage_path")
      .eq("id", id)
      .single();
    const prefix = (row?.storage_path as string) || id;

    const files: ThemeFile[] = (await storage.listAll(BUCKET, prefix)).map((f) => ({
      path: f.path.slice(prefix.length + 1),
      url: storage.publicUrl(BUCKET, f.path),
      size: f.size,
    }));
    return { ok: true, data: { files } };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

// ---- Delete (storage folder + row) -----------------------------------------
async function removeFolder(prefix: string) {
  const paths = (await storage.listAll(BUCKET, prefix)).map((f) => f.path);
  if (paths.length) await storage.remove(BUCKET, paths);
}

export async function deleteTheme(id: string): Promise<ThemeResult> {
  await requireWrite("online_store");
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
  try {
    const supabase = getServerSupabase();
    const { data: row } = await supabase
      .from("themes")
      .select("storage_path")
      .eq("id", id)
      .single();
    const prefix = (row?.storage_path as string) || id;
    await removeFolder(prefix);
    const { error } = await supabase.from("themes").delete().eq("id", id);
    if (error) return { ok: false, error: error.message };
    await purgeThemeBundle(id);
    // Deleting the live/fallback theme changes which theme the storefront serves.
    invalidatePublishedTheme();
    revalidatePath("/online-store/themes");
    return { ok: true, data: undefined };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}
