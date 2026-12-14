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

-- What BeautyBar's database has (it came from Supabase), so the migrations give the
-- same rights here: the public schema is for the API roles only, and everything the
-- migrations create belongs to the server's own key (service_role) unless a
-- migration grants more. Without this the website could reach almost no table.
revoke all on schema public from public;
grant usage on schema public to anon, authenticated, service_role;
alter default privileges for role postgres in schema public grant all on tables to service_role;
alter default privileges for role postgres in schema public grant select, update, usage on sequences to service_role;
alter default privileges for role postgres in schema public revoke execute on functions from public;
alter default privileges for role postgres in schema public grant execute on functions to service_role;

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
