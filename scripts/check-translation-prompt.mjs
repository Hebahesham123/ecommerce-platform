// The product-copy prompts' writing rules (src/lib/ai-copy-rules.ts), checked
// before a backfill writes them into every product.
//
// Each rule came from a real bad translation: "Comes With Box" came back as
// "يأتي مع العلبة الأصلية", and "crooked twist" as "لمسة مائلة". The rules are
// one line each and easy to lose in a tidy-up; the claim guard is the backstop
// when the model ignores them, so both are checked.
import fs from "fs";
import path from "path";
import ts from "typescript";
import { fileURLToPath, pathToFileURL } from "url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tmp = path.join(ROOT, "node_modules", ".cache", "check-translation-prompt");
fs.mkdirSync(tmp, { recursive: true });
// The pure modules, compiled next door; "@/lib/x" imports point at each other.
for (const n of ["ai-copy-rules", "content-translations", "translation-backfill", "source-fix", "translate-guard", "translation-sweep", "money-format"]) {
  fs.writeFileSync(
    path.join(tmp, `${n}.mjs`),
    ts.transpileModule(
      fs.readFileSync(path.join(ROOT, `src/lib/${n}.ts`), "utf8").replace(/from\s+"@\/lib\/([a-z0-9-]+)"/g, (_m, m) => `from "./${m}.mjs"`),
      { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } },
    ).outputText,
  );
}
const R = await import(pathToFileURL(path.join(tmp, "ai-copy-rules.mjs")).href);
const B = await import(pathToFileURL(path.join(tmp, "translation-backfill.mjs")).href);
const F = await import(pathToFileURL(path.join(tmp, "source-fix.mjs")).href);
const G = await import(pathToFileURL(path.join(tmp, "translate-guard.mjs")).href);
const S = await import(pathToFileURL(path.join(tmp, "translation-sweep.mjs")).href);
const M = await import(pathToFileURL(path.join(tmp, "money-format.mjs")).href);
const C = await import(pathToFileURL(path.join(tmp, "content-translations.mjs")).href);

// Both prompts must go through copyRulesFor, or the rules below never reach the model.
const content = fs.readFileSync(path.join(ROOT, "src/lib/ai-content.ts"), "utf8");

let pass = 0, fail = 0;
const ok = (name, cond, extra = "") => {
  if (cond) { pass++; console.log("  ok   " + name); }
  else { fail++; console.log("  FAIL " + name + (extra ? "  -> " + extra : "")); }
};

// ---- 1. no added claims, in every language -----------------------------------
for (const lang of ["ar", "en", "both"]) {
  const rules = R.copyRulesFor(lang);
  ok(`${lang}: forbids claims the source does not make`, rules.includes(R.NO_ADDED_CLAIMS_RULE));
}
for (const word of ['"original"', '"authentic"', '"genuine"', '"أصلي"', '"الأصلية"', "warranty", "country of origin", "material"]) {
  ok(`the no-claims rule names ${word}`, R.NO_ADDED_CLAIMS_RULE.includes(word));
}
ok('the no-claims rule gives the box example ("يأتي مع العلبة", not "العلبة الأصلية")',
   R.NO_ADDED_CLAIMS_RULE.includes('"يأتي مع العلبة"') && R.NO_ADDED_CLAIMS_RULE.includes('never "يأتي مع العلبة الأصلية"'));

// ---- 2. natural Arabic, not word for word -------------------------------------
for (const lang of ["ar", "both"]) {
  const rules = R.copyRulesFor(lang);
  ok(`${lang}: asks for natural Modern Standard Arabic`, rules.includes(R.NATURAL_ARABIC_RULE));
}
ok("en: no Arabic style rule in an English-only prompt", !R.copyRulesFor("en").includes(R.NATURAL_ARABIC_RULE));
for (const bad of ['never "لمسة مائلة"', 'never "تناسبات أكبر"', "not a word-for-word translation", "short, clear sentences"]) {
  ok(`the Arabic rule says ${bad}`, R.NATURAL_ARABIC_RULE.includes(bad));
}

// ---- 3. brand names in Latin letters ------------------------------------------
for (const lang of ["ar", "both"]) ok(`${lang}: keeps brand names in Latin letters`, R.copyRulesFor(lang).includes(R.BRAND_RULE));
ok("both prompts take their rules from copyRulesFor",
   (content.match(/copyRulesFor\(input\.(lang|to)\)/g) ?? []).length === 2,
   "generateProductCopy and translateProductCopy should each call it once");

// ---- 4. the guard catches the claims the rules forbid --------------------------
const claims = [
  ["Comes With Box", "يأتي مع العلبة الأصلية", ["authenticity"]],
  ["Comes With Box", "يأتي مع العلبة", []],
  ["Original leather bag", "حقيبة جلد أصلية", []],
  ["Black bag", "Genuine black bag made in Italy", ["authenticity", "origin"]],
  ["Gold-tone hoops", "حلق ذهبي اللون", []],
  ["Silk scarf", "إيشارب حرير", []],
  ["Scarf", "إيشارب من الحرير مع ضمان سنة", ["warranty", "material"]],
  ["Crooked twist ring", "خاتم بتصميم ملتوٍ غير متماثل", []],
];
for (const [src, outText, want] of claims) {
  const got = R.addedClaims(src, outText);
  ok(`addedClaims(${JSON.stringify(src)}, ${JSON.stringify(outText)}) = [${want}]`,
     JSON.stringify([...got].sort()) === JSON.stringify([...want].sort()), `got [${got}]`);
}

// ---- 5. "• " features one per line (round 2) -----------------------------------
for (const lang of ["ar", "en", "both"]) ok(`${lang}: asks for one "• " feature per line`, R.copyRulesFor(lang).includes(R.FEATURE_LINES_RULE));
const lines = [
  ["Soft leather tote. • Gold zip • Inner pocket • 30 cm", "Soft leather tote.\n• Gold zip\n• Inner pocket\n• 30 cm"],
  ["• A • B\n• C", "• A\n• B\n• C"],
  ["Intro\n\n• One\n• Two", "Intro\n\n• One\n• Two"],
  ["No features here.", "No features here."],
  ["حقيبة أنيقة • سحاب ذهبي • جيب داخلي", "حقيبة أنيقة\n• سحاب ذهبي\n• جيب داخلي"],
];
for (const [src, want] of lines) {
  const got = R.featureLines(src);
  ok(`featureLines(${JSON.stringify(src)})`, got === want, JSON.stringify(got));
}
ok("model answers go through featureLines (readCopy)", /description: featureLines\(s\(o\.description\)\)/.test(content));

// ---- 6. SEO written when the source has none (round 2) --------------------------
const longDesc =
  "حقيبة Michael Kors Jet Set باللون الأسود بتصميم عملي وأنيق يناسب العمل والخروج اليومي.\n" +
  "تتسع لكل ما تحتاجينه في يومك.\n" +
  "• سحاب ذهبي\n• جيب داخلي واسع\n• حزام كتف قابل للتعديل";
const seo1 = R.fillSeo({ title: "حقيبة Michael Kors Jet Set سوداء", description: longDesc, seoTitle: "", seoDescription: "" });
ok("empty source SEO: seoTitle is written from the title", seo1.seoTitle === "حقيبة Michael Kors Jet Set سوداء", seo1.seoTitle);
ok(`empty source SEO: seoDescription ${R.SEO_DESCRIPTION_MIN}-${R.SEO_DESCRIPTION_MAX} chars`,
   seo1.seoDescription.length >= R.SEO_DESCRIPTION_MIN && seo1.seoDescription.length <= R.SEO_DESCRIPTION_MAX, `${seo1.seoDescription.length}: ${seo1.seoDescription}`);
ok("seoDescription has no \"• \" bullets", !seo1.seoDescription.includes("•"));
const seoShort = R.fillSeo({ title: "T", description: "Intro.\n• Gold zip\n• Inner pocket", seoTitle: "", seoDescription: "" });
ok("features in a built seoDescription are joined with commas", seoShort.seoDescription === "Intro. Gold zip, Inner pocket", seoShort.seoDescription);
const seo2 = R.fillSeo({ title: "x", description: "y", seoTitle: "A".repeat(30) + " " + "B".repeat(40), seoDescription: "Z ".repeat(120) });
ok(`a long model seoTitle is cut under ${R.SEO_TITLE_MAX}, at a word`, seo2.seoTitle.length <= R.SEO_TITLE_MAX && !/B/.test(seo2.seoTitle), seo2.seoTitle);
ok(`a long model seoDescription is cut to ${R.SEO_DESCRIPTION_MAX}`, seo2.seoDescription.length <= R.SEO_DESCRIPTION_MAX);
const seo3 = R.fillSeo({ title: "T", description: "D", seoTitle: "Kept title", seoDescription: "Kept description" });
ok("SEO the model wrote is kept", seo3.seoTitle === "Kept title" && seo3.seoDescription.startsWith("Kept description"));
ok("translateProductCopy fills SEO instead of blanking it", /fillSeo\(\{ title, description, seoTitle: t\.seoTitle, seoDescription: t\.seoDescription \}\)/.test(content));

// ---- 7. glossary, and rule examples are not text to copy (round 2) -------------
for (const term of ["الجزء العلوي من الحذاء", "النعل الخارجي", "تدرج الألوان"]) ok(`glossary has ${term}`, R.copyRulesFor("ar").includes(term));
ok("rules say examples are never copied into the output", R.copyRulesFor("ar").includes(R.NO_COPIED_EXAMPLES_RULE) && R.copyRulesFor("en").includes(R.NO_COPIED_EXAMPLES_RULE));
ok("the idiom examples give no Arabic wording to copy", !/تصميم ملتو|حجم أكبر/.test(R.NATURAL_ARABIC_RULE));

// ---- 8. source problems for the backfill report (round 2) -----------------------
const problems = [
  ["Black bag [insert material here]", ["square brackets"]],
  ["Imported from our Shopify store", ['"Shopify"']],
  ["Lorem ipsum dolor", ['"lorem"']],
  ["Size: TBD", ['"TBD"']],
  ["Volume: xx ml", ['"xx"']],
  ["Eau de Parfum 100 ml. Also comes as 50ml.", ["different ml values"]],
  ["عطر 100 مل • 100 ml", []],
  ["Black bag, size XXL, XX-Large fit", []],
  ["Clean text, 50 ml", []],
];
for (const [src, want] of problems) {
  const got = R.sourceProblems(src);
  const okAll = got.length === want.length && want.every((w, i) => got[i].includes(w));
  ok(`sourceProblems(${JSON.stringify(src)}) = [${want}]`, okAll, `got [${got.join(" | ")}]`);
}
// ---- 9. the shared backfill (src/lib/translation-backfill.ts) ---------------------
// The script and the dashboard page both run it, so it is tested by what it
// does, against an in-memory database.
const db = (tables, { scoped = true } = {}) => {
  const writes = [];
  // products_sync_is_scoped() (0089): answers true when applied, an error when not.
  const rpc = async (fn) =>
    fn === "products_sync_is_scoped" && scoped ? { data: true, error: null } : { data: null, error: { message: "function not found" } };
  const from = (name) => {
    const filters = [];
    let patch = null;
    const rows = () => tables[name].filter((r) => filters.every((f) => f(r)));
    const q = {
      select: () => q,
      order: () => q,
      eq: (k, v) => (filters.push((r) => r[k] === v), q),
      in: (k, vs) => (filters.push((r) => vs.includes(r[k])), q),
      update: (v) => ((patch = v), q),
      range: async (a, b) => ({ data: rows().slice(a, b + 1), error: null }),
      maybeSingle: async () => ({ data: rows()[0] ? structuredClone(rows()[0]) : null, error: null }),
      then: (res, rej) => {
        if (patch) {
          for (const r of rows()) Object.assign(r, patch);
          writes.push({ table: name, patch });
        }
        return Promise.resolve({ data: rows(), error: null }).then(res, rej);
      },
    };
    return q;
  };
  return { from, rpc, writes };
};
const P = (id, title, extra = {}) => ({ id, handle: `h-${id.slice(0, 4)}`, title, seo_title: "", seo_description: "", translations: {}, ...extra });
const ID = (n) => `${String(n).repeat(8)}-0000-4000-8000-000000000000`;
const store = () => ({
  products: [
    P(ID(1), "Black Tote Bag"),
    P(ID(2), "Silk Scarf", { translations: { ar: { title: "إيشارب حرير", description: "إيشارب ناعم.\n• حرير طبيعي", seo_description: "Typed by hand" } } }),
    P(ID(3), "Perfume [TBD] 100 ml / 50ml"),
    P(ID(4), ""),
  ],
  inventory_items: [
    { product_id: ID(1), description: "A roomy tote. • Gold zip • Inner pocket", vendor: "Brand" },
    { product_id: ID(3), description: "", vendor: null },
  ],
  collections: [
    { id: ID(5), handle: "bags", title: "Bags", description: "All our bags", translations: {} },
    { id: ID(6), handle: "shoes", title: "Shoes", description: "", translations: { ar: { title: "أحذية" } } },
  ],
});
const fakeTranslate = (calls, onCall) => async (input) => {
  calls.push(input);
  await onCall?.(input);
  return { title: `عنوان ${input.title}`, description: "وصف.\n• ميزة", seoTitle: "", seoDescription: "" };
};

{
  const t = store();
  const sb = db(t);
  const plan = await B.planProducts(sb);
  ok("plan: a clean untranslated product is to translate", plan.todo.map((x) => x.id).join() === ID(1), plan.todo.map((x) => x.name).join());
  ok("plan: a translated one is counted, not listed", plan.translated === 1 && !plan.todo.some((x) => x.id === ID(2)));
  ok("plan: a translation missing SEO is listed for the SEO fill", plan.seoMissing.map((x) => x.id).join() === ID(2));
  ok("plan: a product with source problems is flagged and left out", plan.flagged.length === 1 && plan.flagged[0].id === ID(3) && plan.flagged[0].problems.length === 3,
     JSON.stringify(plan.flagged.map((f) => f.problems)));
  ok("plan: a product with no text is counted as empty", plan.empty === 1);
  const withFlagged = await B.planProducts(sb, { includeFlagged: true });
  ok("plan: includeFlagged puts it back in the list", withFlagged.todo.some((x) => x.id === ID(3)));
  ok("plan: no writes", sb.writes.length === 0);
}
{
  const t = store();
  const sb = db(t);
  const calls = [];
  const r = await B.translateProduct(sb, ID(1), fakeTranslate(calls));
  ok("translateProduct: ok, with the title it got", r.status === "ok" && r.title === "عنوان Black Tote Bag" && r.to === "ar", JSON.stringify(r));
  ok("translateProduct: the source description's features reach the AI one per line",
     calls[0]?.description === "A roomy tote.\n• Gold zip\n• Inner pocket" || calls[0]?.description === "A roomy tote. • Gold zip • Inner pocket", JSON.stringify(calls[0]?.description));
  ok("translateProduct: saved under translations.ar", t.products[0].translations.ar?.title === "عنوان Black Tote Bag");

  const before = JSON.stringify(t.products[1].translations);
  const c2 = [];
  const r2 = await B.translateProduct(sb, ID(2), fakeTranslate(c2));
  ok("translateProduct: an existing translation is never overwritten (no AI call)", r2.status === "skipped" && r2.reason === "already_translated" && !c2.length && JSON.stringify(t.products[1].translations) === before);

  const c3 = [];
  const r3 = await B.translateProduct(sb, ID(3), fakeTranslate(c3));
  ok("translateProduct: a flagged product is skipped without includeFlagged (no AI call)", r3.status === "skipped" && !c3.length);
  const r3b = await B.translateProduct(sb, ID(3), fakeTranslate(c3), { includeFlagged: true });
  ok("translateProduct: and translated with it", r3b.status === "ok" && c3.length === 1);
  ok("translateProduct: passes the request's AI timeout on", (await B.translateProduct(db(store()), ID(1), fakeTranslate(c3), { timeoutMs: 1234 })) && c3.at(-1).timeoutMs === 1234);
}
{
  const t = store();
  const sb = db(t);
  // Someone saves a translation in the editor while the AI is working.
  const r = await B.translateProduct(sb, ID(1), fakeTranslate([], async () => {
    t.products[0].translations = { ar: { title: "كتبتها بيدي" } };
  }));
  ok("translateProduct: text typed meanwhile wins", r.status === "skipped" && r.reason === "translated_meanwhile" && t.products[0].translations.ar.title === "كتبتها بيدي");
}
{
  const t = store();
  const sb = db(t);
  const plan = await B.planProducts(sb);
  const res = await B.fillMissingSeo(sb, plan.seoMissing);
  const ar = t.products[1].translations.ar;
  ok("fillMissingSeo: fills the empty SEO title from the translation", res[0]?.status === "ok" && ar.seo_title === "إيشارب حرير", JSON.stringify(ar));
  ok("fillMissingSeo: keeps the SEO someone typed", ar.seo_description === "Typed by hand");
  ok("fillMissingSeo: the translation itself is unchanged", ar.title === "إيشارب حرير" && ar.description === "إيشارب ناعم.\n• حرير طبيعي");
  ok("fillMissingSeo: respects its limit", (await B.fillMissingSeo(db(store()), plan.seoMissing, 0)).length === 0);
}
{
  const t = store();
  const sb = db(t);
  const plan = await B.planCollections(sb);
  ok("collections: plan lists the untranslated one only", plan.todo.map((x) => x.id).join() === ID(5) && plan.translated === 1);
  const calls = [];
  const r = await B.translateCollection(sb, ID(5), fakeTranslate(calls));
  ok("collections: translated and saved, without asking for SEO", r.status === "ok" && calls[0].fillSeo === false && t.collections[0].translations.ar?.title === "عنوان Bags");
  const r2 = await B.translateCollection(sb, ID(6), fakeTranslate(calls));
  ok("collections: an existing translation is never overwritten", r2.status === "skipped" && t.collections[1].translations.ar.title === "أحذية");
}

{
  // Before 0089, a products update rewrote the variants from the product row.
  const t = store();
  t.products[0].description = null;
  t.inventory_items[0] = { ...t.inventory_items[0], product_name: "Black Tote Bag", status: null, tags: null, product_type: null };
  const calls = [];
  const sb = db(t, { scoped: false });
  const r = await B.translateProduct(sb, ID(1), fakeTranslate(calls));
  ok("0089 missing + variants differ from the product row: skipped, no AI call, nothing written",
     r.status === "skipped" && r.reason === B.VARIANTS_DIFFER && !calls.length && sb.writes.length === 0, JSON.stringify(r));
  ok("productRowWriteIsSafe: false there", (await B.productRowWriteIsSafe(sb, ID(1))) === false);
  // The same product once its row matches its variant: safe even without 0089.
  Object.assign(t.products[0], { description: t.inventory_items[0].description, vendor: "Brand", product_type: null, status: null, tags: null });
  ok("productRowWriteIsSafe: true when every variant matches the product row", (await B.productRowWriteIsSafe(db(t, { scoped: false }), ID(1))) === true);
  ok("productRowWriteIsSafe: true whenever 0089 is applied", (await B.productRowWriteIsSafe(db(store()), ID(1))) === true);
  const seoT = store();
  seoT.inventory_items.push({ product_id: ID(2), description: "Silk scarf, hand-rolled edges", vendor: null });
  const seoDb = db(seoT, { scoped: false });
  const seoRes = await B.fillMissingSeo(seoDb, (await B.planProducts(seoDb)).seoMissing);
  ok("fillMissingSeo: also refuses when the write would rewrite variants", seoRes[0]?.status === "skipped" && seoRes[0]?.reason === B.VARIANTS_DIFFER && seoDb.writes.length === 0);
}
const seoActions = fs.readFileSync(path.join(ROOT, "src/app/(admin)/inventory/seo-actions.ts"), "utf8");
ok("the editor's language tabs use the same guard", /productRowWriteIsSafe\(getServerSupabase\(\), pid\)/.test(seoActions));
const m0089 = fs.readFileSync(path.join(ROOT, "supabase/migrations/0089_products_sync_on_change.sql"), "utf8");
ok("0089 scopes the trigger to the six copied columns", /after update of title, description, vendor, product_type, status, tags on public\.products/.test(m0089));
ok("0089 adds the function the guard asks", /function public\.products_sync_is_scoped\(\)/.test(m0089));

// The script and the page run this module rather than copies of it.
const backfill = fs.readFileSync(path.join(ROOT, "scripts/translate-products.mjs"), "utf8");
const actions = fs.readFileSync(path.join(ROOT, "src/app/(admin)/products/translations/actions.ts"), "utf8");
ok("the script runs the shared module", /await imp\("translation-backfill"\)/.test(backfill) && !/cleanProductTranslations\(/.test(backfill));
ok("the script still has --include-flagged", /flag\("include-flagged"\)/.test(backfill) && /includeFlagged: INCLUDE_FLAGGED/.test(backfill));
ok("the page's actions run the shared module", /from "@\/lib\/translation-backfill"/.test(actions));
ok("each page request translates one item", /export async function translateOne\(kind: "products" \| "collections", id: string/.test(actions));
ok("the page's AI timeout keeps two calls under the proxy's 120 s", (() => { const m = actions.match(/AI_TIMEOUT_MS = ([\d_]+)/); return m && 2 * Number(m[1].replace(/_/g, "")) < 120_000; })());
const exported = [...actions.matchAll(/export async function (\w+)\([^)]*\)[^\n]*\{\s*\n\s*(.*)/g)];
ok("every page action starts with requireAdmin()", exported.length === 10 && exported.every((m) => /^await require(?:Admin|Write|AnySection|Owner)\([^)]*\);/.test(m[2])), exported.map((m) => m[1]).join());

// ---- 10. bulk fixes for source problems (src/lib/source-fix.ts) --------------------
{
  const k = (s) => F.bracketKey(s.slice(1, -1));
  ok("spacing variations are one group", new Set([k("[Halter neck / Cross-back ]"), k("[Halter neck/Cross-back]"), k("[ halter  neck /  Cross-back]")]).size === 1);
  ok("different texts are different groups", k("[Black,White]") !== k("[Brown , Sky Blue]"));
  for (const [inner, want] of [["Black,White", "Black, White"], ["Brown , Sky Blue", "Brown, Sky Blue"], ["95% Cotton, 5%Elastane", "95% Cotton, 5%Elastane"], ["Halter neck / Cross-back ", "Halter neck / Cross-back"]])
    ok(`unbracket("[${inner}]") = "${want}"`, F.unbracket(inner) === want, F.unbracket(inner));

  const halter = F.bracketKey("Halter neck / Cross-back ");
  const desc = "Bikini set.\n\nStyle: [Halter neck / Cross-back ]\n•  Padded   cups\n[Insert your store's return policy for Egypt]";
  const u = F.fixText(desc, halter, "unbracket");
  ok("unbracket: the line loses its brackets", u.includes("Style: Halter neck / Cross-back"), u);
  ok("unbracket: other lines are byte for byte the same", u.includes("•  Padded   cups") && u.includes("[Insert your store's return policy for Egypt]"));
  const r = F.fixText(desc, halter, "replace", "Halter neck");
  ok("replace: the bracket becomes the typed text", r.includes("Style: Halter neck\n"), JSON.stringify(r));
  ok("a text without the group is returned unchanged", F.fixText("Plain [Other]", halter, "delete_sentence") === "Plain [Other]");
  ok("CRLF text keeps CRLF", F.fixText("a\r\n[Halter neck/Cross-back]\r\nb", halter, "delete_sentence") === "a\r\nb");

  // delete_sentence: the smallest piece holding the bracket, never more.
  const full = "halter neck/cross-back/one-shoulder/cut-out sides";
  const swim =
    "Elegant one-piece swimsuit for summer. Material: 82% Nylon, 18% Spandex Padding: Padded Colors available: [Black,White] Design details: [Halter neck / Cross-back / One-shoulder / Cut-out sides] for a trendy, chic look. Perfect for beach days and pool parties. • Quality: soft, quick-dry fabric that keeps its shape. • Features: removable pads, adjustable straps. • Fit: true to size.";
  const s1 = F.fixTextChecked(swim, full, "delete_sentence");
  ok(
    "one-line description: only the sentence before the first bullet goes",
    s1.text === "Elegant one-piece swimsuit for summer. Perfect for beach days and pool parties. • Quality: soft, quick-dry fabric that keeps its shape. • Features: removable pads, adjustable straps. • Fit: true to size." && !s1.tooMuch,
    JSON.stringify(s1),
  );
  const inBullet = "Swimsuit for summer. • Quality: soft fabric. • Design: [Halter neck / Cross-back ] for a chic look. Lined. • Fit: true to size.";
  const s2 = F.fixText(inBullet, halter, "delete_sentence");
  ok("inline bullets: only the \"• \" segment holding it goes", s2 === "Swimsuit for summer. • Quality: soft fabric. • Fit: true to size.", JSON.stringify(s2));
  const s3 = F.fixText("Soft fabric. Design: [Halter neck / Cross-back ] look! Lined. Sizes S-XL", halter, "delete_sentence");
  ok("no bullets: the sentence, through its . ! or ?", s3 === "Soft fabric. Lined. Sizes S-XL", JSON.stringify(s3));
  const s4 = F.fixText("Bikini set.\n\nStyle: [Halter neck / Cross-back ]\nPadded cups.", halter, "delete_sentence");
  ok("a line that is only that sentence goes, with no double blank line", s4 === "Bikini set.\n\nPadded cups.", JSON.stringify(s4));
  const s5 = F.fixText("Price 9.5 EGP [Halter neck/Cross-back] here. Next one.", halter, "delete_sentence");
  ok("a decimal point is not a sentence end", s5 === "Next one.", JSON.stringify(s5));
  const tm = F.fixTextChecked("Halter swimsuit with [Halter neck / Cross-back ] and many more details to read. Lined.", halter, "delete_sentence");
  ok("more than 60% of the description: tooMuch", tm.tooMuch === true, JSON.stringify(tm));
  ok("unbracket and replace are never tooMuch", !F.fixTextChecked("[Halter neck/Cross-back]", halter, "replace", "").tooMuch);
  const policy = F.bracketKey("Insert your store's return policy for Egypt");
  const html = "<p>Soft fabric.</p><p>[Insert your store's return policy for Egypt]</p><ul><li>Gold zip</li></ul>";
  const h = F.fixText(html, policy, "delete_sentence");
  ok("HTML: an element left empty goes with its tags", h === "<p>Soft fabric.</p><ul><li>Gold zip</li></ul>", h);
  const h2 = F.fixText("<p>Soft fabric. Colour: [Black,White] in stock. Lined.</p><p>Other.</p>", F.bracketKey("Black,White"), "delete_sentence");
  ok("HTML: only the sentence inside its element", h2 === "<p>Soft fabric. Lined.</p><p>Other.</p>", h2);
  const li = F.fixText("<ul><li>Gold zip</li><li>Colour: [Black,White]</li></ul>", F.bracketKey("Black,White"), "delete_sentence");
  ok("HTML: a list item", li === "<ul><li>Gold zip</li></ul>", li);
  const t = F.fixText("Bikini [Halter neck / Cross-back ]", halter, "delete_sentence", "", true);
  ok("a title is never deleted, only the bracket", t === "Bikini", t);

  // The preview shows only the changed places.
  const long = "A".repeat(400) + " Design: [Halter neck / Cross-back ] look. " + "B".repeat(400);
  const hk = F.changeHunks(long, F.fixText(long, halter, "delete_sentence"));
  const del = hk.flatMap((x) => x.filter((g) => g.t === "del").map((g) => g.s)).join("");
  ok("hunks: one, with the removed text marked", hk.length === 1 && del.includes("[Halter neck / Cross-back ]"), JSON.stringify(hk));
  ok("hunks: at most 120 characters of context each side", hk[0].filter((g) => g.t === "same").every((g) => g.s.length <= 121), JSON.stringify(hk[0].map((g) => [g.t, g.s.length])));
  const hu = F.changeHunks("Colors: [Black,White] ok", "Colors: Black, White ok");
  ok("hunks: removed and added text both shown", hu[0].some((g) => g.t === "del") && hu[0].some((g) => g.t === "add"), JSON.stringify(hu));
  ok("hunks: none when nothing changes", F.changeHunks("same", "same").length === 0);
  ok("related groups share a family, and stay separate groups", F.bracketFamily(halter) === F.bracketFamily(full) && halter !== full);
  ok("handleOf matches the database's handleize", F.handleOf(" Bikini [Halter neck / Cross-back ] ") === "bikini-halter-neck-cross-back" && F.handleOf("Bikini Halter neck / Cross-back") === "bikini-halter-neck-cross-back");
}
{
  const plan = await B.planProducts(db(store()));
  ok("noDescription: products with no description anywhere, with a name", plan.noDescription.map((x) => x.id).sort().join() === [ID(2), ID(3)].sort().join(), plan.noDescription.map((x) => x.name).join());
  const t = store();
  t.products[1].description = "Row description";
  const p2 = await B.planProducts(db(t));
  ok("noDescription: a product row description counts as a description", !p2.noDescription.some((x) => x.id === ID(2)));
}
{
  // What a fix writes, with and without 0089 (products_sync_is_scoped()).
  const key = F.bracketKey("Halter neck / Cross-back ");
  const desc = "Swimsuit in soft fabric. Design: [Halter neck / Cross-back ] look. Lined and quick-dry with adjustable straps.";
  const row = { handle: "bikini", title: "Bikini", description: desc, vendor: "A", product_type: "Swim", status: "active", tags: ["x"] };
  const v = (id, extra = {}) => ({ id, product_name: "Bikini", description: desc, vendor: "A", product_type: "Swim", status: "active", tags: ["x"], ...extra });
  const FIXED = "Swimsuit in soft fabric. Lined and quick-dry with adjustable straps.";
  const prod = (variants, r = row) => ({ item: { id: "p1", name: "Bikini" }, row: r, variants });

  const differ = prod([v("v1"), v("v2", { vendor: "B", description: "Other text for this variant. Design: [Halter neck / Cross-back ] look. Lined and quick-dry." })]);
  const c1 = F.changeFor(differ, key, "delete_sentence", "", true);
  ok("0089: a description fix is not blocked by variants that differ", !("reason" in c1) && c1.productRow === false, JSON.stringify(c1));
  ok(
    "0089: the products row is left as is, each variant gets its own fixed text",
    c1.after.description === desc && c1.after.variants[0].description === FIXED && c1.after.variants[1].description === "Other text for this variant. Lined and quick-dry.",
    JSON.stringify(c1.after),
  );
  ok("without 0089: as before, variants that differ are left out", F.changeFor(differ, key, "delete_sentence", "", false).reason === "variants_differ");

  const titled = (vendor) => prod([v("v1", { vendor, product_name: "Bikini [Halter neck / Cross-back ]" })], { ...row, title: "Bikini [Halter neck / Cross-back ]" });
  const c3 = F.changeFor(titled("B"), key, "delete_sentence", "", true);
  ok(
    "0089, title changes, variants differ: title kept, descriptions still fixed",
    !("reason" in c3) && c3.note === "variants_differ_title" && c3.productRow === false && c3.after.title === c3.before.title && c3.after.variants[0].description === FIXED,
    JSON.stringify(c3),
  );
  const c4 = F.changeFor(titled("A"), key, "delete_sentence", "", true);
  ok(
    "0089, title changes, variants agree: the row's title is written, not its description",
    !("reason" in c4) && c4.productRow === true && c4.after.title === "Bikini" && c4.after.description === desc,
    JSON.stringify(c4),
  );
  const rowOnly = prod([v("v1", { description: null })]);
  const c5 = F.changeFor(rowOnly, key, "delete_sentence", "", true);
  ok("0089, no variant has a description: the row's description is fixed", !("reason" in c5) && c5.productRow === true && c5.after.description === FIXED, JSON.stringify(c5));
  ok("0089: the row's description counts only when no variant has one", !F.keysOf(prod([v("v1", { description: "Plain." })]), true).has(key) && F.keysOf(prod([v("v1", { description: "Plain." })]), false).has(key));
  const big = prod([v("v1", { description: "Halter swimsuit with [Halter neck / Cross-back ] and many more details to read. Lined." })]);
  ok("more than 60%: the product is refused as too_much", F.changeFor(big, key, "delete_sentence", "", true).reason === "too_much");
}
const fixActions = fs.readFileSync(path.join(ROOT, "src/app/(admin)/products/translations/fix-actions.ts"), "utf8");
const fexported = [...fixActions.matchAll(/export async function (\w+)\([^)]*\)[^\n]*\{\s*\n\s*(.*)/g)];
ok("every fix action starts with requireAdmin()", fexported.length === 5 && fexported.every((m) => /^await require(?:Admin|Write|AnySection|Owner)\([^)]*\);/.test(m[2])), fexported.map((m) => m[1]).join());
ok("a fix is recorded before anything is written", fixActions.indexOf('.from("admin_audit")\n      .insert') < fixActions.indexOf("await writeTexts(c.id"));
const sourceFix = fs.readFileSync(path.join(ROOT, "src/lib/source-fix.ts"), "utf8");
ok("a title change that would move the address is left out", /handleOf\(title\) !== str\(l\.row\.handle\)/.test(sourceFix));
ok("the plan asks products_sync_is_scoped() first", /const scoped = await syncIsScoped\(/.test(fixActions) && /changeFor\(l, key, action, replacement, scoped\)/.test(fixActions));
ok("the products row gets only the columns that change", /if \(to\.description !== from\.description\) patch\.description/.test(fixActions) && /update\(patch\)/.test(fixActions));
ok("delete_line is no longer accepted", !/"delete_line"/.test(fixActions.match(/function validFix[\s\S]*?\n\}/)[0]));
ok("writes check the text is still what was read", /\.eq\("title", from\.title\)/.test(fixActions) && /q\.eq\("description", was\)/.test(fixActions));


// ---- 11. the /translate proxy (src/lib/translate-guard.ts) ----------------------------
{
  const H = (o) => ({ get: (k) => o[k.toLowerCase()] ?? null });
  const url = "http://127.0.0.1:3000/shop/translate";
  ok("translate: same host by Origin is accepted", G.fromOwnPage(H({ origin: "https://shop.example", host: "shop.example" }), url));
  ok("translate: same host behind the proxy (x-forwarded-host)", G.fromOwnPage(H({ origin: "https://shop.example", "x-forwarded-host": "shop.example", host: "web:3000" }), url));
  ok("translate: another site's Origin is refused", !G.fromOwnPage(H({ origin: "https://evil.example", host: "shop.example" }), url));
  ok("translate: no Origin, same-host Referer is accepted", G.fromOwnPage(H({ referer: "https://shop.example/shop/products/x", host: "shop.example" }), url));
  ok("translate: neither Origin nor Referer is refused", !G.fromOwnPage(H({ host: "shop.example" }), url));
  ok("translate: Origin wins over a matching Referer", !G.fromOwnPage(H({ origin: "https://evil.example", referer: "https://shop.example/", host: "shop.example" }), url));

  const lim = G.createRateLimiter(G.TRANSLATE_LIMIT.max, G.TRANSLATE_LIMIT.windowMs);
  let allowed = 0;
  for (let i = 0; i < 31; i++) if (lim.take("1.2.3.4", 1000)) allowed++;
  ok("translate: 30 calls a minute per IP, the 31st is refused", allowed === 30 && G.TRANSLATE_LIMIT.max === 30);
  ok("translate: another IP has its own count", lim.take("5.6.7.8", 1000));
  ok("translate: a new minute starts again", lim.take("1.2.3.4", 1000 + 60_000));
  ok("translate: callerIp is the first X-Forwarded-For", G.callerIp(H({ "x-forwarded-for": "9.9.9.9, 10.0.0.1" })) === "9.9.9.9");

  for (const [txt, want] of [
    ["Silk scarf in soft pink", true],
    ["Size 38", true],
    ["Add to cart", true],
    ["mona@example.com", false],
    ["01012345678", false],
    ["+20 101 234 5678", false],
    ["Order #1234", false],
    ["#1234", false],
    ["EGP 1,250.00", false],
    ["1,250.00", false],
    ["250 ج.م", false],
    ["E£990", false],
    ["123-456 / 789", false],
    ["—", false],
    ["x".repeat(301), false],
  ])
    ok(`translate: translatable(${JSON.stringify(txt.length > 40 ? txt.slice(0, 12) + "…" : txt)}) = ${want}`, G.translatable(txt) === want);
  for (const p of ["/account", "/account/orders", "/checkout", "/cart/checkout", "/order/1001", "/login", "/signup", "/requests", "/returns", "/exchange", "/account?x=1"])
    ok(`translate: no translator on ${p}`, !G.machineTranslationAllowed(p));
  for (const p of ["/", "/products/silk-scarf", "/collections/bags", "/reviews", "/happy-customers", "/cart", "/search", "/accounts-info"])
    ok(`translate: translator on ${p}`, G.machineTranslationAllowed(p));

  const handler = fs.readFileSync(path.join(ROOT, "src/lib/storefront-handler.ts"), "utf8");
  const tr = handler.slice(handler.indexOf('if (path === "/translate")'), handler.indexOf('if (path === "/nudge/event")'));
  ok("translate: the handler checks the origin, then the limit, before translating", tr.indexOf("fromOwnPage(") >= 0 && tr.indexOf("fromOwnPage(") < tr.indexOf("translateLimiter.take(") && tr.indexOf("translateLimiter.take(") < tr.indexOf("translator.respond("));
  ok("translate: 403 and 429", /403\)/.test(tr) && /429\)/.test(tr) && /Retry-After/.test(tr));
  ok("translate: only translatable strings are sent, the rest come back as they were", /q\.filter\(translatable\)/.test(fs.readFileSync(path.join(ROOT, "src/lib/storefront-translate.ts"), "utf8")) && /translator\.respond\(q, "ar", await machineMode\(\)\)/.test(tr));
  ok("translate: the script is injected per page with machineTranslationAllowed(path) (and Settings → Languages can switch it off)", /const machineOn = machineTranslationAllowed\(path\) && mode !== "off";/.test(handler) && /localizationScript\(linkMount, keepAsIs, machineOn, publishedLanguages\(languages\)\.map\(\(l\) => l\.code\), defaultLanguage\(languages\), \{ language, alternates: alts, base: config\.mount \}\)/.test(handler));
  ok("translate: without translation the script keeps language, RTL and prices, and sends nothing", /var TR=\$\{translate \? "true" : "false"\}/.test(handler) && /function queue\(ts\)\{if\(!TR\|\|/.test(handler));

  // Behind Caddy -> Varnish -> web, and under the configured store address (fix/lang-switch).
  const site = "https://www.shop.example";
  ok("translate: the configured store address is accepted when Host says something else", G.fromOwnPage(H({ origin: "https://www.shop.example", host: "web:3000" }), url, site));
  ok("translate: www. and no-www are the same site", G.fromOwnPage(H({ origin: "https://shop.example", host: "www.shop.example" }), url) && G.fromOwnPage(H({ origin: "https://www.shop.example", "x-forwarded-host": "shop.example" }), url));
  ok("translate: a default port is not a difference", G.fromOwnPage(H({ origin: "https://shop.example", host: "shop.example:443" }), url));
  ok("translate: the configured address does not open the door to others", !G.fromOwnPage(H({ origin: "https://evil.example", host: "web:3000" }), url, site) && !G.fromOwnPage(H({ origin: "https://shop.example.evil.example", host: "shop.example" }), url, site));
  ok("translate: the handler passes NEXT_PUBLIC_SITE_URL and logs a refusal", /fromOwnPage\(req\.headers, req\.url, process\.env\.NEXT_PUBLIC_SITE_URL\)/.test(tr) && /console\.warn\("\[translate\] refused/.test(tr));
  ok("translate: the page waits after a refusal instead of retrying on every change", /st===429\?61000:15000/.test(handler) && /if\(\+\+fails>3\)return/.test(handler) && /timer=setTimeout\(flush,Math\.max\(300,pauseUntil-Date\.now\(\)\)\)/.test(handler));
  ok("translate: strings are gathered, at most 40 per request", /need\.slice\(i,i\+40\)/.test(handler) && !/fetch\(M\+'\/translate'[^]*fetch\(M\+'\/translate'/.test(handler));
  ok("translate: text around a price is translated, the price left alone", /PR=\/\(\[0-9\]\[0-9,\.\]\*\\\\s\?\\\\u062c/.test(handler) && /function wants\(s\)/.test(handler));
  ok("translate: button values and placeholders are translated too", /input\[type=submit\]\[value\],input\[type=button\]\[value\],\[placeholder\]/.test(handler));
}

// ---- 15. the theme's own language selector (fix/lang-switch) ----------------------------
{
  const handler = fs.readFileSync(path.join(ROOT, "src/lib/storefront-handler.ts"), "utf8");
  const lr = fs.readFileSync(path.join(ROOT, "src/lib/liquid-render.ts"), "utf8");
  ok("language: {% form 'localization' %} posts to /localization", /kind === "localization"\s*\? routes\.localization_url/.test(lr) && /localization_url: `\$\{mount\}\/localization`/.test(lr));
  ok("language: available_languages lists the store's published languages", /available_languages: availableLanguages,/.test(lr) && /publishedLanguages\(storeLanguages\)\.map\(\(l\) => languageDrop\(l\.code, storeLanguages, language, baseMount\)\)/.test(lr));
  // Each language's fields (iso_code, endonym_name, name, primary, root_url) are built and tested in theme-i18n (check:translate-adapt).
  ok("language: languages come from theme-i18n's languageDrop", /import \{[^}]*languageDrop[^}]*\} from "@\/lib\/theme-i18n"/.test(lr));
  ok("language: localization.language is the shopper's language", /availableLanguages\.find\(\(l\) => l\.iso_code === language\) \?\? languageDrop\(language, storeLanguages, language, baseMount\)/.test(lr));
  ok("language: localization.language and request.locale are the shopper's", /language: currentLanguage,/.test(lr) && /locale: currentLanguage,/.test(lr));
  ok("language: theme JS posting to /localization reaches the shop", /policies\|apps\|recommendations\|localization\)/.test(lr) && /blogs\|policies\|localization\)\(\?:/.test(lr));
  const post = handler.slice(handler.indexOf("const localizationAtRoot"), handler.indexOf("const lines = readCart(req);", handler.indexOf("const localizationAtRoot")));
  ok("language: a localization form sent to the shop root also switches", /form_type"\) \?\? ""\) === "localization"/.test(post) && /path === "\/localization" \|\| localizationAtRoot/.test(post));
  ok("language: locale_code ar/en sets the cookie, back to the same site only", /locale_code/.test(post) && /return localeRedirect\(loc, back\)/.test(post) && /u\.host === new URL\(req\.url\)\.host/.test(post));
  ok("language: <mount>/<code> sets a published language and stays in the shop", /path\.match\(\/\^\\\/\(\[a-z\]\{2,3\}\(\?:-\[a-z0-9\]\{2,8\}\)\?\)\(\\\/\.\*\)\?\$\/i\)/.test(handler) && /publishedLanguages\(languages\)\.find\(\(l\) => l\.code === langPrefix\[1\]\.toLowerCase\(\)\)/.test(handler) && /replace\(\/\^\[\\\\\/\]\+\/, "\/"\)/.test(handler));
  ok("language: the switch response is never cached", /function localeRedirect[^]*?"Cache-Control": "no-store"/.test(handler));
  ok("language: a theme selector is recognised by the localization form, <localization-form> or locale_code", /THEME_LANGUAGE_SELECTOR =\s*'form\.shopify-form--localization,localization-form,\[name="locale_code"\]/.test(handler));
  ok("language: no floating toggle when the theme has a selector that offers a language (an empty one keeps it)", /function toggle\(\)\{var b=document\.getElementById\('sf-lang-toggle'\);if\(USABLE\(document,SEL,OPTS\)\)\{if\(b\)b\.remove\(\);return\}/.test(handler));
  ok("language: the fallback toggle moves above fixed bars at the bottom", /function place\(b\)/.test(handler) && /position;if\(p==='fixed'\|\|p==='sticky'\)/.test(handler) && /place\(b\);window\.addEventListener\('resize'/.test(handler));
  ok("language: clicking ar/en in the theme's selector switches", /closest\('\[data-value\],\[data-locale\],\[data-language\],\[hreflang\]'\)/.test(handler) && /if\(v!==L\)setLoc\(v\)/.test(handler));
}

// ---- 12. stale translations (source_hash / ai_hash) -----------------------------------
{
  const t = store();
  const sb = db(t);
  const r = await B.translateProduct(sb, ID(1), fakeTranslate([]));
  const saved = t.products[0].translations.ar;
  ok("stamps: a machine translation keeps source_hash and ai_hash", r.status === "ok" && /^[0-9a-f]{8}$/.test(saved.source_hash ?? "") && saved.ai_hash === C.textHash(saved), JSON.stringify(saved));
  ok("stamps: the cleaner keeps valid stamps, drops others", C.cleanProductTranslations({ ar: { title: "x", source_hash: "abcdef12", ai_hash: "nope" } }).ar.source_hash === "abcdef12" && !("ai_hash" in C.cleanProductTranslations({ ar: { title: "x", ai_hash: "nope" } }).ar));
  ok("stamps: no stamps without text", !C.cleanProductTranslations({ ar: { source_hash: "abcdef12" } }).ar);
  let plan = await B.planProducts(sb);
  ok("stale: a fresh translation is not out of date", plan.stale.length === 0 && plan.staleEdited.length === 0);
  ok("stale: old translations without a hash are never counted", !plan.stale.some((x) => x.id === ID(2)) && !plan.staleEdited.some((x) => x.id === ID(2)));
  t.inventory_items[0].description = "A roomy tote, now in suede. • Gold zip • Inner pocket";
  plan = await B.planProducts(sb);
  ok("stale: the original changed → out of date", plan.stale.map((x) => x.id).join() === ID(1), JSON.stringify(plan.stale));
  const calls = [];
  const r2 = await B.retranslateProduct(sb, ID(1), fakeTranslate(calls));
  ok("stale: re-translate makes it again, with the new source hash", r2.status === "ok" && calls.length === 1 && t.products[0].translations.ar.source_hash === C.sourceHash("Black Tote Bag", t.inventory_items[0].description));
  plan = await B.planProducts(sb);
  ok("stale: and it is no longer out of date", plan.stale.length === 0);
  // Edited by hand, then the original changes: listed, never replaced.
  t.products[0].translations.ar.title = "حقيبة توت سوداء (معدّلة)";
  t.inventory_items[0].description = "Changed again.";
  plan = await B.planProducts(sb);
  ok("stale: edited by hand → listed apart", plan.stale.length === 0 && plan.staleEdited.map((x) => x.id).join() === ID(1));
  const c3 = [];
  const r3 = await B.retranslateProduct(sb, ID(1), fakeTranslate(c3));
  ok("stale: an edited translation is never re-translated (no AI call)", r3.status === "skipped" && r3.reason === "edited_by_hand" && !c3.length && t.products[0].translations.ar.title === "حقيبة توت سوداء (معدّلة)");
  const r4 = await B.retranslateProduct(sb, ID(2), fakeTranslate([]));
  ok("stale: a translation without a hash is 'up to date'", r4.status === "skipped" && r4.reason === "up_to_date");
  // Edited while the AI works: kept.
  const t5 = store();
  const sb5 = db(t5);
  await B.translateProduct(sb5, ID(1), fakeTranslate([]));
  t5.inventory_items[0].description = "New source.";
  const r5 = await B.retranslateProduct(sb5, ID(1), fakeTranslate([], async () => { t5.products[0].translations.ar.title = "typed meanwhile"; }));
  ok("stale: an edit made while the AI works wins", r5.status === "skipped" && r5.reason === "translated_meanwhile" && t5.products[0].translations.ar.title === "typed meanwhile");
  // Collections too.
  const t6 = store();
  const sb6 = db(t6);
  await B.translateCollection(sb6, ID(5), fakeTranslate([]));
  t6.collections[0].description = "Every bag we make";
  const pc = await B.planCollections(sb6);
  ok("stale: collections are checked the same way", pc.stale.map((x) => x.id).join() === ID(5));
  // Filling SEO is not an edit.
  const t7 = store();
  const sb7 = db(t7);
  await B.translateProduct(sb7, ID(1), fakeTranslate([]));
  const p7 = await B.planProducts(sb7);
  await B.fillMissingSeo(sb7, p7.seoMissing);
  const a7 = t7.products[0].translations.ar;
  ok("stale: filling SEO keeps the translation 'as the AI wrote it'", Boolean(a7.seo_title) && a7.ai_hash === C.textHash(a7), JSON.stringify(a7));
  const editor = fs.readFileSync(path.join(ROOT, "src/app/(admin)/inventory/product-editor.tsx"), "utf8");
  ok("stale: the editor keeps the stamps when it saves a translation", /\.\.\.\(trAll\[otherLang\] \?\? \{\}\),\s*title: other\.title/.test(editor));
}

// ---- 13. the automatic sweep (src/lib/translation-sweep.ts) ----------------------------
{
  const NOW = new Date("2026-12-12T10:00:00Z");
  const rig = (config, over = {}) => {
    const t = store();
    t.products.push(P(ID(7), "Gold Ring"), P(ID(8), "Leather Belt"), P(ID(9), "Wool Hat"), { ...P("aaaaaaaa-0000-4000-8000-000000000000", "Cotton Tee") }, P("bbbbbbbb-0000-4000-8000-000000000000", "Linen Dress"), P("cccccccc-0000-4000-8000-000000000000", "Silk Tie"));
    const rows = { [S.CONFIG_ROW]: config, [S.STATUS_ROW]: over.status ?? null };
    const audits = [];
    const calls = [];
    const deps = {
      sb: db(t),
      translate: over.translate ?? fakeTranslate(calls),
      aiEnabled: async () => over.ai ?? true,
      readRow: async (id) => structuredClone(rows[id] ?? null),
      writeRow: async (id, d) => { rows[id] = structuredClone(d); },
      audit: async (e) => { audits.push(e); },
      now: () => over.now ?? NOW,
    };
    return { t, rows, audits, calls, deps };
  };
  {
    const x = rig(null);
    const run = await S.runSweep(x.deps);
    ok("sweep: OFF by default: nothing translated, nothing written", !run.ran && run.reason === "off" && !x.calls.length && x.rows[S.STATUS_ROW] === null);
    ok("sweep: default cap 50, OFF", S.cleanConfig(null).enabled === false && S.cleanConfig(null).daily_cap === 50);
  }
  {
    const x = rig({ enabled: true, daily_cap: 50 });
    const before = JSON.stringify(x.t.products[1].translations);
    const run = await S.runSweep(x.deps);
    const okIds = run.results.filter((r) => r.status === "ok").map((r) => r.id);
    ok("sweep: ON: at most 5 per run", run.ran && run.results.length === 5 && x.calls.length === 5, run.results.map((r) => r.name).join());
    ok("sweep: never touches an existing translation", JSON.stringify(x.t.products[1].translations) === before && !okIds.includes(ID(2)));
    ok("sweep: never translates a flagged product", !run.results.some((r) => r.id === ID(3)));
    ok("sweep: each write recorded in admin_audit", x.audits.length === okIds.length && x.audits.every((a) => a.action === "translations.auto_translate" && a.after_data?.ai_hash));
    ok("sweep: today's counts and the last run are saved", x.rows[S.STATUS_ROW].translated === 5 && x.rows[S.STATUS_ROW].attempts === 5 && x.rows[S.STATUS_ROW].last_run_at === NOW.toISOString());
  }
  {
    const x = rig({ enabled: true, daily_cap: 2 });
    const r1 = await S.runSweep(x.deps);
    const r2 = await S.runSweep(x.deps);
    ok("sweep: the daily cap stops it", r1.results.length === 2 && x.calls.length === 2 && r2.reason === "cap_reached");
    const r3 = await S.runSweep({ ...x.deps, now: () => new Date("2026-12-13T10:00:00Z") });
    ok("sweep: a new day (Cairo) starts at zero", r3.ran && r3.results.length === 2 && x.calls.length === 4);
  }
  {
    let n = 0;
    const flaky = async (input) => (n++ === 0 ? null : { title: `عنوان ${input.title}`, description: "وصف", seoTitle: "", seoDescription: "" });
    const x = rig({ enabled: true, daily_cap: 50 }, { translate: flaky });
    const r1 = await S.runSweep(x.deps);
    const failedId = r1.results.find((r) => r.status === "failed")?.id;
    ok("sweep: a failure is recorded, not thrown", Boolean(failedId) && x.rows[S.STATUS_ROW].last_error?.includes("no_answer"));
    const r2 = await S.runSweep({ ...x.deps, now: () => new Date(NOW.getTime() + 5 * 60_000) });
    ok("sweep: a failed item waits before the next try", !r2.results.some((r) => r.id === failedId));
    const r3 = await S.runSweep({ ...x.deps, now: () => new Date(NOW.getTime() + S.RETRY_AFTER_MS + 60_000) });
    ok("sweep: …and is tried again later, and saved", r3.results.some((r) => r.id === failedId && r.status === "ok"));
  }
  {
    const x = rig({ enabled: true, daily_cap: 50 }, { translate: async () => { throw new Error("boom"); } });
    let threw = false;
    try { await S.runSweep(x.deps); } catch { threw = true; }
    ok("sweep: a translator that throws never makes the sweep throw", !threw && /boom/.test(x.rows[S.STATUS_ROW].last_error ?? ""));
    const y = rig({ enabled: true, daily_cap: 50 }, { ai: false });
    const ry = await S.runSweep(y.deps);
    ok("sweep: AI off: no calls, says why", ry.reason === "ai_off" && !y.calls.length && y.rows[S.STATUS_ROW].last_error === "ai_off");
    const z = rig({ enabled: true, daily_cap: 50 });
    z.deps.sb = { from: () => { throw new Error("db down"); }, rpc: async () => ({ data: null, error: null }) };
    const rz = await S.runSweep(z.deps);
    ok("sweep: a database failure never throws either", rz.reason === "error" && /db down/.test(z.rows[S.STATUS_ROW].last_error ?? ""));
  }
  const inst = fs.readFileSync(path.join(ROOT, "src/instrumentation.ts"), "utf8");
  const route = fs.readFileSync(path.join(ROOT, "src/app/api/translations/dispatch/route.ts"), "utf8");
  ok("sweep: ticks every 5 minutes, with its own key", /every\("\/api\/translations\/dispatch", key, 90_000, 5 \* 60_000\)/.test(inst) && /TRANSLATE_DISPATCH_KEY = key/.test(inst));
  ok("sweep: the route answers 404 without the key", /timingSafeEqual/.test(route) && /status: 404/.test(route));
  ok("sweep: settings are keys of the store_settings default row (single_row)", S.CONFIG_ROW === "translation_sweep" && S.STATUS_ROW === "translation_sweep_status");
}

// ---- 14. money in the Liquid storefront (src/lib/money-format.ts) -------------------------
{
  const old = (v) => { const n = Number(v); return Number.isFinite(n) ? (n / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : "0.00"; };
  const same = [0, 5, 99900, 123456, 1234567890, -500, "2500", null].every((v) => M.formatMoney(v, "EGP", "en") === `EGP ${old(v)}` && M.formatAmount(v, "en") === old(v));
  ok("money: English is exactly as before", same && M.formatMoney(123400, "EGP") === "EGP 1,234.00");
  ok("money: English without trailing zeros as before", M.formatMoney(123400, "EGP", "en", false) === "EGP 1234" && M.formatMoney(123450, "EGP", "en", false) === "EGP 1,234.50");
  for (const [minor, want] of [[899900, "8,999 ج.م"], [1500000, "15,000 ج.م"], [149983, "1,499.83 ج.م"], [123450, "1,234.50 ج.م"], [5, "0.05 ج.م"], [0, "0 ج.م"]])
    ok(`money: Arabic ${minor} -> ${want}`, M.formatMoney(minor, "EGP", "ar") === want && M.formatMoney(minor, "EGP", "ar", false) === want, M.formatMoney(minor, "EGP", "ar"));
  ok("money: Arabic amount alone: Western digits, no .00", M.formatAmount(899900, "ar") === "8,999" && M.formatAmount(149983, "ar") === "1,499.83" && !/[٠-٩]/.test(M.formatAmount(123456789, "ar")));
  // Whatever the theme or its JavaScript printed, an Arabic page shows one form.
  for (const [src, want] of [
    ["٨٬٩٩٩٫٠٠ EGP", "8,999 ج.م"],
    ["٨,٩٩٩,٠٠ EGP", "8,999 ج.م"],
    ["EGP 8,999.00", "8,999 ج.م"],
    ["8,999.00 ج.م", "8,999 ج.م"],
    ["Save EGP 1,000.00", "Save 1,000 ج.م"],
    ["1,499.83 EGP per month for 6 months", "1,499.83 ج.م per month for 6 months"],
    ["LE 15000", "15,000 ج.م"],
    ["8.999,00 EGP", "8,999 ج.م"],
    ["12.5 EGP", "12.50 ج.م"],
    ["E£250", "250 ج.م"],
    ["Was EGP 10,000.00 now EGP 8,999.00", "Was 10,000 ج.م now 8,999 ج.م"],
    ["SALE 50%", "SALE 50%"],
    ["Order 12345", "Order 12345"],
    ["Ships in 3 days", "Ships in 3 days"],
    ["1,234 ج.م", "1,234 ج.م"],
  ])
    ok(`money: on the page ${JSON.stringify(src)} -> ${JSON.stringify(want)}`, M.arabicPriceText(src) === want, M.arabicPriceText(src));
  ok("money: the page rewrite is stable (running it twice changes nothing)", ["EGP 8,999.00", "٨٬٩٩٩٫٠٠ EGP", "1,499.83 EGP"].every((x) => M.arabicPriceText(M.arabicPriceText(x)) === M.arabicPriceText(x)));
  // It is embedded in the page script as source, so it must stand alone.
  const fnSrc = M.arabicPriceText.toString();
  const alone = new Function(`return (${fnSrc});`)();
  ok("money: the page copy of the rewrite works on its own", alone("EGP 8,999.00") === "8,999 ج.م");
  ok("money: theme money_format per language", M.moneyFormatString("EGP", "en") === "EGP {{amount}}" && M.moneyFormatString("EGP", "ar") === "{{amount}} ج.م");
  const lr = fs.readFileSync(path.join(ROOT, "src/lib/liquid-render.ts"), "utf8");
  ok("money: the Liquid filters use it with the shopper's locale", /const money = \(v: unknown\) => formatMoney\(v, currency, moneyLocale\)/.test(lr) && /money_without_trailing_zeros: \(v\) => formatMoney\(v, currency, moneyLocale, false\)/.test(lr));
  ok("money: money_without_currency is the same amount", /money_without_currency: amount,/.test(lr) && /const amount = \(v: unknown\): string => formatAmount\(v, moneyLocale\)/.test(lr));
  ok("money: Shopify.formatMoney in Arabic drops .00 (English unchanged)", /locale === "ar" \? `function\(c\)\{var n=Math\.round\(Number\(c\)\|\|0\),d=n%100===0\?0:2;/.test(lr) && /`function\(c\)\{return \(Number\(c\)\/100\)\.toFixed\(2\);\}`/.test(lr));
  const h = fs.readFileSync(path.join(ROOT, "src/lib/storefront-handler.ts"), "utf8");
  ok("money: Arabic pages rewrite prices with arabicPriceText, also on pages without translation", /const PRICE_FN = arabicPriceText\.toString\(\)/.test(h) && /var PF=\(\$\{PRICE_FN\}\);/.test(h) && h.indexOf("function start(){prices(document.body)") > 0);
  ok("money: prices are fixed again when the theme changes them (variant switch)", /characterData:true/.test(h) && /prices\(m\.target\)/.test(h) && /\[\]\.forEach\.call\(m\.addedNodes,function\(x\)\{prices\(x\)/.test(h));
  ok("money: 'You may also like' prices follow the same Arabic form", /d = ar && Math\.round\(n\) % 100 === 0 \? 0 : 2, v = \(n \/ 100\)\.toLocaleString\("en-US"/.test(h));
}

// ---- 16. prices on the TSX store pages (fix/lang-switch) ---------------------------------
{
  const read = (f) => fs.readFileSync(path.join(ROOT, f), "utf8");
  const i18n = read("src/lib/i18n.tsx");
  ok("store prices: storeEgp is formatMoney in Arabic and the old egp() in English", /export function storeEgp\(amount: number, lang: Lang = "ar"\) \{\s*return lang === "ar" \? formatMoney\(Math\.round\(Number\(amount \|\| 0\) \* 100\), "EGP", "ar"\) : egp\(amount, lang\);/.test(i18n));
  ok("store prices: egp() itself is unchanged (the dashboard and English use it)", /export function egp\(amount: number, lang: Lang = "ar"\) \{\s*return new Intl\.NumberFormat\(lang === "ar" \? "ar-EG" : "en-EG", \{\s*style: "currency",\s*currency: "EGP",\s*maximumFractionDigits: 0,\s*\}\)\.format\(amount\);/.test(i18n));
  // What storeEgp gives in Arabic, for the amounts the store shows (pounds in, as the pages pass them).
  for (const [pounds, want] of [[8999, "8,999 ج.م"], [15000, "15,000 ج.م"], [1499.83, "1,499.83 ج.م"], [0, "0 ج.م"]])
    ok(`store prices: Arabic ${pounds} -> ${want}`, M.formatMoney(Math.round(pounds * 100), "EGP", "ar") === want);
  const storeFiles = [
    "src/app/store/account/account-app.tsx",
    "src/app/store/live/[id]/watch.tsx",
    "src/app/store/order/[number]/order-client.tsx",
    "src/app/store/page.tsx",
    "src/app/store/product/[id]/page.tsx",
    "src/app/store/reels/reels.tsx",
    "src/app/store/returns/request-form.tsx",
    "src/app/store/store-chrome.tsx",
  ];
  for (const f of storeFiles) {
    const src = read(f);
    ok(`store prices: ${f.replace("src/app/store/", "")} uses storeEgp, not egp`, /storeEgp\(/.test(src) && !/(^|[^A-Za-z])egp\(/.test(src));
  }
  const co = read("src/app/store/checkout/checkout-client.tsx");
  ok("store prices: checkout Arabic goes through formatMoney", /if \(ar\) return formatMoney\(Math\.round\(Number\(n \|\| 0\) \* 100\), "EGP", "ar"\);/.test(co));
  ok("store prices: checkout English is E£ with 2 decimals as before", /new Intl\.NumberFormat\("en-US", \{\s*minimumFractionDigits: 2,\s*maximumFractionDigits: 2,\s*\}\)\.format\(n\);\s*return `E£\$\{v\}`;/.test(co));
  ok("store prices: checkout's separate EGP label shows in English only", (co.match(/\{!ar && <span className="text-\[1[23]px\] text-\[var\(--co-muted\)\]">EGP<\/span>\}/g) || []).length === 3 && !/[^&] <span className="text-\[1[23]px\] text-\[var\(--co-muted\)\]">EGP<\/span>/.test(co.replace(/\{!ar && <span[^}]*EGP<\/span>\}/g, "")));
  ok("store prices: no store page formats money with ar-EG digits any more", ![...storeFiles, "src/app/store/checkout/checkout-client.tsx"].some((f) => /NumberFormat\(ar \? "ar-EG"[^)]*\{\s*minimumFractionDigits: 2/.test(read(f))));
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
