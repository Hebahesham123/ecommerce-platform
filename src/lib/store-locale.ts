import "server-only";
import { cookies } from "next/headers";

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

/** A page title in the shopper's language. */
export async function localTitle(en: string, ar: string): Promise<{ title: string }> {
  return { title: (await storeLocale()) === "ar" ? ar : en };
}
