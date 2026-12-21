import "server-only";
import { aiEnabled } from "@/lib/ai";
import { translateProductCopy } from "@/lib/ai-content";
import { invalidateCatalog } from "@/lib/storefront-data";
import { getServerSupabase, isSupabaseConfigured } from "@/lib/supabase/server";
import { readSettingKey, writeSettingKey } from "@/lib/store-settings-keys";
import { runSweep, type SweepRun } from "@/lib/translation-sweep";

/** Reads and writes one key of the store_settings "default" row (the server
 *  allows no other row: check constraint single_row). The old row of its own
 *  is still read until the key is saved. */
export async function readSweepRow(id: string): Promise<unknown> {
  return readSettingKey(getServerSupabase(), id);
}

export async function writeSweepRow(id: string, data: unknown): Promise<void> {
  await writeSettingKey(getServerSupabase(), id, data);
}

let running = false;

/** One sweep run, never two at once in this process. Never throws. */
export async function sweepTranslations(): Promise<SweepRun> {
  if (!isSupabaseConfigured()) return { ran: false, reason: "not_configured", results: [], status: null };
  if (running) return { ran: false, reason: "busy", results: [], status: null };
  running = true;
  try {
    const sb = getServerSupabase();
    return await runSweep({
      sb,
      translate: translateProductCopy,
      aiEnabled,
      readRow: readSweepRow,
      writeRow: writeSweepRow,
      audit: async (entry) => {
        const { error } = await sb.from("admin_audit").insert(entry);
        if (error) console.error("[translation-sweep] audit row not written:", error.message);
      },
      changed: () => invalidateCatalog(),
    });
  } catch (e) {
    console.error("[translation-sweep]", (e as Error).message);
    return { ran: false, reason: "error", results: [], status: null };
  } finally {
    running = false;
  }
}
