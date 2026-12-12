import { appCatalog, requestLang, toProduct } from "@/lib/api/catalog";
import { fail, ok } from "@/lib/api/http";
import { loadProductDetail } from "@/lib/storefront-data";
import { localizedDescription } from "@/lib/catalog-locale";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * One product, by variant id or by the website's handle.
 *
 * Both work because both are addresses the app will legitimately hold: a
 * variant id comes back in every cart line and order, while a handle is what a
 * menu item or a shared link points at.
 *
 * `?lang=ar|en` (or Accept-Language) picks the language of the name and the
 * description. The description is the one the website's product page shows,
 * as HTML: the stored translation when there is one, the product's own
 * otherwise. The catalogue behind the listings does not carry it, so it is
 * read here for this one product.
 */
export async function GET(request: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  if (!id) return fail("missing_id");

  try {
    const lang = requestLang(request);
    const catalog = await appCatalog(lang);
    const byVariant = catalog.variantById.get(id);
    const product = byVariant?.product ?? catalog.productByHandle.get(id.toLowerCase());
    if (!product) return fail("not_found", 404);

    // Read by the original drop: an old row without a product_id is found by
    // its name, and that is the original name, not the translation.
    const original = (await appCatalog()).productByHandle.get(product.handle) ?? product;
    const detail = await loadProductDetail(original);
    const description = localizedDescription(catalog, product.handle, lang, detail.description);

    return ok({
      ...toProduct(product),
      description: description || null,
      // Which variant the caller asked for, when they asked by variant id.
      selectedVariantId: byVariant ? id : null,
      lang,
    });
  } catch (e) {
    return fail((e as Error).message, 503);
  }
}
