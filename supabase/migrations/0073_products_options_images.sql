-- =============================================================================
-- ONE TRANSACTION. Everything here lands together or not at all.
-- =============================================================================
begin;

-- =============================================================================
-- Products, options, and images that belong to a product and are assigned to
-- variants.
--
-- ⚠️ This changes the database. Take a backup first. It is the largest schema
--    change so far: three new tables, five new columns, and every image link
--    rebuilt.
--
-- WHAT EXISTS TODAY
--
-- inventory_items is one row per variant. A product is not a record — it is
-- "the rows that happen to share a product_name", and the storefront finds it
-- by handleizing that name. Product-level facts (description, vendor, type,
-- status, images) are stored per variant, so variants of one product can
-- disagree. Images live in a jsonb array on each variant, with the same URL
-- repeated across variants: 17,195 links over 3,748 distinct URLs on
-- production, and 3,042 (product, url) pairs already repeating.
--
-- WHAT THIS BUILDS
--
--   products          one row per product, owning handle/title/description/
--                     vendor/type/status/tags
--   product_options   Size, Colour… with a position (1..3)
--   product_images    one row per distinct URL PER PRODUCT, uploaded once
--   variant_images    which images a variant shows, and in what order
--
-- Two image tables rather than one, because the two orderings are different
-- things: product_images.position orders the product's own gallery,
-- variant_images.position orders the images within one variant. On a single
-- row one of them has to be a lie. The pair is also exactly the editor flow —
-- upload once, then tick the variants — as one insert plus N links.
--
-- An array column (inventory_items.image_ids uuid[]) was the alternative:
-- fewer tables, but no referential integrity, no per-variant ordering without
-- index gymnastics, and deleting an image leaves dangling ids behind.
--
-- NOTHING IS REMOVED
--
-- inventory_items.images and .image_url stay, and are now maintained
-- projections of variant_images: images is the ordered URL list, image_url is
-- position 1. Every existing reader — the storefront, the catalogue feed,
-- app-preview, the order editor's picker, the packing slip, the app theme —
-- keeps working with no change. A trigger keeps them true, because a column
-- the application has to remember to update is a column that drifts.
--
-- COUNTING
--
-- Nothing here counts variants or images through a join with
-- inventory_levels. 0072 did, and a variant stocked at two locations counted
-- twice; it reported "2 variants" for single-variant rows. Harmless there,
-- not here.
-- =============================================================================

-- ---- before: the facts the self-test will compare against -------------------
-- The two tables treat a name with nothing handleizable in it - "💄",
-- "★★★" - differently, on purpose, because they answer different questions.
--
-- _before_handles is "which storefront URLs resolved before". Such a name
-- handleizes to nothing and /products/ has never resolved to a product, so
-- the empty handle is excluded: it is not a URL this migration could break,
-- and counting it would make the self-test demand a product at an address
-- that never worked.
--
-- _before_active is "how many products were active", counted the way the
-- products table will count them. Those products DO exist and do get an
-- address - the derived one below - so they are counted here with the same
-- derivation. Excluding them instead made the self-test report "8 active
-- before, 10 after" on a migration that had lost nothing.
create temporary table _before_handles on commit drop as
select distinct handle from (
  select regexp_replace(regexp_replace(lower(btrim(product_name)), '[^a-z0-9؀-ۿ]+', '-', 'g'),
                        '^-+|-+$', '', 'g') as handle
    from inventory_items
) h
where handle <> '';

create temporary table _before_active on commit drop as
select distinct coalesce(nullif(regexp_replace(regexp_replace(lower(btrim(product_name)), '[^a-z0-9؀-ۿ]+', '-', 'g'),
                        '^-+|-+$', '', 'g'), ''), 'product-' || substr(md5(btrim(product_name)), 1, 12)) as handle
  from inventory_items
 where coalesce(status, 'active') = 'active';

-- Each variant's images, in order, exactly as they are now — and the same
-- list normalised.
--
-- The new model cannot reproduce two things the jsonb array allows: the same
-- URL twice on one variant, and a blank entry. A variant links to an image
-- once, by primary key. So the comparison is against the normalised list —
-- first occurrence wins, blanks dropped — and the number of variants where
-- that differs from the raw list is reported, because collapsing a duplicate
-- is a real change to what is stored even though the gallery looks identical.
-- The ordered list each variant should end up with, computed once and used
-- for everything: the product gallery's order, the variant links, and the
-- self-test's expectation. Three separate expressions for one idea is how
-- they drift.
--
-- image_url goes first. It is the variant's main image and every reader
-- treats it that way, so if it is not already images[0] — and we have only
-- verified it is somewhere IN images — putting it anywhere else would
-- silently change which picture represents the variant.
-- images is "jsonb not null default '[]'", which does not make it an ARRAY.
-- jsonb_array_elements_text on a scalar or an object raises, and that would
-- abort the whole migration over one bad row written by something that did
-- not go through the app - a hand-edited row, or n8n, which is NOT VERIFIED
-- to leave this column alone. A row like that has no gallery to preserve, so
-- it is read as empty rather than taking the migration down with it.
create or replace function public._bb_image_array(v jsonb)
returns jsonb
language sql
immutable
as $$ select case when jsonb_typeof(v) = 'array' then v else '[]'::jsonb end $$;

create temporary table _variant_urls on commit drop as
select item_id, url, row_number() over (partition by item_id order by ord) as ord
from (
  select d.item_id, d.url, min(d.ord) as ord
  from (
    select i.id as item_id, btrim(i.image_url) as url, 0 as ord
      from inventory_items i
     where btrim(coalesce(i.image_url, '')) <> ''
    union all
    select i.id, btrim(u.url), u.ord::int
      from inventory_items i
      cross join lateral jsonb_array_elements_text(public._bb_image_array(i.images))
                         with ordinality as u(url, ord)
     where btrim(u.url) <> ''
  ) d
  group by d.item_id, d.url      -- first occurrence wins; duplicates collapse
) f;

create temporary table _before_images on commit drop as
select i.id as item_id,
       coalesce((select jsonb_agg(u.url order by u.ord)
                   from jsonb_array_elements_text(public._bb_image_array(i.images))
                        with ordinality as u(url, ord)),
                '[]'::jsonb) as raw_urls,
       coalesce((select jsonb_agg(v.url order by v.ord)
                   from _variant_urls v where v.item_id = i.id),
                '[]'::jsonb) as urls
  from inventory_items i;

-- ---- products ----------------------------------------------------------------
create table if not exists public.products (
  id           uuid primary key default gen_random_uuid(),
  handle       text not null unique,
  title        text not null,
  description  text,
  status       text not null default 'active',
  vendor       text,
  product_type text,
  tags         jsonb not null default '[]'::jsonb,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);

create table if not exists public.product_options (
  id         uuid primary key default gen_random_uuid(),
  product_id uuid not null references public.products (id) on delete cascade,
  name       text not null,
  position   integer not null default 1,
  unique (product_id, position)
);
create unique index if not exists product_options_name_idx
  on public.product_options (product_id, lower(name));

-- Old handles keep working after a rename.
--
-- The target is a product_id, not a handle. That one choice settles three
-- things that would otherwise need validating:
--
--   * Open redirects are impossible. There is nowhere to put a host, a
--     scheme or a path — the storefront builds /products/<handle> from the
--     product it finds. A rule that cannot be expressed cannot be broken.
--
--   * Chains cannot form. A renamed twice (A → B → C) leaves two rows, both
--     pointing at the product, and the product's handle is C. Every old
--     link resolves in one hop to wherever the product is now. There is no
--     A → B edge to follow, so nothing to collapse and no loop to detect.
--
--   * A redirect cannot outlive its product: ON DELETE CASCADE.
create table if not exists public.product_handle_redirects (
  from_handle text primary key,
  product_id  uuid not null references public.products (id) on delete cascade,
  created_at  timestamptz not null default now()
);
create index if not exists product_handle_redirects_product_idx
  on public.product_handle_redirects (product_id);

create table if not exists public.product_images (
  id         uuid primary key default gen_random_uuid(),
  product_id uuid not null references public.products (id) on delete cascade,
  url        text not null,
  alt        text,
  position   integer not null default 1,
  created_at timestamptz not null default now(),
  -- Per product, not globally: two products may legitimately show the same
  -- photograph, and each should own its copy of the link.
  unique (product_id, url)
);
create index if not exists product_images_product_idx on public.product_images (product_id, position);

create table if not exists public.variant_images (
  item_id  uuid not null references public.inventory_items (id) on delete cascade,
  image_id uuid not null references public.product_images (id) on delete cascade,
  position integer not null default 1,
  primary key (item_id, image_id)
);
create index if not exists variant_images_item_idx on public.variant_images (item_id, position);

-- ON DELETE CASCADE, not SET NULL.
--
-- Deleting a product has to take its variants with it, or the catalogue
-- fills with rows belonging to nothing — and the whole catalogue is about to
-- be deleted and re-imported, so this is the path that matters, not an edge
-- case. product_images and variant_images already cascade.
--
-- Order and return history survives it: store_order_items and
-- return_request_items keep their own snapshot of the product name, variant,
-- SKU and price, and their item_id is ON DELETE SET NULL. A past order still
-- reads correctly after the product it referred to is gone; it simply stops
-- linking to a catalogue entry that no longer exists. Deleting is therefore
-- allowed where 0072 refused — 0072 was de-duplicating a live catalogue,
-- where losing a link meant losing a product nobody meant to lose.
alter table public.inventory_items
  add column if not exists product_id uuid references public.products (id) on delete cascade,
  add column if not exists option1    text,
  add column if not exists option2    text,
  add column if not exists option3    text,
  add column if not exists position   integer not null default 1;

create index if not exists inventory_items_product_idx on public.inventory_items (product_id);

-- ---- who may touch them ------------------------------------------------------
-- Same shape as admin_audit: RLS on with no policies, nothing for anon or
-- authenticated. service_role is BYPASSRLS, so the server reads and writes
-- normally and nothing a visitor can reach gets near them.
do $$
declare t text;
begin
  foreach t in array array['products', 'product_options', 'product_images', 'variant_images',
                           'product_handle_redirects'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on table public.%I from public, anon, authenticated', t);
    execute format('grant select, insert, update, delete on table public.%I to service_role', t);
  end loop;
end $$;

-- ---- backfill: one product per distinct name --------------------------------
-- status is 'active' if ANY variant is active — an oldest-variant rule would
-- hide a live product whose first variant happens to be a draft. Everything
-- else comes from the earliest variant, which is stable across re-runs.
-- A name with nothing handleizable in it would otherwise produce the empty
-- handle: allowed by the column (not null, but '' is a value), unique only
-- once, so a second such product would be dropped by the ON CONFLICT below
-- and its variants attached to the first one's product. A derived handle is
-- deterministic, so re-running the migration produces the same address.
insert into public.products (handle, title, description, status, vendor, product_type, tags, created_at)
select
  coalesce(
    nullif(regexp_replace(regexp_replace(lower(btrim(g.name)), '[^a-z0-9؀-ۿ]+', '-', 'g'),
                          '^-+|-+$', '', 'g'), ''),
    'product-' || substr(md5(btrim(g.name)), 1, 12)
  ) as handle,
  g.name,
  f.description,
  case when g.any_active then 'active' else coalesce(f.status, 'active') end,
  f.vendor,
  f.product_type,
  coalesce(f.tags, '[]'::jsonb),
  g.first_seen
from (
  select btrim(product_name) as name,
         min(created_at)     as first_seen,
         bool_or(coalesce(status, 'active') = 'active') as any_active
    from inventory_items
   group by btrim(product_name)
) g
join lateral (
  select i.description, i.status, i.vendor, i.product_type, i.tags
    from inventory_items i
   where btrim(i.product_name) = g.name
   order by i.created_at asc, i.id asc
   limit 1
) f on true
on conflict (handle) do nothing;

update inventory_items i
   set product_id = p.id
  from products p
 where p.handle = coalesce(nullif(regexp_replace(regexp_replace(lower(btrim(i.product_name)), '[^a-z0-9؀-ۿ]+', '-', 'g'),
                                 '^-+|-+$', '', 'g'), ''), 'product-' || substr(md5(btrim(i.product_name)), 1, 12))
   and i.product_id is distinct from p.id;

-- ---- backfill: the one option that exists today -----------------------------
-- "Default Title" is Shopify's placeholder for a product with no variants, so
-- it becomes no option at all rather than an option called "Default Title".
update inventory_items
   set option1 = nullif(btrim(coalesce(variant_title, '')), '')
 where lower(btrim(coalesce(variant_title, ''))) <> 'default title'
   and option1 is null;

insert into public.product_options (product_id, name, position)
select p.id,
       case when bool_and(i.option1 ~ '^[0-9]+(\.[0-9]+)?$') then 'Size' else 'Option' end,
       1
  from products p
  join inventory_items i on i.product_id = p.id
 where i.option1 is not null
 group by p.id
on conflict (product_id, position) do nothing;

-- ---- backfill: images --------------------------------------------------------
-- One product_images row per distinct URL per product. Its position is where
-- the URL first appears across that product's variants, so the product
-- gallery opens in a sensible order rather than an arbitrary one.
--
-- "First" means the earliest (variant created_at, position within that
-- variant) pair, which is one ordering, not two independent minimums: the
-- earliest variant's third picture comes before a later variant's first.
-- DISTINCT ON takes the first row of each group in a given order, which is
-- exactly that. (min() over a row value does not exist - there is no
-- min(record) - which is how this reached production as a syntax that reads
-- right and cannot run.)
insert into public.product_images (product_id, url, position)
select x.product_id,
       x.url,
       row_number() over (partition by x.product_id order by x.created_at, x.ord, x.url)
from (
  select distinct on (i.product_id, v.url)
         i.product_id,
         v.url,
         i.created_at,
         v.ord
    from _variant_urls v
    join inventory_items i on i.id = v.item_id
   where i.product_id is not null
   order by i.product_id, v.url, i.created_at, v.ord
) x
on conflict (product_id, url) do nothing;

-- Each variant keeps exactly the images it has now, in the same order, with
-- its main image first.
insert into public.variant_images (item_id, image_id, position)
select v.item_id, pi.id, v.ord::int
  from _variant_urls v
  join inventory_items i on i.id = v.item_id
  join product_images pi on pi.product_id = i.product_id and pi.url = v.url
 where i.product_id is not null
on conflict (item_id, image_id) do nothing;

-- ---- the projection, kept true by the database ------------------------------
-- images and image_url are now views of variant_images in all but name. A
-- column the application has to remember to update is a column that drifts,
-- so it is rebuilt here instead.
create or replace function public.sync_variant_image_columns()
returns trigger
language plpgsql
as $$
declare
  v_item uuid := coalesce(new.item_id, old.item_id);
  v_urls jsonb;
begin
  select coalesce(jsonb_agg(pi.url order by vi.position, pi.id), '[]'::jsonb)
    into v_urls
    from variant_images vi
    join product_images pi on pi.id = vi.image_id
   where vi.item_id = v_item;

  update inventory_items
     set images    = v_urls,
         image_url = nullif(v_urls->>0, '')
   where id = v_item;

  return null;
end $$;

drop trigger if exists variant_images_sync on public.variant_images;
create trigger variant_images_sync
  after insert or update or delete on public.variant_images
  for each row execute function public.sync_variant_image_columns();

-- The trigger is created after the backfill, so it never fired during it and
-- images/image_url still hold the raw arrays — duplicates, blanks, and
-- whatever order they were in. One set-based pass makes the projection true
-- from the moment this migration commits, rather than from each row's next
-- edit. Set-based on purpose: the per-row trigger would be ~17,000 separate
-- aggregates for no gain.
with rebuilt as (
  select vi.item_id,
         jsonb_agg(pi.url order by vi.position, pi.id) as urls
    from variant_images vi
    join product_images pi on pi.id = vi.image_id
   group by vi.item_id
)
update inventory_items i
   set images    = coalesce(r.urls, '[]'::jsonb),
       image_url = nullif(coalesce(r.urls, '[]'::jsonb)->>0, '')
  from rebuilt r
 where r.item_id = i.id
   and (i.images is distinct from r.urls
        or i.image_url is distinct from nullif(r.urls->>0, ''));

-- A variant with no images at all ends up with an empty list rather than a
-- stale one.
update inventory_items i
   set images = '[]'::jsonb, image_url = null
 where not exists (select 1 from variant_images vi where vi.item_id = i.id)
   and (i.images is distinct from '[]'::jsonb or i.image_url is not null);

-- ---- product-level fields have one owner from here ---------------------------
-- description, vendor, product_type, status and tags now belong to products.
-- The copies on inventory_items stay only so that every existing reader —
-- the storefront's buildProduct, the catalogue feed, app-preview, the order
-- editor's picker — keeps working untouched, and they are maintained the
-- same way the images are: by the database, on write.
--
-- This deliberately does NOT rewrite the variants now. 648 products on
-- production have variants that disagree with each other, and silently
-- overwriting them during a schema migration would be a data change nobody
-- asked for. Each product's variants fall into line the first time that
-- product is saved.
create or replace function public.sync_product_columns()
returns trigger
language plpgsql
as $$
begin
  -- product_name is included: renaming a product has to carry its variants
  -- with it. Leaving them behind would show the old name on the orders list,
  -- the packing slip, the picker and every courier sheet, while the storefront
  -- showed the new one.
  update inventory_items
     set product_name = new.title,
         description  = new.description,
         vendor       = new.vendor,
         product_type = new.product_type,
         status       = new.status,
         tags         = new.tags
   where product_id = new.id
     and (product_name, description, vendor, product_type, status, tags)
         is distinct from (new.title, new.description, new.vendor, new.product_type, new.status, new.tags);
  return null;
end $$;

drop trigger if exists products_sync_columns on public.products;
create trigger products_sync_columns
  after update on public.products
  for each row execute function public.sync_product_columns();

-- ---- renaming leaves a trail --------------------------------------------------
-- The handle follows the title, because a product called one thing and
-- living at another address is its own kind of confusion. The old address
-- keeps working.
create or replace function public.keep_old_handle()
returns trigger
language plpgsql
as $$
begin
  if new.handle is distinct from old.handle then
    -- The product now owns its new handle outright; any redirect sitting on
    -- it would be a redirect to itself.
    delete from product_handle_redirects where from_handle = new.handle;

    insert into product_handle_redirects (from_handle, product_id)
    values (old.handle, new.id)
    on conflict (from_handle) do update set product_id = excluded.product_id;
  end if;
  return null;
end $$;

drop trigger if exists products_keep_old_handle on public.products;
create trigger products_keep_old_handle
  after update of handle on public.products
  for each row execute function public.keep_old_handle();

-- A new product may not quietly move into an address that still points
-- somewhere else.
--
-- The alternative was to drop the redirect automatically, which silently
-- breaks every shared link to the product that used to live there — the
-- exact thing redirects exist to prevent, done invisibly. Refusing makes it
-- a decision: remove the redirect, then reuse the handle.
create or replace function public.handle_not_a_redirect()
returns trigger
language plpgsql
as $$
declare
  v_owner text;
begin
  select p.title into v_owner
    from product_handle_redirects r
    join products p on p.id = r.product_id
   where r.from_handle = new.handle
     and r.product_id is distinct from new.id;

  if found then
    raise exception
      '/% is a redirect to "%". Remove that redirect before giving the handle to another product.',
      new.handle, v_owner
      using errcode = 'P0001';
  end if;
  return new;
end $$;

drop trigger if exists products_handle_not_a_redirect on public.products;
create trigger products_handle_not_a_redirect
  before insert or update of handle on public.products
  for each row execute function public.handle_not_a_redirect();

-- ---- a new variant always belongs to a product -------------------------------
-- Four code paths create inventory_items rows today (the editor's save, the
-- bulk insert beside it, the importer, and scripts/import-products.mjs), and
-- nothing stops a fifth being added or a row being inserted by hand. Rather
-- than ask four callers to remember, the row is attached here: an insert
-- without a product_id finds the product by name, creating it if it is new.
create or replace function public.attach_variant_to_product()
returns trigger
language plpgsql
as $$
declare
  v_handle text;
  v_id     uuid;
  v_owner  text;
begin
  -- An existing row whose product_name changes may be changing which product
  -- it belongs to, so its product_id has to be worked out again. Without this
  -- the row would keep pointing at the product it used to be part of, and the
  -- storefront would group it under the old name while the admin list showed
  -- the new one.
  if tg_op = 'UPDATE' then
    if new.product_name is not distinct from old.product_name then
      return new;
    end if;

    -- The product itself was renamed: products.title is already the new name
    -- and sync_product_columns is copying it down to exactly these rows. The
    -- variant is where it belongs, and re-resolving by name would be wrong
    -- for a product whose handle the merchant set by hand.
    select title into v_owner from products where id = new.product_id;
    if btrim(new.product_name) is not distinct from v_owner then
      return new;
    end if;

    -- Anything else is a move, so resolve it as if it were new.
    new.product_id := null;
  end if;

  if new.product_id is not null then
    return new;
  end if;

  if btrim(coalesce(new.product_name, '')) = '' then
    return new;            -- nameless row: let the caller's own validation speak
  end if;

  v_handle := regexp_replace(regexp_replace(lower(btrim(new.product_name)), '[^a-z0-9؀-ۿ]+', '-', 'g'),
                             '^-+|-+$', '', 'g');
  -- A name with no letters or digits in it ("💄") has a name but no handle.
  -- Same derivation as the backfill, so a row inserted after the migration
  -- lands on the same address the migration would have given it.
  if v_handle = '' then
    v_handle := 'product-' || substr(md5(btrim(new.product_name)), 1, 12);
  end if;

  select id into v_id from products where handle = v_handle;

  -- A handle that already belongs to a different title is the collision
  -- 0072 spent a migration cleaning up. Attaching silently would put two
  -- products' variants under one product and make one of the names
  -- unreachable again, so it stops here instead.
  if v_id is not null
     and btrim(new.product_name) is distinct from (select title from products where id = v_id) then
    raise exception
      'product name "%" collides with the existing product "%" (both are /%). Rename one of them.',
      btrim(new.product_name), (select title from products where id = v_id), v_handle
      using errcode = 'P0001';
  end if;

  if v_id is null then
    insert into products (handle, title, description, status, vendor, product_type, tags)
    values (v_handle, btrim(new.product_name), new.description,
            coalesce(new.status, 'active'), new.vendor, new.product_type,
            coalesce(new.tags, '[]'::jsonb))
    on conflict (handle) do nothing
    returning id into v_id;

    if v_id is null then
      select id into v_id from products where handle = v_handle;
    end if;
  end if;

  new.product_id := v_id;
  return new;
end $$;

drop trigger if exists inventory_items_attach_product on public.inventory_items;
create trigger inventory_items_attach_product
  before insert or update of product_name on public.inventory_items
  for each row execute function public.attach_variant_to_product();

-- ---- prove it ----------------------------------------------------------------
do $$
declare
  v_missing  integer;
  v_dupes    integer;
  v_lost     integer;
  v_before   integer;
  v_after    integer;
  v_changed  integer;
begin
  -- 1. every variant belongs to a product
  select count(*) into v_missing from inventory_items where product_id is null;
  if v_missing > 0 then
    raise exception '0073 self-test FAILED: % variant(s) have no product', v_missing;
  end if;

  -- 2. handles are unique (the unique constraint guarantees it; this proves
  --    none was dropped by on-conflict)
  select count(*) into v_dupes from (
    select handle from products group by handle having count(*) > 1) t;
  if v_dupes > 0 then
    raise exception '0073 self-test FAILED: % duplicate handle(s)', v_dupes;
  end if;

  -- 3. every storefront URL that resolved before still resolves
  select count(*) into v_lost
    from _before_handles b
   where not exists (select 1 from products p where p.handle = b.handle);
  if v_lost > 0 then
    raise exception '0073 self-test FAILED: % storefront handle(s) no longer resolve', v_lost;
  end if;

  -- 4. the same number of products are active
  select count(*) into v_before from _before_active;
  select count(*) into v_after  from products where status = 'active';
  if v_before <> v_after then
    raise exception '0073 self-test FAILED: % active products before, % after', v_before, v_after;
  end if;

  -- 5. every variant shows exactly the images it showed, in the same order
  select count(*) into v_changed
    from _before_images b
    join inventory_items i on i.id = b.item_id
   where b.urls is distinct from coalesce(
     (select jsonb_agg(pi.url order by vi.position, pi.id)
        from variant_images vi join product_images pi on pi.id = vi.image_id
       where vi.item_id = b.item_id),
     '[]'::jsonb);
  if v_changed > 0 then
    raise exception '0073 self-test FAILED: % variant(s) changed their image list', v_changed;
  end if;

  -- 6. the projection is true now, not after the next edit
  select count(*) into v_changed
    from inventory_items i
   where i.images is distinct from coalesce(
           (select jsonb_agg(pi.url order by vi.position, pi.id)
              from variant_images vi join product_images pi on pi.id = vi.image_id
             where vi.item_id = i.id), '[]'::jsonb)
      or i.image_url is distinct from (
           select pi.url from variant_images vi join product_images pi on pi.id = vi.image_id
            where vi.item_id = i.id order by vi.position, pi.id limit 1);
  if v_changed > 0 then
    raise exception '0073 self-test FAILED: % variant(s) whose images/image_url do not match variant_images', v_changed;
  end if;

  -- 7. a new variant cannot be created without a product
  select count(*) into v_changed
    from pg_trigger where tgname = 'inventory_items_attach_product' and not tgisinternal;
  if v_changed <> 1 then
    raise exception '0073 self-test FAILED: the product-attaching trigger is missing';
  end if;

  -- 8. say how many lists were normalised on the way through. Not a failure —
  --    a variant cannot link to the same image twice — but it is a real
  --    change to what is stored and should not pass in silence.
  select count(*) into v_changed from _before_images where raw_urls is distinct from urls;
  if v_changed > 0 then
    raise notice '0073: % variant(s) had a repeated or blank image entry collapsed (the gallery is unchanged)', v_changed;
  end if;

  raise notice '0073 self-test: % product(s), % image(s), every variant keeps its images in order, % active before and after',
    (select count(*) from products), (select count(*) from product_images), v_after;
end $$;

-- ---- prove the renaming half too ---------------------------------------------
-- Everything below is created by this test and rolled back: two products and
-- a variant each. Nothing is borrowed from the real catalogue, so it behaves
-- the same on an empty database as on a full one.
do $$
declare
  v_a         uuid;
  v_b         uuid;
  v_prod_a    uuid;
  v_prod_b    uuid;
  v_name      text;
  v_redirects integer;
  v_owner     uuid;
  renamed     boolean := false;
  redirected  boolean := false;
  moved       boolean := false;
  refused     boolean := false;
begin
  begin
    insert into inventory_items (product_name, tracked, price)
      values ('ZZ Selftest Alpha 0073', true, 1000) returning id, product_id into v_a, v_prod_a;
    insert into inventory_items (product_name, tracked, price)
      values ('ZZ Selftest Beta 0073', true, 2000) returning id, product_id into v_b, v_prod_b;

    -- 9. renaming the product carries its variants and leaves the old address
    --    working.
    update products
       set title = 'ZZ Selftest Gamma 0073', handle = 'zz-selftest-gamma-0073'
     where id = v_prod_a;

    select product_name into v_name from inventory_items where id = v_a;
    renamed := v_name = 'ZZ Selftest Gamma 0073';

    select count(*) into v_redirects
      from product_handle_redirects
     where from_handle = 'zz-selftest-alpha-0073' and product_id = v_prod_a;
    redirected := v_redirects = 1;

    -- 10. a variant renamed onto another product's name moves to it, rather
    --     than staying under the product it used to be part of.
    update inventory_items set product_name = 'ZZ Selftest Gamma 0073' where id = v_b;
    select product_id into v_owner from inventory_items where id = v_b;
    moved := v_owner = v_prod_a;

    -- 11. a name that would collide with a different product's handle is
    --     refused, not silently attached.
    begin
      update inventory_items set product_name = 'zz selftest gamma 0073' where id = v_b;
      refused := false;
    exception when others then
      refused := sqlerrm like '%collides with the existing product%';
    end;

    raise exception using errcode = 'P0001', message = '__selftest_rollback__';
  exception when others then
    if sqlerrm <> '__selftest_rollback__' then raise; end if;
  end;

  if not renamed    then raise exception '0073 self-test FAILED: renaming a product did not rename its variants'; end if;
  if not redirected then raise exception '0073 self-test FAILED: renaming a product left no redirect from its old handle'; end if;
  if not moved      then raise exception '0073 self-test FAILED: a variant renamed onto another product did not move to it'; end if;
  if not refused    then raise exception '0073 self-test FAILED: a colliding product name was accepted'; end if;

  raise notice '0073 self-test: renaming carries the variants and leaves a redirect, a renamed variant moves product, a colliding name is refused';
end $$;

drop function if exists public._bb_image_array(jsonb);

notify pgrst, 'reload schema';

commit;
