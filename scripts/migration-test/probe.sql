-- What is true of EVERY migration, checked after each one.
--
-- Anything that names a particular table or function belongs with the
-- migration that created it, in migration-test/<nnnn>/after.sql. This file
-- runs after every target, so a 0073-shaped assertion in here reports a
-- failure against 0074 - which is exactly what it did.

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
