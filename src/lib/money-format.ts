/**
 * Money in the storefront's Liquid output (liquid-render's `money` filters).
 * Prices are stored in minor units (piastres), as Shopify themes expect.
 *
 *   en  "EGP 1,234.00"      exactly as before this file existed
 *   ar  "1,234 ج.م"         Western digits, ج.م after, decimals only when
 *       "1,499.83 ج.م"      they aren't .00
 *
 * Pure, so scripts/check-translation-prompt.mjs checks both.
 */
export type MoneyLocale = "ar" | "en";

/** The currency's label in Arabic; anything but EGP keeps its code. */
const arabicCurrency = (currency: string) => (currency.toUpperCase() === "EGP" ? "ج.م" : currency);

/** The amount alone. English: two decimals (or the bare number without trailing zeros, as always).
 *  Arabic: Western digits with thousands commas, and no ".00". */
export function formatAmount(minor: unknown, locale: MoneyLocale = "en", trailingZeros = true): string {
  const n = Number(minor);
  const v = Number.isFinite(n) ? n / 100 : 0;
  if (locale === "ar") {
    const d = Math.round(v * 100) % 100 === 0 ? 0 : 2;
    return v.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });
  }
  const digits = !trailingZeros && Number.isInteger(v) ? 0 : 2;
  // English without trailing zeros was always the bare number ("EGP 1234"): kept.
  if (digits === 0) return String(v);
  return v.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

/** The amount with its currency, in the shopper's language. */
export function formatMoney(minor: unknown, currency: string, locale: MoneyLocale = "en", trailingZeros = true): string {
  const a = formatAmount(minor, locale, trailingZeros);
  return locale === "ar" ? `${a} ${arabicCurrency(currency)}` : `${currency} ${a}`;
}

/** The theme's money_format setting (its own JavaScript fills {{amount}}; in
 *  Arabic the page's price pass then drops a ".00"). */
export function moneyFormatString(currency: string, locale: MoneyLocale = "en"): string {
  return locale === "ar" ? `{{amount}} ${arabicCurrency(currency)}` : `${currency} {{amount}}`;
}

/**
 * Arabic pages: rewrite every price in a piece of text into the one Arabic form
 * ("8,999 ج.م", "1,499.83 ج.م"), whatever produced it: the theme's JavaScript
 * with its own "EGP {{amount}}", a currency code the theme prints next to
 * `money_without_currency`, Arabic-Indic digits, or a comma decimal ("8.999,00").
 * Only numbers that carry a currency (EGP, LE, L.E., E£, ج.م, جنيه) are touched.
 *
 * Self-contained on purpose: storefront-handler embeds this function's source
 * in the page script, so it must not reference anything outside itself.
 */
export function arabicPriceText(s: string): string {
  if (!s || !/[0-9\u0660-\u0669]/.test(s)) return s;
  const CUR = "(?:EGP|L\\.E\\.?|LE|E\u00a3|\u062c\\.\u0645\\.?|\u062c\u0646\u064a\u0647)";
  const NUM = "([0-9\u0660-\u0669](?:[0-9\u0660-\u0669,.\u066b\u066c]*[0-9\u0660-\u0669])?)";
  const re = new RegExp(
    "(^|[^A-Za-z])" + CUR + "[\\s\u00a0]*" + NUM + "|" + NUM + "[\\s\u00a0]*" + CUR + "(?![A-Za-z])",
    "gi",
  );
  const fmt = (raw: string): string | null => {
    let t = "";
    for (let i = 0; i < raw.length; i++) {
      const c = raw.charCodeAt(i);
      if (c >= 0x660 && c <= 0x669) t += String(c - 0x660);
      else if (c === 0x66b) t += ".";
      else if (c === 0x66c) t += ",";
      else t += raw[i];
    }
    const last = Math.max(t.lastIndexOf("."), t.lastIndexOf(","));
    let whole = t;
    let dec = "";
    // One or two digits after the last separator: decimals. Three: thousands.
    if (last >= 0 && t.length - last - 1 <= 2) {
      whole = t.slice(0, last);
      dec = t.slice(last + 1);
      if (dec.length === 1) dec += "0";
    }
    whole = whole.replace(/[.,]/g, "");
    if (!/^\d+$/.test(whole) || (dec && !/^\d\d$/.test(dec))) return null;
    const grouped = whole.replace(/^0+(?=\d)/, "").replace(/\B(?=(\d{3})+(?!\d))/g, ",");
    return grouped + (dec && dec !== "00" ? "." + dec : "") + " \u062c.\u0645";
  };
  return s.replace(re, (m: string, pre: string, a: string, b: string) => {
    const out = fmt(a || b);
    return out === null ? m : (a ? pre || "" : "") + out;
  });
}
