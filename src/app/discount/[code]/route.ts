import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

/** The cookie the code is kept in. */
const DISCOUNT_COOKIE = "sf_discount";

/**
 * A discount link, as in Shopify: /discount/CODE?redirect=/collections/sale
 *
 * The code is kept in a cookie for a week. Checkout doesn't read it (yet), so
 * the email's Discount section always shows the code for the shopper to type.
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
  const to = new URL(storePath(url.searchParams.get("redirect") ?? "/"), url.origin);
  // An email's UTM tags ride on this link: hand them on to the store page so the visit is credited.
  for (const [k, v] of url.searchParams) if (/^utm_[a-z]+$/.test(k) && !to.searchParams.has(k)) to.searchParams.set(k, v);
  const res = NextResponse.redirect(to, 302);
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
