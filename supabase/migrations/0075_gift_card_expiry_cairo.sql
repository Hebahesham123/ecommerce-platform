-- =============================================================================
-- A gift card expiry is the END of a day, in Cairo.
--
-- Found in testing: a card issued on 30 November with an expiry of
-- 3 November was accepted, so it was expired before it was handed over. Two
-- separate faults behind one symptom.
--
--   1. Nothing checked that the date was in the future. The function took a
--      timestamptz and stored whatever it was given.
--
--   2. A date input sends "YYYY-MM-DD", which becomes midnight UTC at the
--      START of that day. A card "expiring on 1 December" therefore died at
--      02:00 Cairo on 1 December - a day early for the customer, and on the
--      wrong side of the date she was told.
--
-- Both are fixed here rather than in the application, because the application
-- is not the only way in: a card can be issued by a script, by hand, or by a
-- future caller that forgets. The function now takes a DATE and does the
-- conversion itself, and the table refuses a card that expires before it was
-- issued.
--
-- Postgres owns the conversion because Postgres owns the timezone database.
-- Egypt observes DST again since 2023, so "end of day in Cairo" is UTC+2 for
-- part of the year and UTC+3 for the rest; computing that in JavaScript means
-- reimplementing a table that is already here and already correct.
-- =============================================================================

begin;

-- ---- a card cannot expire before it existed ----------------------------------
-- NOT VALID on purpose: there is already at least one card on production with
-- an expiry before its creation (the one that started this), and this migration
-- is not the place to decide what its new date should be. New and updated rows
-- are checked from here on; the notice at the end lists the existing ones so
-- they can be dealt with deliberately.
do $$
begin
  if not exists (
    select 1 from pg_constraint
     where conname = 'gift_cards_expiry_after_issue'
       and conrelid = 'public.gift_cards'::regclass
  ) then
    alter table public.gift_cards
      add constraint gift_cards_expiry_after_issue
      check (expires_at is null or expires_at > created_at) not valid;
  end if;
end $$;

-- ---- issuing, with the date read as a Cairo day ------------------------------
-- The signature changes - date, not timestamptz - so the old one goes. Taking a
-- timestamptz was the mistake: it invited the caller to do the timezone
-- arithmetic, and the caller got it wrong.
drop function if exists public.gift_card_issue(text, text, numeric, timestamptz, text, text, text);

create or replace function public.gift_card_issue(
  p_code_hash      text,
  p_code_last4     text,
  p_amount         numeric,
  p_expires_on     date default null,       -- a DAY in Cairo, or null for never
  p_customer_phone text default null,
  p_note           text default null,
  p_actor          text default null
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_id         uuid;
  v_today      date;
  v_expires_at timestamptz;
begin
  if coalesce(btrim(p_code_hash), '') = '' then raise exception 'code_required'; end if;
  if p_amount is null or p_amount <= 0 then raise exception 'amount_must_be_positive'; end if;

  if p_expires_on is not null then
    -- Today in Cairo, not today in UTC: between midnight and 02:00 Cairo those
    -- are different days, and the one the merchant is looking at is Cairo's.
    v_today := (now() at time zone 'Africa/Cairo')::date;

    -- Tomorrow at the earliest. A card expiring at the end of today is worth
    -- almost nothing and is far more likely to be a mistake than an intention.
    if p_expires_on <= v_today then
      raise exception
        'expiry_must_be_after_today: % is not after % in Cairo', p_expires_on, v_today
        using errcode = 'P0001';
    end if;

    -- The END of that day: 23:59:59 Cairo, whatever the offset is that week.
    v_expires_at := ((p_expires_on + 1)::timestamp - interval '1 second')
                      at time zone 'Africa/Cairo';
  end if;

  insert into gift_cards
    (code_hash, code_last4, initial_balance, currency, expires_at, customer_phone, issued_by, note)
  values
    (btrim(p_code_hash), p_code_last4, p_amount, 'EGP', v_expires_at,
     nullif(btrim(coalesce(p_customer_phone, '')), ''), p_actor, p_note)
  returning id into v_id;

  insert into gift_card_movements (card_id, kind, amount, idempotency_key, actor, note)
  values (v_id, 'issue', p_amount, 'issue', p_actor, p_note);

  insert into admin_audit (actor, action, subject, summary, after_data, meta)
  values (p_actor, 'giftcard.issue', v_id::text,
          format('issued gift card ••••%s for %s EGP%s', p_code_last4, p_amount,
                 case when p_expires_on is null then ''
                      else format(', expiring at the end of %s Cairo time', p_expires_on) end),
          jsonb_build_object('amount', p_amount, 'expires_on', p_expires_on,
                             'expires_at', v_expires_at),
          jsonb_build_object('last4', p_code_last4, 'card_id', v_id));

  return jsonb_build_object('card_id', v_id, 'last4', p_code_last4,
                            'remaining', p_amount, 'expires_at', v_expires_at);
end $$;

revoke all on function public.gift_card_issue(text, text, numeric, date, text, text, text)
  from public, anon, authenticated;
grant execute on function public.gift_card_issue(text, text, numeric, date, text, text, text)
  to service_role;

notify pgrst, 'reload schema';

-- =============================================================================
-- Prove it
-- =============================================================================
do $$
declare
  v_res        jsonb;
  v_at         timestamptz;
  v_local      text;
  v_tomorrow   date;
  v_stale      integer;
  end_of_day   boolean := false;
  refused_past boolean := false;
  refused_today boolean := false;
  accepted_null boolean := false;
  constrained  boolean := false;
begin
  v_tomorrow := ((now() at time zone 'Africa/Cairo')::date + 1);

  begin
    -- 1. a date becomes the END of that day, in Cairo
    v_res := gift_card_issue(repeat('1', 64), 'AAAA', 100, v_tomorrow, null, null, 'selftest');
    v_at := (v_res->>'expires_at')::timestamptz;
    v_local := to_char(v_at at time zone 'Africa/Cairo', 'YYYY-MM-DD HH24:MI:SS');
    end_of_day := v_local = to_char(v_tomorrow, 'YYYY-MM-DD') || ' 23:59:59';

    -- 2. a date in the past is refused
    begin
      v_res := gift_card_issue(repeat('2', 64), 'BBBB', 100,
                               ((now() at time zone 'Africa/Cairo')::date - 27),
                               null, null, 'selftest');
      refused_past := false;
    exception when others then
      refused_past := sqlerrm like '%expiry_must_be_after_today%';
    end;

    -- 3. today is refused too - the card would be worth nothing by evening
    begin
      v_res := gift_card_issue(repeat('3', 64), 'CCCC', 100,
                               (now() at time zone 'Africa/Cairo')::date,
                               null, null, 'selftest');
      refused_today := false;
    exception when others then
      refused_today := sqlerrm like '%expiry_must_be_after_today%';
    end;

    -- 4. no expiry at all is still allowed
    v_res := gift_card_issue(repeat('4', 64), 'DDDD', 100, null, null, null, 'selftest');
    accepted_null := (v_res->>'expires_at') is null;

    -- 5. and the table itself refuses a backdated expiry, whoever writes it
    begin
      insert into gift_cards (code_hash, code_last4, initial_balance, expires_at)
      values (repeat('5', 64), 'EEEE', 100, now() - interval '1 day');
      constrained := false;
    exception when check_violation then
      constrained := true;
    end;

    raise exception using errcode = 'P0001', message = '__selftest_rollback__';
  exception when others then
    if sqlerrm <> '__selftest_rollback__' then raise; end if;
  end;

  if not end_of_day then
    raise exception '0075 self-test FAILED: an expiry date did not become 23:59:59 Cairo on that day';
  end if;
  if not refused_past then
    raise exception '0075 self-test FAILED: an expiry in the past was accepted';
  end if;
  if not refused_today then
    raise exception '0075 self-test FAILED: an expiry of today was accepted';
  end if;
  if not accepted_null then
    raise exception '0075 self-test FAILED: a card with no expiry was not allowed';
  end if;
  if not constrained then
    raise exception '0075 self-test FAILED: the table accepted a card expiring before it was issued';
  end if;

  -- The cards already on the table that the new rule would have refused. Not a
  -- failure - this migration will not pick a new date for somebody's money -
  -- but they need a decision, so they are named.
  select count(*) into v_stale from gift_cards where expires_at is not null and expires_at <= created_at;
  if v_stale > 0 then
    raise notice '0075: % existing card(s) expire before they were issued - review them in the dashboard:', v_stale;
    raise notice '0075: %', (select string_agg('••••' || code_last4 || ' (expires ' ||
                                    to_char(expires_at at time zone 'Africa/Cairo', 'YYYY-MM-DD') ||
                                    ', ' || remaining || ' EGP left)', '; ')
                               from gift_cards
                              where expires_at is not null and expires_at <= created_at);
  end if;

  raise notice '0075 self-test: a date is the end of that Cairo day, past and today are refused, no expiry is still allowed, and the table refuses a backdated one';
end $$;

commit;
