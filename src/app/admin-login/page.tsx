import type { Metadata } from "next";
import { cookies } from "next/headers";
import { safeNext } from "@/lib/admin-session";
import { getStoreName } from "@/lib/store-name-server";

export const dynamic = "force-dynamic";

/**
 * The dashboard's sign-in page, in Shopify's style: one card, the shop's
 * name, username and password, a dark full-width button. It posts to
 * /api/admin-auth/login (see lib/admin-session for how the session works).
 *
 * One build serves every store on the platform, so the name shown is this
 * store's own (Settings → General), never a fixed one. ?user= fills in the
 * username: the platform's shared sign-in page (infra/platform, "portal")
 * sends each owner here with it.
 */

const FALLBACK_NAME = "Dashboard";

async function storeName(): Promise<string> {
  return (await getStoreName()) || FALLBACK_NAME;
}

export async function generateMetadata(): Promise<Metadata> {
  return { title: `Sign in · ${await storeName()}`, robots: { index: false, follow: false } };
}

/** Where the "Not your store?" link goes: the platform's shared sign-in page, when there is one. */
function portalUrl(): string {
  const v = (process.env.PLATFORM_LOGIN_URL ?? "").trim();
  return /^https:\/\/[a-z0-9.-]+(\/[^\s"<>]*)?$/i.test(v) ? v : "";
}

/**
 * One sentence for every refusal but two.
 *
 * `wrong` covers a username that does not exist, a wrong password, a member
 * whose password has not been set yet and a member who has been disabled.
 * Saying which would turn this page into a way to find out whose accounts are
 * real. `too_many` and `locked` are told plainly because a real person needs
 * to know to wait rather than keep guessing, and neither reveals anything an
 * attacker could not measure with a stopwatch.
 */
const ERRORS: Record<string, { ar: string; en: string }> = {
  wrong: { ar: "اسم المستخدم أو كلمة المرور غير صحيحة.", en: "Incorrect username or password." },
  too_many: { ar: "محاولات كثيرة. حاولي بعد ١٠ دقائق.", en: "Too many attempts. Try again in 10 minutes." },
  locked: {
    ar: "تم إيقاف الحساب مؤقتاً بعد محاولات كثيرة. حاولي بعد ١٥ دقيقة.",
    en: "This account is locked after too many attempts. Try again in 15 minutes.",
  },
  invalid: { ar: "حدث خطأ، حاولي مرة أخرى.", en: "Something went wrong. Please try again." },
};

export default async function AdminLoginPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";
  const next = safeNext(one(sp.next));
  const error = ERRORS[one(sp.error)];
  const signedOut = one(sp.signedout) === "1";
  const user = one(sp.user).trim().slice(0, 120);
  const name = await storeName();
  const portal = portalUrl();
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
            <span className="grid h-9 w-9 place-items-center rounded-lg bg-[#7c5cff] text-sm font-bold text-white">{name.charAt(0).toUpperCase()}</span>
            <span className="text-[17px] font-semibold text-[#1a1a1a]">{name}</span>
          </div>

          <h1 className="text-[22px] font-semibold text-[#1a1a1a]">{ar ? "تسجيل الدخول" : "Log in"}</h1>
          <p className="mt-1 text-sm text-[#616161]">{ar ? `للمتابعة إلى لوحة تحكم ${name}` : `Continue to the ${name} dashboard`}</p>

          {signedOut && !error && (
            <div className="mt-5 rounded-lg bg-[#eaf4ec] px-3.5 py-2.5 text-sm text-[#0c5132]">{ar ? "تم تسجيل خروجك." : "You've been signed out."}</div>
          )}
          {error && <div className="mt-5 rounded-lg bg-[#fee9e8] px-3.5 py-2.5 text-sm text-[#8e1f0b]">{ar ? error.ar : error.en}</div>}

          <form method="post" action="/api/admin-auth/login" className="mt-6 space-y-4">
            <input type="hidden" name="next" value={next} />
            <div className="relative">
              <input id="username" name="username" autoComplete="username" autoCapitalize="none" autoCorrect="off" spellCheck={false} required placeholder="username" className={field} dir="ltr" defaultValue={user} autoFocus={!user} />
              <label htmlFor="username" className={label}>{ar ? "اسم المستخدم" : "Username"}</label>
            </div>
            <div className="relative">
              <input id="password" name="password" type="password" autoComplete="current-password" required placeholder="password" className={field} dir="ltr" autoFocus={!!user} />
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
          {portal && (
            <p className="mt-5 text-center text-sm text-[#616161]">
              <a href={portal} className="underline underline-offset-2 hover:text-[#1a1a1a]">
                {ar ? "مش متجرك؟ ادخل من صفحة الدخول الموحدة" : "Not your store? Use the main sign-in page"}
              </a>
            </p>
          )}
        </div>
        <p className="mt-5 text-center text-xs text-[#8a8a8a]">© {new Date().getFullYear()} {name}</p>
      </div>
    </main>
  );
}
