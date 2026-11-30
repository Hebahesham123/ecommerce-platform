import "server-only";

import { getServerSupabase, isSupabaseConfigured } from "@/lib/supabase/server";
import { clientIp, hitStrict, LIMITS } from "@/lib/rate-limit";
import { giftCardCodeHash, looksLikeGiftCardCode } from "@/lib/gift-cards";

type Result<T> = { ok: true; data: T } | { ok: false; error: string };

/**
 * Spend a card on an order that has just been created.
 *
 * Not a server action, on purpose. It lives here rather than in a "use
 * server" file because every export of one of those is a POST endpoint
 * anybody can call by id, and this one needs no endpoint of its own: it is
 * called by placeOrder, inside the same request that made the order, so there
 * is no moment where the client decides whether the card gets used. A card
 * must also never be spent against an order that failed to be created, which
 * is why it runs after and not before.
 *
 * Everything that matters happens in gift_card_redeem: the order row is locked
 * before the card, the amount is capped at what the order still needs and what
 * the card holds, and a second submit for the same card and order returns what
 * the first one did instead of spending again.
 */
export async function redeemGiftCardForOrder(
  orderNumber: string,
  code: string,
): Promise<Result<{ last4: string; taken: number; remaining: number }>> {
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
  if (!looksLikeGiftCardCode(code)) return { ok: false, error: "gift_card_not_found" };

  const ip = await clientIp();
  if (ip) {
    const okIp = await hitStrict(
      `gc:redeem:ip:${ip}`,
      LIMITS.giftCardRedeemPerIp.max,
      LIMITS.giftCardRedeemPerIp.windowSeconds,
    );
    if (!okIp) return { ok: false, error: "too_many_attempts" };
  }

  try {
    const { data, error } = await getServerSupabase().rpc("gift_card_redeem", {
      p_code_hash: giftCardCodeHash(code),
      p_order_number: orderNumber,
      p_amount: null,
      p_actor: null,
    });
    if (error) {
      // The function raises a named reason; pass it through so checkout can say
      // something useful, but never anything that distinguishes "this code does
      // not exist" from "this code is not yours".
      return { ok: false, error: error.message };
    }
    const row = (data ?? {}) as Record<string, unknown>;
    return {
      ok: true,
      data: {
        last4: String(row.last4 ?? ""),
        taken: Number(row.taken ?? 0),
        remaining: Number(row.remaining ?? 0),
      },
    };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}
