/**
 * Security step 2.4: browsers send Content-Security-Policy-Report-Only violations here (the
 * policy is set in infra/server/Caddyfile). Nothing is blocked yet; this only records what the
 * policy WOULD block, so it can be tightened without breaking the shop.
 *
 * Read with:  docker compose logs web --since 24h | grep '\[csp\]'
 *
 * Public by design (browsers send it without credentials), so it stores nothing, trusts nothing,
 * reads at most 8 KB and logs only a few short fields.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_BYTES = 8 * 1024;

function short(v: unknown, n = 160): string {
  return typeof v === "string" ? v.replace(/[\r\n\t]/g, " ").slice(0, n) : "-";
}

export async function POST(req: Request) {
  try {
    const text = (await req.text()).slice(0, MAX_BYTES);
    const body = JSON.parse(text) as unknown;
    // Old format: { "csp-report": {...} }. Reporting API: [{ type, body: {...} }, ...].
    const reports: Record<string, unknown>[] = Array.isArray(body)
      ? body.slice(0, 5).map((r) => ((r as { body?: Record<string, unknown> })?.body ?? {}))
      : [((body as Record<string, unknown>)?.["csp-report"] as Record<string, unknown>) ?? {}];
    for (const r of reports) {
      console.log(
        "[csp]",
        JSON.stringify({
          directive: short(r["effective-directive"] ?? r["effectiveDirective"] ?? r["violated-directive"], 60),
          blocked: short(r["blocked-uri"] ?? r["blockedURL"]),
          page: short(r["document-uri"] ?? r["documentURL"]),
        }),
      );
    }
  } catch {
    // Malformed or oversized reports are ignored.
  }
  return new Response(null, { status: 204 });
}
