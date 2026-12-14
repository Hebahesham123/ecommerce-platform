-- A new store, after its migrations (platform.sh create), once:
--   psql -v store_name=... < fresh-store.sql
--
-- Some migrations seed examples so BeautyBar's screens were not empty on day one:
-- BeautyBar's discount codes, six demo products, a second warehouse, an accounting
-- entity called "Beauty Bar". A new store starts with none of BeautyBar's and with
-- its own name. Defaults that are settings, not BeautyBar's data (menus, loyalty
-- levels, chart of accounts, templates), stay: the owner edits them.

begin;

-- BeautyBar's discount codes (0001).
delete from public.discounts;

-- Demo products and their stock (0006), and the second warehouse.
delete from public.inventory_levels;
delete from public.inventory_items;
delete from public.locations where is_default is not true;

-- The accounting entity (0046) carries the store's name.
update public.entities set name = :'store_name' where name = 'Beauty Bar';

-- The name in Settings > General and the name search engines see (SEO).
update public.store_settings
   set data = jsonb_set(
                jsonb_set(coalesce(data, '{}'::jsonb), '{general}',
                          coalesce(data->'general', '{}'::jsonb) || jsonb_build_object('store_name', :'store_name')),
                '{seo}',
                coalesce(data->'seo', '{}'::jsonb) || jsonb_build_object('siteName', :'store_name'))
 where id = 'default';

commit;
