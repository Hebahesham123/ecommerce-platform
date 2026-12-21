// Translate & Adapt, phase 2: localized URLs (language subfolders and
// translated handles), as Shopify's /<language>/… addresses.
//
// Real modules, no network, no AI: the storefront handler (GET and POST, the
// theme renderer replaced by an echo), localized-urls, localized-handles-server,
// liquid-render (a tiny theme), catalog-locale, catalog-i18n and the sitemap,
// over an in-memory database stub.
//
//   1. prefix routing, and the prefix wins over the cookie
//   2. every old address still answers (200, or the same redirect as before)
//   3. the language switcher (script and POST /localization)
//   4. internal links carry the prefix (routes, catalogue urls, menus, cart, checkout)
//   5. handle rules: validation and uniqueness in the hub
//   6. a changed translated handle → 301; an original handle under /ar/ → 301
//   7. canonical, hreflang and x-default
//   8. sitemap alternates
//   9. an untranslated page under the prefix: default-language text, not a 404
//  10. the migration, robots.txt, the blog
//  11. the theme's language menu (shop.published_locales, request.locale),
//      the toggle's fallback behind an empty selector, links built in the browser
import fs from "fs";
import os from "os";
import path from "path";
import { execSync } from "child_process";
import { createRequire } from "module";
import { fileURLToPath } from "url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..").replace(/^[a-z]:/, (d) => d.toUpperCase());
const SD = fs.mkdtempSync(path.join(os.tmpdir(), "check-localized-urls-"));
const w = (n, src) => { const p = path.join(SD, n); fs.writeFileSync(p, src); return p; };
const require = createRequire(path.join(ROOT, "package.json"));
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8").replace(/\r\n/g, "\n");

let pass = 0, fail = 0;
const ok = (name, cond, extra = "") => {
  if (cond) { pass++; console.log("  ok   " + name); }
  else { fail++; console.log("  FAIL " + name + (extra ? "  -> " + String(extra).slice(0, 400) : "")); }
};
const safeDecode = (s) => { try { return decodeURI(s); } catch { return s.replace(/(%[0-9A-F]{2})+/gi, (m) => { try { return decodeURIComponent(m); } catch { return m; } }); } };
const eq = (name, got, want) => ok(name, JSON.stringify(got) === JSON.stringify(want), `got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);

// ---- an in-memory database: rows per table, filters ignored except by the code that reads them ----
globalThis.__LU = { tables: {}, rendered: [], catalog: null };
const serverOnly = w("server-only.js", "module.exports = {};\n");
const sbStub = w("sb.js", `
function query(name) {
  const b = new Proxy({}, {
    get(_, k) {
      if (k === "then") return (res, rej) => Promise.resolve({ data: JSON.parse(JSON.stringify(globalThis.__LU.tables[name] ?? [])), error: null }).then(res, rej);
      if (k === "maybeSingle" || k === "single") return () => Promise.resolve({ data: (globalThis.__LU.tables[name] ?? [])[0] ?? null, error: null });
      return () => b;
    },
  });
  return b;
}
exports.isSupabaseConfigured = () => true;
exports.getServerSupabase = () => ({ from: (t) => query(t), rpc: () => query("rpc") });
`);
// The theme renderer: records what it was asked and answers a page with the
// theme's own canonical (which the handler replaces) and a link to check.
const trsStub = w("trs.js", `
exports.getStorefrontCatalog = async () => globalThis.__LU.catalog;
exports.getShownCatalog = async () => globalThis.__LU.catalog;
exports.renderStorefront = async (req) => {
  globalThis.__LU.rendered.push(req);
  const known = req.path === "/" || /^\\/(collections|search|cart|policies|pages|blogs)/.test(req.path) || (req.path.startsWith("/products/") && (globalThis.__LU.catalog.productByHandle.has(decodeURIComponent(req.path.slice(10))) || Boolean(req.links && req.links.tables.product.toOrig.has(decodeURIComponent(req.path.slice(10))))));
  return { status: known ? 200 : 404, html: '<!doctype html><html><head><title>T</title><link rel="canonical" href="https://theme.example/own"><link rel="alternate" hreflang="fr" href="https://theme.example/fr"></head><body>' + req.language + '</body></html>' };
};
`);
const redirStub = w("redir.js", `exports.redirectedHandle = async (h) => (globalThis.__LU.oldHandles ?? {})[h] ?? null;`);
const noop = w("noop.js", `
exports.sendServerEvent = async () => {}; exports.trackShopper = async () => {}; exports.recordNudgeEvent = async () => {};
exports.offerScript = () => ""; exports.analyticsScript = () => "";
exports.readSeoSettings = async () => ({});
exports.refreshProductStock = async () => {}; exports.loadVariantGalleries = async () => new Map();
`);
const jiti = require("jiti")(path.join(ROOT, "package.json"), {
  alias: {
    "@/lib/supabase/server": sbStub,
    "@/lib/theme-render-service": trsStub,
    "@/lib/product-redirects": redirStub,
    "@/lib/meta-events": noop,
    "@/lib/shopper-tracking": noop,
    "@/lib/nudge-service": noop,
    "@/": path.join(ROOT, "src") + "/",
    "server-only": serverOnly,
  },
  interopDefault: true,
  cache: false,
  requireCache: true,
});
process.env.NEXT_PUBLIC_SITE_URL = "https://store.example";
const U = jiti(path.join(ROOT, "src/lib/localized-urls.ts"));
const LH = jiti(path.join(ROOT, "src/lib/localized-handles-server.ts"));
const H = jiti(path.join(ROOT, "src/lib/storefront-handler.ts"));
const CART = jiti(path.join(ROOT, "src/lib/storefront-cart.ts"));
const CL = jiti(path.join(ROOT, "src/lib/catalog-locale.ts"));
const L = jiti(path.join(ROOT, "src/lib/liquid-render.ts"));
const C = jiti(path.join(ROOT, "src/lib/catalog-i18n.ts"));
const SE = jiti(path.join(ROOT, "src/lib/sitemap-entries.ts"));

// ---- fixtures ----------------------------------------------------------------------------
const AR_BAG = "حقيبة-الورد";
const AR_BAG_OLD = "حقيبة-وردية";
const AR_BAGS = "حقائب";
const LANGS = [
  { code: "en", is_default: true, published: true, position: 0 },
  { code: "ar", is_default: false, published: true, position: 1 },
  { code: "fr", is_default: false, published: false, position: 2 },
];
const T = globalThis.__LU.tables;
T.store_locales = LANGS;
T.products = [{ id: "p1", handle: "rose-bag" }, { id: "p2", handle: "lily-bag" }];
T.collections = [{ id: "c1", handle: "bags" }];
T.blog_posts = [{ id: "b1", slug: "hello" }];
const tr = (type, id, locale, value) => ({ locale, value, source_id: `${type}:${id}`, translation_sources: { resource_type: type, resource_id: id, field: "handle", removed_at: null } });
T.content_translations = [tr("product", "p1", "ar", AR_BAG), tr("collection", "c1", "ar", AR_BAGS), tr("blog_post", "b1", "ar", "مرحبا")];
T.localized_handle_redirects = [{ resource_type: "product", locale: "ar", from_handle: AR_BAG_OLD, resource_id: "p1" }];

const variant = (id, pid) => ({ id, product_id: pid, title: "Default Title", price: 10000, available: true, inventory_management: null, inventory_quantity: 5, url: `/shop/products/${pid === "p1" ? "rose-bag" : "lily-bag"}?variant=${id}` });
const product = (id, handle, title) => ({ id, handle, title, url: `/shop/products/${handle}`, price: 10000, available: true, variants: [variant(`v-${id}`, id)], collections: [{ handle: "bags", url: "/shop/collections/bags" }], images: [], featured_image: null, options: [], tags: [], description: "" });
const P1 = product("p1", "rose-bag", "Rose Bag");
const P2 = product("p2", "lily-bag", "Lily Bag");
const C1 = { id: "c1", handle: "bags", title: "Bags", url: "/shop/collections/bags", products: [P1, P2], all_products_count: 2, products_count: 2 };
globalThis.__LU.catalog = {
  shop: { name: "Nile Goods", currency: "EGP" },
  products: [P1, P2],
  collections: [C1],
  menus: [{ handle: "main-menu", title: "Main", items: [{ title: "Bags", url: "/collections/bags", items: [] }, { title: "Rose", url: "/products/rose-bag", items: [] }] }],
  productByHandle: new Map([["rose-bag", P1], ["lily-bag", P2]]),
  collectionByHandle: new Map([["bags", C1]]),
  variantById: new Map([[P1.variants[0].id, { product: P1, variant: P1.variants[0] }], [P2.variants[0].id, { product: P2, variant: P2.variants[0] }]]),
  hiddenCount: 0,
};
const CONFIG = { themeId: "t1", mount: "/shop", localizedUrls: true };

const get = async (p, cookie = "") => {
  globalThis.__LU.rendered = [];
  const res = await H.handleStorefrontGet(new Request(`https://store.example${encodeURI(p)}`, { headers: cookie ? { cookie } : {} }), CONFIG);
  const body = res.status === 200 && (res.headers.get("content-type") ?? "").includes("html") ? await res.text() : "";
  return { status: res.status, location: res.headers.get("location") ? decodeURI(res.headers.get("location")) : null, setCookie: res.headers.get("set-cookie") ?? "", body, rendered: globalThis.__LU.rendered[0] ?? null, ctype: res.headers.get("content-type") ?? "" };
};
const post = async (p, form, cookie = "") => {
  const body = new URLSearchParams(form);
  const res = await H.handleStorefrontPost(new Request(`https://store.example${encodeURI(p)}`, { method: "POST", body, headers: { "content-type": "application/x-www-form-urlencoded", ...(cookie ? { cookie } : {}) } }), CONFIG);
  return { status: res.status, location: res.headers.get("location") ? decodeURI(res.headers.get("location")) : null, setCookie: res.headers.get("set-cookie") ?? "" };
};
const cartCookie = `sf_cart=${CART.serializeCart([{ id: P1.variants[0].id, quantity: 1 }])}`;

// =============================================================================
console.log("\n1. Prefix routing, and the prefix wins over the cookie\n");
{
  const R = (p, c) => U.resolveLanguage(p, c, LANGS, true);
  eq("/ar/products/x: Arabic, the rest routed", R("/ar/products/x", ""), { language: "ar", prefix: "ar", path: "/products/x" });
  eq("/ar/products/x with the cookie on English: still Arabic", R("/ar/products/x", "en").language, "ar");
  eq("no prefix, cookie Arabic: Arabic (as before)", R("/products/x", "ar"), { language: "ar", prefix: null, path: "/products/x" });
  eq("no prefix, no cookie: the default language", R("/products/x", "").language, "en");
  eq("an unpublished language's code is not a prefix", R("/fr/products/x", "").prefix, null);
  eq("/ar alone is the Arabic home", R("/ar", "").path, "/");
  eq("localized URLs off (the theme preview): never a prefix", U.resolveLanguage("/ar/products/x", "en", LANGS, false).prefix, null);

  const a = await get(`/shop/ar/products/${AR_BAG}`, "sf_locale=en");
  ok("GET /shop/ar/products/<arabic handle> with an English cookie: 200 in Arabic", a.status === 200 && a.rendered?.language === "ar" && a.rendered?.locale === "ar", JSON.stringify({ s: a.status, l: a.rendered?.language }));
  ok("…rendered as the original product, its links under /shop/ar", a.rendered?.path === "/products/rose-bag" || a.rendered?.path === `/products/${AR_BAG}`, a.rendered?.path);
  ok("…links mount is /shop/ar", a.rendered?.links?.mount === "/shop/ar", JSON.stringify(a.rendered?.links?.mount));
  ok("…the prefix sets no cookie (the address is the language)", !/sf_locale/.test(a.setCookie), a.setCookie);
  const b = await get("/shop/products/rose-bag", "sf_locale=ar");
  ok("GET /shop/products/rose-bag with an Arabic cookie: 200 in Arabic, no redirect (as before)", b.status === 200 && b.rendered?.language === "ar", JSON.stringify({ s: b.status, l: b.rendered?.language }));
  const c = await get("/shop/products/rose-bag");
  ok("GET /shop/products/rose-bag, no cookie: 200 in the default language", c.status === 200 && c.rendered?.language === "en" && c.rendered?.links?.mount === "/shop");
}

// =============================================================================
console.log("\n2. Every old address still answers\n");
{
  for (const p of ["/shop", "/shop/", "/shop/products/rose-bag", "/shop/collections/bags", "/shop/collections/all", "/shop/search?q=bag", "/shop/policies/refund-policy", "/shop/cart"]) {
    const r = await get(p);
    ok(`GET ${p}: 200`, r.status === 200, r.status + " " + r.location);
  }
  const en = await get("/shop/en/products/rose-bag");
  ok("GET /shop/en/products/rose-bag (the default language's code): the old 303 that sets the cookie, to /shop/products/rose-bag", en.status === 303 && en.location === "/shop/products/rose-bag" && /sf_locale=en/.test(en.setCookie), JSON.stringify(en));
  T.localized_handle_redirects = [{ resource_type: "product", locale: "ar", from_handle: AR_BAG_OLD, resource_id: "p1" }];
  globalThis.__LU.oldHandles = { "old-rose": "rose-bag" };
  const old = await get("/shop/products/old-rose");
  ok("a renamed product's old address (0073): still a 301 to the new one", old.status === 301 && old.location === "/shop/products/rose-bag", JSON.stringify(old));
  const oldAr = await get("/shop/ar/products/old-rose");
  ok("…and under /shop/ar, a 301 to the Arabic address", oldAr.status === 301 && oldAr.location === `/shop/ar/products/${AR_BAG}`, JSON.stringify(oldAr));
  globalThis.__LU.oldHandles = { "odd-old": "a#b&c" };
  const odd = await H.handleStorefrontGet(new Request("https://store.example/shop/products/odd-old?x=1"), CONFIG);
  ok("…the new handle is encoded as one path segment (a # or & in it never cuts the address)", odd.status === 301 && odd.headers.get("location") === "/shop/products/a%23b%26c?x=1", odd.headers.get("location"));
  globalThis.__LU.oldHandles = { "old-rose": "rose-bag" };
  const fr = await get("/shop/fr/products/rose-bag");
  ok("an unpublished language's folder is not a language: routed as before (the theme's 404)", fr.status === 404 && fr.rendered?.path === "/fr/products/rose-bag", JSON.stringify({ s: fr.status, p: fr.rendered?.path }));
  const js = await get("/shop/ar/cart.js");
  ok("the cart's JSON answers under /shop/ar", js.status === 200 && /json/.test(js.ctype), js.status + " " + js.ctype);
  const checkout = await get("/shop/ar/checkout", `${cartCookie}; sf_locale=en`);
  ok("checkout from /shop/ar: the cookie follows the address, then /store/checkout", checkout.status === 303 && checkout.location === "/store/checkout" && /sf_locale=ar/.test(checkout.setCookie), JSON.stringify(checkout));
  const checkoutSame = await get("/shop/ar/checkout", `${cartCookie}; sf_locale=ar`);
  ok("…with the cookie already Arabic: straight to /store/checkout", checkoutSame.status === 303 && checkoutSame.location === "/store/checkout" && !checkoutSame.setCookie.includes("sf_locale"), JSON.stringify(checkoutSame));
  const emptyCart = await get("/shop/ar/checkout");
  ok("…an empty cart goes back to the cart in Arabic", emptyCart.status === 303 && emptyCart.location === "/shop/ar/cart", JSON.stringify(emptyCart));
  const cartAdd = await post("/shop/ar/cart/add", { id: P1.variants[0].id, quantity: "1" });
  ok("POST /shop/ar/cart/add: back to /shop/ar/cart", cartAdd.status === 303 && cartAdd.location === "/shop/ar/cart", JSON.stringify(cartAdd));
  const route = read("src/app/shop/[[...slug]]/route.ts");
  ok("the public /shop route turns localized URLs on; the admin preview does not", /localizedUrls:\s*true/.test(route) && !/localizedUrls/.test(read("src/app/(admin)/online-store/themes/[id]/preview/[[...path]]/route.ts").replace(/\/\/.*$/gm, "")), "route config");
}

// =============================================================================
console.log("\n3. The language switcher\n");
{
  const r = await get("/shop/products/rose-bag?variant=1");
  const alt = (r.body.match(/ALT=(\{[^}]*\})/) || [])[1];
  ok("the page carries the same page's address in every language", alt && JSON.parse(alt).ar === `/shop/ar/products/${AR_BAG}` && JSON.parse(alt).en === "/shop/products/rose-bag", alt ?? r.body.slice(-1500));
  ok("…the switcher goes there with the query string and sets the cookie", /location\.href=ALT\[l\]\+location\.search\+location\.hash/.test(r.body.replace(/\s+/g, "")) || /ALT\[l\]\s*\+\s*location\.search/.test(r.body), "script");
  ok("…and still writes sf_locale", /sf_locale=/.test(r.body));
  const toAr = await post("/shop/localization", { locale_code: "ar", return_to: "/shop/products/rose-bag?variant=1" });
  ok("POST /localization to Arabic: 303 to /shop/ar/products/<arabic>?variant=1, cookie set", toAr.status === 303 && toAr.location === `/shop/ar/products/${AR_BAG}?variant=1` && /sf_locale=ar/.test(toAr.setCookie), JSON.stringify(toAr));
  const toEn = await post("/shop/ar/localization", { locale_code: "en", return_to: `/shop/ar/products/${AR_BAG}` });
  ok("POST /localization back to English: /shop/products/rose-bag, cookie set", toEn.status === 303 && toEn.location === "/shop/products/rose-bag" && /sf_locale=en/.test(toEn.setCookie), JSON.stringify(toEn));
  const away = await post("/shop/localization", { locale_code: "ar", return_to: "https://evil.example/x" });
  ok("…never to another site", away.status === 303 && !/evil/.test(away.location ?? ""), JSON.stringify(away));
  eq("switchLanguagePath keeps a collection's product path", U.switchLanguagePath("/shop/collections/bags/products/rose-bag", "ar", "/shop", LANGS, await LH.readLocalizedHandles()), `/shop/ar/collections/${AR_BAGS}/products/${AR_BAG}`);
}

// =============================================================================
console.log("\n4. Internal links carry the prefix\n");
{
  LH.forgetLocalizedHandles();
  const h = await LH.readLocalizedHandles();
  const t = U.tablesFor(h, "ar");
  const cat = CL.relinkCatalog(globalThis.__LU.catalog, "/shop", "/shop/ar", t, "ar:test");
  eq("catalogue urls: /shop/ar with the Arabic handle", [cat.productByHandle.get("rose-bag")?.url, cat.collectionByHandle.get("bags")?.url], [`/shop/ar/products/${AR_BAG}`, `/shop/ar/collections/${AR_BAGS}`]);
  ok("…the Arabic handle finds the product too, and the stock is the original's (live)", cat.productByHandle.get(AR_BAG)?.id === "p1" && (P1.variants[0].inventory_quantity = 4, cat.productByHandle.get(AR_BAG).variants[0].inventory_quantity === 4));
  eq("…a product with no Arabic handle: its original handle under /shop/ar", cat.productByHandle.get("lily-bag")?.url, "/shop/ar/products/lily-bag");
  const files = {
    "layout/theme.liquid": "<html><head><title>{{ page_title }}</title></head><body>{{ content_for_layout }}</body></html>",
    "templates/index.liquid": [
      "<a id=root href=\"{{ routes.root_url }}\">h</a>",
      "<a id=search href=\"{{ routes.search_url }}\">s</a>",
      "<a id=cart href=\"{{ routes.cart_url }}\">c</a>",
      "<a id=all href=\"{{ routes.all_products_collection_url }}\">a</a>",
      "{% for p in collections.bags.products %}<a class=card href=\"{{ p.url }}\">{{ p.title }}</a>{% endfor %}",
      "{% for l in linklists.main-menu.links %}<a class=menu href=\"{{ l.url }}\">{{ l.title }}</a>{% endfor %}",
      "<a id=hard href=\"/shop/products/rose-bag\">x</a>",
      "<a id=policy href=\"/shop/policies/refund-policy\">p</a>",
      "<a id=checkout href=\"/shop/checkout\">k</a>",
      "<a id=crumb href=\"{{ 'bags' | url_for_type: 'collection' }}\">b</a>",
    ].join("\n"),
  };
  const html = await L.renderThemePage({ files, assetBase: "/a/", mount: "/shop/ar", baseMount: "/shop", localizePath: (p) => U.localizePath(p, t), catalog: cat, route: { type: "index", path: "/", query: {}, page: 1 }, language: "ar", locale: "ar", languages: LANGS });
  const href = (id) => decodeURI((html.match(new RegExp(`id=["']?${id}["']? href="([^"]*)"`)) || [])[1] ?? "");
  ok("routes.root_url / search_url / cart_url", /^\/shop\/ar\/?$/.test(href("root")) && href("search") === "/shop/ar/search" && href("cart") === "/shop/ar/cart", [href("root"), href("search"), href("cart")].join(" "));
  ok("routes.all_products_collection_url", href("all") === "/shop/ar/collections/all", href("all"));
  const cards = [...html.matchAll(/class=card href="([^"]*)"/g)].map((m) => decodeURI(m[1]));
  eq("product cards", cards, [`/shop/ar/products/${AR_BAG}`, "/shop/ar/products/lily-bag"]);
  const menu = [...html.matchAll(/class=menu href="([^"]*)"/g)].map((m) => decodeURI(m[1]));
  eq("menu links (stored without the mount): the Arabic addresses", menu, [`/shop/ar/collections/${AR_BAGS}`, `/shop/ar/products/${AR_BAG}`]);
  eq("a hard-coded /shop link in the theme, a policy link, the checkout link", [href("hard"), href("policy"), href("checkout")], [`/shop/ar/products/${AR_BAG}`, "/shop/ar/policies/refund-policy", "/shop/ar/checkout"]);
  const en = await L.renderThemePage({ files, assetBase: "/a/", mount: "/shop", catalog: globalThis.__LU.catalog, route: { type: "index", path: "/", query: {}, page: 1 }, language: "en", locale: "en", languages: LANGS });
  ok("the default language's page: every link exactly as before (/shop/…)", /id=root href="\/shop\/?"/.test(en) && /id=hard href="\/shop\/products\/rose-bag"/.test(en) && /class=card href="\/shop\/products\/rose-bag"/.test(en), en.slice(0, 600));
  const handler = read("src/lib/storefront-handler.ts");
  ok("predictive search, the account link, also-like and nav scripts use the language's mount", /predictiveSearchHtml\(results, linkMount/.test(handler) && /navLinksScript\(linkMount/.test(handler), "handler wiring");
  const chrome = read("src/app/store/store-chrome.tsx");
  ok("the React store's Home and search links go to the shop in the language shown", /shopRoots\[lang\]/.test(chrome) && /\$\{shopRoot\}\/search/.test(chrome));
}

// =============================================================================
console.log("\n5. Handle rules\n");
{
  eq("valid: lowercase Latin, Arabic letters, digits, hyphens", ["rose-bag", AR_BAG, "bag-2", "حقيبة2"].map(U.handleProblem), [null, null, null, null]);
  eq("refused, each with its reason", ["", "Rose-Bag", "rose bag", "rose_bag", "rose--bag", "-rose", "حَقيبة", "x".repeat(121)].map(U.handleProblem), ["empty", "uppercase", "spaces", "characters", "hyphens", "hyphens", "characters", "too_long"]);
  eq("slugify from a translated title", [U.slugifyHandle("حقيبة الورد الناعمة"), U.slugifyHandle("  Rose Bag — 2 "), U.slugifyHandle("حَقِيبَة")], ["حقيبة-الورد-الناعمة", "rose-bag-2", "حقيبة"]);
  const h = await LH.readLocalizedHandles();
  const tbl = U.tableFor(h, "product", "ar");
  ok("unique per type and language: another item's Arabic handle is taken", U.handleTaken(AR_BAG, "lily-bag", tbl, ["rose-bag", "lily-bag"]));
  ok("…another item's original handle is taken too", U.handleTaken("rose-bag", "lily-bag", tbl, ["rose-bag", "lily-bag"]));
  ok("…its own handle is free (saving it again)", !U.handleTaken(AR_BAG, "rose-bag", tbl, ["rose-bag", "lily-bag"]));
  ok("…a collection may share a product's handle (another type)", !U.handleTaken(AR_BAG, "bags", U.tableFor(h, "collection", "ar"), ["bags"]));

  const repo = memRepo();
  const e = { id: "p1", handle: "rose-bag", label: "Rose Bag", fields: C.productFields({ handle: "rose-bag", title: "Rose Bag" }) };
  const save = (v, free = true) => C.saveEntryTranslations(repo, "product", e, "ar", { handle: v }, "admin", new Date(), (x) => x, { handleFree: async () => free });
  ok("saving 'Rose Bag': refused (spaces, capitals)", /handle_(spaces|uppercase)/.test((await save("Rose Bag")).rejected[0]?.reason ?? ""));
  eq("saving 'rose bag': refused, spaces", (await save("rose bag")).rejected, [{ field: "handle", reason: "handle_spaces" }]);
  eq("saving a taken handle: refused, taken", (await save("lily", false)).rejected, [{ field: "handle", reason: "handle_taken" }]);
  const s1 = await save(AR_BAG);
  ok("saving a valid one: saved, reviewed, not in the translation memory", s1.saved.includes("handle") && [...repo.trs.values()].some((x) => x.value === AR_BAG && x.status === "reviewed") && ![...repo.memory.values()].some((m) => m.value === AR_BAG));
  const s2 = await save(AR_BAG_OLD);
  eq("changing it: the old handle is reported to keep as a redirect", s2.movedHandle, AR_BAG);
  const page = read("src/app/(admin)/online-store/translate/page.tsx");
  const msgs = ["rejected_handle_taken", "rejected_handle_spaces", "rejected_handle_uppercase", "rejected_handle_characters", "rejected_handle_hyphens", "rejected_handle_too_long"];
  ok("the hub explains each refusal in Arabic", msgs.every((m) => page.includes(m)), msgs.filter((m) => !page.includes(m)).join(","));
  const AR = jiti(path.join(ROOT, "src/lib/ai-copy-rules.ts"));
  const block = page.slice(page.indexOf("rejected_handle_taken"), page.indexOf("\n", page.indexOf("rejected_handle_too_long")));
  const arTexts = [...block.matchAll(/"([^"]*[؀-ۿ][^"]*)"/g)].map((m) => m[1]);
  ok("…gender-neutral", arTexts.length >= 6 && arTexts.every((t) => !AR.arabicGenderedSentence(t) && !AR.arabicGenderedCommand(t)), JSON.stringify(arTexts));

  // Auto-translate: a handle only from the translated title, only when empty, never changed.
  const repo2 = memRepo();
  const e2 = { id: "p2", handle: "lily-bag", label: "Lily Bag", fields: C.productFields({ handle: "lily-bag", title: "Lily Bag" }) };
  const sent = [];
  const ai = async (req) => { const texts = JSON.parse(req.prompt.match(/\[[\s\S]*\]$/)[0]); sent.push(...texts); return JSON.stringify(texts.map(() => "حقيبة الزنبق")); };
  const r = await C.autoTranslateEntries(repo2, ai, "product", [e2], "ar", { from: "en", capLeft: 10, who: "auto", now: new Date(), handleFree: async () => true });
  const hv = [...repo2.trs.values()].find((x) => x.value === "حقيبة-الزنبق");
  ok("auto-translate suggests the handle from the translated title (slugified), as a machine translation", hv && hv.status === "machine" && r.handles === 1, JSON.stringify([...repo2.trs.values()]));
  ok("…the handle itself is never sent to the AI (only the title was)", sent.length > 0 && !sent.includes("lily-bag") && sent.includes("Lily Bag"), JSON.stringify(sent));
  const repo3 = memRepo();
  await C.saveEntryTranslations(repo3, "product", e2, "ar", { handle: "زنبق" }, "admin", new Date(), (x) => x, { handleFree: async () => true });
  await C.autoTranslateEntries(repo3, ai, "product", [e2], "ar", { from: "en", capLeft: 10, who: "auto", now: new Date(), handleFree: async () => true });
  ok("…an existing handle is never changed by auto-translate", [...repo3.trs.values()].some((x) => x.value === "زنبق") && ![...repo3.trs.values()].some((x) => x.value === "حقيبة-الزنبق"));
  const repo4 = memRepo();
  await C.autoTranslateEntries(repo4, ai, "product", [e2], "ar", { from: "en", capLeft: 10, who: "auto", now: new Date(), handleFree: async () => false });
  ok("…a suggestion another item already uses is not written", ![...repo4.trs.values()].some((x) => x.value === "حقيبة-الزنبق"));
}

// =============================================================================
console.log("\n6. A changed handle, and an original handle under /ar/ → 301\n");
{
  LH.forgetLocalizedHandles();
  const en = await get("/shop/ar/products/rose-bag");
  ok("/shop/ar/products/rose-bag (the English handle) → 301 to the Arabic handle", en.status === 301 && en.location === `/shop/ar/products/${AR_BAG}`, JSON.stringify(en));
  const moved = await get(`/shop/ar/products/${AR_BAG_OLD}?x=1`);
  ok("a changed Arabic handle → 301 to the current one, query kept", moved.status === 301 && moved.location === `/shop/ar/products/${AR_BAG}?x=1`, JSON.stringify(moved));
  const coll = await get("/shop/ar/collections/bags/products/rose-bag");
  ok("a collection's product path: both handles moved in one 301", coll.status === 301 && coll.location === `/shop/ar/collections/${AR_BAGS}/products/${AR_BAG}`, JSON.stringify(coll));
  ok("the Location header is encoded (ASCII), the address decodes to the Arabic handle", /%D8/.test((await H.handleStorefrontGet(new Request("https://store.example/shop/ar/products/rose-bag"), CONFIG)).headers.get("location") ?? ""));
  const mig = read("supabase/migrations/0100_localized_handle_redirects.sql");
  const acts = read("src/app/(admin)/online-store/translate/catalog-actions.ts");
  ok("the hub keeps the old handle (0100) when a translated handle changes or is cleared", /keepOldHandle\(/.test(acts) && /localized_handle_redirects/.test(read("src/lib/localized-handles-server.ts")) && /create table if not exists public\.localized_handle_redirects/i.test(mig));
  const h = await LH.readLocalizedHandles();
  eq("the redirect table feeds the 'moved' map", U.tableFor(h, "product", "ar").moved.get(AR_BAG_OLD), "rose-bag");
}

// =============================================================================
console.log("\n7. Canonical, hreflang and x-default\n");
{
  const r = await get(`/shop/ar/products/${AR_BAG}`);
  const head = safeDecode(r.body);
  ok("canonical: the page in its own language", head.includes(`<link rel="canonical" href="https://store.example/shop/ar/products/${AR_BAG}">`), head.slice(0, 900));
  ok("hreflang en, ar and x-default (the default language's address)", head.includes('hreflang="en" href="https://store.example/shop/products/rose-bag"') && head.includes(`hreflang="ar" href="https://store.example/shop/ar/products/${AR_BAG}"`) && head.includes('hreflang="x-default" href="https://store.example/shop/products/rose-bag"'));
  ok("the theme's own canonical and hreflang are replaced, not doubled", !head.includes("theme.example"));
  ok("no hreflang for an unpublished language", !/hreflang="fr"/.test(head));
  const e = await get("/shop/products/rose-bag");
  ok("the English page: canonical to itself", safeDecode(e.body).includes('<link rel="canonical" href="https://store.example/shop/products/rose-bag">'));
  eq("alternates() for the home page: no trailing slash (Next answers /shop/ with a 308)", U.alternates("/", "/shop", LANGS, null), { en: "/shop", ar: "/shop/ar", "x-default": "/shop" });
}

// =============================================================================
console.log("\n8. Sitemap alternates\n");
{
  const h = await LH.readLocalizedHandles();
  const entries = SE.sitemapEntries({ base: "https://store.example", mount: "/shop", now: new Date(0), catalog: { products: [{ handle: "rose-bag", url: "/shop/products/rose-bag" }, { handle: "lily-bag", url: "/shop/products/lily-bag" }], collections: [{ handle: "bags", url: "/shop/collections/bags" }] }, policies: ["refund-policy"], posts: [{ slug: "hello" }], languages: LANGS, handles: h });
  const urls = entries.map((e) => decodeURI(e.url));
  ok("every page in every language", ["https://store.example/shop", "https://store.example/shop/ar", "https://store.example/shop/products/rose-bag", `https://store.example/shop/ar/products/${AR_BAG}`, "https://store.example/shop/ar/products/lily-bag", `https://store.example/shop/ar/collections/${AR_BAGS}`, "https://store.example/shop/ar/policies/refund-policy", "https://store.example/store/ar/blog/مرحبا", "https://store.example/store/blog/hello"].every((u) => urls.includes(u)), JSON.stringify(urls));
  const rose = entries.find((e) => e.url === "https://store.example/shop/products/rose-bag");
  eq("each lists the others (xhtml:link) with x-default", rose?.alternates?.languages, { en: "https://store.example/shop/products/rose-bag", ar: `https://store.example/shop/ar/products/${AR_BAG}`, "x-default": "https://store.example/shop/products/rose-bag" });
  ok("no unpublished language", !urls.some((u) => u.includes("/fr/")));
  const one = SE.sitemapEntries({ base: "https://store.example", mount: "/shop", now: new Date(0), catalog: { products: [{ handle: "rose-bag", url: "/shop/products/rose-bag" }], collections: [] }, languages: [LANGS[0]] });
  ok("a store with one language: the sitemap as before, no alternates", one.every((e) => !e.alternates) && one.map((e) => e.url).join() === "https://store.example/shop,https://store.example/shop/products/rose-bag,https://store.example/shop/reviews,https://store.example/shop/happy-customers", JSON.stringify(one.map((e) => e.url)));
}

// =============================================================================
console.log("\n9. An untranslated page under the prefix\n");
{
  const r = await get("/shop/ar/products/lily-bag");
  ok("a product with no Arabic handle or text: 200 under /shop/ar, never a 404 or a redirect", r.status === 200 && r.rendered?.path === "/products/lily-bag" && r.rendered?.language === "ar", JSON.stringify({ s: r.status, p: r.rendered?.path }));
  const pol = await get("/shop/ar/policies/refund-policy");
  ok("a policy under /shop/ar: 200", pol.status === 200 && pol.rendered?.path === "/policies/refund-policy");
  const search = await get("/shop/ar/search?q=bag");
  ok("search under /shop/ar: 200", search.status === 200 && search.rendered?.path === "/search");
  const home = await get("/shop/ar");
  ok("the Arabic home: 200", home.status === 200 && home.rendered?.path === "/");
  const cat = CL.relinkCatalog(globalThis.__LU.catalog, "/shop", "/shop/ar", U.tablesFor(await LH.readLocalizedHandles(), "ar"), "ar:test2");
  ok("the catalogue finds it by its original handle under /shop/ar (shown in the default language's text)", cat.productByHandle.get("lily-bag")?.title === "Lily Bag");
}

// =============================================================================
console.log("\n10. The migration, robots.txt, the blog\n");
{
  const mig = read("supabase/migrations/0100_localized_handle_redirects.sql");
  ok("0100: its own numbered file, applied before merging, in a transaction", /APPLY ON THE SERVER BEFORE MERGING/.test(mig) && /^begin;/m.test(mig) && /^commit;/m.test(mig));
  ok("…primary key (type, language, old handle); RLS on; only the service role", /primary key \(resource_type, locale, from_handle\)/i.test(mig) && /enable row level security/i.test(mig) && /revoke all on table public\.localized_handle_redirects from public, anon, authenticated/i.test(mig));
  ok("without 0100 the storefront reads no redirects and carries on", /0100 not applied/.test(read("src/lib/localized-handles-server.ts")));
  let robotsSame = false;
  try { execSync("git diff --quiet 12bd2cd -- src/app/robots.ts", { cwd: ROOT, stdio: "ignore" }); robotsSame = true; } catch { robotsSame = false; }
  const robots = fs.existsSync(path.join(ROOT, "src/app/robots.ts")) ? read("src/app/robots.ts") : "";
  ok("robots.txt unchanged and nothing blocks a language folder", robotsSame && !/\/shop\/ar|\/shop\/\[a-z/.test(robots));
  eq("blog addresses", [U.blogPath(null, null), U.blogPath(null, "hello"), U.blogPath("ar", "مرحبا")], ["/store/blog", "/store/blog/hello", "/store/ar/blog/مرحبا"]);
  const views = read("src/app/store/blog/blog-views.tsx");
  ok("the Arabic blog: the original slug under /store/ar/blog 301s to the Arabic one; an unpublished or default code is a 404", /permanentRedirect\(/.test(views) && /notFound\(\)/.test(views));
  ok("the blog pages exist under /store/[lang]/blog", fs.existsSync(path.join(ROOT, "src/app/store/[lang]/blog/page.tsx")) && fs.existsSync(path.join(ROOT, "src/app/store/[lang]/blog/[slug]/page.tsx")));
}

// =============================================================================
console.log("\n11. The theme's language menu (shop.published_locales), its fallback, and links built in the browser\n");
{
  LH.forgetLocalizedHandles();
  const h = await LH.readLocalizedHandles();
  // A Shopify-style header: the menu loops over shop.published_locales inside {% form 'localization' %}.
  const files = {
    "layout/theme.liquid": "<html><head><title>{{ page_title }}</title></head><body>{{ content_for_layout }}</body></html>",
    "templates/index.liquid": [
      "{%- form 'localization', class: 'lang-form' -%}<button type=\"button\" id=\"lang-btn\"><span id=label>{{ request.locale.iso_code | upcase | truncate: 2, '' }}</span></button>",
      "<div id=menu>{%- for locale in shop.published_locales -%}<button type=\"submit\" name=\"locale_code\" value=\"{{ locale.iso_code }}\" lang=\"{{ locale.iso_code }}\">{{ locale.endonym_name }}</button>{%- endfor -%}</div>{%- endform -%}",
      "[PL:{% for l in shop.published_locales %}{{ l.iso_code }}|{{ l.name }}|{{ l.endonym_name }}|{{ l.primary }}|{{ l.root_url }};{% endfor %}]",
      "[AV:{% for l in localization.available_languages %}{{ l.iso_code }}|{{ l.root_url }};{% endfor %}]",
      "[RL:{{ request.locale.iso_code }}|{{ request.locale.name }}|{{ request.locale.endonym_name }}|{{ request.locale.primary }}|{{ request.locale.root_url }}]",
      "[LL:{{ localization.language.iso_code }}|{{ localization.language.root_url }}]",
    ].join("\n"),
  };
  const pick = (html, tag) => (html.match(new RegExp(`\\[${tag}:([^\\]]*)\\]`)) ?? [])[1];
  const page = (language, languages, mount) => L.renderThemePage({ files, assetBase: "/a/", mount, baseMount: "/shop", localizePath: (p) => U.localizePath(p, U.tablesFor(h, language)), catalog: globalThis.__LU.catalog, route: { type: "index", path: "/", query: {}, page: 1 }, language, locale: language, languages });
  const TWO = LANGS.filter((l) => l.published);
  const THREE = [...TWO, { code: "fr", is_default: false, published: true, position: 2 }];

  const en2 = await page("en", TWO, "/shop");
  const ar2 = await page("ar", TWO, "/shop/ar");
  eq("2 languages, English page: one shop_locale per published language", pick(en2, "PL"), "en|English|English|true|/shop;ar|Arabic|العربية|false|/shop/ar;");
  eq("2 languages, Arabic page: Arabic's root_url is /shop/ar, the default's sets the cookie and goes home (/shop/en → /shop)", pick(ar2, "PL"), "en|English|English|true|/shop/en;ar|Arabic|العربية|false|/shop/ar;");
  eq("…localization.available_languages is the same list", [pick(en2, "AV"), pick(ar2, "AV")], ["en|/shop;ar|/shop/ar;", "en|/shop/en;ar|/shop/ar;"]);
  eq("request.locale: iso_code, name, endonym_name, primary, root_url", [pick(en2, "RL"), pick(ar2, "RL")], ["en|English|English|true|/shop", "ar|Arabic|العربية|false|/shop/ar"]);
  eq("…and localization.language is the same language", [pick(en2, "LL"), pick(ar2, "LL")], ["en|/shop", "ar|/shop/ar"]);
  const en3 = await page("en", THREE, "/shop");
  const fr3 = await page("fr", THREE, "/shop/fr");
  eq("3 languages: three shop_locales, each with its own folder", pick(en3, "PL"), "en|English|English|true|/shop;ar|Arabic|العربية|false|/shop/ar;fr|French|Français|false|/shop/fr;");
  eq("…seen from French", pick(fr3, "PL"), "en|English|English|true|/shop/en;ar|Arabic|العربية|false|/shop/ar;fr|French|Français|false|/shop/fr;");
  const unpublished = await page("en", LANGS, "/shop");
  ok("an unpublished language is not listed", !/fr\|/.test(pick(unpublished, "PL")), pick(unpublished, "PL"));
  const label = (html) => (html.match(/<span id=label>([^<]*)<\/span>/) || [])[1];
  eq("header label {{ request.locale.iso_code | upcase | truncate: 2, '' }}: EN, AR, FR (2 characters, as Shopify)", [label(en2), label(ar2), label(fr3)], ["EN", "AR", "FR"]);
  const ptbr = await page("pt-br", [{ code: "en", is_default: true, published: true, position: 0 }, { code: "pt-br", is_default: false, published: true, position: 1 }], "/shop/pt-br");
  eq("…a regional code keeps 2 characters too (PT)", label(ptbr), "PT");
  const buttons = (html) => [...html.matchAll(/name="locale_code" value="([^"]*)"[^>]*>([^<]*)</g)].map((m) => `${m[1]}=${m[2]}`);
  eq("the menu renders a button per language (it was empty)", buttons(ar2), ["en=English", "ar=العربية"]);
  ok("…inside the localization form, posting to the page language's /localization", /<form method="post" action="\/shop\/ar\/localization"[^>]*class="shopify-form shopify-form--localization/.test(ar2), ar2.slice(0, 400));

  // The menu's POST, as a browser sends it: no return_to, the page in Referer, its query string kept.
  const viaMenu = async (from, code) => {
    // The form's action: the page language's mount + /localization.
    const action = /^\/shop\/(ar|fr)(\/|\?|$)/.test(from) ? `/shop/${from.split("/")[2].split("?")[0]}/localization` : "/shop/localization";
    const res = await H.handleStorefrontPost(new Request(`https://store.example${action}`, { method: "POST", body: new URLSearchParams({ form_type: "localization", locale_code: code }), headers: { "content-type": "application/x-www-form-urlencoded", referer: `https://store.example${encodeURI(from)}` } }), CONFIG);
    return { status: res.status, location: decodeURI(res.headers.get("location") ?? ""), cookie: res.headers.get("set-cookie") ?? "" };
  };
  const m1 = await viaMenu("/shop/products/rose-bag?utm=x&variant=1", "ar");
  ok("menu → Arabic: the same product under /shop/ar with its Arabic handle, query kept, cookie set", m1.status === 303 && m1.location === `/shop/ar/products/${AR_BAG}?utm=x&variant=1` && /sf_locale=ar/.test(m1.cookie), JSON.stringify(m1));
  const m2 = await viaMenu(`/shop/ar/products/${AR_BAG}?utm=x`, "en");
  ok("menu → English: /shop/products/rose-bag?utm=x, cookie set", m2.status === 303 && m2.location === "/shop/products/rose-bag?utm=x" && /sf_locale=en/.test(m2.cookie), JSON.stringify(m2));
  const m3 = await viaMenu(`/shop/ar/collections/${AR_BAGS}?sort_by=price`, "en");
  ok("…a collection too", m3.location === "/shop/collections/bags?sort_by=price", JSON.stringify(m3));
  // Behind the proxy: the app sees its internal address, the browser's Referer has the public one.
  const proxied = async (referer, extra = {}) => {
    const res = await H.handleStorefrontPost(new Request("http://127.0.0.1:3000/shop/localization", { method: "POST", body: new URLSearchParams({ form_type: "localization", locale_code: "ar" }), headers: { "content-type": "application/x-www-form-urlencoded", host: "127.0.0.1:3000", referer, ...extra } }), CONFIG);
    return decodeURI(res.headers.get("location") ?? "");
  };
  eq("behind the proxy (x-forwarded-host): the menu still lands on the same page in Arabic, query kept", await proxied("https://store.example/shop/products/rose-bag?utm=x", { "x-forwarded-host": "store.example" }), `/shop/ar/products/${AR_BAG}?utm=x`);
  eq("…without x-forwarded-host, the configured store address is recognised (www. too)", await proxied("https://www.store.example/shop/products/rose-bag?utm=x"), `/shop/ar/products/${AR_BAG}?utm=x`);
  eq("…a Referer from another site still goes to the shop home (as before), never there", await proxied("https://evil.example/shop/products/rose-bag", { "x-forwarded-host": "store.example" }), "/shop/");

  // A small DOM (tag, .class, [attr], [attr="v"]) to run the page script's selector check on real markup shapes.
  const parseSel = (s) => s.split(",").map((x) => x.trim()).map((x) => {
    const tag = (x.match(/^[a-z-]+/i) || [""])[0].toLowerCase();
    const cls = [...x.matchAll(/\.([\w-]+)/g)].map((m) => m[1]);
    const attrs = [...x.matchAll(/\[([\w-]+)(?:="([^"]*)")?\]/g)].map((m) => [m[1], m[2]]);
    return { tag, cls, attrs };
  });
  const matchOne = (el, s) => (!s.tag || el.tag === s.tag) && s.cls.every((c) => (el.attrs.class || "").split(/\s+/).includes(c)) && s.attrs.every(([k, v]) => k in el.attrs && (v === undefined || el.attrs[k] === v));
  const mk = (tag, attrs = {}, kids = []) => {
    const el = { tag, attrs, kids, parent: null };
    for (const k of kids) k.parent = el;
    el.matches = (sel) => parseSel(sel).some((s) => matchOne(el, s));
    el.closest = (sel) => { for (let n = el; n; n = n.parent) if (n.matches(sel)) return n; return null; };
    el.querySelectorAll = (sel) => { const out = []; const walk = (n) => { for (const k of n.kids) { if (k.matches(sel)) out.push(k); walk(k); } }; walk(el); return out; };
    return el;
  };
  const usable = (...kids) => H.themeSelectorUsable(mk("html", {}, [mk("body", {}, kids)]), H.THEME_LANGUAGE_SELECTOR, H.THEME_LANGUAGE_OPTIONS);
  const shopifyForm = (items) => mk("form", { class: "shopify-form shopify-form--localization" }, [mk("input", { type: "hidden", name: "form_type" }), mk("button", { type: "button", id: "lang-btn" }), mk("div", { id: "menu" }, items)]);
  ok("fallback: a localization form whose menu is empty does not hide #sf-lang-toggle", usable(shopifyForm([])) === false);
  ok("…the same form with locale_code buttons does", usable(shopifyForm([mk("button", { type: "submit", name: "locale_code", value: "en" }), mk("button", { type: "submit", name: "locale_code", value: "ar" })])) === true);
  ok("Dawn-style <localization-form>: only the hidden locale_code field → empty; with a[data-value] items → usable", usable(mk("localization-form", {}, [mk("form", {}, [mk("input", { type: "hidden", name: "locale_code", value: "en" }), mk("ul", {}, [])])])) === false && usable(mk("localization-form", {}, [mk("form", {}, [mk("input", { type: "hidden", name: "locale_code", value: "en" }), mk("ul", {}, [mk("a", { href: "#", "data-value": "ar" })])])])) === true);
  ok("a <select name=locale_code>: no options → empty; with options → usable", usable(mk("select", { name: "locale_code" }, [])) === false && usable(mk("select", { name: "locale_code" }, [mk("option", { value: "ar" })])) === true);
  ok("a [data-locale-selector] list of links → usable; no selector at all → not", usable(mk("div", { "data-locale-selector": "" }, [mk("a", { href: "/shop/ar" })])) === true && usable(mk("div", {}, [])) === false);
  const r = await get("/shop/ar/products/" + AR_BAG);
  ok("the page script hides its toggle only behind a usable selector, and the menu's text is never machine-translated", /if\(USABLE\(document,SEL,OPTS\)\)\{if\(b\)b\.remove\(\);return\}/.test(r.body) && /var USABLE=\(function themeSelectorUsable/.test(r.body) && /p\.closest\(SEL\)/.test(r.body), r.body.slice(-3000));

  // Links built in the browser (a recently-viewed list kept in localStorage as the shopper saw it).
  const PUB = ["en", "ar"];
  const O = "https://store.example";
  eq("on /shop/ar: /shop/products/x → /shop/ar/products/x (the handler then 301s to the Arabic handle)", H.prefixedLink("/shop/products/rose-bag", "/shop", "ar", PUB, O), "/shop/ar/products/rose-bag");
  eq("…/shop, /shop?q, /shop#top, /shop/collections/bags?page=2", ["/shop", "/shop?q=1", "/shop#top", "/shop/collections/bags?page=2"].map((x) => H.prefixedLink(x, "/shop", "ar", PUB, O)), ["/shop/ar", "/shop/ar?q=1", "/shop/ar#top", "/shop/ar/collections/bags?page=2"]);
  eq("…a same-site absolute link too", H.prefixedLink(`${O}/shop/products/rose-bag`, "/shop", "ar", PUB, O), `${O}/shop/ar/products/rose-bag`);
  eq("left alone: already under /shop/ar, the way back /shop/en, other sites, other paths, #, /shopping", ["/shop/ar/products/x", "/shop/en", "/shop/EN/products/x", "https://other.example/shop/products/x", "/store/blog", "#", "/shopping", "mailto:a@b.c"].map((x) => H.prefixedLink(x, "/shop", "ar", PUB, O)), ["/shop/ar/products/x", "/shop/en", "/shop/EN/products/x", "https://other.example/shop/products/x", "/store/blog", "#", "/shopping", "mailto:a@b.c"]);
  eq("3 languages: on /shop/fr, a /shop/ar link stays Arabic (a language's folder), a plain one gets /shop/fr", [H.prefixedLink("/shop/ar/products/x", "/shop", "fr", ["en", "ar", "fr"], O), H.prefixedLink("/shop/cart", "/shop", "fr", ["en", "ar", "fr"], O)], ["/shop/ar/products/x", "/shop/fr/cart"]);
  eq("no language (a default-language page): nothing changes", H.prefixedLink("/shop/products/x", "/shop", "", PUB, O), "/shop/products/x");
  ok("the page script: base /shop, runs only under /shop/<code>/ for a non-default language, on load and on DOM changes (debounced)",
    /var M="\/shop\/ar",B="\/shop"/.test(r.body) && /var PFX=B&&PL&&PL!==DEF&&LANGS\.indexOf\(PL\)>=0&&\(location\.pathname\+'\/'\)\.indexOf\(B\+'\/'\+PL\+'\/'\)===0/.test(r.body) &&
    /function relinkSoon\(\)\{if\(!rlT\)rlT=setTimeout\(function\(\)\{rlT=0;relink\(\)\},150\)\}/.test(r.body) && /new MutationObserver\(relinkSoon\)\.observe\(document\.body,\{childList:true,subtree:true,attributes:true,attributeFilter:\['href'\]\}\)/.test(r.body), r.body.slice(-2500));
  const en = await get("/shop/products/rose-bag");
  ok("…on the English page PL is the default, so PFX is false and no link is touched", /PL="en"/.test(en.body) && /DEF="en"/.test(en.body));
}

function memRepo() {
  const sources = [], trs = new Map(), memory = new Map();
  let nextId = 1;
  return {
    sources, trs, memory,
    async listSources(t, id) { return sources.filter((s) => s.resource_type === t && s.resource_id === id).map((s) => ({ ...s })); },
    async upsertSources(rows) {
      for (const r of rows) {
        const old = sources.find((s) => s.resource_type === r.resource_type && s.resource_id === r.resource_id && s.field === r.field);
        if (old) Object.assign(old, r);
        else sources.push({ id: `s${nextId++}`, ...r });
      }
    },
    async markRemoved(ids, at) { for (const s of sources) if (ids.includes(s.id)) s.removed_at = at; },
    async listTranslations(t, id, locale) {
      const ids = new Set(sources.filter((s) => s.resource_type === t && s.resource_id === id).map((s) => s.id));
      return [...trs.values()].filter((x) => ids.has(x.source_id) && x.locale === locale).map((x) => ({ ...x }));
    },
    async saveTranslations(rows) { for (const r of rows) trs.set(`${r.source_id}|${r.locale}`, { ...r }); },
    async deleteTranslations(ids, locale) { for (const id of ids) trs.delete(`${id}|${locale}`); },
    async memoryGet(locale, hashes) { return hashes.map((h) => memory.get(`${locale}|${h}`)).filter(Boolean); },
    async memoryPut(rows) { for (const r of rows) memory.set(`${r.locale}|${r.source_hash}`, { ...r }); },
    async glossary() { return []; },
  };
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
