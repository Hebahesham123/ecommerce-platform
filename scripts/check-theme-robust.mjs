// An uploaded theme must never be able to take the whole page down.
//
// A merchant uploaded a theme_export zip and every route came back as
// "Render error: object is not iterable (cannot read property
// Symbol(Symbol.iterator))" -- no page at all, no indication which file.
//
// The cause is a shape mismatch, and the shapes genuinely are not uniform:
// `blocks` is an ARRAY in a section's `{% schema %}` and an OBJECT keyed by id
// in a JSON template, and an exported theme carries hand-edited files besides.
// Several loops read one of those with `for (const x of json.order)` outside
// any try/catch, so an object there threw past renderSectionInstance and the
// service replaced the entire page with the message.
//
// Each case below feeds a shape a real theme can carry. The bar is not "it
// does not crash" -- it is "the page still renders, and recoverable shapes
// render the SAME page", since an object keyed by id still says what the
// order is.
import fs from "fs";
import path from "path";
import { loadRenderer, loadLib, REPO } from "./lib/real-renderer.mjs";

const { renderThemePage } = loadRenderer();

let pass = 0, fail = 0;
const ok = (name, cond, extra = "") => {
  if (cond) { pass++; console.log("  ok   " + name); }
  else { fail++; console.log("  FAIL " + name + (extra ? "\n         " + extra : "")); }
};

// ---- A small theme in the Shopify shape ------------------------------------
const SECTION = `
<div class="rich">
  <h2>{{ section.settings.heading }}</h2>
  {%- for block in section.blocks -%}
    <p class="b">{{ block.settings.text }}</p>
  {%- endfor -%}
</div>
{% schema %}
{
  "name": "Rich text",
  "settings": [
    { "id": "heading", "type": "text", "label": "Heading", "default": "Hello" }
  ],
  "blocks": [
    { "type": "line", "name": "Line",
      "settings": [ { "id": "text", "type": "text", "label": "Text", "default": "a line" } ] }
  ],
  "presets": [ { "name": "Rich text", "blocks": [ { "type": "line" } ] } ]
}
{% endschema %}
`;

const BANNER = `
<div class="banner">{{ section.settings.title }}</div>
{% schema %}
{ "name": "Banner",
  "settings": [ { "id": "title", "type": "text", "label": "Title", "default": "Montre" } ] }
{% endschema %}
`;

const base = () => ({
  "layout/theme.liquid":
    `<!doctype html><html><head>{{ content_for_header }}</head>` +
    `<body>{% sections 'header-group' %}<main>{{ content_for_layout }}</main></body></html>`,
  "sections/rich.liquid": SECTION,
  "sections/banner.liquid": BANNER,
  "sections/header-group.json": JSON.stringify({
    type: "header", name: "Header",
    sections: { b1: { type: "banner", settings: { title: "Montre" } } },
    order: ["b1"],
  }),
  "templates/index.json": JSON.stringify({
    sections: {
      r1: {
        type: "rich",
        settings: { heading: "Watches" },
        blocks: { x1: { type: "line", settings: { text: "one" } },
                  x2: { type: "line", settings: { text: "two" } } },
        block_order: ["x1", "x2"],
      },
    },
    order: ["r1"],
  }),
  "config/settings_schema.json": JSON.stringify([
    { name: "theme_info", theme_name: "Test" },
    { name: "Colours", settings: [{ id: "accent", type: "color", default: "#000" }] },
  ]),
  "locales/en.default.json": JSON.stringify({ general: { home: "Home" } }),
});

const catalog = {
  shop: { name: "Montre", description: "", url: "https://x.test", currency: "EGP",
    money_format: "LE {{amount}}", vendors: [], types: [], email: "", phone: "", address: {} },
  products: [], collections: [], menus: [],
  productByHandle: new Map(), collectionByHandle: new Map(), variantById: new Map(),
  hiddenCount: 0,
};

const render = (files) =>
  renderThemePage({
    files, assetBase: "https://cdn.test/t/", assetVersion: "v1", mount: "/shop",
    catalog, route: { type: "index", path: "/", query: {}, page: 1 },
    shopName: "Montre", cssAssets: [],
  });

// ---- Baseline ---------------------------------------------------------------
let baseline = "";
try {
  baseline = await render(base());
} catch (e) {
  ok("the baseline theme renders at all", false, e.message);
}
ok("the baseline theme renders at all", baseline.length > 0);
ok("the baseline shows its section heading", baseline.includes("Watches"));
ok("the baseline shows both blocks, in order",
   baseline.indexOf("one") > 0 && baseline.indexOf("one") < baseline.indexOf("two"));
ok("the baseline shows its section group", baseline.includes("Montre"));
ok("the baseline has no broken section", !/<!-- section .* (failed|not found)/.test(baseline));

// ---- Shapes a real export can carry ----------------------------------------
// `same` means the page must come out byte for byte: an object keyed by id
// still states the order, so nothing should be lost recovering it.
const toObject = (arr) => Object.fromEntries(arr.map((v, i) => [String(i), v]));

const CASES = [
  ["a template's order is an object, not an array", "same", (f) => {
    const j = JSON.parse(f["templates/index.json"]);
    j.order = toObject(j.order);
    f["templates/index.json"] = JSON.stringify(j);
  }],

  ["a section group's order is an object", "same", (f) => {
    const j = JSON.parse(f["sections/header-group.json"]);
    j.order = toObject(j.order);
    f["sections/header-group.json"] = JSON.stringify(j);
  }],

  ["a section instance's block_order is an object", "same", (f) => {
    const j = JSON.parse(f["templates/index.json"]);
    j.sections.r1.block_order = toObject(j.sections.r1.block_order);
    f["templates/index.json"] = JSON.stringify(j);
  }],

  ["a schema's settings is an object", "same", (f) => {
    f["sections/rich.liquid"] = f["sections/rich.liquid"]
      .replace('"settings": [\n    { "id": "heading"', '"settings": {"h":\n    { "id": "heading"')
      .replace('"label": "Heading", "default": "Hello" }\n  ],', '"label": "Heading", "default": "Hello" }\n  },');
  }],

  ["a schema's blocks is an object", "same", (f) => {
    const j = f["sections/rich.liquid"];
    f["sections/rich.liquid"] = j.replace(
      /"blocks": \[\s*\{ "type": "line", "name": "Line",/,
      '"blocks": {"line": { "type": "line", "name": "Line",',
    ).replace(/"default": "a line" \} \] \}\s*\],/, '"default": "a line" } ] }},');
  }],

  ["a block definition's settings is an object", "same", (f) => {
    f["sections/rich.liquid"] = f["sections/rich.liquid"].replace(
      '"settings": [ { "id": "text", "type": "text", "label": "Text", "default": "a line" } ] }',
      '"settings": { "t": { "id": "text", "type": "text", "label": "Text", "default": "a line" } } }');
  }],

  ["a preset's blocks is an object", "same", (f) => {
    f["sections/rich.liquid"] = f["sections/rich.liquid"].replace(
      '"blocks": [ { "type": "line" } ]', '"blocks": { "k": { "type": "line" } }');
  }],

  ["settings_schema.json is an object, not an array", "same", (f) => {
    const arr = JSON.parse(f["config/settings_schema.json"]);
    f["config/settings_schema.json"] = JSON.stringify(toObject(arr));
  }],

  ["a settings panel's settings is an object", "same", (f) => {
    const arr = JSON.parse(f["config/settings_schema.json"]);
    arr[1].settings = toObject(arr[1].settings);
    f["config/settings_schema.json"] = JSON.stringify(arr);
  }],

  ["a template's sections map is missing entirely", "renders", (f) => {
    const j = JSON.parse(f["templates/index.json"]);
    delete j.sections;
    f["templates/index.json"] = JSON.stringify(j);
  }],

  ["a section named in order does not exist as a file", "renders", (f) => {
    const j = JSON.parse(f["templates/index.json"]);
    j.sections.ghost = { type: "not-a-real-section" };
    j.order = [...j.order, "ghost"];
    f["templates/index.json"] = JSON.stringify(j);
  }],

  ["a section's schema block is not valid JSON", "renders", (f) => {
    f["sections/rich.liquid"] = f["sections/rich.liquid"].replace("{% schema %}", "{% schema %}\n  ,");
  }],

  ["a section's Liquid does not parse", "renders", (f) => {
    f["sections/rich.liquid"] = "{% if %}\n" + f["sections/rich.liquid"];
  }],
];

for (const [label, bar, mutate] of CASES) {
  const files = base();
  mutate(files);
  let html = null;
  let threw = "";
  try {
    html = await render(files);
  } catch (e) {
    threw = e.message;
  }

  ok(`${label}: the page still renders`, !threw && html && html.length > 0, threw);
  if (threw || !html) continue;

  // Whatever else happened, the layout must survive: losing the shell means
  // the shopper gets a blank or an error page, not a shop with a gap in it.
  ok(`${label}: the document is still whole`,
     /<!doctype html>/i.test(html) && /<\/html>/i.test(html));

  if (bar === "same") {
    ok(`${label}: nothing is lost -- same page as the baseline`, html === baseline,
       html === baseline ? "" : `${html.length} bytes vs ${baseline.length}`);
  } else {
    // A section may be lost, but it must be lost as a comment, and only the
    // section that was actually broken.
    ok(`${label}: at most the broken section is lost`,
       (html.match(/<!-- section "[^"]*" (failed|not found)/g) ?? []).length <= 1);
  }
}

// ---- the customizer builds a map, it does not render -------------------------
/*
 * Pressing Customize never calls renderThemePage. It calls buildThemeMap over
 * the same files, which walks the same JSON by a different route -- so the
 * storefront being safe says nothing about this screen. A merchant hit exactly
 * that: the preview and the customizer failed with one message, and only the
 * preview had been looked at.
 */
const { buildThemeMap, EMPTY_CUSTOMIZATION } = loadLib("theme-schema.ts");
const mapOf = (files) => buildThemeMap(files, EMPTY_CUSTOMIZATION);

let baseMap = null;
try {
  baseMap = mapOf(base());
  ok("the customizer can map the baseline theme", !!baseMap);
} catch (e) {
  ok("the customizer can map the baseline theme", false, e.message);
}
if (baseMap) {
  ok("the map lists the theme's sections", (baseMap.sections ?? []).length >= 2);
  ok("the map lists its blocks",
     (baseMap.sections ?? []).some((s) => (s.blocks ?? []).length === 2));
}

for (const [label, , mutate] of CASES) {
  const files = base();
  mutate(files);
  let threw = "";
  let map = null;
  try { map = mapOf(files); } catch (e) { threw = e.message; }
  ok(`${label}: the customizer still opens`, !threw, threw);
  if (!threw) ok(`${label}: and still has sections to edit`, (map.sections ?? []).length >= 1);
}

// ---- the net under all of it ------------------------------------------------
/*
 * Everything above now renders because asList() stops these shapes throwing in
 * the first place. The try/catch around the section body is the net for the
 * throw nobody predicted -- and because asList() is doing its job, no case
 * here reaches it, which is precisely what would make it look removable in six
 * months. Held to the source so it cannot be quietly dropped.
 *
 * It earns its place: parseSectionSchema runs one line before the old inner
 * try, so before this every surprise in a schema went past renderSectionInstance
 * and killed the entire page instead of one section.
 */
const renderSrc = fs.readFileSync(path.join(REPO, "src/lib/liquid-render.ts"), "utf8");
ok("a section's whole body runs inside a try, not just its parseAndRender",
   /async function renderSectionInstance\([^)]*\)[^{]*\{\s*try \{\s*return await renderSectionInner\(/.test(renderSrc));
ok("and the catch emits the same comment the other section failures use",
   /return `<!-- section "\$\{type\}" failed: \$\{escapeHtml\(\(e as Error\)\.message\)\} -->`/.test(renderSrc));
ok("parseSectionSchema is inside that try, which is why it was reachable at all",
   renderSrc.indexOf("return await renderSectionInner(") <
     renderSrc.indexOf("const sc = parseSectionSchema(src);"));

// ---- when it does break, it has to say where --------------------------------
/*
 * Not everything can be made safe in advance, and the first report of this bug
 * cost a day because the screen said only "object is not iterable" -- no file,
 * no line, and the same sentence can come from the theme's JSON, the bundle or
 * the catalogue. These hold the two things that turn that into one screenshot:
 * which of the three loads failed, and the frame it failed in.
 */
const custActions = fs.readFileSync(
  path.join(REPO, "src/app/(admin)/online-store/themes/[id]/customize/actions.ts"),
  "utf8",
);
ok("the customizer names which load failed",
   /step\("customization"/.test(custActions)
   && /step\("theme"/.test(custActions)
   && /step\("catalog"/.test(custActions));
ok("and reports the frame it failed in, not just the message",
   /function withWhere/.test(custActions) && /err\?\.stack/.test(custActions));
ok("and logs the whole stack server-side", /console\.error\("\[customizer\] failed"/.test(custActions));
ok("no catch in the customizer throws the frame away",
   !/error: mapError\(\(e as Error\)\.message\)/.test(custActions));

const svc = fs.readFileSync(path.join(REPO, "src/lib/theme-render-service.ts"), "utf8");
ok("the storefront error names its frame too",
   /console\.error\("\[theme render\] failed"/.test(svc) && /Render error: \$\{err\.message\}\$\{where\}/.test(svc));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
