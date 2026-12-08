import { ImageResponse } from "next/og";
import { SOCIAL_NETWORKS } from "@/lib/social-icons";

/**
 * A social network's logo as a 48×48 PNG in one colour, for email footers
 * (most mail apps don't show SVG). /api/email-icon/instagram?c=ffffff
 */
export async function GET(req: Request, { params }: { params: Promise<{ key: string }> }) {
  const { key } = await params;
  const net = SOCIAL_NETWORKS.find((n) => n.key === key.replace(/\.png$/, ""));
  if (!net) return new Response("Not found", { status: 404 });
  const c = new URL(req.url).searchParams.get("c") ?? "";
  const color = /^[0-9a-f]{3}([0-9a-f]{3})?$/i.test(c) ? `#${c}` : "#000000";
  const res = new ImageResponse(
    (
      <div style={{ width: 48, height: 48, display: "flex", alignItems: "center", justifyContent: "center", background: "transparent" }}>
        <svg width="44" height="44" viewBox="0 0 24 24">
          <path d={net.path} fill={color} />
        </svg>
      </div>
    ),
    { width: 48, height: 48 },
  );
  res.headers.set("Cache-Control", "public, max-age=31536000, immutable");
  return res;
}
