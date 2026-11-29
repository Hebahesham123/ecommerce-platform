-- =============================================================================
-- Refunds and payments: recorded once, audited in the same transaction.
--
-- ⚠️ This changes the database. Take a backup first.
--
-- order_record_payment already locked the order and refused a refund larger
-- than what had been collected. Two things were missing.
--
-- 1. A DOUBLE CLICK REFUNDED TWICE. Nothing tied a request to the row it
--    created, so the second press was simply a second, equally valid refund.
--    The caller now sends a token it generated once; a repeat with the same
--    token returns the first result and inserts nothing. Idempotency belongs
--    here rather than in a disabled button, because the retry that matters is
--    the one the browser makes by itself.
--
-- 2. NO AUDIT. Recording a payment, marking paid and refunding are three of
--    the ten dangerous actions. The row is written inside this function so a
--    failure to record it rolls the money back with it.
--
-- Paymob is not integrated: a refund here records that money went back by
-- cash or transfer. It moves nothing by itself, which is exactly why it needs
-- to be hard to do twice by accident.
--
-- The six-argument version is dropped rather than left beside this one. Two
-- overloads would let an older caller reach the version with no token and no
-- audit, which is the one failure this migration exists to remove.
-- =============================================================================

alter table public.order_payments
  add column if not exists idempotency_key text;

comment on column public.order_payments.idempotency_key is
  'Set by the caller, once per intent. A repeat with the same key is the same refund, not another one.';

-- Partial, so the rows recorded before this migration (all null) do not clash.
create unique index if not exists order_payments_idem_idx
  on public.order_payments (order_id, idempotency_key)
  where idempotency_key is not null;

drop function if exists public.order_record_payment(text, text, numeric, text, text, text);

create or replace function public.order_record_payment(
  p_order_number text,
  p_kind         text,
  p_amount       numeric,
  p_method       text default 'cash',
  p_reference    text default null,
  p_note         text default null,
  p_token        text default null,
  p_actor        text default null
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_order     public.store_orders%rowtype;
  v_net       numeric(12,2);
  v_before    numeric(12,2);
  v_existing  uuid;
begin
  -- The lock is what makes the checks below mean anything: two refunds
  -- arriving together would otherwise both read the same balance and both
  -- pass.
  select * into v_order from public.store_orders where order_number = p_order_number for update;
  if not found then raise exception 'order_not_found'; end if;
  if p_kind not in ('payment','refund') then raise exception 'invalid_kind'; end if;

  -- Already done. Return what it did, rather than doing it again.
  if nullif(btrim(coalesce(p_token, '')), '') is not null then
    select id into v_existing
      from public.order_payments
     where order_id = v_order.id and idempotency_key = btrim(p_token);
    if found then
      select amount_paid, payment_status into v_net, v_order.payment_status
        from public.store_orders where id = v_order.id;
      return jsonb_build_object(
        'ok', true,
        'amount_paid', v_net,
        'balance', greatest(v_order.total - v_net, 0),
        'payment_status', v_order.payment_status,
        'repeated', true
      );
    end if;
  end if;

  if p_amount is null or p_amount <= 0 then raise exception 'invalid_amount'; end if;

  select greatest(
    coalesce(sum(amount) filter (where kind='payment'),0) - coalesce(sum(amount) filter (where kind='refund'),0), 0)
    into v_before from public.order_payments where order_id = v_order.id;

  if p_kind = 'refund' and p_amount > v_before then
    raise exception 'refund_exceeds_paid';
  end if;

  insert into public.order_payments
    (order_id, order_number, kind, amount, method, reference, note, idempotency_key)
  values
    (v_order.id, p_order_number, p_kind, round(p_amount, 2),
     coalesce(nullif(p_method,''),'cash'), p_reference, p_note,
     nullif(btrim(coalesce(p_token, '')), ''));

  perform public.order_recompute_payment(v_order.id);

  select amount_paid, payment_status into v_net, v_order.payment_status
    from public.store_orders where id = v_order.id;

  -- In the same transaction as the money, so one cannot exist without the
  -- other. The reason is kept in the clear: it is about the order, not the
  -- person, and it is the thing anyone asking "why" needs.
  insert into admin_audit (actor, action, subject, summary, before_data, after_data, meta)
  values (
    nullif(btrim(coalesce(p_actor, '')), ''),
    case when p_kind = 'refund' then 'order.refund' else 'order.payment' end,
    p_order_number,
    format('%s %s by %s%s', initcap(p_kind), round(p_amount, 2),
           coalesce(nullif(p_method,''),'cash'),
           case when coalesce(btrim(p_note), '') <> '' then ' · ' || btrim(p_note) else '' end),
    jsonb_build_object('collected', v_before),
    jsonb_build_object('collected', greatest(v_net, 0), 'payment_status', v_order.payment_status),
    jsonb_build_object('amount', round(p_amount, 2), 'method', coalesce(nullif(p_method,''),'cash'),
                       'reason', nullif(btrim(coalesce(p_note, '')), ''), 'reference', p_reference)
  );

  return jsonb_build_object(
    'ok', true,
    'amount_paid', v_net,
    'balance', greatest(v_order.total - v_net, 0),
    'payment_status', v_order.payment_status,
    'repeated', false
  );
end $$;

revoke all on function public.order_record_payment(text, text, numeric, text, text, text, text, text)
  from public, anon, authenticated;
grant execute on function public.order_record_payment(text, text, numeric, text, text, text, text, text)
  to service_role;

do $$
declare n integer;
begin
  select count(*) into n from pg_proc p join pg_namespace ns on ns.oid = p.pronamespace
   where ns.nspname = 'public' and p.proname = 'order_record_payment';
  if n <> 1 then
    raise exception '0070: expected exactly one order_record_payment, found %', n;
  end if;
end $$;

-- ---- prove it ---------------------------------------------------------------
-- Four cases, on a real order, all rolled back. The payment this starts from
-- is created inside the rollback too, so it works on any order and leaves
-- nothing behind.
do $$
declare
  v_num        text;
  v_id         uuid;
  v_audit_before bigint;
  v_audit_after  bigint;
  ok_refund    boolean := false;
  ok_too_big   boolean := false;
  ok_second    boolean := false;
  ok_double    boolean := false;
  ok_audited   boolean := false;
  v_res        jsonb;
begin
  select order_number, id into v_num, v_id from store_orders order by created_at desc limit 1;
  if v_num is null then
    raise notice '0070: no order to test with — skipping the self-test';
    return;
  end if;

  begin
    -- Start from a clean, known position: 1000 collected.
    delete from order_payments where order_id = v_id;
    perform order_record_payment(v_num, 'payment', 1000, 'cash', null, 'self-test', 'tok-pay', null);
    select count(*) into v_audit_before from admin_audit;

    -- 1. a refund within what was collected
    v_res := order_record_payment(v_num, 'refund', 400, 'cash', null, 'damaged', 'tok-a', 'selftest');
    ok_refund := (v_res->>'ok')::boolean
             and (select coalesce(sum(amount),0) from order_payments
                   where order_id = v_id and kind = 'refund') = 400;

    select count(*) into v_audit_after from admin_audit;
    ok_audited := v_audit_after = v_audit_before + 1;

    -- 2. more than what is left (600 remains)
    begin
      perform order_record_payment(v_num, 'refund', 601, 'cash', null, 'too much', 'tok-b', 'selftest');
    exception when others then
      ok_too_big := sqlerrm like '%refund_exceeds_paid%';
    end;

    -- 3. a second refund that would take the pair past the collected amount
    perform order_record_payment(v_num, 'refund', 500, 'cash', null, 'second', 'tok-c', 'selftest');
    begin
      perform order_record_payment(v_num, 'refund', 200, 'cash', null, 'third', 'tok-d', 'selftest');
    exception when others then
      ok_second := sqlerrm like '%refund_exceeds_paid%';
    end;

    -- 4. the same refund submitted twice
    v_res := order_record_payment(v_num, 'refund', 50, 'cash', null, 'double', 'tok-e', 'selftest');
    v_res := order_record_payment(v_num, 'refund', 50, 'cash', null, 'double', 'tok-e', 'selftest');
    ok_double := (v_res->>'repeated')::boolean
             and (select count(*) from order_payments
                   where order_id = v_id and idempotency_key = 'tok-e') = 1;

    raise exception using errcode = 'P0001', message = '__selftest_rollback__';
  exception when others then
    if sqlerrm <> '__selftest_rollback__' then raise; end if;
  end;

  if not ok_refund  then raise exception '0070 self-test FAILED: a refund within the collected amount did not record'; end if;
  if not ok_audited then raise exception '0070 self-test FAILED: the refund wrote no audit row (or more than one)'; end if;
  if not ok_too_big then raise exception '0070 self-test FAILED: a refund larger than the balance was allowed'; end if;
  if not ok_second  then raise exception '0070 self-test FAILED: two refunds were allowed to exceed the collected amount'; end if;
  if not ok_double  then raise exception '0070 self-test FAILED: the same refund was recorded twice'; end if;

  raise notice '0070 self-test: refunds cap at what was collected, cannot double, and each writes one audit row';
end $$;

notify pgrst, 'reload schema';
