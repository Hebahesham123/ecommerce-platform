import { ADMIN_COOKIE, sessionLoginOn } from "@/lib/admin-session";
import { getStoreName } from "@/lib/store-name-server";

/**
 * Log out of the dashboard.
 *
 * With the sign-in page (ADMIN_LOGIN_MODE=session): the session cookie is
 * cleared and the browser goes to /admin-login.
 *
 * With the browser's password box (Caddy basic_auth, realm "restricted"),
 * which browsers remember and offer no way to forget: this answers 401 for
 * the same realm, so the browser drops the password it just sent and asks
 * again; Cancel shows the page below.
 */
export const dynamic = "force-dynamic";

// The shop's own name on top (Settings → General): one build serves every store.
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const page = (name: string) => PAGE.replace("__STORE_NAME__", esc(name.toUpperCase()));

const PAGE = `<!doctype html><html lang="ar" dir="auto"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Signed out · تم تسجيل الخروج</title>
<style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#f4f2ef;font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#1a1a1a}main{width:100%;max-width:380px;margin:16px;background:#fff;border-radius:12px;padding:32px 28px;box-shadow:0 1px 3px rgba(0,0,0,.08),0 0 0 1px rgba(0,0,0,.04);text-align:center}h1{font-size:20px;margin:0 0 6px}p{color:#616161;font-size:14px;line-height:1.6;margin:0 0 4px}a{display:block;margin-top:20px;background:#2b1b10;color:#fff;text-decoration:none;border-radius:8px;padding:13px;font-weight:600;font-size:15px}.b{letter-spacing:.18em;font-weight:600;color:#2b1b10;margin-bottom:22px}</style></head>
<body><main><div class="b">__STORE_NAME__</div><h1>تم تسجيل الخروج · Signed out</h1><p>تم تسجيل خروجك من لوحة التحكم.</p><p>You've signed out of the dashboard.</p><a href="/admin-login">تسجيل الدخول مرة أخرى · Sign in again</a></main></body></html>`;

export async function GET() {
  if (sessionLoginOn()) {
    return new Response(null, {
      status: 303,
      headers: {
        Location: "/admin-login?signedout=1",
        "Set-Cookie": `${ADMIN_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0; Secure`,
        "Cache-Control": "no-store",
      },
    });
  }
  return new Response(page((await getStoreName()) || "Dashboard"), {
    status: 401,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      // Same realm as Caddy's basic_auth, so the browser forgets that password.
      "www-authenticate": 'Basic realm="restricted"',
    },
  });
}
