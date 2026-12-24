import {
  ADMIN_COOKIE,
  SESSION_SECONDS,
  envOwnerUsername,
  signSession,
} from "@/lib/admin-session";
import { currentViewer, forgetViewers } from "@/lib/admin-guard";
import { passwordProblem } from "@/lib/permissions";
import { checkStaffPassword, findStaffById, setPassword } from "@/lib/staff-auth";
import { writeAudit } from "@/lib/audit";

export const dynamic = "force-dynamic";

/**
 * A member changing their own password.
 *
 * A plain form post rather than a server action, for the same reason the
 * sign-in form is one: a member who must change their password is held on
 * /account/password by the dashboard layout, and the thing that releases them
 * should not depend on the dashboard they cannot yet open.
 *
 * The current password is asked for even though they are already signed in.
 * A session left open on a shared screen is exactly how an account gets taken
 * over quietly, and the current password is the one thing the person at the
 * keyboard has to actually know.
 *
 * Setting a password ends every other session this member has open
 * (`setPassword` raises their epoch), so a laptop still signed in somewhere
 * else is signed out by the change. This one gets a fresh cookie back, or the
 * person who just changed their password would be signed out by doing it.
 */
const back = (error: string, first: boolean) =>
  new Response(null, {
    status: 303,
    headers: {
      Location: `/account/password?error=${error}${first ? "&first=1" : ""}`,
      "Cache-Control": "no-store",
    },
  });

export async function POST(req: Request) {
  const viewer = await currentViewer();
  if (!viewer) {
    return new Response(null, {
      status: 303,
      headers: { Location: "/admin-login?next=/account/password", "Cache-Control": "no-store" },
    });
  }

  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return back("invalid", false);
  }

  const first = viewer.mustChangePassword;

  // The environment owner's password is ADMIN_GATE_HASH in the server's .env.
  // There is no row to write, and writing one would quietly create a second
  // account with the same name.
  if (viewer.id === "" || viewer.username === envOwnerUsername()) return back("not_allowed", first);

  const current = String(form.get("current") ?? "").slice(0, 200);
  const next = String(form.get("password") ?? "").slice(0, 200);
  const confirm = String(form.get("confirm") ?? "").slice(0, 200);

  if (next !== confirm) return back("mismatch", first);
  const weak = passwordProblem(next);
  if (weak) return back(weak, first);
  if (next === current) return back("same", first);

  const check = await checkStaffPassword(viewer.username, current);
  if (!check.ok) return back("wrong", first);

  // Chosen by the person who will use it, so it is not temporary.
  await setPassword(viewer.id, next, false);
  forgetViewers();

  await writeAudit({
    action: "admin.password_changed",
    subject: viewer.username,
    summary: `${viewer.username} changed their own password`,
    meta: { first },
  }).catch(() => {});

  // A new cookie at the new epoch: every OTHER session this member had is now
  // stale, and this one is not.
  const row = await findStaffById(viewer.id);
  const secure =
    (req.headers.get("x-forwarded-proto") ?? new URL(req.url).protocol.replace(":", "")) === "https";
  const cookie = [
    `${ADMIN_COOKIE}=${encodeURIComponent(signSession(viewer.username, SESSION_SECONDS, row?.sessionEpoch ?? 1))}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${SESSION_SECONDS}`,
    secure ? "Secure" : "",
  ]
    .filter(Boolean)
    .join("; ");

  return new Response(null, {
    status: 303,
    headers: { Location: "/dashboard", "Set-Cookie": cookie, "Cache-Control": "no-store" },
  });
}
