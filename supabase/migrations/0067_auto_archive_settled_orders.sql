-- =============================================================================
-- An order archives itself once it is both paid and fulfilled.
--
-- ⚠️ This changes the database. Take a backup first.
--
-- WHY A TRIGGER AND NOT CODE IN THE DASHBOARD
--
-- An order becomes settled down several paths: a payment recorded by hand,
-- "mark as paid", a Paymob callback, the fulfilment screen, a courier
-- confirming delivery, an n8n workflow. Putting the rule in the dashboard
-- would mean the same two lines in six places and an order that quietly fails
-- to archive whenever a seventh appears. The condition lives next to the data
-- it is about.
--
-- WHY ON THE TRANSITION, NOT THE STATE
--
-- The obvious version — "if paid and fulfilled, archive" — fights the
-- merchant: unarchive an order to work on it and the next save buries it
-- again. This fires only when an order *becomes* settled, so unarchiving is
-- permanent until something actually changes. Deliberately: that is the whole
-- difference between a rule that helps and one people learn to resent.
--
-- A cancelled order is left alone. It may be paid and fulfilled on paper and
-- still be the thing someone needs to find.
-- =============================================================================

create or replace function public.order_auto_archive()
returns trigger
language plpgsql
as $$
declare
  was_settled boolean;
  now_settled boolean;
begin
  was_settled := coalesce(old.payment_status, '') = 'paid'
             and coalesce(old.fulfillment_status, '') = 'fulfilled';
  now_settled := coalesce(new.payment_status, '') = 'paid'
             and coalesce(new.fulfillment_status, '') = 'fulfilled';

  if now_settled
     and not was_settled
     and new.archived_at is null
     and new.cancelled_at is null
  then
    new.archived_at := now();

    -- Say so on the timeline, or the order simply vanishes from the list with
    -- no explanation. Never fails the update it is attached to.
    begin
      insert into order_events (order_id, actor, type, message)
      values (new.id, 'system', 'archived', 'Archived automatically — paid and fulfilled');
    exception when others then
      null;
    end;
  end if;

  return new;
end $$;

drop trigger if exists order_auto_archive_trg on public.store_orders;
create trigger order_auto_archive_trg
  before update on public.store_orders
  for each row execute function public.order_auto_archive();

-- SECURITY INVOKER (the default): the trigger needs no privileges of its own,
-- and a definer function here would be one more thing for 0064 to close.

-- ---- prove it ---------------------------------------------------------------
-- Everything below is rolled back; the orders are left exactly as found.
do $$
declare
  v_id          uuid;
  v_archived    timestamptz;
  auto_archived boolean := false;
  left_alone    boolean := false;
  stayed_open   boolean := false;
begin
  select id into v_id from store_orders
   where coalesce(archived_at, 'epoch'::timestamptz) = 'epoch'::timestamptz
   limit 1;
  if v_id is null then
    raise notice '0067: no unarchived order to test with — skipping the self-test';
    return;
  end if;

  begin
    -- 1. becoming settled archives it
    update store_orders set payment_status = 'pending', fulfillment_status = 'unfulfilled',
                            archived_at = null, cancelled_at = null
     where id = v_id;
    update store_orders set payment_status = 'paid', fulfillment_status = 'fulfilled'
     where id = v_id;
    select archived_at into v_archived from store_orders where id = v_id;
    auto_archived := v_archived is not null;

    -- 2. unarchiving it by hand sticks, even though it is still settled
    update store_orders set archived_at = null where id = v_id;
    update store_orders set governorate = governorate where id = v_id;   -- any later save
    select archived_at into v_archived from store_orders where id = v_id;
    stayed_open := v_archived is null;

    -- 3. a cancelled order is never archived by this
    update store_orders set payment_status = 'pending', fulfillment_status = 'unfulfilled',
                            archived_at = null, cancelled_at = now()
     where id = v_id;
    update store_orders set payment_status = 'paid', fulfillment_status = 'fulfilled'
     where id = v_id;
    select archived_at into v_archived from store_orders where id = v_id;
    left_alone := v_archived is null;

    raise exception using errcode = 'P0001', message = '__selftest_rollback__';
  exception when others then
    if sqlerrm <> '__selftest_rollback__' then raise; end if;
  end;

  if not auto_archived then
    raise exception '0067 self-test FAILED: a settled order was not archived';
  end if;
  if not stayed_open then
    raise exception '0067 self-test FAILED: a manual unarchive was undone by a later save';
  end if;
  if not left_alone then
    raise exception '0067 self-test FAILED: a cancelled order was archived';
  end if;

  raise notice '0067 self-test: archives on settling, respects a manual unarchive, skips cancelled';
end $$;

notify pgrst, 'reload schema';
