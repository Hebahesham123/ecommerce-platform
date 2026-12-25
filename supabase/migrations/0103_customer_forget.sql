-- =============================================================================
-- 0103 · Delete a customer's data on request ("forget me")
--
-- One call, one transaction: either all of it happens or none of it does.
--
--   * Orders, draft orders and return requests are KEPT, because they are the
--     store's sales and accounting record (the money really came in). Only the
--     person is taken out of them: name -> "Deleted customer", phone, address,
--     city and the customer's own note cleared. Staff notes stay.
--   * Requests are kept as a record that the request was made and handled,
--     with the name, contact details and message removed.
--   * Everything else tied to the number is deleted: account, sign-in rows,
--     loyalty, vault, rewards, carts, offers, browsing history, reviews,
--     email log, app devices, live chat messages.
--
-- A fixed list of tables, never "every table with a phone column": couriers,
-- staff_users, locations and courier_requests also have phones, and must
-- never be touched by this. A table a store doesn't have is skipped.
-- =============================================================================

create or replace function public.customer_forget(p_phone text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  d        text;
  v        text[];
  t        text;
  n        integer;
  deleted  integer := 0;
  orders   integer := 0;
  forget_tables text[] := array[
    'store_customers', 'verified_phones', 'otp_codes', 'otp_verifications',
    'loyalty_profiles', 'loyalty_streaks', 'loyalty_streak_history',
    'signature_transactions', 'user_vaults', 'user_vault_events', 'user_rewards',
    'customer_offers', 'discount_claims', 'shopper_carts', 'shopper_events',
    'shopper_visitors', 'store_reviews', 'email_sends', 'app_devices',
    'live_stream_messages'
  ];
begin
  -- Every spelling of the same Egyptian number: +2010…, 2010…, 010….
  d := regexp_replace(coalesce(p_phone, ''), '\D', '', 'g');
  d := regexp_replace(d, '^(0020|20|0)', '');
  if length(d) < 9 or d !~ '[1-9]' then
    raise exception 'invalid_phone' using errcode = 'P0001';
  end if;
  v := array['+20' || d, '20' || d, '0' || d];

  update store_orders
     set customer_name = 'Deleted customer', phone = 'deleted',
         city = null, address = null, note = null, attr_city = null
   where phone = any(v);
  get diagnostics orders = row_count;

  if to_regclass('public.draft_orders') is not null then
    update draft_orders
       set customer_name = 'Deleted customer', phone = null, email = null,
           city = null, address = null, note = null
     where phone = any(v);
  end if;

  if to_regclass('public.store_requests') is not null then
    update store_requests
       set name = 'Deleted customer', email = null, phone = null, session_phone = null,
           message = '[deleted at the customer''s request]'
     where phone = any(v) or session_phone = any(v);
  end if;

  if to_regclass('public.return_requests') is not null then
    execute 'update return_requests set phone = ''deleted'' where phone = any($1)' using v;
  end if;

  foreach t in array forget_tables loop
    if to_regclass('public.' || t) is not null then
      execute format('delete from public.%I where phone = any($1)', t) using v;
      get diagnostics n = row_count;
      deleted := deleted + n;
    end if;
  end loop;

  if to_regclass('public.rate_limits') is not null then
    delete from rate_limits where key like '%' || d || '%';
  end if;

  return jsonb_build_object('orders_anonymised', orders, 'rows_deleted', deleted);
end $$;

-- Dashboard only (the server's service key), never the public API.
revoke all on function public.customer_forget(text) from public;
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on function public.customer_forget(text) from anon';
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    execute 'revoke all on function public.customer_forget(text) from authenticated';
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    execute 'grant execute on function public.customer_forget(text) to service_role';
  end if;
end $$;

notify pgrst, 'reload schema';
