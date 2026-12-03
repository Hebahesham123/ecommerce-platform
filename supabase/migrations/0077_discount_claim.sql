-- Security step 2.2: a coupon use is claimed BEFORE the order is written, atomically.
--
-- Before this, checkout read used_count, wrote the order, and only then added one
-- (redeem_discount). Orders placed at the same moment could all pass the check, so a
-- "first 100" code could go further than 100, and a once-per-customer code could be used
-- twice by one phone with two simultaneous checkouts.
--
-- discount_claim locks the discount row (so claims for one code run one after another),
-- checks the total limit and, for once-per-customer codes, records the phone in
-- discount_claims under a unique index. discount_release gives a claim back when the order
-- could not be written. Additive only: nothing existing is changed or dropped.

begin;

create table if not exists public.discount_claims (
  id          bigserial primary key,
  code_lower  text        not null,
  phone       text        not null,
  created_at  timestamptz not null default now()
);
create unique index if not exists discount_claims_code_phone on public.discount_claims (code_lower, phone);
alter table public.discount_claims enable row level security;

create or replace function public.discount_claim(p_code text, p_phone text, p_phones text[])
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v discounts%rowtype;
  v_code text := lower(btrim(coalesce(p_code, '')));
  v_inserted integer;
begin
  if v_code = '' then return 'not_found'; end if;
  select * into v from discounts where lower(code) = v_code for update;
  if not found then return 'not_found'; end if;

  if v.usage_limit_total is not null and v.used_count >= v.usage_limit_total then
    return 'usage_limit';
  end if;

  if v.usage_limit_once_per_customer and coalesce(btrim(p_phone), '') <> '' then
    if public.discount_used_by(v_code, coalesce(p_phones, array[p_phone])) > 0
       or exists (select 1 from discount_claims where code_lower = v_code and phone = any(coalesce(p_phones, array[p_phone]))) then
      return 'already_used';
    end if;
    insert into discount_claims (code_lower, phone) values (v_code, btrim(p_phone))
      on conflict (code_lower, phone) do nothing;
    get diagnostics v_inserted = row_count;
    if v_inserted = 0 then return 'already_used'; end if;
  end if;

  update discounts set used_count = used_count + 1 where id = v.id;
  return 'ok';
end;
$$;

create or replace function public.discount_release(p_code text, p_phone text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_code text := lower(btrim(coalesce(p_code, '')));
begin
  if v_code = '' then return; end if;
  update discounts set used_count = greatest(used_count - 1, 0) where lower(code) = v_code;
  if coalesce(btrim(p_phone), '') <> '' then
    delete from discount_claims where code_lower = v_code and phone = btrim(p_phone);
  end if;
end;
$$;

revoke all on function public.discount_claim(text, text, text[]) from public, anon, authenticated;
revoke all on function public.discount_release(text, text) from public, anon, authenticated;
grant execute on function public.discount_claim(text, text, text[]) to service_role;
grant execute on function public.discount_release(text, text) to service_role;
revoke all on table public.discount_claims from anon, authenticated;

commit;
