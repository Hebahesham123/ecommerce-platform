-- =============================================================================
-- Gift cards: a balance that only ever moves by a ledger entry.
--
-- Shopify-shaped: a card is a bearer instrument with a code, it is a PAYMENT
-- METHOD rather than a discount (so it never touches subtotal, shipping or
-- discount_amount), it can be spent partially, and what it paid comes back to
-- it when the order is refunded.
--
-- Everything money-related here follows the rules the refund (0070) and
-- exchange (0071) migrations set:
--
--   * computed in the database, in one transaction, never in the app
--   * the row is locked before it is read, or the check means nothing
--   * idempotent, so a double click cannot spend twice
--   * audited in the SAME transaction as the money, not afterwards
--   * the code is masked everywhere it is recorded
--
-- The plaintext code never reaches this file. The application generates it,
-- shows it to the merchant once, and passes only a SHA-256 hash and the last
-- four characters - so the code cannot turn up in pg_stat_statements, a query
-- log, or a backup of the parameters.
-- =============================================================================

begin;

-- ---- the card -----------------------------------------------------------------
create table if not exists public.gift_cards (
  id              uuid primary key default gen_random_uuid(),

  -- The lookup key. SHA-256 of the normalised code (uppercased, spaces and
  -- dashes removed). 16 characters from a 31-letter alphabet is ~79 bits, so
  -- there is nothing to brute-force even with the table in hand, which is why
  -- there is no pepper: a pepper would be a key that can never be rotated,
  -- because the plaintext it protects is gone.
  code_hash       text not null unique,
  code_last4      text not null,

  initial_balance numeric(12,2) not null check (initial_balance > 0),

  -- A PROJECTION of the ledger, maintained by the trigger below, never written
  -- by the application. The ledger is the truth; this column exists so the
  -- admin list does not aggregate per row. The self-test proves they agree.
  remaining       numeric(12,2) not null default 0,

  currency        text not null default 'EGP' check (currency = 'EGP'),

  -- Null means it never expires.
  expires_at      timestamptz,
  disabled_at     timestamptz,

  -- Who it was issued to, if anyone. A label: a card is a bearer instrument
  -- and whoever holds the code can spend it, exactly as Shopify behaves.
  customer_phone  text,

  -- Until staff sign-ins exist (3.3) this is the shared dashboard login from
  -- X-Admin-User, so it names the password rather than the person. Recorded
  -- anyway, because it becomes a real name the day 3.3 lands and nothing here
  -- has to change.
  issued_by       text,
  note            text,
  created_at      timestamptz not null default now()
);

create index if not exists gift_cards_last4_idx on public.gift_cards (code_last4);
create index if not exists gift_cards_phone_idx on public.gift_cards (customer_phone)
  where customer_phone is not null;

-- There is deliberately no `status` column. Status is disabled_at, expires_at
-- and remaining read together; a stored copy is a second truth that drifts,
-- and the bug it produces is a card that reads "active" with nothing on it.

-- ---- the ledger ---------------------------------------------------------------
create table if not exists public.gift_card_movements (
  id              uuid primary key default gen_random_uuid(),

  -- RESTRICT, not CASCADE: a money ledger must not disappear with its card.
  -- Cards are disabled, never deleted.
  card_id         uuid not null references public.gift_cards (id) on delete restrict,

  kind            text not null check (kind in ('issue','redeem','refund','adjust')),

  -- Signed, so the balance is sum(amount) and nothing has to remember which
  -- kinds subtract. The sign has to match the kind.
  amount          numeric(12,2) not null check (amount <> 0),
  constraint gift_card_movements_sign_matches_kind check (
    (kind = 'issue'  and amount > 0) or
    (kind = 'refund' and amount > 0) or
    (kind = 'redeem' and amount < 0) or
    (kind = 'adjust')
  ),

  order_id        uuid references public.store_orders (id) on delete set null,
  order_number    text,

  idempotency_key text,
  actor           text,
  note            text,
  created_at      timestamptz not null default now()
);

create index if not exists gift_card_movements_card_idx
  on public.gift_card_movements (card_id, created_at);
create index if not exists gift_card_movements_order_idx
  on public.gift_card_movements (order_id)
  where order_id is not null;

-- One movement per key per card. This is what makes a double submit harmless:
-- the key is derived from the order or the refund, not supplied by a client
-- that would send a fresh one on every retry.
create unique index if not exists gift_card_movements_key_idx
  on public.gift_card_movements (card_id, idempotency_key)
  where idempotency_key is not null;

-- ---- the ledger is append-only -------------------------------------------------
-- Same rule as admin_audit. A correction is an 'adjust' row, which is visible;
-- editing history is not a correction.
create or replace function public.gift_card_movements_append_only()
returns trigger language plpgsql as $$
begin
  raise exception 'gift_card_movements is append-only (use an adjust movement)'
    using errcode = 'P0001';
end $$;

drop trigger if exists gift_card_movements_no_update on public.gift_card_movements;
create trigger gift_card_movements_no_update
  before update or delete on public.gift_card_movements
  for each row execute function public.gift_card_movements_append_only();

-- ---- the projection ------------------------------------------------------------
create or replace function public.gift_card_sync_remaining()
returns trigger language plpgsql as $$
begin
  update public.gift_cards c
     set remaining = coalesce((
           select sum(m.amount) from public.gift_card_movements m where m.card_id = c.id
         ), 0)
   where c.id = new.card_id;
  return null;
end $$;

drop trigger if exists gift_card_movements_sync on public.gift_card_movements;
create trigger gift_card_movements_sync
  after insert on public.gift_card_movements
  for each row execute function public.gift_card_sync_remaining();

-- ---- who may touch them --------------------------------------------------------
-- Same shape as admin_audit and 0073's tables: RLS on with no policies and
-- nothing for anon or authenticated. service_role is BYPASSRLS, so the server
-- reads and writes normally and nothing a visitor can reach gets near them.
do $$
declare t text;
begin
  foreach t in array array['gift_cards', 'gift_card_movements'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on table public.%I from public, anon, authenticated', t);
    execute format('grant select, insert, update, delete on table public.%I to service_role', t);
  end loop;
end $$;

-- ---- what a card has actually spent on an order --------------------------------
-- Redemptions are negative and refunds positive, so the negated sum is "still
-- spent on this order". Used by both the refund and the overpayment paths, in
-- one place, because two expressions for one idea is how they drift.
create or replace function public.gift_card_net_on_order(p_card_id uuid, p_order_id uuid)
returns numeric language sql stable as $$
  select coalesce(-sum(amount), 0)::numeric(12,2)
    from public.gift_card_movements
   where card_id = p_card_id
     and order_id = p_order_id
     and kind in ('redeem','refund')
$$;

-- =============================================================================
-- Issuing
-- =============================================================================
create or replace function public.gift_card_issue(
  p_code_hash      text,
  p_code_last4     text,
  p_amount         numeric,
  p_expires_at     timestamptz default null,
  p_customer_phone text default null,
  p_note           text default null,
  p_actor          text default null
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_id uuid;
begin
  if coalesce(btrim(p_code_hash), '') = '' then raise exception 'code_required'; end if;
  if p_amount is null or p_amount <= 0 then raise exception 'amount_must_be_positive'; end if;

  insert into gift_cards
    (code_hash, code_last4, initial_balance, currency, expires_at, customer_phone, issued_by, note)
  values
    (btrim(p_code_hash), p_code_last4, p_amount, 'EGP', p_expires_at,
     nullif(btrim(coalesce(p_customer_phone, '')), ''), p_actor, p_note)
  returning id into v_id;

  insert into gift_card_movements (card_id, kind, amount, idempotency_key, actor, note)
  values (v_id, 'issue', p_amount, 'issue', p_actor, p_note);

  insert into admin_audit (actor, action, subject, summary, after_data, meta)
  values (p_actor, 'giftcard.issue', v_id::text,
          format('issued gift card ••••%s for %s EGP', p_code_last4, p_amount),
          jsonb_build_object('amount', p_amount, 'expires_at', p_expires_at),
          jsonb_build_object('last4', p_code_last4, 'card_id', v_id));

  return jsonb_build_object('card_id', v_id, 'last4', p_code_last4, 'remaining', p_amount);
end $$;

revoke all on function public.gift_card_issue(text, text, numeric, timestamptz, text, text, text)
  from public, anon, authenticated;
grant execute on function public.gift_card_issue(text, text, numeric, timestamptz, text, text, text)
  to service_role;

-- =============================================================================
-- Redeeming
-- =============================================================================
-- THE LOCK ORDER IS THE POINT OF THIS FUNCTION: the ORDER first, then the CARD,
-- always that way round.
--
-- Locking only the card was wrong, and wrong in a way that costs money: two
-- different cards redeemed against one order at the same moment would both
-- read the same outstanding balance, both decide they could cover it, and the
-- order would end up overpaid with both cards drained. The order lock is what
-- makes "outstanding" a fact rather than a guess, and fixing the order of the
-- two locks everywhere is what keeps them from deadlocking against each other.
create or replace function public.gift_card_redeem(
  p_code_hash    text,
  p_order_number text,
  p_amount       numeric default null,   -- null = as much as the order needs
  p_actor        text default null
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_order      store_orders%rowtype;
  v_card       gift_cards%rowtype;
  v_outstanding numeric(12,2);
  v_take       numeric(12,2);
  v_key        text;
  v_prior      numeric(12,2);
begin
  -- 1. the order
  select * into v_order from store_orders where order_number = p_order_number for update;
  if not found then raise exception 'order_not_found'; end if;

  -- 2. then the card
  select * into v_card from gift_cards where code_hash = btrim(p_code_hash) for update;
  if not found then raise exception 'gift_card_not_found'; end if;

  -- One redemption per card per order, keyed on the order rather than on
  -- anything a client sends. A second submit finds this and returns what the
  -- first one did.
  v_key := 'order:' || v_order.order_number;
  select -amount into v_prior from gift_card_movements
   where card_id = v_card.id and idempotency_key = v_key;
  if found then
    return jsonb_build_object(
      'taken', v_prior, 'remaining', v_card.remaining,
      'last4', v_card.code_last4, 'repeat', true);
  end if;

  if v_card.disabled_at is not null then raise exception 'gift_card_disabled'; end if;
  if v_card.expires_at is not null and v_card.expires_at <= now() then
    raise exception 'gift_card_expired';
  end if;
  if v_card.remaining <= 0 then raise exception 'gift_card_empty'; end if;

  -- Computed AFTER both locks, which is the whole reason for taking them.
  v_outstanding := greatest(0, v_order.total - coalesce(v_order.amount_paid, 0));
  if v_outstanding <= 0 then raise exception 'order_already_paid'; end if;

  -- Partial use is this line: never more than the order needs, never more than
  -- the card holds.
  v_take := least(coalesce(p_amount, v_outstanding), v_outstanding, v_card.remaining);
  if v_take <= 0 then raise exception 'nothing_to_redeem'; end if;

  insert into gift_card_movements
    (card_id, kind, amount, order_id, order_number, idempotency_key, actor)
  values (v_card.id, 'redeem', -v_take, v_order.id, v_order.order_number, v_key, p_actor);

  -- A gift card is a payment, so it goes where payments go and amount_paid
  -- recomputes itself. The key carries the card id because two cards on one
  -- order must not collide on order_payments' own unique key.
  insert into order_payments
    (order_id, order_number, kind, amount, method, reference, idempotency_key, created_by)
  values (v_order.id, v_order.order_number, 'payment', v_take, 'gift_card',
          '••••' || v_card.code_last4, 'gc:' || v_card.id::text || ':' || v_key,
          coalesce(p_actor, 'customer'));

  perform order_recompute_payment(v_order.id);

  insert into admin_audit (actor, action, subject, summary, before_data, after_data, meta)
  values (p_actor, 'giftcard.redeem', v_order.order_number,
          format('gift card ••••%s paid %s EGP on order %s',
                 v_card.code_last4, v_take, v_order.order_number),
          jsonb_build_object('remaining', v_card.remaining),
          jsonb_build_object('remaining', v_card.remaining - v_take),
          jsonb_build_object('last4', v_card.code_last4, 'card_id', v_card.id,
                             'order_number', v_order.order_number, 'amount', v_take));

  return jsonb_build_object(
    'taken', v_take, 'remaining', v_card.remaining - v_take,
    'last4', v_card.code_last4, 'repeat', false);
end $$;

revoke all on function public.gift_card_redeem(text, text, numeric, text)
  from public, anon, authenticated;
grant execute on function public.gift_card_redeem(text, text, numeric, text) to service_role;

-- =============================================================================
-- Refunding to the card
-- =============================================================================
-- Takes an AMOUNT and a REFUND token, not a whole order: two partial refunds on
-- one order must neither collide nor credit twice. The token is the same one
-- the order's refund row uses (0070), so a retried refund is one refund on both
-- sides of the house.
--
-- The split between a card and other methods is the caller's decision and the
-- dashboard's default is card-first, because money that arrived as a card
-- cannot be handed back as cash, while cash can always be refunded. This
-- function will not credit a card more than that card actually paid on that
-- order, whatever it is asked for.
--
-- An EXPIRED card is credited and its expiry pushed out a year, audited: the
-- money is the customer's and an expiry date should not swallow it. A DISABLED
-- card is refused by name - it was switched off deliberately, possibly for
-- fraud - and the admin issues a replacement or refunds another way.
create or replace function public.gift_card_refund_for_order(
  p_order_number  text,
  p_amount        numeric,
  p_refund_token  text,
  p_actor         text default null
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_order     store_orders%rowtype;
  v_card      gift_cards%rowtype;
  v_key       text;
  v_left      numeric(12,2);
  v_give      numeric(12,2);
  v_net       numeric(12,2);
  v_capacity  numeric(12,2) := 0;
  v_done      numeric(12,2) := 0;
  v_cards     jsonb := '[]'::jsonb;
  v_extended  boolean := false;
begin
  if p_amount is null or p_amount <= 0 then raise exception 'amount_must_be_positive'; end if;
  if coalesce(btrim(p_refund_token), '') = '' then raise exception 'refund_token_required'; end if;

  -- Order first, then each card: the same order as redeeming.
  select * into v_order from store_orders where order_number = p_order_number for update;
  if not found then raise exception 'order_not_found'; end if;

  v_key := 'refund:' || btrim(p_refund_token);

  -- Already done under this token? Report it rather than repeating it.
  select coalesce(sum(amount), 0) into v_done
    from gift_card_movements where idempotency_key = v_key and order_id = v_order.id;
  if v_done > 0 then
    return jsonb_build_object('credited', v_done, 'repeat', true, 'cards', v_cards);
  end if;

  -- What the cards on this order could take back.
  select coalesce(sum(gift_card_net_on_order(c.id, v_order.id)), 0) into v_capacity
    from gift_cards c
   where exists (select 1 from gift_card_movements m
                  where m.card_id = c.id and m.order_id = v_order.id and m.kind = 'redeem');

  if p_amount > v_capacity then
    raise exception 'refund_exceeds_card_payments: cards paid % on this order', v_capacity;
  end if;

  v_left := p_amount;

  -- Oldest redemption first, so the order of crediting is predictable and
  -- explainable to whoever asks.
  for v_card in
    select c.* from gift_cards c
      join (select card_id, min(created_at) as first_used
              from gift_card_movements
             where order_id = v_order.id and kind = 'redeem'
             group by card_id) f on f.card_id = c.id
     order by f.first_used, c.id
     for no key update of c
  loop
    exit when v_left <= 0;

    v_net := gift_card_net_on_order(v_card.id, v_order.id);
    if v_net <= 0 then continue; end if;

    if v_card.disabled_at is not null then
      raise exception 'gift_card_disabled_cannot_refund: ••••%  (issue a replacement, or refund another way)',
        v_card.code_last4;
    end if;

    v_give := least(v_left, v_net);

    if v_card.expires_at is not null and v_card.expires_at <= now() then
      update gift_cards set expires_at = now() + interval '1 year' where id = v_card.id;
      v_extended := true;
      insert into admin_audit (actor, action, subject, summary, before_data, after_data, meta)
      values (p_actor, 'giftcard.expiry_extended', v_card.id::text,
              format('gift card ••••%s had expired; expiry moved out a year to take a refund',
                     v_card.code_last4),
              jsonb_build_object('expires_at', v_card.expires_at),
              jsonb_build_object('expires_at', now() + interval '1 year'),
              jsonb_build_object('last4', v_card.code_last4, 'card_id', v_card.id));
    end if;

    insert into gift_card_movements
      (card_id, kind, amount, order_id, order_number, idempotency_key, actor, note)
    values (v_card.id, 'refund', v_give, v_order.id, v_order.order_number, v_key, p_actor,
            'refund ' || btrim(p_refund_token));

    insert into admin_audit (actor, action, subject, summary, before_data, after_data, meta)
    values (p_actor, 'giftcard.refund', v_order.order_number,
            format('refunded %s EGP to gift card ••••%s from order %s',
                   v_give, v_card.code_last4, v_order.order_number),
            jsonb_build_object('remaining', v_card.remaining),
            jsonb_build_object('remaining', v_card.remaining + v_give),
            jsonb_build_object('last4', v_card.code_last4, 'card_id', v_card.id,
                               'order_number', v_order.order_number, 'amount', v_give,
                               'refund_token', btrim(p_refund_token)));

    v_cards := v_cards || jsonb_build_object('last4', v_card.code_last4, 'amount', v_give);
    v_left := v_left - v_give;
    v_done := v_done + v_give;
  end loop;

  if v_done <= 0 then raise exception 'nothing_to_refund'; end if;

  -- The order's side of the same refund, under the same token, so the two
  -- halves cannot disagree and a retry is still one refund.
  insert into order_payments
    (order_id, order_number, kind, amount, method, reference, idempotency_key, created_by)
  values (v_order.id, v_order.order_number, 'refund', v_done, 'gift_card',
          'refund ' || btrim(p_refund_token), 'gc-' || v_key, coalesce(p_actor, 'admin'));

  perform order_recompute_payment(v_order.id);

  return jsonb_build_object('credited', v_done, 'repeat', false,
                            'cards', v_cards, 'expiry_extended', v_extended);
end $$;

revoke all on function public.gift_card_refund_for_order(text, numeric, text, text)
  from public, anon, authenticated;
grant execute on function public.gift_card_refund_for_order(text, numeric, text, text)
  to service_role;

-- =============================================================================
-- An edit or an exchange that lowers the total
-- =============================================================================
-- PR 15's order editing and 0071's exchange can both leave an order paid for
-- more than it now costs. If part of that money came from a gift card, the
-- overpayment goes back to the card - audited, never silently left on the
-- order, and never quietly kept.
--
-- Written as an INVARIANT rather than an event: after this runs, the cards on
-- an order have paid no more than the order needs from them. That makes it
-- idempotent by construction - running it again credits nothing - and
-- self-correcting if the total moves twice.
--
-- Anything above what the cards paid stays as an overpayment on the order for
-- the admin to refund by the original method, because cash cannot be refunded
-- automatically to whoever handed it over.
create or replace function public.gift_card_settle_overpayment(p_order_id uuid)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_order      store_orders%rowtype;
  v_card       gift_cards%rowtype;
  v_cards_paid numeric(12,2) := 0;
  v_other      numeric(12,2);
  v_target     numeric(12,2);
  v_excess     numeric(12,2);
  v_net        numeric(12,2);
  v_give       numeric(12,2);
  v_done       numeric(12,2) := 0;
begin
  select * into v_order from store_orders where id = p_order_id for update;
  if not found then return jsonb_build_object('credited', 0); end if;

  select coalesce(sum(gift_card_net_on_order(c.id, v_order.id)), 0) into v_cards_paid
    from gift_cards c
   where exists (select 1 from gift_card_movements m
                  where m.card_id = c.id and m.order_id = v_order.id and m.kind = 'redeem');
  if v_cards_paid <= 0 then return jsonb_build_object('credited', 0); end if;

  -- What the other methods have paid, net of their refunds.
  v_other := greatest(0, coalesce(v_order.amount_paid, 0) - v_cards_paid);

  -- What the cards should be covering now.
  v_target := greatest(0, least(v_cards_paid, v_order.total - v_other));
  v_excess := v_cards_paid - v_target;
  if v_excess <= 0 then return jsonb_build_object('credited', 0); end if;

  for v_card in
    select c.* from gift_cards c
      join (select card_id, min(created_at) as first_used
              from gift_card_movements
             where order_id = v_order.id and kind = 'redeem'
             group by card_id) f on f.card_id = c.id
     order by f.first_used desc, c.id        -- newest first: the last card on
     for no key update of c                  -- the order is the first refunded
  loop
    exit when v_excess <= 0;
    v_net := gift_card_net_on_order(v_card.id, v_order.id);
    if v_net <= 0 then continue; end if;

    v_give := least(v_excess, v_net);

    -- An expired card still takes its own money back; see the refund function.
    if v_card.expires_at is not null and v_card.expires_at <= now() then
      update gift_cards set expires_at = now() + interval '1 year' where id = v_card.id;
    end if;

    -- A disabled card cannot be credited, and an order edit must not fail
    -- because of it. The money stays on the order as an overpayment and the
    -- audit row says so, which is the "never silent" part.
    if v_card.disabled_at is not null then
      insert into admin_audit (actor, action, subject, summary, meta)
      values (null, 'giftcard.overpayment_stranded', v_order.order_number,
              format('order %s is overpaid by %s EGP that came from gift card ••••%s, which is disabled - refund it another way',
                     v_order.order_number, v_give, v_card.code_last4),
              jsonb_build_object('last4', v_card.code_last4, 'card_id', v_card.id,
                                 'order_number', v_order.order_number, 'amount', v_give));
      continue;
    end if;

    insert into gift_card_movements
      (card_id, kind, amount, order_id, order_number, actor, note)
    values (v_card.id, 'refund', v_give, v_order.id, v_order.order_number, null,
            'order total lowered');

    insert into admin_audit (actor, action, subject, summary, before_data, after_data, meta)
    values (null, 'giftcard.overpayment_returned', v_order.order_number,
            format('order %s was lowered, so %s EGP went back to gift card ••••%s',
                   v_order.order_number, v_give, v_card.code_last4),
            jsonb_build_object('remaining', v_card.remaining),
            jsonb_build_object('remaining', v_card.remaining + v_give),
            jsonb_build_object('last4', v_card.code_last4, 'card_id', v_card.id,
                               'order_number', v_order.order_number, 'amount', v_give));

    v_excess := v_excess - v_give;
    v_done := v_done + v_give;
  end loop;

  if v_done > 0 then
    insert into order_payments
      (order_id, order_number, kind, amount, method, reference, created_by)
    values (v_order.id, v_order.order_number, 'refund', v_done, 'gift_card',
            'order total lowered', 'system');
    perform order_recompute_payment(v_order.id);
  end if;

  return jsonb_build_object('credited', v_done);
end $$;

revoke all on function public.gift_card_settle_overpayment(uuid)
  from public, anon, authenticated;
grant execute on function public.gift_card_settle_overpayment(uuid) to service_role;

create or replace function public.gift_card_settle_overpayment_trg()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  perform public.gift_card_settle_overpayment(new.id);
  return null;
end $$;

revoke all on function public.gift_card_settle_overpayment_trg()
  from public, anon, authenticated;

-- DEFERRED on purpose. An edit that rewrites an order may lower the total and
-- raise it again inside one transaction; a trigger firing on each step would
-- credit the card on the dip and leave the order underpaid. Deferred, it runs
-- once, at commit, against the order as it finally stands.
drop trigger if exists gift_cards_settle_overpayment on public.store_orders;
create constraint trigger gift_cards_settle_overpayment
  after update of total on public.store_orders
  deferrable initially deferred
  for each row execute function public.gift_card_settle_overpayment_trg();

-- =============================================================================
-- Adjusting, and replacing a lost code
-- =============================================================================
create or replace function public.gift_card_adjust(
  p_card_id uuid,
  p_amount  numeric,
  p_note    text default null,
  p_actor   text default null
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_card gift_cards%rowtype;
begin
  if p_amount is null or p_amount = 0 then raise exception 'amount_must_not_be_zero'; end if;
  select * into v_card from gift_cards where id = p_card_id for update;
  if not found then raise exception 'gift_card_not_found'; end if;
  if v_card.remaining + p_amount < 0 then raise exception 'would_go_negative'; end if;

  insert into gift_card_movements (card_id, kind, amount, actor, note)
  values (v_card.id, 'adjust', p_amount, p_actor, p_note);

  insert into admin_audit (actor, action, subject, summary, before_data, after_data, meta)
  values (p_actor, 'giftcard.adjust', v_card.id::text,
          format('adjusted gift card ••••%s by %s EGP', v_card.code_last4, p_amount),
          jsonb_build_object('remaining', v_card.remaining),
          jsonb_build_object('remaining', v_card.remaining + p_amount),
          jsonb_build_object('last4', v_card.code_last4, 'card_id', v_card.id,
                             'amount', p_amount, 'note', p_note));

  return jsonb_build_object('card_id', v_card.id, 'remaining', v_card.remaining + p_amount);
end $$;

revoke all on function public.gift_card_adjust(uuid, numeric, text, text)
  from public, anon, authenticated;
grant execute on function public.gift_card_adjust(uuid, numeric, text, text) to service_role;

-- A code is shown once, so a lost code cannot be looked up - it can only be
-- replaced. The balance moves to a new card and the old one is switched off, in
-- one transaction, so there is never a moment where the money is on both or on
-- neither.
create or replace function public.gift_card_replace(
  p_old_card_id uuid,
  p_code_hash   text,
  p_code_last4  text,
  p_actor       text default null
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_old gift_cards%rowtype;
  v_new uuid;
  v_bal numeric(12,2);
begin
  select * into v_old from gift_cards where id = p_old_card_id for update;
  if not found then raise exception 'gift_card_not_found'; end if;
  if v_old.disabled_at is not null then raise exception 'gift_card_already_disabled'; end if;

  v_bal := v_old.remaining;
  if v_bal <= 0 then raise exception 'nothing_to_move'; end if;

  insert into gift_cards
    (code_hash, code_last4, initial_balance, currency, expires_at, customer_phone, issued_by, note)
  values (btrim(p_code_hash), p_code_last4, v_bal, 'EGP', v_old.expires_at,
          v_old.customer_phone, p_actor,
          format('replaces ••••%s', v_old.code_last4))
  returning id into v_new;

  insert into gift_card_movements (card_id, kind, amount, idempotency_key, actor, note)
  values (v_new, 'issue', v_bal, 'issue', p_actor, format('moved from ••••%s', v_old.code_last4));

  insert into gift_card_movements (card_id, kind, amount, idempotency_key, actor, note)
  values (v_old.id, 'adjust', -v_bal, 'replaced', p_actor,
          format('moved to ••••%s', p_code_last4));

  update gift_cards set disabled_at = now() where id = v_old.id;

  insert into admin_audit (actor, action, subject, summary, before_data, after_data, meta)
  values (p_actor, 'giftcard.replace', v_old.id::text,
          format('replaced gift card ••••%s with ••••%s and moved %s EGP',
                 v_old.code_last4, p_code_last4, v_bal),
          jsonb_build_object('remaining', v_bal, 'disabled', false),
          jsonb_build_object('remaining', 0, 'disabled', true),
          jsonb_build_object('old_last4', v_old.code_last4, 'old_card_id', v_old.id,
                             'new_last4', p_code_last4, 'new_card_id', v_new,
                             'amount', v_bal));

  return jsonb_build_object('card_id', v_new, 'last4', p_code_last4, 'remaining', v_bal);
end $$;

revoke all on function public.gift_card_replace(uuid, text, text, text)
  from public, anon, authenticated;
grant execute on function public.gift_card_replace(uuid, text, text, text) to service_role;

notify pgrst, 'reload schema';

-- =============================================================================
-- Prove it
-- =============================================================================
-- Everything below is created by the test and rolled back: two cards, a
-- location, a product, and three orders. Nothing is borrowed from the real
-- catalogue, so it behaves the same on an empty database as on a full one.
do $$
declare
  v_loc        uuid;
  v_item       uuid;
  v_o1         uuid;  v_n1 text := 'GC-TEST-1';
  v_o2         uuid;  v_n2 text := 'GC-TEST-2';
  v_card_a     uuid;
  v_card_b     uuid;
  v_hash_a     text := repeat('a', 64);
  v_hash_b     text := repeat('b', 64);
  v_res        jsonb;
  v_num        numeric(12,2);
  v_new_bal    numeric(12,2);
  v_int        integer;
  v_audit0     bigint;

  issued       boolean := false;
  partial      boolean := false;
  idempotent   boolean := false;
  capped       boolean := false;
  disabled_no  boolean := false;
  expired_no   boolean := false;
  refunded     boolean := false;
  refund_part  boolean := false;
  refund_cap   boolean := false;
  overpay      boolean := false;
  append_only  boolean := false;
  projection   boolean := false;
  replaced     boolean := false;
  audited      boolean := false;
  no_code      boolean := false;
begin
  begin
    -- The highest id, not the count: the comparisons below are `id > v_audit0`.
    select coalesce(max(id), 0) into v_audit0 from admin_audit;

    insert into locations (name, code, is_default) values ('GC test', 'GCT', false)
      returning id into v_loc;
    insert into inventory_items (product_name, tracked, price)
      values ('ZZ Gift Card Test Item', true, 1000) returning id into v_item;
    insert into inventory_levels (item_id, location_id, on_hand)
      values (v_item, v_loc, 50)
      on conflict (item_id, location_id) do update set on_hand = 50;

    insert into store_orders (order_number, customer_name, phone, subtotal, total)
      values (v_n1, 'GC Tester', '01000000001', 1000, 1000) returning id into v_o1;
    insert into store_order_items (order_id, item_id, product_name, price, quantity)
      values (v_o1, v_item, 'ZZ Gift Card Test Item', 1000, 1);

    -- 1. issuing
    v_res := gift_card_issue(v_hash_a, 'AAAA', 400, null, null, 'test', 'selftest');
    v_card_a := (v_res->>'card_id')::uuid;
    select remaining into v_num from gift_cards where id = v_card_a;
    select count(*) into v_int from gift_card_movements where card_id = v_card_a;
    issued := v_num = 400 and v_int = 1;

    -- 2. partial redemption: 400 of a 1000 order
    v_res := gift_card_redeem(v_hash_a, v_n1, null, 'selftest');
    select amount_paid into v_num from store_orders where id = v_o1;
    partial := (v_res->>'taken')::numeric = 400 and v_num = 400
               and (v_res->>'remaining')::numeric = 0;

    -- 3. the same card on the same order again does nothing
    v_res := gift_card_redeem(v_hash_a, v_n1, null, 'selftest');
    select count(*) into v_int from gift_card_movements
     where card_id = v_card_a and kind = 'redeem';
    select amount_paid into v_num from store_orders where id = v_o1;
    idempotent := v_int = 1 and v_num = 400 and (v_res->>'repeat')::boolean;

    -- 4. a second card cannot take more than the order still needs
    v_res := gift_card_issue(v_hash_b, 'BBBB', 5000, null, null, null, 'selftest');
    v_card_b := (v_res->>'card_id')::uuid;
    v_res := gift_card_redeem(v_hash_b, v_n1, null, 'selftest');
    select amount_paid into v_num from store_orders where id = v_o1;
    capped := (v_res->>'taken')::numeric = 600 and v_num = 1000;

    -- 5. the projection agrees with the ledger, for both cards
    select count(*) into v_int from gift_cards c
     where c.remaining is distinct from
           coalesce((select sum(m.amount) from gift_card_movements m where m.card_id = c.id), 0);
    projection := v_int = 0;

    -- 6. partial refunds: two of them, each under its own token
    insert into store_orders (order_number, customer_name, phone, subtotal, total)
      values (v_n2, 'GC Tester', '01000000001', 500, 500) returning id into v_o2;
    v_res := gift_card_redeem(v_hash_b, v_n2, null, 'selftest');

    v_res := gift_card_refund_for_order(v_n2, 200, 'tok-1', 'selftest');
    refund_part := (v_res->>'credited')::numeric = 200;
    v_res := gift_card_refund_for_order(v_n2, 100, 'tok-2', 'selftest');
    select amount_paid into v_num from store_orders where id = v_o2;
    refunded := (v_res->>'credited')::numeric = 100 and v_num = 200;

    -- the same token again credits nothing more
    v_res := gift_card_refund_for_order(v_n2, 100, 'tok-2', 'selftest');
    select amount_paid into v_num from store_orders where id = v_o2;
    refund_part := refund_part and (v_res->>'repeat')::boolean and v_num = 200;

    -- and a refund bigger than the card paid is refused by name
    begin
      v_res := gift_card_refund_for_order(v_n2, 10000, 'tok-3', 'selftest');
      refund_cap := false;
    exception when others then
      refund_cap := sqlerrm like '%refund_exceeds_card_payments%';
    end;

    -- 7. an edit that lowers the total gives the overpayment back
    -- The trigger is deferred to commit, so it is forced to run here.
    update store_orders set total = 100 where id = v_o2;
    set constraints all immediate;
    select gift_card_net_on_order(v_card_b, v_o2) into v_num;
    overpay := v_num = 100;

    -- running it again changes nothing: the invariant already holds
    v_res := gift_card_settle_overpayment(v_o2);
    overpay := overpay and (v_res->>'credited')::numeric = 0;

    -- 8. a disabled card refuses a redemption
    update gift_cards set disabled_at = now() where id = v_card_a;
    begin
      v_res := gift_card_redeem(v_hash_a, v_n2, 10, 'selftest');
      disabled_no := false;
    exception when others then
      disabled_no := sqlerrm like '%gift_card_disabled%';
    end;

    -- 9. an expired card refuses a redemption
    update gift_cards set disabled_at = null, expires_at = now() - interval '1 day'
     where id = v_card_a;
    begin
      v_res := gift_card_redeem(v_hash_a, v_n2, 10, 'selftest');
      expired_no := false;
    exception when others then
      expired_no := sqlerrm like '%gift_card_expired%';
    end;

    -- 10. the ledger cannot be rewritten
    begin
      update gift_card_movements set amount = 1 where card_id = v_card_a;
      append_only := false;
    exception when others then
      append_only := sqlerrm like '%append-only%';
    end;

    -- 11. replacing a lost code moves the balance and kills the old one
    update gift_cards set expires_at = null where id = v_card_a;
    v_res := gift_card_adjust(v_card_a, 250, 'top up for the replace test', 'selftest');
    v_res := gift_card_replace(v_card_a, repeat('c', 64), 'CCCC', 'selftest');
    select remaining into v_num from gift_cards where id = v_card_a;
    select remaining into v_new_bal from gift_cards where id = (v_res->>'card_id')::uuid;
    replaced := v_num = 0 and v_new_bal = 250
                and (select disabled_at is not null from gift_cards where id = v_card_a);

    -- 12. every money movement left an audit row, and none of them carries a code
    select count(*) into v_int from admin_audit where id > v_audit0
       and action like 'giftcard.%';
    audited := v_int >= 6;
    select count(*) into v_int from admin_audit
     where id > v_audit0
       and (summary like '%' || v_hash_a || '%' or summary like '%' || v_hash_b || '%'
            or meta::text like '%' || v_hash_a || '%');
    no_code := v_int = 0;

    raise exception using errcode = 'P0001', message = '__selftest_rollback__';
  exception when others then
    if sqlerrm <> '__selftest_rollback__' then raise; end if;
  end;

  if not issued      then raise exception '0074 self-test FAILED: issuing did not set the balance or the ledger'; end if;
  if not partial     then raise exception '0074 self-test FAILED: a partial redemption did not pay the order'; end if;
  if not idempotent  then raise exception '0074 self-test FAILED: redeeming the same card on the same order twice spent twice'; end if;
  if not capped      then raise exception '0074 self-test FAILED: a card took more than the order needed'; end if;
  if not projection  then raise exception '0074 self-test FAILED: remaining does not match the ledger'; end if;
  if not refund_part then raise exception '0074 self-test FAILED: partial refunds are not idempotent per token'; end if;
  if not refunded    then raise exception '0074 self-test FAILED: a refund did not credit the card or lower amount_paid'; end if;
  if not refund_cap  then raise exception '0074 self-test FAILED: a refund larger than the card paid was allowed'; end if;
  if not overpay     then raise exception '0074 self-test FAILED: lowering the total did not return the overpayment'; end if;
  if not disabled_no then raise exception '0074 self-test FAILED: a disabled card was redeemed'; end if;
  if not expired_no  then raise exception '0074 self-test FAILED: an expired card was redeemed'; end if;
  if not append_only then raise exception '0074 self-test FAILED: the ledger could be rewritten'; end if;
  if not replaced    then raise exception '0074 self-test FAILED: replacing a card did not move the balance'; end if;
  if not audited     then raise exception '0074 self-test FAILED: the money moved without an audit trail'; end if;
  if not no_code     then raise exception '0074 self-test FAILED: a code hash reached the audit log'; end if;

  raise notice '0074 self-test: issue, partial spend, idempotent re-submit, cap at the order total, two partial refunds under their own tokens, overpayment returned on an edit, disabled and expired refused, append-only ledger, replacement, and every movement audited without a code';
end $$;

commit;
