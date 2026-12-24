import {
  ADMIN_COOKIE,
  REMEMBER_SECONDS,
  SESSION_SECONDS,
  checkPassword,
  envOwnerUsername,
  safeNext,
  signSession,
} from "@/lib/admin-session";
import { checkStaffPassword } from "@/lib/staff-auth";
import { normalizeUsername } from "@/lib/permissions";
import { writeAudit } from "@/lib/audit";

export const dynamic = "force-dynamic";

/**
 * The dashboard sign-in form posts here (a plain form post, not a server
 * action, so it is not behind the dashboard gate it opens).
 *
 * TWO KINDS OF ACCOUNT, ONE FORM
 *
 *   - the owner in the environment (ADMIN_GATE_USER / ADMIN_GATE_HASH), who
 *     has no row and cannot be disabled — the way back in when the staff table
 *     is empty, unmigrated, or somebody has locked themselves out;
 *   - a member of staff in app_users, whose cookie carries their session epoch
 *     so the owner can end it.
 *
 * The environment owner is tried first and a staff row may not take that
 * username (the users screen refuses it), so there is never a question of
 * which one a name means.
 *
 * ONE ANSWER FOR EVERY REFUSAL
 *
 * A wrong username, a wrong password, a member with no password yet and a
 * disabled member all come back as `wrong`. Anything else is a way to ask the
 * sign-in page which usernames exist and which of them still work. The two
 * exceptions are deliberate and tell an attacker nothing they could not
 * measure anyway: `too_many` (this address is rate limited) and `locked`
 * (this account is shut for a quarter of an hour), both of which a real person
 * needs to be told or they will keep trying.
 *
 * Rate limiting is in two layers. Per address here, in memory, at most 8 tries
 * per 10 minutes; per account in the database (app_users.locked_until), which
 * survives a restart and cannot be walked around with a second address.
 */

const WINDOW = 10 * 60_000;
const MAX = 8;
const tries = new Map<string, { at: number; n: number }>();

function blocked(ip: string): boolean {
  const now = Date.now();
  const t = tries.get(ip);
  if (!t || now - t.at > WINDOW) return false;
  return t.n >= MAX;
}
function failed(ip: string) {
  const now = Date.now();
  const t = tries.get(ip);
  if (!t || now - t.at > WINDOW) tries.set(ip, { at: now, n: 1 });
  else t.n++;
  if (tries.size > 2000) for (const [k, v] of tries) if (now - v.at > WINDOW) tries.delete(k);
}

const back = (next: string, error: string) =>
  new Response(null, {
    status: 303,
    headers: {
      Location: `/admin-login?error=${error}${next !== "/" ? `&next=${encodeURIComponent(next)}` : ""}`,
      "Cache-Control": "no-store",
    },
  });

export async function POST(req: Request) {
  const ip = (req.headers.get("x-forwarded-for") ?? "").split(",")[0].trim() || "unknown";
  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return back("/", "invalid");
  }
  const next = safeNext(String(form.get("next") ?? ""));
  if (blocked(ip)) return back(next, "too_many");

  const typed = String(form.get("username") ?? "").trim().slice(0, 120);
  const password = String(form.get("password") ?? "").slice(0, 200);
  const remember = form.get("remember") === "on";
  const seconds = remember ? REMEMBER_SECONDS : SESSION_SECONDS;

  // ---- the owner in the environment -----------------------------------------
  if (await checkPassword(typed, password)) {
    tries.delete(ip);
    await writeAudit({
      action: "admin.sign_in",
      subject: typed,
      summary: `Dashboard sign-in from ${ip}`,
      meta: { remember, kind: "environment_owner" },
    }).catch(() => {});
    return done(req, signSession(typed, seconds), seconds, next);
  }

  // ---- a member of staff -----------------------------------------------------
  const username = normalizeUsername(typed);
  // A staff row can never hold the environment owner's username, so there is
  // nothing to resolve between them — but if one ever did, the owner above has
  // already answered and this would not be reached.
  const result = username && username !== normalizeUsername(envOwnerUsername())
    ? await checkStaffPassword(username, password)
    : ({ ok: false, reason: "wrong" } as const);

  if (!result.ok) {
    failed(ip);
    await writeAudit({
      action: "admin.sign_in_failed",
      subject: username || typed.slice(0, 40),
      summary: `Refused dashboard sign-in from ${ip}`,
      // The real reason goes in the log even though the page will not say it:
      // "disabled" and "no_password" are the two that explain a support call.
      meta: { reason: result.reason, ip },
    }).catch(() => {});
    return back(next, result.reason === "locked" ? "locked" : "wrong");
  }

  tries.delete(ip);
  await writeAudit({
    action: "admin.sign_in",
    subject: result.row.username,
    summary: `Dashboard sign-in from ${ip}`,
    meta: { remember, role: result.row.role, kind: "staff" },
  }).catch(() => {});

  // A password somebody else chose is a password that has to be changed before
  // it is used for anything. The session is real so they can reach the form;
  // the middleware keeps them on it until they do.
  const target = result.row.mustChangePassword ? "/account/password?first=1" : next;
  return done(req, signSession(result.row.username, seconds, result.row.sessionEpoch), seconds, target);
}

function done(req: Request, token: string, seconds: number, next: string) {
  const secure =
    (req.headers.get("x-forwarded-proto") ?? new URL(req.url).protocol.replace(":", "")) === "https";
  const cookie = [
    `${ADMIN_COOKIE}=${encodeURIComponent(token)}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${seconds}`,
    secure ? "Secure" : "",
  ]
    .filter(Boolean)
    .join("; ");
  return new Response(null, {
    status: 303,
    headers: { Location: next, "Set-Cookie": cookie, "Cache-Control": "no-store" },
  });
}
