import { getServerSupabase, isSupabaseConfigured } from "@/lib/supabase/server";
import { siteBase } from "@/lib/email-links";

export const dynamic = "force-dynamic";

/**
 * Unsubscribe from marketing email.
 *
 *  GET   the link in the footer: a page with one button. Not unsubscribing on
 *        GET is deliberate — mail scanners open every link in an email, and
 *        would unsubscribe people who never asked.
 *  POST  the button, and the inbox's own one-click "Unsubscribe" (RFC 8058,
 *        List-Unsubscribe-Post), which Gmail and Yahoo require for bulk mail.
 */

const page = (title: string, body: string, form = "") => `<!doctype html><html lang="ar" dir="auto"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title>
<style>body{margin:0;background:#f6f3ef;font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#2b2420}main{max-width:440px;margin:12vh auto;padding:32px 24px;background:#fff;border-radius:18px;text-align:center;box-shadow:0 10px 40px rgba(0,0,0,.06)}h1{font-size:20px;margin:0 0 10px}p{color:#6b625b;line-height:1.6;margin:0 0 6px;font-size:14px}button{margin-top:18px;background:#2b2420;color:#fff;border:0;border-radius:999px;padding:12px 26px;font-size:14px;cursor:pointer}a{color:#8a5a3b}</style></head>
<body><main><h1>${title}</h1>${body}${form}<p style="margin-top:22px"><a href="${siteBase()}/shop">BeautyBar</a></p></main></body></html>`;

const html = (s: string, status = 200) => new Response(s, { status, headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });

async function find(token: string) {
  if (!isSupabaseConfigured() || !token || token.length > 64) return null;
  const { data } = await getServerSupabase().from("email_sends").select("id,email,campaign_id,unsubscribed_at").eq("token", token).maybeSingle();
  return data;
}

export async function GET(_req: Request, ctx: { params: Promise<{ token: string }> }) {
  const { token } = await ctx.params;
  const s = await find(token).catch(() => null);
  if (!s) return html(page("الرابط غير صالح · Link not valid", "<p>هذا الرابط لم يعد يعمل.</p><p>This link no longer works.</p>"), 404);
  if (s.unsubscribed_at)
    return html(page("تم إلغاء الاشتراك · Unsubscribed", `<p>لن تصلك رسائل تسويقية على ${s.email}.</p><p>You won't get marketing emails at ${s.email}.</p>`));
  return html(
    page(
      "إلغاء الاشتراك · Unsubscribe",
      `<p>إيقاف الرسائل التسويقية إلى <b>${s.email}</b>؟</p><p>Stop marketing emails to <b>${s.email}</b>?</p>`,
      `<form method="post"><button type="submit">إلغاء الاشتراك · Unsubscribe</button></form>`,
    ),
  );
}

export async function POST(_req: Request, ctx: { params: Promise<{ token: string }> }) {
  const { token } = await ctx.params;
  const s = await find(token).catch(() => null);
  if (!s) return html(page("الرابط غير صالح · Link not valid", "<p>This link no longer works.</p>"), 404);
  const sb = getServerSupabase();
  const now = new Date().toISOString();
  await sb.from("email_sends").update({ unsubscribed_at: s.unsubscribed_at ?? now }).eq("id", s.id);
  await sb
    .from("email_suppressions")
    .upsert({ email: String(s.email).toLowerCase(), reason: "unsubscribed", campaign_id: s.campaign_id }, { onConflict: "email", ignoreDuplicates: true });
  return html(
    page("تم إلغاء الاشتراك · Unsubscribed", `<p>لن تصلك رسائل تسويقية على ${s.email} بعد الآن.</p><p>You won't get marketing emails at ${s.email} anymore.</p>`),
  );
}
