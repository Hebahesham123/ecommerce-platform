import { ADMIN_HOME, readSessionCookie, safeNext } from "@/lib/admin-session";

export const dynamic = "force-dynamic";

/**
 * Caddy's forward_auth asks this about every dashboard page (?kind=page) and
 * every dashboard action (?kind=action), passing the visitor's cookies.
 *
 *   signed in  → 200, with X-Admin-User for Caddy to copy onto the request
 *   page       → 302 to /admin-login, back to the page afterwards
 *   action     → 401 (a button press, not a page to send anywhere)
 */
export function GET(req: Request) {
  const user = readSessionCookie(req.headers.get("cookie"));
  if (user) return new Response(null, { status: 200, headers: { "X-Admin-User": user, "Cache-Control": "no-store" } });
  const kind = new URL(req.url).searchParams.get("kind");
  if (kind === "action") return new Response("not_authorised", { status: 401, headers: { "Cache-Control": "no-store" } });
  const next = safeNext(req.headers.get("x-forwarded-uri"));
  return new Response(null, {
    status: 302,
    headers: { Location: `/admin-login${next !== ADMIN_HOME ? `?next=${encodeURIComponent(next)}` : ""}`, "Cache-Control": "no-store" },
  });
}
