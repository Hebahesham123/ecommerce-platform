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

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
