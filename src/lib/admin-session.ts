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

/**
 * Who the cookie says this is.
 *
 * `epoch` is how a session ends early. A staff cookie carries the
 * app_users.session_epoch it was minted at; resetting that member's password
 * or disabling them raises the column by one, and every cookie they hold stops
 * matching on its next request. There is no session table to sweep, which is
 * the only way a stateless cookie can be revoked at all.
 *
 * An owner signing in from the environment (ADMIN_GATE_USER) has no row and
 * therefore no epoch, which is also why `epoch` is optional rather than zero:
 * absent means "this is the environment owner", and the guard checks that it
 * really is before believing it.
 */
export type AdminSession = { user: string; epoch: number | null };

export function signSession(user: string, seconds: number, epoch?: number | null): string {
  const body: { u: string; exp: number; e?: number } = {
    u: user,
    exp: Math.floor(Date.now() / 1000) + seconds,
  };
  if (typeof epoch === "number") body.e = epoch;
  const payload = b64(JSON.stringify(body));
  const sig = b64(crypto.createHmac("sha256", key()).update(payload).digest());
  return `${payload}.${sig}`;
}

/**
 * The session in a valid, unexpired token, or null.
 *
 * This checks the signature and the clock and nothing else. It deliberately no
 * longer insists the username is ADMIN_GATE_USER: there is more than one
 * account now, and whether a name is still a real, active member is a question
 * for the database, which this file does not read. `admin-guard.ts` asks it.
 *
 * A token with no epoch is only honoured for the environment owner — that is
 * the shape every cookie had before staff accounts existed, so an owner signed
 * in across this deploy stays signed in, and nobody else can mint one by
 * leaving the field out.
 */
export function verifyToken(token: string | null | undefined): AdminSession | null {
  try {
    const [payload, sig] = String(token ?? "").split(".");
    if (!payload || !sig) return null;
    const want = crypto.createHmac("sha256", key()).update(payload).digest();
    const got = Buffer.from(sig, "base64url");
    if (got.length !== want.length || !crypto.timingSafeEqual(got, want)) return null;
    const data = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as {
      u?: string;
      exp?: number;
      e?: number;
    };
    if (!data.u || !data.exp || data.exp < Math.floor(Date.now() / 1000)) return null;
    const user = String(data.u).slice(0, 120);
    const epoch = typeof data.e === "number" && Number.isFinite(data.e) ? data.e : null;
    if (epoch === null) {
      // The old shape: the environment owner, and only them.
      const expected = (process.env.ADMIN_GATE_USER ?? "").trim();
      if (!expected || user !== expected) return null;
    }
    return { user, epoch };
  } catch {
    return null;
  }
}

/** The username in a valid token, or "". The signature the old callers use. */
export function verifySession(token: string | null | undefined): string {
  return verifyToken(token)?.user ?? "";
}

export function readSessionToken(cookieHeader: string | null | undefined): string {
  const m = String(cookieHeader ?? "").match(new RegExp(`(?:^|;\\s*)${ADMIN_COOKIE}=([^;]+)`));
  return m ? decodeURIComponent(m[1]) : "";
}

export function readSession(cookieHeader: string | null | undefined): AdminSession | null {
  return verifyToken(readSessionToken(cookieHeader));
}

export function readSessionCookie(cookieHeader: string | null | undefined): string {
  return readSession(cookieHeader)?.user ?? "";
}

/**
 * The owner who signs in from the environment.
 *
 * Has no row in app_users on purpose: it is the way back in when the table is
 * empty, when 0103 has not been applied, and when somebody has locked
 * themselves out of their own dashboard. An account that can be disabled is
 * not an escape hatch.
 */
export function envOwnerUsername(): string {
  return (process.env.ADMIN_GATE_USER ?? "").trim();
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

/** A same-site path to go back to after signing in, never another site. */
export function safeNext(raw: string | null | undefined): string {
  const v = String(raw ?? "");
  if (!v.startsWith("/") || v.startsWith("//") || v.includes("\\") || v.startsWith("/admin-login") || v.startsWith("/api/")) return "/";
  return v.slice(0, 500);
}
