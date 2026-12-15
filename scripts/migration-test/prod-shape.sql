-- =============================================================================
-- Constraints the server's database has that no migration creates.
--
-- Run after the migrations, by the local test database (local-db/setup.sh)
-- and by test:migration, so code that only works without them fails here too
-- and not first in production.
--
-- store_settings: the server allows exactly one row, id = 'default'
-- (check constraint "single_row"). Features that saved a row of their own
-- worked locally and failed live with
--   new row for relation "store_settings" violates check constraint "single_row".
-- Settings of their own are keys of the default row's data
-- (src/lib/store-settings-keys.ts).
--
-- Safe to run again. On a database that already holds rows of their own
-- (a local one, from before), each is folded into the default row as a key
-- (a key the default row already has wins) and then removed.
-- =============================================================================

do $$
begin
  if to_regclass('public.store_settings') is null then
    return;
  end if;
  if exists (
    select 1 from pg_constraint
    where conrelid = 'public.store_settings'::regclass and conname = 'single_row'
  ) then
    return;
  end if;

  insert into public.store_settings (id) values ('default') on conflict (id) do nothing;

  update public.store_settings d
     set data = coalesce((
           select jsonb_object_agg(o.id, o.data)
             from public.store_settings o
            where o.id <> 'default'
         ), '{}'::jsonb) || d.data
   where d.id = 'default';

  delete from public.store_settings where id <> 'default';

  alter table public.store_settings
    add constraint single_row check (id = 'default');
end $$;
