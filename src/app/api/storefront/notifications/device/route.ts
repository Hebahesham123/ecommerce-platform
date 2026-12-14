import { appIdFor, registerDevice } from "@/lib/app-notifications";
import { askedAppId } from "@/lib/app-theme-request";
import { bodyOf, fail, ok, str, viewerOf } from "@/lib/api/http";
import { visitorOf } from "@/lib/notification-routes";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * This install is here: sent on every launch, after signing in, and whenever
 * pop-ups are allowed or refused.
 *
 * Body: { pushToken?: a Firebase token or "ExponentPushToken[…]", pushEnabled: boolean, platform: "ios" | "android" }
 * The phone it belongs to is taken from the sign-in token, never the body.
 * The app it is comes from the x-app-id header every build sends (none or an
 * unknown one: the store's default app), so a message for one app never pops
 * up on another app's phones.
 */
export async function POST(req: Request) {
  const body = await bodyOf(req);
  const visitor = visitorOf(req, body);
  if (!visitor) return fail("no_visitor", 400);
  const res = await registerDevice({
    visitor,
    appId: await appIdFor(askedAppId(req)),
    phone: viewerOf(req),
    platform: str(body.platform, 16),
    pushToken: str(body.pushToken, 4096) || null,
    pushEnabled: body.pushEnabled === true,
  });
  if (!res.ok) return fail(res.error, res.error === "migration_missing" || res.error === "not_configured" ? 503 : 400);
  return ok(res.data);
}
