"use server";

import { getServerSupabase, isSupabaseConfigured } from "@/lib/supabase/server";
import { clientIp, hitStrict, LIMITS } from "@/lib/rate-limit";
import {
  giftCardCodeHash,
  giftCardStatus,
  looksLikeGiftCardCode,
  type GiftCardStatus,
} from "@/lib/gift-cards";

export type ActionResult<T = void> =
  | { ok: true; data: T }
  | { ok: false; error: string };

export type GiftCardBalance = {
  last4: string;
  remaining: number;
  currency: string;
  expiresAt: string | null;
  status: GiftCardStatus;
};

/**
 * What is left on a card, for whoever holds the code.
 *
 * Deliberately thin: the last four characters, the balance, the currency and
 * the expiry. Not the id, not who it was issued to, not its history — none of
 * which the holder needs and all of which would be worth collecting.
 *
 * Rate limited STRICTLY. A code is worth money and a wrong guess costs an
 * attacker nothing, so unlike checkout this refuses when the limiter itself is
 * unavailable: being told to try again in a minute is a small price, and an
 * unmetered guessing endpoint is not. ~78 bits of entropy is the real defence;
 * the limit is what stops anyone trying at speed.
 */
export async function giftCardBalance(code: string): Promise<ActionResult<GiftCardBalance>> {
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };

  // Shape first, so a typo never reaches the database or the limiter.
  if (!looksLikeGiftCardCode(code)) return { ok: false, error: "gift_card_not_found" };

  const ip = await clientIp();
  if (ip) {
    const okIp = await hitStrict(
      `gc:check:ip:${ip}`,
      LIMITS.giftCardCheckPerIp.max,
      LIMITS.giftCardCheckPerIp.windowSeconds,
    );
    if (!okIp) return { ok: false, error: "too_many_attempts" };
  }
  const okAll = await hitStrict(
    "gc:check:all",
    LIMITS.giftCardCheckGlobal.max,
    LIMITS.giftCardCheckGlobal.windowSeconds,
  );
  if (!okAll) return { ok: false, error: "too_many_attempts" };

  try {
    const { data, error } = await getServerSupabase()
      .from("gift_cards")
      .select("code_last4, remaining, currency, expires_at, disabled_at")
      .eq("code_hash", giftCardCodeHash(code))
      .maybeSingle();
    if (error) return { ok: false, error: error.message };
    if (!data) return { ok: false, error: "gift_card_not_found" };

    const row = data as Record<string, unknown>;
    return {
      ok: true,
      data: {
        last4: String(row.code_last4 ?? ""),
        remaining: Number(row.remaining ?? 0),
        currency: String(row.currency ?? "EGP"),
        expiresAt: row.expires_at == null ? null : String(row.expires_at),
        status: giftCardStatus({
          remaining: Number(row.remaining ?? 0),
          expiresAt: row.expires_at == null ? null : String(row.expires_at),
          disabledAt: row.disabled_at == null ? null : String(row.disabled_at),
        }),
      },
    };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}
