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

/**
 * Arabic that reads like it was written in Arabic. The idioms say what the
 * phrase means and what NOT to write, but give no Arabic wording to copy: a
 * test translated "crooked twist" with the rule's own sample phrase.
 */
export const NATURAL_ARABIC_RULE =
  `Arabic is natural marketing copy in Modern Standard Arabic with short, clear sentences, written the way an Arabic copywriter ` +
  `would describe this product, not a word-for-word translation. Carry the meaning of English fashion phrases, not each word: ` +
  `"crooked twist" means a twisted, asymmetric design, never "لمسة مائلة"; "bigger proportions" means a bigger size or fuller shape, ` +
  `never "تناسبات أكبر". If a phrase has no natural Arabic equivalent, say plainly what it looks like.`;

/** Fashion terms with one right Arabic word: these ARE meant to be used as written. */
export const FASHION_GLOSSARY: { en: string; ar: string }[] = [
  { en: "upper (of a shoe)", ar: "الجزء العلوي من الحذاء" },
  { en: "outsole", ar: "النعل الخارجي" },
  { en: "colourway / colorway", ar: "تدرج الألوان (or simply الألوان)" },
];
export const GLOSSARY_RULE =
  `Use these Arabic terms by meaning: ` + FASHION_GLOSSARY.map((g) => `"${g.en}" = ${g.ar}`).join("; ") + `.`;

/** The examples above show the idea; they are not text for this product. */
export const NO_COPIED_EXAMPLES_RULE =
  `The examples in these rules only illustrate the rule. Never copy an example's wording or its product names into the output ` +
  `unless the source itself says the same thing; write your own phrasing for this product. (The glossary terms are not examples: use them.)`;

/** Every "• " feature on a line of its own, whatever the source did. */
export const FEATURE_LINES_RULE =
  `Every feature that starts with "• " goes on its own line, starting with "• ", even where the source runs several "• " items together in one paragraph.`;

/**
 * Store interface text in Arabic (buttons, labels, short messages): it speaks
 * to every shopper, so it is gender-neutral. A masculine command ("أضف إلى
 * السلة") addresses men only; the verbal noun ("إضافة إلى السلة") addresses
 * nobody in particular, which is what a button should do.
 */
export const ARABIC_UI_NEUTRAL_RULE =
  `Arabic interface text is gender-neutral. Buttons, labels and menu items use the verbal noun (مصدر) or a noun, never a ` +
  `masculine or feminine command: "Add to cart" = "إضافة إلى السلة" (not "أضف إلى السلة"), "Checkout" = "إتمام الشراء", ` +
  `"Enter" = "دخول", "Subscribe" = "اشتراك", "Shop now" = "تسوق الآن" is a command, write "التسوق الآن". Sentences addressed ` +
  `to the shopper use neutral wording (a passive, a noun phrase, or "يمكنك" style only when unavoidable), never a gendered "أنتَ/أنتِ" form.`;

/**
 * Masculine commands that open Arabic button text. An AI answer for a short
 * interface string that starts with one is not gender-neutral and is rejected
 * (a person may still write one by hand: their choice is never overruled).
 */
export const ARABIC_MASCULINE_IMPERATIVES = [
  "أضف", "اضف", "أضِف", "اشتر", "اشترِ", "اشتري", "ادخل", "أدخل", "اشترك", "تسوق", "تسوّق", "اختر", "ابحث", "اكتب",
  "سجل", "سجّل", "تابع", "اضغط", "انقر", "أكمل", "اكمل", "ارجع", "احفظ", "اعرض", "شاهد", "تصفح", "تصفّح", "اطلب", "استمر",
  "أرسل", "ارسل", "حدد", "حدّد", "اقرأ", "اكتشف", "جرب", "جرّب", "احصل", "ادفع", "اتصل", "أغلق", "اغلق",
  "استخدم", "إستخدم", "أنفق", "انفق", "وفّر", "وفر", "ابدأ", "ابدا", "إبدأ", "امزج", "طابق", "اطلبه", "اطلبها",
  "أدخِل", "ادخِل", "إدخل",
  // Not «تواصل»: «تواصل معنا» is read as the verbal noun (a heading), on purpose.
];

/**
 * Feminine commands that are not simply a masculine one + ي (a hamza or a
 * long vowel changes, or a pronoun follows), and a few common regular ones
 * kept here so they are caught even where the + ي rule is not applied.
 */
export const ARABIC_FEMININE_IMPERATIVES = [
  "أضيفي", "اضيفي", "أضيفيه", "اختاري", "تسوّقي", "تسوقي", "اشتري", "ابدئي", "ابدأي", "إبدئي", "اطلبيه", "اطلبيها",
  "استخدمي", "أنفقي", "انفقي", "وفّري", "وفري", "امزجي", "طابقي", "أدخلي", "ادخلي", "أدخِلي", "ادخِلي",
  "سجّلي", "ارجعي", "اقرئي", "جرّبي", "احصلي", "ادفعي", "اتصلي", "أكملي", "اكملي", "تابعي", "اكتشفي", "شاهدي",
];

/**
 * A word that is a gendered command: a masculine one from the list, a
 * feminine one from its list, or a masculine one + ي (the regular feminine).
 */
export function isArabicGenderedImperative(word: string): boolean {
  const w = String(word ?? "");
  if (!w) return false;
  return (
    ARABIC_MASCULINE_IMPERATIVES.includes(w) ||
    ARABIC_FEMININE_IMPERATIVES.includes(w) ||
    (w.endsWith("ي") && ARABIC_MASCULINE_IMPERATIVES.includes(w.slice(0, -1)))
  );
}

/** Short Arabic interface text that opens with a gendered (masculine or feminine) command. */
export function arabicGenderedCommand(text: string): boolean {
  const words = String(text ?? "").replace(/<[^>]*>|\{\{[^}]*\}\}/g, " ").trim().split(/\s+/).filter(Boolean);
  if (!words.length || words.length > 6) return false;
  const first = words[0].replace(/^[«"'(]+|[»"'):!.؟?،,]+$/g, "");
  return isArabicGenderedImperative(first);
}

/**
 * Long Arabic text (a policy paragraph, a list) with a sentence or list item
 * that opens with a gendered command (isArabicGenderedImperative). arabicGenderedCommand only looks at
 * short interface strings; this looks at every sentence.
 */
export function arabicGenderedSentence(text: string): boolean {
  const plain = String(text ?? "")
    .replace(/<\s*(br|\/p|\/li|\/h[1-6]|\/div|\/blockquote|\/td|\/th)\b[^>]*>/gi, "\n")
    .replace(/<[^>]*>|\{\{[^}]*\}\}/g, " ");
  // A spaced dash also starts a new clause: "… في المخزون - اطلبه قريبًا!".
  return plain.split(/[\n.!؟?:؛]+|\s[-–—]\s/).some((sentence) => {
    const first = (sentence.trim().split(/\s+/)[0] ?? "").replace(/^[«"'(\-–—•]+|[»"'):!.؟?،,]+$/g, "");
    if (!first) return false;
    return isArabicGenderedImperative(first);
  });
}

/** The writing rules for short interface strings in one language. */
export function uiRulesFor(locale: string): string[] {
  const base = locale.toLowerCase().split("-")[0];
  if (base === "ar") return [ARABIC_UI_NEUTRAL_RULE, NATURAL_ARABIC_RULE];
  return [`Buttons and actions are short commands in the imperative (e.g. "Add to cart" is an instruction to the shopper).`];
}

/** The rules every Arabic-writing prompt carries, as one "- " line each. */
export function arabicCopyRules(): string {
  return [NO_ADDED_CLAIMS_RULE, NATURAL_ARABIC_RULE, GLOSSARY_RULE, BRAND_RULE, NO_COPIED_EXAMPLES_RULE, FEATURE_LINES_RULE]
    .map((r) => `- ${r}\n`)
    .join("");
}

/** The rules for a copy written in `lang` ("both" = Arabic and English). */
export function copyRulesFor(lang: "ar" | "en" | "both"): string {
  return lang === "en"
    ? [NO_ADDED_CLAIMS_RULE, NO_COPIED_EXAMPLES_RULE, FEATURE_LINES_RULE].map((r) => `- ${r}\n`).join("")
    : arabicCopyRules();
}

// ---- Layout: "• " features one per line --------------------------------------
/**
 * Splits "• " items that sit inline in a paragraph onto lines of their own:
 * "Soft leather. • Gold zip • Inner pocket" becomes "Soft leather.\n• Gold zip\n• Inner pocket".
 * Run on the source before the model sees it and on the model's answer after.
 */
export function featureLines(text: string): string {
  if (!text.includes("•")) return text;
  const out: string[] = [];
  for (const line of text.replace(/\r\n/g, "\n").split("\n")) {
    if (!line.includes("•")) {
      out.push(line);
      continue;
    }
    const [lead, ...items] = line.split("•");
    if (lead.trim()) out.push(lead.trimEnd());
    for (const it of items) if (it.trim()) out.push(`• ${it.trim()}`);
  }
  return out.join("\n");
}

// ---- SEO: filled when the source has none ------------------------------------
export const SEO_TITLE_MAX = 60;
export const SEO_DESCRIPTION_MIN = 140;
export const SEO_DESCRIPTION_MAX = 160;

/** Cut at a word boundary, never mid-word, with no trailing punctuation. */
function cutAtWord(s: string, max: number): string {
  const v = s.replace(/\s+/g, " ").trim();
  if (v.length <= max) return v;
  const cut = v.slice(0, max + 1);
  const at = cut.lastIndexOf(" ");
  // Mid-word only when there is no space at all to cut at.
  return (at > 0 ? cut.slice(0, at) : v.slice(0, max)).replace(/[\s,.;:،؛\-–]+$/u, "");
}

/**
 * The search title and snippet for a translated product: the model's own when
 * it wrote them (cut to length), else built from the translated title and
 * description - so a product whose source had no SEO text still gets them.
 */
export function fillSeo(c: { title: string; description: string; seoTitle: string; seoDescription: string }): {
  seoTitle: string;
  seoDescription: string;
} {
  // Paragraphs as they are, features joined into a list: "…اليومي. سحاب ذهبي، جيب داخلي".
  const comma = /[؀-ۿ]/.test(c.description) ? "، " : ", ";
  const lines = c.description.split("\n").map((l) => l.trim()).filter(Boolean);
  const prose = lines.filter((l) => !l.startsWith("•")).join(" ");
  const features = lines.filter((l) => l.startsWith("•")).map((l) => l.replace(/^•\s*/, "")).join(comma);
  const plain = [prose, features].filter(Boolean).join(" ");
  const seoTitle = cutAtWord(c.seoTitle || c.title, SEO_TITLE_MAX);
  let seoDescription = c.seoDescription.trim();
  if (!seoDescription) seoDescription = plain || c.title;
  // Too short from the model: top it up from the description rather than leave a stub.
  if (seoDescription.length < SEO_DESCRIPTION_MIN && plain && !plain.startsWith(seoDescription))
    seoDescription = `${seoDescription} ${plain}`;
  return { seoTitle, seoDescription: cutAtWord(seoDescription, SEO_DESCRIPTION_MAX) };
}

// ---- Source quality: text that should be fixed before it is translated --------
/**
 * Template leftovers and contradictions in a product's own text, each with the
 * reason, for the backfill's report. [] when the text looks clean.
 */
export function sourceProblems(text: string): string[] {
  const t = text ?? "";
  const out: string[] = [];
  const bracket = t.match(/\[[^\]\n]{0,60}\]/);
  if (bracket) out.push(`square brackets ${bracket[0]}`);
  if (/\bshopify\b/i.test(t)) out.push(`the word "Shopify"`);
  if (/\blorem\b/i.test(t)) out.push(`placeholder "lorem"`);
  if (/\bTBD\b/i.test(t)) out.push(`placeholder "TBD"`);
  if (/(^|[^\p{L}\p{N}])xx(?![\p{L}\p{N}]|-?\s*large)/iu.test(t)) out.push(`placeholder "xx"`);
  const ml = new Set(
    [...t.matchAll(/(\d+(?:[.,]\d+)?)\s*(?:ml|مل)(?![\p{L}])/giu)].map((m) => Number(m[1].replace(",", "."))),
  );
  if (ml.size > 1) out.push(`different ml values (${[...ml].join(" ml, ")} ml)`);
  return out;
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
