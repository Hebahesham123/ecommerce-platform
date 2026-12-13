// Translate & Adapt, phase 1: store languages, theme locale keys, the `t`
// filter, translation memory and the AI's short-string batches.
//
// Real modules, no network: theme-i18n and liquid-render are loaded through
// jiti (the "@/" alias points at src/, "server-only" at an empty stub), the
// database is an in-memory I18nRepo, and the AI is a fake that counts its
// calls. No real AI call is ever made here.
import fs from "fs";
import os from "os";
import path from "path";
import { createRequire } from "module";
import { fileURLToPath } from "url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const stubDir = fs.mkdtempSync(path.join(os.tmpdir(), "check-translate-adapt-"));
const stub = path.join(stubDir, "server-only.js");
fs.writeFileSync(stub, "module.exports = {};\n");
const require = createRequire(path.join(ROOT, "package.json"));
const jiti = require("jiti")(path.join(ROOT, "package.json"), {
  alias: { "@/": path.join(ROOT, "src") + "/", "server-only": stub },
  interopDefault: true,
  cache: false,
});
const I = jiti(path.join(ROOT, "src/lib/theme-i18n.ts"));
const L = jiti(path.join(ROOT, "src/lib/liquid-render.ts"));
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");

let pass = 0, fail = 0;
const ok = (name, cond, extra = "") => {
  if (cond) { pass++; console.log("  ok   " + name); }
  else { fail++; console.log("  FAIL " + name + (extra ? "  -> " + extra : "")); }
};
const eq = (name, got, want) => ok(name, JSON.stringify(got) === JSON.stringify(want), `got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);

// ---- an in-memory repository, the shape of the 0096 tables ---------------------
function memRepo() {
  const sources = []; // SourceRow + last_seen_at
  const trs = new Map(); // `${source_id}|${locale}` -> TranslationRow
  const memory = new Map(); // `${locale}|${hash}` -> MemoryRow
  const glossary = [];
  let nextId = 1;
  return {
    sources, trs, memory, glossaryRows: glossary,
    async listSources(t, id) { return sources.filter((s) => s.resource_type === t && s.resource_id === id).map((s) => ({ ...s })); },
    async upsertSources(rows) {
      for (const r of rows) {
        const old = sources.find((s) => s.resource_type === r.resource_type && s.resource_id === r.resource_id && s.field === r.field);
        if (old) Object.assign(old, r);
        else sources.push({ id: `s${nextId++}`, ...r });
      }
    },
    async markRemoved(ids, at) { for (const s of sources) if (ids.includes(s.id)) s.removed_at = at; },
    async listTranslations(t, id, locale) {
      const ids = new Set(sources.filter((s) => s.resource_type === t && s.resource_id === id).map((s) => s.id));
      return [...trs.values()].filter((x) => ids.has(x.source_id) && x.locale === locale).map((x) => ({ ...x }));
    },
    async saveTranslations(rows) { for (const r of rows) trs.set(`${r.source_id}|${r.locale}`, { ...r }); },
    async memoryGet(locale, hashes) { return hashes.map((h) => memory.get(`${locale}|${h}`)).filter(Boolean); },
    async memoryPut(rows) {
      for (const r of rows) {
        const k = `${r.locale}|${r.source_hash}`;
        // ai never overwrites; human always does (as in supabaseRepo).
        if (r.origin === "human" || !memory.has(k)) memory.set(k, { ...r });
      }
    },
    async glossary(locale) { return glossary.filter((g) => g.locale === locale); },
  };
}

/** A fake AI: answers each string of the JSON array with `answer(text)`. */
function fakeAi(answer) {
  const calls = [];
  const fn = async (req) => {
    calls.push(req);
    const m = req.prompt.match(/\[[\s\S]*\]$/);
    const texts = JSON.parse(m[0]);
    return JSON.stringify(texts.map(answer));
  };
  fn.calls = calls;
  return fn;
}
const fakeArabic = (t) => t.replace(/[A-Za-z][A-Za-z' ]*[A-Za-z]|[A-Za-z]/g, (w) => (/^(count|price|title|quantity|name)$/.test(w) ? w : "ع"));

console.log("\n1. Store languages\n");
{
  eq("no rows → en default + ar published (today's behaviour)", I.cleanLanguages([]).map((l) => [l.code, l.is_default, l.published]), [["en", true, true], ["ar", false, true]]);
  const rows = I.cleanLanguages([
    { code: "ar", is_default: false, published: true, position: 1 },
    { code: "en", is_default: true, published: true, position: 0 },
    { code: "fr", is_default: false, published: false, position: 2 },
    { code: "FR", published: true, position: 3 },
    { code: "bad code", published: true },
  ]);
  eq("invalid and duplicate codes dropped, sorted by position", rows.map((l) => l.code), ["en", "ar", "fr"]);
  eq("published only in the selector", I.publishedLanguages(rows).map((l) => l.code), ["en", "ar"]);
  eq("cookie for a published language is kept", I.pickLanguage("ar", rows), "ar");
  eq("cookie for an unpublished language falls back to the default", I.pickLanguage("fr", rows), "en");
  eq("no cookie → default", I.pickLanguage(undefined, rows), "en");
  const two = I.cleanLanguages([{ code: "fr", is_default: true, published: false, position: 0 }, { code: "en", is_default: true, published: true, position: 1 }]);
  ok("exactly one default, and it is published", two.filter((l) => l.is_default).length === 1 && two.find((l) => l.is_default).published);
  for (const c of ["ar", "he", "fa", "ur", "ar-eg"]) ok(`${c} is right-to-left`, I.isRtl(c));
  for (const c of ["en", "fr", "tr"]) ok(`${c} is left-to-right`, !I.isRtl(c));
  const drop = I.languageDrop("ar", rows, "en", "/shop");
  eq("languageDrop: Shopify's fields", [drop.iso_code, drop.endonym_name, drop.name, drop.primary, drop.root_url], ["ar", "العربية", "Arabic", false, "/shop/ar"]);
  eq("the current language links to the shop itself", I.languageDrop("en", rows, "en", "/shop").root_url, "/shop/");
}

console.log("\n2. Extracting the theme's keys, and its lineage\n");
const theme = {
  "config/settings_schema.json": JSON.stringify([{ name: "theme_info", theme_name: "Dawn", theme_version: "15.4.1" }]),
  "locales/en.default.json": "/*\n * a Shopify header comment\n */\n" + JSON.stringify({
    general: { hi: "Hello", skip: "Skip to content", empty: "", only_html: "<br>", only_var: "{{ count }}", slash: "/" },
    cart: { items: { one: "{{ count }} item", other: "{{ count }} items" }, add: "Add to cart", note: "Read our <a href=\"/policies\">policy</a>" },
  }),
  "locales/en.default.schema.json": JSON.stringify({ settings: { a: "Editor label" } }),
  "locales/ar.json": JSON.stringify({ general: { hi: "أهلا (ملف القالب)" } }),
};
{
  eq("the default file is *.default.json, never a schema file", I.defaultLocaleFile(theme), "locales/en.default.json");
  const { keys } = I.extractThemeKeys(theme);
  eq("keys with words in them, flattened, plurals as .one/.other", Object.keys(keys).sort(), ["cart.add", "cart.items.one", "cart.items.other", "cart.note", "general.hi", "general.skip"]);
  ok("schema (editor) labels are not shopper text", !("settings.a" in keys));
  eq("lineage from theme_info.theme_name", I.themeLineage(theme, "whatever.zip"), "dawn");
  eq("no theme_info: the upload name without its version", I.themeLineage({}, "Dawn 15.4.1 (2).zip"), "dawn");
  eq("…or a v-number", I.themeLineage({}, "my-theme-v2.0.zip"), "my-theme");
  eq("localeFileFor finds ar.json", I.localeFileFor(theme, "ar"), "locales/ar.json");
  eq("…and pt-br falls back to pt", I.localeFileFor({ "locales/pt.json": "{}" }, "pt-br"), "locales/pt.json");
}

console.log("\n3. Registering keys, statuses and outdated\n");
const repo = memRepo();
const T0 = new Date("2026-12-13T10:00:00Z");
{
  const { keys } = I.extractThemeKeys(theme);
  const r1 = await I.registerThemeKeys(repo, "dawn", keys, T0);
  eq("first scan: all added", [r1.total, r1.added, r1.changed, r1.removed], [6, 6, 0, 0]);
  const r2 = await I.registerThemeKeys(repo, "dawn", keys, T0);
  eq("second scan: nothing changes (safe to re-run)", [r2.added, r2.changed, r2.unchanged], [0, 0, 6]);
  let items = await I.themeStrings(repo, "dawn", "ar");
  ok("everything starts missing", items.every((i) => i.status === "missing"));

  const hi = items.find((i) => i.field === "general.hi");
  const saved = await I.saveHumanTranslation(repo, repo.sources.find((s) => s.id === hi.id), "ar", "أهلا (مخزنة)", "admin");
  ok("a person's translation is saved", saved.ok);
  items = await I.themeStrings(repo, "dawn", "ar");
  eq("…as reviewed", items.find((i) => i.field === "general.hi").status, "reviewed");
  ok("…and goes into the memory as human", repo.memory.get(`ar|${I.sourceHashOf("Hello")}`)?.origin === "human");

  // The English string changes: the translation becomes outdated, but is still served.
  const changed = { ...keys, "general.hi": "Hello there" };
  const r3 = await I.registerThemeKeys(repo, "dawn", changed, T0);
  eq("changing an English string counts as changed", r3.changed, 1);
  items = await I.themeStrings(repo, "dawn", "ar");
  eq("…and its translation is outdated", items.find((i) => i.field === "general.hi").status, "outdated");
  eq("an outdated translation is still served until updated", (await I.translationMap(repo, "dawn", "ar"))["general.hi"], "أهلا (مخزنة)");
  eq("progress counts outdated", I.progressOf(items).outdated, 1);

  // A key disappears, then comes back.
  const { "cart.note": _gone, ...without } = changed;
  const r4 = await I.registerThemeKeys(repo, "dawn", without, T0);
  eq("a vanished key is marked removed", r4.removed, 1);
  ok("…and left out of the list", !(await I.themeStrings(repo, "dawn", "ar")).some((i) => i.field === "cart.note"));
  const r5 = await I.registerThemeKeys(repo, "dawn", changed, T0);
  eq("…and restored when it comes back", r5.restored, 1);
  eq("filter: outdated", I.filterStrings(await I.themeStrings(repo, "dawn", "ar"), "outdated", "").map((i) => i.field), ["general.hi"]);
  eq("search: matches key or text", I.filterStrings(await I.themeStrings(repo, "dawn", "ar"), "all", "cart").length, 4);
}

console.log("\n4. Checking a translation\n");
{
  ok("keeps placeholders → ok", I.checkTranslation("{{ count }} items", "{{ count }} منتجات").ok);
  eq("drops a placeholder → rejected", I.checkTranslation("{{ count }} items", "منتجات").reason, "placeholders");
  eq("renames a placeholder → rejected", I.checkTranslation("{{ count }} items", "{{ عدد }} منتجات").reason, "placeholders");
  eq("drops a tag → rejected", I.checkTranslation('Read our <a href="/policies">policy</a>', "اقرأ سياستنا").reason, "html");
  eq("changes an attribute → rejected", I.checkTranslation('<a href="/policies">policy</a>', '<a href="/x">سياسة</a>').reason, "html");
  eq("empty → rejected", I.checkTranslation("Hello", "  ").reason, "empty");
  eq("far longer than the source → rejected", I.checkTranslation("Add", "x".repeat(80)).reason, "length");
  ok("a placeholder with a filter keeps its name", I.checkTranslation("{{ price | money }} off", "خصم {{ price | money }}").ok);
}

console.log("\n5. Memory, batches, glossary, rejections (fake AI)\n");
{
  // Memory hit: no AI call at all.
  const ai = fakeAi(fakeArabic);
  const r = await I.translateTexts(["Hello"], "ar", { ai, memoryGet: (l, h) => repo.memoryGet(l, h), memoryPut: (x) => repo.memoryPut(x), glossary: [] });
  eq("a string in the memory is reused", r.done.map((d) => [d.value, d.from]), [["أهلا (مخزنة)", "memory"]]);
  eq("…with no AI call", ai.calls.length, 0);

  // 85 new strings → 3 requests of at most 40, each a JSON array.
  const many = Array.from({ length: 85 }, (_, i) => `Label number ${i}`);
  const ai2 = fakeAi(fakeArabic);
  const r2 = await I.translateTexts(many, "ar", { ai: ai2, memoryGet: async () => [], memoryPut: async () => {}, glossary: [{ term: "Lumora", translation: "Lumora" }, { term: "Cart", translation: "السلة" }] });
  eq("85 strings → 3 AI requests (batches of 40)", ai2.calls.length, 3);
  ok("each request carries a JSON array of ≤ 40 strings", ai2.calls.every((c) => JSON.parse(c.prompt.match(/\[[\s\S]*\]$/)[0]).length <= 40));
  eq("all 85 translated", r2.done.length, 85);
  ok("the glossary goes with every request", ai2.calls.every((c) => c.system.includes('"Cart" = "السلة"')));
  const sys = ai2.calls[0].system;
  ok("rules: keep {{ placeholders }}", /Keep every \{\{ placeholder \}\}/.test(sys));
  ok("rules: keep HTML tags", /Keep every HTML tag/.test(sys));
  ok("rules: keep the length", /Keep the length close/.test(sys));
  ok("rules: imperative for buttons", /imperative/.test(sys));
  ok("rules: answer as a JSON array", /JSON array of strings only/.test(sys));
  ok("rules: natural Arabic for ar", sys.includes(I.shortStringRules("ar", []).split("\n").find((l) => l.includes("Arabic") && l.length > 80) ?? "missing"));
  ok("rules: no Arabic style rule for French", !I.shortStringRules("fr", []).includes("Modern Standard Arabic"));

  // The AI breaks a placeholder and an HTML tag: both rejected, neither saved.
  const mem3 = memRepo();
  const bad = fakeAi((t) => (t.includes("{{") ? "منتجات" : t.includes("<a") ? "اقرأ سياستنا" : "تمام"));
  const r3 = await I.translateTexts(["{{ count }} items", 'Read our <a href="/policies">policy</a>', "Fine"], "ar", {
    ai: bad, memoryGet: (l, h) => mem3.memoryGet(l, h), memoryPut: (x) => mem3.memoryPut(x), glossary: [],
  });
  eq("placeholder-breaking and HTML-breaking answers rejected", r3.rejected.map((x) => x.reason).sort(), ["html", "placeholders"]);
  eq("the good one accepted", r3.done.map((d) => d.value), ["تمام"]);
  eq("only the accepted answer goes into the memory", [...mem3.memory.values()].map((m) => m.value), ["تمام"]);

  const garbage = async () => "sorry, I can't";
  const r4 = await I.translateTexts(["One", "Two"], "ar", { ai: garbage, memoryGet: async () => [], memoryPut: async () => {}, glossary: [] });
  eq("an answer that isn't a JSON array of the right length → no_answer", r4.rejected.map((x) => x.reason), ["no_answer", "no_answer"]);
  eq("wrong count is not accepted", I.parseAiArray('["a"]', 2), null);
  eq("a JSON array inside prose is accepted", I.parseAiArray('Here: ["a","b"]', 2), ["a", "b"]);
}

console.log("\n6. Auto-translate: cap, hand edits, approve\n");
{
  const rp = memRepo();
  const keys = { "a.one": "Add to cart", "a.two": "Sold out", "a.three": "{{ count }} items", "a.four": "Search", "a.five": "Close" };
  await I.registerThemeKeys(rp, "dawn", keys, T0);
  // The memory already knows "Search".
  await rp.memoryPut([{ locale: "ar", source_hash: I.sourceHashOf("Search"), source_text: "Search", value: "بحث", origin: "human" }]);
  const ai = fakeAi(fakeArabic);
  const r = await I.autoTranslateTheme(rp, ai, "dawn", "ar", { missing: true }, 3, "admin");
  eq("the cap limits one run (3 of 5)", [r.translated, r.skippedCap], [3, 2]);
  const r2 = await I.autoTranslateTheme(rp, ai, "dawn", "ar", { missing: true }, 100, "admin");
  eq("the rest on the next run", r2.translated, 2);
  const items = await I.themeStrings(rp, "dawn", "ar");
  ok("all translated, as machine (not reviewed)", items.every((i) => i.status === "machine"));
  eq("the memory answered Search", items.find((i) => i.field === "a.four").value, "بحث");
  eq("memory hits don't count against the cap", r.aiStrings + r2.aiStrings, 4);
  ok("{{ count }} kept by the fake AI", items.find((i) => i.field === "a.three").value.includes("{{ count }}"));

  // A person edits "Sold out"; then the English changes for both it and "Close".
  const sold = items.find((i) => i.field === "a.two");
  await I.saveHumanTranslation(rp, rp.sources.find((s) => s.id === sold.id), "ar", "نفدت الكمية", "admin");
  await I.registerThemeKeys(rp, "dawn", { ...keys, "a.two": "Sold out!", "a.five": "Close window" }, T0);
  const calls = ai.calls.length;
  const r3 = await I.autoTranslateTheme(rp, ai, "dawn", "ar", { ids: rp.sources.map((s) => s.id) }, 100, "admin");
  eq("an outdated hand edit is kept, never overwritten", r3.kept.map((k) => k.field), ["a.two"]);
  eq("…its value unchanged", (await I.themeStrings(rp, "dawn", "ar")).find((i) => i.field === "a.two").value, "نفدت الكمية");
  eq("an outdated AI translation is redone", r3.translated, 1);
  eq("…in one AI request", ai.calls.length - calls, 1);

  const machine = (await I.themeStrings(rp, "dawn", "ar")).filter((i) => i.status === "machine").map((i) => i.id);
  eq("approve: machine → reviewed", await I.approveTranslations(rp, "dawn", "ar", machine, "admin"), machine.length);
  ok("…all reviewed now", (await I.themeStrings(rp, "dawn", "ar")).filter((i) => i.field !== "a.two").every((i) => i.status === "reviewed"));
  eq("approving a missing/outdated one does nothing", await I.approveTranslations(rp, "dawn", "ar", [rp.sources[1].id], "admin"), 0);

  const none = await I.autoTranslateTheme(memRepoWith(keys), null, "dawn", "ar", { missing: true }, 100, "admin");
  eq("AI off and nothing in memory: nothing written, nothing counted", [none.translated, none.aiStrings], [0, 0]);

  const bad = await I.saveHumanTranslation(rp, rp.sources.find((s) => s.field === "a.three"), "ar", "منتجات", "admin");
  eq("a hand translation that drops {{ count }} is rejected too", bad.reason, "placeholders");

  const est = I.estimateCost(["Add to cart", "Sold out"], "anthropic");
  eq("estimate: words and requests", [est.words, est.requests], [5, 1]);
  ok("estimate: a cost in dollars", est.usd > 0 && est.usd < 0.01);
  eq("cap default 2000/day", I.cleanThemeCap(null).daily_cap, 2000);
  eq("cap status resets on a new Cairo day", I.cleanThemeCapStatus({ day: "2000-01-01", strings: 99 }, T0).strings, 0);
}
function memRepoWith(keys) {
  const r = memRepo();
  for (const [field, text] of Object.entries(keys))
    r.sources.push({ id: `x${field}`, resource_type: I.THEME_KEY, resource_id: "dawn", field, source_text: text, source_hash: I.sourceHashOf(text), removed_at: null });
  return r;
}

console.log("\n7. The `t` filter and the page, through the real renderer\n");
{
  const files = {
    "layout/theme.liquid": "<html><head></head><body>{{ content_for_layout }}</body></html>",
    "templates/index.liquid":
      "[T:{{ 'general.hi' | t }}|{{ 'general.own' | t }}|{{ 'general.only_default' | t }}|{{ 'general.nope' | t }}|{{ 'cart.items' | t: count: 2 }}]" +
      "[L:{% for l in localization.available_languages %}{{ l.iso_code }}={{ l.root_url }};{% endfor %}cur={{ localization.language.iso_code }}]",
    "locales/en.default.json": JSON.stringify({ general: { hi: "Hello", own: "Own EN", only_default: "Default only" }, cart: { items: { one: "{{ count }} item", other: "{{ count }} items" } } }),
    "locales/ar.json": JSON.stringify({ general: { hi: "أهلا (ملف)", own: "ملف القالب" } }),
  };
  const catalog = { shop: { name: "T", currency: "EGP" }, products: [], collections: [], menus: [], productByHandle: new Map(), collectionByHandle: new Map(), variantById: new Map(), hiddenCount: 0 };
  const langs = [
    { code: "en", is_default: true, published: true, position: 0 },
    { code: "ar", is_default: false, published: true, position: 1 },
    { code: "he", is_default: false, published: true, position: 2 },
    { code: "fr", is_default: false, published: false, position: 3 },
  ];
  const render = (language, themeTranslations) =>
    L.renderThemePage({ files, assetBase: "/a/", mount: "/shop", catalog, route: { type: "index" }, language, locale: language === "ar" ? "ar" : "en", languages: langs, themeTranslations });
  const pick = (html, tag) => (html.match(new RegExp(`\\[${tag}:([^\\]]*)\\]`)) ?? [])[1];

  const ar = await render("ar", { "general.hi": "أهلا (مخزنة)", "cart.items.other": "{{ count }} منتجات" });
  eq("t: stored translation → theme's ar.json → default file → key", pick(ar, "T"), "أهلا (مخزنة)|ملف القالب|Default only|general.nope|2 منتجات");
  ok("ar: <html lang=\"ar\" dir=\"rtl\">", /<html lang="ar" dir="rtl"/.test(ar));
  eq("available_languages: published only, current links to the shop", pick(ar, "L"), "en=/shop/en;ar=/shop/;he=/shop/he;cur=ar");

  const arNone = await render("ar", {});
  eq("no stored translations (tables missing): today's behaviour", pick(arNone, "T").split("|").slice(0, 3).join("|"), "أهلا (ملف)|ملف القالب|Default only");
  const he = await render("he", {});
  ok("he: right-to-left too", /<html lang="he" dir="rtl"/.test(he));
  eq("he has no theme file: the default text", pick(he, "T").split("|")[0], "Hello");
  const en = await render("en", { "general.hi": "SHOULD NOT SHOW" });
  ok("en: no dir=rtl", !/dir="rtl"/.test(en));
}

console.log("\n8. Wiring (source checks)\n");
{
  const actionFiles = ["src/app/(admin)/online-store/translate/actions.ts", "src/app/(admin)/settings/languages/actions.ts"];
  for (const f of actionFiles) {
    const src = read(f);
    const fns = [...src.matchAll(/export async function (\w+)\(/g)].map((m) => {
      const body = src.slice(m.index).split(/\nexport /)[0];
      // The first statement after the signature's opening brace ("): Promise<…> {").
      const first = (body.match(/\)\s*:\s*Promise<[^\n]*\{\s*\n\s*(.*)/) ?? [])[1] ?? "";
      return [m[0], m[1], first];
    });
    ok(`${f}: has actions`, fns.length >= 4);
    for (const [, name, first] of fns) ok(`${name}: requireAdmin() is the first statement`, /await requireAdmin\(\)/.test(first), first);
    for (const [, name] of fns) {
      if (/^(get|list|estimate)/.test(name)) continue;
      const body = src.slice(src.indexOf(`export async function ${name}(`)).split(/\nexport /)[0];
      ok(`${name}: writes admin_audit`, /writeAudit\(/.test(body) || (/await done\(/.test(body) && /async function done\([\s\S]*?writeAudit\(/.test(src)));
    }
    ok(`${f}: missing tables → migration_missing`, /isMissingTable/.test(src) && /migration_missing/.test(src));
  }
  const themes = read("src/app/(admin)/online-store/themes/actions.ts");
  ok("uploadTheme re-scans the theme", /export async function uploadTheme[\s\S]*?rescanThemeQuietly\(themeId, baseName\)/.test(themes));
  ok("publishTheme re-scans the theme", /export async function publishTheme[\s\S]*?rescanThemeQuietly\(id\)/.test(themes));
  const code = read("src/app/(admin)/online-store/themes/[id]/code/actions.ts");
  ok("saving a locale file re-scans", /export async function saveThemeFile[\s\S]*?scanAffects\(path\)\) await rescanThemeQuietly/.test(code));
  const server = read("src/lib/theme-i18n-server.ts");
  ok("languages fall back when store_locales is missing", /FALLBACK_LANGUAGES/.test(server) && /isMissingTable/.test(server));
  ok("the t map is cached per language and cleared on save", /invalidateThemeTranslations/.test(server) && /invalidateThemeTranslations\(\)/.test(read("src/lib/theme-scan.ts") + server));
  ok("ai rows never overwrite the memory", /ignoreDuplicates: true/.test(server));
  for (const n of ["0095_store_languages", "0096_translations"]) {
    const sql = read(`supabase/migrations/${n}.sql`);
    ok(`${n}: says apply on the server before merging`, /APPLY ON THE SERVER BEFORE MERGING/i.test(sql));
    ok(`${n}: safe to re-run`, /if not exists/i.test(sql) && !/drop table/i.test(sql));
    ok(`${n}: has an after.sql test`, fs.existsSync(path.join(ROOT, `scripts/migration-test/${n.slice(0, 4)}/after.sql`)));
  }
  ok("settings → languages opens the Languages screen", /href: "\/settings\/languages"/.test(read("src/lib/settings.ts")));
  ok("sidebar has Translate & Adapt", /\/online-store\/translate/.test(read("src/components/sidebar.tsx")));
}

fs.rmSync(stubDir, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
