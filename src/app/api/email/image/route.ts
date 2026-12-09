import sharp from "sharp";
import { cropHosts, siteBase } from "@/lib/email-links";

export const runtime = "nodejs";

/**
 * A picture in an email, cut to its shape: Gmail and Outlook ignore
 * aspect-ratio and object-fit (and Outlook ignores border-radius), so the
 * square, circle and rounded shapes are made here as a real JPEG.
 *
 *   /api/email/image?src=<picture>&shape=square|circle|rounded|arch&w=<shown width px>&bg=<hex>
 *
 * The picture is drawn at twice the shown width (sharp on high-density
 * screens); corners outside a circle or rounded shape get `bg`, the colour
 * behind the picture.
 *
 * Only this store's own picture hosts are read (cropHosts: the site, its media
 * storage, its Supabase project), redirects are not followed, and at most
 * 12 MB is read. The sender only points shaped pictures here when their host
 * is one of those; any other picture is sent as it is.
 */

const MAX_BYTES = 12 * 1024 * 1024;
const SHAPES = new Set(["square", "circle", "rounded", "arch"]);

function allowed(u: URL): boolean {
  const local = u.hostname === "localhost" || u.hostname === "127.0.0.1";
  if (u.protocol !== "https:" && !(u.protocol === "http:" && local)) return false;
  if (u.username || u.password) return false;
  return cropHosts().includes(u.hostname.toLowerCase());
}

/** The body, or null when it is bigger than `max` (counted as it arrives, not trusted from content-length). */
async function readCapped(r: Response, max: number): Promise<Buffer | null> {
  if (Number(r.headers.get("content-length") ?? 0) > max) return null;
  if (!r.body) return null;
  const reader = r.body.getReader();
  const parts: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel().catch(() => {});
      return null;
    }
    parts.push(value);
  }
  return Buffer.concat(parts);
}

const hex = (v: string | null) => (/^[0-9a-f]{6}$/i.test(v ?? "") ? `#${v}` : "#ffffff");

export async function GET(req: Request) {
  const self = new URL(req.url);
  const q = self.searchParams;
  const shape = q.get("shape") ?? "square";
  const shown = Math.min(600, Math.max(40, Math.round(Number(q.get("w")) || 300)));
  const bg = hex(q.get("bg"));
  let src: URL;
  try {
    // A path is a picture on this store's site.
    src = new URL(q.get("src") ?? "", siteBase() || self.origin);
  } catch {
    return new Response("bad src", { status: 400 });
  }
  if (!SHAPES.has(shape) || !allowed(src)) return new Response("not allowed", { status: 400 });

  // No redirects: a redirect could point the server at a host that isn't allowed.
  const r = await fetch(src, { redirect: "error", signal: AbortSignal.timeout(10000) }).catch(() => null);
  const bytes = r?.ok && (r.headers.get("content-type") ?? "image/").startsWith("image/") ? await readCapped(r, MAX_BYTES).catch(() => null) : null;
  if (!bytes) {
    // Can't read it: the picture as it is, rather than a broken image.
    return Response.redirect(src.toString(), 302);
  }
  const size = shown * 2;
  try {
    let img: ReturnType<typeof sharp>;
    const w = size;
    let h = size;
    if (shape === "rounded") {
      // Rounded keeps the picture's own proportions; only the corners change (12px as shown).
      const meta = await sharp(bytes).metadata();
      h = Math.max(1, Math.round((size * (meta.height ?? size)) / (meta.width ?? size)));
      img = sharp(bytes).resize(w, h, { fit: "fill" });
    } else {
      // Arch is a portrait 4:5 picture; square and circle are 1:1.
      if (shape === "arch") h = Math.round(size * 1.25);
      img = sharp(bytes).resize(w, h, { fit: "cover", position: "attention" });
    }
    if (shape !== "square") {
      const rx = shape === "circle" ? w / 2 : 24;
      // Arch: a half circle over the width on top, square corners at the bottom.
      const r = w / 2;
      const outline = shape === "arch" ? `<path d="M0 ${r} A${r} ${r} 0 0 1 ${w} ${r} V${h} H0 Z"/>` : `<rect width="${w}" height="${h}" rx="${rx}" ry="${rx}"/>`;
      const mask = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">${outline}</svg>`);
      img = sharp(await img.ensureAlpha().composite([{ input: mask, blend: "dest-in" }]).png().toBuffer());
    }
    const jpeg = await img.flatten({ background: bg }).jpeg({ quality: 80, mozjpeg: true, progressive: true }).toBuffer();
    return new Response(new Uint8Array(jpeg), { headers: { "Content-Type": "image/jpeg", "Cache-Control": "public, max-age=604800" } });
  } catch {
    return Response.redirect(src.toString(), 302);
  }
}
