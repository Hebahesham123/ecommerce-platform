import { safeNext } from "@/lib/admin-session";
import { currentViewer } from "@/lib/admin-guard";
import { canOpenPath } from "@/lib/permissions";

export const dynamic = "force-dynamic";

/**
 * Caddy's forward_auth asks this about every dashboard page (?kind=page) and
 * every dashboard action (?kind=action), passing the visitor's cookies.
 *
 *   not signed in, page    → 302 to /admin-login, back to the page afterwards
 *   not signed in, action  → 401 (a button press, not a page to send anywhere)
 *   signed in, allowed     → 200, with X-Admin-User for Caddy to copy on
 *   signed in, not allowed → 302 to /no-permission (page) or 403 (action)
 *
 * THE PERMISSION CHECK HERE IS THE OUTER ONE, NOT THE ONLY ONE.
 *
 * It is worth having because it covers every dashboard address at the edge,
 * including pages nobody remembered to guard — Caddy asks before Next is even
 * reached. It is not worth trusting on its own, because it depends on Caddy
 * being configured for it: a server still on basic_auth never calls this, and
 * a page that is only safe when the proxy is right is a page that is only safe
 * until somebody edits a proxy. requireAdmin(section) in the action and the
 * check in the dashboard layout are the ones that hold regardless.
 *
 * X-Forwarded-Uri is what Caddy sends; it is the address the visitor asked
 * for, not one the browser can set independently of the request it is making.
 */
export async function GET(req: Request) {
  const kind = new URL(req.url).searchParams.get("kind");
  const asked = req.headers.get("x-forwarded-uri") ?? "/";

  const viewer = await currentViewer();

  if (!viewer) {
    if (kind === "action") {
      return new Response("not_authorised", { status: 401, headers: { "Cache-Control": "no-store" } });
    }
    const next = safeNext(asked);
    return new Response(null, {
      status: 302,
      headers: {
        Location: `/admin-login${next !== "/" ? `?next=${encodeURIComponent(next)}` : ""}`,
        "Cache-Control": "no-store",
      },
    });
  }

  /*
   * An action is not checked here, only authenticated.
   *
   * Caddy asks about an action by the URL it was posted to, and Next forwards
   * an action to whichever page's bundle holds its id — so the address says
   * nothing reliable about what the action does. Guessing a section from it
   * would refuse legitimate work and permit the rest. The action's own
   * requireWrite(section) is the check, and it knows what it is.
   */
  if (kind === "action") {
    return new Response(null, {
      status: 200,
      headers: { "X-Admin-User": viewer.username, "Cache-Control": "no-store" },
    });
  }

  if (!canOpenPath(viewer, asked)) {
    return new Response(null, {
      status: 302,
      headers: {
        Location: `/no-permission?from=${encodeURIComponent(safeNext(asked))}`,
        "Cache-Control": "no-store",
      },
    });
  }

  return new Response(null, {
    status: 200,
    headers: { "X-Admin-User": viewer.username, "Cache-Control": "no-store" },
  });
}
