import { giftCardBalance } from "@/app/store/gift-card-actions";
import { fail, fromResult } from "@/lib/api/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * What is left on a gift card, for the app's checkout screen.
 *
 * No sign-in required: a gift card is a bearer instrument, and whoever holds
 * the code is entitled to know what is on it — the same rule as the website.
 * The protection is the code's ~78 bits and the strict rate limit inside
 * giftCardBalance, which refuses rather than allows when the limiter cannot
 * answer.
 *
 * Spending one is deliberately not here. That happens inside
 * POST /api/storefront/orders, in the same request that creates the order, so
 * there is no gap in which a client decides whether the card gets used.
 */
export async function GET(request: Request) {
  const code = new URL(request.url).searchParams.get("code") ?? "";
  if (!code.trim()) return fail("missing_code");
  return fromResult(await giftCardBalance(code));
}
