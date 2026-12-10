/**
 * The id Meta knows a product variant by: its SKU, or the variant's own id
 * when the SKU is empty or is only a placeholder like "**" or "-" (several
 * products sharing such a "SKU" would collide in the catalog and be rejected).
 *
 * The catalog feed, every pixel event and the Conversions API all call this,
 * so the ids always match. Plain module: safe on the server and in the browser.
 */
export function metaContentId(sku: string | null | undefined, variantId: string): string {
  const s = String(sku ?? "").trim();
  return /[A-Za-z0-9؀-ۿ]/.test(s) ? s : String(variantId);
}
