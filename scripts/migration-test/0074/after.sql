-- 0074's own lock-down, tried rather than read.
--
-- The migration's self-test proves what the money functions DO. This proves
-- who can reach them, which is a different question and the one that needs a
-- live role to answer: a REVOKE that was never written, or written for the
-- wrong signature, looks exactly like a REVOKE that works until somebody
-- tries it as anon.
--
-- Takes effect once 0074 is merged (PR #25); until then the runner only
-- reaches this file when 0074 is the target.

\set ON_ERROR_STOP on

do $$
declare
  t      text;
  n      bigint;
  tables text[] := array['gift_cards', 'gift_card_movements'];
  leaked text[] := '{}';
  closed text[] := '{}';
begin
  -- ---- a visitor cannot read a balance or a ledger -------------------------
  foreach t in array tables loop
    begin
      -- Re-set inside the loop: catching an exception rolls back to the
      -- implicit savepoint, and SET LOCAL is rolled back with it.
      set local role anon;
      execute format('select count(*) from public.%I', t) into n;
      leaked := leaked || t;
    exception when insufficient_privilege then
      null;  -- as intended
    end;
  end loop;
  reset role;

  -- ---- and the server can ---------------------------------------------------
  foreach t in array tables loop
    begin
      set local role service_role;
      execute format('select count(*) from public.%I', t) into n;
    exception when others then
      closed := closed || t;
    end;
  end loop;
  reset role;

  if array_length(leaked, 1) > 0 then
    raise exception 'anon can read gift card data: %', array_to_string(leaked, ', ');
  end if;
  if array_length(closed, 1) > 0 then
    raise exception 'service_role cannot read: % - gift cards would be unusable',
      array_to_string(closed, ', ');
  end if;

  raise notice '0074: anon is locked out of both tables, service_role can read both';
end $$;

-- ---- nobody but the server may move money ------------------------------------
-- Every one of these is SECURITY DEFINER, which means it runs as its owner
-- whoever calls it. A missing REVOKE on one of them is a stranger able to
-- issue themselves a gift card.
do $$
declare
  fn     text;
  names  text[] := array['gift_card_issue', 'gift_card_redeem',
                         'gift_card_refund_for_order', 'gift_card_settle_overpayment',
                         'gift_card_adjust', 'gift_card_replace',
                         'gift_card_settle_overpayment_trg'];
  open_to_anon text[] := '{}';
  missing      text[] := '{}';
  v_count      integer;
begin
  foreach fn in array names loop
    select count(*) into v_count
      from pg_proc p join pg_namespace ns on ns.oid = p.pronamespace
     where ns.nspname = 'public' and p.proname = fn;
    if v_count = 0 then
      missing := missing || fn;
      continue;
    end if;

    -- Checked per overload, because a REVOKE names a signature and a second
    -- overload would quietly keep the default grant to PUBLIC.
    select count(*) into v_count
      from pg_proc p join pg_namespace ns on ns.oid = p.pronamespace
     where ns.nspname = 'public' and p.proname = fn
       and (has_function_privilege('anon', p.oid, 'execute')
         or has_function_privilege('authenticated', p.oid, 'execute'));
    if v_count > 0 then open_to_anon := open_to_anon || fn; end if;
  end loop;

  if array_length(missing, 1) > 0 then
    raise exception '0074 did not create: %', array_to_string(missing, ', ');
  end if;
  if array_length(open_to_anon, 1) > 0 then
    raise exception 'anon or authenticated can execute: %', array_to_string(open_to_anon, ', ');
  end if;

  raise notice '0074: all seven functions exist and none is callable by anon or authenticated';
end $$;

-- ---- the ledger really is append-only ----------------------------------------
-- The self-test proves the trigger refuses an UPDATE as the owner. This proves
-- it also refuses the role the application actually connects as, which is
-- BYPASSRLS and could otherwise be assumed to be exempt.
do $$
declare
  v_card uuid;
  v_ok   boolean := false;
begin
  begin
    insert into gift_cards (code_hash, code_last4, initial_balance)
    values (repeat('f', 64), 'FFFF', 100) returning id into v_card;
    insert into gift_card_movements (card_id, kind, amount, idempotency_key)
    values (v_card, 'issue', 100, 'issue');

    set local role service_role;
    begin
      update gift_card_movements set amount = 999 where card_id = v_card;
      v_ok := false;
    exception when others then
      v_ok := sqlerrm like '%append-only%';
    end;
    reset role;

    raise exception using errcode = 'P0001', message = '__after_rollback__';
  exception when others then
    if sqlerrm <> '__after_rollback__' then raise; end if;
  end;

  if not v_ok then
    raise exception 'the ledger can be rewritten by service_role';
  end if;
  raise notice '0074: the ledger refuses to be rewritten, even by the role the app uses';
end $$;
