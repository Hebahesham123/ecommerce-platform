// Pages the merchant writes: /pages/<handle> and /policies/<handle> (0100).
//
// Every Shopify theme links to these from its footer and menus. The platform
// had no such route, so an uploaded theme answered most of its own footer
// links with the 404 template -- the links were right, there was nothing to
// serve.
//
// The rules live in src/lib/store-pages.ts, which imports nothing, so they are
// tested by running them rather than by matching source text. The parts that
// cannot be pure -- the guards, the handler wiring, the migration -- are
// asserted against the files.
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import ts from "typescript";
import { loadRenderer } from "./lib/real-renderer.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

let pass = 0, fail = 0;
const ok = (name, cond, extra = "") => {
  if (cond) { pass++; console.log("  ok   " + name); }
  else { fail++; console.log("  FAIL " + name + (extra ? "\n         " + extra : "")); }
};

// ---- Load the pure rules ----------------------------------------------------
const src = read("src/lib/store-pages.ts");
const js = ts.transpileModule(src, {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
}).outputText;
const lib = await import("data:text/javascript," + encodeURIComponent(js));
const {
  normalizeHandle, parsePagePath, findPage, pageProblem, pagePath,
  isReservedHandle, SUGGESTED, RESERVED_HANDLES,
} = lib;

// ---- Handles ----------------------------------------------------------------
ok("a title becomes a handle", normalizeHandle("Refund Policy") === "refund-policy");
ok("punctuation and spaces collapse", normalizeHandle("  About   Us!  ") === "about-us");
ok("an apostrophe closes up rather than splitting",
   normalizeHandle("Heba's story") === "hebas-story");
ok("it never starts or ends with a dash", normalizeHandle("--about--") === "about");
ok("Arabic survives, because the shop is bilingual",
   normalizeHandle("من نحن") === "من-نحن", normalizeHandle("من نحن"));
ok("an empty title gives an empty handle, not a dash", normalizeHandle("   ") === "");
ok("a very long title is cut, not rejected", normalizeHandle("x".repeat(200)).length === 80);

// ---- Paths ------------------------------------------------------------------
ok("a page's path is /pages/<handle>", pagePath("page", "about") === "/pages/about");
ok("a policy's path is /policies/<handle>",
   pagePath("policy", "refund-policy") === "/policies/refund-policy");
ok("/pages/about parses", JSON.stringify(parsePagePath("/pages/about")) === '{"kind":"page","handle":"about"}');
ok("/policies/refund-policy parses",
   JSON.stringify(parsePagePath("/policies/refund-policy")) === '{"kind":"policy","handle":"refund-policy"}');
ok("a query string is ignored", parsePagePath("/pages/about?x=1")?.handle === "about");
ok("a fragment is ignored", parsePagePath("/pages/about#top")?.handle === "about");
ok("an encoded handle is decoded", parsePagePath("/pages/%D9%85%D9%86-%D9%86%D8%AD%D9%86")?.handle === "من-نحن");
ok("the bare prefix is not a page", parsePagePath("/pages") === null);
ok("a trailing slash is not a page with an empty handle", parsePagePath("/pages/") === null);
ok("a deeper path is not a page", parsePagePath("/pages/a/b") === null);
ok("another section is not a page", parsePagePath("/collections/all") === null);
ok("a blog is still not served", parsePagePath("/blogs/news") === null);

// ---- Lookup -----------------------------------------------------------------
const P = (kind, handle, published = true) => ({ id: `${kind}:${handle}`, kind, handle, title: handle, body: "", published });
const pages = [P("page", "about"), P("policy", "refund-policy"), P("page", "draft", false)];

ok("an exact match wins", findPage(pages, { kind: "page", handle: "about" })?.id === "page:about");
ok("an unpublished page is not served",
   findPage(pages, { kind: "page", handle: "draft" }) === null);
ok("a missing page is null", findPage(pages, { kind: "page", handle: "nope" }) === null);
/*
 * Shopify itself is loose about which prefix a policy lives under: one theme
 * links to /pages/refund-policy, another to /policies/refund-policy, for the
 * same page. A merchant who wrote the words once should not have to write
 * them twice to satisfy whichever spelling her theme happens to use.
 */
ok("the other prefix finds the same page",
   findPage(pages, { kind: "page", handle: "refund-policy" })?.id === "policy:refund-policy");
ok("but only when there is no exact match",
   findPage([P("page", "about"), P("policy", "about")], { kind: "policy", handle: "about" })?.id
     === "policy:about");
ok("a non-list is survived, not thrown on", findPage(null, { kind: "page", handle: "about" }) === null);

// ---- What can be saved ------------------------------------------------------
const others = [{ id: "1", kind: "page", handle: "about" }];
ok("a page needs a title",
   pageProblem({ kind: "page", handle: "x", title: "  " }, others) === "title_required");
ok("a page needs a handle",
   pageProblem({ kind: "page", handle: "", title: "T" }, others) === "handle_required");
ok("a duplicate handle in the same section is refused",
   pageProblem({ kind: "page", handle: "about", title: "T" }, others) === "handle_taken");
ok("the same handle in the other section is fine",
   pageProblem({ kind: "policy", handle: "about", title: "T" }, others) === null);
ok("editing a page does not clash with itself",
   pageProblem({ kind: "page", handle: "about", title: "T" }, others, "1") === null);
/*
 * The widgets answer long before any lookup, so a page saved on one of their
 * handles would never be reached. Refusing it is kinder than saving a row
 * that silently never appears.
 */
for (const h of ["reviews", "requests", "happy-customers", "cart", "search", "account"]) {
  ok(`"${h}" is reserved -- the shop already answers it`, isReservedHandle(h));
  ok(`and saving a page on "${h}" is refused`,
     pageProblem({ kind: "page", handle: h, title: "T" }, []) === "handle_reserved");
}
ok("a normal handle is not reserved", !isReservedHandle("refund-policy"));
ok("reservation ignores spelling", isReservedHandle("  Reviews  "));

// ---- The handles a Shopify theme expects ------------------------------------
const want = ["about", "contact", "refund-policy", "privacy-policy", "terms-of-service", "shipping-policy"];
for (const h of want)
  ok(`the dashboard offers "${h}" as a starting point`, SUGGESTED.some((s) => s.handle === h));
ok("every suggestion carries the section it belongs in",
   SUGGESTED.every((s) => s.kind === "page" || s.kind === "policy"));
ok("the policies are offered under /policies",
   SUGGESTED.filter((s) => s.handle.endsWith("-policy") || s.handle === "terms-of-service")
     .every((s) => s.kind === "policy"));
ok("no suggestion is a handle the shop already answers",
   !SUGGESTED.some((s) => RESERVED_HANDLES.includes(s.handle)));

// ---- The guards -------------------------------------------------------------
const actions = read("src/app/(admin)/online-store/pages/actions.ts");
const exported = [...actions.matchAll(/export async function (\w+)/g)].map((m) => m[1]);
ok("there are actions to guard", exported.length >= 4);
for (const name of exported) {
  const body = actions.slice(
    actions.indexOf(`export async function ${name}`),
    (() => {
      const from = actions.indexOf(`export async function ${name}`) + 1;
      const next = actions.indexOf("export async function ", from);
      return next === -1 ? actions.length : next;
    })(),
  );
  ok(`${name} calls requireAdmin`, /await requireAdmin\(\)/.test(body));
}

const server = read("src/lib/store-pages-server.ts");
ok("the body is sanitized before it is stored", /body: safeBody\(input\.body\)/.test(actions));
ok("and again before it is served", /body: safeBody\(hit\.body\)/.test(server));
ok("a script tag is not in the allowed list", !/"script"/.test(server));
ok("only safe schemes are allowed",
   /allowedSchemes: \["http", "https", "mailto", "tel"\]/.test(server));
ok("an outbound link gets rel=noopener", /rel: "noopener"/.test(server));

// ---- Deploying before the migration -----------------------------------------
/*
 * 0100 may land after the deploy. Until it does, every lookup must answer
 * "no pages" rather than throw -- the shop must not go down, and a 404 on
 * /pages/about is exactly what happened before any of this existed.
 */
ok("a missing table reads as no pages, not an error", /function notMigrated/.test(server));
ok("and that is the only error cached",
   /if \(notMigrated\(error\)\) \{[\s\S]{0,160}?cache = \{ at: Date\.now\(\), value: \[\] \};/.test(server));
ok("a blip is not cached as an empty shop",
   /Only a missing table is cached/.test(server) && /return \[\];\s*\n\s*\}\s*\n\s*const value =/.test(server));
ok("the dashboard says which migration to run",
   /migration_missing/.test(actions) && /0100/.test(read("src/app/(admin)/online-store/pages/page.tsx")));

// ---- Wiring -----------------------------------------------------------------
const handler = read("src/lib/storefront-handler.ts");
ok("the storefront looks a written page up", /await pageForPath\(path\)/.test(handler));
/*
 * Order is the actual guarantee that /reviews stays the widget: store_pages
 * refuses those handles too, but a reserved list is a rule someone can edit,
 * whereas running last cannot be got round.
 */
ok("it runs after the widgets, so it can never shadow one",
   handler.indexOf("WIDGET_PAGES[path]") < handler.indexOf("await pageForPath(path)"));
ok("a miss leaves customPage unset, so the 404 still happens",
   /const written = await pageForPath\(path\);\s*\n\s*if \(written\) customPage = written;/.test(handler));
ok("saving drops the cache", (actions.match(/invalidateStorePages\(\)/g) ?? []).length >= 3);
ok("the sidebar has a way in",
   /href: "\/online-store\/pages"/.test(read("src/components/sidebar.tsx")));
const i18n = read("src/lib/i18n.tsx");
for (const key of ["nav_store_pages", "store_pages_title", "store_pages_subtitle"])
  ok(`${key} is translated both ways`,
     new RegExp(`${key}:[\\s\\S]{0,220}?ar:[\\s\\S]{0,220}?en:`).test(i18n));

// ---- The migration ----------------------------------------------------------
const mig = read("supabase/migrations/0100_store_pages.sql");
ok("0100 is a transaction", /^begin;/m.test(mig) && /^commit;/m.test(mig));
ok("it rolls its self-test back", (mig.match(/__0100_rollback__/g) ?? []).length === 2);
ok("one page per handle per section",
   /create unique index if not exists store_pages_kind_handle_idx[\s\S]{0,90}\(kind, handle\)/.test(mig));
ok("only the two kinds the storefront can route",
   /check \(kind in \('page', 'policy'\)\)/.test(mig));
/*
 * RLS, not a revoke, is the lock that lasts: 02-after-restore.sql grants all
 * on all tables to service_role and the dump restores --no-privileges, so a
 * REVOKE is gone after the next rebuild. RLS is schema.
 */
ok("row level security is on", /alter table public\.store_pages enable row level security/.test(mig));
ok("and it has no policies, so being signed in is not a way in",
   !/create policy[\s\S]{0,80}store_pages/.test(mig));
ok("the self-test proves that itself", /it should have none/.test(mig));
ok("service_role can still read and write", /grant select, insert, update, delete on table public\.store_pages to service_role/.test(mig));
ok("nothing is seeded -- a policy nobody wrote would be live",
   !/insert into public\.store_pages[\s\S]{0,200}values/.test(mig.split("do $test$")[0]));
const probe = read("scripts/migration-test/0100/after.sql");
/*
 * Anchored to the start of a line so a commented-out "-- set local role anon"
 * does not satisfy it. The first version matched the comment, and the
 * mutation that disabled the probe passed.
 */
ok("the probe checks the lock as the real roles",
   /^\s*set local role anon;/m.test(probe) && /^\s*set local role authenticated;/m.test(probe));
ok("and switches back, so later checks are not still the shopper",
   (probe.match(/^\s*reset role;/gm) ?? []).length >= 3);
ok("the probe checks a shopper cannot write a page", /can write a page/.test(probe));
ok("the probe leaves nothing behind", /__after_0100_rollback__/.test(probe));
ok("the probe confirms nothing was seeded", /0100 seeds nothing/.test(probe));

// ---- End to end, through the real renderer ----------------------------------
/*
 * The point of all of it: a written page has to come out inside the theme's
 * own header and footer, not as a bare document.
 */
const { renderThemePage } = loadRenderer();
const files = {
  "layout/theme.liquid":
    `<!doctype html><html><body><header>SHOP</header>` +
    `<main>{{ content_for_layout }}</main><footer>BYE</footer></body></html>`,
  "templates/index.liquid": `<p>home</p>`,
  "templates/404.liquid": `<p>Page not found</p>`,
};
const catalog = {
  shop: { name: "Montre", description: "", url: "https://x.test", currency: "EGP",
    money_format: "LE {{amount}}", vendors: [], types: [], email: "", phone: "", address: {} },
  products: [], collections: [], menus: [],
  productByHandle: new Map(), collectionByHandle: new Map(), variantById: new Map(), hiddenCount: 0,
};
const render = (route) => renderThemePage({
  files, assetBase: "https://cdn.test/t/", assetVersion: "v1", mount: "/shop",
  catalog, route, shopName: "Montre", cssAssets: [],
});

const pageHtml = await render({
  type: "page", path: "/pages/about", query: {}, page: 1,
  pageTitle: "About us", pageBody: "<p id='written'>We sell watches.</p>",
});
ok("a written page renders inside the theme's layout",
   pageHtml.includes("id='written'") || pageHtml.includes('id="written"'));
ok("and keeps the theme's header and footer",
   pageHtml.includes("SHOP") && pageHtml.includes("BYE"));
ok("and is not the 404 template", !pageHtml.includes("Page not found"));

const missHtml = await render({ type: "404", path: "/pages/nope", query: {}, page: 1 });
ok("a page that was never written still shows the theme's 404",
   missHtml.includes("Page not found"));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
