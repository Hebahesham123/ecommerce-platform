-- =============================================================================
-- Draft orders: an order the shop builds by hand, before it is an order.
--
-- The shop takes orders over WhatsApp and Instagram all day. This is where one
-- is assembled - lines, customer, discount, shipping - and then completed into
-- a real order by the same path a web order takes.
--
-- Two decisions carry most of the weight:
--
--   A SEPARATE TABLE, not a flag on store_orders. A draft in that table is a
--   draft in the revenue report: store_orders is read by the storefront, the
--   courier system, accounting, analytics, the app, the order relay and five
--   triggers, and every one of them would have to remember to exclude drafts.
--   The one that forgets puts an unconfirmed order in the day's takings.
--
--   COMPLETION GOES THROUGH place_store_order, the same function the website
--   and the app use. Writing to store_orders directly would skip the stock
--   lock, the order number, and - through placeOrderCore - the discount
--   redemption, the shopper's timeline, the n8n relay and the loyalty award.
--
-- Nothing here is derived twice: a draft has no "completed" column, because an
-- order pointing at it IS completion, and a stored copy of that is a second
-- truth that drifts.
-- =============================================================================

begin;

-- ---- numbering ----------------------------------------------------------------
-- Its own sequence. Drafts must not consume order numbers: those are printed on
-- invoices and quoted in WhatsApp threads, and gaps in them look like orders
-- somebody deleted.
create sequence if not exists public.draft_order_number_seq as bigint start 1;

-- ---- the draft ----------------------------------------------------------------
create table if not exists public.draft_orders (
  id              uuid primary key default gen_random_uuid(),
  draft_number    text not null unique
                    default ('D-' || nextval('public.draft_order_number_seq')::text),

  customer_name   text,
  phone           text,
  email           text,
  governorate     text,
  city            text,
  address         text,
  note            text,
  tags            jsonb not null default '[]'::jsonb,

  -- Where the order came from, picked on the draft: whatsapp, instagram, phone,
  -- in_store. Free text, like store_orders.channel, so a fifth surface needs no
  -- migration.
  channel         text not null default 'whatsapp',
  payment_method  text,

  -- The merchant's own discount, with a reason. Not a coupon: a coupon has a
  -- code, a budget and a redemption count, and this is "20 off because the lid
  -- was dented".
  discount_amount numeric(12,2) not null default 0 check (discount_amount >= 0),
  discount_reason text,
  shipping        numeric(12,2) not null default 0 check (shipping >= 0),

  -- PROJECTIONS of the lines, maintained by the triggers below and never
  -- accepted from a caller. An order built from numbers the client supplied is
  -- an order a client can discount to zero.
  subtotal        numeric(12,2) not null default 0,
  total           numeric(12,2) not null default 0,

  created_by      text,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);

create index if not exists draft_orders_phone_idx on public.draft_orders (phone)
  where phone is not null;
create index if not exists draft_orders_created_idx on public.draft_orders (created_at desc);

create table if not exists public.draft_order_items (
  id              uuid primary key default gen_random_uuid(),
  draft_id        uuid not null references public.draft_orders (id) on delete cascade,

  -- The catalogue row, if it still exists. Set null rather than cascade: the
  -- copies below are what the customer was quoted, and a deleted product must
  -- not quietly empty a draft.
  item_id         uuid references public.inventory_items (id) on delete set null,
  product_name    text not null,
  variant_title   text,
  sku             text,
  image_url       text,

  -- What will be charged. A merchant legitimately overrides a price - a damaged
  -- item, a regular customer - and completion honours what she set. Zero is
  -- allowed (a free gift); negative is not, because a line that pays the
  -- customer is a discount wearing a disguise.
  unit_price      numeric(12,2) not null check (unit_price >= 0),
  -- What the catalogue said when the line was added, so the draft can show
  -- "price changed" without guessing which number was deliberate.
  catalogue_price numeric(12,2),

  quantity        integer not null default 1 check (quantity > 0),
  position        integer not null default 1,
  created_at      timestamptz not null default now()
);

create index if not exists draft_order_items_draft_idx
  on public.draft_order_items (draft_id, position);

-- ---- an order remembers the draft it came from --------------------------------
-- UNIQUE is the whole safety mechanism for double completion, and the reason
-- this column lives on store_orders rather than a link table: it is written
-- INSIDE place_store_order, in the same transaction that deducts the stock, so
-- a second completion collides on the index and the deduction rolls back with
-- it. A column written by a separate UPDATE afterwards would leave the stock
-- gone and only the label refused.
--
-- RESTRICT, so a draft that produced an order cannot be deleted: the order
-- would lose its provenance and the draft could be completed again.
alter table public.store_orders
  add column if not exists draft_order_id uuid references public.draft_orders (id) on delete restrict;

create unique index if not exists store_orders_draft_order_id_key
  on public.store_orders (draft_order_id)
  where draft_order_id is not null;

-- ---- totals are the lines' business ------------------------------------------
create or replace function public.draft_order_totals(p_draft_id uuid)
returns void language plpgsql as $$
declare
  v_sub numeric(12,2);
begin
  select coalesce(sum(unit_price * quantity), 0) into v_sub
    from draft_order_items where draft_id = p_draft_id;

  update draft_orders
     set subtotal = v_sub,
         total    = greatest(0, v_sub - discount_amount + shipping),
         updated_at = now()
   where id = p_draft_id
     and (subtotal, total) is distinct from
         (v_sub, greatest(0, v_sub - discount_amount + shipping));
end $$;

create or replace function public.draft_order_items_resum()
returns trigger language plpgsql as $$
begin
  perform public.draft_order_totals(coalesce(new.draft_id, old.draft_id));
  return null;
end $$;

drop trigger if exists draft_order_items_resum on public.draft_order_items;
create trigger draft_order_items_resum
  after insert or update or delete on public.draft_order_items
  for each row execute function public.draft_order_items_resum();

-- The draft's own side: a caller may set the discount and the shipping, and may
-- not set the totals. Computed here rather than rejected, so there is nothing
-- to forget and nothing to refuse.
create or replace function public.draft_order_recompute()
returns trigger language plpgsql as $$
declare
  v_sub numeric(12,2);
begin
  select coalesce(sum(unit_price * quantity), 0) into v_sub
    from draft_order_items where draft_id = new.id;
  new.subtotal := v_sub;
  new.total    := greatest(0, v_sub - new.discount_amount + new.shipping);
  new.updated_at := now();
  return new;
end $$;

drop trigger if exists draft_orders_recompute on public.draft_orders;
create trigger draft_orders_recompute
  before insert or update on public.draft_orders
  for each row execute function public.draft_order_recompute();

-- ---- who may touch them --------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array['draft_orders', 'draft_order_items'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on table public.%I from public, anon, authenticated', t);
    execute format('grant select, insert, update, delete on table public.%I to service_role', t);
  end loop;
  revoke all on sequence public.draft_order_number_seq from public, anon, authenticated;
  grant usage on sequence public.draft_order_number_seq to service_role;
end $$;

-- =============================================================================
-- Completion: the same function, with the draft's name on the order
-- =============================================================================
-- The signature changes, so the old one goes. Two new parameters, both
-- defaulted, both used only by the draft path:
--
--   p_draft_order_id  stamped on the order INSIDE this transaction, so the
--                     unique index above rolls the stock deduction back on a
--                     duplicate completion
--   p_actor           who completed it, recorded in admin_audit here rather
--                     than afterwards, because the order is the money and the
--                     rule is that money is audited in its own transaction
drop function if exists public.place_store_order(
  text, text, text, text, text, text, text, numeric, numeric, numeric, jsonb
);

create function public.place_store_order(
  p_order_number    text,
  p_customer_name   text,
  p_phone           text,
  p_governorate     text,
  p_city            text,
  p_address         text,
  p_note            text,
  p_subtotal        numeric,
  p_shipping        numeric,
  p_total           numeric,
  p_items           jsonb,
  p_draft_order_id  uuid default null,
  p_actor           text default null
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_order_id  uuid;
  v_number    text;
  v_item      jsonb;
  v_item_id   uuid;
  v_qty       integer;
  v_tracked   boolean;
  v_avail     integer;
  v_remaining integer;
  v_take      integer;
  v_lvl       record;
  v_draft     draft_orders%rowtype;
begin
  -- 0) If this is a draft being completed, take the draft row first. The lock
  --    is not what prevents a double completion - the unique index is - but it
  --    keeps two completions from both reading the draft as outstanding and
  --    doing all the work before one of them is refused.
  if p_draft_order_id is not null then
    select * into v_draft from draft_orders where id = p_draft_order_id for update;
    if not found then
      raise exception 'draft_not_found' using errcode = 'P0001';
    end if;
    if exists (select 1 from store_orders where draft_order_id = p_draft_order_id) then
      raise exception 'draft_already_completed' using errcode = 'P0001';
    end if;
  end if;

  -- 1) Reserve stock for each tracked line under row locks; reject if short.
  for v_item in select value from jsonb_array_elements(p_items)
  loop
    v_item_id := nullif(v_item->>'item_id', '')::uuid;
    v_qty     := coalesce((v_item->>'quantity')::int, 0);
    if v_item_id is null or v_qty <= 0 then
      continue;
    end if;

    select tracked into v_tracked from inventory_items where id = v_item_id;
    if coalesce(v_tracked, false) = false then
      continue;  -- untracked (or unknown) items are not stock-limited
    end if;

    -- Lock every location row for this item so concurrent checkouts serialize.
    perform 1 from inventory_levels where item_id = v_item_id for update;

    select coalesce(sum(greatest(0, on_hand - committed)), 0)
      into v_avail
      from inventory_levels
     where item_id = v_item_id;

    if v_avail < v_qty then
      raise exception 'insufficient_stock:%', v_item_id using errcode = 'P0001';
    end if;

    -- Deduct on_hand across locations, most-available first.
    v_remaining := v_qty;
    for v_lvl in
      select id, greatest(0, on_hand - committed) as avail
        from inventory_levels
       where item_id = v_item_id and (on_hand - committed) > 0
       order by (on_hand - committed) desc
    loop
      exit when v_remaining <= 0;
      v_take := least(v_remaining, v_lvl.avail);
      update inventory_levels set on_hand = on_hand - v_take where id = v_lvl.id;
      v_remaining := v_remaining - v_take;
    end loop;
  end loop;

  -- 2) Take the next number, only now that every line is reserved. A caller
  --    that supplies its own number (an import, a backfill) keeps it.
  v_number := nullif(btrim(coalesce(p_order_number, '')), '');
  if v_number is null then
    update store_order_counter
       set next_number = next_number + 1,
           updated_at  = now()
     where id
    returning (next_number - 1)::text into v_number;

    -- No counter row means the migration was applied by hand and half-run;
    -- better to say so than to file an order with no number.
    if v_number is null then
      raise exception 'order_counter_missing' using errcode = 'P0001';
    end if;
  end if;

  -- 3) Create the order. draft_order_id is written HERE, which is what makes a
  --    duplicate completion roll back the stock taken above.
  insert into store_orders (
    order_number, customer_name, phone, governorate, city, address, note,
    subtotal, shipping, total, payment_method, payment_status,
    fulfillment_status, lifecycle, draft_order_id
  ) values (
    v_number, p_customer_name, p_phone, p_governorate, p_city, p_address, p_note,
    p_subtotal, p_shipping, p_total, 'cod', 'pending', 'unfulfilled', 'placed',
    p_draft_order_id
  ) returning id into v_order_id;

  -- 4) Insert the line items.
  insert into store_order_items (
    order_id, item_id, product_name, variant_title, sku, image_url, price, quantity
  )
  select
    v_order_id,
    nullif(it->>'item_id', '')::uuid,
    it->>'product_name',
    it->>'variant_title',
    it->>'sku',
    it->>'image_url',
    coalesce((it->>'price')::numeric, 0),
    coalesce((it->>'quantity')::int, 1)
  from jsonb_array_elements(p_items) as it;

  -- 5) A completed draft is money moving, so it is audited in this transaction
  --    rather than by whoever called it.
  if p_draft_order_id is not null then
    insert into admin_audit (actor, action, subject, summary, before_data, after_data, meta)
    values (p_actor, 'draft.complete', v_number,
            format('completed draft %s as order %s for %s EGP',
                   v_draft.draft_number, v_number, p_total),
            jsonb_build_object('draft_number', v_draft.draft_number,
                               'draft_total', v_draft.total),
            jsonb_build_object('order_number', v_number, 'total', p_total),
            jsonb_build_object('draft_order_id', p_draft_order_id,
                               'order_number', v_number,
                               'channel', v_draft.channel,
                               'discount_amount', v_draft.discount_amount,
                               -- Why she reduced it, in her own words, read off
                               -- the draft rather than passed in.
                               'discount_reason', v_draft.discount_reason));
  end if;

  return jsonb_build_object('order_id', v_order_id, 'order_number', v_number);
end $$;

revoke all on function public.place_store_order(
  text, text, text, text, text, text, text, numeric, numeric, numeric, jsonb, uuid, text
) from public, anon, authenticated;
grant execute on function public.place_store_order(
  text, text, text, text, text, text, text, numeric, numeric, numeric, jsonb, uuid, text
) to service_role;

notify pgrst, 'reload schema';

-- =============================================================================
-- Prove it
-- =============================================================================
do $$
declare
  v_loc      uuid;
  v_item     uuid;
  v_draft    uuid;
  v_draft2   uuid;
  v_res      jsonb;
  v_num      numeric;
  v_tot      numeric;
  v_int      integer;
  v_stock0   integer;
  v_stock1   integer;
  v_stock2   integer;
  v_audit0   bigint;

  summed      boolean := false;
  no_negative boolean := false;
  totals_safe boolean := false;
  completed   boolean := false;
  stock_moved boolean := false;
  refused2    boolean := false;
  stock_kept  boolean := false;
  one_order   boolean := false;
  audited     boolean := false;
  no_delete   boolean := false;
  lines_go    boolean := false;
begin
  begin
    select coalesce(max(id), 0) into v_audit0 from admin_audit;

    insert into locations (name, code, is_default) values ('Draft test', 'DRT', false)
      returning id into v_loc;
    insert into inventory_items (product_name, tracked, price)
      values ('ZZ Draft Test Item', true, 250) returning id into v_item;
    insert into inventory_levels (item_id, location_id, on_hand)
      values (v_item, v_loc, 10)
      on conflict (item_id, location_id) do update set on_hand = 10;

    select coalesce(sum(on_hand), 0) into v_stock0 from inventory_levels where item_id = v_item;

    -- 1. totals come from the lines
    insert into draft_orders (customer_name, phone, channel, shipping, discount_amount, created_by)
      values ('Draft Tester', '01000000002', 'whatsapp', 50, 20, 'selftest')
      returning id into v_draft;
    insert into draft_order_items (draft_id, item_id, product_name, unit_price, catalogue_price, quantity)
      values (v_draft, v_item, 'ZZ Draft Test Item', 250, 250, 2);
    select subtotal, total into v_num, v_tot from draft_orders where id = v_draft;
    summed := v_num = 500 and v_tot = 530;   -- 500 - 20 + 50

    -- 2. a negative price is refused
    begin
      insert into draft_order_items (draft_id, product_name, unit_price, quantity)
      values (v_draft, 'ZZ Negative', -1, 1);
      no_negative := false;
    exception when check_violation then
      no_negative := true;
    end;

    -- 3. the totals cannot be set from outside
    update draft_orders set subtotal = 1, total = 1 where id = v_draft;
    select subtotal, total into v_num, v_tot from draft_orders where id = v_draft;
    totals_safe := v_num = 500 and v_tot = 530;

    -- 4. completion: one order, the stock moved, an audit row
    v_res := place_store_order(
      null, 'Draft Tester', '01000000002', null, null, null, 'from draft',
      500, 50, 530,
      jsonb_build_array(jsonb_build_object(
        'item_id', v_item, 'product_name', 'ZZ Draft Test Item',
        'price', 250, 'quantity', 2)),
      v_draft, 'selftest');
    completed := (v_res->>'order_number') is not null;

    select coalesce(sum(on_hand), 0) into v_stock1 from inventory_levels where item_id = v_item;
    stock_moved := v_stock1 = v_stock0 - 2;

    select count(*) into v_int from admin_audit
     where id > v_audit0 and action = 'draft.complete';
    audited := v_int = 1;

    -- 5. THE ONE THAT MATTERS: completing again takes no second bite of stock
    begin
      v_res := place_store_order(
        null, 'Draft Tester', '01000000002', null, null, null, 'from draft',
        500, 50, 530,
        jsonb_build_array(jsonb_build_object(
          'item_id', v_item, 'product_name', 'ZZ Draft Test Item',
          'price', 250, 'quantity', 2)),
        v_draft, 'selftest');
      refused2 := false;
    exception when others then
      refused2 := sqlerrm like '%draft_already_completed%'
               or sqlerrm like '%store_orders_draft_order_id_key%';
    end;

    select coalesce(sum(on_hand), 0) into v_stock2 from inventory_levels where item_id = v_item;
    stock_kept := v_stock2 = v_stock1;

    select count(*) into v_int from store_orders where draft_order_id = v_draft;
    one_order := v_int = 1;

    -- 6. a completed draft cannot be deleted out from under its order
    begin
      delete from draft_orders where id = v_draft;
      no_delete := false;
    exception when foreign_key_violation then
      no_delete := true;
    end;

    -- 7. an uncompleted draft takes its lines with it
    insert into draft_orders (customer_name, created_by) values ('Throwaway', 'selftest')
      returning id into v_draft2;
    insert into draft_order_items (draft_id, product_name, unit_price, quantity)
      values (v_draft2, 'ZZ Line', 10, 1);
    delete from draft_orders where id = v_draft2;
    select count(*) into v_int from draft_order_items where draft_id = v_draft2;
    lines_go := v_int = 0;

    raise exception using errcode = 'P0001', message = '__selftest_rollback__';
  exception when others then
    if sqlerrm <> '__selftest_rollback__' then raise; end if;
  end;

  if not summed      then raise exception '0076 self-test FAILED: a draft total is not its lines minus the discount plus shipping'; end if;
  if not no_negative then raise exception '0076 self-test FAILED: a negative unit price was accepted'; end if;
  if not totals_safe then raise exception '0076 self-test FAILED: the totals could be set from outside'; end if;
  if not completed   then raise exception '0076 self-test FAILED: completing a draft produced no order'; end if;
  if not stock_moved then raise exception '0076 self-test FAILED: completing a draft did not reserve the stock'; end if;
  if not audited     then raise exception '0076 self-test FAILED: a completed draft wrote no audit row'; end if;
  if not refused2    then raise exception '0076 self-test FAILED: a draft was completed twice'; end if;
  if not stock_kept  then raise exception '0076 self-test FAILED: a DUPLICATE COMPLETION TOOK STOCK TWICE'; end if;
  if not one_order   then raise exception '0076 self-test FAILED: a draft produced more than one order'; end if;
  if not no_delete   then raise exception '0076 self-test FAILED: a completed draft could be deleted'; end if;
  if not lines_go    then raise exception '0076 self-test FAILED: deleting a draft left its lines behind'; end if;

  raise notice '0076 self-test: totals follow the lines and cannot be set from outside, a negative price is refused, completion reserves stock and audits itself, a SECOND completion is refused with the stock untouched, and a completed draft cannot be deleted';
end $$;

commit;
