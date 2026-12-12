import "server-only";
import { aiComplete } from "@/lib/ai";
import {
  addedClaims,
  copyRulesFor,
  featureLines,
  fillSeo,
  SEO_DESCRIPTION_MAX,
  SEO_DESCRIPTION_MIN,
  SEO_TITLE_MAX,
} from "@/lib/ai-copy-rules";

/**
 * AI SEO + copy generation for the admin editors.
 *
 * Every function returns null when AI is off or on any error, so a "Generate"
 * button simply does nothing (and shows a hint) rather than failing. Output
 * follows the admin's current language.
 */

export type ContentKind = "product" | "collection" | "blog" | "page";

type MetaInput = {
  kind: ContentKind;
  title?: string;
  context?: string;
  lang: "ar" | "en";
};

type CopyInput = MetaInput & {
  /** Extra guidance for what to write (e.g. "a 1–2 sentence excerpt"). */
  instructions?: string;
};

const KIND_LABEL: Record<ContentKind, string> = {
  product: "product",
  collection: "collection",
  blog: "blog article",
  page: "store page",
};

function langName(lang: "ar" | "en"): string {
  return lang === "ar" ? "Arabic" : "English";
}

function clip(s: string | undefined, max: number): string {
  const v = (s ?? "").trim();
  return v.length > max ? `${v.slice(0, max)}…` : v;
}

/**
 * A search-engine title (~60 chars) and meta description (~155 chars) for the
 * given item, in the admin's language. Returns null when AI is unavailable.
 */
export async function generateSeoMeta(
  input: MetaInput,
): Promise<{ title: string; description: string } | null> {
  const prompt =
    `Write SEO metadata for a ${KIND_LABEL[input.kind]} in an online store.\n` +
    `Write it in ${langName(input.lang)}.\n` +
    (input.title ? `Name/title: ${clip(input.title, 200)}\n` : "") +
    (input.context ? `Context: ${clip(input.context, 1500)}\n` : "") +
    `\nReturn JSON exactly like {"title":"…","description":"…"} where "title" is ` +
    `a compelling page title (about 60 characters) and "description" is a meta ` +
    `description (about 155 characters). No quotes around the whole object's values beyond JSON.`;
  const out = await aiComplete({
    system: "You are an SEO copywriter. Output only the requested JSON.",
    prompt,
    json: true,
    maxTokens: 400,
  });
  if (!out) return null;
  try {
    const parsed = JSON.parse(out) as { title?: unknown; description?: unknown };
    const title = typeof parsed.title === "string" ? parsed.title.trim() : "";
    const description = typeof parsed.description === "string" ? parsed.description.trim() : "";
    if (!title && !description) return null;
    return { title, description };
  } catch {
    return null;
  }
}

/**
 * A block of marketing copy (product/collection description, blog excerpt, …)
 * in the admin's language. Returns null when AI is unavailable.
 */
export async function generateCopy(input: CopyInput): Promise<string | null> {
  const prompt =
    `Write ${input.instructions ? input.instructions : `an engaging ${KIND_LABEL[input.kind]} description`} ` +
    `for an online store.\n` +
    `Write it in ${langName(input.lang)}.\n` +
    (input.title ? `Name/title: ${clip(input.title, 200)}\n` : "") +
    (input.context ? `Context: ${clip(input.context, 1500)}\n` : "") +
    `\nReturn only the text itself — no title, no labels, no markdown fences.`;
  const out = await aiComplete({
    system: "You are a concise, persuasive e-commerce copywriter.",
    prompt,
    maxTokens: 700,
  });
  return out ? out.trim() : null;
}

// ---- Product copy: description + SEO title + meta description -----------------
export type ProductCopyInput = {
  name: string;
  vendor?: string | null;
  productType?: string | null;
  category?: string | null;
  tags?: string[];
  /** Selling price and compare-at, in EGP. */
  price?: number | null;
  compareAt?: number | null;
  /** "Size: S, M, L" / "Colour: Black, Beige" */
  options?: string[];
  /** Public https photo URLs; the model looks at them. */
  images?: string[];
  /** "both" = an Arabic set and an English set, written in one call, returned apart. */
  lang: "ar" | "en" | "both";
  storeName?: string;
  /** Per AI call (default 90 s for "both", the provider's default otherwise). */
  timeoutMs?: number;
  /**
   * Ask again without the photos when the call with them fails (default true).
   * Products → Translations turns it off so one request makes at most two
   * calls (the claim-guard retry) and stays inside the proxy's timeout.
   */
  imageFallback?: boolean;
};

export type ProductCopy = { description: string; seoTitle: string; seoDescription: string };

/** One language's copy, with the product name as shoppers in that language read it. */
export type LocalizedProductCopy = ProductCopy & { title: string };

/** What lang "both" returns: each language on its own, for the editor's two tabs. */
export type BilingualProductCopy = { ar: LocalizedProductCopy; en: LocalizedProductCopy };

/**
 * A product's description and its search snippet, in one call, written the way
 * product pages rank: the first sentence says what the product is (brand, type,
 * colour), the words shoppers search for appear naturally, and nothing is
 * invented. The model may only state what it is told or what the photos
 * clearly show, so a merchant never publishes a material or a size that is not
 * true. Retried without the photos if the provider cannot read them.
 *
 * lang "both" writes the two languages in the same call - so they say the
 * same thing - but as separate fields: { ar: {...}, en: {...} }, each with its
 * own product name, description and search snippet, for the storefront to
 * show one or the other (products.translations, 0088).
 */
export async function generateProductCopy(input: ProductCopyInput & { lang: "both" }): Promise<BilingualProductCopy | null>;
export async function generateProductCopy(input: ProductCopyInput & { lang: "ar" | "en" }): Promise<ProductCopy | null>;
export async function generateProductCopy(input: ProductCopyInput): Promise<ProductCopy | BilingualProductCopy | null>;
export async function generateProductCopy(input: ProductCopyInput): Promise<ProductCopy | BilingualProductCopy | null> {
  const facts = [
    `Product name: ${clip(input.name, 200)}`,
    input.vendor ? `Brand / vendor: ${clip(input.vendor, 100)}` : "",
    input.productType ? `Product type: ${clip(input.productType, 100)}` : "",
    input.category ? `Category: ${clip(input.category, 100)}` : "",
    input.tags?.length ? `Tags: ${clip(input.tags.join(", "), 300)}` : "",
    input.price != null ? `Price: ${input.price} EGP` : "",
    input.compareAt != null && input.price != null && input.compareAt > input.price
      ? `Was: ${input.compareAt} EGP (on sale)`
      : "",
    input.options?.length ? `Options: ${clip(input.options.join("; "), 300)}` : "",
  ].filter(Boolean);

  const store = input.storeName?.trim() || "our store";
  const both = input.lang === "both";
  const langRule = both
    ? `Write TWO complete, separate sets: one in Arabic (Modern Standard Arabic that reads naturally to shoppers in Egypt, ` +
      `written for them rather than translated word for word) and one in English. Both say the same things - neither adds a fact the other leaves out. ` +
      `Each set has its own "title": the product's name as a shopper in that language would read it ` +
      `(the English one is the product name with obvious misspellings fixed; the Arabic one describes the same product in Arabic around the brand name).`
    : `Write everything in ${langName(input.lang as "ar" | "en")}.`;

  const shape = both
    ? `{"ar":{"title":"…","description":"…","seoTitle":"…","seoDescription":"…"},"en":{"title":"…","description":"…","seoTitle":"…","seoDescription":"…"}}`
    : `{"description":"…","seoTitle":"…","seoDescription":"…"}`;

  const prompt =
    `Write the product page copy for an online fashion and beauty store in Egypt (${store}).\n\n` +
    `FACTS (the only things you know besides the photos):\n${facts.join("\n")}\n` +
    (input.images?.length ? `\nThe attached photos show the product. Use what they clearly show (colour, shape, finish, hardware, style).\n` : "") +
    `\nRULES\n` +
    `- Never invent materials, measurements, origin, authenticity claims, warranties or care instructions. If something is not in the facts or clearly visible, leave it out.\n` +
    `- Fix obvious misspellings of brand names (for example "Chanell" is "Chanel").\n` +
    `- Description: the first sentence says exactly what the product is - brand, product type and main colour. ` +
    `Then one or two short paragraphs on style and when to wear or use it, then 3 to 5 short key features, each on its own line starting with "• ". ` +
    `About 100-160 words per language. Use the words shoppers search for (brand, product type, colour, style, occasion) naturally, never stuffed. Plain text, no markdown, no emojis, no ALL CAPS.\n` +
    `- seoTitle: under 60 characters, in its own language: brand + product + key attribute. No store name unless it fits easily.\n` +
    `- seoDescription: 140-160 characters, in its own language, says what it is and why to buy it, ends with a short call to action.\n` +
    `- ${langRule}\n` +
    copyRulesFor(input.lang) +
    `\nReturn JSON exactly like ${shape}.`;

  const ask = (images: string[], note = "") =>
    aiComplete({
      system: "You are an e-commerce copywriter and SEO specialist. You only state facts you were given or can see. Output only the requested JSON.",
      prompt: prompt + note,
      json: true,
      // Two languages of copy, and Arabic costs more tokens per word.
      maxTokens: both ? 3600 : 1800,
      images,
      timeoutMs: input.timeoutMs ?? (both ? 90_000 : undefined),
    });

  let images = input.images?.length ? input.images : [];
  let out = images.length ? await ask(images) : null;
  if (!out && (input.imageFallback !== false || !images.length)) {
    images = [];
    out = await ask([]);
  }
  if (!out) return null;
  // A claim the facts do not make (an "original" box, a material) gets one
  // more try with the kind named; if it is still there, nothing is returned.
  const factText = facts.join("\n");
  const added = addedClaims(factText, out);
  if (added.length) {
    out = await ask(images, retryNote(added));
    if (!out || addedClaims(factText, out).length) return null;
  }
  try {
    const p = JSON.parse(out) as Record<string, unknown>;
    if (both) {
      const ar = readCopy(p.ar);
      const en = readCopy(p.en);
      if (!ar || !en) return null;
      return { ar, en };
    }
    const one = readCopy(p);
    if (!one) return null;
    return { description: one.description, seoTitle: one.seoTitle, seoDescription: one.seoDescription };
  } catch {
    return null;
  }
}

/** Appended to a prompt whose first answer added claims. */
function retryNote(kinds: string[]): string {
  return `\n\nYour previous answer added claims the source does not make (${kinds.join(", ")}). Write it again without them.`;
}

/** One language's fields off the model's JSON; null when there is nothing in it. */
function readCopy(v: unknown): LocalizedProductCopy | null {
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  const s = (x: unknown) => (typeof x === "string" ? x.trim() : "");
  // Every "• " feature on its own line, even when the model ran them together.
  const out = { title: s(o.title), description: featureLines(s(o.description)), seoTitle: s(o.seoTitle), seoDescription: s(o.seoDescription) };
  if (!out.description && !out.seoTitle && !out.title) return null;
  return out;
}

// ---- Translation: one language's copy into the other -------------------------
export type TranslateCopyInput = {
  from: "ar" | "en";
  to: "ar" | "en";
  /** Whatever of the four the merchant has; empty ones stay empty. */
  title?: string;
  description?: string;
  seoTitle?: string;
  seoDescription?: string;
  /** The brand, so it is kept as written even when the text misspells it. */
  vendor?: string | null;
  /**
   * Write the target's seoTitle / seoDescription from the translated title and
   * description when the source has none (default true). Collections, which
   * have no SEO fields here, pass false.
   */
  fillSeo?: boolean;
  /** Per AI call (default 60 s); the dashboard passes less to stay inside one request. */
  timeoutMs?: number;
};

/**
 * A product's copy, translated - for the editor's "Translate from the other
 * language" and the backfill script. The same facts in natural copy, not word
 * for word: the same "• " feature lines, no claim the source does not make
 * (ai-copy-rules.ts), brand names kept in Latin letters, every "• " feature
 * on its own line, and SEO fields written from the translation when the
 * source has none. Null when AI is off, nothing came back, or the answer
 * still added a claim after one retry.
 */
export async function translateProductCopy(input: TranslateCopyInput): Promise<LocalizedProductCopy | null> {
  if (input.from === input.to) return null;
  const withSeo = input.fillSeo !== false;
  const src = {
    title: clip(input.title, 255),
    // Inline "• " items split onto their own lines before the model sees them.
    description: featureLines(clip(input.description, 6000)),
    seoTitle: clip(input.seoTitle, 120),
    seoDescription: clip(input.seoDescription, 320),
  };
  if (!src.title && !src.description && !src.seoTitle && !src.seoDescription) return null;

  const prompt =
    `Translate this product's copy from ${langName(input.from)} to ${langName(input.to)} for an online fashion and beauty store in Egypt.\n\n` +
    (input.vendor ? `Brand: ${clip(input.vendor, 100)}\n` : "") +
    `SOURCE (JSON):\n${JSON.stringify(src)}\n\n` +
    `RULES\n` +
    `- Translate the meaning naturally${input.to === "ar" ? " (Modern Standard Arabic that reads naturally to shoppers in Egypt)" : ""}. Same facts: add nothing, drop nothing.\n` +
    `- Keep the layout: paragraphs stay paragraphs, and every line starting with "• " stays its own line starting with "• ".\n` +
    copyRulesFor(input.to) +
    `- seoTitle under ${SEO_TITLE_MAX} characters and seoDescription ${SEO_DESCRIPTION_MIN}-${SEO_DESCRIPTION_MAX} characters, in ${langName(input.to)}; shorten rather than cut a word in half.\n` +
    (withSeo
      ? `- If seoTitle or seoDescription is empty in the source, write it from your translated title and description (what it is, brand, key attribute; the description ends with a short call to action). ` +
        `Any other field that is empty in the source stays an empty string.\n`
      : `- A field that is empty in the source stays an empty string.\n`) +
    `- Plain text, no markdown.\n\n` +
    `Return JSON exactly like {"title":"…","description":"…","seoTitle":"…","seoDescription":"…"}.`;

  const ask = (note = "") =>
    aiComplete({
      system: "You are a professional e-commerce translator. Output only the requested JSON.",
      prompt: prompt + note,
      json: true,
      maxTokens: 2400,
      timeoutMs: input.timeoutMs ?? 60_000,
    });
  // The brand counts as source too: "Original Penguin" is a name, not a claim.
  const source = [input.vendor ?? "", src.title, src.description, src.seoTitle, src.seoDescription].join("\n");
  let out = await ask();
  if (!out) return null;
  // Same guard as generateProductCopy: one retry, then nothing rather than a claim.
  const added = addedClaims(source, out);
  if (added.length) {
    out = await ask(retryNote(added));
    if (!out || addedClaims(source, out).length) return null;
  }
  try {
    const t = readCopy(JSON.parse(out));
    if (!t) return null;
    // An empty source title / description stays empty, whatever the model did with it.
    const title = src.title ? t.title : "";
    const description = src.description ? t.description : "";
    if (!withSeo) {
      return { title, description, seoTitle: src.seoTitle ? t.seoTitle : "", seoDescription: src.seoDescription ? t.seoDescription : "" };
    }
    // SEO is never left empty when there is a translation to build it from,
    // and is cut to length at a word if the model ran long.
    const seo = title || description ? fillSeo({ title, description, seoTitle: t.seoTitle, seoDescription: t.seoDescription }) : { seoTitle: "", seoDescription: "" };
    return { title, description, ...seo };
  } catch {
    return null;
  }
}
