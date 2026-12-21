-- Probe for 0102, run after the migration is applied.
--
-- The migration's own self-test runs as the OWNER, for whom RLS and grants do
-- not apply -- so it can only prove the shape. This runs as the roles the app
-- actually connects as, which is the only way to know the lock is real.

do $probe$
declare
  n int;
  blocked boolean;
begin
  -- ---- anon and authenticated are shut out -------------------------------
  --
  -- Either answer counts as closed: zero rows (RLS with no policies) or a
  -- refusal (the grant is gone). Both are checked because they do not survive
  -- the same things -- 02-after-restore.sql grants all on all tables back to
  -- service_role and a dump restores --no-privileges, so after a rebuild the
  -- grant may well be there and RLS is what is still holding.
  insert into public.store_pages (handle, title, body)
    values ('probe-page', 'Probe', '<p>x</p>');

  for n in 1..1 loop
    begin
      set local role anon;
      select count(*) into n from public.store_pages;
      blocked := (n = 0);
      reset role;
    exception
      when insufficient_privilege then
        reset role;
        blocked := true;
    end;
  end loop;
  if not blocked then
    raise exception '__after_0102_fail__ anon can read store_pages';
  end if;

  begin
    set local role authenticated;
    select count(*) into n from public.store_pages;
    blocked := (n = 0);
    reset role;
  exception
    when insufficient_privilege then
      reset role;
      blocked := true;
  end;
  if not blocked then
    raise exception '__after_0102_fail__ a signed-in shopper can read store_pages';
  end if;

  -- A shopper must not be able to write one either: a page is published to the
  -- shop front, so an insert here is content on the website.
  begin
    set local role authenticated;
    insert into public.store_pages (handle, title)
      values ('probe-injected', 'Injected');
    reset role;
    raise exception '__after_0102_fail__ a signed-in shopper can write a page';
  exception
    when insufficient_privilege then reset role;
    when others then
      reset role;
      if sqlerrm like '__after_0102_fail__%' then raise; end if;
  end;

  -- ---- service_role, which is what the app uses, still works -------------
  begin
    set local role service_role;
    select count(*) into n from public.store_pages where handle = 'probe-page';
    if n <> 1 then
      reset role;
      raise exception '__after_0102_fail__ service_role cannot read store_pages';
    end if;
    update public.store_pages set title = 'Probe 2' where handle = 'probe-page';
    delete from public.store_pages where handle = 'probe-page';
    reset role;
  exception
    when insufficient_privilege then
      reset role;
      raise exception '__after_0102_fail__ service_role is locked out of store_pages';
  end;

  -- ---- the shape the storefront depends on -------------------------------
  select count(*) into n
    from pg_indexes
   where schemaname = 'public' and indexname = 'store_pages_handle_idx';
  if n <> 1 then
    raise exception '__after_0102_fail__ the handle unique index is missing';
  end if;

  -- No kind column. /policies/<handle> belongs to Settings > Policies; two
  -- sources for one URL is the bug this table was trimmed to avoid.
  select count(*) into n
    from information_schema.columns
   where table_schema = 'public' and table_name = 'store_pages' and column_name = 'kind';
  if n <> 0 then
    raise exception '__after_0102_fail__ store_pages has a kind column';
  end if;

  select count(*) into n
    from pg_trigger
   where tgrelid = 'public.store_pages'::regclass and tgname = 'store_pages_touch';
  if n <> 1 then
    raise exception '__after_0102_fail__ the updated_at trigger is not attached';
  end if;

  select count(*) into n from pg_policies
   where schemaname = 'public' and tablename = 'store_pages';
  if n <> 0 then
    raise exception '__after_0102_fail__ store_pages grew % polic(ies)', n;
  end if;

  -- Nothing was seeded: the handles are offered in the dashboard, the words
  -- are hers. A page nobody wrote would be live on the shop front.
  select count(*) into n from public.store_pages;
  if n <> 0 then
    raise exception '__after_0102_fail__ % row(s) left behind; 0102 seeds nothing', n;
  end if;

  raise exception '__after_0102_rollback__';
exception
  when others then
    if sqlerrm = '__after_0102_rollback__' then
      raise notice '0102 probe passed';
      return;
    end if;
    raise;
end
$probe$;
