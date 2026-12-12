// Email marketing model + renderer.
//
// A template is a stack of SECTIONS (header, text, button, image, video,
// countdown, product, collection, gift card, discount, image with text,
// multicolumn, divider, spacer, custom HTML, footer). `renderEmailHtml` turns a
// template into a responsive, table-based HTML email with inline styles (the
// only thing email clients reliably support). Templates are stored on the
// server (email_templates); see src/lib/email-store.ts.

import { SOCIAL_NETWORKS, type SocialNetwork } from "./social-icons";
import { liquidError, renderLiquid } from "./email-liquid";

export type Align = "left" | "center" | "right";
export type ButtonShape = "square" | "rounded" | "pill";
export type ImageShape = "none" | "square" | "rounded" | "arch" | "circle";

/**
 * A picture's shape as CSS, for the editor and for email apps that read it
 * (the sent email uses a picture cut to shape, see shapedSrc). Arch: a
 * portrait (4:5) picture whose top is a half circle over its width.
 */
export function shapeCss(shape: ImageShape | undefined): string {
  switch (shape) {
    case "rounded":
      return "border-radius:12px;";
    case "circle":
      return "border-radius:50%;aspect-ratio:1/1;object-fit:cover;";
    case "square":
      return "aspect-ratio:1/1;object-fit:cover;";
    case "arch":
      return "aspect-ratio:4/5;object-fit:cover;border-radius:9999px 9999px 0 0;";
    default:
      return "";
  }
}
/** A button's width: fits its label, half the space, or all of it. */
export type ButtonWidth = "auto" | "narrow" | "wide";
/** Older sections had a "Full width" on/off: on is Wide. */
export const buttonWidthOf = (w: ButtonWidth | undefined, full?: boolean): ButtonWidth => w ?? (full ? "wide" : "auto");

export type EmailProduct = {
  title: string;
  price: string; // pre-formatted, e.g. "250 EGP"
  /** The "compare at" (was) price, pre-formatted; empty when the product isn't on sale. */
  compareAt?: string;
  image: string;
  href: string;
  /** The product's key (its first variant's id), for availability checks. Older sections have none. */
  id?: string;
  /** The variant a checkout link adds to the cart (express checkout). */
  variantId?: string;
  description?: string;
};

/** How many items a section's picker lets you choose. */
export const PICK_MAX = { products: 6, express: 1, collections: 9 } as const;

/** A collection card in a collection section. */
export type EmailCollection = { id: string; handle: string; title: string; image: string; href: string; count?: number };

/** Where a "Dynamic" product section's products come from. */
/** Older sections' single choice; new ones use scope + display (dynamicSpec). */
export type DynamicRule = "newest" | "bestsellers" | "collection";
/** Dynamic section "Display": the store-wide lists, or picked per recipient from their orders. */
export type DynamicDisplay = "bestsellers" | "newest" | "similar" | "complementary" | "both";
export const PERSONAL_DISPLAYS: readonly DynamicDisplay[] = ["similar", "complementary", "both"];
/** A Dynamic section's "Product count" range and default. */
export const DYNAMIC_MAX = 12;
export const DYNAMIC_DEFAULT = 3;
export type DynamicSpec = { scope: "all" | "collection"; handle: string; display: DynamicDisplay };

/** What a Dynamic section shows, older sections (rule) included. */
export function dynamicSpec(b: { rule?: DynamicRule; ruleHandle?: string; scope?: "all" | "collection"; display?: DynamicDisplay }): DynamicSpec {
  const scope = b.scope ?? (b.rule === "collection" ? "collection" : "all");
  const display = b.display ?? (b.rule === "bestsellers" ? "bestsellers" : "newest");
  return { scope, handle: scope === "collection" ? b.ruleHandle ?? "" : "", display };
}

export const isPersonal = (d: DynamicDisplay) => PERSONAL_DISPLAYS.includes(d);

/**
 * The store-wide list a section is filled from: "<display>:<collection>".
 * Per-recipient displays are filled with best sellers here (the preview, and
 * anyone with no orders) and replaced per recipient at send time.
 */
export function dynamicKey(spec: DynamicSpec): string {
  return `${isPersonal(spec.display) ? "bestsellers" : spec.display}:${spec.handle}`;
}

/**
 * Fonts a section's text can use: the picker's list ("Select font"), in its
 * order, each with an email-safe fallback stack. "Default" (the email's own
 * font) and a few older keys stay for sections saved before; they aren't
 * listed.
 */
export const EMAIL_FONTS: { key: string; label: string; css: string; hidden?: boolean }[] = [
  { key: "baskerville", label: "Baskerville", css: "Baskerville, 'Baskerville Old Face', 'Libre Baskerville', Georgia, serif" },
  { key: "mono", label: "Courier New", css: "'Courier New', Courier, monospace" },
  { key: "futura", label: "Futura", css: "Futura, 'Century Gothic', 'Trebuchet MS', Arial, sans-serif" },
  { key: "garamond", label: "Garamond", css: "Garamond, 'EB Garamond', Baskerville, Georgia, serif" },
  { key: "georgia", label: "Georgia", css: "Georgia, Times, 'Times New Roman', serif" },
  { key: "gillsans", label: "Gill Sans", css: "'Gill Sans', 'Gill Sans MT', Calibri, 'Trebuchet MS', sans-serif" },
  { key: "impact", label: "Impact", css: "Impact, Haettenschweiler, 'Arial Narrow Bold', sans-serif" },
  { key: "lucida", label: "Lucida Grande", css: "'Lucida Grande', 'Lucida Sans Unicode', 'Lucida Sans', Geneva, Verdana, sans-serif" },
  { key: "monaco", label: "Monaco", css: "Monaco, Consolas, 'Lucida Console', 'Courier New', monospace" },
  { key: "palatino", label: "Palatino", css: "Palatino, 'Palatino Linotype', 'Book Antiqua', Georgia, serif" },
  { key: "rockwell", label: "Rockwell", css: "Rockwell, 'Rockwell Extra Bold', 'Courier New', Georgia, serif" },
  { key: "sans", label: "Sans-serif", css: "Helvetica, Arial, sans-serif" },
  { key: "segoe", label: "Segoe UI", css: "'Segoe UI', Tahoma, Geneva, Verdana, sans-serif" },
  { key: "system", label: "System Font", css: "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif" },
  { key: "tahoma", label: "Tahoma", css: "Tahoma, Geneva, Verdana, sans-serif" },
  { key: "times", label: "Times New Roman", css: "'Times New Roman', Times, serif" },
  { key: "trebuchet", label: "Trebuchet MS", css: "'Trebuchet MS', Helvetica, sans-serif" },
  { key: "verdana", label: "Verdana", css: "Verdana, Geneva, sans-serif" },
  // Older sections only.
  { key: "", label: "Default", css: "", hidden: true },
  { key: "serif", label: "Serif", css: "Georgia, 'Times New Roman', serif", hidden: true },
  { key: "arial", label: "Arial", css: "Arial, Helvetica, sans-serif", hidden: true },
];
const fontCss = (key: string | undefined, fallback: string) => EMAIL_FONTS.find((x) => x.key === key && x.css)?.css ?? fallback;

/** Settings every section has: its own background and padding. Empty means the default. */
export type SectionStyle = {
  background?: string;
  /** Top and bottom padding in px; null/undefined = Auto. */
  padY?: number | null;
  /** Left and right padding in px; null/undefined = Auto. */
  padX?: number | null;
  /** Shopify's "individual sides" padding: when on, each side has its own value (null = Auto). */
  padSides?: boolean;
  padTop?: number | null;
  padBottom?: number | null;
  padLeft?: number | null;
  padRight?: number | null;
  /** Hidden sections stay in the editor but are left out of the email (the header's eye). */
  hidden?: boolean;
};

/**
 * One column of a Multicolumn section: [Image] [Text] [Button]. `href` is the
 * button's link; `title` is from older sections (shown bold above the text).
 */
export type ColumnItem = {
  image: string;
  title: string;
  text: string;
  href: string;
  alt?: string;
  imageHref?: string;
  buttonText?: string;
  showImage?: boolean;
  showText?: boolean;
  showButton?: boolean;
};

/** Text and button styling shared by Image with text and Multicolumn. */
export type TextButtonStyle = {
  textFont?: string;
  textSize?: number;
  /** Text color (older sections: `color`). */
  color: string;
  linkColor?: string;
  buttonFont?: string;
  buttonSize?: number;
  buttonBg?: string;
  buttonColor?: string;
  buttonOutline?: boolean;
  buttonShape?: ButtonShape;
  /** Older sections; see buttonWidth. */
  buttonFull?: boolean;
  buttonWidth?: ButtonWidth;
  imageShape?: ImageShape;
};

/** This email's own UTM values (⋯ → Edit UTM parameters); empty ones use the defaults. `enabled` is from older emails and no longer read. */
export type UtmParams = { enabled?: boolean; source?: string; medium?: string; campaign?: string };
/** The store's default UTMs for all emails (store_settings.data.email_utm). */
export type UtmDefaults = { source?: string; medium?: string };
export const UTM_MAX = 200;

/** An email name as part of a utm_campaign value. */
export const utmSlug = (s: string) =>
  s
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60) || "email";

/**
 * The UTM values an email's links get: its own, else the store's defaults,
 * else utm_source=email, utm_medium=email, utm_campaign=<email name>_<campaign id>.
 * The same rule for the Edit UTM dialog and for the send.
 */
export function resolveUtm(utm: UtmParams | undefined, defaults: UtmDefaults | undefined, emailName: string, campaignId: string | null | undefined): { source: string; medium: string; campaign: string } {
  const v = (x: string | undefined) => (x ?? "").trim().slice(0, UTM_MAX);
  return {
    source: v(utm?.source) || v(defaults?.source) || "email",
    medium: v(utm?.medium) || v(defaults?.medium) || "email",
    campaign: v(utm?.campaign) || `${utmSlug(emailName)}${campaignId ? `_${campaignId}` : ""}`.slice(0, UTM_MAX),
  };
}

type S<T> = { id: string } & SectionStyle & T;

export type EmailBlock =
  | S<{
      type: "logo";
      src: string;
      width: number;
      align: Align;
      text?: string;
      size?: number;
      color?: string;
      /** "Store branding": the logo picture or the store name as text. Unset = logo when there is one. */
      mode?: "logo" | "name";
      font?: string;
    }>
  | S<{ type: "image"; src: string; href: string; align: Align; width?: number; alt?: string; name?: string; shape?: ImageShape }>
  | S<{ type: "heading"; text: string; align: Align; size: number; color: string; italic?: boolean; font?: string; linkColor?: string }>
  | S<{ type: "text"; text: string; align: Align; color: string; size?: number; font?: string; linkColor?: string }>
  | S<{
      type: "button";
      text: string;
      href: string;
      align: Align;
      bg: string;
      color: string;
      radius?: number;
      outline?: boolean;
      /** Older sections; see buttonWidth. */
      fullWidth?: boolean;
      buttonWidth?: ButtonWidth;
      font?: string;
      size?: number;
      /** Square / rounded / pill; wins over `radius` when set. */
      shape?: ButtonShape;
    }>
  | S<{ type: "divider"; color: string; thickness?: number; stroke?: "solid" | "dashed" | "dotted"; width?: number; align?: Align }>
  | S<{ type: "spacer"; height: number }>
  | S<{
      type: "products";
      heading: string;
      columns: 1 | 2 | 3;
      items: EmailProduct[];
      /** dynamic: the newest products are filled in when the email is sent. */
      source?: "static" | "dynamic";
      limit?: number;
      align?: Align;
      showImage?: boolean;
      showTitle?: boolean;
      showPrice?: boolean;
      showButton?: boolean;
      buttonText?: string;
      buttonBg?: string;
      buttonColor?: string;
      textColor?: string;
      spacing?: boolean;
      imageRadius?: number;
      imageSquare?: boolean;
      titleSize?: number;
      titleColor?: string;
      titleBold?: boolean;
      priceSize?: number;
      priceColor?: string;
      titleFont?: string;
      priceFont?: string;
      /** Show the compare-at price struck through next to the price (on by default). */
      showCompare?: boolean;
      compareColor?: string;
      buttonRadius?: number;
      /** Dynamic sections (older ones): newest products, best sellers or one collection's products. */
      rule?: DynamicRule;
      /** Dynamic: all products or one collection (ruleHandle). */
      scope?: "all" | "collection";
      /** Dynamic: which products (see DynamicDisplay). */
      display?: DynamicDisplay;
      ruleHandle?: string;
      ruleTitle?: string;
      showDescription?: boolean;
      descriptionColor?: string;
      /** Express checkout: one product whose button goes straight to checkout with it in the cart. */
      express?: boolean;
      buttonFont?: string;
      buttonShape?: ButtonShape;
      buttonOutline?: boolean;
      buttonFull?: boolean;
      buttonWidth?: ButtonWidth;
      buttonSize?: number;
      /** A short line under the checkout button. */
      checkoutNote?: string;
    }>
  | S<{
      type: "footer";
      /** "Additional information": free text under the shop details. */
      text: string;
      /** Kept for older footers; the unsubscribe link is now always there. */
      unsubscribe: boolean;
      /** Text colour. */
      color?: string;
      linkColor?: string;
      layout?: "compact" | "expanded";
      align?: Align;
      font?: string;
      size?: number;
      showName?: boolean;
      showAddress?: boolean;
      showPhone?: boolean;
      showEmail?: boolean;
      /** Additional information: "© year Shop" and the legal text. The unsubscribe line is always on. */
      showCopyright?: boolean;
      showLegal?: boolean;
      legal?: string;
      /** Social links by network key (see lib/social-icons). */
      socials?: Record<string, string>;
      iconColor?: string;
      /** Older footers' social links. */
      facebook?: string;
      instagram?: string;
      tiktok?: string;
    }>
  /** Video: the link's thumbnail with a ▶ on it (api/email/video-thumb); `thumb` overrides it (older sections). */
  | S<{ type: "video"; thumb: string; href: string; align: Align; caption?: string }>
  | S<{
      type: "countdown";
      heading: string;
      /** Older sections: one local date-time. Newer ones use endDate + endTime in the store's timezone. */
      endsAt: string;
      endDate?: string;
      endTime?: string;
      href?: string;
      font?: string;
      color: string;
      hideLabels?: boolean;
      boxBg: string;
      boxColor: string;
    }>
  | S<{
      type: "collection";
      image: string;
      title: string;
      text: string;
      href: string;
      buttonText: string;
      align: Align;
      color: string;
      handle?: string;
      /** Newer sections: up to 9 collections in a grid. Older ones have one collection in the fields above. */
      collections?: EmailCollection[];
      columns?: 1 | 2 | 3;
      spacing?: boolean;
      showImage?: boolean;
      showTitle?: boolean;
      showButton?: boolean;
      titleFont?: string;
      titleSize?: number;
      buttonBg?: string;
      buttonColor?: string;
      buttonShape?: ButtonShape;
    }>
  | S<{
      type: "giftcard";
      title: string;
      amount: string;
      text: string;
      href: string;
      buttonText: string;
      cardBg: string;
      cardColor: string;
      align: Align;
      /** The gift card product it sells, picked in "Select gift card". */
      productId?: string;
      productTitle?: string;
      image?: string;
      buttonWidth?: ButtonWidth;
    }>
  | S<{
      type: "discount";
      title: string;
      code: string;
      text: string;
      href: string;
      buttonText: string;
      align: Align;
      color: string;
      accent: string;
      /** The discount picked in the panel; title and requirements are filled from it. */
      discountId?: string;
      /** The discount's updated_at when it was picked: a later change shows a warning. */
      discountStamp?: string;
      header?: string;
      requirements?: string;
      showHeader?: boolean;
      showTitle?: boolean;
      showDescription?: boolean;
      /** Older sections could hide the code; it is now always shown. */
      showCode?: boolean;
      showButton?: boolean;
      showRequirements?: boolean;
      /** The store page the button opens, through /discount/CODE (a store path). */
      redirect?: string;
      buttonBg?: string;
      buttonColor?: string;
      buttonShape?: ButtonShape;
      buttonWidth?: ButtonWidth;
    }>
  | S<
      {
        type: "imagetext";
        image: string;
        heading: string;
        text: string;
        /** The button's link. */
        href: string;
        buttonText: string;
        imageSide: "left" | "right";
        alt?: string;
        imageHref?: string;
        showImage?: boolean;
        showText?: boolean;
        showButton?: boolean;
        align?: Align;
      } & TextButtonStyle
    >
  | S<
      {
        type: "columns";
        items: ColumnItem[];
        align: Align;
        /** Image above (top) or below (bottom) the text. */
        position?: "top" | "bottom";
        spacing?: boolean;
      } & TextButtonStyle
    >
  | S<{
      type: "html";
      html: string;
      /**
       * "liquid": rendered with liquidjs. Missing on sections saved before
       * Custom Liquid: those keep the old rendering (plain {{tag}} replacement,
       * unknown tags left as typed) until the merchant switches them.
       */
      engine?: "liquid";
    }>;

export type EmailBlockType = EmailBlock["type"];

export type EmailTheme = {
  pageBg: string; // outer canvas
  cardBg: string; // "Content background"
  text: string;
  accent: string;
  fontFamily: string;
  width: number; // content width in px
  /** "Border" around the content. Empty = none. */
  border?: string;
  /** Corner radius of the content; undefined keeps the older rounded look. */
  radius?: number;
  /** The "From" name for this email; empty = the sending mailbox's name. */
  fromName?: string;
  /** UTM tags added to every link when the email is sent (⋯ → Edit UTM parameters). */
  utm?: UtmParams;
  /** Set on a template saved with "Save as template": listed with the templates, not as an email. */
  savedTemplate?: boolean;
  /** Text direction; unset or "auto" = right-to-left when the email's text is mostly Arabic. */
  dir?: "auto" | "ltr" | "rtl";
};

export type EmailTemplate = {
  id: string;
  name: string;
  subject: string;
  preheader: string;
  theme: EmailTheme;
  blocks: EmailBlock[];
  updatedAt: number;
};

export const DEFAULT_THEME: EmailTheme = {
  pageBg: "#f3f4f6",
  cardBg: "#ffffff",
  text: "#1f2937",
  accent: "#111111",
  fontFamily: "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif",
  width: 600,
  border: "#FAFAFA",
};

/** The look the new templates use: square, white page, no outer grey. */
const CLEAN_THEME: EmailTheme = { ...DEFAULT_THEME, pageBg: "#ffffff", radius: 0, border: "#FAFAFA" };

// ---- Brand ------------------------------------------------------------------
/**
 * The store's email branding (Marketing → Email → Brand settings), kept in
 * store_settings.data.email_brand. New footers use its shop details and social
 * links; "Apply template branding" pushes all of it onto an email.
 */
export type EmailBrand = {
  logo: string;
  logoWidth: number;
  storeName: string;
  /** Buttons and accents. */
  primary: string;
  /** Text on buttons. */
  onPrimary: string;
  /** Headings and body text. */
  text: string;
  /** Email background (content and page). */
  background: string;
  headingFont: string;
  bodyFont: string;
  address: string;
  phone: string;
  email: string;
  socials: Record<string, string>;
};

export const DEFAULT_BRAND: EmailBrand = {
  logo: "",
  logoWidth: 140,
  storeName: "",
  primary: "#111111",
  onPrimary: "#ffffff",
  text: "#1f2937",
  background: "#ffffff",
  headingFont: "",
  bodyFont: "",
  address: "",
  phone: "",
  email: "",
  socials: {},
};

/** Put the brand on every section: logo/name, colours, fonts, footer socials. Content is left alone. */
export function applyBranding(t: EmailTemplate, brand: EmailBrand): EmailTemplate {
  const body = EMAIL_FONTS.find((x) => x.key === brand.bodyFont && x.css)?.css;
  const theme: EmailTheme = { ...t.theme, text: brand.text, accent: brand.primary, cardBg: brand.background, fontFamily: body ?? t.theme.fontFamily };
  const hf = brand.headingFont || undefined;
  const bf = brand.bodyFont || undefined;
  const blocks = t.blocks.map((b): EmailBlock => {
    switch (b.type) {
      case "logo":
        return brand.logo
          ? { ...b, mode: "logo", src: brand.logo, width: brand.logoWidth || b.width }
          : { ...b, mode: "name", text: brand.storeName || b.text, font: hf, color: brand.text };
      case "heading":
        return { ...b, color: brand.text, font: hf };
      case "text":
        return { ...b, color: brand.text, font: bf };
      case "button":
        return { ...b, bg: brand.primary, color: brand.onPrimary, font: bf };
      case "products":
        return { ...b, buttonBg: brand.primary, buttonColor: brand.onPrimary, titleColor: brand.text, priceColor: brand.text, titleFont: hf, priceFont: bf };
      case "collection":
        return { ...b, color: brand.text, buttonBg: brand.primary, buttonColor: brand.onPrimary, titleFont: hf };
      case "discount":
        return { ...b, color: brand.text, accent: brand.primary, buttonBg: brand.primary, buttonColor: brand.onPrimary };
      case "footer":
        return { ...b, font: bf, socials: { ...(b.socials ?? {}), ...brand.socials }, facebook: undefined, instagram: undefined, tiktok: undefined };
      default:
        return b;
    }
  });
  return { ...t, theme, blocks };
}

// ---- Merge tags -------------------------------------------------------------
export const MERGE_TAGS: { tag: string; label: string }[] = [
  { tag: "{{first_name}}", label: "First name" },
  { tag: "{{last_name}}", label: "Last name" },
  { tag: "{{name}}", label: "Full name" },
  { tag: "{{email}}", label: "Email" },
  { tag: "{{city}}", label: "City" },
  { tag: "{{governorate}}", label: "State/Province" },
  { tag: "{{country}}", label: "Country" },
  { tag: "{{shop_name}}", label: "Shop name" },
  { tag: "{{discount_code}}", label: "Discount code" },
  { tag: "{{order_count}}", label: "Order count" },
  { tag: "{{total_spent}}", label: "Total spent" },
  { tag: "{{unsubscribe_url}}", label: "Unsubscribe link" },
];

export type MergeContext = Record<string, string>;

/**
 * Liquid-style names for the same values, for Custom HTML:
 * {{customer.first_name}} = {{first_name}}, {{shop.name}} = {{shop_name}}…
 */
export const MERGE_ALIASES: Record<string, string> = {
  "customer.first_name": "first_name",
  "customer.name": "name",
  "customer.last_name": "last_name",
  "customer.email": "email",
  "customer.city": "city",
  "customer.province": "governorate",
  "customer.governorate": "governorate",
  "customer.country": "country",
  "customer.orders_count": "order_count",
  "customer.total_spent": "total_spent",
  "shop.name": "shop_name",
  "shop.address": "shop_address",
  "shop.phone": "shop_phone",
  "shop.email": "shop_email",
  "shop.url": "site_url",
  "discount.code": "discount_code",
  "unsubscribe.url": "unsubscribe_url",
};

/** Put the recipient's values in. `encode` is applied to each value (Custom HTML escapes them). */
export function applyMergeTags(text: string, ctx: MergeContext, encode: (v: string) => string = (v) => v): string {
  return String(text ?? "").replace(/\{\{\s*([a-z_]+(?:\.[a-z_]+)?)\s*\}\}/gi, (m, key) => {
    const k = String(key).toLowerCase();
    const v = ctx[MERGE_ALIASES[k] ?? k];
    return v == null ? m : encode(v);
  });
}

/** Sample values so the editor preview reads like a real send. */
export const SAMPLE_CONTEXT: MergeContext = {
  first_name: "Mariam",
  last_name: "Hassan",
  name: "Mariam Hassan",
  email: "mariam@example.com",
  city: "Nasr City",
  governorate: "Cairo",
  country: "Egypt",
  shop_name: "Your store",
  shop_address: "",
  shop_phone: "",
  shop_email: "",
  site_url: "",
  shop_timezone: "",
  discount_code: "WELCOME10",
  order_count: "3",
  total_spent: "1,250 EGP",
  unsubscribe_url: "#",
};

// ---- HTML rendering ---------------------------------------------------------
const esc = (s: string) =>
  String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c] as string);

/** A colour from a template, kept to something CSS-safe. */
const col = (c: string | undefined, fallback: string) => (c && /^#[0-9a-f]{3,8}$|^[a-z]+$|^rgba?\([\d\s.,%]+\)$/i.test(c.trim()) ? c.trim() : fallback);

/**
 * Starts every list line the text toolbar writes (LIST_MARK + "- item" or
 * LIST_MARK + "1. item"). Only marked lines become lists, so text typed to
 * start with "1. " or "- " stays text. U+2063 (invisible separator) never
 * shows and is removed from the output.
 */
export const LIST_MARK = "\u2063";

/**
 * The small markup text sections use: **bold**, *italic*, [label](https://link),
 * new lines, and lists: lines starting LIST_MARK + "- " (bulleted) or
 * LIST_MARK + "1. " (numbered), which only the editor's list buttons write
 * (see htmlToMarkup).
 */
export function richText(s: string, linkColor = "", dir: "ltr" | "rtl" = "ltr"): string {
  const inline = (t: string) =>
    esc(t.replace(/\u2063/g, ""))
      .replace(/\[([^\]\n]+)\]\(((?:https?:\/\/|mailto:|tel:)[^\s)]+|\{\{\s*[a-z_.]+\s*\}\})\)/gi, (_m, label: string, href: string) => `<a href="${href}" style="${linkColor ? `color:${linkColor};` : ""}text-decoration:underline">${label}</a>`)
      .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
      .replace(/(^|[^*])\*([^*\n]+)\*/g, "$1<em>$2</em>");
  const BULLET = /^\u2063\s*[-•]\s+(.*)$/;
  const NUMBER = /^\u2063\s*\d+[.)]\s+(.*)$/;
  // Lists: inline styles only (email apps drop <style>); the indent is on the email's start side.
  const pad = dir === "rtl" ? "padding:0 1.4em 0 0" : "padding:0 0 0 1.4em";
  const out: string[] = [];
  let text: string[] = [];
  const flush = () => {
    if (text.length) out.push(text.map(inline).join("<br>"));
    text = [];
  };
  const lines = String(s ?? "").split("\n");
  for (let i = 0; i < lines.length; ) {
    const kind = BULLET.test(lines[i]) ? "ul" : NUMBER.test(lines[i]) ? "ol" : "";
    if (!kind) {
      text.push(lines[i++]);
      continue;
    }
    flush();
    const re = kind === "ul" ? BULLET : NUMBER;
    const items: string[] = [];
    while (i < lines.length && re.test(lines[i])) items.push(`<li style="margin:0 0 4px">${inline(lines[i++].replace(re, "$1"))}</li>`);
    out.push(`<${kind} style="margin:4px 0;${pad}">${items.join("")}</${kind}>`);
  }
  flush();
  return out.join("");
}

const PLACEHOLDER = (label: string, h = 64) =>
  `<div style="background:#f3f4f6;padding:${h}px 0;text-align:center;color:#9ca3af;font:600 13px sans-serif">${label}</div>`;

const SHAPE_RADIUS: Record<ButtonShape, number> = { square: 0, rounded: 8, pill: 999 };

function btnHtml(text: string, href: string, bg: string, color: string, font: string, opts: { radius?: number; outline?: boolean; width?: ButtonWidth; shape?: ButtonShape; size?: number; edit?: boolean | string } = {}): string {
  const r = opts.shape ? SHAPE_RADIUS[opts.shape] : opts.radius ?? 4;
  const style = opts.outline
    ? `background:transparent;color:${bg};border:2px solid ${bg}`
    : `background:${bg};color:${color};border:2px solid ${bg}`;
  return `<a href="${esc(href || "#")}" style="${opts.width === "wide" ? "display:block;" : opts.width === "narrow" ? "display:inline-block;width:50%;box-sizing:border-box;" : "display:inline-block;"}${style};font-family:${font};font-size:${opts.size ?? 15}px;font-weight:700;text-decoration:none;padding:12px 28px;border-radius:${r}px;text-align:center">${opts.edit ? `<span data-edit="${typeof opts.edit === "string" ? opts.edit : "text"}">${esc(text)}</span>` : esc(text)}</a>`;
}

/**
 * Express checkout: the theme storefront's own "Buy it now" link. It adds one of
 * the variant to the shopper's cart (the sf_cart cookie) and opens checkout.
 */
export const checkoutHref = (base: string, variantId: string) =>
  `${base}/shop/cart/add?id=${encodeURIComponent(variantId)}&quantity=1&return_to=/checkout`;

/**
 * The Discount section's button: /discount/CODE keeps the code in a cookie and
 * opens `redirect` in the store. Checkout doesn't apply it by itself, so the
 * section always shows the code for the customer to type at checkout.
 */
export const discountHref = (base: string, code: string, redirect?: string) =>
  `${base}/discount/${encodeURIComponent(code)}?redirect=${encodeURIComponent(redirect || "/")}`;

/** A YouTube or Vimeo link's provider and video id, or null. */
export function videoInfo(url: string): { provider: "youtube" | "vimeo"; id: string } | null {
  const u = String(url ?? "").trim();
  const yt = u.match(/^https?:\/\/(?:www\.|m\.)?(?:youtube\.com\/(?:watch\?(?:.*&)?v=|embed\/|shorts\/|live\/)|youtu\.be\/)([\w-]{6,15})/i);
  if (yt) return { provider: "youtube", id: yt[1] };
  const vm = u.match(/^https?:\/\/(?:www\.|player\.)?vimeo\.com\/(?:video\/|channels\/[\w-]+\/|groups\/[\w-]+\/videos\/)?(\d{5,12})/i);
  if (vm) return { provider: "vimeo", id: vm[1] };
  return null;
}

/**
 * The clocks countdowns and schedules use when the store hasn't picked a
 * timezone (Settings → General → Timezone). UTC rather than any one country's:
 * the editor tells the merchant to set theirs.
 */
export const DEFAULT_TIMEZONE = "UTC";
export const COUNTDOWN_SIZE = { width: 520 };

function offsetMs(epoch: number, tz: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(new Date(epoch));
  const v = (t: string) => Number(parts.find((x) => x.type === t)?.value ?? 0);
  return Date.UTC(v("year"), v("month") - 1, v("day"), v("hour"), v("minute"), v("second")) - epoch;
}

/** An instant as "2026-12-09T18:00" on the clocks of `tz` (to the minute). */
export function epochToWall(epoch: number, tz: string): string {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" })
      .formatToParts(new Date(epoch))
      .map((x) => [x.type, x.value]),
  );
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
}

/** "2026-12-09T18:00" on the clocks of `tz` (e.g. Africa/Cairo) → epoch ms; NaN when unreadable. */
export function wallTimeToEpoch(wall: string, tz: string): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}))?/.exec(wall);
  if (!m) return NaN;
  const naive = Date.UTC(+m[1], +m[2] - 1, +m[3], +(m[4] ?? 0), +(m[5] ?? 0));
  try {
    // Twice, so a daylight-saving change between the guess and the answer is accounted for.
    const first = naive - offsetMs(naive, tz);
    return naive - offsetMs(first, tz);
  } catch {
    return naive; // unknown timezone: read it as UTC
  }
}

/** The timezone's short name for labels ("EET", or "GMT+2" where there is none). */
export function tzLabel(tz: string, at = Date.now()): string {
  try {
    return new Intl.DateTimeFormat("en-GB", { timeZone: tz, timeZoneName: "short" }).formatToParts(new Date(at)).find((x) => x.type === "timeZoneName")?.value ?? tz;
  } catch {
    return tz;
  }
}

/** A countdown's end as a wall time in the store's timezone ("2026-12-09T18:00"). */
export function countdownEnd(b: Extract<EmailBlock, { type: "countdown" }>): string {
  if (b.endDate) return `${b.endDate}T${b.endTime || "00:00"}`;
  return (b.endsAt || "").slice(0, 16);
}

type CountdownBlock = Extract<EmailBlock, { type: "countdown" }>;

/**
 * An older countdown (one endsAt, numbers in boxBg/boxColor boxes) in today's
 * fields: the end as date + time, and the boxes' colours on the whole section
 * (background, and the text colour for the heading and the numbers), since the
 * timer picture has one text colour on one background. Newer ones are as they are.
 */
export function upgradeCountdown(b: CountdownBlock): CountdownBlock {
  if (b.endDate) return b;
  const [date, time] = (b.endsAt || "").slice(0, 16).split("T");
  return {
    ...b,
    endDate: date || undefined,
    endTime: time || "00:00",
    font: b.font ?? "futura",
    color: b.boxColor || b.color || "#000000",
    background: b.boxBg || b.background,
  };
}

/** The animated GIF (api/email/countdown.gif) that counts down each time the email is opened. */
export function countdownSrc(b: Extract<EmailBlock, { type: "countdown" }>, base: string, tz: string): string {
  const q = new URLSearchParams({
    end: countdownEnd(b),
    tz,
    font: b.font ?? "futura",
    color: col(b.color, "#000000").replace("#", ""),
    bg: col(b.background, "#ffffff").replace("#", ""),
    labels: b.hideLabels ? "0" : "1",
  });
  return `${base}/api/email/countdown.gif?${q.toString()}`;
}

const countdownAlt = (b: Extract<EmailBlock, { type: "countdown" }>) => `Ends ${countdownEnd(b).replace("T", " ")}`;

/** A colour as six hex digits for a URL ("#FFF" → "ffffff"); white when it isn't hex. */
function hex6(c: string): string {
  const v = c.trim().replace(/^#/, "");
  if (/^[0-9a-f]{6}$/i.test(v)) return v.toLowerCase();
  if (/^[0-9a-f]{3}$/i.test(v)) return v.replace(/./g, (x) => x + x).toLowerCase();
  return "ffffff";
}

/**
 * A picture's address in the sent email. Square, circle and rounded pictures
 * go through api/email/image, which cuts them to shape: Gmail and Outlook
 * ignore aspect-ratio and object-fit (Outlook also border-radius). `shown` is
 * the width it is shown at; `bg` the colour behind it, for the corners.
 *
 * Only pictures the endpoint may read are sent through it: a path on the
 * site, or a host in `hosts` (the store's own, see cropHosts in
 * email-links). Any other picture (stock photos, other sites) keeps its own
 * address; its shape is then only the CSS one.
 */
export function shapedSrc(src: string, shape: ImageShape | undefined, shown: number, bg: string, base: string, hosts: string[] = []): string {
  if (!src || !shape || shape === "none") return src;
  const onSite = /^\/[^/]/.test(src);
  if (!onSite) {
    let host = "";
    try {
      host = /^https?:\/\//i.test(src) ? new URL(src).hostname.toLowerCase() : "";
    } catch {
      /* not a web address */
    }
    if (!host || !hosts.includes(host)) return src;
  }
  const q = new URLSearchParams({ src, shape, w: String(Math.max(40, Math.min(600, Math.round(shown)))), bg: hex6(bg) });
  return `${base}/api/email/image?${q.toString()}`;
}

/** How pictures are sent: cut to shape by the server (sending), or shown with CSS (the editor's canvas). */
type Shaper = (src: string, shape: ImageShape | undefined, shown: number) => { src: string; attr: string };

/** An <img> (or the grey placeholder) with one of the image shapes, optionally linked. */
function imageEl(src: string, alt: string, shape: ImageShape, href: string, shaper: Shaper, shown: number): string {
  const sh = shapeCss(shape);
  const out = shaper(src, shape, shown);
  const img = src
    ? `<img src="${esc(out.src)}"${out.attr} alt="${esc(alt)}" style="display:block;width:100%;max-width:100%;height:auto;border:0;${sh}">`
    : `<div style="background:#f3f4f6;padding:60px 0;text-align:center;color:#9ca3af;font:600 13px sans-serif;${shape === "rounded" ? "border-radius:12px;" : ""}"><div style="font-size:26px;line-height:1">&#128444;</div>Image</div>`;
  return href ? `<a href="${esc(href)}">${img}</a>` : img;
}

/** Image with text and Multicolumn: their shared text and button styling, resolved. */
function tbStyle(b: TextButtonStyle, theme: EmailTheme, f: string) {
  return {
    font: fontCss(b.textFont, f),
    size: b.textSize ?? 16,
    color: col(b.color, theme.text),
    link: col(b.linkColor ?? "", ""),
    btnFont: fontCss(b.buttonFont, f),
    btnBg: col(b.buttonBg, "#111111"),
    btnColor: col(b.buttonColor, "#ffffff"),
    btnOpts: { shape: b.buttonShape ?? "rounded", outline: b.buttonOutline, width: buttonWidthOf(b.buttonWidth, b.buttonFull), size: b.buttonSize ?? 16 } as { shape: ButtonShape; outline?: boolean; width: ButtonWidth; size: number },
  };
}

/** Default padding of each section type, [top/bottom, left/right]. */
function defaultPad(t: EmailBlockType): [number, number] {
  switch (t) {
    case "spacer":
      return [0, 0];
    case "image":
    case "video":
      return [0, 0];
    case "footer":
      return [28, 40];
    case "products":
    case "columns":
      return [16, 16];
    case "countdown":
    case "giftcard":
    case "discount":
    case "collection":
    case "imagetext":
      return [24, 32];
    case "logo":
      return [24, 32];
    default:
      return [10, 32];
  }
}

function blockInner(b: EmailBlock, theme: EmailTheme, ctx: MergeContext): string {
  const f = theme.fontFamily;
  const m = (s: string) => applyMergeTags(s, ctx);
  // In the editor (ctx.__edit = "1") text is shown as typed, merge tags included, and marked for inline editing.
  const editing = ctx.__edit === "1";
  // `path` is the field the canvas writes an inline edit back to (see the editor's CanvasBlock).
  const textDir = ctx.__dir === "rtl" ? "rtl" : "ltr";
  const rich = (text: string, link: string, path = "text") => (editing ? `<div data-edit="${path}" data-rich="1">${richText(text, link, textDir)}</div>` : richText(m(text), link, textDir));
  const mobile = ctx.__mobile === "1";
  const root = (ctx.site_url || "").replace(/\/+$/, "");
  const behind = col(b.background ?? "", col(theme.cardBg, "#ffffff"));
  // A shaped picture also gets its width in px: Outlook sizes pictures by that attribute, not by CSS.
  // ctx.__crop_hosts: the hosts api/email/image reads from, comma-separated (set by the sender).
  const cropHosts = (ctx.__crop_hosts || "").split(",").filter(Boolean);
  const shaper: Shaper = (src, shape, shown) => {
    if (editing || !shape || shape === "none" || !src) return { src, attr: "" };
    const out = shapedSrc(src, shape, shown, behind, root, cropHosts);
    return out === src ? { src, attr: "" } : { src: out, attr: ` width="${Math.round(shown)}"` };
  };
  switch (b.type) {
    case "logo": {
      const showLogo = b.mode === "logo" || (b.mode !== "name" && Boolean(b.src));
      if (showLogo)
        return `<div style="text-align:${b.align}">${
          b.src
            ? `<img src="${esc(b.src)}" width="${b.width}" alt="${esc(m(b.text || "{{shop_name}}"))}" style="display:inline-block;max-width:100%;height:auto;border:0">`
            : `<div style="display:inline-block;width:${b.width}px;max-width:100%">${PLACEHOLDER("Logo", 18)}</div>`
        }</div>`;
      return `<div style="text-align:${b.align};font-family:${fontCss(b.font, f)};font-size:${b.size ?? 25}px;line-height:1.2;color:${col(b.color, "#333333")};letter-spacing:.5px">${esc(
        m(b.text || "{{shop_name}}"),
      )}</div>`;
    }
    case "image": {
      const w = b.width && b.width < 100 ? `${b.width}%` : "100%";
      const shape = shapeCss(b.shape);
      const out = shaper(b.src, b.shape, (theme.width * (b.width && b.width < 100 ? b.width : 100)) / 100);
      const img = b.src
        ? `<img src="${esc(out.src)}"${out.attr} alt="${esc(m(b.alt ?? ""))}" style="display:inline-block;width:${w};max-width:100%;height:auto;border:0;${shape}">`
        : `<div style="background:#f3f4f6;padding:70px 0;text-align:center;color:#9ca3af;font:600 13px sans-serif"><div style="font-size:30px;line-height:1">&#128444;</div>Image</div>`;
      const href = b.href && b.href !== "https://" ? b.href : "";
      return `<div style="text-align:${b.align}">${href ? `<a href="${esc(m(href))}">${img}</a>` : img}</div>`;
    }
    case "heading":
      return `<h1 style="margin:0;font-family:${fontCss(b.font, f)};font-size:${b.size}px;line-height:1.2;font-weight:700;${b.italic ? "font-style:italic;" : ""}color:${col(b.color, theme.text)};text-align:${b.align}">${rich(b.text, col(b.linkColor ?? "", ""))}</h1>`;
    case "text":
      return `<div style="margin:0;font-family:${fontCss(b.font, f)};font-size:${b.size ?? 16}px;line-height:1.6;color:${col(b.color, theme.text)};text-align:${b.align}">${rich(b.text, col(b.linkColor ?? "", ""))}</div>`;
    case "button":
      return `<div style="text-align:${b.align}">${btnHtml(editing ? b.text : m(b.text), m(b.href || "#"), col(b.bg, "#111111"), col(b.color, "#ffffff"), fontCss(b.font, f), { radius: b.radius, outline: b.outline, shape: b.shape, size: b.size, width: buttonWidthOf(b.buttonWidth, b.fullWidth), edit: editing })}</div>`;
    case "divider": {
      const w = Math.min(100, Math.max(5, b.width ?? 100));
      const a = b.align ?? "center";
      return `<table role="presentation" width="${w}%" cellpadding="0" cellspacing="0" align="${a}" style="width:${w}%;${a === "center" ? "margin:0 auto;" : a === "right" ? "margin-left:auto;" : ""}"><tr><td style="border-top:${b.thickness ?? 1}px ${b.stroke ?? "solid"} ${col(b.color, "#e5e7eb")};font-size:0;line-height:0">&nbsp;</td></tr></table>`;
    }
    case "spacer":
      return `<div style="height:${b.height}px;line-height:${b.height}px;font-size:0">&nbsp;</div>`;
    case "products": {
      const cols = b.columns || 2;
      const w = Math.floor(100 / cols);
      const gap = b.spacing === false ? 0 : 8;
      const align = b.align ?? "center";
      const color = col(b.textColor, theme.text);
      // Express checkout always shows the product's picture (it has no Image row).
      const show = { image: b.express || b.showImage !== false, title: b.showTitle !== false, price: b.showPrice !== false, button: Boolean(b.showButton) };
      if (b.express && !b.items.length) {
        // Nothing picked yet: a product icon, "Product title", a zero price, a hint and the button.
        const btn = btnHtml(b.buttonText || "Check out now", "#", col(b.buttonBg, "#000000"), col(b.buttonColor, "#ffffff"), fontCss(b.buttonFont, f), { shape: b.buttonShape ?? "square", width: buttonWidthOf(b.buttonWidth, b.buttonFull ?? true), outline: b.buttonOutline, size: b.buttonSize });
        return `<div style="text-align:${align};font-family:${f};color:${color}"><div style="background:#f3f4f6;padding:56px 0;text-align:center;color:#9ca3af"><svg width="44" height="44" viewBox="0 0 24 24" fill="none" stroke="#9ca3af" stroke-width="1.5" aria-hidden="true" style="display:inline-block;vertical-align:middle"><path d="M6 7h12l-1 13H7L6 7Z"/><path d="M9 7a3 3 0 0 1 6 0"/></svg></div>
<div style="font-size:18px;margin-top:12px">Product title</div><div style="font-size:16px;margin-top:4px">E£0.00</div><div style="font-size:14px;color:#6b7280;margin-top:6px">Select a product to feature.</div><div style="margin-top:12px">${btn}</div></div>`;
      }
      const list: (EmailProduct | null)[] = b.items.length ? b.items : Array.from({ length: cols }, () => null);
      const base = (ctx.site_url || "").replace(/\/+$/, "");
      // Express checkout: the button puts the product in the cart and opens checkout.
      const buttonHref = (p: EmailProduct | null) => (b.express && p?.variantId ? checkoutHref(base, p.variantId) : p?.href || "#");
      const btnOpts = { radius: b.buttonRadius, shape: b.buttonShape, outline: b.buttonOutline, width: buttonWidthOf(b.buttonWidth, b.buttonFull ?? (b.express ? true : undefined)), size: b.buttonSize };
      const cell = (p: EmailProduct | null, cw = w) => {
        const title = p ? p.title : "Product title";
        const price = p ? p.price : "0.00 EGP";
        const was = b.showCompare !== false && p?.compareAt ? p.compareAt : "";
        const r = b.imageRadius ? `border-radius:${b.imageRadius}px;` : "";
        const fit = b.imageSquare ? "aspect-ratio:1/1;object-fit:cover;" : "height:auto;";
        const out = shaper(p?.image ?? "", b.imageSquare ? "square" : undefined, theme.width / cols);
        const img = !show.image ? "" : p?.image ? `<img src="${esc(out.src)}"${out.attr} alt="" style="display:block;width:100%;max-width:100%;${fit}border:0;${r}">` : PLACEHOLDER("&nbsp;", 70);
        return `<td valign="top" width="${cw}%" style="padding:${gap}px">
<a href="${esc(p?.href || "#")}" style="text-decoration:none;color:${color};display:block;text-align:${align}">${img}
${show.title ? `<div style="font-family:${fontCss(b.titleFont, f)};font-size:${b.titleSize ?? 18}px;${b.titleBold ? "font-weight:700;" : ""}margin-top:12px;color:${col(b.titleColor, color)}">${esc(title)}</div>` : ""}
${show.price ? `<div style="font-family:${fontCss(b.priceFont, f)};font-size:${b.priceSize ?? 16}px;margin-top:4px;color:${col(b.priceColor, color)}">${was ? `<span style="text-decoration:line-through;color:${col(b.compareColor, color)};margin-inline-end:6px">${esc(was)}</span>` : ""}${esc(price)}</div>` : ""}
${b.showDescription && p?.description ? `<div style="font-family:${f};font-size:14px;line-height:1.5;margin-top:6px;color:${col(b.descriptionColor, color)}">${esc(p.description.length > 160 ? `${p.description.slice(0, 157)}…` : p.description)}</div>` : ""}
</a>${show.button ? `<div style="margin-top:12px;text-align:${align}">${btnHtml(b.buttonText || (b.express ? "Checkout" : "Shop now"), buttonHref(p), col(b.buttonBg, "#111111"), col(b.buttonColor, "#ffffff"), fontCss(b.buttonFont, f), btnOpts)}</div>` : ""}${b.express && b.checkoutNote ? `<div style="font-family:${f};font-size:12px;margin-top:8px;color:${color};opacity:.75;text-align:${align}">${esc(m(b.checkoutNote))}</div>` : ""}</td>`;
      };
      const rows: string[] = [];
      for (let i = 0; i < list.length; i += cols) {
        const slice = list.slice(i, i + cols);
        rows.push(slice.length < cols ? centredRow(cols, slice.map((p) => cell(p, Math.floor(100 / slice.length)))) : `<tr>${slice.map((p) => cell(p)).join("")}</tr>`);
      }
      const head = b.heading ? `<div style="font-family:${f};font-size:20px;font-weight:700;color:${color};padding:0 ${gap}px 6px;text-align:${align}">${esc(m(b.heading))}</div>` : "";
      return `${head}<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;table-layout:fixed">${rows.join("")}</table>`;
    }
    case "footer": {
      const color = col(b.color, b.background ? "#ffffff" : "#6b7280");
      const link = col(b.linkColor, color);
      const ff = fontCss(b.font, f);
      const size = b.size ?? 12;
      const align: Align = b.align ?? "center";
      const links = footerSocials(b);
      const iconHex = col(b.iconColor, color).replace("#", "");
      const base = (ctx.site_url || "").replace(/\/+$/, "");
      const icons = links
        .map(({ net, url }) => `<a href="${esc(url)}" style="display:inline-block;margin:0 6px;text-decoration:none"><img src="${esc(`${base}/api/email-icon/${net.key}?c=${iconHex}`)}" width="22" height="22" alt="${esc(net.label)}" style="display:block;border:0;width:22px;height:22px"></a>`)
        .join("");
      const line = (html: string) => `<div>${html}</div>`;
      const shopLines = [
        b.showName !== false && ctx.shop_name ? `<div style="font-weight:700;font-size:${size + 2}px;margin-bottom:2px">${esc(ctx.shop_name)}</div>` : "",
        b.showAddress !== false && ctx.shop_address ? line(esc(ctx.shop_address)) : "",
        b.showPhone && ctx.shop_phone ? line(`<a href="tel:${esc(ctx.shop_phone.replace(/[^\d+]/g, ""))}" style="color:${link};text-decoration:none">${esc(ctx.shop_phone)}</a>`) : "",
        b.showEmail && ctx.shop_email ? line(`<a href="mailto:${esc(ctx.shop_email)}" style="color:${link};text-decoration:none">${esc(ctx.shop_email)}</a>`) : "",
      ].join("");
      const extra = [
        b.text.trim() ? `<div style="margin-top:${shopLines ? 10 : 0}px">${richText(m(b.text), link)}</div>` : "",
        b.showLegal && (b.legal ?? "").trim() ? `<div style="margin-top:8px">${richText(m(b.legal ?? ""), link)}</div>` : "",
        b.showCopyright ? `<div style="margin-top:8px">© ${new Date().getFullYear()} ${esc(ctx.shop_name || "")}</div>` : "",
      ].join("");
      const unsub = `<div style="margin-top:12px">${esc(m("No longer want to receive these emails?"))} <a href="${esc(ctx.unsubscribe_url || "#")}" style="color:${link};text-decoration:underline">Unsubscribe</a></div>`;
      const box = (inner: string, a: Align) => `<div style="font-family:${ff};font-size:${size}px;line-height:1.6;color:${color};text-align:${a}">${inner}</div>`;
      if (b.layout === "expanded") {
        // Shop details on one side, social icons on the other, the unsubscribe line across the bottom.
        return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="table-layout:fixed"><tr>
<td valign="top" style="padding-right:12px">${box(shopLines + extra, "left")}</td>
${icons ? `<td valign="top" width="45%" style="text-align:right">${icons}</td>` : ""}
</tr><tr><td colspan="2" style="border-top:1px solid ${color}33;padding-top:4px">${box(unsub, align)}</td></tr></table>`;
      }
      return box(`${icons ? `<div style="margin-bottom:14px">${icons}</div>` : ""}${shopLines}${extra}${unsub}`, align);
    }
    case "video": {
      const href = m(b.href || "");
      const base = (ctx.site_url || "").replace(/\/+$/, "");
      const src = b.thumb || (videoInfo(href) ? `${base}/api/email/video-thumb?url=${encodeURIComponent(href)}` : "");
      const img = src
        ? `<img src="${esc(src)}" width="${theme.width}" alt="${esc(m(b.caption || "Play video"))}" style="display:block;width:100%;max-width:100%;height:auto;border:0">`
        : `<div style="background:#f3f4f6;padding:90px 0;text-align:center;color:#9ca3af;font:600 13px sans-serif"><div style="font-size:34px;line-height:1">&#9654;</div>Video</div>`;
      // A custom picture (older sections) gets the ▶ drawn over it here; the generated thumbnail has it built in.
      const play = b.thumb ? `<div style="margin-top:-62px;margin-bottom:14px;text-align:center"><span style="display:inline-block;width:48px;height:48px;line-height:48px;border-radius:50%;background:rgba(255,255,255,.9);color:#111;font-size:20px;text-align:center">&#9654;</span></div>` : "";
      return `<a href="${esc(href || "#")}" style="display:block;text-decoration:none">${img}${play}</a>${
        b.caption ? `<div style="font-family:${f};font-size:14px;color:${theme.text};text-align:${b.align};padding:8px 24px">${esc(m(b.caption))}</div>` : ""
      }`;
    }
    case "countdown": {
      const base = (ctx.site_url || "").replace(/\/+$/, "");
      const img = `<img src="${esc(countdownSrc(b, base, ctx.shop_timezone || DEFAULT_TIMEZONE))}" width="${COUNTDOWN_SIZE.width}" alt="${esc(countdownAlt(b))}" style="display:inline-block;width:${COUNTDOWN_SIZE.width}px;max-width:100%;height:auto;border:0">`;
      const href = b.href && b.href !== "https://" ? m(b.href) : "";
      return `${b.heading ? `<div style="font-family:${f};font-size:20px;font-weight:700;color:${col(b.color, theme.text)};text-align:center;margin-bottom:14px">${esc(m(b.heading))}</div>` : ""}<div style="text-align:center">${href ? `<a href="${esc(href)}">${img}</a>` : img}</div>`;
    }
    case "collection": {
      const c = col(b.color, theme.text);
      if (b.collections) {
        // A grid of collection cards: picture, name, button.
        const cols = b.columns ?? 3;
        const w = Math.floor(100 / cols);
        const gap = b.spacing === false ? 0 : 8;
        const list: (EmailCollection | null)[] = b.collections.length ? b.collections : Array.from({ length: cols }, () => null);
        const card = (x: EmailCollection | null, cw = w) => {
          const out = shaper(x?.image ?? "", "square", theme.width / cols);
          const img = b.showImage === false ? "" : x?.image ? `<img src="${esc(out.src)}"${out.attr} alt="" style="display:block;width:100%;max-width:100%;aspect-ratio:1/1;object-fit:cover;border:0">` : PLACEHOLDER("&nbsp;", 60);
          const href = x?.href || "#";
          return `<td valign="top" width="${cw}%" style="padding:${gap}px;text-align:${b.align}"><a href="${esc(href)}" style="display:block;text-decoration:none;color:${c}">${img}
${b.showTitle !== false ? `<div style="font-family:${fontCss(b.titleFont, f)};font-size:${b.titleSize ?? 18}px;font-weight:700;margin-top:10px;color:${c}">${esc(x ? x.title : "Collection title")}</div>` : ""}</a>
${b.showButton !== false && b.buttonText ? `<div style="margin-top:10px">${btnHtml(m(b.buttonText), href, col(b.buttonBg, "#111111"), col(b.buttonColor, "#ffffff"), f, { shape: b.buttonShape ?? "square", size: 14 })}</div>` : ""}</td>`;
        };
        const rows: string[] = [];
        for (let i = 0; i < list.length; i += cols) {
          const slice = list.slice(i, i + cols);
          rows.push(slice.length < cols ? centredRow(cols, slice.map((x) => card(x, Math.floor(100 / slice.length)))) : `<tr>${slice.map((x) => card(x)).join("")}</tr>`);
        }
        const head = b.title ? `<div style="font-family:${fontCss(b.titleFont, f)};font-size:24px;font-weight:700;color:${c};text-align:${b.align};padding:0 ${gap}px 8px">${esc(m(b.title))}</div>` : "";
        return `${head}<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;table-layout:fixed">${rows.join("")}</table>`;
      }
      return `<div style="text-align:${b.align}">${b.image ? `<img src="${esc(b.image)}" alt="" style="display:block;width:100%;height:auto;border:0">` : PLACEHOLDER("Collection image", 80)}
<div style="font-family:${f};font-size:24px;font-weight:700;color:${c};margin-top:16px">${esc(m(b.title))}</div>
${b.text ? `<div style="font-family:${f};font-size:15px;line-height:1.6;color:${c};margin-top:6px">${richText(m(b.text))}</div>` : ""}
${b.buttonText ? `<div style="margin-top:16px">${btnHtml(m(b.buttonText), m(b.href), "#111111", "#ffffff", f)}</div>` : ""}</div>`;
    }
    case "giftcard": {
      const bg = col(b.cardBg, "#111111");
      const fg = col(b.cardColor, "#ffffff");
      const art = b.image ? `<img src="${esc(b.image)}" alt="" style="display:inline-block;width:100%;max-width:340px;height:auto;border:0;border-radius:14px">` : "";
      return `<div style="text-align:${b.align}">${art || `<div style="display:inline-block;width:100%;max-width:340px;background:${bg};color:${fg};border-radius:14px;padding:26px 24px;text-align:left;font-family:${f};box-sizing:border-box">
<div style="font-size:13px;letter-spacing:1px;text-transform:uppercase;opacity:.85">${esc(m("{{shop_name}}"))}</div>
<div style="font-size:34px;font-weight:700;margin-top:34px">${esc(m(b.amount))}</div>
<div style="font-size:13px;opacity:.85">Gift card</div></div>`}
<div style="font-family:${f};font-size:22px;font-weight:700;color:${theme.text};margin-top:18px">${esc(m(b.title))}</div>
${b.text ? `<div style="font-family:${f};font-size:15px;line-height:1.6;color:${theme.text};margin-top:6px">${richText(m(b.text))}</div>` : ""}
${b.buttonText ? `<div style="margin-top:16px">${btnHtml(m(b.buttonText), m(b.href), "#111111", "#ffffff", f, { width: buttonWidthOf(b.buttonWidth) })}</div>` : ""}</div>`;
    }
    case "discount": {
      const c = col(b.color, theme.text);
      const code = m(b.code || "{{discount_code}}");
      // Picked discounts link to /discount/CODE (saves the code, opens the store page); older sections keep their own link.
      const href = b.discountId || !b.href || b.href === "https://" ? discountHref((ctx.site_url || "").replace(/\/+$/, ""), code, b.redirect) : m(b.href);
      const on = (v: boolean | undefined) => v !== false;
      // The code is always shown (showCode is no longer read): the customer types it at checkout.
      return `<div style="text-align:${b.align};font-family:${f};color:${c}">
${b.showHeader && b.header ? `<div style="font-size:13px;letter-spacing:1.5px;text-transform:uppercase;margin-bottom:8px;opacity:.8">${esc(m(b.header))}</div>` : ""}
${on(b.showTitle) && b.title ? `<div style="font-size:24px;font-weight:700">${esc(m(b.title))}</div>` : ""}
${on(b.showDescription) && b.text ? `<div style="font-size:15px;line-height:1.6;margin-top:6px">${richText(m(b.text))}</div>` : ""}
<div style="display:inline-block;margin-top:16px;border:2px dashed ${col(b.accent, c)};padding:12px 26px;font-size:22px;font-weight:700;letter-spacing:2px">${esc(code)}</div>
${on(b.showButton) && b.buttonText ? `<div style="margin-top:16px">${btnHtml(m(b.buttonText), href, col(b.buttonBg ?? b.accent, "#111111"), col(b.buttonColor, "#ffffff"), f, { shape: b.buttonShape, width: buttonWidthOf(b.buttonWidth) })}</div>` : ""}
${b.showRequirements && b.requirements ? `<div style="font-size:12px;line-height:1.5;margin-top:12px;opacity:.75">${esc(b.requirements)}</div>` : ""}</div>`;
    }
    case "imagetext": {
      const st = tbStyle(b, theme, f);
      const showImg = true; // always shown (older sections could hide it)
      const showTxt = b.showText !== false;
      const showBtn = b.showButton !== false && Boolean(b.buttonText);
      const a = b.align ?? (ctx.__dir === "rtl" ? "right" : "left");
      const imgHtml = showImg ? imageEl(b.image, m(b.alt ?? ""), b.imageShape ?? "square", b.imageHref ? m(b.imageHref) : "", shaper, mobile ? theme.width : theme.width / 2) : "";
      const txtHtml = `<div style="font-family:${st.font};color:${st.color};text-align:${a}">
${b.heading ? `<div style="font-size:22px;font-weight:700;line-height:1.25;margin-bottom:8px">${esc(m(b.heading))}</div>` : ""}
${showTxt ? `<div style="font-size:${st.size}px;line-height:1.6">${rich(b.text, st.link)}</div>` : ""}
${showBtn ? `<div style="margin-top:14px">${btnHtml(editing ? b.buttonText : m(b.buttonText), m(b.href || "#"), st.btnBg, st.btnColor, st.btnFont, { ...st.btnOpts, edit: editing ? "buttonText" : false })}</div>` : ""}</div>`;
      if (!showImg) return txtHtml;
      // Phones: picture on top, then the text, so the picture comes first in the HTML. On a
      // desktop the table's own dir puts it on the chosen side; the cells read in the email's direction.
      if (mobile) return `${imgHtml}<div style="padding-top:16px">${txtHtml}</div>`;
      const dir = ctx.__dir === "rtl" ? "rtl" : "ltr";
      const cell = (html: string) => `<td class="es-col" width="50%" valign="middle" dir="${dir}" style="padding:0 8px">${html}</td>`;
      return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" dir="${b.imageSide === "right" ? "rtl" : "ltr"}" style="table-layout:fixed"><tr>${cell(imgHtml)}${cell(txtHtml)}</tr></table>`;
    }
    case "columns": {
      const st = tbStyle(b, theme, f);
      const a = b.align ?? (ctx.__dir === "rtl" ? "right" : "left");
      const gap = b.spacing === false ? 0 : 8;
      const items = (b.items.length ? b.items : [{ image: "", title: "", text: "", href: "" }]).slice(0, 3);
      const w = Math.floor(100 / items.length);
      const col1 = (it: ColumnItem, i: number) => {
        const img = it.showImage !== false ? imageEl(it.image, m(it.alt ?? ""), b.imageShape ?? "none", it.imageHref ? m(it.imageHref) : "", shaper, theme.width / items.length) : "";
        const label = it.buttonText ?? "";
        const txt = `${it.title ? `<div style="font-size:17px;font-weight:700;margin-top:10px">${esc(m(it.title))}</div>` : ""}
${it.showText !== false ? `<div style="font-size:${st.size}px;line-height:1.55;margin-top:10px">${rich(it.text, st.link, `items.${i}.text`)}</div>` : ""}
${it.showButton !== false && label ? `<div style="margin-top:12px">${btnHtml(editing ? label : m(label), m(it.href || "#"), st.btnBg, st.btnColor, st.btnFont, { ...st.btnOpts, edit: editing ? `items.${i}.buttonText` : false })}</div>` : ""}`;
        const body = b.position === "bottom" ? `${txt}<div style="margin-top:12px">${img}</div>` : `${img}${txt}`;
        return `<div style="font-family:${st.font};color:${st.color};text-align:${a}">${body}</div>`;
      };
      if (mobile) return items.map((it, i) => `<div style="padding:${gap}px 0">${col1(it, i)}</div>`).join("");
      const cells = items.map((it, i) => `<td class="es-col" valign="top" width="${w}%" style="padding:${gap}px">${col1(it, i)}</td>`).join("");
      return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="table-layout:fixed"><tr>${cells}</tr></table>`;
    }
    case "html": {
      const html = (b.html || "").trim();
      if (!html)
        return editing
          ? `<div style="background:#f3f4f6;padding:46px 0;text-align:center;color:#9ca3af;font:600 13px sans-serif"><div style="font:700 30px monospace;line-height:1">{/}</div><div style="margin-top:8px">Custom Liquid</div></div>`
          : "";
      // Liquid (lib/email-liquid): output escaped unless | raw, no includes, time/size limits.
      // The source is cleaned when the template is saved, and what it renders to goes
      // through the same sanitizer (lib/email-sanitize) — on the canvas and in the email.
      if (b.engine !== "liquid") return cleanCustomHtml(applyMergeTags(html, ctx, (v) => esc(v).replace(/'/g, "&#39;")), editing);
      const out = renderLiquid(html, ctx);
      if (out.error)
        return editing
          ? `<div style="background:#fef2f2;border:1px solid #fecaca;border-radius:8px;padding:12px 14px;color:#b91c1c;font:13px/1.5 sans-serif"><b>Liquid error:</b> ${esc(out.error)}</div>`
          : "";
      return cleanCustomHtml(out.html, editing);
    }
    default:
      return "";
  }
}

/**
 * A grid's last row when it has fewer cards than columns: the cards keep their
 * column width and sit in the middle, the way storefront grids do.
 */
function centredRow(cols: number, cells: string[]): string {
  const width = Math.round((cells.length * 100) / cols);
  return `<tr><td colspan="${cols}" align="center" style="padding:0"><table role="presentation" width="${width}%" align="center" cellpadding="0" cellspacing="0" style="border-collapse:collapse;table-layout:fixed;margin:0 auto"><tr>${cells.join("")}</tr></table></td></tr>`;
}

// ---- Validation --------------------------------------------------------------
/**
 * What stops an email from being sent (errors) or should be looked at first
 * (warnings), each tied to the section it is about. The editor shows them live;
 * the send and schedule actions refuse while there is an error.
 */
export type EmailIssue = { code: string; level: "error" | "warning"; blockId?: string };

/**
 * What the store says right now about the products and discounts an email uses
 * (see catalogStatusAction). Left out, those checks are skipped.
 */
export type CatalogStatus = {
  /** By product key: "partial" = some of its variants can't be bought. A key that is missing is gone. */
  products: Record<string, "available" | "partial" | "unavailable">;
  /** By discount id; a missing id was deleted. */
  discounts: Record<string, { active: boolean; updatedAt: string }>;
};

/** The product keys and discount ids a template uses, for catalogStatusAction. */
export function catalogRefs(t: EmailTemplate): { products: string[]; discounts: string[] } {
  const products = new Set<string>();
  const discounts = new Set<string>();
  for (const b of t.blocks) {
    if (b.hidden) continue;
    if (b.type === "products" && b.source !== "dynamic") for (const p of b.items) if (p.id) products.add(p.id);
    if (b.type === "discount" && b.discountId) discounts.add(b.discountId);
  }
  return { products: [...products], discounts: [...discounts] };
}

/**
 * `strict` is the check Review and the send actions run: a button with no link
 * is then an error, not a warning.
 */
export function validateEmail(t: EmailTemplate, o: { segmentId: string | null; subject?: string; catalog?: CatalogStatus | null; strict?: boolean }): { errors: EmailIssue[]; warnings: EmailIssue[] } {
  const errors: EmailIssue[] = [];
  const warnings: EmailIssue[] = [];
  if (!o.segmentId) errors.push({ code: "choose_segment", level: "error" });
  if (!(o.subject ?? t.subject).trim()) errors.push({ code: "subject_required", level: "error" });
  if (!t.blocks.some((b) => b.type === "footer") && !JSON.stringify(t.blocks).includes("{{unsubscribe_url}}"))
    errors.push({ code: "unsubscribe_link_required", level: "error" });
  const noLink = (h: string | undefined) => !h || h === "#" || h === "https://" || h === "http://";
  for (const b of t.blocks) {
    if (b.hidden) continue;
    const cat = o.catalog;
    if (b.type === "products" && b.source !== "dynamic") {
      if (b.items.length === 0) errors.push({ code: "add_products", level: "error", blockId: b.id });
      if (cat) {
        const st = b.items.filter((p) => p.id).map((p) => cat.products[p.id as string] ?? "unavailable");
        if (st.includes("unavailable")) errors.push({ code: "product_unavailable", level: "error", blockId: b.id });
        else if (st.includes("partial")) warnings.push({ code: "product_partly_unavailable", level: "warning", blockId: b.id });
      }
    }
    if (b.type === "products" && b.source === "dynamic" && dynamicSpec(b).scope === "collection" && !dynamicSpec(b).handle)
      errors.push({ code: "choose_collection", level: "error", blockId: b.id });
    if (b.type === "collection" && (b.collections ? b.collections.length === 0 : !b.handle && !/^https?:\/\/[^/]+\/./.test(b.href)))
      errors.push({ code: "choose_collection", level: "error", blockId: b.id });
    if (b.type === "discount") {
      if (!b.discountId && !b.code.trim()) errors.push({ code: "choose_discount", level: "error", blockId: b.id });
      if (b.discountId && cat) {
        const d = cat.discounts[b.discountId];
        if (!d || !d.active) errors.push({ code: "discount_unavailable", level: "error", blockId: b.id });
        else if (b.discountStamp && d.updatedAt && new Date(d.updatedAt).getTime() !== new Date(b.discountStamp).getTime())
          warnings.push({ code: "discount_changed", level: "warning", blockId: b.id });
      }
    }
    if (b.type === "giftcard" && !b.productId && noLink(b.href)) errors.push({ code: "choose_gift_card", level: "error", blockId: b.id });
    if (b.type === "html" && b.engine === "liquid" && b.html.trim() && liquidError(b.html)) errors.push({ code: "liquid_error", level: "error", blockId: b.id });
    if (b.type === "button" && noLink(b.href)) (o.strict ? errors : warnings).push({ code: o.strict ? "button_link_required" : "link_empty", level: o.strict ? "error" : "warning", blockId: b.id });
  }
  return { errors, warnings };
}

/** A footer's social links in network order, older footers' Facebook/Instagram/TikTok included. */
export function footerSocials(b: Extract<EmailBlock, { type: "footer" }>): { net: SocialNetwork; url: string }[] {
  const urls: Record<string, string> = { facebook: b.facebook ?? "", instagram: b.instagram ?? "", tiktok: b.tiktok ?? "", ...(b.socials ?? {}) };
  return SOCIAL_NETWORKS.flatMap((net) => {
    const url = (urls[net.key] ?? "").trim();
    return /^https?:\/\/\S+$/i.test(url) ? [{ net, url }] : [];
  });
}

/**
 * The Custom Liquid section's output cleaner (lib/email-sanitize, sanitize-html).
 * It isn't imported here so that the browser only downloads it for templates
 * that have such a section: lib/email-sanitize fills this slot when it loads.
 * Server code that sends imports lib/email-sanitize; without it, rendering a
 * Custom Liquid section on the server throws instead of sending unclean HTML.
 */
let sanitizer: ((html: string) => string) | null = null;
export function setEmailSanitizer(fn: (html: string) => string): void {
  sanitizer = fn;
}
export const emailSanitizerReady = (): boolean => sanitizer != null;
/** Does this template have a Custom Liquid section with something in it (so it needs the sanitizer)? */
export const needsEmailSanitizer = (t: Pick<EmailTemplate, "blocks"> | null | undefined): boolean =>
  !!t?.blocks?.some((b) => b.type === "html" && !!(b.html || "").trim());

function cleanCustomHtml(html: string, editing: boolean): string {
  if (sanitizer) return sanitizer(html);
  if (typeof window === "undefined") throw new Error("email_sanitizer_not_loaded");
  // In the browser, while lib/email-sanitize is still loading.
  return editing ? `<div style="background:#f3f4f6;padding:46px 0;text-align:center;color:#9ca3af;font:600 13px sans-serif">…</div>` : "";
}

export function blockHtml(b: EmailBlock, theme: EmailTheme, ctx: MergeContext): string {
  if (b.hidden) return "";
  if (b.type === "countdown") b = upgradeCountdown(b);
  const [dy, dx] = defaultPad(b.type);
  const py = b.padY ?? dy;
  const px = b.padX ?? dx;
  const pad = b.padSides
    ? `${b.padTop ?? py}px ${b.padRight ?? px}px ${b.padBottom ?? py}px ${b.padLeft ?? px}px`
    : `${py}px ${px}px`;
  // Older footers had a thin rule above them; keep it for them.
  const rule = b.type === "footer" && !b.background ? "border-top:1px solid #eceef1;" : "";
  return `<tr><td style="padding:${pad};${b.background ? `background:${col(b.background, "transparent")};` : ""}${rule}">${blockInner(b, theme, ctx)}</td></tr>`;
}

/** The content box's own style (background, border, corners). */
export function cardStyle(theme: EmailTheme): string {
  const border = theme.border ? `border:1px solid ${col(theme.border, "#e5e7eb")};` : "";
  return `background:${col(theme.cardBg, "#ffffff")};border-radius:${theme.radius ?? 16}px;overflow:hidden;${border}`;
}

/** Render a template to a full, responsive HTML email document. */
/** The words of an email (no links or merge tags), to tell its language's direction. */
function emailWords(t: EmailTemplate): string {
  const keys = new Set(["text", "heading", "title", "buttonText", "caption", "header", "legal"]);
  const out: string[] = [t.subject, t.preheader];
  const walk = (v: unknown, key = "") => {
    if (typeof v === "string") {
      if (keys.has(key)) out.push(v);
    } else if (Array.isArray(v)) v.forEach((x) => walk(x, key === "items" ? "" : key));
    else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) walk(x, k);
  };
  walk(t.blocks);
  return out.join(" ").replace(/\{\{[^}]*\}\}|https?:\/\/\S+/g, " ");
}

/** The email's text direction: its own setting, or rtl when Arabic letters outnumber Latin ones. */
export function emailDir(t: EmailTemplate): "ltr" | "rtl" {
  if (t.theme.dir === "ltr" || t.theme.dir === "rtl") return t.theme.dir;
  const words = emailWords(t);
  const arabic = (words.match(/[\u0600-\u06FF\u0750-\u077F\uFB50-\uFDFF\uFE70-\uFEFF]/g) ?? []).length;
  const latin = (words.match(/[A-Za-z]/g) ?? []).length;
  return arabic > latin ? "rtl" : "ltr";
}

export function renderEmailHtml(t: EmailTemplate, ctx: MergeContext = SAMPLE_CONTEXT): string {
  const theme = t.theme;
  const dir = emailDir(t);
  ctx = { ...ctx, __dir: dir };
  const body = t.blocks.map((b) => blockHtml(b, theme, ctx)).join("");
  const preheader = t.preheader
    ? `<div style="display:none;max-height:0;overflow:hidden;opacity:0">${esc(applyMergeTags(t.preheader, ctx))}</div>`
    : "";
  return `<!doctype html><html dir="${dir}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"><title>${esc(
    applyMergeTags(t.subject, ctx),
  )}</title><style>@media only screen and (max-width:${theme.width + 40}px){.email-card{width:100%!important}.es-col{display:block!important;width:100%!important;box-sizing:border-box}}</style></head>
<body dir="${dir}" style="margin:0;padding:0;background:${col(theme.pageBg, "#f3f4f6")}">${preheader}
<table role="presentation" dir="${dir}" width="100%" cellpadding="0" cellspacing="0" style="background:${col(theme.pageBg, "#f3f4f6")}">
<tr><td align="center" style="padding:24px 12px">
<table role="presentation" class="email-card" dir="${dir}" width="${theme.width}" cellpadding="0" cellspacing="0" style="width:${theme.width}px;max-width:100%;${cardStyle(theme)}">
${body}
</table>
</td></tr></table>
</body></html>`;
}

// ---- Dynamic products -------------------------------------------------------
/** The product lists a template's "dynamic" sections need, as dynamicKey()s. */
export function dynamicKeys(t: EmailTemplate): string[] {
  return [...new Set(t.blocks.flatMap((b) => (b.type === "products" && b.source === "dynamic" ? [dynamicKey(dynamicSpec(b))] : [])))];
}

/** How many products a Dynamic section shows. */
export function dynamicCount(b: { limit?: number; columns?: number; display?: DynamicDisplay }): number {
  return Math.min(DYNAMIC_MAX, Math.max(1, b.limit ?? (b.display ? DYNAMIC_DEFAULT : b.columns ?? 2)));
}

/** Does the template have a section picked per recipient (Similar / Complementary)? */
export function hasPersonalProducts(t: EmailTemplate): boolean {
  return t.blocks.some((b) => b.type === "products" && b.source === "dynamic" && !b.hidden && isPersonal(dynamicSpec(b).display));
}

/**
 * Fill every "dynamic" product section from `lists` (by dynamicKey). A plain
 * array is the newest products, for every section (older callers).
 */
export function fillDynamicProducts(t: EmailTemplate, lists: EmailProduct[] | Record<string, EmailProduct[]>): EmailTemplate {
  if (!t.blocks.some((b) => b.type === "products" && b.source === "dynamic")) return t;
  const pick = (k: string) => (Array.isArray(lists) ? lists : lists[k] ?? []);
  return {
    ...t,
    blocks: t.blocks.map((b) =>
      b.type === "products" && b.source === "dynamic" ? { ...b, items: pick(dynamicKey(dynamicSpec(b))).slice(0, dynamicCount(b)) } : b,
    ),
  };
}

// ---- Section factory ----------------------------------------------------------
let seq = 0;
export function uid(): string {
  seq += 1;
  return `b${seq}_${Date.now().toString(36)}_${Math.floor(Math.random() * 1e6).toString(36)}`;
}

const inDays = (d: number) => new Date(Date.now() + d * 86_400_000).toISOString().slice(0, 16);

/** What "Add section" offers. `express` is a product section set up as "Buy now". */
export type SectionKind = EmailBlockType | "express";

/** A new section. `dir` is the email's direction: text that isn't centred starts on its side (right in an Arabic email). */
export function newBlock(type: SectionKind, dir: "ltr" | "rtl" = "ltr", tz: string = DEFAULT_TIMEZONE): EmailBlock {
  const id = uid();
  const start: Align = dir === "rtl" ? "right" : "left";
  switch (type) {
    case "logo":
      return { id, type, src: "", width: 140, align: "center", text: "{{shop_name}}", size: 25, color: "#333333", mode: "name", background: "#ffffff" };
    case "image":
      return { id, type, src: "", href: "", align: "center", alt: "", shape: "none" };
    case "heading":
      return { id, type, text: "Your headline here", align: "center", size: 28, color: "#111111" };
    case "text":
      return { id, type, text: "This is a text field. Add and edit content here.", align: "center", color: "#333333", size: 16 };
    case "button":
      return { id, type, text: "Shop now", href: "", align: "center", bg: "#111111", color: "#ffffff", shape: "rounded", size: 16 };
    case "divider":
      return { id, type, color: "#A1A1A1", thickness: 2, stroke: "solid", width: 100, align: "center" };
    case "spacer":
      return { id, type, height: 30, background: "#ffffff" };
    case "products":
      return { id, type, heading: "", columns: 2, items: [], source: "static", align: "center", showImage: true, showTitle: true, showPrice: true, showButton: false, buttonText: "Shop now", spacing: true };
    case "express":
      return {
        id,
        type: "products",
        express: true,
        heading: "",
        columns: 1,
        items: [],
        source: "static",
        align: "center",
        showImage: true,
        showTitle: true,
        showPrice: true,
        showButton: true,
        buttonText: "Check out now",
        buttonShape: "square",
        buttonWidth: "wide",
        checkoutNote: "",
        spacing: true,
      };
    case "footer":
      return {
        id,
        type,
        text: "",
        unsubscribe: true,
        background: "#000000",
        color: "#ffffff",
        layout: "compact",
        align: "center",
        socials: {},
      };
    case "video":
      return { id, type, thumb: "", href: "", align: "center", caption: "", background: "#FFFFFF" };
    case "countdown": {
      // Ends 24 hours from now on the store's clocks (to the minute), Futura, black on white, no padding.
      const end = epochToWall(Date.now() + 86_400_000, tz);
      return { id, type, heading: "", endsAt: end, endDate: end.slice(0, 10), endTime: end.slice(11, 16), href: "", font: "futura", color: "#000000", hideLabels: false, boxBg: "#111111", boxColor: "#ffffff", background: "#FFFFFF", padY: 0, padX: 0 };
    }
    case "collection":
      return {
        id,
        type,
        image: "",
        title: "",
        text: "",
        href: "",
        buttonText: "Shop now",
        align: "center",
        color: "#111111",
        collections: [],
        columns: 3,
        spacing: true,
        showImage: true,
        showTitle: true,
        showButton: true,
        buttonShape: "square",
      };
    case "giftcard":
      return { id, type, title: "Give the perfect gift", amount: "500 EGP", text: "Let them choose what they love.", href: "https://", buttonText: "Buy a gift card", cardBg: "#111111", cardColor: "#ffffff", align: "center" };
    case "discount":
      return {
        id,
        type,
        header: "Exclusive offer",
        title: "",
        code: "",
        text: "Use this code at checkout.",
        href: "",
        buttonText: "Shop now",
        align: "center",
        color: "#111111",
        accent: "#111111",
        showHeader: true,
        showTitle: true,
        showDescription: true,
        showCode: true,
        showButton: true,
        showRequirements: true,
        redirect: "/",
        buttonShape: "rounded",
      };
    case "imagetext":
      return {
        id,
        type,
        image: "",
        heading: "",
        text: "This is a text field. Add and edit content here.",
        href: "",
        buttonText: "Learn more",
        imageSide: "left",
        imageShape: "square",
        align: start,
        color: "#000000",
        linkColor: "#000000",
        textSize: 16,
        buttonSize: 14,
        buttonBg: "#000000",
        buttonColor: "#FFFFFF",
        buttonShape: "rounded",
      };
    case "columns":
      return {
        id,
        type,
        align: start,
        position: "top",
        spacing: true,
        color: "#000000",
        linkColor: "#000000",
        textSize: 16,
        buttonSize: 14,
        buttonBg: "#000000",
        buttonColor: "#FFFFFF",
        buttonShape: "rounded",
        items: [0, 1].map(() => ({ image: "", title: "", text: "This is a text field. Add and edit content here.", href: "", buttonText: "Learn more" })),
      };
    case "html":
      return { id, type, html: "", engine: "liquid" };
  }
}

/** Section names, in both languages, for the canvas tab and the settings panel. */
export const BLOCK_LABELS: Record<EmailBlockType, { en: string; ar: string }> = {
  logo: { en: "Header", ar: "الهيدر" },
  image: { en: "Image", ar: "صورة" },
  heading: { en: "Heading", ar: "عنوان" },
  text: { en: "Text", ar: "نص" },
  button: { en: "Button", ar: "زرار" },
  divider: { en: "Divider", ar: "فاصل" },
  spacer: { en: "Spacer", ar: "مسافة" },
  products: { en: "Product", ar: "منتج" },
  footer: { en: "Footer", ar: "الفوتر" },
  video: { en: "Video", ar: "فيديو" },
  countdown: { en: "Countdown", ar: "عدّ تنازلي" },
  collection: { en: "Collection", ar: "مجموعة" },
  giftcard: { en: "Gift card", ar: "كارت هدية" },
  discount: { en: "Discount", ar: "خصم" },
  imagetext: { en: "Image with text", ar: "صورة مع نص" },
  columns: { en: "Multicolumn", ar: "أعمدة" },
  html: { en: "Custom Liquid", ar: "Liquid مخصص" },
};

/** A section's name on the canvas and in its panel (an express checkout is a product section underneath). */
export function blockLabel(b: EmailBlock, ar: boolean): string {
  if (b.type === "products" && b.express) return ar ? "شراء سريع" : "Express checkout";
  return ar ? BLOCK_LABELS[b.type].ar : BLOCK_LABELS[b.type].en;
}

/** The "Add section" menu, in Shopify's groups. */
export const SECTION_GROUPS: { id: string; en: string; ar: string; items: { kind: SectionKind; en: string; ar: string }[] }[] = [
  {
    id: "elements",
    en: "Elements",
    ar: "عناصر",
    items: [
      { kind: "text", en: "Text", ar: "نص" },
      { kind: "heading", en: "Heading", ar: "عنوان" },
      { kind: "button", en: "Button", ar: "زرار" },
      { kind: "image", en: "Image", ar: "صورة" },
      { kind: "video", en: "Video", ar: "فيديو" },
      { kind: "countdown", en: "Countdown", ar: "عدّ تنازلي" },
      { kind: "divider", en: "Divider", ar: "فاصل" },
    ],
  },
  {
    id: "product",
    en: "Product",
    ar: "منتجات",
    items: [
      { kind: "products", en: "Product", ar: "منتج" },
      { kind: "collection", en: "Collection", ar: "مجموعة" },
      { kind: "express", en: "Express checkout", ar: "شراء سريع" },
      { kind: "giftcard", en: "Gift card", ar: "كارت هدية" },
      { kind: "discount", en: "Discount", ar: "خصم" },
    ],
  },
  {
    id: "layout",
    en: "Layout",
    ar: "تخطيط",
    items: [
      { kind: "imagetext", en: "Image with text", ar: "صورة مع نص" },
      { kind: "columns", en: "Multicolumn", ar: "أعمدة" },
      { kind: "spacer", en: "Spacer", ar: "مسافة" },
    ],
  },
  {
    id: "custom",
    en: "Custom",
    ar: "مخصص",
    items: [
      { kind: "html", en: "Custom Liquid", ar: "Liquid مخصص" },
      { kind: "logo", en: "Header", ar: "الهيدر" },
    ],
  },
];

// ---- Starter templates ------------------------------------------------------
function tpl(id: string, name: string, subject: string, preheader: string, blocks: EmailBlock[], theme: EmailTheme = DEFAULT_THEME): EmailTemplate {
  return { id, name, subject, preheader, theme: { ...theme }, blocks, updatedAt: 0 };
}
// Distributive omit so each union member keeps its own props (a plain
// Omit<Union, "id"> would collapse to just the shared keys).
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
let s = 0;
const b = (block: DistributiveOmit<EmailBlock, "id">) => ({ ...block, id: `s${s++}` }) as EmailBlock;

// Pieces the new templates share.
const BLACK = "#000000";
const WHITE = "#ffffff";
const header = (bg = WHITE, color = "#333333") => b({ type: "logo", src: "", width: 140, align: "center", text: "{{shop_name}}", size: 30, color, background: bg });
const footer = () => b({ type: "footer", text: "", unsubscribe: true, background: BLACK, color: WHITE, layout: "compact", align: "center", socials: {} });
const h = (text: string, size: number, color: string, bg?: string, align: Align = "center", italic = false) =>
  b({ type: "heading", text, align, size, color, background: bg, italic, padY: bg ? 18 : undefined });
const p = (text: string, color: string, bg?: string, align: Align = "center", size = 15) => b({ type: "text", text, align, color, background: bg, size });
const btn = (text: string, bg = BLACK, color = WHITE, sectionBg?: string, outline = false) =>
  b({ type: "button", text, href: "https://", align: "center", bg, color, radius: 0, outline, background: sectionBg, padY: 18 });
const withBg = (blk: EmailBlock, bg: string) => ({ ...blk, background: bg }) as EmailBlock;
const img = (bg?: string) => b({ type: "image", src: "", href: "https://", align: "center", background: bg });
const grid = (heading: string, columns: 1 | 2 | 3, extra: Partial<Extract<EmailBlock, { type: "products" }>> = {}) =>
  b({ type: "products", heading, columns, items: [], source: "static", align: "center", showImage: true, showTitle: true, showPrice: true, showButton: false, buttonText: "Shop now", spacing: true, ...extra } as never);

export function starterTemplates(): EmailTemplate[] {
  s = 0;
  return [
    // ---- the originals (their ids are what older stores were seeded with) ----
    tpl("welcome", "Welcome", "Welcome to {{shop_name}} 🎉", "A little gift to get you started", [
      b({ type: "logo", src: "", width: 140, align: "center", text: "{{shop_name}}", size: 28, color: "#111111" }),
      b({ type: "heading", text: "Welcome, {{first_name}} 👋", align: "center", size: 26, color: "#111111" }),
      b({ type: "text", text: "Thanks for joining **{{shop_name}}**. Here's **10% off** your first order.", align: "center", color: "#4b5563" }),
      b({ type: "heading", text: "{{discount_code}}", align: "center", size: 22, color: "#111111" }),
      b({ type: "button", text: "Start shopping", href: "https://", align: "center", bg: "#111111", color: "#ffffff", radius: 10 }),
      b({ type: "footer", text: "", unsubscribe: true }),
    ]),
    tpl("sale", "Big sale", "Up to 50% off — today only", "Your favorites are on sale", [
      b({ type: "image", src: "", href: "https://", align: "center" }),
      b({ type: "heading", text: "The sale is on 🔥", align: "center", size: 28, color: "#111111" }),
      b({ type: "text", text: "Up to **50% off** across the store. Ends tonight.", align: "center", color: "#4b5563" }),
      b({ type: "button", text: "Shop the sale", href: "https://", align: "center", bg: "#e11d48", color: "#ffffff", radius: 10 }),
      grid("Trending now", 3),
      b({ type: "footer", text: "", unsubscribe: true }),
    ]),
    tpl("abandoned", "Abandoned cart", "You left something behind 🛒", "Complete your order before it sells out", [
      b({ type: "logo", src: "", width: 140, align: "center", text: "{{shop_name}}", size: 28, color: "#111111" }),
      b({ type: "heading", text: "Still thinking it over?", align: "center", size: 24, color: "#111111" }),
      b({ type: "text", text: "Your cart is waiting, {{first_name}}. Grab it before it's gone.", align: "center", color: "#4b5563" }),
      grid("In your cart", 2),
      b({ type: "button", text: "Finish checkout", href: "https://", align: "center", bg: "#111111", color: "#ffffff", radius: 10 }),
      b({ type: "footer", text: "", unsubscribe: true }),
    ]),
    tpl("vip", "VIP offer", "A thank-you, {{first_name}} 💜", "Because you're one of our best", [
      b({ type: "heading", text: "You're a VIP 💜", align: "center", size: 26, color: "#111111" }),
      b({ type: "text", text: "You've placed **{{order_count}}** orders with us. Here's an exclusive **15% off**.", align: "center", color: "#4b5563" }),
      b({ type: "heading", text: "{{discount_code}}", align: "center", size: 22, color: "#7c3aed" }),
      b({ type: "button", text: "Shop as a VIP", href: "https://", align: "center", bg: "#7c3aed", color: "#ffffff", radius: 10 }),
      b({ type: "footer", text: "", unsubscribe: true }),
    ]),
    tpl("newsletter", "Newsletter", "New in this week ✨", "Fresh arrivals just for you", [
      header(),
      h("This week at {{shop_name}}", 30, BLACK),
      p("Hand-picked pieces, stories from the team, and what's coming next.", "#333333"),
      b({ type: "imagetext", image: "", heading: "Behind the scenes", text: "How our newest pieces were made.", href: "https://", buttonText: "Read more", imageSide: "left", color: BLACK, padY: 20 }),
      b({ type: "imagetext", image: "", heading: "Styling notes", text: "Three ways to wear this season's favourite.", href: "https://", buttonText: "See the looks", imageSide: "right", color: BLACK, padY: 20 }),
      grid("New this week", 3),
      footer(),
    ], CLEAN_THEME),
    tpl("blank", "Blank", "", "", [header(), footer()], CLEAN_THEME),

    // ---- featured: Black Friday / Cyber Monday ----
    tpl("bfcm-sale", "Black Friday", "Black Friday is here 🖤", "Our biggest sale of the year starts now", [
      header(BLACK, WHITE),
      h("BLACK\nFRIDAY", 56, WHITE, BLACK),
      p("Our biggest sale of the year. Up to **50% off** everything, this weekend only.", "#d4d4d4", BLACK),
      withBg(btn("SHOP THE SALE", WHITE, BLACK, BLACK), BLACK),
      b({ type: "spacer", height: 24, background: BLACK }),
      grid("Best sellers", 2),
      footer(),
    ], CLEAN_THEME),
    tpl("bfcm-cyber", "Cyber Monday", "Cyber Monday: last chance ⚡", "The deals end at midnight", [
      header(),
      b({ type: "countdown", heading: "Deals end in", endsAt: inDays(1), endDate: inDays(1).slice(0, 10), endTime: "12:00", font: "futura", color: WHITE, background: BLACK, boxBg: BLACK, boxColor: WHITE, padY: 28 }),
      h("CYBER MONDAY", 44, WHITE, BLACK),
      p("One last day to save. Use the code below at checkout.", "#d4d4d4", BLACK),
      b({ type: "discount", title: "", code: "{{discount_code}}", text: "", href: "https://", buttonText: "Use my code", align: "center", color: WHITE, accent: WHITE, buttonColor: BLACK, background: BLACK }),
      footer(),
    ], CLEAN_THEME),

    // ---- announcements ----
    tpl("new-product", "New product", "Introducing our latest product", "The wait is finally over", [
      p("INTRODUCING", WHITE, BLACK, "left", 11),
      h("OUR LATEST\nPRODUCT", 44, WHITE, BLACK, "left", true),
      b({ type: "divider", color: "#555555", background: BLACK, padY: 14 }),
      p("The wait is finally over.\n\nBy listening to your feedback, we've crafted a product that truly fits your needs.\n\nDiscover our latest creation.", WHITE, BLACK, "left", 14),
      withBg(img(), BLACK),
      withBg(btn("SHOP NOW", WHITE, BLACK, BLACK), BLACK),
      footer(),
    ], CLEAN_THEME),
    tpl("save-the-date", "Save the date", "Save the date 📅", "Something special is coming", [
      p("SAVE THE DATE", WHITE, BLACK, "left", 11),
      img(),
      h("Mark your calendar", 32, BLACK),
      p("We're hosting something special and you're invited. More details soon.", "#333333"),
      btn("ADD TO CALENDAR", BLACK, WHITE, undefined, true),
      footer(),
    ], CLEAN_THEME),
    tpl("shop-local", "Shop local", "Your support means the world", "Thank you for shopping local", [
      header(BLACK, WHITE),
      withBg(img(), BLACK),
      h("Your support means\nthe world to us", 34, "#333333"),
      p("Every order supports a small local team. Thank you for being part of our story.", "#555555"),
      btn("VISIT THE STORE"),
      footer(),
    ], CLEAN_THEME),
    tpl("announcement", "Announcement", "News from {{shop_name}}", "Something we wanted you to hear first", [
      header(),
      h("Big news 📣", 34, BLACK),
      p("Share an update with your customers — a new store, new hours, or a new collection.", "#333333"),
      btn("LEARN MORE"),
      footer(),
    ], CLEAN_THEME),

    // ---- holidays and occasions ----
    tpl("holiday", "Holiday sale", "Our holiday sale starts now 🎁", "Gifts for everyone on your list", [
      header(),
      img(),
      h("Happy holidays", 36, "#b91c1c"),
      p("Celebrate with **20% off** sitewide. Use the code below at checkout.", "#333333"),
      b({ type: "discount", title: "", code: "{{discount_code}}", text: "", href: "https://", buttonText: "Shop gifts", align: "center", color: "#b91c1c", accent: "#b91c1c" }),
      grid("Gift ideas", 3),
      footer(),
    ], CLEAN_THEME),
    tpl("ramadan", "Ramadan Kareem", "Ramadan Kareem from {{shop_name}} 🌙", "Our Ramadan collection is here", [
      header("#0f2a24", "#e9d8a6"),
      h("Ramadan Kareem", 40, "#e9d8a6", "#0f2a24"),
      p("Wishing you and your family a blessed month. Discover our Ramadan collection.", "#e5e7eb", "#0f2a24"),
      withBg(btn("SHOP THE COLLECTION", "#e9d8a6", "#0f2a24", "#0f2a24"), "#0f2a24"),
      grid("", 2),
      footer(),
    ], CLEAN_THEME),
    tpl("giftguide", "Gift guide", "The gift guide is here 🎁", "Something for everyone", [
      header(),
      h("The gift guide", 36, BLACK),
      p("Thoughtful picks for everyone on your list.", "#333333"),
      b({ type: "columns", align: "center", color: BLACK, items: [
        { image: "", title: "For her", text: "", href: "https://" },
        { image: "", title: "For him", text: "", href: "https://" },
        { image: "", title: "Under 500", text: "", href: "https://" },
      ] }),
      b({ type: "giftcard", title: "Not sure? Send a gift card", amount: "500 EGP", text: "Let them pick what they love.", href: "https://", buttonText: "Buy a gift card", cardBg: BLACK, cardColor: WHITE, align: "center" }),
      footer(),
    ], CLEAN_THEME),

    // ---- newsletters ----
    tpl("reengage", "Subscriber re-engagement", "Do you still want to hear from us?", "We miss you", [
      header(),
      p("Hi {{first_name}},\n\nIt's been a while since you've opened an email from us. Are you still interested in receiving news and updates from {{shop_name}}?\n\nIf not, no worries — you can easily unsubscribe. You're welcome back anytime!\n\n**— The {{shop_name}} team**", "#333333", undefined, "left", 14),
      b({ type: "divider", color: "#999999" }),
      p("*See what's new*", "#333333", undefined, "left", 13),
      b({ type: "divider", color: "#999999" }),
      p("*Catch restocked favorites*", "#333333", undefined, "left", 13),
      b({ type: "divider", color: "#999999" }),
      p("*Shop our sale*", "#333333", undefined, "left", 13),
      footer(),
    ], CLEAN_THEME),
    tpl("thankyou", "Thank you", "Thank you, {{first_name}} 💛", "We're so glad you're here", [
      header(),
      h("Thank you for\nshopping with us", 32, BLACK),
      p("Every order means the world to our team. We hope you love it as much as we do.", "#333333"),
      grid("You might also like", 3),
      footer(),
    ], CLEAN_THEME),

    // ---- product highlights ----
    tpl("new-collection", "New collection", "Our new collection is here", "Fresh styles for the season", [
      withBg(img(), BLACK),
      h("NEW COLLECTION", 34, WHITE, BLACK),
      p("Fresh styles for the season, available now.", "#d4d4d4", BLACK),
      withBg(btn("EXPLORE", WHITE, BLACK, BLACK), BLACK),
      b({ type: "spacer", height: 20, background: BLACK }),
      grid("", 2),
      footer(),
    ], CLEAN_THEME),
    tpl("collections", "Collections", "Find your new essentials", "Shop our latest collections", [
      header(),
      h("Find your new essentials", 30, BLACK, undefined, "center", true),
      p("*We're thrilled to unveil our latest collections. Every piece showcases our commitment to craftsmanship and style.*", "#333333", undefined, "center", 13),
      b({ type: "collection", image: "", title: "Complete the look", text: "", href: "https://", buttonText: "Shop collection", align: "center", color: BLACK }),
      grid("", 2),
      footer(),
    ], CLEAN_THEME),
    tpl("favorites", "Customer favorites", "Meet the favorites", "Our most-loved picks, ready to ship", [
      h("Meet the favorites", 34, WHITE, BLACK),
      p("Our most-loved picks, ready to ship", "#e5e5e5", BLACK, "center", 13),
      b({ type: "spacer", height: 16, background: BLACK }),
      grid("", 2),
      btn("SHOP BEST SELLERS"),
      footer(),
    ], CLEAN_THEME),
    tpl("teaser", "Product teaser", "Get ready for something new", "Coming soon to {{shop_name}}", [
      p("COMING SOON", WHITE, BLACK, "center", 11),
      h("Get ready for\nsomething new", 34, WHITE, BLACK),
      b({ type: "video", thumb: "", href: "https://", align: "center", caption: "" }),
      p("Be the first to know when it drops.", "#333333"),
      btn("NOTIFY ME"),
      footer(),
    ], CLEAN_THEME),
    tpl("new-arrivals", "New arrivals", "New arrivals this season", "Discover the latest additions to our store", [
      h("New arrivals\nthis season", 44, WHITE, BLACK),
      p("Discover the latest additions to our store.", WHITE, BLACK, "center", 14),
      withBg(grid("", 2, { textColor: WHITE, source: "dynamic", limit: 2 }), BLACK),
      withBg(btn("SHOP NEW IN", WHITE, BLACK, BLACK), BLACK),
      footer(),
    ], CLEAN_THEME),
    tpl("restock", "Back in stock", "It's back, {{first_name}} 🙌", "Your favorite is available again", [
      h("It's back!", 40, WHITE, BLACK),
      p("Great news {{first_name}}, our **sold-out best-seller** has finally made its grand return!\n\nGrab it now before it's gone.", WHITE, BLACK),
      withBg(grid("", 1, { textColor: WHITE, showButton: true, buttonText: "BUY NOW", buttonBg: WHITE, buttonColor: BLACK }), BLACK),
      footer(),
    ], CLEAN_THEME),

    // ---- promotions ----
    tpl("upcoming-sale", "Upcoming sale", "Special offer inside 🏷️", "Your exclusive discount is waiting", [
      header(),
      p("SPECIAL OFFER", WHITE, BLACK, "left", 11),
      h("20% off your entire order", 26, WHITE, BLACK, "left"),
      p("Use code **{{discount_code}}** at checkout, or click the button below to apply the discount to your order.", WHITE, BLACK, "left", 13),
      b({ type: "button", text: "ACCESS THE SALE", href: "https://", align: "left", bg: WHITE, color: BLACK, radius: 0, background: BLACK, padY: 16 }),
      withBg(b({ type: "spacer", height: 10 }), BLACK),
      img(),
      footer(),
    ], CLEAN_THEME),
    tpl("flash-sale", "Flash sale", "⚡ Flash sale: 24 hours only", "Don't miss out", [
      header(),
      b({ type: "countdown", heading: "Flash sale ends in", endsAt: inDays(1), endDate: inDays(1).slice(0, 10), endTime: "12:00", font: "futura", color: WHITE, background: "#e11d48", boxBg: "#e11d48", boxColor: WHITE, padY: 28 }),
      h("Up to 40% off", 38, "#e11d48"),
      p("Our favourites at prices that won't last.", "#333333"),
      btn("SHOP NOW", "#e11d48"),
      grid("", 3),
      footer(),
    ], CLEAN_THEME),
  ].map((t) => ({ ...t, blocks: t.blocks.map(cleanStarter) }));
}

// The helpers above leave undefined keys behind; drop them so saved JSON stays small.
function cleanStarter(blk: EmailBlock): EmailBlock {
  const o = { ...blk } as Record<string, unknown>;
  for (const k of Object.keys(o)) if (o[k] === undefined) delete o[k];
  return o as EmailBlock;
}

/** The starters a brand-new store gets saved into "Your templates" the first time. */
export const SEEDED_STARTERS = ["welcome", "sale", "abandoned", "vip", "newsletter", "blank"];

// ---- Template library categories ---------------------------------------------
// How the gallery on Email → Templates groups the starters. A starter can sit
// in more than one category.
export type StarterCategory = "bfcm" | "announcements" | "holidays" | "newsletters" | "products" | "promotions";

export const FEATURED_COLLECTIONS: { id: StarterCategory; en: string; ar: string }[] = [
  { id: "bfcm", en: "Black Friday Cyber Monday", ar: "بلاك فرايداي وسايبر مونداي" },
];

export const STARTER_CATEGORIES: { id: StarterCategory; en: string; ar: string }[] = [
  { id: "announcements", en: "Announcements", ar: "إعلانات" },
  { id: "holidays", en: "Holidays and occasions", ar: "أعياد ومناسبات" },
  { id: "newsletters", en: "Newsletters", ar: "نشرات إخبارية" },
  { id: "products", en: "Product highlights", ar: "إبراز المنتجات" },
  { id: "promotions", en: "Promotions", ar: "عروض" },
];

/** Arabic name, categories and the "Featured" sort position (lower first). */
export const STARTER_META: Record<string, { ar: string; categories: StarterCategory[]; rank: number }> = {
  "new-product": { ar: "منتج جديد", categories: ["announcements", "products"], rank: 1 },
  "new-collection": { ar: "مجموعة جديدة", categories: ["products"], rank: 2 },
  collections: { ar: "مجموعات", categories: ["products"], rank: 3 },
  blank: { ar: "فارغ", categories: [], rank: 4 },
  favorites: { ar: "مفضلات العملاء", categories: ["products"], rank: 5 },
  reengage: { ar: "إعادة تفاعل المشتركين", categories: ["newsletters"], rank: 6 },
  teaser: { ar: "تشويقة منتج", categories: ["announcements", "products"], rank: 7 },
  "new-arrivals": { ar: "وصل حديثًا", categories: ["products"], rank: 8 },
  "shop-local": { ar: "ادعم المحلي", categories: ["announcements"], rank: 9 },
  restock: { ar: "رجع للمخزون", categories: ["products", "announcements"], rank: 10 },
  "upcoming-sale": { ar: "تخفيضات قادمة", categories: ["promotions"], rank: 11 },
  "save-the-date": { ar: "احجز الموعد", categories: ["announcements", "holidays"], rank: 12 },
  "bfcm-sale": { ar: "بلاك فرايداي", categories: ["bfcm", "holidays", "promotions"], rank: 13 },
  "bfcm-cyber": { ar: "سايبر مونداي", categories: ["bfcm", "holidays", "promotions"], rank: 14 },
  "flash-sale": { ar: "تخفيضات سريعة", categories: ["promotions"], rank: 15 },
  holiday: { ar: "تخفيضات الأعياد", categories: ["holidays", "promotions"], rank: 16 },
  ramadan: { ar: "رمضان كريم", categories: ["holidays"], rank: 17 },
  giftguide: { ar: "دليل الهدايا", categories: ["holidays", "products"], rank: 18 },
  newsletter: { ar: "نشرة إخبارية", categories: ["newsletters"], rank: 19 },
  announcement: { ar: "إعلان", categories: ["announcements"], rank: 20 },
  thankyou: { ar: "شكرًا", categories: ["newsletters"], rank: 21 },
  welcome: { ar: "ترحيب", categories: ["promotions"], rank: 22 },
  sale: { ar: "تخفيضات كبيرة", categories: ["promotions"], rank: 23 },
  vip: { ar: "عرض VIP", categories: ["promotions"], rank: 24 },
  abandoned: { ar: "سلة متروكة", categories: ["promotions"], rank: 25 },
};
