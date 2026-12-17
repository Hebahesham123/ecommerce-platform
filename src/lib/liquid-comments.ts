// Liquid comments as Shopify reads them: the body of {% comment %} is never
// parsed, and comments nest ({% comment %} … {% comment %} … {% endcomment %}
// … {% endcomment %} is one comment). liquidjs tokenizes the body and closes
// at the first {% endcomment %}, so a commented-out block that holds a comment
// of its own fails with `tag "endcomment" not found`, and a body with stray
// Liquid ("{{ x", "{% if") fails too. Both are fine on Shopify.

const COMMENT_TAG = /\{%-?\s*(comment|endcomment)\s*-?%\}/g;

/**
 * The comments in `src` as [bodyStart, bodyEnd, tagStart, tagEnd] ranges:
 * body is between the outermost {% comment %} and its matching
 * {% endcomment %}; tag covers both tags too. An unclosed comment is not
 * listed (left for the parser to report).
 */
export function commentRanges(src: string): { bodyStart: number; bodyEnd: number; start: number; end: number }[] {
  const out: { bodyStart: number; bodyEnd: number; start: number; end: number }[] = [];
  if (!src || !src.includes("comment")) return out;
  let depth = 0;
  let start = 0;
  let bodyStart = 0;
  for (const m of src.matchAll(COMMENT_TAG)) {
    const open = m[1] === "comment";
    if (depth === 0) {
      if (!open) continue; // a stray {% endcomment %}: the parser reports it
      depth = 1;
      start = m.index!;
      bodyStart = m.index! + m[0].length;
    } else if (open) depth++;
    else if (--depth === 0) out.push({ bodyStart, bodyEnd: m.index!, start, end: m.index! + m[0].length });
  }
  return out;
}

/**
 * `src` with every comment's body emptied (its line breaks kept, so error
 * line numbers still point at the right line). What renders is unchanged:
 * a comment prints nothing either way.
 */
export function blankCommentBodies(src: string): string {
  const ranges = commentRanges(src);
  if (!ranges.length) return src;
  let out = "";
  let last = 0;
  for (const r of ranges) {
    out += src.slice(last, r.bodyStart) + src.slice(r.bodyStart, r.bodyEnd).replace(/[^\n]/g, "");
    last = r.bodyEnd;
  }
  return out + src.slice(last);
}

const blanked = new WeakMap<object, Record<string, string>>();

/** A theme's files with the comment bodies of its .liquid files emptied (cached per files object). */
export function withBlankComments<T extends Record<string, string>>(files: T): T {
  const hit = blanked.get(files);
  if (hit) return hit as T;
  let changed = false;
  const out: Record<string, string> = {};
  for (const [path, src] of Object.entries(files)) {
    if (typeof src === "string" && path.endsWith(".liquid")) {
      const next = blankCommentBodies(src);
      if (next !== src) changed = true;
      out[path] = next;
    } else out[path] = src;
  }
  const value = (changed ? out : files) as T;
  blanked.set(files, value);
  return value;
}
