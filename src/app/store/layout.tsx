import type { Metadata } from "next";

import StoreChrome from "./store-chrome";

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
export const metadata: Metadata = {
  title: {
    default: "Beauty Bar",
    template: "%s · Beauty Bar",
  },
};

export default function StoreLayout({ children }: { children: React.ReactNode }) {
  return <StoreChrome>{children}</StoreChrome>;
}
