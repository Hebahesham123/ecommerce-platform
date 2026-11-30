import "server-only";

/**
 * The one key the storefront signs with.
 *
 * Three things are signed with it, and all three are somebody's identity: the
 * shopper's session cookie, the mobile app's bearer token, and the courier's
 * cookie. Whoever holds this key can mint any of them for anybody.
 *
 * It used to fall back to SUPABASE_SERVICE_ROLE_KEY, which made it the same
 * value as a credential that is pasted into .env.local, sits in the old
 * Supabase project, and is handed to anything that needs database access. That
 * is a key with a wide blast radius standing in for one that should have none:
 * a copy of it was a copy of every customer's and every courier's login.
 * Step 1.6 gave the server its own secret; this removes the fallback so a
 * deployment cannot quietly go back to the old arrangement by leaving the
 * variable unset.
 *
 * Throwing is the right failure for anything that MINTS an identity: signing
 * with something else means the app comes up looking healthy while every
 * session it issues can be forged by anyone holding the database key, which is
 * the state this step exists to end.
 *
 * Reading one is different. A cookie that cannot be verified is simply not a
 * session, and the read paths treat it that way rather than failing a page -
 * which means they also swallow this error. So a missing secret would be
 * silent: the site would look fine while every shopper, app user and courier
 * was permanently signed out, and nothing would say why. Hence the line below,
 * once per process, where the reads cannot hide it.
 */
let announced = false;
export function signingSecret(): string {
  const s = process.env.STORE_SESSION_SECRET;
  if (!s) {
    if (!announced) {
      announced = true;
      // Once, not per request: a misconfigured deployment would otherwise
      // write a line for every page view, and the hundredth copy is not more
      // informative than the first.
      console.error(
        "[signing] STORE_SESSION_SECRET is not set. Nothing can be signed, so every " +
          "shopper, app user and courier is signed out and stays that way. Set it in " +
          "/opt/store/web.env (docs/RUNBOOK-secrets.md) and recreate the web container.",
      );
    }
    throw new Error(
      "Missing STORE_SESSION_SECRET. Set it in /opt/store/web.env (see docs/RUNBOOK-secrets.md) " +
        "and recreate the web container. There is no fallback: signing sessions with the " +
        "database key would let anyone holding it sign in as any customer or courier.",
    );
  }
  return s;
}
