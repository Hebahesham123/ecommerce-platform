/**
 * Bulk fixes for template leftovers in products' own text: "[Halter neck /
 * Cross-back ]" pasted into many swimwear products, "[Insert your store's
 * return policy for Egypt]", or real facts left inside brackets ("[Black,White]").
 * Pure: Products → Translations groups and previews with these, and the
 * server action applies exactly what the preview showed.
 */

/** A bracketed piece of text, at most one line. */
const BRACKET = /\[([^\]\n]{0,200})\]/g;

/**
 * The same leftover typed slightly differently is one group: inner text
 * trimmed, runs of spaces collapsed, spaces around "/" and "," dropped,
 * case ignored. "[Halter neck / Cross-back ]" = "[Halter neck/Cross-back]".
 */
export function bracketKey(inner: string): string {
  return inner
    .replace(/\s*([/,])\s*/g, "$1")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

/** The bracketed texts in `text`: the raw "[…]" and its group key. */
export function bracketsIn(text: string): { raw: string; inner: string; key: string }[] {
  return [...String(text ?? "").matchAll(BRACKET)].map((m) => ({ raw: m[0], inner: m[1], key: bracketKey(m[1]) }));
}

/**
 * Groups that are related: the same text before the first "/" or ",".
 * "[Halter neck / Cross-back ]" and "[Halter neck / Cross-back / One-shoulder]"
 * stay two groups, but are listed next to each other.
 */
export function bracketFamily(key: string): string {
  return key.split(/[/,]/)[0].trim();
}

/** The inner text as plain words: "[Black,White]" → "Black, White", "[95% Cotton, 5%Elastane]" → "95% Cotton, 5%Elastane". */
export function unbracket(inner: string): string {
  return inner
    .replace(/\s*,\s*/g, ", ")
    .replace(/\s*\/\s*/g, " / ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^,\s*|,\s*$/g, "");
}

export type FixAction = "unbracket" | "delete_sentence" | "replace";

/** Above this share of a description, "Delete the sentence" refuses the product. */
export const MAX_DELETED_SHARE = 0.6;

/** Tidy one changed line: double spaces, a space before punctuation, edges. */
const tidyLine = (l: string) =>
  l
    .replace(/[ \t]{2,}/g, " ")
    .replace(/\s+([,.;:!?،؛])/g, "$1")
    .trim();

/** Block-level HTML tags: the "lines" of a description stored as HTML. */
const BLOCK_TAG = /<\/?(?:p|li|ul|ol|h[1-6]|div|br)\b[^>]*>/i;
const BLOCK_SPLIT = /(<\/?(?:p|li|ul|ol|h[1-6]|div|br)\b[^>]*>)/i;

/** Does any word or number remain? */
const hasWords = (s: string) => /[\p{L}\p{N}]/u.test(s.replace(/<[^>]*>/g, ""));

/** The end of a sentence: . ! ? or ؟ followed by a space (or the end, after the bracket). */
const SENTENCE_END_BEFORE = /[.!?؟](?=\s)/g;
const SENTENCE_END_AFTER = /[.!?؟](?=\s|$|<)/g;

/**
 * Removes, from `t` (one line or one segment), the sentence around each
 * bracket of group `key`: from just after the previous sentence end (or the
 * start) through the next sentence end (or the end).
 */
function deleteSentences(t: string, key: string): string {
  const ranges: [number, number][] = [];
  for (const m of t.matchAll(BRACKET)) {
    if (bracketKey(m[1]) !== key) continue;
    const at = m.index ?? 0;
    let start = 0;
    for (const e of t.slice(0, at).matchAll(SENTENCE_END_BEFORE)) start = (e.index ?? 0) + 1;
    const re = new RegExp(SENTENCE_END_AFTER.source, "g");
    re.lastIndex = at + m[0].length;
    const next = re.exec(t);
    ranges.push([start, next ? next.index + 1 : t.length]);
  }
  if (!ranges.length) return t;
  ranges.sort((a, b) => a[0] - b[0]);
  const merged: [number, number][] = [];
  for (const r of ranges) {
    const last = merged[merged.length - 1];
    if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]);
    else merged.push([...r]);
  }
  let out = t;
  for (let i = merged.length - 1; i >= 0; i--) out = out.slice(0, merged[i][0]) + " " + out.slice(merged[i][1]);
  return out;
}

/**
 * The smallest piece holding the bracket, removed: in text with inline
 * bullets ("… • Quality: … • Features: …") the "• " segment that holds it
 * (or, before the first bullet, the sentence); otherwise the sentence.
 */
function deleteUnit(t: string, key: string): string {
  const hit = (s: string) => bracketsIn(s).some((b) => b.key === key);
  if (!t.includes("•")) return tidyLine(deleteSentences(t, key));
  const parts = t.split(/(?=•)/);
  const kept = parts.map((p) => (!hit(p) ? p : p.trimStart().startsWith("•") ? "" : deleteSentences(p, key) + " "));
  return tidyLine(kept.join(""));
}

/** Text as a reader sees it, for measuring how much is removed. */
const visible = (s: string) =>
  s
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/\s+/g, " ")
    .trim();

/**
 * `text` with every bracket of group `key` fixed:
 * - unbracket: the brackets go, the words stay ("[Black,White]" → "Black, White");
 * - delete_sentence: the smallest piece holding it goes (the "• " segment,
 *   else the sentence; in HTML never more than inside its element, and the
 *   element itself only once nothing is left in it). In a title only the
 *   bracket goes - a title is never deleted;
 * - replace: the bracket becomes `replacement`.
 * Only lines holding a bracket of this group change; every other line, and
 * brackets of other groups, are returned exactly as they were.
 * `tooMuch`: delete_sentence would remove more than MAX_DELETED_SHARE of the text.
 */
export function fixTextChecked(
  text: string,
  key: string,
  action: FixAction,
  replacement = "",
  isTitle = false,
): { text: string; tooMuch: boolean } {
  const src = String(text ?? "");
  if (!bracketsIn(src).some((b) => b.key === key)) return { text: src, tooMuch: false };
  const nl = src.includes("\r\n") ? "\r\n" : "\n";
  const lines = src.split(/\r?\n/);
  const hit = (line: string) => bracketsIn(line).some((b) => b.key === key);

  if (action === "delete_sentence" && !isTitle) {
    const out: string[] = [];
    for (let i = 0; i < lines.length; i++) {
      if (!hit(lines[i])) {
        out.push(lines[i]);
        continue;
      }
      let kept: string;
      if (BLOCK_TAG.test(lines[i])) {
        // HTML: the piece inside the element holding it; the element too once empty.
        const parts = lines[i].split(BLOCK_SPLIT);
        for (let j = 0; j < parts.length; j++) {
          if (BLOCK_SPLIT.test(parts[j]) || !hit(parts[j])) continue;
          parts[j] = deleteUnit(parts[j], key);
          if (hasWords(parts[j])) continue;
          parts[j] = "";
          const open = parts[j - 1]?.match(/^<(p|li|h[1-6]|div)\b/i);
          const close = parts[j + 1]?.match(/^<\/(p|li|h[1-6]|div)>/i);
          if (open && close && open[1].toLowerCase() === close[1].toLowerCase()) {
            parts[j - 1] = "";
            parts[j + 1] = "";
          } else if (/^<br\b/i.test(parts[j - 1] ?? "")) parts[j - 1] = "";
        }
        kept = parts.join("");
      } else kept = deleteUnit(lines[i], key);
      if (hasWords(kept)) {
        out.push(kept);
        continue;
      }
      // Nothing left on the line: it goes, and two blank lines around it become one.
      const prevBlank = out.length > 0 && out[out.length - 1].trim() === "";
      if (prevBlank && (i + 1 >= lines.length || lines[i + 1].trim() === "")) i++;
    }
    while (out.length && out[out.length - 1].trim() === "") out.pop();
    while (out.length && out[0].trim() === "") out.shift();
    const result = out.join(nl);
    const was = visible(src).length;
    const removed = was - visible(result).length;
    return { text: result, tooMuch: was > 0 && removed / was > MAX_DELETED_SHARE };
  }
  const with_ = action === "unbracket" ? unbracket : action === "replace" ? () => replacement.trim() : () => "";
  return {
    text: lines
      .map((l) => (hit(l) ? tidyLine(l.replace(BRACKET, (raw, inner: string) => (bracketKey(inner) === key ? with_(inner) : raw))) : l))
      .join(nl),
    tooMuch: false,
  };
}

export function fixText(text: string, key: string, action: FixAction, replacement = "", isTitle = false): string {
  return fixTextChecked(text, key, action, replacement, isTitle).text;
}

/** handleize as the database does it (0073), to know whether a title change would move the address. */
export function handleOf(title: string): string {
  return title
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9؀-ۿ]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

// ---- what one fix does to one product ---------------------------------------------

export type Variant = { id: string; description: string | null };
export type Texts = { title: string; description: string | null; variants: Variant[] };
export type Skip = { id: string; name: string; reason: string };
export type Change = { id: string; name: string; before: Texts; after: Texts; productRow: boolean; note?: string };
/** A product as read for a fix: its row (handle, title, description, the synced columns) and its variants. */
export type FixProduct = { item: { id: string; name: string }; row: Record<string, unknown>; variants: Record<string, unknown>[] };

const str = (v: unknown) => (v == null ? "" : String(v));

/**
 * Is products.description part of the fix? Without 0089 always (it was
 * written with the title). With 0089 only when no variant has a description
 * of its own, so the row's is the one the store shows.
 */
const rowDescriptionCounts = (l: FixProduct, scoped: boolean) => !scoped || !l.variants.some((v) => str(v.description).trim());

/** Every bracket key in a product's own title and the descriptions a fix would change. */
export function keysOf(l: FixProduct, scoped: boolean): Map<string, string> {
  const out = new Map<string, string>();
  const texts = [str(l.row.title), ...l.variants.map((v) => str(v.description))];
  if (rowDescriptionCounts(l, scoped)) texts.push(str(l.row.description));
  for (const t of texts) for (const b of bracketsIn(t)) if (!out.has(b.key)) out.set(b.key, b.raw);
  return out;
}

/**
 * Do the variants agree with the row on what a row write copies onto them?
 * Descriptions left out: after a row write each variant gets its own back.
 * Postgres `is distinct from`; tags as JSON.
 */
const same = (a: unknown, b: unknown) => (a == null || b == null ? a == null && b == null : JSON.stringify(a) === JSON.stringify(b));
function variantsMatchRow(l: FixProduct): boolean {
  return l.variants.every(
    (v) =>
      same(l.row.title, v.product_name) &&
      same(l.row.vendor, v.vendor) &&
      same(l.row.product_type, v.product_type) &&
      same(l.row.status, v.status) &&
      same(l.row.tags, v.tags),
  );
}

/** What one fix does to one product, or why it is left out. */
export function changeFor(l: FixProduct, key: string, action: FixAction, replacement: string, scoped: boolean): Change | Skip {
  const skip = (reason: string): Skip => ({ id: l.item.id, name: l.item.name, reason });
  const before: Texts = {
    title: str(l.row.title),
    description: (l.row.description as string | null) ?? null,
    variants: l.variants.map((v) => ({ id: String(v.id), description: (v.description as string | null) ?? null })),
  };
  let title = fixTextChecked(before.title, key, action, replacement, true).text;
  let note: string | undefined;
  if (title !== before.title && (!title.trim() || handleOf(title) !== str(l.row.handle))) {
    // A new address is a rename, with redirects: that stays in the editor.
    title = before.title;
    note = "title_kept";
  }
  let tooMuch = false;
  const fix = (d: string | null) => {
    if (d == null) return null;
    const r = fixTextChecked(d, key, action, replacement);
    tooMuch ||= r.tooMuch;
    return r.text;
  };
  const after: Texts = {
    title,
    description: rowDescriptionCounts(l, scoped) ? fix(before.description) : before.description,
    variants: before.variants.map((v) => ({ id: v.id, description: fix(v.description) })),
  };
  if (tooMuch) return skip("too_much");
  const rowChanges = () => after.title !== before.title || after.description !== before.description;
  const variantsChange = after.variants.some((v, i) => v.description !== before.variants[i].description);

  if (rowChanges()) {
    if (!scoped) {
      // Writing the product row copies it, description included, onto every variant (0073).
      if (!variantsMatchRow(l)) return skip("variants_differ");
    } else if (!variantsMatchRow(l)) {
      // With 0089 a title write still copies the row's columns onto the
      // variants: only where they already agree. The descriptions are still fixed.
      after.title = before.title;
      after.description = before.description;
      note = "variants_differ_title";
    }
  }
  if (!rowChanges() && !variantsChange) return skip(note ?? "nothing_to_change");
  return { id: l.item.id, name: l.item.name, before, after, productRow: rowChanges(), note };
}

// ---- showing what changes ----------------------------------------------------------

export type Seg = { t: "same" | "del" | "add"; s: string };

const TOKEN = /\s+|[\p{L}\p{N}_%]+|[^\s\p{L}\p{N}_%]/gu;

/** Word-level difference between two texts, as runs of kept, removed and added text. */
export function diffSegs(a: string, b: string): Seg[] {
  const x = a.match(TOKEN) ?? [];
  const y = b.match(TOKEN) ?? [];
  let p = 0;
  while (p < x.length && p < y.length && x[p] === y[p]) p++;
  let q = 0;
  while (q < x.length - p && q < y.length - p && x[x.length - 1 - q] === y[y.length - 1 - q]) q++;
  const xm = x.slice(p, x.length - q);
  const ym = y.slice(p, y.length - q);
  const segs: Seg[] = [];
  const push = (t: Seg["t"], s: string) => {
    if (!s) return;
    const last = segs[segs.length - 1];
    if (last && last.t === t) last.s += s;
    else segs.push({ t, s });
  };
  push("same", x.slice(0, p).join(""));
  const n = xm.length;
  const m = ym.length;
  if (n * m > 4_000_000) {
    push("del", xm.join(""));
    push("add", ym.join(""));
  } else {
    const w = m + 1;
    const L = new Uint16Array((n + 1) * w);
    for (let i = n - 1; i >= 0; i--)
      for (let j = m - 1; j >= 0; j--) L[i * w + j] = xm[i] === ym[j] ? L[(i + 1) * w + j + 1] + 1 : Math.max(L[(i + 1) * w + j], L[i * w + j + 1]);
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
      if (xm[i] === ym[j]) {
        push("same", xm[i++]);
        j++;
      } else if (L[(i + 1) * w + j] >= L[i * w + j + 1]) push("del", xm[i++]);
      else push("add", ym[j++]);
    }
    while (i < n) push("del", xm[i++]);
    while (j < m) push("add", ym[j++]);
  }
  push("same", x.slice(x.length - q).join(""));
  return segs;
}

/**
 * The places where `a` and `b` differ, each with up to `ctx` characters of
 * unchanged text on either side; changes closer than 2×ctx share one hunk.
 */
export function changeHunks(a: string, b: string, ctx = 120, max = 6): Seg[][] {
  if (a === b) return [];
  const ops = diffSegs(a, b);
  const head = (s: string) => (s.length > ctx ? s.slice(0, ctx) + "…" : s);
  const tail = (s: string) => (s.length > ctx ? "…" + s.slice(-ctx) : s);
  const hunks: Seg[][] = [];
  let i = 0;
  while (i < ops.length && hunks.length < max) {
    if (ops[i].t === "same") {
      i++;
      continue;
    }
    const segs: Seg[] = [];
    if (i > 0) segs.push({ t: "same", s: tail(ops[i - 1].s) });
    while (i < ops.length) {
      if (ops[i].t !== "same") {
        segs.push(ops[i++]);
        continue;
      }
      if (i + 1 < ops.length && ops[i].s.length <= 2 * ctx) {
        segs.push(ops[i++]);
        continue;
      }
      segs.push({ t: "same", s: head(ops[i].s) });
      break;
    }
    hunks.push(segs);
  }
  return hunks;
}
