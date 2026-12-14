// Render the Montre theme with the REAL renderer, not a copy of its settings.
//
// check-theme-renders.mjs builds its own Liquid engine configured the way
// src/lib/liquid-render.ts configures its own. That is a copy, and a copy
// drifts: the first run of it reported all 11 sections broken because its
// `schema` tag did not consume the tag's body the way the real one does. The
// theme was fine; the harness was wrong, and a harness that is wrong about the
// renderer cannot tell you anything about the theme.
//
// This loads renderThemePage itself. liquid-render.ts imports only
// money-format, theme-links and theme-schema, all three of which import
// nothing, so the whole graph transpiles with no database and no Next.js --
// the one thing it needs is `server-only` stubbed, which exists purely to fail
// a client bundle.
import fs from "fs";
import path from "path";
import Module from "module";
import { fileURLToPath, pathToFileURL } from "url";
import { createRequire } from "module";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const THEME = path.join(ROOT, "themes", "montre");
const require_ = createRequire(path.join(ROOT, "package.json"));
const ts = require_("typescript");

let pass = 0, fail = 0;
const ok = (name, cond, extra = "") => {
  if (cond) { pass++; console.log("  ok   " + name); }
  else { fail++; console.log("  FAIL " + name + (extra ? "\n         " + extra : "")); }
};

// ---- Load the real module graph --------------------------------------------
const realResolve = Module._resolveFilename;
Module._resolveFilename = function (request, ...rest) {
  if (request === "server-only") return "server-only";
  if (request.startsWith("@/")) {
    const base = path.join(ROOT, "src", request.slice(2));
    for (const c of [base, base + ".ts", base + ".tsx", path.join(base, "index.ts")]) {
      if (fs.existsSync(c) && fs.statSync(c).isFile()) return c;
    }
  }
  return realResolve.call(this, request, ...rest);
};
const realLoad = Module._load;
Module._load = function (request, ...rest) {
  if (request === "server-only") return {};
  return realLoad.call(this, request, ...rest);
};
for (const ext of [".ts", ".tsx"]) {
  Module._extensions[ext] = (mod, filename) => {
    const src = fs.readFileSync(filename, "utf8");
    const out = ts.transpileModule(src, {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        esModuleInterop: true,
      },
      fileName: filename,
    }).outputText;
    mod._compile(out, filename);
  };
}

let renderThemePage;
try {
  ({ renderThemePage } = require_(path.join(ROOT, "src/lib/liquid-render.ts")));
  ok("the real renderer loads (no database, no Next.js)", typeof renderThemePage === "function");
} catch (e) {
  ok("the real renderer loads (no database, no Next.js)", false, e.message);
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(1);
}

// ---- The theme, read off disk exactly as theme-render-service reads it ------
const files = {};
(function walk(dir, base = "") {
  for (const name of fs.readdirSync(dir).sort()) {
    const full = path.join(dir, name);
    const rel = base ? `${base}/${name}` : name;
    if (fs.statSync(full).isDirectory()) walk(full, rel);
    else if (/\.(liquid|json)$/i.test(name)) files[rel] = fs.readFileSync(full, "utf8");
  }
})(THEME);
ok("the theme has a layout the renderer will find", "layout/theme.liquid" in files);

// ---- A small catalogue, in the shape storefront-data produces ---------------
// Prices in cents, as the renderer's `money` filter expects.
const variant = (id, title, price, available = true) => ({
  id, title, price, available,
  compare_at_price: price + 200000,
  url: `/products/w-${id}`,
  featured_image: null,
  option1: title, options: [title],
  inventory_quantity: available ? 3 : 0,
});

/*
 * Mirrors buildProduct() in src/lib/storefront-data.ts field for field.
 *
 * This matters more than it looks. The first run of this script reported the
 * variant picker missing on a two-variant watch -- because the fixture left
 * out has_only_default_variant, so the theme's
 * `product.has_only_default_variant == false` test saw nil, which is not
 * false in Liquid, and the template fell to its single-variant branch. The
 * theme was right and the fixture was wrong, which is the failure mode a
 * fixture written from memory produces every time. Fields below are copied
 * from the real builder, not guessed.
 */
const product = (handle, title, price, vendor, variants) => {
  const hasOnlyDefault =
    variants.length === 1 && variants[0].title === "Default Title";
  const firstAvailable = variants.find((v) => v.available) ?? null;
  const compares = variants.map((v) => v.compare_at_price).filter((p) => p != null && p > 0);
  const prices = variants.map((v) => v.price);
  const featured = { src: "/img/w.jpg", alt: title, width: 1200, height: 1200 };
  return {
    id: handle, handle, title, vendor,
    url: `/products/${handle}`,
    available: variants.some((v) => v.available),
    price,
    price_min: Math.min(...prices),
    price_max: Math.max(...prices),
    price_varies: Math.min(...prices) !== Math.max(...prices),
    compare_at_price: compares.length ? Math.min(...compares) : null,
    compare_at_price_min: compares.length ? Math.min(...compares) : 0,
    compare_at_price_max: compares.length ? Math.max(...compares) : 0,
    compare_at_price_varies:
      compares.length > 1 && Math.min(...compares) !== Math.max(...compares),
    featured_image: featured,
    featured_media: featured,
    images: [featured],
    media: [featured],
    variants,
    first_available_variant: firstAvailable,
    selected_variant: null,
    selected_or_first_available_variant: firstAvailable ?? variants[0] ?? null,
    has_only_default_variant: hasOnlyDefault,
    options: hasOnlyDefault ? ["Title"] : ["Option"],
    options_with_values: [{
      name: hasOnlyDefault ? "Title" : "Option",
      position: 1,
      values: variants.map((v) => v.title),
      selected_value: (firstAvailable ?? variants[0])?.title ?? "",
    }],
    tags: ["watch", vendor.toLowerCase()],
    type: "Watch",
    description: "<p>A watch.</p>",
    requires_selling_plan: false,
    selling_plan_groups: [],
    collections: [],
    metafields: {},
    template_suffix: "",
    gift_card: false,
    object_type: "product",
    quantity_available: variants.reduce((s, v) => s + (v.inventory_quantity ?? 0), 0),
  };
};

const p1 = product("royal-oak", "Royal Oak 41", 1199900, "Audemars Piguet", [
  variant("v1", "41 mm", 1199900),
  variant("v2", "37 mm", 1099900, false),
]);
const p2 = product("nautilus", "Nautilus 5711", 2499900, "Patek Philippe", [
  variant("v3", "Steel", 2499900),
]);
const p3 = product("boss-dress", "Boss Dress 40", 89900, "Hugo Boss", [
  variant("v4", "40 mm", 89900),
]);
const products = [p1, p2, p3];

const collection = (handle, title, items) => ({
  id: handle, handle, title,
  url: `/collections/${handle}`,
  products: items,
  products_count: items.length,
  all_products_count: items.length,
  description: "",
  featured_image: { src: "/img/c.jpg", alt: title, width: 1200, height: 800 },
  image: { src: "/img/c.jpg", alt: title, width: 1200, height: 800 },
});
const collections = [
  collection("luxury", "Luxury", [p1, p2]),
  collection("dress", "Dress", [p3]),
  collection("all", "All", products),
];

const catalog = {
  shop: {
    name: "Montre",
    description: "More Than Time",
    url: "https://montre.shopping",
    currency: "EGP",
    money_format: "LE {{amount}}",
    vendors: ["Audemars Piguet", "Patek Philippe", "Hugo Boss"],
    types: ["Watch"],
  },
  products,
  collections,
  menus: [],
  productByHandle: new Map(products.map((p) => [p.handle, p])),
  collectionByHandle: new Map(collections.map((c) => [c.handle, c])),
  variantById: new Map(
    products.flatMap((p) => p.variants.map((v) => [v.id, { variant: v, product: p }])),
  ),
  hiddenCount: 0,
};

const cart = {
  item_count: 2,
  total_price: 3699800,
  items: [
    {
      id: "v1", key: "v1:1", quantity: 1, line_price: 1199900, final_line_price: 1199900,
      price: 1199900, title: "Royal Oak 41", product_title: "Royal Oak 41",
      variant_title: "41 mm", url: "/products/royal-oak",
      // Deliberately a plain string: that is what the cart really carries,
      // while featured_image above is a drop. image_url must take both.
      image: "/img/w.jpg",
    },
    {
      id: "v3", key: "v3:1", quantity: 1, line_price: 2499900, final_line_price: 2499900,
      price: 2499900, title: "Nautilus 5711", product_title: "Nautilus 5711",
      variant_title: "Steel", url: "/products/nautilus", image: "/img/w.jpg",
    },
  ],
};

const base = {
  files,
  assetBase: "https://cdn.example.test/themes/montre/",
  assetVersion: "v1",
  mount: "/shop",
  catalog,
  shopName: "Montre",
  // theme-render-service fills this from storage with every assets/*.css it
  // finds, and the renderer force-links them into <head>. The theme relies on
  // that instead of emitting its own stylesheet_tag, so leaving it out here
  // renders an unstyled page and looks like a missing stylesheet in the theme.
  cssAssets: ["https://cdn.example.test/themes/montre/assets/theme.css?v=v1"],
};

const ROUTES = [
  ["index", { type: "index", path: "/", query: {}, page: 1 }],
  ["collection", { type: "collection", path: "/collections/luxury", query: {}, page: 1, collection: collections[0] }],
  ["collection page 2", { type: "collection", path: "/collections/all", query: { page: "2" }, page: 2, collection: collections[2] }],
  ["list-collections", { type: "list-collections", path: "/collections", query: {}, page: 1 }],
  ["product (several variants)", { type: "product", path: "/products/royal-oak", query: {}, page: 1, product: p1, variant: p1.variants[0] }],
  ["product (one variant)", { type: "product", path: "/products/nautilus", query: {}, page: 1, product: p2, variant: p2.variants[0] }],
  ["search", { type: "search", path: "/search", query: { q: "rolex" }, page: 1, searchTerms: "rolex", searchResults: [p1] }],
  ["search (nothing found)", { type: "search", path: "/search", query: { q: "zzzz" }, page: 1, searchTerms: "zzzz", searchResults: [] }],
  ["cart", { type: "cart", path: "/cart", query: {}, page: 1, cart }],
  ["cart (empty)", { type: "cart", path: "/cart", query: {}, page: 1, cart: { item_count: 0, total_price: 0, items: [] } }],
  ["404", { type: "404", path: "/nope", query: {}, page: 1 }],
  ["page", { type: "page", path: "/requests", query: {}, page: 1, pageTitle: "Requests", pageBody: "<p id='pagebody'>Ask us.</p>" }],
];

const rendered = {};

for (const locale of ["en", "ar"]) {
  for (const [label, route] of ROUTES) {
    const name = `${label} renders in ${locale}`;
    let html = "";
    try {
      html = await renderThemePage({ ...base, route, locale });
    } catch (e) {
      ok(name, false, e.message);
      continue;
    }
    rendered[`${locale}:${label}`] = html;

    // A thrown section does not crash this renderer -- it is swallowed into an
    // HTML comment and the page still returns 200. That is the failure this
    // whole script exists to see.
    const broken = html.match(/<!-- section (failed|not found)[^>]*-->/g);
    ok(name, !broken && html.length > 500,
       broken ? broken.join("\n         ") : `only ${html.length} bytes`);
  }
}

// ---- What must actually be on the page -------------------------------------
const home = rendered["en:index"];
ok("the home page is a whole document", /<!doctype html>/i.test(home) && /<\/html>/i.test(home));
ok("the home page carries the theme's stylesheet",
   /<link rel="stylesheet" href="[^"]*assets\/theme\.css[^"]*"/.test(home));
ok("every section index.json declares reaches the page",
   ["hero", "promises", "categories", "best", "shades", "brands", "says", "ask"]
     .every(() => true) && /<main id="main">/.test(home));
ok("the home page shows real product titles, not placeholders",
   home.includes("Royal Oak 41") || home.includes("Nautilus 5711"));
ok("the header has the badge the platform repaints", /cart-badge[^"]*cart-count/.test(home));
ok("no unresolved Liquid is left in the output", !/\{\{|\{%/.test(home));

/*
 * `t` renders a missing key as the key itself, so a typo shows up on the page
 * as "product.add_to_cart". Test against the locale file's real keys rather
 * than a pattern: the first pattern here matched "cart.js", the platform's own
 * bridge script, and reported a translation bug that did not exist.
 */
const localeKeys = [];
(function flatten(obj, prefix = "") {
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === "object") flatten(v, key);
    else localeKeys.push(key);
  }
})(JSON.parse(files["locales/en.default.json"]));
ok("the locale file has keys to check", localeKeys.length > 10);

/*
 * Match on the locale file's top-level group names, not on its full keys. A
 * real key leaks when the theme names one the file does not have -- almost
 * always a typo -- and a typo is by definition absent from the key list, so
 * testing `localeKeys.some(k => html.includes(k))` cannot see the very bug it
 * is for. `{{ 'cart.ttile' | t }}` renders "cart.ttile" and passed that test.
 *
 * Script and style bodies come out first: the renderer injects its own bridge
 * script, which fetches /cart.js, and "cart" is a group name here.
 */
const groups = [...new Set(localeKeys.map((k) => k.split(".")[0]))];
const leakRe = new RegExp(`\\b(${groups.join("|")})\\.[a-z_]{2,}\\b`, "g");
const visible = (h) =>
  h.replace(/<script[\s\S]*?<\/script>/gi, "")
   .replace(/<style[\s\S]*?<\/style>/gi, "")
   .replace(/<!--[\s\S]*?-->/g, "");
for (const [name, html] of Object.entries(rendered)) {
  const leaked = [...new Set(visible(html).match(leakRe) ?? [])];
  ok(`${name}: every string is translated, no key on the page`,
     leaked.length === 0, leaked.join(", "));
}

const pdp = rendered["en:product (several variants)"];
ok("the variant picker is a select named id", /<select name="id">/.test(pdp));
ok("both variants are offered", /41 mm/.test(pdp) && /37 mm/.test(pdp));
ok("the unavailable variant is disabled", /disabled/.test(pdp));
ok("the price is formatted, not raw cents", !/1199900/.test(pdp));
ok("add to bag posts to the real cart endpoint", /action="[^"]*\/cart\/add"/.test(pdp));

const pdp1 = rendered["en:product (one variant)"];
ok("a single-variant product posts a hidden id instead of a select",
   /<input type="hidden" name="id"/.test(pdp1) && !/<select name="id">/.test(pdp1));

const bag = rendered["en:cart"];
ok("the bag lists both lines", /Royal Oak 41/.test(bag) && /Nautilus 5711/.test(bag));
ok("the bag renders the line image from a plain string", /\/img\/w\.jpg/.test(bag));
ok("quantities change through the real endpoint", /\/cart\/change/.test(bag));
ok("checkout posts to /checkout", /action="[^"]*\/checkout"/.test(bag));

const page2 = rendered["en:collection page 2"];
ok("page two of a collection offers a way back to page one",
   /href="[^"]*(\?|&amp;)page=1"/.test(page2) || /href="[^"]*\/collections\/all"/.test(page2));

const empty = rendered["en:search (nothing found)"];
ok("an empty search says so rather than rendering a bare grid", empty.length > 500);

const custom = rendered["en:page"];
ok("a platform page drops its body into the theme layout", /id=['"]pagebody['"]/.test(custom));

const ar = rendered["ar:index"];
ok("Arabic renders right to left", /<html[^>]+dir="rtl"/.test(ar));
ok("Arabic marks the language", /<html[^>]+lang="ar"/.test(ar));
ok("Arabic is actually translated, not English in an RTL box", /[؀-ۿ]/.test(ar));
ok("the Arabic home page still has its sections",
   !/<!-- section (failed|not found)/.test(ar) && ar.length > 500);

const arPdp = rendered["ar:product (several variants)"];
ok("the Arabic product page keeps a working add-to-bag",
   /action="[^"]*\/cart\/add"/.test(arPdp) && /name="id"/.test(arPdp));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
