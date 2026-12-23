"use server";

import { revalidatePath } from "next/cache";
import { getServerSupabase, isSupabaseConfigured } from "@/lib/supabase/server";
import { forgetPaymentMethods } from "@/lib/payments-server";
import { invalidateCatalog } from "@/lib/storefront-data";
import { requireAdmin, requireViewer } from "@/lib/admin-guard";
import { canWriteSettingsSection } from "@/lib/permissions";

export type SettingsResult<T = void> =
  | { ok: true; data: T }
  | { ok: false; error: string };

type SettingsData = Record<string, Record<string, unknown>>;

export async function getSettings(): Promise<SettingsResult<SettingsData>> {
  await requireAdmin("settings");
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
  try {
    const supabase = getServerSupabase();
    const { data, error } = await supabase
      .from("store_settings")
      .select("data")
      .eq("id", "default")
      .maybeSingle(); // no error when the row doesn't exist yet
    if (error) return { ok: false, error: error.message };
    return { ok: true, data: (data?.data as SettingsData) ?? {} };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

export async function updateSection(
  section: string,
  sectionData: Record<string, unknown>,
): Promise<SettingsResult> {
  // Which section is being written decides who may write it: the wording of a
  // storefront page belongs to Online store, the rest to Settings, and users,
  // plan and billing to the owner alone. The screen is not asked — the
  // section name is the fact, and it arrives with the call.
  const viewer = await requireViewer();
  if (!canWriteSettingsSection(viewer, section)) return { ok: false, error: "not_allowed" };
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
  try {
    const supabase = getServerSupabase();
    const { data: row } = await supabase
      .from("store_settings")
      .select("data")
      .eq("id", "default")
      .maybeSingle();
    const current = (row?.data as SettingsData) ?? {};
    const merged = { ...current, [section]: sectionData };
    // Upsert so the save persists even if the seed row is missing (a plain
    // UPDATE would match 0 rows and "succeed" without saving anything).
    const { error } = await supabase
      .from("store_settings")
      .upsert({ id: "default", data: merged }, { onConflict: "id" });
    if (error) return { ok: false, error: error.message };
    revalidatePath("/settings");
    revalidatePath(`/settings/${section}`);
    // Both checkouts read the payment methods through a short cache; a save
    // that took a minute to show up would read as a save that did not work.
    if (section === "payments") forgetPaymentMethods();
    // The store name, description, currency and address reach the storefront
    // through the cached catalog (shop.name, page titles): show them now.
    if (section === "general") invalidateCatalog();
    return { ok: true, data: undefined };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}
