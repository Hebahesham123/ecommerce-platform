import "server-only";
import { cookies } from "next/headers";
import { baseLanguage, pickLanguage } from "@/lib/theme-i18n";
import { readStoreLanguages } from "@/lib/theme-i18n-server";

/**
 * The shopper's language on the app's own store pages: the sf_locale cookie
 * the storefront's language toggle sets (English when unset), so a page opens
 * in the language the shopper was browsing in.
 */
export async function storeLocale(): Promise<"ar" | "en"> {
  try {
    return (await cookies()).get("sf_locale")?.value === "ar" ? "ar" : "en";
  } catch {
    return "en";
  }
}

/**
 * The storefront's language exactly as the theme resolves it
 * (storefront-handler shopperLanguage): the sf_locale cookie when it is a
 * published language, else the store's default.
 */
export async function shopperLanguage(): Promise<string> {
  let cookie = "";
  try {
    cookie = ((await cookies()).get("sf_locale")?.value ?? "").toLowerCase();
  } catch {
    // outside a request
  }
  try {
    return pickLanguage(cookie, (await readStoreLanguages()).rows);
  } catch {
    return cookie === "ar" ? "ar" : "en";
  }
}

/** Checkout's language (Arabic or English, the two it is written in), following the storefront as on Shopify. */
export async function checkoutLocale(): Promise<"ar" | "en"> {
  return baseLanguage(await shopperLanguage()) === "ar" ? "ar" : "en";
}

/** A page title in the shopper's language. */
export async function localTitle(en: string, ar: string): Promise<{ title: string }> {
  return { title: (await storeLocale()) === "ar" ? ar : en };
}
