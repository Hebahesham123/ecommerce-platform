// The storefront sitemap (/sitemap.xml): every published product and
// collection is listed, it is built per request (never prerendered at build
// time, when there are no database secrets), and a catalog that could not be
// read is never cached or published as the store's catalog.
//
// Real modules, no network: storefront-data's getCatalog, sitemap-entries and
// the sitemap route itself through jiti, over an in-memory database stub.
import fs from "fs";
import os from "os";
import path from "path";
import { createRequire } from "module";
import { fileURLToPath } from "url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..").replace(/^[a-z]:/, (d) => d.toUpperCase());
const SD = fs.mkdtempSync(path.join(os.tmpdir(), "check-sitemap-"));
const w = (n, src) => { const p = path.join(SD, n); fs.writeFileSync(p, src); return p; };
const require = createRequire(path.join(ROOT, "package.json"));
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");

let pass = 0, fail = 0;
const ok = (name, cond, extra = "") => {
  if (cond) { pass++; console.log("  ok   " + name); }
  else { fail++; console.log("  FAIL " + name + (extra ? "  -> " + extra : "")); }
};
const eq = (name, got, want) => ok(name, JSON.stringify(got) === JSON.stringify(want), `got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);

// ---- an in-memory database: any query chain resolves to the table's rows ----
globalThis.__SM = { configured: true, tables: {}, errors: {}, queries: 0 };
const serverOnly = w("server-only.js", "module.exports = {};\n");
const sbStub = w("sb.js", `
function query(name) {
  let head = false;
  const b = new Proxy({}, {
    get(_, k) {
      if (k === "then") return (res, rej) => {
        globalThis.__SM.queries++;
        const err = globalThis.__SM.errors[name];
        const rows = globalThis.__SM.tables[name] ?? [];
        const out = err ? { data: null, error: { message: err }, count: null }
          : { data: head ? null : JSON.parse(JSON.stringify(rows)), error: null, count: rows.length };
        return Promise.resolve(out).then(res, rej);
      };
      return (...args) => { if (k === "select" && args[1] && args[1].head) head = true; return b; };
    },
  });
  return b;
}
exports.isSupabaseConfigured = () => globalThis.__SM.configured;
exports.getServerSupabase = () => ({ from: (t) => query(t), rpc: () => query("rpc") });
`);
const blogStub = w("blog.js", "exports.listPublishedPosts = async () => globalThis.__SM.posts ?? [];\n");
const polStub = w("pol.js", `
exports.loadPolicies = async () => globalThis.__SM.policies ?? {};
`);
const trsStub = w("trs.js", `
const { getCatalog } = require(${JSON.stringify(path.join(ROOT, "src/lib/storefront-data.ts"))});
exports.getStorefrontCatalog = (mount) => getCatalog(mount.replace(/\\/$/, ""));
`);

const jiti = require("jiti")(path.join(ROOT, "package.json"), {
  alias: {
    "@/lib/supabase/server": sbStub,
    "@/lib/blog": blogStub,
    "@/lib/shop-policies-server": polStub,
    "@/lib/theme-render-service": trsStub,
    "@/": path.join(ROOT, "src") + "/",
    "server-only": serverOnly,
  },
  interopDefault: true,
  cache: false,
  requireCache: true,
});
const SDATA = jiti(path.join(ROOT, "src/lib/storefront-data.ts"));
const SE = jiti(path.join(ROOT, "src/lib/sitemap-entries.ts"));
const ROUTE = jiti(path.join(ROOT, "src/app/sitemap.ts"));
const sitemap = ROUTE.default ?? ROUTE;

// ---- fixtures -------------------------------------------------------------------------
const item = (i, name, handle, extra = {}) => ({
  id: `v${i}`, product_name: name, variant_title: "Default", sku: `SKU${i}`, barcode: null, category: null,
  vendor: null, product_type: null, tags: null, price: 100 + i, compare_at_price: null, status: "active",
  tracked: false, image_url: null, created_at: `2026-01-0${(i % 9) + 1}T00:00:00Z`, updated_at: null,
  product_id: `p${i}`, products: { handle, title: name, seo_title: null, seo_description: null },
  inventory_levels: [{ on_hand: 5, committed: 0, incoming: 0 }], ...extra,
});
const ITEMS = [
  item(1, "Rose Serum", "rose-serum"),
  item(2, "Lip Oil", "lip-oil"),
  item(3, "Night Cream", "night-cream"),
  item(4, "Draft Thing", "draft-thing", { status: "draft" }),
  item(5, "No Price", "no-price", { price: null }),
];
const COLLECTIONS = [
  { handle: "skincare", title: "Skincare", rule_type: "manual", is_published: true, collection_products: [{ product_name: "Rose Serum", position: 0 }, { product_name: "Night Cream", position: 1 }] },
  { handle: "lips", title: "Lips", rule_type: "manual", is_published: true, collection_products: [{ product_name: "Lip Oil", position: 0 }] },
];
const reset = () => {
  SDATA.invalidateCatalog();
  globalThis.__SM.configured = true;
  globalThis.__SM.tables = { inventory_items: ITEMS, collections: COLLECTIONS };
  globalThis.__SM.errors = {};
  globalThis.__SM.posts = [{ slug: "hello", updatedAt: "2026-03-01T00:00:00Z" }];
  globalThis.__SM.policies = { refund: "<p>Returns within 14 days.</p>", privacy: "" };
  globalThis.__sitemapMemo = null;
};
const urls = (entries) => entries.map((e) => e.url);
process.env.NEXT_PUBLIC_SITE_URL = "https://shop.example/";

// ---- 1. the route is built per request -------------------------------------------------
console.log("\n1. /sitemap.xml is dynamic, never a build-time prerender");
{
  const src = read("src/app/sitemap.ts");
  ok("sitemap.ts exports dynamic = \"force-dynamic\"", /export const dynamic\s*=\s*["']force-dynamic["']/.test(src));
  ok("sitemap.ts no longer exports revalidate (ISR served the empty build-time copy)", !/export const revalidate/.test(src));
  ok("sitemap.ts checks catalogReadFailed", /catalogReadFailed\(/.test(src));
  const docker = read("infra/server/web.Dockerfile");
  ok("(context) the image is built by `npm run build`", /npm run build/.test(docker));
}

// ---- 2. getCatalog marks a catalog it could not read -------------------------------------
console.log("\n2. getCatalog: a failed read is marked and never cached");
{
  reset();
  globalThis.__SM.configured = false;
  const c = await SDATA.getCatalog("/shop");
  ok("no database configured (as in `next build`) -> catalogReadFailed", SDATA.catalogReadFailed(c));
  eq("  ...and it is empty", c.products.length, 0);
  globalThis.__SM.configured = true;
  const c2 = await SDATA.getCatalog("/shop");
  ok("the empty stand-in was not cached: the next read sees the products", c2.products.length === 3 && !SDATA.catalogReadFailed(c2), `products=${c2.products.length}`);
  const q = globalThis.__SM.queries;
  const c3 = await SDATA.getCatalog("/shop");
  ok("a good read is cached (same object, no new queries)", c3 === c2 && globalThis.__SM.queries === q);

  reset();
  globalThis.__SM.errors = { inventory_items: "connection refused" };
  const f = await SDATA.getCatalog("/shop");
  ok("inventory query error -> catalogReadFailed", SDATA.catalogReadFailed(f));
  globalThis.__SM.errors = {};
  const f2 = await SDATA.getCatalog("/shop");
  ok("  ...not cached: the next read succeeds", f2 !== f && f2.products.length === 3 && !SDATA.catalogReadFailed(f2));

  reset();
  globalThis.__SM.errors = { collections: "timeout" };
  const g = await SDATA.getCatalog("/shop");
  ok("collections query error -> catalogReadFailed (products still render)", SDATA.catalogReadFailed(g) && g.products.length === 3);
  globalThis.__SM.errors = {};
  const g2 = await SDATA.getCatalog("/shop");
  ok("  ...not cached: the next read has the collections", g2 !== g && g2.collectionByHandle.has("skincare") && g2.collectionByHandle.has("lips"));

  reset();
  globalThis.__SM.tables = { inventory_items: [], collections: [] };
  const e = await SDATA.getCatalog("/shop");
  ok("a store that really is empty is a good read, not a failure", !SDATA.catalogReadFailed(e));
}

// ---- 3. the pure builder -----------------------------------------------------------------
console.log("\n3. sitemapEntries / chooseSitemap");
{
  const now = new Date("2026-12-01T00:00:00Z");
  const entries = SE.sitemapEntries({
    base: "https://x.test", mount: "/shop", now,
    catalog: { collections: [{ handle: "a", url: "/shop/collections/a" }, { handle: "", url: "/shop/collections/" }], products: [{ handle: "p", url: "/shop/products/p" }, { handle: "p", url: "/shop/products/p" }] },
    policies: ["refund-policy"], posts: [{ slug: "s", updatedAt: "bad date" }],
  });
  eq("every part, deduplicated, handle-less entries skipped", urls(entries), [
    "https://x.test/shop", "https://x.test/shop/collections/a", "https://x.test/shop/products/p",
    "https://x.test/shop/reviews", "https://x.test/shop/happy-customers", "https://x.test/shop/policies/refund-policy",
    "https://x.test/store/blog", "https://x.test/store/blog/s",
  ]);
  ok("an unparseable post date is left out, not an Invalid Date", entries.at(-1).lastModified === undefined);
  const noCat = SE.sitemapEntries({ base: "", mount: "/shop", now, catalog: null, policies: null, posts: null });
  eq("nothing readable -> home + custom pages only", urls(noCat), ["/shop", "/shop/reviews", "/shop/happy-customers"]);

  const good = SE.chooseSitemap(entries, true, null, 1);
  ok("complete -> served and remembered", good.servedFrom === "fresh" && good.memo.entries === entries);
  const fallback = SE.chooseSitemap(noCat, false, good.memo, 2);
  ok("failed read with a remembered sitemap -> the remembered one", fallback.servedFrom === "last-complete" && fallback.entries === entries && fallback.memo === good.memo);
  const partial = SE.chooseSitemap(noCat, false, null, 3);
  ok("failed read and nothing remembered -> partial, and not remembered", partial.servedFrom === "partial" && partial.memo === null);
  ok("MAX_SITEMAP_URLS is 5000", SE.MAX_SITEMAP_URLS === 5000);
}

// ---- 4. the route end to end -----------------------------------------------------------
console.log("\n4. sitemap(): the route over the stub database");
{
  reset();
  const out = urls(await sitemap());
  const want = [
    "https://shop.example/shop",
    "https://shop.example/shop/collections/skincare",
    "https://shop.example/shop/collections/lips",
    "https://shop.example/shop/products/rose-serum",
    "https://shop.example/shop/products/lip-oil",
    "https://shop.example/shop/products/night-cream",
    "https://shop.example/shop/policies/refund-policy",
    "https://shop.example/store/blog/hello",
  ];
  for (const u of want) ok(`lists ${u.replace("https://shop.example", "")}`, out.includes(u), out.join(" "));
  ok("lists /shop/collections/all", out.includes("https://shop.example/shop/collections/all"), out.join(" "));
  ok("no draft product", !out.some((u) => u.includes("draft-thing")));
  ok("no unpriced product", !out.some((u) => u.includes("no-price")));
  ok("no empty policy (privacy has no text)", !out.some((u) => u.includes("privacy-policy")));
  ok("no trailing-slash double slash", !out.some((u) => /[^:]\/\//.test(u)));
  const good = out;

  // The database goes away: the last complete sitemap is served, not 5 URLs.
  SDATA.invalidateCatalog();
  globalThis.__SM.errors = { inventory_items: "down" };
  const during = urls(await sitemap());
  eq("database down -> the last complete sitemap is served", during, good);
  ok("  ...and the memo still holds the complete one", globalThis.__sitemapMemo.entries.length === good.length);

  // A cold process (as right after a deploy) with no database: a partial
  // sitemap goes out, but nothing remembers it, and the next request is full.
  reset();
  globalThis.__SM.configured = false;
  const cold = urls(await sitemap());
  ok("cold + no database -> partial (home + pages), no products", cold.includes("https://shop.example/shop") && !cold.some((u) => u.includes("/products/")));
  ok("  ...and it is not remembered", globalThis.__sitemapMemo == null);
  globalThis.__SM.configured = true;
  const after = urls(await sitemap());
  ok("  ...the next request lists every product and collection", want.every((u) => after.includes(u)), after.join(" "));

  // The products are real but the collections query fails: not complete.
  reset();
  globalThis.__SM.errors = { collections: "timeout" };
  const halfCold = urls(await sitemap());
  ok("collections unreadable -> not remembered as complete", globalThis.__sitemapMemo == null);
  ok("  ...products are still listed", halfCold.includes("https://shop.example/shop/products/rose-serum"));
}

// ---- 5. languages (localized URLs) -------------------------------------------------------
console.log("\n5. Every page in every published language, with alternates");
{
  const fresh = () => {
    reset();
    globalThis.__sitemapMemo = null;
    globalThis.__localizedHandles = undefined;
    if (globalThis.__themeI18nCaches) globalThis.__themeI18nCaches.lang = undefined;
  };
  fresh();
  globalThis.__SM.tables.store_locales = [
    { code: "en", is_default: true, published: true, position: 0 },
    { code: "ar", is_default: false, published: true, position: 1 },
    { code: "fr", is_default: false, published: false, position: 2 },
  ];
  globalThis.__SM.tables.products = [{ id: "px", handle: "rose-serum" }];
  globalThis.__SM.tables.content_translations = [
    { locale: "ar", value: "سيروم-الورد", source_id: "s1", translation_sources: { resource_type: "product", resource_id: "px", field: "handle", removed_at: null } },
  ];
  const entries = await sitemap();
  const out = urls(entries).map((u) => decodeURI(u));
  ok("the default language's addresses are unchanged", ["https://shop.example/shop", "https://shop.example/shop/products/rose-serum", "https://shop.example/shop/collections/skincare", "https://shop.example/shop/policies/refund-policy", "https://shop.example/store/blog/hello"].every((u) => out.includes(u)), out.join(" "));
  ok("every page is listed in Arabic too, with its translated handle", ["https://shop.example/shop/ar", "https://shop.example/shop/ar/products/سيروم-الورد", "https://shop.example/shop/ar/products/lip-oil", "https://shop.example/shop/ar/collections/skincare", "https://shop.example/shop/ar/policies/refund-policy", "https://shop.example/store/ar/blog/hello"].every((u) => out.includes(u)), out.join(" "));
  ok("an unpublished language is not listed", !out.some((u) => u.includes("/fr/")));
  const rose = entries.find((e) => e.url === "https://shop.example/shop/products/rose-serum");
  const alt = rose?.alternates?.languages ?? {};
  eq("each entry lists the others (xhtml:link alternates) with x-default", Object.fromEntries(Object.entries(alt).map(([k, v]) => [k, decodeURI(v)])), { en: "https://shop.example/shop/products/rose-serum", ar: "https://shop.example/shop/ar/products/سيروم-الورد", "x-default": "https://shop.example/shop/products/rose-serum" });
  const arRose = entries.find((e) => decodeURI(e.url) === "https://shop.example/shop/ar/products/سيروم-الورد");
  ok("the Arabic entry carries the same alternates", JSON.stringify(arRose?.alternates) === JSON.stringify(rose?.alternates));
  ok("no duplicate address", new Set(out).size === out.length);

  fresh();
  globalThis.__SM.tables.store_locales = [{ code: "en", is_default: true, published: true, position: 0 }];
  const single = await sitemap();
  ok("a store with one published language: no alternates, no language folders (as before)", single.every((e) => !e.alternates) && !single.some((e) => /\/shop\/[a-z]{2}\//.test(e.url)), urls(single).join(" "));
}

fs.rmSync(SD, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
