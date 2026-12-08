// Messages for the errors the email actions return, shared by the Email page and the editor.
export const ERRORS: Record<string, { ar: string; en: string }> = {
  site_url_missing: { ar: "عنوان المتجر مش متظبط على السيرفر (NEXT_PUBLIC_SITE_URL)، فروابط الإيميل مش هتشتغل.", en: "The store's address isn't set on the server (NEXT_PUBLIC_SITE_URL), so links in the email wouldn't work." },
  link_secret_missing: { ar: "مفتاح توقيع الروابط مش متظبط على السيرفر (EMAIL_LINK_SECRET).", en: "The key that signs email links isn't set on the server (EMAIL_LINK_SECRET)." },
  ses_not_configured: { ar: "Amazon SES لسه مش متوصّل على السيرفر — الإيميلات بتطلع من بريد المتجر (SMTP).", en: "Amazon SES isn't connected on this server yet — email goes out through the store mailbox (SMTP)." },
  bad_domain: { ar: "اكتبي دومين صحيح، زي beautybar.com.", en: "Enter a valid domain, like beautybar.com." },
  no_domain: { ar: "ضيفي دومين الإرسال الأول.", en: "Add your sending domain first." },
  domain_not_verified: { ar: "الدومين لسه متأكدش — ضيفي سجلات الـ DNS ودوسي «تحقق».", en: "The domain isn't verified yet — add the DNS records and press Check." },
  from_not_on_domain: { ar: "عنوان المُرسِل لازم يكون على الدومين المتأكد.", en: "The From address must be on the verified domain." },
  daily_limit_reached: { ar: "وصلنا لحد الإرسال اليومي للدومين الجديد (فترة التسخين) — الحملة هتكمّل لوحدها بكرة.", en: "The new domain's daily warm-up limit was reached — the campaign continues by itself tomorrow." },
  interrupted: { ar: "الإرسال اتقطع (إعادة تشغيل السيرفر) — مش هيتبعت تاني علشان ميوصلش مرتين.", en: "Sending was cut off (server restart) — not resent, so nobody gets it twice." },
  smtp_not_configured: { ar: "أضيفي بريد الإرسال أولاً من تبويب «المُرسِل».", en: "Set up the sending mailbox first, in the Sender tab." },
  choose_template: { ar: "اختاري قالباً.", en: "Choose a template." },
  subject_required: { ar: "اكتبي موضوع الإيميل.", en: "Add a subject." },
  discount_code_required: { ar: "القالب يستخدم {{discount_code}} — اكتبي كود الخصم.", en: "The template uses {{discount_code}} — enter the discount code." },
  unsubscribe_link_required: { ar: "الإيميل محتاج فوتر فيه رابط إلغاء الاشتراك.", en: "Unsubscribe link is required: the email needs its footer." },
  no_recipients: { ar: "لا يوجد مستلمون لديهم بريد صالح في هذا الجمهور.", en: "Nobody in this audience has a valid, subscribed email." },
  schedule_in_past: { ar: "وقت الجدولة في الماضي.", en: "The scheduled time is in the past." },
  bad_email: { ar: "عنوان البريد غير صالح.", en: "That email address isn't valid." },
  campaign_already_sent: { ar: "هذه الحملة أُرسلت بالفعل.", en: "This campaign has already been sent." },
  only_drafts_can_be_deleted: { ar: "يمكن حذف المسودات فقط.", en: "Only drafts can be deleted." },
  add_products: { ar: "اختاري منتج", en: "Select a product" },
  liquid_error: { ar: "فيه غلط في كود Liquid — صلّحيه من السكشن.", en: "There's an error in the Liquid code — fix it in the section." },
  choose_collection: { ar: "اختاري مجموعة", en: "Select a collection" },
  choose_segment: { ar: "اختاري الشريحة", en: "Select a segment" },
  button_link_required: { ar: "ضيفي رابط للزرار", en: "Add a button link" },
  link_empty: { ar: "الزرار ده مالوش رابط.", en: "This button has no link." },
  test_too_many: { ar: "أقصى حاجة 5 إيميلات للتجربة.", en: "Send a test to 5 addresses at most." },
  choose_express_product: { ar: "اختاري المنتج اللي هيتشري من الإيميل (Express checkout).", en: "Select a product for express checkout." },
  product_unavailable: { ar: "فيه منتج في الإيميل مش متاح (مسودة، مؤرشف أو خلص من المخزون) — شيليه أو غيّريه.", en: "A product in this section is unavailable (draft, archived or sold out). Remove or replace it." },
  product_partly_unavailable: { ar: "بعض مقاسات/ألوان المنتج خلصت من المخزون.", en: "Some variants of a product in this section are sold out." },
  choose_discount: { ar: "اختاري الخصم اللي هيظهر في السكشن ده.", en: "Select a discount for this section." },
  discount_unavailable: { ar: "الخصم ده مبقاش شغال (انتهى، اتحذف أو لسه مبدأش).", en: "This discount isn't active any more (expired, deleted or not started)." },
  discount_changed: { ar: "الخصم اتعدّل بعد ما اتحط في الإيميل — راجعي النص أو دوسي «تحديث».", en: "The discount changed after it was added. Check the text or press Refresh." },
  choose_gift_card: { ar: "اختاري كارت الهدية اللي هيتباع من السكشن ده.", en: "Select a gift card for this section." },
  not_configured: { ar: "قاعدة البيانات مش متوصلة.", en: "The database isn't connected." },
};
// What a provider's raw error ("AccessDeniedException: …") means for the merchant.
const PROVIDER: [RegExp, { ar: string; en: string }][] = [
  [/AccessDenied|UnrecognizedClient|InvalidClientTokenId|SignatureDoesNotMatch|ExpiredToken/i, { ar: "Amazon SES رافض الإرسال: صلاحيات الحساب أو مفاتيح الدخول مش صح", en: "Amazon SES refused to send: the account's permissions or access keys are wrong" }],
  [/SendingPaused|AccountSuspended/i, { ar: "Amazon SES موقّف الإرسال من الحساب ده", en: "Amazon SES has paused sending for this account" }],
  [/NotFound|MailFromDomainNotVerified/i, { ar: "دومين الإرسال مش موجود أو مش متأكد على Amazon SES", en: "The sending domain is missing or not verified on Amazon SES" }],
  [/LimitExceeded/i, { ar: "حساب Amazon SES وصل لحده", en: "The Amazon SES account has reached its limit" }],
];
const providerText = (e: string, ar: boolean) => {
  const hit = PROVIDER.find(([re]) => re.test(e));
  return hit ? hit[1][ar ? "ar" : "en"] : e;
};

/** Prefix the worker puts on a campaign it gave up on (see lib/email-campaigns GAVE_UP). */
const GAVE_UP = "provider_gave_up: ";

export const errText = (e: string, ar: boolean): string => {
  if (ERRORS[e]) return ERRORS[e][ar ? "ar" : "en"];
  if (e.startsWith(GAVE_UP)) {
    const why = providerText(e.slice(GAVE_UP.length), ar);
    return ar ? `الإرسال وقف بعد 24 ساعة من المحاولة: ${why}` : `Stopped after 24 hours of retrying: ${why}`;
  }
  return providerText(e, ar);
};
