import "server-only";

/**
 * The one key the storefront signs with.
 *
 * Three things are signed with it, and each one is somebody's identity: the
 * shopper's session cookie and order grant, the mobile app's bearer token, and
 * the courier's cookie. Whoever holds this key can mint any of them for
 * anybody.
 *
 * Step 1.7 took away the old fallback to SUPABASE_SERVICE_ROLE_KEY, which had
 * made a database credential — pasted into .env.local, living in the old
 * Supabase project, handed to anything needing database access — equal to
 * every customer's and every courier's login. The rule it left behind (set,
 * and at least 32 characters) was then written out three times, once per
 * module. This is that rule in one place, unchanged: three copies of a
 * security decision is three chances to get the next change to it wrong.
 *
 * Throwing is right for anything that MINTS an identity. Reading one is
 * different: a cookie that cannot be verified is simply not a session, and the
 * read paths treat it that way rather than failing a page — which means they
 * also swallow this error. So a missing secret would otherwise be silent, with
 * the site looking healthy while every shopper, app user and courier was
 * signed out and nothing said why. Hence the line below, once per process,
 * where the reads cannot hide it.
 */
let announced = false;

export function signingSecret(): string {
  const s = process.env.STORE_SESSION_SECRET;
  if (!s || s.length < 32) {
    if (!announced) {
      announced = true;
      // Once, not per request: a misconfigured deployment would otherwise
      // write a line for every page view, and the hundredth copy is not more
      // informative than the first.
      console.error(
        "[signing] STORE_SESSION_SECRET is missing or shorter than 32 characters. " +
          "Nothing can be signed, so every shopper, app user and courier is signed out " +
          "and stays that way. Set it in /opt/store/web.env (docs/RUNBOOK-secrets.md) " +
          "and recreate the web container.",
      );
    }
    // The same message the three copies raised, so anything matching on it is
    // unaffected.
    throw new Error("STORE_SESSION_SECRET must be set (at least 32 characters)");
  }
  return s;
}
