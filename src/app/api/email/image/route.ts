import sharp from "sharp";
import { siteBase } from "@/lib/email-links";

export const runtime = "nodejs";

/**
 * A picture in an email, cut to its shape: Gmail and Outlook ignore
 * aspect-ratio and object-fit (and Outlook ignores border-radius), so the
 * square, circle and rounded shapes are made here as a real JPEG.
 *
 *   /api/email/image?src=<picture>&shape=square|circle|rounded&w=<shown width px>&bg=<hex>
 *
 * The picture is drawn at twice the shown width (sharp on high-density
 * screens); corners outside a circle or rounded shape get `bg`, the colour
 * behind the picture. Only the store's own picture hosts are read.
 */

const MAX_BYTES = 12 * 1024 * 1024;
const SHAPES = new Set(["square", "circle", "rounded"]);

function allowed(u: URL, self: URL): boolean {
  if (u.protocol !== "https:" && !(u.protocol === "http:" && (u.hostname === "localhost" || u.hostname === "127.0.0.1"))) return false;
  const own = new URL(siteBase());
  const h = u.hostname.toLowerCase();
  return h === own.hostname || h === self.hostname || h.endsWith(".supabase.co") || h === "cdn.shopify.com";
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
    src = new URL(q.get("src") ?? "", self.origin);
  } catch {
    return new Response("bad src", { status: 400 });
  }
  if (!SHAPES.has(shape) || !allowed(src, self)) return new Response("not allowed", { status: 400 });

  const r = await fetch(src, { signal: AbortSignal.timeout(10000) }).catch(() => null);
  const len = Number(r?.headers.get("content-length") ?? 0);
  if (!r?.ok || len > MAX_BYTES || !(r.headers.get("content-type") ?? "image/").startsWith("image/")) {
    // Can't read it: the picture as it is, rather than a broken image.
    return Response.redirect(src.toString(), 302);
  }
  const bytes = Buffer.from(await r.arrayBuffer());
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
      img = sharp(bytes).resize(w, h, { fit: "cover", position: "attention" });
    }
    if (shape !== "square") {
      const rx = shape === "circle" ? w / 2 : 24;
      const mask = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="${w}" height="${h}" rx="${rx}" ry="${rx}"/></svg>`);
      img = sharp(await img.ensureAlpha().composite([{ input: mask, blend: "dest-in" }]).png().toBuffer());
    }
    const jpeg = await img.flatten({ background: bg }).jpeg({ quality: 80, mozjpeg: true, progressive: true }).toBuffer();
    return new Response(new Uint8Array(jpeg), { headers: { "Content-Type": "image/jpeg", "Cache-Control": "public, max-age=604800" } });
  } catch {
    return Response.redirect(src.toString(), 302);
  }
}
