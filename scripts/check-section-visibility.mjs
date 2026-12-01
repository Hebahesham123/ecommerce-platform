// Hiding and removing a section, the way Shopify's customizer does it.
//
// The rule worth testing is the three-valued one: "not set" means whatever the
// theme author said, which is what lets a merchant switch ON a section shipped
// disabled and have that survive a reload. A plain boolean cannot tell "she
// hid it" from "she has not decided", and the theme's own choice would win
// forever.
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { pathToFileURL } from "url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
// Normalised on the way in: git checks these files out with CRLF on Windows,
// and an assertion that matches across a line break would otherwise pass or
// fail depending on which machine cloned the repo.
const read = (p) =>
  fs.readFileSync(path.join(ROOT, p), "utf8").split("\r\n").join("\n");

// theme-schema.ts imports nothing, so node runs the real module.
const { sectionHidden, sectionRemoved, buildThemeMap } =
  await import(pathToFileURL(path.join(ROOT, "src/lib/theme-schema.ts")).href);

let pass = 0, fail = 0;
const is = (name, got, want) => {
  if (JSON.stringify(got) === JSON.stringify(want)) { pass++; console.log("  ok   " + name); }
  else { fail++; console.log(`  FAIL ${name}\n         got  ${JSON.stringify(got)}\n         want ${JSON.stringify(want)}`); }
};
const ok = (name, cond, extra = "") => {
  if (cond) { pass++; console.log("  ok   " + name); }
  else { fail++; console.log("  FAIL " + name + (extra ? "  -> " + extra : "")); }
};

console.log("\nthe eye\n");

is("a section nobody has touched renders", sectionHidden(undefined, false), false);
is("an empty override is not a decision", sectionHidden({}, false), false);
is("settings alone do not hide it", sectionHidden({ settings: { a: 1 } }, false), false);
is("hidden renders nothing", sectionHidden({ hidden: true }, false), true);
is("shown again renders", sectionHidden({ hidden: false }, false), false);

// The theme author's own "disabled": true in the template JSON.
is("a section the theme ships off stays off", sectionHidden(undefined, true), true);
is("…and an empty override does not switch it on", sectionHidden({}, true), true);
// The reason hidden is three-valued: this case.
is("…but the merchant can switch it on, and that sticks",
   sectionHidden({ hidden: false }, true), false);
is("…and hiding it as well is not a contradiction",
   sectionHidden({ hidden: true }, true), true);

console.log("\nthe bin\n");

is("removed renders nothing", sectionHidden({ removed: true }, false), true);
is("…even when the eye says show", sectionHidden({ removed: true, hidden: false }, false), true);
is("…and on a section the theme shipped on", sectionHidden({ removed: true }, false), true);
is("removed is removed", sectionRemoved({ removed: true }), true);
is("hidden is not removed", sectionRemoved({ hidden: true }), false);
is("nothing is not removed", sectionRemoved(undefined), false);
// Putting it back must restore HER settings, not the theme's defaults, so the
// flag has to sit beside them rather than replace them.
is("the bin keeps the settings beside the flag",
   sectionRemoved({ removed: false, settings: { heading: "Sale" } }), false);

console.log("\nthe theme's own flag reaches the customizer\n");

// A one-section theme, as the parser sees it.
const theme = {
  "templates/index.json": JSON.stringify({
    order: ["hero", "ticker"],
    sections: {
      hero: { type: "hero-banner", settings: { heading: "Sahel" } },
      ticker: { type: "offer-ticker-bar", disabled: true },
    },
  }),
  "sections/hero-banner.liquid":
    `<h1>{{ section.settings.heading }}</h1>{% schema %}{"name":"Sahel Hero","settings":[{"id":"heading","type":"text","label":"Heading"},{"id":"cta","type":"url","label":"Button"}]}{% endschema %}`,
  // No settings at all: the kind of section the panel used to leave out, and
  // exactly the kind a merchant wants gone.
  "sections/offer-ticker-bar.liquid":
    `<div>offers</div>{% schema %}{"name":"Offer + Live Ticker","settings":[]}{% endschema %}`,
};

const map = buildThemeMap(theme);
const hero = map.sections.find((s) => s.type === "hero-banner");
const ticker = map.sections.find((s) => s.type === "offer-ticker-bar");

ok("both sections are in the map, settings or not", Boolean(hero && ticker));
is("a section the theme ships on is not disabled", hero.disabled, false);
is("a section the theme ships off is", ticker.disabled, true);
is("a section with no settings is still listed", ticker.name, "Offer + Live Ticker");
is("its key is the stable override key", ticker.key, "templates/index::ticker");
// Two instances of one section type must be hideable independently, which is
// what keying on the instance - not the type - buys.
is("the key is per instance, not per type", hero.key, "templates/index::hero");

console.log("\nthe renderer and the panel agree\n");

const render = read("src/lib/liquid-render.ts");
ok("the renderer asks the shared rule",
   /if \(sectionHidden\(override, instance\?\.disabled\)\) return "";/.test(render));
ok("…and no longer reads the theme's flag on its own",
   !/if \(instance\?\.disabled\) return "";/.test(render));
ok("…so a merchant's 'show' can beat the theme's 'disabled'",
   render.indexOf("const override = customization.sections[sectionKey(")
     < render.indexOf("if (sectionHidden(override"));
ok("nothing at all is emitted for a hidden section, not an empty wrapper",
   !/sectionHidden\([^)]*\)\) return `<div class="shopify-section/.test(render));

const ui = read("src/app/(admin)/online-store/themes/[id]/customize/customizer.tsx");
ok("the panel asks the same rule", /sectionHidden\(draft\.sections\[sec\.key\], sec\.disabled\)/.test(ui));
ok("and the same one for the bin", /sectionRemoved\(draft\.sections\[sec\.key\]\)/.test(ui));
ok("the eye writes an explicit true or false, never a deleted key",
   /function setHidden\(key: string, hidden: boolean\)[\s\S]{0,320}\{ \.\.\.d\.sections\[key\], hidden \}/.test(ui));
ok("the bin keeps the rest of the override",
   /function setRemoved\(key: string, removed: boolean\)[\s\S]{0,320}\{ \.\.\.d\.sections\[key\], removed \}/.test(ui));
ok("a removed section leaves the list", /\.filter\(\(s\) => !isRemoved\(s\)\)/.test(ui));
ok("…and can be put back", /\.filter\(\(s\) => isRemoved\(s\)\)/.test(ui) && /setRemoved\(sec\.key, false\)/.test(ui));
ok("a hidden section stays in the list, dimmed", /dimmed=\{isHidden\(sec\)\}/.test(ui));
// The panel used to list only sections with settings to edit. A section you
// cannot see is a section you cannot hide.
ok("every section is listed, not only the configurable ones",
   !/\.filter\(\s*\(s\) => s\.settings\.length > 0 \|\| s\.blocks\.some/.test(ui));
ok("a section with no settings says so rather than looking broken",
   /This section has no settings/.test(ui));
ok("both controls are reachable without a mouse hover",
   /aria-label=\{title\}/.test(ui));

// Nothing here writes a theme file: that is what makes a removal undoable.
const actions = read("src/app/(admin)/online-store/themes/[id]/customize/actions.ts");
ok("the customizer still only writes the override row",
   /from\("theme_customizations"\)/.test(actions) && !/from\("theme_files"\)/.test(actions));
ok("saving drops the rendered bundle, so the preview cannot go stale",
   /invalidateThemeBundle\(themeId\)/.test(actions));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
