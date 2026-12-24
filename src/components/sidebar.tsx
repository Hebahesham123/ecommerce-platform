"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useI18n, type DictKey } from "@/lib/i18n";
import { useViewer } from "@/components/viewer-context";
import { sectionForPath } from "@/lib/permissions";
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
  IcGlobe,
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

// Overview stands alone at the top; everything else is grouped by the job it
// does, in the order a day in the shop runs: orders come in, products go out,
// customers come back, couriers deliver, marketing brings the next ones.
const TOP: Item = { href: "/dashboard", key: "nav_overview", icon: IcOverview };

const groups: Group[] = [
  {
    id: "orders",
    label: "group_orders",
    items: [
      { href: "/orders", key: "nav_orders", icon: IcOrders },
      { href: "/draft-orders", key: "nav_draft_orders", icon: IcDraft },
      { href: "/returns", key: "nav_returns", icon: IcRefresh },
    ],
  },
  {
    id: "products",
    label: "group_products",
    items: [
      { href: "/products", key: "nav_products", icon: IcProducts },
      { href: "/collections", key: "nav_collections", icon: IcCollection },
      { href: "/products/bundles", key: "nav_bundles", icon: IcProducts },
      { href: "/inventory", key: "nav_inventory", icon: IcInventory },
      { href: "/inventory/locations", key: "nav_locations", icon: IcLocation },
      { href: "/online-store/translate?type=products", key: "nav_translations", icon: IcGlobe },
      { href: "/gift-cards", key: "nav_gift_cards", icon: IcGift },
    ],
  },
  {
    id: "customers",
    label: "group_customers",
    items: [
      { href: "/customers", key: "nav_customers", icon: IcCustomers },
      { href: "/customers/segments", key: "nav_segments", icon: IcCollection },
      { href: "/inbox", key: "nav_inbox", icon: IcInbox },
      { href: "/requests", key: "nav_requests", icon: IcClipboard },
      { href: "/reviews", key: "nav_reviews", icon: IcStar },
    ],
  },
  // Couriers (the people) and the courier system (the dispatch board) used to
  // sit in two different groups; it is one job.
  {
    id: "delivery",
    label: "group_delivery",
    items: [
      { href: "/couriers", key: "nav_couriers", icon: IcCourier },
      { href: "/courier-system", key: "nav_courier_system", icon: IcCourier },
    ],
  },
  {
    id: "marketing",
    label: "group_marketing",
    items: [
      { href: "/marketing", key: "nav_marketing", icon: IcMarketing },
      { href: "/discounts", key: "nav_discounts", icon: IcDiscount },
      { href: "/nudges", key: "nav_nudges", icon: IcBell },
      { href: "/email", key: "nav_email", icon: IcMail },
    ],
  },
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
  // Files live with the website they are uploaded for, not in a group of one.
  {
    id: "online_store",
    label: "group_online_store",
    items: [
      { href: "/online-store/themes", key: "nav_themes", icon: IcTheme },
      { href: "/online-store/translate", key: "nav_translate_adapt", icon: IcGlobe },
      { href: "/online-store/pages", key: "nav_store_pages", icon: IcFile },
      { href: "/pages", key: "nav_pages", icon: IcEye },
      { href: "/blog", key: "nav_blog", icon: IcContent },
      { href: "/navigation", key: "nav_navigation", icon: IcMenu },
      { href: "/content/files", key: "nav_files", icon: IcFile },
      { href: "/seo", key: "nav_seo", icon: IcSearch },
    ],
  },
  // The app keeps its own section: same stock, same till, but its own
  // decisions (ad spend, returns running hot), hard to make from a number
  // averaged with the website's.
  {
    id: "app",
    label: "group_app",
    items: [
      { href: "/app", key: "nav_app_home", icon: IcMobile },
      { href: "/app/orders", key: "nav_app_orders", icon: IcOrders },
      { href: "/app/requests", key: "nav_app_requests", icon: IcClipboard },
      { href: "/app/notifications", key: "nav_app_notifications", icon: IcBell },
      { href: "/app/reels", key: "nav_app_reels", icon: IcVideo },
      { href: "/lives", key: "nav_lives", icon: IcVideo },
      // The list, not the editor: there is more than one app and more than one
      // theme now, so the first screen is the one that says which. /app/theme
      // still opens the default app's live theme for anyone with a bookmark.
      { href: "/app/themes", key: "nav_app_theme", icon: IcTheme },
      { href: "/app/connect", key: "nav_app_connect", icon: IcCode },
      { href: "/app-preview", key: "nav_app_preview", icon: IcEye },
    ],
  },
  {
    id: "channels",
    label: "group_channels",
    items: [{ href: "/channels/meta", key: "nav_meta", icon: IcMeta }],
  },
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
    id: "finance",
    label: "group_finance",
    items: [
      { href: "/accounting", key: "nav_accounting", icon: IcAccounting },
      { href: "/payments", key: "nav_payments", icon: IcCash },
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
const ALL_HREFS = [TOP.href, ...groups.flatMap((g) => g.items.map((i) => i.href))];

/** The menu's own name for a page, so the breadcrumb says what the sidebar says. */
export function navLabelKey(href: string): DictKey | null {
  if (href === "/settings") return "nav_settings";
  // Screens the menu doesn't list, so their crumb is in the reader's language too.
  if (href === "/settings/languages") return "nav_languages";
  if (href === "/online-store") return "nav_online_store";
  if (href === TOP.href) return TOP.key;
  for (const g of groups) for (const i of g.items) if (i.href === href) return i.key;
  return null;
}

function useIsActive(href: string): boolean {
  const pathname = usePathname();
  const matches = (h: string) => pathname === h || pathname.startsWith(h + "/");
  if (!matches(href)) return false;
  return !ALL_HREFS.some((other) => other !== href && matches(other) && other.length > href.length);
}

function NavLink({ item, onNavigate, nested }: { item: Item; onNavigate?: () => void; nested?: boolean }) {
  const { t } = useI18n();
  const active = useIsActive(item.href);
  const Icon = item.icon;
  return (
    <Link
      href={item.href}
      onClick={onNavigate}
      aria-current={active ? "page" : undefined}
      // No tap delay, and no double-tap zoom stealing the second tap.
      style={{ touchAction: "manipulation" }}
      className={`group flex items-center gap-3 rounded-lg px-3 transition-colors ${
        nested ? "py-1.5 text-[13.5px]" : "py-2.5 text-[14.5px]"
      } ${
        active
          ? "bg-brand-600 font-semibold text-white shadow-[0_6px_18px_-6px_rgb(var(--brand-600)/0.75)]"
          : "font-medium text-[#b9b6d3] hover:bg-white/[0.06] hover:text-white"
      }`}
    >
      {nested ? (
        <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${active ? "bg-white" : "bg-[#6f6b91] group-hover:bg-white"}`} />
      ) : (
        <Icon className={`h-[18px] w-[18px] shrink-0 ${active ? "text-white" : "text-[#8f8bb3] group-hover:text-white"}`} />
      )}
      <span className="flex-1 truncate">{t(item.key)}</span>
      {item.badge ? (
        <span className="badge bg-emerald-500 px-1.5 text-[11px] text-white">{item.badge}</span>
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
  const storeKey = `nav-open:${group.id}`;
  const [open, setOpen] = useState(hasActive);

  // A group you opened stays open on the next page and the next visit; the
  // group you are in always opens; the chevron can still close it.
  useEffect(() => {
    let saved: string | null = null;
    try {
      saved = localStorage.getItem(storeKey);
    } catch {}
    setOpen(hasActive || saved === "1");
  }, [hasActive, storeKey]);
  const expanded = open;
  function flip() {
    setOpen((o) => {
      const next = !o;
      try {
        localStorage.setItem(storeKey, next ? "1" : "0");
      } catch {}
      return next;
    });
  }

  const Icon = group.items[0].icon;
  return (
    <div>
      {/* A group heading reads as a menu row of its own: an icon, the name,
          and a chevron that says whether it is open. */}
      <button
        type="button"
        onClick={flip}
        aria-expanded={expanded}
        style={{ touchAction: "manipulation" }}
        className={`group flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-[14.5px] font-medium transition-colors ${
          hasActive ? "text-white" : "text-[#b9b6d3] hover:bg-white/[0.06] hover:text-white"
        }`}
      >
        <Icon className={`h-[18px] w-[18px] shrink-0 ${hasActive ? "text-brand-500" : "text-[#8f8bb3] group-hover:text-white"}`} />
        <span className="flex-1 text-start">{t(group.label)}</span>
        <IcChevron
          className={`h-3.5 w-3.5 opacity-60 transition-transform ${expanded ? "rotate-90" : "rotate-0 rtl:rotate-180"}`}
        />
      </button>
      {expanded && (
        <div className="mt-0.5 space-y-0.5 border-s border-white/10 ps-2 ms-[1.4rem]">
          {group.items.map((i) => (
            <NavLink key={i.href} item={i} onNavigate={onNavigate} nested />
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
  const viewer = useViewer();
  // Each link is filtered by the address it points at, through the same
  // function the server refuses with — so the menu and the page can never
  // disagree. A group with nothing left in it goes too. This hides; it does
  // not protect. The layout, the edge and every action check again.
  const mayOpen = (href: string) => {
    const section = sectionForPath(href);
    if (section === "home") return true;
    return !!section && viewer.sections.includes(section);
  };
  const visible = groups
    .map((g) => ({ ...g, items: g.items.filter((i) => mayOpen(i.href)) }))
    .filter((g) => g.items.length > 0);
  const canSeeSettings = viewer.sections.includes("settings");
  // Closing is the links' job. Hanging it on the drawer's own body meant
  // every touch inside it — a scroll that ended in a tap, a press on a group
  // heading — tore the drawer out from under the finger, and on a phone the
  // tap that was meant for a link went with it.
  return (
    // Always the dark menu, in the light theme as well: the content is the
    // bright part of the screen, the menu frames it.
    <div className="flex h-full flex-col bg-[#1c1a33] px-3 pb-4 text-[#b9b6d3]">
      {/* The logo sits in a band as tall as the top bar, so the two line up. */}
      <Link
        href="/dashboard"
        onClick={onNavigate}
        className="-mx-3 flex h-[70px] shrink-0 items-center justify-center gap-2.5 border-b border-white/10"
      >
        <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-brand-600 text-sm font-bold text-white shadow-[0_0_14px_rgb(var(--brand-600)/0.7)]">
          {(t("brand").trim().charAt(0) || "S").toUpperCase()}
        </span>
        <span className="text-lg font-bold tracking-tight text-white">{t("brand")}</span>
      </Link>

      <div className="px-3 pb-2 pt-5 text-[11px] font-semibold uppercase tracking-[0.12em] text-[#6f6b91]">
        {t("menu_title")}
      </div>
      <nav className="flex flex-1 flex-col gap-1 overflow-y-auto pb-2">
        <NavLink item={TOP} onNavigate={onNavigate} />
        {visible.map((g) => (
          <CollapsibleGroup key={g.id} group={g} onNavigate={onNavigate} />
        ))}
      </nav>

      {canSeeSettings ? (
      <div className="-mx-3 border-t border-white/10 px-3 pt-3">
        <Link
          href="/settings"
          onClick={onNavigate}
          aria-current={pathnameSettingsActive ? "page" : undefined}
          style={{ touchAction: "manipulation" }}
          className={`flex items-center gap-3 rounded-lg px-3 py-2.5 text-[14.5px] transition-colors ${
            pathnameSettingsActive
              ? "bg-brand-600 font-semibold text-white"
              : "font-medium text-[#b9b6d3] hover:bg-white/[0.06] hover:text-white"
          }`}
        >
          <IcSettings className={`h-[18px] w-[18px] ${pathnameSettingsActive ? "text-white" : "text-[#8f8bb3]"}`} />
          {t("nav_settings")}
        </Link>
      </div>
      ) : null}
    </div>
  );
}
