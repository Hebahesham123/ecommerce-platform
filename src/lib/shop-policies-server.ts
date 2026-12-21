import "server-only";
import sanitizeHtml from "sanitize-html";
import { getServerSupabase, isSupabaseConfigured } from "@/lib/supabase/server";
import { readSettingKey, writeSettingKey } from "@/lib/store-settings-keys";
import { MigrationMissing, readStoreLanguages, supabaseRepo } from "@/lib/theme-i18n-server";
import { SHOP_POLICY, SHOP_TEXT, baseLanguage, byHash, currentByHash, defaultLanguage, registerThemeKeys, translationMap } from "@/lib/theme-i18n";
import { methodsFrom } from "@/lib/payments";
import { shippingFrom } from "@/lib/shipping";
import {
  POLICY_KEYS,
  filledPolicies,
  policyDrops,
  readPolicies,
  readPolicyDetails,
  settlePlaceholders,
  type Policies,
  type PolicyDetails,
  type PolicyDrop,
  type PolicyKey,
  type ShopDetails,
} from "@/lib/shop-policies";

/**
 * Store policies on the server: read and save (store_settings data.policies),
 * clean the HTML, register each filled policy with Translate & Adapt
 * (resource type shop_policy) and serve them per language to the storefront,
 * the sitemap and the checkout.
 */

export const POLICIES_KEY = "policies";
/** Settings → Policies → Policy details (shop-policies PolicyDetails). */
export const POLICY_DETAILS_KEY = "policy_details";
const TTL_MS = 60_000;

/** Policy HTML as the storefront may show it: text formatting, headings, lists, tables and links only. */
export function cleanPolicyHtml(html: string | null | undefined): string {
  const clean = sanitizeHtml(String(html ?? ""), {
    allowedTags: [
      "p", "br", "h1", "h2", "h3", "h4", "h5", "h6", "strong", "b", "em", "i", "u", "s", "a", "ul", "ol", "li",
      "blockquote", "div", "span", "hr", "table", "thead", "tbody", "tr", "th", "td", "mark",
    ],
    // mark[data-placeholder]: a template's [placeholder], highlighted in the editor.
    allowedAttributes: {
      "*": ["dir"],
      a: ["href", "title", "target", "rel"],
      td: ["colspan", "rowspan"],
      th: ["colspan", "rowspan"],
      mark: ["data-placeholder"],
    },
    allowedSchemes: ["http", "https", "mailto", "tel"],
    transformTags: { a: sanitizeHtml.simpleTransform("a", { rel: "noopener noreferrer" }, true) },
  })
    .replace(/<mark>([\s\S]*?)<\/mark>/gi, "$1") // a <mark> that is not a template placeholder
    .trim();
  // A placeholder the merchant typed over is text now, not a placeholder.
  return settlePlaceholders(clean);
}

const cleanAll = (p: Policies): Policies => {
  const out = {} as Policies;
  for (const k of POLICY_KEYS) out[k] = cleanPolicyHtml(p[k]);
  return out;
};

type Cache = { source: { at: number; value: Policies } | null; drops: Map<string, { at: number; value: PolicyDrop[] }> };
// Shared with theme-i18n-server: its invalidateThemeTranslations (any
// Translate & Adapt save) clears `drops` too.
const cache: Cache = ((globalThis as { __shopPolicyCache?: Cache }).__shopPolicyCache ??= { source: null, drops: new Map() });

export function invalidatePolicies(): void {
  cache.source = null;
  cache.drops.clear();
}

/** The policies as written (default language), cleaned. All "" without a database. */
export async function loadPolicies(): Promise<Policies> {
  if (cache.source && Date.now() - cache.source.at < TTL_MS) return cache.source.value;
  let value = readPolicies(null);
  if (isSupabaseConfigured()) {
    try {
      value = cleanAll(readPolicies(await readSettingKey(getServerSupabase(), POLICIES_KEY)));
    } catch (e) {
      console.error("[policies] read:", (e as Error).message);
    }
  }
  cache.source = { at: Date.now(), value };
  return value;
}

/** The language the policies are written in: the store's default language. */
export async function policySourceLanguage(): Promise<string> {
  try {
    return defaultLanguage((await readStoreLanguages()).rows);
  } catch {
    return "en";
  }
}

/** The filled policies in `language` (translated where Translate & Adapt has it), for the storefront. */
export async function localizedPolicies(language: string, mount: string): Promise<PolicyDrop[]> {
  const key = `${language}|${mount}`;
  const hit = cache.drops.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.value;
  const source = await loadPolicies();
  let translated: Partial<Record<PolicyKey, string>> = {};
  const from = await policySourceLanguage();
  if (language && baseLanguage(language) !== baseLanguage(from) && filledPolicies(source).length && isSupabaseConfigured()) {
    try {
      // As the theme's text: the stored translation is shown, outdated or not,
      // until someone updates it (Shopify does the same); none: the original.
      const map = await translationMap(supabaseRepo(), { type: SHOP_POLICY, id: "" }, language);
      for (const k of POLICY_KEYS) if (map[k]) translated[k] = cleanPolicyHtml(map[k]);
    } catch (e) {
      if (!(e instanceof MigrationMissing)) console.error("[policies] translations:", (e as Error).message);
      translated = {};
    }
  }
  const value = policyDrops(source, translated, language, mount);
  cache.drops.set(key, { at: Date.now(), value });
  return value;
}

/**
 * Register the filled policies with Translate & Adapt: field = the policy's
 * key, text = its HTML. A changed policy turns its translations outdated; an
 * emptied one is marked removed (its translations kept). Without 0096 this
 * does nothing. Never throws.
 */
export async function registerPolicies(policies: Policies, now = new Date()) {
  if (!isSupabaseConfigured()) return null;
  try {
    const fields: Record<string, string> = {};
    for (const d of filledPolicies(policies)) fields[d.key] = policies[d.key];
    return await registerThemeKeys(supabaseRepo(), { type: SHOP_POLICY, id: "" }, fields, now);
  } catch (e) {
    if (!(e instanceof MigrationMissing)) console.error("[policies] register:", (e as Error).message);
    return null;
  }
}

/** Save every policy (cleaned), then register them for translation. */
export async function savePolicies(input: Partial<Record<PolicyKey, unknown>>): Promise<Policies> {
  const current = await readSettingKey(getServerSupabase(), POLICIES_KEY);
  const before = current && typeof current === "object" && !Array.isArray(current) ? (current as Record<string, unknown>) : {};
  const clean = cleanAll(readPolicies({ ...before, ...input }));
  // Keep any other key a later version adds; the five policies are replaced.
  await writeSettingKey(getServerSupabase(), POLICIES_KEY, { ...before, ...clean });
  invalidatePolicies();
  await registerPolicies(clean);
  return clean;
}

/**
 * The policies a menu or theme link can point at (as on Shopify): the ones
 * with text, which are the ones the storefront serves. [] when unreadable.
 */
export async function policyLinkTargets(): Promise<{ handle: string; title: string; titleAr: string }[]> {
  try {
    return filledPolicies(await loadPolicies()).map((d) => ({ handle: d.handle, title: d.title.en, titleAr: d.title.ar }));
  } catch {
    return [];
  }
}

/** Settings → Policies → Policy details, cleaned (all empty when never saved). */
export async function loadPolicyDetails(): Promise<PolicyDetails> {
  return readPolicyDetails(await readSettingKey(getServerSupabase(), POLICY_DETAILS_KEY));
}

/** Save the policy details (cleaned). They only feed templates: no policy text changes. */
export async function savePolicyDetails(input: unknown): Promise<PolicyDetails> {
  const clean = readPolicyDetails(input);
  await writeSettingKey(getServerSupabase(), POLICY_DETAILS_KEY, clean);
  return clean;
}

/**
 * What a template fills in: Settings > General (name, contact, address,
 * currency), Shipping (zones, fees, free-shipping threshold), Payments (the
 * methods the checkout offers) and the policy details. A part that can't be
 * read is left out, and the template shows a placeholder for it.
 */
export async function shopDetails(): Promise<ShopDetails> {
  const sb = getServerSupabase();
  const read = (key: string) => readSettingKey(sb, key).then((v) => ({ ok: true as const, v }), () => ({ ok: false as const, v: null }));
  const [g, details, shipping, payments] = await Promise.all([read("general"), read(POLICY_DETAILS_KEY), read("shipping"), read("payments")]);
  const r = g.v && typeof g.v === "object" ? (g.v as Record<string, unknown>) : {};
  const s = (k: string) => (typeof r[k] === "string" ? (r[k] as string).trim() : "");
  const address = [s("address1"), s("city"), s("governorate"), s("country")].filter(Boolean).join(", ");
  const ship = shipping.ok ? shippingFrom(shipping.v) : null;
  return {
    name: s("store_name"),
    legalName: s("legal_name"),
    email: s("store_email"),
    phone: s("store_phone"),
    whatsapp: s("store_whatsapp"),
    address,
    currency: s("currency") || "EGP",
    details: readPolicyDetails(details.v),
    ...(ship ? { shipping: { freeOver: ship.freeOver, zones: ship.zones } } : {}),
    ...(payments.ok ? { payments: methodsFrom(payments.v).map((m) => ({ name: m.name, nameAr: m.nameAr })) } : {}),
  };
}

/** The store's name (Settings > General) in `language`: its Translate & Adapt translation when there is one. */
export async function localizedShopName(language: string): Promise<string> {
  if (!isSupabaseConfigured()) return "";
  const { name } = await shopDetails().catch(() => ({ name: "" }));
  if (!name) return "";
  if (baseLanguage(language) === baseLanguage(await policySourceLanguage())) return name;
  try {
    return byHash(await currentByHash(supabaseRepo(), { type: SHOP_TEXT, id: "" }, language), name);
  } catch {
    return name;
  }
}
