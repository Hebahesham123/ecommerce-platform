import "server-only";

import { headers } from "next/headers";
import { readSessionCookie } from "@/lib/admin-session";

/**
 * Refuse unless this request came from someone who got past the dashboard login.
 *
 * Until now the only thing standing in front of the dashboard's 235 server
 * actions was Caddy's password on the *page* paths. That is not the same
 * protection, because a server action is not a page: it is a POST to any URL
 * carrying a `Next-Action` header whose id is in the public page bundle. The
 * password on /orders does not guard the action that cancels an order; it
 * guards the HTML that happens to contain the button.
 *
 * The header is trustworthy in a way a client value is not. Caddy sets it on
 * EVERY request with
 *
 *     request_header X-Admin-User "{http.auth.user.id}"
 *
 * which is a set, not an add: whatever a client sends is overwritten, with the
 * login name after basic_auth and with nothing at all otherwise. Neither the
 * `web` container nor Varnish publishes a port, so there is no way in that
 * does not pass through Caddy first. An empty value therefore means "nobody
 * authenticated", never "the header got lost".
 *
 * That is true of the server and only of the server. The Vercel copies have no
 * Caddy, so there the header means whatever a client typed — and they read the
 * same production database. requireAdmin refuses there outright rather than
 * reading it.
 *
 * It also survives Next's own action forwarding. An action id posted to a path
 * whose bundle does not contain it is forwarded by Next to the page that does
 * (`selectWorkerForForwarding`), and the forwarded request carries the
 * original request's headers — `actionsForbiddenHeaders` strips only
 * content-length, set-cookie and the hop-by-hop ones. So a forwarded action
 * arrives with the X-Admin-User of the request that started it, which for an
 * anonymous caller is empty. The guard holds whether or not that forward
 * re-enters Caddy.
 *
 * ---
 *
 * At 3.3 (real staff logins) this is the one place that changes: read the
 * session instead of the header, return the person's id, and every action
 * keeps working unmodified. That is the whole reason it is a function call at
 * the top of each action rather than a matcher in the Caddyfile.
 */

/** The dashboard login name, or "" when nobody authenticated. */
export async function adminUser(): Promise<string> {
  try {
    const h = await headers();
    // Set by Caddy: after basic_auth (the old browser box) or copied from
    // /api/admin-auth/verify (the sign-in page). Either way never a client value.
    const fromCaddy = h.get("x-admin-user")?.trim() ?? "";
    if (fromCaddy) return fromCaddy;
    // The sign-in session itself (lib/admin-session): an HMAC-signed cookie
    // only /api/admin-auth/login hands out, so it holds even on a request
    // that reached the app without Caddy copying the header.
    return readSessionCookie(h.get("cookie"));
  } catch {
    // headers() throws outside a request (module evaluation, a script). There
    // is no caller to authorise in that case, so there is no admin either.
    return "";
  }
}

/**
 * The same question, asked where a refusal is not the answer.
 *
 * requireAdmin throws, which is right for an action: there is nothing sensible
 * to return. A public endpoint that merely *reads something extra* for a
 * signed-in admin wants the question answered rather than the request ended —
 * `/api/storefront/theme?theme=<draft>` shows a draft to the dashboard and the
 * live theme to everyone else, and a shopper asking for a draft id should get
 * the shop, not a 403.
 *
 * It is the same three conditions as requireAdmin and deliberately in the same
 * file, so there is still one place that decides who is an admin.
 */
export async function isAdminRequest(): Promise<boolean> {
  if (process.env.VERCEL) return false;
  if (await adminUser()) return true;
  return process.env.NODE_ENV === "development";
}

/**
 * The first line of every admin action.
 *
 * Returns who is acting, so an action that wants to record it does not have to
 * read the header a second time. Throws otherwise — and throwing is the point:
 * there are 235 actions with 235 different return types, and the only refusal
 * that cannot be mistaken for a result is one that stops the function.
 *
 * Actions that wrap their work in try/catch turn this into their usual
 * `{ ok: false, error: "not_authorised" }`, which is the same shape they
 * already use for "not_configured". Either way the work does not happen.
 */
export async function requireAdmin(): Promise<string> {
  // Nothing on Vercel, whatever the header says.
  //
  // Everything above rests on Caddy overwriting X-Admin-User. The Vercel
  // copies have no Caddy, so there the header is simply whatever the client
  // typed — and they read the same production database. The middleware
  // refuses POSTs on *.vercel.app, but its matcher skips /api/*, /_next/* and
  // anything that looks like a file, and a server action can be posted to any
  // path at all, which is the whole lesson of this PR.
  //
  // So the dashboard does not run there. It was never meant to: those URLs
  // only redirect to the real site. This is first, before the header is even
  // read, because a refusal that depends on reading the right thing is a
  // refusal with a way around it.
  if (process.env.VERCEL) throw new Error("not_authorised");

  const who = await adminUser();
  if (who) return who;

  // Local development has no Caddy in front of it, so the header can never be
  // there and every action would refuse. NODE_ENV is "production" in the
  // container (next build sets it, and the image runs next start), so this
  // cannot be switched on by an environment variable on the server — it is not
  // a flag anyone can flip, which is why it is this condition and not one.
  if (process.env.NODE_ENV === "development") return "dev";

  throw new Error("not_authorised");
}
