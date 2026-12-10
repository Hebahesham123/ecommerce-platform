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
const out = path.join(tmp, "ai-copy-rules.mjs");
fs.writeFileSync(
  out,
  ts.transpileModule(fs.readFileSync(path.join(ROOT, "src/lib/ai-copy-rules.ts"), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  }).outputText,
);
const R = await import(pathToFileURL(out).href);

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
const backfill = fs.readFileSync(path.join(ROOT, "scripts/translate-products.mjs"), "utf8");
ok("backfill: earlier translations get missing SEO via fillSeo", /seoTodo\.push/.test(backfill) && /fillSeo\(\{ title: t\.title/.test(backfill));
ok("backfill: collections do not ask for SEO", /description: c\.description \?\? "", fillSeo: false/.test(backfill));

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
ok("backfill: --include-flagged, and flagged products skipped without it",
   /flag\("include-flagged"\)/.test(backfill) && /if \(!INCLUDE_FLAGGED\) continue;/.test(backfill));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
