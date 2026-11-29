-- =============================================================================
-- ONE TRANSACTION. Everything in this file lands together or not at all.
--
-- psql runs a file statement by statement, each in its own transaction, so a
-- self-test that fails at the end does NOT undo the functions created above
-- it — which is exactly what happened on the first attempt at this migration:
-- the functions were created, the self-test failed, and the file could not
-- honestly be described as having left nothing behind.
--
-- BEGIN/COMMIT here rather than relying on `psql -1`, because the guarantee
-- should belong to the file and not to whoever remembers the flag. Running
-- it with -1 as well is harmless: psql warns "there is already a transaction
-- in progress" and carries on.
-- =============================================================================
begin;

-- =============================================================================
-- An exchange happens inside the order it belongs to.
--
-- ⚠️ This changes the database. Take a backup first.
-- ⚠️ This changes what an exchange does to the money. See "THE MONEY" below.
--
-- Today an exchange moves stock and records a request, and the order itself
-- is never touched. So order #30 still says "Nike 42" after the customer has
-- swapped it for a 43: the packing slip, the invoice, the totals and every
-- report describe something the customer does not have. The swap lived only
-- on the return request, which nothing else reads.
--
-- Now the order is rewritten in place: the returned units come off their
-- lines, the replacements go on as lines of their own, and the money is
-- recomputed from what the order now contains. No second order is created —
-- the order is still the order, with the right things in it.
--
-- THE MONEY — this is the behaviour change to review
--
-- Before, an exchange computed a refund or an amount owed and the app
-- refunded the difference automatically. That cannot survive here: if the
-- lines change AND a refund is recorded, the difference is counted twice.
--
-- So for an exchange the difference now simply IS the balance. Swap a 5,000
-- bag for a 4,000 one and the order's total drops by 1,000, which the
-- customer has already paid, so the balance goes to −1,000 and the merchant
-- refunds it deliberately with the Refund button — audited and idempotent
-- since 0070. Swap upward and the balance is what they owe.
--
-- Plain returns are untouched. They keep refunding exactly as before.
--
-- Fulfilled units come back down too. A returned item was shipped, so
-- leaving fulfilled_quantity where it was would leave the order claiming to
-- have sent more than it now contains.
-- =============================================================================

create or replace function public.exchange_apply_to_order(p_request uuid)
returns jsonb
language plpgsql
as $$
declare
  v_req      record;
  v_order    record;
  v_line     record;
  v_item     record;
  v_take     integer;
  v_changes  text[] := '{}';
  v_subtotal numeric := 0;
  v_extras   numeric;
  v_total    numeric;
begin
  select * into v_req from return_requests where id = p_request;
  select * into v_order from store_orders where id = v_req.order_id for update;
  if not found then
    raise exception 'order_not_found' using errcode = 'P0001';
  end if;

  -- 1) what came back comes off the order
  for v_line in
    select * from return_request_items
     where request_id = p_request and direction = 'return' and order_item_id is not null
  loop
    select * into v_item from store_order_items where id = v_line.order_item_id;
    continue when not found;

    v_take := least(v_line.quantity, v_item.quantity);
    if v_take <= 0 then
      continue;
    end if;

    if v_item.quantity - v_take <= 0 then
      delete from store_order_items where id = v_item.id;
    else
      update store_order_items
         set quantity = v_item.quantity - v_take,
             -- It was shipped; the order must not claim to have sent more
             -- than it now holds.
             fulfilled_quantity = greatest(0, coalesce(fulfilled_quantity, 0) - v_take)
       where id = v_item.id;
    end if;
    v_changes := v_changes || format('out: %s ×%s', v_item.product_name, v_take);
  end loop;

  -- 2) what goes back to the customer goes onto the order
  for v_line in
    select * from return_request_items
     where request_id = p_request and direction = 'replacement'
  loop
    insert into store_order_items
      (order_id, item_id, product_name, variant_title, sku, image_url, price, quantity, fulfilled_quantity)
    values
      (v_order.id, v_line.item_id, v_line.product_name,
       case when lower(coalesce(v_line.variant_title, '')) = 'default title' then null else v_line.variant_title end,
       v_line.sku, v_line.image_url, v_line.price, v_line.quantity,
       -- Going out with the exchange, so it is fulfilled by the same act.
       v_line.quantity);
    v_changes := v_changes || format('in: %s ×%s', v_line.product_name, v_line.quantity);
  end loop;

  -- 3) the money, by the same rule the order editor uses
  select coalesce(sum(price * quantity), 0) into v_subtotal
    from store_order_items where order_id = v_order.id;

  v_extras := greatest(
    0,
    coalesce(v_order.total, 0)
      - (coalesce(v_order.subtotal, 0) - coalesce(v_order.discount_amount, 0) + coalesce(v_order.shipping, 0))
  );
  v_total := greatest(
    0,
    v_subtotal - least(coalesce(v_order.discount_amount, 0), v_subtotal)
      + coalesce(v_order.shipping, 0) + v_extras
  );

  update store_orders
     set subtotal = v_subtotal,
         total    = v_total
   where id = v_order.id;

  -- The payment status follows the new total: a swap downward can leave an
  -- order overpaid, and that has to show.
  perform order_recompute_payment(v_order.id);

  begin
    insert into order_events (order_id, actor, type, message, meta)
    values (v_order.id, 'staff', 'exchanged',
            format('Exchanged in place · total %s → %s', coalesce(v_order.total, 0), v_total),
            jsonb_build_object('changes', to_jsonb(v_changes)));
  exception when others then
    null;
  end;

  return jsonb_build_object(
    'changes',  to_jsonb(v_changes),
    'subtotal', v_subtotal,
    'total',    v_total,
    'was_total', coalesce(v_order.total, 0)
  );
end $$;

revoke all on function public.exchange_apply_to_order(uuid) from public, anon, authenticated;
grant execute on function public.exchange_apply_to_order(uuid) to service_role;


-- ---- complete_return_request calls it ---------------------------------------
drop function if exists public.complete_return_request(uuid, boolean, text);

create or replace function public.complete_return_request(
  p_request uuid,
  p_restock boolean default true,
  p_actor   text default null
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_req       record;
  v_line      record;
  v_tracked   boolean;
  v_avail     integer;
  v_remaining integer;
  v_take      integer;
  v_target    uuid;
  v_lvl       record;
  v_back      integer := 0;
  v_out       integer := 0;
  v_swap      jsonb := null;
begin
  select * into v_req from return_requests where id = p_request for update;
  if not found then
    raise exception 'request_not_found' using errcode = 'P0001';
  end if;
  if v_req.inventory_applied_at is not null then
    return v_req.id;
  end if;
  if v_req.status = 'rejected' or v_req.status = 'cancelled' then
    raise exception 'request_closed' using errcode = 'P0001';
  end if;

  -- 1) replacements come off the shelf first, so a shortage stops everything
  --    before anything has been put back
  for v_line in
    select * from return_request_items
     where request_id = p_request and direction = 'replacement' and item_id is not null
  loop
    select tracked into v_tracked from inventory_items where id = v_line.item_id;
    if coalesce(v_tracked, false) = false then
      continue;
    end if;

    perform 1 from inventory_levels where item_id = v_line.item_id for update;

    select coalesce(sum(greatest(0, on_hand - committed)), 0)
      into v_avail from inventory_levels where item_id = v_line.item_id;
    if v_avail < v_line.quantity then
      raise exception 'insufficient_stock:%', v_line.item_id using errcode = 'P0001';
    end if;

    v_remaining := v_line.quantity;
    for v_lvl in
      select id, (on_hand - committed) as avail
        from inventory_levels
       where item_id = v_line.item_id and (on_hand - committed) > 0
       order by (on_hand - committed) desc
    loop
      exit when v_remaining <= 0;
      v_take := least(v_remaining, v_lvl.avail);
      update inventory_levels set on_hand = on_hand - v_take where id = v_lvl.id;
      v_remaining := v_remaining - v_take;
    end loop;
    v_out := v_out + v_line.quantity;
  end loop;

  -- 2) the goods coming back, only if they are fit to sell
  if coalesce(p_restock, true) then
    for v_line in
      select * from return_request_items
       where request_id = p_request and direction = 'return' and item_id is not null
    loop
      select tracked into v_tracked from inventory_items where id = v_line.item_id;
      if coalesce(v_tracked, false) = false then
        continue;
      end if;

      select location_id into v_target
        from inventory_levels where item_id = v_line.item_id order by on_hand desc limit 1;
      if v_target is null then
        select id into v_target from locations order by is_default desc, created_at asc limit 1;
      end if;
      if v_target is null then
        continue;
      end if;

      insert into inventory_levels (item_id, location_id, on_hand)
      values (v_line.item_id, v_target, v_line.quantity)
      on conflict (item_id, location_id)
        do update set on_hand = inventory_levels.on_hand + excluded.on_hand;

      v_back := v_back + v_line.quantity;
    end loop;
  end if;

  -- 3) an exchange also rewrites the order it belongs to
  if v_req.kind = 'exchange' then
    v_swap := exchange_apply_to_order(p_request);
  end if;

  update return_requests
     set status               = 'completed',
         inventory_applied_at = now(),
         restocked            = coalesce(p_restock, true)
   where id = p_request;

  insert into admin_audit (actor, action, subject, summary, before_data, after_data, meta)
  values (
    nullif(btrim(coalesce(p_actor, '')), ''),
    'order.return_complete',
    v_req.order_number,
    case when coalesce(p_restock, true)
         then format('%s completed · %s unit(s) back on the shelf, %s sent out', v_req.kind, v_back, v_out)
         else format('%s completed · NOT restocked, %s unit(s) sent out', v_req.kind, v_out)
    end,
    jsonb_build_object('status', v_req.status, 'restocked', v_req.restocked,
                       'order_total', v_swap->'was_total'),
    jsonb_build_object('status', 'completed', 'restocked', coalesce(p_restock, true),
                       'order_total', v_swap->'total'),
    jsonb_build_object(
      'request',    v_req.reference,
      'kind',       v_req.kind,
      'restocked',  coalesce(p_restock, true),
      'units_back', v_back,
      'units_out',  v_out,
      'swap',       v_swap
    )
  );

  return v_req.id;
end $$;

revoke all on function public.complete_return_request(uuid, boolean, text) from public, anon, authenticated;
grant execute on function public.complete_return_request(uuid, boolean, text) to service_role;

do $$
declare n integer;
begin
  select count(*) into n from pg_proc p join pg_namespace ns on ns.oid = p.pronamespace
   where ns.nspname = 'public' and p.proname = 'complete_return_request';
  if n <> 1 then
    raise exception '0071: expected exactly one complete_return_request, found %', n;
  end if;
end $$;

-- ---- prove it ---------------------------------------------------------------
-- Everything below is created by the test and rolled back: two products, a
-- location, stock, a paid order with a fulfilled line, and an exchange
-- request. Nothing is borrowed from the real catalogue, so it behaves the
-- same on an empty database as on a full one.
--
-- The swap: one item at 5,000 (paid for, shipped) for one at 4,000.
do $$
declare
  v_loc     uuid;
  v_old     uuid;
  v_new     uuid;
  v_order   uuid;
  v_oi      uuid;
  v_req     uuid;
  v_num     text := '__selftest_ex_' || substr(md5(random()::text), 1, 8);
  v_audit0  bigint;
  v_audit1  bigint;
  v_lines   integer;
  v_total   numeric;
  v_sub     numeric;
  v_paid    numeric;
  v_ful     integer;
  v_refunds integer;
  rewritten   boolean := false;
  unfulfilled boolean := false;
  no_refund   boolean := false;
  audited     boolean := false;
  idempotent  boolean := false;
begin
  begin
    insert into locations (name, is_default) values ('__selftest_loc__', false) returning id into v_loc;
    insert into inventory_items (product_name, tracked, price)
      values ('__selftest_old__', true, 5000) returning id into v_old;
    insert into inventory_items (product_name, tracked, price)
      values ('__selftest_new__', true, 4000) returning id into v_new;
    -- Only the replacement needs stock; the returned one is already with the
    -- customer.
    --
    -- Upsert, not insert: inventory_items_seed_levels (0006) already created
    -- a zero row at every location the moment the item was inserted, so a
    -- plain insert collides with the row this test's own INSERT caused.
    insert into inventory_levels (item_id, location_id, on_hand)
    values (v_new, v_loc, 10)
    on conflict (item_id, location_id) do update set on_hand = excluded.on_hand;

    insert into store_orders
      (order_number, customer_name, phone, subtotal, shipping, total, amount_paid,
       payment_status, fulfillment_status)
    values (v_num, '__selftest__', '+200000000000', 5000, 0, 5000, 5000, 'paid', 'fulfilled')
    returning id into v_order;

    -- The payment itself, not just the summary of it.
    --
    -- amount_paid is derived: order_recompute_payment adds up order_payments
    -- and writes the result. An order carrying amount_paid = 5000 with no
    -- payment row is a fiction, and the exchange rightly reset it to zero the
    -- moment it recomputed — which is what the first run of this self-test
    -- actually caught. The fixture was wrong, not the exchange.
    insert into order_payments (order_id, order_number, kind, amount, method)
    values (v_order, v_num, 'payment', 5000, 'cash');

    insert into store_order_items
      (order_id, item_id, product_name, price, quantity, fulfilled_quantity)
    values (v_order, v_old, '__selftest_old__', 5000, 1, 1)
    returning id into v_oi;

    insert into return_requests
      (reference, kind, order_id, order_number, phone, order_created_at, window_expires_at)
    values ('__selftest_ex__', 'exchange', v_order, v_num, '+200000000000', now(), now() + interval '14 days')
    returning id into v_req;

    insert into return_request_items
      (request_id, direction, item_id, order_item_id, product_name, price, quantity)
    values (v_req, 'return', v_old, v_oi, '__selftest_old__', 5000, 1);
    insert into return_request_items
      (request_id, direction, item_id, product_name, price, quantity)
    values (v_req, 'replacement', v_new, '__selftest_new__', 4000, 1);

    select count(*) into v_audit0 from admin_audit;

    -- the exchange
    perform complete_return_request(v_req, true, 'selftest');

    -- 1. the order's lines and totals follow the swap
    select count(*) into v_lines from store_order_items where order_id = v_order;
    select subtotal, total, amount_paid into v_sub, v_total, v_paid
      from store_orders where id = v_order;
    rewritten := v_lines = 1
             and exists (select 1 from store_order_items
                          where order_id = v_order and product_name = '__selftest_new__' and quantity = 1)
             and not exists (select 1 from store_order_items
                              where order_id = v_order and product_name = '__selftest_old__')
             and v_sub = 4000 and v_total = 4000
             -- paid 5000 against a 4000 order: overpaid, and it shows
             and v_paid = 5000;

    -- 2. the replacement is fulfilled, and nothing claims to have shipped the old one
    select coalesce(sum(fulfilled_quantity), 0) into v_ful
      from store_order_items where order_id = v_order;
    unfulfilled := v_ful = 1;

    -- 3. no refund was recorded automatically
    select count(*) into v_refunds
      from order_payments where order_id = v_order and kind = 'refund';
    no_refund := v_refunds = 0;

    -- 4. exactly one audit row
    select count(*) into v_audit1 from admin_audit;
    audited := v_audit1 = v_audit0 + 1;

    -- 5. completing the same exchange again changes nothing
    perform complete_return_request(v_req, true, 'selftest');
    select count(*) into v_lines from store_order_items where order_id = v_order;
    select total into v_total from store_orders where id = v_order;
    select count(*) into v_audit1 from admin_audit;
    idempotent := v_lines = 1 and v_total = 4000 and v_audit1 = v_audit0 + 1;

    raise exception using errcode = 'P0001', message = '__selftest_rollback__';
  exception when others then
    if sqlerrm <> '__selftest_rollback__' then raise; end if;
  end;

  if not rewritten   then raise exception '0071 self-test FAILED: the order was not rewritten (lines or totals wrong)'; end if;
  if not unfulfilled then raise exception '0071 self-test FAILED: fulfilled_quantity did not follow the swap'; end if;
  if not no_refund   then raise exception '0071 self-test FAILED: an automatic refund was recorded'; end if;
  if not audited     then raise exception '0071 self-test FAILED: the exchange wrote no audit row (or more than one)'; end if;
  if not idempotent  then raise exception '0071 self-test FAILED: completing the same exchange twice changed something'; end if;

  raise notice '0071 self-test: order rewritten, fulfilled reduced, no auto-refund, one audit row, second completion is a no-op';
end $$;

notify pgrst, 'reload schema';

commit;
