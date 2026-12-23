import "server-only";

import { headers } from "next/headers";
import { envOwnerUsername, readSession } from "@/lib/admin-session";
import {
  canSee,
  canWrite,
  type Section,
  type Viewer,
} from "@/lib/permissions";
import { findStaffByUsername, viewerOf } from "@/lib/staff-auth";

/**
 * Refuse unless this request came from someone who got past the dashboard
 * login — and, since 3.3, unless that someone is allowed in this part of it.
 *
 * Until step 1.1 the only thing standing in front of the dashboard's 400-odd
 * server actions was Caddy's password on the *page* paths. That is not the
 * same protection, because a server action is not a page: it is a POST to any
 * URL carrying a `Next-Action` header whose id is in the public page bundle.
 * The password on /orders does not guard the action that cancels an order; it
 * guards the HTML that happens to contain the button.
 *
 * The header is trustworthy in a way a client value is not. Caddy sets it on
 * EVERY request with
 *
 *     request_header X-Admin-User "{http.auth.user.id}"
 *
 * which is a set, not an add: whatever a client sends is overwritten. Neither
 * the `web` container nor Varnish publishes a port, so there is no way in that
 * does not pass through Caddy first. An empty value therefore means "nobody
 * authenticated", never "the header got lost".
 *
 * That is true of the server and only of the server. The Vercel copies have no
 * Caddy, so there the header means whatever a client typed — and they read the
 * same production database. requireAdmin refuses there outright rather than
 * reading it.
 *
 * ---
 *
 * WHAT 3.3 CHANGED, AND WHAT IT DID NOT
 *
 * The file's old comment promised this would be the one place that changes,
 * and it was. `requireAdmin()` still returns the username and still throws,
 * so every existing call site keeps working unmodified. What is new is the
 * optional argument:
 *
 *     await requireAdmin("orders")   // may this person open Orders at all?
 *     await requireWrite("orders")   // ...and may they change something?
 *
 * Read and write are separate because "limited" exists: a member who may look
 * at the orders screen and may not touch it. There is no way to infer that
 * from the outside, so each action says which it is, and `check:permissions`
 * fails the build when one does not.
 *
 * THE HEADER IS NOT ENOUGH ANY MORE
 *
 * With one login, "Caddy says somebody authenticated" was the whole answer.
 * With several, the answer has to name which one, and whether that one is
 * still active and still holds a current session — so the cookie is read
 * first and the header is only a fallback for the single environment owner.
 * A member who was disabled two seconds ago must not be let in because Caddy
 * remembers their name.
 */

// =============================================================================
// Who is asking
// =============================================================================

/**
 * A few seconds of memory, so that a page that fires twenty actions does not
 * make twenty round trips for the same row.
 *
 * Short on purpose, and emptied outright by `forgetViewers()` whenever the
 * users screen writes anything. Disabling a member or resetting their password
 * takes effect on their next request, not in five seconds: the write and the
 * read are in the same process, so the explicit clear is what does the work
 * and the TTL is only there for the case where they are not.
 */
const VIEWER_TTL_MS = 5_000;
const cache = new Map<string, { at: number; viewer: Viewer | null }>();

export function forgetViewers(): void {
  cache.clear();
}

function ownerFromEnvironment(username: string): Viewer {
  return {
    id: "",
    username,
    name: username,
    role: "owner",
    sections: [],
    mustChangePassword: false,
  };
}

/**
 * The person this request belongs to, or null.
 *
 * Order matters and is the security of the whole thing:
 *
 *   1. the signed cookie, which names an account and the epoch it was minted
 *      at — the only source that can say *which* member;
 *   2. the environment owner, whose name Caddy may also have put in the
 *      header, and who has no row to check;
 *   3. nobody.
 */
export async function currentViewer(): Promise<Viewer | null> {
  if (process.env.VERCEL) return null;

  let cookieHeader: string | null = null;
  let fromCaddy = "";
  try {
    const h = await headers();
    cookieHeader = h.get("cookie");
    fromCaddy = h.get("x-admin-user")?.trim() ?? "";
  } catch {
    // headers() throws outside a request (module evaluation, a script). There
    // is no caller to authorise in that case, so there is no admin either.
    return null;
  }

  const session = readSession(cookieHeader);
  const envOwner = envOwnerUsername();

  if (session) {
    if (session.epoch === null) {
      // Verified in admin-session as the environment owner's old-shape token.
      return ownerFromEnvironment(session.user);
    }
    return await staffViewer(session.user, session.epoch);
  }

  // No cookie. Caddy's header still vouches for the environment owner, which
  // is what keeps the browser-password setup working if a server has not
  // moved to the sign-in page yet. It cannot vouch for a staff member: their
  // session has an epoch, and a header has no way to carry one.
  if (fromCaddy && envOwner && fromCaddy === envOwner) return ownerFromEnvironment(fromCaddy);

  // Local development has no Caddy in front of it, so nothing can ever be
  // there and every action would refuse. NODE_ENV is "production" in the
  // container (next build sets it, and the image runs next start), so this
  // cannot be switched on by an environment variable on the server — it is not
  // a flag anyone can flip, which is why it is this condition and not one.
  if (process.env.NODE_ENV === "development") return ownerFromEnvironment("dev");

  return null;
}

async function staffViewer(username: string, epoch: number): Promise<Viewer | null> {
  const key = `${username}#${epoch}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < VIEWER_TTL_MS) return hit.viewer;

  let viewer: Viewer | null = null;
  try {
    const row = await findStaffByUsername(username);
    // Every one of these is a way a session ends:
    //   gone      - the account was deleted
    //   !active   - the owner disabled them
    //   epoch     - their password was reset, or their role changed
    if (row && row.active && row.sessionEpoch === epoch) viewer = viewerOf(row);
  } catch {
    // The database is unreachable or 0103 is not applied yet. Refusing is the
    // safe answer: an action that cannot be authorised must not run.
    viewer = null;
  }
  cache.set(key, { at: Date.now(), viewer });
  if (cache.size > 500) for (const [k, v] of cache) if (Date.now() - v.at > VIEWER_TTL_MS) cache.delete(k);
  return viewer;
}

/** The dashboard login name, or "" when nobody authenticated. */
export async function adminUser(): Promise<string> {
  return (await currentViewer())?.username ?? "";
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
 */
export async function isAdminRequest(): Promise<boolean> {
  if (process.env.VERCEL) return false;
  return (await currentViewer()) !== null;
}

// =============================================================================
// Refusing
// =============================================================================

export class NotAllowedError extends Error {
  readonly section: Section | null;
  constructor(message: string, section: Section | null = null) {
    super(message);
    this.name = "NotAllowedError";
    this.section = section;
  }
}

/**
 * The first line of every admin action.
 *
 * Returns who is acting, so an action that wants to record it does not have to
 * read the header a second time. Throws otherwise — and throwing is the point:
 * there are 400-odd actions with 400-odd different return types, and the only
 * refusal that cannot be mistaken for a result is one that stops the function.
 *
 * Actions that wrap their work in try/catch turn this into their usual
 * `{ ok: false, error: "not_authorised" }`, which is the same shape they
 * already use for "not_configured". Either way the work does not happen.
 *
 * With a section, it also answers "may this person open this part of the
 * dashboard" — a read. For anything that writes, call `requireWrite`.
 */
export async function requireAdmin(section?: Section): Promise<string> {
  // Nothing on Vercel, whatever the header says.
  //
  // Everything above rests on Caddy overwriting X-Admin-User. The Vercel
  // copies have no Caddy, so there the header is simply whatever the client
  // typed — and they read the same production database. The middleware
  // refuses POSTs on *.vercel.app, but its matcher skips /api/*, /_next/* and
  // anything that looks like a file, and a server action can be posted to any
  // path at all, which is the whole lesson of step 1.1.
  //
  // So the dashboard does not run there. It was never meant to: those URLs
  // only redirect to the real site. This is first, before anything is even
  // read, because a refusal that depends on reading the right thing is a
  // refusal with a way around it.
  if (process.env.VERCEL) throw new Error("not_authorised");

  const viewer = await currentViewer();
  if (!viewer) throw new Error("not_authorised");
  if (section && !canSee(viewer, section)) throw new NotAllowedError("not_allowed", section);
  return viewer.username;
}

/** The first line of every admin action that CHANGES something. */
export async function requireWrite(section: Section): Promise<string> {
  if (process.env.VERCEL) throw new Error("not_authorised");
  const viewer = await currentViewer();
  if (!viewer) throw new Error("not_authorised");
  if (!canWrite(viewer, section)) throw new NotAllowedError("not_allowed", section);
  return viewer.username;
}

/**
 * For the handful of helpers that belong to several sections at once.
 *
 * /ai writes product copy, SEO text and theme wording, so it is reached from
 * Products, Online store and Marketing. Pinning it to one of them would refuse
 * it on the other two; leaving it unguarded would be a text generator anybody
 * signed in could spend her AI credit on.
 */
export async function requireAnySection(sections: Section[], write = true): Promise<string> {
  if (process.env.VERCEL) throw new Error("not_authorised");
  const viewer = await currentViewer();
  if (!viewer) throw new Error("not_authorised");
  const allowed = sections.some((s) => (write ? canWrite(viewer, s) : canSee(viewer, s)));
  if (!allowed) throw new NotAllowedError("not_allowed", sections[0] ?? null);
  return viewer.username;
}

/** The viewer themselves, for the screens that need the role and the name. */
export async function requireViewer(): Promise<Viewer> {
  if (process.env.VERCEL) throw new Error("not_authorised");
  const viewer = await currentViewer();
  if (!viewer) throw new Error("not_authorised");
  return viewer;
}

/** Only the owner. Users, plan and billing. */
export async function requireOwner(): Promise<Viewer> {
  const viewer = await requireViewer();
  if (viewer.role !== "owner") throw new NotAllowedError("not_allowed", "settings");
  return viewer;
}
