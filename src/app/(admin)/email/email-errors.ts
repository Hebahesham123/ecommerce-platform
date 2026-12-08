// Messages for the errors the email actions return, shared by the Email page and the editor.
export const ERRORS: Record<string, { ar: string; en: string }> = {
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
  add_products: { ar: "فيه سكشن منتجات فاضي — ضيفي منتجات أو احذفيه.", en: "A product section is empty — add products or remove it." },
  choose_collection: { ar: "فيه سكشن مجموعة من غير ما تختاري المجموعة.", en: "A collection section has no collection selected." },
  choose_segment: { ar: "اختاري هيبعت لمين (To).", en: "Select who receives this email." },
  link_empty: { ar: "الزرار ده مالوش رابط.", en: "This button has no link." },
  test_too_many: { ar: "أقصى حاجة 5 إيميلات للتجربة.", en: "Send a test to 5 addresses at most." },
  not_configured: { ar: "قاعدة البيانات مش متوصلة.", en: "The database isn't connected." },
};
export const errText = (e: string, ar: boolean) => (ERRORS[e] ? ERRORS[e][ar ? "ar" : "en"] : e);
