// Messages for the errors the email actions return, shared by the Email page and the editor.
// Section and Review-banner messages (validateEmail codes) are short, in the
// imperative where there's something to do, and have no closing full stop.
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
  ses_unavailable: { ar: "Amazon SES مش شغال دلوقتي (الدومين مش متأكد، أو مفاتيح SES ناقصة، أو عنوان المُرسِل مش على الدومين) — الحملة واقفة وهتكمّل على SES لوحدها أول ما يرجع، ومش هتتبعت من بريد المتجر", en: "Amazon SES can't be used right now (domain not verified, SES keys missing, or the From address isn't on the domain) — the campaign is paused and continues on SES by itself once it's back; it never switches to the store mailbox" },
  test_via_mailbox: { ar: "(التجربة اتبعتت من بريد المتجر لأن SES مش شغال دلوقتي — الحملة نفسها هتستنى SES)", en: "(Sent from the store mailbox because SES can't be used right now — the campaign itself waits for SES)" },
  smtp_not_configured: { ar: "أضيفي بريد الإرسال أولاً من تبويب «المُرسِل».", en: "Set up the sending mailbox first, in the Sender tab." },
  choose_template: { ar: "اختاري قالباً.", en: "Choose a template." },
  subject_required: { ar: "اكتبي موضوع الإيميل", en: "Add a subject" },
  discount_code_required: { ar: "القالب يستخدم {{discount_code}} — اكتبي كود الخصم.", en: "The template uses {{discount_code}} — enter the discount code." },
  unsubscribe_link_required: { ar: "ضيفي الفوتر — فيه رابط إلغاء الاشتراك", en: "Add the footer — it holds the unsubscribe link" },
  no_recipients: { ar: "لا يوجد مستلمون لديهم بريد صالح في هذا الجمهور.", en: "Nobody in this audience has a valid, subscribed email." },
  schedule_in_past: { ar: "وقت الجدولة في الماضي.", en: "The scheduled time is in the past." },
  bad_email: { ar: "عنوان البريد غير صالح.", en: "That email address isn't valid." },
  campaign_already_sent: { ar: "هذه الحملة أُرسلت بالفعل.", en: "This campaign has already been sent." },
  only_drafts_can_be_deleted: { ar: "يمكن حذف المسودات فقط.", en: "Only drafts can be deleted." },
  add_products: { ar: "اختاري منتج", en: "Select a product" },
  liquid_error: { ar: "صلّحي الغلط في كود Liquid", en: "Fix the error in the Liquid code" },
  choose_collection: { ar: "اختاري مجموعة", en: "Select a collection" },
  choose_segment: { ar: "اختاري شريحة", en: "Select a segment" },
  button_link_required: { ar: "ضيفي رابط للزرار", en: "Add a button link" },
  link_empty: { ar: "الزرار ده مالوش رابط", en: "This button has no link" },
  test_too_many: { ar: "أقصى حاجة 5 إيميلات للتجربة.", en: "Send a test to 5 addresses at most." },
  product_unavailable: { ar: "شيلي أو غيّري المنتج اللي مش متاح (مسودة، مؤرشف أو خلص من المخزون)", en: "Remove or replace the unavailable product (draft, archived or sold out)" },
  product_partly_unavailable: { ar: "بعض مقاسات/ألوان المنتج خلصت من المخزون", en: "Some variants of a product in this section are sold out" },
  choose_discount: { ar: "اختاري خصم", en: "Select a discount" },
  discount_unavailable: { ar: "اختاري خصم شغال — ده انتهى، اتحذف أو لسه مبدأش", en: "Select an active discount — this one expired, was deleted or hasn't started" },
  discount_changed: { ar: "الخصم اتعدّل بعد ما اتحط في الإيميل — راجعي النص أو دوسي «تحديث»", en: "The discount changed after it was added — check the text or press Refresh" },
  choose_gift_card: { ar: "اختاري كارت هدية", en: "Select a gift card" },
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
