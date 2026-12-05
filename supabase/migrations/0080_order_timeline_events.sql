-- =============================================================================
-- 0080 — the timeline is a record of what happened, not a view of what is
--
-- THE BUG, in her words: "I make fulfilled, a comment appears; when I delete
-- the fulfilled, the comment is deleted. I didn't want it."
--
-- She is right, and the cause is that the line was never a record. The
-- fulfilled line on an order's timeline was INFERRED by getOrderTimeline from
-- the row in order_fulfillments — id `ful-<fulfillment id>`, no row of its own
-- behind it. order_unfulfill deletes that fulfillment, so the line describing
-- it stopped existing: not deleted on purpose, just never written down. The
-- order's history was reporting the order's present state, which is the one
-- thing a history must not do.
--
-- A timeline is what gets read back a month later when a customer disputes
-- what was sent, and "it was fulfilled on Tuesday and undone on Wednesday" is
-- precisely the fact that was being thrown away.
--
-- So, three things:
--
--   1. order_events becomes append-only, by trigger. A GRANT is not enough
--      here and this is not a guess: infra/server/sql/02-after-restore.sql
--      runs `grant all on all tables in schema public to service_role`, and
--      the dump is restored with --no-privileges, so a REVOKE written today is
--      gone after the next rebuild (the same lesson as admin_audit in 0065 and
--      scripts/verify-0077-on-production.sql). A trigger is part of the
--      schema, so it survives the restore that throws the grants away. Both
--      layers are written; only one of them lasts.
--
--   2. order_fulfill, order_unfulfill and order_fulfillment_mark_delivered
--      each write their own order_events row, in the same transaction as the
--      thing they are recording. A fulfillment cannot exist without the line
--      that says it happened, and undoing it cannot remove that line — the row
--      belongs to the ORDER, not to the fulfillment, so there is nothing for
--      the delete to cascade to. Undoing adds a second line beside the first,
--      which is how Shopify reads it: both facts, in order.
--
--      Their bodies below are copied byte for byte out of 0078 and the only
--      change is the inserted order_events write. That was deliberate: these
--      are the functions holding the row lock and the quantity clamp, and
--      retyping them to add a log line is how a clamp quietly becomes wrong.
--
--   3. Every fulfillment that already exists gets its line written for it, so
--      the orders in the shop today keep the history they are showing now
--      instead of losing it the moment the inferred line goes away.
--
-- What is NOT here, and why. Payments and refunds are still inferred (`pay-`),
-- and that is sound: nothing in the application deletes an order_payments row
-- (the only `delete from order_payments` in the tree is inside 0070's
-- rolled-back self-test), so those lines cannot vanish the way a fulfilled one
-- could. They stay as they are rather than being duplicated.
--
-- UPDATE is still permitted, because updateOrderEvent exists for the day staff
-- sign-ins do (TIMELINE_EDITING_ENABLED, security plan 3.3) and an author
-- correcting their own comment is a different thing from a line disappearing.
-- Only DELETE is refused.
--
-- Self-test at the end: it fulfils, undoes, and requires the fulfilled line to
-- still be there afterwards. Rolled back, so it leaves nothing behind.
-- =============================================================================

begin;

-- ---- 1. a timeline entry cannot be deleted ----------------------------------
-- Same shape as admin_audit_append_only (0065), with one difference it has to
-- have: order_events.order_id is a cascading foreign key, so deleting an order
-- deletes its timeline. That cascade fires after the parent row is already
-- gone, which is what makes it tellable apart from someone deleting a single
-- line — the same test store_order_item_removed uses in 0078. Without it an
-- order could never be deleted again.
create or replace function public.order_events_append_only()
returns trigger
language plpgsql
as $$
begin
  if tg_op = 'TRUNCATE' then
    raise exception 'order_events is append-only (attempted TRUNCATE)' using errcode = 'P0001';
  end if;

  if not exists (select 1 from public.store_orders where id = old.order_id) then
    return old;  -- the order itself is going; its timeline goes with it
  end if;

  raise exception 'order_events is append-only: entry % cannot be deleted', old.id
    using errcode = 'P0001';
end $$;

drop trigger if exists order_events_no_delete on public.order_events;
create trigger order_events_no_delete
  before delete on public.order_events
  for each row execute function public.order_events_append_only();

drop trigger if exists order_events_no_truncate on public.order_events;
create trigger order_events_no_truncate
  before truncate on public.order_events
  for each statement execute function public.order_events_append_only();

-- ---- who can reach it -------------------------------------------------------
-- The timeline carries staff notes, customer corrections and what was agreed
-- on the phone. 0043 gave `authenticated` every right on it, which on this
-- server means a signed-in shopper: nothing in the application has ever used
-- that (every read and write goes through getServerSupabase, the service key),
-- so it closes with nothing to change. RLS on with no policies, as admin_audit.
alter table public.order_events enable row level security;
drop policy if exists "order_events_auth_all" on public.order_events;

revoke all on table public.order_events from public, anon, authenticated;
-- No delete. See the note above about why this is the layer that does not last.
grant select, insert, update on table public.order_events to service_role;

-- ---- 2. the three functions, 0078's bodies plus one insert each -------------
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

  -- The timeline's own row. It used to be inferred from this fulfillment,
  -- which meant undoing the fulfillment erased the record that it had ever
  -- happened. This row belongs to the ORDER, so nothing that happens to the
  -- fulfillment can take it away.
  insert into order_events (order_id, actor, type, message, meta)
  values (
    v_order.id, 'staff', 'fulfilled',
    format('Fulfilled #%s-F%s · %s item%s%s',
           p_order_number, v_seq,
           v_units, case when v_units = 1 then '' else 's' end,
           case when nullif(p_tracking, '') is null then ''
                else ' · ' || p_tracking end),
    jsonb_build_object('fulfillment_id', v_fid, 'sequence', v_seq,
                       'units', v_units, 'lines', v_lines,
                       'tracking', nullif(p_tracking, ''),
                       'actor', nullif(btrim(coalesce(p_actor, '')), ''))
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

  -- Two lines, the way Shopify reads: the fulfillment happened and then it
  -- was undone. The 'fulfilled' row above is deliberately left alone.
  insert into order_events (order_id, actor, type, message, meta)
  values (
    v_f.order_id, 'staff', 'unfulfilled',
    format('Undid fulfillment #%s-F%s · %s item%s back to unfulfilled',
           v_f.order_number, v_f.sequence,
           v_units, case when v_units = 1 then '' else 's' end),
    jsonb_build_object('fulfillment_id', p_fulfillment_id, 'sequence', v_f.sequence,
                       'units', v_units,
                       'actor', nullif(btrim(coalesce(p_actor, '')), ''))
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

  insert into order_events (order_id, actor, type, message, meta)
  values (
    v_f.order_id, 'staff', 'delivered',
    format('Marked #%s-F%s delivered by hand (no courier shipment to report it)',
           v_f.order_number, v_f.sequence),
    jsonb_build_object('fulfillment_id', p_fulfillment_id, 'sequence', v_f.sequence,
                       'actor', nullif(btrim(coalesce(p_actor, '')), ''))
  );

  return jsonb_build_object('ok', true, 'delivered_at', now(), 'repeated', false);
end $$;

-- ---- 3. the history the inferred line was showing ---------------------------
-- Every fulfillment that exists today gets the row it never had, dated when it
-- happened so it keeps its place in the timeline rather than all appearing now.
-- `where not exists` on the fulfillment id makes it a no-op on a second run.
insert into public.order_events (order_id, actor, type, message, meta, created_at)
select
  f.order_id,
  'staff',
  'fulfilled',
  format('Fulfilled #%s-F%s · %s item%s%s',
         f.order_number, f.sequence,
         coalesce(u.units, 0), case when coalesce(u.units, 0) = 1 then '' else 's' end,
         case when nullif(f.tracking, '') is null then '' else ' · ' || f.tracking end),
  jsonb_build_object('fulfillment_id', f.id, 'sequence', f.sequence,
                     'units', coalesce(u.units, 0),
                     'tracking', nullif(f.tracking, ''),
                     'actor', nullif(btrim(coalesce(f.created_by, '')), ''),
                     'backfilled', true),
  f.created_at
from public.order_fulfillments f
left join (
  select fulfillment_id, sum(quantity)::int as units
    from public.order_fulfillment_items
   group by fulfillment_id
) u on u.fulfillment_id = f.id
where not exists (
  select 1 from public.order_events e
   where e.order_id = f.order_id
     and e.type = 'fulfilled'
     and e.meta->>'fulfillment_id' = f.id::text
);

-- ---- who may call them ------------------------------------------------------
-- Rewritten with `create or replace`, so the grants from 0078 are still on the
-- same signatures. Written again anyway: these are SECURITY DEFINER, and a
-- function that is EXECUTEable by PUBLIC runs as its owner for anon too (0064).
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

-- The trigger function is not SECURITY DEFINER — it reads store_orders as
-- whoever is deleting, who already had to reach order_events to get here.
revoke all on function public.order_events_append_only() from public, anon, authenticated;

-- =============================================================================
-- Prove it, here, on the first apply.
--
-- The one case worth writing the migration for is "undo leaves the fulfilled
-- line alone" — ok_survives below. Everything else is the scaffolding that
-- makes that case mean something.
--
-- Runs on a throwaway order and is rolled back, so it leaves nothing behind
-- and does not care what is already in the database.
-- =============================================================================

-- The backfill has to have reached every fulfillment, or the orders in the
-- shop lose the line they are showing today the moment the inferred one goes.
do $$
declare v_gap bigint;
begin
  select count(*) into v_gap
    from public.order_fulfillments f
   where not exists (
     select 1 from public.order_events e
      where e.order_id = f.order_id
        and e.type = 'fulfilled'
        and e.meta->>'fulfillment_id' = f.id::text
   );
  if v_gap > 0 then
    raise exception '0080 self-test FAILED: % fulfillment(s) still have no timeline row', v_gap;
  end if;
  raise notice '0080: every existing fulfillment now has a timeline row of its own';
end $$;

do $$
declare
  v_oid         uuid;
  v_num         text;
  v_l1          uuid;
  v_l2          uuid;
  v_res         jsonb;
  v_f1          uuid;
  v_f2          uuid;
  v_msg         text;
  v_n           bigint;
  ok_written    boolean := false;
  ok_names      boolean := false;
  ok_tracking   boolean := false;
  ok_token      boolean := false;
  ok_survives   boolean := false;
  ok_undo_line  boolean := false;
  ok_delivered  boolean := false;
  ok_no_delete  boolean := false;
  ok_no_trunc   boolean := false;
  ok_cascade    boolean := false;
begin
  begin
    v_num := 'SELFTEST-0080-' || substr(gen_random_uuid()::text, 1, 8);
    insert into store_orders (order_number, customer_name, phone, subtotal, total)
    values (v_num, 'self-test', '0000000000', 500, 500)
    returning id into v_oid;

    insert into store_order_items (order_id, product_name, price, quantity)
    values (v_oid, 'Line one', 100, 3) returning id into v_l1;
    insert into store_order_items (order_id, product_name, price, quantity)
    values (v_oid, 'Line two', 100, 2) returning id into v_l2;

    -- 1. fulfilling writes its own row, rather than being read off the shelf
    v_res := order_fulfill(v_num, jsonb_build_array(
               jsonb_build_object('order_item_id', v_l1, 'quantity', 1)),
             'TRK-0080', null, 'tok-one', 'selftest');
    v_f1 := (v_res->>'fulfillment_id')::uuid;

    select count(*) into v_n from order_events
     where order_id = v_oid and type = 'fulfilled';
    ok_written := v_n = 1;

    select message into v_msg from order_events
     where order_id = v_oid and type = 'fulfilled'
       and meta->>'fulfillment_id' = v_f1::text;
    -- The card on the screen is called #<order>-F1; the line has to agree with
    -- it, or the record cannot be matched to the thing it describes.
    ok_names    := v_msg like '%-F1%' and v_msg like '%1 item%';
    ok_tracking := v_msg like '%TRK-0080%';

    -- 2. one press is one line. The token already stops a second fulfillment;
    -- it must not let a second line through either.
    perform order_fulfill(v_num, jsonb_build_array(
              jsonb_build_object('order_item_id', v_l1, 'quantity', 1)),
            'TRK-0080', null, 'tok-one', 'selftest');
    select count(*) into v_n from order_events
     where order_id = v_oid and type = 'fulfilled';
    ok_token := v_n = 1;

    -- a second, real fulfillment to have something left after the undo
    v_res := order_fulfill(v_num, jsonb_build_array(
               jsonb_build_object('order_item_id', v_l2, 'quantity', 2)),
             null, null, 'tok-two', 'selftest');
    v_f2 := (v_res->>'fulfillment_id')::uuid;

    -- 3. THE WHOLE POINT. Undo F1. The row saying it was fulfilled stays.
    perform order_unfulfill(v_f1, 'selftest');

    ok_survives := exists (
      select 1 from order_events
       where order_id = v_oid and type = 'fulfilled'
         and meta->>'fulfillment_id' = v_f1::text
    ) and not exists (select 1 from order_fulfillments where id = v_f1);

    -- …and the undo is a line of its own beside it, not a correction of it
    select count(*) into v_n from order_events
     where order_id = v_oid and type = 'unfulfilled'
       and meta->>'fulfillment_id' = v_f1::text;
    select message into v_msg from order_events
     where order_id = v_oid and type = 'unfulfilled' limit 1;
    ok_undo_line := v_n = 1 and v_msg like '%-F1%';

    -- 4. delivered by hand. No courier shipment on a throwaway order, so the
    -- guard lets it through, and it leaves a line too.
    perform order_fulfillment_mark_delivered(v_f2, 'selftest');
    ok_delivered := exists (
      select 1 from order_events
       where order_id = v_oid and type = 'delivered'
         and meta->>'fulfillment_id' = v_f2::text
    );

    -- 5. and now nobody can take any of it away. As the owner, so no grant is
    -- standing in front of the trigger doing the work.
    begin
      delete from order_events where order_id = v_oid;
    exception when others then
      ok_no_delete := sqlerrm like '%append-only%';
    end;

    begin
      truncate order_events;
    exception when others then
      ok_no_trunc := sqlerrm like '%append-only%';
    end;

    -- 6. except the order itself. Deleting an order must still work, or the
    -- guard has broken something else to protect the timeline.
    delete from store_orders where id = v_oid;
    ok_cascade := not exists (select 1 from order_events where order_id = v_oid);

    raise exception using errcode = 'P0001', message = '__0080_rollback__';
  exception when others then
    if sqlerrm <> '__0080_rollback__' then raise; end if;
  end;

  if not ok_written   then raise exception '0080 self-test FAILED: fulfilling wrote no timeline row'; end if;
  if not ok_names     then raise exception '0080 self-test FAILED: the line does not name the fulfillment card it describes'; end if;
  if not ok_tracking  then raise exception '0080 self-test FAILED: the tracking number is not on the line'; end if;
  if not ok_token     then raise exception '0080 self-test FAILED: one press wrote two lines'; end if;
  if not ok_survives  then raise exception '0080 self-test FAILED: undoing a fulfillment still erases the record that it happened'; end if;
  if not ok_undo_line then raise exception '0080 self-test FAILED: undoing a fulfillment leaves no line of its own'; end if;
  if not ok_delivered then raise exception '0080 self-test FAILED: marking delivered by hand leaves no line'; end if;
  if not ok_no_delete then raise exception '0080 self-test FAILED: a timeline entry can still be deleted'; end if;
  if not ok_no_trunc  then raise exception '0080 self-test FAILED: the whole timeline can still be truncated'; end if;
  if not ok_cascade   then raise exception '0080 self-test FAILED: deleting an order no longer removes its timeline'; end if;

  raise notice '0080 self-test passed: fulfil, undo and delivered each leave a line, undo keeps the first one, and nothing can delete or truncate them';
end $$;

commit;
