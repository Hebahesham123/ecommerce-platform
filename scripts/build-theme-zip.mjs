// Build the uploadable theme zip with JSZip -- the SAME library uploadTheme
// reads it with, so entry names are guaranteed to use forward slashes.
// PowerShell 5.1's Compress-Archive writes "layout\theme.liquid" for nested
// folders, which JSZip reads as one flat filename with no directory, and the
// renderer's `rel(f.path) === "layout/theme.liquid"` test would never match --
// the theme would upload and then refuse to render.
import { readFileSync, writeFileSync, readdirSync, statSync } from "node:fs";
import { join, posix, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SRC = join(REPO, "themes", "montre");
const OUT = join(REPO, "montre-theme.zip");

const require = createRequire(join(REPO, "package.json"));
const JSZip = require("jszip");

function walk(dir, base = "") {
  const out = [];
  for (const name of readdirSync(dir).sort()) {
    const full = join(dir, name);
    const rel = base ? posix.join(base, name) : name;
    if (statSync(full).isDirectory()) out.push(...walk(full, rel));
    else out.push({ full, rel });
  }
  return out;
}

const files = walk(SRC);
const zip = new JSZip();
for (const f of files) {
  // Store as text read/written verbatim: the working tree is CRLF, and Liquid
  // does not care, but keeping bytes identical means the zip matches the repo.
  zip.file(f.rel, readFileSync(f.full));
}

const buf = await zip.generateAsync({
  type: "nodebuffer",
  compression: "DEFLATE",
  compressionOptions: { level: 9 },
  // No wrapper folder: tops.size > 1 so the renderer treats the zip root as the
  // theme root, exactly as a Shopify export does.
});
writeFileSync(OUT, buf);

console.log(`wrote ${OUT}  (${files.length} files, ${(buf.length / 1024).toFixed(1)} KiB)`);

// ---- Verify by reading it back the way uploadTheme does --------------------
const back = await JSZip.loadAsync(readFileSync(OUT));
const entries = Object.values(back.files).filter((e) => !e.dir);
const paths = entries.map((e) => e.name.replace(/^\.?\//, ""));

let pass = 0;
let fail = 0;
const ok = (label, cond) => {
  if (cond) { pass++; } else { fail++; console.log(`  FAIL  ${label}`); }
};

ok("every entry uses forward slashes", paths.every((p) => !p.includes("\\")));
ok("no wrapper folder (zip root is the theme root)",
  new Set(paths.map((p) => p.split("/")[0])).size > 1);
ok("file count round-trips", paths.length === files.length);
ok("nothing JSZip would call junk",
  !paths.some((p) => p.startsWith("__MACOSX/") || p.endsWith(".DS_Store")));
ok("layout/theme.liquid is at the root", paths.includes("layout/theme.liquid"));
ok("templates/index.json is at the root", paths.includes("templates/index.json"));
ok("hasLiquid would be true for this zip",
  paths.includes("layout/theme.liquid") || paths.includes("templates/index.json"));
ok("assets/theme.css matches the force-link regex",
  paths.some((p) => /^assets\/[^/]+\.css$/i.test(p)));
ok("pickEntry returns null (no .html, so entry_path stays unset)",
  !paths.some((p) => /\.html?$/i.test(p)));

for (const e of entries) {
  const want = readFileSync(join(SRC, e.name));
  const got = Buffer.from(await e.async("uint8array"));
  ok(`${e.name} round-trips byte for byte`, want.equals(got));
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
