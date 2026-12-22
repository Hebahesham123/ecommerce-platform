// Does the Montre preset actually DRAW?
//
// check-app-presets.mjs proves the preset's shape: the right fields, the right
// handles, colours that pass contrast. None of that says a section appears. A
// block whose top-level setting is named wrong parses, stores, and renders as
// a Placeholder -- the editor shows "no colours yet" where Shop By Shade
// should be, and nothing in a shape test notices.
//
// So this renders the real AppHome component, server-side, over a catalogue
// that has every collection the preset points at, and counts the sections that
// came out empty. Zero is the only acceptable answer.
import fs from "fs";
import path from "path";
import Module from "module";
import { createRequire } from "module";
import { fileURLToPath } from "url";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const require_ = createRequire(path.join(REPO, "package.json"));
const ts = require_("typescript");

// Same hook as scripts/lib/real-renderer.mjs, plus JSX -- app-home is a .tsx.
const realResolve = Module._resolveFilename;
Module._resolveFilename = function (request, ...rest) {
  if (request === "server-only") return "server-only";
  if (request.startsWith("@/")) {
    const base = path.join(REPO, "src", request.slice(2));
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
    const out = ts.transpileModule(fs.readFileSync(filename, "utf8"), {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        esModuleInterop: true,
        // The automatic runtime: these files do not import React by name, so
        // classic JSX emit would reference a React that is not there.
        jsx: ts.JsxEmit.ReactJSX,
      },
      fileName: filename,
    }).outputText;
    mod._compile(out, filename);
  };
}

const React = require_("react");
const { renderToStaticMarkup } = require_("react-dom/server");
const { AppHome } = require_(path.join(REPO, "src/components/app-home.tsx"));
const { presetTheme, PRESET_KEYS, APP_PRESETS } = require_(path.join(REPO, "src/lib/app-theme-presets.ts"));

let pass = 0, fail = 0;
const ok = (name, cond, extra = "") => {
  if (cond) { pass++; console.log("  ok   " + name); }
  else { fail++; console.log("  FAIL " + name + (extra ? "\n         " + extra : "")); }
};

/** A catalogue holding every collection the preset's sections point at. */
function catalogFor(theme) {
  const handles = new Set();
  for (const b of theme.blocks) {
    if (typeof b.settings.handle === "string" && b.settings.handle) handles.add(b.settings.handle);
    for (const i of b.settings.items ?? []) if (i.handle) handles.add(i.handle);
  }
  const card = (n) => ({
    id: `p-${n}`,
    handle: `watch-${n}`,
    name: `Oyster Piece ${n}`,
    image: `https://cdn.test/w${n}.jpg`,
    priceMin: 185000 + n * 1000,
    compareAt: null,
    /*
     * Deliberately NOT a brand the preset names. The first fixture used
     * "Rolex", so "the brand wall names Rolex" was satisfied by the vendor
     * line on every product card -- and deleting the brand wall entirely
     * still passed. A fixture must not be able to answer for the thing
     * under test.
     */
    vendor: "Maison",
    variantId: `v-${n}`,
    variantCount: 1,
    available: 3,
  });
  const cards = [1, 2, 3, 4, 5, 6, 7, 8].map(card);
  const rows = {};
  for (const h of handles) rows[h] = cards;
  return {
    collections: [...handles].map((h) => ({
      handle: h,
      title: h.replace(/-/g, " "),
      image: `https://cdn.test/${h}.jpg`,
      productCount: 8,
      ownImage: true,
    })),
    rows,
    newArrivals: cards,
    reviews: [
      { id: "r1", name: "Nour", productRating: 5, comment: "Exactly as described." },
      { id: "r2", name: "Omar", productRating: 5, comment: "Arrived next day in Cairo." },
    ],
    lives: [],
    payments: [],
  };
}

const draw = (theme, data, ar) =>
  renderToStaticMarkup(
    React.createElement(AppHome, { theme, data, ar, showPlaceholders: true, where: "home" }),
  );

for (const key of PRESET_KEYS) {
  const label = APP_PRESETS[key].en;
  const theme = presetTheme(key);
  const data = catalogFor(theme);

  for (const ar of [false, true]) {
    const lang = ar ? "Arabic" : "English";
    let html = "";
    let threw = null;
    try { html = draw(theme, data, ar); } catch (e) { threw = e; }
    ok(`${label} renders in ${lang} without throwing`, !threw, threw?.message);
    if (threw) continue;

    ok(`${label}/${lang}: it produced a page`, html.length > 4000, `${html.length} bytes`);
    /*
     * showPlaceholders is on, so an empty section says so in words rather than
     * disappearing. That is exactly what has to be zero.
     */
    const placeholders = (html.match(/No .*? yet|لا .*? بعد|No collections yet/g) ?? []);
    ok(`${label}/${lang}: no section came out empty`, placeholders.length === 0,
       placeholders.join(" | "));

    // The shop's own words reached the screen.
    for (const word of ["Find Your Style", "Best Sellers", "Shop By Shade", "Icons for Every Moment"])
      ok(`${label}/${lang}: "${word}" is on the page`, html.includes(word));
    ok(`${label}/${lang}: the benefits strip is there`, /Cash on delivery/i.test(html));

    // The colours reached it too, which is what the preset is for.
    ok(`${label}/${lang}: the accent is in the markup`,
       html.toLowerCase().includes(theme.settings.accent.toLowerCase()));
    ok(`${label}/${lang}: BeautyBar's terracotta is not`,
       !html.toLowerCase().includes("#c1674a"));
  }

  /*
   * ---------------------------------------------------------------------
   * Each section ALONE.
   *
   * On the whole page every check leaks: "Rolex" is in the brand wall, in the
   * "Explore Rolex" rail heading, and in a collection title, so deleting the
   * brand wall outright still passed a test for the word. Rendering one block
   * at a time is the only way a per-section assertion means what it says.
   */
  for (const block of theme.blocks) {
    const one = { ...theme, blocks: [block] };
    let solo = "";
    let soloThrew = null;
    try { solo = draw(one, data, false); } catch (e) { soloThrew = e; }
    const where = `${label}: ${block.type} (${block.id})`;
    ok(`${where} renders alone`, !soloThrew, soloThrew?.message);
    if (soloThrew) continue;
    ok(`${where} is not a placeholder`,
       !/No .*? yet|لا .*? بعد/.test(solo),
       (solo.match(/No .*? yet|لا .*? بعد/g) ?? []).join(" | "));
    ok(`${where} drew something`, solo.replace(/<[^>]*>/g, "").trim().length > 0);

    // A rail with a heading and no products looks finished and sells nothing.
    if (block.type === "collection_row" || block.type === "new_arrivals") {
      const n = (solo.match(/Oyster Piece/g) ?? []).length;
      ok(`${where} actually holds products`, n >= 4, `${n} cards`);
    }
    // ...and a list section has to show its own entries, not just its title.
    const items = block.settings.items ?? [];
    if (items.length) {
      const labels = items.map((i) => i.label ?? i.title ?? i.heading ?? "").filter(Boolean);
      // React escapes the text it renders, so "Jacob & Co" is in the markup as
      // "Jacob &amp; Co". Comparing raw reported a missing brand that was there.
      const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
      const missing = labels.filter((l) => !solo.includes(l) && !solo.includes(esc(l)));
      ok(`${where} shows all ${labels.length} of its entries`,
         labels.length > 0 && missing.length === 0,
         `missing: ${missing.join(", ")}`);
    }
  }

  /*
   * A real shop will not have every handle. The sections that point at a
   * missing collection must go quiet, not take the screen down -- this is the
   * state her app is actually in until the handles are re-pointed.
   */
  const bare = { collections: [], rows: {}, newArrivals: [], reviews: [], lives: [], payments: [] };
  let threw = null;
  try { draw(theme, bare, false); } catch (e) { threw = e; }
  ok(`${label} survives a catalogue with none of its collections`, !threw, threw?.message);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
