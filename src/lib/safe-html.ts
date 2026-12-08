import "server-only";
import sanitizeHtml from "sanitize-html";

/**
 * Security step 2.3: blog bodies are written in the dashboard and shown on the shop as HTML.
 * Cleaned when shown (so posts saved before this are covered too): formatting, links, images,
 * video and YouTube/Vimeo embeds stay; scripts, event handlers (onclick=…), javascript: links,
 * forms and other embeds are removed.
 */
export function safeBlogHtml(html: string | null | undefined): string {
  return sanitizeHtml(String(html ?? ""), {
    allowedTags: sanitizeHtml.defaults.allowedTags.concat([
      "img", "figure", "figcaption", "picture", "source", "video", "iframe", "h1", "h2", "span", "u", "s",
    ]),
    allowedAttributes: {
      "*": ["class", "style", "dir", "id"],
      a: ["href", "name", "target", "rel", "title"],
      img: ["src", "srcset", "sizes", "alt", "title", "width", "height", "loading"],
      source: ["src", "srcset", "type", "media"],
      video: ["src", "poster", "controls", "autoplay", "muted", "loop", "playsinline", "width", "height"],
      iframe: ["src", "width", "height", "allow", "allowfullscreen", "frameborder", "title"],
      td: ["colspan", "rowspan"],
      th: ["colspan", "rowspan"],
    },
    allowedSchemes: ["http", "https", "mailto", "tel"],
    allowedSchemesByTag: { img: ["http", "https", "data"] },
    allowedIframeHostnames: ["www.youtube.com", "youtube.com", "www.youtube-nocookie.com", "player.vimeo.com"],
    transformTags: {
      a: sanitizeHtml.simpleTransform("a", { rel: "noopener noreferrer" }, true),
    },
  });
}

/** JSON for a <script type="application/ld+json"> block: `<` escaped, so text can't close the tag. */
export function jsonForScript(value: unknown): string {
  return JSON.stringify(value).replace(/</g, "\\u003c");
}

/** The email rules live in lib/email-sanitize (the editor's canvas uses them too). */
export { safeEmailHtml } from "@/lib/email-sanitize";
