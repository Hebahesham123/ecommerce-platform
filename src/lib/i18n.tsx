"use client";

import { formatMoney } from "@/lib/money-format";
import {
  createContext,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from "react";

export type Lang = "ar" | "en";

/**
 * Bilingual dictionary. Arabic is the primary language (RTL default),
 * English is the optional fallback. Add keys here as new UI strings appear.
 */
const dict = {
  // The store's own name replaces this (LangProvider's `brand`); this shows only
  // while a store has no name in Settings → General.
  brand: { ar: "المتجر", en: "Store" },
  search: { ar: "ابحث عن طلب، منتج، عميل…", en: "Search orders, products, customers…" },
  greeting: { ar: "أهلاً، هبة", en: "Hi, Heba" },

  // Command palette (⌘K)
  cmd_placeholder: { ar: "اكتب أمراً أو ابحث…", en: "Type a command or search…" },
  cmd_empty: { ar: "لا توجد نتائج", en: "No results found" },
  cmd_group_nav: { ar: "التنقل", en: "Navigation" },
  cmd_group_actions: { ar: "إجراءات سريعة", en: "Quick actions" },
  cmd_group_prefs: { ar: "التفضيلات", en: "Preferences" },
  cmd_new_product: { ar: "منتج جديد", en: "New product" },
  cmd_new_discount: { ar: "خصم جديد", en: "New discount" },
  cmd_toggle_lang: { ar: "التبديل إلى الإنجليزية", en: "Switch to Arabic" },
  cmd_hint_open: { ar: "للفتح", en: "to open" },
  cmd_hint_nav: { ar: "للتنقل", en: "to navigate" },
  cmd_hint_select: { ar: "للاختيار", en: "to select" },
  cmd_hint_close: { ar: "للإغلاق", en: "to close" },

  // Navigation
  nav_overview: { ar: "نظرة عامة", en: "Overview" },
  nav_orders: { ar: "الطلبات", en: "Orders" },
  nav_products: { ar: "المنتجات", en: "Products" },
  nav_customers: { ar: "العملاء", en: "Customers" },
  nav_segments: { ar: "الشرائح", en: "Segments" },
  nav_couriers: { ar: "الشحن والمندوبين", en: "Couriers" },
  nav_payments: { ar: "تكامل الدفع", en: "Payment integration" },
  nav_inbox: { ar: "المحادثات", en: "Inbox" },
  nav_marketing: { ar: "التسويق", en: "Marketing" },
  nav_nudges: { ar: "التنبيهات الذكية", en: "Smart popups" },
  nav_email: { ar: "التسويق بالبريد", en: "Email" },
  nav_reviews: { ar: "التقييمات", en: "Reviews" },
  nav_requests: { ar: "الطلبات والاستفسارات", en: "Requests" },
  reviews_subtitle: { ar: "نموذج تقييم العملاء — مدمج", en: "Customer review form — embedded" },
  requests_subtitle: { ar: "نموذج طلبات واستفسارات العملاء — مدمج", en: "Customer request & inquiry form — embedded" },
  nav_lives: { ar: "البث المباشر", en: "Lives" },
  nav_app_reels: { ar: "الريلز", en: "Reels" },
  nav_app_notifications: { ar: "الإشعارات", en: "Notifications" },
  nav_analytics_overview: { ar: "نظرة عامة", en: "Overview" },
  nav_analytics_visitors: { ar: "الزوار", en: "Visitors" },
  nav_returns: { ar: "الاسترجاع والاستبدال", en: "Returns" },
  nav_settings: { ar: "الإعدادات", en: "Settings" },
  nav_more: { ar: "المزيد", en: "More" },

  // Analytics
  group_analytics: { ar: "التحليلات", en: "Analytics" },
  nav_web_analytics: { ar: "تحليلات الموقع", en: "Website analytics" },
  nav_app_analytics: { ar: "تحليلات التطبيق", en: "App analytics" },

  // Tables that become cards on a phone
  dt_empty: { ar: "لا توجد بيانات", en: "Nothing here yet" },
  dt_more: { ar: "التفاصيل", en: "Show details" },
  dt_less: { ar: "إخفاء التفاصيل", en: "Hide details" },
  dt_select_all: { ar: "تحديد الكل", en: "Select all" },
  group_store: { ar: "المتجر", en: "Store" },
  group_orders: { ar: "الطلبات", en: "Orders" },
  menu_title: { ar: "القائمة", en: "Menu" },
  group_products: { ar: "المنتجات", en: "Products" },
  group_customers: { ar: "العملاء", en: "Customers" },
  group_delivery: { ar: "الشحن والتوصيل", en: "Delivery" },
  group_marketing: { ar: "التسويق", en: "Marketing" },
  group_finance: { ar: "الحسابات والدفع", en: "Finance" },
  group_engage: { ar: "التواصل", en: "Engage" },

  // Beauty Bar Society (loyalty)
  group_loyalty: { ar: "الولاء", en: "Loyalty" },
  nav_loyalty: { ar: "سوسايتي", en: "Society" }, // "<store name> Society" once the store has a name
  nav_loyalty_rewards: { ar: "المكافآت", en: "Rewards" },
  nav_loyalty_members: { ar: "الأعضاء", en: "Members" },
  nav_loyalty_theme: { ar: "المظهر", en: "Theme" },

  // Overview KPIs
  kpi_revenue: { ar: "الإيرادات", en: "Revenue" },
  kpi_orders: { ar: "الطلبات", en: "Orders" },
  kpi_aov: { ar: "متوسط قيمة الطلب", en: "Avg. order value" },
  kpi_cod_share: { ar: "نسبة الدفع عند الاستلام", en: "COD share" },
  kpi_return_rate: { ar: "نسبة المرتجعات", en: "Return rate" },
  kpi_pending_cod: { ar: "نقدية لم تُحصّل", en: "Uncollected COD" },
  vs_last_week: { ar: "مقارنة بالأسبوع الماضي", en: "vs last week" },

  sales_7d: { ar: "المبيعات آخر ٧ أيام", en: "Sales · last 7 days" },
  orders_by_status: { ar: "الطلبات حسب الحالة", en: "Orders by status" },
  recent_orders: { ar: "أحدث الطلبات", en: "Recent orders" },
  top_products: { ar: "الأكثر مبيعاً", en: "Top products" },
  needs_attention: { ar: "يحتاج انتباهك", en: "Needs attention" },
  view_all: { ar: "عرض الكل", en: "View all" },

  // Order table headers
  col_order: { ar: "الطلب", en: "Order" },
  col_customer: { ar: "العميل", en: "Customer" },
  col_total: { ar: "الإجمالي", en: "Total" },
  col_payment: { ar: "الدفع", en: "Payment" },
  col_fulfillment: { ar: "التنفيذ", en: "Fulfillment" },
  col_lifecycle: { ar: "المرحلة", en: "Stage" },
  col_governorate: { ar: "المحافظة", en: "Governorate" },
  col_date: { ar: "التاريخ", en: "Date" },
  col_courier: { ar: "المندوب", en: "Courier" },
  col_stock: { ar: "المخزون", en: "Stock" },
  col_price: { ar: "السعر", en: "Price" },
  col_status: { ar: "الحالة", en: "Status" },
  col_channel: { ar: "القناة", en: "Channel" },

  // Lifecycle
  s_placed: { ar: "تم الطلب", en: "Placed" },
  s_confirmed: { ar: "مؤكد", en: "Confirmed" },
  s_packed: { ar: "تم التغليف", en: "Packed" },
  s_shipped: { ar: "تم الشحن", en: "Shipped" },
  s_completed: { ar: "مكتمل", en: "Completed" },
  s_cancelled: { ar: "ملغي", en: "Cancelled" },
  // Payment
  p_pending: { ar: "بانتظار الدفع", en: "Pending" },
  p_authorized: { ar: "محجوز", en: "Authorized" },
  p_paid: { ar: "مدفوع", en: "Paid" },
  p_refunded: { ar: "مسترجع", en: "Refunded" },
  // Fulfillment
  f_unfulfilled: { ar: "لم يُنفّذ", en: "Unfulfilled" },
  f_assigned: { ar: "تم التعيين", en: "Assigned" },
  f_out: { ar: "خرج للتوصيل", en: "Out for delivery" },
  f_delivered: { ar: "تم التسليم", en: "Delivered" },
  f_returned: { ar: "مرتجع", en: "Returned" },

  cod: { ar: "عند الاستلام", en: "COD" },
  card: { ar: "بطاقة", en: "Card" },
  wallet: { ar: "محفظة", en: "Wallet" },

  filter_all: { ar: "الكل", en: "All" },
  export: { ar: "تصدير", en: "Export" },
  add_product: { ar: "إضافة منتج", en: "Add product" },
  reply: { ar: "رد", en: "Reply" },
  type_message: { ar: "اكتب رسالة…", en: "Type a message…" },

  // Couriers
  courier_cash: { ar: "نقدية محصّلة", en: "Cash collected" },
  courier_pending: { ar: "بانتظار التحصيل", en: "Pending collection" },
  active_deliveries: { ar: "توصيلات نشطة", en: "Active deliveries" },
  reconcile: { ar: "تسوية النقدية", en: "Reconcile cash" },

  // Marketing
  campaigns: { ar: "الحملات", en: "Campaigns" },
  abandoned_carts: { ar: "السلات المتروكة", en: "Abandoned carts" },
  whatsapp_broadcast: { ar: "رسالة واتساب جماعية", en: "WhatsApp broadcast" },
  quiet_hours: { ar: "ساعات الهدوء فعّالة (٩ص–٩م القاهرة)", en: "Quiet hours on (9am–9pm Cairo)" },

  in_stock: { ar: "متوفر", en: "In stock" },
  low_stock: { ar: "مخزون منخفض", en: "Low" },
  out_stock: { ar: "نفد", en: "Out" },
  unread: { ar: "غير مقروء", en: "Unread" },

  // ---- Discounts ----
  nav_discounts: { ar: "الخصومات", en: "Discounts" },
  nav_gift_cards: { ar: "بطاقات الهدايا", en: "Gift cards" },
  nav_draft_orders: { ar: "مسودات الطلبات", en: "Draft orders" },
  discounts_subtitle: { ar: "أكواد الخصم والعروض التلقائية", en: "Discount codes & automatic offers" },
  create_discount: { ar: "إنشاء خصم", en: "Create discount" },
  edit_discount: { ar: "تعديل الخصم", en: "Edit discount" },
  no_discounts: { ar: "لا توجد خصومات بعد", en: "No discounts yet" },
  no_discounts_hint: { ar: "أنشئ أول كود خصم أو عرض تلقائي لمتجرك.", en: "Create your first discount code or automatic offer." },
  delete: { ar: "حذف", en: "Delete" },
  activate: { ar: "تفعيل", en: "Activate" },
  save: { ar: "حفظ", en: "Save" },
  save_discount: { ar: "حفظ الخصم", en: "Save discount" },
  cancel: { ar: "إلغاء", en: "Cancel" },
  discard: { ar: "تجاهل", en: "Discard" },

  // Column headers
  col_title: { ar: "العنوان", en: "Title" },
  col_method: { ar: "الطريقة", en: "Method" },
  col_eligibility: { ar: "الأهلية", en: "Eligibility" },
  col_type: { ar: "النوع", en: "Type" },
  col_combinations: { ar: "الدمج", en: "Combinations" },
  col_used: { ar: "الاستخدام", en: "Used" },

  // Method
  dm_code: { ar: "كود", en: "Code" },
  dm_automatic: { ar: "تلقائي", en: "Automatic" },

  // Types
  dt_amount_products: { ar: "خصم على المنتجات", en: "Amount off products" },
  dt_amount_order: { ar: "خصم على الطلب", en: "Amount off order" },
  dt_bxgy: { ar: "اشترِ X واحصل على Y", en: "Buy X Get Y" },
  dt_free_shipping: { ar: "شحن مجاني", en: "Free shipping" },
  dt_amount_products_desc: { ar: "نسبة أو مبلغ ثابت على منتجات أو مجموعات محددة", en: "Percentage or fixed amount on specific products or collections" },
  dt_amount_order_desc: { ar: "نسبة أو مبلغ ثابت على إجمالي الطلب", en: "Percentage or fixed amount off the order total" },
  dt_bxgy_desc: { ar: "عرض اشترِ كمية واحصل على منتجات مجانية أو مخفّضة", en: "Buy a quantity and get items free or discounted" },
  dt_free_shipping_desc: { ar: "شحن مجاني عند تحقق الشروط", en: "Free shipping when conditions are met" },

  // Status
  ds_active: { ar: "نشط", en: "Active" },
  ds_scheduled: { ar: "مجدول", en: "Scheduled" },
  ds_expired: { ar: "منتهي", en: "Expired" },
  ds_draft: { ar: "مسودة", en: "Draft" },

  // Form sections
  sec_method: { ar: "الطريقة", en: "Method" },
  sec_type: { ar: "نوع الخصم", en: "Discount type" },
  sec_value: { ar: "القيمة", en: "Discount value" },
  sec_applies_to: { ar: "ينطبق على", en: "Applies to" },
  sec_min_req: { ar: "الحد الأدنى للشراء", en: "Minimum purchase requirements" },
  sec_eligibility: { ar: "أهلية العملاء", en: "Customer eligibility" },
  sec_max_uses: { ar: "الحد الأقصى للاستخدام", en: "Maximum discount uses" },
  sec_combinations: { ar: "الدمج مع خصومات أخرى", en: "Combinations" },
  sec_dates: { ar: "تواريخ التفعيل", en: "Active dates" },
  sec_bxgy_buys: { ar: "ما يشتريه العميل", en: "Customer buys" },
  sec_bxgy_gets: { ar: "ما يحصل عليه العميل", en: "Customer gets" },
  sec_countries: { ar: "الدول", en: "Countries" },
  summary: { ar: "الملخص", en: "Summary" },

  // Fields
  fld_code: { ar: "كود الخصم", en: "Discount code" },
  fld_title_auto: { ar: "عنوان الخصم التلقائي", en: "Automatic discount title" },
  fld_generate: { ar: "توليد", en: "Generate" },
  code_hint: { ar: "سيكتب العملاء هذا الكود عند الدفع.", en: "Customers enter this code at checkout." },
  title_hint: { ar: "لن يراه العملاء؛ للاستخدام الداخلي فقط.", en: "Customers won't see this; internal only." },
  percentage: { ar: "نسبة مئوية", en: "Percentage" },
  fixed_amount: { ar: "مبلغ ثابت", en: "Fixed amount" },
  value_label: { ar: "قيمة الخصم", en: "Discount value" },

  applies_all_products: { ar: "كل المنتجات", en: "All products" },
  applies_collections: { ar: "مجموعات محددة", en: "Specific collections" },
  applies_products: { ar: "منتجات محددة", en: "Specific products" },

  min_none: { ar: "بدون حد أدنى", en: "No minimum requirements" },
  min_amount: { ar: "حد أدنى لقيمة الشراء (جنيه)", en: "Minimum purchase amount (EGP)" },
  min_quantity: { ar: "حد أدنى لعدد القطع", en: "Minimum quantity of items" },

  elig_all: { ar: "كل العملاء", en: "All customers" },
  elig_segments: { ar: "شرائح عملاء محددة", en: "Specific customer segments" },
  elig_customers: { ar: "عملاء محددون", en: "Specific customers" },

  limit_total: { ar: "حد إجمالي لعدد مرات الاستخدام", en: "Limit number of times this discount can be used in total" },
  limit_once: { ar: "مرة واحدة لكل عميل", en: "Limit to one use per customer" },

  combine_product: { ar: "خصومات المنتجات", en: "Product discounts" },
  combine_order: { ar: "خصومات الطلب", en: "Order discounts" },
  combine_shipping: { ar: "خصومات الشحن", en: "Shipping discounts" },
  combine_none: { ar: "لا يُدمج", en: "No combinations" },
  combine_hint: { ar: "اختر أنواع الخصومات التي يمكن دمج هذا الخصم معها.", en: "Choose which discount types this can combine with." },

  start_date: { ar: "تاريخ البدء", en: "Start date" },
  end_date: { ar: "تاريخ الانتهاء", en: "End date" },
  set_end_date: { ar: "تحديد تاريخ انتهاء", en: "Set end date" },

  bxgy_min_qty: { ar: "أدنى كمية للشراء", en: "Minimum quantity of items" },
  bxgy_min_amount: { ar: "أدنى قيمة للشراء", en: "Minimum purchase amount" },
  bxgy_gets_qty: { ar: "الكمية المجانية/المخفّضة", en: "Quantity" },
  bxgy_free: { ar: "مجاناً", en: "Free" },

  countries_all: { ar: "كل الدول", en: "All countries" },
  ship_exclude: { ar: "استثناء رسوم الشحن الأعلى من مبلغ معيّن", en: "Exclude shipping rates over a certain amount" },

  saving: { ar: "جارٍ الحفظ…", en: "Saving…" },
  loading: { ar: "جارٍ التحميل…", en: "Loading…" },
  no_value: { ar: "—", en: "—" },
  times: { ar: "مرة", en: "times" },
  supabase_missing: { ar: "لم يتم ربط Supabase. أضِف المفاتيح في ملف .env.local.", en: "Supabase is not connected. Add your keys to .env.local." },
  delete_confirm: { ar: "حذف هذا الخصم نهائياً؟", en: "Permanently delete this discount?" },
  // ---- Content / Files ----
  group_content: { ar: "المحتوى", en: "Content" },
  nav_content: { ar: "المحتوى", en: "Content" },
  nav_files: { ar: "الملفات", en: "Files" },
  files_subtitle: { ar: "مكتبة الوسائط والملفات", en: "Media & file library" },
  upload_files: { ar: "رفع ملفات", en: "Upload files" },
  drop_files_here: { ar: "اسحب وأفلت الملفات هنا", en: "Drag and drop files here" },
  or_browse: { ar: "أو تصفّح من جهازك", en: "or browse from your device" },
  browse: { ar: "تصفّح", en: "Browse" },
  add_from_url: { ar: "إضافة من رابط", en: "Add from URL" },
  url_placeholder: { ar: "https://example.com/image.jpg", en: "https://example.com/image.jpg" },
  add: { ar: "إضافة", en: "Add" },
  uploading: { ar: "جارٍ الرفع…", en: "Uploading…" },
  no_files: { ar: "لا توجد ملفات بعد", en: "No files yet" },
  no_files_hint: { ar: "ارفع صوراً أو فيديوهات أو مستندات لاستخدامها في متجرك.", en: "Upload images, videos, or documents to use across your store." },

  ft_all: { ar: "الكل", en: "All" },
  fk_image: { ar: "صور", en: "Images" },
  fk_video: { ar: "فيديو", en: "Videos" },
  fk_document: { ar: "مستندات", en: "Documents" },
  fk_audio: { ar: "صوت", en: "Audio" },
  fk_other: { ar: "أخرى", en: "Other" },

  sort_newest: { ar: "الأحدث", en: "Newest" },
  sort_oldest: { ar: "الأقدم", en: "Oldest" },
  sort_name: { ar: "الاسم", en: "Name" },
  sort_size: { ar: "الحجم", en: "Size" },
  sort_by: { ar: "ترتيب حسب", en: "Sort by" },

  file_details: { ar: "تفاصيل الملف", en: "File details" },
  file_name: { ar: "اسم الملف", en: "File name" },
  alt_text: { ar: "النص البديل", en: "Alt text" },
  alt_hint: { ar: "يصف الصورة لمحركات البحث وقارئات الشاشة.", en: "Describes the image for SEO and screen readers." },
  copy_url: { ar: "نسخ الرابط", en: "Copy URL" },
  copied: { ar: "تم النسخ", en: "Copied" },
  open_file: { ar: "فتح", en: "Open" },
  download: { ar: "تنزيل", en: "Download" },
  date_added: { ar: "تاريخ الإضافة", en: "Date added" },
  file_size: { ar: "الحجم", en: "Size" },
  dimensions: { ar: "الأبعاد", en: "Dimensions" },
  references: { ar: "مرات الاستخدام", en: "References" },
  file_type: { ar: "النوع", en: "Type" },
  external_file: { ar: "ملف خارجي (رابط)", en: "External (linked) file" },
  delete_file_confirm: { ar: "حذف هذا الملف نهائياً؟", en: "Permanently delete this file?" },
  rename: { ar: "إعادة تسمية", en: "Rename" },
  files_count: { ar: "ملف", en: "files" },

  // ---- Online Store / Themes ----
  group_online_store: { ar: "المتجر الإلكتروني", en: "Online Store" },
  nav_online_store: { ar: "المتجر الإلكتروني", en: "Online Store" },
  nav_pages: { ar: "الصفحات", en: "Pages" },
  nav_store_pages: { ar: "صفحات المتجر", en: "Shop pages" },
  store_pages_title: { ar: "صفحات المتجر", en: "Shop pages" },
  store_pages_subtitle: {
    ar: "صفحات تكتبينها: من نحن، اتصل بنا، الأسئلة الشائعة. القوالب تربط بها عبر العنوان، فالعنوان هو المهم. أما سياسات الاسترجاع والشحن والخصوصية فمكانها الإعدادات ← السياسات.",
    en: "Pages you write: About, Contact, FAQ. Themes link to them by address, so the address is what matters. Refund, shipping and privacy live in Settings → Policies.",
  },
  nav_blog: { ar: "المدونة", en: "Blog" },
  nav_themes: { ar: "القوالب", en: "Themes" },
  nav_translate_adapt: { ar: "الترجمة والتكييف", en: "Translate & Adapt" },
  nav_languages: { ar: "اللغات", en: "Languages" },
  nav_navigation: { ar: "قوائم التنقّل", en: "Navigation" },
  nav_seo: { ar: "تحسين محركات البحث (SEO)", en: "SEO" },
  themes_subtitle: { ar: "ارفع قوالب المتجر وعايِنها وانشرها", en: "Upload, preview & publish store themes" },
  upload_theme: { ar: "رفع قالب", en: "Upload theme" },
  theme_library: { ar: "مكتبة القوالب", en: "Theme library" },
  live_theme: { ar: "القالب الحالي", en: "Current theme" },
  theme_name: { ar: "اسم القالب", en: "Theme name" },
  theme_version: { ar: "الإصدار", en: "Version" },
  drop_theme_here: { ar: "اسحب وأفلت ملف القالب هنا", en: "Drag and drop your theme file here" },
  theme_hint: { ar: "ملف مضغوط .zip يحتوي index.html، أو ملف .html واحد", en: ".zip bundle containing index.html, or a single .html file" },
  theme_uploading: { ar: "جارٍ الرفع والمعالجة…", en: "Uploading & processing…" },
  no_themes: { ar: "لا توجد قوالب بعد", en: "No themes yet" },
  no_themes_hint: { ar: "ارفع أول قالب لمتجرك (zip أو html).", en: "Upload your first store theme (zip or html)." },

  th_published: { ar: "منشور", en: "Published" },
  th_unpublished: { ar: "غير منشور", en: "Unpublished" },
  th_draft: { ar: "مسودة", en: "Draft" },

  publish: { ar: "نشر", en: "Publish" },
  unpublish: { ar: "إلغاء النشر", en: "Unpublish" },
  preview: { ar: "معاينة", en: "Preview" },
  preview_theme: { ar: "معاينة القالب", en: "Preview theme" },
  customize: { ar: "تخصيص", en: "Customize" },
  desktop: { ar: "سطح المكتب", en: "Desktop" },
  mobile: { ar: "الجوال", en: "Mobile" },
  open_new_tab: { ar: "فتح في تبويب جديد", en: "Open in new tab" },
  close: { ar: "إغلاق", en: "Close" },
  delete_theme_confirm: { ar: "حذف هذا القالب نهائياً؟", en: "Permanently delete this theme?" },
  theme_files: { ar: "ملف", en: "files" },
  no_preview: { ar: "لا تتوفر معاينة لهذا القالب", en: "No preview available for this theme" },
  processing: { ar: "جارٍ المعالجة…", en: "Processing…" },

  // ---- Theme inspector ----
  theme_inspector: { ar: "مستكشف القالب", en: "Theme inspector" },
  inspect: { ar: "استكشاف", en: "Inspect" },
  select_a_file: { ar: "اختر ملفاً لمعاينته", en: "Select a file to preview" },
  binary_no_preview: { ar: "لا تتوفر معاينة لهذا الملف", en: "No preview for this file type" },
  theme_settings: { ar: "إعدادات القالب", en: "Theme settings" },
  search_files: { ar: "بحث في الملفات…", en: "Search files…" },
  shopify_theme_note: { ar: "قالب Shopify (Liquid) — يُعرض كمستكشف ملفات لأنه يحتاج محرك Shopify للعرض المباشر.", en: "Shopify (Liquid) theme — shown as a file inspector since live rendering needs Shopify." },

  // ---- Meta (Facebook) integration ----
  group_channels: { ar: "قنوات البيع", en: "Sales channels" },
  group_app: { ar: "التطبيق", en: "App" },
  nav_app_home: { ar: "نظرة عامة", en: "Overview" },
  nav_app_theme: { ar: "مظهر التطبيق", en: "App theme" },
  // ---- App → Themes: more than one app, and more than one theme in each ----
  app_themes_subtitle: {
    ar: "تطبيق لكل علامة، ومظاهر متعددة لكل تطبيق — واحد مباشر والباقي مسودات",
    en: "An app per brand, and as many themes in each as you like — one live, the rest drafts",
  },
  app_brand: { ar: "التطبيق", en: "App" },
  app_brands: { ar: "التطبيقات", en: "Apps" },
  add_app: { ar: "إضافة تطبيق", en: "Add app" },
  add_app_theme: { ar: "إضافة مظهر", en: "Add theme" },
  app_preset_hint: {
    ar: "يبدأ بألوان هذه الماركة وأقسامها، بدل نسخة من المظهر الحالي",
    en: "Starts with this brand's own colours and sections, instead of a copy of the current theme",
  },
  app_default_brand: { ar: "الافتراضي", en: "Default" },
  app_make_default: { ar: "اجعله الافتراضي", en: "Make default" },
  app_bundle_id: { ar: "معرّف الحزمة", en: "Bundle id" },
  app_bundle_id_hint: {
    ar: "مثل com.yourstore.app — لا يمكن تغييره بعد النشر في المتاجر",
    en: "Like com.yourstore.app — it can never be changed once the app is published",
  },
  app_theme_live: { ar: "مباشر", en: "Live" },
  app_theme_draft: { ar: "مسودة", en: "Draft" },
  app_theme_customize: { ar: "تخصيص", en: "Customize" },
  no_app_themes: { ar: "لا توجد مظاهر بعد", en: "No themes yet" },

  // ---- Downloading a theme, and putting one back ----
  download_theme: { ar: "تنزيل", en: "Download" },
  import_theme: { ar: "استيراد مظهر", en: "Import theme" },
  theme_downloading: { ar: "جارٍ التجهيز…", en: "Preparing…" },
  app_theme_download_hint: {
    ar: "ملف المظهر نفسه — احتفظي بنسخة، أو انقليه إلى تطبيق آخر",
    en: "The theme file itself — keep a copy, or move it to another app",
  },
  theme_download_hint: {
    ar: "ملفات القالب كما هي، جاهزة للتعديل وإعادة الرفع",
    en: "The theme's files as they are, ready to edit and upload again",
  },
  theme_file_unreadable: {
    ar: "تعذّرت قراءة هذا الملف — تأكّدي أنه الملف المضغوط الذي نزّلتِه",
    en: "This file could not be read — check it is the zip you downloaded",
  },
  theme_file_wrong_kind: {
    ar: "هذا ليس ملف مظهر تطبيق. استخدمي الملف الذي ينزّله زر التنزيل.",
    en: "This is not an app theme file. Use the zip the Download button gives you.",
  },
  theme_file_too_new: {
    ar: "هذا الملف من إصدار أحدث من هذه اللوحة.",
    en: "This file comes from a newer version than this dashboard.",
  },
  theme_file_too_big: {
    ar: "هذا أكبر من أن يكون ملف مظهر — هل هو ملف التطبيق الكامل؟",
    en: "That is too large to be a theme file — is it the whole app project?",
  },
  theme_empty: { ar: "لا توجد ملفات في هذا القالب", en: "This theme has no files" },
  theme_too_big: { ar: "هذا القالب أكبر من أن يُضغط", en: "This theme is too large to zip" },

  delete_app_confirm: {
    ar: "حذف هذا التطبيق وكل مظاهره؟ لا يمكن التراجع.",
    en: "Delete this app and every theme in it? This cannot be undone.",
  },
  delete_app_theme_confirm: {
    ar: "حذف هذا المظهر؟ لا يمكن التراجع.",
    en: "Delete this theme? This cannot be undone.",
  },
  app_brand_err_last: {
    ar: "هذا هو التطبيق الوحيد — التطبيقات المثبتة لن تجد مظهرًا تقرأه.",
    en: "This is the only app — the installed apps would have no theme to read.",
  },
  app_brand_err_default: {
    ar: "هذا هو التطبيق الافتراضي. اجعلي تطبيقًا آخر الافتراضي أولًا.",
    en: "This is the default app. Make another app the default first.",
  },
  app_theme_err_live: {
    ar: "هذا هو المظهر المباشر. انشري مظهرًا آخر أولًا.",
    en: "This is the live theme. Publish another one first.",
  },
  app_theme_err_last: {
    ar: "هذا هو المظهر الوحيد لهذا التطبيق.",
    en: "This is the app's only theme.",
  },
  app_bundle_err: {
    ar: "معرّف الحزمة يقبل الحروف والأرقام والنقاط فقط، مثل com.yourstore.app",
    en: "A bundle id takes letters, digits and dots only, like com.yourstore.app",
  },
  app_brands_migration_missing: {
    ar: "شغّلي supabase/migrations/0094_app_brands.sql لإضافة تطبيقات ومظاهر متعددة.",
    en: "Run supabase/migrations/0094_app_brands.sql to add more apps and themes.",
  },
  nav_app_orders: { ar: "طلبات التطبيق", en: "App orders" },
  nav_app_requests: { ar: "طلبات التطبيق", en: "App requests" },
  nav_app_connect: { ar: "ربط التطبيق", en: "Connect" },
  nav_app_preview: { ar: "معاينة التطبيق", en: "App preview" },
  nav_meta: { ar: "ميتا (فيسبوك)", en: "Meta (Facebook)" },
  meta_subtitle: { ar: "اربط البيكسل والكتالوج وأحداث الخادم مع ميتا", en: "Connect Pixel, Catalog & server events to Meta" },
  sec_connection: { ar: "الاتصال", en: "Connection" },
  meta_connect: { ar: "ربط فيسبوك", en: "Connect Facebook" },
  meta_reconnect: { ar: "إعادة الربط", en: "Reconnect" },
  meta_disconnect: { ar: "إلغاء الربط", en: "Disconnect" },
  meta_connected: { ar: "متصل", en: "Connected" },
  meta_not_connected: { ar: "غير متصل", en: "Not connected" },
  meta_account: { ar: "الحساب", en: "Account" },
  meta_business: { ar: "النشاط التجاري", en: "Business" },
  meta_app_missing: { ar: "لم يتم ضبط تطبيق ميتا. أضِف META_APP_ID و META_APP_SECRET في ملف .env.local.", en: "Meta app not configured. Add META_APP_ID and META_APP_SECRET to .env.local." },
  meta_connect_hint: { ar: "سجّل الدخول بحساب فيسبوك التجاري للوصول إلى البيكسل والكتالوج.", en: "Sign in with your Facebook business account to access your Pixel and Catalog." },
  token_expires: { ar: "تنتهي صلاحية الإذن", en: "Access expires" },

  sec_pixel: { ar: "بيكسل ميتا", en: "Meta Pixel" },
  pixel_select: { ar: "اختر البيكسل", en: "Select pixel" },
  pixel_id_label: { ar: "معرّف البيكسل", en: "Pixel ID" },
  pixel_enable: { ar: "تفعيل تتبّع البيكسل في المتجر", en: "Enable Pixel tracking on storefront" },
  pixel_inject_hint: { ar: "يُحقن كود البيكسل تلقائياً في معاينة القالب وصفحات المتجر.", en: "Pixel code is injected into the theme preview and storefront pages." },
  pixel_snippet: { ar: "كود البيكسل", en: "Pixel code" },
  copy_snippet: { ar: "نسخ الكود", en: "Copy code" },

  sec_catalog: { ar: "كتالوج المنتجات", en: "Product catalog" },
  catalog_select: { ar: "اختر الكتالوج", en: "Select catalog" },
  sync_catalog: { ar: "مزامنة المنتجات", en: "Sync products" },
  syncing: { ar: "جارٍ المزامنة…", en: "Syncing…" },
  last_sync: { ar: "آخر مزامنة", en: "Last sync" },
  products_synced: { ar: "منتج تمت مزامنته", en: "products synced" },
  no_catalog_selected: { ar: "اختر كتالوجاً أولاً", en: "Select a catalog first" },

  sec_events: { ar: "مدير الأحداث", en: "Events Manager" },
  events_tester: { ar: "اختبار الأحداث", en: "Test events" },
  send_test_event: { ar: "إرسال حدث تجريبي", en: "Send test event" },
  event_type: { ar: "نوع الحدث", en: "Event type" },
  test_event_code: { ar: "كود الاختبار (Test Event Code)", en: "Test Event Code" },
  test_event_code_hint: { ar: "من مدير أحداث ميتا ← اختبار الأحداث. يتيح ظهور الأحداث التجريبية فوراً.", en: "From Meta Events Manager → Test events. Lets test events appear instantly." },
  recent_events: { ar: "أحدث الأحداث المرسلة", en: "Recently sent events" },
  no_events_yet: { ar: "لم تُرسل أحداث بعد", en: "No events sent yet" },
  events_received: { ar: "حدث مُستلم", en: "events received" },
  open_events_manager: { ar: "فتح مدير الأحداث", en: "Open Events Manager" },
  capi_enable: { ar: "تفعيل واجهة التحويلات (الخادم)", en: "Enable Conversions API (server)" },

  ev_pageview: { ar: "زيارة صفحة", en: "PageView" },
  ev_viewcontent: { ar: "عرض محتوى", en: "ViewContent" },
  ev_addtocart: { ar: "إضافة للسلة", en: "AddToCart" },
  ev_purchase: { ar: "شراء", en: "Purchase" },
  status_sent: { ar: "أُرسل", en: "Sent" },
  status_error: { ar: "خطأ", en: "Error" },

  // ---- Inventory & Locations ----
  group_inventory: { ar: "المخزون", en: "Inventory" },
  nav_inventory: { ar: "المخزون", en: "Inventory" },
  nav_locations: { ar: "المواقع", en: "Locations" },
  nav_translations: { ar: "الترجمات", en: "Translations" },
  inventory_subtitle: { ar: "تتبّع الكميات لكل منتج عبر مواقعك", en: "Track quantities for each product across your locations" },
  locations_subtitle: { ar: "مخازنك وفروعك التي تحتفظ بالمخزون", en: "The warehouses & branches that hold your stock" },

  // Inventory table
  col_product: { ar: "المنتج", en: "Product" },
  col_sku: { ar: "SKU", en: "SKU" },
  col_unavailable: { ar: "غير متاح", en: "Unavailable" },
  col_committed: { ar: "محجوز", en: "Committed" },
  col_available: { ar: "المتاح", en: "Available" },
  col_on_hand: { ar: "الموجود", en: "On hand" },
  col_incoming: { ar: "قادم", en: "Incoming" },
  col_location: { ar: "الموقع", en: "Location" },

  all_locations: { ar: "كل المواقع", en: "All locations" },
  edit_qty: { ar: "تعديل الكمية", en: "Edit quantity" },
  save_qty: { ar: "حفظ", en: "Save" },
  units: { ar: "قطعة", en: "units" },
  total_available: { ar: "إجمالي المتاح", en: "Total available" },
  across_locations: { ar: "عبر المواقع", en: "across locations" },

  no_inventory: { ar: "لا توجد منتجات في المخزون", en: "No inventory items yet" },
  no_inventory_hint: { ar: "أضِف أول منتج لتتبّع كمياته عبر المواقع.", en: "Add your first item to track its quantity across locations." },
  add_item: { ar: "إضافة منتج", en: "Add item" },
  edit_item: { ar: "تعديل المنتج", en: "Edit item" },
  new_item: { ar: "منتج جديد", en: "New item" },
  item_details: { ar: "تفاصيل المنتج", en: "Item details" },
  fld_product_name: { ar: "اسم المنتج (العنوان)", en: "Product name (title)" },
  fld_description: { ar: "الوصف", en: "Description" },
  fld_image: { ar: "الصورة", en: "Image" },
  fld_image_url_ph: { ar: "الصق رابط صورة…", en: "Paste an image URL…" },
  fld_variant: { ar: "التنويعة (مقاس/لون)", en: "Variant (size / color)" },
  fld_variants_options: { ar: "التنويعات (الخيارات)", en: "Variants (options)" },
  fld_option_name_ph: { ar: "اسم الخيار (المقاس، اللون…)", en: "Option name (Size, Color…)" },
  fld_value_ph: { ar: "أضف قيمة ثم Enter", en: "Add a value, press Enter" },
  add_option: { ar: "إضافة خيار", en: "Add option" },
  fld_sku: { ar: "SKU", en: "SKU" },
  fld_barcode: { ar: "الباركود", en: "Barcode" },
  fld_category: { ar: "الفئة", en: "Category" },
  fld_price: { ar: "السعر", en: "Price" },
  fld_cost: { ar: "التكلفة", en: "Cost per item" },
  fld_tracked: { ar: "تتبّع الكمية", en: "Track quantity" },
  quantities_by_location: { ar: "الكميات حسب الموقع", en: "Quantities by location" },
  delete_item_confirm: { ar: "حذف هذا المنتج من المخزون نهائياً؟", en: "Permanently delete this inventory item?" },

  // Locations
  add_location: { ar: "إضافة موقع", en: "Add location" },
  edit_location: { ar: "تعديل الموقع", en: "Edit location" },
  new_location: { ar: "موقع جديد", en: "New location" },
  location_details: { ar: "تفاصيل الموقع", en: "Location details" },
  no_locations: { ar: "لا توجد مواقع بعد", en: "No locations yet" },
  no_locations_hint: { ar: "أضِف مخزناً أو فرعاً لتتبّع المخزون فيه.", en: "Add a warehouse or branch to track stock in." },
  fld_loc_name: { ar: "اسم الموقع", en: "Location name" },
  fld_loc_code: { ar: "الرمز", en: "Code" },
  fld_address: { ar: "العنوان", en: "Address" },
  fld_city: { ar: "المدينة", en: "City" },
  fld_governorate: { ar: "المحافظة", en: "Governorate" },
  fld_phone: { ar: "الهاتف", en: "Phone" },
  loc_active: { ar: "نشط", en: "Active" },
  loc_inactive: { ar: "غير نشط", en: "Inactive" },
  loc_default: { ar: "الموقع الافتراضي", en: "Default location" },
  loc_set_default: { ar: "تعيين كافتراضي", en: "Set as default" },
  loc_fulfills: { ar: "ينفّذ طلبات المتجر الإلكتروني", en: "Fulfills online orders" },
  loc_activate: { ar: "تفعيل", en: "Activate" },
  loc_deactivate: { ar: "إيقاف", en: "Deactivate" },
  delete_location_confirm: { ar: "حذف هذا الموقع نهائياً؟ سيُحذف مخزونه أيضاً.", en: "Permanently delete this location? Its stock records go too." },
  manage_inventory: { ar: "إدارة المخزون", en: "Manage inventory" },
  items_count: { ar: "منتج", en: "items" },

  // ---- Professional product editor ----
  new_product: { ar: "منتج جديد", en: "New product" },
  edit_product: { ar: "تعديل المنتج", en: "Edit product" },
  save_product: { ar: "حفظ المنتج", en: "Save product" },
  st_active: { ar: "نشط", en: "Active" },
  st_draft: { ar: "مسودة", en: "Draft" },
  st_archived: { ar: "مؤرشف", en: "Archived" },
  status_label: { ar: "الحالة", en: "Status" },

  sec_details: { ar: "التفاصيل", en: "Details" },
  sec_media: { ar: "الوسائط", en: "Media" },
  sec_pricing: { ar: "التسعير", en: "Pricing" },
  sec_variants2: { ar: "التنويعات", en: "Variants" },
  sec_inventory: { ar: "المخزون", en: "Inventory" },
  sec_organization: { ar: "التصنيف", en: "Organization" },
  sec_recommendations: { ar: "توصيات", en: "Recommendations" },

  fld_compare_at: { ar: "السعر قبل الخصم", en: "Compare-at price" },
  fld_compare_at_hint: { ar: "يظهر مشطوباً بجانب السعر لإبراز التخفيض.", en: "Shown struck-through next to the price to signal a sale." },
  fld_cost_hint: { ar: "لا يظهر للعملاء؛ يُستخدم لحساب الربح.", en: "Not shown to customers; used to compute profit." },
  profit_label: { ar: "الربح", en: "Profit" },
  margin_label: { ar: "هامش الربح", en: "Margin" },

  fld_vendor: { ar: "المورّد / العلامة", en: "Vendor" },
  fld_product_type: { ar: "نوع المنتج", en: "Product type" },
  fld_tags: { ar: "الوسوم", en: "Tags" },
  fld_tags_ph: { ar: "أضف وسماً ثم Enter", en: "Add a tag, press Enter" },

  media_add: { ar: "إضافة صورة برابط", en: "Add image by URL" },
  media_primary: { ar: "رئيسية", en: "Primary" },
  media_hint: { ar: "أول صورة هي الصورة الرئيسية. الصق روابط الصور.", en: "First image is the primary. Paste image URLs." },
  generate_sku: { ar: "توليد", en: "Generate" },
  variant_col: { ar: "التنويعة", en: "Variant" },
  discard_changes: { ar: "تجاهل التغييرات؟", en: "Discard changes?" },

  // ---- Inventory dashboard (KPIs, filters, sorting) ----
  kpi_products: { ar: "المنتجات", en: "Products" },
  kpi_variants: { ar: "التنويعات", en: "Variants" },
  kpi_units: { ar: "الوحدات بالمخزون", en: "Units in stock" },
  kpi_value: { ar: "قيمة المخزون", en: "Inventory value" },
  kpi_low_stock: { ar: "مخزون منخفض", en: "Low stock" },
  kpi_out_stock: { ar: "نفد المخزون", en: "Out of stock" },

  filter_status: { ar: "الحالة", en: "Status" },
  filter_stock: { ar: "المخزون", en: "Stock" },
  filter_category: { ar: "الفئة", en: "Category" },
  all_categories: { ar: "كل الفئات", en: "All categories" },
  all_statuses: { ar: "كل الحالات", en: "All statuses" },
  clear_filters: { ar: "مسح الفلاتر", en: "Clear filters" },
  results_word: { ar: "نتيجة", en: "results" },

  // ---- Pagination (shared footer on every admin list) ----
  pag_prev: { ar: "السابق", en: "Prev" },
  pag_next: { ar: "التالي", en: "Next" },
  pag_of: { ar: "من", en: "of" },
  pag_per_page: { ar: "صفحة", en: "page" },
  pag_page: { ar: "صفحة", en: "Page" },

  sort_label: { ar: "ترتيب", en: "Sort" },
  sort_name_az: { ar: "الاسم أ–ي", en: "Name A–Z" },
  sort_avail_high: { ar: "الأكثر مخزوناً", en: "Most available" },
  sort_avail_low: { ar: "الأقل مخزوناً", en: "Least available" },
  sort_price_high: { ar: "الأعلى سعراً", en: "Price high → low" },
  sort_price_low: { ar: "الأقل سعراً", en: "Price low → high" },
  sort_updated: { ar: "آخر تحديث", en: "Recently updated" },
  col_vendor: { ar: "المورّد", en: "Vendor" },

  // ---- Operations: Accounting & Courier (embedded external apps) ----
  group_operations: { ar: "العمليات", en: "Operations" },
  nav_accounting: { ar: "المحاسبة", en: "Accounting" },
  nav_courier_system: { ar: "نظام الشحن", en: "Courier system" },
  accounting_subtitle: { ar: "دفتر الأستاذ والقيود والتقارير المالية — مدمج", en: "Ledger, journal entries & financial reports — embedded" },
  courier_system_subtitle: { ar: "إدارة المندوبين والشحنات والتحصيل — مدمج", en: "Couriers, shipments & cash collection — embedded" },

  // ---- Collections (merchandising groups rendered by the theme) ----
  nav_collections: { ar: "التصنيفات", en: "Collections" },
  nav_bundles: { ar: "الباقات", en: "Bundles" },
  collections_subtitle: {
    ar: "جمّع منتجاتك في تصنيفات تظهر مباشرة في القالب",
    en: "Group products into collections your theme renders live",
  },
  coll_new: { ar: "تصنيف جديد", en: "New collection" },
  coll_edit: { ar: "تعديل التصنيف", en: "Edit collection" },
  coll_title: { ar: "اسم التصنيف", en: "Title" },
  coll_handle: { ar: "الرابط", en: "Handle" },
  coll_description: { ar: "الوصف", en: "Description" },
  coll_image: { ar: "صورة التصنيف", en: "Collection image" },
  coll_visibility: { ar: "الظهور", en: "Visibility" },
  coll_published: { ar: "ظاهر", en: "Published" },
  coll_hidden: { ar: "مخفي", en: "Hidden" },
  coll_type: { ar: "طريقة الإضافة", en: "How products are added" },
  coll_rule_manual: { ar: "يدوي", en: "Manual" },
  coll_rule_category: { ar: "حسب الفئة", en: "By category" },
  coll_rule_vendor: { ar: "حسب المورّد", en: "By vendor" },
  coll_rule_tag: { ar: "حسب الوسم", en: "By tag" },
  coll_rule_smart: { ar: "تلقائية (شروط)", en: "Automated" },
  coll_rule_value: { ar: "القيمة", en: "Value" },
  coll_select_all: { ar: "تحديد الكل", en: "Select all" },
  coll_deselect_all: { ar: "إلغاء التحديد", en: "Deselect all" },
  coll_selected: { ar: "محدد", en: "selected" },
  coll_products_in: { ar: "منتج في التصنيف", en: "products" },
  coll_variants: { ar: "أنواع", en: "variants" },
  coll_in_stock_short: { ar: "متاح", en: "available" },
  coll_preview: { ar: "المنتجات المطابقة", en: "Matching products" },
  coll_no_matches: { ar: "لا توجد منتجات مطابقة", en: "No products match yet" },
  coll_no_products: { ar: "لا توجد منتجات في المخزون بعد", en: "No products in inventory yet" },
  coll_order_hint: { ar: "الترتيب كما سيظهر في القالب", en: "Order shown in the theme" },
  coll_empty: { ar: "لا توجد تصنيفات بعد", en: "No collections yet" },
  coll_empty_hint: {
    ar: "أنشئ تصنيفاً واختر منتجاتك؛ سيظهر فوراً في القالب المنشور.",
    en: "Create one and pick your products — it appears in the published theme right away.",
  },
  coll_fallback_note: {
    ar: "حتى تنشئ أول تصنيف، يستخدم القالب فئات المنتجات تلقائياً.",
    en: "Until you create one, the theme falls back to product categories automatically.",
  },
  coll_migration_needed: {
    ar: "شغّل ترحيل قاعدة البيانات الخاص بالتصنيفات",
    en: "Run the collections database migration",
  },
  coll_view_in_theme: { ar: "عرض في القالب", en: "View in theme" },
  coll_kpi_total: { ar: "التصنيفات", en: "Collections" },
  coll_kpi_published: { ar: "ظاهرة", en: "Published" },
  coll_kpi_automatic: { ar: "تلقائية", en: "Automatic" },
  coll_kpi_grouped: { ar: "منتجات مصنّفة", en: "Products grouped" },

} as const;

export type DictKey = keyof typeof dict;

type Ctx = {
  lang: Lang;
  dir: "rtl" | "ltr";
  t: (k: DictKey) => string;
  toggle: () => void;
  /** Set the language outright (the storefront syncs it from `sf_locale`). */
  setLang: (l: Lang) => void;
};

const LangContext = createContext<Ctx | null>(null);

export function LangProvider({
  children,
  initialLang,
  brand,
}: {
  children: ReactNode;
  /**
   * Language resolved on the server from the storefront's `sf_locale` cookie.
   * When supplied, the very first render is already in the right language, so
   * there is no flash of the wrong one — and localStorage must not override it.
   */
  initialLang?: Lang;
  /**
   * The shop's own name (Settings → General), read on the server. t("brand")
   * gives it in both languages, so the menu and breadcrumbs name this store,
   * not a fixed one: one build serves every store on the platform.
   */
  brand?: string;
}) {
  // English is the default; Arabic is one tap away in the top bar and is
  // remembered per browser.
  const [lang, setLang] = useState<Lang>(initialLang ?? "ar");

  useEffect(() => {
    // The server already knew the language: trusting localStorage here would
    // re-introduce exactly the flash `initialLang` exists to remove.
    if (initialLang) return;
    const stored = (typeof window !== "undefined" &&
      window.localStorage.getItem("lang")) as Lang | null;
    if (stored === "ar" || stored === "en") setLang(stored);
  }, [initialLang]);

  useEffect(() => {
    const dir = lang === "ar" ? "rtl" : "ltr";
    document.documentElement.lang = lang;
    document.documentElement.dir = dir;
    window.localStorage.setItem("lang", lang);
  }, [lang]);

  const value: Ctx = {
    lang,
    dir: lang === "ar" ? "rtl" : "ltr",
    t: (k) =>
      k === "brand" && brand
        ? brand
        : k === "nav_loyalty" && brand
          ? `${brand} ${lang === "ar" ? "سوسايتي" : "Society"}`
          : dict[k][lang],
    toggle: () => setLang((l) => (l === "ar" ? "en" : "ar")),
    setLang,
  };

  return <LangContext.Provider value={value}>{children}</LangContext.Provider>;
}

export function useI18n() {
  const ctx = useContext(LangContext);
  if (!ctx) throw new Error("useI18n must be used inside <LangProvider>");
  return ctx;
}

/** Format a number as Egyptian Pounds, locale-aware. */
export function egp(amount: number, lang: Lang = "ar") {
  return new Intl.NumberFormat(lang === "ar" ? "ar-EG" : "en-EG", {
    style: "currency",
    currency: "EGP",
    maximumFractionDigits: 0,
  }).format(amount);
}

/** Prices on the customer-facing store pages. Arabic is the storefront's one
 *  Arabic price form (money-format: Western digits, ج.م after, no .00, as on
 *  the theme pages); English is egp() exactly as before. Not for the dashboard,
 *  which keeps egp(). */
export function storeEgp(amount: number, lang: Lang = "ar") {
  return lang === "ar" ? formatMoney(Math.round(Number(amount || 0) * 100), "EGP", "ar") : egp(amount, lang);
}

export function num(n: number, lang: Lang = "ar") {
  return new Intl.NumberFormat(lang === "ar" ? "ar-EG" : "en-US").format(n);
}
