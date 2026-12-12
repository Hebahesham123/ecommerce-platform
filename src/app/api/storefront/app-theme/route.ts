import { themeForRequest } from "@/lib/app-theme-request";
import { appPack } from "@/lib/app-theme-codegen";
import { fail, ok } from "@/lib/api/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * The app theme, as the installed app reads it.
 *
 * The app asks for this each time it opens and applies it before drawing
 * anything, so what the merchant saves in the App theme editor reaches phones
 * that already have the app — no new build, no store update. The shape is the
 * one a downloaded project starts from (appPack), so the two cannot disagree.
 *
 * Which app it answers for comes from `x-app-id`, which a generated project
 * sends on every request. A build made before that header existed sends
 * nothing, and nothing means the default app — so the apps already on phones
 * keep reading exactly the theme they always did.
 */
export async function GET(request: Request) {
  try {
    return ok(appPack(await themeForRequest(request)));
  } catch {
    return fail("theme_unavailable", 503);
  }
}
