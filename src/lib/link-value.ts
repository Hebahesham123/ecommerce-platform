import type { EditableType } from "@/lib/theme-schema";

/**
 * What a link setting or menu item stores, and back: Shopify stores a bare
 * handle for `collection`/`product` settings and a path for `url` settings
 * and menu items. Pure, so it can be tested without the picker's UI.
 */
export type LinkKind = "none" | "home" | "all" | "collection" | "product" | "policy" | "cart" | "search" | "custom";

/** Decode a stored value back into (kind, handle/custom text). */
export function decodeLinkValue(type: EditableType, value: unknown): { kind: LinkKind; target: string } {
  const v = String(value ?? "").trim();
  if (!v) return { kind: "none", target: "" };
  if (type === "collection") return { kind: "collection", target: v };
  if (type === "product") return { kind: "product", target: v };
  if (v === "/" ) return { kind: "home", target: "" };
  if (v === "/collections/all") return { kind: "all", target: "" };
  if (v === "/cart") return { kind: "cart", target: "" };
  if (v === "/search") return { kind: "search", target: "" };
  const col = v.match(/^\/collections\/([^/?#]+)$/);
  if (col) return { kind: "collection", target: decodeURIComponent(col[1]) };
  const prod = v.match(/^\/products\/([^/?#]+)$/);
  if (prod) return { kind: "product", target: decodeURIComponent(prod[1]) };
  const pol = v.match(/^\/policies\/([^/?#]+)$/);
  if (pol) return { kind: "policy", target: decodeURIComponent(pol[1]) };
  return { kind: "custom", target: v };
}

/** Encode (kind, handle) into what this setting type expects. */
export function encodeLinkValue(type: EditableType, kind: LinkKind, target: string): string {
  const handleOnly = type === "collection" || type === "product";
  switch (kind) {
    case "none":
      return "";
    case "home":
      return handleOnly ? "" : "/";
    case "all":
      return handleOnly ? "all" : "/collections/all";
    case "cart":
      return handleOnly ? "" : "/cart";
    case "search":
      return handleOnly ? "" : "/search";
    case "collection":
      return handleOnly ? target : target ? `/collections/${target}` : "";
    case "product":
      return handleOnly ? target : target ? `/products/${target}` : "";
    case "policy":
      return handleOnly ? "" : target ? `/policies/${target}` : "";
    case "custom":
      return target;
  }
}
