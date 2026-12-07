export const metadata = { title: "Data deletion · حذف البيانات" };

/**
 * Data deletion instructions: the "Data deletion instructions URL" a Meta app
 * must have before it can go Live (developers.facebook.com → App settings →
 * Basic). Requests arrive on the store's Requests page, where the team sees
 * them in the dashboard.
 */
export default function DataDeletionPage() {
  return (
    <main className="mx-auto max-w-3xl px-5 py-10 text-sm leading-7 text-ink-muted">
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

      <hr className="my-10 border-line" />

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
    </main>
  );
}
