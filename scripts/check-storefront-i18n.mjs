// The storefront in the shopper's language: page titles and the built-in
// 404 / search / cart pages through `t` (never English on an Arabic page),
// plural forms by the language's own rules (Arabic zero/one/two/few/many/
// other), the gender-neutral Arabic check list, policies in the link picker,
// nested Liquid comments, and the hardcoded-text scanner on HTML fragments.
//
// Real modules, no network, no AI: liquid-render, storefront-text,
// ai-copy-rules, link-value, liquid-comments and theme-hardcoded via jiti.
import fs from "fs";
import os from "os";
import path from "path";
import { createRequire } from "module";
import { fileURLToPath } from "url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..").replace(/^[a-z]:/, (d) => d.toUpperCase());
const SD = fs.mkdtempSync(path.join(os.tmpdir(), "check-sf-i18n-"));
const w = (n, src) => { const p = path.join(SD, n); fs.writeFileSync(p, src); return p; };
const require = createRequire(path.join(ROOT, "package.json"));
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");

let pass = 0, fail = 0;
const ok = (name, cond, extra = "") => {
  if (cond) { pass++; console.log("  ok   " + name); }
  else { fail++; console.log("  FAIL " + name + (extra ? "  -> " + String(extra).slice(0, 400) : "")); }
};
const eq = (name, got, want) => ok(name, JSON.stringify(got) === JSON.stringify(want), `got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);

globalThis.__SF = { settings: {} };
const serverOnly = w("server-only.js", "module.exports = {};\n");
const sbStub = w("sb.js", `
function q() {
  const b = { select: () => b, eq: () => b, order: () => b, limit: () => b, is: () => b,
    maybeSingle: () => Promise.resolve({ data: { id: "default", data: globalThis.__SF.settings, updated_at: "t" }, error: null }),
    then: (res, rej) => Promise.resolve({ data: [{ id: "default", data: globalThis.__SF.settings, updated_at: "t" }], error: null }).then(res, rej) };
  return b;
}
module.exports = { getServerSupabase: () => ({ from: q }), isSupabaseConfigured: () => true };`);
const i18nSrvStub = w("i18n-srv.js", `
class MigrationMissing extends Error {}
module.exports = { MigrationMissing, supabaseRepo: () => null, readStoreLanguages: async () => ({ rows: [], fromTable: false }) };`);
const jiti = require("jiti")(path.join(ROOT, "package.json"), {
  alias: { "@/lib/supabase/server": sbStub, "@/lib/theme-i18n-server": i18nSrvStub, "@/": path.join(ROOT, "src") + "/", "server-only": serverOnly },
  interopDefault: true,
  cache: false,
});
const L = jiti(path.join(ROOT, "src/lib/liquid-render.ts"));
const ST = jiti(path.join(ROOT, "src/lib/storefront-text.ts"));
const AR = jiti(path.join(ROOT, "src/lib/ai-copy-rules.ts"));
const LV = jiti(path.join(ROOT, "src/lib/link-value.ts"));
const LC = jiti(path.join(ROOT, "src/lib/liquid-comments.ts"));
const HC = jiti(path.join(ROOT, "src/lib/theme-hardcoded.ts"));
const PS = jiti(path.join(ROOT, "src/lib/shop-policies-server.ts"));
const { Liquid } = require("liquidjs");

const cat = { shop: { name: "Nile Goods", currency: "EGP" }, products: [], collections: [], menus: [], productByHandle: new Map(), collectionByHandle: new Map(), variantById: new Map(), hiddenCount: 0 };
const langs = [{ code: "en", is_default: true, published: true, position: 0 }, { code: "ar", is_default: false, published: true, position: 1 }];
const LAYOUT = `<html><head><title>{{ page_title }}</title></head><body>{{ content_for_layout }}</body></html>`;
const render = (files, route, language, extra = {}) =>
  L.renderThemePage({ files, assetBase: "/a/", mount: "/shop", catalog: cat, route: { query: {}, page: 1, ...route }, language, locale: language === "ar" ? "ar" : "en", languages: langs, ...extra });
const title = (html) => (html.match(/<title>([^<]*)<\/title>/) || [, ""])[1];
const body = (html) => (html.match(/<body[^>]*>([\s\S]*)<\/body>/) || [, html])[1].replace(/<style[\s\S]*?<\/style>/g, "").replace(/<script[\s\S]*?<\/script>/g, "");
const ENGLISH = /\b(Page not found|Shop all|does not exist|theme|Search|results?|Your cart|Continue shopping|Subtotal|Checkout)\b/;

// ---- 1. plural forms ----------------------------------------------------------------------
console.log("\n1. Plural forms by the language's own rules\n");
{
  eq("Arabic: 0 1 2 3 11 100 → zero one two few many other", [0, 1, 2, 3, 11, 100].map((n) => ST.pluralCandidates("ar", n)[0]), ["zero", "one", "two", "few", "many", "other"]);
  eq("English: 0 → zero first, then other; 1 → one; 5 → other", [ST.pluralCandidates("en", 0), ST.pluralCandidates("en", 1), ST.pluralCandidates("en", 5)], [["zero", "other"], ["one", "other"], ["other"]]);
  eq("an unknown language code: English rules, no throw", ST.pluralCandidates("x-not-a-language!", 1), ["one", "other"]);
  eq("pickPlural falls back to other", ST.pickPlural({ one: "1 item", other: "{{ count }} items" }, "ar", 3), "{{ count }} items");
}

// ---- 2. `t` with counts in a theme ---------------------------------------------------------
console.log("\n2. `t` with count: stored → theme's own file → platform text → default file\n");
{
  const tpl = `{% for n in (0..3) %}[{{ 'templates.search.results_with_count' | t: count: n }}]{% endfor %}[{{ 'templates.search.results_with_count' | t: count: 11 }}][{{ 'templates.search.results_with_count' | t: count: 419 }}]`;
  const files = { "layout/theme.liquid": LAYOUT, "templates/search.liquid": tpl, "locales/en.default.json": JSON.stringify({ templates: { search: { results_with_count: { one: "{{ count }} result", other: "{{ count }} results" } } } }) };
  const route = { type: "search", path: "/search", searchTerms: "bag", searchResults: [] };
  const ar = body(await render(files, route, "ar"));
  ok("Arabic, theme without ar.json: the platform's Arabic forms, not the English default file", ar.includes("[لا توجد نتائج][نتيجة واحدة][نتيجتان][3 نتائج][11 نتيجة][419 نتيجة]"), ar);
  const en = body(await render(files, route, "en"));
  ok("English: the theme's own file (zero → other there: it has no zero)", en.includes("[0 results][1 result][2 results][3 results][11 results][419 results]"), en);
  const withAr = { ...files, "locales/ar.json": JSON.stringify({ templates: { search: { results_with_count: { zero: "صفر", one: "واحدة", two: "اثنتان", few: "{{ count }} قليلة", many: "{{ count }} كثيرة", other: "{{ count }} أخرى" } } } }) };
  const ar2 = body(await render(withAr, route, "ar"));
  ok("the theme's own ar.json wins over the platform (419 is CLDR \"many\": 419 mod 100 = 19)", ar2.includes("[صفر][واحدة][اثنتان][3 قليلة][11 كثيرة][419 كثيرة]"), ar2);
  ok("…100 and 1000 are \"other\"", body(await render({ ...withAr, "templates/search.liquid": "[{{ 'templates.search.results_with_count' | t: count: 100 }}]" }, route, "ar")).includes("[100 أخرى]"));
  const ar3 = body(await render(withAr, route, "ar", { themeTranslations: { "templates.search.results_with_count.many": "{{ count }} محفوظة" } }));
  ok("a stored translation (Translate & Adapt) wins, form by form", ar3.includes("[11 محفوظة]") && ar3.includes("[3 قليلة]"), ar3);
  const legacy = { "layout/theme.liquid": LAYOUT, "templates/search.liquid": `[{{ 'x.y' | t }}][{{ 'x.items' | t: count: 0 }}][{{ 'x.items' | t: count: 2 }}][{{ 'nope.key' | t }}][{{ 'x.items' | t }}]`, "locales/en.default.json": JSON.stringify({ x: { y: "Plain", items: { zero: "None", one: "One", other: "{{ count }} items" } } }) };
  const lg = body(await render(legacy, route, "en"));
  ok("unchanged for English themes: plain keys, zero form, other, a missing key prints the key, a plural key without count prints the key", lg.includes("[Plain][None][2 items][nope.key][x.items]"), lg);
}

// ---- 3. titles and built-in pages ------------------------------------------------------------
console.log("\n3. <title> and the built-in 404 / search / cart pages in the shopper's language\n");
{
  const files = { "layout/theme.liquid": LAYOUT, "templates/index.liquid": "HOME" };
  const nf = { type: "404", path: "/policies/refund-policy" };
  const ar404 = await render(files, nf, "ar");
  eq("404 (ar): title", title(ar404), "الصفحة غير موجودة — Nile Goods");
  const b404 = body(ar404);
  ok("404 (ar): Arabic body, «كل المنتجات», no path, no English", b404.includes("الصفحة غير موجودة") && b404.includes("هذه الصفحة غير موجودة.") && b404.includes(">كل المنتجات</a>") && !b404.includes("/policies/refund-policy") && !ENGLISH.test(b404), b404);
  ok("404 (ar): the button is not a command (gender check)", !AR.arabicGenderedCommand("كل المنتجات"));
  const en404 = await render(files, nf, "en");
  eq("404 (en): title", title(en404), "Page not found — Nile Goods");
  ok("404 (en): English body, «All products», no 'theme'", body(en404).includes("Page not found") && body(en404).includes(">All products</a>") && !/theme/i.test(body(en404)));
  const own = { ...files, "locales/en.default.json": JSON.stringify({ templates: { "404": { title: "Lost?" } } }), "locales/ar.json": JSON.stringify({ templates: { "404": { title: "تائه؟" } } }) };
  eq("the theme's own 404 title wins (both languages)", [title(await render(own, nf, "en")), title(await render(own, nf, "ar"))], ["Lost? — Nile Goods", "تائه؟ — Nile Goods"]);
  eq("a stored translation wins over everything", title(await render(own, nf, "ar", { themeTranslations: { "templates.404.title": "غير متاحة" } })), "غير متاحة — Nile Goods");

  const search = { type: "search", path: "/search", searchTerms: "bag", searchResults: [] };
  const arS = await render(files, search, "ar");
  eq("search (ar): title", title(arS), "البحث — Nile Goods");
  ok("search (ar): heading, button and result count in Arabic", body(arS).includes("<h1>البحث</h1>") && body(arS).includes(">بحث</button>") && body(arS).includes("لا توجد نتائج") && !ENGLISH.test(body(arS)), body(arS));
  eq("search (en): title", title(await render(files, search, "en")), "Search — Nile Goods");

  const cart = { type: "cart", path: "/cart", cart: { items: [], total_price: 0, item_count: 0 } };
  const arC = await render(files, cart, "ar");
  eq("cart (ar): title", title(arC), "السلة — Nile Goods");
  ok("cart (ar): empty cart in Arabic, gender-neutral link", body(arC).includes("سلة التسوق فارغة") && body(arC).includes(">متابعة التسوق</a>") && !ENGLISH.test(body(arC)), body(arC));
  eq("cart (en): title", title(await render(files, cart, "en")), "Cart — Nile Goods");

  const src = read("src/lib/liquid-render.ts");
  ok("no hard-coded English titles left in pageTitleFor", !/`(Search|Cart|Page not found) — \$\{shopName\}`/.test(src));
  ok("no hard-coded English in the built-in 404", !/Shop all products|does not exist in this theme/.test(src));
  const gendered = Object.entries(ST.STOREFRONT_TEXT.ar).flatMap(([k, v]) => (typeof v === "string" ? [[k, v]] : Object.entries(v).map(([f, t]) => [`${k}.${f}`, t]))).filter(([, t]) => AR.arabicGenderedCommand(t));
  eq("every built-in Arabic string is gender-neutral", gendered, []);
  eq("en and ar have the same keys", Object.keys(ST.STOREFRONT_TEXT.ar).sort(), Object.keys(ST.STOREFRONT_TEXT.en).sort());
}

// ---- 4. the gender check list -----------------------------------------------------------------
console.log("\n4. ARABIC_MASCULINE_IMPERATIVES / feminine forms\n");
{
  const masc = ["استخدم", "أنفق", "وفّر", "وفر", "ابدأ", "امزج", "طابق", "اطلبه", "أدخل", "ادخل", "أدخِل", "ادخِل"];
  eq("new masculine commands are listed", masc.filter((x) => !AR.ARABIC_MASCULINE_IMPERATIVES.includes(x)), []);
  eq("…and flagged at the start of a short string", masc.filter((x) => !AR.arabicGenderedCommand(`${x} الكود الآن`)), []);
  const fem = ["أضيفي", "اختاري", "تسوّقي", "اشتري", "ابدئي", "استخدمي", "أنفقي", "وفّري", "امزجي", "طابقي", "اطلبيه", "أدخلي"];
  eq("feminine forms (incl. the irregular ones) are flagged in short strings", fem.filter((x) => !AR.arabicGenderedCommand(`${x} إلى السلة`)), []);
  eq("…and in long text, in any sentence", fem.filter((x) => !AR.arabicGenderedSentence(`<p>شكرًا لكم. ${x} المنتج اليوم.</p>`)), []);
  ok("«تواصل» is not in the list (verbal noun on purpose)", !AR.ARABIC_MASCULINE_IMPERATIVES.includes("تواصل") && !AR.ARABIC_FEMININE_IMPERATIVES.includes("تواصل"));
  ok("«تواصل معنا» is not flagged", !AR.arabicGenderedCommand("تواصل معنا") && !AR.arabicGenderedSentence("<p>تواصل معنا على البريد.</p>"));
  ok("neutral wording passes: «كل المنتجات», «إضافة إلى السلة», «استخدام الكود»", !AR.arabicGenderedCommand("كل المنتجات") && !AR.arabicGenderedCommand("إضافة إلى السلة") && !AR.arabicGenderedCommand("استخدام الكود"));
  ok("the low-stock line «تبقى 1 فقط في المخزون - اطلبه قريبًا!» is caught (its second sentence)", AR.arabicGenderedSentence("تبقى 1 فقط في المخزون - اطلبه قريبًا!") && !AR.arabicGenderedSentence("تبقى 1 فقط في المخزون - 3-5 أيام"));
}

// ---- 4b. the stock-guard note (platform script) ----------------------------------------------
console.log("\n4b. The quantity stock-guard note in the shopper's language\n");
{
  const h = read("src/lib/storefront-handler.ts");
  ok("no hard-coded English note left", !/'Only '\+cap\+' left in stock'/.test(h) && !/cap<=0\?'Out of stock'/.test(h));
  ok("the note reads window.__BB_STOCK_TXT__ (plural form via Intl.PluralRules)", /TX\.out\|\|'Out of stock'/.test(h) && /new Intl\.PluralRules\(TX\.lang/.test(h));
  ok("the server passes the shopper's language and the platform text", /stockGuardScript\(mount, (?:path|origPath), renderLines, language\)/.test(h) && /products\.product\.only_left_in_stock/.test(h));
  const forms = ST.storefrontText("ar", "products.product.only_left_in_stock");
  eq("Arabic note forms: 1 / 2 / 3", [1, 2, 3].map((n) => ST.pickPlural(forms, "ar", n).replace("{{ count }}", n)), ["الكمية المتاحة: قطعة واحدة فقط", "الكمية المتاحة: قطعتان فقط", "الكمية المتاحة: 3 فقط"]);
}

// ---- 5. policies in the link picker ------------------------------------------------------------
console.log("\n5. Menu / theme link picker: policies with text are link targets\n");
{
  eq("decode /policies/<handle>", LV.decodeLinkValue("url", "/policies/refund-policy"), { kind: "policy", target: "refund-policy" });
  eq("encode a policy for a url setting / menu item", LV.encodeLinkValue("url", "policy", "shipping-policy"), "/policies/shipping-policy");
  eq("a collection/product setting can't hold a policy", [LV.encodeLinkValue("collection", "policy", "x"), LV.encodeLinkValue("product", "policy", "x")], ["", ""]);
  eq("other paths unchanged", [LV.decodeLinkValue("url", "/collections/sale").kind, LV.decodeLinkValue("url", "/pages/about").kind], ["collection", "custom"]);
  globalThis.__SF.settings = { policies: { refund: "<p>Returns within 14 days.</p>", privacy: "<p><br></p>", terms: "", shipping_policy: "<p>Ships in 2 days.</p>", contact: "" } };
  PS.invalidatePolicies();
  eq("policyLinkTargets: only the policies with text, en + ar titles", (await PS.policyLinkTargets()).map((p) => [p.handle, Boolean(p.title), Boolean(p.titleAr)]), [["refund-policy", true, true], ["shipping-policy", true, true]]);
  const lp = read("src/components/link-picker.tsx");
  ok("the picker has a Policy kind listing targets.policies, with a hint when none", /kind: "policy"/.test(lp) && /targets\.policies\.map/.test(lp) && /\/settings\/policies/.test(lp));
  ok("the navigation editor and the theme customizer pass the policies", /policies: await policyLinkTargets\(\)/.test(read("src/app/(admin)/navigation/actions.ts")) && /policies: await policyLinkTargets\(\)/.test(read("src/app/(admin)/online-store/themes/[id]/customize/actions.ts")));
  ok("storefront links to /policies/… get the mount (as /collections/… do)", /\|policies\|/.test(read("src/lib/liquid-render.ts")));
}

// ---- 6. nested Liquid comments -----------------------------------------------------------------
console.log("\n6. {% comment %} as Shopify reads it: nested, never parsed\n");
{
  const nested = "A\n{% comment %}\nold popup\n{% comment %} inner {% endcomment %}\n<div>{{ x </div>\n{% endcomment %}\nB {{ 'ok' }}\n";
  let liquidErr = "";
  try { new Liquid().parse(nested); } catch (e) { liquidErr = e.message; }
  ok("(context) liquidjs alone fails on this commented-out block", liquidErr !== "", liquidErr);
  let nestedErr = "";
  try { new Liquid().parse("{% comment %}a{% comment %}b{% endcomment %}c{% endcomment %}"); } catch (e) { nestedErr = e.message; }
  ok("(context) …and on a plain nested comment: `tag \"endcomment\" not found`", /endcomment" not found/.test(nestedErr), nestedErr);
  eq("commentRanges: one outer comment", LC.commentRanges(nested).length, 1);
  const blank = LC.blankCommentBodies(nested);
  ok("blankCommentBodies: same number of lines, body gone, tags kept", blank.split("\n").length === nested.split("\n").length && !blank.includes("old popup") && /\{% comment %\}\n+\{% endcomment %\}/.test(blank), blank);
  eq("unclosed comment: left as it is (the parser reports it)", LC.blankCommentBodies("{% comment %} x"), "{% comment %} x");
  eq("a stray endcomment: left as it is", LC.blankCommentBodies("x {% endcomment %}"), "x {% endcomment %}");
  ok("whitespace-control tags count", LC.commentRanges("{%- comment -%}a{%- comment -%}b{%- endcomment -%}c{%- endcomment -%}").length === 1);

  const files = { "layout/theme.liquid": LAYOUT, "templates/index.liquid": "HOME", "sections/eid-popup.liquid": nested + "{% schema %}{\"name\":\"Popup\"}{% endschema %}" };
  let errs = null;
  await L.renderThemePage({ files, assetBase: "/a/", mount: "/shop", catalog: cat, route: { type: "index", path: "/", query: {}, page: 1 }, language: "en", locale: "en", languages: langs, parseCheck: { paths: ["sections/eid-popup.liquid"], onResult: (e) => (errs = e) } });
  eq("the renderer's parse check: a nested comment is no error", errs, {});
  const page = await render({ "layout/theme.liquid": LAYOUT, "templates/index.liquid": nested }, { type: "index", path: "/" }, "en");
  ok("…and it renders: text around the comment, nothing from inside it", /A\s+B ok/.test(body(page)) && !body(page).includes("old popup") && !body(page).includes("inner"), body(page));
  let lineErr = {};
  await L.renderThemePage({ files: { ...files, "sections/broken.liquid": "{% comment %}\n{% comment %}{% endcomment %}\n{% endcomment %}\nline4\n{% if x %}\n" }, assetBase: "/a/", mount: "/shop", catalog: cat, route: { type: "index", path: "/", query: {}, page: 1 }, language: "en", locale: "en", languages: langs, parseCheck: { paths: ["sections/broken.liquid"], onResult: (e) => (lineErr = e) } });
  ok("a real error after a comment still reports its own line (5)", /line:5/.test(lineErr["sections/broken.liquid"] ?? ""), lineErr["sections/broken.liquid"]);
}

// ---- 7. the hardcoded-text scanner and HTML fragments -------------------------------------------
console.log("\n7. Find untranslatable text: no HTML fragments, nested comments skipped\n");
{
  ok("isVisibleWords: words yes", HC.isVisibleWords("Free shipping on all orders") && HC.isVisibleWords("Sizes S < M"));
  ok("isVisibleWords: HTML fragments no", !HC.isVisibleWords('<div class="hero__text">Shop') && !HC.isVisibleWords("</span> Sale") && !HC.isVisibleWords('Shop now" href="/collections/all') && !HC.isVisibleWords("&lt;strong&gt;New"));
  const src = [
    "{% comment %}",
    "  <p>Old banner</p>",
    "  {% comment %} <p>Inner note</p> {% endcomment %}",
    "  <p>Still commented</p>",
    "{% endcomment %}",
    "<p>Sunny days are here</p>",
    // An unbalanced quote: the tokenizer can't close this tag, so its source would read as text.
    `<div class="curated" data-note='summer>Fresh picks for you</div>`,
  ].join("\n");
  const items = HC.scanLiquidFile("sections/curatedsunny-days.liquid", src).map((i) => i.text);
  ok("text after a nested comment is found", items.includes("Sunny days are here"), JSON.stringify(items));
  ok("nothing from inside the nested comment", !items.some((t) => /Old banner|Inner note|Still commented/.test(t)), JSON.stringify(items));
  ok("no item holds HTML markup", !items.some((t) => /<\/?[a-z]|class=|data-note=/i.test(t)), JSON.stringify(items));
  const sk = HC.skipRanges(src);
  ok("skipRanges covers the whole outer comment", sk.some(([s, e]) => s === 0 && src.slice(s, e).endsWith("{% endcomment %}") && src.slice(s, e).includes("Still commented")));
}

// ---- 8. a named argument other than count ----------------------------------------------------
console.log("\n8. `t` with a named argument (cv_qty): the stored translation is served\n");
{
  const KEY = "sections.product-main.only_left_in_stock_order";
  const files = {
    "layout/theme.liquid": LAYOUT,
    "templates/product.liquid": `{% assign cv_qty = 1 %}<div id="pdp-stock-alert">{{ '${KEY}' | t: cv_qty: cv_qty }}</div>[{{ '${KEY}' | t: cv_qty: 3, count: 3 }}]`,
    "locales/en.default.json": JSON.stringify({ sections: { "product-main": { only_left_in_stock_order: "Only {{ cv_qty }} left in stock — order soon!" } } }),
  };
  const route = { type: "index", path: "/" };
  const tpl = (f) => ({ ...f, "templates/index.liquid": f["templates/product.liquid"] });
  const stored = { [KEY]: "متبقي {{ cv_qty }} فقط في المخزون!" };
  const ar = body(await render(tpl(files), route, "ar", { themeTranslations: stored }));
  ok("ar + stored translation: «متبقي 1 فقط في المخزون!» (named argument filled)", ar.includes('<div id="pdp-stock-alert">متبقي 1 فقط في المخزون!</div>'), ar);
  ok("…also with count beside it (a plain stored string wins over plural forms)", ar.includes("[متبقي 3 فقط في المخزون!]"), ar);
  const en = body(await render(tpl(files), route, "en"));
  ok("en: the theme's English with the number", en.includes("Only 1 left in stock — order soon!"), en);
  const arNone = body(await render(tpl(files), route, "ar"));
  ok("ar without a stored translation or ar.json: the default file (no raw key, no {{ cv_qty }} left)", arNone.includes("Only 1 left in stock — order soon!") && !arNone.includes("{{ cv_qty }}"), arNone);
  const arMissing = body(await render(tpl(files), route, "ar", { themeTranslations: { [KEY]: "متبقي فقط" } }));
  ok("a stored translation without the placeholder is still served as stored (the save-time check owns that)", arMissing.includes("متبقي فقط"), arMissing);
}

// ---- 9. the in-browser translator: failures are null, never English ----------------------------
console.log("\n9. POST /shop/translate: a failed string is null, never its English\n");
{
  const TR = jiti(path.join(ROOT, "src/lib/storefront-translate.ts"));
  const google = (map) => async (url) => {
    const q = decodeURIComponent(url.match(/[?&]q=([^&]*)/)[1]);
    google.calls.push(q);
    const r = map(q);
    if (r instanceof Error) throw r;
    if (typeof r === "number") return { ok: false, status: r, json: async () => ({}) };
    return { ok: true, status: 200, json: async () => r };
  };
  google.calls = [];
  const ans = (t) => [[[t, "src", null, null, 3]], null, "en"];
  let down = true, clock = 0;
  const logs = [];
  const t1 = TR.createTranslator({ fetch: google((q) => (down ? 429 : ans(`AR:${q}`))), log: (m) => logs.push(m), now: () => clock });
  const q = ["Leather Crossbody Bag", "Silk Scarf", "Call 01001234567", "Leather Crossbody Bag"];
  const r1 = await t1.respond(q, "ar", "fallback");
  eq("Google 429: the two titles are null, personal data comes back as itself, duplicates sent once", [r1.t, r1.failed, google.calls.length], [[null, null, "Call 01001234567", null], 3, 2]);
  ok("…the server log says why, once", logs.length === 1 && /HTTP 429/.test(logs[0]), logs.join(" | "));
  clock += 10_000;
  await t1.respond(["Wool Coat"], "ar", "fallback");
  ok("…and at most once a minute", logs.length === 1);
  eq("failures are not remembered", t1.cacheSize(), 0);
  down = false;
  clock += 60_000;
  const r2 = await t1.respond(q, "ar", "fallback");
  eq("once Google answers again: Arabic, nothing failed", [r2.t, r2.failed], [["AR:Leather Crossbody Bag", "AR:Silk Scarf", "Call 01001234567", "AR:Leather Crossbody Bag"], 0]);
  const before = google.calls.length;
  await t1.respond(["Silk Scarf"], "ar", "fallback");
  ok("a translation is remembered (no second request)", google.calls.length === before);
  const t2 = TR.createTranslator({ fetch: google(() => new Error("fetch failed")), log: () => {} });
  eq("network error: null", (await t2.respond(["Gold Ring"], "ar", "on")).t, [null]);
  const t3 = TR.createTranslator({ fetch: google(() => ({ unexpected: true })), log: () => {} });
  eq("an answer with no translation: null", (await t3.respond(["Gold Ring"], "ar", "on")).t, [null]);
  google.calls.length = 0;
  const off = await TR.createTranslator({ fetch: google(() => ans("x")), log: () => {} }).respond(["Gold Ring"], "ar", "off");
  ok("mode off: returned as it is, nothing sent", JSON.stringify(off) === JSON.stringify({ t: ["Gold Ring"], failed: 0 }) && google.calls.length === 0);

  const h = read("src/lib/storefront-handler.ts");
  const tr = h.slice(h.indexOf('if (path === "/translate")'), h.indexOf('if (path === "/nudge/event")'));
  ok("the endpoint answers translator.respond(...) with an X-Translate-Failed header", /translator\.respond\(q, "ar", await machineMode\(\)\)/.test(tr) && /X-Translate-Failed/.test(tr));
  ok("no other Google call left in the handler", (h.match(/translate\.googleapis\.com/g) || []).length === 0);
  ok("browser: only a string is stored (null is skipped)", /if\(typeof t\[x\]==='string'&&t\[x\]\)cache\[s\]=t\[x\]/.test(h));
  ok("browser: failed strings are asked again after 60 s, at most 5 rounds", /if\(j&&j\.failed>0\)retry=true/.test(h) && /if\(retry&&\+\+rounds<=5\)\{pauseUntil=Date\.now\(\)\+60000;waiting=ts\.concat\(waiting\);if\(!timer\)timer=setTimeout\(flush,60000\)\}/.test(h));
  ok("browser: new session key sf_tr_ar2, the old one (with stored English) is dropped", /var CK='sf_tr_ar2'/.test(h) && /sessionStorage\.removeItem\('sf_tr_ar'\)/.test(h));
}

console.log("\n10. The theme's language menu in every language: names, label, never machine-translated\n");
{
  const files = {
    "layout/theme.liquid": LAYOUT,
    "templates/index.liquid":
      "{%- form 'localization' -%}<button type=button class=lbl>{{ request.locale.iso_code | upcase | truncate: 2, '' }}</button>" +
      "<ul>{%- for locale in shop.published_locales -%}<li><button type=submit name=locale_code value=\"{{ locale.iso_code }}\"{% if locale.iso_code == request.locale.iso_code %} aria-current=true{% endif %}>{{ locale.endonym_name }}</button></li>{%- endfor -%}</ul>{%- endform -%}" +
      "[N:{{ shop.published_locales.size }}|{% for l in shop.published_locales %}{% if l.primary %}{{ l.iso_code }}{% endif %}{% endfor %}]",
  };
  const en = await render(files, { type: "index" }, "en");
  const ar = await render(files, { type: "index" }, "ar");
  const items = (html) => [...html.matchAll(/name=locale_code value="([^"]*)"( aria-current=true)?>([^<]*)</g)].map((m) => `${m[1]}${m[2] ? "*" : ""}=${m[3]}`);
  eq("English page: each language under its own name, the shown one marked", items(en), ["en*=English", "ar=العربية"]);
  eq("Arabic page: the same names (a language is always listed in itself), Arabic marked", items(ar), ["en=English", "ar*=العربية"]);
  eq("the label: EN / AR", [(en.match(/class=lbl>([^<]*)</) || [])[1], (ar.match(/class=lbl>([^<]*)</) || [])[1]], ["EN", "AR"]);
  eq("shop.published_locales.size and the primary one", [(en.match(/\[N:([^\]]*)\]/) || [])[1], (ar.match(/\[N:([^\]]*)\]/) || [])[1]], ["2|en", "2|en"]);
  const h = read("src/lib/storefront-handler.ts").replace(/\r\n/g, "\n");
  ok("the in-browser translator skips text inside the theme's language selector (its EN / AR label and names stay as written)", /function skip\(n\)\{var p=n\.parentNode,t=p&&p\.nodeName;return t==='SCRIPT'\|\|t==='STYLE'\|\|t==='NOSCRIPT'\|\|t==='TEXTAREA'\|\|!!\(p&&p\.closest&&p\.closest\(SEL\)\)\}/.test(h));
}

fs.rmSync(SD, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
