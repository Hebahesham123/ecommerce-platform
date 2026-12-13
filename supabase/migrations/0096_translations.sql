-- =============================================================================
-- 0096 Translations for everything that isn't a product or a collection
--      (Translate & Adapt, phase 1)
-- =============================================================================
-- APPLY ON THE SERVER BEFORE MERGING. Back up first (pg_dump). Without these
-- tables the storefront renders exactly as before (the theme's own
-- locales/<lang>.json); the translation screen says the migration is missing.
--
-- Products and collections keep their translations in their own jsonb column
-- (0088); this is for the rest. Phase 1 fills only theme locale keys
-- (resource_type 'theme_key'); the same tables take menus, pages, section text
-- and the rest in later phases without another table.
--
--   translation_sources   every translatable string, in the store's default
--                         language, registered by scanning (a theme upload,
--                         publish or file save). Never deleted: a string that
--                         disappears gets removed_at, so its translation comes
--                         back if the string does.
--       resource_type     'theme_key' | later 'theme_setting', 'menu_item', ...
--       resource_id       for theme keys: the theme's LINEAGE (below)
--       field             the key, e.g. "products.product.add_to_cart"
--       source_hash       of source_text. A translation made from another
--                         hash is OUTDATED (computed, never stored).
--
--   content_translations  one per (source, language): the value, the
--                         source_hash it was made from, ai_hash (the value's
--                         hash as the AI wrote it: different now = edited by
--                         hand), status machine | reviewed.
--
--   translation_memory    the same English string is translated once per
--                         language: (locale, source_hash) -> value. Read
--                         before any AI call; the source text is kept and
--                         compared, so a hash collision is a miss, not a
--                         wrong translation.
--
--   translation_glossary  the store's own terms, sent with every AI request.
--
--   themes.lineage        "the same theme" across uploads: a new version of
--                         Dawn keeps Dawn's translations. Set from the theme's
--                         theme_info.theme_name; the merchant can confirm or
--                         change it on the translation screen.
--
-- Additive only. Safe to run more than once.
-- =============================================================================

begin;

create extension if not exists "pgcrypto";

alter table public.themes add column if not exists lineage text;
create index if not exists themes_lineage_idx on public.themes (lineage);

-- ---- what can be translated ---------------------------------------------------
create table if not exists public.translation_sources (
  id             uuid primary key default gen_random_uuid(),
  resource_type  text not null,
  resource_id    text not null default '',
  field          text not null,
  source_text    text not null,
  source_hash    text not null,
  first_seen_at  timestamptz not null default now(),
  last_seen_at   timestamptz not null default now(),
  removed_at     timestamptz
);

do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'translation_sources_key') then
    alter table public.translation_sources
      add constraint translation_sources_key unique (resource_type, resource_id, field);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'translation_sources_type_shape') then
    alter table public.translation_sources
      add constraint translation_sources_type_shape check (resource_type ~ '^[a-z_]+$');
  end if;
end $$;

create index if not exists translation_sources_live_idx
  on public.translation_sources (resource_type, resource_id) where removed_at is null;

-- ---- the translations -----------------------------------------------------------
create table if not exists public.content_translations (
  source_id    uuid not null references public.translation_sources (id) on delete cascade,
  locale       text not null,
  value        text not null,
  source_hash  text not null,
  ai_hash      text,
  status       text not null default 'machine',
  updated_by   text,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  primary key (source_id, locale)
);

do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'content_translations_status') then
    alter table public.content_translations
      add constraint content_translations_status check (status in ('machine', 'reviewed'));
  end if;
end $$;

create index if not exists content_translations_locale_idx on public.content_translations (locale);

drop trigger if exists content_translations_set_updated_at on public.content_translations;
create trigger content_translations_set_updated_at
  before update on public.content_translations
  for each row execute function public.set_updated_at();

-- ---- translation memory ---------------------------------------------------------
create table if not exists public.translation_memory (
  locale       text not null,
  source_hash  text not null,
  source_text  text not null,
  value        text not null,
  origin       text not null default 'ai',
  uses         integer not null default 0,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  primary key (locale, source_hash)
);

do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'translation_memory_origin') then
    alter table public.translation_memory
      add constraint translation_memory_origin check (origin in ('ai', 'human'));
  end if;
end $$;

drop trigger if exists translation_memory_set_updated_at on public.translation_memory;
create trigger translation_memory_set_updated_at
  before update on public.translation_memory
  for each row execute function public.set_updated_at();

-- ---- glossary -----------------------------------------------------------------
create table if not exists public.translation_glossary (
  locale       text not null,
  term         text not null,
  translation  text not null,
  note         text,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  primary key (locale, term)
);

drop trigger if exists translation_glossary_set_updated_at on public.translation_glossary;
create trigger translation_glossary_set_updated_at
  before update on public.translation_glossary
  for each row execute function public.set_updated_at();

-- ---- server only ------------------------------------------------------------------
alter table public.translation_sources  enable row level security;
alter table public.content_translations enable row level security;
alter table public.translation_memory   enable row level security;
alter table public.translation_glossary enable row level security;
revoke all on table public.translation_sources, public.content_translations,
                    public.translation_memory, public.translation_glossary
  from public, anon, authenticated;
grant select, insert, update, delete on table public.translation_sources, public.content_translations,
                    public.translation_memory, public.translation_glossary
  to service_role;

commit;

-- PostgREST learns the new tables and columns now, not on its next restart.
notify pgrst, 'reload schema';
