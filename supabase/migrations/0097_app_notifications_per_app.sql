-- =============================================================================
-- 0097 App notifications, one app at a time
-- =============================================================================
-- APPLY ON THE SERVER BEFORE MERGING. Back up first.
--
-- Since 0094 one store can have several apps (BeautyBar, Montre, ...), but the
-- phones and the messages of 0056 belonged to no app in particular: "send to
-- everyone" from BeautyBar would have popped up on Montre's customers' phones
-- too. Now each belongs to one:
--
--   app_devices.app_id        the app this install is: what it sends as
--                             x-app-id when it registers (resolved against
--                             app_brands; anything unknown, including a build
--                             that sends nothing, is the default app).
--   app_notifications.app_id  the app the message was written for. Only that
--                             app's installs get it, in the bell and as a
--                             pop-up; the dashboard shows each app its own.
--
-- 'default' is the id of the store's first app (0094 gives it that id), so
-- every row that existed before belongs to it, as it always did.
--
-- No foreign key to app_brands: a store that has not run 0094 still has the one
-- app called 'default', and a message keeps its history after an app is gone.
--
-- Additive only. Safe to run more than once.
-- =============================================================================

begin;

alter table public.app_devices add column if not exists app_id text not null default 'default';
create index if not exists app_devices_app_idx on public.app_devices (app_id);

alter table public.app_notifications add column if not exists app_id text not null default 'default';
create index if not exists app_notifications_app_idx on public.app_notifications (app_id, created_at desc);

-- Self-test: both columns exist, are filled for every row, and default to the first app.
do $$
declare n int;
begin
  select count(*) into n from information_schema.columns
   where table_schema = 'public' and column_name = 'app_id'
     and table_name in ('app_devices', 'app_notifications')
     and is_nullable = 'NO' and column_default like '%default%';
  if n <> 2 then
    raise exception '0097: expected app_id on app_devices and app_notifications, found %', n;
  end if;
  raise notice '0097: phones and messages now belong to one app each';
end $$;

commit;

-- PostgREST learns the new columns now, not on its next restart.
notify pgrst, 'reload schema';
