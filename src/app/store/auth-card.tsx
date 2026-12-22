"use client";

import Link from "next/link";
import { useId, useState, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode } from "react";
import { useI18n } from "@/lib/i18n";

/**
 * Shopify's sign-in look for the store's login and sign-up: a plain, centred
 * card on a soft background, the shop's name at the top, a big "Sign in", one
 * field at a time with a label that floats up, a full-width dark button, and
 * small policy links underneath. Only the look: the auth logic stays in each
 * page.
 */
export function AuthCard({ ar, children, footer }: { ar: boolean; children: ReactNode; footer?: ReactNode }) {
  const { t } = useI18n();
  return (
    <div className="flex min-h-[70vh] items-start justify-center bg-[#f4f2ef] px-4 py-10 sm:items-center sm:py-16" dir={ar ? "rtl" : "ltr"}>
      <div className="w-full max-w-[420px]">
        <div className="rounded-xl bg-white px-6 pb-7 pt-8 shadow-[0_1px_3px_rgba(0,0,0,0.08),0_0_0_1px_rgba(0,0,0,0.04)] sm:px-8">
          <div className="mb-7 text-[22px] font-semibold tracking-[0.18em] text-[#2b1b10]" dir="ltr">
            {t("brand").toUpperCase()}
          </div>
          {children}
        </div>
        {footer && <div className="mt-4 text-center text-sm text-[#5c534d]">{footer}</div>}
        <div className="mt-6 flex justify-center gap-4 text-xs text-[#8a817a]">
          <Link href="/store/privacy-policy" className="hover:underline">{ar ? "سياسة الخصوصية" : "Privacy policy"}</Link>
          <Link href="/store/privacy-policy#terms" className="hover:underline">{ar ? "الشروط" : "Terms of service"}</Link>
        </div>
      </div>
    </div>
  );
}

export function AuthHeading({ title, subtitle }: { title: string; subtitle?: string }) {
  return (
    <div className="mb-6">
      <h1 className="text-[26px] font-semibold leading-tight text-[#1a1a1a]">{title}</h1>
      {subtitle && <p className="mt-1.5 text-sm leading-relaxed text-[#616161]">{subtitle}</p>}
    </div>
  );
}

/** A field whose label sits inside it and floats up when it has text or focus. */
export function FloatingInput({ label, value, className = "", ...rest }: InputHTMLAttributes<HTMLInputElement> & { label: string; value: string }) {
  const id = useId();
  const [focused, setFocused] = useState(false);
  const up = focused || value.length > 0;
  return (
    <div className={`relative ${className}`}>
      <input
        id={id}
        value={value}
        {...rest}
        onFocus={(e) => {
          setFocused(true);
          rest.onFocus?.(e);
        }}
        onBlur={(e) => {
          setFocused(false);
          rest.onBlur?.(e);
        }}
        placeholder=" "
        className={`peer h-[52px] w-full rounded-lg border bg-white px-3.5 text-[15px] text-[#1a1a1a] outline-none transition ${
          up ? "pb-1.5 pt-5" : "py-3"
        } ${focused ? "border-[#2b1b10] ring-1 ring-[#2b1b10]" : "border-[#d4d4d4] hover:border-[#a8a8a8]"}`}
      />
      <label
        htmlFor={id}
        className={`pointer-events-none absolute start-3.5 text-[#707070] transition-all ${up ? "top-1.5 text-[11px]" : "top-1/2 -translate-y-1/2 text-[15px]"}`}
      >
        {label}
      </label>
    </div>
  );
}

export function AuthButton({ children, ...rest }: ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      {...rest}
      className={`flex h-[50px] w-full items-center justify-center rounded-lg bg-[#2b1b10] text-[15px] font-semibold text-white transition hover:bg-[#3d2a1d] disabled:opacity-60 ${rest.className ?? ""}`}
    >
      {children}
    </button>
  );
}
