// The storefront's in-browser translator, server side: POST /shop/translate
// sends the page's untranslated strings here, and they go to Google's free
// endpoint. Pure apart from the injected fetch, so it can be tested with a
// fake Google (no network).
//
// A string Google did not translate (an error status, a network failure, an
// unreadable answer) comes back as null, never as its English: the browser
// would otherwise store the English as the "translation" and never ask again.

import { translatable } from "@/lib/translate-guard";

export type FetchLike = (url: string, init?: { headers?: Record<string, string> }) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

export type TranslateResult = {
  /** One entry per string asked for: the translation, the string itself when it
   *  is not sent (mode off, personal data, no words), or null when it failed. */
  t: (string | null)[];
  /** How many failed (Google refused or could not be reached). */
  failed: number;
};

const LOG_EVERY_MS = 60_000;

export function createTranslator(deps: { fetch: FetchLike; log?: (msg: string) => void; now?: () => number; cacheSize?: number }) {
  const cache = new Map<string, string>();
  const max = deps.cacheSize ?? 8000;
  const now = deps.now ?? Date.now;
  const log = deps.log ?? ((m: string) => console.warn(m));
  // One line a minute at most, with what Google answered, so an outage shows
  // in the server log without flooding it.
  let lastLog = -Infinity;
  let failedSinceLog = 0;
  const noteFailure = (why: string) => {
    failedSinceLog++;
    const t = now();
    if (t - lastLog < LOG_EVERY_MS) return;
    log(`[translate] Google translation failed: ${why} (${failedSinceLog} failed string${failedSinceLog === 1 ? "" : "s"} since the last report)`);
    lastLog = t;
    failedSinceLog = 0;
  };

  async function one(text: string, tl: string): Promise<string | null> {
    const key = `${tl}||${text}`;
    const hit = cache.get(key);
    if (hit !== undefined) return hit;
    try {
      const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=${encodeURIComponent(tl)}&dt=t&q=${encodeURIComponent(text)}`;
      const r = await deps.fetch(url, { headers: { "User-Agent": "Mozilla/5.0" } });
      if (!r.ok) {
        noteFailure(`HTTP ${r.status}`);
        return null;
      }
      const data = (await r.json()) as unknown;
      const seg = Array.isArray(data) ? (data[0] as unknown) : null;
      const out = Array.isArray(seg) ? seg.map((s) => (Array.isArray(s) ? String(s[0] ?? "") : "")).join("") : "";
      if (!out) {
        noteFailure("an answer with no translation");
        return null;
      }
      if (cache.size < max) cache.set(key, out);
      return out;
    } catch (e) {
      noteFailure(`${(e as Error)?.name ?? "error"}: ${String((e as Error)?.message ?? e).slice(0, 120)}`);
      return null;
    }
  }

  async function batch(texts: string[], tl: string): Promise<(string | null)[]> {
    const out: (string | null)[] = new Array(texts.length).fill(null);
    let idx = 0;
    const worker = async () => {
      while (idx < texts.length) {
        const i = idx++;
        out[i] = await one(texts[i], tl);
      }
    };
    await Promise.all(Array.from({ length: Math.min(6, texts.length || 1) }, () => worker()));
    return out;
  }

  /** The /translate answer for these strings. `off`: nothing is sent. */
  async function respond(q: string[], tl: string, mode: "off" | string): Promise<TranslateResult> {
    if (mode === "off") return { t: q.slice(), failed: 0 };
    const send = [...new Set(q.filter(translatable))];
    const done = await batch(send, tl);
    const got = new Map(send.map((s, i) => [s, done[i]]));
    const t = q.map((s) => (got.has(s) ? (got.get(s) ?? null) : s));
    return { t, failed: t.filter((x) => x === null).length };
  }

  return { one, batch, respond, cacheSize: () => cache.size };
}
