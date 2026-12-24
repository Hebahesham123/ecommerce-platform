import type { Metadata } from "next";
import { cookies } from "next/headers";
import { currentViewer } from "@/lib/admin-guard";
import { SECTION_LABELS, sectionForPath, type Section } from "@/lib/permissions";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "No permission",
  robots: { index: false, follow: false },
};

/**
 * What a member sees when they open an address they are not allowed.
 *
 * Deliberately a plain, calm page rather than an error: the usual way to land
 * here is an old bookmark or a link from a colleague, not an attack. It says
 * which part of the dashboard was asked for, who you are signed in as, and
 * offers the two things that actually help — go back to the overview, or sign
 * in as somebody else.
 *
 * Outside the (admin) layout on purpose. That layout redirects here, and a
 * page that redirected to itself would be a loop rather than a message.
 */
export default async function NoPermissionPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const sp = await searchParams;
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";
  const from = one(sp.from);
  const viewer = await currentViewer();
  const ar = (await cookies()).get("sf_locale")?.value !== "en";

  const section = from ? sectionForPath(from) : null;
  const label =
    section && section !== "home" ? SECTION_LABELS[section as Section][ar ? "ar" : "en"] : "";

  return (
    <main
      dir={ar ? "rtl" : "ltr"}
      className="flex min-h-screen items-center justify-center bg-[#f1f1f1] px-4 py-10"
      style={{ fontFamily: "-apple-system, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif" }}
    >
      <div className="w-full max-w-[460px] rounded-2xl bg-white px-7 pb-8 pt-9 shadow-[0_1px_0_rgba(0,0,0,0.05),0_2px_12px_rgba(0,0,0,0.06),0_0_0_1px_rgba(0,0,0,0.04)] sm:px-9">
        <span className="grid h-11 w-11 place-items-center rounded-xl bg-[#fff1e3] text-[#b45309]">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" className="h-6 w-6">
            <rect x="4" y="10" width="16" height="10" rx="2" />
            <path d="M8 10V7a4 4 0 0 1 8 0v3" />
          </svg>
        </span>

        <h1 className="mt-5 text-[22px] font-semibold text-[#1a1a1a]">
          {ar ? "ليس لديكِ صلاحية لهذه الصفحة" : "You do not have permission for this page"}
        </h1>

        <p className="mt-2 text-sm leading-6 text-[#616161]">
          {ar
            ? label
              ? `حسابك لا يشمل قسم «${label}». لو محتاجة تدخليه، اطلبي من صاحب المتجر يضيفه لك.`
              : "حسابك لا يشمل هذه الصفحة. لو محتاجة تدخليها، اطلبي من صاحب المتجر يضيفها لك."
            : label
              ? `Your account does not include ${label}. Ask the store owner to add it if you need it.`
              : "Your account does not include this page. Ask the store owner to add it if you need it."}
        </p>

        {viewer && (
          <p className="mt-4 rounded-lg bg-[#f6f6f7] px-3.5 py-2.5 text-sm text-[#303030]" dir={ar ? "rtl" : "ltr"}>
            {ar ? "داخلة باسم" : "Signed in as"}{" "}
            <span className="font-semibold" dir="ltr">
              {viewer.username}
            </span>
          </p>
        )}

        <div className="mt-6 flex flex-wrap gap-2">
          <a
            href="/dashboard"
            className="flex h-[46px] flex-1 items-center justify-center rounded-lg bg-[#303030] px-5 text-[15px] font-semibold text-white transition hover:bg-[#1a1a1a]"
          >
            {ar ? "الرجوع للوحة التحكم" : "Back to the dashboard"}
          </a>
          <a
            href="/logout"
            className="flex h-[46px] items-center justify-center rounded-lg border border-[#d4d4d4] px-5 text-[15px] font-semibold text-[#303030] transition hover:bg-[#f6f6f7]"
          >
            {ar ? "تسجيل الخروج" : "Sign out"}
          </a>
        </div>
      </div>
    </main>
  );
}
