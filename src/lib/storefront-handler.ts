

/* eslint-disable @typescript-eslint/no-explicit-any */
import "server-only";
import { sendServerEvent } from "@/lib/meta-events";
import { metaContentId } from "@/lib/meta-ids";
import { publicSiteUrl } from "@/lib/meta-config";
import {
  renderStorefront,
  getStorefrontCatalog,
  getShownCatalog,
  type StorefrontLinks,
  type StorefrontResponse,
} from "@/lib/theme-render-service";
import { getLocalizedHandles } from "@/lib/localized-handles-server";
import {
  EMPTY_HANDLES,
  alternates as languageAlternates,
  languageMount,
  localizedRedirect,
  originalPath,
  resolveLanguage,
  switchLanguagePath,
  tablesFor,
  urlIn,
  type LocalizedHandles,
  type Tables,
} from "@/lib/localized-urls";
import { refreshProductStock, loadVariantGalleries } from "@/lib/storefront-data";
import {
  CART_COOKIE,
  CART_MAX_AGE,
  addLine,
  buildPricedCart,
  cartJson,
  lineIdAt,
  parseCart,
  serializeCart,
  setLine,
  type CartLine,
} from "@/lib/storefront-cart";
import { type ProductDrop, type Catalog } from "@/lib/storefront-data";
import { trackShopper } from "@/lib/shopper-tracking";
import { aiRankSearch } from "@/lib/ai-search";
import { aiEnabled } from "@/lib/ai";
import { aiRelatedFromCatalog } from "@/lib/ai-recommend";
import { similarProducts } from "@/lib/similar-products";
import { getServerSupabase } from "@/lib/supabase/server";
import { recordNudgeEvent } from "@/lib/nudge-service";
import { offerScript } from "@/lib/offer-script";
import { analyticsScript } from "@/lib/analytics-script";
import { readSeoSettings, type SeoSettings } from "@/lib/seo-settings";
import { pageForPath } from "@/lib/store-pages-server";
import { BUILTIN_PAGE_TITLES } from "@/lib/theme-links";
import { redirectedHandle } from "@/lib/product-redirects";
import { createTranslator } from "@/lib/storefront-translate";
import { storefrontText } from "@/lib/storefront-text";
import { latinArabicStrings } from "@/lib/catalog-locale";
import { localeOf, type Locale } from "@/lib/content-translations";
import { getStoreLanguages, machineMode } from "@/lib/theme-i18n-server";
import { RTL_LANGUAGES, baseLanguage, defaultLanguage, publishedLanguages, type LanguageRow } from "@/lib/theme-i18n";
import { arabicPriceText, formatMoney } from "@/lib/money-format";
import {
  TRANSLATE_LIMIT,
  callerIp,
  createRateLimiter,
  fromOwnPage,
  isOwnHost,
  machineTranslationAllowed,
} from "@/lib/translate-guard";

const escHtml = (s: string) =>
  s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c] as string);

/** A theme-agnostic predictive-search fragment (products the shopper is typing). */
function predictiveSearchHtml(results: ProductDrop[], mount: string, terms: string, locale: Locale = "en"): string {
  const ar = locale === "ar";
  if (!results.length)
    return `<div class="predictive-search"><p class="predictive-search__no-results" style="padding:14px;color:#64748b;font-size:14px">${ar ? "لا توجد نتائج لـ" : "No results for"} "${escHtml(terms)}"</p></div>`;
  const items = results
    .map((p) => {
      const img = String((p as Record<string, unknown>).featured_image ?? "");
      const minor = Number((p as Record<string, unknown>).price ?? 0);
      const price = ar ? formatMoney(minor, "EGP", "ar") : `${(minor / 100).toLocaleString()} EGP`;
      // The product's url already carries the mount (and the language's subfolder).
      const url = String(p.url ?? "");
      const href = url === mount || url.startsWith(`${mount}/`) ? url : `${mount}${url}`;
      return `<li class="predictive-search__list-item" role="option"><a href="${escHtml(href)}" class="predictive-search__item" style="display:flex;align-items:center;gap:10px;padding:8px 12px;text-decoration:none;color:inherit">${img ? `<img src="${escHtml(img)}" alt="" width="44" height="44" style="width:44px;height:44px;object-fit:cover;border-radius:8px;flex:0 0 auto">` : ""}<span style="flex:1;font-size:14px">${escHtml(String(p.title))}</span><span style="font-size:13px;font-weight:600;white-space:nowrap">${price}</span></a></li>`;
    })
    .join("");
  return `<div class="predictive-search" role="listbox"><ul class="predictive-search__results-list" style="list-style:none;margin:0;padding:6px 0">${items}</ul></div>`;
}

// ---- On-the-fly Arabic translation (theme-agnostic) -------------------------
const translateLimiter = createRateLimiter(TRANSLATE_LIMIT.max, TRANSLATE_LIMIT.windowMs);
// Google's free endpoint, through lib/storefront-translate: a failed string
// comes back null (never its English), failures are logged once a minute.
const translator = createTranslator({ fetch: (url, init) => fetch(url, init) });

/** The sf_locale cookie as sent ("" when unset). */
function localeCookie(req: Request): string {
  const m = (req.headers.get("cookie") ?? "").match(/(?:^|;\s*)sf_locale=([^;]*)/);
  try {
    return m ? decodeURIComponent(m[1]).toLowerCase() : "";
  } catch {
    return "";
  }
}


/** The published language a code means: itself, or a published language of
 *  the same base ("pt" for "pt-br"), else null. */
function publishedCode(code: string, languages: LanguageRow[]): string | null {
  const pub = publishedLanguages(languages).map((l) => l.code);
  const c = code.toLowerCase();
  return pub.find((x) => x === c) ?? pub.find((x) => baseLanguage(x) === baseLanguage(c)) ?? null;
}

/** Set the shopper's language and send them on (303, never cached). */
function localeRedirect(loc: string, to: string): Response {
  return new Response(null, {
    status: 303,
    headers: {
      Location: to,
      "Set-Cookie": `sf_locale=${loc}; Path=/; Max-Age=31536000; SameSite=Lax`,
      "Cache-Control": "no-store",
    },
  });
}

/** How the page script recognises a theme's own language selector. Shopify
 *  themes build it as {% form 'localization' %} (rendered here as
 *  form.shopify-form--localization), Dawn-style <localization-form>, or a
 *  field named locale_code / language_code; a few mark it with a data
 *  attribute. Any of these on the page means the theme switches the language
 *  itself, and the floating toggle is not added. */
export const THEME_LANGUAGE_SELECTOR =
  'form.shopify-form--localization,localization-form,[name="locale_code"],[name="language_code"],[data-locale-selector],[data-language-selector]';

/** What counts as a language a shopper can pick inside such a selector: an
 *  <option>, a locale_code / language_code button, radio or submit, an item
 *  marked data-value / data-locale / data-language / hreflang, or a link. A
 *  hidden locale_code field and the button that opens the menu are not. */
export const THEME_LANGUAGE_OPTIONS =
  'option,button[name="locale_code"],button[name="language_code"],input[type="radio"][name="locale_code"],input[type="radio"][name="language_code"],input[type="submit"][name="locale_code"],input[type="submit"][name="language_code"],[data-value],[data-locale],[data-language],[hreflang],a[href]';

/** Whether the theme's own language selector offers at least one language.
 *  A selector rendered with no options at all (a menu whose loop found
 *  nothing) does not count: the floating toggle stays. Each match is looked
 *  at within its form when it has one. Also page-script source (toString):
 *  plain ES5, nothing from outside. */
export function themeSelectorUsable(
  doc: { querySelectorAll(s: string): ArrayLike<any> },
  sel: string,
  opts: string,
): boolean {
  var els = doc.querySelectorAll(sel);
  for (var i = 0; i < els.length; i++) {
    var e = els[i];
    if (e.matches && e.matches(opts)) return true;
    var scope = (e.closest && e.closest("form")) || e;
    if (scope.querySelectorAll(opts).length) return true;
  }
  return false;
}

/** A storefront link as the page's language has it. On a page under
 *  <base>/<lang>/, a link to <base>/… that is not already under a language's
 *  folder (any published code, the default's included: <base>/en is the way
 *  back to the default language) gets <base>/<lang>; anything else, and every
 *  link when `lang` is empty, is left as it is. `origin` lets same-site
 *  absolute links through too. Also page-script source (toString). */
export function prefixedLink(href: string, base: string, lang: string, langs: string[], origin: string): string {
  if (typeof href !== "string" || !href || !lang || !base) return href;
  var abs = "";
  var h = href;
  if (origin && h.indexOf(origin + "/") === 0) {
    abs = origin;
    h = h.slice(origin.length);
  }
  if (h !== base && h.indexOf(base + "/") !== 0 && h.indexOf(base + "?") !== 0 && h.indexOf(base + "#") !== 0) return href;
  var rest = h.slice(base.length);
  var m = rest.match(/^\/([^\/?#]*)/);
  if (m) {
    var seg = m[1].toLowerCase();
    for (var i = 0; i < langs.length; i++) if (seg === String(langs[i]).toLowerCase()) return href;
  }
  return abs + base + "/" + lang + rest;
}

/** Injected on every storefront page.
 *  - Language: the theme's own selector posts to /localization (see
 *    liquid-render's {% form 'localization' %}); clicking one of its items
 *    (data-value / data-locale / data-language / hreflang = ar|en) switches
 *    directly too. Only a theme WITHOUT a selector gets the floating toggle,
 *    placed above any fixed bar at the bottom of the screen.
 *  - Arabic: RTL, prices rewritten to "8,999 ج.م" (money-format's
 *    arabicPriceText), and client-side machine translation of the visible text
 *    that has no stored translation, via our same-origin /translate proxy.
 *    Requests are gathered (one per 40 strings, debounced), and after a
 *    refusal (429/403/5xx) it waits instead of retrying on every DOM change.
 *    Products and collections with stored Arabic arrive in Arabic from the
 *    server and are skipped: anything with Arabic letters is left alone, and
 *    `keep` names the stored Arabic strings that have none.
 *  `translate: false` (pages where customer data lives, see translate-guard):
 *  language switching, RTL and prices only; no text is sent anywhere. */
function localizationScript(
  mount: string,
  keep: string[] = [],
  translate = true,
  langs: string[] = ["en", "ar"],
  def = "en",
  page?: { language: string; alternates: Record<string, string> | null; base?: string },
): string {
  const keepMap = JSON.stringify(Object.fromEntries(keep.map((s) => [s, 1]))).replace(/</g, "\\u003c");
  // Localized URLs: the page's own language (its subfolder wins over the
  // cookie) and the same page's address in each language. Switching sets the
  // cookie and goes to that address, keeping the query string; without one
  // (the theme preview) it reloads, as before.
  const pageLang = page ? JSON.stringify(page.language) : "''";
  const alts = JSON.stringify(page?.alternates ?? {}).replace(/</g, "\\u003c");
  return `<script>(function(){
var M=${JSON.stringify(mount)},B=${JSON.stringify(page?.base ?? "")};
var USABLE=(${USABLE_FN}),RELINK=(${RELINK_FN}),OPTS=${JSON.stringify(THEME_LANGUAGE_OPTIONS)};
var KEEP=${keepMap};
var SEL=${JSON.stringify(THEME_LANGUAGE_SELECTOR)};
var LANGS=${JSON.stringify(langs).replace(/</g, "\\u003c")},DEF=${JSON.stringify(def)},RTL=${JSON.stringify(RTL_LANGUAGES)},ALT=${alts},PL=${pageLang};
function ck(n){var m=document.cookie.match('(?:^|; )'+n+'=([^;]*)');return m?decodeURIComponent(m[1]):''}
function setLoc(l){document.cookie='sf_locale='+l+';path=/;max-age=31536000;samesite=lax';if(ALT[l]){location.href=ALT[l]+location.search+location.hash}else{location.reload()}}
var L=ck('sf_locale').toLowerCase();if(LANGS.indexOf(L)<0){L=DEF;document.cookie='sf_locale='+L+';path=/;max-age=31536000;samesite=lax'}
if(PL&&LANGS.indexOf(PL)>=0)L=PL;
function pub(v){v=String(v||'').toLowerCase();if(LANGS.indexOf(v)>=0)return v;var b=v.split('-')[0];for(var i=0;i<LANGS.length;i++)if(LANGS[i].split('-')[0]===b)return LANGS[i];return ''}
document.addEventListener('click',function(e){var t=e.target&&e.target.closest&&e.target.closest('[data-value],[data-locale],[data-language],[hreflang]');if(!t||!t.closest(SEL+',[data-locale-selector],[data-language-selector]'))return;var v=(t.getAttribute('data-value')||t.getAttribute('data-locale')||t.getAttribute('data-language')||t.getAttribute('hreflang'));v=pub(v);if(!v)return;e.preventDefault();e.stopPropagation();if(v!==L)setLoc(v)},true);
function fixedAt(x,y,b){var els=document.elementsFromPoint?document.elementsFromPoint(x,y):[];for(var i=0;i<els.length;i++){var e=els[i];if(e===b||b.contains(e))continue;for(var n=e;n&&n!==document.body&&n!==document.documentElement;n=n.parentElement){var p=getComputedStyle(n).position;if(p==='fixed'||p==='sticky'){var r=n.getBoundingClientRect();if(r.height<window.innerHeight*0.6)return n}}}return null}
function place(b){var bottom=18;for(var k=0;k<6;k++){b.style.bottom=bottom+'px';var r=b.getBoundingClientRect();var hit=fixedAt(r.left+r.width/2,r.top+r.height/2,b)||fixedAt(r.left+3,r.top+3,b)||fixedAt(r.right-3,r.bottom-3,b);if(!hit)return;bottom=Math.max(bottom+8,Math.ceil(window.innerHeight-hit.getBoundingClientRect().top)+10)}}
function toggle(){var b=document.getElementById('sf-lang-toggle');if(USABLE(document,SEL,OPTS)){if(b)b.remove();return}if(b||LANGS.length<2)return;var NX=LANGS[(LANGS.indexOf(L)+1)%LANGS.length];b=document.createElement('button');b.id='sf-lang-toggle';b.type='button';b.textContent=NX==='ar'?'\\u0639\\u0631\\u0628\\u064a':NX.toUpperCase();b.style.cssText='position:fixed;z-index:2147483000;bottom:18px;'+(RTL.indexOf(L.split('-')[0])>=0?'left':'right')+':18px;min-width:54px;height:44px;padding:0 14px;border-radius:24px;border:none;background:#111;color:#fff;font:700 14px system-ui;cursor:pointer;box-shadow:0 6px 18px rgba(0,0,0,.28)';b.onclick=function(){setLoc(NX)};document.body.appendChild(b);place(b);window.addEventListener('resize',function(){place(b)});setTimeout(function(){place(b)},1500);setTimeout(function(){place(b)},4000)}
var PFX=B&&PL&&PL!==DEF&&LANGS.indexOf(PL)>=0&&(location.pathname+'/').indexOf(B+'/'+PL+'/')===0;
function relink(){if(!PFX)return;var as=document.querySelectorAll('a[href]');for(var i=0;i<as.length;i++){var h=as[i].getAttribute('href'),n=RELINK(h,B,PL,LANGS,location.origin);if(n!==h)as[i].setAttribute('href',n)}}
var rlT=0;function relinkSoon(){if(!rlT)rlT=setTimeout(function(){rlT=0;relink()},150)}
function boot(){toggle();setTimeout(toggle,1200);if(PFX){relink();new MutationObserver(relinkSoon).observe(document.body,{childList:true,subtree:true,attributes:true,attributeFilter:['href']})}}
if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',boot);else boot();
var de=document.documentElement;de.setAttribute('lang',L);if(RTL.indexOf(L.split('-')[0])>=0)de.setAttribute('dir','rtl');
if(L!=='ar')return;
var PF=(${PRICE_FN});
function skip(n){var p=n.parentNode,t=p&&p.nodeName;return t==='SCRIPT'||t==='STYLE'||t==='NOSCRIPT'||t==='TEXTAREA'||!!(p&&p.closest&&p.closest(SEL))}
function priceNode(n){var s=n.nodeValue;if(!s||skip(n)||!/[0-9\\u0660-\\u0669]/.test(s))return;var t=PF(s);if(t!==s)n.nodeValue=t}
function prices(root){if(!root)return;if(root.nodeType===3){priceNode(root);return}if(root.nodeType!==1)return;var w=document.createTreeWalker(root,NodeFilter.SHOW_TEXT,null),n;while(n=w.nextNode())priceNode(n)}
var TR=${translate ? "true" : "false"};
var CK='sf_tr_ar2',cache={};try{sessionStorage.removeItem('sf_tr_ar')}catch(e){}if(TR){try{cache=JSON.parse(sessionStorage.getItem(CK)||'{}')}catch(e){}}
var AR=/[\\u0600-\\u06FF]/,LAT=/[A-Za-z]/,PR=/([0-9][0-9,.]*\\s?\\u062c\\.\\u0645)/;
function parts(s){return String(s||'').split(PR)}
function wants(s){var p=parts(s),k=[];for(var i=0;i<p.length;i+=2){var x=p[i].trim();if(x&&LAT.test(x)&&!AR.test(x)&&!KEEP[x])k.push(x)}return k}
function target(get,set){return{g:get,s:set}}
function collect(root){var a=[];if(!root)return a;if(root.nodeType===3){if(!skip(root)&&wants(root.nodeValue).length)a.push(target(function(){return root.nodeValue},function(v){root.nodeValue=v}));return a}if(root.nodeType!==1)return a;var w=document.createTreeWalker(root,NodeFilter.SHOW_TEXT,null),n;while(n=w.nextNode()){if(skip(n)||!wants(n.nodeValue).length)continue;(function(n){a.push(target(function(){return n.nodeValue},function(v){n.nodeValue=v}))})(n)}var els=root.querySelectorAll?root.querySelectorAll('input[type=submit][value],input[type=button][value],[placeholder]'):[];[].forEach.call(els,function(el){var at=el.hasAttribute('placeholder')?'placeholder':'value';if(wants(el.getAttribute(at)).length)a.push(target(function(){return el.getAttribute(at)},function(v){el.setAttribute(at,v)}))});return a}
function apply(ts){ts.forEach(function(t){var p=parts(t.g()),ch=false;for(var i=0;i<p.length;i+=2){var k=p[i].trim(),v=k&&cache[k];if(v&&v!==k){p[i]=p[i].replace(k,v);ch=true}}if(ch)t.s(p.join(''))})}
function save(){try{sessionStorage.setItem(CK,JSON.stringify(cache))}catch(e){}}
var waiting=[],timer=0,busy=false,pauseUntil=0,fails=0,rounds=0;
function queue(ts){if(!TR||!ts.length)return;waiting=waiting.concat(ts);if(!timer)timer=setTimeout(flush,Math.max(300,pauseUntil-Date.now()))}
function flush(){timer=0;if(busy){timer=setTimeout(flush,400);return}var ts=waiting;waiting=[];apply(ts);var need=[],seen={};ts.forEach(function(t){wants(t.g()).forEach(function(k){if(!cache[k]&&!seen[k]){seen[k]=1;need.push(k)}})});if(!need.length)return;busy=true;var i=0,retry=false;(function nx(){if(i>=need.length){busy=false;fails=0;save();apply(ts);if(retry&&++rounds<=5){pauseUntil=Date.now()+60000;waiting=ts.concat(waiting);if(!timer)timer=setTimeout(flush,60000)}return}var c=need.slice(i,i+40);fetch(M+'/translate',{method:'POST',credentials:'same-origin',headers:{'content-type':'application/json'},body:JSON.stringify({q:c})}).then(function(r){if(!r.ok)throw r.status;return r.json()}).then(function(j){var t=(j&&j.t)||[];if(j&&j.failed>0)retry=true;c.forEach(function(s,x){if(typeof t[x]==='string'&&t[x])cache[s]=t[x]});i+=40;nx()}).catch(function(st){busy=false;save();apply(ts);if(++fails>3)return;pauseUntil=Date.now()+(st===429?61000:15000);waiting=ts.concat(waiting);if(!timer)timer=setTimeout(flush,pauseUntil-Date.now())})})()}
function start(){prices(document.body);queue(collect(document.body));var mo=new MutationObserver(function(ms){var ns=[];ms.forEach(function(m){if(m.type==='characterData'){prices(m.target);ns=ns.concat(collect(m.target));return}[].forEach.call(m.addedNodes,function(x){prices(x);ns=ns.concat(collect(x))})});queue(ns)});mo.observe(document.body,{childList:true,subtree:true,characterData:true})}
if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',start);else start();
})();</script>`;
}

/** money-format's arabicPriceText, as page-script source. */
const PRICE_FN = arabicPriceText.toString();
/** The theme-selector check and the link prefixer above, as page-script source. */
const USABLE_FN = themeSelectorUsable.toString();
const RELINK_FN = prefixedLink.toString();

/** A shared edge-cached page always ships the cart-LESS variant, so its cart
 *  badge reads empty. This tiny script re-syncs the common cart-count elements
 *  from /cart.js on load, so a returning shopper with items always sees the
 *  right count even on a cached shell — independent of whether the CDN honored
 *  our `Vary: Cookie`. It only ever rewrites numeric/empty badges, never rich
 *  markup, so it can't corrupt a theme's header. */
/**
 * Put the storefront mount back on URLs the theme builds at runtime.
 *
 * A Shopify theme is written for a shop that lives at the site root, so its
 * JavaScript hard-codes "/cart/add", "/products/x.js" and friends. Here the
 * shop is mounted under a prefix, and rewriteUrls() deliberately skips
 * <script> bodies (rewriting a URL inside a JS string literal corrupts the
 * script), so anything a theme assembles after render arrives unprefixed and
 * 404s.
 *
 * Observed on the product page: the "Buy Now" link is rendered correctly as
 * ${mount}/cart/add?..., but the moment the shopper picks a variant or changes
 * the quantity the theme rebuilds it as "/cart/add?..." — a dead link. The
 * shopper is then stuck with whatever the cart already held, which reads as
 * checkout always showing the same product.
 *
 * Fixing this at click/submit/fetch time covers every URL the theme can
 * invent, without the platform having to know how any given theme builds them.
 */
function mountPathScript(mount: string): string {
  return `<script>(function(){try{
var M=${JSON.stringify(mount)};
if(!M)return;
var ROOTS=['/cart','/checkout','/products','/collections','/search','/account','/recommendations'];
function rooted(u){for(var i=0;i<ROOTS.length;i++){var r=ROOTS[i];
if(u===r||u.indexOf(r+'/')===0||u.indexOf(r+'?')===0||u.indexOf(r+'#')===0)return true;}return false;}
function fix(u){if(typeof u!=='string'||!u)return u;
if(u===M||u.indexOf(M+'/')===0)return u;
return rooted(u)?M+u:u;}
document.addEventListener('click',function(e){try{
var t=e.target;if(!t||!t.closest)return;var a=t.closest('a[href]');if(!a)return;
var h=a.getAttribute('href');var n=fix(h);if(n!==h)a.setAttribute('href',n);
}catch(_e){}},true);
document.addEventListener('submit',function(e){try{
var f=e.target;if(!f||!f.getAttribute)return;var a=f.getAttribute('action');
var n=fix(a);if(n!==a)f.setAttribute('action',n);
}catch(_e){}},true);
var F=window.fetch;if(F){window.fetch=function(input,init){try{
if(typeof input==='string')input=fix(input);
else if(input&&typeof input.url==='string'){var n=fix(input.url);
if(n!==input.url)input=new Request(n,input);}
}catch(_e){}return F.call(this,input,init);};}
}catch(_e){}})();</script>`;
}

function cartCountSyncScript(mount: string): string {
  return `<script>(function(){try{
var M=${JSON.stringify(mount)};
fetch(M+'/cart.js',{headers:{accept:'application/json'},credentials:'same-origin'}).then(function(r){return r.ok?r.json():null;}).then(function(c){
if(!c)return;var n=c.item_count||0;
var sel='[data-cart-count],[data-cart-item-count],.cart-count,.cart-count-bubble,.js-cart-count,.cart-link__bubble,.site-header__cart-count,.header__cart-count,#cart-icon-bubble .cart-count-bubble';
var els=document.querySelectorAll(sel);
for(var i=0;i<els.length;i++){var e=els[i];var t=(e.textContent||'').trim();
if(e.children.length===0&&(t===''||/^[0-9]+$/.test(t)))e.textContent=String(n);
if(n>0){e.removeAttribute&&e.removeAttribute('hidden');e.classList&&e.classList.remove('hidden','visually-hidden');}}
try{document.dispatchEvent(new CustomEvent('cart:refresh',{bubbles:true,detail:{cart:c}}));}catch(_e){}
}).catch(function(){});
}catch(_e){}})();</script>`;
}

// ---- Custom storefront pages (Reviews / Requests) ---------------------------
/** Self-contained customer widgets hosted at public/widgets/*.html, surfaced as
 *  real storefront pages (path → page title) inside the theme's header/footer.
 *
 *  The list lives in storefront.ts because the renderer needs the same one to
 *  put the mount on links pointing at them. */
const WIDGET_PAGES: Record<string, string> = BUILTIN_PAGE_TITLES;
/** The same pages' titles for Arabic shoppers. */
const WIDGET_PAGES_AR: Record<string, string> = {
  "/reviews": "التقييمات",
  "/requests": "المساعدة",
  "/happy-customers": "عملاء سعداء",
};

/** Absolute origin of this request (correct behind Vercel's proxy and locally).
 *  Needed because the theme injects a <base href> at its asset host, so a
 *  root-relative iframe src would wrongly resolve there. */
function originOf(req: Request): string {
  const u = new URL(req.url);
  const proto = req.headers.get("x-forwarded-proto") || u.protocol.replace(":", "") || "https";
  const host = req.headers.get("x-forwarded-host") || req.headers.get("host") || u.host;
  return `${proto}://${host}`;
}

/**
 * Where a widget page's iframe actually points.
 *
 * Reviews is a static form under /public. Requests is not: returns and
 * exchanges read the shopper's OWN orders through the session cookie, so it has
 * to be a real page in this app. `home` tells it which themed URL to return to
 * after a signed-out shopper goes off to sign in.
 */
function widgetSrc(origin: string, path: string, mount: string): string {
  if (path === "/requests")
    return `${origin}/store/requests?home=${encodeURIComponent(`${mount}/requests`)}`;
  // Happy customers reads featured reviews out of this database, so like
  // Requests it is a real page here rather than a static widget. Serving it
  // through the theme is also the only way a menu item can reach it: the
  // renderer prefixes every relative link with the mount, so a merchant typing
  // "/store/happy-customers" into Navigation would land on
  // "/shop/store/happy-customers" and 404.
  if (path === "/happy-customers") return `${origin}/store/happy-customers`;
  return `${origin}/widgets/${path.slice(1)}.html`;
}

/** Body HTML for a widget page: the widget in an isolated, auto-sized iframe.
 *  Dropped into the theme layout so the store header/footer wrap it. The iframe
 *  is same-origin, so a tiny script can size it to its content (no inner scroll). */
function widgetPageBody(src: string, title: string): string {
  return `<div style="max-width:960px;margin:0 auto;padding:28px 16px 64px">
<iframe id="bb-widget-frame" src="${src}" title="${escHtml(title)}" loading="lazy" scrolling="no" style="width:100%;min-height:520px;border:0;border-radius:16px;background:#fff;box-shadow:0 6px 24px rgba(0,0,0,.06);display:block"></iframe>
</div>
<script>(function(){var f=document.getElementById('bb-widget-frame');if(!f)return;function fit(){try{var d=f.contentWindow.document;var h=Math.max(d.body.scrollHeight,d.documentElement.scrollHeight);if(h>0){f.style.minHeight='0px';f.style.height=(h+24)+'px';}}catch(e){}}f.addEventListener('load',fit);setInterval(fit,700);})();</script>`;
}

/** The full account app, embedded inside the theme so it wears the theme's own
 *  header and footer. Full width (the account centres itself), auto-sized to its
 *  content so there's no nested scrollbar. Same-origin, so height reading works. */
function accountFrameBody(src: string): string {
  // The account fills the frame with its own beige (min-h-screen inside), so no
  // white shows below short pages. The fit sets height to the content EXACTLY
  // (no +N creep, which — against an inner min-h-screen — grows without bound).
  return `<iframe id="bb-account-frame" src="${escHtml(src)}" title="Account" style="width:100%;min-height:90vh;border:0;display:block;background:#F2E8DA"></iframe>
<script>(function(){var f=document.getElementById('bb-account-frame');if(!f)return;function fit(){try{var d=f.contentWindow.document;var h=Math.max(d.body.scrollHeight,d.documentElement.scrollHeight);if(h>0)f.style.height=h+'px';}catch(e){}sync();}
var base=location.pathname.replace(/\\/account(\\/.*)?$/,'/account');
function sync(){try{var p=f.contentWindow.location.pathname;if(p.indexOf('/store/account')!==0)return;var want=base+p.slice('/store/account'.length);if(want!==location.pathname)history.replaceState(history.state,'',want+location.search);}catch(e){}}
f.addEventListener('load',fit);setInterval(fit,500);})();</script>`;
  // sync(): the address bar follows the page open inside the frame (an order,
  // the wishlist…), so a link copied or reloaded opens the same place.
  // replaceState, so it adds no extra Back steps.
}

/** Best-effort: add Reviews & Requests into the theme's menu by cloning an
 *  existing menu item so they inherit its styling. Purely additive + idempotent;
 *  if no menu is found it does nothing (the pages still work by direct link, and
 *  can be added natively from the dashboard's Navigation page). */
function navLinksScript(mount: string, language?: string): string {
  // The page's language (a language subfolder wins over the cookie).
  const lang = language ? JSON.stringify(baseLanguage(language)) : "((document.cookie.match(/(?:^|; )sf_locale=([^;]*)/)||[])[1])";
  return `<script>(function(){try{
var M=${JSON.stringify(mount)};
var isAr=${lang}==='ar';
var LINKS=[['/reviews',isAr?'\\u0627\\u0644\\u062a\\u0642\\u064a\\u064a\\u0645\\u0627\\u062a':'Reviews'],['/requests',isAr?'\\u0627\\u0644\\u0645\\u0633\\u0627\\u0639\\u062f\\u0629':'Requests'],['/account',isAr?'\\u062d\\u0633\\u0627\\u0628\\u064a':'My Account']];
function fill(li,href,label){var a=li.querySelector('a');if(!a)return false;a.setAttribute('href',href);a.removeAttribute('aria-expanded');a.removeAttribute('aria-current');var sp=a.querySelector('span');if(sp){sp.textContent=label;}else{a.textContent=label;}return true;}
function addTo(list){
  if(!list||list.__bbNav)return;
  var kids=list.children,tpl=null;
  for(var i=0;i<kids.length;i++){if(kids[i].tagName==='LI'&&kids[i].querySelector('a[href]')){tpl=kids[i];break;}}
  if(!tpl)return; list.__bbNav=1;
  LINKS.forEach(function(p){var href=M+p[0];if(list.querySelector('a[href="'+href+'"]'))return;var li=tpl.cloneNode(true);var subs=li.querySelectorAll('ul,details,summary,[class*=submenu],[class*=mega],[class*=dropdown]');for(var j=0;j<subs.length;j++)subs[j].remove();li.removeAttribute('aria-expanded');if(fill(li,href,p[1]))list.appendChild(li);});
}
function scan(){var ls=document.querySelectorAll('.list-menu,.menu-drawer__menu,.header__inline-menu ul,nav ul,ul[class*=menu],[class*=menu] > ul');for(var i=0;i<ls.length;i++)addTo(ls[i]);}
if(document.readyState!=='loading')scan();else document.addEventListener('DOMContentLoaded',scan);
setTimeout(scan,700);setTimeout(scan,1800);
}catch(e){}})();</script>`;
}

// ---- Image optimization -----------------------------------------------------
// Next's image optimizer returns HTTP 400 for any `w` that isn't one of the
// widths in `images.deviceSizes ∪ images.imageSizes`. next.config.mjs doesn't
// override those, so these are Next's defaults. EVERY `w` we hand to
// /_next/image must be snapped onto this list or the image fails to load.
const NEXT_WIDTHS = [16, 32, 48, 64, 96, 128, 256, 384, 640, 750, 828, 1080, 1200, 1920, 2048];
/** Round a requested width UP to the nearest width Next will actually serve. */
function snapWidth(w: number): number {
  for (const allowed of NEXT_WIDTHS) if (allowed >= w) return allowed;
  return NEXT_WIDTHS[NEXT_WIDTHS.length - 1];
}

/** Route a Supabase-hosted raster image through Next's optimizer (WebP + resize).
 *  Non-Supabase, non-raster, SVG and data: URLs are left untouched. */
function optimizeUrl(src: string, w = 1200): string {
  if (!/^https?:\/\//i.test(src)) return src;
  let host = "";
  try {
    host = new URL(src).host;
  } catch {
    return src;
  }
  if (/\.(svg|gif)(\?|$)/i.test(src)) return src; // don't touch vector/animated
  if (src.replace(/\?.*$/, "").endsWith("/")) return src; // empty/directory URL
  // Shopify's CDN resizes and serves WebP itself (via the Accept header), so
  // just ask it for the right width — no Vercel optimizer cost. (1115KB PNG ->
  // ~112KB WebP measured.)
  if (/(^|\.)shopify\.com$/i.test(host)) {
    if (/[?&]width=/i.test(src)) return src; // already sized
    return src + (src.includes("?") ? "&" : "?") + "width=" + w;
  }
  // Merchant uploads on Supabase go through Next's optimizer -> WebP. The width
  // MUST be one Next allows, else it 400s and the image never loads.
  if (/(^|\.)supabase\.co$/i.test(host)) {
    return `/_next/image?url=${encodeURIComponent(src)}&w=${snapWidth(w)}&q=75`;
  }
  return src;
}

/** Width a `srcset` descriptor asks for (`600w` → 600, `2x` → ~2× a base).
 *  Capped so we never encode anything larger than a full-bleed hero. */
function descriptorWidth(descriptor: string): number {
  const w = /^(\d+)w$/i.exec(descriptor);
  if (w) return Math.min(1600, Math.max(64, parseInt(w[1], 10)));
  const x = /^(\d+(?:\.\d+)?)x$/i.exec(descriptor);
  if (x) return Math.min(1600, Math.round(parseFloat(x[1]) * 800));
  return 1200;
}

/** Optimize every candidate URL in a `srcset`, sized to its own descriptor.
 *  The uploaded themes emit a `srcset` whose entries all point at the SAME
 *  full-size image (their `image_url: width:` filter ignores the width), so the
 *  descriptors were a lie. Re-encoding each candidate at the width it claims
 *  makes the `srcset` honest — the browser, guided by the theme's own layout
 *  `sizes`, now downloads a right-sized WebP instead of the full raster. */
function optimizeSrcset(value: string): string {
  return value
    .split(",")
    .map((part) => {
      const seg = part.trim();
      if (!seg) return "";
      let url = seg;
      let descriptor = "";
      const sp = seg.lastIndexOf(" ");
      if (sp > 0 && /^\d+(?:\.\d+)?[wx]$/i.test(seg.slice(sp + 1).trim())) {
        url = seg.slice(0, sp).trim();
        descriptor = seg.slice(sp + 1).trim();
      }
      const opt = optimizeUrl(url, descriptorWidth(descriptor));
      return descriptor ? `${opt} ${descriptor}` : opt;
    })
    .filter(Boolean)
    .join(", ");
}

/** Rewrite every <img> in rendered HTML to serve optimized WebP: the `src` and,
 *  crucially, each `srcset` candidate at its own width. The theme's `sizes`
 *  attribute is preserved so responsive selection stays layout-correct. */
function optimizeImages(html: string): string {
  let out = html.replace(/<img\b[^>]*>/gi, (tag) => {
    let t = tag;
    const m = tag.match(/\ssrc\s*=\s*["']([^"']+)["']/i);
    if (m) {
      const opt = optimizeUrl(m[1]);
      if (opt !== m[1]) t = t.replace(/\ssrc\s*=\s*["'][^"']+["']/i, ` src="${opt}"`);
    }
    // Keep (don't strip) srcset/sizes — re-point each srcset URL at an optimized,
    // correctly-sized WebP so the responsive image machinery actually pays off.
    t = t.replace(/\ssrcset\s*=\s*["']([^"']*)["']/i, (_m, val: string) => {
      const next = optimizeSrcset(val);
      return next ? ` srcset="${next}"` : "";
    });
    return t;
  });

  // A theme that preloads its hero still names the ORIGINAL file, while the
  // <img> above now points at the optimizer. Left alone the browser fetches the
  // largest image on the page twice — once full size for a preload nothing
  // consumes, then again optimized — which delays LCP and is what Chrome warns
  // about ("preloaded ... but not used within a few seconds").
  out = out.replace(/<link\b[^>]*>/gi, (tag) => {
    if (!/\brel\s*=\s*["']preload["']/i.test(tag)) return tag;
    if (!/\bas\s*=\s*["']image["']/i.test(tag)) return tag;
    const m = tag.match(/\shref\s*=\s*["']([^"']+)["']/i);
    if (!m) return tag;
    const opt = optimizeUrl(m[1]);
    let t = opt === m[1] ? tag : tag.replace(/\shref\s*=\s*["'][^"']+["']/i, ` href="${opt}"`);
    // The <img> now keeps an optimized srcset, so optimize the preload's
    // imagesrcset the same way (and leave imagesizes as authored). The preloaded
    // resource then matches exactly what the browser selects — no double fetch.
    t = t.replace(/\simagesrcset\s*=\s*["']([^"']*)["']/i, (_m, val: string) => {
      const next = optimizeSrcset(val);
      return next ? ` imagesrcset="${next}"` : "";
    });
    return t;
  });

  // <picture> sources bypass the <img> rewrite entirely and would win over it.
  out = out.replace(/<source\b[^>]*>/gi, (tag) => {
    const m = tag.match(/\ssrcset\s*=\s*["']([^"']+)["']/i);
    if (!m) return tag;
    const next = m[1]
      .split(",")
      .map((part) => {
        const t = part.trim();
        if (!t) return t;
        const [url, ...rest] = t.split(/\s+/);
        return [optimizeUrl(url), ...rest].join(" ");
      })
      .join(", ");
    return next === m[1]
      ? tag
      : tag.replace(/\ssrcset\s*=\s*["'][^"']+["']/i, ` srcset="${next}"`);
  });

  return out;
}

// ---- Bundle / "you may also like" recommendations ---------------------------
/** Pick up to `limit` random, buyable products, excluding the current one.
 *  Powers the theme's product-recommendations API (and the bundle widget) so it
 *  fills with real products without anyone having to build a collection. */
function recommendationProducts(catalog: any, excludeId: string, limit: number): any[] {
  const all: any[] = Array.from(catalog.productByHandle?.values?.() ?? []);
  const pool = all.filter((p) => {
    if (!p) return false;
    if (String(p.id) === excludeId) return false;
    if (Array.isArray(p.variants) && p.variants.some((v: any) => String(v.id) === excludeId)) return false;
    if (!p.featured_image) return false; // never recommend an imageless product
    return p.available !== false; // don't recommend sold-out products
  });
  // Fisher–Yates shuffle (server-side, so Math.random is fine).
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    const t = pool[i];
    pool[i] = pool[j];
    pool[j] = t;
  }
  return pool.slice(0, Math.max(0, limit));
}

/** The product an exclude/product id refers to (product id or one of its variant ids). */
function productForId(catalog: any, id: string): any | undefined {
  if (!id) return undefined;
  for (const p of catalog.productByHandle?.values?.() ?? []) {
    if (String(p.id) === id) return p;
    if (Array.isArray(p.variants) && p.variants.some((v: any) => String(v.id) === id)) return p;
  }
  return catalog.variantById?.get?.(id)?.product;
}

/** AI related products when a key is set and they resolve in time; otherwise the
 *  existing random-buyable pick. Best-effort — never throws into the response. */
async function relatedProducts(catalog: any, excludeId: string, limit: number): Promise<any[]> {
  const current = productForId(catalog, excludeId);
  try {
    if (current && (await aiEnabled())) {
      const ai = await aiRelatedFromCatalog(catalog, String(current.handle), limit);
      if (ai && ai.length) return ai;
    }
  } catch {
    /* fall back to the similar products below */
  }
  // The products most like this one; random buyable products only when the
  // product itself is unknown (a bundle widget asking with no product).
  return current ? similarProducts(catalog, current, limit) : recommendationProducts(catalog, excludeId, limit);
}

// ---- Account entry point (injected on every page) ---------------------------
/**
 * The uploaded theme ships no account link, so add one to the header's icon
 * row next to the cart.
 *
 * Injected client-side rather than edited into the theme: re-uploading the
 * theme can't drop it, and a theme without `.site-header__icons` simply gets
 * nothing instead of broken markup.
 */
/**
 * "You may also like" at the bottom of every product page.
 *
 * The uploaded theme has no recommendations section, so one is added here,
 * the same way as the account link: a theme re-upload cannot drop it, and a
 * page that already has one (data-bb-also) is left alone. It asks
 * /recommendations/products?handle= for the most similar products
 * (lib/similar-products, AI-ordered when a key is set) and draws a row of
 * cards that inherit the theme's fonts and colours.
 */
function alsoLikeScript(mount: string): string {
  return `<script>(function(){
  try {
    var m = location.pathname.match(/\\/products\\/([^\\/?#]+)/);
    if (!m || document.querySelector("[data-bb-also]")) return;
    var MOUNT = ${JSON.stringify(mount)};
    var handle = decodeURIComponent(m[1]);
    fetch(MOUNT + "/recommendations/products?handle=" + encodeURIComponent(handle) + "&limit=8", { headers: { accept: "application/json" } })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (d) {
        if (!d || !d.products || !d.products.length || document.querySelector("[data-bb-also]")) return;
        var ar = (document.documentElement.lang || "").toLowerCase().indexOf("ar") === 0 || document.documentElement.dir === "rtl";
        function esc(s) { return String(s == null ? "" : s).replace(/[&<>"]/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]; }); }
        function money(c) { var n = Number(c || 0), d = ar && Math.round(n) % 100 === 0 ? 0 : 2, v = (n / 100).toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d }); return ar ? v + " ج.م" : "EGP " + v; }
        var cards = d.products.map(function (p) {
          var sale = p.compare_at_price && p.compare_at_price > p.price;
          return '<a class="bb-also__card" href="' + esc(p.url) + '">' +
            '<span class="bb-also__img">' + (p.featured_image ? '<img loading="lazy" src="' + esc(p.featured_image) + '" alt="' + esc(p.title) + '">' : "") + "</span>" +
            (p.vendor ? '<span class="bb-also__vendor">' + esc(p.vendor) + "</span>" : "") +
            '<span class="bb-also__title">' + esc(p.title) + "</span>" +
            '<span class="bb-also__price">' + money(p.price) + (sale ? ' <s>' + money(p.compare_at_price) + "</s>" : "") + "</span></a>";
        }).join("");
        var sec = document.createElement("section");
        sec.setAttribute("data-bb-also", "1");
        sec.className = "bb-also";
        sec.innerHTML =
          "<style>" +
          ".bb-also{max-width:1200px;margin:32px auto 24px;padding:0 16px;color:var(--bb-ink,inherit)}" +
          ".bb-also__h{font-size:22px;font-weight:600;margin:0 0 14px;font-family:inherit}" +
          ".bb-also__row{display:flex;gap:12px;overflow-x:auto;scroll-snap-type:x mandatory;padding-bottom:6px;-webkit-overflow-scrolling:touch}" +
          ".bb-also__card{flex:0 0 46%;max-width:220px;scroll-snap-align:start;text-decoration:none;color:inherit;display:flex;flex-direction:column;gap:4px}" +
          "@media(min-width:750px){.bb-also__card{flex-basis:220px}}" +
          ".bb-also__img{display:block;aspect-ratio:1/1;border-radius:14px;overflow:hidden;background:#f6f2ee}" +
          ".bb-also__img img{width:100%;height:100%;object-fit:cover;display:block}" +
          ".bb-also__vendor{font-size:10px;letter-spacing:.12em;text-transform:uppercase;opacity:.65;margin-top:6px}" +
          ".bb-also__title{font-size:14px;line-height:1.35;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}" +
          ".bb-also__price{font-size:14px;font-weight:700;color:var(--bb-rose,inherit)}" +
          ".bb-also__price s{font-weight:400;opacity:.55;margin-inline-start:4px}" +
          "</style>" +
          '<h2 class="bb-also__h">' + (ar ? "قد يعجبك أيضاً" : "You may also like") + "</h2>" +
          '<div class="bb-also__row">' + cards + "</div>";
        var host = document.querySelector("main") || document.getElementById("MainContent");
        var footer = document.querySelector("footer, .site-footer, #shopify-section-footer");
        if (host) host.appendChild(sec);
        else if (footer && footer.parentNode) footer.parentNode.insertBefore(sec, footer);
        else document.body.appendChild(sec);
      })
      .catch(function () {});
  } catch (e) {}
})();</script>`;
}

function accountLinkScript(mount: string): string {
  return `<script>(function(){
  try {
    var row = document.querySelector(".site-header__icons");
    if (!row || row.querySelector("[data-bb-account]")) return;
    var a = document.createElement("a");
    a.href = ${JSON.stringify(`${mount}/account`)};
    a.className = "header-icon";
    a.setAttribute("data-bb-account", "1");
    a.setAttribute("aria-label", "Account");
    a.style.cssText = "display:inline-flex;align-items:center;justify-content:center";
    a.innerHTML = '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="8" r="3.5"></circle><path d="M4.5 20a7.5 7.5 0 0 1 15 0"></path></svg>';
    var cart = row.querySelector('a[href$="/cart"]');
    if (cart) row.insertBefore(a, cart); else row.appendChild(a);
  } catch (e) {}
})();</script>`;
}

// ---- Variant gallery (product pages only) -----------------------------------
/**
 * Client script: when the shopper picks a variant, show that variant's
 * pictures.
 *
 * A variant owns its own images since 0073 — three shades of a lipstick are
 * one product with a photo each — and the uploaded theme knows nothing about
 * that. Rather than fight whichever gallery the theme ships (Slick, Swiper,
 * a plain grid), this first tries the theme's own thumbnail: clicking it
 * moves the slider, updates the zoom and highlights the right dot, all by
 * the theme's own code. Only if no thumbnail matches does it set the main
 * image directly.
 *
 * Returns "" for every page that is not a product page, so nothing is shipped
 * where it has no work to do.
 */
async function variantGalleryScript(mount: string, path: string): Promise<string> {
  const handle = productHandleIn(path);
  if (handle === null) return "";
  let byVariant: Record<string, string[]> = {};
  try {
    byVariant = await loadVariantGalleries(mount, handle);
  } catch {
    return "";
  }
  // One picture for every variant and nothing to choose between means there
  // is nothing to switch.
  const ids = Object.keys(byVariant);
  if (ids.length < 2) return "";

  // The same URLs the page itself will be rewritten to use, so a src set by
  // this script matches what the theme already rendered and the browser has
  // very likely cached.
  const map: Record<string, string[]> = {};
  for (const id of ids) map[id] = byVariant[id].map((s) => optimizeUrl(s));

  const SWITCH = `(function(){
if(window.__BB_VG__)return;window.__BB_VG__=1;
var M=window.__BB_VIMG__||{};
function base(u){if(!u)return'';try{var s=String(u);var i=s.indexOf('/_next/image?');if(i>=0){var q=s.slice(i).split('url=')[1]||'';q=decodeURIComponent(q.split('&')[0]);s=q;}s=s.split('?')[0];var p=s.split('/');return p[p.length-1]||'';}catch(e){return'';}}
var ALL={};for(var k in M){for(var j=0;j<M[k].length;j++)ALL[base(M[k][j])]=1;}
function imgs(){var out=[];var all=document.getElementsByTagName('img');for(var i=0;i<all.length;i++){if(ALL[base(all[i].currentSrc||all[i].src)])out.push(all[i]);}return out;}
function main(){var best=null,area=0;var list=imgs();for(var i=0;i<list.length;i++){var r=list[i].getBoundingClientRect();var a=r.width*r.height;if(a>area){area=a;best=list[i];}}return best;}
function current(){var el=document.querySelector('form[action*="/cart/add"] [name="id"],form[action*="/cart/add"] [name="id[]"]');if(el&&el.value)return String(el.value);try{var v=new URL(window.location.href).searchParams.get('variant');if(v)return String(v);}catch(e){}return '';}
function thumbFor(want){var sel=document.querySelectorAll('[data-thumbnail-id],[data-media-id],.product__thumb,.product-single__thumbnail,[class*="thumbnail"] a,[class*="thumb"] button,[class*="thumb"] img');for(var i=0;i<sel.length;i++){var n=sel[i];var im=n.tagName==='IMG'?n:n.querySelector('img');var b=im?base(im.currentSrc||im.src):'';if(b&&b===want)return n;}return null;}
function show(id){var want=M[id];if(!want||!want.length)return;var b=base(want[0]);var m=main();if(m&&base(m.currentSrc||m.src)===b)return;
var t=thumbFor(b);
if(t){var before=m?(m.currentSrc||m.src):'';try{t.click();}catch(e){}
  setTimeout(function(){var after=main();if(after&&base(after.currentSrc||after.src)===b)return;paint(want);},180);return;}
paint(want);}
function paint(want){var m=main();if(!m)return;
// srcset would win over src, and sizes without a srcset means nothing.
m.removeAttribute('srcset');m.removeAttribute('data-srcset');
var pic=m.parentNode&&m.parentNode.tagName==='PICTURE'?m.parentNode:null;
if(pic){var ss=pic.getElementsByTagName('source');while(ss.length)pic.removeChild(ss[0]);}
m.src=want[0];}
var last='';
function tick(){var id=current();if(id&&id!==last){last=id;show(id);}}
document.addEventListener('change',function(){setTimeout(tick,0);},true);
window.addEventListener('popstate',function(){setTimeout(tick,0);});
// A theme that swaps the variant with its own JS fires no event we can see,
// so the hidden input is read on a slow timer as well. Four reads a second
// costs nothing and covers every theme.
setInterval(tick,250);
tick();
})();`;

  return `<script>window.__BB_VIMG__=${JSON.stringify(map)};${SWITCH}</script>`;
}

// ---- Quantity stepper stock guard (injected on every page) ------------------
/** Client script: cap every quantity input to live stock and block the "+" at
 *  the ceiling. The server already refuses to oversell — this keeps the on-page
 *  stepper honest since the uploaded theme's own JS ignores stock. */
async function stockGuardScript(mount: string, path: string, lines: CartLine[], language = "en"): Promise<string> {
  let catalog: any;
  try {
    catalog = await getStorefrontCatalog(mount);
  } catch {
    return "";
  }
  const stock: Record<string, number | null> = {};
  const add = (v: any) => {
    if (!v || v.id == null) return;
    const tracked = v.inventory_management === "shopify";
    stock[String(v.id)] = tracked ? Math.max(0, Number(v.inventory_quantity) || 0) : null;
  };
  // Fallback cap for the product page's own quantity input, used when we can't
  // map the input to a specific variant id (theme markup varies wildly).
  let pageMax: number | null = null;
  const pm = path.match(/^\/products\/([^/]+)/);
  if (pm) {
    let handle = pm[1];
    try {
      handle = decodeURIComponent(handle);
    } catch {
      /* keep raw handle */
    }
    const product: any = catalog.productByHandle?.get(handle);
    if (product?.variants?.length) {
      for (const v of product.variants) add(v);
      const tracked = product.variants.filter((v: any) => v.inventory_management === "shopify");
      // Only set a page cap when every variant is tracked, so an untracked
      // variant is never wrongly limited. Min across variants = safe ceiling.
      if (tracked.length === product.variants.length) {
        pageMax = Math.min(
          ...tracked.map((v: any) => Math.max(0, Number(v.inventory_quantity) || 0)),
        );
      }
    }
  }
  for (const l of lines) {
    const hit = catalog.variantById?.get(l.id);
    if (hit) add(hit.variant);
  }
  const GUARD = `(function(){
if(window.__BB_SG__)return;window.__BB_SG__=1;
var S=window.__BB_STOCK__||{};var MOUNT=window.__BB_MOUNT__||'';
var TX=window.__BB_STOCK_TXT__||{};
function left(n){var f='other';try{f=new Intl.PluralRules(TX.lang||'en').select(n);}catch(e){}var L=TX.left||{};var s=L[f]||L.other||'Only {{ count }} left in stock';return s.split('{{ count }}').join(String(n));}
function digits(s){var o='';for(var i=0;i<s.length;i++){var c=s[i];if(c>='0'&&c<='9')o+=c;else break;}return o;}
function idFor(input){var n=input.getAttribute('name')||'';if(n.indexOf('updates[')===0){var e=n.indexOf(']');if(e>8)return n.slice(8,e);}var d=input.getAttribute('data-quantity-variant-id')||input.getAttribute('data-variant-id')||input.getAttribute('data-id');if(d)return d;var f=input.closest&&input.closest('form');if(f){var el=f.querySelector('[name="id"]');if(el&&el.value)return el.value;}var row=input.closest&&input.closest('[class*="cart-item"],[class*="cart__row"],[class*="line-item"],[class*="CartItem"],tr,li');if(row){var a=row.querySelector('a[href*="variant="]');if(a){var h=a.getAttribute('href')||'';var q=h.indexOf('variant=');if(q>=0){var num=digits(h.slice(q+8));if(num)return num;}}}return null;}
function isQty(input){if(!input||input.tagName!=='INPUT')return false;var t=(input.getAttribute('type')||'').toLowerCase();var n=input.getAttribute('name')||'';return t==='number'||n==='quantity'||n.indexOf('updates[')===0||(input.className||'').indexOf('quantity')>-1;}
function capFor(input){var id=idFor(input);if(id!=null){var s=S[id];if(s!=null)return s;}var n=input.getAttribute('name')||'';var isCart=n.indexOf('updates[')===0;var pmx=window.__BB_PAGE_MAX__;if(pmx!=null&&!isCart)return pmx;var mx=parseInt(input.getAttribute('max')||'',10);return isNaN(mx)?Infinity:mx;}
function note(input,cap){var host=(input.closest&&(input.closest('.quantity')||input.closest('[class*=quantity]')||input.closest('[class*=qty]')))||input.parentElement;if(!host||!host.parentElement)return;var el=host.parentElement.querySelector('.bb-stock-note');if(!el){el=document.createElement('div');el.className='bb-stock-note';el.style.cssText='font:600 12px system-ui,-apple-system,sans-serif;color:#b91c1c;margin-top:6px';host.parentElement.insertBefore(el,host.nextSibling);}el.textContent=(cap<=0?(TX.out||'Out of stock'):left(cap));clearTimeout(el._t);el._t=setTimeout(function(){if(el)el.textContent='';},2600);}
function clamp(input,silent){if(!isQty(input))return;var cap=capFor(input);if(cap===Infinity){setPlus(input,false);return;}input.setAttribute('max',cap<1?1:cap);var v=parseInt(input.value||'1',10);if(isNaN(v))v=1;if(v>cap){input.value=(cap<1?1:cap);v=(cap<1?1:cap);if(!silent)note(input,cap);}capDisplays(findWrap(input),cap);setPlus(input,v>=cap);}
function guardInput(input){if(input.__bbG)return;input.__bbG=1;var d=Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype,'value');if(!d||!d.set)return;try{Object.defineProperty(input,'value',{configurable:true,get:function(){return d.get.call(this);},set:function(v){var cap=capFor(this);var num=parseInt(v,10);if(!isNaN(num)&&cap!==Infinity&&num>cap){v=(cap<1?1:cap);note(this,cap);}d.set.call(this,v);}});}catch(e){}}
function plusHit(t){if(!t.getAttribute)return false;var s=((t.getAttribute('name')||'')+' '+(t.getAttribute('data-action')||'')+' '+(t.className||'')+' '+(t.getAttribute('aria-label')||'')).toLowerCase();if(/plus|increase|increment|qty-up|quantity-up/.test(s))return true;return (t.textContent||'').replace(/\\s/g,'')==='+';}
function findPlus(input){var wrap=(input.closest&&(input.closest('.quantity')||input.closest('[class*=quantity]')||input.closest('[class*=qty]')))||input.parentElement;if(!wrap)return null;var c=wrap.querySelectorAll('button,a,[role="button"],span,div,input[type="button"],input[type="submit"]');for(var i=0;i<c.length;i++){if(plusHit(c[i]))return c[i];}return null;}
function setPlus(input,off){var p=findPlus(input);if(!p)return;if(off){if(p.__bbOff)return;p.__bbOff=1;p.style.opacity='0.35';p.style.pointerEvents='none';p.style.cursor='not-allowed';p.setAttribute('aria-disabled','true');if(p.tagName==='BUTTON'||p.tagName==='INPUT')p.disabled=true;}else{if(!p.__bbOff)return;p.__bbOff=0;p.style.opacity='';p.style.pointerEvents='';p.style.cursor='';p.removeAttribute('aria-disabled');if(p.tagName==='BUTTON'||p.tagName==='INPUT')p.disabled=false;}}
function findWrap(input){return (input.closest&&(input.closest('.quantity')||input.closest('[class*=quantity]')||input.closest('[class*=qty]')))||input.parentElement;}
function capDisplays(wrap,cap){if(!wrap)return;var els=wrap.querySelectorAll('*');for(var i=0;i<els.length;i++){var e=els[i];if(e.tagName==='INPUT'||e.tagName==='TEXTAREA')continue;if(e.children&&e.children.length)continue;var tx=(e.textContent||'').trim();if(/^[0-9]+$/.test(tx)){var n=parseInt(tx,10);if(n>cap)e.textContent=String(cap<1?1:cap);}}}
/* This theme's product stepper: #qty-plus / #qty-minus, visible #qty-display,
   hidden #pdp-qty, variant in #pdp-variant-id — all in separate containers. */
function pdpCap(){var vid=document.getElementById('pdp-variant-id');if(vid&&vid.value&&S[vid.value]!=null)return S[vid.value];if(window.__BB_PAGE_MAX__!=null)return window.__BB_PAGE_MAX__;return Infinity;}
function pdpPlus(off){var p=document.getElementById('qty-plus');if(!p)return;p.style.opacity=off?'0.35':'';p.style.pointerEvents=off?'none':'';p.style.cursor=off?'not-allowed':'';if(off)p.setAttribute('aria-disabled','true');else p.removeAttribute('aria-disabled');}
function pdpGuard(){var disp=document.getElementById('qty-display');var qin=document.getElementById('pdp-qty');if(!disp&&!qin)return;var cap=pdpCap();if(cap===Infinity){pdpPlus(false);return;}var cur=parseInt((disp?disp.textContent:(qin?qin.value:'1'))||'1',10);if(isNaN(cur))cur=1;if(cur>cap){cur=(cap<1?1:cap);if(disp)disp.textContent=String(cur);if(qin)qin.value=String(cur);note(disp||qin,cap);}else if(qin&&disp&&qin.value!==disp.textContent){qin.value=disp.textContent;}pdpPlus(cur>=cap);}
/* This theme's cart line stepper: button.qty-btn[data-qty-change] with
   data-key=variant id, visible count in <span data-qty>. */
function cartGuard(){var bs=document.querySelectorAll('[data-qty-change]');for(var i=0;i<bs.length;i++){var b=bs[i];var chg=parseInt(b.getAttribute('data-qty-change'),10)||0;if(chg<=0)continue;var key=b.getAttribute('data-key')||'';var cap=(key&&S[key]!=null)?S[key]:Infinity;if(cap===Infinity)continue;var grp=(b.closest&&(b.closest('.cart-item__qty')||b.closest('[class*=qty]')))||b.parentElement;var disp=grp&&grp.querySelector('[data-qty]');var cur=disp?parseInt((disp.textContent||'').trim(),10):NaN;if(isNaN(cur))cur=1;if(cur>cap){cur=(cap<1?1:cap);if(disp)disp.textContent=String(cur);note(disp||b,cap);}var off=cur>=cap;b.style.opacity=off?'0.35':'';b.style.pointerEvents=off?'none':'';b.style.cursor=off?'not-allowed':'';if(off)b.setAttribute('aria-disabled','true');else b.removeAttribute('aria-disabled');}}
document.addEventListener('click',function(e){var t=e.target&&e.target.closest&&e.target.closest('button,a,[role="button"],span,div,input');if(!t||!plusHit(t))return;var wrap=(t.closest&&(t.closest('.quantity')||t.closest('[class*=quantity]')||t.closest('[class*=qty]')))||t.parentElement;var input=wrap&&(wrap.querySelector('input[type=number]')||wrap.querySelector('input[name=quantity]')||wrap.querySelector('input[name^=updates]')||wrap.querySelector('input[class*=quantity]'));if(!input||!isQty(input))return;var cap=capFor(input);if(cap===Infinity)return;var cur=parseInt(input.value||'1',10);if(isNaN(cur))cur=1;if(cur>=cap){e.preventDefault();e.stopPropagation();if(e.stopImmediatePropagation)e.stopImmediatePropagation();note(input,cap);}},true);
document.addEventListener('click',function(e){var p=e.target&&e.target.closest&&e.target.closest('#qty-plus');if(!p)return;var cap=pdpCap();if(cap===Infinity)return;var disp=document.getElementById('qty-display');var qin=document.getElementById('pdp-qty');var cur=parseInt((disp?disp.textContent:(qin?qin.value:'1'))||'1',10);if(isNaN(cur))cur=1;if(cur>=cap){e.preventDefault();e.stopPropagation();if(e.stopImmediatePropagation)e.stopImmediatePropagation();note(disp||qin,cap);pdpPlus(true);}},true);
document.addEventListener('click',function(e){var b=e.target&&e.target.closest&&e.target.closest('[data-qty-change]');if(!b)return;var chg=parseInt(b.getAttribute('data-qty-change'),10)||0;if(chg<=0)return;var key=b.getAttribute('data-key')||'';var cap=(key&&S[key]!=null)?S[key]:Infinity;if(cap===Infinity)return;var grp=(b.closest&&(b.closest('.cart-item__qty')||b.closest('[class*=qty]')))||b.parentElement;var disp=grp&&grp.querySelector('[data-qty]');var cur=disp?parseInt((disp.textContent||'').trim(),10):NaN;if(isNaN(cur))cur=1;if(cur>=cap){e.preventDefault();e.stopPropagation();if(e.stopImmediatePropagation)e.stopImmediatePropagation();note(disp||b,cap);}},true);
['input','change'].forEach(function(ev){document.addEventListener(ev,function(e){if(e.target&&e.target.tagName==='INPUT')clamp(e.target,ev==='input');},true);});
var pend=false;function scan(){pend=false;var ns=document.querySelectorAll('input[type=number],input[name=quantity],input[name^=updates],input[class*=quantity]');for(var i=0;i<ns.length;i++){if(isQty(ns[i]))guardInput(ns[i]);clamp(ns[i],true);}pdpGuard();cartGuard();}
function schedule(){if(pend)return;pend=true;(window.requestAnimationFrame||setTimeout)(scan);}
function loadProductStock(){var p=location.pathname,i=p.indexOf('/products/');if(i<0)return;var h=p.slice(i+10);var sl=h.indexOf('/');if(sl>=0)h=h.slice(0,sl);h=(h.split('?')[0]||'').split('#')[0];if(!h)return;fetch(MOUNT+'/products/'+h+'.js',{headers:{accept:'application/json'}}).then(function(r){return r.ok?r.json():null;}).then(function(pr){if(!pr||!pr.variants||!pr.variants.length)return;var mins=[],all=true;pr.variants.forEach(function(v){var tracked=v.inventory_management==='shopify';if(tracked){var q=Math.max(0,parseInt(v.inventory_quantity,10)||0);S[String(v.id)]=q;mins.push(q);}else{S[String(v.id)]=null;all=false;}});if(all&&mins.length)window.__BB_PAGE_MAX__=Math.min.apply(null,mins);scan();}).catch(function(){});}
loadProductStock();
if(document.readyState!=='loading')scan();else document.addEventListener('DOMContentLoaded',scan);
new MutationObserver(schedule).observe(document.documentElement,{childList:true,subtree:true});
setInterval(scan,150);
})();`;
  // The note under a capped stepper, in the shopper's language (storefront-text).
  const txt = (key: string) => storefrontText(language, key) ?? storefrontText("en", key);
  const leftText = txt("products.product.only_left_in_stock");
  const stockText = {
    lang: language,
    out: String(txt("products.product.sold_out") ?? "Out of stock"),
    left: typeof leftText === "string" ? { other: leftText } : (leftText ?? {}),
  };
  return `<script>window.__BB_STOCK__=${JSON.stringify(stock)};window.__BB_PAGE_MAX__=${JSON.stringify(pageMax)};window.__BB_MOUNT__=${JSON.stringify(mount)};window.__BB_STOCK_TXT__=${JSON.stringify(stockText).replace(/</g, "\\u003c")};${GUARD}</script>`;
}

/**
 * Shared request handling for every place a theme is served from:
 * the public storefront and the admin theme preview. Both mount the same
 * renderer at a different URL prefix.
 */

export type MountConfig = {
  themeId: string;
  /** URL prefix, no trailing slash — e.g. "/shop". */
  mount: string;
  shopName?: string;
  /**
   * Allow the CDN to cache shared, non-personalized responses at the edge.
   * Only the *public* storefront sets this — the admin theme preview must never
   * cache, so a merchant always sees their edits instantly.
   */
  edgeCache?: boolean;
  /**
   * Localized URLs (the public storefront): every published language other
   * than the default is served under <mount>/<code>/ with its translated
   * handles. Off (the theme preview): <mount>/<code> only switches the
   * language cookie and comes back, as before.
   */
  localizedUrls?: boolean;
};

/** One request's language and where its pages live (localized URLs). */
type LangCtx = {
  language: string;
  locale: Locale;
  languages: LanguageRow[];
  /** The published language subfolder the address starts with, or null. */
  prefix: string | null;
  /** Where this language's links go: the mount, or <mount>/<code>. */
  linkMount: string;
  handles: LocalizedHandles;
  tables: Tables;
  /** For renderStorefront / getShownCatalog; absent when localized URLs are off. */
  links?: StorefrontLinks;
};

/**
 * The language of this request: the subfolder's when the address has one
 * (it wins over the cookie), else the cookie's, else the store's default -
 * today's behaviour for every address without a subfolder. Returns the path
 * with the subfolder taken off.
 */
async function requestLanguage(req: Request, rawPath: string, config: MountConfig): Promise<{ ctx: LangCtx; path: string }> {
  const languages = await getStoreLanguages();
  const split = resolveLanguage(rawPath, localeCookie(req), languages, Boolean(config.localizedUrls));
  const language = split.language;
  const locale: Locale = localeOf(language) === "ar" ? "ar" : "en";
  if (!config.localizedUrls) {
    return {
      ctx: { language, locale, languages, prefix: null, linkMount: config.mount, handles: EMPTY_HANDLES, tables: tablesFor(null, language) },
      path: rawPath,
    };
  }
  const handles = await getLocalizedHandles();
  const tables = tablesFor(handles, language);
  const linkMount = languageMount(config.mount, language, languages);
  return {
    ctx: { language, locale, languages, prefix: split.prefix, linkMount, handles, tables, links: { mount: linkMount, tables, version: handles.version } },
    path: split.path,
  };
}

// ---- Cookie helpers ---------------------------------------------------------
function readCart(req: Request): CartLine[] {
  const header = req.headers.get("cookie") ?? "";
  const match = header
    .split(";")
    .map((c) => c.trim())
    .find((c) => c.startsWith(`${CART_COOKIE}=`));
  return parseCart(match ? match.slice(CART_COOKIE.length + 1) : undefined);
}

function cartCookie(lines: CartLine[]): string {
  return `${CART_COOKIE}=${serializeCart(lines)}; Path=/; Max-Age=${CART_MAX_AGE}; SameSite=Lax`;
}

// ---- Stock guard ------------------------------------------------------------
/** Max sellable units for a variant: its live stock, or ∞ when untracked. */
function variantCap(catalog: any, id: string): number {
  const hit = catalog.variantById.get(id);
  if (!hit) return 0; // variant deleted in the dashboard → not sellable
  const v = hit.variant as Record<string, unknown>;
  const tracked = v.inventory_management === "shopify";
  if (!tracked) return Number.POSITIVE_INFINITY;
  return Math.max(0, Number(v.inventory_quantity) || 0);
}

/** Clamp every cart line to its live stock; drop lines that are sold out.
 *  This is the real anti-oversell guard — buildCart only caps the *display*,
 *  but the cookie itself must never hold more than can actually ship. */
function clampLinesToStock(catalog: any, lines: CartLine[]): CartLine[] {
  const out: CartLine[] = [];
  for (const l of lines) {
    const q = Math.min(l.quantity, variantCap(catalog, l.id));
    if (q > 0) out.push({ id: l.id, quantity: q });
  }
  return out;
}

/**
 * Clamp a cart to live stock without building the catalog.
 *
 * A form post that ends in a redirect needs nothing but the caps for the
 * variants in the cart, yet the catalog build fetches every product in the
 * store — which is what made "Buy it now" wait on a cold instance. AJAX cart
 * endpoints still need the full catalog, because they answer with cart JSON.
 */
async function clampLinesToStockDirect(lines: CartLine[]): Promise<CartLine[]> {
  if (!lines.length) return lines;
  try {
    const { data, error } = await getServerSupabase()
      .from("inventory_items")
      .select("id,tracked,inventory_levels(on_hand,committed)")
      .in(
        "id",
        lines.map((l) => l.id),
      );
    if (error || !data) return lines; // never block a shopper on a stock read
    const caps = new Map<string, number>();
    for (const r of data as any[]) {
      const available = (r.inventory_levels ?? []).reduce(
        (s: number, l: any) => s + Math.max(0, Number(l.on_hand ?? 0) - Number(l.committed ?? 0)),
        0,
      );
      caps.set(String(r.id), r.tracked === false ? Infinity : available);
    }
    const out: CartLine[] = [];
    for (const l of lines) {
      // A variant missing from the result no longer exists — drop it.
      const cap = caps.get(l.id);
      if (cap === undefined) continue;
      const q = Math.min(l.quantity, cap);
      if (q > 0) out.push({ id: l.id, quantity: q });
    }
    return out;
  } catch {
    return lines;
  }
}

/**
 * The product handle in a "/products/<handle>" path, ignoring any sub-path,
 * query or fragment the theme may append. Returns "" for a non-product path.
 */
function productHandleOf(path: string): string {
  const prefix = "/products/";
  if (!path.toLowerCase().startsWith(prefix)) return "";
  const raw = path.slice(prefix.length).split(/[/?#]/)[0] ?? "";
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

const HTML = "text/html; charset=utf-8";

// ---- Cache policy -----------------------------------------------------------
export const NO_STORE = "no-store";
// Shared, catalog-derived responses (product JSON, recommendations, search
// suggestions): identical for every shopper, so cache them at the edge. A short
// fresh window keeps stock/price current (matching the 120s catalog cache);
// stale-while-revalidate keeps TTFB instant by serving the stale copy while a
// fresh one is fetched in the background.
export const PUBLIC_SHARED = "public, s-maxage=30, stale-while-revalidate=300";

type Cookies = string | (string | null | undefined)[] | undefined;

/** Set-Cookie for one cookie or several (each its own header line). */
function withCookies(headers: Record<string, string>, cookie: Cookies): Headers {
  const h = new Headers(headers);
  for (const c of (Array.isArray(cookie) ? cookie : [cookie])) if (c) h.append("Set-Cookie", c);
  return h;
}
const hasCookie = (cookie: Cookies) => (Array.isArray(cookie) ? cookie.some(Boolean) : Boolean(cookie));

function html(body: string, status = 200, cookie?: Cookies, cache = NO_STORE): Response {
  // Never let a response that sets a cookie be shared-cached.
  const cc = hasCookie(cookie) ? NO_STORE : cache;
  const headers: Record<string, string> = {
    "Content-Type": HTML,
    "Cache-Control": cc,
  };
  if (cc !== NO_STORE) headers["Vary"] = "Cookie";
  return new Response(body, { status, headers: withCookies(headers, cookie) });
}

function json(data: unknown, status = 200, cookie?: Cookies, cache = NO_STORE): Response {
  const cc = hasCookie(cookie) ? NO_STORE : cache;
  const headers: Record<string, string> = {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": cc,
  };
  if (cc !== NO_STORE) headers["Vary"] = "Cookie";
  return new Response(JSON.stringify(data), { status, headers: withCookies(headers, cookie) });
}

function redirect(to: string, cookie?: Cookies): Response {
  const headers: Record<string, string> = { Location: to, "Cache-Control": "no-store" };
  return new Response(null, { status: 303, headers: withCookies(headers, cookie) });
}

/**
 * A product that moved address.
 *
 * 301, not the 303 above: the old address is permanently gone, so a search
 * engine should move the ranking to the new URL instead of keeping both, and
 * browsers and Varnish should stop asking. The target is assembled here from
 * a bare handle - redirectedHandle cannot return a path, a host or a scheme -
 * so there is no way for this to send a shopper off-site.
 */
function movedPermanently(to: string): Response {
  return new Response(null, {
    status: 301,
    headers: { Location: to, "Cache-Control": "public, max-age=3600" },
  });
}

/** The handle in /products/<handle>, decoded, or null for any other path. */
function productHandleIn(path: string): string | null {
  const m = path.match(/^\/products\/([^/?#]+)\/?$/);
  if (!m) return null;
  try {
    return decodeURIComponent(m[1]);
  } catch {
    return m[1];
  }
}

function toResponse(res: StorefrontResponse): Response {
  return html(res.html, res.status);
}

// ---- Path helpers -----------------------------------------------------------
/**
 * Resolve a `return_to` param to a same-origin path under the mount.
 *
 * Only plain relative paths are honoured ("/checkout"), never a scheme or a
 * protocol-relative "//evil.com" — otherwise the cart link becomes an open
 * redirect. Returns null when the value can't be trusted.
 */
function safeReturnTo(raw: string, mount: string): string | null {
  const v = raw.trim();
  if (!v.startsWith("/") || v.startsWith("//") || v.includes("\\")) return null;
  return v.startsWith(mount) ? v : `${mount}${v}`;
}

function pathAndQuery(req: Request, mount: string) {
  const url = new URL(req.url);
  // Handles can be non-latin (Arabic categories), so the pathname arrives
  // percent-encoded — decode before matching it against catalog handles.
  let path = url.pathname;
  try {
    path = decodeURIComponent(path);
  } catch {
    /* malformed escape — match on the raw path */
  }
  if (mount && path.startsWith(mount)) path = path.slice(mount.length);
  if (!path.startsWith("/")) path = `/${path}`;
  const query: Record<string, string> = {};
  url.searchParams.forEach((v, k) => {
    query[k] = v;
  });
  return { path: path.replace(/\/+$/, "") || "/", query, url };
}

function crashPage(e: unknown): Response {
  return html(
    `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>body{font:15px/1.7 system-ui,-apple-system,Segoe UI,sans-serif;padding:48px;max-width:640px;margin:0 auto;color:#475569}code{background:#f1f5f9;padding:2px 6px;border-radius:6px;word-break:break-all}</style></head><body><h1 style="color:#0f172a">Storefront error</h1><p><code>${String(
      (e as Error)?.message ?? e,
    ).replace(/[<>&]/g, "")}</code></p></body></html>`,
    500,
  );
}

// ---- SEO <head> injection ---------------------------------------------------
/** Strip tags + collapse whitespace, turning rich text into a plain meta string. */
function seoStripHtml(s: unknown): string {
  return String(s ?? "")
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Trim to ~max chars on a word boundary, adding an ellipsis when cut. */
function seoTruncate(s: string, max = 160): string {
  if (s.length <= max) return s;
  const cut = s.slice(0, max - 1);
  const sp = cut.lastIndexOf(" ");
  return (sp > max * 0.6 ? cut.slice(0, sp) : cut).trimEnd() + "…";
}

/** Decode the handful of entities a theme's <title> may already carry, so we
 *  don't double-escape when the text is re-emitted inside an attribute. */
function seoDecodeEntities(s: string): string {
  return s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&#x27;/gi, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&");
}

type SeoInput = {
  origin: string;
  mount: string;
  /** In-store path, no query (e.g. "/", "/products/x", "/collections/y"). */
  path: string;
  seo: SeoSettings;
  catalog: any;
  /** Localized URLs: the page's own address in its language (absolute). Default: origin + mount + path. */
  canonical?: string;
  /** The same page in every published language plus "x-default" (absolute): hreflang alternates. */
  alternates?: Record<string, string>;
};

/**
 * Insert SEO <head> tags into a rendered storefront page by post-processing its
 * HTML — the Liquid engine is never touched. No <title> is added (the theme
 * renders one). Fully guarded: any failure returns the original html so SEO can
 * never break page rendering.
 */
function injectSeoHead(html: string, ctx: SeoInput): string {
  try {
    const { origin, mount, path, seo, catalog } = ctx;
    const shop = (catalog?.shop ?? {}) as Record<string, unknown>;
    const siteName = seo.siteName || String(shop.name ?? "") || "Store";
    const currency = String(shop.currency ?? "") || "EGP";

    // Which kind of page is this? Mirror theme-render-service's dispatch so a
    // product nested under a collection path is still recognised as a product.
    const segments = path.split("/").filter(Boolean);
    const decode = (h: string) => {
      try {
        return decodeURIComponent(h);
      } catch {
        return h;
      }
    };
    let kind: "home" | "product" | "collection" | "page" = "page";
    let product: any = null;
    let collection: any = null;
    if (segments.length === 0) {
      kind = "home";
    } else if (segments[0] === "products" && segments[1]) {
      kind = "product";
      product = catalog?.productByHandle?.get(decode(segments[1])) ?? null;
    } else if (segments[0] === "collections" && segments.length >= 4 && segments[2] === "products") {
      kind = "product";
      product = catalog?.productByHandle?.get(decode(segments[3])) ?? null;
    } else if (segments[0] === "collections" && segments[1]) {
      kind = "collection";
      collection = catalog?.collectionByHandle?.get(decode(segments[1])) ?? null;
    }

    const canonical = ctx.canonical ?? `${origin}${mount}${path === "/" ? "/" : path}`;
    const storeUrl = `${origin}${mount}`;

    // Title: reuse the theme's own <title> when present, else build one.
    const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    const rawTitle = titleMatch ? seoDecodeEntities(titleMatch[1]).trim() : "";
    const fallbackTitle = product?.title
      ? `${product.title} · ${siteName}`
      : collection?.title
        ? `${collection.title} · ${siteName}`
        : siteName;
    const title = rawTitle || fallbackTitle;

    // Description: the most specific source available, HTML-stripped + truncated.
    const descSource =
      (product && String(product.seo_description ?? "")) ||
      (product && String(product.description ?? "")) ||
      (collection && String(collection.description ?? "")) ||
      String(shop.description ?? "") ||
      seo.defaultDescription ||
      "";
    const description = seoTruncate(seoStripHtml(descSource), 160);

    // Image: product's own, else the configured social image.
    const image = (product && String(product.featured_image ?? "")) || seo.socialImage || "";

    const ogType = kind === "product" ? "product" : "website";
    const robots = seo.robotsIndex ? "index,follow" : "noindex,nofollow";
    const twitter = seo.twitterHandle
      ? seo.twitterHandle.startsWith("@")
        ? seo.twitterHandle
        : `@${seo.twitterHandle}`
      : "";

    const tags: string[] = [];
    if (description) tags.push(`<meta name="description" content="${escHtml(description)}">`);
    tags.push(`<link rel="canonical" href="${escHtml(canonical)}">`);
    for (const [lang, href] of Object.entries(ctx.alternates ?? {})) {
      tags.push(`<link rel="alternate" hreflang="${escHtml(lang)}" href="${escHtml(href)}">`);
    }
    tags.push(`<meta property="og:type" content="${ogType}">`);
    tags.push(`<meta property="og:title" content="${escHtml(title)}">`);
    if (description) tags.push(`<meta property="og:description" content="${escHtml(description)}">`);
    tags.push(`<meta property="og:url" content="${escHtml(canonical)}">`);
    if (image) tags.push(`<meta property="og:image" content="${escHtml(image)}">`);
    tags.push(`<meta property="og:site_name" content="${escHtml(siteName)}">`);
    tags.push(`<meta name="twitter:card" content="summary_large_image">`);
    tags.push(`<meta name="twitter:title" content="${escHtml(title)}">`);
    if (description) tags.push(`<meta name="twitter:description" content="${escHtml(description)}">`);
    if (image) tags.push(`<meta name="twitter:image" content="${escHtml(image)}">`);
    if (twitter) tags.push(`<meta name="twitter:site" content="${escHtml(twitter)}">`);
    tags.push(`<meta name="robots" content="${robots}">`);

    // ---- JSON-LD ----
    const graph: Record<string, unknown>[] = [];
    const org: Record<string, unknown> = {
      "@context": "https://schema.org",
      "@type": "Organization",
      name: siteName,
      url: storeUrl,
    };
    if (seo.logo) org.logo = seo.logo;
    graph.push(org);

    if (kind === "home") {
      graph.push({
        "@context": "https://schema.org",
        "@type": "WebSite",
        name: siteName,
        url: storeUrl,
        potentialAction: {
          "@type": "SearchAction",
          target: `${storeUrl}/search?q={search_term_string}`,
          "query-input": "required name=search_term_string",
        },
      });
    }

    if (kind === "product" && product) {
      const firstVariant = Array.isArray(product.variants) ? product.variants[0] : null;
      const sku = firstVariant && firstVariant.sku ? String(firstVariant.sku) : "";
      const productLd: Record<string, unknown> = {
        "@context": "https://schema.org",
        "@type": "Product",
        name: String(product.title ?? ""),
        offers: {
          "@type": "Offer",
          price: (Number(product.price ?? 0) / 100).toFixed(2),
          priceCurrency: currency,
          availability: product.available
            ? "https://schema.org/InStock"
            : "https://schema.org/OutOfStock",
          url: canonical,
        },
      };
      if (description) productLd.description = description;
      if (image) productLd.image = image;
      if (sku) productLd.sku = sku;
      graph.push(productLd);
    }

    // Breadcrumbs on product + collection pages (Home › Collection? › Product).
    const crumbs: { name: string; item: string }[] = [{ name: "Home", item: `${storeUrl}/` }];
    if (kind === "collection" && collection) {
      crumbs.push({ name: String(collection.title ?? "Collection"), item: canonical });
    } else if (kind === "product" && product) {
      const col = Array.isArray(product.collections) ? product.collections[0] : null;
      if (col && col.url && col.handle !== "all") {
        crumbs.push({ name: String(col.title ?? "Collection"), item: `${origin}${col.url}` });
      }
      crumbs.push({ name: String(product.title ?? "Product"), item: canonical });
    }
    if (crumbs.length > 1) {
      graph.push({
        "@context": "https://schema.org",
        "@type": "BreadcrumbList",
        itemListElement: crumbs.map((c, i) => ({
          "@type": "ListItem",
          position: i + 1,
          name: c.name,
          item: c.item,
        })),
      });
    }

    // One <script> per JSON-LD object; `<` escaped so nothing can break out.
    const ld = graph
      .map(
        (obj) =>
          `<script type="application/ld+json">${JSON.stringify(obj).replace(/</g, "\\u003c")}</script>`,
      )
      .join("");

    const block = `\n${tags.join("\n")}\n${ld}\n`;
    // Localized URLs: one canonical and one set of alternates, ours - a
    // theme's own (built from canonical_url) would name a different address.
    if (ctx.alternates) {
      html = html
        .replace(/<link\b(?=[^>]*\brel=["']?canonical\b)[^>]*>/gi, "")
        .replace(/<link\b(?=[^>]*\brel=["']?alternate\b)(?=[^>]*\bhreflang=)[^>]*>/gi, "");
    }
    if (/<head[^>]*>/i.test(html)) return html.replace(/<head[^>]*>/i, (m) => `${m}${block}`);
    if (/<html[^>]*>/i.test(html)) return html.replace(/<html[^>]*>/i, (m) => `${m}${block}`);
    return block + html;
  } catch {
    return html;
  }
}

// ---- GET --------------------------------------------------------------------
/**
 * "Added to bag" on the theme shop, recorded on the server. The theme's own
 * add-to-bag is a form or an AJAX post to /cart/add, which no browser script
 * sees reliably, so the cart route records it against the shopper's bb_vid
 * cookie (the id the shop's tracking script already uses). Never awaited and
 * never allowed to fail the add itself.
 */
function recordAdds(req: Request, catalog: Catalog, adds: { id: string; quantity: number }[]): string {
  const m = (req.headers.get("cookie") ?? "").match(/(?:^|;\s*)bb_vid=([^;]+)/);
  const visitorId = m ? decodeURIComponent(m[1]).slice(0, 80) : "";
  // Meta: AddToCart, by SKU, sent from here because this is the one place that
  // sees every add on the theme shop (forms and AJAX alike). The same events,
  // with the same ids, go back to the browser in the bb_meta_atc cookie so the
  // pixel fires them too and Meta keeps one of each.
  const forBrowser: { id: string; d: Record<string, unknown> }[] = [];
  for (const a of adds) {
    const hit = catalog.variantById.get(a.id);
    if (!hit) continue;
    const sku = metaContentId(hit.variant.sku, String(hit.variant.id ?? a.id));
    const price = Number(hit.variant.price) / 100;
    const eventId = `atc-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    const customData = {
      content_type: "product",
      content_ids: [sku],
      content_name: String(hit.product.title ?? "").slice(0, 80),
      contents: [{ id: sku, quantity: a.quantity, item_price: price }],
      value: Math.round(price * a.quantity * 100) / 100,
      currency: "EGP",
    };
    if (forBrowser.length < 5) forBrowser.push({ id: eventId, d: customData });
    void sendServerEvent({
      name: "AddToCart",
      eventId,
      headers: req.headers,
      sourceUrl: req.headers.get("referer") || `${publicSiteUrl()}/shop${String(hit.product.url ?? "")}`,
      customData,
    });
  }
  const metaCookie = forBrowser.length
    ? `bb_meta_atc=${encodeURIComponent(JSON.stringify(forBrowser))}; Path=/; Max-Age=120; SameSite=Lax`
    : "";
  if (!visitorId) return metaCookie;
  for (const a of adds) {
    const hit = catalog.variantById.get(a.id);
    if (!hit) continue;
    void trackShopper({
      visitorId,
      phone: null,
      channel: "shop",
      platform: "web",
      event: {
        type: "add_to_cart",
        path: String(hit.product.url ?? ""),
        productId: a.id,
        productName: String(hit.product.title ?? ""),
        imageUrl: (() => {
          const fi = hit.product.featured_image as unknown;
          return typeof fi === "string" ? fi : ((fi as { src?: string } | null)?.src ?? null);
        })(),
        value: Number(hit.variant.price) / 100,
        quantity: a.quantity,
      },
    }).catch(() => {});
  }
  return metaCookie;
}

export async function handleStorefrontGet(
  req: Request,
  config: MountConfig,
): Promise<Response> {
  try {
    return await storefrontGet(req, config);
  } catch (e) {
    return crashPage(e);
  }
}

async function storefrontGet(req: Request, config: MountConfig): Promise<Response> {
  const { mount, themeId, shopName } = config;
  const asked = pathAndQuery(req, mount);
  const { query } = asked;
  const search = new URL(req.url).search;
  // The shopper's language (localized URLs): the address's subfolder, else the
  // cookie, else the default. Products and collections with stored text
  // render in it, with their addresses in it; what to display reads
  // `shown()`, while stock and cart arithmetic keep reading the plain catalogue.
  const { ctx, path } = await requestLanguage(req, asked.path, config);
  const { language, locale, languages, linkMount, tables } = ctx;
  const shown = () => getShownCatalog(mount, locale, ctx.links);
  // The page in its original handles (stock, SEO, the other languages' addresses).
  const origPath = originalPath(path, tables);

  // A theme's language links ({{ language.root_url }} = <mount>/<code>, see
  // liquid-render's available_languages) for the DEFAULT language, or any
  // language when localized URLs are off (the theme preview): set the language
  // and go on to the rest of the address, which never leaves this shop.
  const langPrefix = asked.path.match(/^\/([a-z]{2,3}(?:-[a-z0-9]{2,8})?)(\/.*)?$/i);
  const prefixCode = langPrefix ? publishedLanguages(languages).find((l) => l.code === langPrefix[1].toLowerCase())?.code : undefined;
  if (langPrefix && prefixCode && (!config.localizedUrls || prefixCode === defaultLanguage(languages))) {
    const rest = langPrefix[2] && langPrefix[2] !== "/" ? langPrefix[2] : "/";
    const inShop = mount && (rest === mount || rest.startsWith(`${mount}/`)) ? rest : `${mount}${rest}`;
    return localeRedirect(prefixCode, `${encodeURI(inShop.replace(/^[\\/]+/, "/"))}${new URL(req.url).search}`);
  }

  // A product's address follows its title, so renaming one would break every
  // link already shared on WhatsApp, printed in an advert or indexed by
  // Google. The old handle is kept in product_handle_redirects and answered
  // here with a 301.
  //
  // Only reached when the catalog does not know the handle, and the catalog is
  // cached per mount and loaded anyway further down this same request - so a
  // product page that exists pays a map lookup, not a query.
  //
  // Under a language subfolder the same goes for the handle in that language:
  // an original handle that has a translation, or a translated one that has
  // changed since (0100), answers 301 to the address in that language - so
  // /shop/ar/products/<english-handle> shared before keeps working.
  if (ctx.prefix) {
    const to = localizedRedirect(path, tables);
    if (to) return movedPermanently(`${encodeURI(`${linkMount}${to}`)}${search}`);
  }
  const wantedHandle = productHandleIn(origPath);
  if (wantedHandle !== null) {
    const known = await getStorefrontCatalog(mount);
    if (!known.productByHandle.has(wantedHandle)) {
      const to = await redirectedHandle(wantedHandle);
      if (to) {
        // In the page's language: its translated handle when it has one.
        const local = tables.product.toLocal.get(to) ?? to;
        return movedPermanently(`${linkMount}/products/${encodeURIComponent(local)}${search}`);
      }
    }
  }
  const lines = readCart(req);
  // Cache policy for catalog-derived, non-personalized responses. Off (no-store)
  // for the admin preview, which must always reflect unsaved edits.
  const shared = config.edgeCache ? PUBLIC_SHARED : NO_STORE;

  // The theme's "Buy it now" is a plain link, not a form post:
  //   GET /cart/add?id=<variant>&quantity=1&return_to=/checkout
  // Add the line, then honour return_to so the shopper lands on checkout
  // rather than the cart page.
  if (path === "/cart/add") {
    const id = String(query.id ?? "");
    const qty = Math.max(1, Number(query.quantity ?? 1) || 1);
    const catalog = await getStorefrontCatalog(mount);
    const next = clampLinesToStock(catalog, id ? addLine(lines, id, qty) : lines);
    const cookie = cartCookie(next);
    // Sold out or already at the stock ceiling → show the cart, not an empty
    // checkout, so the shopper sees what actually happened.
    const added = next.find((l) => l.id === id)?.quantity ?? 0;
    if (id && added === 0) return redirect(`${linkMount}/cart`, cookie);
    const metaCookie = id ? recordAdds(req, catalog, [{ id, quantity: qty }]) : "";
    const dest = safeReturnTo(String(query.return_to ?? ""), linkMount);
    return redirect(dest ?? `${linkMount}/cart`, [cookie, metaCookie]);
  }

  // --- Shopify AJAX / JSON endpoints ---------------------------------------
  if (path === "/cart.js" || path === "/cart.json") {
    // Personalized (this shopper's cart) — never share-cache.
    const catalog = await shown();
    return json(cartJson(await buildPricedCart(lines, catalog, linkMount)));
  }

  if (path.startsWith("/products/") && path.endsWith(".js")) {
    const handle = path.slice("/products/".length, -3);
    // This is what the injected guard calls to cap the quantity picker, so it
    // carries stock and must be as fresh as the page itself — a shared-cached
    // copy would let the picker offer more units than are actually left.
    // (A translated handle: the stock is the original product's.)
    await refreshProductStock(mount, tables.product.toOrig.get(handle) ?? handle);
    const catalog = await shown();
    const product = catalog.productByHandle.get(handle);
    if (!product) return json({ error: "not_found" }, 404);
    return json(product, 200, undefined, NO_STORE);
  }

  // Predictive (typeahead) search: return real matching products so the theme's
  // search dropdown populates as the shopper types.
  if (path === "/search/suggest") {
    const terms = String(query.q ?? "").trim();
    if (!terms) return html('<div class="predictive-search"></div>', 200, undefined, shared);
    const catalog = await shown();
    // AI-rank the matches when a key is set; a slow/failed call (or no key)
    // transparently falls back to the keyword order inside aiRankSearch.
    const results = (await aiRankSearch(catalog, terms)).slice(0, 8);
    return html(predictiveSearchHtml(results, linkMount, terms, locale), 200, undefined, shared);
  }
  // Product recommendations (Shopify's API): power "you may also like" and the
  // bundle widget with real, random products so no collection is required.
  if (path.startsWith("/recommendations/products")) {
    const catalog = await shown();
    // Shopify asks by product_id; the "You may also like" row asks by handle.
    const byHandle = query.handle ? catalog.productByHandle.get(String(query.handle)) : null;
    const excludeId = String(query.product_id ?? (byHandle ? byHandle.id : ""));
    const limit = Math.max(1, Math.min(12, Number(query.limit) || 4));
    // Prefer AI related products when a key is set; otherwise the random pick.
    const recs = (await relatedProducts(catalog, excludeId, limit)).map((p: any) => ({
      id: p.id,
      title: p.title,
      handle: p.handle,
      url: p.url,
      price: p.price,
      compare_at_price: p.compare_at_price ?? null,
      available: p.available !== false,
      vendor: p.vendor ?? "",
      // Image drops stringify to their URL — force strings so the widget never
      // gets "[object Object]" as an <img src>.
      // Raw URLs: the bundle widget applies its own `_300x300` sizing.
      featured_image: p.featured_image ? String(p.featured_image) : null,
      images: Array.isArray(p.images) ? p.images.map((im: any) => String(im)) : [],
      variants: Array.isArray(p.variants)
        ? p.variants.map((v: any) => ({
            id: v.id,
            title: v.title,
            price: v.price,
            available: v.available !== false,
            inventory_quantity: v.inventory_quantity,
          }))
        : [],
    }));
    return json({ products: recs }, 200, undefined, shared);
  }
  if (path.startsWith("/recommendations/")) {
    return html('<div class="predictive-search"></div>', 200, undefined, shared);
  }

  // Account routes are served as a themed page below (the account app embedded
  // inside the theme's own header/footer), not redirected away.

  if (path === "/checkout" || path === "/cart/checkout") {
    // /store/checkout reads the same sf_cart cookie server-side, so we can hand
    // straight over — no interstitial page copying the cart into localStorage.
    if (!lines.length) return redirect(`${linkMount}/cart`);
    // From a language subfolder, the checkout (a page of its own, which reads
    // the cookie) opens in that language: the cookie follows the address.
    if (ctx.prefix && localeCookie(req) !== language) return localeRedirect(language, "/store/checkout");
    return redirect("/store/checkout");
  }

  const fresh = query.fresh === "1";
  const inspect = query.inspect === "1";

  /**
   * Catalogue pages hold nothing specific to a shopper: locale and customer are
   * applied client-side, the cart badge is hydrated from /cart.js, and the only
   * other cart trace was the stock map below listing the cart's variants.
   * Rendering them with an empty cart makes the bytes identical for everyone,
   * which is what lets a shared CDN serve them instead of the origin.
   *
   * Cart, checkout and account genuinely differ per shopper and stay private.
   */
  const shopperSpecific =
    /^\/(cart|checkout|account)(?:[/?#]|$)/i.test(path) || inspect || fresh;
  const cacheable = !shopperSpecific;
  const renderLines = cacheable ? [] : lines;

  /**
   * A product page states how many units are left: the count is baked into the
   * HTML twice, as our __BB_STOCK__ map and as the theme section's own
   * variantStock object. A shared cache therefore hands later shoppers a count
   * that was already wrong when someone bought in the meantime — and with
   * stale-while-revalidate the edge may keep answering with it for far longer
   * than s-maxage suggests (observed in production: a 32-minute-old copy).
   *
   * Stock is the one number a shop cannot show stale, so these pages skip the
   * shared cache and are rendered per request. Every other catalogue page still
   * edge-caches exactly as before.
   */
  const stockSensitive = /^\/products\//i.test(path);
  // Rendering per request is only half the job: the catalog behind the render
  // is itself cached for CACHE_MS, so without this a "fresh" page could still
  // print a two-minute-old count. One indexed query puts this product's stock
  // right before the theme and the injected stock guard read it.
  if (stockSensitive) {
    const stockHandle = productHandleOf(origPath);
    if (stockHandle) await refreshProductStock(mount, stockHandle);
  }

  // Pages rendered inside the theme's own header/footer:
  //  • the account app (so it shares the exact home-page header), and
  //  • the Reviews / Requests / Happy-customers widgets.
  let customPage: { title: string; body: string } | undefined;
  if (path === "/account" || path.startsWith("/account/")) {
    const inner = `${originOf(req)}/store/account${path.slice("/account".length)}`;
    customPage = { title: locale === "ar" ? "حسابي" : "My Account", body: accountFrameBody(inner) };
  } else if (WIDGET_PAGES[path]) {
    const title = (locale === "ar" && WIDGET_PAGES_AR[path]) || WIDGET_PAGES[path];
    customPage = {
      title,
      body: widgetPageBody(widgetSrc(originOf(req), path, linkMount), title),
    };
  } else {
    /*
     * Pages the merchant wrote: /pages/<handle> (0102).
     *
     * Last, so it can never shadow the widgets above -- store_pages refuses
     * their handles too, but the order is what actually guarantees it. A miss
     * returns null and the path falls through to the route it would have
     * taken before the table existed.
     *
     * /policies/<handle> is NOT read here. Settings > Policies owns that URL
     * and theme-render-service serves it, but req.customPage is checked
     * BEFORE the policies branch there -- so a page answering that prefix
     * would silently shadow the text she edits. parsePagePath refuses it.
     */
    const written = await pageForPath(path);
    if (written) customPage = written;
  }

  const res = await renderStorefront({
    themeId,
    mount,
    path,
    query,
    cartLines: renderLines,
    fresh,
    shopName,
    inspect,
    customPage,
    locale,
    language,
    links: ctx.links,
  });
  // Inject the language toggle + Arabic translation, plus a stock guard that
  // caps every quantity stepper to live stock, on every page.
  const stockGuard = await stockGuardScript(mount, origPath, renderLines, language);
  // Product pages only: swap the gallery when the shopper picks a variant.
  const variantGallery = await variantGalleryScript(mount, origPath);
  // The same page in every published language (localized URLs): the language
  // switcher goes there, and the SEO head lists them as hreflang alternates.
  const alts = config.localizedUrls ? languageAlternates(origPath, mount, languages, ctx.handles) : null;
  // Catalogue pages are rendered cart-LESS so they can be shared-cached; re-sync
  // the cart badge from /cart.js so a returning shopper still sees their real
  // item count. Only on the public storefront (the admin preview isn't cached).
  const cartSync = config.edgeCache ? cartCountSyncScript(mount) : "";
  // The account icon is identical for every shopper, so it stays cache-safe.
  // navLinksScript adds Reviews & Requests into the store menu (both cache-safe).
  // Counting the visit: the same figures the Website analytics page shows.
  // A page framed in the dashboard's Pages hub is not a visit: counting it
  // would add a dozen pageviews to the merchant's own figures every time they
  // looked at their own store.
  const previewing = new URL(req.url).searchParams.get("bbpreview") === "1";

  // The popups. The script is the same for every visitor, which keeps the
  // page shareable at the edge; which offer this shopper gets — her own, or
  // the campaign that fits her and this product — is asked for by the
  // browser once the page is open.
  const nudge = previewing ? "" : offerScript(mount);
  // The staff theme preview (/online-store/themes/<id>/preview) is the
  // merchant looking at her own store, not a shopper: never counted either.
  const staffPreview = mount.startsWith("/online-store/");
  const counter = previewing || staffPreview ? "" : analyticsScript(mount);
  // Text this page already shows from a stored Arabic translation is not sent
  // to machine translation. The translator skips anything with Arabic letters
  // on its own; this names the stored Arabic that has none (a title that is
  // only a brand name), and only the entries that are actually on the page.
  //
  // Settings → Languages → machine translation (Translate & Adapt):
  //   fallback (default): stored translations are never sent; the translator
  //     only fills text that has none (theme text, settings and menus the
  //     page shows from a stored translation are named in `keep` too);
  //   on: everything still in the source language is machine-translated;
  //   off: no text is sent anywhere.
  const mode = await machineMode();
  let keepAsIs: string[] = [];
  if (locale === "ar" && mode === "fallback") {
    try {
      keepAsIs = latinArabicStrings(await shown()).filter(
        (s) => res.html.includes(s) || res.html.includes(escHtml(s)),
      );
    } catch {
      keepAsIs = [];
    }
    // Stored theme/settings/menu translations with Latin letters (a brand
    // name kept as written): the translator would otherwise "translate" them.
    for (const t of res.translated ?? []) if (/[A-Za-z]/.test(t)) keepAsIs.push(t.trim());
  }
  const machineOn = machineTranslationAllowed(path) && mode !== "off";
  const inject = `${mountPathScript(linkMount)}${stockGuard}${variantGallery}${localizationScript(linkMount, keepAsIs, machineOn, publishedLanguages(languages).map((l) => l.code), defaultLanguage(languages), { language, alternates: alts, base: config.mount })}${cartSync}${accountLinkScript(linkMount)}${alsoLikeScript(linkMount)}${navLinksScript(linkMount, language)}${nudge}${counter}`;
  const withLoc = res.html.includes("</body>")
    ? res.html.replace(/<\/body>/i, `${inject}</body>`)
    : res.html + inject;
  // Safety net: a linked/object setting printed directly by the theme renders as
  // the literal "[object Object]". A shopper must never see that — strip it.
  const clean = optimizeImages(
    withLoc
      .replace(/\[object Object\]/g, "")
      // Perf: lazy-load + async-decode any image the theme didn't already flag,
      // so image-heavy pages stop blocking on every full-size image up front.
      .replace(/<img (?![^>]*\bloading=)/gi, '<img loading="lazy" decoding="async" '),
  );

  // SEO <head>: canonical, meta description, Open Graph, Twitter cards and
  // JSON-LD, inserted by post-processing the rendered HTML. Skip shopper-specific
  // pages (cart, checkout, account) and any non-200 (e.g. 404) response; guarded
  // so SEO can never break page rendering.
  let finalHtml = clean;
  if (res.status === 200 && !/^\/(cart|checkout|account)(?:[/?#]|$)/i.test(path)) {
    try {
      const seo = await readSeoSettings();
      const seoCatalog = await shown();
      const origin = originOf(req);
      finalHtml = injectSeoHead(clean, {
        origin,
        mount: linkMount,
        path,
        seo,
        catalog: seoCatalog,
        // Localized URLs: the page's own address in its language (a cookie-
        // Arabic visit to a plain address names the /ar/ one), and the others.
        canonical: alts ? `${origin}${urlIn(language, origPath, mount, languages, ctx.handles)}` : undefined,
        alternates: alts ? Object.fromEntries(Object.entries(alts).map(([k, v]) => [k, `${origin}${v}`])) : undefined,
      });
    } catch {
      finalHtml = clean;
    }
  }

  return new Response(finalHtml, {
    status: res.status,
    headers: {
      "Content-Type": HTML,
      // stale-while-revalidate is what makes this fast: the edge always answers
      // immediately and refreshes in the background, so s-maxage governs how
      // stale a page may be, NOT how fast it is served. That makes a short
      // window nearly free — 15s instead of 60s costs no perceived speed and
      // means a price or stock edit reaches shoppers four times sooner.
      //
      // The matching browser max-age lets a prefetched page be reused on click
      // without a revalidation round trip, which is what makes navigation feel
      // instant. It also bounds how long one shopper can hold a stale price.
      "Cache-Control":
        cacheable && !stockSensitive
          ? "public, max-age=15, s-maxage=15, stale-while-revalidate=86400"
          : "private, no-store",
      // The page now differs by the sf_locale cookie (Arabic text is rendered
      // here, not only swapped in the browser), so a shared cache must not
      // hand one language's copy to the other. Varnish already never shares a
      // request that carries cookies; this says so to any other cache too.
      ...(cacheable && !stockSensitive ? { Vary: "Cookie" } : {}),
    },
  });
}

// ---- POST -------------------------------------------------------------------
export async function handleStorefrontPost(
  req: Request,
  config: MountConfig,
): Promise<Response> {
  try {
    return await storefrontPost(req, config);
  } catch (e) {
    return crashPage(e);
  }
}

async function storefrontPost(req: Request, config: MountConfig): Promise<Response> {
  const { mount } = config;
  // Under a language subfolder too (/shop/ar/cart/add): the same endpoints,
  // and the redirects back stay in that language.
  const { ctx, path } = await requestLanguage(req, pathAndQuery(req, mount).path, config);
  const { linkMount } = ctx;

  // On-the-fly translation proxy for the injected Arabic translator. Only
  // for this store's own pages, rate-limited per IP, and text that may be a
  // customer's data (or is too long, or has no words) comes back unchanged
  // without being sent anywhere (lib/translate-guard).
  if (path === "/translate") {
    if (!fromOwnPage(req.headers, req.url, process.env.NEXT_PUBLIC_SITE_URL)) {
      // Hosts only (no text, no address), so a wrongly refused page shows up in the logs.
      console.warn("[translate] refused: origin", req.headers.get("origin") ?? "-", "host", req.headers.get("host") ?? "-", "x-forwarded-host", req.headers.get("x-forwarded-host") ?? "-");
      return json({ ok: false, error: "forbidden" }, 403);
    }
    if (!translateLimiter.take(callerIp(req.headers))) {
      const res = json({ ok: false, error: "too_many_requests" }, 429);
      res.headers.set("Retry-After", String(Math.ceil(TRANSLATE_LIMIT.windowMs / 1000)));
      return res;
    }
    let payload: { q?: unknown } = {};
    try { payload = (await req.json()) as { q?: unknown }; } catch {}
    const q = Array.isArray(payload.q) ? payload.q.filter((s): s is string => typeof s === "string").slice(0, 60) : [];
    // Machine translation switched off in Settings → Languages: nothing is sent.
    // A string Google did not translate is null (the page keeps it, doesn't
    // store it, and asks again in a minute); X-Translate-Failed counts them.
    const result = await translator.respond(q, "ar", await machineMode());
    const res = json(result);
    res.headers.set("X-Translate-Failed", String(result.failed));
    return res;
  }
  // Where the hesitation tracker reports. Fire-and-forget: it is analytics
  // riding on a shopper's page and must never delay or interrupt them.
  if (path === "/nudge/event") {
    let body: Record<string, unknown> = {};
    try {
      body = (await req.json()) as Record<string, unknown>;
    } catch {
      /* a malformed beacon is not worth an error */
    }
    const ALLOWED = ["hesitation", "shown", "dismissed", "claimed", "converted"] as const;
    const type = String(body.type ?? "");
    const visitorId = String(body.vid ?? "");
    if (visitorId && (ALLOWED as readonly string[]).includes(type)) {
      await recordNudgeEvent({
        campaignId: body.cid ? String(body.cid) : null,
        visitorId,
        sessionId: body.sid ? String(body.sid) : null,
        type: type as (typeof ALLOWED)[number],
        trigger: body.trigger ? String(body.trigger) : null,
        path: body.path ? String(body.path) : null,
        dwellMs: body.dwellMs == null ? null : Number(body.dwellMs),
        code: body.code ? String(body.code) : null,
        contact: body.contact ? String(body.contact) : null,
      });
    }
    return json({ ok: true });
  }

  // Theme's native language switcher (Shopify posts here) — set the locale cookie.
  // Also a POST to the shop root carrying form_type=localization: themes (and
  // pages cached before this fix) that send the form to routes.root_url.
  const localizationAtRoot =
    (path === "/" || path === "") &&
    (req.headers.get("content-type") ?? "").includes("form") &&
    String((await req.clone().formData().catch(() => null))?.get("form_type") ?? "") === "localization";
  if (path === "/localization" || localizationAtRoot) {
    const fd = await req.formData().catch(() => null);
    const code = String(fd?.get("locale_code") ?? fd?.get("locale") ?? "").toLowerCase();
    const languages = ctx.languages;
    const loc = publishedCode(code, languages) ?? defaultLanguage(languages);
    const wanted = String(fd?.get("return_to") ?? req.headers.get("referer") ?? `${mount}/`);
    // Only back to a page of this site (security 2.3): an absolute or "//host" address would
    // make this an open redirect to any website. Compared by host, because behind the proxy
    // the request itself may say http while the page said https, and against every name the
    // store is reached by: a theme menu sends no return_to, so the page comes as the
    // browser's Referer (the public address), while the request URL is the proxy's internal one.
    let back = `${mount}/`;
    try {
      const u = new URL(wanted, req.url);
      if (u.host === new URL(req.url).host || isOwnHost(u.host, req.headers, req.url, process.env.NEXT_PUBLIC_SITE_URL)) {
        let pathname = u.pathname;
        try {
          pathname = decodeURIComponent(pathname);
        } catch {
          /* as sent */
        }
        // Localized URLs: the same page's address in the chosen language.
        const moved = config.localizedUrls ? switchLanguagePath(pathname, loc, mount, languages, ctx.handles) : pathname;
        back = `${encodeURI(moved)}${u.search}${u.hash}`;
      }
    } catch {
      /* keep the shop home */
    }
    return localeRedirect(loc, back);
  }

  const lines = readCart(req);

  const ajax = path.endsWith(".js") || path.endsWith(".json");
  const contentType = req.headers.get("content-type") ?? "";

  // Read the body as either JSON or form data.
  let body: Record<string, any> = {};
  let updatesList: string[] = [];
  try {
    if (contentType.includes("application/json")) {
      body = (await req.json()) as Record<string, any>;
    } else {
      const fd = await req.formData();
      for (const [k, v] of fd.entries()) {
        if (k === "updates[]") updatesList.push(String(v));
        else body[k] = typeof v === "string" ? v : String(v);
      }
      if (!updatesList.length) {
        // Shopify also accepts updates[<variant id>]=<qty>
        for (const [k, v] of fd.entries()) {
          const m = k.match(/^updates\[(.+)\]$/);
          if (m) body[`__update_${m[1]}`] = String(v);
        }
      }
    }
  } catch {
    body = {};
  }

  const base = path.replace(/\.(js|json)$/, "");
  let next = lines;

  const catalogFor = async () => getStorefrontCatalog(mount);
  // The cart JSON a theme draws its drawer from, in the shopper's language
  // (stored translations of titles and option values), so the drawer never
  // shows text the page itself shows translated - and never sends it to the
  // in-browser translator. Stock and pricing read the plain catalogue.
  const shownFor = async () => getShownCatalog(mount, ctx.locale, ctx.links);

  if (base === "/cart/add") {
    // Shopify takes either a single {id, quantity} or a multi-line
    // {items:[{id, quantity}, ...]} — a bundle widget posts the latter.
    const multi = Array.isArray(body.items) && body.items.length > 0;
    const requested: CartLine[] = multi
      ? (body.items as any[])
          .map((it) => ({ id: String(it?.id ?? ""), quantity: Number(it?.quantity) || 1 }))
          // A theme that mangles an id sends "null"/"undefined"/"" — never a line.
          .filter((it) => it.id && it.id !== "null" && it.id !== "undefined")
      : (() => {
          const only = String(body.id ?? "");
          return only ? [{ id: only, quantity: Number(body.quantity ?? 1) || 1 }] : [];
        })();
    const id = requested[0]?.id ?? "";

    for (const it of requested) next = addLine(next, it.id, it.quantity);
    let metaCookie = "";
    try {
      metaCookie = recordAdds(req, await catalogFor(), requested);
    } catch {
      /* tracking never fails an add */
    }

    // Only an AJAX reply needs the catalog, because it answers with cart JSON.
    if (ajax) {
      const catalog = await catalogFor();
      next = clampLinesToStock(catalog, next);
      const cookie = cartCookie(next);
      const cart = cartJson(await buildPricedCart(next, await shownFor(), mount));
      const inCart = new Map((cart.items as any[]).map((i) => [String(i.id), i]));
      const added = requested.map((r) => inCart.get(r.id)).filter(Boolean);

      // Nothing asked for actually landed in the cart. Answering 200 here
      // reports a success the cart never took — the theme then shows its
      // "added!" toast over an unchanged cart. Shopify answers 422 in both
      // cases, and themes are written to surface that.
      if (requested.length && !added.length) {
        const unknown = requested.every((r) => !catalog.variantById.get(r.id));
        return json(
          unknown
            ? {
                status: 422,
                message: "Cannot find variant",
                description: "Sorry, that item is no longer available.",
              }
            : { status: 422, message: "Sold out", description: "Sorry, this item is out of stock." },
          422,
          cookie,
        );
      }
      // Shopify replies with the added line for a single add, and {items:[…]}
      // for a multi-line one.
      return json(multi ? { items: added } : (added[0] ?? cart), 200, [cookie, metaCookie]);
    }

    // A plain form post just redirects, so it clamps against a targeted stock
    // read — this is the "Buy it now" path, where building the whole catalog
    // was the wait.
    next = await clampLinesToStockDirect(next);
    const cookie = cartCookie(next);
    // "Buy it now" posts the same product form with checkout=1 — skip the cart
    // page and go straight to checkout. If the line was clamped away (sold out
    // or already at the stock ceiling) fall back to the cart so the shopper
    // sees what actually happened instead of an empty checkout.
    const addedQty = next.find((l) => l.id === id)?.quantity ?? 0;
    if (body.checkout !== undefined && (!id || addedQty > 0)) {
      // Straight to checkout rather than via {mount}/checkout, which only
      // exists to bounce here — that hop cost a full round trip on the path a
      // shopper is most impatient about.
      return redirect("/store/checkout", [cookie, metaCookie]);
    }
    return redirect(`${linkMount}/cart`, [cookie, metaCookie]);
  }

  if (base === "/cart/change") {
    const qty = Number(body.quantity ?? 0) || 0;
    let id = body.id ? String(body.id) : null;
    if (!id && body.line) id = lineIdAt(lines, Number(body.line) || 0);
    if (id) next = setLine(next, id, qty);
    if (ajax) {
      const catalog = await catalogFor();
      next = clampLinesToStock(catalog, next);
      const cookie = cartCookie(next);
      return json(cartJson(await buildPricedCart(next, await shownFor(), mount)), 200, cookie);
    }
    next = await clampLinesToStockDirect(next);
    return redirect(`${linkMount}/cart`, cartCookie(next));
  }

  if (base === "/cart/clear") {
    const cookie = cartCookie([]);
    if (ajax) {
      const catalog = await catalogFor();
      return json(cartJson(await buildPricedCart([], await shownFor(), mount)), 200, cookie);
    }
    return redirect(`${linkMount}/cart`, cookie);
  }

  // /cart/update and the cart page's own form (updates[] + checkout/update button)
  if (base === "/cart/update" || base === "/cart" || base === "") {
    if (updatesList.length) {
      updatesList.forEach((raw, i) => {
        const id = lineIdAt(lines, i + 1);
        if (id) next = setLine(next, id, Number(raw) || 0);
      });
    }
    for (const [k, v] of Object.entries(body)) {
      if (k.startsWith("__update_")) next = setLine(next, k.slice(9), Number(v) || 0);
    }
    if (body.updates && typeof body.updates === "object" && !Array.isArray(body.updates)) {
      for (const [id, v] of Object.entries(body.updates as Record<string, unknown>))
        next = setLine(next, id, Number(v) || 0);
    }
    if (ajax) {
      const catalog = await catalogFor();
      next = clampLinesToStock(catalog, next);
      return json(cartJson(await buildPricedCart(next, await shownFor(), mount)), 200, cartCookie(next));
    }
    next = await clampLinesToStockDirect(next);
    const cookie = cartCookie(next);
    // The cart page's Checkout button — same shortcut as "Buy it now", rather
    // than bouncing through {mount}/checkout.
    if (body.checkout !== undefined) return redirect("/store/checkout", cookie);
    return redirect(`${linkMount}/cart`, cookie);
  }

  // Any other posted form (newsletter, contact, …) — acknowledge and go back.
  return redirect(`${linkMount}${path === "/" ? "/" : path}`);
}
