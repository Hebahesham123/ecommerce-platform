"use client";

import { formatMoney } from "@/lib/money-format";
import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCart, type CartItem } from "../cart";
import {
  sendOtp, verifyOtp, placeOrder, getCustomer, previewCoupon, previewAutomaticDiscounts,
  type CustomerProfile, type CouponPreview, type AutomaticPreview,
} from "../actions";
import { getMyLoyalty, redeemMyReward } from "../loyalty-actions";
import { giftCardBalance } from "../gift-card-actions";
import { checkoutRewards, nextReward, type CheckoutReward } from "@/lib/loyalty/checkout";
import type { LoyaltySummary } from "@/lib/loyalty/types";
import { say, type Copy } from "@/lib/page-copy";
import { payName, payNote, type PaymentMethod } from "@/lib/payments";
import { normalizePhone } from "@/lib/phone";
import { track } from "@/lib/shopper-client";
import { STOREFRONT_HOME } from "@/lib/storefront";
import { metaTrack, metaContents } from "@/lib/meta-client";


const GOVERNORATES = [
  "القاهرة", "الجيزة", "الإسكندرية", "القليوبية", "الدقهلية", "الشرقية",
  "المنوفية", "الغربية", "كفر الشيخ", "البحيرة", "دمياط", "بورسعيد",
  "الإسماعيلية", "السويس", "الفيوم", "بني سويف", "المنيا", "أسيوط",
  "سوهاج", "قنا", "الأقصر", "أسوان", "مطروح", "شمال سيناء", "جنوب سيناء",
  "الوادي الجديد", "البحر الأحمر",
];

type Step = "idle" | "channel" | "sending" | "code_sent" | "verified";
type Channel = "whatsapp" | "sms";

/** Checkout prices. English always carries 2 decimals (E£23,000.00), like
 *  Shopify's; Arabic is the storefront's Arabic form (money-format: Western
 *  digits, ج.م after, no .00), the same as on the theme pages. */
function money(n: number, ar: boolean) {
  if (ar) return formatMoney(Math.round(Number(n || 0) * 100), "EGP", "ar");
  const v = new Intl.NumberFormat("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(n);
  return `E£${v}`;
}

// Remember verified numbers on this device so we never ask for the code again.
const digitsOf = (p: string) => p.replace(/\D/g, "");
function loadVerified(): Set<string> {
  try { return new Set(JSON.parse(localStorage.getItem("bb_verified_phones") || "[]")); } catch { return new Set(); }
}
function rememberVerified(p: string) {
  try { const s = loadVerified(); s.add(digitsOf(p)); localStorage.setItem("bb_verified_phones", JSON.stringify([...s])); } catch {}
}
function isLocallyVerified(p: string) {
  try { return digitsOf(p).length >= 10 && loadVerified().has(digitsOf(p)); } catch { return false; }
}

/* ---------------------------------- icons --------------------------------- */

const IcBag = (p: { className?: string }) => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" {...p}>
    <path d="M6 8h12l-1 12H7L6 8Z" />
    <path d="M9 8V6a3 3 0 0 1 6 0v2" />
  </svg>
);
const IcChevron = (p: { className?: string }) => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" {...p}>
    <path d="m6 9 6 6 6-6" />
  </svg>
);
const IcHelp = (p: { className?: string }) => (
  <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.4" {...p}>
    <circle cx="10" cy="10" r="7.25" />
    <path d="M8.2 7.9a1.85 1.85 0 1 1 2.3 1.9c-.4.13-.5.4-.5.8v.5" strokeLinecap="round" />
    <circle cx="10" cy="13.6" r=".75" fill="currentColor" stroke="none" />
  </svg>
);
const IcTag = (p: { className?: string }) => (
  <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" {...p}>
    <path d="M10.6 2.5H16a1.5 1.5 0 0 1 1.5 1.5v5.4a1.5 1.5 0 0 1-.44 1.06l-6 6a1.5 1.5 0 0 1-2.12 0l-5.4-5.4a1.5 1.5 0 0 1 0-2.12l6-6a1.5 1.5 0 0 1 1.06-.44Z" />
    <circle cx="13.4" cy="6.6" r="1.1" />
  </svg>
);
const IcGift = (p: { className?: string }) => (
  <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" {...p}>
    <path d="M3 8.6h14v7.4a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 3 16Z" />
    <path d="M2.2 5.9h15.6v2.7H2.2zM10 5.9v11.6" />
    <path d="M10 5.9S9.2 2.5 7 2.5a1.7 1.7 0 0 0 0 3.4Zm0 0s.8-3.4 3-3.4a1.7 1.7 0 0 1 0 3.4Z" />
  </svg>
);
const IcCash = (p: { className?: string }) => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" {...p}>
    <rect x="2.75" y="6.25" width="18.5" height="11.5" rx="2" />
    <circle cx="12" cy="12" r="2.6" />
    <path d="M6 9.5h.01M18 14.5h.01" strokeLinecap="round" />
  </svg>
);

/* --------------------------------- fields --------------------------------- */

function Field({
  label, value, onChange, type = "text", dir, inputMode, help = false, onBlur,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  type?: string;
  dir?: "ltr" | "rtl";
  inputMode?: "text" | "tel" | "numeric" | "email";
  help?: boolean;
  onBlur?: () => void;
}) {
  return (
    <div className="co-field">
      <input
        type={type}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onBlur={onBlur}
        placeholder=" "
        dir={dir}
        inputMode={inputMode}
        className={help ? "pe-11" : undefined}
      />
      <label>{label}</label>
      {help && <span className="co-affix"><IcHelp className="h-5 w-5" /></span>}
    </div>
  );
}

function SelectField({
  label, value, onChange, disabled, children,
}: {
  label: string;
  value: string;
  onChange?: (v: string) => void;
  disabled?: boolean;
  children: React.ReactNode;
}) {
  return (
    <div className="co-field">
      <select value={value} disabled={disabled} onChange={(e) => onChange?.(e.target.value)}>
        {children}
      </select>
      <label>{label}</label>
      <span className="co-affix"><IcChevron className="h-4 w-4" /></span>
    </div>
  );
}

function Check({ checked, onChange, children }: { checked: boolean; onChange: (v: boolean) => void; children: React.ReactNode }) {
  return (
    <label className="co-check">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span>{children}</span>
    </label>
  );
}

/* -------------------------------- policies -------------------------------- */

/** A store policy as the checkout shows it (shop-policies' drop, cleaned HTML). */
export type CheckoutPolicy = { handle: string; title: string; body: string };

/** One policy over the checkout, as Shopify opens them: Escape or ✕ closes it. */
function PolicyModal({ policy, ar, onClose }: { policy: CheckoutPolicy; ar: boolean; onClose: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" onClick={onClose} role="dialog" aria-modal="true" aria-label={policy.title}>
      <div className="flex max-h-[85vh] w-full max-w-2xl flex-col rounded-[10px] bg-white shadow-xl" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between border-b border-[var(--co-line-soft)] px-6 py-4">
          <h3 className="text-[17px] font-semibold text-[var(--co-text)]">{policy.title}</h3>
          <button type="button" onClick={onClose} aria-label={ar ? "إغلاق" : "Close"} className="text-lg text-[var(--co-muted)] hover:text-[var(--co-text)]">
            ✕
          </button>
        </div>
        <div
          className="co-policy overflow-y-auto px-6 py-5 text-[14px] leading-relaxed text-[var(--co-text)] [&_a]:underline [&_h2]:mt-4 [&_h2]:text-[15px] [&_h2]:font-semibold [&_h3]:mt-3 [&_h3]:font-semibold [&_li]:ms-5 [&_ol]:list-decimal [&_p]:my-2 [&_ul]:list-disc"
          // Cleaned on the server (shop-policies-server cleanPolicyHtml) when saved and when read.
          dangerouslySetInnerHTML={{ __html: policy.body }}
        />
      </div>
    </div>
  );
}

/* ---------------------------------- page ---------------------------------- */

/** The signed-in shopper, resolved server-side from the session cookie. */
export type CheckoutIdentity = { phone: string; profile: CustomerProfile | null };

export default function CheckoutClient({
  initialItems,
  identity = null,
  copy = {},
  methods = [],
  loyalty = null,
  lang = "en",
  policies = [],
  shopName = "",
}: {
  initialItems: CartItem[];
  identity?: CheckoutIdentity | null;
  /** The merchant's wording for this page, from the Pages screen. */
  copy?: Copy;
  /** What the shop accepts, from the Payments settings. */
  methods?: PaymentMethod[];
  /** The signed-in shopper's Society standing, so her gifts are offered here. */
  loyalty?: LoyaltySummary | null;
  /** The storefront's language (sf_locale, as the store resolves it): checkout follows it, as on Shopify. */
  lang?: "ar" | "en";
  /** The store's filled policies in that language, for the footer. */
  policies?: CheckoutPolicy[];
  /** The store's name in that language (Settings > General, translated in Translate & Adapt). */
  shopName?: string;
}) {
  // The shopper's storefront language: Arabic is right-to-left, with the
  // payment methods' Arabic names (payName / payNote).
  const ar = lang === "ar";
  const dir = ar ? "rtl" : "ltr";
  const [policyOpen, setPolicyOpen] = useState<CheckoutPolicy | null>(null);
  const router = useRouter();
  const { items: cartItems, clear, seed, hydrated } = useCart();

  // Two carts can reach this page, and they are stored in different places:
  // the theme storefront at /shop keeps its lines in the sf_cart cookie
  // (resolved server-side into `initialItems`), while the React storefront at
  // /store keeps its own in localStorage. They never sync.
  //
  // The handoff has to win. A browser that once visited /store can hold a
  // months-old localStorage basket, and letting it outrank the cookie meant a
  // shopper who filled a cart on /shop was shown — and charged for — whatever
  // that old basket happened to contain, no matter what they had just added.
  // The cookie is only populated by the cart the shopper is looking at now,
  // and it is cleared once an order is placed, so a non-empty handoff is
  // always the more recent intent.
  const items = initialItems.length > 0 ? initialItems : cartItems;
  const subtotal = items.reduce((sum, i) => sum + i.price * i.quantity, 0);

  // Adopt the handed-off lines into the local cart so the summary, the order
  // submitted below and anything read back later all agree. This overwrites a
  // stale localStorage basket on purpose: it is exactly the basket that must
  // not survive the handoff.
  useEffect(() => {
    if (hydrated && initialItems.length > 0) seed(initialItems);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hydrated]);

  // She got as far as the till: the step an abandoned basket is measured from.
  const reachedTill = useRef(false);
  useEffect(() => {
    if (!hydrated || reachedTill.current || !items.length) return;
    reachedTill.current = true;
    track("checkout_start", { value: subtotal, quantity: items.reduce((n, i) => n + i.quantity, 0) });
    metaTrack("InitiateCheckout", metaContents(items.map((i) => ({ sku: i.sku, itemId: i.itemId, price: i.price, quantity: i.quantity }))));
  }, [hydrated, items, subtotal]);

  // Keep checkout static on mobile: no pinch-zoom, and no iOS auto-zoom when a
  // field is focused. Scoped to this page - restored on unmount.
  useEffect(() => {
    const meta = document.querySelector('meta[name="viewport"]') as HTMLMetaElement | null;
    const prev = meta?.getAttribute("content") ?? null;
    const created = !meta;
    const el = meta ?? document.createElement("meta");
    el.setAttribute("name", "viewport");
    el.setAttribute(
      "content",
      "width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no",
    );
    if (created) document.head.appendChild(el);
    // iOS ignores user-scalable on focus unless the field is >= 16px.
    const style = document.createElement("style");
    style.textContent =
      "@media (max-width:640px){.bb-checkout input,.bb-checkout select,.bb-checkout textarea{font-size:16px!important}}";
    document.head.appendChild(style);
    return () => {
      style.remove();
      if (created) el.remove();
      else if (prev != null) el.setAttribute("content", prev);
    };
  }, []);

  // A signed-in shopper's details are known before the first paint, so the form
  // opens filled in rather than empty.
  const known = identity?.profile ?? null;
  const knownName = (known?.name ?? "").trim().split(/\s+/).filter(Boolean);

  const [firstName, setFirstName] = useState(knownName[0] ?? "");
  const [lastName, setLastName] = useState(knownName.slice(1).join(" "));
  const [email, setEmail] = useState(known?.email ?? "");
  const [phone, setPhone] = useState(identity?.phone ?? "");
  const [gov, setGov] = useState(known?.governorate ?? "");
  const [city, setCity] = useState(known?.city ?? "");
  const [address, setAddress] = useState(known?.address ?? "");
  const [postal, setPostal] = useState("");
  const [saveInfo, setSaveInfo] = useState(true);
  const [emailOptIn, setEmailOptIn] = useState(false);
  const [smsOptIn, setSmsOptIn] = useState(false);
  const [billingSame, setBillingSame] = useState(true);
  // What the shop accepts. Cash first if it is offered, because it is the one
  // that needs nothing arranged afterwards.
  const pay = methods.length ? methods : [];
  const [method, setMethod] = useState<string>("");
  useEffect(() => {
    if (!pay.length) return;
    if (pay.some((m) => m.id === method)) return;
    setMethod((pay.find((m) => m.kind === "cod") ?? pay[0]).id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [methods]);

  // Signed in IS verified — the session was only issued to a shopper we had
  // already recognised, so asking for a code again would be asking twice.
  const [step, setStep] = useState<Step>(identity ? "verified" : "idle");
  const [channel, setChannel] = useState<Channel>("whatsapp");
  const [code, setCode] = useState("");
  const [placing, setPlacing] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const [couponInput, setCouponInput] = useState("");
  const [appliedCoupon, setAppliedCoupon] = useState<string | null>(null);
  /**
   * A gift card is NOT a discount: it does not change what the order costs,
   * it pays part of it. So it is kept apart from the coupon and shown under
   * the total as money already covered, which is also how it is recorded —
   * as a payment, not a price change.
   */
  const [giftCard, setGiftCard] = useState<{ code: string; last4: string; remaining: number } | null>(null);
  const [couponErr, setCouponErr] = useState<string | null>(null);
  // What the server said this code is worth. Pricing lives there because it
  // reads the merchant's discounts table, so the amount is fetched, not derived.
  const [couponAmount, setCouponAmount] = useState(0);
  const [couponBusy, setCouponBusy] = useState(false);
  /** What the applied code brought with it, named, for the summary. */
  const [couponApplied, setCouponApplied] = useState<AutomaticPreview["applied"]>([]);
  /**
   * The store's automatic discounts on this cart with no code typed. Shopify
   * shows them as soon as the cart qualifies; the server prices them again
   * when the order is placed, so this is only what to expect.
   */
  const [auto, setAuto] = useState<AutomaticPreview>({ amount: 0, freeShipping: false, applied: [] });
  const [discountOpen, setDiscountOpen] = useState(false);

  const [giftBusy, setGiftBusy] = useState<string | null>(null);
  const [giftErr, setGiftErr] = useState<string | null>(null);
  const [welcomeName, setWelcomeName] = useState<string | null>(known?.name ?? null);
  const [profileBirthday, setProfileBirthday] = useState<string | null>(known?.birthday ?? null);

  // The order summary is collapsed on mobile (Shopify's "Order summary ⌄" bar).
  const [summaryOpen, setSummaryOpen] = useState(false);

  const shipping = 0;
  const phoneOk = phone.replace(/[^\d]/g, "").length >= 10;
  const emailOk = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());
  const discount = appliedCoupon ? Math.min(couponAmount, subtotal) : Math.min(auto.amount, subtotal);
  const discountNames = (appliedCoupon ? couponApplied : auto.applied).map((a) => a.label).filter(Boolean);
  const total = Math.max(0, subtotal - discount + shipping);

  // What the card will cover, and what is left to pay. The card is a payment,
  // so the total is untouched: showing it as a discount would misstate what
  // the order cost, on the invoice and in every report. The real amount is
  // decided again on the server under a lock - this is what to expect, not
  // what will happen.
  const giftCardCovers = giftCard ? Math.min(giftCard.remaining, total) : 0;
  const dueNow = Math.max(0, total - giftCardCovers);
  const itemCount = items.reduce((s, i) => s + i.quantity, 0);

  // The gifts she can spend on this order. A reward she already redeemed only
  // needs applying; one she can afford is redeemed and applied in a single tap,
  // which is the whole point - nobody should have to leave a checkout to
  // collect something they have already earned.
  //
  // The server could only look her up if she arrived already signed in. Proving
  // her number here IS signing in - verifyOtp issues the session - so once she
  // has, her standing is asked for again rather than waiting for a page she is
  // never going to reload.
  const [standing, setStanding] = useState<LoyaltySummary | null>(loyalty);
  useEffect(() => {
    if (standing || step !== "verified") return;
    let alive = true;
    getMyLoyalty().then((r) => {
      if (alive && r.ok) setStanding(r.data);
    });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step]);

  const gifts = useMemo(() => checkoutRewards(standing, ar, shipping), [standing, ar, shipping]);
  // What she is closest to, when none of them is hers yet.
  const soon = useMemo(() => nextReward(standing, ar, shipping), [standing, ar, shipping]);

  function applyProfile(p: CustomerProfile) {
    if (p.name) {
      const parts = p.name.trim().split(/\s+/);
      setFirstName((v) => v || parts[0] || "");
      setLastName((v) => v || parts.slice(1).join(" ") || "");
    }
    setEmail((v) => v || p.email || "");
    setGov((v) => v || p.governorate || "");
    setCity((v) => v || p.city || "");
    setAddress((v) => v || p.address || "");
    setWelcomeName(p.name);
    setProfileBirthday(p.birthday);
  }

  useEffect(() => {
    let cancelled = false;
    const t = setTimeout(async () => {
      try {
        const res = await previewAutomaticDiscounts(items, phone);
        if (!cancelled) setAuto(res);
      } catch {
        /* a preview that fails shows no automatic discount; the order is priced on the server */
      }
    }, 300);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [JSON.stringify(items.map((i) => [i.itemId, i.quantity])), phone]);

  useEffect(() => {
    if (!appliedCoupon) return;
    let cancelled = false;
    (async () => {
      const res = await previewCoupon(appliedCoupon, items, phone);
      if (cancelled) return;
      if (res.ok) {
        setCouponAmount(res.amount);
    setCouponApplied(res.applied ?? []);
        setCouponApplied(res.applied ?? []);
        setCouponErr(null);
      } else {
        clearCoupon();
        setCouponErr(couponMessage(res));
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [subtotal]);

  /** True while the phone field still holds the number we're signed in as. */
  const isSessionPhone = (v: string) =>
    Boolean(identity) && normalizePhone(v) === normalizePhone(identity!.phone);

  async function recognizePhone() {
    if (!phoneOk || step !== "idle") return;
    // Already verified on this device → mark verified immediately, no code.
    if (isLocallyVerified(phone)) setStep("verified");
    const res = await getCustomer(phone);
    if (res.ok && res.data.verified) {
      setStep("verified");
      rememberVerified(phone);
      if (res.data.profile) applyProfile(res.data.profile);
    }
  }

  function couponMessage(res: Extract<CouponPreview, { ok: false }>): string {
    switch (res.reason) {
      case "min_amount":
        return res.requiredAmount != null
          ? ar
            ? `الحد الأدنى ${money(res.requiredAmount, ar)}`
            : `Spend ${money(res.requiredAmount, ar)} to use this code`
          : ar ? "لم يتحقق الحد الأدنى" : "Minimum not met";
      case "min_quantity":
        return ar
          ? `يلزم إضافة ${res.requiredQuantity ?? 2} قطع على الأقل`
          : `Add at least ${res.requiredQuantity ?? 2} items to use this code`;
      case "expired":
        return ar ? "انتهت صلاحية هذا الكود" : "This code has expired";
      case "not_started":
        return ar ? "لم يبدأ هذا العرض بعد" : "This code isn't active yet";
      case "usage_limit":
        return ar ? "تم استخدام هذا الكود بالكامل" : "This code has been fully used";
      case "already_used":
        return ar ? "سبق استخدام هذا الكود" : "You've already used this code";
      case "no_matching_items":
        return ar
          ? "لا ينطبق هذا الكود على منتجات سلتك"
          : "This code doesn't apply to anything in your cart";
      case "not_eligible":
        return ar ? "هذا الكود غير متاح لهذا الطلب" : "This code isn't available on this order";
      case "empty":
        return ar ? "يُرجى إدخال كود الخصم" : "Enter a code";
      default:
        return ar ? "كود غير صالح" : "Enter a valid discount code or gift card";
    }
  }

  function clearCoupon() {
    setAppliedCoupon(null);
    setCouponAmount(0);
    setCouponApplied([]);
  }

  /** Price a code against this basket and apply it. Returns why, if it fails. */
  async function applyCode(c: string): Promise<string | null> {
    setCouponBusy(true);
    const res = await previewCoupon(c, items, phone);

    // The field says "discount code or gift card", so it has to mean it. A
    // code that is not a discount is tried as a card before the shopper is
    // told it is wrong — one extra request, and only when the first answer
    // was no.
    if (!res.ok) {
      const card = await giftCardBalance(c);
      setCouponBusy(false);
      if (card.ok && card.data.status === "active") {
        clearCoupon();
        setGiftCard({ code: c, last4: card.data.last4, remaining: card.data.remaining });
        setCouponInput("");
        setCouponErr(null);
        return null;
      }
      if (card.ok) {
        // A real card with nothing usable on it. Say which, rather than
        // "invalid code", because the shopper is holding something real.
        clearCoupon();
        return card.data.status === "spent"
          ? ar ? "بطاقة الهدايا هذه مستهلكة" : "This gift card has no balance left"
          : card.data.status === "expired"
            ? ar ? "انتهت صلاحية بطاقة الهدايا" : "This gift card has expired"
            : ar ? "بطاقة الهدايا هذه موقوفة" : "This gift card is no longer usable";
      }
      if (card.error === "too_many_attempts") {
        clearCoupon();
        return ar ? "محاولات كثيرة. يُرجى الانتظار دقيقة." : "Too many attempts — wait a minute.";
      }
      clearCoupon();
      return couponMessage(res);
    }

    setCouponBusy(false);
    setAppliedCoupon(res.code);
    setCouponInput(res.code);
    setCouponAmount(res.amount);
    setCouponErr(null);
    return null;
  }

  async function applyCoupon() {
    const c = couponInput.trim();
    if (!c) {
      setCouponErr(ar ? "يُرجى إدخال كود الخصم" : "Enter a code");
      return;
    }
    setCouponErr(await applyCode(c));
  }

  /**
   * Spend a gift on this order.
   *
   * One she has already redeemed carries its code, so it only has to be
   * applied. One she has not costs signatures, and redeeming is a real spend,
   * so it happens on her tap and nowhere else - never because the checkout
   * decided for her. Either way she never sees the code: it lands in the
   * discount field applied, which is what choosing a gift should mean.
   */
  async function useGift(g: CheckoutReward) {
    if (giftBusy) return;
    setGiftErr(null);
    setCouponErr(null);
    setGiftBusy(g.id);
    try {
      let code = g.code;
      if (!g.ready) {
        const res = await redeemMyReward(g.id);
        if (!res.ok) {
          setGiftErr(giftMessage(res.error));
          return;
        }
        code = res.data.code ?? "";
        getMyLoyalty().then((r) => r.ok && setStanding(r.data));
        if (!code) {
          // A reward the staff fulfil by hand has no code to apply. It is
          // still hers - it just does not change this order's total.
          setGiftErr(ar ? "تم الاستبدال. ستصلك الهدية مع طلبك." : "Redeemed. It will come with your order.");
          return;
        }
      }
      const why = await applyCode(code);
      if (why) setGiftErr(why);
    } finally {
      setGiftBusy(null);
    }
  }

  function giftMessage(reason: string): string {
    switch (reason) {
      case "not_signed_in":
        return ar ? "يلزم تسجيل الدخول أولاً" : "Sign in to use your rewards";
      case "insufficient_signatures":
        return ar ? "نقاطك لا تكفي" : "Not enough signatures";
      case "level_too_low":
        return ar ? "مستواك لا يسمح بهذه الهدية بعد" : "Your level does not reach this reward yet";
      case "already_redeemed":
        return ar ? "سبق استبدال هذه الهدية" : "You have already claimed this one";
      case "reward_unavailable":
        return ar ? "انتهت هذه الهدية" : "This reward has run out";
      default:
        return ar ? "تعذّر الاستبدال" : "Could not redeem that reward";
    }
  }

  async function startCheckout() {
    setErr(null);
    if (!emailOk) { setErr(ar ? "يُرجى إدخال بريد إلكتروني صحيح" : "Enter a valid email"); return; }
    if (!firstName.trim() || !lastName.trim()) { setErr(ar ? "يُرجى إدخال الاسم الأول واسم العائلة" : "Enter first and last name"); return; }
    if (!address.trim() || !city.trim() || !gov) { setErr(ar ? "يُرجى استكمال عنوان التوصيل" : "Complete the delivery address"); return; }
    if (!phoneOk) { setErr(ar ? "يُرجى إدخال رقم هاتف صحيح" : "Enter a valid phone number"); return; }
    if (items.length === 0) { setErr(ar ? "السلة فارغة" : "Cart is empty"); return; }

    // Signed in, verified in this session, or verified on this device before →
    // place the order; never ask the same person to prove the same number twice.
    if (step === "verified" || isSessionPhone(phone) || isLocallyVerified(phone)) {
      await placeOrderNow();
      return;
    }
    const res = await getCustomer(phone);
    if (res.ok && res.data.verified) { setStep("verified"); rememberVerified(phone); await placeOrderNow(); return; }
    setCode("");
    setStep("channel");
  }

  async function chooseChannel(ch: Channel) {
    setErr(null);
    setChannel(ch);
    setStep("sending");
    const res = await sendOtp(phone, ch);
    if (!res.ok || !res.data.sent) {
      setStep("channel");
      setErr(
        !res.ok && res.error === "too_many_requests"
          ? (ar ? "طلبات كثيرة للكود، يُرجى الانتظار ١٠ دقائق ثم المحاولة مرة أخرى" : "Too many codes requested. Please wait 10 minutes and try again.")
          : !res.ok && res.error === "resend_too_soon"
            ? (ar ? "أُرسل كود منذ قليل، انتظري دقيقة ثم اطلبي كوداً جديداً" : "A code was just sent. Please wait a minute before asking for a new one.")
            : (ar ? "تعذّر إرسال الكود، يُرجى المحاولة مرة أخرى" : "Couldn't send the code, please try again"),
      );
      return;
    }
    setStep("code_sent");
  }
  async function resend(ch: Channel) { setCode(""); await chooseChannel(ch); }

  async function submitCode() {
    if (placing) return;
    setErr(null);
    const res = await verifyOtp(phone, code, `${firstName} ${lastName}`.trim());
    if (!res.ok) {
      setErr(
        res.error === "wrong_code" ? (ar ? "الكود غير صحيح" : "Wrong code")
          : res.error === "expired" ? (ar ? "انتهت صلاحية الكود" : "Code expired")
          : res.error === "too_many_attempts" ? (ar ? "محاولات خاطئة كثيرة، يُرجى طلب كود جديد" : "Too many wrong tries. Please request a new code.")
          : (ar ? "تعذّر التحقق" : "Verification failed"),
      );
      return;
    }
    setStep("verified");
    rememberVerified(phone);
    await placeOrderNow();
  }
  function closeOtp() {
    if (step === "channel" || step === "sending" || step === "code_sent") { setStep("idle"); setErr(null); }
  }

  async function placeOrderNow(): Promise<boolean> {
    setErr(null);
    setPlacing(true);
    metaTrack("AddPaymentInfo", {
      ...metaContents(items.map((i) => ({ sku: i.sku, itemId: i.itemId, price: i.price, quantity: i.quantity }))),
      value: total,
      ...(method ? { content_category: String(method) } : {}),
    });
    const res = await placeOrder({
      customerName: `${firstName} ${lastName}`.trim() || firstName,
      phone,
      email: email.trim() || null,
      governorate: gov,
      city,
      address,
      note: postal.trim() ? `${ar ? "الرمز البريدي" : "Postal"}: ${postal.trim()}` : "",
      couponCode: appliedCoupon,
      birthday: profileBirthday || null,
      paymentMethod: method || null,
      items: items.map((i) => ({
        itemId: i.itemId, productName: i.productName, variantTitle: i.variantTitle,
        sku: i.sku, imageUrl: i.imageUrl, price: i.price, quantity: i.quantity,
      })),
    }, { giftCardCode: giftCard?.code ?? null });

    // The order exists either way. If the card would not go through, the
    // shopper is told here rather than discovering an unpaid order later.
    if (res.ok && res.data.giftCardError) {
      setGiftCard(null);
      setErr(
        ar
          ? "تم تسجيل الطلب، لكن بطاقة الهدايا لم تُخصم. يُرجى التواصل معنا لإتمام الدفع."
          : "Your order was placed, but the gift card could not be used. Please contact us to settle it.",
      );
    }
    if (!res.ok) {
      setPlacing(false);
      // Server says this number isn't verified (e.g. a fresh device/DB) — fall
      // back to the one-time code flow instead of a dead-end error.
      if (res.error === "not_verified") { setStep("channel"); setCode(""); return false; }
      setErr(res.error === "out_of_stock" ? (ar ? "نفدت كمية أحد المنتجات — يُرجى تحديث السلة" : "An item just sold out — please update your cart") : (ar ? "تعذّر إتمام الطلب" : "Could not place order"));
      return false;
    }
    clear();
    // The theme keeps its own cookie cart; without clearing it too, coming back
    // to checkout would re-seed the order that was just placed.
    if (initialItems.length > 0) {
      try { await fetch("/shop/cart/clear", { method: "POST" }); } catch {}
    }
    // Paying by card now: off to Paymob's page, which brings the shopper back
    // to the order. A full navigation, because it is another site.
    if (res.data.payUrl) {
      window.location.assign(res.data.payUrl);
      return true;
    }
    router.push(
      `/store/order/${res.data.orderNumber}${res.data.payError ? "?pay=unavailable" : ""}`,
    );
    return true;
  }

  /* ------------------------------ shared blocks ----------------------------- */

  const lineItems = (
    <ul className="space-y-4">
      {items.map((i) => (
        <li key={i.itemId} className="flex items-center gap-4">
          <div className="relative h-16 w-16 shrink-0">
            <div className="h-16 w-16 overflow-hidden rounded-lg border border-[var(--co-line)] bg-white">
              {i.imageUrl && (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={i.imageUrl} alt="" className="h-full w-full object-cover" />
              )}
            </div>
            <span className="absolute -end-2 -top-2 grid h-[22px] min-w-[22px] place-items-center rounded-full bg-[var(--co-muted)] px-1 text-[12px] font-semibold text-white">
              {i.quantity}
            </span>
          </div>
          <div className="min-w-0 flex-1">
            <div className="line-clamp-2 text-[14px] font-medium leading-5 text-[var(--co-text)]">{i.productName}</div>
            {i.variantTitle && <div className="mt-0.5 text-[13px] text-[var(--co-muted)]">{i.variantTitle}</div>}
          </div>
          <div className="text-[14px] font-medium text-[var(--co-text)]">{money(i.price * i.quantity, ar)}</div>
        </li>
      ))}
    </ul>
  );

  const discountRow = (
    <div>
      <div className="flex gap-2">
        {appliedCoupon ? (
          <div className="flex flex-1 items-center justify-between rounded-[8px] border border-[var(--co-line)] bg-white px-3 py-2.5">
            <span className="flex items-center gap-2 text-[14px] font-medium text-[var(--co-text)]">
              <IcTag className="h-4 w-4 text-[var(--co-muted)]" />
              {appliedCoupon}
            </span>
            <button
              type="button"
              onClick={() => { clearCoupon(); setCouponInput(""); }}
              className="co-link text-[13px]"
            >
              {ar ? "إزالة" : "Remove"}
            </button>
          </div>
        ) : (
          <>
            <div className="co-field flex-1">
              <input
                value={couponInput}
                onChange={(e) => { setCouponInput(e.target.value.toUpperCase()); setCouponErr(null); }}
                onKeyDown={(e) => { if (e.key === "Enter") applyCoupon(); }}
                placeholder=" "
                dir="ltr"
              />
              <label>{ar ? "كود الخصم أو بطاقة الهدايا" : "Discount code or gift card"}</label>
            </div>
            <button
              type="button"
              onClick={applyCoupon}
              disabled={!couponInput.trim() || couponBusy}
              className="h-[52px] shrink-0 rounded-[8px] border border-[var(--co-line)] bg-[var(--co-summary)] px-6 text-[15px] font-medium text-[var(--co-muted)] transition hover:bg-[var(--co-line-soft)] disabled:opacity-60"
            >
              {couponBusy ? (ar ? "…" : "…") : ar ? "تطبيق" : "Apply"}
            </button>
          </>
        )}
      </div>
      {giftCard && (
        <div className="mt-2 flex items-center justify-between rounded-[8px] border border-[var(--co-line)] bg-white px-3 py-2.5">
          <span className="flex items-center gap-2 text-[14px] font-medium text-[var(--co-text)]">
            <IcGift className="h-4 w-4 text-[var(--co-muted)]" />
            {ar ? "بطاقة هدايا" : "Gift card"} ••••{giftCard.last4}
            <span className="text-[13px] font-normal text-[var(--co-muted)]">
              {ar ? "متاح" : "available"} {money(giftCard.remaining, ar)}
            </span>
          </span>
          <button type="button" onClick={() => setGiftCard(null)} className="co-link text-[13px]">
            {ar ? "إزالة" : "Remove"}
          </button>
        </div>
      )}
      {couponErr && <p className="mt-1.5 text-[13px] text-[#d72c0d]">{couponErr}</p>}

      {/* Her gifts. Hidden once something is applied, because only one code
          goes on an order and a list of choices under a decision already made
          is just a way of making her doubt it. */}
      {!appliedCoupon && (gifts.length > 0 || soon) && (
        <div className="mt-3">
          <p className="mb-2 flex items-center gap-1.5 text-[12px] font-semibold uppercase tracking-[0.08em] text-[var(--co-muted)]">
            <IcGift className="h-3.5 w-3.5" />
            {ar ? "هداياك" : "Your rewards"}
          </p>
          <ul className="space-y-2">
            {gifts.map((g) => {
              const busy = giftBusy === g.id;
              return (
                <li key={g.id}>
                  <button
                    type="button"
                    onClick={() => useGift(g)}
                    disabled={!!giftBusy}
                    className="flex w-full items-center gap-3 rounded-[10px] border border-[var(--co-line)] bg-white px-3 py-2.5 text-start transition hover:border-[var(--co-accent)] hover:bg-[var(--co-accent-soft)] disabled:opacity-60"
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[14px] font-medium text-[var(--co-text)]">
                        {g.title}
                      </span>
                      <span className="block truncate text-[12px] text-[var(--co-muted)]">
                        {g.detail}
                        {g.cost > 0 &&
                          " · " +
                            g.cost.toLocaleString(ar ? "ar-EG" : "en-US") +
                            (ar ? " نقطة" : " signatures")}
                      </span>
                    </span>
                    <span className="shrink-0 text-[13px] font-semibold text-[var(--co-accent,#8a5a3b)]">
                      {busy ? "…" : g.ready ? (ar ? "استخدام" : "Use") : ar ? "استبدال" : "Redeem"}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
          {/* Nothing to spend yet: say what the next one is rather than drawing
              an empty box, which reads as a fault rather than as a balance. */}
          {gifts.length === 0 && soon && (
            <p className="text-[13px] text-[var(--co-muted)]">
              {ar
                ? `${soon.short.toLocaleString("ar-EG")} توقيع للحصول على "${soon.title}"`
                : `${soon.short.toLocaleString("en-US")} more signatures for ${soon.title}`}
              <span className="block text-[12px]">
                {ar
                  ? `رصيدك الآن ${soon.balance.toLocaleString("ar-EG")}`
                  : `You have ${soon.balance.toLocaleString("en-US")} so far`}
              </span>
            </p>
          )}
          {giftErr && <p className="mt-1.5 text-[13px] text-[#d72c0d]">{giftErr}</p>}
        </div>
      )}
    </div>
  );

  const totals = (
    <div className="space-y-3 text-[14px]">
      <div className="flex items-center justify-between">
        <span className="text-[var(--co-text)]">{ar ? "الإجمالي الفرعي" : "Subtotal"}</span>
        <span className="font-medium text-[var(--co-text)]">{money(subtotal, ar)}</span>
      </div>
      {discount > 0 && (
        <div className="flex items-center justify-between">
          <span className="text-[var(--co-text)]">
            {ar ? "الخصم" : "Discount"}
            {discountNames.length > 0 && (
              <span className="ms-1.5 text-[12px] text-[var(--co-muted)]">{discountNames.join(" + ")}</span>
            )}
          </span>
          <span className="font-medium text-[var(--co-text)]">−{money(discount, ar)}</span>
        </div>
      )}
      <div className="flex items-center justify-between">
        <span className="text-[var(--co-text)]">{ar ? "الشحن" : "Shipping"}</span>
        <span className="font-medium text-[var(--co-text)]">{ar ? "مجاني" : "FREE"}</span>
      </div>
      <div className="flex items-center justify-between border-t border-[var(--co-line-soft)] pt-4">
        <span className="text-[17px] font-semibold text-[var(--co-text)]">{ar ? "الإجمالي" : "Total"}</span>
        <span className="flex items-baseline gap-2">
          {!ar && <span className="text-[13px] text-[var(--co-muted)]">EGP</span>}
          <span className="text-[21px] font-semibold text-[var(--co-text)]">{money(total, ar)}</span>
        </span>
      </div>
      {giftCardCovers > 0 && (
        <>
          <div className="flex items-center justify-between text-[14px]">
            <span className="flex items-center gap-1.5 text-[var(--co-text)]">
              <IcGift className="h-3.5 w-3.5 text-[var(--co-muted)]" />
              {ar ? "بطاقة هدايا" : "Gift card"} ••••{giftCard?.last4}
            </span>
            <span className="font-medium text-[var(--co-text)]">−{money(giftCardCovers, ar)}</span>
          </div>
          <div className="flex items-center justify-between border-t border-[var(--co-line-soft)] pt-3">
            <span className="text-[15px] font-semibold text-[var(--co-text)]">
              {ar ? "المطلوب الآن" : "Due now"}
            </span>
            <span className="flex items-baseline gap-2">
              {!ar && <span className="text-[13px] text-[var(--co-muted)]">EGP</span>}
              <span className="text-[19px] font-semibold text-[var(--co-text)]">{money(dueNow, ar)}</span>
            </span>
          </div>
        </>
      )}
    </div>
  );

  /* ------------------------------- empty cart ------------------------------- */

  // With nothing handed over from the theme, the cart can only come from
  // localStorage — which isn't readable until the provider's effect runs. Hold
  // the checkout chrome rather than claiming the cart is empty.
  if (!hydrated && initialItems.length === 0) {
    return (
      <div className="co-root bb-checkout min-h-screen" dir={dir}>
        <CheckoutHeader ar={ar} shopName={shopName} />
        <div className="mx-auto w-full max-w-[600px] bg-white px-5 py-20 text-center">
          <div className="mx-auto h-3 w-40 animate-pulse rounded bg-[var(--co-line-soft)]" />
        </div>
      </div>
    );
  }

  if (items.length === 0 && !placing) {
    return (
      <div className="co-root bb-checkout min-h-screen" dir={dir}>
        <CheckoutHeader ar={ar} shopName={shopName} />
        <div className="mx-auto w-full max-w-[600px] bg-white px-5 py-20 text-center">
          <p className="text-[15px] text-[var(--co-muted)]">{ar ? "سلتك فارغة" : "Your cart is empty"}</p>
          <Link
            href={STOREFRONT_HOME}
            className="mt-5 inline-flex h-[52px] items-center rounded-[8px] bg-[var(--co-accent)] px-7 text-[16px] font-semibold text-white hover:bg-[var(--co-accent-hover)]"
          >
            {ar ? "متابعة التسوق" : "Continue shopping"}
          </Link>
        </div>
      </div>
    );
  }

  /* --------------------------------- render --------------------------------- */

  return (
    <div className="co-root bb-checkout min-h-screen" dir={dir}>
      <CheckoutHeader ar={ar} shopName={shopName} />

      <div className="lg:grid lg:grid-cols-2">
        {/* ORDER SUMMARY — first in the DOM (so it sits under the header on
            mobile), second column on desktop. */}
        <aside className="lg:col-start-2 lg:row-start-1 lg:min-h-[calc(100vh-73px)] lg:border-s lg:border-[var(--co-line-soft)] lg:bg-[var(--co-summary)]">
          {/* mobile: collapsible "Order summary" bar */}
          <div className="lg:hidden">
            <div className="mx-auto w-full max-w-[600px] border-y border-[var(--co-line-soft)] bg-[var(--co-summary)]">
              <button
                type="button"
                onClick={() => setSummaryOpen((v) => !v)}
                className="flex w-full items-center justify-between px-5 py-4"
              >
                <span className="flex items-center gap-1.5 text-[15px] text-[var(--co-accent)]">
                  {ar ? "ملخص الطلب" : "Order summary"}
                  <IcChevron className={`h-4 w-4 transition-transform ${summaryOpen ? "rotate-180" : ""}`} />
                </span>
                <span className="text-[19px] font-semibold text-[var(--co-text)]">{money(total, ar)}</span>
              </button>
              {summaryOpen && (
                <div className="space-y-6 border-t border-[var(--co-line-soft)] px-5 py-5">
                  {lineItems}
                  {discountRow}
                  {totals}
                </div>
              )}
            </div>
          </div>

          {/* desktop: the full summary column */}
          <div className="hidden lg:block">
            <div className="w-full max-w-[490px] space-y-6 px-10 py-10 lg:sticky lg:top-0">
              {lineItems}
              {discountRow}
              {totals}
            </div>
          </div>
        </aside>

        {/* MAIN — the form */}
        <div className="lg:col-start-1 lg:row-start-1 lg:bg-white">
          <div className="mx-auto w-full max-w-[600px] bg-white px-5 py-7 lg:ms-auto lg:me-0 lg:max-w-[560px] lg:px-10 lg:py-10">
            {/* Contact */}
            <section>
              <div className="mb-4 flex items-baseline justify-between gap-4">
                <h2 className="text-[19px] font-semibold text-[var(--co-text)]">{say(copy, "contactHeading", ar) || (ar ? "معلومات التواصل" : "Contact")}</h2>
                {identity ? (
                  <Link href="/store/account" className="co-link text-[15px]">
                    {ar ? "حسابي" : "My account"}
                  </Link>
                ) : (
                  <Link href="/store/login" className="co-link text-[15px]">{ar ? "تسجيل الدخول" : "Sign in"}</Link>
                )}
              </div>
              {identity && (
                <p className="mb-3 text-[14px] text-[var(--co-muted)]">
                  {ar ? "تم تسجيل الدخول باسم" : "Signed in as"}{" "}
                  <span className="font-medium text-[var(--co-text)]" dir="ltr">
                    {known?.name ? `${known.name} · ${identity.phone}` : identity.phone}
                  </span>
                </p>
              )}
              <Field label={ar ? "البريد الإلكتروني" : "Email"} value={email} onChange={setEmail} type="email" inputMode="email" dir="ltr" help />
              <div className="mt-4">
                <Check checked={emailOptIn} onChange={setEmailOptIn}>
                  {ar ? "أرسلوا لي الأخبار والعروض بالبريد" : "Email me with news and offers"}
                </Check>
              </div>
            </section>

            {/* Delivery */}
            <section className="mt-8">
              <h2 className="mb-4 text-[19px] font-semibold text-[var(--co-text)]">{say(copy, "deliveryHeading", ar) || (ar ? "التوصيل" : "Delivery")}</h2>
              <div className="space-y-3">
                <SelectField label={ar ? "الدولة / المنطقة" : "Country/Region"} value="EG" disabled>
                  <option value="EG">{ar ? "مصر" : "Egypt"}</option>
                </SelectField>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <Field label={ar ? "الاسم الأول" : "First name"} value={firstName} onChange={setFirstName} />
                  <Field label={ar ? "اسم العائلة" : "Last name"} value={lastName} onChange={setLastName} />
                </div>
                <Field label={ar ? "العنوان" : "Address"} value={address} onChange={setAddress} />
                <Field label={ar ? "المدينة" : "City"} value={city} onChange={setCity} />
                <SelectField label={ar ? "المحافظة" : "Governorate"} value={gov} onChange={setGov}>
                  <option value="" />
                  {GOVERNORATES.map((g) => (<option key={g} value={g}>{g}</option>))}
                </SelectField>
                <Field label={ar ? "الرمز البريدي (اختياري)" : "Postal code (optional)"} value={postal} onChange={setPostal} dir="ltr" inputMode="numeric" />
                <Field
                  label={ar ? "الهاتف" : "Phone"}
                  value={phone}
                  onChange={(v) => {
                    setPhone(v);
                    // Typing a different number drops the verified state, but
                    // coming back to the signed-in one restores it.
                    if (isSessionPhone(v)) setStep("verified");
                    else if (step === "verified") { setStep("idle"); setWelcomeName(null); }
                  }}
                  onBlur={recognizePhone}
                  dir="ltr"
                  inputMode="tel"
                  help
                />
              </div>
              {welcomeName && step === "verified" && (
                <p className="mt-2.5 text-[14px] font-medium text-[#0f7c4a]">
                  👋 {ar ? `أهلاً بعودتك، ${welcomeName}!` : `Welcome back, ${welcomeName}!`}
                </p>
              )}
              <div className="mt-4 space-y-3">
                <Check checked={saveInfo} onChange={setSaveInfo}>
                  {ar ? "احفظوا معلوماتي للمرة القادمة" : "Save this information for next time"}
                </Check>
                <Check checked={smsOptIn} onChange={setSmsOptIn}>
                  {ar ? "أرسلوا لي الأخبار والعروض برسالة نصية" : "Text me with news and offers"}
                </Check>
              </div>
            </section>

            {/* Shipping method */}
            <section className="mt-8">
              <h2 className="mb-3 text-[17px] font-semibold text-[var(--co-text)]">{ar ? "طريقة الشحن" : "Shipping method"}</h2>
              <div className="flex items-center justify-between rounded-[8px] border border-[var(--co-accent)] bg-[var(--co-accent-soft)] px-4 py-[18px]">
                <span className="text-[15px] text-[var(--co-text)]">{ar ? "شحن مجاني" : "Free shipping"}</span>
                <span className="text-[15px] font-semibold text-[var(--co-text)]">{ar ? "مجاني" : "FREE"}</span>
              </div>
            </section>

            {/* Payment */}
            <section className="mt-8">
              <h2 className="text-[19px] font-semibold text-[var(--co-text)]">{say(copy, "paymentHeading", ar) || (ar ? "الدفع" : "Payment")}</h2>
              <p className="mb-4 mt-1 text-[14px] text-[var(--co-muted)]">
                {ar ? "جميع المعاملات آمنة ومشفّرة." : "All transactions are secure and encrypted."}
              </p>
              <div className={`co-list ${pay.length < 2 ? "co-single" : ""}`}>
                {pay.map((m) => {
                  const on = m.id === method;
                  const label =
                    m.kind === "cod"
                      ? say(copy, "codLabel", ar) || payName(m, ar)
                      : payName(m, ar);
                  return (
                    <div key={m.id}>
                      <button
                        type="button"
                        onClick={() => setMethod(m.id)}
                        className={`co-row w-full text-start ${on ? "co-on" : ""}`}
                      >
                        <input type="radio" className="co-radio" checked={on} readOnly name="payment" />
                        <span className="flex-1 font-medium text-[var(--co-text)]">{label}</span>
                        {m.logo ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img src={m.logo} alt="" className="h-5 w-auto max-w-[56px] object-contain" />
                        ) : m.kind === "cod" ? (
                          <IcCash className="h-6 w-6 text-[var(--co-muted)]" />
                        ) : (
                          <span className="text-[12px] font-semibold uppercase tracking-wide text-[var(--co-muted)]">
                            {ar ? "تقسيط" : "Instalments"}
                          </span>
                        )}
                      </button>
                      {/* What picking it actually means. An instalment plan is
                          arranged after the order, and saying so here is the
                          difference between a promise and a surprise. */}
                      {on && payNote(m, ar) ? (
                        <p className="px-4 pb-3 pt-1 text-[13px] leading-relaxed text-[var(--co-muted)]">
                          {payNote(m, ar)}
                        </p>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            </section>

            {/* Billing address */}
            <section className="mt-8">
              <h2 className="mb-3 text-[17px] font-semibold text-[var(--co-text)]">{ar ? "عنوان الفوترة" : "Billing address"}</h2>
              <div className="co-list">
                {[
                  { id: true, label: ar ? "نفس عنوان الشحن" : "Same as shipping address" },
                  { id: false, label: ar ? "استخدام عنوان فوترة مختلف" : "Use a different billing address" },
                ].map((b) => (
                  <button
                    key={String(b.id)}
                    type="button"
                    onClick={() => setBillingSame(b.id)}
                    className={`co-row ${billingSame === b.id ? "co-on" : ""}`}
                  >
                    <input type="radio" className="co-radio" checked={billingSame === b.id} readOnly name="billing" />
                    <span className="text-[var(--co-text)]">{b.label}</span>
                  </button>
                ))}
              </div>
            </section>

            {err && <p className="mt-4 text-[14px] font-medium text-[#d72c0d]">{err}</p>}

            {/* Discount + total row — mobile only; desktop keeps them in the
                summary column, exactly like Shopify. */}
            <div className="mt-7 lg:hidden">
              {appliedCoupon || discountOpen ? (
                discountRow
              ) : (
                <button
                  type="button"
                  onClick={() => setDiscountOpen(true)}
                  className="inline-flex h-11 items-center gap-2 rounded-[8px] border border-[var(--co-line)] bg-white px-4 text-[14px] text-[var(--co-text)] hover:bg-[var(--co-accent-soft)]"
                >
                  {gifts.length > 0 || soon ? (
                    <IcGift className="h-4 w-4 text-[var(--co-accent,#8a5a3b)]" />
                  ) : (
                    <IcTag className="h-4 w-4 text-[var(--co-muted)]" />
                  )}
                  {gifts.length > 0 || soon
                    ? ar
                      ? "استخدام هدية أو كود خصم"
                      : "Use a reward or discount"
                    : ar
                      ? "إضافة خصم"
                      : "Add discount"}
                </button>
              )}

              <button
                type="button"
                onClick={() => setSummaryOpen((v) => !v)}
                className="mt-6 flex w-full items-center gap-4"
              >
                <div className="h-11 w-11 shrink-0 overflow-hidden rounded-lg border border-[var(--co-line)] bg-white">
                  {items[0]?.imageUrl && (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={items[0].imageUrl} alt="" className="h-full w-full object-cover" />
                  )}
                </div>
                <div className="flex-1 text-start">
                  <div className="text-[17px] font-semibold leading-tight text-[var(--co-text)]">{ar ? "الإجمالي" : "Total"}</div>
                  <div className="text-[13px] text-[var(--co-muted)]">
                    {ar ? `${itemCount} منتج` : `${itemCount} item${itemCount === 1 ? "" : "s"}`}
                  </div>
                </div>
                <span className="flex items-center gap-2">
                  {!ar && <span className="text-[12px] text-[var(--co-muted)]">EGP</span>}
                  <span className="text-[20px] font-semibold text-[var(--co-text)]">{money(total, ar)}</span>
                  <IcChevron className={`h-4 w-4 text-[var(--co-muted)] transition-transform ${summaryOpen ? "rotate-180" : ""}`} />
                </span>
              </button>
            </div>

            <button
              onClick={startCheckout}
              disabled={placing}
              className="mt-6 h-[56px] w-full rounded-[8px] bg-[var(--co-accent)] text-[17px] font-semibold text-white transition hover:bg-[var(--co-accent-hover)] disabled:opacity-60"
            >
              {placing
                ? ar
                  ? "جارٍ إتمام الطلب…"
                  : "Placing order…"
                : say(copy, "submit", ar) || (ar ? "إتمام الطلب" : "Complete order")}
            </button>

            {/* As Shopify's checkout: only the policies the store has written,
                each opening over the checkout (the order isn't left). */}
            {policies.length > 0 && (
              <div className="mt-6 flex flex-wrap gap-x-5 gap-y-2 border-t border-[var(--co-line-soft)] pt-5 text-[13px]">
                {policies.map((p) => (
                  <button key={p.handle} type="button" className="co-link" data-policy={p.handle} onClick={() => setPolicyOpen(p)}>
                    {p.title}
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>

      {policyOpen && <PolicyModal policy={policyOpen} ar={ar} onClose={() => setPolicyOpen(null)} />}

      {/* OTP modal (opens on Complete order for unverified numbers) */}
      {(step === "channel" || step === "sending" || step === "code_sent") && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" onClick={closeOtp} role="dialog" aria-modal="true">
          <div className="w-full max-w-sm rounded-[10px] bg-white p-6 shadow-xl" onClick={(e) => e.stopPropagation()}>
            <div className="mb-3 flex items-center justify-between">
              <h3 className="text-[17px] font-semibold text-[var(--co-text)]">{ar ? "تأكيد رقم الهاتف" : "Verify your phone"}</h3>
              <button onClick={closeOtp} className="text-lg text-[var(--co-muted)] hover:text-[var(--co-text)]">✕</button>
            </div>
            {step === "code_sent" ? (
              <>
                <p className="mb-4 text-[14px] text-[var(--co-muted)]">
                  {ar ? `يُرجى إدخال الكود المرسل عبر ${channel === "whatsapp" ? "واتساب" : "الرسائل"} إلى ${phone}` : `Enter the code sent via ${channel === "whatsapp" ? "WhatsApp" : "SMS"} to ${phone}`}
                </p>
                <input
                  value={code}
                  onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
                  onKeyDown={(e) => { if (e.key === "Enter" && code.length >= 4) submitCode(); }}
                  placeholder="000000"
                  className="h-[52px] w-full rounded-[8px] border border-[var(--co-line)] bg-white text-center text-lg tracking-[0.4em] outline-none focus:border-[var(--co-accent)] focus:shadow-[0_0_0_1px_var(--co-accent)]"
                  dir="ltr"
                  inputMode="numeric"
                  maxLength={6}
                  autoFocus
                />
                <button
                  onClick={submitCode}
                  disabled={code.length < 4 || placing}
                  className="mt-4 h-[52px] w-full rounded-[8px] bg-[var(--co-accent)] text-[16px] font-semibold text-white hover:bg-[var(--co-accent-hover)] disabled:opacity-50"
                >
                  {placing ? (ar ? "جارٍ إتمام الطلب…" : "Placing order…") : (ar ? "تحقق وإتمام الطلب" : "Confirm & place order")}
                </button>
                <div className="mt-4 flex flex-wrap items-center justify-center gap-x-3 gap-y-1 text-[13px] text-[var(--co-muted)]">
                  <span>{ar ? "لم يصلك الكود؟" : "Didn't get it?"}</span>
                  <button onClick={() => resend("whatsapp")} className="co-link">{ar ? "عبر واتساب" : "WhatsApp"}</button>
                  <span>·</span>
                  <button onClick={() => resend("sms")} className="co-link">{ar ? "عبر SMS" : "SMS"}</button>
                </div>
              </>
            ) : (
              <>
                <p className="mb-4 text-[14px] text-[var(--co-muted)]">
                  {ar ? `يُرجى اختيار طريقة استلام كود التحقق على ${phone}` : `Choose how to receive the code on ${phone}`}
                </p>
                <div className="grid grid-cols-2 gap-3">
                  <button onClick={() => chooseChannel("whatsapp")} disabled={step === "sending"} className="flex flex-col items-center gap-2 rounded-[8px] border border-[var(--co-line)] p-4 hover:border-[var(--co-accent)] disabled:opacity-50">
                    <span className="text-2xl">💬</span>
                    <span className="text-[14px] font-medium text-[var(--co-text)]">{ar ? "واتساب" : "WhatsApp"}</span>
                  </button>
                  <button onClick={() => chooseChannel("sms")} disabled={step === "sending"} className="flex flex-col items-center gap-2 rounded-[8px] border border-[var(--co-line)] p-4 hover:border-[var(--co-accent)] disabled:opacity-50">
                    <span className="text-2xl">✉️</span>
                    <span className="text-[14px] font-medium text-[var(--co-text)]">SMS</span>
                  </button>
                </div>
                {step === "sending" && <p className="mt-3 text-center text-[14px] text-[var(--co-muted)]">{ar ? "جارٍ إرسال الكود…" : "Sending the code…"}</p>}
              </>
            )}
            {err && <p className="mt-3 text-center text-[14px] text-[#d72c0d]">{err}</p>}
          </div>
        </div>
      )}
    </div>
  );
}

/* --------------------------------- header --------------------------------- */

function CheckoutHeader({ ar, shopName }: { ar: boolean; shopName: string }) {
  // Only somewhere inside this shop, and only a path — a `back` that could be
  // any address at all is an open redirect with a friendly name.
  const [back, setBack] = useState<string | null>(null);
  useEffect(() => {
    try {
      const wanted = new URLSearchParams(window.location.search).get("back") ?? "";
      // A path on this site, query and all — but never a second slash at
      // the front, which is how "//evil.com" is smuggled past a check that
      // only looks for a leading "/".
      setBack(/^\/(?!\/)[A-Za-z0-9/_\-?=&.%]*$/.test(wanted) ? wanted : null);
    } catch {
      setBack(null);
    }
  }, []);
  // Shoppers reach checkout from the published theme at /shop, so "home" is
  // there — not /store, which is the separate React storefront. The footer's
  // policy links already point at /shop, so the header was the odd one out.
  //
  // The cart drawer lives in the shop layout, which checkout deliberately
  // skips — so the bag goes to the cart page rather than opening a dead drawer.
  return (
    <header className="border-b border-[var(--co-line-soft)] bg-white">
      <div className="mx-auto flex w-full max-w-[600px] items-center justify-between gap-3 px-5 py-5 lg:max-w-[1120px] lg:px-10">
        {/* Where she came from, if she came from somewhere worth returning
            to. A reel is a place a shopper was in the middle of, not a list
            she happened to pass through, so checkout offers the way back
            rather than leaving the browser's own button to do it. */}
        {back && (
          <Link
            href={back}
            aria-label={ar ? "رجوع" : "Back"}
            className="-ms-1 shrink-0 text-[var(--co-muted)] transition hover:text-[var(--co-text)]"
          >
            <svg viewBox="0 0 24 24" className="h-5 w-5 rtl:-scale-x-100" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M15 5l-7 7 7 7" />
            </svg>
          </Link>
        )}
        <Link
          href={STOREFRONT_HOME}
          aria-label={ar ? "الصفحة الرئيسية" : "Home"}
          className="text-[22px] font-bold uppercase tracking-[0.01em] text-[var(--co-text)] transition hover:opacity-70"
        >
          {shopName || (ar ? "الصفحة الرئيسية" : "Home")}
        </Link>
        <Link
          href={`${STOREFRONT_HOME}/cart`}
          aria-label={ar ? "السلة" : "Cart"}
          className="text-[var(--co-accent)] transition hover:text-[var(--co-accent-hover)]"
        >
          <IcBag className="h-6 w-6" />
        </Link>
      </div>
    </header>
  );
}
