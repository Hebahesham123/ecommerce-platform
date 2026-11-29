-- A catalogue small enough to read and awkward enough to be worth testing.
--
-- Every row here exists to drive one branch of a migration. Nothing is
-- "typical data": the point of a fixture is the edge, and production is 4,410
-- variants of exactly these shapes.
--
-- created_at is set explicitly throughout, because "the earliest variant"
-- decides a product's vendor, type and description, and a fixture whose order
-- depends on insert speed is a fixture that passes by luck.

begin;

-- More than one location, so every variant has several inventory_levels rows.
-- 0072 counted variants through a join with this table and reported every
-- deleted product as having "2 variants"; a one-location fixture would never
-- have shown it.
--
-- Neither of these is the default: an earlier migration already created the
-- shop's default location, and a trigger allows only one, so asking for a
-- second default would either fail or silently demote the real one.
insert into public.locations (id, name, code, is_default)
values ('11111111-1111-1111-1111-111111111111', 'Main', 'MAIN', false),
       ('22222222-2222-2222-2222-222222222222', 'Branch', 'BR', false)
on conflict (id) do nothing;

-- ---- A. non-numeric options, and every awkward image list -------------------
-- Three shades of a lipstick. The option values are words, so the option is
-- called "Option" rather than "Size".
insert into public.inventory_items
  (id, product_name, variant_title, sku, price, status, vendor, product_type,
   description, tags, image_url, images, created_at)
values
  -- The earliest variant: its vendor, type and description become the
  -- product's. It is also a DRAFT, while another variant is active, so the
  -- product must end up active.
  ('aaaaaaaa-0000-0000-0000-000000000001', 'Matte Lipstick', 'Nude 04', 'LIP-N04', 250,
   'draft', 'Earliest Vendor', 'Lipstick', 'The earliest description.',
   '["lips","matte"]'::jsonb,
   'https://img.test/u1.jpg',
   -- u1 twice, a blank entry, and a whitespace-only entry: the new model can
   -- hold none of those, so all three must collapse away.
   '["https://img.test/u1.jpg","https://img.test/u2.jpg","https://img.test/u1.jpg","","   ","https://img.test/u3.jpg"]'::jsonb,
   '2024-01-01 10:00:00+00'),

  -- image_url is NOT images[0]. It has to end up first, because every reader
  -- treats it as the picture that represents the variant.
  ('aaaaaaaa-0000-0000-0000-000000000002', 'Matte Lipstick', 'Red 12', 'LIP-R12', 250,
   'active', 'Later Vendor', 'Other Type', 'A later description.',
   '["lips"]'::jsonb,
   'https://img.test/u4.jpg',
   '["https://img.test/u2.jpg","https://img.test/u4.jpg"]'::jsonb,
   '2024-02-01 10:00:00+00'),

  -- No pictures at all.
  ('aaaaaaaa-0000-0000-0000-000000000003', 'Matte Lipstick', 'Pink 07', 'LIP-P07', 250,
   'draft', 'Later Vendor', 'Other Type', null, '[]'::jsonb,
   null, '[]'::jsonb, '2024-03-01 10:00:00+00'),

-- ---- B. numeric options → the option is called "Size" -----------------------
  ('bbbbbbbb-0000-0000-0000-000000000001', 'Cotton Tee', '38', 'TEE-38', 400,
   'active', 'Tee Co', 'Shirt', 'A tee.', '[]'::jsonb,
   'https://img.test/tee.jpg', '["https://img.test/tee.jpg"]'::jsonb,
   '2024-01-05 10:00:00+00'),
  ('bbbbbbbb-0000-0000-0000-000000000002', 'Cotton Tee', '40', 'TEE-40', 400,
   'active', 'Tee Co', 'Shirt', null, '[]'::jsonb,
   -- The same packshot as the 38. One product_images row, two variant links.
   'https://img.test/tee.jpg', '["https://img.test/tee.jpg"]'::jsonb,
   '2024-01-06 10:00:00+00'),
  ('bbbbbbbb-0000-0000-0000-000000000003', 'Cotton Tee', '42.5', 'TEE-42', 400,
   'active', 'Tee Co', 'Shirt', null, '[]'::jsonb, null, '[]'::jsonb,
   '2024-01-07 10:00:00+00'),

-- ---- C. Shopify's placeholder becomes no option at all ----------------------
  ('cccccccc-0000-0000-0000-000000000001', 'Single Thing', 'Default Title', 'SNG-1', 99,
   'active', null, null, null, '[]'::jsonb, null, '[]'::jsonb,
   '2024-01-08 10:00:00+00'),

-- ---- D. a name with spaces around it is one product, trimmed ----------------
  ('dddddddd-0000-0000-0000-000000000001', '  Spaced Name  ', 'A', 'SP-A', 50,
   'active', null, null, null, '[]'::jsonb, null, '[]'::jsonb,
   '2024-01-09 10:00:00+00'),
  ('dddddddd-0000-0000-0000-000000000002', 'Spaced Name', 'B', 'SP-B', 50,
   'active', null, null, null, '[]'::jsonb, null, '[]'::jsonb,
   '2024-01-10 10:00:00+00'),

-- ---- E. Arabic, which the handle regex must keep ----------------------------
  ('eeeeeeee-0000-0000-0000-000000000001', 'أحمر شفاه مطفي', 'Default Title', 'AR-1', 300,
   'active', null, null, null, '[]'::jsonb,
   'https://img.test/ar1.jpg', '["https://img.test/ar1.jpg"]'::jsonb,
   '2024-01-11 10:00:00+00'),

-- ---- F. every variant archived → the product is not active -----------------
  ('ffffffff-0000-0000-0000-000000000001', 'Gone Product', 'X', 'GONE-1', 10,
   'archived', null, null, null, '[]'::jsonb, null, '[]'::jsonb,
   '2024-01-12 10:00:00+00'),

-- ---- G. images holds something that is not an array ------------------------
-- The column is "jsonb not null", which does not make it an array. One row
-- like this - hand-edited, or written by something that is not the app -
-- would abort the whole migration without the guard.
  ('99999999-0000-0000-0000-000000000001', 'Scalar Images', 'Default Title', 'SCAL-1', 20,
   'active', null, null, null, '[]'::jsonb,
   'https://img.test/s1.jpg', '"not-an-array"'::jsonb,
   '2024-01-13 10:00:00+00'),
  ('99999999-0000-0000-0000-000000000002', 'Object Images', 'Default Title', 'OBJ-1', 20,
   'active', null, null, null, '[]'::jsonb,
   null, '{"a":1}'::jsonb, '2024-01-14 10:00:00+00'),

-- ---- H. a name with no letters or digits -----------------------------------
-- Handleizes to nothing. The column would take '' once and drop the second
-- such product on conflict, attaching its variants to the first one's
-- product, so both get a derived address instead.
  ('88888888-0000-0000-0000-000000000001', '💄', 'Default Title', 'EMO-1', 30,
   'active', null, null, null, '[]'::jsonb, null, '[]'::jsonb,
   '2024-01-15 10:00:00+00'),
  ('88888888-0000-0000-0000-000000000002', '★★★', 'Default Title', 'EMO-2', 30,
   'active', null, null, null, '[]'::jsonb, null, '[]'::jsonb,
   '2024-01-16 10:00:00+00');

-- Stock at both locations. A trigger from 0006 already seeded a zero row per
-- location on insert, so this updates rather than inserts.
update public.inventory_levels set on_hand = 7
 where location_id = '11111111-1111-1111-1111-111111111111';
update public.inventory_levels set on_hand = 3
 where location_id = '22222222-2222-2222-2222-222222222222';

-- ---- history that must survive a deletion ----------------------------------
-- An order that sold one of the lipsticks, and the same variant in a
-- collection and in a live stream. All three links are ON DELETE SET NULL, so
-- deleting the variant must leave the rows and lose only the link.
insert into public.store_orders
  (id, order_number, customer_name, phone, subtotal, total, payment_status, created_at)
values ('77777777-0000-0000-0000-000000000001', 'TEST-1', 'Fixture Customer',
        '01000000000', 250, 250, 'paid', now())
on conflict (id) do nothing;

insert into public.store_order_items
  (id, order_id, item_id, product_name, variant_title, sku, price, quantity)
values ('77777777-0000-0000-0000-000000000002',
        '77777777-0000-0000-0000-000000000001',
        'aaaaaaaa-0000-0000-0000-000000000001',
        'Matte Lipstick', 'Nude 04', 'LIP-N04', 250, 1)
on conflict (id) do nothing;

insert into public.collections (id, title, handle)
values ('66666666-0000-0000-0000-000000000001', 'Lips', 'lips')
on conflict (id) do nothing;

insert into public.collection_products (collection_id, item_id, product_name)
values ('66666666-0000-0000-0000-000000000001',
        'aaaaaaaa-0000-0000-0000-000000000001',
        'Matte Lipstick')
on conflict do nothing;

commit;
