-- =============================================================================
-- Custom bundles: a product made of other products
-- =============================================================================
-- A bundle is an ordinary product with one variant of its own: its name,
-- picture, price and page on the storefront. This table says what is inside
-- it: which variants, and how many of each.
--
-- The app does the rest (lib/bundles.ts):
--   · the storefront sells it as many times as its scarcest component allows;
--   · at checkout the bundle line is replaced by its components, each with a
--     share of the bundle price, so place_store_order deducts the real stock
--     and fulfillment, returns and cancellations work per item.
--
-- The bundle's own variant is untracked (it has no stock of its own).
--
-- Additive only. Safe to run more than once.
-- =============================================================================

begin;

create table if not exists public.bundle_components (
  id                 uuid primary key default gen_random_uuid(),
  bundle_item_id     uuid not null references public.inventory_items (id) on delete cascade,
  component_item_id  uuid not null references public.inventory_items (id) on delete restrict,
  quantity           integer not null default 1 check (quantity between 1 and 99),
  sort               integer not null default 0,
  created_at         timestamptz not null default now(),
  unique (bundle_item_id, component_item_id),
  check (bundle_item_id <> component_item_id)
);
create index if not exists bundle_components_bundle_idx on public.bundle_components (bundle_item_id);
create index if not exists bundle_components_component_idx on public.bundle_components (component_item_id);

alter table public.bundle_components enable row level security;
grant select, insert, update, delete on table public.bundle_components to service_role;

-- A bundle inside a bundle would have to be expanded twice; keep it flat.
create or replace function public.bundle_components_flat()
returns trigger
language plpgsql
as $$
begin
  if exists (select 1 from public.bundle_components where bundle_item_id = new.component_item_id) then
    raise exception 'bundle_in_bundle' using errcode = 'P0001';
  end if;
  if exists (select 1 from public.bundle_components where component_item_id = new.bundle_item_id) then
    raise exception 'bundle_in_bundle' using errcode = 'P0001';
  end if;
  return new;
end $$;

drop trigger if exists bundle_components_flat on public.bundle_components;
create trigger bundle_components_flat
  before insert or update on public.bundle_components
  for each row execute function public.bundle_components_flat();

notify pgrst, 'reload schema';

commit;
