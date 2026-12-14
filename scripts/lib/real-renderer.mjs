// Load src/lib/liquid-render.ts and run it outside Next.js.
//
// Its whole import graph is money-format, theme-links and theme-schema, none
// of which import anything, so it transpiles with no database and no bundler.
// The only thing in the way is `server-only`, which exists to fail a client
// build and has no runtime body worth having.
//
// Shared by check-theme-pages.mjs and check-theme-robust.mjs so there is one
// copy of the loader: a second copy drifts, and a harness that drifts from the
// renderer reports bugs that are not there.
import fs from "fs";
import path from "path";
import Module from "module";
import { fileURLToPath } from "url";
import { createRequire } from "module";

export const REPO = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
);

let cached = null;

export function loadRenderer() {
  if (cached) return cached;
  const require_ = createRequire(path.join(REPO, "package.json"));
  const ts = require_("typescript");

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
        },
        fileName: filename,
      }).outputText;
      mod._compile(out, filename);
    };
  }

  hooked = require_;
  cached = require_(path.join(REPO, "src/lib/liquid-render.ts"));
  return cached;
}

let hooked = null;

/**
 * Load any other src/lib module through the same hook.
 *
 * The customizer does not render -- it calls buildThemeMap in theme-schema.ts
 * over the same files. Testing one says nothing about the other, so the suite
 * needs both, and both must come from the same transpile so neither can drift.
 */
export function loadLib(rel) {
  if (!hooked) loadRenderer();
  return hooked(path.join(REPO, "src/lib", rel));
}

/** Read a theme folder into the FileMap shape theme-render-service builds. */
export function readTheme(dir) {
  const files = {};
  (function walk(d, base = "") {
    for (const name of fs.readdirSync(d).sort()) {
      if (name === ".git") continue;
      const full = path.join(d, name);
      const rel = base ? `${base}/${name}` : name;
      if (fs.statSync(full).isDirectory()) walk(full, rel);
      else if (/\.(liquid|json)$/i.test(name)) files[rel] = fs.readFileSync(full, "utf8");
    }
  })(dir);
  return files;
}
