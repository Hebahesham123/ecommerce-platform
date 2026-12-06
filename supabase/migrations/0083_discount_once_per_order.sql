-- Shopify's "Only apply discount once per order" for an amount-off-products discount.
--
-- ⚠️ This changes the database. Take a backup first.
--
-- A fixed amount off products comes off EACH eligible item in Shopify unless this
-- is ticked, in which case it comes off the eligible items once. Off by default, as
-- in Shopify. No existing discount is an amount-off-products one, so no total
-- changes; additive only.

begin;

alter table public.discounts
  add column if not exists applies_once_per_order boolean not null default false;

commit;
