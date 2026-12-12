import { themeForRequest } from "@/lib/app-theme-request";
import { fail, ok } from "@/lib/api/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * How the app should look and what its home screen is made of.
 *
 * Read at launch, before anyone signs in — none of it is private, it is the
 * shop's own branding. It is also returned inside /home so a cold start is one
 * request rather than two.
 *
 * `x-app-id` (or `?app=` for the browser preview) says which app is asking;
 * nothing means the default one. `?theme=` names a draft and is honoured only
 * for a request carrying the dashboard login — a draft is a campaign nobody
 * has announced yet, so to everyone else it answers with the live theme as it
 * always has.
 */
export async function GET(request: Request) {
  try {
    return ok(await themeForRequest(request));
  } catch (e) {
    return fail((e as Error).message, 503);
  }
}
