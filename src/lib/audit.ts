import "server-only";

import { adminUser } from "@/lib/admin-guard";
import { getServerSupabase, isSupabaseConfigured } from "@/lib/supabase/server";

/**
 * The record of dangerous things staff do: refunds, discounts, gift cards,
 * order edits (security plan step 3.4). Rows go to `admin_audit`, which is
 * append-only — see migration 0065.
 *
 * OBSERVE FIRST, ENFORCE LATER
 *
 * A failed audit write does not fail the action by default. It is logged
 * loudly and the refund still happens. That is the wrong end state — an
 * action nobody can account for should not be allowed — but it is the right
 * order of operations: the app deploys minutes before a migration is applied
 * by hand, and a fail-closed audit would take refunds down in that window for
 * no security gain. Set AUDIT_ENFORCE=true once 0065 is applied everywhere
 * and writeAudit throws instead, which the callers surface as an error.
 *
 * This is the same shape as the inbox gate: watch, then enforce.
 */

export type AuditEntry = {
  /** A stable key: "order.edit", "order.customer_edit", "order.refund". */
  action: string;
  /** What it was done to, in the merchant's terms — usually the order number. */
  subject?: string | null;
  /** One line a person can read without decoding the json. */
  summary?: string | null;
  /** Only the fields that moved, not a dump of the row. */
  before?: unknown;
  after?: unknown;
  meta?: Record<string, unknown>;
};

/**
 * Who is doing this.
 *
 * The same source every admin action is authorised against, deliberately:
 * adminUser() is the one place that reads it, so when 3.3 replaces the
 * dashboard password with real staff logins, the audit log starts naming
 * real people without this file changing.
 *
 * Step 1.1 is live, so the value is no longer a claim the client could have
 * forged: Caddy sets the header on every request from the authenticated user
 * and overwrites whatever arrived. Null still means "we do not know", which
 * remains the truth for anything reached outside a request - a cron, a
 * script, a module being evaluated.
 */
export async function currentActor(): Promise<string | null> {
  const who = await adminUser();
  return who ? who.slice(0, 120) : null;
}

export async function writeAudit(entry: AuditEntry): Promise<void> {
  const enforce = process.env.AUDIT_ENFORCE === "true";

  if (!isSupabaseConfigured()) {
    if (enforce) throw new Error("audit_unavailable");
    return;
  }

  try {
    const actor = await currentActor();
    const { error } = await getServerSupabase().from("admin_audit").insert({
      actor,
      action: entry.action.slice(0, 120),
      subject: entry.subject ? String(entry.subject).slice(0, 200) : null,
      summary: entry.summary ? String(entry.summary).slice(0, 1000) : null,
      before_data: entry.before ?? null,
      after_data: entry.after ?? null,
      meta: entry.meta ?? {},
    });
    if (error) throw new Error(error.message);
  } catch (e) {
    const why = (e as Error).message;
    // Loud on purpose: this is the line that says the record is incomplete.
    console.error(
      "[audit] FAILED to record a dangerous action",
      JSON.stringify({ action: entry.action, subject: entry.subject ?? null, why }),
    );
    if (enforce) throw new Error("audit_unavailable");
  }
}
