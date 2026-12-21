import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { getStoreLanguages, isMissingTable } from "@/lib/theme-i18n-server";
import { defaultLanguage, publishedLanguages } from "@/lib/theme-i18n";

/**
 * The shopper's language on an order (0101): what the order's messages, its
 * status page and the account pages use. The storefront knows it from the
 * language subfolder or the sf_locale cookie at checkout; an app sends it.
 */

/** A published language of the store for `raw` (itself, else the same base), else the default. */
export async function orderLanguage(raw: string | null | undefined): Promise<string> {
  const languages = await getStoreLanguages().catch(() => []);
  const pub = publishedLanguages(languages).map((l) => l.code);
  const c = String(raw ?? "").trim().toLowerCase();
  if (c && pub.includes(c)) return c;
  const base = c.split("-")[0];
  return (base && pub.find((p) => p.split("-")[0] === base)) || defaultLanguage(languages);
}

/**
 * Stamp the order and the customer (their preferred language: their latest
 * order's). Before 0101 the columns are not there: nothing is stamped and the
 * order stands, as before.
 */
export async function stampOrderLanguage(sb: SupabaseClient, orderNumber: string, phone: string, language: string): Promise<void> {
  const { error } = await sb.from("store_orders").update({ language }).eq("order_number", orderNumber);
  if (error && !isMissingTable(error)) console.error(`[orders] ${orderNumber}: language not stamped - ${error.message}`);
  if (error) return;
  const { error: cErr } = await sb.from("store_customers").update({ preferred_language: language }).eq("phone", phone);
  if (cErr && !isMissingTable(cErr)) console.error(`[orders] ${orderNumber}: customer language not saved - ${cErr.message}`);
}
