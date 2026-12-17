-- 0101: the shopper's language on orders and customers.
--
-- APPLY ON THE SERVER BEFORE MERGING feat/translate-urls-orders.
-- Additive only: two nullable columns and an index. Without them orders are
-- placed exactly as before (lib/orders stamps the language in a separate
-- update, skipped when the column is missing) and every message goes out in
-- the store's default language.
--
--   store_orders.language              the storefront language the order was placed in
--                                      (store_locales code: "ar", "en", "fr"...); null for
--                                      orders placed before this = the store's default language
--   store_customers.preferred_language the language of the customer's latest order

begin;

alter table public.store_orders    add column if not exists language text;
alter table public.store_customers add column if not exists preferred_language text;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'store_orders_language_shape') then
    alter table public.store_orders
      add constraint store_orders_language_shape check (language is null or language ~ '^[a-z]{2,3}(-[a-z0-9]{2,8})?$');
  end if;
  if not exists (select 1 from pg_constraint where conname = 'store_customers_preferred_language_shape') then
    alter table public.store_customers
      add constraint store_customers_preferred_language_shape check (preferred_language is null or preferred_language ~ '^[a-z]{2,3}(-[a-z0-9]{2,8})?$');
  end if;
end $$;

-- The orders list filters by language.
create index if not exists store_orders_language on public.store_orders (language);

commit;

-- PostgREST learns the new columns now, not on its next restart.
notify pgrst, 'reload schema';
