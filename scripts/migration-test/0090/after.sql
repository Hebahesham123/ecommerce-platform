-- 0090's append-only timeline, tried as the role the application connects as.
--
-- The migration's self-test proves the TRIGGER, as the owner, for whom no
-- grant stands in the way. That is the right way to test a trigger and the
-- wrong way to test who can reach a table, which is what this asks.
--
-- It matters more here than usual. infra/server/sql/02-after-restore.sql runs
-- `grant all on all tables in schema public to service_role`, so the REVOKE
-- the migration writes is gone after the next rebuild — and the trigger has to
-- go on refusing on its own, with nothing helping it.

\set ON_ERROR_STOP on

-- ---- the triggers are on the table, not only in the file --------------------
-- If they go missing nothing fails loudly: timeline entries quietly become
-- deletable again, which is the whole of what this migration does.
do $$
declare n integer;
begin
  select count(*) into n from pg_trigger
   where tgrelid = 'public.order_events'::regclass
     and tgname = 'order_events_no_delete'
     and not tgisinternal;
  if n <> 1 then
    raise exception '0090: order_events_no_delete is not attached (found %)', n;
  end if;

  select count(*) into n from pg_trigger
   where tgrelid = 'public.order_events'::regclass
     and tgname = 'order_events_no_truncate'
     and not tgisinternal;
  if n <> 1 then
    raise exception '0090: order_events_no_truncate is not attached (found %)', n;
  end if;

  raise notice '0090: both append-only triggers are on order_events';
end $$;

-- ---- and 0043's policy is gone ----------------------------------------------
-- `for all to authenticated using (true)` is what this closes. A policy left
-- behind would not break anything today, because nothing in the application
-- uses the browser keys against this table, but it is the thing that would be
-- found and trusted later.
do $$
declare n integer;
begin
  select count(*) into n from pg_policies
   where schemaname = 'public' and tablename = 'order_events';
  if n > 0 then
    raise exception '0090: order_events still has % policy/policies — RLS is meant to be on with none', n;
  end if;
  if not (select relrowsecurity from pg_class where oid = 'public.order_events'::regclass) then
    raise exception '0090: row-level security is not enabled on order_events';
  end if;
  raise notice '0090: RLS is on and there are no policies, as admin_audit has been since 0065';
end $$;

-- ---- a shopper cannot read the order's history ------------------------------
-- The timeline carries staff comments, the note's before-and-after and what
-- was agreed on the phone.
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

  raise notice '0090: the timeline is closed to the browser keys and readable by the server';
end $$;

-- ---- the server can write a line and cannot take one away -------------------
-- Two layers stand in front of a delete and this does not insist on which one
-- answers: with DELETE not granted, Postgres says "permission denied for table
-- order_events" and never reaches the trigger that would have said
-- "append-only". Both mean refused. Demanding the trigger's wording here would
-- fail the moment the outer layer did its job first, which is what happened on
-- 0078's first run.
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
    values ('AFTER-0090', 'after.sql', '0000000000') returning id into v_oid;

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

    -- UPDATE stays open on purpose: the staff note is re-wordable (main,
    -- bf93870) and every save writes its own before-and-after row, and
    -- updateOrderEvent is waiting on staff sign-ins. If this starts failing,
    -- both have been walled off by accident.
    begin
      update order_events set message = 'corrected' where id = v_eid;
      ok_edit := true;
    exception when others then
      null;
    end;
    reset role;

    raise exception using errcode = 'P0001', message = '__after_0090_rollback__';
  exception when others then
    if sqlerrm <> '__after_0090_rollback__' then raise; end if;
  end;

  if not ok_write then raise exception 'the server cannot write a timeline line — nothing would be recorded at all'; end if;
  if not ok_del   then raise exception 'a timeline entry can still be deleted by service_role'; end if;
  if not ok_edit  then raise exception 'service_role can no longer correct a line — the note and updateOrderEvent are walled off'; end if;

  raise notice '0090: the server can add a line and cannot delete one, and a correction still goes through';
end $$;
