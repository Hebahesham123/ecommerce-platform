import {
  ADMIN_COOKIE,
  ADMIN_HOME,
  REMEMBER_SECONDS,
  SESSION_SECONDS,
  checkPassword,
  safeNext,
  signSession,
} from "@/lib/admin-session";
import { writeAudit } from "@/lib/audit";

export const dynamic = "force-dynamic";

/**
 * The dashboard sign-in form posts here (a plain form post, not a server
 * action, so it is not behind the dashboard gate it opens).
 *
 * At most 8 tries per address per 10 minutes; every failure is slowed down
 * by the password hash itself.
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
    headers: { Location: `/admin-login?error=${error}${next !== ADMIN_HOME ? `&next=${encodeURIComponent(next)}` : ""}`, "Cache-Control": "no-store" },
  });

export async function POST(req: Request) {
  const ip = (req.headers.get("x-forwarded-for") ?? "").split(",")[0].trim() || "unknown";
  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return back(ADMIN_HOME, "invalid");
  }
  const next = safeNext(String(form.get("next") ?? ""));
  if (blocked(ip)) return back(next, "too_many");

  const user = String(form.get("username") ?? "").trim().slice(0, 120);
  const password = String(form.get("password") ?? "").slice(0, 200);
  const remember = form.get("remember") === "on";

  if (!(await checkPassword(user, password))) {
    failed(ip);
    return back(next, "wrong");
  }
  tries.delete(ip);

  const seconds = remember ? REMEMBER_SECONDS : SESSION_SECONDS;
  const secure = (req.headers.get("x-forwarded-proto") ?? new URL(req.url).protocol.replace(":", "")) === "https";
  const cookie = [
    `${ADMIN_COOKIE}=${encodeURIComponent(signSession(user, seconds))}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${seconds}`,
    secure ? "Secure" : "",
  ]
    .filter(Boolean)
    .join("; ");

  await writeAudit({ action: "admin.sign_in", subject: user, summary: `Dashboard sign-in from ${ip}`, meta: { remember } }).catch(() => {});
  return new Response(null, { status: 303, headers: { Location: next, "Set-Cookie": cookie, "Cache-Control": "no-store" } });
}
