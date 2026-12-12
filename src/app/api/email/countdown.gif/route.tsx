import { ImageResponse } from "next/og";
import { decodePng, encodeGif, type GifFrame } from "@/lib/email-gif";
import { DEFAULT_TIMEZONE, wallTimeToEpoch } from "@/lib/email";
import { gifFont } from "@/lib/email-fonts";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * The countdown section's timer: an animated GIF made when the email is opened.
 *
 *   /api/email/countdown.gif?end=2026-12-09T18:00&tz=Africa/Cairo&color=000000&bg=ffffff&labels=1&font=futura
 *
 * `end` is a wall time in the store's timezone `tz`. Each open gets the time
 * left right now and 60 one-second frames of it counting down (the GIF plays
 * once and rests on its last frame). After the end it shows 00 : 00 : 00 : 00.
 *
 * It is drawn in the section's `font` (a picker key): a free look-alike of it,
 * see lib/email-fonts.
 */

const CHARS = "0123456789:";
const DIGIT_W = 40;
const COLON_W = 22;
const DIGIT_H = 70;
const LABEL_W = 84;
const LABEL_H = 22;
const LABELS = ["Days", "Hours", "Minutes", "Seconds"];
const WIDTH = 520;
const PAD = 12;

type Atlas = { w: number; h: number; a: Uint8Array };
const atlases = new Map<string, Promise<Atlas>>();

/** White glyphs on transparent, once per server and font: digits and ":" on one row, the four labels under them. */
function glyphs(fontKey: string): Promise<Atlas> {
  let atlas = atlases.get(fontKey);
  if (!atlas) {
    const w = Math.max(10 * DIGIT_W + COLON_W, LABELS.length * LABEL_W);
    const h = DIGIT_H + LABEL_H;
    atlas = (async () => {
      const font = await gifFont(fontKey);
      const res = new ImageResponse(
        (
          <div style={{ display: "flex", flexDirection: "column", width: w, height: h, fontFamily: font.family }}>
            <div style={{ display: "flex" }}>
              {CHARS.split("").map((c) => (
                <div key={c} style={{ width: c === ":" ? COLON_W : DIGIT_W, height: DIGIT_H, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 58, color: "#fff", lineHeight: 1 }}>
                  {c}
                </div>
              ))}
            </div>
            <div style={{ display: "flex" }}>
              {LABELS.map((l) => (
                <div key={l} style={{ width: LABEL_W, height: LABEL_H, display: "flex", alignItems: "center", justifyContent: "center", fontSize: 13, color: "#fff", letterSpacing: 0.5 }}>
                  {l}
                </div>
              ))}
            </div>
          </div>
        ),
        { width: w, height: h, fonts: [{ name: font.family, data: font.data, weight: 400, style: "normal" }] },
      );
      const img = decodePng(Buffer.from(await res.arrayBuffer()));
      const a = new Uint8Array(img.width * img.height);
      for (let i = 0; i < a.length; i++) a[i] = img.rgba[i * 4 + 3];
      return { w: img.width, h: img.height, a };
    })().catch((e) => {
      atlases.delete(fontKey);
      throw e;
    });
    atlases.set(fontKey, atlas);
  }
  return atlas;
}

const hex = (v: string | null, d: string) => (v && /^[0-9a-f]{6}$/i.test(v) ? v : /^[0-9a-f]{3}$/i.test(v ?? "") ? v!.replace(/./g, "$&$&") : d);
const rgb = (h: string) => [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));

export async function GET(req: Request) {
  const q = new URL(req.url).searchParams;
  const tz = q.get("tz") || DEFAULT_TIMEZONE;
  const end = wallTimeToEpoch(q.get("end") ?? "", tz);
  const fg = rgb(hex(q.get("color"), "000000"));
  const bg = rgb(hex(q.get("bg"), "ffffff"));
  const labels = q.get("labels") !== "0";

  // 16 shades from the background to the text colour; a pixel's shade is how much glyph covers it.
  const palette = Array.from({ length: 16 }, (_, i) => bg.map((b, k) => Math.round(b + ((fg[k] - b) * i) / 15)));
  const g = await glyphs((q.get("font") ?? "").toLowerCase().replace(/[^a-z]/g, "").slice(0, 20));

  const left0 = Number.isFinite(end) ? Math.max(0, Math.floor((end - Date.now()) / 1000)) : 0;
  const daysDigits = Math.max(2, String(Math.floor(left0 / 86400)).length);
  const groups = [daysDigits, 2, 2, 2];
  const timerW = groups.reduce((s, n) => s + n * DIGIT_W, 0) + 3 * COLON_W;
  const height = PAD * 2 + DIGIT_H + (labels ? LABEL_H : 0);
  const x0 = Math.max(0, Math.floor((WIDTH - timerW) / 2));

  const draw = (left: number): Uint8Array => {
    const px = new Uint8Array(WIDTH * height);
    const blit = (sx: number, sy: number, w: number, h: number, dx: number, dy: number) => {
      for (let y = 0; y < h; y++)
        for (let x = 0; x < w; x++) {
          const tx = dx + x;
          if (tx < 0 || tx >= WIDTH) continue;
          const v = g.a[(sy + y) * g.w + sx + x];
          if (v) px[(dy + y) * WIDTH + tx] = Math.round((v * 15) / 255);
        }
    };
    const parts = [Math.floor(left / 86400), Math.floor((left % 86400) / 3600), Math.floor((left % 3600) / 60), left % 60];
    let x = x0;
    parts.forEach((n, gi) => {
      const s = String(n).padStart(groups[gi], "0");
      const gx = x;
      for (const ch of s) {
        blit(CHARS.indexOf(ch) * DIGIT_W, 0, DIGIT_W, DIGIT_H, x, PAD);
        x += DIGIT_W;
      }
      if (labels) blit(gi * LABEL_W, DIGIT_H, LABEL_W, LABEL_H, gx + Math.floor((s.length * DIGIT_W - LABEL_W) / 2), PAD + DIGIT_H);
      if (gi < 3) {
        blit(10 * DIGIT_W, 0, COLON_W, DIGIT_H, x, PAD);
        x += COLON_W;
      }
    });
    return px;
  };

  // One frame a second for a minute (fewer near the end); after the first, only the part that changed.
  const count = Math.min(60, left0 + 1);
  const frames: GifFrame[] = [];
  let prev: Uint8Array | null = null;
  for (let i = 0; i < count; i++) {
    const cur = draw(left0 - i);
    if (!prev) frames.push({ pixels: cur, x: 0, y: 0, w: WIDTH, h: height, delay: 100 });
    else {
      let minX = WIDTH, minY = height, maxX = -1, maxY = -1;
      for (let y = 0; y < height; y++)
        for (let x = 0; x < WIDTH; x++)
          if (cur[y * WIDTH + x] !== prev[y * WIDTH + x]) {
            if (x < minX) minX = x;
            if (x > maxX) maxX = x;
            if (y < minY) minY = y;
            if (y > maxY) maxY = y;
          }
      if (maxX < 0) {
        frames[frames.length - 1].delay += 100;
      } else {
        const w = maxX - minX + 1;
        const h = maxY - minY + 1;
        const sub = new Uint8Array(w * h);
        for (let y = 0; y < h; y++) sub.set(cur.subarray((minY + y) * WIDTH + minX, (minY + y) * WIDTH + minX + w), y * w);
        frames.push({ pixels: sub, x: minX, y: minY, w, h, delay: 100 });
      }
    }
    prev = cur;
  }

  const gif = encodeGif(WIDTH, height, palette, frames);
  return new Response(new Uint8Array(gif), {
    headers: {
      "Content-Type": "image/gif",
      // Worked out on every open: never cached.
      "Cache-Control": "no-store, no-cache, must-revalidate, max-age=0",
    },
  });
}
