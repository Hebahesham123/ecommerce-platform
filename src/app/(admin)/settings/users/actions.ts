"use server";

import { revalidatePath } from "next/cache";
import { forgetViewers, requireOwner } from "@/lib/admin-guard";
import { envOwnerUsername } from "@/lib/admin-session";
import { writeAudit } from "@/lib/audit";
import {
  isRole,
  normalizeUsername,
  passwordProblem,
  sectionsForSave,
  userChangeProblem,
  usernameProblem,
  type Role,
  type Section,
  type UserRow,
} from "@/lib/permissions";
import {
  createStaff,
  deleteStaff,
  endSessions,
  hashPassword,
  listStaff,
  setPassword,
  staffTableMissing,
  suggestPassword,
  updateStaff,
  type StaffRow,
} from "@/lib/staff-auth";

/**
 * Settings → Users and permissions.
 *
 * EVERY action here starts with `requireOwner()`, not `requireAdmin()`.
 * Handing out roles is the one job an admin may not do, because an admin who
 * could give themselves the owner role would be an owner with extra steps.
 *
 * The refusals — the last owner, changing your own role — are decided in
 * `@/lib/permissions` and applied here, so the screen and the server cannot
 * disagree about what is allowed. The screen hides the buttons as a courtesy;
 * these functions are the rule.
 */

export type ActionResult<T = void> = { ok: true; data: T } | { ok: false; error: string };

export type MemberView = {
  id: string;
  username: string;
  name: string;
  email: string | null;
  role: Role;
  sections: Section[];
  active: boolean;
  hasPassword: boolean;
  mustChangePassword: boolean;
  lockedUntil: string | null;
  lastSignInAt: string | null;
  isSelf: boolean;
};

export type UsersData = {
  members: MemberView[];
  /** The owner from the server's settings, who has no row and cannot be edited. */
  environmentOwner: string;
  /** 0103 has not been applied yet; the screen says so instead of failing. */
  migrationMissing: boolean;
  me: { username: string; id: string };
};

function view(row: StaffRow, meId: string): MemberView {
  return {
    id: row.id,
    username: row.username,
    name: row.name,
    email: row.email,
    role: row.role,
    sections: row.sections,
    active: row.active,
    hasPassword: row.hasPassword,
    mustChangePassword: row.mustChangePassword,
    lockedUntil: row.lockedUntil,
    lastSignInAt: row.lastSignInAt,
    isSelf: row.id === meId,
  };
}

const rows = (members: MemberView[]): UserRow[] =>
  members.map((m) => ({ id: m.id, username: m.username, role: m.role, active: m.active }));

export async function loadUsers(): Promise<ActionResult<UsersData>> {
  const me = await requireOwner();
  try {
    if (await staffTableMissing()) {
      return {
        ok: true,
        data: {
          members: [],
          environmentOwner: envOwnerUsername(),
          migrationMissing: true,
          me: { username: me.username, id: me.id },
        },
      };
    }
    const staff = await listStaff();
    return {
      ok: true,
      data: {
        members: staff.map((r) => view(r, me.id)),
        environmentOwner: envOwnerUsername(),
        migrationMissing: false,
        me: { username: me.username, id: me.id },
      },
    };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

export type AddMemberInput = {
  username: string;
  name: string;
  email?: string | null;
  role: Role;
  sections: Section[];
  password: string;
};

/**
 * A new member, with the temporary password the owner typed.
 *
 * The password is hashed here and never stored, logged or returned. What comes
 * back is the member's id; the owner already has the password, because she is
 * the one who typed it.
 */
export async function addMember(
  input: AddMemberInput,
): Promise<ActionResult<{ id: string }>> {
  const me = await requireOwner();
  try {
    const bad = usernameProblem(input.username);
    if (bad) return { ok: false, error: bad };
    const username = normalizeUsername(input.username);
    // The owner in the server's settings has no row. A second account with
    // that name would be a second meaning for one username, and sign-in tries
    // the environment first, so the row would simply never be reached.
    if (username === normalizeUsername(envOwnerOrEmpty())) {
      return { ok: false, error: "username_is_owner" };
    }
    if (!isRole(input.role)) return { ok: false, error: "bad_role" };
    const weak = passwordProblem(input.password);
    if (weak) return { ok: false, error: weak };
    if (!input.name.trim()) return { ok: false, error: "name_required" };

    const hash = await hashPassword(input.password);
    const id = await createStaff(
      {
        username,
        name: input.name,
        email: input.email ?? null,
        role: input.role,
        sections: sectionsForSave(input.role, input.sections),
        active: true,
      },
      hash,
    );
    forgetViewers();
    await writeAudit({
      action: "user.created",
      subject: username,
      summary: `${me.username} added ${username} as ${input.role}`,
      after: { username, role: input.role, sections: sectionsForSave(input.role, input.sections) },
    }).catch(() => {});
    revalidatePath("/settings/users");
    return { ok: true, data: { id } };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

export type EditMemberInput = {
  id: string;
  name?: string;
  email?: string | null;
  role?: Role;
  sections?: Section[];
};

export async function editMember(input: EditMemberInput): Promise<ActionResult> {
  const me = await requireOwner();
  try {
    const staff = await listStaff();
    const before = staff.find((s) => s.id === input.id);
    if (!before) return { ok: false, error: "user_not_found" };

    if (input.role !== undefined && !isRole(input.role)) return { ok: false, error: "bad_role" };

    const refusal = userChangeProblem(
      staff.map((s) => ({ id: s.id, username: s.username, role: s.role, active: s.active })),
      me.id,
      input.id,
      { role: input.role, sections: input.sections },
    );
    if (refusal) return { ok: false, error: refusal };

    const role = input.role ?? before.role;
    const sections =
      input.sections !== undefined || input.role !== undefined
        ? sectionsForSave(role, input.sections ?? before.sections)
        : undefined;

    await updateStaff(input.id, {
      name: input.name,
      email: input.email,
      role: input.role,
      sections,
    });

    // A member whose role or sections just changed must not keep the ones the
    // page they are looking at was drawn with. Their next request re-reads the
    // row; ending the session is what forces that to be a fresh sign-in rather
    // than a page that still has the old buttons on it.
    if (input.role !== undefined || sections !== undefined) await endSessions(input.id);
    forgetViewers();

    await writeAudit({
      action: "user.updated",
      subject: before.username,
      summary: `${me.username} changed ${before.username}`,
      before: { role: before.role, sections: before.sections, name: before.name },
      after: { role, sections: sections ?? before.sections, name: input.name ?? before.name },
    }).catch(() => {});
    revalidatePath("/settings/users");
    return { ok: true, data: undefined };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

/** Disable or re-enable a member. Disabling ends their sessions at once. */
export async function setMemberActive(id: string, active: boolean): Promise<ActionResult> {
  const me = await requireOwner();
  try {
    const staff = await listStaff();
    const before = staff.find((s) => s.id === id);
    if (!before) return { ok: false, error: "user_not_found" };

    const refusal = userChangeProblem(
      staff.map((s) => ({ id: s.id, username: s.username, role: s.role, active: s.active })),
      me.id,
      id,
      { active },
    );
    if (refusal) return { ok: false, error: refusal };

    await updateStaff(id, { active });
    // Both halves matter: the flag stops the next sign-in, the epoch stops the
    // session that is already open. Without the second, a disabled member
    // keeps working until their cookie expires, which can be thirty days.
    if (!active) await endSessions(id);
    forgetViewers();

    await writeAudit({
      action: active ? "user.enabled" : "user.disabled",
      subject: before.username,
      summary: `${me.username} ${active ? "enabled" : "disabled"} ${before.username}`,
    }).catch(() => {});
    revalidatePath("/settings/users");
    return { ok: true, data: undefined };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

export async function removeMember(id: string): Promise<ActionResult> {
  const me = await requireOwner();
  try {
    const staff = await listStaff();
    const before = staff.find((s) => s.id === id);
    if (!before) return { ok: false, error: "user_not_found" };

    const refusal = userChangeProblem(
      staff.map((s) => ({ id: s.id, username: s.username, role: s.role, active: s.active })),
      me.id,
      id,
      { deleted: true },
    );
    if (refusal) return { ok: false, error: refusal };

    await deleteStaff(id);
    forgetViewers();
    await writeAudit({
      action: "user.deleted",
      subject: before.username,
      summary: `${me.username} removed ${before.username}`,
      before: { role: before.role, sections: before.sections },
    }).catch(() => {});
    revalidatePath("/settings/users");
    return { ok: true, data: undefined };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

/**
 * A new temporary password, returned once so the owner can pass it on.
 *
 * This is the only function in the repo that returns a password, and it
 * returns one that was just generated rather than one that was stored — the
 * stored form is a bcrypt hash and is never read out of the database at all.
 * The member must change it at their next sign-in, and every session they had
 * open ends the moment it is set.
 */
export async function resetMemberPassword(
  id: string,
  password?: string | null,
): Promise<ActionResult<{ password: string }>> {
  const me = await requireOwner();
  try {
    const staff = await listStaff();
    const before = staff.find((s) => s.id === id);
    if (!before) return { ok: false, error: "user_not_found" };

    const chosen = String(password ?? "").trim() || suggestPassword();
    const weak = passwordProblem(chosen);
    if (weak) return { ok: false, error: weak };

    await setPassword(id, chosen, true);
    forgetViewers();

    await writeAudit({
      action: "user.password_reset",
      subject: before.username,
      summary: `${me.username} reset the password for ${before.username}`,
      // The password itself is deliberately not in the record.
      meta: { generated: !password },
    }).catch(() => {});
    revalidatePath("/settings/users");
    return { ok: true, data: { password: chosen } };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

/** A password the owner can read out, for the Add form. */
export async function newPasswordSuggestion(): Promise<ActionResult<{ password: string }>> {
  await requireOwner();
  return { ok: true, data: { password: suggestPassword() } };
}

function envOwnerOrEmpty(): string {
  return envOwnerUsername() || "\u0000never-matches";
}
