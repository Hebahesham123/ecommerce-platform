-- =============================================================================
-- ONE TRANSACTION. Everything here lands together or not at all.
-- =============================================================================
begin;

-- =============================================================================
-- Remove the duplicate product names that collide on their storefront handle.
--
-- ⚠️ This DELETES rows from inventory_items. Take a backup first.
--
-- Eighteen product names share a handle with another name, so one of each
-- pair is already unreachable on the storefront: /products/<handle> can only
-- resolve to one of them. Sixteen are the same product imported twice, once
-- with its punctuation mangled — "Women’s" beside "Womenâs" — and the
-- mangled copy always arrived as a single variant with a single image. The
-- other two differ only by capitalisation and by a double space.
--
-- This has to happen before the variants migration, which cannot build a
-- unique handle per product while two products want the same one.
--
-- WHICH SIDE SURVIVES, COMPUTED RATHER THAN LISTED
--
-- Ranked by: most variants, then most stock on hand, then most images, then
-- byte order on the name. Ids are never named — they differ between the
-- server and any copy of it, and a list of ids is a list that goes stale.
--
-- That ranking reproduces all eighteen decisions on this catalogue: the
-- sixteen mangled copies lose on variant count (1 against 4–8); the YSL
-- wallet pair is decided on stock (7 against 1); and the Prada sunglasses
-- pair, identical on every count, is decided by byte order, where "With"
-- precedes "with". If a group is ever tied on all four this refuses to
-- guess and says so.
--
-- NOTHING REFERENCED IS DELETED
--
-- Five tables point at inventory_items. This refuses outright if a row it
-- would remove appears in any of the four that would be left holding
-- nothing:
--
--   store_order_items      ON DELETE SET NULL  → checked, refuses
--   return_request_items   ON DELETE SET NULL  → checked, refuses
--   live_stream_products   ON DELETE SET NULL  → checked, refuses
--   collection_products    ON DELETE SET NULL  → duplicate links removed,
--                                                refuses if it is the only
--                                                copy in that collection
--   inventory_levels       ON DELETE CASCADE   → goes with the row, by design
--
-- Collections are the one place where a link to a doomed row is usually not
-- a loss. collection_products is unique on (collection_id, product_name), so
-- the two spellings are two rows: the collection lists the same product
-- twice today, once under each. Removing the losing entry is the point of
-- the exercise, not a casualty of it — but only where the surviving name is
-- in that same collection. Where it is not, deleting would quietly take the
-- product out of the collection, and that still refuses.
--
-- SET NULL is why the first four are checked rather than relied upon: the
-- database would happily blank the link and leave a collection holding a
-- line that points at nothing. A hole, not an error.
--
-- inventory_levels is the exception on purpose — the stock rows belong to
-- the variant and should go with it — so the stock is counted and announced
-- before the delete instead.
--
-- On this catalogue none of the four applies: every colliding row has been
-- ordered zero times.
-- =============================================================================

do $$
declare
  r           record;
  v_groups    integer := 0;
  v_deleted   integer := 0;
  v_stock     integer;
  v_links     integer := 0;
  v_tied      text;
begin
  -- The handle expression is the ASCII one from the production check that
  -- found these eighteen. The storefront also keeps Arabic letters, but no
  -- colliding name here contains any, and both expressions agree on all
  -- eighteen groups.
  create temporary table _collide on commit drop as
  with named as (
    select
      i.id,
      btrim(i.product_name) as name,
      regexp_replace(regexp_replace(lower(btrim(i.product_name)), '[^a-z0-9]+', '-', 'g'),
                     '^-+|-+$', '', 'g') as handle,
      coalesce(jsonb_array_length(i.images), 0) as images
    from inventory_items i
  ),
  per_name as (
    select n.handle, n.name,
           count(*)                                   as variants,
           sum(n.images)                              as images,
           coalesce(sum(lv.on_hand), 0)               as stock
      from named n
      left join inventory_levels lv on lv.item_id = n.id
     group by n.handle, n.name
  ),
  ranked as (
    select p.*,
           count(*) over (partition by p.handle) as names_on_handle,
           row_number() over (
             partition by p.handle
             order by p.variants desc, p.stock desc, p.images desc, p.name collate "C" asc
           ) as rank
      from per_name p
  )
  select * from ranked where names_on_handle > 1;

  select count(distinct handle) into v_groups from _collide;
  if v_groups = 0 then
    raise notice '0072: no colliding product names — nothing to do';
    return;
  end if;

  -- Where variants, stock and images are all equal the name's byte order
  -- decided it. That is a real decision and a quiet one, so it is announced
  -- rather than refused: the Prada sunglasses pair is exactly this case, and
  -- byte order is what puts "With The" ahead of "with The".
  select string_agg(distinct handle, ', ') into v_tied
    from _collide a
   where a.rank = 2
     and exists (
       select 1 from _collide b
        where b.handle = a.handle and b.rank = 1
          and b.variants = a.variants and b.stock = a.stock and b.images = a.images
     );
  if v_tied is not null then
    raise notice '0072: decided on name order alone for handle(s) % — check these two by eye', v_tied;
  end if;

  -- Refuse to delete anything with history attached.
  for r in
    select c.handle, c.name, i.id
      from _collide c
      join inventory_items i on btrim(i.product_name) = c.name
     where c.rank > 1
  loop
    -- All four references, not just the two with history behind them.
    -- collection_products and live_stream_products are ON DELETE SET NULL,
    -- so deleting a row that sits in a collection or a live would leave
    -- that collection holding a line pointing at nothing — a silent hole
    -- rather than an error, which is the worst kind.
    if exists (select 1 from store_order_items      where item_id = r.id) then
      raise exception '0072: "%" is on an order — resolve it by hand', r.name;
    end if;
    if exists (select 1 from return_request_items   where item_id = r.id) then
      raise exception '0072: "%" is on a return — resolve it by hand', r.name;
    end if;
    -- Collections are handled below rather than here: where the keeper is
    -- already in the same collection the link is a duplicate entry, not a
    -- loss, and the collection currently shows the product twice.
    if exists (select 1 from live_stream_products   where item_id = r.id) then
      raise exception '0072: "%" is in a live — remove it from the live first', r.name;
    end if;
  end loop;

  -- ---- collection links -----------------------------------------------------
  -- A doomed row sitting in a collection is a duplicate entry wherever the
  -- surviving name is in that same collection — the collection is showing
  -- the product twice today, once under each spelling. Removing the losing
  -- link is the whole point, so those are deleted rather than refused.
  --
  -- Where the keeper is NOT in that collection, deleting would quietly take
  -- the product out of it. That still refuses.
  for r in
    select cp.id            as link_id,
           cp.collection_id as collection_id,
           col.title        as collection_title,
           c.name           as doomed_name,
           k.name           as keeper_name
      from _collide c
      join inventory_items i      on btrim(i.product_name) = c.name
      join collection_products cp on cp.item_id = i.id
      join _collide k             on k.handle = c.handle and k.rank = 1
      left join collections col   on col.id = cp.collection_id
     where c.rank > 1
  loop
    if exists (
      select 1
        from collection_products x
        left join inventory_items xi on xi.id = x.item_id
       where x.collection_id = r.collection_id
         and x.id <> r.link_id
         and (btrim(x.product_name) = r.keeper_name or btrim(xi.product_name) = r.keeper_name)
    ) then
      delete from collection_products where id = r.link_id;
      v_links := v_links + 1;
      raise notice '0072: collection "%" listed this product twice — removing the "%" entry, keeping "%"',
        coalesce(r.collection_title, r.collection_id::text), r.doomed_name, r.keeper_name;
    else
      raise exception '0072: "%" is the only copy of this product in collection "%" — add "%" to that collection first, or remove it',
        r.doomed_name, coalesce(r.collection_title, r.collection_id::text), r.keeper_name;
    end if;
  end loop;

  -- Say what is going, and what stock goes with it.
  for r in
    select c.handle, c.name, c.variants, c.stock, c.images,
           (select string_agg(x.name, ' | ') from _collide x where x.handle = c.handle and x.rank = 1) as keeping
      from _collide c
     where c.rank > 1
     order by c.handle
  loop
    raise notice '0072: /% — deleting "%" (% variant(s), % on hand, % image(s)); keeping "%"',
      r.handle, r.name, r.variants, r.stock, r.images, r.keeping;
    v_stock := r.stock;
    if v_stock > 0 then
      raise notice '0072:    ⚠ % unit(s) of stock are being deleted with it', v_stock;
    end if;
  end loop;

  with doomed as (
    select i.id
      from inventory_items i
      join _collide c on btrim(i.product_name) = c.name
     where c.rank > 1
  )
  delete from inventory_items where id in (select id from doomed);
  get diagnostics v_deleted = row_count;

  raise notice '0072: % duplicate collection link(s) and % duplicate variant row(s) removed across % handle(s)',
    v_links, v_deleted, v_groups;
end $$;

-- ---- prove it ---------------------------------------------------------------
-- The thing the variants migration needs: no handle is claimed twice.
do $$
declare
  v_left integer;
  v_list text;
begin
  with named as (
    select btrim(product_name) as name,
           regexp_replace(regexp_replace(lower(btrim(product_name)), '[^a-z0-9]+', '-', 'g'),
                          '^-+|-+$', '', 'g') as handle
      from inventory_items
  )
  select count(*), string_agg(handle, ', ')
    into v_left, v_list
    from (select handle from named group by handle having count(distinct name) > 1) t;

  if v_left > 0 then
    raise exception '0072 self-test FAILED: % handle(s) are still claimed by two names: %', v_left, v_list;
  end if;
  raise notice '0072 self-test: every product name now owns its handle outright';
end $$;

commit;
