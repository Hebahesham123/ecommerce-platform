// The parts of the /shop link fixes that are not pure functions.
//
// test:theme-links exercises the lookup and the URL pointers for real. What is
// left here is wiring: which filter loadMenus applies, what the proxy falls
// back to, and the two reasons an edited theme file used to take an hour to
// appear.
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");

let pass = 0, fail = 0;
const ok = (name, cond, extra = "") => {
  if (cond) { pass++; console.log("  ok   " + name); }
  else { fail++; console.log("  FAIL " + name + (extra ? "  -> " + extra : "")); }
};

const data = read("src/lib/storefront-data.ts");
const render = read("src/lib/liquid-render.ts");
const service = read("src/lib/theme-render-service.ts");
const codeActions = read("src/app/(admin)/online-store/themes/[id]/code/actions.ts");
const links = read("src/lib/theme-links.ts");

// ---- an empty menu is still a menu ------------------------------------------
// It used to be dropped, which made its handle unknown, which made linklists
// fall back to the main menu. A footer with nothing in it rendered 54 links.
ok("loadMenus keeps a menu with no items",
   /\.filter\(\(m\) => m\.handle\);/.test(data) && !/m\.items\.length > 0/.test(data));

// ---- the fallback that hid everything ---------------------------------------
ok("an unknown handle resolves to an EMPTY menu",
   /const emptyMenu = toMenu\(\{ handle: "", title: "", items: \[\] \}\);/.test(render)
   && /return emptyMenu;/.test(render));
ok("the main menu is only returned when it is asked for",
   !/return defaultMenu;/.test(render));
ok("a theme with no menus at all still gets one",
   /if \(!menusByHandle\["main-menu"\]\) menusByHandle\["main-menu"\] = defaultMenu;/.test(render));
ok("the descriptor trap agrees with the get trap",
   /value: emptyMenu/.test(render) && !/value: defaultMenu/.test(render));

// ---- link_list settings ------------------------------------------------------
ok("a link_list setting resolves through the same lookup the theme uses",
   /else if \(type === "link_list"\) resolved = menuFor\(raw\);/.test(render));
ok("and menuFor is the tested one",
   /menuFor as pickMenu/.test(render) && /pickMenu\(menusByHandle, key, emptyMenu\)/.test(render));
// The actual cause: a resolved menu stringified to its TITLE, so
// linklists[setting] looked up a title and found nothing.
ok("a resolved MENU stringifies to its handle",
   /preferHandle\s*\?\s*String\(r\.handle/.test(render)
   && /labelObj\(resolved, type === "link_list"\)/.test(render));
ok("everything else still stringifies to its title",
   /String\(r\.title \?\? r\.name \?\? r\.handle \?\? ""\)/.test(render));
ok("a key that arrives as an object still finds its menu in the proxy",
   /const h = handleOf\(prop\);/.test(render));

// ---- links to the platform's own pages --------------------------------------
ok("the built-in page list has one home",
   /export const BUILTIN_PAGE_TITLES/.test(links)
   && /from "@\/lib\/theme-links"/.test(read("src/lib/storefront-handler.ts")));
ok("the handler no longer keeps its own copy",
   !/"\/happy-customers": "Happy customers"/.test(read("src/lib/storefront-handler.ts")));
ok("the rewriter mounts them",
   /if \(mount && isBuiltinPagePath\(u\)\) return mount \+ u;/.test(render));
ok("a shopify:// pointer is resolved before being treated as external",
   /const fromUri = fromShopifyUri\(u\);/.test(render)
   && render.indexOf("const fromUri = fromShopifyUri(u)") < render.indexOf("EXTERNAL_RE.test(u)"));

// ---- an edited theme file appears now ---------------------------------------
// purgeThemeBundle was already called on save, so the bundle was rebuilt
// immediately - from a CDN that had been told the file was good for a year.
// Since theme sources stopped being public (check:theme-files), each file is
// read through the file store's API, which no CDN sits in front of: the
// current bytes, with no ?v= token needed.
ok("each file is read as it is now (the file store's API, not a cached public URL)",
   /return \[rel\(f\.path\), await readSource\(f\)\]/.test(service)
   && /async function readSource\(f: StoredFile\)[\s\S]{0,200}storage\.download\(BUCKET, where\)/.test(service)
   && !/fetch\(versionedFileUrl/.test(service));
// Saving goes through lib/theme-file-write (shared with the hardcoded-text tool).
const fileWrite = read("src/lib/theme-file-write.ts");
ok("and source files stop claiming a year",
   /writeThemeFile\(/.test(codeActions)
   && /const isSource = \/\\\.\(liquid\|json\)\$\/i\.test\(path\);/.test(fileWrite)
   && /cacheControl: isSource \? "60" : "31536000"/.test(fileWrite));
ok("saving purges the bundle", (codeActions.match(/await purgeThemeBundle\(themeId\)/g) ?? []).length >= 1);
ok("so does reverting", (codeActions.match(/await purgeThemeBundle\(themeId\)/g) ?? []).length >= 2);
ok("assets keep the long header, since they are versioned already",
   /withVersion/.test(render));

// ---- no theme has to know about any of this ---------------------------------
// She asked for none of this to be a theme edit: the theme already has its own
// direct-links fallback for the footer. When that was written the repo held no
// themes at all, so "themes/ is empty" was a fair proxy for "I did not touch
// the theme" -- and it stayed true until themes/montre landed, which is a new
// theme rather than an edit to a live one.
//
// The proxy is now wrong, but the property it guarded is not. What actually
// matters is that the built-in pages are reached through the rewriter above,
// so no theme hardcodes them. Checked against every theme in the repo, so it
// keeps holding as more arrive.
const themesDir = path.join(ROOT, "themes");
const themeNames = fs.existsSync(themesDir) ? fs.readdirSync(themesDir) : [];
const offenders = [];
for (const name of themeNames) {
  const walk = (dir) => {
    for (const f of fs.readdirSync(dir)) {
      const full = path.join(dir, f);
      if (fs.statSync(full).isDirectory()) walk(full);
      else if (/\.(liquid|json)$/i.test(f)) {
        const src = fs.readFileSync(full, "utf8").replace(/\{%-?\s*comment[\s\S]*?endcomment\s*-?%\}/g, "");
        if (/href="\/(pages|policies)\//.test(src)) {
          offenders.push(path.relative(ROOT, full).replace(/\\/g, "/"));
        }
      }
    }
  };
  walk(path.join(themesDir, name));
}
ok("no theme hardcodes a built-in page link; the rewriter owns them",
   offenders.length === 0, offenders.join(", "));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
