import "server-only";
import { getServerSupabase } from "@/lib/supabase/server";
import * as storage from "@/lib/storage";
import { mimeForPath } from "@/lib/themes";

/**
 * Writing one theme file, the way the code editor does: the uploaded original
 * is kept in theme_file_edits the first time a file is touched, so "Revert"
 * can always put it back. Shared by the code editor and the hardcoded-text
 * tool (Translate & Adapt), so both leave the same trail.
 */

const BUCKET = "themes";

/** Storage prefix for a theme (paths are relative to it). */
export async function themePrefix(themeId: string): Promise<string> {
  const { data } = await getServerSupabase().from("themes").select("storage_path").eq("id", themeId).maybeSingle();
  return (data?.storage_path as string) || themeId;
}

/** A theme file as text, or null. */
export async function readThemeSource(themeId: string, path: string, prefix?: string): Promise<string | null> {
  const { data, error } = await storage.download(BUCKET, `${prefix ?? (await themePrefix(themeId))}/${path}`);
  if (error || !data) return null;
  return data.text();
}

export type WriteResult = {
  /** An edit history row exists for this file (Revert works). */
  modified: boolean;
  /** This write created that row (the file had never been edited). */
  createdOriginal: boolean;
};

/** Keep the original (once), then upload the new content. Throws on a storage error. */
export async function writeThemeFile(themeId: string, path: string, content: string, prefix?: string): Promise<WriteResult> {
  const sb = getServerSupabase();
  const pre = prefix ?? (await themePrefix(themeId));
  const full = `${pre}/${path}`;
  let modified = true;
  let createdOriginal = false;
  try {
    const { data: existing } = await sb.from("theme_file_edits").select("id").eq("theme_id", themeId).eq("path", path).maybeSingle();
    if (!existing) {
      const { data: current } = await storage.download(BUCKET, full);
      const originalContent = current ? await current.text() : "";
      const { error } = await sb.from("theme_file_edits").insert({ theme_id: themeId, path, original_content: originalContent });
      createdOriginal = !error;
      if (error) modified = false;
    }
  } catch {
    // No edit history table: saving still works, revert just won't.
    modified = false;
  }
  // Liquid and JSON are read by the renderer, not by browsers: a short cache.
  const isSource = /\.(liquid|json)$/i.test(path);
  const { error } = await storage.upload(BUCKET, full, new TextEncoder().encode(content), {
    contentType: mimeForPath(path),
    upsert: true,
    cacheControl: isSource ? "60" : "31536000",
  });
  if (error) throw new Error(error);
  return { modified, createdOriginal };
}

/** Undo one writeThemeFile: the previous content back, and the history row
 *  dropped again if that write had created it. */
export async function undoThemeWrite(themeId: string, path: string, previous: string, w: WriteResult, prefix?: string): Promise<void> {
  const pre = prefix ?? (await themePrefix(themeId));
  const { error } = await storage.upload(BUCKET, `${pre}/${path}`, new TextEncoder().encode(previous), {
    contentType: mimeForPath(path),
    upsert: true,
    cacheControl: "60",
  });
  if (error) throw new Error(error);
  if (w.createdOriginal) await getServerSupabase().from("theme_file_edits").delete().eq("theme_id", themeId).eq("path", path);
}

/** Which of these paths have an uploaded original kept (can be reverted). */
export async function editedPaths(themeId: string): Promise<Set<string>> {
  try {
    const { data } = await getServerSupabase().from("theme_file_edits").select("path").eq("theme_id", themeId);
    return new Set((data ?? []).map((r) => String(r.path)));
  } catch {
    return new Set();
  }
}
