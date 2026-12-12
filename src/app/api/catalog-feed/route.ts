import { isSupabaseConfigured } from "@/lib/supabase/server";
import { catalogRows } from "@/lib/meta-catalog";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Meta Commerce Manager product feed (CSV), built live from the store's own
 * products and stock (lib/meta-catalog). Paste this address into Commerce
 * Manager -> Catalog -> Data sources -> Data feed -> "Scheduled feed":
 *
 *   https://<store address>/api/catalog-feed
 *
 * Ids are SKUs, the same ids the pixel and the Conversions API send, and
 * item_group_id groups each product's variants.
 */

const COLS = [
  "id", "item_group_id", "title", "description", "availability", "condition", "price",
  "link", "image_link", "brand", "product_type", "quantity_to_sell_on_facebook",
] as const;

function cell(v: unknown): string {
  const s = v == null ? "" : String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export async function GET(req: Request) {
  if (!isSupabaseConfigured()) return new Response("feed_error: not configured", { status: 503 });
  const site = (process.env.NEXT_PUBLIC_SITE_URL || new URL(req.url).origin).replace(/\/+$/, "");
  try {
    const rows = await catalogRows(site);
    const lines = [COLS.join(",")];
    for (const r of rows) lines.push(COLS.map((c) => cell(r[c])).join(","));
    // Leading BOM so Arabic renders correctly in Meta and Excel.
    return new Response("﻿" + lines.join("\n"), {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": 'inline; filename="catalog-feed.csv"',
        "Cache-Control": "no-store",
      },
    });
  } catch (e) {
    return new Response(`feed_error: ${(e as Error).message}`, { status: 500 });
  }
}
