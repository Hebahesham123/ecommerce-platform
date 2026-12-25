import "server-only";
import crypto from "crypto";

/**
 * The dashboard sign-in, as a session instead of the browser's password box.
 *
 * Signing in at /admin-login checks the same username and password Caddy's
 * basic_auth used (ADMIN_GATE_USER / ADMIN_GATE_HASH, a bcrypt hash) and sets
 * the bb_admin cookie: the username and an expiry, signed with HMAC-SHA256.
 * Caddy's forward_auth asks /api/admin-auth/verify about every dashboard page
 * and every dashboard action, and adminUser() reads the same cookie, so an
 * action is refused without it even if a request somehow skipped Caddy.
 *
 * The signing key is ADMIN_SESSION_SECRET, or one derived from
 * STORE_SESSION_SECRET when that is not set. Changing either signs everyone
 * out.
 */

export const ADMIN_COOKIE = "bb_admin";
const DAY = 86_400;
export const SESSION_SECONDS = 12 * 3600;
export const REMEMBER_SECONDS = 30 * DAY;

function key(): Buffer {
  const own = (process.env.ADMIN_SESSION_SECRET ?? "").trim();
  if (own.length >= 32) return Buffer.from(own);
  const base = (process.env.STORE_SESSION_SECRET ?? "").trim();
  if (base.length < 16) throw new Error("admin_session_secret_missing");
  return crypto.createHmac("sha256", base).update("bb-admin-session/v1").digest();
}

const b64 = (b: Buffer | string) => Buffer.from(b).toString("base64url");

export function signSession(user: string, seconds: number): string {
  const payload = b64(JSON.stringify({ u: user, exp: Math.floor(Date.now() / 1000) + seconds }));
  const sig = b64(crypto.createHmac("sha256", key()).update(payload).digest());
  return `${payload}.${sig}`;
}

/** The username in a valid, unexpired session token, or "". */
export function verifySession(token: string | null | undefined): string {
  try {
    const [payload, sig] = String(token ?? "").split(".");
    if (!payload || !sig) return "";
    const want = crypto.createHmac("sha256", key()).update(payload).digest();
    const got = Buffer.from(sig, "base64url");
    if (got.length !== want.length || !crypto.timingSafeEqual(got, want)) return "";
    const data = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as { u?: string; exp?: number };
    if (!data.u || !data.exp || data.exp < Math.floor(Date.now() / 1000)) return "";
    // Only the configured user: changing ADMIN_GATE_USER signs the old one out.
    const expected = (process.env.ADMIN_GATE_USER ?? "").trim();
    if (expected && data.u !== expected) return "";
    return String(data.u).slice(0, 120);
  } catch {
    return "";
  }
}

export function readSessionCookie(cookieHeader: string | null | undefined): string {
  const m = String(cookieHeader ?? "").match(new RegExp(`(?:^|;\\s*)${ADMIN_COOKIE}=([^;]+)`));
  return m ? verifySession(decodeURIComponent(m[1])) : "";
}

/** Is the session sign-in switched on (ADMIN_LOGIN_MODE=session)? */
export function sessionLoginOn(): boolean {
  return (process.env.ADMIN_LOGIN_MODE ?? "").trim() === "session";
}

/**
 * Check the username and password against the dashboard's. The hash is the
 * one Caddy used: `caddy hash-password` output (bcrypt), stored base64-encoded.
 */
export async function checkPassword(user: string, password: string): Promise<boolean> {
  const wantUser = (process.env.ADMIN_GATE_USER ?? "").trim();
  const raw = (process.env.ADMIN_GATE_HASH ?? "").trim();
  if (!wantUser || !raw || !user || !password) return false;
  let hash = raw;
  if (!raw.startsWith("$2")) {
    try {
      hash = Buffer.from(raw, "base64").toString("utf8").trim();
    } catch {
      return false;
    }
  }
  if (!hash.startsWith("$2")) return false;
  const userOk = user.length === wantUser.length && crypto.timingSafeEqual(Buffer.from(user), Buffer.from(wantUser));
  const { compare } = await import("bcryptjs");
  // Always run the hash, so a wrong username takes as long as a wrong password.
  const passOk = await compare(password, hash);
  return userOk && passOk;
}

/** Where signing in lands when there is nowhere better to go back to. The
 *  site's own address ("/") is the shop now, not the dashboard. */
export const ADMIN_HOME = "/dashboard";

/** A same-site path to go back to after signing in, never another site. */
export function safeNext(raw: string | null | undefined): string {
  const v = String(raw ?? "");
  if (v === "/" || !v.startsWith("/") || v.startsWith("//") || v.includes("\\") || v.startsWith("/admin-login") || v.startsWith("/api/")) return ADMIN_HOME;
  return v.slice(0, 500);
}
