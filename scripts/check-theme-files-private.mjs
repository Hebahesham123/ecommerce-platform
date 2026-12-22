// A theme's source is not public: /media/themes/ serves only what a browser
// loads (styles, scripts, images, fonts, media). Liquid, JSON settings and
// translations, HTML and the assembled bundle answer 404, and the website
// reads them through the file store's API instead.
//
// Not a substitute for `caddy validate` on the server. This pins the rule
// (the same list in the Caddyfile and src/lib/themes.ts), simulates it in the
// order Caddy runs it (handle_path strips /media, rewrite runs before
// respond), and checks that nothing in the app still reads a theme source by
// its public URL - that would break the storefront the moment the rule is on.
import fs from "fs";
import os from "os";
import path from "path";
import { createRequire } from "module";
import { fileURLToPath } from "url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");
let pass = 0, fail = 0;
const ok = (name, cond, extra = "") => {
  if (cond) { pass++; console.log("  ok   " + name); }
  else { fail++; console.log("  FAIL " + name + (extra ? "  -> " + extra : "")); }
};

const stubDir = fs.mkdtempSync(path.join(os.tmpdir(), "check-theme-files-"));
fs.writeFileSync(path.join(stubDir, "server-only.js"), "module.exports = {};\n");
const require = createRequire(path.join(ROOT, "package.json"));
const jiti = require("jiti")(path.join(ROOT, "package.json"), { alias: { "@/": path.join(ROOT, "src") + "/", "server-only": path.join(stubDir, "server-only.js") }, interopDefault: true, cache: false });
const T = jiti(path.join(ROOT, "src/lib/themes.ts"));

console.log("\n1. The Caddy rule\n");
const caddy = read("infra/server/Caddyfile");
const media = caddy.slice(caddy.indexOf("handle_path /media/* {"), caddy.indexOf("handle /health"));
const block = media.match(/@theme_source \{([\s\S]*?)\n\t\t\}/)?.[1] ?? "";
const where = block.match(/^\s*path_regexp (\S+)\s*$/m)?.[1];
const allow = block.match(/not path_regexp \(\?i\)(\S+)\s*$/m)?.[1];
ok("inside handle_path /media/*, with a 404 for it", Boolean(where && allow) && /respond @theme_source "Not found" 404/.test(media));
ok("before the request reaches the file store", media.indexOf("respond @theme_source") < media.indexOf("rewrite * /store-media{path}"));
ok("the same list as PUBLIC_THEME_FILE (src/lib/themes.ts)", allow && new RegExp(allow, "i").source === T.PUBLIC_THEME_FILE.source, `${allow} vs ${T.PUBLIC_THEME_FILE.source}`);

// Caddy: handle_path strips /media; rewrite runs before respond (directive
// order), so the matcher sees the rewritten path.
const seenByMatcher = (url) => "/store-media" + url.replace(/^\/media/, "").split("?")[0];
const blocked = (url) => {
  const p = seenByMatcher(url);
  return new RegExp(where).test(p) && !new RegExp(allow, "i").test(p);
};
const ID = "54a34617-4301-48c8-a432-a46342b5c91f";
for (const u of [`/media/themes/${ID}/sections/header.liquid`, `/media/themes/${ID}/layout/theme.liquid`, `/media/themes/${ID}/config/settings_data.json`, `/media/themes/${ID}/locales/ar.json`, `/media/themes/${ID}/templates/index.json`, `/media/themes/_bundles/${ID}.json`, `/media/themes/x/index.html`, `/media/themes//${ID}/config/settings_data.json`, `/media/themes/${ID}/sections/a.liquid?.css`, `/media/themes/${ID}/assets/x.js.liquid`, `/media/themes/${ID}/README.md`])
  ok(`404: ${u.replace(ID, "<id>")}`, blocked(u));
for (const u of [`/media/themes/${ID}/assets/theme.css?v=tp9fmg`, `/media/themes/${ID}/assets/app.js`, `/media/themes/${ID}/assets/logo.PNG`, `/media/themes/${ID}/assets/font.woff2`, `/media/themes/x/img/hero.jpg`, `/media/products/abc.jpg`, `/media/avatars/u.webp`, `/media/lives/v.mp4`])
  ok(`public: ${u.replace(ID, "<id>")}`, !blocked(u));

console.log("\n2. The app never reads a theme source by its public URL\n");
const rs = read("src/lib/theme-render-service.ts");
ok("renderer: Liquid/JSON through storage.download (readSource), no fetch of a file URL", /return \[rel\(f\.path\), await readSource\(f\)\]/.test(rs) && !/fetch\((versionedFileUrl|f\.url|target\.url)/.test(rs));
ok("renderer: a static (HTML) theme's page through storage.download too", /const html = await readSource\(target\);/.test(rs));
ok("readSource falls back to the path in the URL (bundles cached before storagePath)", /f\.storagePath \?\? storagePathOfUrl\(f\.url\)/.test(rs));
const insp = read("src/components/theme-inspector.tsx");
ok("theme inspector: text through readThemeFile (signed in), not fetch(node.url)", /readThemeFile\(themeId, node\.path\)/.test(insp) && !/fetch\(node\.url\)/.test(insp));
ok("theme inspector: «Open» only for public files", /isPublicThemeFile\(node\.path\) && \(/.test(insp));
ok("theme inspector: an HTML file previews with no scripts (srcDoc on our own address)", /srcDoc=\{htmlDoc\}/.test(insp) && /sandbox=""/.test(insp) && !/allow-scripts/.test(insp));
const code = read("src/app/(admin)/online-store/themes/[id]/code/actions.ts");
ok("code editor: reads through storage.download (unchanged)", /storage\.download\(BUCKET, `\$\{prefix\}\/\$\{path\}`\)/.test(code));
ok("customizer / hardcoded text / theme edits: theme-file-write reads through storage.download", /storage\.download\(BUCKET/.test(read("src/lib/theme-file-write.ts")));
// Anything else that fetches a theme file's public URL would break.
const offenders = [];
const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (/\.(ts|tsx)$/.test(e.name)) { const s = fs.readFileSync(p, "utf8"); if (/publicUrl\((BUCKET|"themes")/.test(s) && /\bfetch\(/.test(s) && !/theme-render-service|themes\/actions\.ts|themes\\actions\.ts/.test(p)) offenders.push(path.relative(ROOT, p)); } } };
walk(path.join(ROOT, "src"));
ok("no other module fetches a theme file by its public URL", !offenders.length, offenders.join(", "));
const S = jiti(path.join(ROOT, "src/lib/theme-render-service.ts"));
ok("storagePathOfUrl: public URL → bucket path", S.storagePathOfUrl(`https://h/media/themes/${ID}/sections/a%20b.liquid?v=1`) === `${ID}/sections/a b.liquid` && S.storagePathOfUrl("https://h/x/y") === null);

fs.rmSync(stubDir, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
