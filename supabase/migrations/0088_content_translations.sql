-- Arabic and English text for products and collections, stored rather than
-- machine-translated in the shopper's browser.
--
-- ⚠️ This changes the database. Take a backup first.
--
-- One jsonb column per table, keyed by language:
--
--   products.translations    {"ar": {"title","description","seo_title","seo_description"},
--                             "en": {...same keys...}}
--   collections.translations {"ar": {"title","description"}, "en": {...}}
--
-- On `products`, not `inventory_items`: inventory_items is one row per
-- VARIANT, so text there would be copied onto every size and shade and could
-- disagree between them. products is one row per product, the same place the
-- SEO title already lives (0084), and the catalogue already joins it.
--
-- The existing columns stay as they are and stay the fallback: a language
-- with no text of its own shows the English text, then the original. Nothing
-- that reads title/description today (search, the Meta feed, orders,
-- collection rules matching by name) changes.
--
-- Additive only. Safe to run more than once.

begin;

alter table public.products
  add column if not exists translations jsonb not null default '{}'::jsonb;

alter table public.collections
  add column if not exists translations jsonb not null default '{}'::jsonb;

-- An object at the top, so a stray string or array can never reach the shop.
alter table public.products drop constraint if exists products_translations_object;
alter table public.products
  add constraint products_translations_object check (jsonb_typeof(translations) = 'object');

alter table public.collections drop constraint if exists collections_translations_object;
alter table public.collections
  add constraint collections_translations_object check (jsonb_typeof(translations) = 'object');

commit;
