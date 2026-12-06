"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useI18n, type DictKey } from "@/lib/i18n";
import {
  IcOverview,
  IcOrders,
  IcProducts,
  IcCustomers,
  IcCourier,
  IcInbox,
  IcMarketing,
  IcBell,
  IcSettings,
  IcDiscount,
  IcGift,
  IcDraft,
  IcFile,
  IcTheme,
  IcChevron,
  IcMeta,
  IcInventory,
  IcLocation,
  IcAccounting,
  IcCollection,
  IcMenu,
  IcStar,
  IcClipboard,
  IcMail,
  IcRefresh,
  IcMobile,
  IcCode,
  IcEye,
  IcSignature,
  IcChart,
  IcVideo,
  IcCash,
  IcSearch,
  IcContent,
} from "./icons";
import type { ComponentType, SVGProps } from "react";

type Item = {
  href: string;
  key: DictKey;
  icon: ComponentType<SVGProps<SVGSVGElement>>;
  badge?: number;
};

type Group = { id: string; label: DictKey; items: Item[] };

const groups: Group[] = [
  {
    id: "store",
    label: "group_store",
    items: [
      { href: "/dashboard", key: "nav_overview", icon: IcOverview },
      { href: "/orders", key: "nav_orders", icon: IcOrders },
      { href: "/draft-orders", key: "nav_draft_orders", icon: IcDraft },
      { href: "/returns", key: "nav_returns", icon: IcRefresh },
      { href: "/products", key: "nav_products", icon: IcProducts },
      { href: "/collections", key: "nav_collections", icon: IcCollection },
      { href: "/customers", key: "nav_customers", icon: IcCustomers },
      { href: "/discounts", key: "nav_discounts", icon: IcDiscount },
      { href: "/gift-cards", key: "nav_gift_cards", icon: IcGift },
      { href: "/couriers", key: "nav_couriers", icon: IcCourier },
      { href: "/payments", key: "nav_payments", icon: IcCash },
    ],
  },
  {
    id: "inventory",
    label: "group_inventory",
    items: [
      { href: "/inventory", key: "nav_inventory", icon: IcInventory },
      { href: "/inventory/locations", key: "nav_locations", icon: IcLocation },
    ],
  },
  {
    id: "operations",
    label: "group_operations",
    items: [
      { href: "/accounting", key: "nav_accounting", icon: IcAccounting },
      { href: "/courier-system", key: "nav_courier_system", icon: IcCourier },
    ],
  },
  {
    id: "content",
    label: "group_content",
    items: [{ href: "/content/files", key: "nav_files", icon: IcFile }],
  },
  {
    id: "online_store",
    label: "group_online_store",
    items: [
      { href: "/pages", key: "nav_pages", icon: IcEye },
      { href: "/blog", key: "nav_blog", icon: IcContent },
      { href: "/online-store/themes", key: "nav_themes", icon: IcTheme },
      { href: "/navigation", key: "nav_navigation", icon: IcMenu },
      { href: "/seo", key: "nav_seo", icon: IcSearch },
    ],
  },
  {
    id: "channels",
    label: "group_channels",
    items: [{ href: "/channels/meta", key: "nav_meta", icon: IcMeta }],
  },
  // The app gets a section rather than a filter chip. It sells the same stock
  // through the same till, but it is a business the merchant runs decisions
  // about on its own — whether it is worth the ad spend, whether its returns
  // are running hot — and those decisions are hard to make from a number that
  // is averaged with the website's.
  {
    id: "app",
    label: "group_app",
    items: [
      { href: "/app", key: "nav_app_home", icon: IcMobile },
      { href: "/app/theme", key: "nav_app_theme", icon: IcTheme },
      { href: "/app/reels", key: "nav_app_reels", icon: IcVideo },
      { href: "/app/notifications", key: "nav_app_notifications", icon: IcBell },
      { href: "/lives", key: "nav_lives", icon: IcVideo },
      { href: "/app/orders", key: "nav_app_orders", icon: IcOrders },
      // Returns, exchanges and enquiries are one entry: on the storefront the
      // shopper fills in one form and picks between them, so two menu items
      // here made the merchant reassemble what was never split.
      { href: "/app/requests", key: "nav_app_requests", icon: IcClipboard },
      { href: "/app/connect", key: "nav_app_connect", icon: IcCode },
      { href: "/app-preview", key: "nav_app_preview", icon: IcEye },
    ],
  },
  // Figures live together: the website and the app are two halves of the same
  // question, and a merchant comparing them should not have to hunt.
  {
    id: "analytics",
    label: "group_analytics",
    items: [
      { href: "/analytics", key: "nav_analytics_overview", icon: IcChart },
      { href: "/analytics/visitors", key: "nav_analytics_visitors", icon: IcCustomers },
      { href: "/analytics/website", key: "nav_web_analytics", icon: IcChart },
      { href: "/analytics/app", key: "nav_app_analytics", icon: IcChart },
    ],
  },
  {
    id: "engage",
    label: "group_engage",
    items: [
      { href: "/inbox", key: "nav_inbox", icon: IcInbox },
      { href: "/marketing", key: "nav_marketing", icon: IcMarketing },
      { href: "/nudges", key: "nav_nudges", icon: IcBell },
      { href: "/email", key: "nav_email", icon: IcMail },
      { href: "/reviews", key: "nav_reviews", icon: IcStar },
      { href: "/requests", key: "nav_requests", icon: IcClipboard },
    ],
  },
  // Beauty Bar Society — the loyalty program. Sits after Engage, as requested.
  {
    id: "loyalty",
    label: "group_loyalty",
    items: [
      { href: "/loyalty", key: "nav_loyalty", icon: IcSignature },
      { href: "/loyalty/rewards", key: "nav_loyalty_rewards", icon: IcStar },
      { href: "/loyalty/members", key: "nav_loyalty_members", icon: IcCustomers },
      { href: "/loyalty/theme", key: "nav_loyalty_theme", icon: IcTheme },
    ],
  },
];

/**
 * Which link the current URL belongs to.
 *
 * The longest matching href wins, so /app/orders lights up "App orders" and
 * not also "Overview" at /app. A plain prefix test lights up both, which reads
 * as the sidebar not knowing where you are — and now that several sections
 * nest (/app, /inventory, /channels), that is every visit rather than an edge
 * case.
 */
const ALL_HREFS = groups.flatMap((g) => g.items.map((i) => i.href));

function useIsActive(href: string): boolean {
  const pathname = usePathname();
  const matches = (h: string) => pathname === h || pathname.startsWith(h + "/");
  if (!matches(href)) return false;
  return !ALL_HREFS.some((other) => other !== href && matches(other) && other.length > href.length);
}

function NavLink({ item, onNavigate }: { item: Item; onNavigate?: () => void }) {
  const { t } = useI18n();
  const active = useIsActive(item.href);
  const Icon = item.icon;
  return (
    <Link
      href={item.href}
      onClick={onNavigate}
      // No tap delay, and no double-tap zoom stealing the second tap.
      style={{ touchAction: "manipulation" }}
      className={`group flex items-center gap-3 rounded-md px-3 py-2 text-[14.5px] transition-colors ${
        active
          ? "font-semibold text-brand-600"
          : "font-medium text-ink-muted hover:text-brand-600"
      }`}
    >
      <Icon
        className={`h-[18px] w-[18px] shrink-0 ${active ? "text-brand-600" : "text-ink-soft group-hover:text-brand-600"}`}
      />
      <span className="flex-1 truncate">{t(item.key)}</span>
      {item.badge ? (
        <span
          className="badge bg-emerald-500 px-1.5 text-[11px] text-white"
        >
          {item.badge}
        </span>
      ) : null}
    </Link>
  );
}

function CollapsibleGroup({ group, onNavigate }: { group: Group; onNavigate?: () => void }) {
  const { t } = useI18n();
  const pathname = usePathname();
  const hasActive = group.items.some(
    (i) => pathname === i.href || pathname.startsWith(i.href + "/"),
  );
  const [open, setOpen] = useState(hasActive);

  // Auto-open the group when you navigate into it, but let the chevron collapse it.
  useEffect(() => {
    if (hasActive) setOpen(true);
  }, [hasActive]);
  const expanded = open;

  return (
    <div className="space-y-0.5">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        style={{ touchAction: "manipulation" }}
        className="flex w-full items-center gap-1.5 px-3 pb-1 pt-0.5 text-[11px] font-bold uppercase tracking-[0.08em] text-ink-soft transition-colors hover:text-ink-muted"
      >
        <IcChevron
          className={`h-3 w-3 transition-transform ${expanded ? "rotate-90" : "rotate-0"} rtl:-scale-x-100`}
        />
        <span className="flex-1 text-start">{t(group.label)}</span>
      </button>
      {expanded && (
        <div className="space-y-0.5">
          {group.items.map((i) => (
            <NavLink key={i.href} item={i} onNavigate={onNavigate} />
          ))}
        </div>
      )}
    </div>
  );
}

export function Sidebar({ onNavigate }: { onNavigate?: () => void }) {
  const { t } = useI18n();
  const sidebarPath = usePathname();
  const pathnameSettingsActive = sidebarPath.startsWith("/settings");
  // Closing is the links' job. Hanging it on the drawer's own body meant
  // every touch inside it — a scroll that ended in a tap, a press on a group
  // heading — tore the drawer out from under the finger, and on a phone the
  // tap that was meant for a link went with it.
  return (
    <div className="flex h-full flex-col gap-4 px-3 pb-5">
      {/* The logo sits in a band as tall as the top bar, so the two line up. */}
      <Link
        href="/dashboard"
        onClick={onNavigate}
        className="-mx-3 flex h-[70px] shrink-0 items-center justify-center gap-2 border-b border-line"
      >
        <span className="flex h-7 w-7 items-center justify-center rounded-full bg-brand text-sm font-bold text-white">
          B
        </span>
        <span className="text-lg font-bold tracking-tight text-ink">{t("brand")}</span>
      </Link>

      <nav className="flex flex-1 flex-col gap-4 overflow-y-auto">
        {groups.map((g) => (
          <CollapsibleGroup key={g.id} group={g} onNavigate={onNavigate} />
        ))}
      </nav>

      <Link
        href="/settings"
        onClick={onNavigate}
        style={{ touchAction: "manipulation" }}
        className={`flex items-center gap-3 rounded-md px-3 py-2 text-[14.5px] transition-colors ${
          pathnameSettingsActive ? "font-semibold text-brand-600" : "font-medium text-ink-muted hover:text-brand-600"
        }`}
      >
        <IcSettings className={`h-[18px] w-[18px] ${pathnameSettingsActive ? "text-brand-600" : "text-ink-soft"}`} />
        {t("nav_settings")}
      </Link>
    </div>
  );
}
