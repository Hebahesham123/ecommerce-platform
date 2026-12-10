import "server-only";
import { getMetaConfig } from "@/lib/meta-config";

/**
 * Meta (Facebook / Instagram) ad results for a period, for the Analytics
 * page's Marketing panel: what was spent, what it reached, and what Meta
 * counts as purchases from it.
 *
 * Read from the Marketing API with two server settings, left empty until the
 * store connects its ad account:
 *
 *   META_AD_ACCOUNT_ID      the ad account's number (with or without "act_")
 *   META_ADS_ACCESS_TOKEN   a token with the ads_read permission (a System User
 *                           token from Business Settings lasts; a personal one
 *                           expires)
 *
 * META_GRAPH_VERSION is shared with the rest of the Meta integration. Without
 * the two values this answers { configured: false } and the page says how to
 * connect; it never throws.
 */

export type MetaAds =
  | { configured: false }
  | { configured: true; ok: false; error: string }
  | {
      configured: true;
      ok: true;
      currency: string | null;
      spend: number;
      impressions: number;
      reach: number;
      clicks: number;
      ctr: number | null;
      cpc: number | null;
      purchases: number;
      purchaseValue: number;
      /** Meta's own return on ad spend: purchase value / spend. */
      roas: number | null;
      daily: { date: string; spend: number }[];
    };

const num = (v: unknown) => (Number.isFinite(Number(v)) ? Number(v) : 0);

export async function getMetaAds(from: string, to: string): Promise<MetaAds> {
  // Channels -> Meta first (ad account + System User token), the server environment as fallback.
  const cfg = await getMetaConfig();
  const account = cfg.adAccountId;
  const token = cfg.systemToken;
  if (!account || !token) return { configured: false };

  const version = cfg.graphVersion;
  const since = from.slice(0, 10);
  // The period's end is exclusive; Meta's "until" is the last day included.
  const until = new Date(new Date(to).getTime() - 1).toISOString().slice(0, 10);
  const base = `https://graph.facebook.com/${version}/act_${encodeURIComponent(account)}/insights`;
  const params = (extra: Record<string, string>) =>
    new URLSearchParams({
      fields: "spend,impressions,reach,clicks,ctr,cpc,actions,action_values,account_currency",
      time_range: JSON.stringify({ since, until }),
      access_token: token,
      ...extra,
    }).toString();

  try {
    const signal = AbortSignal.timeout(15_000);
    const [totalRes, dailyRes] = await Promise.all([
      fetch(`${base}?${params({})}`, { signal }),
      fetch(`${base}?${params({ time_increment: "1", fields: "spend" })}`, { signal }),
    ]);
    const total = (await totalRes.json()) as { data?: Record<string, unknown>[]; error?: { message?: string } };
    if (!totalRes.ok || total.error) {
      return { configured: true, ok: false, error: total.error?.message ?? `HTTP ${totalRes.status}` };
    }
    const row = total.data?.[0] ?? {};
    const pick = (list: unknown, types: string[]) => {
      const arr = Array.isArray(list) ? (list as { action_type?: string; value?: string }[]) : [];
      for (const t of types) {
        const hit = arr.find((a) => a.action_type === t);
        if (hit) return num(hit.value);
      }
      return 0;
    };
    const purchaseTypes = ["omni_purchase", "purchase", "offsite_conversion.fb_pixel_purchase"];
    const spend = num(row.spend);
    const purchaseValue = pick(row.action_values, purchaseTypes);
    const daily = dailyRes.ok
      ? (((await dailyRes.json()) as { data?: Record<string, unknown>[] }).data ?? []).map((d) => ({
          date: String(d.date_start ?? ""),
          spend: num(d.spend),
        }))
      : [];
    return {
      configured: true,
      ok: true,
      currency: row.account_currency ? String(row.account_currency) : null,
      spend,
      impressions: num(row.impressions),
      reach: num(row.reach),
      clicks: num(row.clicks),
      ctr: row.ctr != null ? num(row.ctr) : null,
      cpc: row.cpc != null ? num(row.cpc) : null,
      purchases: pick(row.actions, purchaseTypes),
      purchaseValue,
      roas: spend > 0 ? Math.round((purchaseValue / spend) * 100) / 100 : null,
      daily,
    };
  } catch (e) {
    return { configured: true, ok: false, error: (e as Error).message };
  }
}
