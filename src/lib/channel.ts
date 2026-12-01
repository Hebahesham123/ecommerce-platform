/**
 * Which surface a shopper used.
 *
 * Deliberately a label on the same row rather than a second set of tables:
 * there is one catalogue, one inventory, one order table and one checkout, and
 * the channel only records where a row came from. That is what keeps stock
 * honest across surfaces — an app buyer and a web buyer contend for the same
 * unit through the same lock.
 *
 * Stored as free text so a third surface (a kiosk, a WhatsApp catalogue) needs
 * no migration to start reporting.
 */
export type Channel =
  | "web"
  | "app"
  // Where a draft order came from. The shop takes orders in all four of these
  // places, and "manual" for all of them would answer the wrong question: the
  // useful one is which conversation to put the next campaign into.
  | "whatsapp"
  | "instagram"
  | "phone"
  | "in_store";

export const CHANNELS: Channel[] = ["web", "app", "whatsapp", "instagram", "phone", "in_store"];

/** The ones a merchant can pick on a draft. Web and app are earned, not chosen. */
export const MANUAL_CHANNELS: Channel[] = ["whatsapp", "instagram", "phone", "in_store"];

export const CHANNEL_LABELS: Record<Channel, { ar: string; en: string }> = {
  web: { ar: "الموقع", en: "Website" },
  app: { ar: "التطبيق", en: "App" },
  whatsapp: { ar: "واتساب", en: "WhatsApp" },
  instagram: { ar: "إنستغرام", en: "Instagram" },
  phone: { ar: "تليفون", en: "Phone" },
  in_store: { ar: "في المتجر", en: "In store" },
};

/** Anything unrecognised is the website — the surface that existed first. */
export function normalizeChannel(v: unknown): Channel {
  const s = String(v ?? "").trim().toLowerCase();
  return (CHANNELS as string[]).includes(s) ? (s as Channel) : "web";
}

/**
 * Label for display — for every channel the shop records, not just the two it
 * started with.
 *
 * This used to answer "web" and "app" and hand back the raw value for anything
 * else, which was harmless while those were the only two. With draft orders
 * there are six, and a screen that did its own two-way app-or-everything-else
 * test printed "Online Store" on a WhatsApp order: not a missing answer but a
 * confident wrong one, on the screen a merchant uses to decide who to message.
 *
 * A channel this build has never heard of still falls back to its raw value.
 * `store_orders.channel` is free text precisely so a seventh surface (a kiosk,
 * a marketplace) needs no migration to start reporting, and a label table that
 * quietly renamed it to "Website" would hide it instead.
 */
export function channelLabel(v: unknown, lang: "ar" | "en"): string {
  const key = String(v ?? "").trim().toLowerCase() || "web";
  const known = (CHANNEL_LABELS as Record<string, { ar: string; en: string } | undefined>)[key];
  return known ? known[lang] : key;
}
