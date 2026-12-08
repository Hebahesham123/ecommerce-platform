import { NextResponse } from "next/server";
import { DISCOUNT_COOKIE } from "@/lib/discount-link";

export const dynamic = "force-dynamic";

/**
 * A discount link, as in Shopify: /discount/CODE?redirect=/collections/sale
 *
 * The code is kept in a cookie for a week and checkout applies it by itself,
 * so a shopper who taps "Apply discount" in an email never has to type it.
 * `redirect` is a path in the store (the theme storefront at /shop); "/" is the
 * store's home. Only same-site paths are honoured, never another host.
 */
export async function GET(req: Request, { params }: { params: Promise<{ code: string }> }) {
  const { code: raw } = await params;
  let code = "";
  try {
    code = decodeURIComponent(raw).trim().slice(0, 64);
  } catch {
    code = "";
  }
  const url = new URL(req.url);
  const dest = storePath(url.searchParams.get("redirect") ?? "/");
  const res = NextResponse.redirect(new URL(dest, url.origin), 302);
  if (code && /^[\p{L}\p{N}_\-]+$/u.test(code)) {
    res.cookies.set(DISCOUNT_COOKIE, code, { path: "/", maxAge: 7 * 24 * 3600, sameSite: "lax", httpOnly: false });
  }
  return res;
}

/** A path in the store: "/" and "/collections/x" are under /shop; /shop/... and /store/... are kept. */
function storePath(raw: string): string {
  const v = raw.trim();
  if (!v.startsWith("/") || v.startsWith("//") || v.includes("\\")) return "/shop";
  if (/^\/(shop|store)(\/|\?|#|$)/.test(v)) return v;
  return v === "/" ? "/shop" : `/shop${v}`;
}
