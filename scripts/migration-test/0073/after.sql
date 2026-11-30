-- What 0073 did to the fixture, asserted against the data rather than the text.
--
-- The migration's own self-test proves the properties that hold for the whole
-- catalogue (nothing lost its handle, no variant changed its gallery). This
-- proves the branches: which option name, which pictures in which order, and
-- the four refusals - things no amount of reading the file can establish.
--
-- Everything that writes is inside a block that rolls back, so this file can
-- be run again against the same database.

\set ON_ERROR_STOP on

do $$
declare
  v_name   text;
  v_urls   jsonb;
  v_count  integer;
  v_text   text;
  v_desc   text;
begin
  -- ---- 1. one product per distinct, trimmed name ---------------------------
  -- Ten from the fixture - Matte Lipstick, Cotton Tee, Single Thing, Spaced
  -- Name, the Arabic one, Gone Product, Scalar Images, Object Images, and the
  -- two whose names have nothing handleizable in them - plus the sample
  -- product an earlier migration seeds (فستان كتان صيفي), which is exactly
  -- the kind of thing a fixture is wrong to assume away.
  select count(*) into v_count from products;
  if v_count <> 11 then
    raise exception 'expected 11 products, found %: %',
      v_count, (select string_agg(title || ' [' || handle || ']', ' ; ') from products);
  end if;

  -- ---- 2. the option is "Size" only when every value is numeric ------------
  select name into v_name from product_options o
    join products p on p.id = o.product_id where p.title = 'Cotton Tee';
  if v_name is distinct from 'Size' then
    raise exception 'Cotton Tee: expected option "Size", found %', coalesce(v_name, 'none');
  end if;

  select name into v_name from product_options o
    join products p on p.id = o.product_id where p.title = 'Matte Lipstick';
  if v_name is distinct from 'Option' then
    raise exception 'Matte Lipstick: expected option "Option", found %', coalesce(v_name, 'none');
  end if;

  -- ---- 3. "Default Title" becomes no option at all -------------------------
  select count(*) into v_count from product_options o
    join products p on p.id = o.product_id where p.title = 'Single Thing';
  if v_count <> 0 then
    raise exception 'Single Thing: expected no option row, found %', v_count;
  end if;
  select count(*) into v_count from inventory_items
   where sku = 'SNG-1' and option1 is not null;
  if v_count <> 0 then
    raise exception 'Single Thing: option1 should be null for a Default Title variant';
  end if;

  -- ---- 4. the image list: image_url first, repeats and blanks gone ---------
  select images into v_urls from inventory_items
   where id = 'aaaaaaaa-0000-0000-0000-000000000001';
  if v_urls <> '["https://img.test/u1.jpg","https://img.test/u2.jpg","https://img.test/u3.jpg"]'::jsonb then
    raise exception 'Nude 04: expected u1,u2,u3 with the repeat and the blanks dropped, found %', v_urls;
  end if;

  -- ---- 5. image_url that was not images[0] ends up first -------------------
  select images into v_urls from inventory_items
   where id = 'aaaaaaaa-0000-0000-0000-000000000002';
  if v_urls <> '["https://img.test/u4.jpg","https://img.test/u2.jpg"]'::jsonb then
    raise exception 'Red 12: expected its main image first, found %', v_urls;
  end if;
  select image_url into v_text from inventory_items
   where id = 'aaaaaaaa-0000-0000-0000-000000000002';
  if v_text is distinct from 'https://img.test/u4.jpg' then
    raise exception 'Red 12: image_url changed to %', coalesce(v_text, 'null');
  end if;

  -- ---- 6. a variant with no pictures has none ------------------------------
  select count(*) into v_count from variant_images
   where item_id = 'aaaaaaaa-0000-0000-0000-000000000003';
  if v_count <> 0 then
    raise exception 'Pink 07: expected no image links, found %', v_count;
  end if;
  select images, image_url into v_urls, v_text from inventory_items
   where id = 'aaaaaaaa-0000-0000-0000-000000000003';
  if v_urls <> '[]'::jsonb or v_text is not null then
    raise exception 'Pink 07: expected an empty gallery, found % / %', v_urls, coalesce(v_text, 'null');
  end if;

  -- ---- 7. a picture shared by two variants is stored once ------------------
  select count(*) into v_count from product_images pi
    join products p on p.id = pi.product_id
   where p.title = 'Cotton Tee';
  if v_count <> 1 then
    raise exception 'Cotton Tee: expected 1 picture for the product, found %', v_count;
  end if;
  select count(*) into v_count from variant_images vi
    join product_images pi on pi.id = vi.image_id
    join products p on p.id = pi.product_id
   where p.title = 'Cotton Tee';
  if v_count <> 2 then
    raise exception 'Cotton Tee: expected 2 variant links to that one picture, found %', v_count;
  end if;

  -- ---- 8. three distinct pictures for the lipstick, deduped per product ----
  select count(*) into v_count from product_images pi
    join products p on p.id = pi.product_id
   where p.title = 'Matte Lipstick';
  if v_count <> 4 then
    raise exception 'Matte Lipstick: expected 4 distinct urls (u1..u4), found %', v_count;
  end if;

  -- ---- 9. the product gallery's order is first-seen ------------------------
  -- u1,u2,u3 come from the earliest variant; u4 from the later one. The
  -- earliest variant's third picture therefore comes before the later
  -- variant's first - one ordering over the pair, not two minimums.
  select jsonb_agg(pi.url order by pi.position) into v_urls
    from product_images pi join products p on p.id = pi.product_id
   where p.title = 'Matte Lipstick';
  if v_urls <> '["https://img.test/u1.jpg","https://img.test/u2.jpg","https://img.test/u3.jpg","https://img.test/u4.jpg"]'::jsonb then
    raise exception 'Matte Lipstick: product gallery out of order: %', v_urls;
  end if;

  -- ---- 10. status is active if ANY variant is active -----------------------
  select status into v_text from products where title = 'Matte Lipstick';
  if v_text is distinct from 'active' then
    raise exception 'Matte Lipstick: one active variant should make the product active, found %', v_text;
  end if;
  select status into v_text from products where title = 'Gone Product';
  if v_text = 'active' then
    raise exception 'Gone Product: every variant is archived, so it must not be active';
  end if;

  -- ---- 11. everything else comes from the earliest variant ----------------
  select vendor, product_type, description into v_text, v_name, v_desc
    from products where title = 'Matte Lipstick';
  if v_text is distinct from 'Earliest Vendor' then
    raise exception 'Matte Lipstick: vendor should come from the earliest variant, found %', coalesce(v_text, 'null');
  end if;
  if v_name is distinct from 'Lipstick' then
    raise exception 'Matte Lipstick: product_type should come from the earliest variant, found %', coalesce(v_name, 'null');
  end if;
  if v_desc is distinct from 'The earliest description.' then
    raise exception 'Matte Lipstick: description should come from the earliest variant, found %', coalesce(v_desc, 'null');
  end if;

  -- ---- 12. a name with spaces is one product, trimmed ---------------------
  select count(*) into v_count from products where title = 'Spaced Name';
  if v_count <> 1 then
    raise exception 'expected one trimmed "Spaced Name" product, found %', v_count;
  end if;
  select count(*) into v_count from inventory_items i
    join products p on p.id = i.product_id where p.title = 'Spaced Name';
  if v_count <> 2 then
    raise exception '"Spaced Name" should have both variants, found %', v_count;
  end if;

  -- ---- 13. Arabic survives the handle regex -------------------------------
  select handle into v_text from products where title = 'أحمر شفاه مطفي';
  if coalesce(v_text, '') = '' then
    raise exception 'the Arabic product got an empty handle';
  end if;

  -- ---- 14. a non-array in images did not take the migration down ----------
  select images into v_urls from inventory_items where sku = 'SCAL-1';
  if v_urls <> '["https://img.test/s1.jpg"]'::jsonb then
    raise exception 'Scalar Images: expected only its image_url, found %', v_urls;
  end if;
  select image_url into v_text from inventory_items where sku = 'SCAL-1';
  if v_text is distinct from 'https://img.test/s1.jpg' then
    raise exception 'Scalar Images: image_url should be kept, found %', v_text;
  end if;

  -- ---- 15. a name with no letters or digits still gets its own address ----
  -- Both of these handleize to nothing. Sharing the empty handle would have
  -- put one product's variants under the other.
  select count(distinct handle) into v_count from products
   where title in ('💄', '★★★');
  if v_count <> 2 then
    raise exception 'the two unhandleizable names share an address (% distinct)', v_count;
  end if;
  select handle into v_text from products where title = '💄';
  if v_text is null or v_text = '' or v_text not like 'product-%' then
    raise exception '💄 got the handle %', coalesce(quote_literal(v_text), 'null');
  end if;
  select count(*) into v_count from inventory_items i
    join products p on p.id = i.product_id where p.title in ('💄', '★★★');
  if v_count <> 2 then
    raise exception 'the unhandleizable products did not keep their variants';
  end if;

  -- ---- 16. every variant belongs to a product -----------------------------
  select count(*) into v_count from inventory_items where product_id is null;
  if v_count <> 0 then
    raise exception '% variant(s) have no product', v_count;
  end if;

  raise notice 'after: the backfill is correct on all 15 counts';
end $$;

-- ---- renaming, refusing, deleting -------------------------------------------
-- These write, so they run inside a block that rolls back.
do $$
declare
  v_prod      uuid;
  v_count     integer;
  v_text      text;
  renamed     boolean := false;
  redirected  boolean := false;
  reclaimed   boolean := false;
  refused_new boolean := false;
  refused_col boolean := false;
  cascaded    boolean := false;
  order_kept  boolean := false;
  projected   boolean := false;
begin
  begin
    select id into v_prod from products where title = 'Cotton Tee';

    -- 16. the handle follows the title, and the variants follow with it
    update products set title = 'Linen Tee', handle = 'linen-tee' where id = v_prod;
    select count(*) into v_count from inventory_items
     where product_id = v_prod and product_name = 'Linen Tee';
    renamed := v_count = 3;

    -- 17. the old address keeps working
    select count(*) into v_count from product_handle_redirects
     where from_handle = 'cotton-tee' and product_id = v_prod;
    redirected := v_count = 1;

    -- 18. renaming back reclaims the handle instead of looping
    update products set title = 'Cotton Tee', handle = 'cotton-tee' where id = v_prod;
    select count(*) into v_count from product_handle_redirects
     where from_handle = 'cotton-tee';
    reclaimed := v_count = 0;

    -- 19. a new product may not move into a live redirect
    update products set title = 'Linen Tee', handle = 'linen-tee' where id = v_prod;
    begin
      insert into products (handle, title) values ('cotton-tee', 'Someone Else');
      refused_new := false;
    exception when others then
      refused_new := sqlerrm like '%is a redirect to%';
    end;

    -- 20. a variant whose name collides with a different product's handle
    begin
      insert into inventory_items (product_name, price, tracked)
      values ('MATTE   lipstick', 10, true);
      refused_col := false;
    exception when others then
      refused_col := sqlerrm like '%collides with the existing product%';
    end;

    -- 21. the projection is maintained after the migration, not only during it
    update variant_images set position = position + 10
     where item_id = 'bbbbbbbb-0000-0000-0000-000000000001';
    select image_url into v_text from inventory_items
     where id = 'bbbbbbbb-0000-0000-0000-000000000001';
    projected := v_text = 'https://img.test/tee.jpg';

    -- 22. deleting a product takes its variants, their links and its pictures
    select id into v_prod from products where title = 'Matte Lipstick';
    delete from products where id = v_prod;
    select count(*) into v_count from inventory_items where product_id = v_prod;
    if v_count <> 0 then
      cascaded := false;
    else
      select count(*) into v_count from product_images where product_id = v_prod;
      cascaded := v_count = 0;
    end if;

    -- 23. the order that sold it keeps its row and loses only the link
    select count(*) into v_count from store_order_items
     where id = '77777777-0000-0000-0000-000000000002' and item_id is null;
    order_kept := v_count = 1;

    raise exception using errcode = 'P0001', message = '__after_rollback__';
  exception when others then
    if sqlerrm <> '__after_rollback__' then raise; end if;
  end;

  if not renamed     then raise exception 'renaming a product did not rename its variants'; end if;
  if not redirected  then raise exception 'renaming left no redirect from the old handle'; end if;
  if not reclaimed   then raise exception 'renaming back did not reclaim the old handle'; end if;
  if not refused_new then raise exception 'a new product was allowed to take a live redirect'; end if;
  if not refused_col then raise exception 'a colliding variant name was accepted'; end if;
  if not projected   then raise exception 'images/image_url is not rebuilt from variant_images after the migration'; end if;
  if not cascaded    then raise exception 'deleting a product left its variants or pictures behind'; end if;
  if not order_kept  then raise exception 'deleting a product damaged the order that sold it'; end if;

  raise notice 'after: rename, redirect, reclaim, both refusals, the projection, the cascade and the order all behave';
end $$;

-- ---- nothing a visitor can reach -------------------------------------------
-- Moved here from the shared probe: these name 0073's five tables and its
-- trigger functions, so they are 0073's business and not every migration's.
-- The lock-down, proved by trying it rather than by reading the GRANT.
--
-- Both directions matter and they fail in opposite ways. If anon can read the
-- new tables, the catalogue's internals are on the public internet through
-- PostgREST. If service_role cannot, the shop is down - RLS with no policies
-- and no grant is a table nobody can read, and that is exactly how the first
-- version of this looked.

do $$
declare
  t      text;
  n      bigint;
  tables text[] := array['products', 'product_options', 'product_images',
                         'variant_images', 'product_handle_redirects'];
  leaked text[] := '{}';
  closed text[] := '{}';
begin
  -- ---- anon must not be able to read any of them ---------------------------
  foreach t in array tables loop
    begin
      -- Re-set inside the loop on purpose: catching an exception rolls back to
      -- the implicit savepoint, and SET LOCAL is rolled back with it.
      set local role anon;
      execute format('select count(*) from public.%I', t) into n;
      -- Reaching here means anon still holds SELECT. It may have returned 0
      -- rows because RLS has no policy, but the privilege is the thing the
      -- migration set out to remove.
      leaked := leaked || t;
    exception when insufficient_privilege then
      null;  -- as intended
    end;
  end loop;
  reset role;

  -- ---- the role the app connects as must be able to -------------------------
  foreach t in array tables loop
    begin
      set local role service_role;
      execute format('select count(*) from public.%I', t) into n;
    exception when others then
      closed := closed || t;
    end;
  end loop;
  reset role;

  if array_length(leaked, 1) > 0 then
    raise exception 'anon still has read access to: %', array_to_string(leaked, ', ');
  end if;
  if array_length(closed, 1) > 0 then
    raise exception 'service_role cannot read: % - the shop would be down', array_to_string(closed, ', ');
  end if;

  raise notice 'probe: anon is locked out of all five tables, service_role can read all five';
end $$;

-- The functions 0073 adds must not be SECURITY DEFINER. They are triggers;
-- there is nothing for them to elevate.
do $$
declare
  v_bad text;
begin
  select string_agg(p.proname, ', ') into v_bad
    from pg_proc p
    join pg_namespace ns on ns.oid = p.pronamespace
   where ns.nspname = 'public'
     and p.prosecdef
     and p.proname in ('sync_variant_image_columns', 'sync_product_columns',
                       'keep_old_handle', 'handle_not_a_redirect',
                       'attach_variant_to_product');
  if v_bad is not null then
    raise exception '0073 added SECURITY DEFINER function(s): %', v_bad;
  end if;
  raise notice 'probe: none of 0073''s functions is SECURITY DEFINER';
end $$;
