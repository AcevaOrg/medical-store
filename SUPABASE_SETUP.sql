-- Enable UUID extension
create extension if not exists "uuid-ossp";
-- Needed for gen_random_uuid()
create extension if not exists "pgcrypto";

-- Categories Table
create table if not exists public.categories (
  id text primary key,
  name text not null,
  description text
);

-- Units Table
create table if not exists public.units (
  id text primary key,
  name text not null unique,
  description text
);

-- Products Table
create table if not exists public.products (
  id text primary key,
  sku text not null,
  name text not null,
  description text,
  category_id text references public.categories(id),
  unit_id text references public.units(id),
  cost_price numeric not null default 0,
  selling_price numeric not null default 0,
  stock_quantity integer not null default 0,
  low_stock_threshold integer not null default 0
);

-- If upgrading an existing database, ensure key product columns exist.
alter table public.products add column if not exists category_id text;
alter table public.products add column if not exists unit_id text;

-- Add inventory tracking columns
alter table public.products add column if not exists expiry_date date;
alter table public.products add column if not exists barcode text;
alter table public.products add column if not exists barcode_enabled boolean not null default false;

-- Customers Table (Digi Khata)
create table if not exists public.customers (
  id text primary key,
  name text not null,
  phone text not null,
  address text not null,
  nic text, -- National Identity Card (optional)
  created_at timestamp with time zone default timezone('utc'::text, now()) not null,
  total_credit numeric not null default 0,
  total_paid numeric not null default 0,
  balance numeric not null default 0
);

alter table public.customers add column if not exists nic text;
alter table public.customers add column if not exists total_credit numeric not null default 0;
alter table public.customers add column if not exists total_paid numeric not null default 0;
alter table public.customers add column if not exists balance numeric not null default 0;

-- Customer Transactions Table (Credit Ledger)
create table if not exists public.customer_transactions (
  id text primary key,
  customer_id text references public.customers(id) on delete cascade,
  order_id text, -- Link to order if it's a credit sale
  type text not null, -- 'credit' or 'payment'
  amount numeric not null default 0,
  payment_method text, -- 'cash' or 'card' for repayments
  card_fee_rate numeric default 0,
  card_fee_amount numeric default 0,
  total_charged numeric,
  description text,
  created_at timestamp with time zone default timezone('utc'::text, now()) not null
);

alter table public.customer_transactions add column if not exists order_id text;
alter table public.customer_transactions add column if not exists payment_method text;
alter table public.customer_transactions add column if not exists card_fee_rate numeric default 0;
alter table public.customer_transactions add column if not exists card_fee_amount numeric default 0;
alter table public.customer_transactions add column if not exists total_charged numeric;

-- Customer Reminders Table (Udhaar reminders)
create table if not exists public.customer_reminders (
  id text primary key,
  customer_id text references public.customers(id) on delete cascade,
  frequency text not null, -- 'daily' | 'weekly' | 'monthly'
  next_reminder_date date not null,
  is_active boolean not null default true,
  note text,
  created_at timestamp with time zone default timezone('utc'::text, now()) not null,
  last_triggered_at timestamp with time zone
);

alter table public.customer_reminders add column if not exists frequency text;
alter table public.customer_reminders add column if not exists next_reminder_date date;
alter table public.customer_reminders add column if not exists is_active boolean not null default true;
alter table public.customer_reminders add column if not exists note text;
alter table public.customer_reminders add column if not exists last_triggered_at timestamp with time zone;

-- Suppliers Table
create table if not exists public.suppliers (
  id text primary key,
  name text not null,
  phone text not null,
  address text not null,
  contact_person text,
  notes text,
  created_at timestamp with time zone default timezone('utc'::text, now()) not null,
  total_purchased numeric not null default 0,
  total_paid numeric not null default 0,
  balance numeric not null default 0
);

alter table public.suppliers add column if not exists contact_person text;
alter table public.suppliers add column if not exists notes text;
alter table public.suppliers add column if not exists total_purchased numeric not null default 0;
alter table public.suppliers add column if not exists total_paid numeric not null default 0;
alter table public.suppliers add column if not exists balance numeric not null default 0;

-- Supplier Purchases Table
create table if not exists public.supplier_purchases (
  id text primary key,
  supplier_id text references public.suppliers(id) on delete cascade,
  description text not null,
  amount numeric not null default 0,
  purchase_date date not null,
  invoice_number text,
  created_at timestamp with time zone default timezone('utc'::text, now()) not null
);

alter table public.supplier_purchases add column if not exists purchase_date date;
alter table public.supplier_purchases add column if not exists invoice_number text;

-- Supplier Payment Schedules Table
create table if not exists public.supplier_payment_schedules (
  id text primary key,
  supplier_id text references public.suppliers(id) on delete cascade,
  frequency text not null, -- 'daily' | 'weekly' | 'monthly'
  next_payment_date date not null,
  amount numeric not null default 0,
  is_active boolean not null default true,
  note text,
  created_at timestamp with time zone default timezone('utc'::text, now()) not null,
  last_paid_at timestamp with time zone
);

alter table public.supplier_payment_schedules add column if not exists frequency text;
alter table public.supplier_payment_schedules add column if not exists next_payment_date date;
alter table public.supplier_payment_schedules add column if not exists amount numeric not null default 0;
alter table public.supplier_payment_schedules add column if not exists is_active boolean not null default true;
alter table public.supplier_payment_schedules add column if not exists note text;
alter table public.supplier_payment_schedules add column if not exists last_paid_at timestamp with time zone;

-- Orders Table
create table if not exists public.orders (
  id text primary key,
  created_at timestamp with time zone default timezone('utc'::text, now()) not null,
  cashier_id text,
  cashier_name text,
  subtotal numeric not null default 0,
  tax_amount numeric not null default 0,
  discount_amount numeric not null default 0,
  total_amount numeric not null default 0,
  payment_method text, -- 'cash', 'card', 'transfer', 'credit'
  status text default 'completed', -- 'completed', 'refunded', 'credit'
  amount_tendered numeric,
  change_given numeric,
  -- Client info (for receipts)
  client_name text,
  client_phone text,
  -- Transfer payment details
  transfer_type text, -- 'bank', 'jazzcash', 'easypaisa'
  transaction_id text,
  -- Credit sale customer link
  customer_id text references public.customers(id),
  -- Card fee
  card_fee_amount numeric default 0,
  card_fee_rate numeric default 0
);

alter table public.orders add column if not exists client_name text;
alter table public.orders add column if not exists client_phone text;
alter table public.orders add column if not exists transfer_type text;
alter table public.orders add column if not exists transaction_id text;
alter table public.orders add column if not exists customer_id text references public.customers(id);
alter table public.orders add column if not exists card_fee_amount numeric default 0;
alter table public.orders add column if not exists card_fee_rate numeric default 0;

-- Order Items Table
create table if not exists public.order_items (
  id text primary key,
  order_id text references public.orders(id),
  product_id text references public.products(id),
  product_name text,
  product_sku text,
  quantity integer not null default 1,
  unit_price_at_sale numeric not null,
  discount_amount numeric default 0
);
-- Cost price at the time of sale, so profit reports stay correct when a product's cost changes later.
alter table public.order_items add column if not exists unit_cost_at_sale numeric;

-- Store Settings Table
create table if not exists public.store_settings (
  id integer primary key default 1,
  store_name text,
  address text,
  phone text,
  tax_rate numeric default 0,
  card_fee_percent numeric default 2,
  receipt_footer_message text,
  allow_negative_stock boolean default false,
  logo text
);

alter table public.store_settings add column if not exists card_fee_percent numeric default 2;

-- Insert default settings
insert into public.store_settings (id, store_name, address, phone, tax_rate, card_fee_percent, receipt_footer_message, allow_negative_stock)
values (1, 'Medical Store', '', '', 0, 2, 'Thank you for your visit. Get well soon!', false)
on conflict (id) do nothing;

update public.store_settings set card_fee_percent = 2 where id = 1;

-- Insert default categories (medical store). Keep in step with SAMPLE_CATEGORIES in StoreContext.tsx.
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

-- Insert default units (medical store). Keep in step with SAMPLE_UNITS in StoreContext.tsx.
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

-- Earlier versions of this file added general-store categories and units. Remove those defaults
-- from a database set up with them, but only while no product uses them and they still have their
-- original name (one the shop renamed or uses is kept). Pieces, Boxes and Milliliters are medical
-- defaults too, so they stay.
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
  ('unit-dozen', 'Dozens'), ('unit-gram', 'Grams')
) as old_default(id, name)
where u.id = old_default.id and u.name = old_default.name
  and not exists (select 1 from public.products p where p.unit_id = u.id);

-- Deleting a product or customer that already appears on sales used to fail in the database
-- (and the app kept retrying). Sales keep their own copy of the product name/SKU and customer
-- name, so the link can safely be cleared instead.
alter table public.order_items drop constraint if exists order_items_product_id_fkey;
alter table public.order_items
  add constraint order_items_product_id_fkey
  foreign key (product_id) references public.products(id) on delete set null;

alter table public.orders drop constraint if exists orders_customer_id_fkey;
alter table public.orders
  add constraint orders_customer_id_fkey
  foreign key (customer_id) references public.customers(id) on delete set null;

-- Enable Row Level Security (RLS)
alter table public.categories enable row level security;
alter table public.units enable row level security;
alter table public.products enable row level security;
alter table public.customers enable row level security;
alter table public.customer_transactions enable row level security;
alter table public.customer_reminders enable row level security;
alter table public.suppliers enable row level security;
alter table public.supplier_purchases enable row level security;
alter table public.supplier_payment_schedules enable row level security;
alter table public.orders enable row level security;
alter table public.order_items enable row level security;
alter table public.store_settings enable row level security;

-- ============================================================
-- User Roles Table (For real authentication)
-- ============================================================
create table if not exists public.user_roles (
  id uuid primary key default gen_random_uuid(),
  user_id uuid references auth.users(id) on delete cascade not null,
  email text not null,
  role text not null check (role in ('admin', 'cashier', 'frontdesk')),
  full_name text,
  created_at timestamp with time zone default timezone('utc'::text, now()) not null,
  unique(user_id),
  unique(email)
);

-- Existing databases were created with a constraint that rejected 'frontdesk'.
alter table public.user_roles drop constraint if exists user_roles_role_check;
alter table public.user_roles
  add constraint user_roles_role_check check (role in ('admin', 'cashier', 'frontdesk'));

alter table public.user_roles enable row level security;

-- ============================================================
-- Admin check helper
-- Lives in a private schema that the REST API does not expose, so it can't be
-- called through /rest/v1/rpc/is_admin. SECURITY DEFINER avoids policy recursion.
-- ============================================================
create schema if not exists private;
revoke all on schema private from public, anon;
grant usage on schema private to authenticated;

-- Policies that reference the old public.is_admin() must go before it can be dropped.
drop policy if exists "Admins can read all roles" on public.user_roles;
drop policy if exists "Allow admins to write store_settings" on public.store_settings;
drop policy if exists "Admins can insert store_settings" on public.store_settings;
drop policy if exists "Admins can update store_settings" on public.store_settings;
drop policy if exists "Admins can delete store_settings" on public.store_settings;

create or replace function private.is_admin()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists(
    select 1
    from public.user_roles
    where user_id = (select auth.uid())
      and role = 'admin'
  );
$$;

revoke execute on function private.is_admin() from public, anon;
grant execute on function private.is_admin() to authenticated;

drop function if exists public.is_admin();

-- Staff check helper: true when the signed-in login has a role in this store (a row in user_roles).
-- Every data table below is limited to staff. Before this, "signed in" was enough, and Supabase lets
-- anyone create a login unless "Allow new users to sign up" is turned off (see README), so a stranger
-- holding the public key from the app could read and change everything.
create or replace function private.is_staff()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists(
    select 1
    from public.user_roles
    where user_id = (select auth.uid())
  );
$$;

revoke execute on function private.is_staff() from public, anon;
grant execute on function private.is_staff() to authenticated;

-- Roles must be linked to the login by id (the app used to also find them by email, which the new
-- rule does not accept). This links any role saved under an email to that login's id.
update public.user_roles r
set user_id = u.id
from auth.users u
where lower(u.email) = lower(r.email)
  and r.user_id is distinct from u.id
  and not exists (select 1 from public.user_roles other where other.user_id = u.id and other.id <> r.id);

-- Logins that still have NO role (they lose access with the rule above). Run this to see them,
-- and delete them under Authentication > Users, or give them a role from Settings > Users:
--   select u.email, u.created_at from auth.users u
--   left join public.user_roles r on r.user_id = u.id where r.id is null;

-- user_roles: users can read their own row, admins can read all.
drop policy if exists "Users can read their own role" on public.user_roles;
drop policy if exists "Users can read role by email" on public.user_roles;

create policy "Users can read their own role" on public.user_roles
  for select
  to authenticated
  using ((select auth.uid()) = user_id);

-- Allows a user to read their own role row even if user_id mapping was inserted incorrectly,
-- without allowing reading other users' roles.
create policy "Users can read role by email" on public.user_roles
  for select
  to authenticated
  using (email = ((select auth.jwt()) ->> 'email'));

create policy "Admins can read all roles" on public.user_roles
  for select
  to authenticated
  using ((select private.is_admin()));

-- ============================================================
-- Data tables: staff only (a login with a role in user_roles).
-- The old "Allow public access" policies (USING (true)) let anyone holding the
-- public anon key read and change every table. They are removed here.
-- ============================================================
drop policy if exists "Allow public access to categories" on public.categories;
drop policy if exists "Allow public access to units" on public.units;
drop policy if exists "Allow public access to products" on public.products;
drop policy if exists "Allow public access to customers" on public.customers;
drop policy if exists "Allow public access to customer_transactions" on public.customer_transactions;
drop policy if exists "Allow public access to customer_reminders" on public.customer_reminders;
drop policy if exists "Allow public access to suppliers" on public.suppliers;
drop policy if exists "Allow public access to supplier_purchases" on public.supplier_purchases;
drop policy if exists "Allow public access to supplier_payment_schedules" on public.supplier_payment_schedules;
drop policy if exists "Allow public access to orders" on public.orders;
drop policy if exists "Allow public access to order_items" on public.order_items;
drop policy if exists "Allow public access to store_settings" on public.store_settings;

drop policy if exists "Authenticated access to categories" on public.categories;
drop policy if exists "Authenticated access to units" on public.units;
drop policy if exists "Authenticated access to products" on public.products;
drop policy if exists "Authenticated access to customers" on public.customers;
drop policy if exists "Authenticated access to customer_transactions" on public.customer_transactions;
drop policy if exists "Authenticated access to customer_reminders" on public.customer_reminders;
drop policy if exists "Authenticated access to suppliers" on public.suppliers;
drop policy if exists "Authenticated access to supplier_purchases" on public.supplier_purchases;
drop policy if exists "Authenticated access to supplier_payment_schedules" on public.supplier_payment_schedules;
drop policy if exists "Authenticated access to orders" on public.orders;
drop policy if exists "Authenticated access to order_items" on public.order_items;
drop policy if exists "Authenticated can read store_settings" on public.store_settings;

create policy "Authenticated access to categories" on public.categories
  for all to authenticated
  using ((select private.is_staff())) with check ((select private.is_staff()));
create policy "Authenticated access to units" on public.units
  for all to authenticated
  using ((select private.is_staff())) with check ((select private.is_staff()));
create policy "Authenticated access to products" on public.products
  for all to authenticated
  using ((select private.is_staff())) with check ((select private.is_staff()));
create policy "Authenticated access to customers" on public.customers
  for all to authenticated
  using ((select private.is_staff())) with check ((select private.is_staff()));
create policy "Authenticated access to customer_transactions" on public.customer_transactions
  for all to authenticated
  using ((select private.is_staff())) with check ((select private.is_staff()));
create policy "Authenticated access to customer_reminders" on public.customer_reminders
  for all to authenticated
  using ((select private.is_staff())) with check ((select private.is_staff()));
create policy "Authenticated access to suppliers" on public.suppliers
  for all to authenticated
  using ((select private.is_staff())) with check ((select private.is_staff()));
create policy "Authenticated access to supplier_purchases" on public.supplier_purchases
  for all to authenticated
  using ((select private.is_staff())) with check ((select private.is_staff()));
create policy "Authenticated access to supplier_payment_schedules" on public.supplier_payment_schedules
  for all to authenticated
  using ((select private.is_staff())) with check ((select private.is_staff()));
create policy "Authenticated access to orders" on public.orders
  for all to authenticated
  using ((select private.is_staff())) with check ((select private.is_staff()));
create policy "Authenticated access to order_items" on public.order_items
  for all to authenticated
  using ((select private.is_staff())) with check ((select private.is_staff()));

-- Store settings: every staff member reads them (receipts need the store name),
-- only admins can change them.
create policy "Authenticated can read store_settings" on public.store_settings
  for select to authenticated
  using ((select private.is_staff()));
create policy "Admins can insert store_settings" on public.store_settings
  for insert to authenticated
  with check ((select private.is_admin()));
create policy "Admins can update store_settings" on public.store_settings
  for update to authenticated
  using ((select private.is_admin())) with check ((select private.is_admin()));
create policy "Admins can delete store_settings" on public.store_settings
  for delete to authenticated
  using ((select private.is_admin()));

-- Not covered by SQL: turn on "Leaked password protection" in the Supabase dashboard
-- (Authentication > Policies / Password security).

-- Create indexes for better query performance
create index if not exists idx_products_category on public.products(category_id);
create index if not exists idx_orders_created_at on public.orders(created_at);
create index if not exists idx_orders_customer_id on public.orders(customer_id);
create index if not exists idx_order_items_order_id on public.order_items(order_id);
create index if not exists idx_customer_transactions_customer_id on public.customer_transactions(customer_id);
create index if not exists idx_customer_reminders_customer_id on public.customer_reminders(customer_id);
create index if not exists idx_customer_reminders_next_date on public.customer_reminders(next_reminder_date);
create index if not exists idx_customers_phone on public.customers(phone);
create index if not exists idx_suppliers_phone on public.suppliers(phone);
create index if not exists idx_supplier_purchases_supplier_id on public.supplier_purchases(supplier_id);
create index if not exists idx_supplier_payment_schedules_supplier_id on public.supplier_payment_schedules(supplier_id);
create index if not exists idx_supplier_payment_schedules_next_date on public.supplier_payment_schedules(next_payment_date);

-- ============================================================
-- Table access for signed-in users
-- ============================================================
-- Newer Supabase projects no longer give the API roles access to new tables by themselves. Without
-- these grants every read by the app fails with "permission denied" (the signed-in admin is shown
-- as a cashier and nothing loads). Every table above has row level security, so the policies still
-- decide which rows a user can see or change. Nothing is granted to anon (not signed in).
grant usage on schema public to authenticated;
grant select, insert, update, delete on all tables in schema public to authenticated;
grant usage, select on all sequences in schema public to authenticated;
alter default privileges in schema public grant select, insert, update, delete on tables to authenticated;
alter default privileges in schema public grant usage, select on sequences to authenticated;
-- The server-side role the "manage-users" Edge Function uses: without this it can't read
-- user_roles, so even the admin is refused ("Only an admin can manage users").
grant usage on schema public to service_role;
grant all on all tables in schema public to service_role;
grant all on all sequences in schema public to service_role;
alter default privileges in schema public grant all on tables to service_role;
alter default privileges in schema public grant all on sequences to service_role;

-- Next: run MULTI_PC_SETUP.sql (stock movements, ledger-based totals, live updates between PCs).
