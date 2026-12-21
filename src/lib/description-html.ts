/**
 * A plain-text description as HTML. Every description in the store is plain
 * text, and a theme prints it as HTML, which runs paragraphs and "•" lists
 * together into one block. Text that already holds tags is left alone.
 */
export function descriptionHtml(text: string): string {
  const t = text.trim();
  if (!t || /<[a-z][\s\S]*>/i.test(t) || !t.includes("\n")) return t;
  const esc = (x: string) => x.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return t
    .split(/\n\s*\n/)
    .map((block) => {
      const lines = block.split("\n").map((l) => l.trim()).filter(Boolean);
      const bullets = lines.filter((l) => /^[•\-*]\s+/.test(l));
      if (bullets.length && bullets.length === lines.length)
        return "<ul>" + lines.map((l) => "<li>" + esc(l.replace(/^[•\-*]\s+/, "")) + "</li>").join("") + "</ul>";
      const out: string[] = [];
      let list: string[] = [];
      const flush = () => {
        if (list.length) out.push("<ul>" + list.map((l) => "<li>" + esc(l) + "</li>").join("") + "</ul>");
        list = [];
      };
      const para: string[] = [];
      const flushPara = () => {
        if (para.length) out.push("<p>" + para.map(esc).join("<br>") + "</p>");
        para.length = 0;
      };
      for (const l of lines) {
        if (/^[•\-*]\s+/.test(l)) {
          flushPara();
          list.push(l.replace(/^[•\-*]\s+/, ""));
        } else {
          flush();
          para.push(l);
        }
      }
      flushPara();
      flush();
      return out.join("");
    })
    .join("");
}
