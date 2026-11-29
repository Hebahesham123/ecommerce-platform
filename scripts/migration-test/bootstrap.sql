-- What a Supabase project provides and a bare Postgres does not.
--
-- The migrations were written against Supabase and a few of them touch things
-- that live outside public: the three PostgREST roles, auth.users, and the
-- storage tables buckets/objects. Production is self-hosted Postgres where the
-- restore created the same roles, so the migrations expect them either way.
--
-- These stand-ins exist so migrations 0001..0072 can build the schema a
-- migration under test will actually meet. They are deliberately the smallest
-- thing that satisfies the references, not an imitation of Supabase.

-- ---- the PostgREST roles ----------------------------------------------------
-- Every migration revokes from these, so they have to exist to be revoked
-- from. service_role is the one the app connects as.
do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then
    create role anon nologin noinherit;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then
    create role authenticated nologin noinherit;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then
    create role service_role nologin noinherit bypassrls;
  end if;
end $$;

-- ---- auth -------------------------------------------------------------------
-- 0046 has two columns referencing auth.users(id).
create schema if not exists auth;
create table if not exists auth.users (
  id    uuid primary key default gen_random_uuid(),
  email text
);

-- ---- storage ----------------------------------------------------------------
-- Four migrations register a bucket and put row policies on objects.
create schema if not exists storage;
create table if not exists storage.buckets (
  id               text primary key,
  name             text not null,
  public           boolean not null default false,
  file_size_limit  bigint,
  created_at       timestamptz not null default now()
);
create table if not exists storage.objects (
  id        uuid primary key default gen_random_uuid(),
  bucket_id text references storage.buckets (id),
  name      text,
  owner     uuid,
  metadata  jsonb
);
alter table storage.objects enable row level security;

grant usage on schema auth, storage to anon, authenticated, service_role;
create publication supabase_realtime;
