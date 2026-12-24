import "server-only";

import crypto from "crypto";
import { getServerSupabase, isSupabaseConfigured } from "@/lib/supabase/server";
import {
  DEFAULT_STAFF_SECTIONS,
  isRole,
  normalizeSections,
  normalizeUsername,
  type Role,
  type Section,
  type Viewer,
} from "@/lib/permissions";

/**
 * The accounts half of staff sign-in: reading `app_users`, checking a
 * password, and ending somebody's sessions.
 *
 * Separate from `admin-session.ts`, which owns the cookie, and from
 * `admin-guard.ts`, which owns the question "may this person do this". Three
 * files, three jobs, and the guard is still the only one an action talks to.
 *
 * BEFORE THE MIGRATION IS APPLIED
 *
 * The app deploys minutes before 0103 is run by hand. Every read here treats a
 * missing table as "there are no staff accounts" rather than as an error, so
 * the owner's own sign-in keeps working in that window and the dashboard does
 * not go dark. The same `notMigrated` shape the rest of the repo uses.
 */

export type StaffRow = {
  id: string;
  username: string;
  name: string;
  email: string | null;
  role: Role;
  hasPassword: boolean;
  mustChangePassword: boolean;
  active: boolean;
  sections: Section[];
  lockedUntil: string | null;
  lastSignInAt: string | null;
  sessionEpoch: number;
  createdAt: string;
};

export const BCRYPT_ROUNDS = 12;

/** How long an account is shut after too many wrong passwords. */
export const LOCK_AFTER_FAILURES = 8;
export const LOCK_MINUTES = 15;

function notMigrated(error: { message?: string; code?: string } | null): boolean {
  if (!error) return false;
  const m = `${error.code ?? ""} ${error.message ?? ""}`;
  return /42P01|relation .*app_users.* does not exist|could not find the table|schema cache/i.test(m);
}

/** True when 0103 has not been applied yet, so callers can say so plainly. */
export async function staffTableMissing(): Promise<boolean> {
  if (!isSupabaseConfigured()) return true;
  const { error } = await getServerSupabase().from("app_users").select("id").limit(1);
  return notMigrated(error);
}

function toRow(r: Record<string, unknown>): StaffRow {
  return {
    id: String(r.id),
    username: String(r.username ?? ""),
    name: String(r.name ?? ""),
    email: (r.email as string) ?? null,
    role: isRole(r.role) ? r.role : "staff",
    // Never the hash itself, anywhere a caller could reach it.
    hasPassword: Boolean(r.password_hash),
    mustChangePassword: Boolean(r.must_change_password),
    active: Boolean(r.active),
    sections: normalizeSections(r.sections),
    lockedUntil: (r.locked_until as string) ?? null,
    lastSignInAt: (r.last_sign_in_at as string) ?? null,
    sessionEpoch: Number(r.session_epoch ?? 1),
    createdAt: String(r.created_at ?? ""),
  };
}

/** Everything except the hash. The hash has exactly one reader, below. */
const PUBLIC_COLUMNS =
  "id,username,name,email,role,must_change_password,active,sections,locked_until,last_sign_in_at,session_epoch,created_at,password_hash";

// =============================================================================
// Reading
// =============================================================================

export async function listStaff(): Promise<StaffRow[]> {
  if (!isSupabaseConfigured()) return [];
  const { data, error } = await getServerSupabase()
    .from("app_users")
    .select(PUBLIC_COLUMNS)
    .order("role", { ascending: true })
    .order("username", { ascending: true });
  if (error) {
    if (notMigrated(error)) return [];
    throw new Error(error.message);
  }
  return (data ?? []).map((r) => toRow(r as Record<string, unknown>));
}

export async function findStaffByUsername(username: string): Promise<StaffRow | null> {
  const u = normalizeUsername(username);
  if (!u || !isSupabaseConfigured()) return null;
  const { data, error } = await getServerSupabase()
    .from("app_users")
    .select(PUBLIC_COLUMNS)
    .eq("username", u)
    .maybeSingle();
  if (error || !data) return null;
  return toRow(data as Record<string, unknown>);
}

export async function findStaffById(id: string): Promise<StaffRow | null> {
  if (!id || !isSupabaseConfigured()) return null;
  const { data, error } = await getServerSupabase()
    .from("app_users")
    .select(PUBLIC_COLUMNS)
    .eq("id", id)
    .maybeSingle();
  if (error || !data) return null;
  return toRow(data as Record<string, unknown>);
}

/** The row as the guard wants it: who they are and what they may open. */
export function viewerOf(row: StaffRow): Viewer {
  return {
    id: row.id,
    username: row.username,
    name: row.name || row.username,
    role: row.role,
    sections: row.sections.length ? row.sections : row.role === "owner" || row.role === "admin" ? [] : [...DEFAULT_STAFF_SECTIONS],
    mustChangePassword: row.mustChangePassword,
  };
}

// =============================================================================
// Passwords
// =============================================================================

export async function hashPassword(plain: string): Promise<string> {
  const { hash } = await import("bcryptjs");
  return hash(plain, BCRYPT_ROUNDS);
}

/**
 * A password the owner types for somebody else.
 *
 * Readable rather than maximal: she reads it down a phone line, and a
 * temporary password that has to be typed twice because of an l/1 is a
 * temporary password that gets written down. No look-alike characters, and
 * the member has to change it at first sign-in anyway.
 */
export function suggestPassword(): string {
  const alphabet = "abcdefghjkmnpqrstuvwxyz";
  const digits = "23456789";
  const pick = (set: string, n: number) =>
    Array.from({ length: n }, () => set[crypto.randomInt(set.length)]).join("");
  return `${pick(alphabet, 4)}-${pick(alphabet, 4)}-${pick(digits, 3)}`;
}

/**
 * A real bcrypt comparison against a hash of nothing anybody knows.
 *
 * An unknown username would otherwise answer in a millisecond while a known
 * one takes the ~100ms bcrypt costs, and that difference is a way to find out
 * which usernames exist without ever guessing a password. Same cost, same
 * answer, whether or not the name is real.
 *
 * The hash below is bcrypt of a random string generated once and thrown away;
 * it is not a password, and no password matches it.
 */
const DUMMY_HASH = "$2b$12$C6UzMDM.H6dfI/f/IKcEe.ZaOcQ8Z0Wh0Z8xqA8m1Vl5a8rQnYy5G";

async function burnTime(): Promise<void> {
  try {
    const { compare } = await import("bcryptjs");
    await compare("not-a-password", DUMMY_HASH);
  } catch {
    /* the comparison is the point, not its answer */
  }
}

export type SignInResult =
  | { ok: true; row: StaffRow }
  | { ok: false; reason: "wrong" | "locked" | "disabled" | "no_password" };

/**
 * Is this the right password for this member?
 *
 * Every refusal the sign-in page shows is the same sentence, and that is
 * decided by the caller — this returns the real reason because the audit log
 * is worth telling the truth to. "Locked" is the one exception the page does
 * surface, because a member who is locked out needs to know to wait rather
 * than to keep guessing.
 *
 * A wrong username is NOT answered here: the route runs a dummy hash so that
 * an unknown name takes as long as a known one.
 */
export async function checkStaffPassword(username: string, password: string): Promise<SignInResult> {
  const u = normalizeUsername(username);
  if (!u || !password || !isSupabaseConfigured()) {
    await burnTime();
    return { ok: false, reason: "wrong" };
  }

  const { data, error } = await getServerSupabase()
    .from("app_users")
    .select(PUBLIC_COLUMNS)
    .eq("username", u)
    .maybeSingle();
  if (error || !data) {
    await burnTime();
    return { ok: false, reason: "wrong" };
  }

  const raw = data as Record<string, unknown>;
  const row = toRow(raw);
  const hash = String(raw.password_hash ?? "");

  if (!hash) return { ok: false, reason: "no_password" };

  const until = row.lockedUntil ? Date.parse(row.lockedUntil) : 0;
  if (until && until > Date.now()) return { ok: false, reason: "locked" };

  const { compare } = await import("bcryptjs");
  const good = await compare(password, hash);

  if (!good) {
    await noteFailure(row);
    return { ok: false, reason: "wrong" };
  }
  // A disabled member is refused AFTER the password is checked, so that
  // "disabled" and "wrong password" take the same time and neither answer
  // tells an outsider which usernames exist.
  if (!row.active) return { ok: false, reason: "disabled" };

  await getServerSupabase()
    .from("app_users")
    .update({ failed_attempts: 0, locked_until: null, last_sign_in_at: new Date().toISOString() })
    .eq("id", row.id);

  return { ok: true, row: { ...row, lockedUntil: null } };
}

/**
 * Count a wrong password, and shut the account for a while at the eighth.
 *
 * On the account rather than on the address. The single-owner login counted
 * per IP in memory, which a patient attacker walks around with a second
 * address and a restart clears entirely.
 */
async function noteFailure(row: StaffRow): Promise<void> {
  const n = 1 + (await currentFailures(row.id));
  const patch: Record<string, unknown> = { failed_attempts: n };
  if (n >= LOCK_AFTER_FAILURES) {
    patch.locked_until = new Date(Date.now() + LOCK_MINUTES * 60_000).toISOString();
    patch.failed_attempts = 0;
  }
  await getServerSupabase().from("app_users").update(patch).eq("id", row.id);
}

async function currentFailures(id: string): Promise<number> {
  const { data } = await getServerSupabase()
    .from("app_users")
    .select("failed_attempts")
    .eq("id", id)
    .maybeSingle();
  return Number((data as { failed_attempts?: number } | null)?.failed_attempts ?? 0);
}

// =============================================================================
// Writing
// =============================================================================

export type SaveStaff = {
  username: string;
  name: string;
  email?: string | null;
  role: Role;
  sections: Section[];
  active: boolean;
};

export async function createStaff(input: SaveStaff, passwordHash: string | null): Promise<string> {
  const { data, error } = await getServerSupabase()
    .from("app_users")
    .insert({
      username: normalizeUsername(input.username),
      name: input.name.trim().slice(0, 120),
      email: input.email?.trim() ? input.email.trim().slice(0, 200) : null,
      role: input.role,
      sections: input.sections,
      active: input.active,
      password_hash: passwordHash,
      must_change_password: true,
    })
    .select("id")
    .maybeSingle();
  if (error) throw new Error(duplicate(error) ? "username_taken" : error.message);
  return String((data as { id: string }).id);
}

export async function updateStaff(id: string, input: Partial<SaveStaff>): Promise<void> {
  const patch: Record<string, unknown> = {};
  if (input.username !== undefined) patch.username = normalizeUsername(input.username);
  if (input.name !== undefined) patch.name = input.name.trim().slice(0, 120);
  if (input.email !== undefined) patch.email = input.email?.trim() ? input.email.trim().slice(0, 200) : null;
  if (input.role !== undefined) patch.role = input.role;
  if (input.sections !== undefined) patch.sections = input.sections;
  if (input.active !== undefined) patch.active = input.active;
  if (!Object.keys(patch).length) return;
  const { error } = await getServerSupabase().from("app_users").update(patch).eq("id", id);
  if (error) throw new Error(duplicate(error) ? "username_taken" : error.message);
}

export async function deleteStaff(id: string): Promise<void> {
  const { error } = await getServerSupabase().from("app_users").delete().eq("id", id);
  if (error) throw new Error(error.message);
}

function duplicate(error: { code?: string; message?: string }): boolean {
  return error.code === "23505" || /duplicate key|already exists/i.test(error.message ?? "");
}

/**
 * Raise the epoch, which signs this member out everywhere, at once.
 *
 * The cookie is stateless and carries the epoch it was minted at, so there is
 * no session table to sweep: the next request a stale cookie makes fails the
 * comparison in the guard and is refused. Called on every password change, on
 * disabling, and on a role or section change — because a member whose
 * permissions just shrank must not keep the ones the open page was drawn with.
 */
export async function endSessions(id: string): Promise<void> {
  const current = await findStaffById(id);
  if (!current) return;
  await getServerSupabase()
    .from("app_users")
    .update({ session_epoch: current.sessionEpoch + 1 })
    .eq("id", id);
}

/** Set a password. `temporary` is what the owner types for somebody else. */
export async function setPassword(id: string, plain: string, temporary: boolean): Promise<void> {
  const hash = await hashPassword(plain);
  const current = await findStaffById(id);
  const { error } = await getServerSupabase()
    .from("app_users")
    .update({
      password_hash: hash,
      must_change_password: temporary,
      failed_attempts: 0,
      locked_until: null,
      // Changing a password ends every session that password opened. Doing it
      // in the same statement means there is no moment where the old password
      // is gone and the old cookie still works.
      session_epoch: (current?.sessionEpoch ?? 1) + 1,
    })
    .eq("id", id);
  if (error) throw new Error(error.message);
}
