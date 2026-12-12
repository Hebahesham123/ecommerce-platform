"use client";

import { Suspense, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useI18n } from "@/lib/i18n";
import { say, type Copy } from "@/lib/page-copy";
import { loginWithPhone } from "../auth-actions";
import { AuthButton, AuthCard, AuthHeading, FloatingInput } from "../auth-card";

function LoginForm({ copy }: { copy: Copy }) {
  const { lang } = useI18n();
  const ar = lang === "ar";
  const router = useRouter();
  const params = useSearchParams();

  const [phone, setPhone] = useState(params.get("phone") ?? "");

  /**
   * Where to land after signing in. Shoppers reach this page from the Requests
   * screen as often as from the header, and sending them to their account
   * instead of back to the return they were starting loses the thread.
   *
   * Only a plain same-origin path is honoured — never a scheme or a
   * protocol-relative "//evil.com" — so this can't become an open redirect.
   */
  const rawNext = params.get("next") ?? "";
  const next =
    rawNext.startsWith("/") && !rawNext.startsWith("//") && !rawNext.includes("\\")
      ? rawNext
      : null;
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function submit() {
    setErr(null);
    if (phone.replace(/\D/g, "").length < 10) {
      setErr(ar ? "أدخلي رقم هاتف صحيح" : "Enter a valid phone number");
      return;
    }
    setBusy(true);
    const res = await loginWithPhone(phone);
    setBusy(false);

    if (res.ok) {
      router.push(next ?? "/store/account");
      router.refresh();
      return;
    }
    // No account for this number (or it was never verified) → sign up, carrying
    // the number across so it isn't retyped.
    if (res.error === "not_registered") {
      router.push(
        `/store/signup?phone=${encodeURIComponent(phone)}` +
          (next ? `&next=${encodeURIComponent(next)}` : ""),
      );
      return;
    }
    setErr(
      res.error === "invalid_phone"
        ? (ar ? "رقم هاتف غير صحيح" : "Invalid phone number")
        : res.error === "too_many_requests"
          ? (ar ? "محاولات كثيرة، حاولي بعد قليل" : "Too many tries. Please wait a little and try again.")
          : (ar ? "تعذّر تسجيل الدخول" : "Could not sign in"),
    );
  }

  return (
    <AuthCard
      ar={ar}
      footer={
        <>
          {say(copy, "signupPrompt", ar) || (ar ? "عميلة جديدة؟" : "New customer?")}{" "}
          <Link
            href={`/store/signup${phone ? `?phone=${encodeURIComponent(phone)}` : ""}${next ? `${phone ? "&" : "?"}next=${encodeURIComponent(next)}` : ""}`}
            className="font-medium text-[#2b1b10] underline underline-offset-2"
          >
            {say(copy, "signupLink", ar) || (ar ? "إنشاء حساب" : "Create account")}
          </Link>
        </>
      }
    >
      <AuthHeading
        title={say(copy, "heading", ar) || (ar ? "تسجيل الدخول" : "Sign in")}
        subtitle={say(copy, "subtitle", ar) || (ar ? "أدخلي رقم هاتفك للدخول إلى حسابك." : "Enter your phone number to sign in.")}
      />
      <form
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
        className="space-y-4"
      >
        <FloatingInput
          label={say(copy, "phonePlaceholder", ar) || (ar ? "رقم الهاتف" : "Phone number")}
          value={phone}
          onChange={(e) => setPhone(e.target.value)}
          dir="ltr"
          inputMode="tel"
          autoComplete="tel"
          autoFocus
        />
        {err && <p className="text-sm text-[#c5280c]">{err}</p>}
        <AuthButton type="submit" disabled={busy}>
          {busy ? (ar ? "جارٍ الدخول…" : "Signing in…") : say(copy, "submit", ar) || (ar ? "متابعة" : "Continue")}
        </AuthButton>
      </form>
    </AuthCard>
  );
}

export function LoginPage({ copy }: { copy: Copy }) {
  return (
    <Suspense fallback={null}>
      <LoginForm copy={copy} />
    </Suspense>
  );
}
