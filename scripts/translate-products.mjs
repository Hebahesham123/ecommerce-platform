// Backfill stored translations (0088) for products that have none yet.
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
for (const n of ["ai-types", "ai", "ai-copy-rules", "ai-content", "content-translations"])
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
const { cleanProductTranslations, cleanCollectionTranslations, originalLangOf } = await imp("content-translations");
const { sourceProblems, fillSeo } = await imp("ai-copy-rules");
const { getServerSupabase } = await import(pathToFileURL(path.join(tmp, "supabase-server.mjs")).href);
const sb = getServerSupabase();

console.log(`Database: ${new URL(url).host}${DRY ? "   (dry run: nothing is translated or written)" : ""}\n`);

if (!DRY && !(await aiEnabled())) {
  console.error("AI is off: set ANTHROPIC_API_KEY (or OPENAI_API_KEY with the OpenAI provider) in .env.local.");
  process.exit(1);
}

// ---- helpers -----------------------------------------------------------------
async function allRows(build) {
  const out = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await build().range(from, from + 999);
    if (error) throw new Error(error.message);
    out.push(...(data ?? []));
    if (!data || data.length < 1000) return out;
  }
}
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

const stats = { checked: 0, todo: 0, done: 0, failed: 0, skippedHas: 0, skippedEmpty: 0, skippedLang: 0, flagged: 0, seoTodo: 0, seoDone: 0 };

// ---- products ----------------------------------------------------------------
let products;
try {
  products = await allRows(() => {
    let q = sb.from("products").select("id,handle,title,seo_title,seo_description,translations").order("created_at");
    if (HANDLE) q = q.eq("handle", HANDLE);
    return q;
  });
} catch (e) {
  if (/translations/i.test(e.message)) {
    console.error("products.translations does not exist: apply supabase/migrations/0088_content_translations.sql first.");
    process.exit(1);
  }
  throw e;
}

// The original description lives on the variants; the first one that has one.
const descriptions = new Map();
for (let i = 0; i < products.length; i += 200) {
  const ids = products.slice(i, i + 200).map((p) => p.id);
  const { data, error } = await sb.from("inventory_items").select("product_id,description,vendor").in("product_id", ids);
  if (error) throw new Error(error.message);
  for (const r of data ?? []) {
    const d = String(r.description ?? "").trim();
    const had = descriptions.get(r.product_id);
    if (!had) descriptions.set(r.product_id, { description: d, vendor: r.vendor ?? null });
    else {
      if (!had.description && d) had.description = d;
      if (!had.vendor && r.vendor) had.vendor = r.vendor;
    }
  }
}

const todo = [];
const flagged = [];
const seoTodo = [];
for (const p of products) {
  if (todo.length >= LIMIT) break;
  stats.checked++;
  const extra = descriptions.get(p.id) ?? { description: "", vendor: null };
  const from = originalLangOf(p.title, extra.description);
  const to = from === "ar" ? "en" : "ar";
  if (ONLY_LANG && to !== ONLY_LANG) {
    stats.skippedLang++;
    continue;
  }
  const tr = cleanProductTranslations(p.translations);
  if (tr[to]?.title || tr[to]?.description) {
    stats.skippedHas++;
    // Translated earlier but without SEO: fill only the empty SEO fields, from the translation.
    if (!tr[to].seo_title || !tr[to].seo_description) seoTodo.push({ p, to, tr });
    continue;
  }
  if (!String(p.title ?? "").trim() && !extra.description) {
    stats.skippedEmpty++;
    continue;
  }
  const problems = sourceProblems([p.title, extra.description, p.seo_title, p.seo_description].filter(Boolean).join("\n"));
  if (problems.length) {
    flagged.push({ p, problems });
    if (!INCLUDE_FLAGGED) continue;
  }
  todo.push({ p, from, to, tr, description: extra.description, vendor: extra.vendor });
}
stats.todo = todo.length;
stats.flagged = flagged.length;
stats.seoTodo = seoTodo.length;

if (flagged.length) {
  console.log(`Source problems: ${flagged.length} product(s)` +
    (INCLUDE_FLAGGED ? " (translated anyway: --include-flagged)" : " - skipped; fix the text, or pass --include-flagged") + "\n");
  for (const { p, problems } of flagged) console.log(`  flag   ${short(p.handle, 40).padEnd(40)}  ${problems.join("; ")}`);
  console.log("");
}

console.log(`Products: ${stats.checked} checked, ${todo.length} to translate` +
  ` (already translated ${stats.skippedHas}, nothing to translate ${stats.skippedEmpty}` +
  (flagged.length && !INCLUDE_FLAGGED ? `, source problems ${flagged.length}` : "") +
  (ONLY_LANG ? `, other language ${stats.skippedLang}` : "") + ")" +
  (seoTodo.length ? `; ${seoTodo.length} earlier translation(s) missing SEO` : "") + "\n");

// ---- SEO for translations made before it was written (no AI) -----------------
for (const { p, to, tr } of seoTodo) {
  const t = tr[to];
  const seo = fillSeo({ title: t.title ?? "", description: t.description ?? "", seoTitle: t.seo_title ?? "", seoDescription: t.seo_description ?? "" });
  const label = `seo ${to}  ${short(p.handle, 40).padEnd(40)}`;
  if (DRY) {
    console.log(`  would  ${label}  ${short(seo.seoTitle)}`);
    continue;
  }
  const { data: now } = await sb.from("products").select("translations").eq("id", p.id).maybeSingle();
  const current = cleanProductTranslations(now?.translations ?? p.translations);
  const cur = current[to];
  if (!cur || (cur.seo_title && cur.seo_description)) continue;
  // Only the empty fields: an SEO title someone typed stays.
  const next = { ...current, [to]: { ...cur, seo_title: cur.seo_title || seo.seoTitle, seo_description: cur.seo_description || seo.seoDescription } };
  const { error } = await sb.from("products").update({ translations: cleanProductTranslations(next) }).eq("id", p.id);
  if (error) {
    stats.failed++;
    console.log(`  FAIL   ${label}  (${error.message})`);
    continue;
  }
  stats.seoDone++;
  console.log(`  ok     ${label}  ${short(seo.seoTitle)}`);
}
if (seoTodo.length) console.log("");

await inBatches(todo, async ({ p, from, to, tr, description, vendor }) => {
  const label = `${from}→${to}  ${short(p.handle, 40).padEnd(40)}  ${short(p.title)}`;
  if (DRY) {
    console.log(`  would  ${label}  (${description.length} chars of description)${flagged.some((f) => f.p.id === p.id) ? "  [flagged]" : ""}`);
    return;
  }
  const out = await translateProductCopy({
    from,
    to,
    title: p.title ?? "",
    description,
    seoTitle: p.seo_title ?? "",
    seoDescription: p.seo_description ?? "",
    vendor,
  });
  if (!out || (!out.title && !out.description)) {
    stats.failed++;
    console.log(`  FAIL   ${label}  (no answer from the AI)`);
    return;
  }
  // Re-read just before writing, so text typed in the editor meanwhile wins.
  const { data: now } = await sb.from("products").select("translations").eq("id", p.id).maybeSingle();
  const current = cleanProductTranslations(now?.translations ?? tr);
  if (current[to]?.title || current[to]?.description) {
    stats.skippedHas++;
    console.log(`  skip   ${label}  (translated meanwhile)`);
    return;
  }
  const next = {
    ...current,
    [to]: {
      title: out.title,
      description: out.description,
      seo_title: out.seoTitle,
      seo_description: out.seoDescription,
    },
  };
  const { error } = await sb.from("products").update({ translations: cleanProductTranslations(next) }).eq("id", p.id);
  if (error) {
    stats.failed++;
    console.log(`  FAIL   ${label}  (${error.message})`);
    return;
  }
  stats.done++;
  console.log(`  ok     ${label}  →  ${short(out.title)}`);
});

// ---- collections -------------------------------------------------------------
const cstats = { checked: 0, todo: 0, done: 0, failed: 0 };
if (COLLECTIONS && !HANDLE) {
  const collections = await allRows(() =>
    sb.from("collections").select("id,handle,title,description,translations").order("sort_order"),
  );
  const ctodo = [];
  for (const c of collections) {
    cstats.checked++;
    const from = originalLangOf(c.title, c.description);
    const to = from === "ar" ? "en" : "ar";
    if (ONLY_LANG && to !== ONLY_LANG) continue;
    const tr = cleanCollectionTranslations(c.translations);
    if (tr[to]?.title || tr[to]?.description || !String(c.title ?? "").trim()) continue;
    ctodo.push({ c, from, to });
  }
  cstats.todo = ctodo.length;
  console.log(`\nCollections: ${cstats.checked} checked, ${ctodo.length} to translate\n`);
  await inBatches(ctodo, async ({ c, from, to }) => {
    const label = `${from}→${to}  ${short(c.handle, 40).padEnd(40)}  ${short(c.title)}`;
    if (DRY) {
      console.log(`  would  ${label}`);
      return;
    }
    const out = await translateProductCopy({ from, to, title: c.title ?? "", description: c.description ?? "", fillSeo: false });
    if (!out || !out.title) {
      cstats.failed++;
      console.log(`  FAIL   ${label}  (no answer from the AI)`);
      return;
    }
    const { data: now } = await sb.from("collections").select("translations").eq("id", c.id).maybeSingle();
    const current = cleanCollectionTranslations(now?.translations);
    if (current[to]?.title || current[to]?.description) return;
    const next = { ...current, [to]: { title: out.title, description: out.description } };
    const { error } = await sb.from("collections").update({ translations: cleanCollectionTranslations(next) }).eq("id", c.id);
    if (error) {
      cstats.failed++;
      console.log(`  FAIL   ${label}  (${error.message})`);
      return;
    }
    cstats.done++;
    console.log(`  ok     ${label}  →  ${short(out.title)}`);
  });
}

// ---- summary -----------------------------------------------------------------
console.log("");
if (DRY) {
  console.log(`Dry run: ${stats.todo} product(s)${COLLECTIONS ? ` and ${cstats.todo} collection(s)` : ""} would be translated` +
    (stats.seoTodo ? `, ${stats.seoTodo} would get their missing SEO` : "") +
    (stats.flagged ? `; ${stats.flagged} with source problems ${INCLUDE_FLAGGED ? "included" : "skipped"}` : "") + ". Nothing was written.");
} else {
  console.log(`Products: ${stats.done} translated, ${stats.seoDone} SEO filled, ${stats.failed} failed` +
    (stats.flagged && !INCLUDE_FLAGGED ? `, ${stats.flagged} skipped for source problems` : "") + "." +
    (COLLECTIONS ? `  Collections: ${cstats.done} translated, ${cstats.failed} failed.` : ""));
  console.log("The shop picks these up within two minutes (the catalogue cache).");
}
process.exit(stats.failed || cstats.failed ? 1 : 0);
