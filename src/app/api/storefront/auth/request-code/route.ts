import { deliverOtp } from "@/lib/otp-delivery";
import { bodyOf, fail, fromResult, ok, str } from "@/lib/api/http";
import { normalizePhone } from "@/lib/phone";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Step 1 of signing in or up in the app: check a number, then send it a code.
 *
 *   no `channel`  → nothing is sent.
 *       needs_code        ask WhatsApp or SMS, then call again with `channel`
 *     (`already_verified`, which used to sign a known number in with no code,
 *      is never returned any more: every sign-in proves the number.)
 *
 *   `channel`     → send it.
 *       sent              a code is on its way
 *       not_delivered     the webhook refused; do not sit on a code screen
 *       resend_too_soon   (error) a code went out under a minute ago
 *
 * Step 2 is /auth/verify, the only place a token is handed out. The website
 * signs in the same way, and a number verified here is verified there too.
 */
export async function POST(request: Request) {
  const body = await bodyOf(request);
  const phone = str(body.phone, 40);
  if (!phone) return fail("missing_phone");

  const normalized = normalizePhone(phone);
  if (normalized.replace(/\D/g, "").length < 12) return fail("invalid_phone");

  const asked = str(body.channel, 12);
  if (!asked) return ok({ status: "needs_code" as const, phone: normalized });

  const channel = asked === "sms" ? "sms" : "whatsapp";
  const res = await deliverOtp(normalized, channel);
  if (!res.ok) return fromResult(res);

  return ok({
    status: res.data.sent ? ("sent" as const) : ("not_delivered" as const),
    phone: normalized,
    channel,
  });
}
