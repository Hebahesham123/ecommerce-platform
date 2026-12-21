-- 0102: pages the merchant writes -- About, Contact, FAQ.
--
-- Every Shopify theme links to /pages/<handle> from its footer and its menus.
-- This platform had no such route and no table behind one, so an uploaded theme
-- answered those links with the 404 template. The links were correct; there was
-- nothing to serve.
--
-- POLICIES ARE NOT THIS. Settings > Policies (b3b2123) owns the five policy
-- documents, stores them in store_settings data.policies, translates them in
-- Translate & Adapt, and serves /policies/<handle> from theme-render-service.
-- This table deliberately cannot take that route: store_pages has no "kind"
-- column, parsePagePath accepts only /pages/..., and a second source for the
-- same URL would shadow the one the merchant actually edits.
--
-- Only three paths existed before this and none of them is content: /reviews,
-- /requests and /happy-customers are widgets the handler builds. Those stay
-- exactly as they are -- store_pages cannot take one of their handles, because
-- a page saved there would never be reached (the handler answers long before
-- any lookup) and a row that silently never appears is worse than a refusal.
--
-- Nothing is seeded. The dashboard offers the usual handles as one-click
-- starting points instead, with no body: the address is what the theme needs,
-- the words are the merchant's.

begin;

create table if not exists public.store_pages (
  id uuid primary key default gen_random_uuid(),
  handle text not null,
  title text not null,
  body text not null default '',
  published boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- One page per handle: the handle IS the address, /pages/<handle>.
create unique index if not exists store_pages_handle_idx
  on public.store_pages (handle);

-- Reading the storefront is "the published ones, by handle" on every request.
create index if not exists store_pages_published_idx
  on public.store_pages (published, handle);

-- set_updated_at() is the shared trigger function from 0003.
drop trigger if exists store_pages_touch on public.store_pages;
create trigger store_pages_touch
  before update on public.store_pages
  for each row execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- Who can read it
--
-- The storefront reads this server-side with the service key, and the
-- dashboard goes through requireAdmin, so nothing needs it through PostgREST
-- as anon or authenticated. RLS on with no policies is the lock that LASTS: a
-- revoke does not survive infra/server/sql/02-after-restore.sql, which grants
-- all on all tables to service_role, nor a dump restored --no-privileges. RLS
-- is schema, so it comes back with the table.
alter table public.store_pages enable row level security;

revoke all on table public.store_pages from public, anon, authenticated;
grant select, insert, update, delete on table public.store_pages to service_role;

-- ---------------------------------------------------------------------------
-- Self-test
--
-- Runs as the owner, for whom RLS and grants do not apply, so this checks the
-- SHAPE only. scripts/migration-test/0102/after.sql checks the lock, as the
-- roles the app actually connects as.
do $test$
declare
  v_id uuid;
  n int;
  v_touched timestamptz;
  v_before timestamptz;
begin
  insert into public.store_pages (handle, title, body)
    values ('about', 'About us', '<p>Hello</p>')
    returning id into v_id;

  -- Same handle twice: one address, one page.
  begin
    insert into public.store_pages (handle, title)
      values ('about', 'Second about');
    raise exception '__0102_fail__ two pages share /pages/about';
  exception
    when unique_violation then null;
  end;

  -- No kind column: policies live in Settings > Policies, not here. If one is
  -- ever added back, this fails and whoever adds it has to answer for the two
  -- sources /policies/<handle> would then have.
  select count(*) into n
    from information_schema.columns
   where table_schema = 'public' and table_name = 'store_pages' and column_name = 'kind';
  if n <> 0 then
    raise exception '__0102_fail__ store_pages has a kind column; /policies is Settings > Policies';
  end if;

  -- Defaults: a new page is published, so writing one makes it appear.
  select count(*) into n
    from public.store_pages where id = v_id and published;
  if n <> 1 then
    raise exception '__0102_fail__ a new page is not published by default';
  end if;

  -- updated_at moves on its own, which is what the storefront cache keys on.
  -- Proved by the trigger overwriting a stale value, not by the clock moving:
  -- this file runs as one transaction (psql -1), where now() never changes,
  -- so "later than before" can never be observed in here.
  v_before := timestamptz '2000-01-01 00:00:00+00';
  update public.store_pages
     set title = 'About us, again', updated_at = v_before
   where id = v_id;
  select updated_at into v_touched from public.store_pages where id = v_id;
  if v_touched is not distinct from v_before then
    raise exception '__0102_fail__ updated_at did not move on update';
  end if;

  -- RLS is on. This is the half that survives a restore.
  select count(*) into n
    from pg_class c
    join pg_namespace ns on ns.oid = c.relnamespace
   where ns.nspname = 'public' and c.relname = 'store_pages' and c.relrowsecurity;
  if n <> 1 then
    raise exception '__0102_fail__ row level security is not enabled';
  end if;

  -- ...and with no policies, so being signed in is not a way in.
  select count(*) into n from pg_policies
   where schemaname = 'public' and tablename = 'store_pages';
  if n <> 0 then
    raise exception '__0102_fail__ store_pages has % polic(ies); it should have none', n;
  end if;

  raise exception '__0102_rollback__';
exception
  when others then
    if sqlerrm = '__0102_rollback__' then
      return;
    end if;
    raise;
end
$test$;

commit;
