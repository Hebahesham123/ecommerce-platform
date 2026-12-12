import "server-only";
import { readFile } from "node:fs/promises";
import path from "node:path";

/**
 * The fonts the countdown GIF is drawn in. Mail apps show a GIF as it was
 * drawn, so the timer can use the section's font even where the inbox has
 * none of it. The picker's commercial fonts (Futura, Gill Sans, Rockwell…)
 * can't be shipped, so each is drawn in a free (SIL OFL) look-alike kept in
 * src/assets/email-fonts with its licence. Fonts with no close look-alike use
 * Noto Sans (or Noto Serif for the serif ones).
 */
export const GIF_FONTS: Record<string, { family: string; file: string }> = {
  baskerville: { family: "Libre Baskerville", file: "LibreBaskerville-Regular.ttf" },
  mono: { family: "Courier Prime", file: "CourierPrime-Regular.ttf" },
  futura: { family: "Jost", file: "Jost-Regular.ttf" },
  garamond: { family: "EB Garamond", file: "EBGaramond-Regular.ttf" },
  georgia: { family: "Gelasio", file: "Gelasio-Regular.ttf" },
  gillsans: { family: "Lato", file: "Lato-Regular.ttf" },
  impact: { family: "Anton", file: "Anton-Regular.ttf" },
  monaco: { family: "Fira Mono", file: "FiraMono-Regular.ttf" },
  palatino: { family: "Domitian", file: "Domitian-Roman.otf" },
  rockwell: { family: "Arvo", file: "Arvo-Regular.ttf" },
  times: { family: "Noto Serif", file: "NotoSerif-Regular.ttf" },
  serif: { family: "Noto Serif", file: "NotoSerif-Regular.ttf" },
};
/** Everything else: Lucida Grande, Sans-serif, Segoe UI, System Font, Tahoma, Trebuchet MS, Verdana, Default. */
export const GIF_FALLBACK = { family: "Noto Sans", file: "NotoSans-Regular.ttf" };

const dir = () => path.join(process.cwd(), "src", "assets", "email-fonts");
const cache = new Map<string, Promise<ArrayBuffer>>();

/** The font a countdown with font `key` is drawn in, and its bytes (read once per server). */
export async function gifFont(key: string | null | undefined): Promise<{ family: string; data: ArrayBuffer }> {
  const f = GIF_FONTS[key ?? ""] ?? GIF_FALLBACK;
  let p = cache.get(f.file);
  if (!p) {
    p = readFile(path.join(dir(), f.file)).then((b) => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer);
    p.catch(() => cache.delete(f.file));
    cache.set(f.file, p);
  }
  return { family: f.family, data: await p };
}
