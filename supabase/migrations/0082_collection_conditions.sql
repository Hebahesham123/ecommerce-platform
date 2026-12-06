-- Collections, the way Shopify has them: manual, or automated by conditions.
--
-- ⚠️ This changes the database. Take a backup first.
--
-- Before this a rule-based collection had ONE rule: a category, a vendor or a
-- tag, equal to any of a comma-separated list. Shopify's automated collection
-- is a list of conditions over many fields (title, type, vendor, tag, price,
-- compare-at price, stock, variant title…) with relations (is equal to,
-- contains, starts with, greater than, is empty…), and products must match
-- ALL of them or ANY of them. It also has a product sort order.
--
--   rules         [{column, relation, condition}], the conditions
--   disjunctive   false = all conditions, true = any condition
--   products_sort Shopify's values: best-selling, title-ascending, …, manual
--   rule_type     gains 'smart' (automated); manual stays manual
--
-- Every existing rule-based collection becomes 'smart' with the conditions it
-- always meant - "<field> is equal to <value>" for each of its values, matched
-- on ANY - so not one collection changes what it holds. Their product order is
-- kept too: manual collections stay 'manual' (the merchant's order), and the
-- rule-based ones keep the order the shop showed, oldest first. New
-- collections start on 'best-selling', Shopify's default.
--
-- rule_value is left in place (unused from now on) so this can be undone by
-- reading it back. The app still understands the old shape when reading.

begin;

alter table public.collections
  add column if not exists rules jsonb not null default '[]'::jsonb,
  add column if not exists disjunctive boolean not null default false,
  add column if not exists products_sort text not null default 'best-selling';

alter table public.collections drop constraint if exists collections_rule_type_check;
alter table public.collections
  add constraint collections_rule_type_check
  check (rule_type in ('manual', 'smart', 'category', 'vendor', 'tag'));

alter table public.collections drop constraint if exists collections_products_sort_check;
alter table public.collections
  add constraint collections_products_sort_check
  check (products_sort in ('manual', 'best-selling', 'title-ascending', 'title-descending',
                           'price-descending', 'price-ascending', 'created-descending',
                           'created-ascending'));

-- The order customers see today.
update public.collections set products_sort = 'manual' where rule_type = 'manual';
update public.collections set products_sort = 'created-ascending' where rule_type <> 'manual';

-- Each old rule as the conditions it meant.
update public.collections c
   set rules = coalesce((
         select jsonb_agg(jsonb_build_object(
                  'column', c.rule_type,
                  'relation', 'equals',
                  'condition', btrim(v)) order by ord)
           from unnest(string_to_array(coalesce(c.rule_value, ''), ',')) with ordinality as u(v, ord)
          where btrim(v) <> ''
       ), '[]'::jsonb),
       disjunctive = true,
       rule_type = 'smart'
 where c.rule_type in ('category', 'vendor', 'tag');

commit;
