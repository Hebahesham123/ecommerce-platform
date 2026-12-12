-- =============================================================================
-- More than one app, and more than one theme in each
-- =============================================================================
-- 0023 said it out loud: "One row, like meta_connection. A store has one app."
-- That has stopped being true twice over. A second brand needs its own app —
-- its own name, logo, colours and its own listing in the stores — and one
-- brand needs more than one theme, so a Ramadan look can be built and looked
-- at without the phones already out there changing.
--
-- So the app side gets the shape the website side has had since 0003:
--
--   app_brands                one app's identity.   One is_default.
--     └── app_theme           one look inside it.   One is_live per brand.
--
-- A brand deliberately holds identity only — the dashboard label and the
-- bundle id that Apple and Google know the app by. Every part of the *look*
-- stays in the theme's own settings, where it already is, which is what lets
-- a theme restyle the logo and the name rather than only the colours.
--
-- What is already there keeps working. The single `'default'` row becomes the
-- live theme of a brand called after the shop, so a store that upgrades sees
-- exactly the app it had, now with somewhere to put the second one.
--
-- Additive only. Safe to run more than once.
-- =============================================================================

begin;

create extension if not exists "pgcrypto";

-- ---- the apps -------------------------------------------------------------
create table if not exists public.app_brands (
  id          text primary key default gen_random_uuid()::text,
  name        text not null,
  -- com.something.app. Null means "work it out from the theme's store name",
  -- which is what the generator did before there was anywhere to keep it.
  -- Once an app is published this can never change, so it is worth storing
  -- rather than deriving from a name the merchant is still free to edit.
  bundle_id   text,
  is_default  boolean not null default false,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

create index if not exists app_brands_default_idx on public.app_brands (is_default);

drop trigger if exists app_brands_set_updated_at on public.app_brands;
create trigger app_brands_set_updated_at
  before update on public.app_brands
  for each row execute function public.set_updated_at();

-- One default app, the same way one theme is current (0003).
create or replace function public.app_brands_single_default()
returns trigger language plpgsql as $$
begin
  if new.is_default then
    update public.app_brands set is_default = false
    where id <> new.id and is_default;
  end if;
  return new;
end $$;

drop trigger if exists app_brands_single_default_trg on public.app_brands;
create trigger app_brands_single_default_trg
  before insert or update of is_default on public.app_brands
  for each row when (new.is_default) execute function public.app_brands_single_default();

-- ---- a theme belongs to an app, and may be a draft ------------------------
alter table public.app_theme add column if not exists app_id     text;
alter table public.app_theme add column if not exists name       text;
alter table public.app_theme add column if not exists is_live    boolean not null default false;
alter table public.app_theme add column if not exists created_at timestamptz not null default now();

-- 0023 gave this column the default `'default'`, which is right for exactly
-- one row and a primary-key collision for the second. New themes get an id of
-- their own; the row already called 'default' keeps its name.
alter table public.app_theme alter column id set default gen_random_uuid()::text;

-- ---- the first app is the one the store already has -----------------------
insert into public.app_brands (id, name, is_default)
values (
  'default',
  coalesce(
    nullif(trim(coalesce(
      (select settings->>'storeName' from public.app_theme where id = 'default'),
      (select settings->>'storeName' from public.app_theme order by id limit 1)
    )), ''),
    'App'
  ),
  true
)
on conflict (id) do nothing;

update public.app_theme set app_id = 'default' where app_id is null;
update public.app_theme set name = 'Default' where name is null or trim(name) = '';

-- Whatever the store was showing stays what it shows. Oldest-id first only
-- decides it for a store that somehow has several rows already; a store with
-- the one row from 0023 has nothing to decide.
update public.app_theme t set is_live = true
 where t.app_id is not null
   and not exists (select 1 from public.app_theme o where o.app_id = t.app_id and o.is_live)
   and t.id = (select min(x.id) from public.app_theme x where x.app_id = t.app_id);

-- Now that every row has one, it is required.
alter table public.app_theme alter column app_id set not null;

-- Deleting an app takes its themes with it. A theme without an app is not a
-- draft anybody can reach — it is a row that nothing will ever read again.
do $$ begin
  if not exists (
    select 1 from pg_constraint where conname = 'app_theme_app_id_fkey'
  ) then
    alter table public.app_theme
      add constraint app_theme_app_id_fkey foreign key (app_id)
      references public.app_brands (id) on delete cascade;
  end if;
end $$;

create index if not exists app_theme_app_live_idx on public.app_theme (app_id, is_live);

-- One live theme per app. Publishing in one brand must leave the other brand's
-- live theme alone, which is the whole difference from 0003's version.
create or replace function public.app_theme_single_live()
returns trigger language plpgsql as $$
begin
  if new.is_live then
    update public.app_theme set is_live = false
    where id <> new.id and app_id = new.app_id and is_live;
  end if;
  return new;
end $$;

drop trigger if exists app_theme_single_live_trg on public.app_theme;
create trigger app_theme_single_live_trg
  before insert or update of is_live on public.app_theme
  for each row when (new.is_live) execute function public.app_theme_single_live();

-- ---- who can read it ------------------------------------------------------
-- RLS on with no policies, like admin_audit since 0065. The storefront works
-- out which app is asking server-side with the service key, so nothing needs
-- this table through PostgREST, and a bundle id is not the shop's business to
-- hand out. (app_theme's own `app_theme_read ... using (true)` from 0023 is
-- left exactly as it is: nothing reads it with the anon key either, but
-- taking a public read away belongs in its own change.)
-- RLS is the half that lasts. The REVOKE below is worth writing and is not
-- worth relying on: infra/server/sql/02-after-restore.sql runs
-- `grant all on all tables in schema public to service_role` and sets the same
-- as a default privilege, and the dump is restored with --no-privileges, so
-- every REVOKE here is thrown away at the next rebuild. RLS with no policies
-- is part of the schema, so it is restored with the table — and anon and
-- authenticated do not bypass it however generous the grants become.
alter table public.app_brands enable row level security;
revoke all on table public.app_brands from public, anon, authenticated;
grant select, insert, update, delete on table public.app_brands to service_role;

-- The dashboard writes themes with the service key, and now adds and deletes
-- them rather than only upserting the one row. Said out loud because this
-- table has never named a grant before and a store that locks down its
-- default privileges should not lose the ability to add a theme.
grant select, insert, update, delete on table public.app_theme to service_role;

revoke all on function public.app_brands_single_default() from public, anon, authenticated;
revoke all on function public.app_theme_single_live() from public, anon, authenticated;

-- =============================================================================
-- Self-test. Everything it writes is rolled back.
-- =============================================================================
do $$
declare
  brand_a    text;
  brand_b    text;
  theme_a1   text;
  theme_a2   text;
  theme_b1   text;
  live_count integer;
  ok_backfill   boolean := false;
  ok_independent boolean := false;
  ok_one_live    boolean := false;
  ok_other_brand boolean := false;
  ok_cascade     boolean := false;
  ok_kept        boolean := false;
  ok_default     boolean := false;
begin
  -- The store's own row came through as a live theme of the first app.
  select count(*) into live_count
    from public.app_theme where app_id = 'default' and is_live;
  if live_count <> 1 then
    raise exception '0094: the first app has % live themes, expected 1', live_count;
  end if;
  ok_backfill := true;

  insert into public.app_brands (name) values ('Test brand A') returning id into brand_a;
  insert into public.app_brands (name) values ('Test brand B') returning id into brand_b;

  -- 'default' is still the default: adding a brand does not steal the flag.
  select is_default into ok_default from public.app_brands where id = 'default';
  if not coalesce(ok_default, false) then
    raise exception '0094: adding a brand took the default flag off the first app';
  end if;

  insert into public.app_theme (app_id, name, is_live)
    values (brand_a, 'A one', true) returning id into theme_a1;
  insert into public.app_theme (app_id, name, is_live)
    values (brand_a, 'A two', false) returning id into theme_a2;
  insert into public.app_theme (app_id, name, is_live)
    values (brand_b, 'B one', true) returning id into theme_b1;

  -- Two apps, two independent live themes.
  select count(*) into live_count from public.app_theme where is_live
    and app_id in (brand_a, brand_b);
  if live_count <> 2 then
    raise exception '0094: expected one live theme in each of two apps, found %', live_count;
  end if;
  ok_independent := true;

  -- Publishing A's draft unpublishes A's other theme...
  update public.app_theme set is_live = true where id = theme_a2;
  select count(*) into live_count from public.app_theme where app_id = brand_a and is_live;
  if live_count <> 1 then
    raise exception '0094: app A has % live themes after publishing, expected 1', live_count;
  end if;
  if not exists (select 1 from public.app_theme where id = theme_a2 and is_live) then
    raise exception '0094: publishing did not make the theme live';
  end if;
  ok_one_live := true;

  -- ...and leaves B's alone. This is the bug a copy of 0003's trigger would
  -- have: it clears every other row, not every other row of this app.
  if not exists (select 1 from public.app_theme where id = theme_b1 and is_live) then
    raise exception '0094: publishing in one app unpublished another app''s live theme';
  end if;
  if exists (select 1 from public.app_theme where app_id = 'default' and not is_live) then
    raise exception '0094: publishing in a test app unpublished the first app''s theme';
  end if;
  ok_other_brand := true;

  -- Deleting an app takes its themes...
  delete from public.app_brands where id = brand_a;
  if exists (select 1 from public.app_theme where id in (theme_a1, theme_a2)) then
    raise exception '0094: deleting an app left its themes behind';
  end if;
  ok_cascade := true;

  -- ...and nobody else's.
  if not exists (select 1 from public.app_theme where id = theme_b1) then
    raise exception '0094: deleting one app deleted another app''s theme';
  end if;
  if not exists (select 1 from public.app_theme where app_id = 'default') then
    raise exception '0094: deleting a test app deleted the first app''s theme';
  end if;
  ok_kept := true;

  if not (ok_backfill and ok_independent and ok_one_live and ok_other_brand
          and ok_cascade and ok_kept) then
    raise exception '0094: a check did not run';
  end if;

  raise exception '__0094_rollback__';
exception when others then
  if sqlerrm <> '__0094_rollback__' then
    raise;
  end if;
end $$;

commit;
