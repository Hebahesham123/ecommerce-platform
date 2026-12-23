import type { Metadata } from "next";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { currentViewer } from "@/lib/admin-guard";
import { envOwnerUsername } from "@/lib/admin-session";
import { getStoreName } from "@/lib/store-name-server";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Change your password",
  robots: { index: false, follow: false },
};

/**
 * Where a member changes their own password — and where one who was given a
 * temporary password is held until they do.
 *
 * Outside the (admin) layout, because that layout sends people here: a page
 * that redirected to itself would be a loop rather than a form.
 *
 * The environment owner cannot use this. Their password is ADMIN_GATE_HASH in
 * the server's .env, not a row this app may write, so offering them a form
 * that cannot work would be worse than saying so.
 */

const ERRORS: Record<string, { ar: string; en: string }> = {
  wrong: { ar: "كلمة المرور الحالية غير صحيحة.", en: "Your current password is not right." },
  password_short: { ar: "كلمة المرور لازم تكون ١٠ أحرف على الأقل.", en: "Use at least 10 characters." },
  password_long: { ar: "كلمة المرور طويلة جداً.", en: "That password is too long." },
  password_weak: { ar: "لازم تحتوي على حروف وأرقام.", en: "Use both letters and numbers." },
  mismatch: { ar: "الكلمتان غير متطابقتين.", en: "The two passwords do not match." },
  same: { ar: "اختاري كلمة مرور مختلفة عن الحالية.", en: "Choose a different password from the current one." },
  not_allowed: { ar: "لا يمكن تغيير كلمة المرور من هنا.", en: "This password cannot be changed here." },
  invalid: { ar: "حدث خطأ، حاولي مرة أخرى.", en: "Something went wrong. Please try again." },
};

export default async function ChangePasswordPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const sp = await searchParams;
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";
  const viewer = await currentViewer();
  if (!viewer) redirect("/admin-login?next=/account/password");

  const ar = (await cookies()).get("sf_locale")?.value !== "en";
  const first = one(sp.first) === "1";
  const error = ERRORS[one(sp.error)];
  const name = (await getStoreName()) || "Dashboard";
  // No row, no password this app can write.
  const isEnvOwner = viewer.id === "" && viewer.username === envOwnerUsername();

  const field =
    "peer h-[52px] w-full rounded-lg border border-[#d4d4d4] bg-white px-3.5 pb-1.5 pt-5 text-[15px] text-[#1a1a1a] outline-none transition placeholder-transparent hover:border-[#a8a8a8] focus:border-[#2b1b10] focus:ring-1 focus:ring-[#2b1b10]";
  const label =
    "pointer-events-none absolute start-3.5 top-1.5 text-[11px] text-[#707070] transition-all peer-placeholder-shown:top-1/2 peer-placeholder-shown:-translate-y-1/2 peer-placeholder-shown:text-[15px] peer-focus:top-1.5 peer-focus:translate-y-0 peer-focus:text-[11px]";

  return (
    <main
      dir={ar ? "rtl" : "ltr"}
      className="flex min-h-screen items-center justify-center bg-[#f1f1f1] px-4 py-10"
      style={{ fontFamily: "-apple-system, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif" }}
    >
      <div className="w-full max-w-[420px]">
        <div className="rounded-2xl bg-white px-7 pb-8 pt-9 shadow-[0_1px_0_rgba(0,0,0,0.05),0_2px_12px_rgba(0,0,0,0.06),0_0_0_1px_rgba(0,0,0,0.04)] sm:px-9">
          <div className="mb-7 flex items-center gap-2.5" dir="ltr">
            <span className="grid h-9 w-9 place-items-center rounded-lg bg-[#7c5cff] text-sm font-bold text-white">
              {name.charAt(0).toUpperCase()}
            </span>
            <span className="text-[17px] font-semibold text-[#1a1a1a]">{name}</span>
          </div>

          <h1 className="text-[22px] font-semibold text-[#1a1a1a]">
            {ar ? "غيّري كلمة المرور" : "Change your password"}
          </h1>

          {first && (
            <p className="mt-2 text-sm leading-6 text-[#616161]">
              {ar
                ? "دي كلمة مرور مؤقتة كتبها صاحب المتجر. اختاري واحدة تخصك قبل ما تكملي."
                : "That was a temporary password the owner set. Choose one of your own before you carry on."}
            </p>
          )}

          {error && (
            <div className="mt-5 rounded-lg bg-[#fee9e8] px-3.5 py-2.5 text-sm text-[#8e1f0b]">
              {ar ? error.ar : error.en}
            </div>
          )}

          {isEnvOwner ? (
            <p className="mt-5 rounded-lg bg-[#f6f6f7] px-3.5 py-3 text-sm leading-6 text-[#303030]">
              {ar
                ? "حسابك هو حساب المالك الأساسي وكلمة مروره محفوظة في إعدادات السيرفر (ADMIN_GATE_HASH)، مش في قاعدة البيانات — فمش ممكن تتغير من هنا."
                : "You are signed in as the main owner, whose password lives in the server's settings (ADMIN_GATE_HASH) rather than in the database, so it cannot be changed from here."}
            </p>
          ) : (
            <form method="post" action="/api/admin-auth/password" className="mt-6 space-y-4">
              <div className="relative">
                <input
                  id="current"
                  name="current"
                  type="password"
                  autoComplete="current-password"
                  required
                  placeholder="current"
                  className={field}
                  dir="ltr"
                  autoFocus
                />
                <label htmlFor="current" className={label}>
                  {ar ? "كلمة المرور الحالية" : "Current password"}
                </label>
              </div>
              <div className="relative">
                <input
                  id="next"
                  name="password"
                  type="password"
                  autoComplete="new-password"
                  required
                  minLength={10}
                  placeholder="new"
                  className={field}
                  dir="ltr"
                />
                <label htmlFor="next" className={label}>
                  {ar ? "كلمة المرور الجديدة" : "New password"}
                </label>
              </div>
              <div className="relative">
                <input
                  id="confirm"
                  name="confirm"
                  type="password"
                  autoComplete="new-password"
                  required
                  minLength={10}
                  placeholder="confirm"
                  className={field}
                  dir="ltr"
                />
                <label htmlFor="confirm" className={label}>
                  {ar ? "تأكيد كلمة المرور" : "Confirm new password"}
                </label>
              </div>
              <p className="text-xs leading-5 text-[#707070]">
                {ar ? "١٠ أحرف على الأقل، وفيها حروف وأرقام." : "At least 10 characters, with letters and numbers."}
              </p>
              <button
                type="submit"
                className="flex h-[50px] w-full items-center justify-center rounded-lg bg-[#303030] text-[15px] font-semibold text-white shadow-[inset_0_-1px_0_rgba(0,0,0,0.4)] transition hover:bg-[#1a1a1a]"
              >
                {ar ? "حفظ كلمة المرور" : "Save password"}
              </button>
            </form>
          )}

          <p className="mt-5 text-center text-sm text-[#616161]">
            <a href={first ? "/logout" : "/dashboard"} className="underline underline-offset-2 hover:text-[#1a1a1a]">
              {first ? (ar ? "تسجيل الخروج" : "Sign out") : ar ? "الرجوع للوحة التحكم" : "Back to the dashboard"}
            </a>
          </p>
        </div>
      </div>
    </main>
  );
}
