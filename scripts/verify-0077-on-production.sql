-- Is the discount-claim lock-down still in force? Read-only: this changes
-- nothing and is safe to run on the live database, as often as you like.
--
-- WHAT IT GUARDS
--
-- 0077 stores a PHONE NUMBER per claimed coupon in discount_claims, and adds
-- two SECURITY DEFINER functions, discount_claim and discount_release.
-- PostgREST publishes every function in `public`, and a new one is EXECUTEable
-- by PUBLIC — which anon inherits — unless told otherwise. The last four lines
-- of 0077 are what close that, and 0064 cannot help: it locked down the
-- definer functions that existed when it ran, which was before 0077.
--
-- So those revokes are the only thing standing between anon and a list of
-- customers' phone numbers.
--
-- WHY IT IS WORTH RE-RUNNING, EVEN THOUGH 0077 APPLIED CLEANLY
--
-- It did apply cleanly: Hams applied it on the server with `psql -1`, one
-- transaction, all or nothing (4ac0105). The file now carries its own
-- begin;/commit; as well, so a future apply cannot stop halfway either.
--
-- A REVOKE still does not survive a rebuild. 02-after-restore.sql runs
-- `grant all on all tables in schema public to service_role` and sets the same
-- as a default privilege, and the dump is restored with --no-privileges, which
-- throws away whatever a migration revoked. That is the documented reason 0065
-- enforces append-only with a trigger rather than with grants, and the reason
-- 0064 had to exist at all after 0063.
--
-- Grants are the one thing in this schema that a restore silently undoes, and
-- nothing fails loudly when they go. Run this after any restore, rebuild or
-- Supabase-side change, and before believing the lock-down is on.
--
-- RUNNING IT
--
--   ssh deploy@72.60.135.114
--   docker exec -i store-postgres-1 psql -U postgres \
--     < /opt/store/web-src/scripts/verify-0077-on-production.sql
--
-- (/opt/store/web-src is the checkout the deploy cron keeps on origin/main, so
-- the file is already there.) It prints one NOTICE if all is well, or a WARNING
-- naming exactly what to re-apply.

\set ON_ERROR_STOP on

do $$
declare
  v_missing text[] := '{}';
  v_open    text[] := '{}';
  v_n       integer;
  fn        text;
begin
  -- ---- the table, its unique index, and RLS ---------------------------------
  if not exists (
    select 1 from pg_class c join pg_namespace ns on ns.oid = c.relnamespace
     where ns.nspname = 'public' and c.relname = 'discount_claims'
  ) then
    v_missing := v_missing || 'table discount_claims';
  else
    if not exists (
      select 1 from pg_index i
       where i.indrelid = 'public.discount_claims'::regclass
         and i.indisunique
         and pg_get_indexdef(i.indexrelid) like '%code_lower%'
         and pg_get_indexdef(i.indexrelid) like '%phone%'
    ) then
      -- Without this index two simultaneous checkouts can both claim a
      -- once-per-customer code, which is the whole point of the migration.
      v_missing := v_missing || 'unique index discount_claims_code_phone';
    end if;

    if not (select relrowsecurity from pg_class where oid = 'public.discount_claims'::regclass) then
      v_missing := v_missing || 'row level security on discount_claims';
    end if;

    -- THE ONE THAT LEAKS. Any privilege at all for either role is wrong.
    if has_table_privilege('anon', 'public.discount_claims', 'select')
       or has_table_privilege('authenticated', 'public.discount_claims', 'select')
       or has_table_privilege('anon', 'public.discount_claims', 'insert')
       or has_table_privilege('authenticated', 'public.discount_claims', 'insert') then
      v_open := v_open || 'table discount_claims (holds claimed phone numbers)';
    end if;
  end if;

  -- ---- both functions, and who can call them -------------------------------
  foreach fn in array array['discount_claim', 'discount_release'] loop
    select count(*) into v_n
      from pg_proc p join pg_namespace ns on ns.oid = p.pronamespace
     where ns.nspname = 'public' and p.proname = fn;
    if v_n = 0 then
      v_missing := v_missing || ('function ' || fn);
      continue;
    end if;

    -- Checked per overload, because a REVOKE names a signature: a second
    -- overload would quietly keep the default grant to PUBLIC.
    select count(*) into v_n
      from pg_proc p join pg_namespace ns on ns.oid = p.pronamespace
     where ns.nspname = 'public' and p.proname = fn
       and (has_function_privilege('anon', p.oid, 'execute')
         or has_function_privilege('authenticated', p.oid, 'execute'));
    if v_n > 0 then v_open := v_open || ('function ' || fn); end if;

    -- The other direction: a lock-down that also locked out the server would
    -- break checkout, and is just as much a failure.
    select count(*) into v_n
      from pg_proc p join pg_namespace ns on ns.oid = p.pronamespace
     where ns.nspname = 'public' and p.proname = fn
       and has_function_privilege('service_role', p.oid, 'execute');
    if v_n = 0 then
      v_missing := v_missing || ('EXECUTE for service_role on ' || fn);
    end if;
  end loop;

  -- ---- the verdict ---------------------------------------------------------
  if array_length(v_open, 1) > 0 then
    raise warning 'REACHABLE BY anon/authenticated: %', array_to_string(v_open, ', ');
  end if;
  if array_length(v_missing, 1) > 0 then
    raise warning '0077 IS NOT FULLY IN PLACE, missing: %', array_to_string(v_missing, ', ');
  end if;

  if array_length(v_open, 1) is null and array_length(v_missing, 1) is null then
    raise notice '0077: discount_claims and both functions are in place, and nothing is reachable by anon or authenticated. Nothing to do.';
  else
    raise notice 'Re-apply supabase/migrations/0077_discount_claim.sql. Every statement in it is idempotent — create table if not exists, create unique index if not exists, enable row level security, create or replace function, then the revokes and grants — so running it again restores whatever was lost and changes nothing that is already right.';
  end if;
end $$;
