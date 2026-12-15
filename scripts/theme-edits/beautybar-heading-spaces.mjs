// Beauty Bar theme: a real space before each heading's accent <em>, and the
// offer bar's gap after its bold lead on the right side in RTL too.
//
// The theme writes `{{ heading }}{%- if heading_italic != blank -%} <em>` and
// the `-%}` eats every space after it, so the page says "Shop<em>By Category"
// ("ShopBy Category", "EveryBudget.", "In thedetails", ... in English; in
// Arabic the RTL shim adds its own space). A theme edit, not a platform
// change: each file goes through writeThemeFile, which keeps the uploaded
// original in theme_file_edits, so the code editor's Revert puts it back.
//
// The header logo is left alone: letter-spacing makes the English gap, the
// RTL shim the Arabic one.
//
//   node scripts/theme-edits/beautybar-heading-spaces.mjs --diff <dir>
//       <dir> holds the theme's current files (sections/*.liquid); prints the
//       diff, changes nothing.
//   node scripts/theme-edits/beautybar-heading-spaces.mjs --apply <themeId>
//       on the server (DATABASE_API_URL/KEY and the S3_* settings), after
//       approval. Reads each file from storage, applies, writes, and drops the
//       theme's cached bundle blob; a running site picks it up within its
//       30-minute bundle cache (or at once after any save in the code editor).
import fs from "fs";
import os from "os";
import path from "path";
import { createRequire } from "module";
import { fileURLToPath, pathToFileURL } from "url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

/** Each edit: a file, the exact text, what it becomes, how often it must occur. */
export const EDITS = [
  ["sections/category-circles.liquid", '{%- if section.settings.heading_italic != blank -%} <em class="cc__heading-em">', '{%- if section.settings.heading_italic != blank -%}{{ \' \' }}<em class="cc__heading-em">', 1],
  ["sections/price-tiers.liquid", '<em class="pt__heading-em">', '{{ \' \' }}<em class="pt__heading-em">', 1],
  ["sections/product-rail.liquid", '<em class="pr__em">', '{{ \' \' }}<em class="pr__em">', 1],
  ["sections/details-zoom.liquid", '<em class="pdz__em">', '{{ \' \' }}<em class="pdz__em">', 1],
  ["sections/customer-review.liquid", '<em class="rv__heading-em">', '{{ \' \' }}<em class="rv__heading-em">', 1],
  ["sections/shop-by-category.liquid", '<em class="sc__heading-em">', '{{ \' \' }}<em class="sc__heading-em">', 1],
  // The offer bar's gap is the lead's margin-right: 5px. Physical, so in RTL
  // it lands before the lead and "10%—" runs into the rest. Logical instead:
  // the same 5px after the lead in both directions (English unchanged).
  ["sections/offer-ticker-bar.liquid", "letter-spacing:-.01em; margin-right:5px;", "letter-spacing:-.01em; margin-inline-end:5px;", 1],
];

const count = (s, x) => s.split(x).length - 1;

/** The edited file, or an error when the text is not there exactly `times` times. */
export function applyEdit(src, find, replace, times) {
  if (src.includes(replace)) return { error: "already applied" };
  const n = count(src, find);
  if (n !== times) return { error: `expected ${times}, found ${n}` };
  return { text: src.split(find).join(replace) };
}

function unified(file, a, b) {
  const A = a.split(/\r?\n/), B = b.split(/\r?\n/);
  const out = [`--- a/${file}`, `+++ b/${file}`];
  for (let i = 0; i < Math.max(A.length, B.length); i++) {
    if (A[i] === B[i]) continue;
    out.push(`@@ line ${i + 1} @@`);
    if (A[i - 1] !== undefined) out.push(" " + A[i - 1]);
    if (A[i] !== undefined) out.push("-" + A[i]);
    if (B[i] !== undefined) out.push("+" + B[i]);
    if (A[i + 1] !== undefined) out.push(" " + A[i + 1]);
  }
  return out.join("\n");
}

// Run as a command only (the checks import EDITS and applyEdit).
const direct = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
const [mode, arg] = direct ? process.argv.slice(2) : [];
if (!direct) {
  // imported
} else if (mode === "--diff") {
  let bad = 0;
  for (const [file, find, replace, times] of EDITS) {
    const src = fs.readFileSync(path.join(arg, file), "utf8");
    const r = applyEdit(src, find, replace, times);
    if (r.error) { bad++; console.log(`!! ${file}: ${r.error}`); continue; }
    console.log(unified(file, src, r.text) + "\n");
  }
  process.exit(bad ? 1 : 0);
} else if (mode === "--apply") {
  if (!arg) { console.error("theme id?"); process.exit(2); }
  const stubDir = fs.mkdtempSync(path.join(os.tmpdir(), "theme-edit-"));
  fs.writeFileSync(path.join(stubDir, "server-only.js"), "module.exports = {};\n");
  const require = createRequire(path.join(ROOT, "package.json"));
  const jiti = require("jiti")(path.join(ROOT, "package.json"), { alias: { "@/": path.join(ROOT, "src") + "/", "server-only": path.join(stubDir, "server-only.js") }, interopDefault: true });
  const W = jiti(path.join(ROOT, "src/lib/theme-file-write.ts"));
  const storage = jiti(path.join(ROOT, "src/lib/storage.ts"));
  const prefix = await W.themePrefix(arg);
  // Check every file first: nothing is written unless all of them apply.
  const plan = [];
  for (const [file, find, replace, times] of EDITS) {
    const src = await W.readThemeSource(arg, file, prefix);
    if (src == null) { console.error(`${file}: not found`); process.exit(1); }
    const r = applyEdit(src, find, replace, times);
    if (r.error) { console.error(`${file}: ${r.error} (already applied, or the theme changed)`); process.exit(1); }
    plan.push([file, r.text]);
  }
  for (const [file, text] of plan) {
    const w = await W.writeThemeFile(arg, file, text, prefix);
    console.log(`written ${file}${w.modified ? " (Revert keeps the original)" : " (NO revert history)"}`);
  }
  await storage.remove("themes", [`_bundles/${arg}.json`]);
  console.log("bundle blob dropped");
} else {
  console.error("usage: --diff <dir> | --apply <themeId>");
  process.exit(2);
}
