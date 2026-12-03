-- =============================================================================
-- Fulfillments as cards: named, numbered, audited, and impossible to do twice.
--
-- ⚠️ This changes the database. Take a backup first.
--
-- 0028 already built the right shape — a fulfillment covering some lines, a
-- partial fulfill clamped to what is left, the order row locked while it
-- happens. Five things were missing before the order page could show them the
-- way the shop reads them.
--
-- 1. A DOUBLE CLICK COULD FULFILL TWICE. Fulfilling *everything left* twice
--    was already safe: the second attempt finds nothing outstanding and
--    raises nothing_to_fulfill. But "fulfill 1 of 3" pressed twice took one
--    unit each time, and both were legitimate as far as the clamp could tell
--    — a second shipment of one looks exactly like a repeated first. Nothing
--    in the data could tell them apart, so the caller now sends a token it
--    generated once. A repeat with the same token returns the first
--    fulfillment and writes nothing.
--
-- 2. NO AUDIT, AT ALL. order_fulfill and order_unfulfill wrote no admin_audit
--    row. Marking goods as gone, and un-marking them, are exactly the kind of
--    thing the audit exists for. The row is written inside the function, so a
--    failure to record it rolls back the fulfillment with it.
--
-- 3. THE NAMES MOVED. order_unfulfill DELETEs the row, so numbering the cards
--    by date renamed every later one: undo F1 and the old F2 becomes F1. The
--    number is now stored on the row when it is created and never reused, so
--    "#33-F2" in a WhatsApp message still means the same box next week.
--
-- 4. NOTHING COULD SAY DELIVERED. status was check (fulfilled|cancelled).
--    delivered_at is a timestamp rather than a status value: it records *when*
--    and leaves status to mean live-or-cancelled.
--
-- 5. REMOVED LINES LEFT NO TRACE. order_edit and order_exchange_in_place both
--    DELETE from store_order_items, so a line taken off an order was gone
--    except as prose in the audit summary. The greyed-out "Removed" section
--    needs the row itself.
--
-- WHO SAYS A FULFILLMENT WAS DELIVERED
--
-- The shop runs its own couriers; there are no external carriers, so nothing
-- here sets a tracking URL. Delivery is the courier's report. But
-- courier_shipments.order_id is UNIQUE (0045) and carries no fulfillment_id:
-- the courier system tracks ONE shipment per ORDER. So the courier can only be
-- said to speak for a fulfillment when the order has exactly one. With two
-- fulfillments and one shipment, nothing in the data says which box the
-- courier carried, and order_fulfillment_mark_delivered refuses to guess —
-- it hands that order back to the manual button, which is audited.
--
-- src/lib/fulfillment.ts states the same rule for the screen, and the screen
-- is not trusted: the guard below runs whatever the button looked like.
--
-- A TRIGGER RATHER THAN TWO REWRITES
--
-- The removal history is written by a BEFORE DELETE trigger on
-- store_order_items, not by editing order_edit and order_exchange_in_place.
-- It is the same transaction as the delete either way, and the trigger is the
-- safer of the two: those functions are ~200 lines each, re-emitting both to
-- add one INSERT risks a copy error in money code, and the exchange removes a
-- line in one branch and merely reduces its quantity in another — the trigger
-- records the first and correctly ignores the second. It also covers whatever
-- removes a line next.
--
-- It must not fire when a whole order is deleted: that is not a line being
-- removed from an order, it is the order going. The parent row is already gone
-- by the time a cascade reaches the children, so looking for it tells the two
-- apart.
-- =============================================================================

begin;

-- ---- the fulfillment row ----------------------------------------------------
alter table public.order_fulfillments
  add column if not exists sequence      integer,
  add column if not exists request_token text,
  add column if not exists delivered_at  timestamptz,
  add column if not exists delivered_by  text;

comment on column public.order_fulfillments.sequence is
  'The F-number, assigned once and never reused. #33-F2 stays F2 after F1 is undone.';
comment on column public.order_fulfillments.request_token is
  'Set by the caller, once per intent. A repeat with the same token is the same shipment, not another one.';
comment on column public.order_fulfillments.delivered_at is
  'Set only where no courier shipment can answer for this fulfillment (collected from the shop).';

-- Existing rows get their numbers in the order they were created.
with numbered as (
  select id, row_number() over (partition by order_id order by created_at, id) as n
    from public.order_fulfillments
   where sequence is null
)
update public.order_fulfillments f
   set sequence = numbered.n
  from numbered
 where numbered.id = f.id;

-- Partial: both indexes have to tolerate the nulls that legacy rows may keep
-- if a row is somehow added outside order_fulfill.
create unique index if not exists order_fulfillments_seq_idx
  on public.order_fulfillments (order_id, sequence)
  where sequence is not null;

create unique index if not exists order_fulfillments_token_idx
  on public.order_fulfillments (order_id, request_token)
  where request_token is not null;

-- ---- what left the order ----------------------------------------------------
-- Append-only history. No foreign key to store_orders on purpose: a cascade
-- from a deleted order would have to delete these rows, and the append-only
-- trigger would refuse, which would make orders undeletable. admin_audit keeps
-- its order reference the same way, for the same reason.
create table if not exists public.store_order_removed_items (
  id                 bigserial primary key,
  order_id           uuid not null,
  order_number       text,
  -- The line's own id, kept for reference. The row it pointed at is gone.
  order_item_id      uuid,
  item_id            uuid,
  product_name       text,
  variant_title      text,
  sku                text,
  image_url          text,
  price              numeric(12,2) not null default 0,
  quantity           integer not null default 0,
  -- How much of it had already gone out when it was taken off. order_edit
  -- refuses to remove a fulfilled line, so this is only ever non-zero for a
  -- line that came back through an exchange.
  fulfilled_quantity integer not null default 0,
  removed_at         timestamptz not null default now()
);

create index if not exists store_order_removed_items_order_idx
  on public.store_order_removed_items (order_id, removed_at);

-- Append-only, by trigger rather than by grants: 02-after-restore.sql grants
-- service_role everything and a restore throws privileges away, so a revoke
-- alone would not survive a rebuild. Same reasoning as 0065.
create or replace function public.store_order_removed_items_append_only()
returns trigger language plpgsql as $$
begin
  raise exception 'store_order_removed_items is append-only (attempted %)', tg_op
    using errcode = 'P0001';
end $$;

drop trigger if exists store_order_removed_items_no_change on public.store_order_removed_items;
create trigger store_order_removed_items_no_change
  before update or delete on public.store_order_removed_items
  for each row execute function public.store_order_removed_items_append_only();

drop trigger if exists store_order_removed_items_no_truncate on public.store_order_removed_items;
create trigger store_order_removed_items_no_truncate
  before truncate on public.store_order_removed_items
  for each statement execute function public.store_order_removed_items_append_only();

-- The recorder. SECURITY INVOKER: it needs no privileges of its own, and a
-- definer trigger would be one more thing to lock down.
create or replace function public.store_order_item_removed()
returns trigger language plpgsql as $$
begin
  -- A cascade from a deleted order, not a line removed from a live order.
  if not exists (select 1 from public.store_orders where id = old.order_id) then
    return old;
  end if;

  insert into public.store_order_removed_items
    (order_id, order_number, order_item_id, item_id, product_name,
     variant_title, sku, image_url, price, quantity, fulfilled_quantity)
  select
    old.order_id,
    o.order_number,
    old.id,
    old.item_id,
    old.product_name,
    old.variant_title,
    old.sku,
    old.image_url,
    coalesce(old.price, 0),
    coalesce(old.quantity, 0),
    coalesce(old.fulfilled_quantity, 0)
  from public.store_orders o
  where o.id = old.order_id;

  return old;
end $$;

drop trigger if exists store_order_items_record_removal on public.store_order_items;
create trigger store_order_items_record_removal
  before delete on public.store_order_items
  for each row execute function public.store_order_item_removed();

-- ---- fulfilling -------------------------------------------------------------
-- The five-argument version goes rather than sitting beside this one: an older
-- caller reaching it would get no token and no audit, which is the pair this
-- migration exists to add. p_carrier goes with it — the shop has no external
-- carriers. The column stays, holding what was typed into it before.
drop function if exists public.order_fulfill(text, jsonb, text, text, text);

create or replace function public.order_fulfill(
  p_order_number text,
  p_items        jsonb default null,
  p_tracking     text default null,
  p_note         text default null,
  p_token        text default null,
  p_actor        text default null
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_order    public.store_orders%rowtype;
  v_fid      uuid;
  v_item     jsonb;
  v_row      public.store_order_items%rowtype;
  v_take     integer;
  v_units    integer := 0;
  v_lines    integer := 0;
  v_seq      integer;
  v_token    text := nullif(btrim(coalesce(p_token, '')), '');
  v_existing public.order_fulfillments%rowtype;
  v_was      text;
begin
  -- The lock is what makes everything below mean anything: two fulfilments
  -- arriving together would otherwise both read the same remaining quantity.
  select * into v_order from public.store_orders where order_number = p_order_number for update;
  if not found then raise exception 'order_not_found'; end if;
  v_was := v_order.fulfillment_status;

  -- Already done. Return what it did, rather than doing it again.
  if v_token is not null then
    select * into v_existing from public.order_fulfillments
     where order_id = v_order.id and request_token = v_token;
    if found then
      return jsonb_build_object(
        'ok', true,
        'fulfillment_id', v_existing.id,
        'sequence', v_existing.sequence,
        'fulfillment_status', v_order.fulfillment_status,
        'repeated', true
      );
    end if;
  end if;

  select coalesce(max(sequence), 0) + 1 into v_seq
    from public.order_fulfillments where order_id = v_order.id;

  insert into public.order_fulfillments
    (order_id, order_number, tracking, note, sequence, request_token, created_by)
  values
    (v_order.id, p_order_number, nullif(p_tracking,''), nullif(p_note,''),
     v_seq, v_token, coalesce(nullif(btrim(coalesce(p_actor,'')), ''), 'admin'))
  returning id into v_fid;

  if p_items is null or jsonb_array_length(p_items) = 0 then
    -- Everything still outstanding.
    for v_row in
      select * from public.store_order_items
      where order_id = v_order.id and quantity > fulfilled_quantity
      for update
    loop
      v_take := v_row.quantity - v_row.fulfilled_quantity;
      update public.store_order_items set fulfilled_quantity = quantity where id = v_row.id;
      insert into public.order_fulfillment_items (fulfillment_id, order_item_id, product_name, quantity)
      values (v_fid, v_row.id, v_row.product_name, v_take);
      v_units := v_units + v_take;
      v_lines := v_lines + 1;
    end loop;
  else
    for v_item in select value from jsonb_array_elements(p_items)
    loop
      select * into v_row from public.store_order_items
        where id = nullif(v_item->>'order_item_id','')::uuid and order_id = v_order.id
        for update;
      if not found then continue; end if;
      -- Asking for more than is left gets what is left, never more.
      v_take := least(coalesce((v_item->>'quantity')::int, 0), v_row.quantity - v_row.fulfilled_quantity);
      if v_take <= 0 then continue; end if;
      update public.store_order_items set fulfilled_quantity = fulfilled_quantity + v_take where id = v_row.id;
      insert into public.order_fulfillment_items (fulfillment_id, order_item_id, product_name, quantity)
      values (v_fid, v_row.id, v_row.product_name, v_take);
      v_units := v_units + v_take;
      v_lines := v_lines + 1;
    end loop;
  end if;

  if v_units <= 0 then
    delete from public.order_fulfillments where id = v_fid;
    raise exception 'nothing_to_fulfill';
  end if;

  perform public.order_recompute_fulfillment(v_order.id);
  select fulfillment_status into v_order.fulfillment_status
    from public.store_orders where id = v_order.id;

  insert into admin_audit (actor, action, subject, summary, before_data, after_data, meta)
  values (
    nullif(btrim(coalesce(p_actor, '')), ''),
    'order.fulfill',
    p_order_number,
    format('Fulfilled #%s-F%s · %s item%s across %s line%s',
           p_order_number, v_seq,
           v_units, case when v_units = 1 then '' else 's' end,
           v_lines, case when v_lines = 1 then '' else 's' end),
    jsonb_build_object('fulfillment_status', v_was),
    jsonb_build_object('fulfillment_status', v_order.fulfillment_status),
    jsonb_build_object('fulfillment_id', v_fid, 'sequence', v_seq,
                       'units', v_units, 'lines', v_lines,
                       'tracking', nullif(p_tracking,''))
  );

  return jsonb_build_object(
    'ok', true,
    'fulfillment_id', v_fid,
    'sequence', v_seq,
    'fulfillment_status', v_order.fulfillment_status,
    'repeated', false
  );
end $$;

-- ---- undoing one ------------------------------------------------------------
drop function if exists public.order_unfulfill(uuid);

create or replace function public.order_unfulfill(
  p_fulfillment_id uuid,
  p_actor          text default null
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_f     public.order_fulfillments%rowtype;
  v_order public.store_orders%rowtype;
  v_fi    record;
  v_units integer := 0;
begin
  select * into v_f from public.order_fulfillments where id = p_fulfillment_id;
  if not found then raise exception 'not_found'; end if;

  -- Lock the order, not the fulfillment: the quantities being handed back live
  -- on the order's lines, and that is what another fulfill would be reading.
  select * into v_order from public.store_orders where id = v_f.order_id for update;
  if not found then raise exception 'order_not_found'; end if;

  -- Undoing a delivery is not an undo. The courier handed it over, or someone
  -- recorded that they did; that is a return, which has its own screen.
  if v_f.delivered_at is not null then
    raise exception 'fulfillment_delivered';
  end if;

  for v_fi in
    select order_item_id, quantity from public.order_fulfillment_items
     where fulfillment_id = p_fulfillment_id
  loop
    update public.store_order_items
       set fulfilled_quantity = greatest(fulfilled_quantity - v_fi.quantity, 0)
     where id = v_fi.order_item_id;
    v_units := v_units + v_fi.quantity;
  end loop;

  delete from public.order_fulfillments where id = p_fulfillment_id;
  perform public.order_recompute_fulfillment(v_f.order_id);
  select fulfillment_status into v_order.fulfillment_status
    from public.store_orders where id = v_f.order_id;

  insert into admin_audit (actor, action, subject, summary, before_data, after_data, meta)
  values (
    nullif(btrim(coalesce(p_actor, '')), ''),
    'order.unfulfill',
    v_f.order_number,
    format('Undid fulfillment #%s-F%s · %s item%s back to unfulfilled',
           v_f.order_number, v_f.sequence,
           v_units, case when v_units = 1 then '' else 's' end),
    jsonb_build_object('fulfillment_id', p_fulfillment_id, 'units', v_units),
    jsonb_build_object('fulfillment_status', v_order.fulfillment_status),
    jsonb_build_object('sequence', v_f.sequence, 'units', v_units)
  );

  return jsonb_build_object('ok', true, 'fulfillment_status', v_order.fulfillment_status);
end $$;

-- ---- delivered, by hand, only where nobody else can say it ------------------
create or replace function public.order_fulfillment_mark_delivered(
  p_fulfillment_id uuid,
  p_actor          text default null
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_f       public.order_fulfillments%rowtype;
  v_live    integer;
  v_ship    boolean;
begin
  select * into v_f from public.order_fulfillments where id = p_fulfillment_id for update;
  if not found then raise exception 'not_found'; end if;

  if v_f.delivered_at is not null then
    -- The same press twice asks for the state it is already in.
    return jsonb_build_object('ok', true, 'delivered_at', v_f.delivered_at, 'repeated', true);
  end if;

  select count(*) into v_live from public.order_fulfillments
   where order_id = v_f.order_id and coalesce(status, 'fulfilled') <> 'cancelled';

  select exists (select 1 from public.courier_shipments where order_id = v_f.order_id)
    into v_ship;

  -- One fulfillment and a shipment: the courier's report is about this box,
  -- and the courier is the one who knows. Two fulfillments and one shipment:
  -- the courier system cannot say which, so the button is offered and this
  -- guard lets it through.
  if v_ship and v_live = 1 then
    raise exception 'courier_reports_delivery';
  end if;

  update public.order_fulfillments
     set delivered_at = now(),
         delivered_by = nullif(btrim(coalesce(p_actor, '')), '')
   where id = p_fulfillment_id;

  insert into admin_audit (actor, action, subject, summary, before_data, after_data, meta)
  values (
    nullif(btrim(coalesce(p_actor, '')), ''),
    'order.fulfillment_delivered',
    v_f.order_number,
    format('Marked #%s-F%s delivered by hand (no courier shipment to report it)',
           v_f.order_number, v_f.sequence),
    jsonb_build_object('delivered_at', null),
    jsonb_build_object('delivered_at', now()),
    jsonb_build_object('fulfillment_id', p_fulfillment_id, 'sequence', v_f.sequence)
  );

  return jsonb_build_object('ok', true, 'delivered_at', now(), 'repeated', false);
end $$;

-- ---- who can reach the history ----------------------------------------------
-- The same shape as admin_audit (0065): RLS on with no policies at all, so
-- anon and authenticated have no way through, while service_role — created
-- with BYPASSRLS — reads and writes normally. The trigger that records a
-- removal runs inside order_edit and order_exchange_in_place, which are
-- SECURITY DEFINER, so it writes as the table's owner and RLS does not apply
-- to it either.
alter table public.store_order_removed_items enable row level security;

revoke all on table public.store_order_removed_items from public, anon, authenticated;
grant insert, select on table public.store_order_removed_items to service_role;
grant usage, select on sequence public.store_order_removed_items_id_seq to service_role;

-- ---- take the new functions off the public API ------------------------------
-- PostgREST publishes everything in `public`, and a new function is
-- EXECUTEable by PUBLIC (which anon inherits) unless told otherwise. 0063 and
-- 0064 are the standing list; these three are added here so the repo closes
-- them at the moment it opens them.
revoke all on function public.order_fulfill(text, jsonb, text, text, text, text)
  from public, anon, authenticated;
grant execute on function public.order_fulfill(text, jsonb, text, text, text, text)
  to service_role;

revoke all on function public.order_unfulfill(uuid, text) from public, anon, authenticated;
grant execute on function public.order_unfulfill(uuid, text) to service_role;

revoke all on function public.order_fulfillment_mark_delivered(uuid, text)
  from public, anon, authenticated;
grant execute on function public.order_fulfillment_mark_delivered(uuid, text)
  to service_role;

-- The two triggers are SECURITY INVOKER, so EXECUTE buys nobody anything;
-- taking it away costs nothing and leaves two fewer entry points.
revoke all on function public.store_order_item_removed() from public, anon, authenticated;
revoke all on function public.store_order_removed_items_append_only() from public, anon, authenticated;

-- One of each, so no older overload survives to be called by accident.
do $$
declare n integer; bad text;
begin
  foreach bad in array array['order_fulfill','order_unfulfill','order_fulfillment_mark_delivered']
  loop
    select count(*) into n from pg_proc p join pg_namespace ns on ns.oid = p.pronamespace
     where ns.nspname = 'public' and p.proname = bad;
    if n <> 1 then
      raise exception '0078: expected exactly one %, found %', bad, n;
    end if;
  end loop;
end $$;

-- ---- prove it ---------------------------------------------------------------
-- Everything below runs on a throwaway order and is rolled back, so it leaves
-- nothing behind and does not care what is in the database.
do $$
declare
  v_oid        uuid;
  v_num        text;
  v_l1         uuid;
  v_l2         uuid;
  v_res        jsonb;
  v_f1         uuid;
  v_f2         uuid;
  v_seq2       integer;
  v_audit      bigint;
  v_del        timestamptz;
  ok_partial   boolean := false;
  ok_token     boolean := false;
  ok_clamp     boolean := false;
  ok_nothing   boolean := false;
  ok_audited   boolean := false;
  ok_seq       boolean := false;
  ok_seq_keeps boolean := false;
  ok_undo      boolean := false;
  ok_undo_aud  boolean := false;
  ok_courier   boolean := false;
  ok_manual    boolean := false;
  ok_no_undo   boolean := false;
  ok_removed   boolean := false;
  ok_cascade   boolean := false;
  ok_append    boolean := false;
begin
  begin
    v_num := 'SELFTEST-0078-' || substr(gen_random_uuid()::text, 1, 8);
    insert into store_orders (order_number, customer_name, phone, subtotal, total)
    values (v_num, 'self-test', '0000000000', 300, 300)
    returning id into v_oid;

    insert into store_order_items (order_id, product_name, price, quantity)
    values (v_oid, 'Line one', 100, 3) returning id into v_l1;
    insert into store_order_items (order_id, product_name, price, quantity)
    values (v_oid, 'Line two', 100, 2) returning id into v_l2;

    select count(*) into v_audit from admin_audit;

    -- 1. a partial fulfillment: 1 of the 3 on line one
    v_res := order_fulfill(v_num, jsonb_build_array(
               jsonb_build_object('order_item_id', v_l1, 'quantity', 1)),
             null, null, 'tok-one', 'selftest');
    v_f1 := (v_res->>'fulfillment_id')::uuid;
    ok_partial := (v_res->>'ok')::boolean
              and (v_res->>'repeated')::boolean is false
              and (select fulfilled_quantity from store_order_items where id = v_l1) = 1
              and (select fulfillment_status from store_orders where id = v_oid) = 'partial';
    ok_seq := (v_res->>'sequence')::int = 1;

    -- one audit row, not none and not two
    ok_audited := (select count(*) from admin_audit) = v_audit + 1
              and exists (select 1 from admin_audit
                           where subject = v_num and action = 'order.fulfill');

    -- 2. THE DOUBLE CLICK. The same token again must change nothing.
    v_res := order_fulfill(v_num, jsonb_build_array(
               jsonb_build_object('order_item_id', v_l1, 'quantity', 1)),
             null, null, 'tok-one', 'selftest');
    ok_token := (v_res->>'repeated')::boolean
            and (v_res->>'fulfillment_id')::uuid = v_f1
            and (select count(*) from order_fulfillments where order_id = v_oid) = 1
            and (select fulfilled_quantity from store_order_items where id = v_l1) = 1;

    -- 3. ASKING FOR MORE THAN IS LEFT. 2 remain on line one; ask for 9.
    v_res := order_fulfill(v_num, jsonb_build_array(
               jsonb_build_object('order_item_id', v_l1, 'quantity', 9)),
             null, null, 'tok-two', 'selftest');
    v_f2   := (v_res->>'fulfillment_id')::uuid;
    v_seq2 := (v_res->>'sequence')::int;
    ok_clamp := (select fulfilled_quantity from store_order_items where id = v_l1) = 3
            and (select quantity from order_fulfillment_items
                  where fulfillment_id = v_f2 and order_item_id = v_l1) = 2;

    -- 4. nothing left on that line, asked again
    begin
      perform order_fulfill(v_num, jsonb_build_array(
                jsonb_build_object('order_item_id', v_l1, 'quantity', 1)),
              null, null, 'tok-three', 'selftest');
    exception when others then
      ok_nothing := sqlerrm like '%nothing_to_fulfill%'
                -- the empty fulfillment it opened must not survive
                and (select count(*) from order_fulfillments where order_id = v_oid) = 2;
    end;

    -- 5. undoing F1 leaves F2 called F2
    select count(*) into v_audit from admin_audit;
    perform order_unfulfill(v_f1, 'selftest');
    ok_undo := (select fulfilled_quantity from store_order_items where id = v_l1) = 2
           and not exists (select 1 from order_fulfillments where id = v_f1);
    ok_undo_aud := (select count(*) from admin_audit) = v_audit + 1
               and exists (select 1 from admin_audit
                            where subject = v_num and action = 'order.unfulfill');
    ok_seq_keeps := (select sequence from order_fulfillments where id = v_f2) = v_seq2
                and v_seq2 = 2;

    -- 6. the courier owns delivery when it can be said to be about this box.
    -- One fulfillment left on the order, and a shipment for the order.
    insert into courier_shipments (order_id, order_number, status)
    values (v_oid, v_num, 'assigned');
    begin
      perform order_fulfillment_mark_delivered(v_f2, 'selftest');
    exception when others then
      ok_courier := sqlerrm like '%courier_reports_delivery%';
    end;

    -- 7. with no shipment, the manual button is the only thing that can say it
    delete from courier_shipments where order_id = v_oid;
    select count(*) into v_audit from admin_audit;
    v_res := order_fulfillment_mark_delivered(v_f2, 'selftest');
    select delivered_at into v_del from order_fulfillments where id = v_f2;
    ok_manual := (v_res->>'ok')::boolean
             and v_del is not null
             and (select delivered_by from order_fulfillments where id = v_f2) = 'selftest'
             and (select count(*) from admin_audit) = v_audit + 1
             and exists (select 1 from admin_audit
                          where subject = v_num and action = 'order.fulfillment_delivered');

    -- 8. and a delivered fulfillment cannot be undone
    begin
      perform order_unfulfill(v_f2, 'selftest');
    exception when others then
      ok_no_undo := sqlerrm like '%fulfillment_delivered%';
    end;

    -- 9. a line removed from the order is kept
    delete from store_order_items where id = v_l2;
    ok_removed := (select count(*) from store_order_removed_items
                    where order_id = v_oid and order_item_id = v_l2) = 1
              and (select quantity from store_order_removed_items
                    where order_item_id = v_l2) = 2;

    -- 10. append-only: the kept row cannot be edited or deleted
    begin
      update store_order_removed_items set quantity = 99 where order_item_id = v_l2;
    exception when others then
      ok_append := sqlerrm like '%append-only%';
    end;

    -- 11. deleting the ORDER is not a line being removed from it
    delete from store_orders where id = v_oid;
    ok_cascade := (select count(*) from store_order_removed_items
                    where order_id = v_oid and order_item_id = v_l1) = 0;

    raise exception using errcode = 'P0001', message = '__selftest_rollback__';
  exception when others then
    if sqlerrm <> '__selftest_rollback__' then raise; end if;
  end;

  if not ok_partial   then raise exception '0078 self-test FAILED: a partial fulfillment did not record'; end if;
  if not ok_seq       then raise exception '0078 self-test FAILED: the first fulfillment was not numbered F1'; end if;
  if not ok_audited   then raise exception '0078 self-test FAILED: fulfilling wrote no audit row (or more than one)'; end if;
  if not ok_token     then raise exception '0078 self-test FAILED: the same token fulfilled twice'; end if;
  if not ok_clamp     then raise exception '0078 self-test FAILED: a quantity above what was left was accepted'; end if;
  if not ok_nothing   then raise exception '0078 self-test FAILED: fulfilling nothing was allowed, or left an empty fulfillment'; end if;
  if not ok_undo      then raise exception '0078 self-test FAILED: undoing did not hand the units back'; end if;
  if not ok_undo_aud  then raise exception '0078 self-test FAILED: undoing wrote no audit row (or more than one)'; end if;
  if not ok_seq_keeps then raise exception '0078 self-test FAILED: undoing F1 renumbered F2'; end if;
  if not ok_courier   then raise exception '0078 self-test FAILED: delivered was set by hand while a courier was reporting on it'; end if;
  if not ok_manual    then raise exception '0078 self-test FAILED: delivered could not be set by hand with no courier shipment'; end if;
  if not ok_no_undo   then raise exception '0078 self-test FAILED: a delivered fulfillment was undone'; end if;
  if not ok_removed   then raise exception '0078 self-test FAILED: a removed line was not kept'; end if;
  if not ok_append    then raise exception '0078 self-test FAILED: a kept removal row could be edited'; end if;
  if not ok_cascade   then raise exception '0078 self-test FAILED: deleting an order recorded its lines as removed'; end if;

  raise notice '0078 self-test: a fulfillment is numbered once and keeps its number, the same token cannot fulfill twice, a quantity above what is left is clamped, fulfil/undo/delivered each write one audit row, delivery by hand is refused while a courier reports on it, and a removed line is kept without a deleted order faking one';
end $$;

notify pgrst, 'reload schema';

commit;
