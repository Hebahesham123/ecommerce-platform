import "server-only";
import { aiEnabled } from "@/lib/ai";
import { translateProductCopy } from "@/lib/ai-content";
import { invalidateCatalog } from "@/lib/storefront-data";
import { getServerSupabase, isSupabaseConfigured } from "@/lib/supabase/server";
import { runSweep, type SweepRun } from "@/lib/translation-sweep";

/** Reads and writes one store_settings row of the sweep's own (not "default"). */
export async function readSweepRow(id: string): Promise<unknown> {
  const { data, error } = await getServerSupabase().from("store_settings").select("data").eq("id", id).maybeSingle();
  if (error) throw new Error(error.message);
  return data?.data ?? null;
}

export async function writeSweepRow(id: string, data: unknown): Promise<void> {
  const { error } = await getServerSupabase().from("store_settings").upsert({ id, data }, { onConflict: "id" });
  if (error) throw new Error(error.message);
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
