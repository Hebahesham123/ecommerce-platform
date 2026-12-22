"use server";

import { getServerSupabase, isSupabaseConfigured } from "@/lib/supabase/server";
import { priceDiscounts, type DiscountLine } from "@/lib/discount-engine";
import { normalizePhone, phoneVariants } from "@/lib/phone";
import { headers } from "next/headers";
import { phoneFromToken } from "@/lib/api/token";
import { shopperLanguage } from "@/lib/store-locale";
import { redeemGiftCardForOrder } from "@/lib/gift-card-redeem";
import { createPaymobIntention } from "@/lib/paymob-server";
import { ONLINE_CARD_ID } from "@/lib/payments";
import {
  getSessionPhone,
  setSession,
  grantOrderView,
  mayViewOrder,
} from "@/lib/store-session";
import { clientIp, hit, LIMITS, reset } from "@/lib/rate-limit";
import { generateOtp, hashOtp, looksLikeOtp, OTP_TTL_MS, sameOtpHash } from "@/lib/otp-code";
import { normalizeChannel, type Channel } from "@/lib/channel";
import { withDeliveryNote } from "@/lib/offers";
import {
  isBirthdayFor,
  placeOrderCore,
  type ActionResult,
  type CartLine,
  type OrderPayload,
} from "@/lib/orders";

// Checkout itself lives in lib/orders.ts so the storefront and the mobile API
// share one path. These are re-exported because half the app imports them from
// here, and moving the file should not move every import with it.
export type { ActionResult, CartLine, OrderPayload };

export type StoreVariant = {
  id: string;
  variantTitle: string | null;
  sku: string | null;
  price: number | null;
  compareAt: number | null;
  available: number;
};
export type StoreProduct = {
  id: string; // first variant id — used as the product route key
  name: string;
  description: string | null;
  image: string | null;
  images: string[];
  category: string | null;
  vendor: string | null;
  priceMin: number | null;
  priceMax: number | null;
  available: number;
  variants: StoreVariant[];
};

type Row = Record<string, unknown>;
const n = (v: unknown): number => (v == null ? 0 : Number(v));
const numOrNull = (v: unknown): number | null => (v == null ? null : Number(v));
const availOf = (r: Row): number => {
  const levels = Array.isArray(r.inventory_levels) ? (r.inventory_levels as Row[]) : [];
  return levels.reduce((s, l) => s + Math.max(0, n(l.on_hand) - n(l.committed)), 0);
};

function groupToProducts(rows: Row[]): StoreProduct[] {
  const map = new Map<string, Row[]>();
  for (const r of rows) {
    const key = String(r.product_name ?? r.id);
    if (!map.has(key)) map.set(key, []);
    map.get(key)!.push(r);
  }
  const out: StoreProduct[] = [];
  for (const group of map.values()) {
    const variants: StoreVariant[] = group.map((r) => ({
      id: String(r.id),
      variantTitle: (r.variant_title as string) ?? null,
      sku: (r.sku as string) ?? null,
      price: numOrNull(r.price),
      compareAt: numOrNull(r.compare_at_price),
      available: availOf(r),
    }));
    const prices = variants.map((v) => v.price).filter((p): p is number => p != null);
    const withImg = group.find((r) => r.image_url) ?? group[0];
    const gallery = [
      ...new Set(
        group.flatMap((r) =>
          Array.isArray(r.images) && r.images.length
            ? (r.images as string[])
            : r.image_url
              ? [String(r.image_url)]
              : [],
        ),
      ),
    ];
    out.push({
      id: variants[0].id,
      name: String(group[0].product_name ?? ""),
      description: (group.find((r) => r.description)?.description as string) ?? null,
      image: (withImg.image_url as string) ?? null,
      images: gallery,
      category: (group[0].category as string) ?? null,
      vendor: (group[0].vendor as string) ?? null,
      priceMin: prices.length ? Math.min(...prices) : null,
      priceMax: prices.length ? Math.max(...prices) : null,
      available: variants.reduce((s, v) => s + v.available, 0),
      variants,
    });
  }
  return out;
}

export async function listStoreProducts(): Promise<ActionResult<StoreProduct[]>> {
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
  try {
    const supabase = getServerSupabase();
    const { data, error } = await supabase
      .from("inventory_items")
      .select("*, inventory_levels(on_hand,committed)")
      .order("created_at", { ascending: true });
    if (error) return { ok: false, error: error.message };
    let products = groupToProducts(data ?? []);
    // Show only sellable products (published/active if the column exists).
    products = products.filter((p) => p.priceMin != null);
    return { ok: true, data: products };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

export async function getStoreProduct(id: string): Promise<ActionResult<StoreProduct>> {
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
  try {
    const supabase = getServerSupabase();
    const { data: one, error: e1 } = await supabase
      .from("inventory_items")
      .select("product_name")
      .eq("id", id)
      .maybeSingle();
    if (e1) return { ok: false, error: e1.message };
    // A product that isn't there is a 404, not a database error — .single()
    // would have reported "no rows returned" and been read as a bad request.
    if (!one) return { ok: false, error: "not_found" };
    const { data, error } = await supabase
      .from("inventory_items")
      .select("*, inventory_levels(on_hand,committed)")
      .eq("product_name", one.product_name);
    if (error) return { ok: false, error: error.message };
    const products = groupToProducts(data ?? []);
    if (!products[0]) return { ok: false, error: "not_found" };
    return { ok: true, data: products[0] };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

// ---- Phone verification (mock OTP; remembers verified numbers) --------------
export async function isPhoneVerified(phone: string): Promise<boolean> {
  if (!isSupabaseConfigured()) return false;
  try {
    const supabase = getServerSupabase();
    const { data } = await supabase
      .from("verified_phones")
      .select("phone")
      .eq("phone", normalizePhone(phone))
      .maybeSingle();
    return Boolean(data);
  } catch {
    return false;
  }
}

// The delivery-only workflow. The old /webhook/send-otp generated and stored
// codes in the retired Supabase; it must not be the default any more.
const OTP_WEBHOOK_URL =
  process.env.OTP_WEBHOOK_URL || "https://n8n.srv1155688.hstgr.cloud/webhook/send-otp-server";

/**
 * Generate a code on the server, store its hash in otp_codes, and ask n8n to
 * deliver it. n8n only sends the message: it never sees the database.
 * `sent` reflects whether n8n accepted the delivery. The code is never
 * returned or logged, on success or failure.
 */
export async function sendOtp(
  phone: string,
  channel: "whatsapp" | "sms" = "whatsapp",
): Promise<ActionResult<{ sent: boolean }>> {
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
  try {
    const supabase = getServerSupabase();
    const ph = normalizePhone(phone);
    if (ph.replace(/\D/g, "").length < 10) return { ok: false, error: "invalid_phone" };
    const ch = channel === "sms" ? "sms" : "whatsapp";

    // Already verified before → caller should skip OTP entirely.
    const { data: known } = await supabase
      .from("verified_phones")
      .select("phone")
      .eq("phone", ph)
      .maybeSingle();
    if (known) return { ok: true, data: { sent: true } };

    // Limits before anything is sent: per phone (stops flooding one person), per IP (stops one
    // script), and store-wide (caps the SMS/WhatsApp bill if many numbers are used at once).
    const ip = await clientIp();
    const allowed =
      (await hit(`otp-send:phone:${ph}`, LIMITS.otpSendPerPhone.max, LIMITS.otpSendPerPhone.windowSeconds)) &&
      (!ip || (await hit(`otp-send:ip:${ip}`, LIMITS.otpSendPerIp.max, LIMITS.otpSendPerIp.windowSeconds))) &&
      (await hit("otp-send:global", LIMITS.otpSendGlobal.max, LIMITS.otpSendGlobal.windowSeconds));
    if (!allowed) return { ok: false, error: "too_many_requests" };

    // The webhook only delivers. Without its secret anyone could make our
    // WhatsApp number message any phone, so no secret = no sending at all.
    const secret = process.env.OTP_WEBHOOK_SECRET;
    if (!secret) return { ok: false, error: "otp_not_configured" };

    // The server makes the code and keeps only its hash; verifyOtp checks the
    // same table, so the two can never look in different databases again.
    const code = generateOtp();
    const { error: storeError } = await supabase.from("otp_codes").upsert(
      {
        phone: ph,
        code: hashOtp(ph, code),
        expires_at: new Date(Date.now() + OTP_TTL_MS).toISOString(),
        created_at: new Date().toISOString(),
      },
      { onConflict: "phone" },
    );
    if (storeError) return { ok: false, error: "otp_store_failed" };

    let sent = false;
    try {
      const r = await fetch(OTP_WEBHOOK_URL, {
        method: "POST",
        headers: { "content-type": "application/json", "x-otp-secret": secret },
        body: JSON.stringify({ phone: ph, code, channel: ch }),
        signal: AbortSignal.timeout(15_000),
      });
      sent = r.ok;
    } catch {
      sent = false;
    }

    return { ok: true, data: { sent } };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

export async function verifyOtp(
  phone: string,
  code: string,
  name?: string,
): Promise<ActionResult> {
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
  try {
    const supabase = getServerSupabase();
    const ph = normalizePhone(phone);

    // Without a limit a short code can be guessed by trying every number. Every attempt counts;
    // past the limit the current code is cancelled, so the customer must ask for a new one
    // (and sending is limited too).
    const codeKey = `otp-verify:phone:${ph}`;
    const dayKey = `otp-verify-day:phone:${ph}`;
    const withinCode = await hit(codeKey, LIMITS.otpVerifyPerCode.max, LIMITS.otpVerifyPerCode.windowSeconds);
    const withinDay = await hit(dayKey, LIMITS.otpVerifyPerPhoneDaily.max, LIMITS.otpVerifyPerPhoneDaily.windowSeconds);
    if (!withinCode || !withinDay) {
      await supabase.from("otp_codes").delete().eq("phone", ph);
      return { ok: false, error: "too_many_attempts" };
    }

    const { data } = await supabase.from("otp_codes").select("*").eq("phone", ph).maybeSingle();
    if (!data) return { ok: false, error: "no_code" };
    // otp_codes holds a hash of phone + code, never the code (see otp-code.ts).
    if (!looksLikeOtp(code) || !sameOtpHash(String(data.code), hashOtp(ph, code)))
      return { ok: false, error: "wrong_code" };
    if (new Date(String(data.expires_at)).getTime() < Date.now())
      return { ok: false, error: "expired" };
    await supabase
      .from("verified_phones")
      .upsert({ phone: ph, name: name ?? null, verified_at: new Date().toISOString() }, { onConflict: "phone" });
    await supabase.from("otp_codes").delete().eq("phone", ph);
    await reset(codeKey);
    // Proving ownership of the number IS signing in here — the phone is the
    // account. Without this, a shopper who verified at checkout comes back a
    // stranger and gets asked to verify all over again.
    await setSession(ph);
    return { ok: true, data: undefined };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

// ---- Passwordless customer profiles (phone = account) -----------------------
export type CustomerProfile = {
  name: string | null;
  email: string | null;
  birthday: string | null;
  governorate: string | null;
  city: string | null;
  address: string | null;
  note: string | null;
};

/**
 * Everything we already know about a phone, gathered from wherever it lives:
 * the profile table, the name captured at verification, and — for customers
 * who ordered before profiles existed (or while `store_customers` was missing)
 * — their most recent order. Callers must have established the number belongs
 * to this shopper before handing the result back.
 */
async function readProfile(ph: string): Promise<CustomerProfile | null> {
  const supabase = getServerSupabase();
  // `store_customers` is optional: a store that hasn't run 0012_customers.sql
  // yet still gets a profile from the columns its orders carry.
  const [{ data: row }, { data: verified }, { data: orders }] = await Promise.all([
    supabase
      .from("store_customers")
      .select("name,email,birthday,governorate,city,address,note")
      .eq("phone", ph)
      .maybeSingle(),
    supabase.from("verified_phones").select("name").eq("phone", ph).maybeSingle(),
    supabase
      .from("store_orders")
      .select("customer_name,governorate,city,address,created_at")
      .in("phone", phoneVariants(ph))
      .order("created_at", { ascending: false })
      .limit(1),
  ]);

  const last = orders?.[0];
  const pick = (a: unknown, b: unknown) => (a as string) || (b as string) || null;
  const profile: CustomerProfile = {
    name: pick(row?.name, verified?.name) || (last?.customer_name as string) || null,
    email: (row?.email as string) ?? null,
    birthday: row?.birthday ? String(row.birthday) : null,
    governorate: pick(row?.governorate, last?.governorate),
    city: pick(row?.city, last?.city),
    address: pick(row?.address, last?.address),
    note: (row?.note as string) ?? null,
  };
  // Nothing known at all is the same as no profile.
  return Object.values(profile).some(Boolean) ? profile : null;
}

/**
 * Whether this number is known, and - only to its owner - the profile.
 *
 * Checkout asks this to decide whether to send a code. That question is safe
 * to answer: "has this number been verified before" tells a caller nothing
 * they could not learn by trying to place an order.
 *
 * The PROFILE is a different matter. It was returned for any number anybody
 * typed, so knowing a phone number was enough to read that customer's name
 * and address. Now it comes back only when the session is that number, which
 * costs a returning shopper on a new device their prefilled address and is
 * worth it.
 */
export async function getCustomer(
  phone: string,
): Promise<ActionResult<{ verified: boolean; profile: CustomerProfile | null }>> {
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
  try {
    const supabase = getServerSupabase();
    const ph = normalizePhone(phone);
    const [{ data: v }, sessionPhone] = await Promise.all([
      supabase.from("verified_phones").select("phone").eq("phone", ph).maybeSingle(),
      getSessionPhone(),
    ]);
    const isOwner = sessionPhone === ph;
    if (!v && !isOwner) return { ok: true, data: { verified: false, profile: null } };

    return {
      ok: true,
      data: { verified: true, profile: isOwner ? await readProfile(ph) : null },
    };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

/**
 * The signed-in shopper as checkout needs them: who they are and the fact that
 * they need no further proof. Null when signed out — checkout then behaves
 * exactly as it did for guests.
 */
export async function getCheckoutIdentity(): Promise<
  { phone: string; profile: CustomerProfile | null } | null
> {
  if (!isSupabaseConfigured()) return null;
  const phone = await getSessionPhone();
  if (!phone) return null;
  try {
    return { phone, profile: await readProfile(phone) };
  } catch {
    return { phone, profile: null };
  }
}

/** Save/patch a customer's birthday (verified numbers only). */

/** Save the customer's post-purchase choices on the thank-you page:
 *  preferred delivery date/time and a 1–5 star rating. Keyed by order number. */
export async function setOrderExperience(
  orderNumber: string,
  patch: { deliveryDate?: string | null; deliverySlot?: string | null; rating?: number | null },
): Promise<ActionResult> {
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
  try {
    const supabase = getServerSupabase();

    // Whose order is this? Without asking, anyone could set a delivery date on
    // anybody's order by walking the numbers - and the slot is written into
    // the order's note, which is what the merchant reads and what travels to
    // the courier. Refused as "order_not_found", like the read, so the reply
    // does not confirm which numbers exist.
    const { data: own } = await supabase
      .from("store_orders")
      .select("phone")
      .eq("order_number", orderNumber)
      .maybeSingle();
    if (!own) return { ok: false, error: "order_not_found" };
    if (!(await ownsOrder(String(own.phone ?? ""), orderNumber))) {
      return { ok: false, error: "order_not_found" };
    }

    const update: Record<string, unknown> = {};
    if (patch.deliveryDate !== undefined) update.preferred_delivery_date = patch.deliveryDate;
    if (patch.deliverySlot !== undefined) update.preferred_delivery_slot = patch.deliverySlot;
    if (patch.rating !== undefined) update.rating = patch.rating;
    if (Object.keys(update).length === 0) return { ok: true, data: undefined };

    // A slot picked here is the shopper telling the shop when to come, so it
    // belongs on the order note as well as in its own column. The note is what
    // the merchant reads on the order and what travels to the courier; a column
    // nobody prints would leave the promise invisible to whoever has to keep it.
    if (patch.deliveryDate !== undefined || patch.deliverySlot !== undefined) {
      const { data: current } = await supabase
        .from("store_orders")
        .select("note,preferred_delivery_date,preferred_delivery_slot")
        .eq("order_number", orderNumber)
        .maybeSingle();
      // Whichever half this call did not carry stays as the order already has it.
      const date =
        patch.deliveryDate !== undefined
          ? patch.deliveryDate
          : ((current?.preferred_delivery_date as string | null) ?? null);
      const slot =
        patch.deliverySlot !== undefined
          ? patch.deliverySlot
          : ((current?.preferred_delivery_slot as string | null) ?? null);
      update.note = withDeliveryNote((current?.note as string | null) ?? null, date, slot);
    }
    const { error } = await supabase.from("store_orders").update(update).eq("order_number", orderNumber);
    if (error) return { ok: false, error: error.message };
    return { ok: true, data: undefined };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

// ---- Discounts --------------------------------------------------------------
export type CouponPreview =
  | {
      ok: true;
      code: string;
      label: string;
      /** Everything off the goods: the code plus any automatic discount it combines with. */
      amount: number;
      freeShipping?: boolean;
      applied?: { label: string; amount: number; automatic: boolean; code: string; freeShipping: boolean }[];
    }
  | {
      ok: false;
      reason: string;
      requiredAmount?: number;
      requiredQuantity?: number;
    };

/**
 * Price a code for the checkout summary.
 *
 * The same engine runs again inside placeOrder, so this is only ever a
 * preview — a shopper who edits the response still gets charged correctly.
 */
export async function previewCoupon(
  code: string,
  items: CartLine[],
  phone?: string | null,
): Promise<CouponPreview> {
  const subtotal = items.reduce((s, i) => s + i.price * i.quantity, 0);
  const lines: DiscountLine[] = items.map((i) => ({
    itemId: i.itemId,
    productName: i.productName,
    price: i.price,
    quantity: i.quantity,
  }));

  const ph = phone && phone.trim() ? normalizePhone(phone) : null;
  let bday = false;
  if (ph && isSupabaseConfigured()) {
    try {
      bday = await isBirthdayFor(getServerSupabase(), ph, code);
    } catch {
      bday = false;
    }
  }

  const priced = await priceDiscounts(code, { subtotal, items: lines, phone: ph, birthday: bday });
  const v = priced.codeVerdict;
  if (!v || !v.ok || !priced.code) {
    return v && !v.ok
      ? { ok: false, reason: v.reason, requiredAmount: v.requiredAmount, requiredQuantity: v.requiredQuantity }
      : { ok: false, reason: "unknown" };
  }
  return {
    ok: true,
    code: priced.code,
    label: v.label,
    amount: priced.amount,
    freeShipping: priced.freeShipping,
    applied: priced.applied,
  };
}

export type AutomaticPreview = {
  amount: number;
  freeShipping: boolean;
  applied: { label: string; amount: number; automatic: boolean; code: string; freeShipping: boolean }[];
};

/**
 * The store's automatic discounts on this cart, with no code typed - Shopify
 * shows them in the summary as soon as the cart qualifies. Preview only; the
 * order is priced again on the server.
 */
export async function previewAutomaticDiscounts(
  items: CartLine[],
  phone?: string | null,
): Promise<AutomaticPreview> {
  const subtotal = items.reduce((s, i) => s + i.price * i.quantity, 0);
  const lines: DiscountLine[] = items.map((i) => ({
    itemId: i.itemId,
    productName: i.productName,
    price: i.price,
    quantity: i.quantity,
  }));
  const ph = phone && phone.trim() ? normalizePhone(phone) : null;
  const priced = await priceDiscounts(null, { subtotal, items: lines, phone: ph });
  return { amount: priced.amount, freeShipping: priced.freeShipping, applied: priced.applied };
}

// ---- Place a COD order ------------------------------------------------------
/**
 * The storefront's checkout. All it decides is who is asking and from where —
 * the pricing, the stock reservation, the discount redemption and the ad
 * attribution are in lib/orders.ts, shared with the mobile API so the two
 * surfaces can never drift apart on any of it.
 */
/**
 * Place the order, and spend a gift card on it if one was offered.
 *
 * The card is redeemed here rather than by the client after the fact, so there
 * is no moment where a shopper's browser decides whether the card gets used,
 * and no order that quietly went unpaid because a second request never
 * arrived. It happens AFTER the order exists, because a card must never be
 * spent against an order that failed to be created.
 *
 * If the redemption fails - an empty card, a disabled one, a typo - the order
 * still exists and is simply unpaid, and the shopper is told which. That is
 * the same thing Shopify does, and it is better than throwing away an order
 * that is otherwise fine.
 */
export async function placeOrder(
  payload: OrderPayload,
  opts: { giftCardCode?: string | null } = {},
): Promise<
  ActionResult<{
    orderNumber: string;
    giftCard?: { last4: string; taken: number; remaining: number } | null;
    giftCardError?: string | null;
    /** Paymob's page, when the shopper chose to pay by card now. */
    payUrl?: string | null;
    payError?: string | null;
  }>
> {
  // The language is the storefront's (sf_locale, which a language subfolder's
  // checkout link sets), decided here - never what the browser sent.
  const res = await placeOrderCore(
    { ...payload, language: await shopperLanguage() },
    {
      channel: "web",
      viewerPhone: await getSessionPhone(),
    },
  );
  // So the confirmation page can read this one order back even when checkout
  // skipped the code and there is no session. One order, two hours, no
  // identity - see grantOrderView.
  if (!res.ok) return res;
  await grantOrderView(res.data.orderNumber);

  const code = String(opts.giftCardCode ?? "").trim();
  const spent = code ? await redeemGiftCardForOrder(res.data.orderNumber, code) : null;

  // Card now: the payment is opened after the gift card, so Paymob is asked
  // only for what is left. The order already exists; if Paymob cannot be
  // reached, the order page offers the payment again.
  let payUrl: string | null = null;
  let payError: string | null = null;
  if (payload.paymentMethod === ONLINE_CARD_ID) {
    const opened = await openCardPayment(res.data.orderNumber);
    if (opened.ok) payUrl = opened.data.url;
    else if (opened.error !== "already_paid") payError = opened.error;
  }

  return {
    ok: true,
    data: {
      orderNumber: res.data.orderNumber,
      giftCard: spent?.ok ? spent.data : null,
      giftCardError: spent && !spent.ok ? spent.error : null,
      payUrl,
      payError,
    },
  };
}

/**
 * Open a Paymob payment for what is still owed on a card order and return
 * the page to send the shopper to. The webhook records the money when it
 * clears; nothing here marks anything paid.
 */
async function openCardPayment(orderNumber: string): Promise<ActionResult<{ url: string }>> {
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
  try {
    const supabase = getServerSupabase();
    const { data: order, error } = await supabase
      .from("store_orders")
      .select("order_number,customer_name,phone,address,city,governorate,total,amount_paid,payment_method")
      .eq("order_number", orderNumber)
      .maybeSingle();
    if (error) return { ok: false, error: error.message };
    if (!order) return { ok: false, error: "order_not_found" };
    if (String(order.payment_method ?? "") !== "card") return { ok: false, error: "not_card_order" };

    const owed = Math.round(Math.max(0, Number(order.total ?? 0) - Number(order.amount_paid ?? 0)) * 100) / 100;
    if (owed <= 0) return { ok: false, error: "already_paid" };

    let email = "";
    try {
      const { data: cust } = await supabase
        .from("store_customers")
        .select("email")
        .in("phone", phoneVariants(String(order.phone ?? "")))
        .limit(1)
        .maybeSingle();
      email = String(cust?.email ?? "");
    } catch {
      /* Paymob accepts a placeholder */
    }

    const specialReference = `${orderNumber}-${Date.now()}`;
    const { error: insErr } = await supabase
      .from("paymob_payments")
      .insert({ special_reference: specialReference, order_number: orderNumber, amount: owed, status: "pending" });
    if (insErr) return { ok: false, error: insErr.message };

    const intention = await createPaymobIntention({
      amountEGP: owed,
      orderNumber,
      specialReference,
      customer: {
        name: String(order.customer_name ?? ""),
        email,
        phone: String(order.phone ?? ""),
        address: String(order.address ?? ""),
        city: String(order.city ?? ""),
        governorate: String(order.governorate ?? ""),
      },
    });
    if (!intention.ok) {
      await supabase.from("paymob_payments").delete().eq("special_reference", specialReference);
      console.error(`[checkout] ${orderNumber}: could not open a Paymob payment - ${intention.error}`);
      return { ok: false, error: "card_unavailable" };
    }
    return { ok: true, data: { url: intention.url } };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

/** "Pay now" on the order page: the same payment, for the order's own shopper only. */
export async function payOrderByCard(orderNumber: string): Promise<ActionResult<{ url: string }>> {
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
  const { data } = await getServerSupabase()
    .from("store_orders")
    .select("phone")
    .eq("order_number", orderNumber)
    .maybeSingle();
  if (!data || !(await ownsOrder(String(data.phone ?? ""), orderNumber))) {
    return { ok: false, error: "order_not_found" };
  }
  return openCardPayment(orderNumber);
}

/**
 * One order, for the shopper it belongs to.
 *
 * Order numbers are short and sequential-looking, so this cannot be a lookup
 * anyone can walk - and until now it was: the action took a number and
 * returned the order, with its customer's name, phone and address. The
 * storefront page did no check, and the mobile route's own check happened
 * after this had already handed the row over.
 *
 * Three ways to be entitled to it, and they cover the three real callers:
 *
 *   the session cookie, for a signed-in shopper reading their own orders
 *   a bearer token, for the mobile app (the route still checks too)
 *   the one-order grant, for the confirmation page right after paying, when
 *   checkout skipped the code and there is no session
 *
 * phoneVariants, because orders written before numbers were normalized are
 * still the same shopper's.
 */
export async function getOrderByNumber(orderNumber: string): Promise<ActionResult<Row>> {
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
  try {
    const supabase = getServerSupabase();
    const { data, error } = await supabase
      .from("store_orders")
      .select("*, store_order_items(*)")
      .eq("order_number", orderNumber)
      .maybeSingle();
    if (error) return { ok: false, error: error.message };
    if (!data) return { ok: false, error: "order_not_found" };

    // Checked after the read because the entitlement depends on whose order it
    // is, and refused with the same message as a missing order so the reply
    // cannot be used to find out which order numbers exist.
    if (!(await ownsOrder(String(data.phone ?? ""), orderNumber))) {
      return { ok: false, error: "order_not_found" };
    }
    return { ok: true, data };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

/** The mobile app's bearer token, which arrives as a header like any other. */
function bearerTokenOf(h: Headers): string | null {
  const m = /^Bearer\s+(.+)$/i.exec((h.get("authorization") ?? "").trim());
  return m ? m[1].trim() : null;
}

/**
 * Whether this request belongs to the shopper whose order this is.
 *
 * The same question for reading an order and for changing it: a delivery slot
 * written here goes onto the order note the courier reads, so "who may write"
 * cannot be a weaker rule than "who may look".
 */
async function ownsOrder(phone: string, orderNumber: string): Promise<boolean> {
  const owner = phoneVariants(phone);
  const session = await getSessionPhone();
  if (session && owner.includes(session)) return true;

  const bearer = phoneFromToken(bearerTokenOf(await headers()));
  if (bearer && owner.includes(bearer)) return true;

  return mayViewOrder(orderNumber);
}
