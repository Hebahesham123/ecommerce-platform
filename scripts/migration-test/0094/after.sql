-- 0094's two levels, tried as the roles that actually connect.
--
-- The migration's self-test proves what the triggers DO. It runs as the owner,
-- for whom nothing is forbidden, so it cannot answer the other two questions:
-- who can reach app_brands, and whether the server can still do its job after
-- the lock-down. A regex over the file cannot answer either.

\set ON_ERROR_STOP on

-- ---- the table is locked down, and the server is not locked out ------------
do $$
declare
  ok_closed_anon   boolean := false;
  ok_closed_auth   boolean := false;
  ok_server_reads  boolean := false;
  ok_server_writes boolean := false;
  ok_server_drops  boolean := false;
  n                integer;
  brand            text;
begin
  begin
    -- A bundle id is not the shop's business to hand out, and a draft brand
    -- is an app nobody has announced.
    -- Closed means closed either way round: the REVOKE answers "permission
    -- denied", and when a rebuild has handed the grants back RLS with no
    -- policies answers with no rows. Both are closed. Rows are not.
    set local role anon;
    begin
      select count(*) into n from public.app_brands;
      ok_closed_anon := n = 0;
    exception when others then
      ok_closed_anon := sqlerrm like '%permission denied%';
    end;
    reset role;

    set local role authenticated;
    begin
      select count(*) into n from public.app_brands;
      ok_closed_auth := n = 0;
    exception when others then
      ok_closed_auth := sqlerrm like '%permission denied%';
    end;
    reset role;

    set local role service_role;
    begin
      select count(*) into n from public.app_brands;
      ok_server_reads := n >= 1;
    exception when others then
      ok_server_reads := false;
    end;

    begin
      insert into public.app_brands (name) values ('Probe brand') returning id into brand;
      ok_server_writes := brand is not null;
    exception when others then
      ok_server_writes := false;
    end;

    begin
      delete from public.app_brands where id = brand;
      ok_server_drops := true;
    exception when others then
      ok_server_drops := false;
    end;
    reset role;

    raise exception using errcode = 'P0001', message = '__after_0094_rollback__';
  exception when others then
    if sqlerrm <> '__after_0094_rollback__' then raise; end if;
  end;

  if not ok_closed_anon then
    raise exception '0094: anon can read app_brands — every shop''s bundle id is public';
  end if;
  if not ok_closed_auth then
    raise exception '0094: any signed-in shopper can read app_brands';
  end if;
  if not ok_server_reads then
    raise exception '0094: service_role cannot read app_brands — the app would have no theme';
  end if;
  if not ok_server_writes then
    raise exception '0094: service_role cannot add an app — the dashboard could never make one';
  end if;
  if not ok_server_drops then
    raise exception '0094: service_role cannot delete an app';
  end if;

  raise notice '0094: app_brands is closed to anon and authenticated, and the server can still use it';
end $$;

-- ---- one live theme per app, as the server sees it -------------------------
-- The important half is the negative: publishing in one app must not touch
-- another app's live theme. A copy of 0003's themes_single_current() would
-- pass every other check here and fail this one.
do $$
declare
  brand_a  text;
  brand_b  text;
  theme_a1 text;
  theme_a2 text;
  theme_b1 text;
  ok_one_live     boolean := false;
  ok_other_brand  boolean := false;
  ok_cascade      boolean := false;
  ok_kept         boolean := false;
  ok_first_app    boolean := false;
  n integer;
begin
  begin
    set local role service_role;

    insert into public.app_brands (name) values ('Probe A') returning id into brand_a;
    insert into public.app_brands (name) values ('Probe B') returning id into brand_b;
    insert into public.app_theme (app_id, name, is_live) values (brand_a, 'A one', true)
      returning id into theme_a1;
    insert into public.app_theme (app_id, name, is_live) values (brand_a, 'A two', false)
      returning id into theme_a2;
    insert into public.app_theme (app_id, name, is_live) values (brand_b, 'B one', true)
      returning id into theme_b1;

    update public.app_theme set is_live = true where id = theme_a2;

    select count(*) into n from public.app_theme where app_id = brand_a and is_live;
    ok_one_live := n = 1
      and exists (select 1 from public.app_theme where id = theme_a2 and is_live);

    ok_other_brand := exists (select 1 from public.app_theme where id = theme_b1 and is_live);

    select count(*) into n from public.app_theme where app_id = 'default' and is_live;
    ok_first_app := n = 1;

    delete from public.app_brands where id = brand_a;
    ok_cascade := not exists (
      select 1 from public.app_theme where id in (theme_a1, theme_a2)
    );
    ok_kept := exists (select 1 from public.app_theme where id = theme_b1)
      and exists (select 1 from public.app_theme where app_id = 'default');

    reset role;
    raise exception using errcode = 'P0001', message = '__after_0094_rollback__';
  exception when others then
    if sqlerrm <> '__after_0094_rollback__' then raise; end if;
  end;

  if not ok_one_live then
    raise exception '0094: publishing a draft did not leave exactly one live theme in its app';
  end if;
  if not ok_other_brand then
    raise exception '0094: publishing in one app unpublished another app''s live theme';
  end if;
  if not ok_first_app then
    raise exception '0094: the first app lost its live theme when another app published';
  end if;
  if not ok_cascade then
    raise exception '0094: deleting an app left its themes behind';
  end if;
  if not ok_kept then
    raise exception '0094: deleting one app deleted another app''s themes';
  end if;

  raise notice '0094: each app publishes on its own, and deleting one takes only its own themes';
end $$;

-- ---- the triggers and the key are on the tables, not just in the file ------
-- None of the above fails loudly if a trigger is missing from a store that was
-- restored from a dump: a theme would simply stop being exclusive, quietly.
do $$
declare n integer;
begin
  select count(*) into n from pg_trigger
   where tgrelid = 'public.app_theme'::regclass
     and tgname = 'app_theme_single_live_trg'
     and not tgisinternal;
  if n <> 1 then
    raise exception '0094: app_theme_single_live_trg is not on app_theme (found %)', n;
  end if;

  select count(*) into n from pg_trigger
   where tgrelid = 'public.app_brands'::regclass
     and tgname = 'app_brands_single_default_trg'
     and not tgisinternal;
  if n <> 1 then
    raise exception '0094: app_brands_single_default_trg is not on app_brands (found %)', n;
  end if;

  -- Without the cascade, deleting an app leaves themes nothing will read.
  select count(*) into n from pg_constraint
   where conname = 'app_theme_app_id_fkey'
     and confdeltype = 'c';
  if n <> 1 then
    raise exception '0094: app_theme.app_id has no cascading foreign key (found %)', n;
  end if;

  -- A second theme needs an id of its own; 0023's default was the word
  -- 'default', which is a primary-key collision the second time.
  select count(*) into n from pg_attrdef d
    join pg_attribute a on a.attrelid = d.adrelid and a.attnum = d.adnum
   where d.adrelid = 'public.app_theme'::regclass
     and a.attname = 'id'
     and pg_get_expr(d.adbin, d.adrelid) like '%gen_random_uuid%';
  if n <> 1 then
    raise exception '0094: app_theme.id still defaults to a fixed value — a second theme cannot be added';
  end if;

  if exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'app_brands') then
    raise exception '0094: app_brands has a policy — it is meant to be reachable by the server only';
  end if;

  raise notice '0094: the triggers, the cascade and the generated id are all in place';
end $$;
