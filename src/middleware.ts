import { NextResponse, type NextRequest } from "next/server";

/**
 * The store now runs on our own server. Anyone who opens a page at an old Vercel address
 * (ecommerce-platform-*.vercel.app) is sent to the same page on the server.
 *
 * Only page visits (GET/HEAD) move. Webhooks and other API calls (/api/...: Meta, n8n, Paymob
 * until its dashboard is updated) and build files keep working at the old address; both copies
 * use the same database and files, so nothing gets out of step. Form posts and server actions
 * are refused here (security step 1.1).
 */
const SERVER = "https://srv2120209.hstgr.cloud";

/**
 * The address the visitor asked for, as a request header.
 *
 * A layout in the App Router is not told which page is being rendered, and the
 * dashboard's permission check has to know — so middleware, which does know,
 * writes it down. Set on the REQUEST (not the response), so only the server
 * sees it, and overwritten rather than added: a client that sends its own
 * x-pathname gets it replaced, which is what stops the header being a way to
 * claim you are somewhere you are not.
 */
export const PATH_HEADER = "x-pathname";

export function middleware(req: NextRequest) {
  const host = req.headers.get("host") ?? "";
  if (!host.endsWith(".vercel.app")) {
    const headers = new Headers(req.headers);
    headers.set(PATH_HEADER, req.nextUrl.pathname);
    return NextResponse.next({ request: { headers } });
  }
  if (req.method !== "GET" && req.method !== "HEAD") {
    // Security step 1.1: every page of this copy redirects to the server, so nothing legitimate
    // posts a form or a server action here any more, and the server's dashboard password does
    // not cover this address. Refuse them. (/api/... is outside the matcher and keeps working.)
    return new NextResponse("Use https://srv2120209.hstgr.cloud", { status: 403 });
  }
  return NextResponse.redirect(`${SERVER}${req.nextUrl.pathname}${req.nextUrl.search}`, 308);
}

export const config = {
  matcher: [
    "/((?!api/|_next/|favicon|brands/|.*\\.(?:png|jpe?g|webp|avif|svg|gif|ico|css|js|map|woff2?|ttf|txt|xml|json|webmanifest)$).*)",
  ],
};
