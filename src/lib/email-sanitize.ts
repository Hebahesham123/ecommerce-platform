import sanitizeHtml from "sanitize-html";
import { setEmailSanitizer } from "./email";

/**
 * The rules for HTML a merchant writes into an email (the Custom Liquid
 * section), usable in the browser too: the editor's canvas cleans each
 * section's rendered output with the same rules the send uses.
 *
 * Emails are mostly tables and inline styles, so those stay; scripts, event
 * handlers, forms, frames, <base>, <meta>, <link>, <svg> and any link that
 * isn't http(s)/mailto/tel go — entity-encoded ones (java&#115;cript:)
 * included, since the attribute is decoded before its scheme is checked.
 */
export function safeEmailHtml(html: string | null | undefined): string {
  return sanitizeHtml(String(html ?? ""), {
    allowedTags: sanitizeHtml.defaults.allowedTags.concat([
      "img", "h1", "h2", "span", "u", "s", "center", "font", "table", "thead", "tbody", "tfoot", "tr", "td", "th",
    ]),
    allowedAttributes: {
      "*": ["style", "class", "dir", "align", "valign", "width", "height", "bgcolor"],
      a: ["href", "name", "target", "rel", "title"],
      img: ["src", "alt", "title", "width", "height", "border"],
      table: ["cellpadding", "cellspacing", "border", "role"],
      td: ["colspan", "rowspan"],
      th: ["colspan", "rowspan"],
      font: ["color", "face", "size"],
    },
    allowedSchemes: ["http", "https", "mailto", "tel"],
    allowedSchemesByTag: { img: ["http", "https"] },
    allowProtocolRelative: false,
    transformTags: {
      a: sanitizeHtml.simpleTransform("a", { rel: "noopener noreferrer" }, true),
    },
  });
}

// Loading this module is what lets lib/email render Custom Liquid sections.
setEmailSanitizer(safeEmailHtml);
