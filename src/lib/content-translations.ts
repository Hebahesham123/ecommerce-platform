/**
 * Stored Arabic / English text for products and collections (0088) — pure, so
 * the storefront, the app API, the product editor and the backfill script all
 * read it the same way.
 *
 *   products.translations    { ar?: ProductText, en?: ProductText }
 *   collections.translations { ar?: CollectionText, en?: CollectionText }
 *
 * The existing title / description / SEO columns are the ORIGINAL text, in
 * whatever language the merchant wrote it. A language with text of its own
 * shows it; one without falls back:
 *
 *   en → its own, else the original
 *   ar → its own, else the original when the original is Arabic,
 *        else English, else the original
 *
 * so an Arabic shop that added English never shows its Arabic shoppers the
 * English, and an English shop shows them English rather than nothing.
 */

export type Locale = "ar" | "en";
export const LOCALES: readonly Locale[] = ["ar", "en"];

/**
 * Kept with a machine translation (translation-backfill):
 *   source_hash  the original text (title + description) it was made from;
 *                when the original changes, the translation is out of date;
 *   ai_hash      the text exactly as the AI wrote it; when it no longer
 *                matches, someone edited the translation, and it is never
 *                replaced by a new machine translation.
 * Translations without them (typed by hand, or older) are never "out of date".
 */
export type TranslationStamp = { source_hash?: string; ai_hash?: string };

export type ProductText = {
  title?: string;
  description?: string;
  seo_title?: string;
  seo_description?: string;
  /** Option names and values (variant titles): original text → this language.
   *  Written by Translate & Adapt (lib/catalog-i18n.ts). */
  options?: Record<string, string>;
} & TranslationStamp;
export type ProductTranslations = Partial<Record<Locale, ProductText>>;

export type CollectionText = { title?: string; description?: string } & TranslationStamp;
export type CollectionTranslations = Partial<Record<Locale, CollectionText>>;

/** The longest each field may be stored. Same limits the SEO save already uses. */
export const TEXT_LIMITS = { title: 255, description: 20000, seo_title: 120, seo_description: 320 } as const;

const PRODUCT_KEYS = ["title", "description", "seo_title", "seo_description"] as const;
const COLLECTION_KEYS = ["title", "description"] as const;

const STAMP = /^[0-9a-f]{8,16}$/;

function cleanFields<K extends keyof typeof TEXT_LIMITS>(raw: unknown, keys: readonly K[]): (Partial<Record<K, string>> & TranslationStamp) | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  const out: Partial<Record<K, string>> & TranslationStamp = {};
  for (const k of keys) {
    const v = typeof o[k] === "string" ? (o[k] as string).trim().slice(0, TEXT_LIMITS[k]) : "";
    if (v) (out as Record<string, string>)[k] = v;
  }
  if (!Object.keys(out).length) return null;
  // The stamps only ever go with text.
  for (const k of ["source_hash", "ai_hash"] as const) if (typeof o[k] === "string" && STAMP.test(o[k] as string)) out[k] = o[k] as string;
  return out;
}

/** A short, stable hash (FNV-1a, 32 bits, 8 hex digits). Not for security: only "did it change?". */
export function shortHash(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}

const norm = (v: unknown) => String(v ?? "").replace(/\r\n/g, "\n").replace(/[ \t]+/g, " ").trim();

/** The hash of the original text a translation is made from (title + description). */
export function sourceHash(title: unknown, description: unknown): string {
  return shortHash(`${norm(title)}\n${norm(description)}`);
}

/** The hash of a translation's text, stamps left out: equal while nobody has edited it. */
export function textHash(t: ProductText | CollectionText | null | undefined): string {
  const o = (t ?? {}) as Record<string, unknown>;
  return shortHash(["title", "description", "seo_title", "seo_description"].map((k) => norm(o[k])).join("\u0000"));
}

/** Whatever is stored (possibly partial, wrong types, other languages) → the shape above, empties dropped. */
export function cleanProductTranslations(raw: unknown): ProductTranslations {
  const o = (raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>;
  const out: ProductTranslations = {};
  for (const l of LOCALES) {
    const f: ProductText | null = cleanFields(o[l], PRODUCT_KEYS);
    const options = cleanOptions((o[l] as Record<string, unknown> | undefined)?.options);
    if (options) {
      if (f) f.options = options;
      else {
        out[l] = { options };
        continue;
      }
    }
    if (f) out[l] = f;
  }
  return out;
}

/** The option map: original → translation, strings only, at most 500 entries of 255 characters. */
function cleanOptions(raw: unknown): Record<string, string> | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const out: Record<string, string> = {};
  let n = 0;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof v !== "string" || !k.trim() || !v.trim() || k.length > 255) continue;
    out[k] = v.trim().slice(0, 255);
    if (++n >= 500) break;
  }
  return n ? out : null;
}

export function cleanCollectionTranslations(raw: unknown): CollectionTranslations {
  const o = (raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>;
  const out: CollectionTranslations = {};
  for (const l of LOCALES) {
    const f = cleanFields(o[l], COLLECTION_KEYS);
    if (f) out[l] = f;
  }
  return out;
}

export function hasTranslations(t: ProductTranslations | CollectionTranslations | null | undefined): boolean {
  return Boolean(t && (t.ar || t.en));
}

const ARABIC = /[؀-ۿݐ-ݿࢠ-ࣿﭐ-﷿ﹰ-﻿]/g;
const LATIN = /[A-Za-z]/g;

/**
 * Mostly Arabic. Brand names stay in Latin letters inside Arabic copy
 * ("عطر Chanel No 5"), so this counts letters rather than asking for none.
 * HTML tags are ignored.
 */
export function isArabicText(s: string | null | undefined): boolean {
  const t = String(s ?? "").replace(/<[^>]*>/g, " ");
  const ar = t.match(ARABIC)?.length ?? 0;
  if (!ar) return false;
  const lat = t.match(LATIN)?.length ?? 0;
  return ar >= lat;
}

/**
 * The language a product's ORIGINAL text (its own title / description
 * columns) is written in. That language's text stays in those columns; the
 * other language goes in translations. The editor and the backfill script
 * both decide by this, so neither writes a translation for the language the
 * original already is.
 */
export function originalLangOf(title: string | null | undefined, description: string | null | undefined): Locale {
  const d = String(description ?? "").trim();
  return isArabicText(d || String(title ?? "")) ? "ar" : "en";
}

/**
 * One field in one language, with the fallback above. `base` is the original
 * column's value. Returns "" only when there is nothing anywhere.
 */
export function pickText<T extends { [k: string]: unknown }>(
  t: Partial<Record<Locale, T>> | null | undefined,
  locale: Locale,
  key: keyof T,
  base: string,
): string {
  const text = (v: unknown) => (typeof v === "string" ? v : "");
  const own = text(t?.[locale]?.[key]);
  if (own) return own;
  if (locale === "ar") {
    if (isArabicText(base)) return base;
    return text(t?.en?.[key]) || base;
  }
  return base;
}

/** "ar", "ar-EG", "AR" → "ar"; "en", "en-US" → "en"; anything else → null. */
export function localeOf(v: string | null | undefined): Locale | null {
  const s = String(v ?? "").trim().toLowerCase();
  if (s === "ar" || s.startsWith("ar-") || s.startsWith("ar_")) return "ar";
  if (s === "en" || s.startsWith("en-") || s.startsWith("en_")) return "en";
  return null;
}

/**
 * The first of ar / en an Accept-Language header asks for, by its q order.
 * "fr, ar;q=0.8, en;q=0.5" → "ar". Null when it names neither.
 */
export function localeFromAcceptLanguage(header: string | null | undefined): Locale | null {
  const parts = String(header ?? "")
    .split(",")
    .map((p, i) => {
      const [tag, ...params] = p.trim().split(";");
      const q = params.map((x) => x.trim()).find((x) => x.startsWith("q="));
      const n = q ? Number(q.slice(2)) : 1;
      return { tag, q: Number.isFinite(n) ? n : 0, i };
    })
    .filter((p) => p.tag && p.q > 0)
    .sort((a, b) => b.q - a.q || a.i - b.i);
  for (const p of parts) {
    const l = localeOf(p.tag);
    if (l) return l;
  }
  return null;
}
