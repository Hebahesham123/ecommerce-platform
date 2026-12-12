-- =============================================================================
-- Sign-in codes: locked to the server, and stored as hashes from now on.
--
-- ⚠️ This changes the database. Take a backup first.
--
-- otp_codes was the one table without row-level security (S9 in the security
-- plan). From this release the server generates every code itself and stores
-- only sha256(phone + code) (src/lib/otp-code.ts); n8n just delivers it and
-- never touches the database.
--
-- So this migration:
--   1. turns on RLS and takes every grant away from anon / authenticated, so
--      only the server (service_role, which bypasses RLS) can read or write it;
--   2. empties the table. Anything in it was written by the old n8n flow as a
--      plain code (if at all) and can never match a hash, and codes live ten
--      minutes anyway. Nobody loses more than one "send me a new code".
--
-- Apply with: psql -1 -U postgres -d app -v ON_ERROR_STOP=1 < this file
-- =============================================================================

begin;

alter table public.otp_codes enable row level security;

revoke all on table public.otp_codes from public, anon, authenticated;
grant select, insert, update, delete on table public.otp_codes to service_role;

delete from public.otp_codes;

-- ---- self-test --------------------------------------------------------------
do $$
declare
  v_rls boolean;
begin
  select relrowsecurity into v_rls from pg_class where oid = 'public.otp_codes'::regclass;
  if not coalesce(v_rls, false) then
    raise exception '0080: RLS is not on for otp_codes';
  end if;

  if has_table_privilege('anon', 'public.otp_codes', 'select')
     or has_table_privilege('anon', 'public.otp_codes', 'insert')
     or has_table_privilege('anon', 'public.otp_codes', 'update')
     or has_table_privilege('anon', 'public.otp_codes', 'delete') then
    raise exception '0080: anon can still touch otp_codes';
  end if;

  if has_table_privilege('authenticated', 'public.otp_codes', 'select')
     or has_table_privilege('authenticated', 'public.otp_codes', 'insert')
     or has_table_privilege('authenticated', 'public.otp_codes', 'update')
     or has_table_privilege('authenticated', 'public.otp_codes', 'delete') then
    raise exception '0080: authenticated can still touch otp_codes';
  end if;

  if not (has_table_privilege('service_role', 'public.otp_codes', 'select')
      and has_table_privilege('service_role', 'public.otp_codes', 'insert')
      and has_table_privilege('service_role', 'public.otp_codes', 'update')
      and has_table_privilege('service_role', 'public.otp_codes', 'delete')) then
    raise exception '0080: the server lost access to otp_codes; sign-in would break';
  end if;

  -- RLS with no policy blocks every role that does not bypass it. The server
  -- must, or turning RLS on above just broke every sign-in.
  if not (select rolbypassrls from pg_roles where rolname = 'service_role') then
    raise exception '0080: service_role does not bypass RLS; sign-in would break';
  end if;

  -- The server can still write and read a code, as itself.
  set local role service_role;
  insert into public.otp_codes (phone, code, expires_at)
  values ('+200000000000', repeat('a', 64), now() + interval '10 minutes');
  if (select count(*) from public.otp_codes where phone = '+200000000000') <> 1 then
    raise exception '0080: the server cannot read back the code it wrote';
  end if;
  delete from public.otp_codes where phone = '+200000000000';
  reset role;

  raise notice '0080 self-test: otp_codes has RLS, anon and authenticated are locked out, the server can still write, read and delete a code, and the table starts empty';
end $$;

commit;
