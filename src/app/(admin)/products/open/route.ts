import { requireAdmin } from "@/lib/admin-guard";
import { getServerSupabase, isSupabaseConfigured } from "@/lib/supabase/server";
import { handleize } from "@/lib/storefront-data";
import { getPublishedThemeId } from "@/lib/theme-render-service";

export const dynamic = "force-dynamic";

/**
 * "View" and "Preview" on a product, from the dashboard.
 *
 *   /products/open?id=<variant id>&mode=view     the live shop page (/shop/products/<handle>)
 *   /products/open?id=<variant id>&mode=preview  the same page in the published theme's preview,
 *                                                which also renders draft products
 *
 * A redirect rather than a link built in the browser: the handle lives on the
 * products row and the published theme is a lookup, and a plain <a> that opens
 * a tab is not stopped by a popup blocker the way window.open after an await
 * is. Under /products/*, so Caddy asks for the dashboard password first; the
 * requireAdmin below is the second lock, as on every admin action.
 */
export async function GET(req: Request) {
  try {
    await requireAdmin();
  } catch {
    return new Response("Unauthorized", { status: 401 });
  }

  const url = new URL(req.url);
  const id = url.searchParams.get("id") ?? "";
  const mode = url.searchParams.get("mode") === "preview" ? "preview" : "view";
  if (!/^[0-9a-f-]{36}$/i.test(id)) return text("Unknown product", 400);
  if (!isSupabaseConfigured()) return text("Store is not configured", 503);

  const { data, error } = await getServerSupabase()
    .from("inventory_items")
    .select("product_name,status,products(handle)")
    .eq("id", id)
    .maybeSingle();
  if (error) return text("Could not read the product", 500);
  if (!data) return text("Product not found", 404);

  const row = data as { product_name?: string | null; status?: string | null; products?: { handle?: string | null } | null };
  const handle = (row.products?.handle ?? "").trim() || handleize(row.product_name ?? "");
  if (!handle) return text("This product has no shop address yet", 404);
  const page = `/products/${encodeURIComponent(handle)}`;

  // Only an active product is on the live shop; anything else is previewed.
  if (mode === "view" && (row.status ?? "active") === "active") return go(`/shop${page}`);

  const themeId = await getPublishedThemeId();
  // No published theme, so nothing to preview in: say so on the Themes page.
  if (!themeId) return go("/online-store/themes?notice=no_published_theme");
  return go(`/online-store/themes/${encodeURIComponent(themeId)}/preview${page}`);
}

/** Relative on purpose: behind Caddy, req.url carries the container's own host. */
function go(path: string): Response {
  return new Response(null, { status: 303, headers: { Location: path, "Cache-Control": "no-store" } });
}

function text(body: string, status: number): Response {
  return new Response(body, { status, headers: { "Content-Type": "text/plain; charset=utf-8" } });
}
