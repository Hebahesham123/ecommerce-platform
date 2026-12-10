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

/** The inner text as plain words: "[Black,White]" → "Black, White", "[95% Cotton, 5%Elastane]" → "95% Cotton, 5%Elastane". */
export function unbracket(inner: string): string {
  return inner
    .replace(/\s*,\s*/g, ", ")
    .replace(/\s*\/\s*/g, " / ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^,\s*|,\s*$/g, "");
}

export type FixAction = "unbracket" | "delete_line" | "replace";

/** Tidy one changed line: double spaces, a space before punctuation, edges. */
const tidyLine = (l: string) =>
  l
    .replace(/[ \t]{2,}/g, " ")
    .replace(/\s+([,.;:!?،؛])/g, "$1")
    .trim();

/** Block-level HTML tags: the "lines" of a description stored as HTML. */
const BLOCK_TAG = /<\/?(?:p|li|ul|ol|h[1-6]|div|br)\b[^>]*>/i;
const BLOCK_SPLIT = /(<\/?(?:p|li|ul|ol|h[1-6]|div|br)\b[^>]*>)/i;

/**
 * Removes the text between block tags that holds a hit, with the element
 * wrapped around it ("<p>…</p>", "<li>…</li>") or the "<br>" before it.
 */
function deleteHtmlBlocks(line: string, hit: (s: string) => boolean): string {
  const parts = line.split(BLOCK_SPLIT);
  for (let i = 0; i < parts.length; i++) {
    if (BLOCK_SPLIT.test(parts[i]) || !hit(parts[i])) continue;
    parts[i] = "";
    const open = parts[i - 1]?.match(/^<(p|li|h[1-6]|div)\b/i);
    const close = parts[i + 1]?.match(/^<\/(p|li|h[1-6]|div)>/i);
    if (open && close && open[1].toLowerCase() === close[1].toLowerCase()) {
      parts[i - 1] = "";
      parts[i + 1] = "";
    } else if (/^<br\b/i.test(parts[i - 1] ?? "")) parts[i - 1] = "";
  }
  return parts.join("");
}

/**
 * `text` with every bracket of group `key` fixed:
 * - unbracket: the brackets go, the words stay ("[Black,White]" → "Black, White");
 * - delete_line: every line holding one goes (in a title, which is one line,
 *   only the bracket goes - a title is never deleted);
 * - replace: the bracket becomes `replacement`.
 * Only lines holding a bracket of this group change; every other line, and
 * brackets of other groups, are returned exactly as they were.
 */
export function fixText(text: string, key: string, action: FixAction, replacement = "", isTitle = false): string {
  const src = String(text ?? "");
  if (!bracketsIn(src).some((b) => b.key === key)) return src;
  const nl = src.includes("\r\n") ? "\r\n" : "\n";
  const lines = src.split(/\r?\n/);
  const hit = (line: string) => bracketsIn(line).some((b) => b.key === key);

  if (action === "delete_line" && !isTitle) {
    const out: string[] = [];
    for (let i = 0; i < lines.length; i++) {
      if (!hit(lines[i])) {
        out.push(lines[i]);
        continue;
      }
      // HTML on one line (an imported description): "the line" is the block
      // element holding the bracket, not the whole description.
      if (BLOCK_TAG.test(lines[i])) {
        const kept = deleteHtmlBlocks(lines[i], hit);
        if (kept.trim()) {
          out.push(kept);
          continue;
        }
      }
      // A removed line between two blank lines would leave two in a row: keep one.
      const prevBlank = out.length > 0 && out[out.length - 1].trim() === "";
      if (prevBlank && (i + 1 >= lines.length || lines[i + 1].trim() === "")) i++;
    }
    while (out.length && out[out.length - 1].trim() === "") out.pop();
    while (out.length && out[0].trim() === "") out.shift();
    return out.join(nl);
  }
  const with_ = action === "unbracket" ? unbracket : action === "replace" ? () => replacement.trim() : () => "";
  return lines
    .map((l) => (hit(l) ? tidyLine(l.replace(BRACKET, (raw, inner: string) => (bracketKey(inner) === key ? with_(inner) : raw))) : l))
    .join(nl);
}

/** handleize as the database does it (0073), to know whether a title change would move the address. */
export function handleOf(title: string): string {
  return title
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9؀-ۿ]+/g, "-")
    .replace(/^-+|-+$/g, "");
}
