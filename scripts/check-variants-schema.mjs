// 0073: products, options, and images that belong to a product.
//
// The migration cannot be executed from here, so what is pinned is the set
// of properties that make it safe to run on a live catalogue — each of which
// is a line or two that looks optional to a later reader.
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const raw = fs.readFileSync(path.join(ROOT, "supabase/migrations/0073_products_options_images.sql"), "utf8");
const sql = raw.replace(/^\s*--.*$/gm, "");

let pass = 0, fail = 0;
const ok = (name, cond, extra = "") => {
  if (cond) { pass++; console.log("  ok   " + name); }
  else { fail++; console.log("  FAIL " + name + (extra ? "  -> " + extra : "")); }
};

// ---- the shape -------------------------------------------------------------
for (const t of ["products", "product_options", "product_images", "variant_images"]) {
  ok(`${t} is created`, new RegExp(`create table if not exists public\\.${t}`).test(sql));
}
ok("images are deduped per product, not globally", /unique \(product_id, url\)/.test(sql));
ok("a variant links to an image once", /primary key \(item_id, image_id\)/.test(sql));
ok("the two orderings are separate columns",
   /product_images[\s\S]{0,400}position   integer/.test(sql) && /variant_images[\s\S]{0,300}position integer/.test(sql));
ok("inventory_items keeps its old columns", !/drop column/.test(sql));

// ---- nothing a visitor can reach -------------------------------------------
ok("all four tables get RLS and lose anon/authenticated",
   /enable row level security/.test(sql)
   && /revoke all on table public\.%I from public, anon, authenticated/.test(sql));
ok("no SECURITY DEFINER function is added", !/security definer/i.test(sql));

// ---- the rules agreed ------------------------------------------------------
ok("status is active if ANY variant is active",
   /bool_or\(coalesce\(status, 'active'\) = 'active'\)/.test(sql));
ok("everything else comes from the earliest variant",
   /order by i\.created_at asc, i\.id asc\s*\n\s*limit 1/.test(sql));
ok('"Default Title" becomes no option at all',
   /lower\(btrim\(coalesce\(variant_title, ''\)\)\) <> 'default title'/.test(sql));
ok('the option is called "Size" only when every value is numeric',
   /bool_and\(i\.option1 ~ '\^\[0-9\]\+\(\\\.\[0-9\]\+\)\?\$'\) then 'Size' else 'Option'/.test(sql));

// ---- the bug from 0072 must not repeat -------------------------------------
// A variant stocked at two locations counted twice there. Nothing here may
// count through that table at all.
ok("nothing joins inventory_levels", !/join\s+inventory_levels/i.test(sql));
ok("nothing counts through inventory_levels", !/from\s+inventory_levels/i.test(sql));

// ---- the projection ---------------------------------------------------------
ok("images and image_url are rebuilt by a trigger, not by the app",
   /create trigger variant_images_sync/.test(sql));
ok("the trigger fires on insert, update and delete",
   /after insert or update or delete on public\.variant_images/.test(sql));
ok("image_url is position 1 of the variant's own list",
   /image_url = nullif\(v_urls->>0, ''\)/.test(sql));
ok("the list is ordered by the variant's position", /order by vi\.position/.test(sql));

// ---- the self-test ----------------------------------------------------------
for (const [label, needle] of [
  ["every variant has a product", "have no product"],
  ["handles stay unique", "duplicate handle"],
  ["every storefront URL still resolves", "no longer resolve"],
  ["the active product count is unchanged", "active products before"],
  ["every variant keeps its images in order", "changed their image list"],
]) {
  ok(`the migration tests that ${label}`, sql.includes(needle));
}
ok("a collapsed duplicate image is reported, not hidden",
   /had a repeated or blank image entry collapsed/.test(sql));
ok("the before/after snapshots are taken before anything changes",
   sql.indexOf("_before_images") < sql.indexOf("create table if not exists public.products"));

// ---- the transaction --------------------------------------------------------
ok("one transaction", /^\s*begin;\s*$/m.test(sql) && /^\s*commit;\s*$/m.test(sql));
// Four: the handle set, the active-handle set, the ordered URL list, and the
// before-images snapshot. Named rather than counted, so adding a fifth is a
// deliberate edit rather than a number nudged upward.
for (const t of ["_before_handles", "_before_active", "_variant_urls", "_before_images"]) {
  ok(`${t} is temporary and dies with the transaction`,
     new RegExp(`create temporary table ${t} on commit drop`).test(sql));
}
ok("no snapshot outlives the transaction",
   (sql.match(/create temporary table/g) || []).length === (sql.match(/on commit drop/g) || []).length);

// ---- the projection is true on day one ------------------------------------
// The trigger is created after the backfill, so it never fires during it.
// Without a set-based pass the columns keep their raw arrays until each row
// is next edited.
ok("a set-based rebuild runs after the backfill",
   sql.includes("with rebuilt as") && sql.includes("set images    = coalesce(r.urls"));
ok("variants with no images are emptied, not left stale",
   sql.includes("set images = '[]'::jsonb, image_url = null"));
ok("the rebuild comes after the links are inserted",
   sql.indexOf("with rebuilt as") > sql.indexOf("insert into public.variant_images"));

// ---- image_url leads ---------------------------------------------------------
ok("image_url is placed first, not assumed to be images[0]",
   sql.includes("btrim(i.image_url) as url, 0 as ord"));
ok("one ordered list drives the gallery, the links and the test",
   sql.includes("create temporary table _variant_urls"));

// ---- product-level fields have an owner --------------------------------------
ok("products owns them and pushes to the variants",
   sql.includes("create trigger products_sync_columns"));
ok("the migration does not rewrite disagreeing variants retroactively",
   !sql.includes("update inventory_items i set description = p.description"));

// ---- a variant cannot exist without a product --------------------------------
ok("a before-insert trigger attaches every new variant",
   sql.includes("create trigger inventory_items_attach_product"));
ok("it creates the product when the name is new",
   sql.includes("insert into products (handle, title"));
ok("the self-test checks that trigger exists",
   sql.includes("the product-attaching trigger is missing"));
ok("the self-test checks the projection matches",
   sql.includes("do not match variant_images"));

// ---- a colliding name is refused, not absorbed -----------------------------
// Attaching a second title to an existing handle would recreate exactly the
// mess 0072 spent a migration cleaning up, and would do it silently.
ok("a handle already owned by a different title raises",
   sql.includes("collides with the existing product"));
ok("the message names both titles and the handle",
   /raise exception[\s\S]{0,200}btrim\(new\.product_name\), \(select title from products/.test(sql));
ok("it checks before creating anything",
   sql.indexOf("collides with the existing product") < sql.indexOf("insert into products (handle, title"));

// ---- deleting a product takes its variants -----------------------------------
// The whole catalogue is about to be deleted and re-imported, so this is the
// path that matters rather than an edge case.
ok("product_id cascades on delete",
   /product_id uuid references public\.products \(id\) on delete cascade/.test(sql));
ok("it is not SET NULL, which would leave orphan variants",
   !/product_id uuid references public\.products \(id\) on delete set null/.test(sql));
ok("images cascade with the product", /product_id uuid not null references public\.products \(id\) on delete cascade/.test(sql));
ok("variant links cascade with the variant",
   /item_id  uuid not null references public\.inventory_items \(id\) on delete cascade/.test(sql));
// History is kept by the order line's own snapshot, not by the link.
ok("the file says why deleting is allowed here but was refused in 0072",
   /0072 was de-duplicating a live catalogue/.test(raw));

// ---- old links keep working --------------------------------------------------
ok("the redirect table exists",
   /create table if not exists public\.product_handle_redirects/.test(sql));

// No open redirect. Not "validated against external hosts" — there is
// nowhere to put one. The target is a product, and the storefront builds the
// path itself.
ok("the target is a product, not a URL",
   /product_id  uuid not null references public\.products \(id\) on delete cascade/.test(sql));
ok("there is no column that could hold a host or a scheme",
   !/to_url|target_url|destination|to_handle/.test(sql));

// No chains, no loops: every row points at the product, so one hop always
// lands on that product's current handle.
ok("a redirect points at the product, so renaming twice needs no collapsing",
   /insert into product_handle_redirects \(from_handle, product_id\)/.test(sql));
ok("a product never redirects to itself",
   /delete from product_handle_redirects where from_handle = new\.handle/.test(sql));
ok("the redirect is written when the handle changes",
   /after update of handle on public\.products/.test(sql));
ok("renaming back onto an old handle reclaims it rather than looping",
   sql.indexOf("delete from product_handle_redirects where from_handle = new.handle")
     < sql.indexOf("insert into product_handle_redirects (from_handle, product_id)"));

// Taking over a handle that still points elsewhere is refused, not silent.
ok("a new product cannot move into a live redirect",
   /is a redirect to "%"\. Remove that redirect/.test(sql));
ok("that check runs before the row is written",
   /before insert or update of handle on public\.products/.test(sql));
ok("a product may still hold its own redirect row",
   /r\.product_id is distinct from new\.id/.test(sql));

// Same lock-down as every other new table.
ok("the redirect table is in the RLS and revoke list",
   /'product_handle_redirects'/.test(sql));
ok("a redirect cannot outlive its product",
   /product_handle_redirects[\s\S]{0,400}on delete cascade/.test(sql));

// ---- renaming ---------------------------------------------------------------
ok("renaming a product renames its variants",
   /set product_name = new\.title/.test(sql));
ok("the variants are only rewritten when something actually differs",
   /is distinct from \(new\.title, new\.description/.test(sql));
ok("a variant renamed onto another product is re-attached",
   /new\.product_id := null;/.test(sql));
ok("the attach trigger watches updates as well as inserts",
   /before insert or update of product_name on public\.inventory_items/.test(sql));
ok("a product being renamed does not re-resolve its own variants",
   /if btrim\(new\.product_name\) is not distinct from v_owner then/.test(sql));
ok("the renaming half has its own self-test, which rolls back",
   /__selftest_rollback__/.test(raw) && /ZZ Selftest Alpha 0073/.test(raw));
ok("that self-test proves the redirect, the move and the refusal",
   /renaming a product left no redirect/.test(raw)
   && /did not move to it/.test(raw)
   && /a colliding product name was accepted/.test(raw));

// ---- the app half ----------------------------------------------------------
// The migration and these changes are one deployment: a database where a
// product's handle is a stored column, read by an app that still computes one
// from the name, would serve a different address for the same product
// depending on which code answered.
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");
const data = read("src/lib/storefront-data.ts");
const handler = read("src/lib/storefront-handler.ts");
const feed = read("src/app/api/catalog-feed/route.ts");
const redirects = read("src/lib/product-redirects.ts");
const render = read("src/lib/theme-render-service.ts");

ok("the storefront asks for the handle column",
   /products\(handle,title\)/.test(data));
ok("variants are grouped by the product they belong to, not by their name",
   /const k = str\(r\.product_id\) \?\?/.test(data));
ok("the handle is the stored one",
   /str\(joined\?\.handle\) \?\? handleize/.test(data));
ok("no read-time \"-2\" suffix is invented for a clashing name",
   !/usedHandles/.test(data));
ok("the catalogue feed links by handle",
   /it\.products\?\.handle \|\| handleize/.test(feed));

// The product page reads its galleries by identity. By name it would show an
// empty gallery for a product renamed since the catalogue was cached, and the
// wrong one for two products that share a name.
ok("the product page fetches its pictures by product_id",
   /\.eq\("product_id", productId\)/.test(data));
ok("a row written before 0073 still finds its pictures by name",
   /\.eq\("product_name", String\(product\.title\)\)/.test(data));
ok("each variant's own pictures are collected",
   /byVariant\[String\(r\.id\)\] = own/.test(data));
ok("the whole catalogue does not carry every image",
   !/image_url,images,created_at/.test(data));
ok("the chosen variant decides the main picture",
   /chosen\?\.featured_image/.test(render));
ok("a variant with no pictures of its own falls back to the product's",
   /if \(!own\.length\) return v;/.test(render));

// ---- an old link still works ----------------------------------------------
ok("a renamed product's old address answers 301",
   /status: 301/.test(handler));
ok("it is a permanent redirect, cached",
   /"Cache-Control": "public, max-age=3600"/.test(handler));
ok("only a handle the catalogue does not know is looked up",
   /if \(!known\.productByHandle\.has\((?:asked|wantedHandle)\)\)/.test(handler));
ok("the query string survives the redirect",
   /\$\{(?:mount|linkMount)\}\/products\/\$\{encodeURIComponent\((?:to|local)\)\}\$\{search\}/.test(handler));

// The target is built from a bare handle, so there is no way to send a
// shopper to another site - an open redirect on a storefront is a phishing
// tool wearing the shop's own domain.
ok("the lookup returns a handle, never a URL",
   /Promise<string \| null>/.test(redirects));
ok("anything with a slash, a backslash or a scheme is refused",
   /\[\/\\\\:\]/.test(redirects));
ok("a redirect to itself is ignored",
   /from !== to/.test(redirects));
ok("a missing table does not break the page",
   /catch \{[\s\S]{0,200}return map;/.test(redirects));

// ---- picking a variant shows its pictures ----------------------------------
ok("the switcher is shipped only on a product page",
   /if \(handle === null\) return "";/.test(handler));
ok("nothing is shipped when there is nothing to switch",
   /if \(ids\.length < 2\) return "";/.test(handler));
ok("the theme's own thumbnail is clicked before the image is forced",
   handler.indexOf("var t=thumbFor(b);") < handler.indexOf("paint(want)"));
ok("srcset cannot override the picture we set",
   /m\.removeAttribute\('srcset'\)/.test(handler));

// ---- a damaged sheet is refused -------------------------------------------
// The patterns are lifted out of the real file and run, rather than read:
// a detector that rejects a legitimate Arabic or Danish name would stop an
// import for no reason, and only running it proves it does not.
const importer = read("src/lib/product-import.ts");
const block = importer.match(/const MOJIBAKE = \[([\s\S]*?)\n\];/);
ok("the damaged-text patterns are where the test can reach them", !!block);
if (block) {
  const MOJIBAKE = eval("[" + block[1] + "\n]");
  const flags = (s) => MOJIBAKE.some((re) => re.test(s));

  // Arabic written as UTF-8 and read back as Windows-1252, which is what
  // Excel's plain "CSV" does every time.
  ok("Arabic through the wrong decoder is caught", flags("Ù…Ù†ØªØ¬"));
  ok("a curly quote through the wrong decoder is caught", flags("â€œLipstickâ€"));
  ok("an accented Latin letter is caught", flags("CrÃ¨me de jour"));
  ok("a byte-order mark read as text is caught", flags("\u00ef\u00bb\u00bfProduct name"));

  // And the names that must still import. A lone Ø is a Danish letter and the
  // diameter sign a hardware sheet uses; real Arabic is above U+0600 and
  // cannot look like this.
  ok("real Arabic imports", !flags("أحمر شفاه مطفي رقم ٣"));
  ok("a diameter measurement imports", !flags("Brush Ø 10 mm"));
  ok("a Danish name imports", !flags("Ødegård Jørgensen"));
  ok("a French name imports", !flags("Crème de la crème"));
  ok("an em dash imports", !flags("Lipstick — Nude 04"));
  ok("a lone Ø imports", !flags("Ø"));
}

ok("the row and column it reports match the spreadsheet",
   /row: r \+ 1, column: c \+ 1/.test(importer));
ok("the header row is checked too",
   /for \(let r = 0; r < rows\.length; r\+\+\)/.test(importer));
ok("the import UI refuses the file before any mapping",
   /const damaged = findMojibake\(rows\);/.test(read("src/components/product-import.tsx")));
ok("the message says how to fix it, in both languages",
   /re-save it as CSV UTF-8/.test(read("src/components/product-import.tsx"))
   && /CSV UTF-8 أو/.test(read("src/components/product-import.tsx")));
// A server action is a POST endpoint whose id ships in the page bundle, so the
// refusal cannot live only in the UI.
ok("the server action refuses it as well",
   /if \(rowsHaveMojibake\(rows\)\) return \{ ok: false, error: "mojibake" \};/
     .test(read("src/app/(admin)/products/import-actions.ts")));

// ---- the editor ------------------------------------------------------------
const actions = read("src/app/(admin)/inventory/actions.ts");
const editor = read("src/app/(admin)/inventory/product-editor.tsx");
const productsPage = read("src/app/(admin)/products/page.tsx");

// Images are written one way only. Writing inventory_items.images directly
// would leave the columns saying one thing and variant_images another, and the
// next edit to either would throw away whichever the trigger did not rebuild.
ok("images are written through variant_images",
   /from\("variant_images"\)[\s\S]{0,200}\.insert\(links\)/.test(actions));
ok("a picture is stored once per product, not once per variant",
   /onConflict: "product_id,url"/.test(actions));
ok("a variant's list is replaced, so un-ticking removes the link",
   /from\("variant_images"\)\.delete\(\)\.in\("item_id", ids\)/.test(actions));
ok("a variant with no product is an error, not something to paper over",
   /no_product_for_variant/.test(actions));
ok("an un-ticked upload is kept on the product rather than thrown away",
   /left on the product on purpose/.test(actions));

ok("the editor uploads a picture once and ticks the variants that use it",
   /onToggleUse/.test(editor) && /setVariantImages/.test(editor));
ok("a new picture starts on every variant",
   /return assigned\[url\] \?\? targets\.map\(\(v\) => v\.key\)/.test(editor));
ok("a picture no variant shows is called out",
   /No variant shows this picture/.test(editor));
ok("the gallery opens with every picture the product's variants show",
   /for \(const u of s\.images \?\? \[\]\) if \(!all\.includes\(u\)\) all\.push\(u\)/.test(editor));
ok("the products page hands the editor the product's variants",
   /siblings=\{editFamily\}/.test(productsPage));
ok("the inventory page, which edits one row, is left as it was",
   !/siblings=/.test(read("src/app/(admin)/inventory/page.tsx")));
// Each row carries the pictures ticked for its combination, and the ids come
// back by row key (a retry after a failed save reuses them, never inserts again).
ok("each created variant gets the pictures it was ticked for",
   /const own = imagesFor\(key\);[\s\S]{0,80}images: own,/.test(editor) &&
   /setVariantImages\(rows\.map\(\(r, i\) => \(\{ itemId: ids\[i\], urls: r\.item\.images \}\)\)\)/.test(editor));

// ---- renaming from the editor ----------------------------------------------
ok("the name is changed on the product, not on the one variant",
   /renameProduct\(draft\.productId, newName\)/.test(editor));
ok("the title and the address move together",
   /\.update\(\{ title: name, handle \}\)/.test(actions));
ok("a name that would take another product's address is refused by name",
   /handle_taken:/.test(actions) && /handle_taken:/.test(editor));
ok("the handle is built the same way the database builds it",
   /\[\^a-z0-9\\u0600-\\u06ff\]\+/.test(actions));
ok("the redirect cache is dropped after a rename",
   /forgetProductRedirects\(\)/.test(actions));

// ---- deleting ---------------------------------------------------------------
// A product with no variants is invisible on the storefront but still holds
// its handle, so a replacement could not be given the same address.
ok("deleting the last variant deletes the product",
   /async function removeEmptyProducts/.test(actions));
ok("it is called from both delete paths",
   (actions.match(/await removeEmptyProducts\(/g) ?? []).length === 2);
ok("a product that still has variants is kept",
   /const keep = new Set\(\(alive \?\? \[\]\)/.test(actions));
ok("the product is read before its variants are gone",
   actions.indexOf("read before they are gone") > 0);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
