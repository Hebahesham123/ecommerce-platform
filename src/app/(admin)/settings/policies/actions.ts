"use server";

import { revalidatePath } from "next/cache";
import { requireAdmin, requireWrite } from "@/lib/admin-guard";
import { writeAudit } from "@/lib/audit";
import { isSupabaseConfigured } from "@/lib/supabase/server";
import { POLICY_KEYS, filledPolicies, policyDef, policyTemplate, type Policies, type PolicyDetails, type PolicyKey } from "@/lib/shop-policies";
import { loadPolicies, loadPolicyDetails, policySourceLanguage, savePolicies, savePolicyDetails, shopDetails } from "@/lib/shop-policies-server";

/**
 * Settings → Policies, as Shopify's: one rich-text policy each for return and
 * refund, shipping, privacy, terms of service and contact information, in the
 * store's default language. Saved in store_settings data.policies; the
 * translations are in Translate & Adapt. Every action starts with
 * requireAdmin() and the save is audited.
 */

type R<T> = { ok: true; data: T } | { ok: false; error: string };

export type PoliciesView = {
  policies: Policies;
  /** The language they are written in: the store's default language. */
  language: string;
  /** Policy details the templates fill in (store_settings data.policy_details). */
  details: PolicyDetails;
};

export async function getPoliciesView(): Promise<R<PoliciesView>> {
  await requireAdmin("settings");
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
  try {
    const [policies, language, details] = await Promise.all([loadPolicies(), policySourceLanguage(), loadPolicyDetails()]);
    return { ok: true, data: { policies, language, details } };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

export async function savePoliciesAction(input: Partial<Record<PolicyKey, string>>): Promise<R<Policies>> {
  await requireWrite("settings");
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
  try {
    const wanted: Partial<Record<PolicyKey, string>> = {};
    for (const k of POLICY_KEYS) if (typeof input?.[k] === "string") wanted[k] = String(input[k]).slice(0, 200_000);
    const before = await loadPolicies();
    const saved = await savePolicies(wanted);
    const changed = POLICY_KEYS.filter((k) => before[k] !== saved[k]);
    if (changed.length) {
      await writeAudit({
        action: "settings.policies_save",
        subject: changed.join(","),
        summary: `Policies saved: ${changed.map((k) => policyDef(k)?.title.en ?? k).join(", ")}`,
        meta: { changed, filled: filledPolicies(saved).map((d) => d.key) },
      });
    }
    revalidatePath("/settings/policies");
    return { ok: true, data: saved };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

/** Save Settings → Policies → Policy details (only templates read them; no policy text changes). */
export async function savePolicyDetailsAction(input: Partial<PolicyDetails>): Promise<R<PolicyDetails>> {
  await requireWrite("settings");
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
  try {
    const before = await loadPolicyDetails();
    const saved = await savePolicyDetails(input);
    const changed = (Object.keys(saved) as (keyof PolicyDetails)[]).filter((k) => before[k] !== saved[k]);
    if (changed.length) {
      await writeAudit({
        action: "settings.policy_details_save",
        subject: changed.join(","),
        summary: `Policy details saved: ${changed.join(", ")}`,
        meta: { changed },
      });
    }
    revalidatePath("/settings/policies");
    return { ok: true, data: saved };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

/**
 * A draft of one policy filled from the store's settings: name and contact
 * details, shipping zones and fees, free-shipping threshold, payment methods
 * and the policy details. Missing values are highlighted placeholders. Not saved.
 */
export async function policyTemplateAction(key: PolicyKey): Promise<R<string>> {
  await requireAdmin("settings");
  if (!POLICY_KEYS.includes(key)) return { ok: false, error: "bad_policy" };
  try {
    const [details, language] = await Promise.all([
      isSupabaseConfigured() ? shopDetails() : Promise.resolve({ name: "" }),
      isSupabaseConfigured() ? policySourceLanguage() : Promise.resolve("en"),
    ]);
    return { ok: true, data: policyTemplate(key, details, language) };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}
