/**
 * Translate & Adapt, phase 2: "Find untranslatable text".
 *
 * Many themes type their words straight into the Liquid ("ADD TO CART",
 * "Buy Now — Checkout in 60 seconds") instead of reading them from
 * locales/*.json with `| t`, so no translation system can reach them. This
 * module finds that text and turns it into `{{ 'key' | t }}`, with the English
 * moved into the theme's default locale file. Pure: no I/O.
 *
 * What counts as text: words between HTML tags, and the placeholder, title,
 * aria-label and alt attributes (and value on submit buttons). Never touched:
 *   - <script>, <style>, <svg>, <noscript>, <textarea>, HTML comments;
 *   - {% schema %}, {% javascript %}, {% stylesheet %}, {% style %},
 *     {% comment %}, {% raw %}, {% liquid %}, {% # %} and {% capture %}
 *     bodies (a capture's text is often compared against values);
 *   - anything inside a Liquid tag or output ({% if x == "Sale" %},
 *     {% assign %}, {{ 'already.translated' | t }});
 *   - URLs, e-mail addresses, numbers, prices and currency codes.
 *
 * A Liquid output in the middle of a sentence becomes a placeholder:
 *   "per month for {{ months }} months"  →  {{ 'k' | t: months: months }}
 * An output with filters is captured first (text only; in an attribute such
 * text is reported but left alone). Outputs at the edges stay outside.
 */

import { commentRanges } from "@/lib/liquid-comments";

export type FileMap = Record<string, string>;

export type HardVar = { name: string; expr: string; capture?: string };

export type HardItem = {
  /** `${path}@${start}:${hash of the text}`: stable for one version of the file. */
  id: string;
  path: string;
  line: number;
  start: number;
  end: number;
  kind: "text" | "attr";
  attr?: string;
  /** The exact source replaced (checked again before writing). */
  raw: string;
  /** The English for the locale file, outputs as {{ name }}. */
  text: string;
  vars: HardVar[];
  /** A few characters around it, on one line. */
  context: string;
  /** Suggested key (unique within the theme). */
  key: string;
};

/** The .liquid files the tool reads. */
export const HARDCODED_DIRS = /^(sections|snippets|templates|layout|blocks)\/.+\.liquid$/i;

// {% comment %} is handled apart (commentRanges): comments nest, so the first
// {% endcomment %} does not always close one.
const SKIP_BLOCK_TAGS = ["schema", "javascript", "stylesheet", "style", "doc", "raw", "capture"];
const SKIP_HTML = ["script", "style", "svg", "noscript", "textarea", "template"];
const TEXT_ATTRS = new Set(["placeholder", "title", "aria-label", "alt"]);
const CURRENCIES = /\b(EGP|USD|EUR|GBP|SAR|AED|KWD|QAR|BHD|OMR|JOD|LE|L\.E)\b|[$€£¥]|ج\.م|جنيه/gi;

// ---- the skipped regions ------------------------------------------------------------------

/** [start, end) ranges the tool never reads, sorted. */
export function skipRanges(src: string): [number, number][] {
  const out: [number, number][] = [];
  const add = (re: RegExp) => {
    for (const m of src.matchAll(re)) out.push([m.index!, m.index! + m[0].length]);
  };
  for (const t of SKIP_BLOCK_TAGS) add(new RegExp(`\\{%-?\\s*${t}\\b[\\s\\S]*?\\{%-?\\s*end${t}\\s*-?%\\}`, "gi"));
  for (const c of commentRanges(src)) out.push([c.start, c.end]);
  add(/\{%-?\s*liquid\b[\s\S]*?-?%\}/gi);
  add(/\{%-?\s*#[\s\S]*?-?%\}/g);
  add(/<!--[\s\S]*?-->/g);
  for (const t of SKIP_HTML) add(new RegExp(`<${t}\\b[\\s\\S]*?<\\/${t}\\s*>`, "gi"));
  out.sort((a, b) => a[0] - b[0]);
  // Merge overlaps (a <script> inside a {% comment %}).
  const merged: [number, number][] = [];
  for (const r of out) {
    const last = merged[merged.length - 1];
    if (last && r[0] < last[1]) last[1] = Math.max(last[1], r[1]);
    else merged.push([...r]);
  }
  return merged;
}

// ---- tokens -----------------------------------------------------------------------------

type Tok =
  | { t: "text"; s: number; e: number }
  | { t: "out"; s: number; e: number; expr: string }
  | { t: "tag"; s: number; e: number }
  | { t: "html"; s: number; e: number; name: string };

/** End of a Liquid token starting at i ("{{" or "{%"), or -1. */
function liquidEnd(src: string, i: number): number {
  const close = src[i + 1] === "{" ? "}}" : "%}";
  const j = src.indexOf(close, i + 2);
  return j < 0 ? -1 : j + 2;
}

/** End of the HTML tag starting at i (after its ">"), quotes and Liquid respected. */
function htmlTagEnd(src: string, i: number): number {
  let q = "";
  for (let j = i + 1; j < src.length; j++) {
    if (src[j] === "{" && (src[j + 1] === "{" || src[j + 1] === "%")) {
      const e = liquidEnd(src, j);
      if (e < 0) return -1;
      j = e - 1;
      continue;
    }
    const c = src[j];
    if (q) {
      if (c === q) q = "";
    } else if (c === '"' || c === "'") q = c;
    else if (c === ">") return j + 1;
  }
  return -1;
}

function tokenize(src: string, from: number, to: number): Tok[] {
  const toks: Tok[] = [];
  let i = from;
  let textStart = -1;
  const flush = (at: number) => {
    if (textStart >= 0 && at > textStart) toks.push({ t: "text", s: textStart, e: at });
    textStart = -1;
  };
  while (i < to) {
    if (src[i] === "{" && (src[i + 1] === "{" || src[i + 1] === "%")) {
      const e = liquidEnd(src, i);
      if (e < 0 || e > to) break;
      flush(i);
      if (src[i + 1] === "{") toks.push({ t: "out", s: i, e, expr: src.slice(i + 2, e - 2).replace(/^-|-$/g, "").trim() });
      else toks.push({ t: "tag", s: i, e });
      i = e;
      continue;
    }
    // An HTML tag, including one whose name comes from Liquid: <{{ header_tag }} …>.
    if (src[i] === "<" && (/[a-zA-Z/!]/.test(src[i + 1] ?? "") || src.startsWith("{{", i + 1) || src.startsWith("{%", i + 1))) {
      const e = htmlTagEnd(src, i);
      if (e > 0 && e <= to) {
        flush(i);
        const name = (src.slice(i + 1, e).match(/^\/?([a-zA-Z][\w-]*)/)?.[1] ?? "").toLowerCase();
        toks.push({ t: "html", s: i, e, name });
        i = e;
        continue;
      }
    }
    if (textStart < 0) textStart = i;
    i++;
  }
  flush(Math.min(i, to));
  return toks;
}

// ---- deciding what is text ---------------------------------------------------------------

const decode = (s: string) =>
  s
    .replace(/&nbsp;/g, " ")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");

/** Words a shopper reads: at least two letters (one Latin) once prices, currency
 *  codes, entities, URLs and e-mail addresses are taken out. */
export function isVisibleWords(text: string): boolean {
  const t = decode(text)
    .replace(/https?:\/\/\S+|\/\/\S+|\S+@\S+\.\S+/g, " ")
    .replace(CURRENCIES, " ")
    .replace(/&[a-z]+;|&#\d+;/gi, " ");
  const letters = t.match(/\p{L}/gu) ?? [];
  if (letters.length < 2) return false;
  if (!/[A-Za-z]/.test(t)) return false; // the theme's source text is English
  if (/^[\w.-]+\.(png|jpe?g|svg|gif|webp|css|js|json|liquid)$/i.test(t.trim())) return false;
  // CSS-ish or code-ish leftovers.
  if (/[{};]|=>|^\s*[.#][\w-]+\s*$/.test(t)) return false;
  // HTML the tokenizer could not read as a tag (an unbalanced quote, a tag
  // cut in two): markup such as `<div class="x">` or `href="…"`, not words.
  if (/<\/?[a-zA-Z][\w:-]*(?:[\s/>]|$)|\b[\w:-]+\s*=\s*["']/.test(t)) return false;
  return true;
}

const EDGE = String.raw`(?:&(?:ndash|mdash|middot|bull|nbsp|raquo|laquo|rarr|larr);|[-–—|·•»«→←])`;
const EDGE_LEAD = new RegExp(String.raw`^(?:${EDGE}\s*)+`, "i");
const EDGE_TRAIL = new RegExp(String.raw`(?:\s*${EDGE})+$`, "i");

/** An output that is itself translated text, or Liquid that must not move. */
const breaksRun = (expr: string) => /\|\s*(t|translate)\b/.test(expr) || !expr;
const plainPath = (expr: string) => /^[a-zA-Z_][\w-]*(\.[\w-]+|\[\s*(\d+|'[^']*'|"[^"]*")\s*\])*$/.test(expr);

function varName(expr: string, used: Set<string>): string {
  const last = expr.split("|")[0].trim().split(/[.[\]'"\s]+/).filter(Boolean).pop() ?? "value";
  let base = last.toLowerCase().replace(/[^a-z0-9_]+/g, "_").replace(/^_+|_+$/g, "") || "value";
  if (/^\d/.test(base)) base = `v_${base}`;
  let n = base;
  for (let i = 2; used.has(n); i++) n = `${base}_${i}`;
  used.add(n);
  return n;
}

/** Turn a run of text/output tokens into a candidate, or null. */
function runToItem(
  src: string,
  run: Tok[],
  path: string,
  kind: "text" | "attr",
  attr?: string,
): Omit<HardItem, "key" | "id" | "line" | "context"> | null {
  // Whitespace and outputs at the edges stay outside the replaced span.
  let a = 0;
  let b = run.length - 1;
  const blank = (t: Tok) => t.t === "text" && !src.slice(t.s, t.e).trim();
  while (a <= b && (run[a].t === "out" || blank(run[a]))) a++;
  while (b >= a && (run[b].t === "out" || blank(run[b]))) b--;
  if (a > b) return null;
  const part = run.slice(a, b + 1);
  let start = part[0].s;
  let end = part[part.length - 1].e;
  const firstText = src.slice(part[0].s, part[0].e);
  start += firstText.length - firstText.trimStart().length;
  const lastText = src.slice(part[part.length - 1].s, part[part.length - 1].e);
  end -= lastText.length - lastText.trimEnd().length;
  // Separators at the edges stay outside too: " &ndash; Page {{ n }}" → "Page {{ n }}".
  if (part[0].t === "text") {
    const lead = src.slice(start, Math.min(part[0].e, end)).match(EDGE_LEAD)?.[0].length ?? 0;
    start += lead;
  }
  const lastTok = part[part.length - 1];
  if (lastTok.t === "text" && end > start) {
    const trail = src.slice(Math.max(lastTok.s, start), end).match(EDGE_TRAIL)?.[0].length ?? 0;
    end -= trail;
  }
  if (end <= start) return null;

  const words = part.filter((t) => t.t === "text").map((t) => src.slice(t.s, t.e)).join(" ");
  if (!isVisibleWords(words)) return null;

  const used = new Set<string>();
  const vars: HardVar[] = [];
  let text = "";
  for (const t of part) {
    if (t.t === "text") {
      const s = src.slice(Math.max(t.s, start), Math.min(t.e, end));
      text += kind === "attr" ? decode(s) : s;
    } else if (t.t === "out") {
      const name = varName(t.expr, used);
      if (plainPath(t.expr)) vars.push({ name, expr: t.expr });
      else if (kind === "text") vars.push({ name, expr: t.expr, capture: `sf_t_${name}` });
      else return null; // a filtered output inside an attribute: left alone
      text += `{{ ${name} }}`;
    }
  }
  text = text.replace(/\s+/g, " ").trim();
  if (!text) return null;
  return { path, start, end, kind, attr, raw: src.slice(start, end), text, vars };
}

/** Attribute values worth translating inside one HTML tag. */
function attrItems(src: string, tok: Extract<Tok, { t: "html" }>, path: string) {
  const out: NonNullable<ReturnType<typeof runToItem>>[] = [];
  const body = src.slice(tok.s, tok.e);
  if (body.startsWith("</") || body.startsWith("<!")) return out;
  const isButton = tok.name === "button";
  const typeAttr = body.match(/\btype\s*=\s*["']?([\w-]+)/i)?.[1]?.toLowerCase() ?? "";
  const valueIsText = (tok.name === "input" && ["submit", "button", "reset"].includes(typeAttr)) || isButton;
  const re = /([:@\w.-]+)\s*=\s*("([^"]*)"|'([^']*)')/g;
  // Liquid inside the tag is skipped by masking it first (quotes inside it don't count).
  const masked = body.replace(/\{\{[\s\S]*?\}\}|\{%[\s\S]*?%\}/g, (m) => "\u0000".repeat(m.length));
  for (const m of masked.matchAll(re)) {
    const name = m[1].toLowerCase();
    if (!TEXT_ATTRS.has(name) && !(name === "value" && valueIsText)) continue;
    const vStart = tok.s + m.index! + m[0].indexOf(m[2]) + 1;
    const vEnd = vStart + (m[3] ?? m[4] ?? "").length;
    const value = src.slice(vStart, vEnd);
    if (/\{%/.test(value)) continue;
    const toks = tokenize(src, vStart, vEnd).filter((t) => t.t !== "html");
    if (toks.some((t) => t.t === "out" && breaksRun(t.expr))) continue;
    const item = runToItem(src, toks, path, "attr", name);
    if (item) out.push(item);
  }
  return out;
}

/** Every hardcoded text in one .liquid file (keys not assigned yet). */
export function scanLiquidFile(path: string, src: string) {
  const out: NonNullable<ReturnType<typeof runToItem>>[] = [];
  const skips = skipRanges(src);
  let at = 0;
  const pieces: [number, number][] = [];
  for (const [s, e] of skips) {
    if (s > at) pieces.push([at, s]);
    at = Math.max(at, e);
  }
  if (at < src.length) pieces.push([at, src.length]);

  for (const [from, to] of pieces) {
    const toks = tokenize(src, from, to);
    let run: Tok[] = [];
    const close = () => {
      if (run.length) {
        const item = runToItem(src, run, path, "text");
        if (item) out.push(item);
      }
      run = [];
    };
    for (const t of toks) {
      if (t.t === "text") run.push(t);
      else if (t.t === "out") {
        if (breaksRun(t.expr)) close();
        else run.push(t);
      } else {
        close();
        if (t.t === "html") out.push(...attrItems(src, t, path));
      }
    }
    close();
  }
  return out.sort((x, y) => x.start - y.start);
}

// ---- keys ---------------------------------------------------------------------------------

export function slugWords(text: string, max = 5): string {
  const w = text
    .replace(/\{\{[^}]*\}\}/g, " ")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .match(/[a-z0-9]+/g);
  return (w ?? []).slice(0, max).join("_").slice(0, 40).replace(/_+$/, "") || "text";
}

/** "sections/main-product.liquid" → "sections.main-product". */
export const keyPrefix = (path: string) =>
  path.replace(/\.liquid$/i, "").replace(/\//g, ".").toLowerCase().replace(/[^a-z0-9_.-]+/g, "_");

const lineOf = (src: string, i: number) => src.slice(0, i).split("\n").length;
const contextOf = (src: string, s: number, e: number) =>
  `${src.slice(Math.max(0, s - 30), s)}⟦${src.slice(s, e)}⟧${src.slice(e, e + 30)}`.replace(/\s+/g, " ").trim();

/** A short, stable hash (FNV-1a) of an item's raw text, for its id. */
function textHash(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36);
}

/** Does `key` fit next to the existing keys (no string/object clash)? */
function keyFree(key: string, existing: Record<string, string>): boolean {
  if (key in existing) return false;
  const pre = key + ".";
  for (const k of Object.keys(existing)) {
    if (k.startsWith(pre)) return false;
    if (key.startsWith(k + ".")) return false;
  }
  return true;
}

/**
 * The whole theme's hardcoded text, each with a unique suggested key. The same
 * English twice in one file shares a key; a key the default locale already
 * holds with the same English is reused.
 */
export function scanHardcoded(files: FileMap, existingKeys: Record<string, string>): HardItem[] {
  const taken: Record<string, string> = { ...existingKeys };
  const out: HardItem[] = [];
  for (const path of Object.keys(files).filter((p) => HARDCODED_DIRS.test(p)).sort()) {
    const src = files[path];
    if (typeof src !== "string") continue;
    const sameText = new Map<string, string>();
    for (const it of scanLiquidFile(path, src)) {
      let key = sameText.get(it.text);
      if (!key) {
        const base = `${keyPrefix(path)}.${slugWords(it.text)}${it.kind === "attr" ? `_${it.attr!.replace(/[^a-z]/g, "_")}` : ""}`;
        key = base;
        for (let n = 2; !(taken[key] === it.text) && !keyFree(key, taken); n++) key = `${base}_${n}`;
        taken[key] = it.text;
        sameText.set(it.text, key);
      }
      // The text is part of the id: if it changed since the merchant saw it, the id
      // no longer matches and the file is reported stale instead of rewritten.
      out.push({ ...it, id: `${path}@${it.start}:${textHash(it.raw)}`, line: lineOf(src, it.start), context: contextOf(src, it.start, it.end), key });
    }
  }
  return out;
}

// ---- rewriting ------------------------------------------------------------------------------

/** What replaces an item in the Liquid. */
export function replacementFor(it: Pick<HardItem, "key" | "kind" | "vars">): string {
  const args = it.vars.map((v) => `${v.name}: ${v.capture ?? v.expr}`).join(", ");
  const call = `'${it.key}' | t${args ? `: ${args}` : ""}`;
  if (it.kind === "attr") return `{{ ${call} | escape }}`;
  const caps = it.vars.filter((v) => v.capture).map((v) => `{% capture ${v.capture} %}{{ ${v.expr} }}{% endcapture %}`).join("");
  return `${caps}{{ ${call} }}`;
}

/** Apply items to one file's source. Throws "stale" if the file changed since the scan. */
export function applyHardcoded(src: string, items: Pick<HardItem, "start" | "end" | "raw" | "key" | "kind" | "vars">[]): string {
  const sorted = [...items].sort((a, b) => b.start - a.start);
  let out = src;
  let floor = Infinity;
  for (const it of sorted) {
    if (it.end > floor) throw new Error("overlap");
    if (out.slice(it.start, it.end) !== it.raw) throw new Error("stale");
    out = out.slice(0, it.start) + replacementFor(it) + out.slice(it.end);
    floor = it.start;
  }
  return out;
}

/**
 * Add keys to a locale file's JSON text (nested objects created as needed),
 * keeping every existing value. A leading comment (Shopify's "do not edit"
 * header) is dropped: the result is plain JSON, which the code editor and
 * every reader accept. Throws "clash" if a key would replace an object or
 * nest under a string.
 */
export function addLocaleKeys(jsonText: string, entries: Record<string, string>): string {
  const raw = jsonText.replace(/^﻿/, "");
  const header = raw.match(/^\s*\/\*[\s\S]*?\*\/\s*/)?.[0] ?? "";
  const body = raw.slice(header.length);
  const obj = (body.trim() ? JSON.parse(body) : {}) as Record<string, unknown>;
  for (const [key, value] of Object.entries(entries)) {
    const parts = key.split(".");
    let cur = obj;
    for (const p of parts.slice(0, -1)) {
      const next = cur[p];
      if (next === undefined) cur = cur[p] = {} as Record<string, unknown>;
      else if (next && typeof next === "object" && !Array.isArray(next)) cur = next as Record<string, unknown>;
      else throw new Error("clash");
    }
    const leaf = parts[parts.length - 1];
    const old = cur[leaf];
    if (old !== undefined && typeof old !== "string") throw new Error("clash");
    cur[leaf] = value;
  }
  return JSON.stringify(obj, null, 2) + "\n";
}

/** A simple line diff for the preview: the changed lines, before and after. */
export function lineDiff(before: string, after: string, context = 1): { line: number; kind: "-" | "+" | " "; text: string }[] {
  const a = before.split("\n");
  const b = after.split("\n");
  let top = 0;
  while (top < a.length && top < b.length && a[top] === b[top]) top++;
  let ea = a.length - 1;
  let eb = b.length - 1;
  while (ea >= top && eb >= top && a[ea] === b[eb]) {
    ea--;
    eb--;
  }
  const out: { line: number; kind: "-" | "+" | " "; text: string }[] = [];
  // Changed lines between [top, ea] / [top, eb], matched line by line.
  const from = Math.max(0, top - context);
  for (let i = from; i < top; i++) out.push({ line: i + 1, kind: " ", text: a[i] });
  for (let i = top; i <= Math.max(ea, eb); i++) {
    const x = i <= ea ? a[i] : undefined;
    const y = i <= eb ? b[i] : undefined;
    if (x === y) {
      out.push({ line: i + 1, kind: " ", text: x! });
      continue;
    }
    if (x !== undefined) out.push({ line: i + 1, kind: "-", text: x });
    if (y !== undefined) out.push({ line: i + 1, kind: "+", text: y });
  }
  for (let i = ea + 1; i < Math.min(a.length, ea + 1 + context); i++) out.push({ line: i + 1, kind: " ", text: a[i] });
  // Long unchanged stretches inside the change are cut to keep the preview short.
  return out.filter((d, i, all) => d.kind !== " " || all.slice(Math.max(0, i - context), i + context + 1).some((x) => x.kind !== " "));
}
