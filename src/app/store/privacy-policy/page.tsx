import type { ReactNode } from "react";

import { storeLocale } from "@/lib/store-locale";

type Props = { searchParams: Promise<{ lang?: string }> };

/** The shopper's language (sf_locale), or ?lang=ar|en to open this page in one on purpose. */
async function pageLang(searchParams: Props["searchParams"]): Promise<"ar" | "en"> {
  const asked = (await searchParams)?.lang;
  return asked === "ar" || asked === "en" ? asked : storeLocale();
}

export async function generateMetadata({ searchParams }: Props) {
  return { title: (await pageLang(searchParams)) === "ar" ? "سياسة الخصوصية" : "Privacy policy" };
}

/**
 * The store's privacy policy, in Arabic and English.
 *
 * Meta requires a public privacy policy before an app can go Live, and it is
 * what the Meta Pixel and Conversions API disclosure points to. The owner
 * should read it and adjust anything that does not match how the store works.
 */

const H = ({ children }: { children: ReactNode }) => <h2 className="mt-8 text-lg font-semibold text-ink">{children}</h2>;

export default async function PrivacyPolicyPage({ searchParams }: Props) {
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
          <h1 className="text-2xl font-bold text-ink">سياسة الخصوصية</h1>
          <p className="mt-2 text-xs text-ink-soft">آخر تحديث: ديسمبر ٢٠٢٦</p>
          <H>البيانات التي نجمعها</H>
          <p>عند الطلب أو إنشاء حساب: الاسم، رقم الهاتف، البريد الإلكتروني (اختياري)، عنوان التوصيل، تاريخ الميلاد (اختياري)، وتفاصيل الطلبات. وعند التصفح: الصفحات والمنتجات التي تشاهدينها، ما تضيفينه للسلة، نوع الجهاز والمتصفح، وعنوان الـ IP.</p>
          <H>كيف نستخدمها</H>
          <p>لتنفيذ الطلبات وتوصيلها، والتواصل معك بخصوصها، وبرنامج الولاء، وتحسين المتجر، وإرسال العروض إذا لم تلغي الاشتراك.</p>
          <H>ميتا (فيسبوك وإنستجرام) وأدوات القياس</H>
          <p>نستخدم Meta Pixel وواجهة Conversions API من ميتا، وGoogle Analytics، لقياس الزيارات والمشتريات وعرض إعلانات مناسبة. نرسل لميتا أحداثاً مثل مشاهدة منتج والإضافة للسلة والشراء، مع معرّفات مثل ملفات تعريف الارتباط (cookies) وعنوان الـ IP، ورقم الهاتف أو البريد بعد تشفيرهما (hash) بحيث لا يُقرآن. يمكنك التحكم في الإعلانات من إعدادات الإعلانات في حسابك على فيسبوك أو إنستجرام.</p>
          <H>المشاركة</H>
          <p>لا نبيع بياناتك. نشاركها فقط مع شركات الشحن والدفع لتنفيذ طلبك، ومع أدوات القياس المذكورة أعلاه.</p>
          <H>حقوقك وحذف البيانات</H>
          <p>يمكنك طلب نسخة من بياناتك أو تصحيحها أو حذفها. التفاصيل في <a className="text-brand-700 underline" href="/store/data-deletion">صفحة حذف البيانات</a>. ولإيقاف رسائل البريد التسويقية استخدمي رابط «إلغاء الاشتراك» في أي رسالة.</p>
          <H>الأمان</H>
          <p>نحمي البيانات باتصال مشفّر (HTTPS) ونحدّ الوصول إليها لفريق العمل فقط.</p>
        </section>
      ) : (
        <section dir="ltr" lang="en">
          <h1 className="text-2xl font-bold text-ink">Privacy policy</h1>
          <p className="mt-2 text-xs text-ink-soft">Last updated: December 2026</p>
          <H>What we collect</H>
          <p>When you order or create an account: your name, phone number, email (optional), delivery address, birthday (optional) and your orders. When you browse: the pages and products you view, what you add to your bag, your device and browser type, and your IP address.</p>
          <H>How we use it</H>
          <p>To process and deliver orders, contact you about them, run the loyalty programme, improve the store, and send offers unless you unsubscribe.</p>
          <H>Meta (Facebook &amp; Instagram) and measurement tools</H>
          <p>We use the Meta Pixel and Meta&apos;s Conversions API, and Google Analytics, to measure visits and purchases and to show relevant ads. We send Meta events such as product views, add-to-bag and purchases, with identifiers such as cookies and IP address, and your phone number or email only in hashed (unreadable) form. You can control ads in the ad settings of your Facebook or Instagram account.</p>
          <H>Sharing</H>
          <p>We do not sell your data. We share it only with delivery and payment companies to fulfil your order, and with the measurement tools above.</p>
          <H>Your rights and deleting your data</H>
          <p>You can ask for a copy of your data, a correction, or deletion. See the <a className="text-brand-700 underline" href="/store/data-deletion">data deletion page</a>. To stop marketing emails, use the “Unsubscribe” link in any email.</p>
          <H>Security</H>
          <p>Data is protected with encrypted connections (HTTPS) and access is limited to our team.</p>
          <h2 id="terms" className="mt-8 text-lg font-semibold text-ink">Terms</h2>
          <p>Prices are in Egyptian pounds and include VAT where applicable. Orders are confirmed by phone or WhatsApp. Returns and exchanges follow the policy shown on the Returns page within 14 days of purchase.</p>
        </section>
      )}
    </main>
  );
}
