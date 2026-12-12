// Backfill stored translations (0088) for products that have none yet.
// The same work as the dashboard's Products → Translations page, from a
// terminal: both run src/lib/translation-backfill.ts.
//
//   node scripts/translate-products.mjs --dry              # list what would be translated; no AI, no writes
//   node scripts/translate-products.mjs                    # translate and save
//
// Options:
//   --dry             list only: no AI calls, nothing written
//   --lang ar|en      only fill this language (default: whichever one each product lacks)
//   --limit N         stop after N products (default: all)
//   --batch N         products translated at the same time (default 4)
//   --handle h        just this product
//   --collections     collections too (title and description)
//   --include-flagged translate products whose source text has problems too
//                     (see "Source problems" below; skipped by default)
//
// Each product's own title / description / SEO columns are its ORIGINAL text.
// Its language is decided exactly as the product editor decides it
// (originalLangOf in src/lib/content-translations.ts); the OTHER language is
// what gets filled, from the original, through translateProductCopy - the same
// prompt as the editor's "Translate from" button, which calls aiComplete. A
// product that already has text in that language is skipped, so the script
// can be run again safely and never overwrites what a person wrote.
//
// SEO: a translation's seo_title / seo_description are written from the
// translated title and description when the source has none. A product
// translated before that (title or description there, SEO empty) gets its
// missing SEO fields filled from its translation, without the AI, and
// nothing else in it changes.
//
// Source problems: a product whose own text has template leftovers or a
// contradiction - [square brackets], "Shopify", "lorem", "TBD", "xx", or two
// different ml values - is listed with the reason (in --dry too) and not
// translated unless --include-flagged is given: fix the source first, or the
// mistake is copied into the other language.
//
// Reads .env.local: the database as the app does (DATABASE_API_URL /
// DATABASE_API_KEY, else NEXT_PUBLIC_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY)
// and the AI key (ANTHROPIC_API_KEY or OPENAI_API_KEY, provider from Settings).
import fs from "fs";
import path from "path";
import ts from "typescript";
import { fileURLToPath, pathToFileURL } from "url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// ---- arguments ---------------------------------------------------------------
const argv = process.argv.slice(2);
const flag = (n) => argv.includes(`--${n}`);
const opt = (n) => {
  const i = argv.indexOf(`--${n}`);
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[i + 1] : null;
};
const DRY = flag("dry");
const ONLY_LANG = opt("lang");
const LIMIT = opt("limit") ? Math.max(1, Number(opt("limit")) || 0) : Infinity;
const BATCH = Math.min(10, Math.max(1, Number(opt("batch")) || 4));
const HANDLE = opt("handle");
const COLLECTIONS = flag("collections");
const INCLUDE_FLAGGED = flag("include-flagged");
if (ONLY_LANG && ONLY_LANG !== "ar" && ONLY_LANG !== "en") {
  console.error("--lang must be ar or en");
  process.exit(1);
}

// ---- .env.local into process.env (the AI client reads it from there) --------
try {
  for (const line of fs.readFileSync(path.join(ROOT, ".env.local"), "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
} catch {
  console.error("No .env.local found.");
  process.exit(1);
}

const url = process.env.DATABASE_API_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
const key = process.env.DATABASE_API_URL ? process.env.DATABASE_API_KEY : process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !key) {
  console.error("Database URL or key missing in .env.local.");
  process.exit(1);
}

// ---- the app's own modules, compiled next door -------------------------------
// ai.ts and ai-content.ts are server modules: "server-only" and the database
// client are swapped for this script's own, everything else is the real code.
const tmp = path.join(ROOT, "node_modules", ".cache", "translate-backfill");
fs.mkdirSync(tmp, { recursive: true });
const compile = (rel) =>
  ts.transpileModule(
    fs
      .readFileSync(path.join(ROOT, rel), "utf8")
      .replace(/^\s*import\s+"server-only";\s*$/m, "")
      .replace(/from\s+"@\/lib\/supabase\/server"/g, 'from "./supabase-server.mjs"')
      .replace(/from\s+"@\/lib\/([a-z0-9-]+)"/g, (_m, n) => `from "./${n}.mjs"`),
    { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } },
  ).outputText;
for (const n of ["ai-types", "ai", "ai-copy-rules", "ai-content", "content-translations", "translation-backfill"])
  fs.writeFileSync(path.join(tmp, `${n}.mjs`), compile(`src/lib/${n}.ts`));
fs.writeFileSync(
  path.join(tmp, "supabase-server.mjs"),
  `import { createClient } from "@supabase/supabase-js";
let c = null;
export function isSupabaseConfigured() { return true; }
export function getServerSupabase() {
  if (c) return c;
  const url = ${JSON.stringify(url)};
  const host = new URL(url).hostname.toLowerCase();
  const cloud = host.endsWith(".supabase.co") || host.endsWith(".supabase.in");
  const gate = process.env.DATABASE_GATE && !cloud ? process.env.DATABASE_GATE : undefined;
  c = createClient(url, process.env.DATABASE_API_URL ? process.env.DATABASE_API_KEY : process.env.SUPABASE_SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
    ...(gate ? { global: { headers: { "X-Store-Gate": gate } } } : {}),
  });
  return c;
}
`,
);
const imp = (n) => import(pathToFileURL(path.join(tmp, `${n}.mjs`)).href);
const { translateProductCopy } = await imp("ai-content");
const { aiEnabled } = await imp("ai");
// The plan and the writes are the dashboard's own (Products → Translations).
const { planProducts, planCollections, translateProduct, translateCollection, fillMissingSeo, MIGRATION_MISSING } =
  await imp("translation-backfill");
const { getServerSupabase } = await import(pathToFileURL(path.join(tmp, "supabase-server.mjs")).href);
const sb = getServerSupabase();

console.log(`Database: ${new URL(url).host}${DRY ? "   (dry run: nothing is translated or written)" : ""}\n`);

if (!DRY && !(await aiEnabled())) {
  console.error("AI is off: set ANTHROPIC_API_KEY (or OPENAI_API_KEY with the OpenAI provider) in .env.local.");
  process.exit(1);
}

// ---- helpers -----------------------------------------------------------------
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const short = (s, n = 48) => {
  const v = String(s ?? "").replace(/\s+/g, " ").trim();
  return v.length > n ? v.slice(0, n - 1) + "…" : v;
};

/** Run `work` over `items`, BATCH at a time, a short pause between batches. */
async function inBatches(items, work) {
  for (let i = 0; i < items.length; i += BATCH) {
    await Promise.all(items.slice(i, i + BATCH).map(work));
    if (!DRY && i + BATCH < items.length) await sleep(400);
  }
}

async function plan(fn, opts) {
  try {
    return await fn(sb, opts);
  } catch (e) {
    if (e instanceof Error && e.message === MIGRATION_MISSING) {
      console.error("The translations column does not exist: apply supabase/migrations/0088_content_translations.sql first.");
      process.exit(1);
    }
    throw e;
  }
}

/** One result line, for products and collections alike. */
function report(r, stats) {
  const label = `${r.to === "ar" ? "en→ar" : "ar→en"}  ${short(r.handle, 40).padEnd(40)}  ${short(r.name)}`;
  if (r.status === "ok") {
    stats.done++;
    console.log(`  ok     ${label}  →  ${short(r.title)}`);
  } else if (r.status === "skipped") {
    console.log(`  skip   ${label}  (${r.reason})`);
  } else {
    stats.failed++;
    console.log(`  FAIL   ${label}  (${r.reason === "no_answer" ? "no answer from the AI" : r.reason})`);
  }
}

const opts = { onlyLang: ONLY_LANG, handle: HANDLE, includeFlagged: INCLUDE_FLAGGED };
const stats = { done: 0, failed: 0, seoDone: 0 };

// ---- products ----------------------------------------------------------------
const p = await plan(planProducts, opts);
const todo = p.todo.slice(0, LIMIT);

if (p.flagged.length) {
  console.log(`Source problems: ${p.flagged.length} product(s)` +
    (INCLUDE_FLAGGED ? " (translated anyway: --include-flagged)" : " - skipped; fix the text, or pass --include-flagged") + "\n");
  for (const f of p.flagged) console.log(`  flag   ${short(f.handle, 40).padEnd(40)}  ${f.problems.join("; ")}`);
  console.log("");
}

console.log(`Products: ${p.checked} checked, ${todo.length} to translate` +
  ` (already translated ${p.translated}, nothing to translate ${p.empty}` +
  (p.flagged.length && !INCLUDE_FLAGGED ? `, source problems ${p.flagged.length}` : "") +
  (ONLY_LANG ? `, other language ${p.otherLang}` : "") + ")" +
  (p.seoMissing.length ? `; ${p.seoMissing.length} earlier translation(s) missing SEO` : "") + "\n");

// SEO for translations made before it was written (no AI).
if (p.seoMissing.length) {
  if (DRY) for (const s of p.seoMissing) console.log(`  would  seo ${s.to}  ${short(s.handle, 40).padEnd(40)}  ${short(s.name)}`);
  else for (const r of await fillMissingSeo(sb, p.seoMissing)) {
    if (r.status === "ok") stats.seoDone++;
    else if (r.status === "failed") stats.failed++;
    console.log(`  ${r.status === "ok" ? "ok    " : r.status === "failed" ? "FAIL  " : "skip  "} seo ${r.to}  ${short(r.handle, 40).padEnd(40)}  ${short(r.title ?? r.reason)}`);
  }
  console.log("");
}

await inBatches(todo, async (it) => {
  if (DRY) {
    console.log(`  would  ${it.from}→${it.to}  ${short(it.handle, 40).padEnd(40)}  ${short(it.name)}${it.problems.length ? "  [flagged]" : ""}`);
    return;
  }
  report(await translateProduct(sb, it.id, translateProductCopy, { includeFlagged: INCLUDE_FLAGGED }), stats);
});

// ---- collections -------------------------------------------------------------
const cstats = { done: 0, failed: 0 };
let ctodo = [];
if (COLLECTIONS && !HANDLE) {
  const c = await plan(planCollections, opts);
  ctodo = c.todo;
  if (c.flagged.length) {
    console.log(`\nCollections with source problems: ${c.flagged.length}` + (INCLUDE_FLAGGED ? " (translated anyway)" : " - skipped"));
    for (const f of c.flagged) console.log(`  flag   ${short(f.handle, 40).padEnd(40)}  ${f.problems.join("; ")}`);
  }
  console.log(`\nCollections: ${c.checked} checked, ${ctodo.length} to translate\n`);
  await inBatches(ctodo, async (it) => {
    if (DRY) {
      console.log(`  would  ${it.from}→${it.to}  ${short(it.handle, 40).padEnd(40)}  ${short(it.name)}`);
      return;
    }
    report(await translateCollection(sb, it.id, translateProductCopy, { includeFlagged: INCLUDE_FLAGGED }), cstats);
  });
}

// ---- summary -----------------------------------------------------------------
console.log("");
if (DRY) {
  console.log(`Dry run: ${todo.length} product(s)${COLLECTIONS ? ` and ${ctodo.length} collection(s)` : ""} would be translated` +
    (p.seoMissing.length ? `, ${p.seoMissing.length} would get their missing SEO` : "") +
    (p.flagged.length ? `; ${p.flagged.length} with source problems ${INCLUDE_FLAGGED ? "included" : "skipped"}` : "") + ". Nothing was written.");
} else {
  console.log(`Products: ${stats.done} translated, ${stats.seoDone} SEO filled, ${stats.failed} failed` +
    (p.flagged.length && !INCLUDE_FLAGGED ? `, ${p.flagged.length} skipped for source problems` : "") + "." +
    (COLLECTIONS ? `  Collections: ${cstats.done} translated, ${cstats.failed} failed.` : ""));
  console.log("The shop picks these up within two minutes (the catalogue cache).");
}
process.exit(stats.failed || cstats.failed ? 1 : 0);
