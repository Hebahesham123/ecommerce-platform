-- =============================================================================
-- Completing a return asks whether the goods go back on the shelf.
--
-- ⚠️ This changes the database. Take a backup first.
--
-- Until now every completed return restocked everything, which assumes the
-- goods come back fit to sell. Often they do not: a returned lipstick that
-- has been opened, a shoe worn outdoors, something that arrived broken. Put
-- back automatically, those become stock the shop believes it has and cannot
-- send — and the error only surfaces when the next customer orders it.
--
-- WHAT THE CHOICE DOES AND DOES NOT COVER
--
-- It covers the goods coming back. Replacements going out are deducted
-- regardless: those are leaving the building whatever condition the returned
-- items are in, and not deducting them would oversell the replacement.
--
-- AUDIT
--
-- Completing a return is on the dangerous-actions list (docs/audit-coverage).
-- The row is written inside this function, in the same transaction as the
-- stock movement, so the two cannot disagree — and so a failure to record it
-- rolls the stock back rather than leaving a movement nobody can account for.
--
-- The old one-argument version is dropped rather than left beside this one:
-- two overloads would let an older caller silently get the version that
-- always restocks and never audits.
-- =============================================================================

alter table public.return_requests
  add column if not exists restocked boolean;

comment on column public.return_requests.restocked is
  'Whether the returned goods were put back on the shelf when this was completed. Null until completed.';

drop function if exists public.complete_return_request(uuid);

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
begin
  -- Lock the request so two admins clicking "completed" together can't both apply.
  select * into v_req from return_requests where id = p_request for update;
  if not found then
    raise exception 'request_not_found' using errcode = 'P0001';
  end if;
  if v_req.inventory_applied_at is not null then
    return v_req.id;  -- already applied; completing again changes nothing
  end if;
  if v_req.status = 'rejected' or v_req.status = 'cancelled' then
    raise exception 'request_closed' using errcode = 'P0001';
  end if;

  -- 1) Replacements first: if stock is short the whole thing rolls back before
  --    anything has been put back on the shelf. Always deducted — a
  --    replacement is leaving whatever shape the returned goods are in.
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
      into v_avail
      from inventory_levels
     where item_id = v_line.item_id;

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

  -- 2) The goods coming back, only if they are fit to sell.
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
        from inventory_levels
       where item_id = v_line.item_id
       order by on_hand desc
       limit 1;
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

  update return_requests
     set status              = 'completed',
         inventory_applied_at = now(),
         restocked           = coalesce(p_restock, true)
   where id = p_request;

  -- 3) The record, in the same transaction as the movement.
  insert into admin_audit (actor, action, subject, summary, before_data, after_data, meta)
  values (
    nullif(btrim(coalesce(p_actor, '')), ''),
    'order.return_complete',
    v_req.order_number,
    case when coalesce(p_restock, true)
         then format('%s completed · %s unit(s) back on the shelf, %s sent out', v_req.kind, v_back, v_out)
         else format('%s completed · NOT restocked, %s unit(s) sent out', v_req.kind, v_out)
    end,
    jsonb_build_object('status', v_req.status, 'restocked', v_req.restocked),
    jsonb_build_object('status', 'completed', 'restocked', coalesce(p_restock, true)),
    jsonb_build_object(
      'request',   v_req.reference,
      'kind',      v_req.kind,
      'restocked', coalesce(p_restock, true),
      'units_back', v_back,
      'units_out',  v_out
    )
  );

  return v_req.id;
end $$;

-- Dropping the old function dropped its grants; this one gets its own.
revoke all on function public.complete_return_request(uuid, boolean, text) from public, anon, authenticated;
grant execute on function public.complete_return_request(uuid, boolean, text) to service_role;

-- One version only, or PostgREST could route an older caller to a function
-- that always restocks and never audits.
do $$
declare n integer;
begin
  select count(*) into n from pg_proc p join pg_namespace ns on ns.oid = p.pronamespace
   where ns.nspname = 'public' and p.proname = 'complete_return_request';
  if n <> 1 then
    raise exception '0069: expected exactly one complete_return_request, found %', n;
  end if;
  raise notice '0069: returns can now be completed without restocking, and are audited';
end $$;

notify pgrst, 'reload schema';
