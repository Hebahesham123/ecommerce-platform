import "server-only";

import { getServerSupabase, isSupabaseConfigured } from "@/lib/supabase/server";
import { normalizePhone } from "@/lib/phone";
import { clientIp, hit, LIMITS } from "@/lib/rate-limit";
import { generateOtp, hashOtp, OTP_TTL_MS } from "@/lib/otp-code";
import { OTP_RESEND_SECONDS } from "@/lib/otp-timing";
import type { ActionResult } from "@/lib/orders";

// Where n8n takes the code and the number and sends the WhatsApp / SMS.
const OTP_WEBHOOK_URL =
  process.env.OTP_WEBHOOK_URL || "https://n8n.srv1155688.hstgr.cloud/webhook/send-otp-server";

/**
 * Make a code, keep only its hash in otp_codes, and ask n8n to deliver it.
 * Always sends: deciding WHETHER this number should get a code (sign up,
 * sign in, checkout) is the caller's job. Not a server action, so nobody can
 * call it directly from a browser.
 *
 * Limits, in order: one code per number per OTP_RESEND_SECONDS, then 3 per
 * number per 10 minutes, 20 per IP per hour, and a store-wide hourly ceiling.
 * `sent` is whether n8n accepted the delivery. The code is never returned or
 * logged.
 */
export async function deliverOtp(
  phone: string,
  channel: "whatsapp" | "sms" = "whatsapp",
): Promise<ActionResult<{ sent: boolean }>> {
  if (!isSupabaseConfigured()) return { ok: false, error: "not_configured" };
  try {
    const supabase = getServerSupabase();
    const ph = normalizePhone(phone);
    if (ph.replace(/\D/g, "").length < 12) return { ok: false, error: "invalid_phone" };
    const ch = channel === "sms" ? "sms" : "whatsapp";

    // A second code inside a minute is refused before it counts towards the rest.
    if (!(await hit(`otp-gap:phone:${ph}`, 1, OTP_RESEND_SECONDS))) {
      return { ok: false, error: "resend_too_soon" };
    }
    const ip = await clientIp();
    const allowed =
      (await hit(`otp-send:phone:${ph}`, LIMITS.otpSendPerPhone.max, LIMITS.otpSendPerPhone.windowSeconds)) &&
      (!ip || (await hit(`otp-send:ip:${ip}`, LIMITS.otpSendPerIp.max, LIMITS.otpSendPerIp.windowSeconds))) &&
      (await hit("otp-send:global", LIMITS.otpSendGlobal.max, LIMITS.otpSendGlobal.windowSeconds));
    if (!allowed) return { ok: false, error: "too_many_requests" };

    // Without the secret anyone could make our WhatsApp number message any
    // phone, so no secret = no sending at all.
    const secret = process.env.OTP_WEBHOOK_SECRET;
    if (!secret) return { ok: false, error: "otp_not_configured" };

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
