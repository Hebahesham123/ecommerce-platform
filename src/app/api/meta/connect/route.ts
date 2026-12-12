import { NextResponse } from "next/server";
import { buildOAuthUrl, metaAppConfigured } from "@/lib/meta";
import { getMetaConfig, publicSiteUrl } from "@/lib/meta-config";

export const dynamic = "force-dynamic";

/** The site's real public address (NEXT_PUBLIC_SITE_URL first): Meta only accepts the redirect it was given. */
function publicOrigin(req: Request): string {
  return publicSiteUrl() || new URL(req.url).origin;
}

/** "Connect with Facebook": off to Meta's login with the app saved on Channels -> Meta. */
export async function GET(req: Request) {
  const origin = publicOrigin(req);
  const cfg = await getMetaConfig();
  const creds = { appId: cfg.appId, appSecret: cfg.appSecret, loginConfigId: cfg.loginConfigId };
  if (!metaAppConfigured(creds)) {
    return NextResponse.redirect(`${origin}/channels/meta?error=app_not_configured`);
  }
  const state = crypto.randomUUID();
  const redirectUri = `${origin}/api/meta/callback`;
  const res = NextResponse.redirect(buildOAuthUrl(redirectUri, state, creds));
  res.cookies.set("meta_oauth_state", state, {
    httpOnly: true,
    secure: origin.startsWith("https"),
    sameSite: "lax",
    path: "/",
    maxAge: 600,
  });
  return res;
}
