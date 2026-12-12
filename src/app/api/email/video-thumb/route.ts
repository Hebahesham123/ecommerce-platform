import sharp from "sharp";
import { videoInfo } from "@/lib/email";

export const runtime = "nodejs";

/**
 * A video section's picture: the YouTube or Vimeo thumbnail with a ▶ drawn on
 * it, as one JPEG (mail apps can't lay a play button over a picture reliably).
 *
 *   /api/email/video-thumb?url=https://www.youtube.com/watch?v=…
 */
const W = 640;
const H = 360;

async function thumbnailOf(url: string): Promise<string | null> {
  const v = videoInfo(url);
  if (!v) return null;
  if (v.provider === "youtube") {
    // The big one exists for most videos; the 480px one always does.
    for (const size of ["maxresdefault", "hqdefault"]) {
      const u = `https://i.ytimg.com/vi/${v.id}/${size}.jpg`;
      const r = await fetch(u, { method: "HEAD" }).catch(() => null);
      if (r?.ok) return u;
    }
    return null;
  }
  const r = await fetch(`https://vimeo.com/api/oembed.json?width=1280&url=${encodeURIComponent(`https://vimeo.com/${v.id}`)}`).catch(() => null);
  if (!r?.ok) return null;
  const j = (await r.json().catch(() => null)) as { thumbnail_url?: string } | null;
  return j?.thumbnail_url ?? null;
}

async function download(src: string): Promise<Buffer | null> {
  const r = await fetch(src).catch(() => null);
  if (!r?.ok || !(r.headers.get("content-type") ?? "image/").startsWith("image/")) return null;
  return Buffer.from(await r.arrayBuffer());
}

/** The ▶: a dark circle with a white triangle, centred. */
const PLAY = Buffer.from(
  `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">
    <circle cx="${W / 2}" cy="${H / 2}" r="46" fill="#000" fill-opacity="0.62"/>
    <polygon points="${W / 2 - 14},${H / 2 - 20} ${W / 2 + 22},${H / 2} ${W / 2 - 14},${H / 2 + 20}" fill="#fff"/>
  </svg>`,
);

export async function GET(req: Request) {
  const url = new URL(req.url).searchParams.get("url") ?? "";
  const thumb = await thumbnailOf(url);
  const bytes = thumb ? await download(thumb) : null;
  const base = bytes
    ? sharp(bytes).resize(W, H, { fit: "cover" })
    : sharp({ create: { width: W, height: H, channels: 3, background: "#1f2937" } });
  const jpeg = await base
    .composite([{ input: PLAY }])
    .flatten({ background: "#1f2937" })
    .jpeg({ quality: 74, mozjpeg: true, progressive: true })
    .toBuffer();
  return new Response(new Uint8Array(jpeg), {
    headers: {
      "Content-Type": "image/jpeg",
      // Thumbnails don't change; an unreadable link is retried sooner.
      "Cache-Control": bytes ? "public, max-age=86400" : "public, max-age=300",
    },
  });
}
