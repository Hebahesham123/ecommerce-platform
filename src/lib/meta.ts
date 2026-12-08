import "server-only";
import { createHash } from "crypto";

// Current Graph API version (configurable). v25.0 is current as of 2026.
export const GRAPH_VERSION = process.env.META_GRAPH_VERSION || "v25.0";
const GRAPH = `https://graph.facebook.com/${GRAPH_VERSION}`;
const WWW = `https://www.facebook.com/${GRAPH_VERSION}`;

// Permissions needed for Pixel + Catalog + Commerce management.
export const META_SCOPES = [
  "public_profile",
  "email",
  "business_management",
  "ads_management",
  "catalog_management",
  "pages_show_list",
].join(",");

/** The Meta app's credentials: Channels -> Meta first, the server environment as fallback (lib/meta-config). */
export type MetaAppCreds = { appId: string; appSecret: string; loginConfigId?: string };

export function metaAppConfigured(creds?: MetaAppCreds): boolean {
  if (creds) return Boolean(creds.appId && creds.appSecret);
  return Boolean(process.env.META_APP_ID && process.env.META_APP_SECRET);
}

export function sha256(value: string): string {
  return createHash("sha256").update(value.trim().toLowerCase()).digest("hex");
}

// ---- OAuth -----------------------------------------------------------------
export function buildOAuthUrl(redirectUri: string, state: string, creds: MetaAppCreds): string {
  const configId = creds.loginConfigId;
  const p = new URLSearchParams({
    client_id: creds.appId,
    redirect_uri: redirectUri,
    state,
    response_type: "code",
  });
  if (configId) {
    // Facebook Login for Business: permissions come from the configuration.
    p.set("config_id", configId);
  } else {
    // Classic Facebook Login: request permissions via scope.
    p.set("scope", META_SCOPES);
  }
  return `${WWW}/dialog/oauth?${p.toString()}`;
}

export async function exchangeCodeForToken(
  code: string,
  redirectUri: string,
  creds: MetaAppCreds,
): Promise<{ access_token: string; expires_in?: number }> {
  const p = new URLSearchParams({
    client_id: creds.appId,
    client_secret: creds.appSecret,
    redirect_uri: redirectUri,
    code,
  });
  const r = await fetch(`${GRAPH}/oauth/access_token?${p.toString()}`);
  const j = await r.json();
  if (!r.ok) throw new Error(j?.error?.message || "token_exchange_failed");
  return j;
}

export async function getLongLivedToken(shortToken: string, creds: MetaAppCreds): Promise<{ access_token: string; expires_in?: number }> {
  const p = new URLSearchParams({
    grant_type: "fb_exchange_token",
    client_id: creds.appId,
    client_secret: creds.appSecret,
    fb_exchange_token: shortToken,
  });
  const r = await fetch(`${GRAPH}/oauth/access_token?${p.toString()}`);
  const j = await r.json();
  if (!r.ok) throw new Error(j?.error?.message || "long_lived_failed");
  return j;
}

// ---- Graph helpers ---------------------------------------------------------
export async function graphGet<T = unknown>(
  path: string,
  token: string,
  params: Record<string, string> = {},
): Promise<T> {
  const p = new URLSearchParams({ access_token: token, ...params });
  const r = await fetch(`${GRAPH}/${path}?${p.toString()}`);
  const j = await r.json();
  if (!r.ok) throw new Error(j?.error?.message || `graph_error_${path}`);
  return j as T;
}

export type Named = { id: string; name: string };

/** Fetch the user's businesses, pixels and catalogs for the selection UI. */
export async function fetchAssets(token: string): Promise<{
  user: Named | null;
  businesses: Named[];
  pixels: Named[];
  catalogs: Named[];
}> {
  let user: Named | null = null;
  try {
    user = await graphGet<Named>("me", token, { fields: "id,name" });
  } catch {
    user = null;
  }

  let businesses: Named[] = [];
  try {
    const b = await graphGet<{ data: Named[] }>("me/businesses", token, { fields: "id,name", limit: "50" });
    businesses = b.data ?? [];
  } catch {
    businesses = [];
  }

  const pixels: Named[] = [];
  const catalogs: Named[] = [];
  for (const biz of businesses) {
    try {
      const px = await graphGet<{ data: Named[] }>(`${biz.id}/adspixels`, token, { fields: "id,name", limit: "50" });
      for (const p of px.data ?? []) pixels.push({ id: p.id, name: p.name || `Pixel ${p.id}` });
    } catch {
      /* edge may be unavailable; manual entry covers it */
    }
    try {
      const ct = await graphGet<{ data: Named[] }>(`${biz.id}/owned_product_catalogs`, token, { fields: "id,name", limit: "50" });
      for (const c of ct.data ?? []) catalogs.push({ id: c.id, name: c.name || `Catalog ${c.id}` });
    } catch {
      /* manual entry covers it */
    }
  }
  return { user, businesses, pixels, catalogs };
}

// ---- Catalog sync ----------------------------------------------------------
export type CatalogItem = {
  id: string; // retailer_id
  title: string;
  description: string;
  availability: "in stock" | "out of stock";
  condition: "new" | "refurbished" | "used";
  price: string; // "100.00 EGP"
  link: string;
  image_link: string;
  brand: string;
};

export async function catalogItemsBatch(
  catalogId: string,
  token: string,
  items: CatalogItem[],
): Promise<{ handles?: string[]; validation_status?: unknown[] }> {
  const requests = items.map((data) => ({ method: "UPDATE", data }));
  const body = new URLSearchParams({
    access_token: token,
    item_type: "PRODUCT_ITEM",
    requests: JSON.stringify(requests),
  });
  const r = await fetch(`${GRAPH}/${catalogId}/items_batch`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body,
  });
  const j = await r.json();
  if (!r.ok) throw new Error(j?.error?.message || "catalog_batch_failed");
  return j;
}

// ---- Conversions API (used by the events tester) ---------------------------
/**
 * The device half of an app event.
 *
 * Meta requires this on anything with action_source "app" — without it the
 * request is accepted and the event is dropped. Built in meta-app-data.ts from
 * what the phone tells us.
 */
export type AppData = {
  advertiser_tracking_enabled: number;
  application_tracking_enabled: number;
  extinfo: string[];
};

export type ConversionEvent = {
  event_name: string;
  event_id: string;
  /** "website" or "app". Meta reads these as different data sources, and an
   *  app purchase filed as web traffic corrupts the attribution. */
  action_source?: "website" | "app";
  event_source_url?: string;
  user_data?: Record<string, string[] | string>;
  custom_data?: Record<string, unknown>;
  /** Required when action_source is "app", meaningless otherwise. */
  app_data?: AppData;
};

export async function sendConversionEvent(
  pixelId: string,
  token: string,
  event: ConversionEvent,
  testEventCode?: string,
): Promise<{ events_received?: number; fbtrace_id?: string; messages?: unknown[] }> {
  const data = [
    {
      event_name: event.event_name,
      event_time: Math.floor(Date.now() / 1000),
      event_id: event.event_id,
      action_source: event.action_source ?? "website",
      event_source_url: event.event_source_url,
      user_data: event.user_data ?? {},
      custom_data: event.custom_data ?? {},
      ...(event.app_data ? { app_data: event.app_data } : {}),
    },
  ];
  const payload: Record<string, unknown> = { data, access_token: token };
  if (testEventCode) payload.test_event_code = testEventCode;

  const r = await fetch(`${GRAPH}/${pixelId}/events`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const j = await r.json();
  if (!r.ok) throw new Error(j?.error?.message || "capi_send_failed");
  return j;
}

// ---- Pixel base code (for storefront injection) ----------------------------
/**
 * The Meta Pixel for the storefront, with the store's own event helper.
 *
 * window.bbMeta.track(event, data, eventId?) fires the pixel event AND hands
 * the same event, with the same event id, to /api/meta/event, which sends it
 * through the Conversions API. Meta sees one event from two sources and keeps
 * one (deduplication by event id), with the server copy carrying the
 * cookies, IP and user agent that make it match a real person.
 *
 * The events themselves are fired where the store knows what happened:
 * product pages (ViewContent, with the variant's SKU and price), the bag
 * (AddToCart), checkout (InitiateCheckout, AddPaymentInfo) and the order page
 * (Purchase, with the order number as the event id, the same id the server
 * sends when the order is placed). Content ids are SKUs, the same ids as the
 * product catalog, so ads can show the products people looked at.
 *
 * Only storefront pages load it: the dashboard is not a shop, and its page
 * views would be counted as visitors.
 */
export function pixelBaseCode(pixelId: string, opts: { capi?: boolean } = {}): string {
  const capi = opts.capi ? "1" : "";
  return `<!-- Meta Pixel Code -->
<script>
(function(){
  var p=location.pathname||'/';
  if(!(p==='/'||/^\\/(store|shop)(\\/|$)/.test(p)))return;
  if(window.bbMeta)return;
  !function(f,b,e,v,n,t,s){if(f.fbq)return;n=f.fbq=function(){n.callMethod?
  n.callMethod.apply(n,arguments):n.queue.push(arguments)};if(!f._fbq)f._fbq=n;
  n.push=n;n.loaded=!0;n.version='2.0';n.queue=[];t=b.createElement(e);t.async=!0;
  t.src=v;s=b.getElementsByTagName(e)[0];s.parentNode.insertBefore(t,s)}(window,
  document,'script','https://connect.facebook.net/en_US/fbevents.js');
  var vid=(document.cookie.match(/(?:^|; )bb_vid=([^;]+)/)||[])[1];
  fbq('init','${pixelId}',vid?{external_id:decodeURIComponent(vid)}:{});
  var CAPI=${capi ? "true" : "false"};
  function id(){return (Date.now().toString(36)+Math.random().toString(36).slice(2,10));}
  var seen={};
  window.bbMeta={
    track:function(ev,data,eventId,serverSent){
      try{
        data=data||{};var eid=eventId||id();
        var key=ev+'|'+eid;if(seen[key])return eid;seen[key]=1;
        fbq('track',ev,data,{eventID:eid});
        if(CAPI&&ev!=='Purchase'&&!serverSent){
          var body=JSON.stringify({e:ev,id:eid,d:data,u:location.href});
          if(navigator.sendBeacon){navigator.sendBeacon('/api/meta/event',new Blob([body],{type:'application/json'}));}
          else{fetch('/api/meta/event',{method:'POST',headers:{'content-type':'application/json'},body:body,keepalive:true});}
        }
        return eid;
      }catch(e){}
    }
  };
  window.bbMeta.track('PageView');
  try{
    var q=new URLSearchParams(location.search).get('q');
    if(q&&/\\/search(\\/|$)/.test(p))window.bbMeta.track('Search',{search_string:q.slice(0,100)});
  }catch(e){}
  (window.__bbMetaQueue||[]).forEach(function(a){window.bbMeta.track(a[0],a[1],a[2]);});
  window.__bbMetaQueue={push:function(a){window.bbMeta.track(a[0],a[1],a[2]);}};
  // Add-to-bag on the theme shop is recorded by the server, which already sent
  // it to the Conversions API and leaves the same event (same id) in the
  // short-lived bb_meta_atc cookie: fire it from the browser too, once.
  function flushAdds(){
    try{
      var m=document.cookie.match(/(?:^|; )bb_meta_atc=([^;]+)/);if(!m)return;
      document.cookie='bb_meta_atc=; Max-Age=0; Path=/; SameSite=Lax';
      var list=JSON.parse(decodeURIComponent(m[1]))||[];
      for(var i=0;i<list.length;i++)window.bbMeta.track('AddToCart',list[i].d,list[i].id,true);
    }catch(e){}
  }
  flushAdds();
  var isAdd=function(u){return /\\/cart\\/add/.test(String(u||''));};
  if(window.fetch){var of=window.fetch;window.fetch=function(u){var r=of.apply(this,arguments);try{if(isAdd(u&&u.url?u.url:u))r.then(function(){setTimeout(flushAdds,0);},function(){});}catch(e){}return r;};}
  var oo=XMLHttpRequest.prototype.open;XMLHttpRequest.prototype.open=function(m,u){try{if(isAdd(u))this.addEventListener('loadend',function(){setTimeout(flushAdds,0);});}catch(e){}return oo.apply(this,arguments);};
})();
</script>
<noscript><img height="1" width="1" style="display:none"
src="https://www.facebook.com/tr?id=${pixelId}&ev=PageView&noscript=1"/></noscript>
<!-- End Meta Pixel Code -->`;
}

/**
 * Fire a pixel event from a page's own HTML, whether or not the pixel script
 * has run yet: it waits in window.__bbMetaQueue until bbMeta is ready.
 */
export function pixelEventScript(event: string, data: Record<string, unknown>, eventId?: string): string {
  const args = JSON.stringify([event, data, eventId ?? null]).replace(/</g, "\\u003c");
  return `<script>(function(a){var q=window.__bbMetaQueue=window.__bbMetaQueue||[];if(window.bbMeta)window.bbMeta.track(a[0],a[1],a[2]||undefined);else q.push(a);})(${args});</script>`;
}
