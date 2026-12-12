-- A product's search snippet: the title and meta description Google shows.
--
-- ⚠️ This changes the database. Take a backup first.
--
-- Shopify keeps an SEO title and description on each product; empty means the
-- page uses the product's own title and description. The dashboard can now
-- write them (by hand or with AI) and the shop uses them in <title>,
-- <meta name="description"> and the social preview tags. Additive only.

begin;

alter table public.products
  add column if not exists seo_title text,
  add column if not exists seo_description text;

commit;
