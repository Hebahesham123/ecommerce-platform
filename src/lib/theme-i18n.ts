/**
 * Translate & Adapt, phase 1: store languages and the theme's own text
 * (locales/*.default.json keys), translated from the dashboard.
 *
 * Pure: no database, no server, no AI of its own. The database sits behind
 * `I18nRepo` and the AI behind `AiCall`, both handed in, so
 * scripts/check-translate-adapt.mjs runs all of it against an in-memory repo
 * and a fake AI. lib/theme-i18n-server.ts wires the real ones.
 */
import { shortHash } from "@/lib/content-translations";
import { BRAND_RULE, NO_ADDED_CLAIMS_RULE, arabicGenderedCommand, arabicGenderedSentence, uiRulesFor } from "@/lib/ai-copy-rules";

// =============================================================================
// Languages (store_locales, 0095)
// =============================================================================

export type LanguageRow = { code: string; is_default: boolean; published: boolean; position: number };

/** What the store did before 0095: English default, Arabic published. Also the
 *  answer whenever the table is missing or unreadable. */
export const FALLBACK_LANGUAGES: readonly LanguageRow[] = [
  { code: "en", is_default: true, published: true, position: 0 },
  { code: "ar", is_default: false, published: true, position: 1 },
];

/** Written right to left. */
export const RTL_LANGUAGES: readonly string[] = ["ar", "he", "fa", "ur"];

/** Names for the selector: English name + the language's own name. */
export const LANGUAGE_NAMES: Record<string, { name: string; endonym: string }> = {
  en: { name: "English", endonym: "English" },
  ar: { name: "Arabic", endonym: "العربية" },
  fr: { name: "French", endonym: "Français" },
  de: { name: "German", endonym: "Deutsch" },
  es: { name: "Spanish", endonym: "Español" },
  it: { name: "Italian", endonym: "Italiano" },
  pt: { name: "Portuguese", endonym: "Português" },
  "pt-br": { name: "Portuguese (Brazil)", endonym: "Português (Brasil)" },
  nl: { name: "Dutch", endonym: "Nederlands" },
  tr: { name: "Turkish", endonym: "Türkçe" },
  ru: { name: "Russian", endonym: "Русский" },
  pl: { name: "Polish", endonym: "Polski" },
  sv: { name: "Swedish", endonym: "Svenska" },
  zh: { name: "Chinese", endonym: "中文" },
  ja: { name: "Japanese", endonym: "日本語" },
  ko: { name: "Korean", endonym: "한국어" },
  hi: { name: "Hindi", endonym: "हिन्दी" },
  id: { name: "Indonesian", endonym: "Bahasa Indonesia" },
  he: { name: "Hebrew", endonym: "עברית" },
  fa: { name: "Persian", endonym: "فارسی" },
  ur: { name: "Urdu", endonym: "اردو" },
};

const CODE_RE = /^[a-z]{2,3}(?:-[a-z0-9]{2,8})?$/;

export const validLanguageCode = (code: unknown): code is string => typeof code === "string" && CODE_RE.test(code);
export const baseLanguage = (code: string): string => code.split("-")[0];
export const isRtl = (code: string): boolean => RTL_LANGUAGES.includes(baseLanguage(code));
export const languageName = (code: string) =>
  LANGUAGE_NAMES[code] ?? LANGUAGE_NAMES[baseLanguage(code)] ?? { name: code, endonym: code };

/** Whatever the table said, a usable list: valid codes, in order, exactly one
 *  default, the default published. Nothing usable → FALLBACK_LANGUAGES. */
export function cleanLanguages(rows: unknown): LanguageRow[] {
  const seen = new Set<string>();
  const out: LanguageRow[] = [];
  for (const r of Array.isArray(rows) ? rows : []) {
    const o = (r ?? {}) as Record<string, unknown>;
    const code = String(o.code ?? "").toLowerCase();
    if (!validLanguageCode(code) || seen.has(code)) continue;
    seen.add(code);
    out.push({ code, is_default: o.is_default === true, published: o.published === true, position: Number(o.position) || 0 });
  }
  if (!out.length) return FALLBACK_LANGUAGES.map((l) => ({ ...l }));
  out.sort((a, b) => a.position - b.position || a.code.localeCompare(b.code));
  let def = out.find((l) => l.is_default) ?? out.find((l) => l.code === "en") ?? out[0];
  for (const l of out) l.is_default = l === def;
  def.published = true;
  return out;
}

export const defaultLanguage = (rows: LanguageRow[]): string => (rows.find((l) => l.is_default) ?? rows[0]).code;
export const publishedLanguages = (rows: LanguageRow[]): LanguageRow[] => rows.filter((l) => l.published);

/** The shopper's language: the cookie's when it is published, else the default. */
export function pickLanguage(cookie: string | null | undefined, rows: LanguageRow[]): string {
  const want = String(cookie ?? "").toLowerCase();
  return publishedLanguages(rows).some((l) => l.code === want) ? want : defaultLanguage(rows);
}

/** A language as Shopify themes read it (localization.available_languages,
 *  localization.language, request.locale, shop.published_locales). `mount`
 *  is the storefront's own ("/shop"), not a language's. root_url (localized
 *  URLs), with no trailing slash (the slash form of a shop home is a 308):
 *   - another published language: its subfolder, <mount>/<code>;
 *   - the default language: <mount> when it is the one shown, else
 *     <mount>/<code>, which sets the language cookie and lands on <mount>
 *     (the default language's addresses have no prefix and answer to the
 *     cookie, so a plain <mount> seen from another language would show that
 *     language again to a shopper whose cookie names it). */
export function languageDrop(code: string, rows: LanguageRow[], current: string, mount: string) {
  const n = languageName(code);
  const primary = defaultLanguage(rows) === code;
  return {
    iso_code: code,
    endonym_name: n.endonym,
    name: n.name,
    primary,
    root_url: primary && code === current ? mount || "/" : `${mount}/${code}`,
  };
}

// =============================================================================
// Theme locale files
// =============================================================================

export type FileMap = Record<string, string>;

const tryJson = (s: string | undefined): unknown => {
  if (!s) return undefined;
  try {
    return JSON.parse(s.replace(/^﻿/, "").replace(/\/\*[\s\S]*?\*\//g, ""));
  } catch {
    return undefined;
  }
};

const isSchemaFile = (k: string) => /\.schema\.json$/i.test(k);

/** The theme's default-language file: locales/<x>.default.json (Shopify),
 *  else locales/en.json, else any locale file. Schema files (editor labels)
 *  never count. The same choice liquid-render's `t` has always made. */
export function defaultLocaleFile(files: FileMap): string | null {
  const keys = Object.keys(files);
  return (
    keys.find((k) => /^locales\/[\w-]+\.default\.json$/i.test(k) && !isSchemaFile(k)) ??
    keys.find((k) => /^locales\/en\.json$/i.test(k)) ??
    keys.find((k) => /^locales\/[\w-]+\.json$/i.test(k) && !isSchemaFile(k)) ??
    null
  );
}

/** The theme's own file for one language: locales/<code>.json (or
 *  <code>.default.json, or the base language's), case-insensitive. */
export function localeFileFor(files: FileMap, code: string): string | null {
  const keys = Object.keys(files).filter((k) => /^locales\/[\w-]+(?:\.default)?\.json$/i.test(k) && !isSchemaFile(k));
  const name = (k: string) => k.slice("locales/".length).replace(/(?:\.default)?\.json$/i, "").toLowerCase();
  return keys.find((k) => name(k) === code.toLowerCase()) ?? keys.find((k) => name(k) === baseLanguage(code)) ?? null;
}

/** A nested locale object as flat "a.b.c" → text. Plural forms stay as
 *  "key.one" / "key.other"; anything that isn't a string is skipped. */
export function flattenLocale(obj: unknown, prefix = "", out: Record<string, string> = {}): Record<string, string> {
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return out;
  for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (typeof v === "string") out[key] = v;
    else if (v && typeof v === "object" && !Array.isArray(v)) flattenLocale(v, key, out);
  }
  return out;
}

/** Every translatable key in the theme's default-language file. Empty strings
 *  and values with no letters (pure markup, "{{ count }}", "/") are left out:
 *  there is nothing to translate in them. */
export function extractThemeKeys(files: FileMap): { file: string | null; keys: Record<string, string> } {
  const file = defaultLocaleFile(files);
  const all = flattenLocale(file ? tryJson(files[file]) : undefined);
  const keys: Record<string, string> = {};
  for (const [k, v] of Object.entries(all)) {
    const words = v.replace(/<[^>]*>/g, "").replace(/\{\{[^}]*\}\}/g, "");
    if (/\p{L}/u.test(words)) keys[k] = v;
  }
  return { file, keys };
}

/** A lineage name: lower case, words joined by "-". */
export function slugLineage(s: string): string {
  return (
    s
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[̀-ͯ]/g, "")
      .replace(/[^\p{L}\p{N}]+/gu, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 80) || "theme"
  );
}

/** Which theme this is, across uploads: config/settings_schema.json's
 *  theme_info.theme_name (what Shopify themes declare), else the upload name
 *  with versions and copy marks stripped ("Dawn 15.4.1 (2)" → "dawn"). */
export function themeLineage(files: FileMap, uploadName: string): string {
  const schema = tryJson(files["config/settings_schema.json"]);
  if (Array.isArray(schema)) {
    const info = schema.find((p) => p && typeof p === "object" && (p as Record<string, unknown>).name === "theme_info") as
      | Record<string, unknown>
      | undefined;
    const name = String(info?.theme_name ?? "").trim();
    if (name) return slugLineage(name);
  }
  const base = uploadName
    .replace(/\.(zip|html?)$/i, "")
    .replace(/\(\d+\)/g, "")
    .replace(/[-_ ]v?\d+(?:\.\d+)*(?:[-_ ].*)?$/i, "")
    .trim();
  return slugLineage(base || uploadName);
}

// =============================================================================
// Validation: a translation keeps what the theme depends on
// =============================================================================

/** {{ placeholders }} by name, sorted. */
export function placeholdersOf(s: string): string[] {
  return [...s.matchAll(/\{\{\s*([\w.\-]+)[^}]*\}\}/g)].map((m) => m[1]).sort();
}

/** HTML tags as written (name and attributes, "/" for closing), sorted. */
export function tagsOf(s: string): string[] {
  return [...s.matchAll(/<\s*(\/?)\s*([a-zA-Z][\w-]*)([^>]*)>/g)]
    .map((m) => `${m[1]}${m[2].toLowerCase()}${m[3].replace(/\s+/g, " ").trim() ? " " + m[3].replace(/\s+/g, " ").trim() : ""}`)
    .sort();
}

export type CheckResult = { ok: true } | { ok: false; reason: "empty" | "placeholders" | "html" | "length" };

/** The translation with the source's own leading and trailing whitespace:
 *  " — tap to copy" stays " — …" in every language. The theme prints the
 *  value as it is, so a space the source puts at an edge (between a bold
 *  lead and the rest, say) must survive the editor, the AI and the memory,
 *  which all hand back trimmed text. Whitespace inside is the translator's. */
export function keepEdges(source: string, value: string): string {
  if (!source.trim()) return value;
  const lead = /^\s*/.exec(source)![0];
  const trail = /\s*$/.exec(source)![0];
  return lead + value.trim() + trail;
}

/** A translation the theme can use: not empty, the same {{ placeholders }},
 *  the same HTML tags (attributes included), and not wildly longer than the
 *  source (4× or 60 characters more, whichever is larger). */
export function checkTranslation(source: string, value: string): CheckResult {
  if (!value || !value.trim()) return { ok: false, reason: "empty" };
  if (placeholdersOf(source).join("|") !== placeholdersOf(value).join("|")) return { ok: false, reason: "placeholders" };
  if (tagsOf(source).join("|") !== tagsOf(value).join("|")) return { ok: false, reason: "html" };
  if (value.length > Math.max(source.length * 4, source.length + 60)) return { ok: false, reason: "length" };
  return { ok: true };
}

// =============================================================================
// Status of one string in one language
// =============================================================================

export type SourceRow = {
  id: string;
  resource_type: string;
  resource_id: string;
  field: string;
  source_text: string;
  source_hash: string;
  removed_at: string | null;
};
export type TranslationRow = {
  source_id: string;
  locale: string;
  value: string;
  source_hash: string;
  ai_hash: string | null;
  status: "machine" | "reviewed";
  updated_by?: string | null;
};
export type StringStatus = "missing" | "outdated" | "machine" | "reviewed";

/** missing: no translation. outdated: made from another version of the
 *  source (computed, never stored). machine: AI-made, not approved.
 *  reviewed: approved or written by a person. */
export function statusOf(source: Pick<SourceRow, "source_hash">, tr: Pick<TranslationRow, "source_hash" | "status"> | undefined): StringStatus {
  if (!tr) return "missing";
  if (tr.source_hash !== source.source_hash) return "outdated";
  return tr.status === "reviewed" ? "reviewed" : "machine";
}

export const sourceHashOf = (text: string): string => shortHash(text);

// =============================================================================
// Estimates and the daily cap
// =============================================================================

export const wordCount = (s: string): number =>
  (s.replace(/<[^>]*>/g, " ").replace(/\{\{[^}]*\}\}/g, " ").match(/[\p{L}\p{N}]+/gu) ?? []).length;

/** USD per million tokens. Approximate list prices, shown as an estimate. */
export const AI_PRICES: Record<"anthropic" | "openai", { input: number; output: number }> = {
  anthropic: { input: 1, output: 5 },
  openai: { input: 0.15, output: 0.6 },
};
/** Strings per AI request. */
export const AI_BATCH = 40;
const PROMPT_OVERHEAD_TOKENS = 450;

export function estimateCost(texts: string[], provider: "anthropic" | "openai" = "anthropic") {
  const chars = texts.reduce((n, t) => n + t.length, 0);
  const batches = Math.ceil(texts.length / AI_BATCH);
  const inputTokens = Math.ceil(chars / 3.5) + batches * PROMPT_OVERHEAD_TOKENS;
  const outputTokens = Math.ceil((chars * 1.3) / 2.5) + batches * 20;
  const p = AI_PRICES[provider];
  const usd = (inputTokens * p.input + outputTokens * p.output) / 1_000_000;
  return {
    strings: texts.length,
    words: texts.reduce((n, t) => n + wordCount(t), 0),
    requests: batches,
    inputTokens,
    outputTokens,
    usd: Math.round(usd * 10000) / 10000,
  };
}

export const THEME_CAP_ROW = "theme_translation";
export const THEME_CAP_STATUS_ROW = "theme_translation_status";
export const DEFAULT_THEME_DAILY_CAP = 2000;
export const MAX_THEME_DAILY_CAP = 20000;

/** The day in Cairo (the store's day), "2026-12-13". */
export const cairoDay = (now: Date): string => new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Cairo" }).format(now);

export function cleanThemeCap(raw: unknown): { daily_cap: number } {
  const n = Math.floor(Number((raw as Record<string, unknown> | null)?.daily_cap));
  return { daily_cap: n >= 1 && n <= MAX_THEME_DAILY_CAP ? n : DEFAULT_THEME_DAILY_CAP };
}
export function cleanThemeCapStatus(raw: unknown, now: Date): { day: string; strings: number } {
  const o = (raw ?? {}) as Record<string, unknown>;
  const day = cairoDay(now);
  return { day, strings: o.day === day ? Math.max(0, Math.floor(Number(o.strings) || 0)) : 0 };
}

// =============================================================================
// The AI: short strings, in batches, memory first
// =============================================================================

export type AiCall = (req: { system: string; prompt: string; maxTokens: number }) => Promise<string | null>;
export type GlossaryRow = { term: string; translation: string };
export type MemoryRow = { locale: string; source_hash: string; source_text: string; value: string; origin: "ai" | "human" };

export function shortStringRules(locale: string, glossary: GlossaryRow[]): string {
  const lang = languageName(locale).name;
  const rules = [
    `You translate the interface text of an online store's theme from English into ${lang}.`,
    `Keep every {{ placeholder }} exactly as written, same name, same braces; translate the words around it.`,
    `Keep every HTML tag and its attributes exactly as written; translate only the text between tags.`,
    `Keep the length close to the English: these are buttons, labels and short messages that must fit the same space.`,
    // Per language: imperative buttons in English-like languages, the
    // gender-neutral verbal noun in Arabic (ai-copy-rules).
    ...uiRulesFor(locale),
    NO_ADDED_CLAIMS_RULE,
    BRAND_RULE.replace(/In Arabic text/, `In ${lang} text`),
  ];
  if (glossary.length)
    rules.push(`Use these translations for the store's own terms, exactly: ` + glossary.map((g) => `"${g.term}" = "${g.translation}"`).join("; ") + `.`);
  rules.push(`Answer with a JSON array of strings only: one translation per input string, in the same order, the same count.`);
  return rules.map((r) => `- ${r}`).join("\n");
}

export function shortStringPrompt(texts: string[]): string {
  return `Translate each string of this JSON array:\n${JSON.stringify(texts)}`;
}

/** The model's answer as exactly `n` strings, or null. */
export function parseAiArray(raw: string | null, n: number): string[] | null {
  if (!raw) return null;
  const start = raw.indexOf("[");
  const end = raw.lastIndexOf("]");
  if (start < 0 || end <= start) return null;
  try {
    const v = JSON.parse(raw.slice(start, end + 1));
    return Array.isArray(v) && v.length === n && v.every((x) => typeof x === "string") ? (v as string[]) : null;
  } catch {
    return null;
  }
}

/** Requests of at most `n` texts and, with `chars`, about that many characters (a longer text goes alone). */
export function batchesOf(texts: string[], n: number, chars?: number): string[][] {
  const out: string[][] = [];
  let cur: string[] = [];
  let size = 0;
  for (const t of texts) {
    if (cur.length && (cur.length >= n || (chars && size + t.length > chars))) {
      out.push(cur);
      cur = [];
      size = 0;
    }
    cur.push(t);
    size += t.length;
  }
  if (cur.length) out.push(cur);
  return out;
}

/** Arabic interface text that opens with a masculine command (other languages: never). */
export const genderedFor = (locale: string, value: string): boolean => baseLanguage(locale) === "ar" && arabicGenderedCommand(value);
/** The same rule for long text (policies): every sentence and list item is checked. */
export const documentGenderedFor = (locale: string, value: string): boolean => baseLanguage(locale) === "ar" && arabicGenderedSentence(value);

export type TranslatedString = { text: string; value: string; from: "memory" | "ai" };
export type RejectReason = "empty" | "placeholders" | "html" | "length" | "no_answer" | "gendered";
export type RejectedString = { text: string; reason: RejectReason; value?: string };

/**
 * Translate distinct English strings into `locale`. Memory first (an exact
 * source-text match; a hash collision is a miss), then the AI in batches of
 * AI_BATCH as one JSON array per request with the glossary. Every AI answer
 * is checked (checkTranslation) and a failing one rejected, never saved.
 * Accepted AI answers go into the memory.
 */
export async function translateTexts(
  texts: string[],
  locale: string,
  deps: {
    ai: AiCall | null;
    memoryGet: (locale: string, hashes: string[]) => Promise<MemoryRow[]>;
    memoryPut: (rows: MemoryRow[]) => Promise<void>;
    glossary: GlossaryRow[];
    /** The system rules, when not the theme's short strings (documentRules). */
    rules?: string;
    /** Also cap a request's characters (documents' paragraphs are long). */
    batchChars?: number;
    /** The gender check (default genderedFor, short strings). */
    gendered?: (locale: string, value: string) => boolean;
  },
): Promise<{ done: TranslatedString[]; rejected: RejectedString[]; aiCalls: number }> {
  const unique = [...new Set(texts.filter((t) => t && t.trim()))];
  const done: TranslatedString[] = [];
  const rejected: RejectedString[] = [];
  const hashes = unique.map(sourceHashOf);
  const mem = new Map<string, MemoryRow>();
  for (const m of hashes.length ? await deps.memoryGet(locale, [...new Set(hashes)]) : []) mem.set(m.source_hash, m);
  const todo: string[] = [];
  unique.forEach((t, i) => {
    const m = mem.get(hashes[i]);
    // A machine answer from before the gender-neutral rule is not reused;
    // a person's own wording always is.
    if (m && m.source_text === t && checkTranslation(t, m.value).ok && !(m.origin === "ai" && (deps.gendered ?? genderedFor)(locale, m.value)))
      done.push({ text: t, value: keepEdges(t, m.value), from: "memory" });
    else todo.push(t);
  });
  let aiCalls = 0;
  if (!deps.ai) {
    for (const t of todo) rejected.push({ text: t, reason: "no_answer" });
    return { done, rejected, aiCalls };
  }
  const system = deps.rules ?? shortStringRules(locale, deps.glossary);
  for (const batch of batchesOf(todo, AI_BATCH, deps.batchChars)) {
    aiCalls++;
    const chars = batch.reduce((n, t) => n + t.length, 0);
    const maxTokens = deps.batchChars ? Math.min(8192, 400 + chars * 2) : Math.min(4096, 200 + Math.ceil(chars * 1.5));
    const out = parseAiArray(
      await deps.ai({ system, prompt: shortStringPrompt(batch), maxTokens }).catch(() => null),
      batch.length,
    );
    if (!out) {
      for (const t of batch) rejected.push({ text: t, reason: "no_answer" });
      continue;
    }
    const keep: MemoryRow[] = [];
    batch.forEach((t, j) => {
      const v = keepEdges(t, out[j]);
      const c = checkTranslation(t, v);
      if (!c.ok) rejected.push({ text: t, reason: c.reason, value: v });
      else if ((deps.gendered ?? genderedFor)(locale, v)) rejected.push({ text: t, reason: "gendered", value: v });
      else {
        done.push({ text: t, value: v, from: "ai" });
        keep.push({ locale, source_hash: sourceHashOf(t), source_text: t, value: v, origin: "ai" });
      }
    });
    if (keep.length) await deps.memoryPut(keep);
  }
  return { done, rejected, aiCalls };
}

// =============================================================================
// Documents (the store's policies): long rich text, a paragraph at a time
// =============================================================================

const BLOCK_TAG = /^<\s*(p|h[1-6]|ul|ol|li|div|blockquote|table|thead|tbody|tr|pre|section|article|header|footer|figure|dl|hr)\b/i;
const CONTAINER_TAG = /^<\s*(div|section|article|ul|ol|blockquote|table|tbody|thead|dl)\b[^>]*>/i;
const VOID_TAG = /^(br|hr|img|input|meta|link|source|wbr|col|area|base|embed|param|track)$/i;
/** A paragraph longer than this inside a container is split into the container's own children. */
const LONG_BLOCK = 1500;

/** Top-level pieces of an HTML fragment, in order; joined they are the input exactly. */
function topLevel(html: string): string[] {
  const out: string[] = [];
  const re = /<\s*(\/?)\s*([a-zA-Z][\w-]*)[^>]*?(\/?)\s*>/g;
  let depth = 0;
  let start = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) {
    const [, close, name, selfClose] = m;
    if (VOID_TAG.test(name) || selfClose) continue;
    if (close) {
      depth = Math.max(0, depth - 1);
      if (depth === 0) {
        out.push(html.slice(start, re.lastIndex));
        start = re.lastIndex;
      }
    } else {
      if (depth === 0 && m.index > start) {
        out.push(html.slice(start, m.index));
        start = m.index;
      }
      depth++;
    }
  }
  if (start < html.length) out.push(html.slice(start));
  return out;
}

/**
 * A document as pieces: { s, tr } with tr = a paragraph (or heading, list
 * item…) to translate, else markup or white space kept as it is. Inline runs
 * at the top level (text with <strong>, <a>…) stay one piece; a long list or
 * wrapper is split into its children. Joined, the pieces are the document.
 */
export function documentPieces(html: string): { s: string; tr: boolean }[] {
  const out: { s: string; tr: boolean }[] = [];
  const words = (s: string) => /[^\s]/.test(s.replace(/<[^>]*>/g, "").replace(/&nbsp;/gi, " "));
  let inline = "";
  const flush = () => {
    if (inline) out.push({ s: inline, tr: words(inline) });
    inline = "";
  };
  for (const part of topLevel(html)) {
    const t = part.trimStart();
    if (!BLOCK_TAG.test(t)) {
      if (!words(part) && !inline) out.push({ s: part, tr: false });
      else inline += part;
      continue;
    }
    flush();
    const open = CONTAINER_TAG.exec(t);
    const closeAt = part.lastIndexOf("</");
    if (part.length > LONG_BLOCK && open && closeAt > 0) {
      const lead = part.length - t.length;
      const head = part.slice(0, lead + open[0].length);
      out.push({ s: head, tr: false });
      out.push(...documentPieces(part.slice(head.length, closeAt)));
      out.push({ s: part.slice(closeAt), tr: false });
    } else out.push({ s: part, tr: words(part) });
  }
  flush();
  return out;
}

/** The AI's rules for a policy page (not the theme's short-string rules). */
export function documentRules(locale: string, from: string, glossary: GlossaryRow[]): string {
  const lang = languageName(locale).name;
  const src = languageName(from || "en").name;
  const rules = [
    `You translate the policy pages of an online store (refunds, shipping, privacy, terms of service, contact information) from ${src} into ${lang}. Each string is one paragraph, heading or list of the page.`,
    `Translate faithfully and completely: keep every condition, period, number, amount and obligation; add nothing, leave nothing out. Use a clear, formal register.`,
    `Keep every HTML tag and its attributes exactly as written; translate only the text between tags.`,
    `Keep email addresses, phone numbers, web addresses and the store's name exactly as written. Text in [square brackets] is a note for the merchant: translate it and keep the brackets.`,
    // The gender-neutral Arabic rule and natural Arabic (ai-copy-rules), as for the theme.
    ...(baseLanguage(locale) === "ar" ? uiRulesFor(locale) : []),
    NO_ADDED_CLAIMS_RULE,
    BRAND_RULE.replace(/In Arabic text/, `In ${lang} text`),
  ];
  if (glossary.length)
    rules.push(`Use these translations for the store's own terms, exactly: ` + glossary.map((g) => `"${g.term}" = "${g.translation}"`).join("; ") + `.`);
  rules.push(`Answer with a JSON array of strings only: one translation per input string, in the same order, the same count.`);
  return rules.map((r) => `- ${r}`).join("\n");
}

/** Characters per AI request for documents. */
export const DOC_BATCH_CHARS = 3000;

/**
 * Translate whole documents (policies) into `locale`: each is cut into its
 * paragraphs (documentPieces), the paragraphs go through translateTexts
 * (memory first, the same checks: tags, length, gender-neutral Arabic) with
 * the document rules, and a document is done only when every paragraph is;
 * one rejected paragraph rejects the document (nothing half-translated is
 * saved). Same result shape as translateTexts, keyed by the whole document.
 */
export async function translateDocuments(
  texts: string[],
  locale: string,
  from: string,
  deps: Parameters<typeof translateTexts>[2],
): Promise<{ done: TranslatedString[]; rejected: RejectedString[]; aiCalls: number }> {
  const docs = [...new Set(texts.filter((t) => t && t.trim()))];
  const pieces = new Map(docs.map((d) => [d, documentPieces(d)]));
  const paras = [...new Set(docs.flatMap((d) => pieces.get(d)!.filter((p) => p.tr).map((p) => p.s)))];
  const r = await translateTexts(paras, locale, {
    ...deps,
    // The policies' rules unless the caller brings its own (catalogue descriptions).
    rules: deps.rules ?? documentRules(locale, from, deps.glossary),
    batchChars: DOC_BATCH_CHARS,
    gendered: documentGenderedFor,
  });
  const ok = new Map(r.done.map((d) => [d.text, d]));
  const bad = new Map(r.rejected.map((x) => [x.text, x]));
  const done: TranslatedString[] = [];
  const rejected: RejectedString[] = [];
  for (const d of docs) {
    const ps = pieces.get(d)!;
    const miss = ps.find((p) => p.tr && !ok.has(p.s));
    if (miss) {
      const why = bad.get(miss.s);
      rejected.push({ text: d, reason: why?.reason ?? "no_answer", value: why?.value });
      continue;
    }
    const fromMemory = ps.every((p) => !p.tr || ok.get(p.s)!.from === "memory");
    done.push({ text: d, value: ps.map((p) => (p.tr ? ok.get(p.s)!.value : p.s)).join(""), from: fromMemory ? "memory" : "ai" });
  }
  return { done, rejected, aiCalls: r.aiCalls };
}

// =============================================================================
// The repository the logic below talks to
// =============================================================================

export type NewSource = Omit<SourceRow, "id"> & { last_seen_at: string };

export interface I18nRepo {
  /** Every source of one resource, removed ones included. */
  listSources(resourceType: string, resourceId: string): Promise<SourceRow[]>;
  /** Insert or update by (resource_type, resource_id, field). */
  upsertSources(rows: NewSource[]): Promise<void>;
  markRemoved(ids: string[], at: string): Promise<void>;
  /** The translations of one resource's sources into one language. */
  listTranslations(resourceType: string, resourceId: string, locale: string): Promise<TranslationRow[]>;
  /** Insert or update by (source_id, locale). */
  saveTranslations(rows: TranslationRow[]): Promise<void>;
  /** Remove these sources' translations in one language (a person cleared them). */
  deleteTranslations?(sourceIds: string[], locale: string): Promise<void>;
  memoryGet(locale: string, hashes: string[]): Promise<MemoryRow[]>;
  memoryPut(rows: MemoryRow[]): Promise<void>;
  glossary(locale: string): Promise<GlossaryRow[]>;
}

export const THEME_KEY = "theme_key";
/** Text settings of the theme's sections, blocks and global settings (phase 2). */
export const THEME_SETTING = "theme_setting";
/** Navigation menu item titles (and the fallback menu's). */
export const MENU_ITEM = "menu_item";
/** The shop's name and description. */
export const SHOP_TEXT = "shop";
/** The store's policies (Settings > Policies): one source per policy, field = its key, rich text. */
export const SHOP_POLICY = "shop_policy";

/** One translatable resource: a type and its id (a theme lineage, or "" for
 *  store-wide text). A bare string means the theme keys of that lineage. */
export type Res = { type: string; id: string };
export const resOf = (r: string | Res): Res => (typeof r === "string" ? { type: THEME_KEY, id: r } : r);

/** The other themes of the same lineage (a draft, an older copy, the
 *  published one): what their own latest files hold. */
export type LineageKeep = {
  /** field → text, from every other theme of the lineage. */
  also?: Record<string, string>;
  /** Another theme of the lineage couldn't be read: mark nothing removed. */
  noRemove?: boolean;
};

/** Register a theme's keys under its lineage. New keys are added, changed ones
 *  get the new text and hash (their translations turn outdated), vanished ones
 *  get removed_at (kept, with their translations), and keys that come back
 *  lose it. Returns the counts.
 *
 *  A lineage is shared by several themes, so a key is gone only when NO theme
 *  of the lineage has it: `keep.also` holds the other themes' fields. Such a
 *  field is never marked removed, comes back if an earlier scan removed it, and
 *  is added if missing; an active one keeps its text. The counts are this
 *  theme's own. */
export async function registerThemeKeys(repo: I18nRepo, lineage: string | Res, keys: Record<string, string>, now: Date, keep: LineageKeep = {}) {
  const res = resOf(lineage);
  const existing = await repo.listSources(res.type, res.id);
  const byField = new Map(existing.map((s) => [s.field, s]));
  const at = now.toISOString();
  const upserts: NewSource[] = [];
  let added = 0;
  let changed = 0;
  let restored = 0;
  for (const [field, text] of Object.entries(keys)) {
    const hash = sourceHashOf(text);
    const old = byField.get(field);
    if (old && old.source_hash === hash && !old.removed_at) continue;
    if (!old) added++;
    else if (old.source_hash !== hash) changed++;
    else restored++;
    upserts.push({ resource_type: res.type, resource_id: res.id, field, source_text: text, source_hash: hash, removed_at: null, last_seen_at: at });
  }
  const also = keep.also ?? {};
  for (const [field, text] of Object.entries(also)) {
    if (Object.hasOwn(keys, field)) continue;
    const old = byField.get(field);
    if (old && !old.removed_at) continue;
    upserts.push({ resource_type: res.type, resource_id: res.id, field, source_text: text, source_hash: sourceHashOf(text), removed_at: null, last_seen_at: at });
  }
  const gone = keep.noRemove ? [] : existing.filter((s) => !s.removed_at && !(s.field in keys) && !Object.hasOwn(also, s.field)).map((s) => s.id);
  if (upserts.length) await repo.upsertSources(upserts);
  if (gone.length) await repo.markRemoved(gone, at);
  const total = Object.keys(keys).length;
  return { total, added, changed, restored, removed: gone.length, unchanged: total - added - changed - restored };
}

export type StringItem = {
  id: string;
  field: string;
  source: string;
  value: string | null;
  status: StringStatus;
  edited: boolean;
  /** A person approved the stored translation (it may be outdated since). */
  reviewed: boolean;
};

/** One language's view of a theme: every live key with its status. */
export async function themeStrings(repo: I18nRepo, lineage: string | Res, locale: string): Promise<StringItem[]> {
  const res = resOf(lineage);
  const [sources, trs] = await Promise.all([repo.listSources(res.type, res.id), repo.listTranslations(res.type, res.id, locale)]);
  const byId = new Map(trs.map((t) => [t.source_id, t]));
  return sources
    .filter((s) => !s.removed_at)
    .sort((a, b) => a.field.localeCompare(b.field))
    .map((s) => {
      const t = byId.get(s.id);
      return {
        id: s.id,
        field: s.field,
        source: s.source_text,
        value: t?.value ?? null,
        status: statusOf(s, t),
        // Written or changed by a person: no AI hash (typed by hand), or the
        // value no longer matches what the AI wrote. Auto-translate never overwrites these.
        edited: Boolean(t && (!t.ai_hash || t.ai_hash !== sourceHashOf(t.value))),
        reviewed: t?.status === "reviewed",
      };
    });
}

export function progressOf(items: StringItem[]) {
  const c = { total: items.length, translated: 0, missing: 0, outdated: 0, machine: 0, reviewed: 0 };
  for (const i of items) {
    c[i.status]++;
    if (i.status === "machine" || i.status === "reviewed") c.translated++;
  }
  return c;
}

export type StringFilter = "all" | StringStatus | "translated";

export function filterStrings(items: StringItem[], filter: StringFilter, search: string): StringItem[] {
  const q = search.trim().toLowerCase();
  return items.filter(
    (i) =>
      (filter === "all" ||
        i.status === filter ||
        (filter === "translated" && (i.status === "machine" || i.status === "reviewed"))) &&
      (!q || i.field.toLowerCase().includes(q) || i.source.toLowerCase().includes(q) || (i.value ?? "").toLowerCase().includes(q)),
  );
}

/** The flat key → value map the `t` filter reads for one language. Outdated
 *  translations still count (better than the default language until someone
 *  updates them, as on Shopify). */
export async function translationMap(repo: I18nRepo, lineage: string | Res, locale: string): Promise<Record<string, string>> {
  const res = resOf(lineage);
  const [sources, trs] = await Promise.all([repo.listSources(res.type, res.id), repo.listTranslations(res.type, res.id, locale)]);
  const field = new Map(sources.filter((s) => !s.removed_at).map((s) => [s.id, s.field]));
  const out: Record<string, string> = {};
  for (const t of trs) {
    const f = field.get(t.source_id);
    if (f && t.value) out[f] = t.value;
  }
  return out;
}

/** A person's translation: checked like the AI's, saved as reviewed, and put
 *  in the memory as human. */
export async function saveHumanTranslation(
  repo: I18nRepo,
  source: SourceRow,
  locale: string,
  value: string,
  who: string,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const v = keepEdges(source.source_text, value);
  const c = checkTranslation(source.source_text, v);
  if (!c.ok) return { ok: false, reason: c.reason };
  const prev = (await repo.listTranslations(source.resource_type, source.resource_id, locale)).find((t) => t.source_id === source.id);
  await repo.saveTranslations([
    { source_id: source.id, locale, value: v, source_hash: source.source_hash, ai_hash: prev?.ai_hash ?? null, status: "reviewed", updated_by: who },
  ]);
  await repo.memoryPut([{ locale, source_hash: source.source_hash, source_text: source.source_text, value: v, origin: "human" }]);
  return { ok: true };
}

/** Machine → reviewed for these sources (outdated and missing ones are left:
 *  approving needs a current translation). Returns how many changed. */
export async function approveTranslations(repo: I18nRepo, lineage: string | Res, locale: string, ids: string[], who: string): Promise<number> {
  const res = resOf(lineage);
  const want = new Set(ids);
  const items = (await themeStrings(repo, lineage, locale)).filter((i) => want.has(i.id) && i.status === "machine");
  if (!items.length) return 0;
  const trs = await repo.listTranslations(res.type, res.id, locale);
  const byId = new Map(trs.map((t) => [t.source_id, t]));
  await repo.saveTranslations(items.map((i) => ({ ...byId.get(i.id)!, status: "reviewed" as const, updated_by: who })));
  return items.length;
}

/** Whether the AI may replace an OUTDATED translation: only one still exactly
 *  as the AI wrote it and never reviewed. A hand edit or a reviewed
 *  translation stays, shown as outdated, for a person to decide. */
export const aiMayRewrite = (i: Pick<StringItem, "edited" | "reviewed">): boolean => !i.edited && !i.reviewed;

/** Whether auto-translate may send this string: missing, or outdated and aiMayRewrite. */
export const aiMaySend = (i: Pick<StringItem, "status" | "edited" | "reviewed">): boolean =>
  i.status === "missing" || (i.status === "outdated" && aiMayRewrite(i));

/**
 * Auto-translate: the chosen strings (or every missing one), memory first,
 * at most `capLeft` strings. Outdated strings are re-translated only when the
 * old translation is still exactly what the AI wrote and nobody reviewed it
 * (aiMayRewrite); the others are listed as `kept`, never overwritten. Nothing
 * is written for a rejected answer.
 */
export async function autoTranslateTheme(
  repo: I18nRepo,
  ai: AiCall | null,
  lineage: string | Res,
  locale: string,
  pick: { ids: string[] } | { missing: true },
  capLeft: number,
  who: string,
  /** The language the sources are written in (policies: the store's default). */
  sourceLanguage = "en",
) {
  const items = await themeStrings(repo, lineage, locale);
  const want = "ids" in pick ? new Set(pick.ids) : null;
  const chosen = items.filter((i) => (want ? want.has(i.id) : i.status === "missing"));
  const kept = chosen.filter((i) => i.status === "outdated" && !aiMayRewrite(i));
  const sendable = chosen.filter(aiMaySend);
  const todo = sendable.slice(0, Math.max(0, capLeft));
  const skippedCap = sendable.length - todo.length;

  const glossary = await repo.glossary(locale);
  const deps = { ai, memoryGet: repo.memoryGet.bind(repo), memoryPut: repo.memoryPut.bind(repo), glossary };
  const r =
    resOf(lineage).type === SHOP_POLICY
      ? await translateDocuments(todo.map((i) => i.source), locale, sourceLanguage, deps)
      : await translateTexts(todo.map((i) => i.source), locale, deps);
  const byText = new Map(r.done.map((d) => [d.text, d]));
  const res = resOf(lineage);
  const sources = new Map((await repo.listSources(res.type, res.id)).map((s) => [s.id, s]));
  const rows: TranslationRow[] = [];
  let fromMemory = 0;
  let fromAi = 0;
  for (const i of todo) {
    const d = byText.get(i.source);
    const s = sources.get(i.id);
    if (!d || !s) continue;
    rows.push({ source_id: i.id, locale, value: d.value, source_hash: s.source_hash, ai_hash: sourceHashOf(d.value), status: "machine", updated_by: who });
    if (d.from === "memory") fromMemory++;
    else fromAi++;
  }
  if (rows.length) await repo.saveTranslations(rows);
  const rejectedByText = new Map(r.rejected.map((x) => [x.text, x]));
  return {
    translated: rows.length,
    fromMemory,
    fromAi,
    aiCalls: r.aiCalls,
    rejected: todo
      .filter((i) => rejectedByText.has(i.source))
      .map((i) => ({ id: i.id, field: i.field, reason: rejectedByText.get(i.source)!.reason, value: rejectedByText.get(i.source)!.value })),
    kept: kept.map((i) => ({ id: i.id, field: i.field })),
    skippedCap,
    /** Strings sent to the AI (memory hits are free), for the daily cap. */
    aiStrings: ai ? todo.length - fromMemory : 0,
  };
}

/**
 * Current translations of one resource keyed by the SOURCE TEXT's hash, for
 * text the renderer meets by value (settings, menus, the shop's name): an
 * outdated translation is left out, because merchant text that changed (a new
 * promotion, a renamed menu item) must not show the old wording.
 */
export async function currentByHash(repo: I18nRepo, res: Res, locale: string): Promise<Record<string, string>> {
  const [sources, trs] = await Promise.all([repo.listSources(res.type, res.id), repo.listTranslations(res.type, res.id, locale)]);
  const byId = new Map(sources.filter((s) => !s.removed_at).map((s) => [s.id, s]));
  const out: Record<string, string> = {};
  for (const t of trs) {
    const s = byId.get(t.source_id);
    if (s && t.value && t.source_hash === s.source_hash) out[s.source_hash] = t.value;
  }
  return out;
}

/** The stored translation of `text`, from a currentByHash map, or the text itself. */
/** Whether `map` holds a stored translation of `text`, even one written
 *  exactly as the source (a brand name kept as it is). */
export function hasStored(map: Record<string, string> | undefined, text: unknown): boolean {
  const s = typeof text === "string" ? text : String(text ?? "");
  return Boolean(map && s.trim() && typeof map[sourceHashOf(s)] === "string");
}

export function byHash(map: Record<string, string> | undefined, text: unknown): string {
  const s = typeof text === "string" ? text : String(text ?? "");
  if (!map || !s.trim()) return s;
  return map[sourceHashOf(s)] ?? s;
}
