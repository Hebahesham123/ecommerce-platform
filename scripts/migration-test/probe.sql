-- The lock-down, proved by trying it rather than by reading the GRANT.
--
-- Both directions matter and they fail in opposite ways. If anon can read the
-- new tables, the catalogue's internals are on the public internet through
-- PostgREST. If service_role cannot, the shop is down - RLS with no policies
-- and no grant is a table nobody can read, and that is exactly how the first
-- version of this looked.

do $$
declare
  t      text;
  n      bigint;
  tables text[] := array['products', 'product_options', 'product_images',
                         'variant_images', 'product_handle_redirects'];
  leaked text[] := '{}';
  closed text[] := '{}';
begin
  -- ---- anon must not be able to read any of them ---------------------------
  foreach t in array tables loop
    begin
      -- Re-set inside the loop on purpose: catching an exception rolls back to
      -- the implicit savepoint, and SET LOCAL is rolled back with it.
      set local role anon;
      execute format('select count(*) from public.%I', t) into n;
      -- Reaching here means anon still holds SELECT. It may have returned 0
      -- rows because RLS has no policy, but the privilege is the thing the
      -- migration set out to remove.
      leaked := leaked || t;
    exception when insufficient_privilege then
      null;  -- as intended
    end;
  end loop;
  reset role;

  -- ---- the role the app connects as must be able to -------------------------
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
    raise exception 'anon still has read access to: %', array_to_string(leaked, ', ');
  end if;
  if array_length(closed, 1) > 0 then
    raise exception 'service_role cannot read: % - the shop would be down', array_to_string(closed, ', ');
  end if;

  raise notice 'probe: anon is locked out of all five tables, service_role can read all five';
end $$;

-- The functions 0073 adds must not be SECURITY DEFINER. They are triggers;
-- there is nothing for them to elevate.
do $$
declare
  v_bad text;
begin
  select string_agg(p.proname, ', ') into v_bad
    from pg_proc p
    join pg_namespace ns on ns.oid = p.pronamespace
   where ns.nspname = 'public'
     and p.prosecdef
     and p.proname in ('sync_variant_image_columns', 'sync_product_columns',
                       'keep_old_handle', 'handle_not_a_redirect',
                       'attach_variant_to_product');
  if v_bad is not null then
    raise exception '0073 added SECURITY DEFINER function(s): %', v_bad;
  end if;
  raise notice 'probe: none of 0073''s functions is SECURITY DEFINER';
end $$;

-- A sweep over everything else, reported and not enforced: this database is
-- built from migrations rather than restored from a dump, so what anon can
-- execute here is a property of the whole history, not of the migration under
-- test. Worth printing - it is how the 20 open functions were found - but it
-- is not this test's verdict to give.
do $$
declare
  v_open text;
begin
  select string_agg(p.proname, ', ' order by p.proname) into v_open
    from pg_proc p
    join pg_namespace ns on ns.oid = p.pronamespace
   where ns.nspname = 'public'
     and p.prosecdef
     and has_function_privilege('anon', p.oid, 'execute');
  if v_open is null then
    raise notice 'probe: no SECURITY DEFINER function in public is executable by anon';
  else
    raise warning 'anon can execute SECURITY DEFINER function(s): %', v_open;
  end if;
end $$;
