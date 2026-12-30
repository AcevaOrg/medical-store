-- ============================================================
-- Medical store categories and units
-- ============================================================
-- For a database that was set up with the older (general store) SUPABASE_SETUP.sql, which added
-- categories like Groceries, Electronics and Clothing. Run this once in Supabase → SQL Editor.
-- It is safe to run again. A new database set up with the current SUPABASE_SETUP.sql already has
-- these defaults and does not need it.
--
-- 1. Adds the medical store categories and units.
-- 2. Removes the old general store defaults, but only while no medicine uses them and they still
--    have their original name. One that is still in use stays: change those medicines' category
--    (or delete the category in the app, which asks where to move its medicines).

insert into public.categories (id, name, description) values
  ('cat_tablets', 'Tablets', 'Tablets and caplets'),
  ('cat_capsules', 'Capsules', 'Capsules'),
  ('cat_syrups', 'Syrups & Suspensions', 'Syrups, suspensions and oral liquids'),
  ('cat_injections', 'Injections', 'Injections, vials, ampoules and drips'),
  ('cat_drops', 'Drops', 'Eye, ear and nose drops'),
  ('cat_creams', 'Creams & Ointments', 'Creams, ointments, gels and lotions'),
  ('cat_inhalers', 'Inhalers & Sprays', 'Inhalers, nebuliser solutions and sprays'),
  ('cat_vitamins', 'Vitamins & Supplements', 'Vitamins, minerals and supplements'),
  ('cat_baby_care', 'Baby Care & Milk', 'Baby milk, diapers and baby care'),
  ('cat_surgical', 'Surgical & First Aid', 'Syringes, bandages, cotton, gloves'),
  ('cat_devices', 'Medical Devices', 'BP monitors, glucometers, thermometers, test strips'),
  ('cat_personal_care', 'Personal Care', 'Skin, hair and hygiene products')
on conflict (id) do nothing;

insert into public.units (id, name, description) values
  ('unit-tab', 'Tablets', 'Single tablets (loose)'),
  ('unit-cap', 'Capsules', 'Single capsules (loose)'),
  ('unit-strip', 'Strips', 'Strip / blister of tablets or capsules'),
  ('unit-box', 'Boxes', 'Box / pack'),
  ('unit-bottle', 'Bottles', 'Syrup, suspension or drops bottle'),
  ('unit-tube', 'Tubes', 'Cream, ointment or gel tube'),
  ('unit-vial', 'Vials / Ampoules', 'Injection vial or ampoule'),
  ('unit-sachet', 'Sachets', 'Powder sachet (e.g. ORS)'),
  ('unit-pcs', 'Pieces', 'Single items (syringes, devices, etc.)')
on conflict (id) do nothing;

-- Old descriptions of the defaults both versions share (only if not changed by the shop).
update public.categories set description = 'Skin, hair and hygiene products'
  where id = 'cat_personal_care' and description = 'Health and beauty products';
update public.units set description = 'Box / pack' where id = 'unit-box' and description = 'Box/carton';
update public.units set description = 'Single items (syringes, devices, etc.)'
  where id = 'unit-pcs' and description = 'Individual pieces';

delete from public.categories c
using (values
  ('cat_electronics', 'Electronics'), ('cat_groceries', 'Groceries'), ('cat_clothing', 'Clothing'),
  ('cat_beverages', 'Beverages'), ('cat_home_living', 'Home & Living'), ('cat_sports', 'Sports'),
  ('cat_books', 'Books & Stationery')
) as old_default(id, name)
where c.id = old_default.id and c.name = old_default.name
  and not exists (select 1 from public.products p where p.category_id = c.id);

delete from public.units u
using (values
  ('unit-pkt', 'Packets'), ('unit-kg', 'Kilograms'), ('unit-ltr', 'Liters'),
  ('unit-dozen', 'Dozens'), ('unit-gram', 'Grams'), ('unit-ml', 'Milliliters')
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
