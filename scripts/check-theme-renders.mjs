// Parse and render every file with the real engine.
//
// A Liquid syntax error does not crash this platform — renderSectionInstance
// catches it and emits "<!-- section failed: ... -->", so a broken section is a
// silent blank space on a live shop. The only way to know is to run it.
//
// The engine is configured exactly as src/lib/liquid-render.ts configures it,
// including the unknown-tag safety net, so what parses here parses there.
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { createRequire } from "module";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const require_ = createRequire(path.join(REPO, "package.json"));
const { Liquid } = require_("liquidjs");

const ROOT = path.join(REPO, "themes", "montre");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");
const walk = (d) => (fs.existsSync(path.join(ROOT, d)) ? fs.readdirSync(path.join(ROOT, d)) : []);

const files = {};
for (const dir of ["layout", "templates", "sections", "snippets"]) {
  for (const f of walk(dir)) if (f.endsWith(".liquid")) files[`${dir}/${f}`] = read(`${dir}/${f}`);
}

let pass = 0, fail = 0;
const ok = (name, cond, extra = "") => {
  if (cond) { pass++; console.log("  ok   " + name); }
  else { fail++; console.log("  FAIL " + name + (extra ? "\n         " + extra : "")); }
};

function resolveKey(name) {
  const n = String(name).replace(/\.liquid$/, "");
  for (const t of [`snippets/${n}.liquid`, `sections/${n}.liquid`, `${n}.liquid`, n])
    if (t in files) return t;
  return null;
}

const engine = new Liquid({
  extname: ".liquid",
  strictFilters: false,
  strictVariables: false,
  jsTruthy: true,
  relativeReference: false,
  fs: {
    sep: "/",
    async exists(fp) { return resolveKey(fp) !== null; },
    existsSync(fp) { return resolveKey(fp) !== null; },
    async readFile(fp) { return files[resolveKey(fp)] ?? ""; },
    readFileSync(fp) { return files[resolveKey(fp)] ?? ""; },
    resolve(_dir, file) { return file; },
    dirname() { return ""; },
    contains() { return true; },
  },
});

// The same no-op tags the platform registers, plus its unknown-tag net.
// schema is a BLOCK tag: its parse must swallow everything up to endschema,
// exactly as src/lib/liquid-render.ts does it. Registering it as a plain
// no-op leaves {% endschema %} dangling and every section fails to parse —
// which is what the first run of this harness reported, wrongly, as 30
// broken sections.
engine.registerTag("schema", {
  parse(_t, remain) {
    const stream = engine.parser.parseStream(remain);
    stream.on("tag:endschema", () => stream.stop())
      .on("template", () => {})
      .on("end", () => { throw new Error("schema not closed"); });
    stream.start();
  },
  render: () => "",
});
for (const name of ["section", "sections", "content_for", "layout"]) {
  engine.registerTag(name, { parse() {}, render: () => "" });
}
engine.registerTag("paginate", {
  parse(token, remain) {
    this.tpls = [];
    const stream = engine.parser.parseStream(remain);
    stream.on("tag:endpaginate", () => stream.stop())
      .on("template", (tpl) => this.tpls.push(tpl))
      .on("end", () => { throw new Error("paginate not closed"); });
    stream.start();
  },
  *render(ctx, emitter) {
    ctx.push({ paginate: { pages: 2, parts: [{ title: "1", url: "/x", is_link: false }], next: null, previous: null } });
    yield engine.renderer.renderTemplates(this.tpls, ctx, emitter);
    ctx.pop();
  },
});
// Every filter the platform defines, as a pass-through — enough to parse and
// render; what each returns is the platform's business, not this check's.
const FILTERS = ["asset_url","global_asset_url","shopify_asset_url","asset_img_url","file_url","file_img_url","img_url","image_url","product_img_url","collection_img_url","stylesheet_tag","script_tag","image_tag","img_tag","t","translate","money","money_with_currency","money_without_currency","money_without_trailing_zeros","json","handle","handleize","within","link_to","placeholder_svg_tag","payment_type_img_url","font_modify","font_url","font_face","weight_with_unit","highlight","format_address","metafield_tag","metafield_text","structured_data","pluralize","camelize","time_tag","default_pagination","sort_by","currency_selector","color_modify","color_lighten","color_darken","payment_button","payment_terms"];
for (const f of FILTERS) engine.registerFilter(f, (v) => v ?? "");

// The safety net: any tag the theme uses that nothing has registered.
const SUBTAGS = new Set(["else","elsif","when","empty","break","continue","endif","endfor","endunless","endcase","endcapture","endcomment","endraw","endtablerow","endblock","endliquid","endschema","endform","endstyle","endstylesheet","endjavascript","endpaginate","enddoc","endsection","endsections","endcontent_for","endlayout"]);
const known = new Set(Object.keys(engine.tags));
for (const src of Object.values(files)) {
  for (const m of src.matchAll(/\{%-?\s*([a-zA-Z_][\w]*)/g)) {
    const n = m[1];
    if (!known.has(n) && !SUBTAGS.has(n)) { engine.registerTag(n, { parse() {}, render: () => "" }); known.add(n); }
  }
}

// ---- parse ----------------------------------------------------------------
for (const [name, src] of Object.entries(files)) {
  let err = null;
  try { engine.parse(src); } catch (e) { err = e.message; }
  ok(`${name} parses`, err === null, String(err));
}

// ---- render, with a catalogue shaped like the real one ---------------------
const img = { src: "https://example.test/w.jpg", url: "https://example.test/w.jpg", alt: "A watch" };
const variant = { id: "v1", title: "Default Title", price: 1199900, compare_at_price: 1499900, available: true, sku: "126610LN", featured_image: img, image: img, url: "/shop/products/sub?variant=v1" };
const product = {
  id: "p1", handle: "sub", title: "Submariner Date 41", url: "/shop/products/sub",
  vendor: "Rolex", type: "Dress", available: true, price: 1199900,
  compare_at_price: 1499900, description: "<p>A watch.</p>",
  featured_image: img, images: [img, img], variants: [variant],
  selected_or_first_available_variant: variant, has_only_default_variant: true, tags: [],
};
const collection = { id: "c1", handle: "dress", title: "Dress", url: "/shop/collections/dress", products: [product, product], products_count: 2, featured_image: img };
const menu = { title: "Main menu", handle: "main-menu", links: [{ title: "Dress", url: "/shop/collections/dress", active: false, links: [] }], levels: 1 };

const globals = {
  settings: { ground: "#e9ecee", ink: "#202a31", brass: "#b08d3f", oxblood: "#6e2f2b" },
  shop: { name: "Montre", email: "info@montre.shopping", phone: "+20 100 821 8292", description: "Watches", currency: "EGP", vendors: ["Rolex", "Cartier"], types: ["Dress"], url: "/shop" },
  request: { locale: "en", page_type: "index" },
  template: "index",
  routes: { root_url: "/shop/", cart_url: "/shop/cart", cart_add_url: "/shop/cart/add", cart_change_url: "/shop/cart/change", search_url: "/shop/search", collections_url: "/shop/collections", all_products_collection_url: "/shop/collections/all" },
  linklists: new Proxy({ "main-menu": menu, footer: menu }, { get: (t, p) => (typeof p === "string" ? (t[p] ?? { links: [], title: "" }) : t[p]), has: () => true, getOwnPropertyDescriptor: (t, p) => ({ configurable: true, enumerable: false, value: t[p] ?? { links: [], title: "" }, writable: false }) }),
  collections: new Proxy({ dress: collection, all: collection }, { get: (t, p) => (typeof p === "string" ? (t[p] ?? { handle: "", products_count: 0, links: [] }) : t[p]), has: () => true, getOwnPropertyDescriptor: (t, p) => ({ configurable: true, enumerable: false, value: t[p] ?? { handle: "", products_count: 0 }, writable: false }) }),
  all_collections: [collection],
  all_products: { sub: product },
  cart: { items: [{ ...product, quantity: 1, line_price: 1199900, product_title: product.title, variant_title: null, image: img.src, url: product.url }], item_count: 1, total_price: 1199900, empty: false },
  search: { performed: true, terms: "rolex", results: [product], results_count: 1 },
  recommendations: { performed: true, products: [product], products_count: 1 },
  product, variant, collection,
  page_title: "Montre", page_description: "Watches", canonical_url: "/shop",
  content_for_layout: "<p>body</p>", content_for_header: "", current_page: 1,
};

// A section rendered on its own gets a `section` object with preset blocks,
// which is what the platform hands it when nothing is saved yet.
function sectionScope(src) {
  const m = src.match(/\{%\s*schema\s*%\}([\s\S]*?)\{%\s*endschema\s*%\}/);
  const schema = m ? JSON.parse(m[1]) : {};
  const defaults = {};
  for (const s of schema.settings ?? []) if (s.id) defaults[s.id] = s.default ?? "";
  const blockDefaults = {};
  for (const b of schema.blocks ?? []) {
    blockDefaults[b.type] = {};
    for (const s of b.settings ?? []) if (s.id) blockDefaults[b.type][s.id] = s.default ?? "";
  }
  const preset = (schema.presets ?? [])[0];
  const blocks = (preset?.blocks ?? []).map((b, i) => ({
    id: `b${i}`, type: b.type,
    settings: { ...(blockDefaults[b.type] ?? {}), ...(b.settings ?? {}) },
    shopify_attributes: "",
  }));
  return { id: "s1", type: "x", settings: { ...defaults, ...(preset?.settings ?? {}) }, blocks, blocks_count: blocks.length, shopify_attributes: "" };
}

for (const [name, src] of Object.entries(files)) {
  let err = null, html = "";
  try {
    html = await engine.parseAndRender(src, { ...globals, section: sectionScope(src) });
  } catch (e) { err = e.message; }
  ok(`${name} renders`, err === null, String(err));
  if (err === null && name.startsWith("sections/")) {
    const bare = html.replace(/<!--[\s\S]*?-->/g, "").trim();
    ok(`${name} renders something, not an empty string`, bare.length > 0);
  }
}

// ---- the home page's sections, in order ------------------------------------
const index = JSON.parse(read("templates/index.json"));
for (const id of index.order) {
  const type = index.sections[id].type;
  const src = files[`sections/${type}.liquid`];
  let err = null, html = "";
  try {
    const scope = sectionScope(src);
    scope.settings = { ...scope.settings, ...(index.sections[id].settings ?? {}) };
    html = await engine.parseAndRender(src, { ...globals, section: scope });
  } catch (e) { err = e.message; }
  const bare = html.replace(/<!--[\s\S]*?-->/g, "").trim();
  ok(`home: "${id}" (${type}) renders`, err === null && bare.length > 0, String(err));
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
