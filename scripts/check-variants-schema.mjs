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
ok("the snapshots do not outlive it", (sql.match(/on commit drop/g) || []).length === 3);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
