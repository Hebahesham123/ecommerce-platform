// Translate & Adapt, phase 1: one hub for the catalogue (products, collections,
// blog posts) with a theme picker.
//
// Real modules, no network, no real AI: catalog-i18n, theme-i18n, catalog-locale,
// theme-pick and content-translations through jiti; the 0096 tables are an
// in-memory I18nRepo, the database a tiny in-memory stub, the AI a fake.
//
//   1. fields of products, collections and posts
//   2. progress counts (per field, per item, per type) and the list filters
//   3. outdated when the original changes (never silently kept or deleted)
//   4. auto-translate never touches reviewed or hand-edited fields
//   5. the daily cap (memory hits are free)
//   6. the theme picker: a non-published theme of the same lineage shares the
//      translations; one of another lineage starts empty
//   7. the move of products.translations / collections.translations (0088)
//      into 0096, without losing anything, and the projection back
//   8. the storefront prefers stored translations over /shop/translate
//   9. wiring: requireAdmin, the cap, the tick, the old page, Arabic UI text
//  10. AI-written descriptions in the hub, and the old auto-translate setting
import fs from "fs";
import os from "os";
import path from "path";
import { createRequire } from "module";
import { fileURLToPath } from "url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..").replace(/^[a-z]:/, (d) => d.toUpperCase());
const SD = fs.mkdtempSync(path.join(os.tmpdir(), "check-translate-hub-"));
const w = (n, src) => { const p = path.join(SD, n); fs.writeFileSync(p, src); return p; };
const require = createRequire(path.join(ROOT, "package.json"));
// Line endings as git stores them (the working copy may be CRLF).
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8").replace(/\r\n/g, "\n");

let pass = 0, fail = 0;
const ok = (name, cond, extra = "") => {
  if (cond) { pass++; console.log("  ok   " + name); }
  else { fail++; console.log("  FAIL " + name + (extra ? "  -> " + extra : "")); }
};
const eq = (name, got, want) => ok(name, JSON.stringify(got) === JSON.stringify(want), `got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);

// ---- stubs -------------------------------------------------------------------------------
globalThis.__HUB = { themes: [], published: null };
const serverOnly = w("server-only.js", "module.exports = {};\n");
const sbStub = w("sb.js", `
function table(name) {
  const rows = () => (name === "themes" ? globalThis.__HUB.themes : []);
  let filters = [];
  const run = () => ({ data: rows().filter((r) => filters.every(([k, v]) => r[k] === v)).map((r) => ({ ...r })), error: null });
  const b = {
    select() { return b; },
    eq(k, v) { filters.push([k, v]); return b; },
    order() { return b; },
    limit() { return b; },
    maybeSingle() { const r = run(); return Promise.resolve({ data: r.data[0] ?? null, error: null }); },
    then(res, rej) { return Promise.resolve(run()).then(res, rej); },
  };
  return b;
}
module.exports = { getServerSupabase: () => ({ from: table }), isSupabaseConfigured: () => true };`);
const renderStub = w("render.js", `module.exports = { getPublishedThemeId: async () => globalThis.__HUB.published };`);
const dataStub = w("storefront-data.js", `module.exports = { descriptionHtml: (t) => globalThis.__DH(t) };`);
const jiti = require("jiti")(path.join(ROOT, "package.json"), {
  alias: {
    "@/lib/supabase/server": sbStub,
    "@/lib/theme-render-service": renderStub,
    "@/lib/storefront-data": dataStub,
    "@/": path.join(ROOT, "src") + "/",
    "server-only": serverOnly,
  },
  interopDefault: true,
  cache: false,
});
const C = jiti(path.join(ROOT, "src/lib/catalog-i18n.ts"));
const I = jiti(path.join(ROOT, "src/lib/theme-i18n.ts"));
const T = jiti(path.join(ROOT, "src/lib/content-translations.ts"));
globalThis.__DH = jiti(path.join(ROOT, "src/lib/description-html.ts")).descriptionHtml;
const CL = jiti(path.join(ROOT, "src/lib/catalog-locale.ts"));
const TP = jiti(path.join(ROOT, "src/lib/theme-pick.ts"));
const RULES = jiti(path.join(ROOT, "src/lib/ai-copy-rules.ts"));
const sanitizeHtml = require("sanitize-html");
const clean = (html) => sanitizeHtml(html, { allowedTags: sanitizeHtml.defaults.allowedTags, allowedAttributes: { a: ["href"] } });

// ---- an in-memory I18nRepo (0096) and a fake AI ------------------------------------------------
function memRepo() {
  const sources = [], trs = new Map(), memory = new Map();
  let nextId = 1;
  return {
    sources, trs, memory,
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
    async deleteTranslations(ids, locale) { for (const id of ids) trs.delete(`${id}|${locale}`); },
    async memoryGet(locale, hashes) { return hashes.map((h) => memory.get(`${locale}|${h}`)).filter(Boolean); },
    async memoryPut(rows) { for (const r of rows) { const k = `${r.locale}|${r.source_hash}`; if (r.origin === "human" || !memory.has(k)) memory.set(k, { ...r }); } },
    async glossary() { return []; },
  };
}
function fakeAi(answer = (t) => `ع ${t}`) {
  const calls = [];
  const fn = async (req) => {
    calls.push(req);
    const texts = JSON.parse(req.prompt.match(/\[[\s\S]*\]$/)[0]);
    return JSON.stringify(texts.map(answer));
  };
  fn.calls = calls;
  fn.sent = () => calls.reduce((n, c) => n + JSON.parse(c.prompt.match(/\[[\s\S]*\]$/)[0]).length, 0);
  return fn;
}
// Arabic with every tag kept (what a good answer to an HTML paragraph does).
const arHtml = (t) => (/</.test(t) ? t.replace(/>([^<]+)</g, (m, x) => `>ترجمة ${x.trim().length}<`) : `ترجمة ${t}`);
const NOW = new Date("2026-12-17T10:00:00Z");
const P = C.PRODUCT, COL = C.COLLECTION;
const entry = (id, fields, extra = {}) => ({ id, handle: `h-${id}`, label: fields.title ?? id, fields, ...extra });
const stateOf = async (repo, type, e, locale = "ar") => Object.fromEntries((await C.entryStates(repo, type, e, locale)).map((s) => [s.field, s]));

// =============================================================================
console.log("\n1. Fields\n");
{
  const f = C.productFields({
    title: " Rose Bag ",
    description: "Soft leather.\n\n• Zip\n• Strap",
    seo_title: "",
    seo_description: "Buy the Rose Bag",
    options: [{ position: 1, name: "Size" }, { position: 2, name: "Title" }],
    values: ["Small", "Large", "Small", "Default Title", ""],
  });
  eq("product: title, description, SEO, option names, one field per distinct value", Object.keys(f).sort(C.sortFields), [
    "title", "description", "seo_description", "option1.name",
    ...["Small", "Large"].map(C.optionValueField).sort(),
  ]);
  ok("empty SEO title is no field; the default variant and Shopify's 'Title' option are none either", !("seo_title" in f) && !Object.values(f).includes("Default Title") && !Object.values(f).includes("Title"));
  eq("collection: title and description (SEO when the columns exist)", Object.keys(C.collectionFields({ title: "Bags", description: "All bags", seo_title: null })), ["title", "description"]);
  eq("blog post: title, excerpt, body, SEO", Object.keys(C.blogFields({ title: "T", excerpt: "E", body: "<p>B</p>", seo_title: "S", seo_description: "D" })), ["title", "excerpt", "body", "seo_title", "seo_description"]);
  ok("description and body are rich text, the rest plain", C.isRich("description") && C.isRich("body") && !C.isRich("title") && !C.isRich("seo_description"));
  eq("labels", [C.fieldLabel("option2.name", false), C.fieldLabel(C.optionValueField("Red"), false), C.fieldLabel("seo_title", true)], ["Option 2 name", "Option value", "عنوان محركات البحث"]);
  ok("URL handle: a field of its own when the item has one (phase 2), optional, never sent to the AI", "handle" in C.productFields({ handle: "rose-bag", title: "Rose Bag" }) && C.OPTIONAL_FIELDS.has(C.HANDLE_FIELD) && !C.mayAutoTranslate({ field: "handle", status: "missing", source: "rose-bag" }));
}

// =============================================================================
console.log("\n2. Progress counts and filters\n");
{
  const repo = memRepo();
  const a = entry("p1", { title: "Rose Bag", description: "Soft", seo_description: "Buy it" });
  const b = entry("p2", { title: "Lily Bag" });
  const c = entry("p3", { title: "حقيبة الورد" }); // already Arabic
  for (const e of [a, b, c]) await C.syncEntry(repo, P, e, NOW);
  await C.saveEntryTranslations(repo, P, a, "ar", { title: "حقيبة روز", description: "ناعمة", seo_description: "اشترِها" }, "t", NOW, clean);
  await C.saveEntryTranslations(repo, P, b, "ar", {}, "t", NOW, clean);
  const sum = async (e) => C.summarize(e, await C.entryStates(repo, P, e, "ar"));
  const [sa, sb, sc] = [await sum(a), await sum(b), await sum(c)];
  eq("fully translated item", [sa.status, sa.translated, sa.fields, sa.missing], ["translated", 3, 3, 0]);
  eq("untranslated item", [sb.status, sb.missing, sb.sendable], ["untranslated", 1, 1]);
  eq("an original already in Arabic counts as done and is never sent", [sc.status, (await stateOf(repo, P, c)).title.status, sc.sendable], ["translated", "native", 0]);
  const k = C.kindProgress([sa, sb, sc]);
  eq("type progress: translated / total items", [k.translated, k.total, k.untranslated, k.outdated, k.fields, k.fieldsTranslated], [2, 3, 1, 0, 5, 4]);
  eq("filter Untranslated", C.filterItems([sa, sb, sc], "untranslated", "").map((i) => i.id), ["p2"]);
  eq("search by title or handle", C.filterItems([sa, sb, sc], "all", "h-p3").map((i) => i.id), ["p3"]);
  eq("the same counts in English for an English original: nothing is native", (await C.entryStates(repo, P, a, "fr")).map((s) => s.status), ["missing", "missing", "missing"]);
}

// =============================================================================
console.log("\n3. Outdated when the original changes\n");
{
  const repo = memRepo();
  const e = entry("p1", { title: "Rose Bag", description: "Soft leather." });
  await C.saveEntryTranslations(repo, P, e, "ar", { title: "حقيبة روز", description: "جلد ناعم." }, "t", NOW, clean);
  ok("both fields current after saving", Object.values(await stateOf(repo, P, e)).every((s) => s.status === "reviewed"));
  // The merchant edits the title only (the live text, before any re-sync).
  const edited = entry("p1", { title: "Rose Bag XL", description: "Soft leather." });
  const s1 = await stateOf(repo, P, edited);
  eq("only the changed field turns outdated, its text kept", [s1.title.status, s1.title.value, s1.description.status], ["outdated", "حقيبة روز", "reviewed"]);
  const sm = C.summarize(edited, Object.values(s1));
  eq("the item shows as outdated and in the Outdated filter", [sm.status, C.filterItems([sm], "outdated", "").length], ["outdated", 1]);
  await C.syncEntry(repo, P, edited, NOW);
  eq("still outdated after the sources re-sync (never silently kept as current)", (await stateOf(repo, P, edited)).title.status, "outdated");
  ok("…and never deleted", [...repo.trs.values()].some((t) => t.value === "حقيبة روز"));
  // A field that disappears keeps its translation (removed_at), and comes back with it.
  const shorter = entry("p1", { title: "Rose Bag XL" });
  await C.syncEntry(repo, P, shorter, NOW);
  ok("a removed field is marked removed, its translation kept", repo.sources.find((s) => s.field === "description").removed_at && [...repo.trs.values()].some((t) => t.value === "جلد ناعم."));
  await C.syncEntry(repo, P, edited, NOW);
  eq("…and current again when the field comes back unchanged", (await stateOf(repo, P, edited)).description.status, "reviewed");
  // Saving the outdated field again makes it current.
  await C.saveEntryTranslations(repo, P, edited, "ar", { title: "حقيبة روز XL" }, "t", NOW, clean);
  eq("an outdated field saved again is current", (await stateOf(repo, P, edited)).title.status, "reviewed");
  // Clearing a translation: the original shows again.
  const r = await C.saveEntryTranslations(repo, P, edited, "ar", { description: "" }, "t", NOW, clean);
  eq("an emptied field clears its translation", [r.cleared, (await stateOf(repo, P, edited)).description.status], [["description"], "missing"]);
  // Rich text is sanitized.
  await C.saveEntryTranslations(repo, P, edited, "ar", { description: '<p onclick="x()">جلد <script>alert(1)</script><strong>ناعم</strong></p>' }, "t", NOW, clean);
  const stored = (await stateOf(repo, P, edited)).description.value;
  ok("rich text is sanitized (sanitize-html): no script, no handler", !/script|onclick/.test(stored) && /<strong>ناعم<\/strong>/.test(stored), stored);
  const bad = await C.saveEntryTranslations(repo, P, edited, "ar", { title: "x".repeat(300) }, "t", NOW, clean);
  eq("a plain field is checked like the theme's text", bad.rejected.map((x) => x.reason), ["length"]);
}

// =============================================================================
console.log("\n4. Auto-translate never touches reviewed or hand-edited fields\n");
{
  const repo = memRepo();
  const ai = fakeAi(arHtml);
  const v1 = entry("p1", { title: "Rose Bag", description: "Soft.", seo_title: "Rose", seo_description: "Buy", [C.optionValueField("Small")]: "Small" });
  // machine: the AI's own, untouched
  await C.autoTranslateEntries(repo, ai, P, [v1], "ar", { from: "en", capLeft: 100, who: "t", now: NOW, only: { p1: ["title", "seo_title", "seo_description"] } });
  // hand-edited: the AI's seo_title changed by a person (no review)
  const s = repo.sources.find((x) => x.field === "seo_title");
  const t = repo.trs.get(`${s.id}|ar`);
  repo.trs.set(`${s.id}|ar`, { ...t, value: "روز (يدوي)" });
  // reviewed: seo_description approved
  await C.approveEntryFields(repo, P, v1, "ar", ["seo_description"], "t");
  // Now every original changes.
  const v2 = entry("p1", { title: "Rose Bag 2", description: "Soft.\n\nNew.", seo_title: "Rose 2", seo_description: "Buy 2", [C.optionValueField("Small")]: "Small" });
  const before = await stateOf(repo, P, v2);
  eq("statuses before", ["title", "seo_title", "seo_description", "description"].map((f) => [before[f].status, before[f].edited, before[f].reviewed]), [
    ["outdated", false, false], ["outdated", true, false], ["outdated", false, true], ["missing", false, false],
  ]);
  const item = await C.autoTranslateEntries(repo, ai, P, [v2], "ar", { from: "en", capLeft: 100, who: "t", now: NOW });
  const after = await stateOf(repo, P, v2);
  eq("per item: fills the empty field and the outdated machine one", [after.description.status, after.title.status, after.title.value], ["machine", "machine", "ترجمة Rose Bag 2"]);
  eq("…keeps the hand-edited one as it is (still outdated)", [after.seo_title.status, after.seo_title.value], ["outdated", "روز (يدوي)"]);
  eq("…keeps the reviewed one as it is (still outdated)", [after.seo_description.status, after.seo_description.value], ["outdated", "ترجمة Buy"]);
  eq("…and reports them as kept", item.kept.map((k) => k.field).sort(), ["seo_description", "seo_title"]);
  ok("the description went paragraph by paragraph with its tags", /^<p>ترجمة \d+<\/p><p>ترجمة \d+<\/p>$/.test(after.description.value), after.description.value);
  ok("the catalogue prompt is gender-neutral for Arabic and not the policy prompt", ai.calls.every((c) => /gender-neutral/.test(c.system) && !/policy pages/.test(c.system)));
  // A person's translation is never sent again.
  const sent = ai.sent();
  await C.autoTranslateEntries(repo, ai, P, [v2], "ar", { from: "en", capLeft: 100, who: "t", now: NOW });
  eq("a second run sends nothing (only kept fields are left)", ai.sent(), sent);
  // A masculine command from the AI is rejected, nothing written.
  const repo2 = memRepo();
  const rude = fakeAi(() => "أضف إلى السلة");
  const e3 = entry("p9", { title: "Add to cart" });
  const r3 = await C.autoTranslateEntries(repo2, rude, P, [e3], "ar", { from: "en", capLeft: 10, who: "t", now: NOW });
  eq("a gendered Arabic answer is rejected and not saved", [r3.translated, r3.rejected[0]?.reason, repo2.trs.size], [0, "gendered", 0]);
}

// =============================================================================
console.log("\n5. The daily cap\n");
{
  const repo = memRepo();
  const ai = fakeAi();
  const es = [1, 2, 3].map((n) => entry(`p${n}`, { title: `Bag ${n}`, seo_title: `Bag ${n} SEO` }));
  const r = await C.autoTranslateEntries(repo, ai, P, es, "ar", { from: "en", capLeft: 4, who: "t", now: NOW });
  eq("at most capLeft fields; the rest is skipped and left untranslated", [r.translated, r.skippedCap, r.aiStrings, ai.sent()], [4, 2, 4, 4]);
  const k = C.kindProgress(await Promise.all(es.map(async (e) => C.summarize(e, await C.entryStates(repo, P, e, "ar")))));
  eq("…and still counted as untranslated", [k.untranslated, k.sendable], [1, 2]);
  // Memory hits are free: the same text on another product.
  const twin = entry("p4", { title: "Bag 1" });
  const r2 = await C.autoTranslateEntries(repo, ai, P, [twin], "ar", { from: "en", capLeft: 1, who: "t", now: NOW });
  eq("a memory hit costs nothing against the cap", [r2.translated, r2.fromMemory, r2.aiStrings], [1, 1, 0]);
  const r0 = await C.autoTranslateEntries(repo, ai, P, es, "ar", { from: "en", capLeft: 0, who: "t", now: NOW });
  eq("cap 0: nothing is sent", [r0.translated, r0.aiStrings, r0.skippedCap], [0, 0, 2]);
  const off = await C.autoTranslateEntries(memRepo(), null, P, es, "ar", { from: "en", capLeft: 10, who: "t", now: NOW });
  eq("AI off: nothing counted against the cap", [off.translated, off.aiStrings], [0, 0]);
  const hub = read("src/app/(admin)/online-store/translate/catalog-actions.ts");
  ok("the hub reads the theme's cap row and spends what was sent", /capState\(now\)/.test(hub) && /spendCap\(cap\.day, cap\.usedToday, r\.aiStrings\)/.test(hub) && /cap_reached/.test(hub));
  ok("the bulk run is estimated first (strings, memory, cap left)", /export async function estimateCatalogAuto/.test(hub) && /capLeft: cap\.left/.test(hub));
  const srv = read("src/lib/catalog-i18n-server.ts");
  ok("one cap for theme and catalogue (THEME_CAP_ROW / THEME_CAP_STATUS_ROW)", /THEME_CAP_ROW/.test(srv) && /THEME_CAP_STATUS_ROW/.test(srv));
}

// =============================================================================
console.log("\n6. The theme picker\n");
{
  globalThis.__HUB.themes = [
    { id: "11111111-aaaa", name: "Dawn", is_current: true, lineage: "dawn", created_at: "1" },
    { id: "22222222-bbbb", name: "Dawn (copy)", is_current: false, lineage: "dawn", created_at: "2" },
    { id: "33333333-cccc", name: "Sense", is_current: false, lineage: "sense", created_at: "3" },
  ];
  globalThis.__HUB.published = "11111111-aaaa";
  eq("no pick: the published theme", await TP.resolveThemeId(null), "11111111-aaaa");
  eq("a draft can be picked", await TP.resolveThemeId("22222222-bbbb"), "22222222-bbbb");
  eq("a theme that isn't the store's falls back to the published one", await TP.resolveThemeId("99999999-ffff"), "11111111-aaaa");
  eq("junk falls back too", await TP.resolveThemeId("'; drop"), "11111111-aaaa");
  const choices = await TP.listThemeChoices();
  eq("the picker lists every theme, the published one first", choices.map((t) => [t.name, t.published]), [["Dawn", true], ["Dawn (copy)", false], ["Sense", false]]);

  // Translations are keyed by lineage: the draft copy sees and shares them.
  const repo = memRepo();
  await I.registerThemeKeys(repo, "dawn", { "cart.add": "Add to cart", "cart.title": "Your cart" }, NOW);
  const live = await I.themeStrings(repo, "dawn", "ar");
  await I.saveHumanTranslation(repo, repo.sources.find((s) => s.field === "cart.title"), "ar", "سلتك", "t");
  // The draft (same lineage) adds a key; the live theme's keys stay (lineageKeep).
  await I.registerThemeKeys(repo, "dawn", { "cart.add": "Add to cart", "cart.title": "Your cart", "cart.note": "Note" }, NOW, { also: { "cart.add": "Add to cart", "cart.title": "Your cart" } });
  const draft = await I.themeStrings(repo, "dawn", "ar");
  eq("the draft of the same lineage reuses the live theme's translations", draft.find((s) => s.field === "cart.title")?.value, "سلتك");
  ok("…has its own new key, and the live theme's keys stay live", draft.length === live.length + 1 && repo.sources.every((s) => !s.removed_at));
  // Translating in the draft is visible to the live theme (one lineage, one set).
  await I.saveHumanTranslation(repo, repo.sources.find((s) => s.field === "cart.add"), "ar", "إضافة إلى السلة", "t");
  eq("a translation made while the draft is picked serves the live theme too", (await I.translationMap(repo, "dawn", "ar"))["cart.add"], "إضافة إلى السلة");
  // Another lineage starts empty; its identical texts come from the memory for free.
  await I.registerThemeKeys(repo, "sense", { "cart.button": "Add to cart" }, NOW);
  const other = await I.themeStrings(repo, "sense", "ar");
  eq("a theme of another lineage has its own, empty set", other.map((s) => s.status), ["missing"]);
  const ai = fakeAi();
  const run = await I.autoTranslateTheme(repo, ai, "sense", "ar", { missing: true }, 10, "t");
  eq("…filled from the shared memory, free of the cap", [run.translated, run.fromMemory, run.aiStrings, ai.calls.length], [1, 1, 0, 0]);

  const acts = read("src/app/(admin)/online-store/translate/actions.ts");
  ok("the translate actions take a themeId, published by default", /async function currentTheme\(themeId\?: string \| null\)/.test(acts) && /await resolveThemeId\(themeId\)/.test(acts) && /resFor\(kindOf\(kind\), themeId\)/.test(acts));
  ok("…no action resolves its theme with getPublishedThemeId any more", !/const id = await getPublishedThemeId\(\)/.test(acts));
  const hard = read("src/app/(admin)/online-store/translate/hardcoded-actions.ts");
  ok("the untranslatable-text tab follows the picked theme", !/getPublishedThemeId/.test(hard) && /resolveThemeId\(pick\)/.test(hard));
  const page = read("src/app/(admin)/online-store/translate/page.tsx");
  ok("the hub has the theme picker and passes the theme to every call", /ov\.themes\.map/.test(page) && /getTranslateOverview\(themeId\)/.test(page) && /runThemeAuto\(locale, pick, strKind, themeId\)/.test(page));
}

// =============================================================================
console.log("\n7. Moving products.translations / collections.translations (0088) into 0096\n");
{
  const stamp = (t, d) => T.sourceHash(t, d);
  // 65 collections and 8 products, as on the live store: every kind of entry.
  const collections = Array.from({ length: 65 }, (_, i) => {
    const title = `Collection ${i}`, description = i % 3 ? `About ${i}` : "";
    const ar = { title: `مجموعة ${i}`, ...(description ? { description: `عن ${i}` } : {}) };
    if (i % 4 === 0) Object.assign(ar, { source_hash: stamp(title, description), ai_hash: T.textHash(ar) }); // machine, current
    else if (i % 4 === 1) Object.assign(ar, { source_hash: "deadbeef", ai_hash: T.textHash(ar) }); // machine, original changed since
    else if (i % 4 === 2) Object.assign(ar, { source_hash: stamp(title, description), ai_hash: "00000000" }); // edited by hand after the AI
    // i % 4 === 3: typed by hand, no stamps
    return entry(`c${i}`, C.collectionFields({ title, description }), { legacy: { ar } });
  });
  const products = Array.from({ length: 8 }, (_, i) => {
    const f = { title: `Product ${i}`, description: `Desc ${i}`, seo_title: i < 4 ? `SEO ${i}` : "", seo_description: `Meta ${i}` };
    const ar = { title: `منتج ${i}`, description: `وصف ${i}`, seo_title: `سيو ${i}`, seo_description: `ميتا ${i}`, source_hash: stamp(f.title, f.description) };
    ar.ai_hash = T.textHash(ar);
    return entry(`p${i}`, C.productFields(f), { legacy: { ar, ...(i === 7 ? { en: { title: "Product 7 EN" } } : {}) } });
  });
  const repo = memRepo();
  let rows = 0;
  for (const e of collections) rows += await C.importLegacy(repo, COL, e, NOW);
  for (const e of products) rows += await C.importLegacy(repo, P, e, NOW);
  const legacyValues = (e, keys) => ["ar", "en"].flatMap((l) => keys.filter((k) => e.legacy[l]?.[k]).map((k) => [l, k, e.legacy[l][k]]));
  const colWant = collections.flatMap((e) => legacyValues(e, ["title", "description"]).map((x) => [e.id, ...x]));
  const prodWant = products.flatMap((e) => legacyValues(e, ["title", "description", "seo_title", "seo_description"]).map((x) => [e.id, ...x]));
  const inRepo = async (type, [id, l, k, v]) => {
    const { trByField } = await C.entryRows(repo, type, id, l);
    return trByField.get(k)?.value === v;
  };
  const colOk = (await Promise.all(colWant.map((x) => inRepo(COL, x)))).filter(Boolean).length;
  eq("all 65 collections' translations are in 0096", [new Set(colWant.map((x) => x[0])).size, colOk, colWant.length], [65, colWant.length, colWant.length]);
  const prodIn = (await Promise.all(prodWant.map((x) => inRepo(P, x)))).filter(Boolean).length;
  // Products 4-7 have no SEO title of their own: their Arabic SEO title has no source and stays in the column.
  eq("all 8 products' translations are in 0096 or kept in the column (SEO line with no original)", [prodIn, prodWant.length - 4], [prodWant.length - 4, prodWant.length - 4]);
  const st = async (id, l = "ar") => Object.fromEntries((await C.entryStates(repo, COL, collections.find((e) => e.id === id), l)).map((s) => [s.field, [s.status, s.edited]]));
  eq("machine and current → machine", (await st("c4")).title, ["machine", false]);
  eq("machine, original changed since → outdated (and AI may update it)", (await st("c1")).title, ["outdated", false]);
  eq("edited by hand after the AI → reviewed (never replaced)", (await st("c2")).title, ["reviewed", true]);
  eq("typed by hand, no stamps → reviewed, current", (await st("c3")).title, ["reviewed", true]);
  const p7 = products[7];
  eq("English translations of a product come along too", (await C.entryRows(repo, P, "p7", "en")).trByField.get("title")?.value, "Product 7 EN");
  ok("every imported row is marked as coming from the import", [...repo.trs.values()].every((t) => t.updated_by === "import:0088"));
  // Idempotent: a second run writes nothing, and never replaces a row that exists.
  const s = repo.sources.find((x) => x.resource_id === "c0" && x.field === "title");
  await C.saveEntryTranslations(repo, COL, collections[0], "ar", { title: "مجموعة صفر" }, "t", NOW, clean);
  let again = 0;
  for (const e of collections) again += await C.importLegacy(repo, COL, e, NOW);
  eq("the import runs again harmlessly (0 rows) and keeps newer edits", [again, repo.trs.get(`${s.id}|ar`).value], [0, "مجموعة صفر"]);
  ok("needsImport: false once imported", !C.needsImport(COL, collections[5].legacy, collections[5].fields, (f, l) => true) && C.needsImport(COL, collections[5].legacy, collections[5].fields, () => false));
  // The projection back into the column: nothing lost.
  for (const e of [...collections, ...products]) {
    const type = e.id.startsWith("c") ? COL : P;
    const next = C.projectLegacy(type, e.legacy, e.fields, await C.storefrontValues(repo, type, e.id));
    const keys = type === COL ? ["title", "description"] : ["title", "description", "seo_title", "seo_description"];
    for (const l of ["ar", "en"]) for (const k of keys) if (e.legacy[l]?.[k] && !next[l]?.[k]) ok(`projection lost ${e.id} ${l}.${k}`, false);
  }
  ok("projecting every item back loses no translation", true);
  const p4 = C.projectLegacy(P, products[4].legacy, products[4].fields, await C.storefrontValues(repo, P, "p4"));
  eq("an SEO line with no original stays in the column", p4.ar.seo_title, "سيو 4");
  const c0 = C.projectLegacy(COL, collections[0].legacy, collections[0].fields, await C.storefrontValues(repo, COL, "c0"));
  ok("a field changed in the hub reaches the column, and its old stamps go", c0.ar.title === "مجموعة صفر" && !c0.ar.source_hash && !c0.ar.ai_hash);
  const c4 = C.projectLegacy(COL, collections[4].legacy, collections[4].fields, await C.storefrontValues(repo, COL, "c4"));
  ok("an unchanged entry keeps its stamps (the old CLI backfill still reads them)", c4.ar.source_hash === collections[4].legacy.ar.source_hash);
  // Option names and values go into the column as one map.
  const pr = entry("px", C.productFields({ title: "Ring", options: [{ position: 1, name: "Size" }], values: ["Small", "Large"] }));
  await C.saveEntryTranslations(repo, P, pr, "ar", { "option1.name": "المقاس", [C.optionValueField("Small")]: "صغير" }, "t", NOW, clean);
  const px = C.projectLegacy(P, null, pr.fields, await C.storefrontValues(repo, P, "px"));
  eq("option names and values projected as original → translation", px.ar.options, { Size: "المقاس", Small: "صغير" });
  eq("…and kept by the column's cleaner", T.cleanProductTranslations(px).ar.options, { Size: "المقاس", Small: "صغير" });
  // Clearing in the hub clears the column too.
  await C.saveEntryTranslations(repo, COL, collections[0], "ar", { title: "" }, "t", NOW, clean);
  const cleared = C.projectLegacy(COL, c0, collections[0].fields, await C.storefrontValues(repo, COL, "c0"));
  ok("a translation cleared in the hub leaves the column", !cleared.ar?.title);
  const srv = read("src/lib/catalog-i18n-server.ts");
  ok("the hub imports before listing and before every projection", /await importLegacyFor\(kind, entries\)/.test(srv) && /await importLegacy\(repo, type, entry, new Date\(\)\);\n\s*const next = projectLegacy/.test(srv));
  ok("product projections are guarded like every write of the column (0089)", /productRowWriteIsSafe\(sb, entry\.id\)/.test(srv));
  ok("no migration: only 0096 tables and the 0088 columns", !fs.readdirSync(path.join(ROOT, "supabase/migrations")).some((f) => /^01\d\d_/.test(f) && /transl/i.test(f)));
}

// =============================================================================
console.log("\n8. The storefront prefers stored translations over /shop/translate\n");
{
  const variant = (id, title) => ({ id, title, option1: title, options: [title], name: `Rose Bag - ${title}`, available: true, inventory_quantity: 3, price: 1000 });
  const v1 = variant("v1", "Small"), v2 = variant("v2", "Large");
  const rose = {
    handle: "rose", title: "Rose Bag", seo_title: "", seo_description: "", collections: [{ handle: "bags", title: "Bags" }],
    variants: [v1, v2], options: ["Option"], options_with_values: [{ name: "Option", position: 1, values: ["Small", "Large"], selected_value: "Small" }],
    available: true, first_available_variant: v1, selected_or_first_available_variant: v1, quantity_available: 6,
  };
  const lily = { handle: "lily", title: "Lily Bag", seo_title: "", seo_description: "", collections: [], variants: [variant("v3", "Default Title")], options: ["Title"], options_with_values: [], available: true, first_available_variant: null, selected_or_first_available_variant: null, quantity_available: 1 };
  const chanel = { ...lily, handle: "chanel", title: "Chanel No 5", variants: [variant("v4", "Default Title")] };
  const bags = { handle: "bags", title: "Bags", description: "All bags", products: [rose, lily, chanel] };
  const catalog = {
    products: [rose, lily, chanel], collections: [bags],
    productByHandle: new Map([["rose", rose], ["lily", lily], ["chanel", chanel]]),
    collectionByHandle: new Map([["bags", bags]]),
    variantById: new Map([["v1", { variant: v1, product: rose }], ["v2", { variant: v2, product: rose }]]),
    productText: new Map([
      ["rose", T.cleanProductTranslations({ ar: { title: "حقيبة روز", options: { Small: "صغير", Large: "كبير", Option: "الخيار" } } })],
      ["chanel", T.cleanProductTranslations({ ar: { title: "Chanel No 5" } })], // a brand name kept as written
    ]),
    collectionText: new Map([["bags", T.cleanCollectionTranslations({ ar: { title: "حقائب" } })]]),
  };
  const ar = CL.localizeCatalog(catalog, "ar");
  const rAr = ar.productByHandle.get("rose");
  eq("product page and cards: the stored title", [rAr.title, ar.products[0].title, ar.collections[0].products[0].title], ["حقيبة روز", "حقيبة روز", "حقيبة روز"]);
  eq("option values from the stored map (variants, the picker)", [rAr.variants.map((v) => v.title), rAr.options_with_values[0].values, rAr.options_with_values[0].name], [["صغير", "كبير"], ["صغير", "كبير"], "الخيار"]);
  eq("the cart line: variant and product in Arabic", [ar.variantById.get("v1").variant.title, ar.variantById.get("v1").product.title, ar.variantById.get("v1").variant.name], ["صغير", "حقيبة روز", "Rose Bag - صغير"]);
  eq("collection titles, also inside product.collections", [ar.collectionByHandle.get("bags").title, rAr.collections[0].title], ["حقائب", "حقائب"]);
  v1.inventory_quantity = 0; v1.available = false; rose.available = false; rose.first_available_variant = v2;
  eq("stock still reads through to the cached original", [rAr.variants[0].inventory_quantity, rAr.variants[0].available, rAr.available, rAr.first_available_variant?.title], [0, false, false, "كبير"]);
  ok("the cached original is untouched", rose.title === "Rose Bag" && v1.title === "Small");
  ok("English is the original", CL.localizeCatalog(catalog, "en").productByHandle.get("rose").title === "Rose Bag");
  // The page's own filter for /shop/translate (the injected script's wants()).
  const src = read("src/lib/storefront-handler.ts");
  const grab = (re) => { const m = re.exec(src); if (!m) throw new Error("not found: " + re); return m[0].replace(/\\\\/g, "\\"); };
  const code = [grab(/var AR=\/[^\n]*;/), grab(/function parts\(s\)\{[^\n]*\}/), grab(/function wants\(s\)\{[^\n]*\}/)].join("\n");
  const keep = CL.latinArabicStrings(ar);
  const wants = new Function("KEEP", code + "\nreturn wants;")(Object.fromEntries(keep.map((s) => [s, 1])));
  const page = [rAr.title, ar.productByHandle.get("chanel").title, ar.productByHandle.get("lily").title, ...rAr.variants.map((v) => v.title)];
  eq("only text with no stored translation is sent to /shop/translate", page.flatMap((t) => wants(t)), ["Lily Bag"]);
  ok("a stored translation kept in Latin letters (a brand) is named in KEEP", keep.includes("Chanel No 5"));
  ok("the cart drawer's JSON is in the shopper's language after add / change / clear", (src.match(/buildPricedCart\((?:next|\[\]), await shownFor\(\), mount\)/g) ?? []).length === 4);
  ok("a failed machine translation is still null, never English (3c2c22d)", /translator\.respond\(/.test(src) && /X-Translate-Failed/.test(src));
  const blog = read("src/lib/blog.ts");
  ok("blog posts read their stored translation for the shopper's language", /export async function localizedPosts/.test(blog) && /localizedPosts\(\[found\], (?:lang|ctx\.language)\)/.test(read("src/app/store/blog/blog-views.tsx")));
}

// =============================================================================
console.log("\n9. Wiring\n");
{
  const acts = read("src/app/(admin)/online-store/translate/catalog-actions.ts");
  const exported = [...acts.matchAll(/export async function (\w+)\([^]*?\{\n([^]*?)\n/g)];
  ok("every catalogue action starts with requireAdmin()", exported.length >= 9 && exported.every((m) => /await require(?:Admin|Write|AnySection|Owner)\([^)]*\)/.test(m[2])), exported.filter((m) => !/requireAdmin/.test(m[2])).map((m) => m[1]).join(","));
  ok("every write is audited", (acts.match(/writeAudit\(/g) ?? []).length >= 4);
  const route = read("src/app/api/translations/dispatch/route.ts");
  ok("the five-minute tick runs the hub's auto-translate on save (one system)", /sweepCatalog\(\)/.test(route) && !/sweepTranslations/.test(route));
  ok("auto-translate on save is off by default", C.cleanCatalogAuto(null).enabled === false && C.cleanCatalogAuto({ enabled: true }).enabled === false && C.cleanCatalogAuto({ enabled: true, since: NOW.toISOString() }).enabled === true);
  // Only what changed since it was turned on counts as new or edited.
  const e1 = entry("p1", { title: "Old" }), e2 = entry("p2", { title: "New" });
  const before = C.diffSources(P, [e1], [], new Date("2026-12-01T00:00:00Z")).upserts.map((u, i) => ({ id: `x${i}`, removed_at: null, ...u }));
  const d = C.diffSources(P, [{ ...e1, fields: { title: "Old, edited" } }, e2], before, NOW);
  eq("the sweep sees the edited and the new item, not the untouched", [d.changed.sort(), [...C.changedSince([...before, ...d.upserts], "2026-12-10T00:00:00Z")].sort()], [["p1", "p2"], ["p1", "p2"]]);
  const gone = C.diffSources(P, [], before, NOW);
  eq("a deleted product's sources are marked removed", gone.removed, ["x0"]);
  const old = read("src/app/(admin)/products/translations/page.tsx");
  ok("the old Translations page points to the hub and no longer writes translations", /\/online-store\/translate\?type=products/.test(old) && !/<Section kind=/.test(old) && !/<AutoTranslateCard/.test(old));
  ok("the sidebar opens the hub", /href: "\/online-store\/translate\?type=products", key: "nav_translations"/.test(read("src/components/sidebar.tsx")));
  const seo = read("src/app/(admin)/inventory/seo-actions.ts");
  ok("the product editor's language tabs write through the hub (0096)", /saveEntryTranslations\(repo, PRODUCT/.test(seo) && /projectEntry\("products"/.test(seo));
  // Arabic in the dashboard: gender-neutral (no masculine or feminine commands).
  const arabic = (s) => [...s.matchAll(/"([^"\n]*[؀-ۿ][^"\n]*)"|`([^`\n]*[؀-ۿ][^`\n]*)`/g)].map((m) => m[1] ?? m[2]);
  const panel = arabic(read("src/app/(admin)/online-store/translate/catalog-panel.tsx"));
  const pageAr = arabic(read("src/app/(admin)/online-store/translate/page.tsx"));
  const oldAr = arabic(old);
  const gendered = [...panel, ...pageAr, ...oldAr].filter((t) => t.split(/[.،:؟!\n]|\s[-–—]\s/).some((part) => RULES.isArabicGenderedImperative(part.trim().split(/\s+/)[0] ?? "")));
  ok(`the hub's Arabic is gender-neutral (${panel.length + pageAr.length} strings)`, panel.length > 20 && !gendered.length, gendered.join(" | "));
}

// =============================================================================
console.log("\n10. AI-written descriptions, and the old auto-translate setting\n");
{
  // --- the other language is saved as MACHINE translations -----------------------------
  const repo = memRepo();
  const e = entry("p1", { title: "Rose Bag", description: "Soft leather bag.", seo_title: "Rose", seo_description: "Buy" });
  // A translation someone already has for the title.
  await C.saveEntryTranslations(repo, P, e, "ar", { title: "حقيبة روز" }, "person", NOW);
  const saved = await C.saveMachineTranslations(
    repo, P, e, "ar",
    { title: "حقيبة الورد", description: "حقيبة جلدية ناعمة.", seo_title: "روز", seo_description: "", nope: "x" },
    "admin", NOW,
  );
  eq("fills only fields with no translation (the title someone has is kept)", saved.sort(), ["description", "seo_title"]);
  const st = await stateOf(repo, P, e);
  eq("…saved as machine translations, shown as translated", [st.description.status, st.seo_title.status, st.title.value], ["machine", "machine", "حقيبة روز"]);
  eq("…the AI may still refresh them while nobody touched them", [C.aiMayRewrite?.(st.description) ?? (!st.description.edited && !st.description.reviewed)], [true]);
  await C.approveEntryFields(repo, P, e, "ar", ["description"], "admin");
  const st2 = await stateOf(repo, P, e);
  eq("…they can be approved (reviewed)", st2.description.status, "reviewed");
  // Hand-edited machine translation, then the original changes: kept.
  const s = repo.sources.find((x) => x.field === "seo_title");
  repo.trs.set(`${s.id}|ar`, { ...repo.trs.get(`${s.id}|ar`), value: "روز (يدوي)" });
  const e2 = entry("p1", { title: "Rose Bag", description: "Soft leather bag, new.", seo_title: "Rose 2", seo_description: "Buy" });
  const ai = fakeAi(arHtml);
  const r = await C.autoTranslateEntries(repo, ai, P, [e2], "ar", { from: "en", capLeft: 100, who: "t", now: NOW });
  const st3 = await stateOf(repo, P, e2);
  eq("…later, the reviewed and the hand-edited ones are kept, not rewritten", [st3.description.value, st3.seo_title.value, r.kept.map((k) => k.field).sort()], [
    "حقيبة جلدية ناعمة.", "روز (يدوي)", ["description", "seo_title"],
  ]);
  const long = await C.saveMachineTranslations(memRepo(), P, entry("p2", { title: "X" }), "ar", { title: "ع".repeat(C.fieldLimit("title") + 1) }, "a", NOW);
  eq("an answer over the field's length limit is not saved", long, []);

  ok("needsDescription: only a product with no description", C.needsDescription({ fields: { title: "A" } }) && !C.needsDescription({ fields: { title: "A", description: "B" } }));
  eq("one written description costs 2 from the daily cap; batches of 10", [C.DESCRIBE_COST, C.DESCRIBE_BATCH], [2, 10]);

  // --- the server function: the old tool's prompt and rules, unchanged ------------------
  const srv = read("src/lib/catalog-i18n-server.ts");
  const fn = srv.slice(srv.indexOf("export async function writeProductDescription"));
  ok("uses the existing description prompt (generateProductCopy, both languages, no image fallback)", /generateProductCopy\(\{[^]*?lang: "both",[^]*?imageFallback: false,/.test(fn));
  ok("that prompt carries \"describe only what is written\"", /Describe only what is written/.test(read("src/lib/ai-copy-rules.ts")) && /copyRulesFor\(input\.lang\)/.test(read("src/lib/ai-content.ts")));
  ok("only for a product with no description in its row or any variant, checked again before writing", (fn.match(/described\(/g) ?? []).length >= 2 && /has_description/.test(fn) && /described_meanwhile/.test(fn));
  ok("skips when a variant differs from the product (as the old tool)", /variants_differ/.test(fn) && /same\(p\.title, v\.product_name\)/.test(fn));
  ok("the original's language is saved on the product itself, never over an existing one", /from\("products"\)\s*\.update\(\{\s*description: copy\[orig\]\.description/.test(fn) && /\.or\("description\.is\.null,description\.eq\."\)/.test(fn));
  ok("…SEO title and description only where empty", /blank\(now\.p\.seo_title\) \? copy\[orig\]\.seoTitle/.test(fn) && /blank\(now\.p\.seo_description\) \? copy\[orig\]\.seoDescription/.test(fn));
  ok("the other language goes through the hub as machine translations, then to the storefront column", /saveMachineTranslations\(\s*repo,\s*PRODUCT,\s*entry,\s*other,/.test(fn) && /projectEntry\("products", entry/.test(fn));
  ok("needs AI to be on", /aiEnabled\(\)/.test(fn));

  // --- the actions: admin, cap, audit --------------------------------------------------
  const acts = read("src/app/(admin)/online-store/translate/catalog-actions.ts");
  const one = acts.slice(acts.indexOf("export async function writeCatalogDescription"), acts.indexOf("export type DescribeEstimate"));
  ok("writing a description: admin only, refused when the cap has no room, counted when the AI was asked, audited", /await require(?:Admin|Write|AnySection|Owner)\([^)]*\)/.test(one) && /cap\.left < DESCRIBE_COST\) return \{ ok: false, error: "cap_reached" \}/.test(one) && /spendCap\(/.test(one) && /r\.aiCalled \? DESCRIBE_COST : 0/.test(one) && /writeAudit\(/.test(one));
  ok("…a third language (not the two the AI writes) is translated on from the new description, within the cap", /autoTranslateEntries\([^]*?only: \{ \[entry\.id\]: DESCRIBE_FIELDS \}/.test(one) && /cap\.left - spent/.test(one));
  const est = acts.slice(acts.indexOf("export async function estimateDescriptions"));
  ok("the bulk estimate: the next 10 with no description, their cost and the cap left", /await require(?:Admin|Write|AnySection|Owner)\([^)]*\)/.test(est) && /filter\(needsDescription\)/.test(est) && /slice\(0, DESCRIBE_BATCH\)/.test(est) && /capLeft: cap\.left/.test(est));

  // --- the screens ---------------------------------------------------------------------
  const panelSrc = read("src/app/(admin)/online-store/translate/catalog-panel.tsx");
  ok("the product editor has «كتابة الوصف», only for a product with no description", /noDescription && \(/.test(panelSrc) && /"كتابة الوصف"/.test(panelSrc) && /kind === "products" && !!item && !item\.fields\.some\(\(f\) => f\.field === "description"\)/.test(panelSrc));
  ok("the Products list has «كتابة الأوصاف (الـ 10 التالية)»", /"كتابة الأوصاف \(الـ 10 التالية\)"/.test(panelSrc) && /kind === "products" && \(/.test(panelSrc));
  ok("…it shows the estimate first; the run starts only from the estimate", /onClick=\{askDescribe\}/.test(panelSrc) && /<DescribeBox[^>]*onRun=\{runDescribe\}/.test(panelSrc) && (panelSrc.match(/runDescribe/g) ?? []).length === 2);
  ok("…it stops at the cap and when AI is off", /r\.data\.capLeft < 2/.test(panelSrc) && /setError\("cap_reached"\)/.test(panelSrc) && /reason === "ai_off"/.test(panelSrc));
  const arabic = (s) => [...s.matchAll(/"([^"\n]*[؀-ۿ][^"\n]*)"|`([^`\n]*[؀-ۿ][^`\n]*)`/g)].map((m) => m[1] ?? m[2]);
  const dbox = arabic(panelSrc.slice(panelSrc.indexOf("function DescribeBox"), panelSrc.indexOf("function RejectedBox")));
  ok(`the description tool's Arabic is gender-neutral (${dbox.length} strings)`, dbox.length >= 5 && !dbox.some((t) => t.split(/[.،:؟!\n]|\s[-–—]\s/).some((part) => RULES.isArabicGenderedImperative(part.trim().split(/\s+/)[0] ?? ""))));

  // --- the old setting (translation_sweep) ----------------------------------------------
  const at = new Date("2026-12-20T09:00:00Z");
  const carried = C.carryOverAuto(null, { enabled: true, daily_cap: 50 }, at);
  eq("old ON, new never saved: the new one starts ON from now", carried, { enabled: true, since: at.toISOString(), carried_from: "translation_sweep" });
  ok("…and reads as ON", C.cleanCatalogAuto(carried).enabled === true);
  eq("old OFF or missing: nothing carried", [C.carryOverAuto(null, { enabled: false }, at), C.carryOverAuto(undefined, null, at), C.carryOverAuto(null, "junk", at)], [null, null, null]);
  eq("the new one already saved (ON or OFF): never changed again", [C.carryOverAuto({ enabled: false, since: null }, { enabled: true }, at), C.carryOverAuto({ enabled: true, since: at.toISOString() }, { enabled: true }, at)], [null, null]);
  const carry = srv.slice(srv.indexOf("async function carryOverOldSweep"), srv.indexOf("// ---- AI-written descriptions"));
  ok("the carry-over runs where the setting is read (the tick and the screen), registers today's catalogue first, then writes once, audited", /export async function readCatalogAuto\(\) \{\n\s*await carryOverOldSweep\(\)/.test(srv) && carry.indexOf("baselineCatalog()") > 0 && carry.indexOf("baselineCatalog()") < carry.indexOf("writeSweepRow(CATALOG_AUTO_ROW") && /admin_audit/.test(carry));
  ok("…a read error never carries anything (the new key is read without catch)", /const now = await readSweepRow\(CATALOG_AUTO_ROW\);/.test(carry) && /\.catch\(\(e\) => console\.error/.test(srv.slice(srv.indexOf("export async function readCatalogAuto"))));
}

fs.rmSync(SD, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
