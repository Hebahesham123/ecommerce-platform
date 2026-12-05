-- 0080's append-only timeline, tried as the role the application connects as.
--
-- The migration's self-test proves the BEHAVIOUR: fulfilling writes a line,
-- undoing leaves it alone and adds its own, nothing can delete either. It
-- proves all of that as the owner, for whom no grant stands in the way — which
-- is the right way to test the trigger and the wrong way to test who can reach
-- the table. That is what this asks.
--
-- It matters more here than usual. infra/server/sql/02-after-restore.sql runs
-- `grant all on all tables in schema public to service_role`, so the REVOKE
-- this migration writes is gone after the next rebuild. The trigger has to be
-- the thing that refuses, on its own, with no grant helping it.

\set ON_ERROR_STOP on

-- ---- the triggers are on the table, not only in the file --------------------
-- If they are missing nothing fails loudly: timeline entries just quietly
-- become deletable again, which is the bug this migration exists to close.
do $$
declare n integer;
begin
  select count(*) into n from pg_trigger
   where tgrelid = 'public.order_events'::regclass
     and tgname = 'order_events_no_delete'
     and not tgisinternal;
  if n <> 1 then
    raise exception '0080: order_events_no_delete is not attached (found %)', n;
  end if;

  select count(*) into n from pg_trigger
   where tgrelid = 'public.order_events'::regclass
     and tgname = 'order_events_no_truncate'
     and not tgisinternal;
  if n <> 1 then
    raise exception '0080: order_events_no_truncate is not attached (found %)', n;
  end if;

  raise notice '0080: both append-only triggers are on order_events';
end $$;

-- ---- a shopper cannot read the order's history ------------------------------
-- The timeline carries staff notes and what was agreed on the phone. 0043 gave
-- `authenticated` every right on it; 0080 closes that and leaves RLS on with no
-- policies, as admin_audit has since 0065.
do $$
declare
  n      bigint;
  leaked boolean := false;
  closed boolean := false;
begin
  begin
    set local role anon;
    select count(*) into n from public.order_events;
    leaked := true;
  exception when insufficient_privilege then
    null;  -- as intended
  end;
  reset role;

  begin
    set local role authenticated;
    select count(*) into n from public.order_events;
    leaked := true;
  exception when insufficient_privilege then
    null;
  end;
  reset role;

  begin
    set local role service_role;
    select count(*) into n from public.order_events;
  exception when others then
    closed := true;
  end;
  reset role;

  if leaked then raise exception 'anon or authenticated can read order_events'; end if;
  if closed then raise exception 'service_role cannot read order_events — the timeline would not load'; end if;

  raise notice '0080: the timeline is closed to the browser keys and readable by the server';
end $$;

-- ---- the server can write a line and cannot take one away -------------------
-- Two layers stand in front of a delete and this does not insist on which one
-- answers: with DELETE not granted, Postgres says "permission denied for table
-- order_events" and never reaches the trigger that would have said
-- "append-only". Both mean refused, and after a restore only the trigger is
-- left — so the migration's own self-test, which runs as the owner with no
-- grant in the way, is what pins the trigger itself.
do $$
declare
  v_oid    uuid;
  v_eid    uuid;
  ok_write boolean := false;
  ok_del   boolean := false;
  ok_edit  boolean := false;
begin
  begin
    insert into store_orders (order_number, customer_name, phone)
    values ('AFTER-0080', 'after.sql', '0000000000') returning id into v_oid;

    set local role service_role;
    insert into order_events (order_id, actor, type, message)
    values (v_oid, 'staff', 'comment', 'after.sql')
    returning id into v_eid;
    ok_write := true;

    begin
      delete from order_events where id = v_eid;
    exception when others then
      ok_del := sqlerrm like '%append-only%' or sqlerrm like '%permission denied%';
    end;

    -- UPDATE stays open on purpose: updateOrderEvent exists for the day staff
    -- sign-ins do (TIMELINE_EDITING_ENABLED), and an author correcting their
    -- own comment is a different thing from a line disappearing. If this ever
    -- starts failing, that feature has been quietly walled off.
    begin
      update order_events set message = 'corrected' where id = v_eid;
      ok_edit := true;
    exception when others then
      null;
    end;
    reset role;

    raise exception using errcode = 'P0001', message = '__after_0080_rollback__';
  exception when others then
    if sqlerrm <> '__after_0080_rollback__' then raise; end if;
  end;

  if not ok_write then raise exception 'the server cannot write a timeline line — nothing would be recorded at all'; end if;
  if not ok_del   then raise exception 'a timeline entry can still be deleted by service_role'; end if;
  if not ok_edit  then raise exception 'service_role can no longer correct a comment — updateOrderEvent is walled off'; end if;

  raise notice '0080: the server can add a line and cannot delete one, and a comment is still correctable';
end $$;

-- ---- the rewritten functions are still closed, and still one each -----------
-- 0080 replaced all three with `create or replace`, which keeps the grants —
-- but a signature that drifted by one argument would leave the 0078 version
-- behind as a second overload, EXECUTEable by PUBLIC, writing no timeline row.
do $$
declare
  fn           text;
  names        text[] := array['order_fulfill', 'order_unfulfill',
                               'order_fulfillment_mark_delivered'];
  open_to_anon text[] := '{}';
  no_server    text[] := '{}';
  v_count      integer;
begin
  foreach fn in array names loop
    select count(*) into v_count
      from pg_proc p join pg_namespace ns on ns.oid = p.pronamespace
     where ns.nspname = 'public' and p.proname = fn;
    if v_count <> 1 then
      raise exception '0080: expected exactly one %, found % — an older overload writes no timeline row', fn, v_count;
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

  if array_length(open_to_anon, 1) > 0 then
    raise exception 'anon or authenticated can execute: %', array_to_string(open_to_anon, ', ');
  end if;
  if array_length(no_server, 1) > 0 then
    raise exception 'service_role cannot execute: % — fulfilling would stop working',
      array_to_string(no_server, ', ');
  end if;

  raise notice '0080: all three functions exist once each, closed to the browser keys, open to the server';
end $$;

-- ---- and every fulfillment that already existed has its line ----------------
-- The screen stops inventing the fulfilled line once a row exists for it. If
-- the backfill missed any, those orders show nothing where their fulfillment
-- used to be.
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
    raise exception '0080: % fulfillment(s) have no timeline row — their history is not on the screen', v_gap;
  end if;
  raise notice '0080: every fulfillment on this database has a timeline row of its own';
end $$;
