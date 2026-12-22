import type { Metadata } from "next";

import StoreChrome from "./store-chrome";
import { getStoreLanguages } from "@/lib/theme-i18n-server";
import { publishedLanguages } from "@/lib/theme-i18n";
import { languageMount } from "@/lib/localized-urls";
import { getStoreName } from "@/lib/store-name-server";

/**
 * The shopper-facing half of the app, and its titles.
 *
 * Every page under /store used to inherit the ROOT layout's title, which is
 * the dashboard's: a customer at checkout saw "BeautyBar · لوحة التحكم" in her
 * tab, and so did anyone she sent a screenshot to. The chrome below could not
 * fix it because it is a client component and `metadata` only exists on the
 * server, which is why this file is now a server shell around it.
 *
 * `template` means a page says only its own name — "Checkout" — and the shop's
 * name is appended once, here. `default` catches the pages that say nothing,
 * so the worst case is the shop's name rather than the dashboard's.
 */
export async function generateMetadata(): Promise<Metadata> {
  // This store's name (Settings → General): one build serves every store.
  const name = (await getStoreName()) || "Shop";
  return { title: { default: name, template: `%s · ${name}` } };
}

export default async function StoreLayout({ children }: { children: React.ReactNode }) {
  // Localized URLs: the shop's home in each published language ("/shop",
  // "/shop/ar"), so "Home" and search go back to the shop in the language shown.
  const languages = await getStoreLanguages().catch(() => []);
  const shopRoots = Object.fromEntries(publishedLanguages(languages).map((l) => [l.code, languageMount("/shop", l.code, languages)]));
  return <StoreChrome shopRoots={shopRoots}>{children}</StoreChrome>;
}
