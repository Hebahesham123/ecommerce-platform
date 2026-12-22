/**
 * Starting points for a new app theme.
 *
 * `createBrand` and `createTheme` normally copy whatever the app is showing —
 * which is right for a seasonal theme of a shop that already exists, and wrong
 * for a second brand. Copying BeautyBar to make Montre means deleting
 * BeautyBar's wording and colours one field at a time before any Montre work
 * starts, which is the job nobody wants to do twice.
 *
 * A preset is the other starting point: a whole AppTheme, already the brand's.
 *
 * Import-free on purpose (app-theme.ts has no imports either), so
 * scripts/check-app-presets.mjs can load it and check what it actually builds
 * rather than matching source text.
 */

import {
  DEFAULT_SCREENS,
  DEFAULT_SETTINGS,
  DEFAULT_TABS,
  type AppTheme,
  type Block,
} from "@/lib/app-theme";

export type PresetKey = "montre";

/**
 * Montre — montre.shopping, luxury watches, Cairo.
 *
 * ---------------------------------------------------------------------------
 * The colours are the shop's own, read from its stylesheet rather than guessed:
 *
 *   --bg     #14110e   warm near-black, its header and its heroes
 *   --ink    #14110E   type on light
 *   --ink2   #55504A   soft type
 *   --gold   #CA9B4C   the accent
 *   --goldl  #E3CFA6   light gold
 *   --goldw  #F8F1E3   the cream its content sits on
 *   --line   #E9E2D6   hairline on cream
 *
 * Its fonts are Cormorant Garamond (display), Jost (sans) and Cairo (Arabic),
 * so `titleFont` is "serif" — the app has those two settings, and serif is the
 * one that belongs to this shop.
 *
 * ONE COLOUR IS NOT THE SITE'S. `accent` is #7D602F, not #CA9B4C, and that is
 * deliberate. In this app `accent` is a text colour in 18 places and a
 * background WITH HARDCODED WHITE TEXT in 18 more — the ADD button, stock
 * badges, the bag counter. White on #CA9B4C is 2.5:1; the Add-to-bag label on
 * every product card would be close to unreadable. #7D602F is the same hue
 * (37.7°, exactly), darkened until both readings pass at 5.9:1. The real
 * #CA9B4C is kept everywhere it sits on the dark chrome, where it is correct
 * and where the shop actually uses it: the collection hero, the splash.
 *
 * ---------------------------------------------------------------------------
 * The sections are the shop's own home page, in its own order: hero pair,
 * benefits, Find Your Style, Him/Her, Best Sellers, the four featured
 * collections, Shop By Shade, the brand wall, the Rolex and Cartier rails, the
 * gift split, the collectors' reviews.
 *
 * The TABS ARE UNTOUCHED (DEFAULT_TABS) and the header keeps every control it
 * has — same search, wishlist and bag, same banner shape. She asked for the
 * nav bar, the banners and the header to stay as they are; what changes is the
 * words in them and the colours behind them.
 *
 * The collection handles are the ones montre.shopping links to. If a handle
 * does not exist in this platform's catalogue the section shows nothing until
 * it is re-pointed, which the editor's link picker does — the same caveat the
 * web theme carries, and better than inventing handles that match neither shop.
 *
 * No pictures. Every image is left empty on purpose: the editor flags an empty
 * image, and a stock photo of someone else's watch is worse than a gap that
 * says "put the watch here".
 */
const MONTRE_BLOCKS: Block[] = [
  {
    id: "m-promo",
    type: "promo_bar",
    settings: {
      lead: "Authenticity checked",
      rest: "Free delivery across Egypt · Cash on delivery · 14-day returns",
      code: "",
    },
  },
  {
    id: "m-hero",
    type: "hero",
    settings: {
      autoplaySeconds: 6,
      height: 300,
      width: 92,
      items: [
        {
          id: "m-hero-1",
          imageUrl: "",
          kicker: "For Him & For Her",
          heading: "Made for Two",
          subheading: "",
          handle: "him-her",
        },
        {
          id: "m-hero-2",
          imageUrl: "",
          kicker: "The Icons Collection",
          heading: "Crafted to Stand Out",
          subheading: "",
          handle: "all-product",
        },
      ],
    },
  },
  {
    id: "m-trust",
    type: "trust_badges",
    settings: {
      items: [
        { id: "m-trust-1", emoji: "⌚", title: "Authenticity checked", subtitle: "On every piece" },
        { id: "m-trust-2", emoji: "🚚", title: "Free delivery", subtitle: "Across Egypt" },
        { id: "m-trust-3", emoji: "💵", title: "Cash on delivery", subtitle: "Pay when it arrives" },
        { id: "m-trust-4", emoji: "↩️", title: "14-day returns", subtitle: "We collect from your door" },
      ],
    },
  },
  {
    id: "m-categories",
    type: "categories",
    settings: {
      title: "Find Your Style",
      style: "circles",
      items: [
        { id: "m-cat-1", handle: "dress", label: "Dress", emoji: "" },
        { id: "m-cat-2", handle: "sport", label: "Sport", emoji: "" },
        { id: "m-cat-3", handle: "skeleton", label: "Skeleton", emoji: "" },
        { id: "m-cat-4", handle: "everyday", label: "Everyday", emoji: "" },
      ],
    },
  },
  {
    id: "m-split-himher",
    type: "split",
    settings: {
      title: "Him & Her",
      items: [
        { id: "m-split-1", imageUrl: "", label: "Him", buttonLabel: "His look", handle: "men-watches" },
        { id: "m-split-2", imageUrl: "", label: "Her", buttonLabel: "Her look", handle: "women-watches" },
      ],
    },
  },
  {
    id: "m-bestsellers",
    type: "collection_row",
    settings: { handle: "best-sellers", title: "Best Sellers", limit: 8 },
  },
  {
    id: "m-featured",
    type: "cards",
    settings: {
      title: "Icons for Every Moment",
      items: [
        { id: "m-feat-1", imageUrl: "", title: "The Executive", subtitle: "", handle: "the-executive" },
        { id: "m-feat-2", imageUrl: "", title: "Her Time", subtitle: "", handle: "her-time" },
        { id: "m-feat-3", imageUrl: "", title: "The Sport Edit", subtitle: "", handle: "the-sport-edit" },
        { id: "m-feat-4", imageUrl: "", title: "The Statement", subtitle: "", handle: "the-statement" },
      ],
    },
  },
  {
    id: "m-shades",
    type: "pick_colour",
    settings: {
      style: "palette",
      title: "Shop By Shade",
      subtitle: "",
      items: [
        { id: "m-shade-1", color: "#1A1A1A", label: "Black", line1: "", line2: "", handle: "black", imageUrl: "" },
        { id: "m-shade-2", color: "#C8CCCE", label: "Silver", line1: "", line2: "", handle: "silver", imageUrl: "" },
        { id: "m-shade-3", color: "#CA9B4C", label: "Gold", line1: "", line2: "", handle: "gold", imageUrl: "" },
        { id: "m-shade-4", color: "#D9A28C", label: "Rose Gold", line1: "", line2: "", handle: "rose-gold", imageUrl: "" },
        { id: "m-shade-5", color: "#B9A77E", label: "Two Tone", line1: "", line2: "", handle: "two-tone", imageUrl: "" },
      ],
    },
  },
  {
    id: "m-brands",
    type: "brand_wall",
    settings: {
      title: "Shop by Brand",
      items: [
        { id: "m-brand-1", handle: "rolex", label: "Rolex", imageUrl: "" },
        { id: "m-brand-2", handle: "cartier", label: "Cartier", imageUrl: "" },
        { id: "m-brand-3", handle: "audemars-piguet", label: "Audemars Piguet", imageUrl: "" },
        { id: "m-brand-4", handle: "patek-philippe", label: "Patek Philippe", imageUrl: "" },
        { id: "m-brand-5", handle: "richard-mille", label: "Richard Mille", imageUrl: "" },
        { id: "m-brand-6", handle: "jacob-co", label: "Jacob & Co", imageUrl: "" },
        { id: "m-brand-7", handle: "bvlgari", label: "Bvlgari", imageUrl: "" },
      ],
    },
  },
  {
    id: "m-rolex",
    type: "collection_row",
    settings: { handle: "rolex", title: "Explore Rolex", limit: 8 },
  },
  {
    id: "m-cartier",
    type: "collection_row",
    settings: { handle: "cartier", title: "Explore Cartier", limit: 8 },
  },
  {
    id: "m-gift",
    type: "split",
    settings: {
      title: "More Than a Gift",
      items: [
        { id: "m-gift-1", imageUrl: "", label: "For Him", buttonLabel: "Shop gifts", handle: "for-him" },
        { id: "m-gift-2", imageUrl: "", label: "For Her", buttonLabel: "Shop gifts", handle: "for-her" },
      ],
    },
  },
  {
    id: "m-reviews",
    type: "reviews",
    settings: { title: "What Our Collectors Say", limit: 6 },
  },
];

/** Montre's gold, darkened until white text on it reads. See the note above. */
export const MONTRE_ACCENT = "#7D602F";
/** Montre's gold as the shop uses it: on its own near-black. */
export const MONTRE_GOLD = "#CA9B4C";

function montre(): AppTheme {
  return {
    settings: {
      ...DEFAULT_SETTINGS,
      storeName: "Montre",
      logoUrl: null,
      logoText: "MONTRE",
      // One word, so the accent half is empty rather than a wordmark split
      // somewhere the shop never splits it.
      logoAccentText: "",
      accent: MONTRE_ACCENT,
      background: "#F8F1E3",
      headerBg: "#14110E",
      headerInk: "#F8F1E3",
      searchPlaceholder: "Rolex Datejust",
      // The shop's product cards sit on white; a watch on cream goes muddy.
      cardPhotoBg: "#FFFFFF",
      cardRadius: 14,
      titleFont: "serif",
      splashBg: "#14110E",
      // Left off, as BeautyBar has it. The announcement bar is header chrome
      // and she asked for the header to stay as it is; the same five promises
      // are in the offer bar and the benefits strip instead.
      announcement: "",
      announcementEnabled: false,
    },
    blocks: MONTRE_BLOCKS.map((b) => ({ ...b, settings: { ...b.settings } })),
    // Untouched, deliberately: the nav bar stays as it is.
    tabs: DEFAULT_TABS.map((t) => ({ ...t })),
    screens: {
      ...DEFAULT_SCREENS,
      collection: {
        ...DEFAULT_SCREENS.collection,
        heroKicker: "The Icons Collection",
        heroFrom: "#14110E",
        heroTo: "#2A2118",
        // On the dark hero, so the real gold is right here.
        heroAccent: MONTRE_GOLD,
        pageBg: "#F8F1E3",
        cardBg: "#FFFFFF",
        priceColor: MONTRE_ACCENT,
        inkColor: "#14110E",
        lineColor: "#E9E2D6",
        // A watch is bought by house as much as by model.
        showVendor: true,
      },
      product: {
        ...DEFAULT_SCREENS.product,
        pageBg: "#F8F1E3",
        accentColor: MONTRE_ACCENT,
        inkColor: "#14110E",
        mutedColor: "#55504A",
        darkColor: "#14110E",
        reviewsKicker: "Client testimonials",
        reviewsHeading: "What Our",
        reviewsItalic: "Collectors Say",
        relatedKicker: "You may also like",
        relatedTitle: "Pairs well with",
        shippingText:
          "Free delivery across Egypt, cash on delivery available, and every piece is authenticity checked before it leaves us. Returns are free within 14 days — we collect from your door.",
      },
    },
  };
}

/**
 * The starting points offered when a brand or a theme is created.
 *
 * A registry rather than a switch, so the screen can list what exists and
 * adding the next brand is a data change.
 */
export const APP_PRESETS: Record<PresetKey, { ar: string; en: string; build: () => AppTheme }> = {
  montre: { ar: "مونتر", en: "Montre", build: montre },
};

export const PRESET_KEYS = Object.keys(APP_PRESETS) as PresetKey[];

/** The preset a caller asked for, or null — never a throw on a bad key. */
export function presetTheme(key: unknown): AppTheme | null {
  const k = String(key ?? "") as PresetKey;
  return APP_PRESETS[k] ? APP_PRESETS[k].build() : null;
}
