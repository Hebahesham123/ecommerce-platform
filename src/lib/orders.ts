import { metaContentId } from "@/lib/meta-ids";
import "server-only";
import { orderLanguage, stampOrderLanguage } from "@/lib/order-language";
import { notifyOrderLater } from "@/lib/order-notifications-server";
import { cookies } from "next/headers";
import { getServerSupabase, isSupabaseConfigured } from "@/lib/supabase/server";
import { slotLabel, isBirthday } from "@/lib/offers";
import { normalizePhone, phoneVariants } from "@/lib/phone";
import {
  priceDiscounts,
  redeemDiscount,
  type DiscountLine,
} from "@/lib/discount-engine";
import { quoteShippingFor } from "@/lib/shipping-server";
import type { ShippingQuote } from "@/lib/shipping";
import { getSettingsSection } from "@/lib/settings-server";
import { codFeeFor, taxFrom, taxOn } from "@/lib/order-charges";
import { recordNudgeConversion } from "@/lib/nudge-service";
import { recordShopperOrder } from "@/lib/shopper-tracking";
import { recordSessionOrder } from "@/lib/analytics";
import { getPaymentMethods } from "@/lib/payments-server";
import { orderLine } from "@/lib/payments";
import { awardOrderSignatures } from "@/lib/loyalty/earn";
import { sendOrderPurchase } from "@/lib/meta-purchase";
import { sendGa4Purchase } from "@/lib/ga4";
import type { Channel } from "@/lib/channel";
import { repriceLines } from "@/lib/cart-pricing";
import { expandBundleLines } from "@/lib/bundles";
import { invalidateCatalog } from "@/lib/storefront-data";

/**
 * Placing an order — the one path, whichever surface asked.
 *
 * This used to live inside the storefront's server action, which meant a mobile
 * app could not reach it and would have needed its own copy. Two copies of
 * checkout is two copies of the pricing rules, the stock reservation, the
 * discount redemption and the ad attribution, drifting apart from the day they
 * are written — and the one place a store cannot afford drift is the till.
 *
 * So the web action and the API are both thin wrappers over this. All either
 * decides is who is asking and from where.
 */

export type ActionResult<T = void> =
  | { ok: true; data: T }
  | { ok: false; error: string };

export type CartLine = {
  itemId: string;
  productName: string;
  variantTitle: string | null;
  sku: string | null;
  imageUrl: string | null;
  price: number;
  quantity: number;
};

export type OrderPayload = {
  customerName: string;
  phone: string;
  email?: string | null; // needed so the supplier can email the checkout link
  governorate: string;
  city: string;
  address: string;
  note?: string;
  couponCode?: string | null;
  birthday?: string | null; // yyyy-mm-dd, saved to the customer profile
  deliverySpeed?: "standard" | "scheduled";
  deliveryDate?: string | null; // yyyy-mm-dd
  deliverySlot?: string | null; // slot id from DELIVERY_SLOTS
  giftWrap?: boolean;
  giftMessage?: string | null;
  /** The id of the method the shopper picked, from the Payments settings. */
  paymentMethod?: string | null;
  /**
   * The storefront language the order is placed in (a store_locales code).
   * Set by the server (the checkout's cookie, the app's ?lang), never trusted
   * as given: orderLanguage() keeps it to a published language.
   */
  language?: string | null;
  items: CartLine[];
};

type Row = Record<string, unknown>;

const ORDER_RELAY_WEBHOOK_URL =
  process.env.ORDER_RELAY_WEBHOOK_URL ||
  "https://n8n.srv1155688.hstgr.cloud/webhook/order-relay";

/**
 * Is today verifiably this customer's birthday?
 *
 * Only asked when the BIRTHDAY code is in play, and only ever answered from
 * the date saved on their profile. A date typed at checkout is a claim, not a
 * fact — honouring it would make the code "20% off, type any date", every day,
 * for anyone.
 */
export async function isBirthdayFor(
  supabase: ReturnType<typeof getServerSupabase>,
  phone: string,
  code: string | null | undefined,
): Promise<boolean> {
  if ((code || "").trim().toUpperCase() !== "BIRTHDAY") return false;
  const { data } = await supabase
    .from("store_customers")
    .select("birthday")
    .eq("phone", phone)
    .maybeSingle();
  return isBirthday(data?.birthday ? String(data.birthday) : null, new Date());
}

/**
 * Forward the order to n8n, which creates a draft order on the supplier's
 * Shopify store and emails the customer a checkout link. Never throws — a relay
 * problem must not fail an order that already succeeded here.
 */
async function fireOrderRelay(
  supabase: ReturnType<typeof getServerSupabase>,
  orderNumber: string,
  payload: OrderPayload,
  phone: string,
  email: string | null,
  total: number,
  channel: Channel,
): Promise<void> {
  try {
    const ids = [...new Set(payload.items.map((i) => i.itemId))];
    const { data: mapRows } = await supabase
      .from("inventory_items")
      .select("id, vendor, supplier_variant_id, supplier_url, supplier_title")
      .in("id", ids);
    const byId = new Map((mapRows ?? []).map((r: Row) => [String(r.id), r]));

    const items = payload.items.map((i) => {
      const m = byId.get(i.itemId) ?? {};
      return {
        title: i.productName,
        variantTitle: i.variantTitle,
        sku: i.sku,
        quantity: i.quantity,
        price: i.price,
        vendor: (m.vendor as string) ?? null,
        supplierVariantId: (m.supplier_variant_id as string) ?? null,
        supplierUrl: (m.supplier_url as string) ?? null,
        supplierTitle: (m.supplier_title as string) ?? null,
      };
    });

    await fetch(ORDER_RELAY_WEBHOOK_URL, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        orderNumber,
        total,
        channel,
        customer: {
          name: payload.customerName.trim(),
          phone,
          email,
          governorate: payload.governorate.trim() || null,
          city: payload.city.trim() || null,
          address: payload.address.trim() || null,
          note: payload.note?.trim() || null,
        },
        items,
      }),
    });
  } catch {
    // swallow — the order is already placed; relay is best-effort.
  }
}

export type PlaceOrderOptions = {
  /** Which surface is asking. Recorded on the order and used for ad attribution. */
  channel: Channel;
  /**
   * The shopper this caller has already authenticated, if any — a session
   * cookie on the web, a bearer token in the app. Never taken from the payload.
   */
  viewerPhone: string | null;
  /**
   * The app's visitor id, from its request header. The website's comes from
   * the bb_vid cookie, read here rather than passed in.
   */
  visitorId?: string | null;
  /**
   * An order an admin is placing on a customer's behalf, by completing a draft.
   *
   * THE ACTOR MUST COME FROM requireAdmin(), never from anything a client
   * sent. It is the only thing standing in for the verification check below:
   * the shop takes orders over WhatsApp from numbers that were never verified,
   * and without this they could not be placed at all. With it, the order
   * records who vouched for it.
   *
   * It also means the DRAFT's numbers are authoritative rather than the
   * catalogue's: a merchant overrides a price for a dented lid or waives the
   * shipping, and completion must honour what she agreed with the customer.
   *
   * And it switches off every effect that reads the CURRENT REQUEST. On
   * completion that request is the admin's browser, so the Meta purchase
   * event, the GA4 event and the hesitation-popup conversion would attribute
   * the sale to her - polluting the ad audiences the shop pays for and
   * inventing a phantom GA4 user with one purchase and no session.
   */
  manual?: {
    /** From requireAdmin(). */
    actor: string;
    /** The draft being completed, stamped on the order in the same transaction. */
    draftOrderId: string;
    /**
     * What she agreed to charge for delivery - often nothing. Here rather
     * than on the payload, so there is no field a client could set.
     */
    shipping: number;
    /**
     * The merchant's own reduction, with her reason. Not a coupon: a coupon
     * has a code, a budget and a redemption count, and this is "20 off
     * because the lid was dented". It is stamped on the order as
     * discount_amount with no code, so the discounts report does not count it
     * as a campaign redemption.
     *
     * The REASON is not here: 0076's audit row reads it off the draft itself,
     * which is where it already is. Passing it through would be a second copy
     * of a fact, travelling for no reason.
     */
    discount: number;
  } | null;
};

export async function placeOrderCore(
  payload: OrderPayload,
  opts: PlaceOrderOptions,
): Promise<ActionResult<{ orderNumber: string }>> {
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
  if (!payload.items.length) return { ok: false, error: "empty_cart" };

  try {
    const supabase = getServerSupabase();
    const ph = normalizePhone(payload.phone);

    // Verification is enforced here, not by the caller. Being signed in as this
    // number counts: that credential was only ever issued to a shopper we had
    // already recognised, so demanding a code again would be asking twice.
    const { data: verified } = await supabase
      .from("verified_phones")
      .select("phone")
      .eq("phone", ph)
      .maybeSingle();
    // An admin completing a draft vouches for the number. The shop takes
    // orders over WhatsApp from people who have never been through the code
    // screen, and without this they could not be placed at all. The actor
    // comes from requireAdmin() in the completion action and from nowhere
    // else - never from a payload - and it is recorded on the audit row, so
    // every such order says who vouched for it.
    //
    // Deliberately NOT written into verified_phones: that would hand somebody
    // a verified number they never proved, which would then work at web
    // checkout.
    if (!verified && opts.viewerPhone !== ph && !opts.manual) {
      return { ok: false, error: "not_verified" };
    }

    // Prices come from the database, never from the caller. The website's cart
    // lives in localStorage and the app's lives on a phone; both are editable
    // by whoever holds them, so neither gets to name a price.
    // A manual order carries prices a human agreed with a customer. Repricing
    // from the catalogue would quietly undo the discount she promised.
    const repriced: { ok: true; lines: CartLine[] } | { ok: false; error: string } =
      opts.manual
        ? { ok: true, lines: payload.items }
        : await repriceLines(payload.items);
    if (!repriced.ok) return { ok: false, error: repriced.error };
    // A bundle becomes its components (lib/bundles), so stock, fulfillment and
    // returns all work on the real pieces.
    const expanded = await expandBundleLines(repriced.lines);
    if (!expanded.ok) return { ok: false, error: expanded.error };
    const items = expanded.lines;

    const subtotal = items.reduce((s, i) => s + i.price * i.quantity, 0);

    // Price any coupon server-side — never trust a client for pricing. Reads
    // the merchant's own discounts table first, then the legacy built-ins.
    const isBday = await isBirthdayFor(supabase, ph, payload.couponCode);
    const lines: DiscountLine[] = items.map((i) => ({
      itemId: i.itemId,
      productName: i.productName,
      price: i.price,
      quantity: i.quantity,
    }));
    // A manual order's reduction is the merchant's, not a campaign's: no code
    // to validate, no budget to draw down, no redemption to count. A draft
    // carrying a coupon CODE would still go through validateDiscount as
    // normal - that path is untouched - but phase 1 drafts use this one.
    //
    // The typed code and the store's automatic discounts are priced together,
    // combined the way Shopify combines them (see discount-engine). `verdict`
    // is the code's own result, and only when the code is part of what applied.
    const priced = opts.manual
      ? null
      : await priceDiscounts(payload.couponCode, {
          subtotal,
          items: lines,
          phone: ph,
          birthday: isBday,
        });
    const verdict = priced?.code ? priced.codeVerdict : null;
    const discount = opts.manual
      ? Math.max(0, Math.min(Number(opts.manual.discount) || 0, subtotal))
      : priced?.amount ?? 0;
    const discountCode = opts.manual ? null : priced?.code ?? null;
    // Automatic discounts have no code; their titles go on the order instead.
    const automaticLabel = opts.manual
      ? null
      : (priced?.applied ?? []).filter((a) => a.automatic).map((a) => a.label).join(" + ") || null;

    // Delivery, from the merchant's Shipping settings rather than the zero
    // that used to sit here — every order, on the website and in the app,
    // shipped free regardless of what the Shipping screen said.
    //
    // Priced after the discount, because "free delivery over 1000" is a
    // statement about what the shopper spends, not about what the basket
    // listed before their coupon. A store with no zones configured still
    // quotes 0, so nothing changes until the Shipping screen is filled in.
    // A manual order's shipping is what she agreed on the phone - often
    // nothing. The quote below is for shoppers who did not negotiate.
    const delivery: ShippingQuote = opts.manual
      ? {
          cost: Math.max(0, Number(opts.manual.shipping) || 0),
          zone: "manual",
          rateName: "agreed with the customer",
          waived: (Number(opts.manual.shipping) || 0) === 0,
          configured: true,
          unmatched: false,
        }
      : await quoteShippingFor({
      goods: Math.max(0, subtotal - discount),
      governorate: payload.governorate,
      city: payload.city,
    });
    // A free-shipping discount waives the charge, unless the rate is above its
    // "exclude shipping rates over" amount.
    const shipFree =
      Boolean(priced?.freeShipping) &&
      (priced?.freeShippingMax == null || delivery.cost <= priced.freeShippingMax);
    const shipping = shipFree ? 0 : delivery.cost;

    // Which method they picked, needed before the total because paying cash
    // on delivery can carry a fee.
    const picked = payload.paymentMethod
      ? (await getPaymentMethods({ online: opts.channel === "web" && !opts.manual })).find(
          (m) => m.id === payload.paymentMethod,
        ) ?? null
      : null;

    const goods = Math.max(0, subtotal - discount);
    const codFee = codFeeFor(await getSettingsSection("payments"), picked?.kind);
    const tax = taxOn(taxFrom(await getSettingsSection("taxes")), {
      goods,
      shipping,
      governorate: payload.governorate,
    });

    // Tax is only added when the shelf prices do not already contain it. When
    // they do, `tax.amount` is the share already inside them — recorded on the
    // order for the books, but not charged twice.
    const total = Math.max(0, goods + shipping + codFee + (tax.included ? 0 : tax.amount));

    // Delivery schedule, gift options and the coupon fold into the merchant
    // note — all of it captured without a schema change.
    const noteParts: string[] = [];
    if (payload.note?.trim()) noteParts.push(payload.note.trim());
    if (payload.deliverySpeed === "scheduled" && payload.deliveryDate) {
      const slot = slotLabel(payload.deliverySlot, "ar");
      noteParts.push(`التوصيل: ${payload.deliveryDate}${slot ? ` (${slot})` : ""}`);
    } else {
      noteParts.push("التوصيل: قياسي (٢–٤ أيام)");
    }
    if (payload.giftWrap) {
      noteParts.push(
        `تغليف هدية${payload.giftMessage?.trim() ? `: "${payload.giftMessage.trim()}"` : ""}`,
      );
    }
    if (discountCode && discount > 0) noteParts.push(`كوبون ${discountCode} (−${discount})`);
    if (automaticLabel) noteParts.push(`خصم تلقائي: ${automaticLabel}`);
    if (shipFree && delivery.cost > 0) noteParts.push(`شحن مجاني (خصم)`);
    // How they mean to pay. Anything but cash needs somebody to ring them
    // before it ships, so the order says which it is rather than leaving the
    // shop to guess from a code.
    if (picked) {
      const line = orderLine(picked);
      if (line) noteParts.push(line);
    }
    // The charges that have no column of their own are written down the same
    // way the coupon is, so the shop can see what made up the total.
    if (shipping > 0) {
      noteParts.push(`الشحن: ${shipping}${delivery.zone ? ` (${delivery.zone})` : ""}`);
    } else if (delivery.waived) {
      noteParts.push("الشحن: مجاني");
    }
    if (codFee > 0) noteParts.push(`رسوم الدفع عند الاستلام: ${codFee}`);
    if (tax.amount > 0) {
      const pct = Math.round(tax.rate * 1000) / 10;
      noteParts.push(`ضريبة ${pct}%: ${tax.amount}${tax.included ? " (شاملة)" : ""}`);
    }
    const composedNote = noteParts.join(" | ") || null;

    // The single stock gate. Both channels reach the shelf through this one
    // transaction, which locks each item's levels and rolls the whole order
    // back if any line is short — so an app buyer and a web buyer contend for
    // the last unit properly instead of both getting it.
    // Security 2.2: claim the coupon use BEFORE the order is written. discount_claim locks the
    // code's row, so orders at the same moment can't all slip under its limit, and a
    // once-per-customer code can't be used twice by one phone. Given back below if the order
    // fails. If the function isn't installed yet (migration 0077), the old count-after is used.
    const isCampaign = Boolean(discountCode && discount > 0 && verdict?.ok && verdict.source === "table");
    let claimed = false;
    if (isCampaign) {
      const { data: claim, error: claimErr } = await supabase.rpc("discount_claim", {
        p_code: discountCode,
        p_phone: ph,
        p_phones: phoneVariants(ph),
      });
      if (!claimErr) {
        if (claim === "usage_limit") return { ok: false, error: "usage_limit" };
        if (claim === "already_used") return { ok: false, error: "already_used" };
        claimed = claim === "ok";
      }
    }
    const release = async () => {
      if (!claimed) return;
      try {
        await supabase.rpc("discount_release", { p_code: discountCode, p_phone: ph });
      } catch {
        /* best effort */
      }
    };

    const { data: placed, error: rpcErr } = await supabase.rpc("place_store_order", {
      // The number is the shop's to give, not this process's to invent. It is
      // handed out inside the same transaction that reserves the stock, so it
      // counts orders that happened rather than attempts that were made.
      p_order_number: null,
      p_customer_name: payload.customerName.trim(),
      p_phone: ph,
      p_governorate: payload.governorate.trim() || null,
      p_city: payload.city.trim() || null,
      p_address: payload.address.trim() || null,
      p_note: composedNote,
      p_subtotal: subtotal,
      p_shipping: shipping,
      p_total: total,
      // Written INSIDE the stock transaction, so a duplicate completion
      // collides on the unique index and the deduction rolls back with it. A
      // column stamped by a later UPDATE would leave the stock gone.
      p_draft_order_id: opts.manual?.draftOrderId ?? null,
      p_actor: opts.manual?.actor ?? null,
      p_items: items.map((i) => ({
        item_id: i.itemId,
        product_name: i.productName,
        variant_title: i.variantTitle,
        sku: i.sku,
        image_url: i.imageUrl,
        price: i.price,
        quantity: i.quantity,
      })),
    });
    if (rpcErr) {
      await release();
      if ((rpcErr.message || "").includes("insufficient_stock")) {
        return { ok: false, error: "out_of_stock" };
      }
      // Before 0024 the function returned a uuid and numbered nothing; saying
      // which migration is missing beats a Postgres signature error.
      if ((rpcErr.message || "").includes("order_counter_missing")) {
        return { ok: false, error: "migration_missing" };
      }
      return { ok: false, error: rpcErr.message };
    }

    // Stock just moved, so the storefront's cached catalog is now stale. Admin
    // stock edits already drop it (see inventory/actions.ts); an order is the
    // other way stock moves, and it used to leave the catalog serving the
    // pre-order count until its 120s TTL lapsed.
    invalidateCatalog();

    const orderNumber = String(
      (placed as { order_number?: string } | null)?.order_number ?? "",
    );
    if (!orderNumber) {
      await release();
      return { ok: false, error: "migration_missing" };
    }

    // Channel and discount are stamped after the fact so the stock function's
    // signature stays the one thing that never changes.
    const patch: Row = { channel: opts.channel };
    // A card paid at checkout is recorded as a card order from the start; the
    // payment itself lands on it when Paymob confirms it.
    if (picked?.kind === "online") patch.payment_method = "card";
    if (discountCode && discount > 0) {
      patch.discount_code = discountCode;
      patch.discount_amount = discount;
    } else if (automaticLabel && discount > 0) {
      // No code to record, but the reduction is real and the books need it.
      patch.discount_amount = discount;
    } else if (opts.manual && discount > 0) {
      // A manual reduction is stamped too, or the order's total would already
      // reflect a discount its own discount_amount said was zero - and every
      // report that subtracts one from the other would disagree with itself.
      // No code: it is not a campaign, and the discounts report must not count
      // it as a redemption.
      patch.discount_amount = discount;
    }
    const { error: stampErr } = await supabase
      .from("store_orders")
      .update(patch)
      .eq("order_number", orderNumber);
    // The order is placed and the stock is reserved — this is only the label,
    // so it must never fail the sale. But an app order silently filed as a web
    // one is a lie the dashboard has no way to notice, so say so in the log.
    if (stampErr) {
      console.error(
        `[orders] ${orderNumber}: could not stamp channel/discount — ${stampErr.message}. ` +
          "Run supabase/migrations/0019 and 0022.",
      );
    }
    // Redeeming draws down a campaign's budget, so it only applies to a
    // campaign. A manual order has no verdict and no code, so this is skipped
    // for it rather than being special-cased.
    if (isCampaign) {
      // Already counted by discount_claim above; only the old path counts it now.
      if (!claimed) await redeemDiscount(discountCode);
      // A Society reward carries the same code as the discount it minted, and
      // the checkout now offers her rewards directly - so one that has been
      // spent has to be marked spent, or it keeps being offered on every later
      // order and fails the moment she chooses it. A missed mark must never
      // fail a placed order, so it is allowed to go quiet.
      try {
        await supabase
          .from("user_rewards")
          .update({ status: "redeemed" })
          .eq("phone", ph)
          .eq("code", discountCode)
          .in("status", ["available", "claimed"]);
      } catch {
        /* the order stands whether or not the reward could be stamped */
      }
    }

    // The passwordless profile, so a returning shopper is autofilled next time
    // on whichever surface they come back through.
    const emailIn = payload.email?.trim() || null;
    await supabase.from("store_customers").upsert(
      {
        phone: ph,
        name: payload.customerName.trim() || null,
        ...(emailIn ? { email: emailIn } : {}),
        governorate: payload.governorate.trim() || null,
        city: payload.city.trim() || null,
        address: payload.address.trim() || null,
        ...(payload.birthday ? { birthday: payload.birthday } : {}),
        updated_at: new Date().toISOString(),
      },
      { onConflict: "phone" },
    );

    // The shopper's language, on the order and as the customer's preferred one
    // (0101): every message about this order goes out in it.
    await stampOrderLanguage(supabase, orderNumber, ph, await orderLanguage(payload.language)).catch(() => {});

    let relayEmail = emailIn;
    if (!relayEmail) {
      const { data: prof } = await supabase
        .from("store_customers")
        .select("email")
        .eq("phone", ph)
        .maybeSingle();
      relayEmail = (prof?.email as string) ?? null;
    }

    // ---- effects that read THIS request --------------------------------
    // On a draft completion the current request is the ADMIN's: her IP, her
    // user agent, her _fbp cookie, her bb_vid. Sending these would tell Meta
    // and GA4 that she bought the order, which corrupts the audiences the shop
    // pays to advertise to and attributes a customer's purchase to a member of
    // staff. There is no honest way to rebuild them from a draft - the customer
    // was never in a browser - so they are skipped, and the order is simply not
    // an ad conversion.
    if (!opts.manual) {
    // Tell Meta, using whichever dataset belongs to this channel.
    await sendOrderPurchase({
      orderNumber,
      total,
      phone: ph,
      email: relayEmail,
      customerName: payload.customerName,
      city: payload.city,
      channel: opts.channel,
      contentIds: [...new Set(payload.items.map((i) => metaContentId(i.sku, i.itemId)))],
      numItems: payload.items.reduce((n, i) => n + i.quantity, 0),
    });

    // Tell GA4 too, server-side (Measurement Protocol). Same authoritative
    // total and repriced lines the Meta purchase used, so both platforms count
    // the same sale. Best-effort — sendGa4Purchase swallows its own errors, and
    // the extra .catch keeps a rejected promise from ever touching the order.
    await sendGa4Purchase({
      orderNumber,
      value: total,
      currency: "EGP",
      items: items.map((i) => ({
        item_id: i.sku || i.itemId,
        item_name: i.productName,
        price: i.price,
        quantity: i.quantity,
      })),
    }).catch(() => {});
    }
    // ---- end of the request-reading effects ------------------------------

    // Close the loop on the hesitation popup. Web only: the visitor cookie it
    // keys on is written by the storefront's own script.
    let shopperVisitor = opts.manual ? null : (opts.visitorId ?? null);
    if (opts.channel === "web" && !opts.manual) {
      try {
        const visitorId = (await cookies()).get("bb_vid")?.value ?? null;
        shopperVisitor = shopperVisitor ?? visitorId;
        await recordNudgeConversion({ visitorId, code: discountCode, orderNumber, orderTotal: total });
      } catch {
        /* attribution is never worth failing an order over */
      }
    }

    // On her timeline, and every basket she had open closed. KEPT for a
    // manual order, with no visitor id: recordShopperOrder reads no cookies
    // and falls back to keying the event on the phone, so the order lands on
    // the customer's timeline rather than on a browser's.
    await recordShopperOrder({
      visitorId: shopperVisitor,
      phone: ph,
      // Her own channel, not narrowed to web-or-app: this event is what the
      // customer's activity timeline reads, and an order taken on WhatsApp
      // showing as "Website" there reads as the customer having ordered it
      // herself.
      channel: opts.channel,
      orderNumber,
      total,
      itemCount: payload.items.reduce((n, i) => n + i.quantity, 0),
    });
    // Analytics: the visit that bought, and where the order came from.
    if (shopperVisitor) await recordSessionOrder(shopperVisitor, orderNumber, total);

    await fireOrderRelay(supabase, orderNumber, payload, ph, relayEmail, total, opts.channel);

    // Beauty Bar Society: award signatures for the order (idempotent by order
    // number), advance the vault and count the streak month. Never fails a
    // placed order — awardOrderSignatures catches its own errors.
    await awardOrderSignatures(ph, { orderNumber, total }).catch(() => {});

    // The order confirmation, in the order's language (only when Settings →
    // Notifications sends it automatically). Never waits on the mailbox.
    notifyOrderLater("order_confirmation", orderNumber);

    return { ok: true, data: { orderNumber } };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}
