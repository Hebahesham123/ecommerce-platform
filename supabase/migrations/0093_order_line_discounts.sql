-- =============================================================================
-- A discount on one item of an order
-- =============================================================================
-- Staff can now give a discount on a single line of a placed order, from the
-- order editor: a discount code (checked against that item like at checkout),
-- a percentage, or an amount off each.
--
-- The discount is applied to the line's price, so every total, invoice,
-- return and refund already uses what the customer actually pays for it.
-- These two columns keep what it cost before and what took it down, so the
-- order can show "~~9,999~~ 8,999 · SUMMER10" and the change stays readable.
--
--   original_price   the unit price before the line discount (null: none)
--   discount_label   the code, or "10%", or "−500 EGP each"
--
-- 0092 is left for order-timeline-permanent (order_events_append_only).
-- Additive only. Safe to run more than once.
-- =============================================================================

begin;

alter table public.store_order_items
  add column if not exists original_price numeric(12,2),
  add column if not exists discount_label text;

alter table public.store_order_items drop constraint if exists store_order_items_original_price_check;
alter table public.store_order_items
  add constraint store_order_items_original_price_check
  check (original_price is null or original_price >= 0);

notify pgrst, 'reload schema';

commit;
