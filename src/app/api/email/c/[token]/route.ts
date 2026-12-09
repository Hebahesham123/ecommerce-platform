import { getServerSupabase, isSupabaseConfigured } from "@/lib/supabase/server";
import { decodeDest, siteBase, verifyLink } from "@/lib/email-links";

export const dynamic = "force-dynamic";

/**
 * A link clicked in a campaign email: record the click (a click is also an
 * open, for clients that block images) and go where the link pointed. The
 * destination must carry a valid signature for this token, so the address can
 * never be used to send someone elsewhere.
 */
export async function GET(req: Request, ctx: { params: Promise<{ token: string }> }) {
  const { token } = await ctx.params;
  const url = new URL(req.url);
  const dest = decodeDest(url.searchParams.get("u") ?? "");
  const sig = url.searchParams.get("s") ?? "";
  let ok = false;
  try {
    ok = Boolean(dest) && /^https?:\/\//i.test(dest) && verifyLink(token, dest, sig);
  } catch {
    /* no signing key on this deployment: nothing can be verified */
  }
  if (!ok) {
    return Response.redirect(`${siteBase() || url.origin}/shop`, 302);
  }
  if (isSupabaseConfigured()) {
    try {
      const sb = getServerSupabase();
      const { data } = await sb.from("email_sends").select("id,opened_at,clicked_at,click_count").eq("token", token).maybeSingle();
      if (data) {
        const now = new Date().toISOString();
        await sb
          .from("email_sends")
          .update({
            clicked_at: now,
            opened_at: data.opened_at ?? now,
            click_count: (Number(data.click_count) || 0) + 1,
          })
          .eq("id", data.id);
      }
    } catch {
      /* the redirect still happens */
    }
  }
  return Response.redirect(dest, 302);
}
