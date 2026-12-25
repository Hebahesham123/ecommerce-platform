"use client";

import { Suspense, useEffect, useState } from "react";
import Link from "next/link";
import { AuthButton, AuthCard, AuthHeading, FloatingInput } from "../auth-card";
import { useRouter, useSearchParams } from "next/navigation";
import { useI18n } from "@/lib/i18n";
import { say, type Copy } from "@/lib/page-copy";
import { OTP_RESEND_SECONDS } from "@/lib/otp-timing";
import { startSignup, completeSignup } from "../auth-actions";

type Step = "details" | "code";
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

function SignupForm({ copy }: { copy: Copy }) {
  const { lang } = useI18n();
  const ar = lang === "ar";
  const router = useRouter();
  const params = useSearchParams();

  const [name, setName] = useState("");
  // Arriving from login with an unrecognised number: carry it over so it isn't
  // typed twice.
  const [phone, setPhone] = useState(params.get("phone") ?? "");

  // Handed over by the login page so a shopper who turned out to be new still
  // lands on whatever they were trying to do. Same-origin paths only.
  const rawNext = params.get("next") ?? "";
  const next =
    rawNext.startsWith("/") && !rawNext.startsWith("//") && !rawNext.includes("\\")
      ? rawNext
      : null;
  const [code, setCode] = useState("");
  const [step, setStep] = useState<Step>("details");
  const [channel, setChannel] = useState<Channel>("whatsapp");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [existing, setExisting] = useState(false);
  const [wait, setWait] = useCountdown();

  const phoneOk = phone.replace(/\D/g, "").length >= 10;

  async function send(ch: Channel) {
    setErr(null);
    setExisting(false);
    if (!name.trim()) { setErr(ar ? "أدخلي اسمك" : "Enter your name"); return; }
    if (!phoneOk) { setErr(ar ? "أدخلي رقم هاتف صحيح" : "Enter a valid phone number"); return; }

    setBusy(true);
    setChannel(ch);
    const res = await startSignup(phone, ch);
    setBusy(false);

    if (!res.ok) {
      if (res.error === "already_registered") {
        // The number is already verified — signing up again would wait on a
        // code that never gets sent, so point them at login instead.
        setExisting(true);
        return;
      }
      if (res.error === "resend_too_soon") {
        setWait(OTP_RESEND_SECONDS);
        setErr(ar ? "انتظري قليلاً قبل طلب كود جديد" : "Please wait a moment before asking for a new code.");
        return;
      }
      setErr(
        res.error === "invalid_phone"
          ? (ar ? "رقم هاتف غير صحيح" : "Invalid phone number")
          : res.error === "too_many_requests"
            ? (ar ? "طلبتِ أكواد كثيرة، انتظري ١٠ دقائق وحاولي مرة أخرى" : "Too many codes requested. Please wait 10 minutes and try again.")
            : (ar ? "تعذّر إرسال الكود، حاولي مرة أخرى" : "Couldn't send the code, please try again"),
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

  async function submit() {
    setErr(null);
    if (code.trim().length < 4) return;
    setBusy(true);
    const res = await completeSignup(name, phone, code);
    setBusy(false);
    if (!res.ok) {
      setErr(
        res.error === "wrong_code" ? (ar ? "الكود غير صحيح" : "Wrong code")
          : res.error === "expired" ? (ar ? "انتهت صلاحية الكود" : "Code expired")
          : res.error === "no_code" ? (ar ? "لم يُرسل كود بعد" : "No code was sent yet")
          : res.error === "too_many_attempts" ? (ar ? "محاولات خاطئة كثيرة، اطلبي كوداً جديداً" : "Too many wrong tries. Please request a new code.")
          : (ar ? "تعذّر إنشاء الحساب" : "Could not create the account"),
      );
      return;
    }
    router.push(next ?? "/store/account");
    router.refresh();
  }


  return (
    <AuthCard
      ar={ar}
      footer={
        <>
          {say(copy, "loginPrompt", ar) || (ar ? "لديك حساب بالفعل؟" : "Already have an account?")}{" "}
          <Link href="/store/login" className="font-medium text-[#2b1b10] underline underline-offset-2">
            {ar ? "تسجيل الدخول" : "Sign in"}
          </Link>
        </>
      }
    >
      <AuthHeading
        title={say(copy, "heading", ar) || (ar ? "إنشاء حساب" : "Create an account")}
        subtitle={
          step === "details"
            ? say(copy, "subtitle", ar) ||
              (ar ? "سنرسل لك كود تحقق لتأكيد رقمك." : "We'll send you a code to confirm your number.")
            : ar
              ? `أدخلي الكود المرسل عبر ${channel === "whatsapp" ? "واتساب" : "الرسائل"} إلى ${phone}`
              : `Enter the code sent via ${channel === "whatsapp" ? "WhatsApp" : "SMS"} to ${phone}`
        }
      />

      {step === "details" ? (
        <div className="space-y-4">
          <FloatingInput
            label={ar ? "الاسم" : "Name"}
            value={name}
            onChange={(e) => setName(e.target.value)}
            autoComplete="name"
          />
          <FloatingInput
            label={ar ? "رقم الهاتف" : "Phone number"}
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter") send("whatsapp"); }}
            dir="ltr"
            inputMode="tel"
            autoComplete="tel"
          />

          {existing && (
            <div className="rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-3 text-sm text-amber-800">
              {ar ? "هذا الرقم لديه حساب بالفعل." : "This number already has an account."}{" "}
              <Link href={`/store/login?phone=${encodeURIComponent(phone)}`} className="font-semibold underline">
                {ar ? "تسجيل الدخول" : "Log in instead"}
              </Link>
            </div>
          )}

          <AuthButton onClick={() => send("whatsapp")} disabled={busy}>
            {busy
              ? ar
                ? "جارٍ الإرسال…"
                : "Sending…"
              : say(copy, "submit", ar) || (ar ? "إرسال الكود" : "Send code")}
          </AuthButton>
          <button
            onClick={() => send("sms")}
            disabled={busy}
            className="w-full py-2 text-sm text-ink-muted hover:text-ink disabled:opacity-60"
          >
            {ar ? "أرسليه عبر SMS بدلاً من ذلك" : "Send via SMS instead"}
          </button>
        </div>
      ) : (
        <div className="space-y-4">
          <input
            value={code}
            onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
            onKeyDown={(e) => { if (e.key === "Enter" && code.length >= 4) submit(); }}
            placeholder="000000"
            className="h-[52px] w-full rounded-lg border border-[#d4d4d4] bg-white text-center text-lg tracking-[0.4em] text-[#1a1a1a] outline-none focus:border-[#2b1b10] focus:ring-1 focus:ring-[#2b1b10]"
            dir="ltr"
            inputMode="numeric"
            maxLength={6}
            autoFocus
          />
          <AuthButton onClick={submit} disabled={busy || code.length < 4}>
            {busy ? (ar ? "جارٍ التأكيد…" : "Verifying…") : (ar ? "تأكيد وإنشاء الحساب" : "Verify & create account")}
          </AuthButton>
          <div className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1 pt-1 text-xs text-ink-muted">
            {wait > 0 ? (
              <span>{ar ? `يمكنك طلب كود جديد بعد ${wait} ثانية` : `You can ask for a new code in ${wait}s`}</span>
            ) : (
              <>
                <span>{ar ? "لم يصلك الكود؟" : "Didn't get it?"}</span>
                <button onClick={() => send("whatsapp")} disabled={busy} className="font-semibold text-emerald-700 hover:underline">
                  {ar ? "عبر واتساب" : "WhatsApp"}
                </button>
                <span>·</span>
                <button onClick={() => send("sms")} disabled={busy} className="font-semibold text-brand-600 hover:underline">
                  {ar ? "عبر SMS" : "SMS"}
                </button>
              </>
            )}
          </div>
          <button
            onClick={() => { setStep("details"); setErr(null); }}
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

export function SignupPage({ copy }: { copy: Copy }) {
  return (
    <Suspense fallback={null}>
      <SignupForm copy={copy} />
    </Suspense>
  );
}
