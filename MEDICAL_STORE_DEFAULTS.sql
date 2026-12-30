-- ============================================================
-- Medical store categories and units
-- ============================================================
-- For a database that was set up with the older (general store) SUPABASE_SETUP.sql, which added
-- categories like Groceries, Electronics and Clothing. Run this once in Supabase → SQL Editor.
-- It is safe to run again. A new database set up with the current SUPABASE_SETUP.sql already has
-- these defaults and does not need it.
--
-- 1. Adds the medical store categories and units (the same ones SUPABASE_SETUP.sql adds).
-- 2. Removes the old general store defaults, but only while no medicine uses them and they still
--    have their original name. One that is still in use stays: change those medicines' category
--    (or delete the category in the app, which asks where to move its medicines).

-- Only for a store with no medical categories yet (a new database, or one set up with the old
-- general-store defaults). A store that already has them, from this or an earlier version, keeps
-- its own list, and a name the store already has is never added twice (names are not unique here).
insert into public.categories (id, name, description)
select v.id, v.name, v.description
from (values
  ('cat-tablets', 'Tablets', 'Tablet medicines'),
  ('cat-capsules', 'Capsules', 'Capsule medicines'),
  ('cat-syrups', 'Syrups & Suspensions', 'Liquid oral medicines'),
  ('cat-injections', 'Injections', 'Injectable medicines'),
  ('cat-drops', 'Drops', 'Eye, ear, nose and oral drops'),
  ('cat-creams', 'Creams & Ointments', 'Applied to the skin'),
  ('cat-surgical', 'Surgical', 'Dressings and surgical supplies'),
  ('cat-baby', 'Baby Care', 'Baby food and care'),
  ('cat-personal', 'Personal Care', 'Hygiene and personal care'),
  ('cat-general', 'OTC / General', 'Over the counter and other items')
) as v(id, name, description)
where not exists (select 1 from public.categories c where lower(c.name) = 'tablets')
  and not exists (select 1 from public.categories c where lower(c.name) = lower(v.name))
on conflict (id) do nothing;

-- A unit whose id or name the store already has is skipped (an earlier version used other ids).
insert into public.units (id, name, description) values
  ('unit-pcs', 'Pieces', 'Individual pieces'),
  ('unit-tablet', 'Tablets', 'Single tablets'),
  ('unit-capsule', 'Capsules', 'Single capsules'),
  ('unit-strip', 'Strips', 'Strips of tablets or capsules'),
  ('unit-bottle', 'Bottles', 'Syrups, suspensions, drops'),
  ('unit-box', 'Boxes', 'Box or pack'),
  ('unit-tube', 'Tubes', 'Creams and ointments'),
  ('unit-vial', 'Vials/Ampoules', 'Injections'),
  ('unit-sachet', 'Sachets', 'Single sachets'),
  ('unit-ml', 'Milliliters', 'Volume in milliliters')
on conflict do nothing;

-- Old description of a default both versions share (only if not changed by the shop).
update public.units set description = 'Box or pack' where id = 'unit-box' and description = 'Box/carton';

-- The old general store categories (Personal Care stays: it is a medical store category too).
delete from public.categories c
using (values
  ('cat_electronics', 'Electronics'), ('cat_groceries', 'Groceries'), ('cat_clothing', 'Clothing'),
  ('cat_beverages', 'Beverages'), ('cat_home_living', 'Home & Living'), ('cat_sports', 'Sports'),
  ('cat_books', 'Books & Stationery')
) as old_default(id, name)
where c.id = old_default.id and c.name = old_default.name
  and not exists (select 1 from public.products p where p.category_id = c.id);

-- The old general store units (Pieces, Boxes and Milliliters are kept: they are medical defaults too).
delete from public.units u
using (values
  ('unit-pkt', 'Packets'), ('unit-kg', 'Kilograms'), ('unit-ltr', 'Liters'),
  ('unit-dozen', 'Dozens'), ('unit-gram', 'Grams')
) as old_default(id, name)
where u.id = old_default.id and u.name = old_default.name
  and not exists (select 1 from public.products p where p.unit_id = u.id);

-- What is left (old ones listed here are still used by a medicine):
select 'category' as kind, c.name, count(p.id) as medicines
from public.categories c left join public.products p on p.category_id = c.id
group by c.name
union all
select 'unit', u.name, count(p.id)
from public.units u left join public.products p on p.unit_id = u.id
group by u.name
order by 1, 2;
