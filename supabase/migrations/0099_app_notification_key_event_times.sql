-- 0099: key events count every time, not only every person.
--
-- 0098's app_notification_key_events() answered "how many installs did it",
-- so a shopper who added two things to the cart after opening a message
-- showed as 1. The dashboard now shows both: how many times (Firebase's
-- "key events" count) and by how many people. Same window, same rule: only
-- what an install did after it opened the message.
--
-- The returned columns change, so the function is dropped and made again.

begin;

drop function if exists public.app_notification_key_events(uuid[], int);

create function public.app_notification_key_events(p_ids uuid[], p_hours int default 24)
returns table (notification_id uuid, event text, installs integer, times integer, revenue numeric)
language sql
stable
security definer
set search_path = public
as $fn$
  select i.notification_id,
         e.type,
         count(distinct e.visitor_id)::int,
         count(*)::int,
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

revoke all on function public.app_notification_key_events(uuid[], int) from public, anon, authenticated;
grant execute on function public.app_notification_key_events(uuid[], int) to service_role;

-- Self-test, undone by the transaction: one install, two adds to cart after
-- the open and one before it, counts 1 person and 2 times.
do $$
declare
  n_id uuid;
  r record;
  people int := 0;
  n_times int := 0;
begin
  insert into public.app_notifications (title, status, app_id)
  values ('0099 self-test', 'sent', '__0099_test__')
  returning id into n_id;
  insert into public.app_notification_inbox (notification_id, visitor_id, opened_at)
  values (n_id, '__0099_visitor__', now() - interval '2 hours');
  insert into public.shopper_events (visitor_id, type, created_at) values
    ('__0099_visitor__', 'add_to_cart', now() - interval '90 minutes'),
    ('__0099_visitor__', 'add_to_cart', now() - interval '80 minutes'),
    ('__0099_visitor__', 'add_to_cart', now() - interval '3 hours');
  for r in select * from public.app_notification_key_events(array[n_id], 24) loop
    if r.event = 'add_to_cart' then people := r.installs; n_times := r.times; end if;
  end loop;
  if people <> 1 or n_times <> 2 then
    raise exception '0099: counted % people, % times (expected 1, 2)', people, n_times;
  end if;
  delete from public.shopper_events where visitor_id = '__0099_visitor__';
  delete from public.app_notifications where id = n_id;
  raise notice '0099: key events count people and times';
end $$;

commit;

notify pgrst, 'reload schema';
