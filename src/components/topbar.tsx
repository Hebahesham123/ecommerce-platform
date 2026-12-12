"use client";

import { useEffect, useState } from "react";
import { useI18n } from "@/lib/i18n";
import { Sidebar } from "./sidebar";
import { useCommandPalette } from "./command-palette";
import { IcSearch, IcBell, IcGlobe, IcMenu } from "./icons";

export function Topbar() {
  const { t, lang, toggle } = useI18n();
  const { setOpen } = useCommandPalette();
  const [mobileOpen, setMobileOpen] = useState(false);
  const [isMac, setIsMac] = useState(false);
  const [dark, setDark] = useState(false);

  useEffect(() => {
    setIsMac(/Mac|iPhone|iPad|iPod/.test(navigator.platform));
    // Light is the default; dark is remembered only when the merchant picks it.
    let wantDark = false;
    try {
      wantDark = localStorage.getItem("theme") === "dark";
    } catch {}
    document.documentElement.classList.toggle("dark", wantDark);
    setDark(wantDark);
  }, []);

  function toggleFullscreen() {
    try {
      if (document.fullscreenElement) void document.exitFullscreen();
      else void document.documentElement.requestFullscreen();
    } catch {}
  }

  function toggleTheme() {
    const next = !document.documentElement.classList.contains("dark");
    document.documentElement.classList.toggle("dark", next);
    try {
      localStorage.setItem("theme", next ? "dark" : "light");
    } catch {}
    setDark(next);
  }

  return (
    <>
      <header className="no-print sticky top-0 z-30 flex h-[70px] items-center gap-3 bg-surface px-4 shadow-[0_1px_2px_rgba(16,24,40,0.05)] md:px-6">
        <button
          className="btn-ghost -ms-2 p-2 lg:hidden"
          onClick={() => setMobileOpen(true)}
          aria-label="Menu"
        >
          <IcMenu />
        </button>

        <button
          type="button"
          onClick={() => setOpen(true)}
          className="relative hidden h-10 w-full max-w-xs items-center rounded-md bg-surface-page ps-10 pe-3 text-start text-sm text-ink-soft transition hover:text-ink-muted sm:flex"
        >
          <IcSearch className="pointer-events-none absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-soft" />
          <span className="flex-1 truncate">{t("search")}</span>
          <kbd className="ms-2 hidden shrink-0 rounded-md border border-line bg-surface px-1.5 py-0.5 text-[11px] font-medium text-ink-soft md:block">
            {isMac ? "⌘K" : "Ctrl K"}
          </kbd>
        </button>

        <div className="ms-auto flex items-center gap-1">
          <button
            onClick={toggleFullscreen}
            className="btn-ghost hidden p-2.5 md:inline-flex"
            aria-label="Full screen"
            title="Full screen"
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="h-[18px] w-[18px]">
              <path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" />
            </svg>
          </button>
          <button
            onClick={toggleTheme}
            className="btn-ghost p-2.5"
            aria-label="Toggle theme"
            title={dark ? "Light mode" : "Dark mode"}
          >
            {dark ? (
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="h-[18px] w-[18px]">
                <circle cx="12" cy="12" r="4" />
                <path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
              </svg>
            ) : (
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="h-[18px] w-[18px]">
                <path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8Z" />
              </svg>
            )}
          </button>
          <button
            onClick={toggle}
            className="btn-outline h-10 gap-1.5 px-3 text-xs font-semibold"
            title="Switch language"
          >
            <IcGlobe className="h-4 w-4" />
            {lang === "ar" ? "EN" : "ع"}
          </button>
          <button className="btn-ghost relative p-2.5" aria-label="Notifications">
            <IcBell />
            <span className="absolute end-2 top-2 h-2 w-2 rounded-full bg-brand ring-2 ring-surface" />
          </button>
          <UserMenu greeting={t("greeting")} settingsLabel={t("nav_settings")} ar={lang === "ar"} />
        </div>
      </header>

      {mobileOpen && (
        <div className="fixed inset-0 z-50 lg:hidden">
          <div
            className="absolute inset-0 z-0 bg-ink/40 backdrop-blur-sm"
            onClick={() => setMobileOpen(false)}
          />
          {/* Above its own backdrop by number, not by the order it happens
              to be written in — the backdrop blurs, which makes it a layer of
              its own, and a layer is a thing a tap can land on. */}
          <div className="absolute inset-y-0 start-0 z-10 w-72 bg-surface shadow-pop">
            <Sidebar onNavigate={() => setMobileOpen(false)} />
          </div>
        </div>
      )}
    </>
  );
}

/**
 * The account corner: who is signed in, Settings, and Log out. Log out goes to
 * /logout, which makes the browser forget the dashboard password (see
 * src/app/logout/route.ts).
 */
function UserMenu({ greeting, settingsLabel, ar }: { greeting: string; settingsLabel: string; ar: boolean }) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    const close = () => setOpen(false);
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    window.addEventListener("click", close);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("click", close);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);
  return (
    <div className="relative ms-2">
      <button
        onClick={(e) => {
          e.stopPropagation();
          setOpen((v) => !v);
        }}
        aria-haspopup="menu"
        aria-expanded={open}
        className="flex h-[70px] items-center gap-2.5 border-s border-line bg-surface-page/60 px-3 hover:bg-surface-page"
      >
        <div className="hidden text-end leading-tight sm:block">
          <div className="text-sm font-semibold text-ink">{greeting}</div>
          <div className="text-[11px] text-ink-soft">{settingsLabel}</div>
        </div>
        <div className="flex h-9 w-9 items-center justify-center rounded-full bg-ink text-sm font-semibold text-surface">H</div>
      </button>
      {open && (
        <div
          role="menu"
          onClick={(e) => e.stopPropagation()}
          className="absolute end-2 top-[66px] z-50 w-48 overflow-hidden rounded-xl border border-line bg-surface py-1 shadow-pop"
        >
          <a href="/settings" role="menuitem" className="block px-4 py-2.5 text-sm text-ink hover:bg-surface-page">
            {settingsLabel}
          </a>
          <a href="/logout" role="menuitem" className="block border-t border-line px-4 py-2.5 text-sm font-medium text-rose-600 hover:bg-surface-page">
            {ar ? "تسجيل الخروج" : "Log out"}
          </a>
        </div>
      )}
    </div>
  );
}
