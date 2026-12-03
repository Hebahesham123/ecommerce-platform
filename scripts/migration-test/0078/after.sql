-- 0078's lock-down and its append-only table, tried rather than read.
--
-- The migration's self-test proves what the functions DO: the token, the
-- clamp, the numbering, the courier guard. This proves who can reach them and
-- that the history resists the role the application actually connects as —
-- two questions a regex cannot answer and the self-test does not ask, because
-- it runs as the owner, for whom nothing is forbidden.

\set ON_ERROR_STOP on

-- ---- nobody but the server may fulfil ---------------------------------------
-- All three are SECURITY DEFINER, so they run as their owner whoever calls
-- them. A REVOKE written for the wrong signature looks exactly like a REVOKE
-- that works, until somebody calls it as anon.
do $$
declare
  fn           text;
  names        text[] := array['order_fulfill', 'order_unfulfill',
                               'order_fulfillment_mark_delivered'];
  open_to_anon text[] := '{}';
  missing      text[] := '{}';
  no_server    text[] := '{}';
  v_count      integer;
begin
  foreach fn in array names loop
    select count(*) into v_count
      from pg_proc p join pg_namespace ns on ns.oid = p.pronamespace
     where ns.nspname = 'public' and p.proname = fn;
    if v_count = 0 then
      missing := missing || fn;
      continue;
    end if;
    -- Exactly one: a surviving older overload is the failure 0070 wrote down,
    -- and it would keep the default grant to PUBLIC along with no audit.
    if v_count > 1 then
      raise exception '0078: % has % overloads — the version with no token is still reachable',
        fn, v_count;
    end if;

    select count(*) into v_count
      from pg_proc p join pg_namespace ns on ns.oid = p.pronamespace
     where ns.nspname = 'public' and p.proname = fn
       and (has_function_privilege('anon', p.oid, 'execute')
         or has_function_privilege('authenticated', p.oid, 'execute'));
    if v_count > 0 then open_to_anon := open_to_anon || fn; end if;

    select count(*) into v_count
      from pg_proc p join pg_namespace ns on ns.oid = p.pronamespace
     where ns.nspname = 'public' and p.proname = fn
       and has_function_privilege('service_role', p.oid, 'execute');
    if v_count = 0 then no_server := no_server || fn; end if;
  end loop;

  if array_length(missing, 1) > 0 then
    raise exception '0078 did not create: %', array_to_string(missing, ', ');
  end if;
  if array_length(open_to_anon, 1) > 0 then
    raise exception 'anon or authenticated can execute: %', array_to_string(open_to_anon, ', ');
  end if;
  if array_length(no_server, 1) > 0 then
    raise exception 'service_role cannot execute: % — fulfilling would stop working',
      array_to_string(no_server, ', ');
  end if;

  raise notice '0078: all three functions exist once each, none callable by anon or authenticated, all callable by the server';
end $$;

-- ---- a visitor cannot read what was taken off an order ----------------------
-- The removed lines carry product names and prices. RLS is on with no
-- policies, the same shape as admin_audit.
do $$
declare
  n      bigint;
  leaked boolean := false;
  closed boolean := false;
begin
  begin
    set local role anon;
    select count(*) into n from public.store_order_removed_items;
    leaked := true;
  exception when insufficient_privilege then
    null;  -- as intended
  end;
  reset role;

  begin
    set local role service_role;
    select count(*) into n from public.store_order_removed_items;
  exception when others then
    closed := true;
  end;
  reset role;

  if leaked then raise exception 'anon can read store_order_removed_items'; end if;
  if closed then raise exception 'service_role cannot read store_order_removed_items'; end if;

  raise notice '0078: anon is locked out of the removal history, the server can read it';
end $$;

-- ---- the history really is append-only --------------------------------------
-- The migration's self-test proves the TRIGGER refuses an UPDATE, as the owner,
-- for whom no grant stands in the way. This asks the different question: that
-- service_role — BYPASSRLS, and the role the application actually connects as
-- — is refused too, while an INSERT by it still works, since the grants and the
-- trigger have to leave exactly one way in.
--
-- WHICH layer refuses it is not the point, and this does not insist on one.
-- There are two in front of the table and the grant is the outer: with no
-- UPDATE or DELETE granted, Postgres says "permission denied for table
-- store_order_removed_items" and never reaches the trigger that would have
-- said "append-only". Both mean refused. Demanding the trigger's wording here
-- would make the test fail the moment the outer layer did its job first, which
-- is what happened on the first run.
do $$
declare
  v_oid    uuid;
  ok_write boolean := false;
  ok_edit  boolean := false;
  ok_del   boolean := false;
begin
  begin
    insert into store_orders (order_number, customer_name, phone)
    values ('AFTER-0078', 'after.sql', '0000000000') returning id into v_oid;

    set local role service_role;
    insert into store_order_removed_items
      (order_id, order_number, product_name, price, quantity)
    values (v_oid, 'AFTER-0078', 'A line that left', 100, 1);
    ok_write := true;

    begin
      update store_order_removed_items set quantity = 99 where order_id = v_oid;
    exception when others then
      ok_edit := sqlerrm like '%append-only%' or sqlerrm like '%permission denied%';
    end;

    begin
      delete from store_order_removed_items where order_id = v_oid;
    exception when others then
      ok_del := sqlerrm like '%append-only%' or sqlerrm like '%permission denied%';
    end;
    reset role;

    raise exception using errcode = 'P0001', message = '__after_rollback__';
  exception when others then
    if sqlerrm <> '__after_rollback__' then raise; end if;
  end;

  if not ok_write then raise exception 'the server cannot record a removal — the history would stay empty'; end if;
  if not ok_edit  then raise exception 'the removal history can be rewritten by service_role'; end if;
  if not ok_del   then raise exception 'the removal history can be deleted by service_role'; end if;

  raise notice '0078: the server can record a removal and cannot rewrite or delete one';
end $$;

-- ---- the trigger is on the table, not just in the file ----------------------
-- A BEFORE DELETE trigger is the whole mechanism behind the Removed card. If
-- it is missing, nothing fails loudly — lines just quietly stop being kept.
do $$
declare n integer;
begin
  select count(*) into n from pg_trigger
   where tgrelid = 'public.store_order_items'::regclass
     and tgname = 'store_order_items_record_removal'
     and not tgisinternal;
  if n <> 1 then
    raise exception '0078: store_order_items_record_removal is not on store_order_items (found %)', n;
  end if;

  select count(*) into n from pg_index
   where indrelid = 'public.order_fulfillments'::regclass
     and indisunique
     and pg_get_indexdef(indexrelid) like '%request_token%';
  if n <> 1 then
    raise exception '0078: the request_token uniqueness is not enforced by an index (found %)', n;
  end if;

  raise notice '0078: the removal trigger is attached and one request can only make one fulfillment';
end $$;
