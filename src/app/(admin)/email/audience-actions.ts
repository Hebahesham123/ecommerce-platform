"use server";

import type { AudienceCustomer } from "@/lib/segments";
import { requireAdmin, requireAnySection } from "@/lib/admin-guard";
import { loadEmailAudience, type ActionResult } from "@/lib/email-audience";

/** The email audience for the dashboard (see lib/email-audience). */
export async function listEmailAudience(): Promise<ActionResult<AudienceCustomer[]>> {
    // Segments are built on the Customers screen.
  await requireAnySection(["marketing", "customers"], false);
  return loadEmailAudience();
}
