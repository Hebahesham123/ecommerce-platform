-- 0096 translations, tried as they are used: a source and its translation,
-- one translation per language, the cascade, the status and origin checks,
-- themes.lineage, and only the server can reach the tables.

\set ON_ERROR_STOP on

do $$
declare
  n integer;
  src uuid;
  ok_dup        boolean := false;
  ok_status     boolean := false;
  ok_origin     boolean := false;
  ok_cascade    boolean := false;
  ok_closed     boolean := false;
  ok_server     boolean := false;
  ok_lineage    boolean := false;
begin
  begin
    insert into public.translation_sources (resource_type, resource_id, field, source_text, source_hash)
    values ('theme_key', 'dawn', 'products.product.add_to_cart', 'Add to cart', 'abcd1234')
    returning id into src;

    -- the same key twice is one row (upsert target)
    begin
      insert into public.translation_sources (resource_type, resource_id, field, source_text, source_hash)
      values ('theme_key', 'dawn', 'products.product.add_to_cart', 'Add to bag', 'ffff0000');
    exception when unique_violation then ok_dup := true;
    end;

    insert into public.content_translations (source_id, locale, value, source_hash, status)
    values (src, 'ar', 'أضف إلى السلة', 'abcd1234', 'machine');
    insert into public.content_translations (source_id, locale, value, source_hash, status)
    values (src, 'fr', 'Ajouter au panier', 'abcd1234', 'reviewed');
    select count(*) into n from public.content_translations where source_id = src;
    if n <> 2 then raise exception '0096: two languages did not make two translations (%)', n; end if;

    begin
      insert into public.content_translations (source_id, locale, value, source_hash, status)
      values (src, 'de', 'x', 'abcd1234', 'approved-ish');
    exception when check_violation then ok_status := true;
    end;

    insert into public.translation_memory (locale, source_hash, source_text, value, origin)
    values ('ar', 'abcd1234', 'Add to cart', 'أضف إلى السلة', 'ai');
    begin
      insert into public.translation_memory (locale, source_hash, source_text, value, origin)
      values ('fr', 'abcd1234', 'Add to cart', 'x', 'robot');
    exception when check_violation then ok_origin := true;
    end;

    insert into public.translation_glossary (locale, term, translation) values ('ar', 'Beauty Bar', 'Beauty Bar');

    delete from public.translation_sources where id = src;
    select count(*) into n from public.content_translations where source_id = src;
    ok_cascade := n = 0;

    -- themes.lineage is there and writable
    begin
      perform 1 from public.themes where lineage is null limit 1;
      ok_lineage := true;
    exception when others then ok_lineage := false;
    end;

    set local role anon;
    begin
      select count(*) into n from public.content_translations;
      ok_closed := n = 0;
    exception when others then ok_closed := sqlerrm like '%permission denied%';
    end;
    if ok_closed then
      begin
        select count(*) into n from public.translation_memory;
        ok_closed := n = 0;
      exception when others then ok_closed := sqlerrm like '%permission denied%';
      end;
    end if;
    reset role;

    set local role service_role;
    begin
      insert into public.translation_sources (resource_type, field, source_text, source_hash)
      values ('theme_key', 'general.search', 'Search', '11112222') returning id into src;
      insert into public.content_translations (source_id, locale, value, source_hash) values (src, 'ar', 'بحث', '11112222');
      update public.content_translations set status = 'reviewed' where source_id = src;
      select count(*) into n from public.content_translations where source_id = src and status = 'reviewed';
      ok_server := n = 1;
    exception when others then ok_server := false;
    end;
    reset role;

    raise exception using errcode = 'P0001', message = '__after_0096_rollback__';
  exception when others then
    if sqlerrm <> '__after_0096_rollback__' then raise; end if;
  end;

  if not ok_dup then raise exception '0096: the same key could be registered twice'; end if;
  if not ok_status then raise exception '0096: a status other than machine/reviewed was accepted'; end if;
  if not ok_origin then raise exception '0096: a memory origin other than ai/human was accepted'; end if;
  if not ok_cascade then raise exception '0096: deleting a source left its translations behind'; end if;
  if not ok_lineage then raise exception '0096: themes.lineage is missing'; end if;
  if not ok_closed then raise exception '0096: anon can read the translation tables'; end if;
  if not ok_server then raise exception '0096: service_role cannot write translations'; end if;

  if exists (select 1 from pg_policies where schemaname = 'public'
              and tablename in ('translation_sources','content_translations','translation_memory','translation_glossary')) then
    raise exception '0096: a translation table has a policy — they are meant to be reachable by the server only';
  end if;
  raise notice '0096: sources, translations, memory and glossary behave, server only';
end $$;
