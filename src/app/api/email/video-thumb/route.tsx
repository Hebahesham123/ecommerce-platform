import { ImageResponse } from "next/og";
import { videoInfo } from "@/lib/email";

export const runtime = "nodejs";

/**
 * A video section's picture: the YouTube or Vimeo thumbnail with a ▶ drawn on
 * it, as one image (mail apps can't lay a play button over a picture reliably).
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

async function asDataUrl(src: string): Promise<string | null> {
  const r = await fetch(src).catch(() => null);
  if (!r?.ok) return null;
  const type = r.headers.get("content-type") ?? "image/jpeg";
  if (!type.startsWith("image/")) return null;
  return `data:${type};base64,${Buffer.from(await r.arrayBuffer()).toString("base64")}`;
}

export async function GET(req: Request) {
  const url = new URL(req.url).searchParams.get("url") ?? "";
  const thumb = await thumbnailOf(url);
  const data = thumb ? await asDataUrl(thumb) : null;
  const res = new ImageResponse(
    (
      <div style={{ width: W, height: H, display: "flex", alignItems: "center", justifyContent: "center", background: "#1f2937", position: "relative" }}>
        {data ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={data} width={W} height={H} alt="" style={{ position: "absolute", left: 0, top: 0, width: W, height: H, objectFit: "cover" }} />
        ) : null}
        <div style={{ width: 92, height: 92, borderRadius: 46, background: "rgba(0,0,0,0.62)", display: "flex", alignItems: "center", justifyContent: "center" }}>
          <svg width="36" height="40" viewBox="0 0 36 40" style={{ marginLeft: 8 }}>
            <polygon points="0,0 36,20 0,40" fill="#ffffff" />
          </svg>
        </div>
      </div>
    ),
    { width: W, height: H },
  );
  // Thumbnails don't change; an unreadable link is retried sooner.
  res.headers.set("Cache-Control", data ? "public, max-age=86400" : "public, max-age=300");
  return res;
}
