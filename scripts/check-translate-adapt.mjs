// Translate & Adapt, phases 1 and 2: store languages, theme locale keys, the `t`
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
  ok("rules: imperative for buttons (non-Arabic)", /imperative/.test(I.shortStringRules("fr", []).join ? I.shortStringRules("fr", []).join("\n") : I.shortStringRules("fr", [])));
  ok("rules: verbal nouns, not commands, for Arabic buttons", sys.includes("إضافة إلى السلة") && !/imperative mood/i.test(sys));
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

// =============================================================================
// Phase 2
// =============================================================================
const H = jiti(path.join(ROOT, "src/lib/theme-hardcoded.ts"));
const S = jiti(path.join(ROOT, "src/lib/theme-settings-text.ts"));
const R = jiti(path.join(ROOT, "src/lib/ai-copy-rules.ts"));
const emptyCatalog = () => ({ shop: { name: "T", currency: "EGP" }, products: [], collections: [], menus: [], productByHandle: new Map(), collectionByHandle: new Map(), variantById: new Map(), hiddenCount: 0 });
const enLangs = [
  { code: "en", is_default: true, published: true, position: 0 },
  { code: "ar", is_default: false, published: true, position: 1 },
];
const renderP = (files, language, extra = {}) =>
  L.renderThemePage({ files, assetBase: "/a/", mount: "/shop", catalog: emptyCatalog(), route: { type: "index" }, language, locale: language, languages: enLangs, ...extra });
const parseErrors = async (files, paths) => {
  let out = null;
  await renderP(files, "en", { parseCheck: { paths, onResult: (e) => (out = e) } });
  return out;
};
const visible = (html) => html.replace(/&#34;|&quot;/g, '"').replace(/&#39;/g, "'").replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/g, "").replace(/<!--[\s\S]*?-->/g, "").replace(/\s+/g, " ");

console.log("\n9. Finding untranslatable text (fixture with tricky cases)\n");
const FIX = `<div class="price">{{ product.price | money }}</div>
<button type="submit" name="add" class="btn">ADD TO CART</button>
<a href="/checkout" title="View cart" aria-label='Open "the" cart'>Buy Now — Checkout in 60 seconds</a>
<p>per month for {{ months }} months</p>
<p>{{ 'products.product.sold_out' | t }}</p>
<span>Save {{ product.compare_at_price | minus: product.price | money }} today</span>
{% if product.tags contains "Sale Tag" %}<span class="badge">SUMMER 2026</span>{% endif %}
{% assign label = "Hidden label" %}
{% capture msg %}Do not touch me{% endcapture %}
{%- liquid
  assign other = "Liquid block text"
-%}
<script>var s = "Not me";</script>
<style>.x:after{content:"Nor me"}</style>
{% javascript %}console.log("Not this either"){% endjavascript %}
{% schema %}{"name":"Main product","settings":[{"type":"text","id":"t","label":"Label here"}]}{% endschema %}
<input type="text" placeholder="Search our store" value="keep value">
<input type="submit" value="Subscribe">
<img src="{{ img | image_url }}" alt="Product photo">
<span>EGP 7,500</span><span>Qty</span><span>x</span><span>$19.99</span><span>12</span>
<!-- a comment with Words -->
{% comment %}Words in comment{% endcomment %}
<a href="https://example.com">https://example.com</a>
<div class="installments-box">INSTALLMENTS</div>
<p>Ships to {{ shop.name }} customers fast</p>
<{{ header_tag }}
  {% if header_tag == 'sticky-header' %}data-sticky-type="{{ section.settings.sticky }}"{% endif %}
  class="header-wrapper color-{{ scheme }}{% if sep %} header-wrapper--border-bottom{% endif %}"
></{{ header_tag }}>
{% doc %}
  Renders the product card. @example {% render 'card' %}
{% enddoc %}
<title>{{ page_title }}{%- if current_page != 1 %} &ndash; Page {{ current_page }}{% endif -%}</title>
`;
const fixFiles = {
  "layout/theme.liquid": "<html><head></head><body>{{ content_for_layout }}</body></html>",
  "templates/index.liquid": "{% assign months = 6 %}{% render 'main-product', months: months %}",
  "snippets/main-product.liquid": FIX,
  "sections/announcement.liquid": `<div class="bar"><p>Free shipping on orders over 1000 EGP</p></div>\n{% schema %}{"name":"Bar"}{% endschema %}`,
  "assets/app.js": "const x = 'Not a liquid file';",
  "locales/en.default.json": "/* header */\n" + JSON.stringify({ products: { product: { sold_out: "Sold out" } }, general: { qty: "Qty" } }, null, 2),
};
let hard;
{
  hard = H.scanHardcoded(fixFiles, { "products.product.sold_out": "Sold out", "general.qty": "Qty" });
  const texts = hard.map((i) => i.text);
  const has = (t) => texts.includes(t);
  for (const t of ["ADD TO CART", "Buy Now — Checkout in 60 seconds", "INSTALLMENTS", "SUMMER 2026", "Search our store", "Subscribe", "Product photo", "View cart", 'Open "the" cart', "Free shipping on orders over 1000 EGP"])
    ok(`found: ${t}`, has(t), JSON.stringify(texts));
  ok("found: per month for {{ months }} months (a variable inside)", texts.some((t) => /^per month for .*months$/.test(t)), JSON.stringify(texts));
  ok("found: Save … today (a filtered output inside)", texts.some((t) => /^Save .* today$/.test(t)));
  for (const t of ["Sale Tag", "Hidden label", "Do not touch me", "Liquid block text", "Not me", "Nor me", "Not this either", "Main product", "Label here", "keep value", "EGP 7,500", "x", "$19.99", "12", "Words", "Words in comment", "https://example.com", "Sold out", "Not a liquid file", "price"])
    ok(`skipped: ${t}`, !texts.some((x) => x === t || x.includes(t) && t.length > 4 && !/^(Save|per month)/.test(x)), JSON.stringify(texts));
  ok("no item comes from {% if %} conditions / assign / capture / liquid", !hard.some((i) => /Sale Tag|Hidden label|Do not touch|Liquid block/.test(i.raw)));
  ok("a tag named by Liquid (<{{ header_tag }} …>) is a tag, not text", !texts.some((t) => /sticky|header-wrapper/.test(t)), JSON.stringify(texts));
  ok("{% doc %} blocks skipped", !texts.some((t) => /Renders the product card/.test(t)));
  ok("separators and outputs at the edges stay outside: «&ndash; Page {{ n }}» → «Page»", has("Page") && !texts.some((t) => /ndash/.test(t)), JSON.stringify(texts));
  ok("no item comes from a non-liquid file", hard.every((i) => H.HARDCODED_DIRS.test(i.path)));
  const add = hard.find((i) => i.text === "ADD TO CART");
  eq("suggested key from the file and the words", add.key, "snippets.main-product.add_to_cart");
  eq("file:line", [add.path, add.line], ["snippets/main-product.liquid", 2]);
  ok("a few characters of context", add.context.includes("ADD TO CART") && add.context.length < 200);
  ok("attribute keys end in _<attr>", /_placeholder$/.test(hard.find((i) => i.text === "Search our store").key) && /_alt$/.test(hard.find((i) => i.text === "Product photo").key));
  ok("the announcement key uses the section name", hard.find((i) => /^Free shipping/.test(i.text)).key.startsWith("sections.announcement."));
  const twice = H.scanHardcoded({ "sections/a.liquid": "<p>Hello there</p><p>Hello there</p>" }, {});
  ok("the same text twice in one file shares a key", twice.length === 2 && twice[0].key === twice[1].key);
  const clash = H.scanHardcoded({ "sections/a.liquid": "<p>Hello there</p>" }, { "sections.a.hello_there": "Something else" });
  eq("a key already used for other text gets _2", clash[0].key, "sections.a.hello_there_2");
  const again = H.scanHardcoded({ "sections/a.liquid": "<p>Hello there</p>" }, { "sections.a.hello_there": "Hello there" });
  eq("…but the same key with the same English is reused (re-applying after a revert)", again[0].key, "sections.a.hello_there");
}

console.log("\n10. Make translatable: the rewrite, the locale file, revert\n");
{
  const src = fixFiles["snippets/main-product.liquid"];
  const items = hard.filter((i) => i.path === "snippets/main-product.liquid");
  const out = H.applyHardcoded(src, items);
  ok("rewritten: ADD TO CART → {{ 'key' | t }}", out.includes("{{ 'snippets.main-product.add_to_cart' | t }}"));
  ok("attributes are escape-safe", /aria-label='\{\{ '[^']+' \| t \| escape \}\}'/.test(out) && /title="\{\{ '[^']+' \| t \| escape \}\}"/.test(out), out.split("\n")[2]);
  ok("a variable inside → t: months: months", /\| t: months: months \}\}/.test(out));
  ok("{% if %} condition untouched", out.includes('{% if product.tags contains "Sale Tag" %}'));
  ok("assign / capture / script / schema untouched", ['{% assign label = "Hidden label" %}', "{% capture msg %}Do not touch me{% endcapture %}", '<script>var s = "Not me";</script>', '"label":"Label here"'].every((s) => out.includes(s)));
  ok("already | t untouched", out.includes("{{ 'products.product.sold_out' | t }}"));
  const entries = {};
  for (const i of hard) entries[i.key] = i.text.replace(/\{\{\s*([\w.]+)\s*\}\}/g, (m) => m);
  // The locale file gets the English with the variables as {{ name }}.
  const keys = Object.fromEntries(hard.map((i) => [i.key, i.text])); // as the apply action does
  const locale = H.addLocaleKeys(fixFiles["locales/en.default.json"], keys);
  const parsed = JSON.parse(locale);
  eq("nested key created in en.default.json", parsed.snippets["main-product"].add_to_cart, "ADD TO CART");
  eq("existing keys kept", parsed.products.product.sold_out, "Sold out");
  let threw = "";
  try { H.addLocaleKeys(locale, { "snippets.main-product.add_to_cart.deeper": "x" }); } catch (e) { threw = e.message; }
  ok("a key that would replace text with an object is refused", /clash/.test(threw), threw);
  let stale = "";
  try { H.applyHardcoded(src.replace("ADD TO CART", "ADD TO BAG"), items); } catch (e) { stale = e.message; }
  const ids = new Set(hard.map((i) => i.id));
  const rescanned = H.scanHardcoded({ ...fixFiles, "snippets/main-product.liquid": src.replace("ADD TO CART", "ADD TO BAG!") }, {});
  ok("ids change when the text at the same place changes (so apply reports stale)", !rescanned.some((i) => /ADD TO BAG/.test(i.text) && ids.has(i.id)) && rescanned.some((i) => i.text === "INSTALLMENTS" && ids.has(i.id)));
  ok("a file changed since the scan is refused (stale)", /stale/.test(stale), stale);

  const before = { ...fixFiles, "locales/en.default.json": fixFiles["locales/en.default.json"] };
  const after = { ...fixFiles, "snippets/main-product.liquid": out, "locales/en.default.json": locale };
  const pe = await parseErrors(after, ["snippets/main-product.liquid"]);
  eq("the rewritten file parses as Liquid", pe, {});
  const bad = await parseErrors({ ...after, "snippets/main-product.liquid": out + "{% if %}" }, ["snippets/main-product.liquid"]);
  ok("…and a broken one is reported (so it is rolled back)", Object.keys(bad).length === 1);
  const htmlBefore = visible(await renderP(before, "en"));
  const htmlAfter = visible(await renderP(after, "en"));
  eq("the page shows the same English after the rewrite", htmlAfter, htmlBefore);
  for (const t of ["ADD TO CART", "per month for 6 months", "INSTALLMENTS", "Buy Now — Checkout in 60 seconds"]) ok(`…including «${t}»`, htmlAfter.includes(t));
  const ar = visible(await renderP(after, "ar", { themeTranslations: { "snippets.main-product.add_to_cart": "إضافة إلى السلة", [hard.find((i) => /^per month/.test(i.text)).key]: "شهرياً لمدة {{ months }} أشهر" } }));
  ok("ar: the stored translation shows", ar.includes("إضافة إلى السلة") && !ar.includes("ADD TO CART"));
  ok("ar: the variable is filled in the translation", ar.includes("شهرياً لمدة 6 أشهر"));
  const revertBack = { ...after, "snippets/main-product.liquid": src };
  eq("revert (the kept original) gives back the same page", visible(await renderP(revertBack, "en")), htmlBefore);
  const diff = H.lineDiff(src, out);
  ok("diff preview: - old line, + new line", diff.some((d) => d.kind === "-" && d.text.includes("ADD TO CART")) && diff.some((d) => d.kind === "+" && d.text.includes("| t }}")));

  const fw = read("src/lib/theme-file-write.ts");
  ok("writes keep the original in theme_file_edits once", /theme_file_edits/.test(fw) && /createdOriginal/.test(fw));
  const ha = read("src/app/(admin)/online-store/translate/hardcoded-actions.ts");
  ok("apply: parse check before writing", /liquidParseErrors\(/.test(ha));
  ok("apply: render check before (overrides) and after (fresh)", (ha.match(/themeRenderFailures\(/g) ?? []).length >= 2);
  ok("apply: rolls files back when the page breaks", /undoThemeWrite\(/.test(ha) && /rolledBack/.test(ha));
  ok("apply: registers the new keys (rescan)", /rescanThemeQuietly\(/.test(ha));
  ok("revert uses the code editor's revert (original from theme_file_edits)", /revertThemeFile\(/.test(ha));
  ok("code editor saves go through the same writer", /writeThemeFile\(/.test(read("src/app/(admin)/online-store/themes/[id]/code/actions.ts")));
}

console.log("\n11. Theme settings text, translated at render\n");
{
  const files = {
    "layout/theme.liquid": "<html><head></head><body>[G:{{ settings.tagline }}|{{ settings.link }}|{{ settings.size }}]{{ content_for_layout }}</body></html>",
    "config/settings_schema.json": JSON.stringify([{ name: "theme_info", theme_name: "Fx" }, { name: "General", settings: [
      { type: "text", id: "tagline", default: "Beauty for everyone" },
      { type: "url", id: "link", default: "/collections/all" },
      { type: "range", id: "size", default: 12 },
      { type: "color", id: "accent", default: "#ff0000" },
    ] }]),
    "templates/index.json": JSON.stringify({ sections: { hero: { type: "hero", settings: { heading: "SUMMER 2026", button_label: "Shop now", image: "shopify://shop_images/x.jpg" }, blocks: { b1: { type: "line", settings: { text: "<p>Free delivery</p>" } } }, block_order: ["b1"] } }, order: ["hero"] }),
    "sections/hero.liquid": `[S:{{ section.settings.heading }}|{{ section.settings.button_label }}|{{ section.settings.image }}]{% for b in section.blocks %}[B:{{ b.settings.text }}]{% endfor %}
{% schema %}{"name":"Hero","settings":[{"type":"text","id":"heading","default":"Hi"},{"type":"text","id":"button_label"},{"type":"image_picker","id":"image"}],"blocks":[{"type":"line","settings":[{"type":"richtext","id":"text"}]}]}{% endschema %}`,
  };
  const fields = S.extractSettingTexts(files);
  const vals = Object.values(fields);
  for (const t of ["Beauty for everyone", "SUMMER 2026", "Shop now", "<p>Free delivery</p>"]) ok(`registered: ${t}`, vals.includes(t), JSON.stringify(fields));
  ok("links, images, colours and numbers never registered", !vals.some((v) => /^\/collections|shopify:|#ff0000|^12$/.test(String(v))));
  ok("field names say where the text lives", Object.keys(fields).some((k) => k === "settings.tagline") && Object.keys(fields).some((k) => /::hero\.heading$/.test(k)) && Object.keys(fields).some((k) => /::hero\.blocks\.b1\.text$/.test(k)), JSON.stringify(Object.keys(fields)));
  const custom = S.extractSettingTexts(files, { settings: { tagline: "Glow every day" }, sections: {} });
  ok("customizer overrides are what gets registered", Object.values(custom).includes("Glow every day") && !Object.values(custom).includes("Beauty for everyone"), JSON.stringify(custom));

  const h = (t) => I.sourceHashOf(t);
  const settingText = { [h("Beauty for everyone")]: "جمال للجميع", [h("SUMMER 2026")]: "صيف 2026", [h("Shop now")]: "التسوق الآن", [h("<p>Free delivery</p>")]: "<p>توصيل مجاني</p>", [h("/collections/all")]: "WRONG", [h("12")]: "WRONG" };
  const used = new Set();
  const ar = await renderP(files, "ar", { settingText, usedTranslations: used });
  const pickT = (html, tag) => (html.match(new RegExp(`\\[${tag}:([^\\]]*)\\]`)) ?? [])[1];
  eq("global text setting translated; link and number untouched", pickT(ar, "G"), "جمال للجميع|/collections/all|12");
  ok("section settings translated; image untouched", (pickT(ar, "S") ?? "").startsWith("صيف 2026|التسوق الآن|"), pickT(ar, "S"));
  eq("block richtext translated", pickT(ar, "B"), "<p>توصيل مجاني</p>");
  ok("the translations used are reported (so the browser translator leaves them)", used.has("صيف 2026") && used.has("جمال للجميع"));
  const en = await renderP(files, "en", {});
  eq("en / no stored translations: the merchant's text", pickT(en, "S").split("|").slice(0, 2), ["SUMMER 2026", "Shop now"]);

  // Outdated: only translations of the CURRENT text are served.
  const rp = memRepo();
  const res = { type: I.THEME_SETTING, id: "fx" };
  await I.registerThemeKeys(rp, res, { "x::hero.heading": "SUMMER 2026" }, T0);
  const src = rp.sources[0];
  await I.saveHumanTranslation(rp, src, "ar", "صيف 2026", "admin");
  eq("currentByHash: current translation served", I.byHash(await I.currentByHash(rp, res, "ar"), "SUMMER 2026"), "صيف 2026");
  await I.registerThemeKeys(rp, res, { "x::hero.heading": "WINTER 2026" }, T0);
  eq("…after the merchant changes the text, the old translation is not served", I.byHash(await I.currentByHash(rp, res, "ar"), "WINTER 2026"), "WINTER 2026");
  const items = await I.themeStrings(rp, res, "ar");
  eq("…and it shows as outdated in the list", items[0].status, "outdated");
  const cs = read("src/app/(admin)/online-store/themes/[id]/customize/actions.ts");
  ok("saving in the customizer re-registers settings text", (cs.match(/rescanThemeQuietly\(/g) ?? []).length >= 2);
}

console.log("\n12. Menus and store details by language\n");
{
  const files = {
    "layout/theme.liquid": "<html><head></head><body>[M:{% for l in linklists['main-menu'].links %}{{ l.title }};{% endfor %}][N:{{ shop.name }}]</body></html>",
    "templates/index.liquid": "",
  };
  const h = (t) => I.sourceHashOf(t);
  const storeText = { [h("Home")]: "الرئيسية", [h("Shop all")]: "كل المنتجات" };
  const ar = await renderP(files, "ar", { storeText });
  ok("fallback menu: Home / Shop all translated", /\[M:الرئيسية;كل المنتجات;/.test(ar), (ar.match(/\[M:[^\]]*\]/) ?? [])[0]);
  const en = await renderP(files, "en", {});
  ok("…and English without translations", /\[M:Home;Shop all;/.test(en));
  // Dawn 16 renders its header menu from a snippet that reads `section` implicitly.
  const snipFiles = {
    "layout/theme.liquid": "<body>{{ content_for_layout }}[LS:{% render 'who' %}]</body>",
    "templates/index.json": JSON.stringify({ sections: { h: { type: "hd", settings: { menu: "main-menu" } } }, order: ["h"] }),
    "sections/hd.liquid": "{% render 'menu' %}{% schema %}{\"name\":\"H\",\"settings\":[{\"type\":\"link_list\",\"id\":\"menu\"}]}{% endschema %}",
    "snippets/menu.liquid": "[SN:{% for l in section.settings.menu.links %}{{ l.title }};{% endfor %}|{{ shop.name }}]",
    "snippets/who.liquid": "{{ shop.name }}|{{ section.id }}",
  };
  const sc = emptyCatalog();
  sc.menus = [{ handle: "main-menu", title: "Main", items: [{ title: "New arrivals", url: "/collections/all", children: [] }] }];
  const snipAr = await L.renderThemePage({ files: snipFiles, assetBase: "/a/", mount: "/shop", catalog: sc, shopName: "Beauty", route: { type: "index", path: "/" }, language: "ar", locale: "ar", languages: enLangs });
  eq("a snippet sees `section` and `shop` (Dawn 16 header menu)", (snipAr.match(/\[SN:([^\]]*)\]/) ?? [])[1], "New arrivals;|Beauty");
  eq("a snippet from the layout sees `shop`, and no section", (snipAr.match(/\[LS:([^\]]*)\]/) ?? [])[1], "Beauty|");
  const svc = read("src/lib/theme-render-service.ts");
  ok("storefront: menu titles and shop name/description swapped by language", /localCatalog/.test(svc) && /shopName: req\.shopName \? swap\(/.test(svc) && /storeText/.test(svc));
  const cat = read("src/lib/api/catalog.ts");
  ok("menus API (?lang) returns translated titles", /storeTextFor\(/.test(cat) && /byHash\(store, /.test(cat));
  const scan = read("src/lib/theme-scan.ts");
  ok("rescan registers menus (with the Home / Shop all fallback) and shop text", /Shop all/.test(scan) && /menuTexts/.test(scan) && /shop/.test(scan));
  const srv = read("src/lib/theme-i18n-server.ts");
  ok("menus and shop are their own resource types", /MENU_ITEM/.test(srv) && /SHOP_TEXT/.test(srv) && /THEME_SETTING/.test(srv));
  eq("resource type names", [I.THEME_SETTING, I.MENU_ITEM, I.SHOP_TEXT], ["theme_setting", "menu_item", "shop"]);
}

console.log("\n13. machine_translation: on / fallback / off\n");
{
  const srv = read("src/lib/theme-i18n-server.ts");
  const fn = srv.match(/export const cleanMachineMode = [\s\S]*?\n\};/)[0].replace(/export const cleanMachineMode = \(raw: unknown\): MachineMode =>/, "(raw) =>").replace(/ as \{[^}]*\} \| null/, "");
  const clean = eval(fn);
  eq("default (no row) is fallback", clean(null), "fallback");
  eq("on", clean({ mode: "on" }), "on");
  eq("off", clean({ mode: "off" }), "off");
  eq("garbage → fallback", clean({ mode: "always" }), "fallback");
  const sh = read("src/lib/storefront-handler.ts");
  ok("fallback: stored translations are kept as they are", /mode === "fallback"/.test(sh) && /res\.translated/.test(sh));
  ok("off: no browser translator, and /translate returns the text as is", /mode !== "off"/.test(sh) && /"off"/.test(sh));
  const la = read("src/app/(admin)/settings/languages/actions.ts");
  ok("Settings → Languages: get/set the mode, with coverage %", /export async function getMachineTranslation/.test(la) && /export async function setMachineTranslation/.test(la) && /pct/.test(la));
  ok("Languages page shows the three modes", /MachineCard/.test(read("src/app/(admin)/settings/languages/page.tsx")));
}

console.log("\n14. Arabic UI wording: gender-neutral\n");
{
  const ar = R.uiRulesFor("ar").join("\n");
  const fr = R.uiRulesFor("fr").join("\n");
  ok("ar rules: verbal nouns (إضافة إلى السلة, إتمام الشراء, دخول, اشتراك)", ["إضافة إلى السلة", "إتمام الشراء", "دخول", "اشتراك"].every((w) => ar.includes(w)));
  ok("fr rules: no Arabic-specific rule", !/إضافة|مصدر/.test(fr) && fr.length > 0);
  for (const t of ["أضف إلى السلة", "اشتر الآن", "ادخل", "اشترك", "تسوق الآن", "اختر المقاس"]) ok(`gendered: ${t}`, R.arabicGenderedCommand(t));
  for (const t of ["إضافة إلى السلة", "إتمام الشراء", "دخول", "اشتراك", "التسوق الآن", "سلة التسوق", "أضف هذا المنتج إلى قائمة الأمنيات لأنه رائع جداً ومميز"]) ok(`neutral (or a sentence): ${t}`, !R.arabicGenderedCommand(t));
  ok("the AI prompt for ar carries the rule; fr does not", String(I.shortStringRules("ar", [])).includes("إضافة إلى السلة") && !String(I.shortStringRules("fr", [])).includes("إضافة إلى السلة"));

  const rp = memRepo();
  await I.registerThemeKeys(rp, "dawn", { "p.add": "Add to cart", "p.buy": "Buy now" }, T0);
  const ai = fakeAi((t) => (t === "Add to cart" ? "أضف إلى السلة" : "الشراء الآن"));
  const r = await I.autoTranslateTheme(rp, ai, "dawn", "ar", { missing: true }, 100, "admin");
  eq("AI answer «أضف إلى السلة» rejected as gendered", r.rejected.map((x) => [x.field, x.reason]), [["p.add", "gendered"]]);
  const items = await I.themeStrings(rp, "dawn", "ar");
  eq("…nothing saved for it; the neutral one saved", [items.find((i) => i.field === "p.add").value, items.find((i) => i.field === "p.buy").value], [null, "الشراء الآن"]);
  const fr2 = memRepo();
  await I.registerThemeKeys(fr2, "dawn", { "p.add": "Add to cart" }, T0);
  const rf = await I.autoTranslateTheme(fr2, fakeAi(() => "أضف au panier"), "dawn", "fr", { missing: true }, 100, "admin");
  eq("other languages are not affected by the Arabic rule", rf.rejected.length, 0);
  const human = await I.saveHumanTranslation(rp, rp.sources.find((s) => s.field === "p.add"), "ar", "أضف إلى السلة", "admin");
  ok("a person may still choose any wording (never overwritten)", human.ok !== false && !human.reason, JSON.stringify(human));
  const r2 = await I.autoTranslateTheme(rp, ai, "dawn", "ar", { ids: rp.sources.map((s) => s.id) }, 100, "admin");
  eq("…and auto-translate leaves the hand edit alone", (await I.themeStrings(rp, "dawn", "ar")).find((i) => i.field === "p.add").value, "أضف إلى السلة");
  ok("…(kept, not redone)", r2.translated === 0);
  const mem = memRepo();
  await I.registerThemeKeys(mem, "dawn", { "p.add": "Add to cart" }, T0);
  await mem.memoryPut([{ locale: "ar", source_hash: I.sourceHashOf("Add to cart"), source_text: "Add to cart", value: "أضف إلى السلة", origin: "ai" }]);
  const r3 = await I.autoTranslateTheme(mem, fakeAi(() => "إضافة إلى السلة"), "dawn", "ar", { missing: true }, 100, "admin");
  eq("an old gendered AI memory entry is not reused", (await I.themeStrings(mem, "dawn", "ar"))[0].value, "إضافة إلى السلة");
  ok("…(asked the AI instead)", r3.aiStrings === 1);

  const srv = read("src/lib/theme-i18n-server.ts");
  ok("glossary seed: Cart → سلة التسوق", /term: "Cart", translation: "سلة التسوق"/.test(srv));
  ok("glossary seed: Bag → سلة التسوق (not حقيبتك)", /term: "Bag", translation: "سلة التسوق"/.test(srv));
  ok("glossary seed: Checkout → إتمام الشراء", /term: "Checkout", translation: "إتمام الشراء"/.test(srv));
  ok("glossary seed runs once and never overwrites a merchant's term", /GLOSSARY_SEEDED_ROW/.test(srv) && /ensureGlossarySeed[\s\S]*?ignoreDuplicates: true/.test(srv));
}

console.log("\n15. Phase 2 wiring and screens\n");
{
  for (const f of ["src/app/(admin)/online-store/translate/hardcoded-actions.ts", "src/app/(admin)/online-store/translate/glossary-actions.ts"]) {
    const src = read(f);
    ok(`${f}: "use server"`, /^["']use server["']/.test(src.trimStart()));
    const fns = [...src.matchAll(/export async function (\w+)\(/g)];
    ok(`${f}: has actions`, fns.length >= 3);
    for (const m of fns) {
      const body = src.slice(m.index).split(/\nexport /)[0];
      const first = (body.match(/\)\s*:\s*Promise<[^\n]*\{\s*\n\s*(.*)/) ?? [])[1] ?? "";
      ok(`${m[1]}: requireAdmin() is the first statement`, /await requireAdmin\(\)/.test(first), first);
      if (!/^(scan|preview|list)/.test(m[1])) ok(`${m[1]}: writes admin_audit`, /writeAudit\(/.test(body));
    }
  }
  const page = read("src/app/(admin)/online-store/translate/page.tsx");
  ok("Translate page: the untranslatable-text tool", /scanHardcodedText/.test(page) && /previewHardcoded/.test(page) && /applyHardcodedText/.test(page) && /revertHardcodedFile/.test(page));
  ok("Translate page: the glossary", /saveGlossaryTerm/.test(page) && /deleteGlossaryTerm/.test(page));
  ok("Translate page: theme settings, menus and store details tabs", /settings:/.test(page) && /menus:/.test(page) && /shop:/.test(page));
  ok("Translate page: compact rows, the editor opens inline", /truncate p-1\.5/.test(page) && /editing === i\.id &&/.test(page));
  ok("Translate page: the gendered rejection is explained", /rejected_gendered/.test(page));
  const noFem = /اختاري|اضغطي|استخدمي|راجعي|أضيفي|احفظي|انشري/;
  for (const f of ["src/app/(admin)/online-store/translate/page.tsx", "src/app/(admin)/settings/languages/page.tsx"])
    ok(`${f}: neutral Arabic (no feminine/masculine commands to the merchant)`, !noFem.test(read(f)), (read(f).match(noFem) ?? [])[0]);
  ok("sidebar/breadcrumb: Languages has an Arabic label", /nav_languages: \{ ar: "اللغات"/.test(read("src/lib/i18n.tsx")) && /nav_languages/.test(read("src/components/sidebar.tsx")));
}

console.log("\n16. Page titles: current_tags and the store name\n");
{
  // Dawn's own <title> lines.
  const title = "<title>{{ page_title }}{%- if current_tags %} &ndash; tagged \"{{ current_tags | join: ', ' }}\"{% endif -%}{%- if current_page != 1 %} &ndash; Page {{ current_page }}{% endif -%}{%- unless page_title contains shop.name %} &ndash; {{ shop.name }}{% endunless -%}</title>";
  const files = { "layout/theme.liquid": `<html><head>${title}</head><body>[CT:{% if current_tags %}yes{% else %}no{% endif %}|{{ current_tags | size }}]{{ content_for_layout }}</body></html>`, "templates/index.liquid": "", "templates/collection.liquid": "" };
  const cat = emptyCatalog();
  cat.shop.name = "Beauty Bar";
  const r = (route) => L.renderThemePage({ files, assetBase: "/a/", mount: "/shop", catalog: cat, route, language: "en", locale: "en", languages: enLangs });
  const t = (html) => (html.match(/<title>([^<]*)<\/title>/) ?? [])[1];
  const home = await r({ type: "index", path: "/", page: 1 });
  eq("home title: the store name, no 'tagged'", t(home), "Beauty Bar");
  eq("current_tags is nil (falsy, size 0), as on Shopify without a tag filter", (home.match(/\[CT:([^\]]*)\]/) ?? [])[1], "no|0");
  eq("page 2 keeps «– Page 2»", t(await r({ type: "index", path: "/", page: 2 })), "Beauty Bar &ndash; Page 2");
  const coll = { title: "BAGS", handle: "bags", products: [], products_count: 0, all_products_count: 0 };
  eq("collection title", t(await r({ type: "collection", path: "/collections/bags", collection: coll, page: 1 })), "BAGS — Beauty Bar");
  const unnamed = emptyCatalog();
  eq("no name set: «Store» (the fallback)", t(await L.renderThemePage({ files, assetBase: "/a/", mount: "/shop", catalog: { ...unnamed, shop: { ...unnamed.shop, name: "" } }, route: { type: "index", path: "/", page: 1 }, language: "en", locale: "en", languages: enLangs })), "Store");
  const sd = read("src/lib/storefront-data.ts");
  ok("the store name is read from Settings → General (general.store_name)", /const general = \(all\.general/.test(sd) && /name: str\(s\.store_name\)/.test(sd));
  ok("the catalog cache is shared across bundles (globalThis)", /__storefrontCatalogCache/.test(sd));
  ok("saving Settings → General clears it, so the new name shows at once", /if \(section === "general"\) invalidateCatalog\(\);/.test(read("src/app/(admin)/settings/actions.ts")));
}

console.log("\n17. RTL: heading accents, text logo, edge spaces, brand names kept\n");
{
  // The theme's own lines (Beauty Bar): the logo, a heading whose {%- -%}
  // eats the space before <em>, and the offer line.
  const files = {
    "layout/theme.liquid": `<html lang="en"><head><style>#cc .cc__heading-em{font-style:italic}</style></head><body>{% section 'header' %}{{ content_for_layout }}</body></html>`,
    "sections/header.liquid": `<a href="/" class="site-header__logo">
      {{ section.settings.logo_text | default: 'Beauty' }}<em>{{ section.settings.logo_em | default: 'Bar' }}</em>
    </a>{% schema %}{"name":"Header","settings":[{"type":"text","id":"logo_text","default":"Beauty"},{"type":"text","id":"logo_em","default":"Bar"}]}{% endschema %}`,
    "templates/index.json": JSON.stringify({ sections: { cc: { type: "cc", settings: { heading: "Shop", heading_italic: "By Category" } } }, order: ["cc"] }),
    "sections/cc.liquid": `<h2 class="cc__heading">
  {{ section.settings.heading }}
  {%- if section.settings.heading_italic != blank -%} <em class="cc__heading-em">{{ section.settings.heading_italic }}</em>{%- endif -%}
</h2>{% schema %}{"name":"CC","settings":[{"type":"text","id":"heading"},{"type":"text","id":"heading_italic"}]}{% endschema %}`,
  };
  const en = await renderP(files, "en");
  const ar = await renderP(files, "ar");
  ok("cause: {%- -%} eats the space, the page says «Shop<em» (as Shopify renders it)", /Shop<em class="cc__heading-em">By Category/.test(en) && /Beauty<em>Bar<\/em>/.test(en));
  ok("the renderer keeps the theme's markup as written in Arabic too (no HTML rewriting)", /Shop<em class="cc__heading-em">/.test(ar) && /Beauty<em>Bar<\/em>/.test(ar));
  ok("en: no shim at all (the English page is unchanged)", !/rtl-type-shim/.test(en) && !/dir="rtl"/.test(en));
  ok("ar: dir=rtl and the shim, once", /<html lang="ar" dir="rtl"/.test(ar) && (ar.match(/id="rtl-type-shim"/g) ?? []).length === 1);
  ok("ar: the shim is the last thing in <head>, after the theme's own CSS", /cc__heading-em\{font-style:italic\}<\/style>[\s\S]*<style id="rtl-type-shim">[^<]*<\/style><\/head>/.test(ar));
  const css = L.RTL_TYPE_SHIM_CSS;
  const rules = css.split("}").filter(Boolean);
  ok("every rule is scoped to html[dir=\"rtl\"]", rules.length === 3 && rules.every((r) => r.startsWith('html[dir="rtl"] ')), css);
  ok("accent in a heading or text logo is upright in RTL (beats the theme's #id rule)", /:is\(h1,h2,h3,h4,h5,h6,[^)]*__logo[^)]*\) :is\(em,i\)\{font-style:normal!important/.test(css));
  ok("a real (collapsible) space before the accent, not a physical margin", /em::before\{content:" "\}/.test(css) && !/margin-(left|right)|padding-(left|right)/.test(css));
  ok("a text logo takes its direction from its letters (Latin stays LTR); image logos untouched", /:not\(:has\(img,svg,picture\)\)\{unicode-bidi:plaintext;white-space:nowrap\}/.test(css));
  eq("the shim is added once however often it runs", L.withRtlTypeShim(L.withRtlTypeShim("<html><head></head></html>")).match(/rtl-type-shim/g).length, 1);
  ok("no </head>: still added", /^<style id="rtl-type-shim">/.test(L.withRtlTypeShim("<p>x</p>")));

  // A brand name kept as written is a stored translation: named for the browser translator.
  const h = (t) => I.sourceHashOf(t);
  const used = new Set();
  await renderP(files, "ar", { settingText: { [h("Beauty")]: "Beauty", [h("Bar")]: "Bar", [h("Shop")]: "التسوق", [h("By Category")]: "حسب الفئة" }, usedTranslations: used });
  ok("a translation kept exactly as the source (the logo) is reported as stored", used.has("Beauty") && used.has("Bar") && used.has("التسوق"), JSON.stringify([...used]));
  ok("hasStored: identical stored → true, none → false", I.hasStored({ [h("Beauty")]: "Beauty" }, "Beauty") && !I.hasStored({}, "Beauty") && !I.hasStored({ [h(" ")]: "x" }, " "));
  const rs = read("src/lib/theme-render-service.ts");
  ok("menus and shop text: same rule (hasStored)", /if \(t !== s \|\| hasStored\(text\.store, s\)\) used\.add\(t\);/.test(rs));

  // Edge spaces: the source's leading/trailing whitespace survives every path.
  eq("keepEdges: leading space", I.keepEdges(" — tap to copy your code", "— الضغط لنسخ الكود"), " — الضغط لنسخ الكود");
  eq("keepEdges: trailing, and the translator's own edges dropped", I.keepEdges("Shop ", "  التسوق  "), "التسوق ");
  eq("keepEdges: no edges in the source, none in the result", I.keepEdges("Bags", " شنط "), "شنط");
  eq("keepEdges: inner spaces are the translator's", I.keepEdges(" a b ", "ا  ب"), " ا  ب ");
  const rp = memRepoWith({ "x.rest": " — tap to copy your code", "x.lead": "Extra 10% off" });
  const saved = await I.saveHumanTranslation(rp, rp.sources.find((s) => s.field === "x.rest"), "ar", "— الضغط لنسخ الكود", "admin");
  const v = (f) => [...rp.trs.values()].find((t) => t.source_id === `x${f}`)?.value;
  ok("saving in the editor keeps the source's leading space", saved.ok && v("x.rest") === " — الضغط لنسخ الكود", JSON.stringify(v("x.rest")));
  const rp2 = memRepoWith({ "x.rest": " — tap to copy your code" });
  await I.autoTranslateTheme(rp2, fakeAi(() => "— الضغط لنسخ الكود"), "dawn", "ar", { missing: true }, 10, "admin");
  ok("the AI's trimmed answer gets the edge back", [...rp2.trs.values()][0]?.value === " — الضغط لنسخ الكود", JSON.stringify([...rp2.trs.values()][0]?.value));
  const r = await I.translateTexts([" — tap to copy your code"], "ar", { ai: null, memoryGet: async () => [{ locale: "ar", source_hash: h(" — tap to copy your code"), source_text: " — tap to copy your code", value: "— الضغط لنسخ الكود", origin: "human" }], memoryPut: async () => {}, glossary: [] });
  eq("a memory hit gets the edge back too", r.done.map((d) => d.value), [" — الضغط لنسخ الكود"]);
}

console.log("\n18. Beauty Bar theme edit: a space before each heading accent (scripts/theme-edits)\n");
{
  const TE = await import(new URL("../scripts/theme-edits/beautybar-heading-spaces.mjs", import.meta.url));
  // The theme's own line shapes, as uploaded.
  const before = {
    "sections/category-circles.liquid": `<h2 class="cc__heading">\n  {{ section.settings.heading }}\n  {%- if section.settings.heading_italic != blank -%} <em class="cc__heading-em">{{ section.settings.heading_italic }}</em>{%- endif -%}\n</h2>`,
    "sections/price-tiers.liquid": `<h2 class="pt__heading">\n  {{ section.settings.heading }}\n  {%- if section.settings.heading_italic != blank -%}\n    <em class="pt__heading-em">{{ section.settings.heading_italic }}</em>\n  {%- endif -%}\n</h2>`,
    "sections/offer-ticker-bar.liquid": `<style>#ot .ot__lead{\n    letter-spacing:-.01em; margin-right:5px;\n  }</style><span class="ot__line">\n  {%- if section.settings.offer_lead != blank -%}\n    <strong class="ot__lead">{{ section.settings.offer_lead }}</strong>\n  {%- endif -%}\n  {%- if section.settings.offer_rest != blank -%}\n    <span class="ot__rest">{{ section.settings.offer_rest }}</span>\n  {%- endif -%}\n</span>`,
  };
  const after = {};
  for (const [file, find, replace, times] of TE.EDITS) {
    if (!before[file]) continue;
    const r = TE.applyEdit(before[file], find, replace, times);
    ok(`${file}: applies exactly once`, !r.error, r.error);
    after[file] = r.text;
    ok(`${file}: a second run refuses (already applied)`, Boolean(TE.applyEdit(r.text, find, replace, times).error));
  }
  const page = (secs, settings) => ({
    "layout/theme.liquid": "<html><head></head><body>{{ content_for_layout }}</body></html>",
    "templates/index.json": JSON.stringify({ sections: Object.fromEntries(Object.keys(secs).map((f, i) => [`s${i}`, { type: f.replace(/^sections\/|\.liquid$/g, ""), settings }])), order: Object.keys(secs).map((_, i) => `s${i}`) }),
    ...Object.fromEntries(Object.entries(secs).map(([f, src]) => [f, src + `{% schema %}{"name":"x","settings":[]}{% endschema %}`])),
  });
  const settings = { heading: "Shop", heading_italic: "By Category", offer_lead: "Extra 10% off", offer_rest: "— tap to copy your code" };
  const enB = await renderP(page(before, settings), "en");
  const enA = await renderP(page(after, settings), "en");
  ok("before: «Shop<em», and the offer gap is a physical margin-right (the bug)", /Shop<em class="cc__heading-em">/.test(enB) && /margin-right:5px/.test(enB));
  ok("after: exactly one space before each accent", /Shop <em class="cc__heading-em">By Category/.test(enA) && /Shop <em class="pt__heading-em">/.test(enA), visible(enA));
  ok("offer bar: the 5px gap is logical (margin-inline-end), no text space added (English unchanged)", /margin-inline-end:5px;/.test(enA) && !/margin-right:5px/.test(enA) && /Extra 10% off<\/strong><span class="ot__rest">— tap/.test(enA));
  const empty = await renderP(page(after, { heading: "Shop", heading_italic: "", offer_lead: "", offer_rest: "tap" }), "en");
  ok("no accent: nothing dangling (no stray <em>, no space)", !/<em/.test(empty) && /Shop\s*<\/h2>/.test(empty));
  const ar = await renderP(page(after, { ...settings, heading: "التسوق", heading_italic: "حسب الفئة" }), "ar");
  ok("ar: the Liquid space and the shim's ::before are one collapsible space (no double)", /التسوق <em class="cc__heading-em">/.test(ar) && /em::before\{content:" "\}/.test(ar) && !/التسوق  /.test(ar));
  ok("the logo is not touched", !TE.EDITS.some(([f]) => /header/.test(f)));
}

fs.rmSync(stubDir, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
