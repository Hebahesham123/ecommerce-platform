-- =============================================================================
-- A customer gets in touch about an archived order → the order comes back.
--
-- ⚠️ This changes the database. Take a backup first.
--
-- An archived order is one nobody is expected to look at again. The moment
-- the customer writes about it that stops being true, and an answer sitting
-- in a list nobody opens is the same as no answer.
--
-- TWO SOURCES, TWO LEVELS OF TRUST
--
-- return_requests.order_id is a foreign key — the shopper picked the order
-- from their own account, so there is nothing to verify.
--
-- store_requests.order_number is free text the shopper types, and the form
-- is open to anyone. Matching on it alone would let a typo reopen a
-- stranger's order and let a bored visitor reopen the lot. So the phone must
-- match too: whoever is writing has to already know both the order number
-- and the number it was placed with.
--
-- Phones are compared on their last nine digits, because the same number is
-- stored as +201064114932 and typed as 01064114932, and the country code is
-- the part that differs. Nine rather than ten: it is still a billion to one,
-- and it survives a subscriber number written with a leading zero.
-- =============================================================================

-- Digits only, last n, for comparing a typed phone with a stored one.
create or replace function public.phone_tail(p_phone text, p_len integer default 9)
returns text
language sql
immutable
as $$
  select case
    when length(regexp_replace(coalesce(p_phone, ''), '\D', '', 'g')) < p_len then null
    else right(regexp_replace(coalesce(p_phone, ''), '\D', '', 'g'), p_len)
  end
$$;

-- Not SECURITY DEFINER, so 0064 has nothing to close — but it is still a new
-- name on the public API, and nothing outside the database needs to call it.
revoke all on function public.phone_tail(text, integer) from public, anon, authenticated;
grant execute on function public.phone_tail(text, integer) to service_role;


-- Bring one order back, and say why. Never raises: a customer submitting a
-- request must not see an error because of archive bookkeeping.
create or replace function public.order_reopen(p_order_id uuid, p_why text)
returns void
language plpgsql
as $$
begin
  if p_order_id is null then
    return;
  end if;
  update store_orders set archived_at = null
   where id = p_order_id and archived_at is not null;
  if found then
    begin
      insert into order_events (order_id, actor, type, message)
      values (p_order_id, 'system', 'unarchived', p_why);
    exception when others then
      null;
    end;
  end if;
exception when others then
  null;
end $$;

revoke all on function public.order_reopen(uuid, text) from public, anon, authenticated;
grant execute on function public.order_reopen(uuid, text) to service_role;


-- ---- a return or exchange ---------------------------------------------------
create or replace function public.reopen_order_on_return_request()
returns trigger
language plpgsql
as $$
begin
  perform order_reopen(new.order_id, 'Reopened — the customer opened a return or exchange');
  return new;
end $$;

drop trigger if exists reopen_order_on_return_request_trg on public.return_requests;
create trigger reopen_order_on_return_request_trg
  after insert on public.return_requests
  for each row execute function public.reopen_order_on_return_request();


-- ---- a support request ------------------------------------------------------
create or replace function public.reopen_order_on_store_request()
returns trigger
language plpgsql
as $$
declare
  v_order uuid;
  v_tail  text;
begin
  if coalesce(btrim(new.order_number), '') = '' then
    return new;
  end if;

  -- Either the phone they are signed in with or the one they typed.
  v_tail := coalesce(phone_tail(new.session_phone), phone_tail(new.phone));
  if v_tail is null then
    return new;              -- no usable phone: not enough to act on
  end if;

  select id into v_order
    from store_orders
   where order_number = btrim(new.order_number)
     and phone_tail(phone) = v_tail
   limit 1;

  perform order_reopen(v_order, 'Reopened — the customer sent a request about this order');
  return new;
end $$;

drop trigger if exists reopen_order_on_store_request_trg on public.store_requests;
create trigger reopen_order_on_store_request_trg
  after insert on public.store_requests
  for each row execute function public.reopen_order_on_store_request();


-- ---- prove it ---------------------------------------------------------------
-- Rolled back; the order and both request tables are left exactly as found.
do $$
declare
  v_id       uuid;
  v_num      text;
  v_phone    text;
  reopened   boolean := false;
  ignored    boolean := false;
  by_return  boolean := false;
begin
  select id, order_number, phone into v_id, v_num, v_phone
    from store_orders where phone is not null and length(regexp_replace(phone, '\D', '', 'g')) >= 9
    limit 1;
  if v_id is null then
    raise notice '0068: no order with a usable phone — skipping the self-test';
    return;
  end if;

  begin
    -- 1. the right customer, about the right order
    update store_orders set archived_at = now() where id = v_id;
    insert into store_requests (reference, name, message, phone, order_number)
    values ('__selftest_a__', 'test', 'test', v_phone, v_num);
    select archived_at is null into reopened from store_orders where id = v_id;

    -- 2. the right order number, somebody else's phone
    update store_orders set archived_at = now() where id = v_id;
    insert into store_requests (reference, name, message, phone, order_number)
    values ('__selftest_b__', 'test', 'test', '+209999999999', v_num);
    select archived_at is not null into ignored from store_orders where id = v_id;

    -- 3. a return request, which is linked by id and needs no phone
    update store_orders set archived_at = now() where id = v_id;
    -- order_created_at and window_expires_at are NOT NULL with no default.
    insert into return_requests
      (reference, kind, order_id, order_number, phone, order_created_at, window_expires_at)
    values
      ('__selftest_c__', 'return', v_id, v_num, v_phone, now(), now() + interval '14 days');
    select archived_at is null into by_return from store_orders where id = v_id;

    raise exception using errcode = 'P0001', message = '__selftest_rollback__';
  exception when others then
    if sqlerrm <> '__selftest_rollback__' then raise; end if;
  end;

  if not reopened then
    raise exception '0068 self-test FAILED: a request from the customer did not reopen the order';
  end if;
  if not ignored then
    raise exception '0068 self-test FAILED: a request with the WRONG phone reopened the order';
  end if;
  if not by_return then
    raise exception '0068 self-test FAILED: a return request did not reopen the order';
  end if;

  raise notice '0068 self-test: reopens for the customer, ignores a mismatched phone, reopens on returns';
end $$;

notify pgrst, 'reload schema';
