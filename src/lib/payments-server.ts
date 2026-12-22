import "server-only";

import { getServerSupabase, isSupabaseConfigured } from "@/lib/supabase/server";
import { methodsFrom, ONLINE_CARD, type PaymentMethod } from "./payments";
import { getPaymobConfig } from "./paymob-server";
import { paymobReady } from "./paymob";

/**
 * The methods both checkouts offer, read where they are rendered.
 *
 * Same row as the rest of the store's settings — one read, no migration for
 * what is a handful of short strings — and cached for a few seconds because
 * every checkout, on both storefronts, asks for it.
 */
let cache: { at: number; value: PaymentMethod[] } | null = null;
const CACHE_MS = 15_000;

export async function getPaymentMethods(opts: { online?: boolean } = {}): Promise<PaymentMethod[]> {
  const base = await savedMethods();
  // Card at checkout is the website's alone (the app has no way to send a
  // shopper to Paymob and back), and only while the keys are there to take it.
  if (!opts.online) return base;
  return (await onlineCardReady()) ? [ONLINE_CARD, ...base] : base;
}

let readyCache: { at: number; value: boolean } | null = null;
async function onlineCardReady(): Promise<boolean> {
  if (readyCache && Date.now() - readyCache.at < CACHE_MS) return readyCache.value;
  let value = false;
  try {
    // The HMAC secret too: without it the webhook cannot trust Paymob's
    // report, and a shopper would pay for an order that never shows paid.
    const cfg = await getPaymobConfig();
    value = paymobReady(cfg) && Boolean(cfg.hmacSecret);
  } catch {
    value = false;
  }
  readyCache = { at: Date.now(), value };
  return value;
}

async function savedMethods(): Promise<PaymentMethod[]> {
  if (cache && Date.now() - cache.at < CACHE_MS) return cache.value;
  if (!isSupabaseConfigured()) return methodsFrom(null);
  try {
    const { data } = await getServerSupabase()
      .from("store_settings")
      .select("data")
      .eq("id", "default")
      .maybeSingle();
    const all = (data?.data ?? {}) as Record<string, unknown>;
    const value = methodsFrom(all.payments);
    cache = { at: Date.now(), value };
    return value;
  } catch {
    // A checkout that cannot read the settings still has to take an order.
    return methodsFrom(null);
  }
}

/** Called after the Payments screen is saved, so the next checkout sees it. */
export function forgetPaymentMethods() {
  cache = null;
  readyCache = null;
}
