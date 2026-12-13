-- =============================================================================
-- 0095 Store languages (Translate & Adapt, phase 1)
-- =============================================================================
-- APPLY ON THE SERVER BEFORE MERGING. Back up first (pg_dump). The app keeps
-- working without this table (it falls back to English default + Arabic), so
-- applying it early is harmless; merging first is harmless too, just without
-- the Languages page.
--
-- Which languages the storefront speaks, one row each:
--
--   code        "en", "ar", "fr", "pt-br" (lower case, ISO 639 + optional region)
--   is_default  exactly one: the language the store is written in
--   published   shoppers can pick it (the theme's language selector lists the
--               published ones); unpublished = being prepared, admin only
--   position    order in the selector
--
-- Seeded as the store already behaves: English default, Arabic published.
-- The default can't be unpublished or deleted; making another language the
-- default demotes the old one (same shape as app_brands in 0094).
--
-- Additive only. Safe to run more than once.
-- =============================================================================

begin;

create table if not exists public.store_locales (
  code        text primary key,
  is_default  boolean not null default false,
  published   boolean not null default false,
  position    integer not null default 0,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'store_locales_code_shape') then
    alter table public.store_locales
      add constraint store_locales_code_shape check (code ~ '^[a-z]{2,3}(-[a-z0-9]{2,8})?$');
  end if;
  if not exists (select 1 from pg_constraint where conname = 'store_locales_default_is_published') then
    alter table public.store_locales
      add constraint store_locales_default_is_published check (not is_default or published);
  end if;
end $$;

-- At most one default, enforced by the index; the trigger below moves it.
create unique index if not exists store_locales_one_default on public.store_locales (is_default) where is_default;

drop trigger if exists store_locales_set_updated_at on public.store_locales;
create trigger store_locales_set_updated_at
  before update on public.store_locales
  for each row execute function public.set_updated_at();

-- Making a language the default demotes the old one.
create or replace function public.store_locales_single_default()
returns trigger language plpgsql as $$
begin
  if new.is_default then
    update public.store_locales set is_default = false
     where code <> new.code and is_default;
  end if;
  return new;
end $$;

drop trigger if exists store_locales_single_default_trg on public.store_locales;
create trigger store_locales_single_default_trg
  before insert or update of is_default on public.store_locales
  for each row when (new.is_default) execute function public.store_locales_single_default();

-- The default language can't be deleted (make another one the default first).
create or replace function public.store_locales_keep_default()
returns trigger language plpgsql as $$
begin
  if old.is_default then
    raise exception 'store_locales: the default language can''t be deleted';
  end if;
  return old;
end $$;

drop trigger if exists store_locales_keep_default_trg on public.store_locales;
create trigger store_locales_keep_default_trg
  before delete on public.store_locales
  for each row execute function public.store_locales_keep_default();

insert into public.store_locales (code, is_default, published, position) values
  ('en', true, true, 0),
  ('ar', false, true, 1)
on conflict (code) do nothing;

-- Reachable by the server (service_role) only, like app_brands.
alter table public.store_locales enable row level security;
revoke all on table public.store_locales from public, anon, authenticated;
grant select, insert, update, delete on table public.store_locales to service_role;
revoke all on function public.store_locales_single_default() from public, anon, authenticated;
revoke all on function public.store_locales_keep_default() from public, anon, authenticated;

commit;

-- PostgREST learns the new tables and columns now, not on its next restart.
notify pgrst, 'reload schema';
