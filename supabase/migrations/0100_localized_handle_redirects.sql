-- 0100: localized URLs - the old address of a translated handle.
--
-- APPLY ON THE SERVER BEFORE MERGING feat/translate-urls-orders.
-- Additive only: one new table. Without it the storefront works as before;
-- only a translated handle that is later CHANGED has no 301 from its old
-- address (lib/localized-handles-server reads it as empty).
--
-- Translated handles themselves are the hub's "handle" field in the 0096
-- tables (translation_sources / content_translations), like every other
-- translated field. When one changes (or is cleared), its earlier value is kept
-- here, per type and language, and /shop/<lang>/products/<old> answers 301 to
-- the item's current address in that language.
--
-- 0073's product_handle_redirects is not reused: it has one handle space for
-- the whole store (from_handle is its primary key) and products only, while a
-- translated handle belongs to one type and one language - the same Arabic
-- word may be a product in Arabic and a collection in Arabic. It is still
-- what moves a product's ORIGINAL handle, in every language.

begin;

create table if not exists public.localized_handle_redirects (
  resource_type text not null check (resource_type in ('product', 'collection', 'blog_post')),
  locale        text not null check (locale ~ '^[a-z]{2,3}(-[a-z0-9]{2,8})?$'),
  from_handle   text not null check (length(from_handle) between 1 and 255),
  resource_id   text not null,
  created_at    timestamptz not null default now(),
  primary key (resource_type, locale, from_handle)
);

create index if not exists localized_handle_redirects_resource
  on public.localized_handle_redirects (resource_type, resource_id);

-- ---- server only ------------------------------------------------------------------
alter table public.localized_handle_redirects enable row level security;
revoke all on table public.localized_handle_redirects from public, anon, authenticated;
grant select, insert, update, delete on table public.localized_handle_redirects to service_role;

commit;

-- PostgREST learns the new table now, not on its next restart.
notify pgrst, 'reload schema';
