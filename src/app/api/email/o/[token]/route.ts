import { getServerSupabase, isSupabaseConfigured } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

// A transparent 1×1 GIF.
const GIF = Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", "base64");

/** The open pixel at the end of a campaign email: the first load is the open. */
export async function GET(_req: Request, ctx: { params: Promise<{ token: string }> }) {
  const { token } = await ctx.params;
  if (isSupabaseConfigured() && token && token.length <= 64) {
    try {
      const sb = getServerSupabase();
      const { data } = await sb.from("email_sends").select("id,opened_at,open_count").eq("token", token).maybeSingle();
      if (data)
        await sb
          .from("email_sends")
          .update({ opened_at: data.opened_at ?? new Date().toISOString(), open_count: (Number(data.open_count) || 0) + 1 })
          .eq("id", data.id);
    } catch {
      /* the image still loads */
    }
  }
  return new Response(GIF, {
    headers: { "content-type": "image/gif", "cache-control": "no-store, max-age=0", "content-length": String(GIF.length) },
  });
}
