"use client";

import { useEffect, useMemo, useState } from "react";
import { useI18n, num } from "@/lib/i18n";
import { PageHeader } from "@/components/page-header";
import { Card, Badge } from "@/components/ui";
import { KpiRow, StatTile } from "@/components/dashboard-ui";
import { IcBell, IcEye, IcImage, IcMobile, IcSend, IcTrash, IcX } from "@/components/icons";
import { LinkPicker, type LinkValue } from "@/components/pickers";
import { ImagePicker } from "@/components/image-picker";
import type { AppNotification } from "@/lib/app-notifications";
import {
  appsAction,
  audienceSizeAction,
  cancelNotificationAction,
  collectionsAction,
  deleteNotificationAction,
  listNotificationsAction,
  sendNotificationAction,
  type AppOption,
  type CollectionOption,
} from "./actions";

/**
 * App notifications: a message written here goes into the bell inside the
 * app, and pops up on the phone of everyone it is for who allowed pop-ups.
 *
 * The numbers are the real ones: "delivered" is installs whose bell it is in,
 * "popped up" is phones the push service accepted it for, "opened" is installs
 * that tapped it.
 */

const input =
  "h-9 w-full rounded-xl border border-line bg-surface-page px-3 text-sm text-ink outline-none transition focus:border-brand-600 focus:bg-surface";

const TITLE_MAX = 65;
const BODY_MAX = 240;

const AUDIENCES: { key: string; en: string; ar: string; hint: { en: string; ar: string } }[] = [
  { key: "all", en: "Everyone with the app", ar: "كل من لديه التطبيق", hint: { en: "Every phone the app is installed on.", ar: "كل جهاز مثبت عليه التطبيق." } },
  { key: "signed_in", en: "Signed-in customers", ar: "العملاء المسجلون", hint: { en: "Phones where a customer has signed in.", ar: "الأجهزة التي سجّل فيها عميل دخوله." } },
  { key: "buyers", en: "Customers who ordered", ar: "عملاء طلبوا من قبل", hint: { en: "Signed-in customers with at least one order.", ar: "عملاء مسجلون لديهم طلب واحد على الأقل." } },
  { key: "cart", en: "Left items in the cart", ar: "تركوا منتجات في السلة", hint: { en: "Something in the cart in the last 14 days, and no order since.", ar: "منتجات في السلة خلال آخر ١٤ يوماً دون طلب بعدها." } },
  { key: "phones", en: "Specific phone numbers", ar: "أرقام محددة", hint: { en: "Only these customers, on phones where they signed in.", ar: "هؤلاء العملاء فقط، على الأجهزة التي سجلوا فيها." } },
];

/** What a message can be judged by: events the shop already tracks, counted for
 * installs that opened it, in the 24 hours after. Keys = KEY_EVENTS in lib/app-notifications. */
const KEY_EVENT_OPTIONS: { key: string; en: string; ar: string }[] = [
  { key: "product_view", en: "Viewed a product", ar: "شاهدت منتجاً" },
  { key: "add_to_cart", en: "Added to cart", ar: "أضافت للسلة" },
  { key: "checkout_start", en: "Started checkout", ar: "بدأت الدفع" },
  { key: "order", en: "Purchased", ar: "اشترت" },
  { key: "search", en: "Searched", ar: "بحثت" },
];
const DEFAULT_KEY_EVENTS = ["add_to_cart", "order"];

/** "2026-12-14T18:30" for a datetime-local input, in the browser's own time. */
function localInput(d: Date) {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

function when(iso: string | null, ar: boolean) {
  if (!iso) return "—";
  return new Date(iso).toLocaleString(ar ? "ar-EG" : "en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
}

/** How it will look on a phone's lock screen. */
function PhonePreview({ title, body, image, ar, appName }: { title: string; body: string; image: string; ar: boolean; appName: string }) {
  // An address that does not open is said so, not shown as a broken picture:
  // a phone would not be able to show it either.
  const [broken, setBroken] = useState<string | null>(null);
  return (
    <div className="mx-auto w-full max-w-[300px] rounded-[2rem] bg-gradient-to-b from-[#3a2a20] to-[#1d1511] p-3 pt-10 shadow-lg">
      <div className="mb-6 text-center text-3xl font-light text-white/90">9:41</div>
      <div className="rounded-2xl bg-white/85 p-3 backdrop-blur" dir="auto">
        <div className="mb-1 flex items-center gap-1.5 text-[10px] font-medium uppercase tracking-wide text-black/50">
          <span className="grid h-4 w-4 place-items-center rounded bg-[#8a5a2b] text-[8px] font-bold uppercase text-white">{appName.slice(0, 1) || "A"}</span>
          {appName} · {ar ? "الآن" : "now"}
        </div>
        <div className="flex gap-2">
          <div className="min-w-0 flex-1">
            <div className="truncate text-[13px] font-semibold text-black">{title || (ar ? "العنوان" : "Title")}</div>
            <div className="line-clamp-3 text-[12px] leading-snug text-black/80">{body || (ar ? "نص الإشعار" : "Your message")}</div>
          </div>
          {image && broken !== image && (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={image} alt="" onError={() => setBroken(image)} className="h-10 w-10 shrink-0 rounded-md object-cover" />
          )}
        </div>
      </div>
      {image && broken === image && (
        <p className="mt-2 rounded-lg bg-rose-500/90 px-2 py-1.5 text-center text-[11px] text-white">
          {ar ? "تعذر فتح الصورة من هذا الرابط — لن تظهر على الهاتف." : "This image address doesn't open — it won't show on the phone."}
        </p>
      )}
    </div>
  );
}

export default function AppNotificationsPage() {
  const { lang } = useI18n();
  const ar = lang === "ar";

  // Which app: each app has its own customers, history and sends.
  const [apps, setApps] = useState<AppOption[]>([]);
  const [appId, setAppId] = useState<string | null>(null);
  const appName = apps.find((a) => a.id === appId)?.name ?? "App";
  const [list, setList] = useState<AppNotification[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [collections, setCollections] = useState<CollectionOption[]>([]);

  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [image, setImage] = useState("");
  const [link, setLink] = useState<LinkValue>({});
  const [audience, setAudience] = useState("all");
  const [phones, setPhones] = useState("");
  // When: now, or at a time (sent by the server's once-a-minute tick).
  const [later, setLater] = useState(false);
  const [sendAt, setSendAt] = useState("");
  const [keyEvents, setKeyEvents] = useState<string[]>(DEFAULT_KEY_EVENTS);
  const [label, setLabel] = useState("");
  const [size, setSize] = useState<{ installs: number; popups: number } | null>(null);
  const [sending, setSending] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [picking, setPicking] = useState(false);

  async function load(id = appId) {
    if (!id) return;
    const res = await listNotificationsAction(id);
    if (res.ok) {
      setList(res.data);
      setError(null);
    } else {
      setList([]);
      setError(res.error);
    }
  }

  useEffect(() => {
    appsAction().then((list) => {
      setApps(list);
      setAppId(list.find((a) => a.isDefault)?.id ?? list[0]?.id ?? "default");
    });
    collectionsAction().then(setCollections);
  }, []);

  // A different app is a different history.
  useEffect(() => {
    if (!appId) return;
    setList(null);
    setNotice(null);
    load(appId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [appId]);

  // Who it will reach, counted again whenever the audience changes.
  useEffect(() => {
    if (!open || !appId) return;
    let live = true;
    setSize(null);
    const t = setTimeout(async () => {
      const res = await audienceSizeAction(appId, audience, phones);
      if (live && res.ok) setSize(res.data);
    }, 350);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [open, audience, phones, appId]);

  const totals = useMemo(() => {
    const sent = (list ?? []).filter((n) => n.status === "sent");
    const delivered = sent.reduce((s, n) => s + n.recipients, 0);
    const opened = sent.reduce((s, n) => s + n.opened, 0);
    return { sent: sent.length, delivered, opened, rate: delivered ? Math.round((opened / delivered) * 100) : 0 };
  }, [list]);

  function reset() {
    setTitle("");
    setBody("");
    setImage("");
    setLink({});
    setAudience("all");
    setPhones("");
    setLater(false);
    setSendAt("");
    setKeyEvents(DEFAULT_KEY_EVENTS);
    setLabel("");
    setConfirm(false);
  }

  async function send() {
    if (!appId) return;
    setSending(true);
    setNotice(null);
    const res = await sendNotificationAction({
      appId,
      title,
      body,
      imageUrl: image,
      link,
      audience,
      phones,
      // The input is the browser's local time; the server stores the moment.
      scheduledAt: later && sendAt ? new Date(sendAt).toISOString() : "",
      keyEvents,
      analyticsLabel: label,
    });
    setSending(false);
    setConfirm(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    setError(null);
    const n = res.data;
    if (n.status === "scheduled") {
      setNotice(
        ar
          ? `تمت الجدولة: يُرسل ${when(n.scheduledAt, ar)} إلى من ينطبق عليهم الاختيار وقتها.`
          : `Scheduled: goes out ${when(n.scheduledAt, ar)} to whoever matches the audience then.`,
      );
      reset();
      setOpen(false);
      load();
      return;
    }
    setNotice(
      ar
        ? `أُرسل: وصل إلى ${num(n.recipients, lang)} جهاز، وظهر كتنبيه على ${num(n.pushed, lang)} هاتف.`
        : `Sent: delivered to ${num(n.recipients, lang)} installs, popped up on ${num(n.pushed, lang)} phones.`,
    );
    reset();
    setOpen(false);
    load();
  }

  async function cancelScheduled(n: AppNotification) {
    if (!window.confirm(ar ? "إلغاء هذا الإشعار المجدول؟ لن يُرسل." : "Cancel this scheduled notification? It won't be sent.")) return;
    const res = await cancelNotificationAction(n.id);
    if (!res.ok) setError(res.error);
    load();
  }

  async function remove(n: AppNotification) {
    if (!window.confirm(ar ? "حذف هذا الإشعار من السجل ومن جرس التطبيق عند الجميع؟" : "Delete this notification from the history and from everyone's bell?")) return;
    await deleteNotificationAction(n.id);
    load();
  }

  const errorText = (e: string) =>
    e === "migration_missing"
      ? ar
        ? "شغّلي ملفات قاعدة البيانات 0056_app_notifications.sql و0097_app_notifications_per_app.sql ثم حدّثي الصفحة."
        : "Run the database files 0056_app_notifications.sql and 0097_app_notifications_per_app.sql, then refresh this page."
      : e === "time_past"
        ? ar
          ? "اختاري وقتاً بعد دقيقة على الأقل من الآن."
          : "Choose a time at least a minute from now."
      : e === "time_too_far"
        ? ar
          ? "يمكن الجدولة حتى ٦٠ يوماً فقط."
          : "You can schedule up to 60 days ahead."
      : e === "bad_time"
        ? ar
          ? "وقت الإرسال غير صحيح."
          : "That send time isn't valid."
      : e === "bad_label"
        ? ar
          ? "تسمية التحليلات: حروف إنجليزية وأرقام و . _ - فقط، حتى ٥٠ حرفاً."
          : "Analytics label: English letters, digits and . _ - only, up to 50."
      : e === "not_scheduled"
        ? ar
          ? "فات الأوان: هذا الإشعار أُرسل أو أُلغي بالفعل."
          : "Too late: this notification has already gone out or been cancelled."
      : e === "app_not_found"
        ? ar
          ? "هذا التطبيق لم يعد موجوداً. حدّثي الصفحة واختاري التطبيق من جديد."
          : "That app no longer exists. Refresh the page and choose the app again."
      : e === "title_required"
        ? ar
          ? "اكتبي عنواناً للإشعار."
          : "Write a title for the notification."
        : e === "phones_required"
          ? ar
            ? "أضيفي رقم هاتف واحداً على الأقل."
            : "Add at least one phone number."
          : e;

  const laterOk = !later || (sendAt !== "" && new Date(sendAt).getTime() > Date.now() + 60_000);
  const canSend = title.trim().length > 0 && (audience !== "phones" || phones.trim().length > 0) && laterOk && !sending;
  const hint = AUDIENCES.find((a) => a.key === audience)?.hint;

  return (
    <>
      <PageHeader
        title={ar ? "إشعارات التطبيق" : "App notifications"}
        subtitle={ar ? "رسائل تظهر في جرس التطبيق وتنبيهات على الهاتف" : "Messages in the app's bell, and pop-ups on the phone"}
        primary={{ label: ar ? "إشعار جديد" : "New notification", onClick: () => setOpen(true), icon: <IcBell className="h-4 w-4" /> }}
      />

      {apps.length > 1 && (
        <div className="mb-4 flex flex-wrap items-center gap-2">
          <span className="text-xs font-medium text-ink-muted">{ar ? "التطبيق:" : "App:"}</span>
          <div className="inline-flex rounded-xl border border-line bg-surface p-1">
            {apps.map((a) => (
              <button
                key={a.id}
                type="button"
                disabled={sending}
                onClick={() => {
                  if (a.id === appId) return;
                  setOpen(false);
                  reset();
                  setAppId(a.id);
                }}
                className={
                  "h-8 rounded-lg px-3 text-sm font-medium capitalize transition " +
                  (a.id === appId ? "bg-brand-600 text-white shadow-sm" : "text-ink-soft hover:bg-surface-page")
                }
              >
                {a.name}
              </button>
            ))}
          </div>
          <span className="text-xs text-ink-muted">
            {ar ? `يصل الإشعار إلى عملاء ${appName} فقط.` : `Notifications reach ${appName}'s customers only.`}
          </span>
        </div>
      )}

      <div className="mb-4">
        <KpiRow cols={3}>
          <StatTile icon={IcSend} label={ar ? "إشعارات مرسلة" : "Sent"} value={num(totals.sent, lang)} accent="brand" />
          <StatTile icon={IcMobile} label={ar ? "مرات الوصول" : "Delivered"} value={num(totals.delivered, lang)} accent="sky" />
          <StatTile
            icon={IcEye}
            label={ar ? "فُتحت" : "Opened"}
            value={num(totals.opened, lang)}
            sub={totals.delivered ? `${num(totals.rate, lang)}%` : undefined}
            accent="emerald"
          />
        </KpiRow>
      </div>

      {error && <Card className="mb-4 p-4 text-sm text-rose-600">{errorText(error)}</Card>}
      {notice && <Card className="mb-4 p-4 text-sm text-emerald-700">{notice}</Card>}

      {open && (
        <Card className="mb-5 p-5">
          <div className="mb-4 flex items-center justify-between">
            <h3 className="text-sm font-semibold text-ink">{ar ? "إشعار جديد" : "New notification"}</h3>
            {!sending && (
              <button className="btn-ghost h-8 w-8 p-0" onClick={() => setOpen(false)} aria-label="Close">
                <IcX className="h-4 w-4" />
              </button>
            )}
          </div>

          <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_300px]">
            <div className="space-y-4">
              <label className="block">
                <span className="flex justify-between text-xs font-semibold uppercase tracking-wide text-ink-soft">
                  {ar ? "العنوان" : "Title"}
                  <span className="font-normal normal-case">{title.length}/{TITLE_MAX}</span>
                </span>
                <input
                  className={`${input} mt-1.5`}
                  maxLength={TITLE_MAX}
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder={ar ? "مثلاً: خصم ٢٠٪ على الحقائب اليوم فقط" : "e.g. 20% off bags, today only"}
                  dir="auto"
                />
              </label>

              <label className="block">
                <span className="flex justify-between text-xs font-semibold uppercase tracking-wide text-ink-soft">
                  {ar ? "النص" : "Message"}
                  <span className="font-normal normal-case">{body.length}/{BODY_MAX}</span>
                </span>
                <textarea
                  className={`${input} mt-1.5 h-24 resize-none py-2`}
                  maxLength={BODY_MAX}
                  value={body}
                  onChange={(e) => setBody(e.target.value)}
                  placeholder={ar ? "اكتبي الرسالة كما ستظهر لها" : "Write it as she'll read it"}
                  dir="auto"
                />
              </label>

              <div>
                <span className="text-xs font-semibold uppercase tracking-wide text-ink-soft">{ar ? "صورة (اختياري)" : "Image (optional)"}</span>
                <div className="mt-1.5 flex items-center gap-2">
                  {image && (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={image} alt="" className="h-14 w-14 shrink-0 rounded-lg border border-line object-cover" />
                  )}
                  <button className="btn-outline h-9 gap-1.5 px-3 text-sm" onClick={() => setPicking(true)}>
                    <IcImage className="h-4 w-4" />
                    {image ? (ar ? "تغيير الصورة" : "Change image") : ar ? "اختاري من الملفات" : "Choose from Files"}
                  </button>
                  {image && (
                    <button className="btn-ghost h-9 w-9 p-0" onClick={() => setImage("")} aria-label="Remove image">
                      <IcX className="h-4 w-4" />
                    </button>
                  )}
                </div>
                {picking && (
                  <ImagePicker
                    libraryOnly
                    value={image}
                    onChange={setImage}
                    onClose={() => setPicking(false)}
                    ar={ar}
                    title={ar ? "صورة الإشعار" : "Notification image"}
                  />
                )}
              </div>

              <div>
                <span className="text-xs font-semibold uppercase tracking-wide text-ink-soft">{ar ? "اللمس يفتح" : "A tap opens"}</span>
                <div className="mt-1.5">
                  <LinkPicker value={link} onChange={setLink} collections={collections} input={input} ar={ar} />
                </div>
                <span className="mt-1 block text-xs text-ink-soft">
                  {ar ? "بدون اختيار، يفتح التطبيق على جرس الإشعارات." : "With nothing chosen, the app opens on the notifications bell."}
                </span>
              </div>

              <div>
                <span className="text-xs font-semibold uppercase tracking-wide text-ink-soft">{ar ? "إلى" : "Send to"}</span>
                <div className="mt-1.5 flex flex-wrap gap-2">
                  {AUDIENCES.map((a) => (
                    <button
                      key={a.key}
                      onClick={() => setAudience(a.key)}
                      className={`rounded-full border px-3 py-1.5 text-xs font-medium transition ${
                        audience === a.key ? "border-brand-600 bg-brand-50 text-brand-700" : "border-line text-ink-muted hover:text-ink"
                      }`}
                    >
                      {ar ? a.ar : a.en}
                    </button>
                  ))}
                </div>
                {hint && <span className="mt-1.5 block text-xs text-ink-soft">{ar ? hint.ar : hint.en}</span>}
                {audience === "phones" && (
                  <textarea
                    className={`${input} mt-2 h-24 resize-none py-2 font-mono`}
                    value={phones}
                    onChange={(e) => setPhones(e.target.value)}
                    placeholder={ar ? "رقم في كل سطر\n01xxxxxxxxx" : "One number per line\n01xxxxxxxxx"}
                  />
                )}
                <div className="mt-2 text-sm text-ink">
                  {size === null ? (
                    <span className="text-ink-soft">{ar ? "جارٍ الحساب…" : "Counting…"}</span>
                  ) : (
                    <>
                      {ar ? "يصل إلى " : "Reaches "}
                      <b>{num(size.installs, lang)}</b>
                      {ar ? " جهاز، ويظهر كتنبيه على " : " installs, and pops up on "}
                      <b>{num(size.popups, lang)}</b>
                      {ar ? " هاتف سمح بالتنبيهات." : " phones that allowed notifications."}
                    </>
                  )}
                </div>
              </div>

              <div>
                <span className="text-xs font-semibold uppercase tracking-wide text-ink-soft">{ar ? "متى" : "When"}</span>
                <div className="mt-1.5 flex flex-wrap items-center gap-2">
                  {[
                    { k: false, en: "Send now", ar: "الآن" },
                    { k: true, en: "Schedule", ar: "جدولة" },
                  ].map((o) => (
                    <button
                      key={String(o.k)}
                      onClick={() => {
                        setLater(o.k);
                        setConfirm(false);
                        if (o.k && !sendAt) setSendAt(localInput(new Date(Date.now() + 60 * 60_000)));
                      }}
                      className={`rounded-full border px-3 py-1.5 text-xs font-medium transition ${
                        later === o.k ? "border-brand-600 bg-brand-50 text-brand-700" : "border-line text-ink-muted hover:text-ink"
                      }`}
                    >
                      {ar ? o.ar : o.en}
                    </button>
                  ))}
                  {later && (
                    <input
                      type="datetime-local"
                      className={`${input} w-auto`}
                      value={sendAt}
                      min={localInput(new Date(Date.now() + 2 * 60_000))}
                      onChange={(e) => {
                        setSendAt(e.target.value);
                        setConfirm(false);
                      }}
                    />
                  )}
                </div>
                {later && (
                  <span className="mt-1.5 block text-xs text-ink-soft">
                    {laterOk
                      ? ar
                        ? "يُرسل في هذا الوقت (بتوقيت جهازك) إلى من ينطبق عليهم الاختيار وقتها. يمكنك إلغاؤه قبل ذلك."
                        : "Goes out at this time (your device's time) to whoever matches the audience then. You can cancel it before."
                      : ar
                        ? "اختاري وقتاً بعد دقيقتين على الأقل من الآن."
                        : "Choose a time at least two minutes from now."}
                  </span>
                )}
              </div>

              <div>
                <span className="text-xs font-semibold uppercase tracking-wide text-ink-soft">
                  {ar ? "الأحداث المهمة (اختياري)" : "Key events (optional)"}
                </span>
                <div className="mt-1.5 flex flex-wrap gap-2">
                  {KEY_EVENT_OPTIONS.map((o) => {
                    const on = keyEvents.includes(o.key);
                    return (
                      <button
                        key={o.key}
                        onClick={() => setKeyEvents((k) => (on ? k.filter((x) => x !== o.key) : [...k, o.key]))}
                        className={`rounded-full border px-3 py-1.5 text-xs font-medium transition ${
                          on ? "border-brand-600 bg-brand-50 text-brand-700" : "border-line text-ink-muted hover:text-ink"
                        }`}
                      >
                        {on ? "✓ " : ""}
                        {ar ? o.ar : o.en}
                      </button>
                    );
                  })}
                </div>
                <span className="mt-1.5 block text-xs text-ink-soft">
                  {ar
                    ? "تُحسب لمن فتح الإشعار، خلال ٢٤ ساعة بعد فتحه. تظهر النتائج في السجل بالأسفل."
                    : "Counted for people who open the notification, in the 24 hours after opening it. Results show in the history below."}
                </span>
              </div>

              <label className="block">
                <span className="text-xs font-semibold uppercase tracking-wide text-ink-soft">
                  {ar ? "تسمية التحليلات (اختياري)" : "Analytics label (optional)"}
                </span>
                <input
                  className={`${input} mt-1.5`}
                  maxLength={50}
                  value={label}
                  onChange={(e) => setLabel(e.target.value)}
                  placeholder={ar ? "مثلاً: ramadan_sale" : "e.g. ramadan_sale"}
                  dir="ltr"
                />
                <span className="mt-1 block text-xs text-ink-soft">
                  {ar ? "تجمع هذا الإرسال في تقارير Firebase." : "Groups this send in Firebase's own reports."}
                </span>
              </label>

              {confirm ? (
                <div className="flex flex-wrap items-center gap-2 rounded-xl bg-amber-50 p-3 text-sm text-amber-900">
                  <span className="flex-1">
                    {later
                      ? ar
                        ? `سيُرسل ${when(sendAt ? new Date(sendAt).toISOString() : null, ar)}. جدولة؟`
                        : `This goes out ${when(sendAt ? new Date(sendAt).toISOString() : null, ar)}. Schedule it?`
                      : ar
                        ? `سيُرسل الآن إلى ${num(size?.installs ?? 0, lang)} جهاز ولا يمكن التراجع. متأكدة؟`
                        : `This goes out now to ${num(size?.installs ?? 0, lang)} installs and can't be unsent. Send it?`}
                  </span>
                  <button className="btn-primary h-9 px-4" disabled={sending} onClick={send}>
                    {sending
                      ? ar
                        ? "جارٍ الحفظ…"
                        : "Saving…"
                      : later
                        ? ar
                          ? "نعم، جدولي"
                          : "Yes, schedule"
                        : ar
                          ? "نعم، أرسلي"
                          : "Yes, send"}
                  </button>
                  {!sending && (
                    <button className="btn-ghost h-9 px-3" onClick={() => setConfirm(false)}>
                      {ar ? "إلغاء" : "Cancel"}
                    </button>
                  )}
                </div>
              ) : (
                <button
                  className="btn-primary h-10 gap-2 px-5"
                  // A scheduled message is for whoever matches then, so it may be set while nobody does yet.
                  disabled={!canSend || (!later && !size?.installs)}
                  onClick={() => setConfirm(true)}
                >
                  <IcSend className="h-4 w-4" /> {later ? (ar ? "جدولة" : "Schedule") : ar ? "إرسال" : "Send"}
                </button>
              )}
            </div>

            <div>
              <span className="mb-2 block text-xs font-semibold uppercase tracking-wide text-ink-soft">{ar ? "معاينة" : "Preview"}</span>
              <PhonePreview title={title} body={body} image={image} ar={ar} appName={appName} />
            </div>
          </div>
        </Card>
      )}

      {list === null ? (
        <Card className="p-10 text-center text-sm text-ink-soft">{ar ? "جارٍ التحميل…" : "Loading…"}</Card>
      ) : list.length === 0 ? (
        <Card className="p-10 text-center text-sm text-ink-soft">
          {ar ? "لم تُرسلي إشعارات بعد." : "No notifications sent yet."}
        </Card>
      ) : (
        <Card className="overflow-x-auto">
          <table className="w-full min-w-[900px] text-sm">
            <thead>
              <tr className="border-b border-line text-start text-xs uppercase tracking-wide text-ink-soft">
                <th className="px-4 py-3 text-start font-semibold">{ar ? "الإشعار" : "Notification"}</th>
                <th className="px-4 py-3 text-start font-semibold">{ar ? "إلى" : "To"}</th>
                <th className="px-4 py-3 text-end font-semibold">{ar ? "وصل" : "Delivered"}</th>
                <th className="px-4 py-3 text-end font-semibold">{ar ? "تنبيه" : "Popped up"}</th>
                <th className="px-4 py-3 text-end font-semibold">{ar ? "فُتح" : "Opened"}</th>
                <th className="px-4 py-3 text-start font-semibold">{ar ? "الأحداث المهمة" : "Key events"}</th>
                <th className="px-4 py-3 text-start font-semibold">{ar ? "أُرسل" : "Sent"}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {list.map((n) => {
                const aud = AUDIENCES.find((a) => a.key === n.audience);
                return (
                  <tr key={n.id} className="border-b border-line last:border-0">
                    <td className="max-w-[320px] px-4 py-3">
                      <div className="flex items-center gap-3">
                        {n.imageUrl && (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img src={n.imageUrl} alt="" className="h-9 w-9 shrink-0 rounded-md object-cover" />
                        )}
                        <div className="min-w-0" dir="auto">
                          <div className="truncate font-medium text-ink">{n.title}</div>
                          <div className="truncate text-xs text-ink-soft">{n.body}</div>
                        </div>
                      </div>
                    </td>
                    <td className="px-4 py-3 text-ink-muted">
                      {aud ? (ar ? aud.ar : aud.en) : n.audience}
                      {n.audience === "phones" ? ` (${num(n.audiencePhones.length, lang)})` : ""}
                    </td>
                    <td className="px-4 py-3 text-end tabular-nums">{num(n.recipients, lang)}</td>
                    <td className="px-4 py-3 text-end tabular-nums" title={n.error ?? undefined}>
                      {num(n.pushed, lang)}
                      {n.pushFailed > 0 && <span className="ms-1 text-xs text-rose-500">(−{num(n.pushFailed, lang)})</span>}
                    </td>
                    <td className="px-4 py-3 text-end tabular-nums">
                      {num(n.opened, lang)}
                      {n.recipients > 0 && <span className="ms-1 text-xs text-ink-soft">{num(Math.round((n.opened / n.recipients) * 100), lang)}%</span>}
                    </td>
                    <td className="px-4 py-3 text-xs">
                      {n.status !== "sent" || n.keyEvents.length === 0 ? (
                        <span className="text-ink-soft">—</span>
                      ) : (
                        <div className="space-y-0.5">
                          {n.keyEvents.map((k) => {
                            const o = KEY_EVENT_OPTIONS.find((x) => x.key === k);
                            const r = n.results[k as keyof typeof n.results];
                            return (
                              <div key={k} className="flex items-baseline gap-1.5 whitespace-nowrap">
                                <span className="text-ink-muted">{o ? (ar ? o.ar : o.en) : k}:</span>
                                <b className="tabular-nums text-ink">{num(r?.times ?? 0, lang)}</b>
                                {(r?.installs ?? 0) > 0 && (
                                  <span className="tabular-nums text-ink-soft">
                                    {ar
                                      ? `(${num(r!.installs, lang)} ${r!.installs === 1 ? "شخص" : "أشخاص"})`
                                      : `(${num(r!.installs, lang)} ${r!.installs === 1 ? "person" : "people"})`}
                                  </span>
                                )}
                                {k === "order" && (r?.revenue ?? 0) > 0 && (
                                  <span className="tabular-nums text-emerald-700">· {num(Math.round(r!.revenue), lang)} {ar ? "ج.م" : "EGP"}</span>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </td>
                    <td className="px-4 py-3 text-ink-muted">
                      {n.status === "sent" ? (
                        when(n.sentAt, ar)
                      ) : n.status === "failed" ? (
                        <Badge className="bg-rose-50 text-rose-700">{ar ? "فشل" : "Failed"}</Badge>
                      ) : n.status === "scheduled" ? (
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Badge className="bg-sky-50 text-sky-700">
                            {ar ? "مجدول" : "Scheduled"} · {when(n.scheduledAt, ar)}
                          </Badge>
                          <button className="text-xs font-medium text-rose-600 hover:underline" onClick={() => cancelScheduled(n)}>
                            {ar ? "إلغاء" : "Cancel"}
                          </button>
                        </div>
                      ) : n.status === "cancelled" ? (
                        <Badge className="bg-surface-page text-ink-soft">{ar ? "أُلغي" : "Cancelled"}</Badge>
                      ) : (
                        <Badge className="bg-amber-50 text-amber-700">{ar ? "جارٍ الإرسال" : "Sending"}</Badge>
                      )}
                    </td>
                    <td className="px-2 py-3 text-end">
                      <button className="btn-ghost h-8 w-8 p-0 text-rose-600" onClick={() => remove(n)} aria-label="Delete">
                        <IcTrash className="h-4 w-4" />
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </Card>
      )}
    </>
  );
}
