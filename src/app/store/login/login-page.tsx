"use client";

import { Suspense, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useI18n } from "@/lib/i18n";
import { say, type Copy } from "@/lib/page-copy";
import { OTP_RESEND_SECONDS } from "@/lib/otp-timing";
import { startLogin } from "../auth-actions";
import { verifyOtp } from "../actions";
import { AuthButton, AuthCard, AuthHeading, FloatingInput } from "../auth-card";

type Channel = "whatsapp" | "sms";

/** Seconds left before another code may be asked for; counts down to 0. */
function useCountdown(): [number, (s: number) => void] {
  const [left, setLeft] = useState(0);
  useEffect(() => {
    if (left <= 0) return;
    const t = setTimeout(() => setLeft((s) => s - 1), 1000);
    return () => clearTimeout(t);
  }, [left]);
  return [left, setLeft];
}

function LoginForm({ copy }: { copy: Copy }) {
  const { lang } = useI18n();
  const ar = lang === "ar";
  const router = useRouter();
  const params = useSearchParams();

  const [phone, setPhone] = useState(params.get("phone") ?? "");
  const [code, setCode] = useState("");
  const [step, setStep] = useState<"phone" | "code">("phone");
  const [channel, setChannel] = useState<Channel>("whatsapp");
  const [wait, setWait] = useCountdown();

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

  /** Step 1: send a code to a number we know. */
  async function send(ch: Channel) {
    setErr(null);
    if (phone.replace(/\D/g, "").length < 10) {
      setErr(ar ? "أدخلي رقم هاتف صحيح" : "Enter a valid phone number");
      return;
    }
    setBusy(true);
    setChannel(ch);
    const res = await startLogin(phone, ch);
    setBusy(false);

    if (!res.ok) {
      // No account for this number → sign up, carrying the number across.
      if (res.error === "not_registered") {
        router.push(
          `/store/signup?phone=${encodeURIComponent(phone)}` + (next ? `&next=${encodeURIComponent(next)}` : ""),
        );
        return;
      }
      if (res.error === "resend_too_soon") {
        setWait(OTP_RESEND_SECONDS);
        setErr(ar ? "انتظري قليلاً قبل طلب كود جديد" : "Please wait a moment before asking for a new code.");
        return;
      }
      setErr(
        res.error === "invalid_phone"
          ? ar ? "رقم هاتف غير صحيح" : "Invalid phone number"
          : res.error === "too_many_requests"
            ? ar ? "طلبتِ أكواد كثيرة، انتظري ١٠ دقائق وحاولي مرة أخرى" : "Too many codes requested. Please wait 10 minutes and try again."
            : ar ? "تعذّر إرسال الكود، حاولي مرة أخرى" : "Couldn't send the code, please try again",
      );
      return;
    }
    if (!res.data.sent) {
      setErr(ar ? "تعذّر إرسال الكود، حاولي مرة أخرى" : "Couldn't send the code, please try again");
      return;
    }
    setWait(OTP_RESEND_SECONDS);
    setCode("");
    setStep("code");
  }

  /** Step 2: the code is what signs in. */
  async function verify() {
    setErr(null);
    if (code.trim().length < 6) return;
    setBusy(true);
    const res = await verifyOtp(phone, code);
    setBusy(false);
    if (!res.ok) {
      setErr(
        res.error === "wrong_code" ? (ar ? "الكود غير صحيح" : "Wrong code")
          : res.error === "expired" ? (ar ? "انتهت صلاحية الكود، اطلبي كوداً جديداً" : "Code expired. Please request a new one.")
          : res.error === "no_code" ? (ar ? "اطلبي كوداً جديداً" : "Please request a new code")
          : res.error === "too_many_attempts" ? (ar ? "محاولات خاطئة كثيرة، اطلبي كوداً جديداً بعد قليل" : "Too many wrong tries. Please request a new code later.")
          : (ar ? "تعذّر تسجيل الدخول" : "Could not sign in"),
      );
      return;
    }
    router.push(next ?? "/store/account");
    router.refresh();
  }

  const resendLabel = (label: string) => (wait > 0 ? `${label} (${wait})` : label);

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
        subtitle={
          step === "phone"
            ? say(copy, "subtitle", ar) || (ar ? "أدخلي رقم هاتفك وسنرسل لك كوداً للدخول." : "Enter your phone number and we'll send you a sign-in code.")
            : ar
              ? `أدخلي الكود المرسل عبر ${channel === "whatsapp" ? "واتساب" : "الرسائل"} إلى ${phone}`
              : `Enter the code sent via ${channel === "whatsapp" ? "WhatsApp" : "SMS"} to ${phone}`
        }
      />

      {step === "phone" ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void send("whatsapp");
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
          <AuthButton type="submit" disabled={busy || wait > 0}>
            {busy
              ? ar ? "جارٍ الإرسال…" : "Sending…"
              : resendLabel(say(copy, "submit", ar) || (ar ? "إرسال الكود" : "Send code"))}
          </AuthButton>
          <button
            type="button"
            onClick={() => void send("sms")}
            disabled={busy || wait > 0}
            className="w-full py-2 text-sm text-ink-muted hover:text-ink disabled:opacity-60"
          >
            {ar ? "أرسليه عبر SMS بدلاً من ذلك" : "Send via SMS instead"}
          </button>
        </form>
      ) : (
        <div className="space-y-4">
          <input
            value={code}
            onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
            onKeyDown={(e) => { if (e.key === "Enter" && code.length >= 6) void verify(); }}
            placeholder="000000"
            className="h-[52px] w-full rounded-lg border border-[#d4d4d4] bg-white text-center text-lg tracking-[0.4em] text-[#1a1a1a] outline-none focus:border-[#2b1b10] focus:ring-1 focus:ring-[#2b1b10]"
            dir="ltr"
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={6}
            autoFocus
          />
          <AuthButton onClick={() => void verify()} disabled={busy || code.length < 6}>
            {busy ? (ar ? "جارٍ التأكيد…" : "Verifying…") : ar ? "تسجيل الدخول" : "Sign in"}
          </AuthButton>
          <div className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1 pt-1 text-xs text-ink-muted">
            {wait > 0 ? (
              <span>{ar ? `يمكنك طلب كود جديد بعد ${wait} ثانية` : `You can ask for a new code in ${wait}s`}</span>
            ) : (
              <>
                <span>{ar ? "لم يصلك الكود؟" : "Didn't get it?"}</span>
                <button onClick={() => void send("whatsapp")} disabled={busy} className="font-semibold text-emerald-700 hover:underline">
                  {ar ? "عبر واتساب" : "WhatsApp"}
                </button>
                <span>·</span>
                <button onClick={() => void send("sms")} disabled={busy} className="font-semibold text-brand-600 hover:underline">
                  {ar ? "عبر SMS" : "SMS"}
                </button>
              </>
            )}
          </div>
          <button
            onClick={() => { setStep("phone"); setErr(null); }}
            className="w-full py-1 text-sm text-ink-muted hover:text-ink"
          >
            {ar ? "تغيير الرقم" : "Change number"}
          </button>
        </div>
      )}

      {err && <p className="mt-3 text-sm text-[#c5280c]">{err}</p>}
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
