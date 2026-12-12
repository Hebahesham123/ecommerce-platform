import { storeLocale } from "@/lib/store-locale";

type Props = { searchParams: Promise<{ lang?: string }> };

/** The shopper's language (sf_locale), or ?lang=ar|en to open this page in one on purpose. */
async function pageLang(searchParams: Props["searchParams"]): Promise<"ar" | "en"> {
  const asked = (await searchParams)?.lang;
  return asked === "ar" || asked === "en" ? asked : storeLocale();
}

export async function generateMetadata({ searchParams }: Props) {
  return { title: (await pageLang(searchParams)) === "ar" ? "حذف البيانات" : "Data deletion" };
}

/**
 * Data deletion instructions: the "Data deletion instructions URL" a Meta app
 * must have before it can go Live (developers.facebook.com → App settings →
 * Basic). Requests arrive on the store's Requests page, where the team sees
 * them in the dashboard.
 */
export default async function DataDeletionPage({ searchParams }: Props) {
  const lang = await pageLang(searchParams);
  return (
    <main className="mx-auto max-w-3xl px-5 py-10 text-sm leading-7 text-ink-muted">
      <p className="mb-6 text-end text-xs">
        <a className="text-brand-700 underline" href={lang === "ar" ? "?lang=en" : "?lang=ar"}>
          {lang === "ar" ? "English" : "العربية"}
        </a>
      </p>
      {lang === "ar" ? (
        <section dir="rtl" lang="ar">
          <h1 className="text-2xl font-bold text-ink">طلب حذف بياناتك</h1>
          <ol className="mt-4 list-decimal space-y-2 ps-5">
            <li>
              افتحي <a className="text-brand-700 underline" href="/store/requests">صفحة الطلبات</a> واختاري «طلب عام».
            </li>
            <li>اكتبي «حذف بياناتي» مع رقم الهاتف المسجّل لدينا.</li>
            <li>سنؤكد الطلب معك على نفس الرقم، ثم نحذف حسابك وبياناتك الشخصية خلال ٣٠ يوماً. نحتفظ فقط بما يلزم قانوناً من فواتير الطلبات.</li>
          </ol>
          <p className="mt-4">إذا سجّلتِ الدخول عبر فيسبوك أو تفاعلتِ مع إعلاناتنا، يمكنك أيضاً إزالة صلاحيات تطبيقنا من: فيسبوك ← الإعدادات ← التطبيقات ومواقع الويب.</p>
        </section>
      ) : (
        <section dir="ltr" lang="en">
          <h1 className="text-2xl font-bold text-ink">Delete your data</h1>
          <ol className="mt-4 list-decimal space-y-2 ps-5">
            <li>
              Open the <a className="text-brand-700 underline" href="/store/requests">Requests page</a> and choose “General request”.
            </li>
            <li>Write “Delete my data” with the phone number you used with us.</li>
            <li>We confirm the request on that number, then delete your account and personal data within 30 days, keeping only order invoices the law requires.</li>
          </ol>
          <p className="mt-4">If you used Facebook with us or interacted with our ads, you can also remove our app from Facebook → Settings → Apps and websites.</p>
        </section>
      )}
    </main>
  );
}
