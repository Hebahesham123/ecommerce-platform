-- =============================================================================
-- Draft order discounts, the way Shopify takes them: an amount OR a percentage.
--
-- ⚠️ This changes the database. Take a backup first.
--
-- 0076 gave a draft one number, discount_amount, typed in EGP. Shopify's
-- "Add discount" on a draft asks first which kind: Amount (EGP) or
-- Percentage (%). A percentage cannot be stored as the EGP it comes to today:
-- add a line and the 10% would still be the old 10%. So the draft now keeps
-- what the merchant typed and what kind it is, and the database derives the
-- EGP from the lines, the same way it already derives the totals:
--
--   discount_type   fixed_amount | percentage
--   discount_value  the EGP amount, or the percent (0-100)
--   discount_amount derived, never typed: the value, or value% of the subtotal
--                   (rounded to the piastre). Completion and every report keep
--                   reading discount_amount, unchanged.
--
-- Code written before this migration only ever sets discount_amount. On a
-- fixed-amount draft that is taken as setting the value, so nothing that ran
-- yesterday stops working. Existing drafts become fixed-amount drafts with
-- the amount they already had.
-- =============================================================================

begin;

alter table public.draft_orders
  add column if not exists discount_type  text          not null default 'fixed_amount',
  add column if not exists discount_value numeric(12,2) not null default 0;

do $$ begin
  alter table public.draft_orders
    add constraint draft_orders_discount_type_check
    check (discount_type in ('fixed_amount', 'percentage'));
exception when duplicate_object then null; end $$;

do $$ begin
  -- A percentage above 100 would be a negative subtotal wearing a disguise.
  alter table public.draft_orders
    add constraint draft_orders_discount_value_check
    check (discount_value >= 0 and (discount_type <> 'percentage' or discount_value <= 100));
exception when duplicate_object then null; end $$;

-- ---- the one rule, in one place ------------------------------------------------
create or replace function public.draft_discount_amount(p_type text, p_value numeric, p_subtotal numeric)
returns numeric language sql immutable as $$
  select case
    when p_type = 'percentage'
      then round(greatest(coalesce(p_subtotal, 0), 0) * least(greatest(coalesce(p_value, 0), 0), 100) / 100, 2)
    else greatest(coalesce(p_value, 0), 0)
  end
$$;

-- The draft's own side. As in 0076: totals are computed, never accepted. Now
-- the discount's EGP is computed too.
create or replace function public.draft_order_recompute()
returns trigger language plpgsql as $$
declare
  v_sub numeric(12,2);
begin
  -- Code from before 0079 sets only the amount; on a fixed draft that IS the value.
  if new.discount_type = 'fixed_amount' then
    if tg_op = 'INSERT' then
      if new.discount_value = 0 and new.discount_amount > 0 then
        new.discount_value := new.discount_amount;
      end if;
    elsif new.discount_amount is distinct from old.discount_amount
      and new.discount_value is not distinct from old.discount_value then
      new.discount_value := new.discount_amount;
    end if;
  end if;

  select coalesce(sum(unit_price * quantity), 0) into v_sub
    from draft_order_items where draft_id = new.id;
  new.subtotal        := v_sub;
  new.discount_amount := public.draft_discount_amount(new.discount_type, new.discount_value, v_sub);
  new.total           := greatest(0, v_sub - new.discount_amount + new.shipping);
  new.updated_at      := now();
  return new;
end $$;

-- The lines' side: a line added, changed or removed moves a percentage
-- discount with it. The update below goes through draft_order_recompute,
-- which does the arithmetic; this only decides whether anything moved.
create or replace function public.draft_order_totals(p_draft_id uuid)
returns void language plpgsql as $$
declare
  v_sub numeric(12,2);
begin
  select coalesce(sum(unit_price * quantity), 0) into v_sub
    from draft_order_items where draft_id = p_draft_id;

  update draft_orders d
     set subtotal        = v_sub,
         discount_amount = public.draft_discount_amount(d.discount_type, d.discount_value, v_sub),
         updated_at      = now()
   where d.id = p_draft_id
     and (d.subtotal, d.discount_amount, d.total) is distinct from
         (v_sub,
          public.draft_discount_amount(d.discount_type, d.discount_value, v_sub),
          greatest(0, v_sub - public.draft_discount_amount(d.discount_type, d.discount_value, v_sub) + d.shipping));
end $$;

-- Existing drafts: the amount they carry was typed as an amount.
update public.draft_orders
   set discount_value = discount_amount
 where discount_type = 'fixed_amount'
   and discount_value = 0
   and discount_amount > 0;

-- ---- prove it, then leave nothing behind ---------------------------------------
do $$
declare
  v_draft    uuid;
  v_amount   numeric;
  v_total    numeric;
  v_type     text;
  v_value    numeric;

  pct_ok      boolean := false;
  follows     boolean := false;
  fixed_ok    boolean := false;
  legacy_ok   boolean := false;
  switch_ok   boolean := false;
  over_100    boolean := false;
  typed_safe  boolean := false;
begin
  begin
    insert into draft_orders (customer_name, phone, channel, shipping, discount_type, discount_value, created_by)
      values ('Discount Tester', '01000000003', 'whatsapp', 50, 'percentage', 10, 'selftest')
      returning id into v_draft;
    insert into draft_order_items (draft_id, product_name, unit_price, quantity)
      values (v_draft, 'ZZ Pct Line', 250, 2);

    -- 1. 10% of 500 is 50; total 500 - 50 + 50
    select discount_amount, total into v_amount, v_total from draft_orders where id = v_draft;
    pct_ok := v_amount = 50 and v_total = 500;

    -- 2. a percentage follows the lines: another 500 makes it 100
    insert into draft_order_items (draft_id, product_name, unit_price, quantity)
      values (v_draft, 'ZZ Pct Line 2', 500, 1);
    select discount_amount, total into v_amount, v_total from draft_orders where id = v_draft;
    follows := v_amount = 100 and v_total = 950;

    -- 3. an amount stays an amount whatever the lines do
    update draft_orders set discount_type = 'fixed_amount', discount_value = 75 where id = v_draft;
    insert into draft_order_items (draft_id, product_name, unit_price, quantity)
      values (v_draft, 'ZZ Pct Line 3', 100, 1);
    select discount_amount, total into v_amount, v_total from draft_orders where id = v_draft;
    fixed_ok := v_amount = 75 and v_total = 1075;   -- 1100 - 75 + 50

    -- 4. code from before 0079 sets discount_amount only, and still works
    update draft_orders set discount_amount = 30 where id = v_draft;
    select discount_amount, discount_value, discount_type into v_amount, v_value, v_type from draft_orders where id = v_draft;
    legacy_ok := v_amount = 30 and v_value = 30 and v_type = 'fixed_amount';

    -- 5. switching back to a percentage recomputes from the subtotal
    update draft_orders set discount_type = 'percentage', discount_value = 20 where id = v_draft;
    select discount_amount into v_amount from draft_orders where id = v_draft;
    switch_ok := v_amount = 220;

    -- 6. more than 100% is refused
    begin
      update draft_orders set discount_value = 150 where id = v_draft;
      over_100 := false;
    exception when check_violation then
      over_100 := true;
    end;

    -- 7. the EGP of a percentage cannot be typed over
    update draft_orders set discount_amount = 1 where id = v_draft;
    select discount_amount into v_amount from draft_orders where id = v_draft;
    typed_safe := v_amount = 220;

    raise exception using errcode = 'P0001', message = '__selftest_rollback__';
  exception when others then
    if sqlerrm <> '__selftest_rollback__' then raise; end if;
  end;

  if not pct_ok     then raise exception '0079 self-test FAILED: 10%% of a 500 draft is not 50'; end if;
  if not follows    then raise exception '0079 self-test FAILED: a percentage discount did not follow the lines'; end if;
  if not fixed_ok   then raise exception '0079 self-test FAILED: a fixed discount moved with the lines'; end if;
  if not legacy_ok  then raise exception '0079 self-test FAILED: setting discount_amount the old way no longer works'; end if;
  if not switch_ok  then raise exception '0079 self-test FAILED: switching to a percentage did not recompute'; end if;
  if not over_100   then raise exception '0079 self-test FAILED: a discount over 100%% was accepted'; end if;
  if not typed_safe then raise exception '0079 self-test FAILED: the EGP of a percentage could be typed over'; end if;

  raise notice '0079 self-test: a percentage is computed from the lines and follows them, an amount stays an amount, the old way of setting an amount still works, over 100%% is refused, and a percentage''s EGP cannot be typed over';
end $$;

notify pgrst, 'reload schema';

commit;
