-- =============================================================================
-- 0098 App notifications: scheduled sends and key events
-- =============================================================================
-- APPLY ON THE SERVER BEFORE MERGING. Back up first.
--
-- Scheduling
--   app_notifications.scheduled_at   when it goes out. A scheduled message
--                                    waits with status 'scheduled'; the
--                                    server's once-a-minute tick claims the
--                                    due ones (app_notifications_claim_due)
--                                    and sends them. Who it reaches is worked
--                                    out at that moment, not when it was
--                                    written. 'cancelled' = stopped before it
--                                    went out.
--
-- Key events
--   app_notifications.key_events     which of the shop's tracked events the
--                                    dashboard reports for this message
--                                    (product_view, add_to_cart,
--                                    checkout_start, order, search).
--   app_notifications.analytics_label   passed to Firebase as
--                                    fcm_options.analytics_label, so Firebase's
--                                    own reports can group by it.
--   app_notification_key_events(ids, hours)
--                                    per message and event: how many installs
--                                    that OPENED the message did that event
--                                    within `hours` of opening it, and for
--                                    'order' the value of those orders. Built
--                                    on shopper_events (0053), which the app
--                                    already writes under the same visitor id
--                                    the message was delivered to.
--
-- Additive only. Safe to run more than once.
-- =============================================================================

begin;

alter table public.app_notifications add column if not exists scheduled_at    timestamptz;
alter table public.app_notifications add column if not exists key_events      text[] not null default '{add_to_cart,order}';
alter table public.app_notifications add column if not exists analytics_label text;

-- The status list gains 'scheduled' and 'cancelled'. 0056 made the check
-- inline, so it is found by what it says rather than by a guessed name.
do $$
declare c record;
begin
  for c in
    select conname from pg_constraint
     where conrelid = 'public.app_notifications'::regclass and contype = 'c'
       and pg_get_constraintdef(oid) like '%status%' and pg_get_constraintdef(oid) like '%sending%'
  loop
    execute format('alter table public.app_notifications drop constraint %I', c.conname);
  end loop;
end $$;
alter table public.app_notifications add constraint app_notifications_status_check
  check (status in ('draft', 'scheduled', 'sending', 'sent', 'failed', 'cancelled'));

do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'app_notifications_scheduled_has_time') then
    alter table public.app_notifications
      add constraint app_notifications_scheduled_has_time check (status <> 'scheduled' or scheduled_at is not null);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'app_notifications_label_shape') then
    alter table public.app_notifications
      add constraint app_notifications_label_shape check (analytics_label is null or analytics_label ~ '^[A-Za-z0-9._~%-]{1,50}$');
  end if;
end $$;

create index if not exists app_notifications_due_idx
  on public.app_notifications (scheduled_at) where status = 'scheduled';

-- The due messages, each handed to exactly one sender: a second tick, or a
-- second server, skips what the first one already took.
create or replace function public.app_notifications_claim_due(p_limit int default 10)
returns setof uuid
language sql
security definer
set search_path = public
as $fn$
  update public.app_notifications n
     set status = 'sending'
   where n.id in (
     select id from public.app_notifications
      where status = 'scheduled' and scheduled_at <= now()
      order by scheduled_at
      limit greatest(1, least(p_limit, 50))
      for update skip locked
   )
  returning n.id;
$fn$;

-- What people did after opening: installs per event, and order value.
create or replace function public.app_notification_key_events(p_ids uuid[], p_hours int default 24)
returns table (notification_id uuid, event text, installs integer, revenue numeric)
language sql
stable
security definer
set search_path = public
as $fn$
  select i.notification_id,
         e.type,
         count(distinct e.visitor_id)::int,
         coalesce(sum(e.value) filter (where e.type = 'order'), 0)
    from public.app_notification_inbox i
    join public.shopper_events e
      on e.visitor_id = i.visitor_id
     and e.created_at >= i.opened_at
     and e.created_at <  i.opened_at + make_interval(hours => greatest(1, least(p_hours, 168)))
   where i.notification_id = any (p_ids)
     and i.opened_at is not null
   group by i.notification_id, e.type;
$fn$;

revoke all on function public.app_notifications_claim_due(int) from public, anon, authenticated;
grant execute on function public.app_notifications_claim_due(int) to service_role;
revoke all on function public.app_notification_key_events(uuid[], int) from public, anon, authenticated;
grant execute on function public.app_notification_key_events(uuid[], int) to service_role;

-- Self-test, inside the transaction and undone by it: a scheduled message in
-- the past is claimed once and only once, and an open followed by an add to
-- cart and an order is counted, with the order's value.
do $$
declare
  n_id uuid;
  claimed int;
  again int;
  r record;
  carts int := 0;
  orders int := 0;
  value numeric := 0;
begin
  insert into public.app_notifications (title, status, scheduled_at, app_id)
  values ('0098 self-test', 'scheduled', now() - interval '1 minute', '__0098_test__')
  returning id into n_id;

  select count(*) into claimed from public.app_notifications_claim_due(50) c where c = n_id;
  select count(*) into again   from public.app_notifications_claim_due(50) c where c = n_id;
  if claimed <> 1 or again <> 0 then
    raise exception '0098: claimed % then % (expected 1 then 0)', claimed, again;
  end if;

  insert into public.app_notification_inbox (notification_id, visitor_id, opened_at)
  values (n_id, '__0098_visitor__', now() - interval '2 hours');
  insert into public.shopper_events (visitor_id, type, value, created_at) values
    ('__0098_visitor__', 'add_to_cart', null, now() - interval '90 minutes'),
    ('__0098_visitor__', 'order', 450, now() - interval '1 hour'),
    ('__0098_visitor__', 'order', 999, now() - interval '3 hours');  -- before the open: not counted

  for r in select * from public.app_notification_key_events(array[n_id], 24) loop
    if r.event = 'add_to_cart' then carts := r.installs; end if;
    if r.event = 'order' then orders := r.installs; value := r.revenue; end if;
  end loop;
  if carts <> 1 or orders <> 1 or value <> 450 then
    raise exception '0098: key events counted carts=% orders=% value=% (expected 1, 1, 450)', carts, orders, value;
  end if;

  delete from public.shopper_events where visitor_id = '__0098_visitor__';
  delete from public.app_notifications where id = n_id;
  raise notice '0098: scheduling claims once, key events count after the open';
end $$;

commit;

-- PostgREST learns the new columns and functions now, not on its next restart.
notify pgrst, 'reload schema';
