-- 0089: the product → variants sync (0073) runs only when a synced column changes.
--
-- 0073's products_sync_columns copied title, description, vendor,
-- product_type, status and tags from products onto every variant after ANY
-- update of a products row. 0088 added products.translations, and saving a
-- translation (the product editor's language tabs, Products → Translations,
-- scripts/translate-products.mjs) is an update of that row too - so it also
-- pushed products.description onto the variants. Where products.description
-- was empty or older than the variants' text, saving a translation erased or
-- rewound the description the shop shows.
--
-- The function is unchanged. The trigger now fires only when one of the six
-- columns it copies is in the UPDATE and actually changes, so a translation
-- (or SEO, handle or any other column) leaves the variants alone, and a real
-- edit of the product still carries its variants with it, exactly as before.
--
-- products_sync_is_scoped() lets the app see that this is applied: until it
-- answers, the app refuses to save a translation for a product whose
-- variants differ from the product row.
begin;

drop trigger if exists products_sync_columns on public.products;
create trigger products_sync_columns
  after update of title, description, vendor, product_type, status, tags on public.products
  for each row
  when (
       old.title        is distinct from new.title
    or old.description  is distinct from new.description
    or old.vendor       is distinct from new.vendor
    or old.product_type is distinct from new.product_type
    or old.status       is distinct from new.status
    or old.tags         is distinct from new.tags
  )
  execute function public.sync_product_columns();

create or replace function public.products_sync_is_scoped()
returns boolean
language sql
stable
as $$ select true $$;

revoke all on function public.products_sync_is_scoped() from public, anon, authenticated;
grant execute on function public.products_sync_is_scoped() to service_role;

-- ---- prove it ----------------------------------------------------------------
-- On a real product with a variant: setting translations must leave the
-- variant as it was, and changing the description must still reach it. Both
-- are rolled back: the inner block ends by raising, which undoes its writes.
do $$
declare
  v_pid   uuid;
  v_item  uuid;
  v_desc  text;
  v_after text;
begin
  select i.product_id, i.id, i.description into v_pid, v_item, v_desc
    from inventory_items i where i.product_id is not null limit 1;
  if v_pid is null then
    raise notice '0089 self-test skipped: no product with a variant';
    return;
  end if;
  begin
    update inventory_items set description = 'zz selftest 0089 variant' where id = v_item;
    update products set translations = translations where id = v_pid;
    select description into v_after from inventory_items where id = v_item;
    if v_after is distinct from 'zz selftest 0089 variant' then
      raise exception '0089 self-test FAILED: a translations update still rewrote the variant';
    end if;
    update products set description = 'zz selftest 0089 product' where id = v_pid;
    select description into v_after from inventory_items where id = v_item;
    if v_after is distinct from 'zz selftest 0089 product' then
      raise exception '0089 self-test FAILED: a description change no longer reaches the variant';
    end if;
    raise exception 'zz_0089_ok';
  exception when others then
    if sqlerrm <> 'zz_0089_ok' then raise; end if;
  end;
end $$;

notify pgrst, 'reload schema';

commit;
