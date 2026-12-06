"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";
import { useI18n } from "@/lib/i18n";
import { navLabelKey } from "./sidebar";

/**
 * Where you are, from the URL: BeautyBar › Orders › #1042.
 * An id-looking segment (a number or a uuid) becomes "#…" rather than a
 * meaningless word, and the last crumb is the page itself, not a link.
 */
function crumbsFor(pathname: string): { label: string; href: string }[] {
  const parts = pathname.split("/").filter(Boolean);
  return parts.map((seg, i) => {
    const href = "/" + parts.slice(0, i + 1).join("/");
    const isId = /^\d+$/.test(seg) || /^[0-9a-f-]{16,}$/i.test(seg);
    const label = isId
      ? "#" + (seg.length > 10 ? seg.slice(0, 8) : seg)
      : decodeURIComponent(seg).replace(/-/g, " ").replace(/^./, (c) => c.toUpperCase());
    return { label, href };
  });
}

function Breadcrumb() {
  const { t } = useI18n();
  const pathname = usePathname() || "/";
  // Pages the menu knows take the menu's name, in the reader's language.
  const crumbs = crumbsFor(pathname).map((c) => {
    const key = navLabelKey(c.href);
    return key ? { ...c, label: t(key) } : c;
  });
  if (crumbs.length === 0) return null;
  return (
    <nav aria-label="Breadcrumb" className="flex items-center gap-1.5 text-[13px]">
      <Link href="/dashboard" className="text-brand-600 hover:underline">
        {t("brand")}
      </Link>
      {crumbs.map((c, i) => (
        <span key={c.href} className="flex items-center gap-1.5">
          <span aria-hidden className="text-ink-soft rtl:-scale-x-100">›</span>
          {i === crumbs.length - 1 ? (
            <span className="text-ink-soft">{c.label}</span>
          ) : (
            <Link href={c.href} className="text-brand-600 hover:underline">
              {c.label}
            </Link>
          )}
        </span>
      ))}
    </nav>
  );
}

/**
 * The top of every page: what this page is, and what you can do on it.
 *
 * On a desktop the actions sit top-right, where the eye ends its sweep across
 * the title. On a phone the main action moves to a bar at the bottom of the
 * screen - a thumb reaches the bottom of a phone, not the top corner - while
 * the lesser actions stay by the title as outline buttons.
 */

export type PrimaryAction = {
  label: string;
  href?: string;
  onClick?: () => void;
  icon?: ReactNode;
  disabled?: boolean;
};

export function PageHeader({
  title,
  subtitle,
  actions,
  primary,
}: {
  title: string;
  subtitle?: string;
  /** Secondary actions: outline or ghost buttons, never solid. */
  actions?: ReactNode;
  /** The one action this page is for. Also shown in the phone's bottom bar. */
  primary?: PrimaryAction;
}) {
  return (
    <>
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-lg font-semibold tracking-tight text-ink md:text-xl">{title}</h1>
          {subtitle && <p className="mt-0.5 text-sm text-ink-muted">{subtitle}</p>}
        </div>
        <div className="flex flex-col items-end gap-2">
          <div className="hidden sm:block">
            <Breadcrumb />
          </div>
          <div className="flex flex-wrap items-center gap-2">
          {actions}
          {primary && (
            // The phone gets this same action in the bottom bar instead.
            <span className="hidden sm:inline-flex">
              <PrimaryButton {...primary} />
            </span>
          )}
          </div>
        </div>
      </div>

      {primary && (
        <div className="fixed inset-x-0 bottom-[calc(4rem+env(safe-area-inset-bottom))] z-30 border-t border-line bg-surface/95 px-4 py-2.5 backdrop-blur sm:hidden lg:bottom-0">
          <PrimaryButton {...primary} full />
        </div>
      )}
    </>
  );
}

function PrimaryButton({ label, href, onClick, icon, disabled, full }: PrimaryAction & { full?: boolean }) {
  const cls = `btn-primary h-10 ${full ? "w-full" : ""} ${disabled ? "pointer-events-none opacity-50" : ""}`;
  if (href && !disabled) {
    return (
      <Link href={href} className={cls}>
        {icon}
        {label}
      </Link>
    );
  }
  return (
    <button type="button" onClick={onClick} disabled={disabled} className={cls}>
      {icon}
      {label}
    </button>
  );
}
