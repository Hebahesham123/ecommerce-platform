-- 0095 store_locales, tried as it is used: the seed, one default, the default
-- can't be unpublished or deleted, and only the server can reach the table.

\set ON_ERROR_STOP on

do $$
declare
  n integer;
  d text;
  ok_closed_anon boolean := false;
  ok_closed_auth boolean := false;
  ok_server      boolean := false;
  ok_unpublish   boolean := false;
  ok_delete      boolean := false;
  ok_shape       boolean := false;
begin
  -- the seed: English default, Arabic published
  select count(*) into n from public.store_locales where code = 'en' and is_default and published;
  if n <> 1 then raise exception '0095: English is not the published default'; end if;
  select count(*) into n from public.store_locales where code = 'ar' and published and not is_default;
  if n <> 1 then raise exception '0095: Arabic is not seeded as published'; end if;

  begin
    -- another default demotes the old one
    insert into public.store_locales (code, published, position) values ('fr', true, 2);
    update public.store_locales set is_default = true where code = 'fr';
    select count(*) into n from public.store_locales where is_default;
    select code into d from public.store_locales where is_default;
    if n <> 1 or d <> 'fr' then raise exception '0095: making fr the default left % defaults (%)', n, d; end if;

    -- the default can't be unpublished
    begin
      update public.store_locales set published = false where code = 'fr';
    exception when check_violation then ok_unpublish := true;
    end;
    -- nor deleted
    begin
      delete from public.store_locales where code = 'fr';
    exception when others then ok_delete := sqlerrm like '%default language%';
    end;
    -- codes are language codes
    begin
      insert into public.store_locales (code) values ('Arabic!');
    exception when check_violation then ok_shape := true;
    end;

    set local role anon;
    begin
      select count(*) into n from public.store_locales;
      ok_closed_anon := n = 0;
    exception when others then ok_closed_anon := sqlerrm like '%permission denied%';
    end;
    reset role;
    set local role authenticated;
    begin
      select count(*) into n from public.store_locales;
      ok_closed_auth := n = 0;
    exception when others then ok_closed_auth := sqlerrm like '%permission denied%';
    end;
    reset role;
    set local role service_role;
    begin
      insert into public.store_locales (code, published) values ('de', false);
      update public.store_locales set published = true where code = 'de';
      delete from public.store_locales where code = 'de';
      select count(*) into n from public.store_locales;
      ok_server := n >= 3;
    exception when others then ok_server := false;
    end;
    reset role;

    raise exception using errcode = 'P0001', message = '__after_0095_rollback__';
  exception when others then
    if sqlerrm <> '__after_0095_rollback__' then raise; end if;
  end;

  if not ok_unpublish then raise exception '0095: the default language could be unpublished'; end if;
  if not ok_delete then raise exception '0095: the default language could be deleted'; end if;
  if not ok_shape then raise exception '0095: a code that is not a language code was accepted'; end if;
  if not ok_closed_anon then raise exception '0095: anon can read store_locales'; end if;
  if not ok_closed_auth then raise exception '0095: signed-in shoppers can read store_locales'; end if;
  if not ok_server then raise exception '0095: service_role cannot manage store_locales'; end if;

  -- rolled back: the seed is as it was
  select count(*) into n from public.store_locales;
  if n <> 2 then raise exception '0095: the test left % rows behind', n; end if;
  raise notice '0095: one default, kept published and undeletable, server only';
end $$;
