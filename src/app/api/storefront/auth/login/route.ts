import { fail } from "@/lib/api/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Signing in with a phone number alone is gone: knowing someone's number must
 * not open their orders, addresses and points. Sign in with a code instead:
 * /auth/request-code (with a channel), then /auth/verify, which returns the
 * token. Kept only to answer old app builds clearly.
 */
export async function POST() {
  return fail("code_required", 410);
}
