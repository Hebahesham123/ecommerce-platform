import "server-only";
import { inflateSync } from "node:zlib";

/**
 * Small image helpers for the email countdown (api/email/countdown.gif):
 * an animated-GIF encoder, a PNG decoder for the glyph sheet next/og draws,
 * and wall-clock time in a timezone → epoch. No dependencies.
 */

// ---- GIF ---------------------------------------------------------------------------

export type GifFrame = {
  /** Palette indices, w*h, row by row. */
  pixels: Uint8Array;
  x: number;
  y: number;
  w: number;
  h: number;
  /** Hundredths of a second. */
  delay: number;
};

function lzw(indices: Uint8Array, minCode: number): number[] {
  const clear = 1 << minCode;
  const eoi = clear + 1;
  let codeSize = minCode + 1;
  let next = eoi + 1;
  let dict = new Map<number, number>();
  const out: number[] = [];
  let buf = 0;
  let bits = 0;
  const emit = (code: number) => {
    buf |= code << bits;
    bits += codeSize;
    while (bits >= 8) {
      out.push(buf & 0xff);
      buf >>>= 8;
      bits -= 8;
    }
  };
  emit(clear);
  let prefix = indices[0];
  for (let i = 1; i < indices.length; i++) {
    const k = indices[i];
    const key = prefix * 256 + k;
    const hit = dict.get(key);
    if (hit !== undefined) {
      prefix = hit;
      continue;
    }
    emit(prefix);
    if (next === 4096) {
      emit(clear);
      dict = new Map();
      next = eoi + 1;
      codeSize = minCode + 1;
    } else {
      if (next >= 1 << codeSize) codeSize++;
      dict.set(key, next++);
    }
    prefix = k;
  }
  emit(prefix);
  emit(eoi);
  if (bits > 0) out.push(buf & 0xff);
  return out;
}

/**
 * An animated GIF: `palette` is RGB triplets (2–256 colours), every frame is
 * drawn over the previous one. Plays once (no loop block), so it rests on the
 * last frame.
 */
export function encodeGif(width: number, height: number, palette: number[][], frames: GifFrame[]): Buffer {
  let bitsPer = 1;
  while (1 << bitsPer < palette.length) bitsPer++;
  bitsPer = Math.max(2, bitsPer);
  const size = 1 << bitsPer;
  const out: number[] = [];
  const u16 = (n: number) => out.push(n & 0xff, (n >> 8) & 0xff);
  for (const c of "GIF89a") out.push(c.charCodeAt(0));
  u16(width);
  u16(height);
  out.push(0x80 | ((bitsPer - 1) << 4) | (bitsPer - 1), 0, 0);
  for (let i = 0; i < size; i++) out.push(...(palette[i] ?? [0, 0, 0]));
  for (const f of frames) {
    out.push(0x21, 0xf9, 4, 1 << 2); // graphic control: keep the frame under the next one
    u16(f.delay);
    out.push(0, 0);
    out.push(0x2c);
    u16(f.x);
    u16(f.y);
    u16(f.w);
    u16(f.h);
    out.push(0);
    out.push(bitsPer);
    const data = lzw(f.pixels, bitsPer);
    for (let i = 0; i < data.length; i += 255) {
      const chunk = data.slice(i, i + 255);
      out.push(chunk.length, ...chunk);
    }
    out.push(0);
  }
  out.push(0x3b);
  return Buffer.from(out);
}

// ---- PNG (8-bit RGBA, not interlaced: what next/og produces) -------------------------

export function decodePng(png: Buffer): { width: number; height: number; rgba: Uint8Array } {
  let p = 8;
  let width = 0;
  let height = 0;
  let colorType = 6;
  const idat: Buffer[] = [];
  while (p < png.length) {
    const len = png.readUInt32BE(p);
    const type = png.toString("ascii", p + 4, p + 8);
    const data = png.subarray(p + 8, p + 8 + len);
    if (type === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      colorType = data[9];
      if (data[8] !== 8 || data[12] !== 0) throw new Error("unsupported png");
    } else if (type === "IDAT") idat.push(data);
    else if (type === "IEND") break;
    p += 12 + len;
  }
  const bpp = colorType === 6 ? 4 : colorType === 2 ? 3 : 0;
  if (!bpp) throw new Error("unsupported png");
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * bpp;
  const px = new Uint8Array(height * stride);
  for (let y = 0; y < height; y++) {
    const ft = raw[y * (stride + 1)];
    const src = y * (stride + 1) + 1;
    const dst = y * stride;
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? px[dst + x - bpp] : 0;
      const b = y > 0 ? px[dst - stride + x] : 0;
      const c = x >= bpp && y > 0 ? px[dst - stride + x - bpp] : 0;
      const v = raw[src + x];
      let r: number;
      switch (ft) {
        case 1: r = v + a; break;
        case 2: r = v + b; break;
        case 3: r = v + ((a + b) >> 1); break;
        case 4: {
          const pp = a + b - c;
          const pa = Math.abs(pp - a), pb = Math.abs(pp - b), pc = Math.abs(pp - c);
          r = v + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c);
          break;
        }
        default: r = v;
      }
      px[dst + x] = r & 0xff;
    }
  }
  if (bpp === 4) return { width, height, rgba: px };
  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0, j = 0; i < px.length; i += 3, j += 4) {
    rgba[j] = px[i];
    rgba[j + 1] = px[i + 1];
    rgba[j + 2] = px[i + 2];
    rgba[j + 3] = 255;
  }
  return { width, height, rgba };
}

// ---- Time --------------------------------------------------------------------------

function offsetMs(epoch: number, tz: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(new Date(epoch));
  const v = (t: string) => Number(parts.find((x) => x.type === t)?.value ?? 0);
  return Date.UTC(v("year"), v("month") - 1, v("day"), v("hour"), v("minute"), v("second")) - epoch;
}

/** "2026-12-09T18:00" on the clocks of `tz` (e.g. Africa/Cairo) → epoch ms; NaN when unreadable. */
export function wallTimeToEpoch(wall: string, tz: string): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}))?/.exec(wall);
  if (!m) return NaN;
  const naive = Date.UTC(+m[1], +m[2] - 1, +m[3], +(m[4] ?? 0), +(m[5] ?? 0));
  try {
    // Twice, so a daylight-saving change between the guess and the answer is accounted for.
    const first = naive - offsetMs(naive, tz);
    return naive - offsetMs(first, tz);
  } catch {
    return naive; // unknown timezone: read it as UTC
  }
}
