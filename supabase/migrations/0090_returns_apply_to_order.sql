-- =============================================================================
-- A completed RETURN changes the order, the way an exchange already does
-- =============================================================================
-- ⚠️ This changes the database. Take a backup first.
-- ⚠️ This changes what completing a return does to the order's money.
--
-- Until now a plain return only moved stock. The returned item stayed on the
-- order and the order's total stayed the same, while a refund was recorded
-- for the item's full price. So after returning one of two bags the order
-- still listed both, still charged for both, and showed the customer owing
-- for the bag she had given back (order #32: shown owing 9,000 when she owed
-- 1,250). On an unpaid cash-on-delivery order a "refund" was recorded for
-- money never collected.
--
-- Now, on completion, return and exchange go through the same step:
--
--   order_apply_return(request)
--     · the returned units come off their order lines (and off fulfilled)
--     · exchange replacements go on as new lines
--     · the order discount shrinks in proportion to what is left (never grows)
--     · subtotal and total are recomputed, then order_recompute_payment()
--       sets amount_paid / balance / payment_status from the real payments
--     · return_requests.order_applied_at is stamped
--
-- The money that goes back is then simply what the customer has overpaid for
-- what she kept (amount paid − new total), which the app offers to record as
-- a refund. Nothing is refunded that was never paid.
--
-- order_applied_at also fixes "how many can still be returned": units of a
-- request already applied to the order are gone from its lines, so they must
-- not be subtracted a second time. Exchanges completed under 0071 were
-- applied; they are back-filled from their audit rows.
--
-- And the books get an account for it: 402 مردودات المبيعات (sales returns),
-- so a refund posts Debit 402 / Credit the cash, bank or card account.
-- =============================================================================

begin;

-- ---- 1. When was this request applied to its order? -------------------------
alter table public.return_requests
  add column if not exists order_applied_at timestamptz;

-- Exchanges completed since 0071 rewrote their order; their audit row carries
-- the swap. Plain returns never did, so they stay null (their units are still
-- on the order lines and must keep being counted as claimed).
update public.return_requests r
   set order_applied_at = coalesce(r.completed_at, r.inventory_applied_at, r.updated_at)
 where r.kind = 'exchange'
   and r.order_applied_at is null
   and r.inventory_applied_at is not null
   and exists (
     select 1 from public.admin_audit a
      where a.action = 'order.return_complete'
        and a.meta->>'request' = r.reference
        and jsonb_typeof(a.meta->'swap') = 'object'
   );

-- ---- 2. Sales returns account ------------------------------------------------
insert into public.accounts (entity_id, code, name, type, report_category, category_name, parent_id, is_postable, sort_order)
select a.entity_id, '402', 'مردودات المبيعات', 'account', 'income', a.category_name, a.parent_id, true, a.sort_order + 1
  from public.accounts a
 where a.code = '401'
on conflict (entity_id, code) do nothing;

-- ---- 3. Apply a return or an exchange to its order ---------------------------
create or replace function public.order_apply_return(p_request uuid)
returns jsonb
language plpgsql
as $$
declare
  v_req       record;
  v_order     record;
  v_line      record;
  v_item      record;
  v_take      integer;
  v_changes   text[] := '{}';
  v_subtotal  numeric := 0;
  v_discount  numeric;
  v_extras    numeric;
  v_total     numeric;
begin
  select * into v_req from return_requests where id = p_request;
  if not found then
    raise exception 'request_not_found' using errcode = 'P0001';
  end if;
  if v_req.order_applied_at is not null then
    return jsonb_build_object('already', true);
  end if;

  select * into v_order from store_orders where id = v_req.order_id for update;
  if not found then
    raise exception 'order_not_found' using errcode = 'P0001';
  end if;

  -- Returned units come off their lines, and off what was fulfilled.
  for v_line in
    select * from return_request_items
     where request_id = p_request and direction = 'return' and order_item_id is not null
  loop
    select * into v_item from store_order_items where id = v_line.order_item_id;
    continue when not found;
    v_take := least(v_line.quantity, v_item.quantity);
    continue when v_take <= 0;
    if v_item.quantity - v_take <= 0 then
      delete from store_order_items where id = v_item.id;
    else
      update store_order_items
         set quantity = v_item.quantity - v_take,
             fulfilled_quantity = greatest(0, coalesce(fulfilled_quantity, 0) - v_take)
       where id = v_item.id;
    end if;
    v_changes := v_changes || format('out: %s ×%s', v_item.product_name, v_take);
  end loop;

  -- Exchange replacements go on as lines of their own (already sent out).
  for v_line in
    select * from return_request_items
     where request_id = p_request and direction = 'replacement'
  loop
    insert into store_order_items
      (order_id, item_id, product_name, variant_title, sku, image_url, price, quantity, fulfilled_quantity)
    values
      (v_order.id, v_line.item_id, v_line.product_name,
       case when lower(coalesce(v_line.variant_title, '')) = 'default title' then null else v_line.variant_title end,
       v_line.sku, v_line.image_url, v_line.price, v_line.quantity, v_line.quantity);
    v_changes := v_changes || format('in: %s ×%s', v_line.product_name, v_line.quantity);
  end loop;

  select coalesce(sum(price * quantity), 0) into v_subtotal
    from store_order_items where order_id = v_order.id;

  -- The discount was given on what was bought; on what is kept it is the same
  -- share, and it never grows when an exchange makes the order bigger.
  v_discount := case
    when coalesce(v_order.subtotal, 0) > 0 and coalesce(v_order.discount_amount, 0) > 0
      then least(v_order.discount_amount,
                 round(v_order.discount_amount * v_subtotal / v_order.subtotal, 2))
    else 0
  end;
  v_discount := least(v_discount, v_subtotal);

  -- Fees on top of the goods (gift wrap, COD fee…) stay as they were.
  v_extras := greatest(
    0,
    coalesce(v_order.total, 0)
      - (coalesce(v_order.subtotal, 0) - coalesce(v_order.discount_amount, 0) + coalesce(v_order.shipping, 0))
  );
  v_total := greatest(0, v_subtotal - v_discount + coalesce(v_order.shipping, 0) + v_extras);

  update store_orders
     set subtotal        = v_subtotal,
         discount_amount = v_discount,
         total           = v_total
   where id = v_order.id;

  perform order_recompute_payment(v_order.id);

  update return_requests set order_applied_at = now() where id = p_request;

  begin
    insert into order_events (order_id, actor, type, message, meta)
    values (v_order.id, 'staff',
            case when v_req.kind = 'exchange' then 'exchanged' else 'returned' end,
            format('%s %s · total %s → %s',
                   case when v_req.kind = 'exchange' then 'Exchange' else 'Return' end,
                   v_req.reference, coalesce(v_order.total, 0), v_total),
            jsonb_build_object('changes', to_jsonb(v_changes), 'request', v_req.reference));
  exception when others then
    null;
  end;

  return jsonb_build_object(
    'changes',   to_jsonb(v_changes),
    'subtotal',  v_subtotal,
    'discount',  v_discount,
    'total',     v_total,
    'was_total', coalesce(v_order.total, 0)
  );
end $$;

revoke all on function public.order_apply_return(uuid) from public, anon, authenticated;
grant execute on function public.order_apply_return(uuid) to service_role;

-- 0071's name, kept for anything that still calls it.
create or replace function public.exchange_apply_to_order(p_request uuid)
returns jsonb
language sql
as $$ select public.order_apply_return(p_request) $$;
revoke all on function public.exchange_apply_to_order(uuid) from public, anon, authenticated;
grant execute on function public.exchange_apply_to_order(uuid) to service_role;

-- ---- 4. Completing a request applies it to the order, for both kinds ----------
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

  -- Replacements leave the shelf (all or nothing).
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

  -- Returned goods go back on the shelf, unless the merchant says otherwise.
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

  -- The order itself changes: returned units off, replacements on, money redone.
  v_swap := order_apply_return(p_request);

  update return_requests
     set status               = 'completed',
         inventory_applied_at = now(),
         completed_at         = coalesce(completed_at, now()),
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

-- ---- 5. Self-test, rolled back: a return takes its line off and redoes the money
do $$
declare
  v_order  uuid;
  v_keep   uuid;
  v_back   uuid;
  v_req    uuid;
  v_num    text := '__selftest_0090_' || substr(md5(random()::text), 1, 8);
  v_total  numeric;
  v_sub    numeric;
  v_disc   numeric;
  v_lines  integer;
begin
  begin
    insert into store_orders (order_number, customer_name, phone, subtotal, shipping, discount_amount, total)
    values (v_num, 'selftest', '01000000000', 10000, 50, 1000, 9050)
    returning id into v_order;
    insert into store_order_items (order_id, product_name, price, quantity)
    values (v_order, 'keep', 6000, 1) returning id into v_keep;
    insert into store_order_items (order_id, product_name, price, quantity)
    values (v_order, 'back', 4000, 1) returning id into v_back;

    insert into return_requests (reference, kind, status, order_id, order_number, phone,
                                 returned_value, replacement_value, difference, refund_amount, extra_amount,
                                 order_created_at, window_expires_at)
    values (v_num, 'return', 'approved', v_order, v_num, '01000000000',
            4000, 0, -4000, 4000, 0, now(), now() + interval '14 days')
    returning id into v_req;
    insert into return_request_items (request_id, direction, order_item_id, product_name, price, quantity)
    values (v_req, 'return', v_back, 'back', 4000, 1);

    perform order_apply_return(v_req);

    select subtotal, discount_amount, total into v_sub, v_disc, v_total from store_orders where id = v_order;
    select count(*) into v_lines from store_order_items where order_id = v_order;
    if v_lines <> 1 or v_sub <> 6000 or v_disc <> 600 or v_total <> 5450 then
      raise exception '0090 self-test FAILED: lines % subtotal % discount % total % (want 1, 6000, 600, 5450)',
        v_lines, v_sub, v_disc, v_total;
    end if;
    raise exception 'zz_0090_ok';
  exception when others then
    if sqlerrm <> 'zz_0090_ok' then raise; end if;
  end;
end $$;

notify pgrst, 'reload schema';

commit;
