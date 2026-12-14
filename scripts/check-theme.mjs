// Does the Montre theme refer only to things it actually contains?
//
// The renderer is forgiving: a missing locale key renders as the key itself, a
// missing snippet throws inside a section and is swallowed into an HTML
// comment, and a missing section renders "<!-- section not found -->". All
// three are invisible in a code review and obvious on the page.
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ROOT = path.join(REPO, "themes", "montre");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");
const walk = (dir) =>
  fs.existsSync(path.join(ROOT, dir)) ? fs.readdirSync(path.join(ROOT, dir)) : [];

let pass = 0, fail = 0;
const ok = (name, cond, extra = "") => {
  if (cond) { pass++; console.log("  ok   " + name); }
  else { fail++; console.log("  FAIL " + name + (extra ? "  -> " + extra : "")); }
};

const liquidFiles = [];
for (const dir of ["layout", "templates", "sections", "snippets"]) {
  for (const f of walk(dir)) if (f.endsWith(".liquid")) liquidFiles.push(`${dir}/${f}`);
}
const sources = Object.fromEntries(liquidFiles.map((f) => [f, read(f)]));
const allLiquid = Object.values(sources).join("\n");

/*
 * The code, with the comments taken out.
 *
 * Several of the checks below are "this filter must not appear", and the files
 * explain in a {% comment %} exactly why it must not — so the first run failed
 * on its own documentation. The prose has to be removed before the code can be
 * searched, or every explanation becomes a violation.
 */
const code = allLiquid.replace(/\{%-?\s*comment\s*-?%\}[\s\S]*?\{%-?\s*endcomment\s*-?%\}/g, "");

// ---- the JSON parses ------------------------------------------------------
for (const f of ["config/settings_schema.json", "templates/index.json", "locales/en.default.json", "locales/ar.json"]) {
  let parsed = null;
  try { parsed = JSON.parse(read(f)); } catch (e) { parsed = e.message; }
  ok(`${f} parses`, typeof parsed === "object", String(parsed));
}

// ---- every {% schema %} parses --------------------------------------------
for (const [f, src] of Object.entries(sources)) {
  const m = src.match(/\{%\s*schema\s*%\}([\s\S]*?)\{%\s*endschema\s*%\}/);
  if (!m) continue;
  let bad = null;
  try { JSON.parse(m[1]); } catch (e) { bad = e.message; }
  ok(`${f} — its schema parses`, bad === null, String(bad));
}

// ---- every section named actually exists ----------------------------------
const haveSections = new Set(walk("sections").filter((f) => f.endsWith(".liquid")).map((f) => f.replace(/\.liquid$/, "")));
const namedSections = new Set([...allLiquid.matchAll(/\{%-?\s*section\s+'([^']+)'/g)].map((m) => m[1]));
const indexJson = JSON.parse(read("templates/index.json"));
for (const inst of Object.values(indexJson.sections ?? {})) namedSections.add(inst.type);
const missingSections = [...namedSections].filter((s) => !haveSections.has(s));
ok("every section named by the layout or index.json exists", missingSections.length === 0, missingSections.join(", "));

// index.json's order must name only sections it declares
const declared = new Set(Object.keys(indexJson.sections ?? {}));
const strayOrder = (indexJson.order ?? []).filter((id) => !declared.has(id));
ok("index.json's order names only sections it declares", strayOrder.length === 0, strayOrder.join(", "));
ok("index.json declares every section it orders",
   [...declared].every((d) => (indexJson.order ?? []).includes(d)),
   [...declared].filter((d) => !(indexJson.order ?? []).includes(d)).join(", "));

// ---- every {% render %} snippet exists ------------------------------------
const haveSnippets = new Set(walk("snippets").filter((f) => f.endsWith(".liquid")).map((f) => f.replace(/\.liquid$/, "")));
const rendered = new Set([...allLiquid.matchAll(/\{%-?\s*(?:render|include)\s+'([^']+)'/g)].map((m) => m[1]));
const missingSnippets = [...rendered].filter((s) => !haveSnippets.has(s));
ok("every snippet rendered exists", missingSnippets.length === 0, missingSnippets.join(", "));

// ---- every translation key exists in BOTH locales -------------------------
const en = JSON.parse(read("locales/en.default.json"));
const ar = JSON.parse(read("locales/ar.json"));
const lookup = (obj, key) => key.split(".").reduce((o, k) => (o == null ? undefined : o[k]), obj);

const keys = [...new Set([...allLiquid.matchAll(/'([a-z0-9_]+\.[a-z0-9_.]+)'\s*\|\s*t\b/g)].map((m) => m[1]))];
ok("the theme uses translation keys at all", keys.length >= 20, String(keys.length));

const missingEn = keys.filter((k) => lookup(en, k) === undefined);
const missingAr = keys.filter((k) => lookup(ar, k) === undefined);
ok("every key the theme uses is in en.default.json", missingEn.length === 0, missingEn.join(", "));
ok("every key the theme uses is in ar.json", missingAr.length === 0, missingAr.join(", "));

// Both files must have the SAME shape, or a shopper gets the raw key in one
// language and a sentence in the other.
const flat = (o, p = "") => Object.entries(o).flatMap(([k, v]) =>
  v && typeof v === "object" && !Array.isArray(v) ? flat(v, `${p}${k}.`) : [`${p}${k}`]);
const enKeys = new Set(flat(en));
const arKeys = new Set(flat(ar));
const onlyEn = [...enKeys].filter((k) => !arKeys.has(k));
const onlyAr = [...arKeys].filter((k) => !enKeys.has(k));
ok("the two locale files have identical keys", onlyEn.length === 0 && onlyAr.length === 0,
   "en only: " + onlyEn.join(",") + " | ar only: " + onlyAr.join(","));

// ---- the traps this platform sets -----------------------------------------
ok("no default_pagination — it is a stub that returns nothing",
   !/default_pagination/.test(code));
ok("no url_for_vendor — /collections/vendors is not a route here",
   !/url_for_vendor/.test(code));
ok("no /pages/ or /policies/ links — neither is routed",
   !/href="[^"]*\/(pages|policies)\//.test(code));
ok("theme.css is not linked by hand — the platform force-links every assets/*.css",
   !/stylesheet_tag/.test(code));
ok("no t filter with a fallback: argument — it is not supported",
   !/\|\s*t:\s*fallback:/.test(code));

// ---- the cart actually works ----------------------------------------------
const product = sources["templates/product.liquid"];
ok("add to bag posts to the cart", /action="\{\{ routes\.cart_add_url \}\}" method="post"/.test(product));
/*
 * The form has two paths and BOTH must name the variant in `id`: the <select>
 * for a watch with several variants, the hidden input for one with a single
 * variant. A bare /name="id"/ over the whole file is satisfied by either, so
 * breaking the picker passed the first mutation run while multi-variant
 * products silently added nothing to the bag.
 */
ok("the variant picker names the variant in `id`, which is what the cart reads",
   /<select name="id">/.test(product));
ok("and the single-variant form names it in `id` too",
   /<input type="hidden" name="id" value="\{\{ v\.id \}\}">/.test(product));
const cart = sources["templates/cart.liquid"];
ok("the bag changes quantities through cart_change_url",
   /routes\.cart_change_url/.test(cart) && /name="line"/.test(cart));
ok("checkout posts to /checkout, which redirects to the real one",
   /action="\/checkout"/.test(cart));

// ---- the cart badge the platform repaints ----------------------------------
ok("the header carries a badge the platform knows how to repaint",
   /class="cart-badge cart-count"/.test(sources["sections/header.liquid"]));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
