/**
 * Where "home" is for a shopper.
 *
 * The published theme at /shop is the shop — /store is the bare internal
 * product list this app renders for its own flows (checkout, account,
 * returns), and a customer should never be dropped there. Every "continue
 * shopping", logo and log-out lands here.
 *
 * One constant rather than one per file: each local copy has eventually been
 * the one that still said /store, and the shopper is the one who finds out.
 */
export const STOREFRONT_HOME = "/shop";

// The built-in page list lives in theme-links.ts, which imports nothing and
// can therefore be unit-tested directly. Re-exported here so the places that
// already say "@/lib/storefront" keep working.
export { BUILTIN_PAGE_TITLES, BUILTIN_PAGE_PATHS } from "@/lib/theme-links";

