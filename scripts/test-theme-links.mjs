// Real tests, against the real module.
//
// node imports the .ts source directly (it strips the types), so these call
// the same functions the renderer calls rather than a copy of them or a regex
// over them. Every case below is a bug that actually happened on /shop.
import path from "path";
import { fileURLToPath } from "url";
import { pathToFileURL } from "url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const {
  handleOf,
  menuFor,
  fromShopifyUri,
  isBuiltinPagePath,
  BUILTIN_PAGE_TITLES,
} = await import(pathToFileURL(path.join(ROOT, "src/lib/theme-links.ts")).href);

let pass = 0, fail = 0;
const is = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (ok) { pass++; console.log("  ok   " + name); }
  else { fail++; console.log(`  FAIL ${name}\n         got  ${JSON.stringify(got)}\n         want ${JSON.stringify(want)}`); }
};

// The three menus from the report, as the renderer has them.
const main = { handle: "main-menu", title: "Main menu", links: new Array(54).fill(0), size: 54 };
const footer = { handle: "footer", title: "Footer", links: new Array(6).fill(0), size: 6 };
const appMenu = { handle: "mobile-app-menu", title: "Mobile app menu", links: new Array(7).fill(0), size: 7 };
const menus = { "main-menu": main, footer, "mobile-app-menu": appMenu };
const EMPTY = { handle: "", title: "", links: [], size: 0 };

console.log("\nlinklists[handle] — the reported bug\n");

// The symptom: both footer columns rendered the 54 main-menu links.
is("linklists['footer'] is the footer", menuFor(menus, "footer", EMPTY).handle, "footer");
is("linklists['mobile-app-menu'] is the app menu", menuFor(menus, "mobile-app-menu", EMPTY).handle, "mobile-app-menu");
is("linklists['main-menu'] is still the main menu", menuFor(menus, "main-menu", EMPTY).handle, "main-menu");

// The cause: a link_list setting is resolved to the menu OBJECT before the
// template runs, so `linklists[block.settings.menu]` passes an object. It used
// to stringify to the TITLE, match nothing, and fall back to the main menu.
is("a resolved menu object finds its own menu", menuFor(menus, footer, EMPTY).handle, "footer");
is("…and not the main menu", menuFor(menus, footer, EMPTY).size, 6);
is("the handle is read off an object key", handleOf(footer), "footer");
is("a string key is itself", handleOf("footer"), "footer");
is("anything else has no handle", handleOf(42), "");

// The fallback that hid all of it.
is("an unknown handle is EMPTY, not the main menu", menuFor(menus, "does-not-exist", EMPTY).size, 0);
is("an empty handle is empty too", menuFor(menus, "", EMPTY).size, 0);
is("null is empty", menuFor(menus, null, EMPTY).size, 0);
// An empty menu that EXISTS must be itself, not a fallback: that is the whole
// reason loadMenus stopped filtering menus with no items.
const withEmpty = { ...menus, footer: { handle: "footer", title: "Footer", links: [], size: 0 } };
is("a menu that exists and is empty renders nothing", menuFor(withEmpty, "footer", EMPTY).size, 0);
is("…and is still the footer, not a substitute", menuFor(withEmpty, "footer", EMPTY).handle, "footer");
// Inherited properties must not count as menus.
is("a prototype property is not a menu", menuFor(menus, "constructor", EMPTY).size, 0);
is("nor is toString", menuFor(menus, "toString", EMPTY).size, 0);

console.log("\nlinks to the platform's own pages\n");

is("a built-in page is recognised", isBuiltinPagePath("/happy-customers"), true);
is("with a query string", isBuiltinPagePath("/happy-customers?from=footer"), true);
is("with a trailing path", isBuiltinPagePath("/reviews/all"), true);
is("case does not matter", isBuiltinPagePath("/Happy-Customers"), true);
is("a collection is not one", isBuiltinPagePath("/collections/summer"), false);
is("nor a near miss", isBuiltinPagePath("/happy-customers-club"), false);
is("nor the root", isBuiltinPagePath("/"), false);
is("all three are listed", Object.keys(BUILTIN_PAGE_TITLES).sort(), ["/happy-customers", "/requests", "/reviews"]);

is("shopify://pages/<builtin> keeps its short path",
   fromShopifyUri("shopify://pages/happy-customers"), "/happy-customers");
is("shopify://pages/<other> is a real page route",
   fromShopifyUri("shopify://pages/size-guide"), "/pages/size-guide");
is("shopify://collections/<handle>", fromShopifyUri("shopify://collections/summer"), "/collections/summer");
is("shopify://products/<handle>", fromShopifyUri("shopify://products/lip-oil"), "/products/lip-oil");
is("an ordinary path is not a pointer", fromShopifyUri("/happy-customers"), null);
is("an external URL is not a pointer", fromShopifyUri("https://example.com/x"), null);
is("a pointer with nothing after it is not one", fromShopifyUri("shopify://pages/"), null);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
