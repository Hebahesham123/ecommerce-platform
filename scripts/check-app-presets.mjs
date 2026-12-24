// A ready-made app theme for a second brand: Montre.
//
// `createBrand` normally copies the live theme, which is right for a seasonal
// theme and wrong for a second brand -- Montre built from BeautyBar starts as
// BeautyBar's wording and colours waiting to be deleted one field at a time.
// A preset is a whole AppTheme that is already the brand's.
//
// Most of what follows is about two things that are easy to get wrong and
// invisible until a shopper hits them:
//
//   1. CONTRAST. In this app `accent` is a text colour in 18 places and a
//      background with hardcoded white text in 18 more -- the ADD button,
//      stock badges, the bag counter. Montre's own gold (#CA9B4C) is 2.5:1
//      against white, so using it raw would leave the Add-to-bag label on
//      every product card close to unreadable. Each pairing is measured here.
//
//   2. LEAKAGE. A preset that quietly keeps a BeautyBar string or colour is
//      worse than no preset, because it looks finished. The whole theme is
//      scanned, not the fields anyone remembered to check.
//
// The preset is loaded and RUN, not matched as source text, so what is tested
// is the theme it actually builds.
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { loadLib, REPO } from "./lib/real-renderer.mjs";

const read = (rel) => fs.readFileSync(path.join(REPO, rel), "utf8");

let pass = 0, fail = 0;
const ok = (name, cond, extra = "") => {
  if (cond) { pass++; console.log("  ok   " + name); }
  else { fail++; console.log("  FAIL " + name + (extra ? "\n         " + extra : "")); }
};

const presets = loadLib("app-theme-presets.ts");
const appTheme = loadLib("app-theme.ts");
const { presetTheme, APP_PRESETS, PRESET_KEYS, MONTRE_ACCENT, MONTRE_GOLD } = presets;
const { DEFAULT_TABS, DEFAULT_SETTINGS, BLOCK_META, ITEM_FIELDS, normalizeTheme } = appTheme;

// ---- Colour maths (WCAG 2.1 relative luminance) -----------------------------
const chan = (hex, i) => {
  const c = parseInt(hex.slice(i, i + 2), 16) / 255;
  return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};
const lum = (hex) => 0.2126 * chan(hex, 1) + 0.7152 * chan(hex, 3) + 0.0722 * chan(hex, 5);
const contrast = (a, b) => {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
};
/** Hue in degrees, so "a darkened version of their gold" can be checked. */
const hue = (hex) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
  if (!d) return 0;
  const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return ((h * 60) % 360 + 360) % 360;
};

// ---- It builds --------------------------------------------------------------
ok("there is at least one preset", PRESET_KEYS.length >= 1);
ok("montre is one of them", PRESET_KEYS.includes("montre"));
ok("every preset key has a label in both languages",
   PRESET_KEYS.every((k) => APP_PRESETS[k]?.ar && APP_PRESETS[k]?.en));
ok("an unknown key is null, not a throw", presetTheme("nope") === null);
ok("null is null", presetTheme(null) === null && presetTheme(undefined) === null);
ok("a non-string is null", presetTheme({}) === null && presetTheme(7) === null);

const T = presetTheme("montre");
ok("the preset is a whole theme",
   T && T.settings && Array.isArray(T.blocks) && Array.isArray(T.tabs) && T.screens);
ok("two calls do not share state",
   presetTheme("montre").blocks !== T.blocks && presetTheme("montre").settings !== T.settings);
/*
 * insertTheme writes normalizeTheme(preset), so anything normalizeTheme drops
 * never reaches the database -- the preset would look right here and arrive
 * gutted. This is the assertion that the preset is actually storable.
 */
const N = normalizeTheme(T);
ok("it survives normalizeTheme with every block intact",
   N.blocks.length === T.blocks.length &&
   N.blocks.map((b) => b.type).join() === T.blocks.map((b) => b.type).join());
ok("...and every item inside them",
   N.blocks.map((b) => (b.settings.items ?? []).length).join() ===
   T.blocks.map((b) => (b.settings.items ?? []).length).join());
ok("...and every setting",
   Object.keys(T.settings).every((k) => JSON.stringify(N.settings[k]) === JSON.stringify(T.settings[k])));
ok("...and the screen colours",
   N.screens.collection.heroAccent === T.screens.collection.heroAccent &&
   N.screens.product.accentColor === T.screens.product.accentColor);

// ---- The colours are Montre's own -------------------------------------------
/*
 * Read from montre.shopping's own stylesheet, not guessed:
 *   --bg #14110e  --ink #14110E  --ink2 #55504A  --gold #CA9B4C
 *   --goldl #E3CFA6  --goldw #F8F1E3  --line #E9E2D6
 */
ok("the page sits on the shop's cream", T.settings.background.toUpperCase() === "#F8F1E3");
ok("the header is the shop's near-black", T.settings.headerBg.toUpperCase() === "#14110E");
ok("the collection hero starts from it too",
   T.screens.collection.heroFrom.toUpperCase() === "#14110E");
ok("the real gold is kept where it sits on the dark hero",
   T.screens.collection.heroAccent.toUpperCase() === MONTRE_GOLD.toUpperCase());
ok("hairlines are the shop's own", T.screens.collection.lineColor.toUpperCase() === "#E9E2D6");
ok("soft type is the shop's own ink2", T.screens.product.mutedColor.toUpperCase() === "#55504A");
ok("type is the shop's ink", T.screens.product.inkColor.toUpperCase() === "#14110E");
/*
 * The accent is a DERIVED colour and that has to stay deliberate: same hue as
 * their gold, dark enough to carry white text.
 */
ok("the accent is the same hue as the shop's gold, not another colour",
   Math.abs(hue(MONTRE_ACCENT) - hue(MONTRE_GOLD)) < 4,
   `${hue(MONTRE_ACCENT).toFixed(1)}° vs ${hue(MONTRE_GOLD).toFixed(1)}°`);
ok("but it is darker than the raw gold", lum(MONTRE_ACCENT) < lum(MONTRE_GOLD));
ok("and the theme uses the derived one, not the raw gold",
   T.settings.accent.toUpperCase() === MONTRE_ACCENT.toUpperCase() &&
   T.settings.accent.toUpperCase() !== MONTRE_GOLD.toUpperCase());

// ---- Contrast, the thing that actually breaks -------------------------------
/*
 * `accent` is drawn as a background with className "text-white" in app-home,
 * so this is the ADD button and the stock badge, not a nicety.
 */
ok("white text on the accent reads (WCAG AA)",
   contrast(T.settings.accent, "#FFFFFF") >= 4.5,
   `${contrast(T.settings.accent, "#FFFFFF").toFixed(2)}:1`);
ok("the raw gold would NOT have, which is why it is not the accent",
   contrast(MONTRE_GOLD, "#FFFFFF") < 4.5,
   `${contrast(MONTRE_GOLD, "#FFFFFF").toFixed(2)}:1`);
ok("the accent as text reads on the page",
   contrast(T.settings.accent, T.settings.background) >= 4.5,
   `${contrast(T.settings.accent, T.settings.background).toFixed(2)}:1`);
ok("the accent as text reads on a product card",
   contrast(T.settings.accent, T.settings.cardPhotoBg) >= 4.5);
ok("the header's type reads on the header",
   contrast(T.settings.headerInk, T.settings.headerBg) >= 4.5,
   `${contrast(T.settings.headerInk, T.settings.headerBg).toFixed(2)}:1`);
ok("the gold on the dark collection hero reads",
   contrast(T.screens.collection.heroAccent, T.screens.collection.heroFrom) >= 4.5,
   `${contrast(T.screens.collection.heroAccent, T.screens.collection.heroFrom).toFixed(2)}:1`);
ok("a price reads on a collection card",
   contrast(T.screens.collection.priceColor, T.screens.collection.cardBg) >= 4.5,
   `${contrast(T.screens.collection.priceColor, T.screens.collection.cardBg).toFixed(2)}:1`);
ok("the product name reads on the collection page",
   contrast(T.screens.collection.inkColor, T.screens.collection.pageBg) >= 4.5);
ok("soft type on the product page still reads",
   contrast(T.screens.product.mutedColor, T.screens.product.pageBg) >= 4.5,
   `${contrast(T.screens.product.mutedColor, T.screens.product.pageBg).toFixed(2)}:1`);
/*
 * The hero gradient runs heroFrom -> heroTo, so the gold has to hold at BOTH
 * ends; checking one end is how a gradient ships half-legible.
 */
ok("the gold holds at the other end of the hero gradient too",
   contrast(T.screens.collection.heroAccent, T.screens.collection.heroTo) >= 4.5,
   `${contrast(T.screens.collection.heroAccent, T.screens.collection.heroTo).toFixed(2)}:1`);

// ---- Nothing of BeautyBar is left -------------------------------------------
const deep = JSON.stringify(T);
for (const leak of ["BeautyBar", "BEAUTY", "Sahel", "#c1674a", "#f3ede5", "#d08159", "#b0603e", "#9d6540"])
  ok(`no "${leak}" anywhere in the theme`, !deep.toLowerCase().includes(leak.toLowerCase()));
ok("the store is named Montre", T.settings.storeName === "Montre");
ok("the wordmark is Montre's", T.settings.logoText === "MONTRE");
/*
 * One word, so the accent half is empty rather than split where the shop never
 * splits it -- but empty ON PURPOSE, so it must not be BAR by accident.
 */
ok("and its accent half is empty, not BeautyBar's", T.settings.logoAccentText === "");
ok("the search hint is one of their watches, not a sandal",
   /rolex|cartier|patek|datejust/i.test(T.settings.searchPlaceholder));
ok("the serif belongs to this shop (Cormorant Garamond register)",
   T.settings.titleFont === "serif");

// ---- What she asked not to change -------------------------------------------
/*
 * "dont change nave bar and banners ande header". The tab bar is untouched,
 * and the header keeps every control it has; what changes is the words in it
 * and the colours behind it.
 */
ok("the nav bar is exactly the default tab bar",
   JSON.stringify(T.tabs) === JSON.stringify(DEFAULT_TABS));
ok("and it is a copy, so editing the theme cannot mutate the default",
   T.tabs !== DEFAULT_TABS && T.tabs[0] !== DEFAULT_TABS[0]);
for (const key of ["showSearch", "showWishlist", "showBag", "menuHandle"])
  ok(`the header keeps its ${key}`, T.settings[key] === DEFAULT_SETTINGS[key]);
ok("the announcement bar is left off, as it is today",
   T.settings.announcementEnabled === false && T.settings.announcement === "");
ok("no section type was invented for this",
   T.blocks.every((b) => BLOCK_META[b.type]));

// ---- The sections are the shop's own home page ------------------------------
const types = T.blocks.map((b) => b.type);
ok("the sections run in the shop's own order",
   types.join(" ") ===
   "promo_bar hero trust_badges categories split collection_row cards pick_colour brand_wall collection_row collection_row split reviews",
   types.join(" "));
ok("every block has a unique id", new Set(T.blocks.map((b) => b.id)).size === T.blocks.length);
ok("every item has an id", T.blocks.every((b) => (b.settings.items ?? []).every((i) => i.id)));
ok("item ids are unique inside their block",
   T.blocks.every((b) => {
     const ids = (b.settings.items ?? []).map((i) => i.id);
     return new Set(ids).size === ids.length;
   }));
/*
 * A field the block does not have is silently never rendered -- the commonest
 * way a hand-written preset looks finished and shows nothing.
 */
for (const b of T.blocks) {
  const spec = ITEM_FIELDS[b.type];
  const items = b.settings.items ?? [];
  if (!spec || !items.length) continue;
  const allowed = new Set([...spec.map((f) => f.key), "id"]);
  const strays = [...new Set(items.flatMap((i) => Object.keys(i)))].filter((k) => !allowed.has(k));
  ok(`${b.type} items only carry fields that block has`, strays.length === 0, strays.join(", "));
}
ok("every handle is a usable handle",
   T.blocks.every((b) =>
     [b.settings.handle, ...(b.settings.items ?? []).map((i) => i.handle)]
       .filter((h) => typeof h === "string" && h)
       .every((h) => /^[a-z0-9][a-z0-9-]*$/.test(h))));
/*
 * Pictures are left empty deliberately: the editor flags an empty image, and a
 * stock photo of someone else's watch is worse than a gap that says "put the
 * watch here".
 */
ok("no picture is invented",
   T.blocks.every((b) => (b.settings.items ?? []).every((i) => (i.imageUrl ?? "") === "")));
ok("the shades are real watch finishes",
   (T.blocks.find((b) => b.type === "pick_colour").settings.items ?? [])
     .every((i) => /^#[0-9A-Fa-f]{6}$/.test(i.color) && i.label));
ok("the brand wall names the houses the shop sells",
   ["rolex", "cartier", "patek-philippe"].every((h) =>
     (T.blocks.find((b) => b.type === "brand_wall").settings.items ?? [])
       .some((i) => i.handle === h)));
ok("the benefits strip says what the shop promises",
   /cash on delivery/i.test(JSON.stringify(T.blocks.find((b) => b.type === "trust_badges"))));

// ---- Wiring -----------------------------------------------------------------
const service = read("src/lib/app-theme-service.ts");
ok("createBrand takes a preset", /createBrand\([\s\S]{0,200}?preset\?: PresetKey \| null/.test(service));
ok("createTheme takes a preset", /createTheme\([\s\S]{0,220}?preset\?: PresetKey \| null/.test(service));
/*
 * The preset has to WIN over the copy. If the copy is still consulted, a new
 * Montre brand is BeautyBar with a Montre name -- the exact thing this exists
 * to avoid, and it would look like it worked.
 */
/*
 * Anchored to the ASSIGNMENT, not to the surrounding shape. The first version
 * matched "const preset = presetTheme(...)" plus the "if (!source)" fallback,
 * which both survive `let source = null` -- so the mutation that makes a new
 * Montre brand come out as a copy of BeautyBar passed.
 */
ok("a preset wins over copying the live theme in createBrand",
   /let source: AppTheme \| null = preset;/.test(service) &&
   /if \(!source\) \{[\s\S]{0,220}?await readTheme\(sourceId\)/.test(service));
// `given` is an imported theme file, which beats a preset in turn -- a caller
// holding an actual theme has already decided what the row should be. The
// preset still beats copying the live theme, which is what this guards.
ok("and over copying in createTheme",
   /const source = given \?\? preset \?\? \(sourceId \? await readTheme\(sourceId\) : null\)/.test(service));
ok("a preset theme is named after the preset, not after what it did not copy",
   /APP_PRESETS\[opts\?\.preset as PresetKey\]\?\.en/.test(service));

const actions = read("src/app/(admin)/app/themes/actions.ts");
ok("the Add actions pass the preset through",
   /createBrand\(name, \{ preset: preset \?\? null \}\)/.test(actions) &&
   /createTheme\(appId, \{ preset: preset \?\? null \}\)/.test(actions));
for (const name of [...actions.matchAll(/export async function (\w+)/g)].map((m) => m[1])) {
  const at = actions.indexOf(`export async function ${name}`);
  const next = actions.indexOf("export async function ", at + 1);
  ok(`${name} still calls requireAdmin`,
     /await require(?:Admin|Write|AnySection|Owner)\([^)]*\)/.test(actions.slice(at, next === -1 ? actions.length : next)));
}

const screen = read("src/app/(admin)/app/themes/page.tsx");
ok("the screen offers every preset, rather than naming one",
   /PRESET_KEYS\.map/.test(screen) && !/"montre"/.test(screen));
ok("it offers them for a new app and for a new theme",
   (screen.match(/PRESET_KEYS\.map/g) ?? []).length >= 2);
ok("plain Add still copies, by passing no preset",
   /addBrand\(name\.trim\(\), null\)/.test(screen) && /addTheme\(b\.id, null\)/.test(screen));
/*
 * ...and the preset buttons actually take the preset path. Checking only that
 * the buttons EXIST left them free to call the plain copy -- a Montre button
 * that makes a BeautyBar app, which is the whole failure, silently.
 */
ok("the new-app preset button creates from the preset",
   /onClick=\{\(\) => onAddPresetBrand\(key\)\}/.test(screen) &&
   /function onAddPresetBrand[\s\S]{0,420}?addBrand\(name\.trim\(\), key\)/.test(screen));
ok("the new-theme preset button creates from the preset",
   /onClick=\{\(\) => run\(`brand:\$\{b\.id\}`, \(\) => addTheme\(b\.id, key\)\)\}/.test(screen));
ok("the button says what it does, in both languages",
   /app_preset_hint/.test(screen) &&
   /app_preset_hint:[\s\S]{0,260}?ar:[\s\S]{0,260}?en:/.test(read("src/lib/i18n.tsx")));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
