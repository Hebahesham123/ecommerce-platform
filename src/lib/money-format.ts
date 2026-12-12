/**
 * Money in the storefront's Liquid output (liquid-render's `money` filters).
 * Prices are stored in minor units (piastres), as Shopify themes expect.
 *
 *   en  "EGP 1,234.00"      exactly as before this file existed
 *   ar  "١٬٢٣٤٫٠٠ ج.م"      as the TSX checkout shows it (ar-EG digits, ج.م after)
 *
 * Pure, so scripts/check-translation-prompt.mjs checks both.
 */
export type MoneyLocale = "ar" | "en";

/** The currency's label in Arabic; anything but EGP keeps its code. */
const arabicCurrency = (currency: string) => (currency.toUpperCase() === "EGP" ? "ج.م" : currency);

/** The amount alone, two decimals. */
export function formatAmount(minor: unknown, locale: MoneyLocale = "en", trailingZeros = true): string {
  const n = Number(minor);
  const v = Number.isFinite(n) ? n / 100 : 0;
  const digits = !trailingZeros && Number.isInteger(v) ? 0 : 2;
  // English without trailing zeros was always the bare number ("EGP 1234"): kept.
  if (locale === "en" && digits === 0) return String(v);
  return v.toLocaleString(locale === "ar" ? "ar-EG" : "en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

/** The amount with its currency, in the shopper's language. */
export function formatMoney(minor: unknown, currency: string, locale: MoneyLocale = "en", trailingZeros = true): string {
  const a = formatAmount(minor, locale, trailingZeros);
  return locale === "ar" ? `${a} ${arabicCurrency(currency)}` : `${currency} ${a}`;
}

/** The theme's money_format setting (its own JavaScript fills {{amount}}). */
export function moneyFormatString(currency: string, locale: MoneyLocale = "en"): string {
  return locale === "ar" ? `{{amount}} ${arabicCurrency(currency)}` : `${currency} {{amount}}`;
}
