/**
 * Turns what was typed into a section on the canvas (contenteditable HTML)
 * back into the small markup the email uses: **bold**, *italic*,
 * [label](link) and new lines. Anything else is kept as plain text.
 */
export function htmlToMarkup(root: Node): string {
  const walk = (node: Node): string => {
    let out = "";
    node.childNodes.forEach((n) => {
      if (n.nodeType === Node.TEXT_NODE) {
        out += (n.textContent ?? "").replace(/\u00a0/g, " ");
        return;
      }
      if (n.nodeType !== Node.ELEMENT_NODE) return;
      const el = n as HTMLElement;
      const tag = el.tagName;
      const inner = walk(el);
      const weight = Number(el.style.fontWeight) || (el.style.fontWeight === "bold" ? 700 : 0);
      if (tag === "BR") out += "\n";
      else if (tag === "DIV" || tag === "P") out += (out && !out.endsWith("\n") ? "\n" : "") + inner;
      else if (tag === "B" || tag === "STRONG" || weight >= 600) out += inner.trim() ? `**${inner}**` : inner;
      else if (tag === "I" || tag === "EM" || el.style.fontStyle === "italic") out += inner.trim() ? `*${inner}*` : inner;
      else if (tag === "A") {
        const href = el.getAttribute("href") ?? "";
        out += /^(https?:\/\/|mailto:|tel:|\{\{)/i.test(href) && inner.trim() ? `[${inner}](${href})` : inner;
      } else out += inner;
    });
    return out;
  };
  return walk(root).replace(/\n{3,}/g, "\n\n").replace(/^\n+|\n+$/g, "");
}
