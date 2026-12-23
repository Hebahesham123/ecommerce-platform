import JSZip from "jszip";
import { requireAdmin } from "@/lib/admin-guard";
import { getServerSupabase, isSupabaseConfigured } from "@/lib/supabase/server";
import * as storage from "@/lib/storage";
import {
  attachmentHeader,
  downloadProblem,
  isJunkPath,
  themeZipName,
  zipEntryPath,
} from "@/lib/theme-download";

export const dynamic = "force-dynamic";

const BUCKET = "themes";

/**
 * A website theme, back out as the zip it went in as.
 *
 *   /online-store/themes/<id>/download
 *
 * Upload has existed since 0003 and there was never a way back, so a theme
 * that had been edited in the code editor existed in exactly one place — this
 * deployment's storage bucket. Keeping a copy, handing the theme to somebody
 * else, or moving it to another store all needed this.
 *
 * A route rather than a server action: an action returns a value, which for a
 * theme full of photography means base64 through the React payload, and a
 * browser already knows how to save a response with Content-Disposition on it.
 * Under /online-store/*, so Caddy asks for the dashboard password first; the
 * requireAdmin below is the second lock, as on every admin action.
 */
export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    await requireAdmin("online_store");
  } catch {
    return text("Unauthorized", 401);
  }

  const { id } = await ctx.params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return text("Unknown theme", 400);
  if (!isSupabaseConfigured()) return text("Store is not configured", 503);

  const { data: row, error } = await getServerSupabase()
    .from("themes")
    .select("name,storage_path")
    .eq("id", id)
    .maybeSingle();
  if (error) return text("Could not read the theme", 500);
  if (!row) return text("Theme not found", 404);

  const theme = row as { name?: string | null; storage_path?: string | null };
  const prefix = (theme.storage_path ?? "").trim() || id;

  const files = (await storage.listAll(BUCKET, prefix)).filter(
    (f) => !isJunkPath(zipEntryPath(prefix, f.path) || f.path),
  );

  // Refused from the listing's own sizes, so an oversized theme never starts
  // downloading — a zip is assembled whole in memory before any of it is sent.
  const problem = downloadProblem(files);
  if (problem === "theme_empty") return text("This theme has no files to download", 404);
  if (problem === "theme_too_big") return text("This theme is too large to zip", 413);

  const zip = new JSZip();
  /*
   * Six at a time.
   *
   * Dawn is about 130 files: one at a time is a visibly slow download, and all
   * at once is 130 simultaneous requests at the storage provider, which is how
   * a download turns into a rate-limit error instead of a file.
   */
  const queue = [...files];
  const workers = Array.from({ length: Math.min(6, queue.length) }, async () => {
    for (;;) {
      const next = queue.shift();
      if (!next) return;
      const rel = zipEntryPath(prefix, next.path);
      if (!rel) continue;
      const { data, error: dlErr } = await storage.download(BUCKET, next.path);
      // One unreadable file does not cost her the other hundred and twenty-nine.
      // It is left out rather than faked, and the note at the end says so.
      if (dlErr || !data) continue;
      zip.file(rel, await data.arrayBuffer());
    }
  });
  await Promise.all(workers);

  const got = Object.values(zip.files).filter((f) => !f.dir).length;
  if (got === 0) return text("None of this theme's files could be read", 502);
  if (got < files.length) {
    zip.file(
      "DOWNLOAD-NOTES.txt",
      [
        `${files.length - got} of ${files.length} files could not be read and are`,
        "missing from this zip. Everything else is here and complete.",
        "",
        "Re-running the download usually fixes it; if it does not, the files are",
        "gone from storage rather than merely unavailable.",
      ].join("\n"),
    );
  }

  const body = await zip.generateAsync({
    type: "nodebuffer",
    compression: "DEFLATE",
    compressionOptions: { level: 6 },
  });

  return new Response(new Uint8Array(body), {
    status: 200,
    headers: {
      "Content-Type": "application/zip",
      "Content-Length": String(body.length),
      "Content-Disposition": attachmentHeader(themeZipName(theme.name ?? "")),
      "Cache-Control": "no-store",
    },
  });
}

function text(message: string, status: number) {
  return new Response(message, {
    status,
    headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" },
  });
}
