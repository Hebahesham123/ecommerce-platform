-- A new store's empty database, before its migrations (platform.sh create).
--   psql -v authenticator_password=... < bootstrap.sql
--
-- The roles and stand-ins the migrations were written against (they began on
-- Supabase): the API-key roles, the "extensions" schema, and empty versions of
-- Supabase's auth / storage / realtime pieces that some migrations touch. The
-- shop never fills them: it has its own login and keeps files in its own store.

create role anon nologin noinherit;
create role authenticated nologin noinherit;
create role service_role nologin noinherit bypassrls;
create role authenticator login noinherit password :'authenticator_password';
grant anon, authenticated, service_role to authenticator;

create schema if not exists extensions;
grant usage on schema extensions to anon, authenticated, service_role;
create extension if not exists pgcrypto with schema extensions;
create extension if not exists "uuid-ossp" with schema extensions;
alter database app set search_path = public, extensions;
set search_path = public, extensions;

create schema if not exists auth;
create table if not exists auth.users (id uuid primary key);
create or replace function auth.uid() returns uuid language sql stable as 'select null::uuid';
create or replace function auth.role() returns text language sql stable as 'select current_user::text';

create schema if not exists storage;
create table if not exists storage.buckets (
  id text primary key, name text, public boolean default false, file_size_limit bigint,
  allowed_mime_types text[], owner uuid, created_at timestamptz default now(), updated_at timestamptz default now()
);
create table if not exists storage.objects (
  id uuid primary key default gen_random_uuid(), bucket_id text, name text, owner uuid, metadata jsonb,
  created_at timestamptz default now(), updated_at timestamptz default now()
);
alter table storage.objects enable row level security;
create or replace function storage.foldername(name text) returns text[] language sql immutable
  as $f$ select string_to_array(name, '/') $f$;

create publication supabase_realtime;

-- Which migrations this store has had (platform.sh migrate keeps it up to date).
create table public.platform_migrations (
  name text primary key,
  applied_at timestamptz not null default now()
);
revoke all on public.platform_migrations from anon, authenticated;
