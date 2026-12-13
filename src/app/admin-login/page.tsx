import type { Metadata } from "next";
import { cookies } from "next/headers";
import { safeNext } from "@/lib/admin-session";

export const metadata: Metadata = { title: "Sign in · BeautyBar", robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";

/**
 * The dashboard's sign-in page, in Shopify's style: one card, the shop's
 * name, username and password, a dark full-width button. It posts to
 * /api/admin-auth/login (see lib/admin-session for how the session works).
 */

const ERRORS: Record<string, { ar: string; en: string }> = {
  wrong: { ar: "اسم المستخدم أو كلمة المرور غير صحيحة.", en: "Incorrect username or password." },
  too_many: { ar: "محاولات كثيرة. حاولي بعد ١٠ دقائق.", en: "Too many attempts. Try again in 10 minutes." },
  invalid: { ar: "حدث خطأ، حاولي مرة أخرى.", en: "Something went wrong. Please try again." },
};

export default async function AdminLoginPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";
  const next = safeNext(one(sp.next));
  const error = ERRORS[one(sp.error)];
  const signedOut = one(sp.signedout) === "1";
  const locale = (await cookies()).get("sf_locale")?.value;
  const ar = locale !== "en";

  const field =
    "peer h-[52px] w-full rounded-lg border border-[#d4d4d4] bg-white px-3.5 pb-1.5 pt-5 text-[15px] text-[#1a1a1a] outline-none transition placeholder-transparent hover:border-[#a8a8a8] focus:border-[#2b1b10] focus:ring-1 focus:ring-[#2b1b10]";
  const label =
    "pointer-events-none absolute start-3.5 top-1.5 text-[11px] text-[#707070] transition-all peer-placeholder-shown:top-1/2 peer-placeholder-shown:-translate-y-1/2 peer-placeholder-shown:text-[15px] peer-focus:top-1.5 peer-focus:translate-y-0 peer-focus:text-[11px]";

  return (
    <main dir={ar ? "rtl" : "ltr"} className="flex min-h-screen items-center justify-center bg-[#f1f1f1] px-4 py-10" style={{ fontFamily: "-apple-system, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif" }}>
      <div className="w-full max-w-[400px]">
        <div className="rounded-2xl bg-white px-7 pb-8 pt-9 shadow-[0_1px_0_rgba(0,0,0,0.05),0_2px_12px_rgba(0,0,0,0.06),0_0_0_1px_rgba(0,0,0,0.04)] sm:px-9">
          <div className="mb-8 flex items-center gap-2.5" dir="ltr">
            <span className="grid h-9 w-9 place-items-center rounded-lg bg-[#7c5cff] text-sm font-bold text-white">B</span>
            <span className="text-[17px] font-semibold text-[#1a1a1a]">BeautyBar</span>
          </div>

          <h1 className="text-[22px] font-semibold text-[#1a1a1a]">{ar ? "تسجيل الدخول" : "Log in"}</h1>
          <p className="mt-1 text-sm text-[#616161]">{ar ? "للمتابعة إلى لوحة التحكم" : "Continue to the BeautyBar dashboard"}</p>

          {signedOut && !error && (
            <div className="mt-5 rounded-lg bg-[#eaf4ec] px-3.5 py-2.5 text-sm text-[#0c5132]">{ar ? "تم تسجيل خروجك." : "You've been signed out."}</div>
          )}
          {error && <div className="mt-5 rounded-lg bg-[#fee9e8] px-3.5 py-2.5 text-sm text-[#8e1f0b]">{ar ? error.ar : error.en}</div>}

          <form method="post" action="/api/admin-auth/login" className="mt-6 space-y-4">
            <input type="hidden" name="next" value={next} />
            <div className="relative">
              <input id="username" name="username" autoComplete="username" required placeholder="username" className={field} dir="ltr" autoFocus />
              <label htmlFor="username" className={label}>{ar ? "اسم المستخدم" : "Username"}</label>
            </div>
            <div className="relative">
              <input id="password" name="password" type="password" autoComplete="current-password" required placeholder="password" className={field} dir="ltr" />
              <label htmlFor="password" className={label}>{ar ? "كلمة المرور" : "Password"}</label>
            </div>
            <label className="flex items-center gap-2 text-sm text-[#303030]">
              <input type="checkbox" name="remember" className="h-4 w-4 rounded border-[#8a8a8a] accent-[#1a1a1a]" />
              {ar ? "تذكرني لمدة ٣٠ يوماً" : "Remember me for 30 days"}
            </label>
            <button type="submit" className="flex h-[50px] w-full items-center justify-center rounded-lg bg-[#303030] text-[15px] font-semibold text-white shadow-[inset_0_-1px_0_rgba(0,0,0,0.4)] transition hover:bg-[#1a1a1a]">
              {ar ? "تسجيل الدخول" : "Log in"}
            </button>
          </form>
        </div>
        <p className="mt-5 text-center text-xs text-[#8a8a8a]">© {new Date().getFullYear()} BeautyBar</p>
      </div>
    </main>
  );
}
