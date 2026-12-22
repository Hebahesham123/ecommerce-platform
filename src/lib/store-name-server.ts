import "server-only";
import { getServerSupabase } from "@/lib/supabase/server";

/**
 * The shop's own name (Settings → General → Store name), for the dashboard's
 * menu, the sign-in page and the browser tab.
 *
 * One build serves BeautyBar and every store on the platform (infra/platform),
 * so the name can never be written into the code: each store reads its own.
 * Read at most once a minute per server; a rename shows within that minute.
 * No name set (or the database unreachable) gives "", and the caller decides
 * what to show instead.
 */

const TTL = 60_000;
let cached: { at: number; name: string } | null = null;

export async function getStoreName(): Promise<string> {
  if (cached && Date.now() - cached.at < TTL) return cached.name;
  let name = "";
  try {
    const { data } = await getServerSupabase().from("store_settings").select("data").eq("id", "default").maybeSingle();
    const all = (data?.data ?? {}) as Record<string, unknown>;
    const general = (all.general ?? {}) as Record<string, unknown>;
    name = String(general.store_name ?? all.store_name ?? "").trim().slice(0, 60);
  } catch {
    // keep "", and try again next time rather than caching a failure for a minute
    return cached?.name ?? "";
  }
  cached = { at: Date.now(), name };
  return name;
}
