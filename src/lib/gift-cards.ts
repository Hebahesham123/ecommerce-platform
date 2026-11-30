import "server-only";

import { createHash, randomBytes } from "node:crypto";

/**
 * Gift card codes.
 *
 * The code is the card: whoever holds it can spend it, exactly as a Shopify
 * gift card works. So two things matter — that it cannot be guessed, and that
 * it is never stored anywhere it could be read back.
 */

/**
 * Thirty characters, with every pair anyone confuses removed: no 0 or O, no 1
 * or I or L, no U (which people read as V in print). A code gets read off a
 * screen, written on a card and typed by someone in a hurry.
 */
const ALPHABET = "23456789ABCDEFGHJKMNPQRSTVWXYZ";
const LENGTH = 16;

/** log2(30) × 16 ≈ 78 bits. */
export const CODE_ENTROPY_BITS = Math.round(Math.log2(ALPHABET.length) * LENGTH);

/**
 * A new code.
 *
 * Rejection sampling, not modulo: `byte % 30` would make the first sixteen
 * characters of the alphabet about 7% likelier than the rest, which is a
 * pointless gift to anyone guessing. Bytes that would bias the result are
 * thrown away instead.
 */
export function newGiftCardCode(): string {
  const limit = Math.floor(256 / ALPHABET.length) * ALPHABET.length;
  let out = "";
  while (out.length < LENGTH) {
    for (const b of randomBytes(LENGTH * 2)) {
      if (b >= limit) continue;
      out += ALPHABET[b % ALPHABET.length];
      if (out.length === LENGTH) break;
    }
  }
  return out;
}

/**
 * The code as the database knows it.
 *
 * Anything that is not an alphabet character is dropped, so the merchant can
 * print `4F2K-9XRT-...` and the shopper can type it with dashes, spaces, in
 * lower case, or none of those.
 */
export function normalizeGiftCardCode(code: string): string {
  const up = String(code ?? "").toUpperCase();
  let out = "";
  for (const ch of up) if (ALPHABET.includes(ch)) out += ch;
  return out;
}

/** How a code is written down for a human: 4F2K-9XRT-7BCD-MNPQ. */
export function formatGiftCardCode(code: string): string {
  const n = normalizeGiftCardCode(code);
  return (n.match(/.{1,4}/g) ?? []).join("-");
}

/**
 * The lookup key.
 *
 * SHA-256 of the normalised code, and nothing else. No pepper, on purpose: a
 * pepper only helps against guessing a low-entropy secret, and at ~78 bits
 * there is nothing to guess. What a pepper WOULD add is a key that can never
 * be rotated, because the plaintext it protects is gone the moment the card is
 * issued — the same trap as 1.6, except unfixable. Long-lived money must not
 * depend on a key anybody may want to change.
 *
 * The hash is also the only form that leaves this process: the plaintext is
 * never a SQL parameter, so it cannot turn up in pg_stat_statements, a query
 * log or a parameter dump.
 */
export function giftCardCodeHash(code: string): string {
  return createHash("sha256").update(normalizeGiftCardCode(code)).digest("hex");
}

/** The last four characters, which is all that is kept for identifying a card. */
export function giftCardLast4(code: string): string {
  return normalizeGiftCardCode(code).slice(-4);
}

/** A plausible code at all? Checked before a database lookup so a typo costs nothing. */
export function looksLikeGiftCardCode(code: string): boolean {
  return normalizeGiftCardCode(code).length === LENGTH;
}

export type GiftCardStatus = "active" | "spent" | "expired" | "disabled";

/**
 * Status, derived rather than stored.
 *
 * A status column is a second truth: the bug it produces is a card reading
 * "active" with nothing on it, or "spent" with 50 EGP left. These three facts
 * are the status, so they are read together wherever it is needed.
 *
 * Order matters. Disabled beats everything — it is a decision somebody made.
 * Expired beats spent, so an expired empty card reads as expired, which is
 * what the merchant needs to know before issuing a replacement.
 */
export function giftCardStatus(card: {
  remaining: number;
  expiresAt?: string | null;
  disabledAt?: string | null;
}): GiftCardStatus {
  if (card.disabledAt) return "disabled";
  if (card.expiresAt && new Date(card.expiresAt).getTime() <= Date.now()) return "expired";
  if (Number(card.remaining) <= 0) return "spent";
  return "active";
}
