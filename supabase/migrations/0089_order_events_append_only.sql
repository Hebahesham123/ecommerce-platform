-- =============================================================================
-- 0089 — a timeline entry cannot be deleted
--
-- THE REPORT, in her words: "I make fulfilled, a comment appears; when I
-- delete the fulfilled, the comment is deleted. I didn't want it."
--
-- The fulfillment half of that is already fixed, on main, a different way:
-- bf93870 reads the fulfillment lines out of admin_audit instead of out of
-- order_fulfillments, and admin_audit is append-only by trigger (0065) so
-- nothing can delete from it. Each step says what the order became and an
-- undo adds its own line. That is the reported bug, closed.
--
-- This is the half nobody had looked at. Everything ELSE on the timeline —
-- comments, the note's before-and-after, cancels, holds, invoice sends,
-- restocks, the exchange line 0071 writes, the lines this branch adds for a
-- tag change, a return and the courier's own report — lives in order_events,
-- and order_events has nothing in front of it:
--
--   * no trigger, so a DELETE goes straight through;
--   * 0043 wrote `create policy "order_events_auth_all" ... for all to
--     authenticated using (true) with check (true)`, which on this server
--     means any signed-in shopper, for every order in the shop.
--
-- Nothing in the application has ever used that policy — every read and write
-- of order_events goes through getServerSupabase, the service key — so it
-- closes with nothing to change. The audit log has been protected since 0065
-- and the gift-card ledger since 0074; the timeline is the one record of this
-- kind that was left open.
--
-- A trigger, not a grant, and not because a trigger is tidier.
-- infra/server/sql/02-after-restore.sql runs `grant all on all tables in
-- schema public to service_role`, and the dump is restored with
-- --no-privileges, so every GRANT and REVOKE written here is thrown away at
-- the next rebuild — that is the whole subject of
-- scripts/verify-0077-on-production.sql. A trigger is part of the schema, so
-- it comes back with the schema. Both layers are written below; only one of
-- them lasts, and the self-test pins the one that does.
--
-- UPDATE stays permitted. updateOrderEvent exists for the day the dashboard
-- has staff sign-ins (TIMELINE_EDITING_ENABLED, security plan 3.3), and main
-- has since made the staff note re-wordable at the owner's request with every
-- save writing its own before-and-after row. An author correcting their own
-- wording is a different thing from a line disappearing. Only DELETE is
-- refused.
-- =============================================================================

begin;

-- ---- the trigger ------------------------------------------------------------
-- Same shape as admin_audit_append_only (0065), with one difference it has to
-- have: order_events.order_id is a cascading foreign key, so deleting an order
-- deletes its timeline. That cascade fires once the parent row is already
-- gone, which is what tells it apart from someone deleting a single line — the
-- same test store_order_item_removed uses in 0078. Without it an order could
-- never be deleted again.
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
-- RLS on with no policies, the shape admin_audit has had since 0065:
-- service_role was created with BYPASSRLS so the server reads and writes
-- normally, and anon and authenticated have no way through at all.
alter table public.order_events enable row level security;
drop policy if exists "order_events_auth_all" on public.order_events;

revoke all on table public.order_events from public, anon, authenticated;
-- No delete. See the header for why this is the layer that does not last.
grant select, insert, update on table public.order_events to service_role;

-- The trigger function is not SECURITY DEFINER: it reads store_orders as
-- whoever is doing the deleting, who had to reach order_events to get here.
revoke all on function public.order_events_append_only() from public, anon, authenticated;

-- =============================================================================
-- Prove it, here, on the first apply.
--
-- As the owner, for whom no grant stands in the way — so what is being tested
-- is the trigger itself and not the REVOKE above it, which is the layer that
-- disappears at the next restore.
--
-- Runs on a throwaway order and is rolled back, so it leaves nothing behind.
-- =============================================================================
do $$
declare
  v_oid        uuid;
  v_eid        uuid;
  v_num        text;
  ok_written   boolean := false;
  ok_no_delete boolean := false;
  ok_no_trunc  boolean := false;
  ok_update    boolean := false;
  ok_cascade   boolean := false;
begin
  begin
    v_num := 'SELFTEST-0089-' || substr(gen_random_uuid()::text, 1, 8);
    insert into store_orders (order_number, customer_name, phone, subtotal, total)
    values (v_num, 'self-test', '0000000000', 100, 100)
    returning id into v_oid;

    insert into order_events (order_id, actor, type, message)
    values (v_oid, 'staff', 'comment', 'what was agreed on the phone')
    returning id into v_eid;
    ok_written := true;

    -- 1. the line cannot be taken away
    begin
      delete from order_events where id = v_eid;
    exception when others then
      ok_no_delete := sqlerrm like '%append-only%';
    end;

    -- 2. nor can the whole timeline
    begin
      truncate order_events;
    exception when others then
      ok_no_trunc := sqlerrm like '%append-only%';
    end;

    -- 3. but a correction still goes through, or updateOrderEvent and the
    --    re-wordable staff note are both walled off for nothing
    begin
      update order_events set message = 'corrected' where id = v_eid;
      ok_update := (select message from order_events where id = v_eid) = 'corrected';
    exception when others then
      null;
    end;

    -- 4. and the order itself can still be deleted, timeline and all
    delete from store_orders where id = v_oid;
    ok_cascade := not exists (select 1 from order_events where order_id = v_oid);

    raise exception using errcode = 'P0001', message = '__0089_rollback__';
  exception when others then
    if sqlerrm <> '__0089_rollback__' then raise; end if;
  end;

  if not ok_written   then raise exception '0089 self-test FAILED: a timeline line could not be written at all'; end if;
  if not ok_no_delete then raise exception '0089 self-test FAILED: a timeline entry can still be deleted'; end if;
  if not ok_no_trunc  then raise exception '0089 self-test FAILED: the whole timeline can still be truncated'; end if;
  if not ok_update    then raise exception '0089 self-test FAILED: a comment can no longer be corrected — the note and updateOrderEvent are walled off'; end if;
  if not ok_cascade   then raise exception '0089 self-test FAILED: deleting an order no longer removes its timeline'; end if;

  raise notice '0089 self-test passed: a timeline entry cannot be deleted or truncated, a correction still goes through, and an order can still be deleted';
end $$;

commit;
