"use server";

import { revalidatePath } from "next/cache";
import { getServerSupabase, isSupabaseConfigured } from "@/lib/supabase/server";
import { requireAdmin, requireWrite } from "@/lib/admin-guard";
import {
  formatGiftCardCode,
  giftCardCodeHash,
  giftCardLast4,
  giftCardStatus,
  newGiftCardCode,
  type GiftCardStatus,
} from "@/lib/gift-cards";
import { cairoTomorrow, isExpiryAllowed } from "@/lib/gift-card-dates";
import { maskPhone } from "@/lib/mask";

export type ActionResult<T = void> =
  | { ok: true; data: T }
  | { ok: false; error: string };

export type GiftCard = {
  id: string;
  last4: string;
  initialBalance: number;
  remaining: number;
  currency: string;
  status: GiftCardStatus;
  expiresAt: string | null;
  disabledAt: string | null;
  /** Masked. The full number is never needed to run a gift card. */
  customerPhone: string;
  issuedBy: string | null;
  note: string | null;
  createdAt: string;
};

export type GiftCardMovement = {
  id: string;
  kind: "issue" | "redeem" | "refund" | "adjust";
  amount: number;
  orderNumber: string | null;
  actor: string | null;
  note: string | null;
  createdAt: string;
};

type Row = Record<string, unknown>;
const num = (v: unknown): number => Number(v ?? 0);
const str = (v: unknown): string | null => (v == null ? null : String(v));

function toCard(r: Row): GiftCard {
  return {
    id: String(r.id),
    last4: String(r.code_last4 ?? ""),
    initialBalance: num(r.initial_balance),
    remaining: num(r.remaining),
    currency: String(r.currency ?? "EGP"),
    status: giftCardStatus({
      remaining: num(r.remaining),
      expiresAt: str(r.expires_at),
      disabledAt: str(r.disabled_at),
    }),
    expiresAt: str(r.expires_at),
    disabledAt: str(r.disabled_at),
    customerPhone: maskPhone(str(r.customer_phone)),
    issuedBy: str(r.issued_by),
    note: str(r.note),
    createdAt: String(r.created_at ?? ""),
  };
}

/**
 * Issue a card.
 *
 * The code is generated here, hashed here, and returned ONCE. Nothing stores
 * it: not this function, not the database, not the audit row. If the merchant
 * loses it before sending it on, the card is replaced rather than recovered —
 * which is what `replaceGiftCard` is for.
 */
export async function issueGiftCard(input: {
  amount: number;
  expiresAt?: string | null;
  customerPhone?: string | null;
  note?: string | null;
}): Promise<ActionResult<{ cardId: string; code: string; last4: string }>> {
  const actor = await requireWrite("products");
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };

  const amount = Number(input.amount);
  if (!Number.isFinite(amount) || amount <= 0) return { ok: false, error: "amount_must_be_positive" };

  // Checked here as well as in the form and in gift_card_issue. The form can
  // be bypassed - a server action is a POST endpoint - and the database check
  // is the one that cannot be, but a refusal here gives the merchant a
  // sentence instead of a Postgres error.
  if (!isExpiryAllowed(input.expiresAt)) {
    return { ok: false, error: `expiry_must_be_after_today:${cairoTomorrow()}` };
  }

  try {
    const supabase = getServerSupabase();

    // A fresh code can in principle collide with one already issued. At ~78
    // bits it will not, but "will not" is not "cannot", and the unique index
    // is the thing that decides — so a collision is retried rather than
    // reported to the merchant as a failure.
    let lastError = "";
    for (let attempt = 0; attempt < 5; attempt++) {
      const code = newGiftCardCode();
      const { data, error } = await supabase.rpc("gift_card_issue", {
        p_code_hash: giftCardCodeHash(code),
        p_code_last4: giftCardLast4(code),
        p_amount: amount,
        p_expires_on: input.expiresAt || null,
        p_customer_phone: input.customerPhone || null,
        p_note: input.note || null,
        p_actor: actor,
      });
      if (!error) {
        revalidatePath("/gift-cards");
        return {
          ok: true,
          data: {
            cardId: String((data as Row)?.card_id ?? ""),
            // Formatted for printing or sending. The only time it exists.
            code: formatGiftCardCode(code),
            last4: giftCardLast4(code),
          },
        };
      }
      lastError = error.message;
      if (!/duplicate key|unique/i.test(error.message)) break;
    }
    return { ok: false, error: lastError || "could_not_issue" };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

export async function listGiftCards(): Promise<ActionResult<GiftCard[]>> {
  await requireAdmin("products");
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
  try {
    const { data, error } = await getServerSupabase()
      .from("gift_cards")
      .select("*")
      .order("created_at", { ascending: false })
      .limit(500);
    if (error) return { ok: false, error: error.message };
    return { ok: true, data: (data ?? []).map((r) => toCard(r as Row)) };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

/** One card's ledger: every movement, which is the only record of its balance. */
export async function giftCardHistory(cardId: string): Promise<ActionResult<GiftCardMovement[]>> {
  await requireAdmin("products");
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
  try {
    const { data, error } = await getServerSupabase()
      .from("gift_card_movements")
      .select("id, kind, amount, order_number, actor, note, created_at")
      .eq("card_id", cardId)
      .order("created_at", { ascending: true });
    if (error) return { ok: false, error: error.message };
    return {
      ok: true,
      data: (data ?? []).map((r) => {
        const row = r as Row;
        return {
          id: String(row.id),
          kind: String(row.kind) as GiftCardMovement["kind"],
          amount: num(row.amount),
          orderNumber: str(row.order_number),
          actor: str(row.actor),
          note: str(row.note),
          createdAt: String(row.created_at ?? ""),
        };
      }),
    };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

/** Add to or take from a balance, with a reason. Audited in the same transaction. */
export async function adjustGiftCard(
  cardId: string,
  amount: number,
  note: string,
): Promise<ActionResult<{ remaining: number }>> {
  const actor = await requireWrite("products");
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
  if (!Number.isFinite(Number(amount)) || Number(amount) === 0) {
    return { ok: false, error: "amount_must_not_be_zero" };
  }
  if (!String(note ?? "").trim()) return { ok: false, error: "note_required" };
  try {
    const { data, error } = await getServerSupabase().rpc("gift_card_adjust", {
      p_card_id: cardId,
      p_amount: Number(amount),
      p_note: String(note).trim(),
      p_actor: actor,
    });
    if (error) return { ok: false, error: error.message };
    revalidatePath("/gift-cards");
    return { ok: true, data: { remaining: num((data as Row)?.remaining) } };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

/**
 * Switch a card off.
 *
 * Not a delete: the ledger stays, and so does the row, because a disabled card
 * is still the explanation for money that moved. A disabled card refuses a
 * redemption and refuses to take a refund — see the migration for why the
 * second one is deliberate.
 */
export async function setGiftCardDisabled(
  cardId: string,
  disabled: boolean,
): Promise<ActionResult> {
  const actor = await requireWrite("products");
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
  try {
    const supabase = getServerSupabase();
    const { data: before } = await supabase
      .from("gift_cards")
      .select("code_last4, disabled_at, remaining")
      .eq("id", cardId)
      .maybeSingle();
    if (!before) return { ok: false, error: "gift_card_not_found" };

    const { error } = await supabase
      .from("gift_cards")
      .update({ disabled_at: disabled ? new Date().toISOString() : null })
      .eq("id", cardId);
    if (error) return { ok: false, error: error.message };

    // This one is a plain column write rather than a money function, so the
    // audit row is written here. It is still the same transaction from the
    // database's point of view only in the sense that nothing moved — no
    // balance changed, so there is nothing that could half-happen.
    await supabase.from("admin_audit").insert({
      actor,
      action: disabled ? "giftcard.disable" : "giftcard.enable",
      subject: cardId,
      summary: `${disabled ? "disabled" : "re-enabled"} gift card ••••${String(
        (before as Row).code_last4 ?? "",
      )} with ${num((before as Row).remaining)} EGP on it`,
      meta: { card_id: cardId, last4: String((before as Row).code_last4 ?? "") },
    });

    revalidatePath("/gift-cards");
    return { ok: true, data: undefined };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

/**
 * Replace a lost code.
 *
 * A code is shown once, so there is no way to look it up again — only to move
 * the balance onto a new code and switch the old one off. One transaction, so
 * the money is never on both cards or on neither.
 */
export async function replaceGiftCard(
  cardId: string,
): Promise<ActionResult<{ cardId: string; code: string; last4: string; remaining: number }>> {
  const actor = await requireWrite("products");
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
  try {
    const supabase = getServerSupabase();
    let lastError = "";
    for (let attempt = 0; attempt < 5; attempt++) {
      const code = newGiftCardCode();
      const { data, error } = await supabase.rpc("gift_card_replace", {
        p_old_card_id: cardId,
        p_code_hash: giftCardCodeHash(code),
        p_code_last4: giftCardLast4(code),
        p_actor: actor,
      });
      if (!error) {
        revalidatePath("/gift-cards");
        return {
          ok: true,
          data: {
            cardId: String((data as Row)?.card_id ?? ""),
            code: formatGiftCardCode(code),
            last4: giftCardLast4(code),
            remaining: num((data as Row)?.remaining),
          },
        };
      }
      lastError = error.message;
      if (!/duplicate key|unique/i.test(error.message)) break;
    }
    return { ok: false, error: lastError || "could_not_replace" };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

/**
 * Refund part of an order back to the gift card that paid for it.
 *
 * Called from the refund dialog with the portion the admin chose for the card.
 * The token is the refund's own, so two partial refunds on one order are two
 * refunds, and a retried submit is still one.
 */
export async function refundToGiftCard(
  orderNumber: string,
  amount: number,
  refundToken: string,
): Promise<ActionResult<{ credited: number; cards: { last4: string; amount: number }[] }>> {
  const actor = await requireWrite("products");
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
  if (!Number.isFinite(Number(amount)) || Number(amount) <= 0) {
    return { ok: false, error: "amount_must_be_positive" };
  }
  if (!String(refundToken ?? "").trim()) return { ok: false, error: "refund_token_required" };
  try {
    const { data, error } = await getServerSupabase().rpc("gift_card_refund_for_order", {
      p_order_number: orderNumber,
      p_amount: Number(amount),
      p_refund_token: String(refundToken).trim(),
      p_actor: actor,
    });
    if (error) return { ok: false, error: error.message };
    const row = (data ?? {}) as Row;
    revalidatePath("/orders");
    revalidatePath("/gift-cards");
    return {
      ok: true,
      data: {
        credited: num(row.credited),
        cards: Array.isArray(row.cards)
          ? (row.cards as Row[]).map((c) => ({ last4: String(c.last4 ?? ""), amount: num(c.amount) }))
          : [],
      },
    };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

/**
 * What the gift cards on an order could take back, so the refund dialog can
 * offer card-first and show the number.
 *
 * Card first is the default because money that arrived as a gift card cannot
 * be handed back as cash, while cash can always be refunded.
 */
export async function giftCardRefundCapacity(
  orderNumber: string,
): Promise<ActionResult<{ capacity: number; cards: { last4: string; net: number }[] }>> {
  await requireAdmin("products");
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
  try {
    const supabase = getServerSupabase();
    const { data, error } = await supabase
      .from("gift_card_movements")
      .select("card_id, amount, kind, gift_cards(code_last4)")
      .eq("order_number", orderNumber)
      .in("kind", ["redeem", "refund"]);
    if (error) return { ok: false, error: error.message };

    const byCard = new Map<string, { last4: string; net: number }>();
    for (const r of (data ?? []) as Row[]) {
      const id = String(r.card_id);
      const last4 = String((r.gift_cards as Row | null)?.code_last4 ?? "");
      const prev = byCard.get(id) ?? { last4, net: 0 };
      // Redemptions are negative and refunds positive, so the negated sum is
      // what this card still has sitting in this order.
      prev.net -= num(r.amount);
      byCard.set(id, prev);
    }
    const cards = [...byCard.values()].filter((c) => c.net > 0);
    return {
      ok: true,
      data: { capacity: cards.reduce((s, c) => s + c.net, 0), cards },
    };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}
