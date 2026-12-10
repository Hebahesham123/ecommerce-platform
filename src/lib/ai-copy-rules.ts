/**
 * The writing rules shared by the product-copy prompts (ai-content.ts), kept
 * pure so scripts/check-translation-prompt.mjs can test them without a server.
 *
 * The rules came from real output: "Comes With Box" came back as "يأتي مع
 * العلبة الأصلية" (a claim the merchant never made), and English fashion
 * phrases came back word for word ("crooked twist" as "لمسة مائلة").
 */

/** How brand names are written in Arabic copy, in every prompt that writes Arabic. */
export const BRAND_RULE =
  `In Arabic text, write brand names, product-line names and model names in Latin letters exactly as the brand writes them ` +
  `(for example "عطر Chanel Coco Mademoiselle" or "حقيبة Michael Kors Jet Set"), never transliterated into Arabic letters. ` +
  `Sizes, volumes and numbers stay as given (100 ml, 36, 2 قطعة).`;

/** Nothing the source does not say: the store answers for every claim on the page. */
export const NO_ADDED_CLAIMS_RULE =
  `Never add a claim the source does not make. No "original", "authentic", "genuine", "أصلي", "أصلية", "الأصلية" or "100%" ` +
  `unless the source says it, and no material, warranty, guarantee or country of origin ("made in", "imported") unless the source says it. ` +
  `Describe only what is written: "Comes With Box" is "يأتي مع العلبة", never "يأتي مع العلبة الأصلية".`;

/** Arabic that reads like it was written in Arabic. */
export const NATURAL_ARABIC_RULE =
  `Arabic is natural marketing copy in Modern Standard Arabic with short, clear sentences, written the way an Arabic copywriter ` +
  `would describe this product, not a word-for-word translation. Carry the meaning of English fashion phrases, not each word: ` +
  `"crooked twist" is a twisted, asymmetric design (تصميم ملتوٍ غير متماثل), never "لمسة مائلة"; "bigger proportions" is ` +
  `a bigger size or fuller shape (حجم أكبر), never "تناسبات أكبر". If a phrase has no natural Arabic equivalent, say plainly what it looks like.`;

/** The rules every Arabic-writing prompt carries, as one "- " line each. */
export function arabicCopyRules(): string {
  return [NO_ADDED_CLAIMS_RULE, NATURAL_ARABIC_RULE, BRAND_RULE].map((r) => `- ${r}\n`).join("");
}

/** The rules for a copy written in `lang` ("both" = Arabic and English). */
export function copyRulesFor(lang: "ar" | "en" | "both"): string {
  return lang === "en" ? `- ${NO_ADDED_CLAIMS_RULE}\n` : arabicCopyRules();
}

// ---- After the model: catch a claim it added anyway ---------------------------
// Each kind of claim, in both languages, so an English source can vouch for an
// Arabic output and the other way round. Gold and silver are left out: they are
// colours as often as materials.
const CLAIMS: { kind: string; re: RegExp }[] = [
  { kind: "authenticity", re: /\b(original|authentic|genuine)\b|(^|[^\p{L}])(ال)?(أصلي|أصلية|أصلى)(?!\p{L})/iu },
  { kind: "warranty", re: /\b(warrant(y|ies|ed)|guarantee[ds]?)\b|ضمان|مضمون/iu },
  { kind: "origin", re: /\b(made in|imported)\b|صنع في|مصنوع في|مستورد/iu },
  { kind: "material", re: /\b(leather|cotton|silk|wool|cashmere|linen|suede|stainless steel)\b|جلد|قطن|حرير|صوف|كشمير|كتان|شمواه|ستانلس/iu },
];

/** The kinds of claim `output` makes that `source` does not: [] when it adds none. */
export function addedClaims(source: string, output: string): string[] {
  return CLAIMS.filter((c) => c.re.test(output) && !c.re.test(source)).map((c) => c.kind);
}
