import "server-only";
import { aiComplete } from "@/lib/ai";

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
  /** "both" = Arabic then English in the description. */
  lang: "ar" | "en" | "both";
  storeName?: string;
};

export type ProductCopy = { description: string; seoTitle: string; seoDescription: string };

/**
 * A product's description and its search snippet, in one call, written the way
 * product pages rank: the first sentence says what the product is (brand, type,
 * colour), the words shoppers search for appear naturally, and nothing is
 * invented. The model may only state what it is told or what the photos
 * clearly show, so a merchant never publishes a material or a size that is not
 * true. Retried without the photos if the provider cannot read them.
 */
export async function generateProductCopy(input: ProductCopyInput): Promise<ProductCopy | null> {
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
  const langRule =
    input.lang === "both"
      ? `Write the description in Arabic first, then the same content in English, separated by one blank line. ` +
        `The SEO title in English, followed by " | " and a short Arabic version only if the whole title stays under 70 characters. ` +
        `The meta description in Arabic, followed by a short English sentence if it all fits in 160 characters.`
      : `Write everything in ${langName(input.lang)}.`;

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
    `- seoTitle: under 60 characters (70 if bilingual): brand + product + key attribute. No store name unless it fits easily.\n` +
    `- seoDescription: 140-160 characters, says what it is and why to buy it, ends with a short call to action.\n` +
    `- ${langRule}\n\n` +
    `Return JSON exactly like {"description":"…","seoTitle":"…","seoDescription":"…"}.`;

  const ask = (images: string[]) =>
    aiComplete({
      system: "You are an e-commerce copywriter and SEO specialist. You only state facts you were given or can see. Output only the requested JSON.",
      prompt,
      json: true,
      maxTokens: 1800,
      images,
    });

  let out = input.images?.length ? await ask(input.images) : null;
  if (!out) out = await ask([]);
  if (!out) return null;
  try {
    const p = JSON.parse(out) as Record<string, unknown>;
    const description = typeof p.description === "string" ? p.description.trim() : "";
    const seoTitle = typeof p.seoTitle === "string" ? p.seoTitle.trim() : "";
    const seoDescription = typeof p.seoDescription === "string" ? p.seoDescription.trim() : "";
    if (!description && !seoTitle) return null;
    return { description, seoTitle, seoDescription };
  } catch {
    return null;
  }
}
