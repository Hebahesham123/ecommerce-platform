// Getting a theme back out of the dashboard, on both sides.
//
// The website side could be uploaded and never downloaded: a theme edited in
// the code editor existed in exactly one place, this deployment's storage
// bucket. The app side had no file at all, because an app theme is rows in a
// table rather than a folder of Liquid.
//
// Two different answers, deliberately, and each one is tested for the thing
// that would actually go wrong:
//
//   WEBSITE -- a route that streams a zip. The failure here is the file name:
//   her theme names are Arabic as often as not, and RFC 6266's plain
//   `filename=` is ASCII. Getting that wrong does not throw; it hands her a
//   download called something unreadable, or none at all.
//
//   APP -- an action that returns theme.json in a zip, and an import that
//   reads one back. The failure here is the round trip: a theme that exports
//   and re-imports as something subtly different is worse than no export,
//   because the copy she kept is not the thing she kept it for. So the round
//   trip is RUN against a real theme and a real zip, not matched as source.
import fs from "fs";
import path from "path";
import JSZip from "jszip";
import { loadLib, REPO } from "./lib/real-renderer.mjs";

const read = (rel) => fs.readFileSync(path.join(REPO, rel), "utf8");

let pass = 0, fail = 0;
const ok = (name, cond, extra = "") => {
  if (cond) { pass++; console.log("  ok   " + name); }
  else { fail++; console.log("  FAIL " + name + (extra ? "\n         " + extra : "")); }
};

const dl = loadLib("theme-download.ts");
const tf = loadLib("app-theme-file.ts");
const appTheme = loadLib("app-theme.ts");
const presets = loadLib("app-theme-presets.ts");

const {
  MAX_THEME_ZIP_BYTES, isJunkPath, zipEntryPath, asciiFileSlug,
  attachmentHeader, themeZipName, downloadProblem,
} = dl;
const {
  THEME_FILE_NAME, THEME_README_NAME, THEME_FILE_FORMAT, THEME_FILE_VERSION,
  buildThemeFile, parseThemeFile, pickThemeFile, importedThemeName, themeReadme,
} = tf;
const { normalizeTheme } = appTheme;
const { presetTheme } = presets;

const route = read("src/app/(admin)/online-store/themes/[id]/download/route.ts");
const appActions = read("src/app/(admin)/app/themes/actions.ts");
const appScreen = read("src/app/(admin)/app/themes/page.tsx");
const webScreen = read("src/app/(admin)/online-store/themes/page.tsx");
const service = read("src/lib/app-theme-service.ts");
const i18n = read("src/lib/i18n.tsx");
const pkg = JSON.parse(read("package.json"));

// =============================================================================
console.log("\n-- The zip's entry paths --");
// =============================================================================
// Storage keys are "<uuid>/layout/theme.liquid". Unzipping must give a theme
// folder, not a folder named after a UUID.
ok("the prefix is stripped", zipEntryPath("abc", "abc/layout/theme.liquid") === "layout/theme.liquid");
ok("a nested path keeps its folders", zipEntryPath("abc", "abc/assets/img/hero.jpg") === "assets/img/hero.jpg");
ok("a leading slash on the key is tolerated", zipEntryPath("abc", "/abc/x.liquid") === "x.liquid");
ok("a trailing slash on the prefix is tolerated", zipEntryPath("abc/", "abc/x.liquid") === "x.liquid");
ok("the prefix itself is not an entry", zipEntryPath("abc", "abc") === "");
// The one that matters: a path outside the prefix must not be zipped at all.
// Returning the full path instead would put another theme's file in her zip.
ok("a path outside the prefix is dropped", zipEntryPath("abc", "abd/x.liquid") === "");
ok("a prefix that is only a name-prefix is dropped", zipEntryPath("abc", "abcdef/x.liquid") === "");
ok("no prefix means the path as-is", zipEntryPath("", "layout/theme.liquid") === "layout/theme.liquid");

console.log("\n-- Junk --");
ok("__MACOSX at the root", isJunkPath("__MACOSX/theme.liquid") === true);
ok("__MACOSX nested", isJunkPath("a/__MACOSX/b") === true);
ok(".DS_Store", isJunkPath("assets/.DS_Store") === true);
ok("a .git directory", isJunkPath(".git/config") === true && isJunkPath("a/.git/config") === true);
ok("Thumbs.db, any case", isJunkPath("assets/thumbs.db") === true);
ok("a real theme file is not junk", isJunkPath("layout/theme.liquid") === false);
ok("a file merely mentioning git is not junk", isJunkPath("snippets/github-icon.liquid") === false);

// =============================================================================
console.log("\n-- The download's file name --");
// =============================================================================
ok("a plain name", themeZipName("Dawn") === "Dawn.zip");
ok("a name that already ends in .zip is not doubled", themeZipName("Dawn.zip") === "Dawn.zip");
ok("an empty name still has one", themeZipName("") === "theme.zip" && themeZipName(null) === "theme.zip");

ok("ascii slug lowercases and joins", asciiFileSlug("Montre Watches") === "montre-watches");
ok("ascii slug drops punctuation", asciiFileSlug("Jacob & Co.!") === "jacob-co");
// The real case: her theme names are Arabic, and an Arabic name has no ASCII
// to slug. It must fall back, not return "" and build "-theme.zip".
ok("an Arabic name falls back", asciiFileSlug("مظهر مونتر") === "theme");
ok("the fallback is the caller's", asciiFileSlug("مظهر مونتر", "app") === "app");
ok("an empty fallback is honoured", asciiFileSlug("مظهر", "") === "");

console.log("\n-- Content-Disposition --");
const ascii = attachmentHeader("Dawn.zip");
ok("it is an attachment", /^attachment;/.test(ascii));
ok("an ASCII name appears verbatim", ascii.includes('filename="Dawn.zip"'), ascii);
ok("both forms are always sent", ascii.includes("filename*=UTF-8''"), ascii);

const arabic = attachmentHeader("مظهر مونتر.zip");
// The plain form must be ASCII-only or the header is malformed; the real name
// travels in filename*, which every current browser prefers.
const plain = arabic.match(/filename="([^"]*)"/)?.[1] ?? "";
ok("an Arabic name leaves the plain form ASCII", /^[\x20-\x7e]+$/.test(plain), plain);
ok("the plain form is still a zip", /\.zip$/.test(plain), plain);
ok("the real name survives in filename*", arabic.includes(encodeURIComponent("مظهر مونتر.zip")), arabic);

// Header injection: a quote or a newline in a theme name must not end up
// shaping the response's headers.
const nasty = attachmentHeader('a"; x=1\r\nSet-Cookie: y=2.zip');
ok("a newline cannot add a header", !/[\r\n]/.test(nasty), JSON.stringify(nasty));
/*
 * A quote on its OWN, which is the case the one above quietly does not test.
 *
 * A name carrying \r\n is already not printable ASCII, so the ASCII-range
 * check catches it and the stripping never runs. A plain `Heba"s theme` is
 * every byte printable, goes through as the plain form, and a quote there
 * closes `filename="` early -- a malformed header rather than an injected one,
 * but still a download the browser will not name correctly. Found by a
 * mutation that deleted the stripping and passed.
 */
const quoted = attachmentHeader('Heba"s theme.zip');
ok("a quote cannot close the plain form early", (quoted.match(/"/g) ?? []).length === 2, quoted);
ok(
  "and the plain value carries neither a quote nor a semicolon",
  (() => {
    const v = attachmentHeader('a"; b.zip').match(/filename="([^"]*)"/)?.[1] ?? null;
    return v !== null && !v.includes('"') && !v.includes(";");
  })(),
  attachmentHeader('a"; b.zip'),
);

// =============================================================================
console.log("\n-- Refusing a download before it starts --");
// =============================================================================
ok("an empty theme is refused", downloadProblem([]) === "theme_empty");
ok("a normal theme is allowed", downloadProblem([{ size: 1000 }, { size: 2000 }]) === null);
ok("the cap is well above any real theme", MAX_THEME_ZIP_BYTES > 100 * 1024 * 1024);
ok(
  "a theme over the cap is refused",
  downloadProblem([{ size: MAX_THEME_ZIP_BYTES }, { size: 1 }]) === "theme_too_big",
);
// The point of checking the sizes the listing already reported: a zip is
// assembled whole in memory, so an oversized theme must be refused before a
// byte is fetched rather than part-way through.
ok(
  "the total is what counts, not one file",
  downloadProblem(Array.from({ length: 40 }, () => ({ size: MAX_THEME_ZIP_BYTES / 20 }))) === "theme_too_big",
);
ok("a missing size counts as zero rather than NaN", downloadProblem([{ size: undefined }]) === null);

// =============================================================================
console.log("\n-- The app theme file, round trip --");
// =============================================================================
const montre = presetTheme("montre");
ok("the preset loaded, so there is a real theme to export", !!montre && montre.blocks.length > 0);

const text = buildThemeFile(montre, { name: "Montre", app: "Montre" });
ok("the file is JSON", (() => { try { JSON.parse(text); return true; } catch { return false; } })());
const envelope = JSON.parse(text);
ok("it names its format", envelope.format === THEME_FILE_FORMAT);
ok("it names its version", envelope.version === THEME_FILE_VERSION);
ok("it carries the theme's name", envelope.name === "Montre");
ok("it says when it was exported", typeof envelope.exportedAt === "string" && envelope.exportedAt.length > 10);

const back = parseThemeFile(text);
ok("it parses", back.ok === true, back.ok ? "" : back.error);
ok("the name comes back", back.ok && back.name === "Montre");

// THE round trip. Not "it parsed" -- the theme that comes out has to be the
// theme that went in, field for field, or the copy she kept is not the thing
// she kept it for.
const landed = normalizeTheme(back.ok ? back.theme : null);
const normalisedSource = normalizeTheme(montre);
ok(
  "the theme that comes back is the theme that went in",
  JSON.stringify(landed) === JSON.stringify(normalisedSource),
  (() => {
    const a = JSON.stringify(landed), b = JSON.stringify(normalisedSource);
    for (let i = 0; i < Math.max(a.length, b.length); i += 1) {
      if (a[i] !== b[i]) return `diverges at ${i}: ...${a.slice(i - 60, i + 60)}  vs  ...${b.slice(i - 60, i + 60)}`;
    }
    return "";
  })(),
);
ok("every block survived", landed.blocks.length === montre.blocks.length, `${landed.blocks.length} vs ${montre.blocks.length}`);
ok("the block order survived", landed.blocks.map((b) => b.kind).join(",") === montre.blocks.map((b) => b.kind).join(","));
ok("the tab bar survived", JSON.stringify(landed.tabs) === JSON.stringify(normalisedSource.tabs));
ok("the screens survived", JSON.stringify(landed.screens) === JSON.stringify(normalisedSource.screens));
ok("the colours survived", landed.settings.accent === montre.settings.accent && landed.settings.headerBg === montre.settings.headerBg);

console.log("\n-- A file that is not a theme --");
ok("not JSON at all", parseThemeFile("<html>").error === "theme_file_unreadable");
ok("empty", parseThemeFile("").error === "theme_file_unreadable");
ok("JSON, but an array", parseThemeFile("[]").error === "theme_file_wrong_kind");
ok("JSON, but null", parseThemeFile("null").error === "theme_file_wrong_kind");
// The one that matters most: some unrelated JSON must be refused, not fed to
// normalizeTheme. Accepting it would fill the screen with defaults that look
// like a theme and are not hers.
ok(
  "unrelated JSON is refused, not defaulted",
  parseThemeFile(JSON.stringify({ name: "x", version: 1, theme: {} })).error === "theme_file_wrong_kind",
);
ok(
  "the right envelope with no theme is refused",
  parseThemeFile(JSON.stringify({ format: THEME_FILE_FORMAT, version: 1 })).error === "theme_file_wrong_kind",
);
ok(
  "a theme that is an array is refused",
  parseThemeFile(JSON.stringify({ format: THEME_FILE_FORMAT, version: 1, theme: [] })).error === "theme_file_wrong_kind",
);
ok(
  "a newer file says so rather than half-reading",
  parseThemeFile(JSON.stringify({ format: THEME_FILE_FORMAT, version: 99, theme: {} })).error === "theme_file_too_new",
);
// Greater, not different: an older file still has to read, which is the whole
// point of keeping one.
ok(
  "an older file still reads",
  parseThemeFile(JSON.stringify({ format: THEME_FILE_FORMAT, version: 0, theme: { settings: {} } })).ok === true,
);
ok(
  "a hand-edited theme is accepted and normalised, not refused",
  (() => {
    const edited = parseThemeFile(
      JSON.stringify({ format: THEME_FILE_FORMAT, version: 1, theme: { settings: { accent: "not a colour" }, blocks: "nope" } }),
    );
    if (!edited.ok) return false;
    const t = normalizeTheme(edited.theme);
    return /^#[0-9a-f]{6}$/i.test(t.settings.accent) && Array.isArray(t.blocks);
  })(),
);

// =============================================================================
console.log("\n-- theme.json inside a real zip --");
// =============================================================================
ok("the file is named theme.json", THEME_FILE_NAME === "theme.json");
ok("at the root", pickThemeFile(["theme.json", "README.txt"]) === "theme.json");
// A merchant who unzips, edits and zips again gets a folder wrapper for free
// from every operating system's right-click menu. Refusing that zip would
// refuse the one she is most likely to make.
ok("inside a folder", pickThemeFile(["montre-theme/theme.json"]) === "montre-theme/theme.json");
ok("the shallowest wins", pickThemeFile(["a/b/theme.json", "theme.json"]) === "theme.json");
ok("macOS's shadow copy is ignored", pickThemeFile(["__MACOSX/theme.json", "x/theme.json"]) === "x/theme.json");
ok("a directory entry is not a file", pickThemeFile(["theme.json/"]) === null);
ok("a similarly named file is not it", pickThemeFile(["my-theme.json", "themes.json"]) === null);
ok("nothing at all", pickThemeFile([]) === null && pickThemeFile(null) === null);

// Built and read back the way the action does it, so JSZip's own key format is
// what pickThemeFile sees rather than a list written by hand. A previous theme
// zip shipped broken because PowerShell wrote backslash entry names that
// nothing could match -- that is the class of bug this catches.
const zip = new JSZip();
zip.file(THEME_FILE_NAME, buildThemeFile(montre, { name: "Montre", app: "Montre" }));
zip.file(THEME_README_NAME, themeReadme("Montre", "Montre"));
const bytes = await zip.generateAsync({ type: "nodebuffer" });
const reopened = await JSZip.loadAsync(bytes);
const keys = Object.keys(reopened.files);
ok("the zip holds exactly the two files", keys.length === 2, keys.join(","));
ok("no entry name has a backslash", keys.every((k) => !k.includes("\\")), keys.join(","));
const found = pickThemeFile(keys);
ok("theme.json is found in the real zip", found === THEME_FILE_NAME, keys.join(","));
const fromZip = parseThemeFile(await reopened.files[found].async("string"));
ok("and parses out of the real zip", fromZip.ok === true);
ok(
  "and is still the same theme after a real zip round trip",
  JSON.stringify(normalizeTheme(fromZip.ok ? fromZip.theme : null)) === JSON.stringify(normalisedSource),
);
const readme = await reopened.files[THEME_README_NAME].async("string");
ok("the note says how to put it back", /Import theme/.test(readme), readme.slice(0, 120));
ok("the note says it is not the app project", /Code -> Download/.test(readme));

console.log("\n-- Naming an imported theme --");
ok("a free name is used as-is", importedThemeName(["Default"], "Montre") === "Montre");
ok("a taken name is numbered", importedThemeName(["Montre"], "Montre") === "Montre (2)");
ok("case does not rescue a collision", importedThemeName(["montre"], "Montre") === "Montre (2)");
ok("it keeps counting", importedThemeName(["Montre", "Montre (2)"], "Montre") === "Montre (3)");
ok("a nameless file still gets a name", importedThemeName([], "") === "Imported theme");

// =============================================================================
console.log("\n-- The website route --");
// =============================================================================
ok("it is a GET", /export async function GET\(/.test(route));
// Caddy asks for the dashboard password first; this is the second lock, as on
// every admin action. A route handler is NOT covered by the (admin) layout.
ok("it guards on requireAdmin", /await require(?:Admin|Write|AnySection|Owner)\([^)]*\)/.test(route));
ok("and answers 401 rather than throwing", /catch \{[\s\S]{0,80}?401/.test(route));
ok("it is force-dynamic", /export const dynamic = "force-dynamic"/.test(route));
ok("the theme id is validated before anything is read", /\[0-9a-f-\]\{36\}/.test(route));
ok("it refuses an oversized theme from the listing", /downloadProblem\(files\)/.test(route));
ok("junk is filtered out", /isJunkPath\(/.test(route));
ok("paths are made relative with zipEntryPath", /zipEntryPath\(prefix/.test(route));
ok("a path outside the prefix is skipped, not zipped", /if \(!rel\) continue;/.test(route));
ok("it sets the attachment header", /"Content-Disposition": attachmentHeader\(/.test(route));
ok("as a zip", /"Content-Type": "application\/zip"/.test(route));
ok("and is never cached", /"Cache-Control": "no-store"/.test(route));
// All at once is 130 simultaneous requests at the storage provider, which is
// how a download becomes a rate-limit error instead of a file.
ok("downloads are run a few at a time, not all at once", /Math\.min\(6, queue\.length\)/.test(route));
// One unreadable file must not cost her the other hundred and twenty-nine --
// but she has to be told, or a silently short theme looks complete.
ok("an unreadable file is skipped", /if \(dlErr \|\| !data\) continue;/.test(route));
ok("and a short zip says so", /DOWNLOAD-NOTES\.txt/.test(route));
ok("a zip with nothing in it is an error, not an empty download", /got === 0/.test(route));

console.log("\n-- The app's export and import --");
// Named explicitly as well as guarded. A guard loop only checks whatever it
// finds, so an action renamed out from under it is one it never has to guard
// -- that exact mutation walked through an earlier version of this suite.
ok("both actions exist under the names the screen calls", /export async function exportAppTheme\(/.test(appActions) && /export async function importAppTheme\(/.test(appActions));
ok("export guards on requireAdmin", /export async function exportAppTheme\([\s\S]{0,260}?await require(?:Admin|Write|AnySection|Owner)\([^)]*\)/.test(appActions));
ok("import guards on requireAdmin", /export async function importAppTheme\([\s\S]{0,260}?await require(?:Admin|Write|AnySection|Owner)\([^)]*\)/.test(appActions));
ok("export writes theme.json", /zip\.file\(THEME_FILE_NAME, buildThemeFile\(/.test(appActions));
ok("export writes the note too", /zip\.file\(THEME_README_NAME, themeReadme\(/.test(appActions));
// The name carries both, or two brands' "Default" themes both arrive as
// default-theme.zip and the second is indistinguishable from the first.
ok("the zip is named for the app and the theme", /asciiFileSlug\(brand\?\.name[\s\S]{0,120}?asciiFileSlug\(label/.test(appActions));
// Everything in the file goes through the editor's own validator. Having a
// second opinion in the file format is how the two would drift apart.
ok("import normalises the file before it is stored", /from: normalizeTheme\(parsed\.theme\)/.test(appActions));
ok("import refuses a file that is not a theme", /if \(!parsed\.ok\) return \{ ok: false, error: parsed\.error \}/.test(appActions));
ok("import finds theme.json anywhere in the zip", /pickThemeFile\(Object\.keys\(zip\.files\)\)/.test(appActions));
ok("a bare theme.json is accepted too", /\\\.json\$\/i\.test\(file\.name\)/.test(appActions));
ok("an unopenable zip is a message, not a crash", /catch \{[\s\S]{0,90}?theme_file_unreadable/.test(appActions));
// Anchored to the closing paren: without it, the mutation that raised the cap
// to 4_000_000_000 still matched this regex and passed.
ok("the app project zip is refused by size rather than unzipped", /file\.size > 4_000_000\)/.test(appActions));
ok("the imported name cannot collide", /importedThemeName\(/.test(appActions));

// An import must never overwrite: it is how a wrong edit gets undone, so it
// must not itself be the thing that loses work.
ok("import creates a theme rather than updating one", /createTheme\(brandId, \{ name, from:/.test(appActions));
ok("and nothing in these two actions updates app_theme", !/\.update\(/.test(appActions));

console.log("\n-- createTheme takes a theme from outside the database --");
ok("the option exists", /from\?: AppTheme \| null;/.test(service));
// A caller holding an actual theme has already decided what the row should be,
// so `from` has to beat both the preset and the copy-the-live-theme default.
ok("a given theme wins over a preset", /const preset = given \? null : presetTheme\(/.test(service));
ok("a given theme wins over copying the live theme", /const source = given \?\? preset \?\?/.test(service));
ok("and it is still normalised on the way in", /const clean = from \? normalizeTheme\(from\) : normalizeTheme\(null\)/.test(service));
ok("it is still created unpublished", /insertTheme\(brandId, name, source, false\)/.test(service));

// =============================================================================
console.log("\n-- The buttons --");
// =============================================================================
ok("the app screen has a Download on each theme", /onClick=\{\(\) => onDownloadTheme\(th\)\}/.test(appScreen));
ok("which calls the export action", /await exportAppTheme\(th\.id\)/.test(appScreen));
ok("and saves the bytes as a file", /a\.download = res\.data\.name/.test(appScreen));
ok("the app screen has an Import on each app", /onClick=\{\(\) => onImport\(b\)\}/.test(appScreen));
ok("which posts the file to the app it was clicked on", /importAppTheme\(appId, fd\)/.test(appScreen));
// Choosing the same file twice in a row has to fire a change event, or a
// failed import cannot be retried with the same file.
ok("the file input clears itself", /e\.target\.value = "";/.test(appScreen));
ok("it accepts a zip", /accept="\.zip,\.json/.test(appScreen));

ok("the website's live theme has a Download", /themes\/\$\{current\.id\}\/download/.test(webScreen));
ok("every theme in the library has one too", /themes\/\$\{th\.id\}\/download/.test(webScreen));
// A link, not an action: a theme full of photography has no business
// travelling as base64 through the React payload.
ok("the website download is a plain link", /<a[\s\S]{0,160}?\/download`}/.test(webScreen));

console.log("\n-- Said in both languages --");
for (const key of [
  "download_theme", "import_theme", "theme_download_hint", "app_theme_download_hint",
  "theme_file_unreadable", "theme_file_wrong_kind", "theme_file_too_new", "theme_file_too_big",
  "theme_empty", "theme_too_big",
]) {
  const m = new RegExp(`\\b${key}: \\{[^}]*ar: "[^"]+"[^}]*en: "[^"]+"`, "s").exec(i18n);
  ok(`${key} is translated`, !!m);
}
// Every error the import can return has to reach the screen as a sentence.
for (const code of ["theme_file_unreadable", "theme_file_wrong_kind", "theme_file_too_new", "theme_file_too_big"]) {
  ok(`${code} is mapped on the screen`, new RegExp(`${code}: "${code}"`).test(appScreen));
}

ok("the suite is wired up", pkg.scripts["check:theme-download"] === "node scripts/check-theme-download.mjs");

console.log(`\n${pass} passed, ${fail} failed\n`);
process.exit(fail ? 1 : 0);
