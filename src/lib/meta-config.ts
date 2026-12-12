import "server-only";
import { getServerSupabase, isSupabaseConfigured } from "@/lib/supabase/server";

/**
 * Every Meta setting, read from one place.
 *
 * Channels -> Meta in the dashboard is the source (meta_connection). The
 * server's environment values are only a fallback for what has not been
 * entered there yet, so switching to another Meta business is a matter of
 * typing the new values in, not editing a server file.
 *
 * Read on hot paths (every storefront page, every tracked event), so it is
 * cached for a minute and dropped the moment the dashboard saves.
 */

export type MetaConfig = {
  appId: string;
  appSecret: string;
  loginConfigId: string;
  graphVersion: string;
  /** The website's pixel (dataset) id. */
  pixelId: string;
  pixelEnabled: boolean;
  /** Token for the Conversions API: the dedicated one, else the system user's. */
  capiToken: string;
  capiEnabled: boolean;
  testEventCode: string;
  catalogId: string;
  adAccountId: string;
  /** System User token, else the Facebook Login token. */
  systemToken: string;
  /** The token from "Connect with Facebook", if that was used. */
  oauthToken: string;
  domainVerification: string;
  appDatasetId: string;
};

const TTL = 60_000;
let cache: { at: number; cfg: MetaConfig } | null = null;

export function invalidateMetaConfig(): void {
  cache = null;
}

const s = (v: unknown) => (v == null ? "" : String(v).trim());

export async function getMetaConfig(): Promise<MetaConfig> {
  if (cache && Date.now() - cache.at < TTL) return cache.cfg;
  let r: Record<string, unknown> = {};
  if (isSupabaseConfigured()) {
    try {
      const { data } = await getServerSupabase().from("meta_connection").select("*").eq("id", "default").maybeSingle();
      r = (data ?? {}) as Record<string, unknown>;
    } catch {
      /* fall back to the environment */
    }
  }
  const env = process.env;
  const systemToken = s(r.system_token) || s(r.access_token);
  const cfg: MetaConfig = {
    // The app's id, secret and login configuration belong together: once an app
    // is entered in the dashboard, the server file's secret and configuration
    // (another app's) must never be paired with it.
    appId: s(r.app_id) || s(env.META_APP_ID),
    appSecret: s(r.app_id) ? s(r.app_secret) : s(r.app_secret) || s(env.META_APP_SECRET),
    loginConfigId: s(r.app_id) ? s(r.login_config_id) : s(r.login_config_id) || s(env.META_CONFIG_ID),
    graphVersion: s(env.META_GRAPH_VERSION) || "v25.0",
    pixelId: s(r.pixel_id),
    pixelEnabled: r.pixel_enabled !== false && Boolean(s(r.pixel_id)),
    capiToken: s(r.capi_token) || s(r.system_token) || s(r.access_token),
    // The switch on Channels -> Meta decides; it only counts with a pixel and a token to send with.
    capiEnabled: Boolean(r.capi_enabled) && Boolean(s(r.pixel_id) && (s(r.capi_token) || s(r.system_token) || s(r.access_token))),
    testEventCode: s(r.test_event_code),
    catalogId: s(r.catalog_id),
    adAccountId: (s(r.ad_account_id) || s(env.META_AD_ACCOUNT_ID)).replace(/^act_/, ""),
    systemToken: systemToken || s(env.META_ADS_ACCESS_TOKEN),
    oauthToken: s(r.access_token),
    domainVerification: s(r.domain_verification),
    appDatasetId: s(r.app_dataset_id),
  };
  cache = { at: Date.now(), cfg };
  return cfg;
}

/** The site's public address, for links given to Meta (feeds, redirects, policies). */
export function publicSiteUrl(): string {
  const site = s(process.env.NEXT_PUBLIC_SITE_URL).replace(/\/+$/, "");
  if (site) return site;
  return s(process.env.META_PUBLIC_URL).replace(/\/+$/, "");
}
