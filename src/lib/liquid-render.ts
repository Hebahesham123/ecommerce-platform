/* eslint-disable @typescript-eslint/no-explicit-any */
import { FALLBACK_LANGUAGES, byHash, hasStored, isRtl, languageDrop, localeFileFor, publishedLanguages, type LanguageRow } from "@/lib/theme-i18n";
import { swapTextSettings } from "@/lib/theme-settings-text";
import { liquidShopPolicies, type PolicyDrop } from "@/lib/shop-policies";
import { formatAmount, formatMoney, moneyFormatString } from "@/lib/money-format";
import { pickPlural, pluralCandidates, storefrontText } from "@/lib/storefront-text";
import { withBlankComments } from "@/lib/liquid-comments";
import "server-only";
import { Liquid } from "liquidjs";
import {
  fromShopifyUri,
  handleOf,
  shopImageUrl,
  isBuiltinPagePath,
  menuFor as pickMenu,
} from "@/lib/theme-links";
import type { Catalog, CollectionDrop, ProductDrop } from "@/lib/storefront-data";
import {
  applyLinkOverrides,
  parseSectionSchema,
  scanLinks,
  sectionHidden,
  sectionKey,
  themeSettingsData,
  globalSettingTypes,
  OBJECT_SETTING_TYPES,
  asList,
  EMPTY_CUSTOMIZATION,
  type FoundLink,
  type ThemeCustomization,
} from "@/lib/theme-schema";

export type FileMap = Record<string, string>;

export type RouteType =
  | "index"
  | "collection"
  | "list-collections"
  | "product"
  | "search"
  | "cart"
  | "page"
  | "policy"
  | "404";

export type RenderRoute = {
  type: RouteType;
  /** Path inside the storefront, without the mount prefix. e.g. "/collections/all" */
  path: string;
  query: Record<string, string>;
  page: number;
  product?: ProductDrop | null;
  variant?: Record<string, unknown> | null;
  collection?: CollectionDrop | null;
  searchTerms?: string;
  searchResults?: ProductDrop[];
  cart?: Record<string, unknown>;
  /** For a custom "page" route (and a "policy" one): the <title> and the
   *  ready-made body HTML that drops straight into the theme layout
   *  (header/footer come from the theme). */
  pageTitle?: string;
  pageBody?: string;
};

export type RenderInput = {
  /** Theme sources, keyed relative to the theme root ("layout/theme.liquid"). */
  files: FileMap;
  /** Public URL of the theme root, with a trailing slash. */
  assetBase: string;
  /** Cache-busting token appended to theme-asset URLs (e.g. "?v=<token>"), so
   *  those URLs can be cached immutably for a year yet bust on any edit. */
  assetVersion?: string;
  /** URL prefix every link is built under, e.g. "/shop", or "/shop/ar" for a
   *  language with its own subfolder (localized URLs). No trailing slash. */
  mount: string;
  /** The storefront's own mount when `mount` is a language subfolder ("/shop"). Default: `mount`. */
  baseMount?: string;
  /** A storefront path ("/products/x") with its handles in the page's language. */
  localizePath?: (path: string) => string;
  catalog: Catalog;
  route: RenderRoute;
  /** CSS files force-linked into <head> — many themes load CSS ways we can't emit. */
  cssAssets?: string[];
  shopName?: string;
  /** Merchant overrides: where each link/button points. */
  customization?: ThemeCustomization;
  /**
   * Tag each section in the markup and inject the hover inspector, so the
   * customizer can follow the cursor. Only used by the admin preview.
   */
  inspect?: boolean;
  /**
   * When set, the anchors found on the page (before URL rewriting) are pushed
   * here so the customizer can list hardcoded buttons.
   */
  collectLinks?: (links: FoundLink[]) => void;
  /**
   * The shopper's language. "ar" reads the theme's locales/ar.json for `t`
   * (falling back key by key to the default locale) and marks the page
   * <html lang="ar" dir="rtl">. Absent means English, as before.
   */
  locale?: "ar" | "en";
  /**
   * Translate & Adapt: the shopper's language code from store_locales ("en",
   * "ar", "fr"…). `t` reads `themeTranslations` first, then the theme's own
   * locales/<language>.json, then its default file. Absent: `locale`.
   */
  language?: string;
  /** The store's languages (published ones go in the language selector). */
  languages?: LanguageRow[];
  /** Stored translations of the theme's keys for `language`, flat "a.b.c" → text. */
  themeTranslations?: Record<string, string>;
  /** Phase 2: current translations of text settings (sections, blocks,
   *  global), keyed by the hash of the English text (theme-i18n byHash). */
  settingText?: Record<string, string>;
  /** Phase 2: menus and shop text by hash, for what the renderer builds
   *  itself (the fallback menu's "Home" / "Shop all"). */
  storeText?: Record<string, string>;
  /** The store's filled policies in this language (shop-policies): shop.policies,
   *  shop.refund_policy, shop.shipping_policy, shop.privacy_policy, shop.terms_of_service. */
  policies?: PolicyDrop[];
  /** Filled with every stored translation the page shows, so the in-browser
   *  machine translator can leave them alone (machine_translation: fallback). */
  usedTranslations?: Set<string>;
  /** Parse these files with the renderer's own engine (tags included) and
   *  report each one's error; nothing is rendered. Used before and after the
   *  hardcoded-text tool rewrites a file. */
  parseCheck?: { paths: string[]; onResult: (errors: Record<string, string>) => void };
};

// ---- Small helpers ----------------------------------------------------------
function slugify(s: unknown): string {
  return String(s ?? "")
    .toLowerCase()
    .trim()
    .replace(/[^\w؀-ۿ]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function tryJSON<T = any>(txt: string | undefined): T | null {
  if (!txt) return null;
  try {
    return JSON.parse(txt) as T;
  } catch {
    return null;
  }
}

function escapeHtml(s: unknown): string {
  return String(s ?? "").replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!,
  );
}

// ---- URL rewriting ----------------------------------------------------------
const EXTERNAL_RE = /^(?:[a-z][a-z0-9+.-]*:|\/\/|#|\?)/i;
const THEME_ASSET_RE = /^\/(assets|cdn|files|media|fonts|images|img|css|js|static)\//i;
const STOREFRONT_RE =
  /^\/(collections|products|cart|search|checkout|account|pages|blogs|policies|apps|recommendations|localization)(?:[/?#]|$)/i;



/**
 * Make a theme-emitted URL work under our mount:
 *  - relative paths + /assets/… resolve against the theme's storage root
 *  - storefront paths (/collections/…, /cart, …) get the mount prefix
 */
/** Append the theme's cache-busting token to an asset URL, correctly whether or
 *  not the URL already carries a query string. Empty token → unchanged. */
function withVersion(url: string, version: string): string {
  if (!version) return url;
  if (/[?&]v=/.test(url)) return url; // already versioned
  return url + (url.includes("?") ? "&" : "?") + "v=" + version;
}

function makeUrlResolver(assetBase: string, mount: string, version = "", base = mount, localize: (p: string) => string = (p) => p) {
  return (raw: string): string => {
    let u = raw.trim();
    const shopImg = shopImageUrl(u);
    if (shopImg) return shopImg;
    // A shopify:// pointer is ours to resolve, not an external URL.
    const fromUri = fromShopifyUri(u);
    if (fromUri) u = fromUri;
    else if (!u || EXTERNAL_RE.test(u)) return raw;
    if (u.startsWith("/")) {
      if (THEME_ASSET_RE.test(u)) return withVersion(assetBase + u.slice(1), version);
      if (mount && u.startsWith(`${mount}/`)) return u;
      if (u === "/") return mount ? `${mount}/` : u;
      // The storefront's own mount written out ("/shop/products/x") on a
      // language subfolder's page: the same page in this language.
      if (base !== mount && base && (u === base || u.startsWith(`${base}/`))) {
        const rest = u.slice(base.length) || "/";
        if (rest === "/") return `${mount}/`;
        if (STOREFRONT_RE.test(rest) || isBuiltinPagePath(rest)) return mount + localize(rest);
        return u;
      }
      if (mount && STOREFRONT_RE.test(u)) return mount + localize(u);
      // The platform's own pages, which a collection link already got right.
      if (mount && isBuiltinPagePath(u)) return mount + u;
      return fromUri ?? raw;
    }
    return withVersion(assetBase + u.replace(/^\.\//, ""), version);
  };
}

const URL_ATTR_RE =
  /\b(href|src|action|poster|data-src|data-href|data-image|xlink:href)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi;
const SRCSET_ATTR_RE =
  /\b(srcset|data-srcset|imagesrcset)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi;
const CSS_URL_RE = /url\(\s*(['"]?)([^)'"]+)\1\s*\)/gi;

function rewriteUrls(html: string, assetBase: string, mount: string, version = "", base = mount, localize?: (p: string) => string): string {
  const fix = makeUrlResolver(assetBase, mount, version, base, localize);
  // Protect <script> blocks: theme JS often builds markup like
  // `'<img src="' + img + '"'`, and rewriting that fragment as a real `src`
  // attribute injects the asset base into the JS string and breaks it.
  const scripts: string[] = [];
  html = html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, (s) => {
    scripts.push(s);
    return `￼${scripts.length - 1}￼`;
  });
  let out = html.replace(URL_ATTR_RE, (m, attr, dq, sq) => {
    const val = dq !== undefined ? dq : sq;
    const next = fix(val);
    return next === val ? m : `${attr}="${next.replace(/"/g, "&quot;")}"`;
  });
  out = out.replace(SRCSET_ATTR_RE, (m, attr, dq, sq) => {
    const val: string = dq !== undefined ? dq : sq;
    const next = val
      .split(",")
      .map((part) => {
        const t = part.trim();
        if (!t) return t;
        const [url, ...rest] = t.split(/\s+/);
        return [fix(url), ...rest].join(" ");
      })
      .join(", ");
    return next === val ? m : `${attr}="${next.replace(/"/g, "&quot;")}"`;
  });
  out = out.replace(CSS_URL_RE, (m, q, val) => {
    const next = fix(val);
    return next === val ? m : `url(${q}${next}${q})`;
  });
  // Restore the protected <script> blocks untouched.
  out = out.replace(/￼(\d+)￼/g, (_m, i) => scripts[Number(i)] ?? "");
  return out;
}

// ---- Client bridge ----------------------------------------------------------
/** Keeps theme JS (fetch/XHR/dynamic forms) pointed at the mounted storefront. */
function bridgeScript(mount: string, currency: string, locale = "en"): string {
  const m = JSON.stringify(mount);
  return `<script>(function(){var M=${m};
function fix(u){try{if(typeof u!=="string"||!u)return u;
if(/^(?:[a-z][a-z0-9+.-]*:|\\/\\/)/i.test(u))return u;
if(u.charAt(0)!=="/")return u;
if(M&&u.indexOf(M+"/")===0)return u;
if(/^\\/(cart|products|collections|search|checkout|recommendations|account|pages|blogs|policies|localization)(?:[\\/?#.]|$)/i.test(u))return M+u;
return u;}catch(e){return u;}}
window.Shopify=window.Shopify||{};window.Shopify.shop="";window.Shopify.locale=${JSON.stringify(locale)};
window.Shopify.currency={active:${JSON.stringify(currency)},rate:"1.0"};
window.Shopify.routes=window.Shopify.routes||{root:M+"/"};window.Shopify.designMode=false;
window.Shopify.formatMoney=window.Shopify.formatMoney||${locale === "ar" ? `function(c){var n=Math.round(Number(c)||0),d=n%100===0?0:2;return (n/100).toLocaleString("en-US",{minimumFractionDigits:d,maximumFractionDigits:d});}` : `function(c){return (Number(c)/100).toFixed(2);}`};
// Anything that changes the cart has to trigger a re-read of the badge below.
// Themes add to the cart over AJAX (bundle widgets, quick-add, sticky "add to
// cart"), and those never fire a form submit — without this the count sits at
// its page-load value until the shopper reloads.
function mutatesCart(u){
  try{
    var p=String(u||"");var q=p.indexOf("?");if(q>=0)p=p.slice(0,q);
    return /\\/cart\\/(add|change|update|clear)(\\.js|\\.json)?$/.test(p);
  }catch(e){return false}
}
var of_=window.fetch;if(of_)window.fetch=function(i,o){var u="";
try{if(typeof i==="string"){u=fix(i);i=u;}
else if(i&&typeof i.url==="string"){u=fix(i.url);i=new Request(u,i);}}catch(e){}
var p=of_.call(this,i,o);
try{if(mutatesCart(u))p.then(function(r){if(r&&r.ok)queueSync();},function(){});}catch(e){}
return p;};
var oo=XMLHttpRequest.prototype.open;XMLHttpRequest.prototype.open=function(){
try{arguments[1]=fix(arguments[1]);
if(mutatesCart(arguments[1]))this.addEventListener("load",function(){queueSync();});}catch(e){}
return oo.apply(this,arguments);};
document.addEventListener("submit",function(e){var f=e.target;if(f&&f.tagName==="FORM"){
var a=f.getAttribute("action");var n=fix(a);if(a&&n!==a)f.setAttribute("action",n);}},true);
// Cart count is fetched here rather than rendered server-side. That keeps every
// listing page byte-identical for all shoppers, which is what lets the CDN cache
// them; baking the number in would make each page private to one visitor.
function paintCart(n){
  var sel="#cart-badge,.cart-badge,.cart-count,#CartCount,[data-cart-count],.cart-count-bubble span[aria-hidden]";
  var els=document.querySelectorAll(sel);
  for(var i=0;i<els.length;i++){
    els[i].textContent=String(n);
    els[i].setAttribute("data-cart-count",String(n));
    if(els[i].hasAttribute("hidden")&&n>0)els[i].removeAttribute("hidden");
  }
}
function syncCart(){
  try{
    of_.call(window,M+"/cart.js",{headers:{accept:"application/json"}})
      .then(function(r){return r.json()})
      .then(function(c){if(c&&typeof c.item_count==="number")paintCart(c.item_count)})
      .catch(function(){});
  }catch(e){}
}
// Coalesce bursts: a theme that fires its own cart events on top of the add
// request would otherwise re-read /cart.js several times for one click.
var syncT=null;
function queueSync(){clearTimeout(syncT);syncT=setTimeout(syncCart,60);}
if(document.readyState!=="loading")syncCart();else document.addEventListener("DOMContentLoaded",syncCart);
// Re-read after anything that mutates the cart.
window.addEventListener("pageshow",syncCart);
document.addEventListener("submit",function(e){
  var f=e.target;
  if(f&&f.tagName==="FORM"&&/\\/cart\\//.test(f.getAttribute("action")||""))setTimeout(syncCart,600);
},true);
// Themes announce their own cart mutations with these; honour them too, so a
// quick-add that bypasses fetch still repaints the count.
["cart:refresh","cart:updated","cart-update"].forEach(function(ev){
  document.addEventListener(ev,queueSync);
});
window.sfSyncCart=syncCart;
// Warm the next page while the shopper is still deciding. Catalogue pages are
// CDN-cached and carry a browser max-age, so a page fetched on hover is reused
// straight from cache on click — the navigation costs no network at all.
// Roughly 300ms of hover intent is a strong click signal; touch devices get it
// on touchstart, which lands ~100ms before the click.
(function(){
  try{
    var c=navigator.connection;
    if(c&&(c.saveData||/(^|-)2g$/.test(c.effectiveType||"")))return; // respect metered/slow links
  }catch(e){}
  var done={},count=0,timer=null,MAX=70;
  function eligible(a){
    if(!a||!a.href||count>=MAX)return null;
    if(a.hasAttribute("download")||a.target&&a.target!=="_self")return null;
    var u;try{u=new URL(a.href,location.href)}catch(e){return null}
    if(u.origin!==location.origin)return null;
    if(u.hash&&u.pathname===location.pathname)return null;
    var p=u.pathname;
    if(M&&p.indexOf(M)!==0)return null;
    var rest=M?p.slice(M.length):p;
    // Never warm anything that mutates or is shopper-specific.
    if(/^\\/(cart|checkout|account)(\\/|$)/.test(rest))return null;
    if(/\\.(js|json)$/.test(rest))return null;
    var key=u.href;
    return done[key]?null:key;
  }
  function warm(key){
    done[key]=1;count++;
    var l=document.createElement("link");
    l.rel="prefetch";l.href=key;l.as="document";
    document.head.appendChild(l);
  }
  function onIn(e){
    var a=e.target&&e.target.closest?e.target.closest("a[href]"):null;
    var key=eligible(a);
    if(!key)return;
    clearTimeout(timer);
    timer=setTimeout(function(){warm(key)},300);
  }
  function onOut(){clearTimeout(timer)}
  document.addEventListener("mouseover",onIn,{passive:true});
  document.addEventListener("mouseout",onOut,{passive:true});
  document.addEventListener("touchstart",function(e){
    var a=e.target&&e.target.closest?e.target.closest("a[href]"):null;
    var key=eligible(a);
    if(key)warm(key);
  },{passive:true});

  // Collection links additionally warm as they scroll into view, so browsing
  // the collections page leaves every collection the shopper has actually seen
  // ready to open instantly.
  //
  // Deliberately viewport-driven rather than warming all of them on load: at
  // ~124KB a page, 53 collections is ~6.4MB, which is a lot to spend on mobile
  // data for someone who opens one of them. The 400px margin still gets each
  // one warm before it is reachable.
  try{
    if(!("IntersectionObserver" in window))return;
    var io=new IntersectionObserver(function(entries){
      for(var i=0;i<entries.length;i++){
        var en=entries[i];
        if(!en.isIntersecting)continue;
        io.unobserve(en.target);
        var key=eligible(en.target);
        if(key)warm(key);
      }
    },{rootMargin:"400px"});
    var seen={};
    function observeCollectionLinks(root){
      var as=(root||document).querySelectorAll?(root||document).querySelectorAll("a[href]"):[];
      for(var i=0;i<as.length;i++){
        var a=as[i],h=a.getAttribute("href")||"";
        // A collection's own page, not the index and not "all".
        if(!/\\/collections\\/[^\\/?#]+$/.test(h))continue;
        if(seen[h])continue;
        seen[h]=1;
        io.observe(a);
      }
    }
    if(document.readyState!=="loading")observeCollectionLinks(document);
    else document.addEventListener("DOMContentLoaded",function(){observeCollectionLinks(document)});
    // Themes reveal collection grids lazily; pick those up too.
    new MutationObserver(function(ms){
      for(var i=0;i<ms.length;i++){
        var added=ms[i].addedNodes;
        for(var j=0;j<added.length;j++)if(added[j].nodeType===1)observeCollectionLinks(added[j]);
      }
    }).observe(document.documentElement,{childList:true,subtree:true});
  }catch(e){}
})();
})();</script>`;
}

/**
 * Hover inspector for the customizer preview.
 *
 * Outlines whatever section the cursor is over and tells the parent window
 * which one it is, so the settings panel can follow along. The outline itself
 * is pointer-events:none so it never swallows hovers or clicks; only the small
 * label is clickable, and clicking it jumps to that section's code.
 */
function inspectScript(mount: string): string {
  return `<script>(function(){
var M=${JSON.stringify(mount)};
var box,label,cur=null;
function ensure(){
  if(box)return;
  box=document.createElement("div");
  box.style.cssText="position:absolute;z-index:2147483646;border:2px solid #7c3aed;border-radius:6px;pointer-events:none;transition:all .06s ease-out;box-shadow:0 0 0 9999px rgba(124,58,237,.04)";
  label=document.createElement("button");
  label.style.cssText="position:absolute;top:-24px;left:0;z-index:2147483647;background:#7c3aed;color:#fff;font:600 11px/1 system-ui,sans-serif;padding:5px 8px;border:0;border-radius:5px;cursor:pointer;pointer-events:auto;white-space:nowrap";
  box.appendChild(label);
  document.body.appendChild(box);
}
function place(el){
  ensure();
  var r=el.getBoundingClientRect();
  box.style.top=(r.top+window.scrollY)+"px";
  box.style.left=(r.left+window.scrollX)+"px";
  box.style.width=r.width+"px";
  box.style.height=r.height+"px";
  box.style.display="block";
  label.textContent=(el.getAttribute("data-sf-name")||el.getAttribute("data-sf-type")||"Section")+"  ‹ ›";
}
function hide(){ if(box) box.style.display="none"; cur=null; }
function post(kind,el){
  try{parent.postMessage({source:"sf-inspect",kind:kind,
    key:el.getAttribute("data-sf-key"),
    type:el.getAttribute("data-sf-type"),
    name:el.getAttribute("data-sf-name")},"*");}catch(e){}
}
document.addEventListener("mouseover",function(e){
  var t=e.target;
  if(!t||!t.closest)return;
  var el=t.closest("[data-sf-key]");
  if(!el){return;}
  if(el===cur)return;
  cur=el; place(el); post("hover",el);
},true);
document.addEventListener("mouseleave",function(){hide();},false);
window.addEventListener("scroll",function(){ if(cur)place(cur); },true);
window.addEventListener("resize",function(){ if(cur)place(cur); });
// Clicking the label opens that section's code; it never navigates.
document.addEventListener("click",function(e){
  if(label&&e.target===label){ e.preventDefault(); e.stopPropagation(); if(cur) post("code",cur); }
},true);
// Report scroll so the panel can restore it after a live re-render.
var sy=0;
window.addEventListener("scroll",function(){
  sy=window.scrollY||0;
  try{parent.postMessage({source:"sf-inspect",kind:"scroll",y:sy},"*");}catch(e){}
},{passive:true});
// Links navigate the DRAFT, not the saved page: tell the panel to re-render
// at that path instead of loading the real URL and losing unsaved edits.
document.addEventListener("click",function(e){
  var a=e.target&&e.target.closest?e.target.closest("a[href]"):null;
  if(!a)return;
  var h=a.getAttribute("href")||"";
  if(!h||h.charAt(0)==="#"||/^(?:[a-z][a-z0-9+.-]*:)/i.test(h))return;
  if(a.target&&a.target!=="_self")return;
  var p=h;
  if(M&&p.indexOf(M)===0)p=p.slice(M.length)||"/";
  if(p.charAt(0)!=="/")return;
  e.preventDefault();
  try{parent.postMessage({source:"sf-inspect",kind:"navigate",path:p},"*");}catch(err){}
},true);
// The panel can ask us to highlight a section, or restore scroll.
window.addEventListener("message",function(e){
  var d=e.data;
  if(!d||d.source!=="sf-panel")return;
  if(d.kind==="scroll"){window.scrollTo(0,Number(d.y)||0);return;}
  if(d.kind==="clear"){hide();return;}
  var el=document.querySelector('[data-sf-key="'+String(d.key).replace(/"/g,'')+'"]');
  if(el){cur=el;place(el);el.scrollIntoView({behavior:"smooth",block:"center"});}
});
})();</script>`;
}

// ---- Built-in fallbacks (used only when the theme has no such template) -----
const FALLBACK_CSS = `<style>
.sf-fb{font:15px/1.6 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:#0f172a;max-width:1200px;margin:0 auto;padding:24px}
.sf-fb a{color:inherit;text-decoration:none}
.sf-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(200px,1fr));gap:20px}
.sf-card{border:1px solid #e2e8f0;border-radius:14px;overflow:hidden;background:#fff}
.sf-card img{width:100%;aspect-ratio:1;object-fit:cover;display:block;background:#f1f5f9}
.sf-card .b{padding:10px 12px}
.sf-t{font-size:14px;margin:0 0 4px}
.sf-p{font-weight:700}
.sf-mut{color:#64748b;font-size:13px}
.sf-btn{display:block;width:100%;background:#0f172a;color:#fff;border:1px solid #0f172a;border-radius:10px;padding:13px 18px;font-size:15px;cursor:pointer;margin-top:10px}
.sf-btn--alt{background:#fff;color:#0f172a}
.sf-btn[disabled]{opacity:.5;cursor:not-allowed}
.sf-row{display:flex;gap:24px;flex-wrap:wrap}
.sf-row>*{flex:1 1 320px}
table.sf-tb{width:100%;border-collapse:collapse}table.sf-tb td,table.sf-tb th{border-bottom:1px solid #e2e8f0;padding:10px;text-align:start}
</style>`;

/** The renderer's `t`: a key (and named values such as count) to text in the shopper's language. */
type Translate = (key: string, named?: Record<string, unknown>) => string;

function fbCard(p: ProductDrop, money: (v: unknown) => string): string {
  const img = p.featured_image ? String(p.featured_image) : "";
  return `<a class="sf-card" href="${escapeHtml(p.url)}">
    ${img ? `<img src="${escapeHtml(img)}" alt="${escapeHtml(p.title)}" loading="lazy">` : `<div style="aspect-ratio:1;background:#f1f5f9"></div>`}
    <div class="b"><h3 class="sf-t">${escapeHtml(p.title)}</h3>
    <div class="sf-p">${escapeHtml(money(p.price_min))}</div>
    ${p.available ? "" : `<div class="sf-mut">Sold out</div>`}</div></a>`;
}

function fallbackTemplate(
  route: RenderRoute,
  catalog: Catalog,
  mount: string,
  money: (v: unknown) => string,
  t: Translate,
): string {
  const wrap = (inner: string) => `${FALLBACK_CSS}<div class="sf-fb">${inner}</div>`;
  // Every word here goes through `t` (theme locale / Translate & Adapt first,
  // then the platform's own en/ar text): never English on an Arabic page.
  const tx = (key: string, named?: Record<string, unknown>) => escapeHtml(t(key, named));

  if (route.type === "product" && route.product) {
    const p = route.product;
    const img = p.featured_image ? String(p.featured_image) : "";
    const opts = p.variants
      .map(
        (v) =>
          `<option value="${escapeHtml(v.id)}"${v.available ? "" : " disabled"}>${escapeHtml(v.title)} — ${escapeHtml(money(v.price))}${v.available ? "" : ` (${tx("products.product.sold_out")})`}</option>`,
      )
      .join("");
    return wrap(`<div class="sf-row">
      <div>${img ? `<img src="${escapeHtml(img)}" alt="" style="width:100%;border-radius:14px">` : ""}</div>
      <div><h1>${escapeHtml(p.title)}</h1>
      <p class="sf-p" style="font-size:22px">${escapeHtml(money(p.price_min))}</p>
      <div class="sf-mut">${escapeHtml(p.description)}</div>
      <form method="post" action="${mount}/cart/add" style="margin-top:16px">
        <select name="id" style="padding:10px;border-radius:10px;border:1px solid #cbd5e1">${opts}</select>
        <input type="hidden" name="quantity" value="1">
        <button class="sf-btn sf-btn--alt" type="submit" name="add" value="1"${p.available ? "" : " disabled"}>${p.available ? tx("products.product.add_to_cart") : tx("products.product.sold_out")}</button>
        ${p.available ? `<button class="sf-btn" type="submit" name="checkout" value="1">${tx("products.product.buy_it_now")}</button>` : ""}
      </form></div></div>`);
  }

  if (route.type === "collection" && route.collection) {
    const c = route.collection;
    return wrap(`<h1>${escapeHtml(c.title)}</h1><p class="sf-mut">${tx("templates.collection.products_count", { count: c.products_count })}</p>
      <div class="sf-grid">${c.products.map((p) => fbCard(p, money)).join("")}</div>`);
  }

  if (route.type === "list-collections") {
    return wrap(`<h1>${tx("templates.list_collections.title")}</h1><div class="sf-grid">${catalog.collections
      .map(
        (c) =>
          `<a class="sf-card" href="${escapeHtml(c.url)}"><div class="b"><h3 class="sf-t">${escapeHtml(c.title)}</h3><div class="sf-mut">${tx("templates.collection.products_count", { count: c.products_count })}</div></div></a>`,
      )
      .join("")}</div>`);
  }

  if (route.type === "search") {
    const res = route.searchResults ?? [];
    return wrap(`<h1>${tx("templates.search.title")}</h1>
      <form action="${mount}/search" method="get"><input name="q" value="${escapeHtml(route.searchTerms ?? "")}" aria-label="${tx("general.search.search")}" style="padding:10px;border-radius:10px;border:1px solid #cbd5e1"><button class="sf-btn">${tx("general.search.search")}</button></form>
      <p class="sf-mut">${tx("templates.search.results_with_count", { count: res.length })}</p>
      <div class="sf-grid">${res.map((p) => fbCard(p, money)).join("")}</div>`);
  }

  if (route.type === "cart") {
    const cart = (route.cart ?? {}) as any;
    const items = (cart.items ?? []) as any[];
    if (!items.length)
      return wrap(`<h1>${tx("sections.cart.title")}</h1><p class="sf-mut">${tx("sections.cart.empty")}</p><a class="sf-btn" href="${mount}/collections/all">${tx("general.continue_shopping")}</a>`);
    return wrap(`<h1>${tx("sections.cart.title")}</h1>
      <form method="post" action="${mount}/cart"><table class="sf-tb"><tbody>
      ${items
        .map(
          (i) =>
            `<tr><td>${escapeHtml(i.title)}</td><td>${escapeHtml(money(i.price))}</td>
             <td><input name="updates[]" type="number" min="0" value="${i.quantity}" style="width:64px;padding:6px"></td>
             <td>${escapeHtml(money(i.line_price))}</td></tr>`,
        )
        .join("")}
      </tbody></table>
      <p class="sf-p">${tx("sections.cart.subtotal")}: ${escapeHtml(money(cart.total_price))}</p>
      <button class="sf-btn" name="update" value="1" type="submit">${tx("sections.cart.update")}</button>
      <button class="sf-btn" name="checkout" value="1" type="submit">${tx("sections.cart.checkout")}</button>
      </form>`);
  }

  if (route.type === "404") {
    // No path, no "theme": one language, words a shopper understands.
    return wrap(`<h1>${tx("templates.404.title")}</h1><p class="sf-mut">${tx("templates.404.not_found_text")}</p>
      <a class="sf-btn" href="${mount}/collections/all">${tx("templates.404.all_products")}</a>`);
  }

  // index
  const featured = catalog.products.slice(0, 12);
  return wrap(`<h1>${escapeHtml(catalog.shop.name)}</h1>
    <p class="sf-mut">${tx("templates.collection.products_count", { count: catalog.products.length })}</p>
    <div class="sf-grid">${featured.map((p) => fbCard(p, money)).join("")}</div>`);
}

// ---- Main renderer ----------------------------------------------------------
export async function renderThemePage(input: RenderInput): Promise<string> {
  const { catalog, route, cssAssets = [] } = input;
  // Comment bodies emptied first, as Shopify never parses them: nested
  // comments and stray Liquid inside a comment would fail liquidjs
  // (`tag "endcomment" not found`). Line numbers are kept.
  const files = withBlankComments(input.files);
  const customization = input.customization ?? EMPTY_CUSTOMIZATION;
  const mount = input.mount.replace(/\/$/, "");
  const baseMount = (input.baseMount ?? input.mount).replace(/\/$/, "");
  const localizeLink = input.localizePath ?? ((p: string) => p);
  const assetBase = input.assetBase.endsWith("/") ? input.assetBase : `${input.assetBase}/`;
  const assetVersion = input.assetVersion ?? "";
  const currency = catalog.shop.currency || "EGP";
  const shopName = input.shopName || catalog.shop.name || "Store";

  const asset = (name: unknown) =>
    shopImageUrl(name) ??
    withVersion(`${assetBase}assets/${String(name ?? "").replace(/^\//, "")}`, assetVersion);

  // ---- Theme settings -------------------------------------------------------
  const schema = tryJSON<any[]>(files["config/settings_schema.json"]);
  const schemaDefaults: Record<string, unknown> = {};
  if (Array.isArray(schema))
    for (const panel of asList<any>(schema))
      for (const s of asList<any>(panel?.settings)) if (s?.id) schemaDefaults[s.id] = s.default ?? "";

  // Text settings in the shopper's language (phase 2), matched by their text.
  const used = input.usedTranslations;
  const swapSetting = (text: string): string => {
    const t = byHash(input.settingText, text);
    // A translation kept exactly as the source ("Beauty", a brand name) is
    // still a stored one: named, so the browser translator leaves it alone
    // instead of turning the logo into «جمال حاجز».
    if (t !== text || hasStored(input.settingText, text)) used?.add(t);
    return t;
  };
  const settings = swapTextSettings(
    {
      ...schemaDefaults,
      ...themeSettingsData(files),
      ...customization.settings,
    },
    globalSettingTypes(files),
    swapSetting,
  );

  // ---- Locales --------------------------------------------------------------
  const localeKey =
    Object.keys(files).find((k) => /^locales\/[\w-]+\.default\.json$/.test(k)) ??
    Object.keys(files).find((k) => /^locales\/en\.json$/.test(k)) ??
    Object.keys(files).find((k) => /^locales\/[\w-]+\.json$/.test(k) && !k.includes("schema"));
  // Shopify's locale files may open with a /* … */ header: not JSON, so it goes first.
  const localeJSON = (txt: string | undefined) => tryJSON<any>(txt?.replace(/^\uFEFF?\s*\/\*[\s\S]*?\*\//, ""));
  const locale = localeJSON(localeKey ? files[localeKey] : undefined) ?? {};
  // The shopper's language. `t` looks a key up in three places, first hit wins:
  //   1. the translation stored from the dashboard (Translate & Adapt, 0096)
  //   2. the theme's own locales/<language>.json (Shopify names Arabic ar.json,
  //      or ar.default.json when Arabic is the default)
  //   3. the theme's default file, so a half-translated theme shows the
  //      default language for the rest rather than raw keys.
  const shopperLocale = input.locale === "ar" ? "ar" : "en";
  const language = String(input.language || shopperLocale).toLowerCase();
  const sourceLanguage = (localeKey?.match(/^locales\/([\w-]+?)(?:\.default)?\.json$/i)?.[1] ?? "en").toLowerCase();
  const languageKey = language !== sourceLanguage ? localeFileFor(files, language) : null;
  const localeOwn = languageKey && languageKey !== localeKey ? localeJSON(files[languageKey]) : null;
  const stored: Record<string, string> = input.themeTranslations ?? {};
  const lookup = (root: any, parts: string[]): any => {
    let cur: any = root;
    for (const p of parts) {
      if (cur && typeof cur === "object" && p in cur) cur = cur[p];
      else return undefined;
    }
    return cur;
  };
  const translate = (key: unknown, ...args: any[]): string => {
    const k = String(key ?? "");
    const parts = k.split(".");
    // liquidjs hands named filter arguments over as [key, value] pairs.
    const named: Record<string, unknown> = {};
    for (const a of args) {
      if (Array.isArray(a) && a.length === 2 && typeof a[0] === "string") named[a[0]] = a[1];
      else if (a && typeof a === "object" && !Array.isArray(a)) Object.assign(named, a);
    }
    // Shopify pluralises with a `count` argument: key.zero for 0 when there is
    // one, then the language's own CLDR form (Arabic has zero/one/two/few/
    // many/other), then key.other.
    const hasCount = "count" in named;
    const n = Number(named.count);
    const textOf = (v: unknown): string | undefined =>
      typeof v === "string" ? v : v && typeof v === "object" && hasCount ? pickPlural(v as Record<string, unknown>, language, n) : undefined;
    // 1. stored from the dashboard (flat keys; plural forms as "key.one").
    let out: string | undefined =
      typeof stored[k] === "string"
        ? stored[k]
        : hasCount
          ? pluralCandidates(language, n).map((f) => stored[`${k}.${f}`]).find((v) => typeof v === "string")
          : undefined;
    if (out !== undefined) used?.add(out);
    // 2. the theme's own file for this language, 3. the platform's own words
    // in this language (storefront-text), 4. the theme's default file,
    // 5. the platform's English, 6. the key itself.
    const later: (() => unknown)[] = [
      () => (localeOwn ? lookup(localeOwn, parts) : language === sourceLanguage ? lookup(locale, parts) : undefined),
      () => storefrontText(language, k),
      () => lookup(locale, parts),
      () => storefrontText("en", k),
    ];
    for (const next of later) {
      if (out !== undefined) break;
      out = textOf(next());
    }
    if (out === undefined) return k;
    return out.replace(/\{\{\s*(\w+)\s*\}\}/g, (m, k) =>
      // nil prints nothing, as {{ x }} does in Liquid.
      k in named ? String(named[k] ?? "") : m,
    );
  };

  // ---- Money ----------------------------------------------------------------
  // In the shopper's language (lib/money-format): English exactly as before,
  // Arabic with ar-EG digits and "ج.م", as the checkout shows it.
  const moneyLocale = input.locale === "ar" ? "ar" : "en";
  const amount = (v: unknown): string => formatAmount(v, moneyLocale);
  const money = (v: unknown) => formatMoney(v, currency, moneyLocale);

  // ---- Routes ---------------------------------------------------------------
  const routes = {
    root_url: `${mount}/`,
    localization_url: `${mount}/localization`,
    account_url: `${mount}/account`,
    account_login_url: `${mount}/account/login`,
    account_logout_url: `${mount}/account/logout`,
    account_register_url: `${mount}/account/register`,
    account_addresses_url: `${mount}/account/addresses`,
    account_recover_url: `${mount}/account/recover`,
    cart_url: `${mount}/cart`,
    cart_add_url: `${mount}/cart/add`,
    cart_change_url: `${mount}/cart/change`,
    cart_clear_url: `${mount}/cart/clear`,
    cart_update_url: `${mount}/cart/update`,
    search_url: `${mount}/search`,
    collections_url: `${mount}/collections`,
    all_products_collection_url: `${mount}/collections/all`,
    predictive_search_url: `${mount}/search/suggest`,
    product_recommendations_url: `${mount}/recommendations/products`,
  };

  // Shopify-style keyed lookups: collections['handle'], all_products['handle'].
  // Declared before the menus, which link items back to their collection drop.
  const collectionsByHandle: Record<string, unknown> = {};
  for (const c of catalog.collections) collectionsByHandle[c.handle] = c;
  const allProducts: Record<string, unknown> = {};
  for (const p of catalog.products) allProducts[p.handle] = p;

  // ---- Navigation menus -----------------------------------------------------
  const currentPath = route.path === "/" ? "/" : route.path;

  /** A merchant menu item → Shopify's `link` drop, nested to any depth. */
  function toLink(item: { title: string; url: string; children: any[] }): any {
    const raw = String(item.url ?? "").trim() || "/";
    const local = localizeLink(raw.startsWith("/") ? raw : `/${raw}`);
    const url = /^(https?:)?\/\//i.test(raw) ? raw : `${mount}${local}`;
    const links = (item.children ?? []).map(toLink);
    const active = raw === currentPath || local === currentPath;
    const childActive = links.some((l: any) => l.active || l.child_active);
    const handle = raw.match(/^\/collections\/([^/?#]+)$/)?.[1];
    return {
      title: String(item.title ?? ""),
      url,
      // Themes branch on `type` to decide whether to show a collection image.
      type: raw.startsWith("/collections/")
        ? "collection_link"
        : raw.startsWith("/products/")
          ? "product_link"
          : raw === "/"
            ? "frontpage_link"
            : "http_link",
      active,
      child_active: childActive,
      current: active,
      links,
      levels: links.length ? 1 + Math.max(...links.map((l: any) => l.levels ?? 0)) : 0,
      object: handle ? (collectionsByHandle[handle] ?? null) : null,
    };
  }

  function toMenu(def: { handle: string; title: string; items: any[] }): any {
    const links = (def.items ?? []).map(toLink);
    return {
      title: def.title,
      handle: def.handle,
      links,
      levels: links.length ? 1 + Math.max(...links.map((l: any) => l.levels ?? 0)) : 0,
    };
  }

  // Until menus are built in the dashboard, derive one from collections so the
  // theme's navigation is never empty.
  const fallbackMenu = toMenu({
    handle: "main-menu",
    title: "Main menu",
    items: [
      { title: byHash(input.storeText, "Home"), url: "/", children: [] },
      { title: byHash(input.storeText, "Shop all"), url: "/collections/all", children: [] },
      ...catalog.collections
        .filter((c) => c.handle !== "all")
        .slice(0, 8)
        .map((c) => ({ title: String(c.title), url: `/collections/${c.handle}`, children: [] })),
    ],
  });

  const menusByHandle: Record<string, unknown> = {};
  for (const def of catalog.menus ?? []) menusByHandle[def.handle] = toMenu(def);

  // Only when a theme asks for it by name, or when there are no menus at all.
  const defaultMenu =
    menusByHandle["main-menu"] ?? Object.values(menusByHandle)[0] ?? fallbackMenu;
  if (!menusByHandle["main-menu"]) menusByHandle["main-menu"] = defaultMenu;

  /**
   * An empty menu, for a handle no menu has.
   *
   * This used to be the MAIN MENU, which is how a footer block asking for
   * "footer" rendered all 54 top-level links. A fallback is the right instinct
   * for a theme whose navigation would otherwise be blank on a fresh shop, and
   * exactly the wrong one here: it turns "this menu does not exist" into "here
   * is a different menu", and a theme that has its own fallback - as this one
   * does - never gets the chance to use it.
   */
  const emptyMenu = toMenu({ handle: "", title: "", items: [] });

  // liquidjs reads properties with `ownPropertyOnly: true`, so it calls
  // hasOwnProperty BEFORE the `get` trap — without a matching
  // getOwnPropertyDescriptor trap the lookup returns undefined and the trap
  // never runs.
  const RESERVED = new Set(["toLiquid", "then", "toJSON", "toString"]);

  const linklists = new Proxy(menusByHandle, {
    get(target, prop: string | symbol) {
      if (typeof prop !== "string") return (target as any)[prop];
      if (prop in target) return (target as any)[prop];
      if (RESERVED.has(prop)) return undefined;
      // A key that stringified from a resolved menu object still finds it.
      const h = handleOf(prop);
      if (h && h in target) return (target as any)[h];
      return emptyMenu;
    },
    has() {
      return true;
    },
    getOwnPropertyDescriptor(target, prop) {
      if (typeof prop === "string" && !(prop in target) && !RESERVED.has(prop))
        return { configurable: true, enumerable: false, value: emptyMenu, writable: false };
      return Reflect.getOwnPropertyDescriptor(target, prop);
    },
  });

  /** linklists[x] where x is a handle OR an already-resolved menu object. */
  const menuFor = (key: unknown): unknown => pickMenu(menusByHandle, key, emptyMenu);

  /**
   * Shopify hands themes an OBJECT for `collection`, `product` and `link_list`
   * settings, not the stored handle. Without this a theme doing
   * `settings.menu.links` or `settings.featured.url` silently gets nothing —
   * or renders the wrong thing entirely.
   */
  function resolveTypedSettings(
    values: Record<string, unknown>,
    types: Record<string, string>,
  ): Record<string, unknown> {
    // Printing a resolved object directly ({{ settings.x }}) must show its title
    // like Shopify — not the raw "[object Object]".
    const labelObj = (o: unknown, preferHandle = false): void => {
      if (o && typeof o === "object" && !Array.isArray(o)) {
        const r = o as Record<string, unknown>;
        if (!Object.prototype.hasOwnProperty.call(r, "toString")) {
          // A MENU stringifies to its handle, everything else to its title.
          // The only place a menu setting is ever printed is as a
          // linklists[...] key, and stringifying it to the title made that
          // lookup miss - which is what rendered the main menu in the footer.
          const label = preferHandle
            ? String(r.handle ?? r.title ?? "")
            : String(r.title ?? r.name ?? r.handle ?? "");
          Object.defineProperty(r, "toString", { value: () => label, enumerable: false, configurable: true });
        }
      }
    };
    let out: Record<string, unknown> | null = null;
    for (const [id, type] of Object.entries(types)) {
      if (!OBJECT_SETTING_TYPES.has(type)) continue;
      const raw = values[id];
      if (raw == null || raw === "") continue;
      // Already an object (a previous resolve, or a literal in the JSON).
      if (typeof raw === "object" && !Array.isArray(raw)) continue;

      let resolved: unknown;
      if (type === "collection") resolved = collectionsByHandle[String(raw)] ?? null;
      else if (type === "product") resolved = allProducts[String(raw)] ?? null;
      else if (type === "link_list") resolved = menuFor(raw);
      else if (type === "collection_list")
        resolved = (Array.isArray(raw) ? raw : [raw])
          .map((h) => collectionsByHandle[String(h)])
          .filter(Boolean);
      else
        resolved = (Array.isArray(raw) ? raw : [raw])
          .map((h) => allProducts[String(h)])
          .filter(Boolean);

      if (resolved == null) continue;
      if (Array.isArray(resolved)) resolved.forEach((o) => labelObj(o));
      else labelObj(resolved, type === "link_list");
      out = out ?? { ...values };
      out[id] = resolved;
    }
    return out ?? values;
  }

  const canonicalPath = `${mount}${route.path === "/" ? "/" : route.path}`;
  const pageTitleFor = (): string => {
    if (route.type === "product" && route.product) {
      // The product's own SEO title when it has one, as Shopify does.
      const seo = String((route.product as any).seo_title ?? "").trim();
      return seo || `${route.product.title} — ${shopName}`;
    }
    if (route.type === "collection" && route.collection) return `${route.collection.title} — ${shopName}`;
    // In the shopper's language, through `t` like the theme's own text.
    if (route.type === "search") return `${translate("templates.search.title")} — ${shopName}`;
    if (route.type === "cart") return `${translate("templates.cart.cart")} — ${shopName}`;
    if (route.type === "404") return `${translate("templates.404.title")} — ${shopName}`;
    if ((route.type === "page" || route.type === "policy") && route.pageTitle) return `${route.pageTitle} — ${shopName}`;
    return shopName;
  };

  const templateName =
    route.type === "list-collections" ? "list-collections" : route.type;

  // Random product recommendations for the product page (powers "you may also
  // like" and bundle widgets that read `recommendations.products` inline —
  // no collection required).
  const recProducts = (() => {
    if (route.type !== "product") return [] as unknown[];
    const curId = route.product ? String((route.product as any).id) : "";
    const pool = catalog.products.filter(
      (p) =>
        String((p as any).id) !== curId &&
        (p as any).available !== false &&
        (p as any).featured_image,
    );
    for (let i = pool.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const t = pool[i];
      pool[i] = pool[j];
      pool[j] = t;
    }
    return pool.slice(0, 4);
  })();

  // ---- Languages -------------------------------------------------------------
  // The theme's own selector lists these and posts locale_code to
  // routes.localization_url (or follows root_url, which sets the language and
  // comes back; storefront-handler handles both).
  // root_url: the language being shown is the shop itself (as on Shopify, so
  // links a theme builds from request.locale.root_url need no detour); the
  // other one is <mount>/<code>, which switches and comes back.
  // The store's published languages (store_locales, 0095; English + Arabic
  // without it), as theme-i18n's languageDrop builds them.
  const storeLanguages = input.languages?.length ? input.languages : FALLBACK_LANGUAGES.map((l) => ({ ...l }));
  const availableLanguages = publishedLanguages(storeLanguages).map((l) => languageDrop(l.code, storeLanguages, language, baseMount));
  const currentLanguage =
    availableLanguages.find((l) => l.iso_code === language) ?? languageDrop(language, storeLanguages, language, baseMount);

  const globals: Record<string, unknown> = {
    // A global `link_list` / `collection` setting must reach the theme as the
    // object it expects, not the stored handle.
    settings: resolveTypedSettings(settings, globalSettingTypes(files)),
    shop: {
      name: shopName,
      email: catalog.shop.email,
      phone: catalog.shop.phone,
      description: catalog.shop.description,
      currency,
      money_format: moneyFormatString(currency, moneyLocale),
      money_with_currency_format: moneyFormatString(currency, moneyLocale),
      url: mount || "/",
      secure_url: mount || "/",
      domain: "",
      permanent_domain: "",
      enabled_payment_types: ["cash_on_delivery"],
      address: catalog.shop.address,
      brand: {},
      types: [...new Set(catalog.products.map((p) => String(p.type)).filter(Boolean))],
      vendors: [...new Set(catalog.products.map((p) => String(p.vendor)).filter(Boolean))],
      products_count: catalog.products.length,
      collections_count: catalog.collections.length,
      customer_accounts_enabled: false,
      customer_accounts_optional: true,
      ...liquidShopPolicies(input.policies ?? []),
      metafields: {},
      // Shopify's shop.published_locales: one shop_locale per published store
      // language (iso_code, name, endonym_name, primary, root_url), the same
      // objects as localization.available_languages. Theme language menus
      // loop over either.
      published_locales: availableLanguages,
    },
    request: {
      design_mode: false,
      visual_preview_mode: false,
      page_type: templateName,
      host: "",
      origin: "",
      path: canonicalPath,
      locale: currentLanguage,
    },
    // Boxed so both `{{ template }}` / `template contains 'x'` and
    // `template.name` behave the way Shopify themes expect.
    template: Object.assign(new String(templateName), {
      name: templateName,
      suffix: "",
      directory: "",
    }),
    routes,
    linklists,
    collections: collectionsByHandle,
    all_products: allProducts,
    articles: {},
    blogs: {},
    pages: {},
    customer: null,
    cart: route.cart ?? {
      items: [],
      item_count: 0,
      total_price: 0,
      original_total_price: 0,
      items_subtotal_price: 0,
      total_discount: 0,
      empty: true,
      currency,
      note: "",
      attributes: {},
      requires_shipping: false,
    },
    search: {
      performed: route.type === "search",
      terms: route.searchTerms ?? "",
      results: route.searchResults ?? [],
      results_count: (route.searchResults ?? []).length,
      types: ["product"],
      default_sort_by: "relevance",
      filters: [],
    },
    localization: {
      language: currentLanguage,
      country: { iso_code: "EG", name: "Egypt", currency: { iso_code: currency, symbol: currency } },
      available_languages: availableLanguages,
      available_countries: [],
      market: { handle: "main", id: "main" },
    },
    // nil, as on Shopify when no tag filter is applied. An empty array is
    // truthy (in Liquid and in JS), so `{% if current_tags %} – tagged "…"`
    // put 'tagged ""' in every page title.
    current_tags: null,
    current_page: route.page,
    page_title: pageTitleFor(),
    page_description:
      route.type === "product" && route.product && String((route.product as any).seo_description ?? "").trim()
        ? String((route.product as any).seo_description).trim()
        : catalog.shop.description,
    canonical_url: canonicalPath,
    powered_by_link: "",
    content_for_header: "",
    content_for_index: "",
    scripts: [],
    handle: route.product?.handle ?? route.collection?.handle ?? "",
    // Page-scoped objects
    product: route.product ?? null,
    variant: route.variant ?? null,
    collection: route.collection ?? null,
    // Shopify's product-recommendations object (bundle / "you may also like").
    recommendations: {
      performed: route.type === "product",
      products: recProducts,
      products_count: recProducts.length,
      intent: "related",
    },
    // Shopify exposes an array of every collection on list-collections pages.
    all_collections: catalog.collections,
  };

  // ---- Liquid engine --------------------------------------------------------
  function resolveKey(name: string): string | null {
    const n = String(name).replace(/\.liquid$/, "").replace(/^\.?\//, "");
    for (const t of [`snippets/${n}.liquid`, `sections/${n}.liquid`, `${n}.liquid`, n])
      if (t in files) return t;
    return null;
  }

  const engine: any = new Liquid({
    extname: ".liquid",
    strictFilters: false,
    strictVariables: false,
    jsTruthy: true,
    relativeReference: false,
    // NOTE: liquidjs requires `readFile`/`readFileSync` — a `read` method is
    // ignored and every {% render %} / {% include %} then throws.
    fs: {
      sep: "/",
      async exists(fp: string) {
        return resolveKey(fp) !== null;
      },
      async readFile(fp: string) {
        const k = resolveKey(fp);
        return k ? files[k] : "";
      },
      existsSync(fp: string) {
        return resolveKey(fp) !== null;
      },
      readFileSync(fp: string) {
        const k = resolveKey(fp);
        return k ? files[k] : "";
      },
      resolve(_dir: string, file: string) {
        return file;
      },
      async contains() {
        return true;
      },
      containsSync() {
        return true;
      },
      dirname(p: string) {
        return p;
      },
    },
  } as any);

  // ---- Filters --------------------------------------------------------------
  const imgUrl = (v: any): string => {
    if (!v) return "";
    if (typeof v === "string")
      return /^https?:\/\//.test(v) || v.startsWith("//") ? v : shopImageUrl(v) ?? asset(v);
    return String(v.src || v.url || v.preview_image?.src || v || "");
  };
  const withinUrl = (url: any, col: any): string => {
    const u = String(url ?? "");
    const h = col?.handle;
    return h ? `${mount}/collections/${h}${u.startsWith(mount) ? u.slice(mount.length) : u}` : u;
  };

  const filters: Record<string, (...a: any[]) => any> = {
    asset_url: asset,
    global_asset_url: asset,
    shopify_asset_url: asset,
    asset_img_url: (v) => asset(v),
    file_url: asset,
    file_img_url: asset,
    img_url: imgUrl,
    image_url: imgUrl,
    product_img_url: imgUrl,
    collection_img_url: imgUrl,
    article_img_url: imgUrl,
    external_video_url: (v) => String(v ?? ""),
    stylesheet_tag: (u) => `<link rel="stylesheet" href="${u}" media="all">`,
    script_tag: (u) => `<script src="${u}" defer></script>`,
    image_tag: (u, ...rest) => {
      const named = rest.find((a) => a && typeof a === "object" && !Array.isArray(a)) as any;
      const alt = named?.alt ? ` alt="${escapeHtml(named.alt)}"` : ` alt=""`;
      const cls = named?.class ? ` class="${escapeHtml(named.class)}"` : "";
      return `<img src="${imgUrl(u)}" loading="lazy"${alt}${cls}>`;
    },
    img_tag: (u, alt = "") => `<img src="${imgUrl(u)}" alt="${escapeHtml(alt)}" loading="lazy">`,
    // Shopify does INTEGER division when both operands are integers (liquidjs
    // does float) — that's why a sale % rendered as -58.3416…% instead of -58%.
    divided_by: (a: any, b: any) => {
      const x = Number(a) || 0;
      const y = Number(b) || 0;
      if (!y) return 0;
      return Number.isInteger(Number(a)) && Number.isInteger(Number(b)) ? Math.floor(x / y) : x / y;
    },
    t: translate,
    translate,
    money,
    money_with_currency: (v) => `${money(v)}`,
    money_without_currency: amount,
    money_without_trailing_zeros: (v) => formatMoney(v, currency, moneyLocale, false),
    json: (v) => {
      try {
        return JSON.stringify(v ?? null);
      } catch {
        return "null";
      }
    },
    handle: slugify,
    handleize: slugify,
    url_for_type: (v: any) => `${mount}/collections/types?q=${encodeURIComponent(String(v ?? ""))}`,
    url_for_vendor: (v: any) => `${mount}/collections/vendors?q=${encodeURIComponent(String(v ?? ""))}`,
    within: withinUrl,
    link_to: (text: any, url: any) => `<a href="${url ?? "#"}">${text ?? ""}</a>`,
    link_to_type: (v: any) => `<a href="${mount}/collections/all">${v ?? ""}</a>`,
    link_to_vendor: (v: any) => `<a href="${mount}/collections/all">${v ?? ""}</a>`,
    placeholder_svg_tag: () =>
      `<svg viewBox="0 0 100 100" xmlns="http://www.w3.org/2000/svg" style="width:100%;height:100%"><rect width="100" height="100" fill="#e7eaee"/></svg>`,
    payment_type_img_url: () => "",
    payment_type_svg_tag: () => "",
    font_modify: (v: any) => v,
    font_url: () => "",
    font_face: () => "",
    weight_with_unit: (v: any) => `${Number(v ?? 0)} kg`,
    highlight: (v: any) => v,
    highlight_active_tag: (v: any) => v,
    format_address: (v: any) => (v && typeof v === "object" ? String(v.summary ?? "") : String(v ?? "")),
    metafield_tag: (v: any) => v,
    metafield_text: (v: any) => v,
    structured_data: () => "",
    pluralize: (n: any, single: any, plural: any) => (Number(n) === 1 ? single : plural),
    camelize: (v: any) =>
      String(v ?? "").replace(/[-_\s]+(.)?/g, (_, c) => (c ? c.toUpperCase() : "")),
    camelcase: (v: any) => String(v ?? ""),
    time_tag: (v: any) => `<time>${escapeHtml(v)}</time>`,
    default_pagination: () => "",
    sort_by: (url: any, key: any) => `${url ?? ""}?sort_by=${key ?? ""}`,
    currency_selector: () => "",
    brightness_difference: () => 0,
    color_brightness: () => 128,
    color_modify: (v: any) => v,
    color_lighten: (v: any) => v,
    color_darken: (v: any) => v,
    color_mix: (v: any) => v,
    color_extract: () => 0,
    color_to_rgb: (v: any) => v,
    color_to_hex: (v: any) => v,
    color_to_hsl: (v: any) => v,
    color_saturate: (v: any) => v,
    color_desaturate: (v: any) => v,
    color_contrast: () => 1,
    color_difference: () => 0,
    hex_to_rgba: (v: any) => v,

    // {{ form | payment_button }} — Shopify's dynamic checkout button. Ours
    // submits the same product form, but flags the post so /cart/add sends the
    // shopper straight to checkout instead of the cart page. The Shopify class
    // names are kept so the theme's own button CSS still applies.
    payment_button: () =>
      `<div class="shopify-payment-button"><button type="submit" name="checkout" value="1" class="shopify-payment-button__button shopify-payment-button__button--unbranded">Buy it now</button></div>`,
    // Installment messaging — no provider here, so it renders nothing.
    payment_terms: () => "",
  };
  for (const [name, fn] of Object.entries(filters)) engine.registerFilter(name, fn);

  // ---- Tags -----------------------------------------------------------------
  function registerWrap(
    name: string,
    open: string | ((args: string) => string),
    close: string,
    scopeVar?: () => Record<string, unknown>,
  ) {
    engine.registerTag(name, {
      parse(this: any, token: any, remain: any[]) {
        this.tpls = [];
        this.args = String(token?.args ?? "").trim();
        const stream = engine.parser.parseStream(remain);
        stream
          .on(`tag:end${name}`, () => stream.stop())
          .on("template", (tpl: any) => this.tpls.push(tpl))
          .on("end", () => {
            throw new Error(`tag ${name} not closed`);
          });
        stream.start();
      },
      *render(this: any, ctx: any, emitter: any): any {
        const opening = typeof open === "function" ? open(this.args) : open;
        if (opening) emitter.write(opening);
        if (scopeVar) ctx.push(scopeVar());
        const html = yield engine.renderer.renderTemplates(this.tpls, ctx);
        if (scopeVar) ctx.pop();
        emitter.write(String(html ?? ""));
        if (close) emitter.write(close);
      },
    });
  }

  /** A block tag whose body is parsed but never rendered (e.g. {% doc %}). */
  function registerSwallow(name: string) {
    engine.registerTag(name, {
      parse(this: any, _t: any, remain: any[]) {
        const stream = engine.parser.parseStream(remain);
        stream
          .on(`tag:end${name}`, () => stream.stop())
          .on("template", () => {})
          .on("end", () => stream.stop());
        stream.start();
      },
      render: () => "",
    });
  }

  registerWrap("style", "<style>", "</style>");
  registerWrap("stylesheet", "<style>", "</style>");
  registerWrap("javascript", "<script>", "</script>");
  registerSwallow("doc");

  // {% form 'product', product %} → a real, working post target.
  registerWrap(
    "form",
    (args: string) => {
      const kind = (args.match(/^['"]([\w-]+)['"]/) ?? [])[1] ?? "";
      const action =
        kind === "product"
          ? routes.cart_add_url
          : kind === "cart"
            ? routes.cart_url
            : kind === "localization"
              ? routes.localization_url
              : "#";
      return `<form method="post" action="${action}" accept-charset="UTF-8" class="shopify-form shopify-form--${kind}"><input type="hidden" name="form_type" value="${escapeHtml(kind)}"><input type="hidden" name="utf8" value="✓">`;
    },
    "</form>",
    () => ({ form: { errors: null, posted_successfully: false } }),
  );

  // {% schema %} … {% endschema %} — configuration, never output.
  engine.registerTag("schema", {
    parse(this: any, _t: any, remain: any[]) {
      const stream = engine.parser.parseStream(remain);
      stream
        .on("tag:endschema", () => stream.stop())
        .on("template", () => {})
        .on("end", () => {
          throw new Error("schema not closed");
        });
      stream.start();
    },
    render() {
      return "";
    },
  });
  // Shopify's {% layout %} / {% content_for %} have no equivalent here.
  engine.registerTag("layout", { parse() {}, render: () => "" });
  engine.registerTag("content_for", { parse() {}, render: () => "" });

  // ---- Pagination -----------------------------------------------------------
  function buildPaginate(total: number, size: number, current: number) {
    const pages = Math.max(1, Math.ceil(total / Math.max(1, size)));
    const page = Math.min(Math.max(1, current), pages);
    const qs = (n: number) => {
      const q = new URLSearchParams(route.query);
      if (n <= 1) q.delete("page");
      else q.set("page", String(n));
      const s = q.toString();
      return `${canonicalPath}${s ? `?${s}` : ""}`;
    };
    const parts: any[] = [];
    for (let n = 1; n <= pages; n++)
      parts.push({ title: String(n), url: qs(n), is_link: n !== page });
    return {
      items: total,
      pages,
      page_size: size,
      current_page: page,
      current_offset: (page - 1) * size,
      parts,
      next: page < pages ? { title: "Next", url: qs(page + 1), is_link: true } : null,
      previous: page > 1 ? { title: "Previous", url: qs(page - 1), is_link: true } : null,
    };
  }

  engine.registerTag("paginate", {
    parse(this: any, token: any, remain: any[]) {
      const args = String(token?.args ?? "").trim();
      const m = args.match(/^(.+?)\s+by\s+(\d+)/);
      this.expr = (m ? m[1] : args).trim();
      this.size = m ? parseInt(m[2], 10) : 20;
      this.tpls = [];
      const stream = engine.parser.parseStream(remain);
      stream
        .on("tag:endpaginate", () => stream.stop())
        .on("template", (tpl: any) => this.tpls.push(tpl))
        .on("end", () => {
          throw new Error("paginate not closed");
        });
      stream.start();
    },
    *render(this: any, ctx: any, emitter: any): any {
      let scope: Record<string, unknown> = {};
      try {
        const all = yield engine.evalValue(this.expr, ctx);
        const arr: any[] = Array.isArray(all) ? all : [];
        const pg = buildPaginate(arr.length, this.size, route.page);
        const slice = arr.slice(pg.current_offset, pg.current_offset + pg.page_size);
        scope = { paginate: pg };
        // Re-bind the paginated path (e.g. collection.products) to this page's slice.
        const parts = this.expr.split(".").map((s: string) => s.trim());
        if (parts.length === 1) {
          scope[parts[0]] = slice;
        } else {
          const base = yield engine.evalValue(parts[0], ctx);
          const clone: any = { ...(base ?? {}) };
          let cur = clone;
          for (let i = 1; i < parts.length - 1; i++) {
            cur[parts[i]] = { ...(cur[parts[i]] ?? {}) };
            cur = cur[parts[i]];
          }
          cur[parts[parts.length - 1]] = slice;
          scope[parts[0]] = clone;
        }
      } catch {
        scope = { paginate: buildPaginate(0, this.size, 1) };
      }
      ctx.push(scope);
      const html = yield engine.renderer.renderTemplates(this.tpls, ctx);
      ctx.pop();
      emitter.write(String(html ?? ""));
    },
  });

  // ---- Sections -------------------------------------------------------------
  const argString = (token: any): string =>
    String(token?.args ?? "").trim().replace(/^['"]|['"]$/g, "");

  async function renderSectionInstance(
    type: string,
    instance: any,
    scope = "layout",
  ): Promise<string> {
    try {
      return await renderSectionInner(type, instance, scope);
    } catch (e) {
      // Everything from here down reads JSON the merchant uploaded. Only the
      // parseAndRender call used to be guarded, so a surprise in a schema or a
      // block list threw past this function and the service replaced the whole
      // page with one message. One bad section should cost one section.
      return `<!-- section "${type}" failed: ${escapeHtml((e as Error).message)} -->`;
    }
  }

  async function renderSectionInner(
    type: string,
    instance: any,
    scope = "layout",
  ): Promise<string> {
    const src = files[`sections/${type}.liquid`];
    if (!src) return `<!-- section "${type}" not found -->`;
    const sc = parseSectionSchema(src);
    const id = instance?.id || type;
    // Merchant overrides for this exact instance (see theme-schema.ts).
    const override = customization.sections[sectionKey(scope, String(id))] ?? {};
    // Hidden or binned in the customizer, or shipped off by the theme author.
    // Nothing is emitted at all - not an empty wrapper - because a theme's own
    // CSS gives `.shopify-section` padding and borders, and an invisible
    // section that still takes up a gap is not hidden, it is broken.
    if (sectionHidden(override, instance?.disabled)) return "";
    const savedOrder: string[] = instance?.block_order
      ? asList<string>(instance.block_order)
      : Object.keys(instance?.blocks ?? {});
    let blocks = savedOrder.map((bid) => {
      const b = instance?.blocks?.[bid] ?? {};
      const bt = b.type ?? "";
      return {
        id: bid,
        type: bt,
        settings: resolveTypedSettings(
          swapTextSettings(
            {
              ...(sc.blockTypes[bt]?.defaults ?? {}),
              ...(b.settings ?? {}),
              ...(override.blocks?.[bid] ?? {}),
            },
            sc.blockTypes[bt]?.types ?? {},
            swapSetting,
          ),
          sc.blockTypes[bt]?.types ?? {},
        ),
        shopify_attributes: "",
      };
    });
    // No saved blocks → fall back to the schema preset so the section isn't blank.
    if (blocks.length === 0 && sc.presetBlocks.length)
      blocks = sc.presetBlocks.map((b, i) => {
        const bid = `${id}-${i}`;
        return {
          id: bid,
          type: b.type,
          settings: swapTextSettings(
            { ...b.settings, ...(override.blocks?.[bid] ?? {}) },
            sc.blockTypes[b.type]?.types ?? {},
            swapSetting,
          ),
          shopify_attributes: "",
        };
      });

    const section = {
      id,
      type,
      settings: resolveTypedSettings(
        swapTextSettings(
          {
            ...sc.allDefaults,
            ...(instance?.settings ?? {}),
            ...(override.settings ?? {}),
          },
          sc.types,
          swapSetting,
        ),
        sc.types,
      ),
      blocks,
      blocks_count: blocks.length,
      location: "",
      index: 0,
      index0: 0,
      shopify_attributes: "",
    };
    // In the customizer these attributes are what the hover inspector reads to
    // tell the panel which section the cursor is over.
    const inspectAttrs = input.inspect
      ? ` data-sf-key="${escapeHtml(sectionKey(scope, String(id)))}" data-sf-name="${escapeHtml(sc.name || type)}" data-sf-type="${escapeHtml(type)}"`
      : "";
    try {
      // Snippets see the global objects, and the section that rendered them
      // (Shopify does both; Dawn 16's header menu snippet relies on it).
      const html = await engine.parseAndRender(src, { ...globals, section }, { globals: { ...globals, section } });
      return `<div class="shopify-section shopify-section--${type}" id="shopify-section-${id}"${inspectAttrs}>${html}</div>`;
    } catch (e) {
      return `<!-- section "${type}" failed: ${escapeHtml((e as Error).message)} -->`;
    }
  }

  async function renderSectionGroup(name: string): Promise<string> {
    const group = tryJSON<any>(files[`sections/${name}.json`]);
    if (!group?.order) return "";
    let out = "";
    for (const id of asList(group.order)) {
      const inst = group.sections?.[id];
      if (inst?.type)
        out += await renderSectionInstance(inst.type, { id, ...inst }, `sections/${name}`);
    }
    return out;
  }

  engine.registerTag("section", {
    parse(this: any, token: any) {
      this.name = argString(token);
    },
    *render(this: any, _ctx: any, emitter: any): any {
      const html = yield renderSectionInstance(this.name, { id: this.name });
      emitter.write(html);
    },
  });
  engine.registerTag("sections", {
    parse(this: any, token: any) {
      this.name = argString(token);
    },
    *render(this: any, _ctx: any, emitter: any): any {
      const html = yield renderSectionGroup(this.name);
      emitter.write(html);
    },
  });

  // ---- Safety net: never fail to parse on an unknown Shopify tag ------------
  const SUBTAGS = new Set([
    "else", "elsif", "when", "empty", "break", "continue",
    "endif", "endfor", "endunless", "endcase", "endcapture", "endcomment",
    "endraw", "endtablerow", "endblock", "endliquid", "endschema", "endform",
    "endstyle", "endstylesheet", "endjavascript", "endpaginate", "enddoc",
    "endsection", "endsections", "endcontent_for", "endlayout",
  ]);
  const known = new Set(Object.keys(engine.tags));
  const seen = new Set<string>();
  for (const [path, src] of Object.entries(files)) {
    if (!path.endsWith(".liquid") || typeof src !== "string") continue;
    for (const m of src.matchAll(/\{%-?\s*([a-zA-Z_][\w]*)/g)) seen.add(m[1]);
  }
  for (const name of seen) {
    if (known.has(name) || SUBTAGS.has(name)) continue;
    // Rendered as nothing; a matching {% endX %} is neutralised the same way,
    // so the body of an unknown block tag still renders.
    engine.registerTag(name, { parse() {}, render: () => "" });
  }

  // ---- Parse check (the hardcoded-text tool) ---------------------------------
  if (input.parseCheck) {
    const errors: Record<string, string> = {};
    for (const p of input.parseCheck.paths) {
      try {
        engine.parse(String(files[p] ?? ""));
      } catch (e) {
        errors[p] = (e as Error).message;
      }
    }
    input.parseCheck.onResult(errors);
    return "";
  }

  // ---- Page content ---------------------------------------------------------
  async function renderTemplate(name: string): Promise<string | null> {
    const json = tryJSON<any>(files[`templates/${name}.json`]);
    if (json?.order) {
      let out = "";
      for (const id of asList(json.order)) {
        const inst = json.sections?.[id];
        if (inst?.type)
          out += await renderSectionInstance(inst.type, { id, ...inst }, `templates/${name}`);
      }
      return out;
    }
    const liquid = files[`templates/${name}.liquid`];
    if (liquid != null) {
      try {
        return await engine.parseAndRender(liquid, globals, { globals });
      } catch (e) {
        return `<!-- template "${name}" failed: ${escapeHtml((e as Error).message)} -->${fallbackTemplate(route, catalog, mount, money, translate)}`;
      }
    }
    return null;
  }

  const candidates: string[] =
    route.type === "list-collections"
      ? ["list-collections", "collection", "index"]
      : route.type === "404"
        ? ["404"]
        : [route.type];

  let content: string | null = null;
  // A custom page (e.g. Reviews / Requests) supplies its own body HTML, which we
  // drop straight into the theme layout so it inherits the store header & footer.
  if ((route.type === "page" || route.type === "policy") && route.pageBody != null) {
    content = route.pageBody;
  } else {
    for (const name of candidates) {
      content = await renderTemplate(name);
      if (content != null) break;
    }
  }
  if (content == null) content = fallbackTemplate(route, catalog, mount, money, translate);

  // ---- Layout ---------------------------------------------------------------
  const layoutSrc = files["layout/theme.liquid"];
  let html: string;
  if (layoutSrc) {
    try {
      html = await engine.parseAndRender(
        layoutSrc,
        { ...globals, content_for_layout: content },
        { globals: { ...globals, content_for_layout: content } },
      );
    } catch (e) {
      html = `<!doctype html><html><head><title>${escapeHtml(globals.page_title)}</title></head><body><!-- layout failed: ${escapeHtml((e as Error).message)} -->${content}</body></html>`;
    }
  } else {
    html = `<!doctype html><html><head><title>${escapeHtml(globals.page_title)}</title></head><body>${content}</body></html>`;
  }

  // ---- Post-processing ------------------------------------------------------
  // Anchors are inspected and re-pointed while hrefs are still the theme's own
  // values, so overrides stay valid whichever prefix the storefront is on.
  if (input.collectLinks) input.collectLinks(scanLinks(html));
  html = applyLinkOverrides(html, customization.links);
  html = rewriteUrls(html, assetBase, mount, assetVersion, baseMount, input.localizePath);

  const cssLinks = cssAssets
    .map((href) => `<link rel="stylesheet" href="${withVersion(href, assetVersion)}" media="all">`)
    .join("");
  const headInject = `<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">${cssLinks}${bridgeScript(mount, currency, shopperLocale)}${input.inspect ? inspectScript(mount) : ""}`;
  html = /<head[^>]*>/i.test(html)
    ? html.replace(/<head[^>]*>/i, (m) => `${m}${headInject}`)
    : /<html[^>]*>/i.test(html)
      ? html.replace(/<html[^>]*>/i, (m) => `${m}<head>${headInject}</head>`)
      : `${headInject}${html}`;

  // An Arabic page is right-to-left from its first byte, not after the
  // injected script flips it once the page has already been drawn.
  if (isRtl(language)) html = withRtlTypeShim(rtlHtmlTag(html, language));

  return html;
}

/**
 * Right-to-left type fixes, for every theme, on RTL pages only (an English
 * page does not get a byte of it).
 *
 * Themes write a heading as a word and an accent <em> with nothing between
 * them, either on purpose or because {%- -%} ate the space:
 *   {{ heading }}{%- if heading_italic != blank -%} <em>{{ heading_italic }}</em>
 * renders "Shop<em>By Category</em>" (Dawn-style headers do the same with the
 * logo, "Beauty<em>Bar</em>"). In Latin type the italic is what separates the
 * two; in Arabic there is no italic, so the words simply run together
 * ("التسوقحسب الفئة").
 *
 *  1. The accent inside a heading or a text logo is upright: Arabic has no
 *     italic, and the slant browsers fake for it looks broken. Colour and
 *     weight stay the theme's (the !important beats the theme's own
 *     `#section .x-em { font-style: italic }`, nothing else is touched).
 *  2. A space before the accent. Generated as ::before content, so it is a
 *     real collapsible space: where the theme already has one the two collapse
 *     into one, and at the start of a line (an accent on a line of its own)
 *     it disappears. Nothing is added where a space is already shown.
 *  3. A text logo takes its direction from its own letters (plaintext): a
 *     Latin name stays left-to-right, its order and spacing untouched by the
 *     page's direction; an Arabic name stays right-to-left. Kept on one
 *     line: the space from (2) must not let a header wrap "BEAUTY / BAR".
 */
export const RTL_TYPE_SHIM_CSS = [
  'html[dir="rtl"] :is(h1,h2,h3,h4,h5,h6,[class$="__logo"],[class*="__logo "],[class~="logo"]) :is(em,i){font-style:normal!important}',
  'html[dir="rtl"] :is(h1,h2,h3,h4,h5,h6,[class$="__logo"],[class*="__logo "],[class~="logo"]) em::before{content:" "}',
  'html[dir="rtl"] :is([class$="__logo"],[class*="__logo "],[class~="logo"]):not(:has(img,svg,picture)){unicode-bidi:plaintext;white-space:nowrap}',
].join("");

/** The shim as the last thing in <head>, so it comes after the theme's own CSS. */
export function withRtlTypeShim(html: string): string {
  const tag = `<style id="rtl-type-shim">${RTL_TYPE_SHIM_CSS}</style>`;
  if (html.includes('id="rtl-type-shim"')) return html;
  return /<\/head>/i.test(html) ? html.replace(/<\/head>/i, `${tag}</head>`) : tag + html;
}

/** <html ...> with lang="<code>" dir="rtl", whatever the theme wrote there. */
function rtlHtmlTag(html: string, code: string): string {
  return html.replace(/<html\b([^>]*)>/i, (_m, attrs: string) => {
    const rest = String(attrs)
      .replace(/\s(?:lang|dir)\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "")
      .replace(/\s(?:lang|dir)(?=[\s>]|$)/gi, "");
    return `<html lang="${escapeHtml(code)}" dir="rtl"${rest}>`;
  });
}
