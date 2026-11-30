import "server-only";

import { signingSecret } from "@/lib/signing-secret";
import { createHmac, timingSafeEqual } from "node:crypto";
import { cookies } from "next/headers";

/**
 * Customer sessions for the storefront.
 *
 * The verified phone IS the account (there are no passwords), so the session
 * cookie carries the normalized phone plus an HMAC of it. Without the signature
 * anyone could edit the cookie and become any customer, so the value is only
 * trusted after the signature verifies.
 *
 * This is separate from Supabase Auth, which the admin uses — shoppers never
 * get a Supabase session.
 *
 * Signatures are domain-separated (see sign): a session cookie and the
 * one-order grant below cannot be swapped for each other. Cookies issued
 * before that was true are no longer accepted, so shoppers signed in at the
 * time verify their number once more. That is cheap and it is honest — the
 * alternative keeps the un-prefixed form valid indefinitely — and step 1.6
 * rotates the signing secret anyway, which ends every session either way.
 */

const COOKIE = "bb_session";
const MAX_AGE = 60 * 60 * 24 * 30; // 30 days

/**
 * Sign an exact payload.
 *
 * Every payload begins with what it is for — "session:" or "order:" — so a
 * signature made for one purpose cannot be presented as the other. Signing a
 * bare value instead leaves the two interchangeable: a grant and a session
 * would be the same HMAC over the same kind of string, and the only thing
 * keeping them apart would be which cookie they arrived in, which is the
 * caller's choice and not a guarantee.
 */
function sign(payload: string): string {
  return createHmac("sha256", signingSecret()).update(payload).digest("base64url");
}

const SESSION_PAYLOAD = (phone: string) => `session:${phone}`;
const ORDER_PAYLOAD = (orderNumber: string, expiresAt: string) =>
  `order:${orderNumber}:${expiresAt}`;

/** Constant-time compare so a signature can't be guessed byte by byte. */
function sigMatches(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ab.length !== bb.length) return false;
  return timingSafeEqual(ab, bb);
}

export async function setSession(phone: string): Promise<void> {
  const store = await cookies();
  store.set(COOKIE, `${phone}.${sign(SESSION_PAYLOAD(phone))}`, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: MAX_AGE,
  });
}

/** The signed-in phone, or null. Never trusts the cookie's contents unverified. */
export async function getSessionPhone(): Promise<string | null> {
  try {
    const raw = (await cookies()).get(COOKIE)?.value;
    if (!raw) return null;
    const at = raw.lastIndexOf(".");
    if (at <= 0) return null;
    const phone = raw.slice(0, at);
    const sig = raw.slice(at + 1);
    if (!sigMatches(sig, sign(SESSION_PAYLOAD(phone)))) return null;
    return phone;
  } catch {
    return null;
  }
}

export async function clearSession(): Promise<void> {
  (await cookies()).set(COOKIE, "", { path: "/", maxAge: 0 });
}

// ---- Reading the order you just placed --------------------------------------
/**
 * Permission to read ONE order, for a short while.
 *
 * The confirmation page reads the order back by its number, and order numbers
 * are short and sequential-looking, so that lookup cannot be open to everyone.
 * Most shoppers have a session by then and are checked against the order's
 * phone — but not all: checkout skips the code when the number has been
 * verified before, which happens on a device that was never signed in. Those
 * shoppers would be shown a failure on the page they land on after paying.
 *
 * So placing an order grants the right to read that one order. It is not a
 * session and cannot become one: it names a single order number, it expires in
 * two hours, and it says nothing about who the shopper is.
 *
 * The expiry is inside what gets signed, and checked here on every use. A
 * cookie's max-age is a request to the browser, not a rule: copy the value out
 * of one and it would otherwise be a permanent key to that order.
 *
 * Deliberately NOT setSession(): placing an order only requires a phone that
 * somebody verified at some point, so a session here would turn "can order
 * with a number that has been verified" into "is signed in as its owner".
 */
const ORDER_COOKIE = "bb_order";
const ORDER_MAX_AGE = 60 * 60 * 2;

export async function grantOrderView(orderNumber: string): Promise<void> {
  try {
    const n = String(orderNumber ?? "").trim();
    if (!n) return;
    const expiresAt = String(Date.now() + ORDER_MAX_AGE * 1000);
    const store = await cookies();
    store.set(ORDER_COOKIE, `${n}.${expiresAt}.${sign(ORDER_PAYLOAD(n, expiresAt))}`, {
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
      path: "/",
      maxAge: ORDER_MAX_AGE,
    });
  } catch (e) {
    // This runs AFTER the order has been written. The shopper has paid and the
    // order exists, so failing here would report a failure for something that
    // succeeded - and all that is actually lost is the convenience of reading
    // the confirmation without signing in. Never worth an order.
    console.error("[store-session] could not grant order view", (e as Error).message);
  }
}

/** Was this exact order just placed by this browser, recently enough? */
export async function mayViewOrder(orderNumber: string): Promise<boolean> {
  try {
    const want = String(orderNumber ?? "").trim();
    if (!want) return false;
    const raw = (await cookies()).get(ORDER_COOKIE)?.value;
    if (!raw) return false;

    // Parsed from the right, so an order number containing a dot stays whole.
    const sigAt = raw.lastIndexOf(".");
    if (sigAt <= 0) return false;
    const expAt = raw.lastIndexOf(".", sigAt - 1);
    if (expAt <= 0) return false;

    const number = raw.slice(0, expAt);
    const expiresAt = raw.slice(expAt + 1, sigAt);
    const sig = raw.slice(sigAt + 1);

    if (number !== want) return false;

    // The signature covers the expiry, so this cannot be moved forward without
    // the key. Checked before the comparison only because it is cheaper; both
    // have to hold.
    const until = Number(expiresAt);
    if (!Number.isFinite(until) || until <= Date.now()) return false;

    // The exact string that was signed, not a re-rendering of it.
    return sigMatches(sig, sign(ORDER_PAYLOAD(number, expiresAt)));
  } catch {
    return false;
  }
}
