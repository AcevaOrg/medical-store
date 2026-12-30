-- Multi-PC support: run once in the Supabase SQL Editor, AFTER the new app version is installed
-- on every PC. Safe to run again. Existing stock and balances are left exactly as they are.
--
-- With two PCs selling at the same time (or offline), saving absolute figures ("stock = 7",
-- "balance = 1500") lets one PC overwrite the other. Instead:
--   * stock changes are recorded as movements ("sold 2") and applied by the database once each;
--   * customer and supplier totals are kept up to date by the database from their ledgers.
--
-- Updating the app later: when it says the database needs an update, run this whole file again.
-- It only adds what is missing. (Version 3 adds returns/exchanges and bill history, section 5;
-- version 4 adds check-in/check-out shifts, section 6. PCs still on an older app version keep
-- working with it.)
--
-- Version 5 adds supplier batches (section 7), version 6 expiry exchanges (section 8), version 7
-- locks every table to staff (section 0), version 8 adds one-call sales (section 13) and changes-only
-- syncing (section 14), version 9 tills (section 15), version 10 split payments (section 16), version 11 pack sizes (section 17), version 12 decimal quantities (section 18). This app needs version 12: until this file has been run,
-- changes are kept on the PC and upload afterwards. Install the new app on every PC FIRST, then run it.

-- ---------------------------------------------------------------------------
-- 0. Staff-only access (version 7)
-- ---------------------------------------------------------------------------
create schema if not exists private;
revoke all on schema private from public, anon;
grant usage on schema private to authenticated;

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

-- ---------------------------------------------------------------------------
-- 1. Stock movements
-- ---------------------------------------------------------------------------
create table if not exists public.stock_movements (
  id text primary key,
  product_id text not null,
  delta numeric not null,
  reason text,
  order_id text,
  created_at timestamp with time zone not null default now(),
  created_by uuid default auth.uid()
);
create index if not exists idx_stock_movements_product_id on public.stock_movements(product_id);
create index if not exists idx_stock_movements_created_at on public.stock_movements(created_at);

alter table public.stock_movements enable row level security;
drop policy if exists "Authenticated access to stock_movements" on public.stock_movements;
create policy "Authenticated access to stock_movements" on public.stock_movements
  for all to authenticated
  using ((select private.is_staff())) with check ((select private.is_staff()));

-- Applies a stock change exactly once: a retry with the same id (e.g. after the reply was lost)
-- does nothing.
create or replace function public.apply_stock_movement(
  p_id text,
  p_product_id text,
  p_delta numeric,
  p_reason text default null,
  p_order_id text default null,
  p_created_at timestamp with time zone default now()
) returns void
language plpgsql
security invoker
set search_path = public
as $$
begin
  insert into public.stock_movements (id, product_id, delta, reason, order_id, created_at)
  values (p_id, p_product_id, p_delta, p_reason, p_order_id, coalesce(p_created_at, now()))
  on conflict (id) do nothing;

  if not found then
    return; -- already applied
  end if;

  update public.products
  set stock_quantity = stock_quantity + p_delta
  where id = p_product_id;
end;
$$;

-- ---------------------------------------------------------------------------
-- 2. Customer totals follow the customer ledger
-- ---------------------------------------------------------------------------
create or replace function public.pos_adjust_customer(p_id text, p_credit numeric, p_paid numeric)
returns void
language sql
security invoker
set search_path = public
as $$
  update public.customers
  set total_credit = total_credit + p_credit,
      total_paid = total_paid + p_paid,
      balance = (total_credit + p_credit) - (total_paid + p_paid)
  where id = p_id;
$$;

-- A credit sale adds to credit; reversing a cancelled/edited credit bill takes it off credit
-- again; any other payment adds to paid. (Same rules the app uses on screen.)
create or replace function public.pos_customer_tx_totals()
returns trigger
language plpgsql
security invoker
set search_path = public
as $$
declare
  is_reversal boolean;
begin
  if tg_op <> 'INSERT' then
    is_reversal := old.type <> 'credit' and coalesce(old.description, '') ilike 'credit reversal%';
    perform public.pos_adjust_customer(
      old.customer_id,
      -(case when old.type = 'credit' then old.amount when is_reversal then -old.amount else 0 end),
      -(case when old.type <> 'credit' and not is_reversal then old.amount else 0 end)
    );
  end if;

  if tg_op <> 'DELETE' then
    is_reversal := new.type <> 'credit' and coalesce(new.description, '') ilike 'credit reversal%';
    perform public.pos_adjust_customer(
      new.customer_id,
      case when new.type = 'credit' then new.amount when is_reversal then -new.amount else 0 end,
      case when new.type <> 'credit' and not is_reversal then new.amount else 0 end
    );
  end if;

  return null;
end;
$$;

drop trigger if exists pos_customer_tx_totals on public.customer_transactions;
create trigger pos_customer_tx_totals
  after insert or update or delete on public.customer_transactions
  for each row execute function public.pos_customer_tx_totals();

-- ---------------------------------------------------------------------------
-- 3. Supplier totals follow the supplier ledger
-- ---------------------------------------------------------------------------
create or replace function public.pos_adjust_supplier(p_id text, p_purchased numeric, p_paid numeric)
returns void
language sql
security invoker
set search_path = public
as $$
  update public.suppliers
  set total_purchased = total_purchased + p_purchased,
      total_paid = total_paid + p_paid,
      balance = (total_purchased + p_purchased) - (total_paid + p_paid)
  where id = p_id;
$$;

-- Positive amounts are purchases (invoices), negative amounts are payments to the supplier.
create or replace function public.pos_supplier_purchase_totals()
returns trigger
language plpgsql
security invoker
set search_path = public
as $$
begin
  if tg_op <> 'INSERT' then
    perform public.pos_adjust_supplier(
      old.supplier_id,
      -(case when old.amount >= 0 then old.amount else 0 end),
      -(case when old.amount < 0 then -old.amount else 0 end)
    );
  end if;

  if tg_op <> 'DELETE' then
    perform public.pos_adjust_supplier(
      new.supplier_id,
      case when new.amount >= 0 then new.amount else 0 end,
      case when new.amount < 0 then -new.amount else 0 end
    );
  end if;

  return null;
end;
$$;

drop trigger if exists pos_supplier_purchase_totals on public.supplier_purchases;
create trigger pos_supplier_purchase_totals
  after insert or update or delete on public.supplier_purchases
  for each row execute function public.pos_supplier_purchase_totals();

-- ---------------------------------------------------------------------------
-- 4. Live updates between PCs (Supabase Realtime)
-- ---------------------------------------------------------------------------
do $$
declare
  t text;
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    foreach t in array array[
      'products', 'orders', 'order_items', 'customers', 'customer_transactions',
      'customer_reminders', 'suppliers', 'supplier_purchases', 'supplier_payment_schedules',
      'categories', 'units', 'store_settings', 'stock_movements'
    ] loop
      if to_regclass('public.' || t) is not null and not exists (
        select 1 from pg_publication_tables
        where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t
      ) then
        execute format('alter publication supabase_realtime add table public.%I', t);
      end if;
    end loop;
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- 5. Returns / exchanges and bill history (database version 3)
-- ---------------------------------------------------------------------------
-- A return or exchange is saved as its own bill, dated when the customer came back, and linked
-- to the bill the goods came from. Returned goods are lines with a negative quantity.
alter table public.orders add column if not exists original_order_id text references public.orders(id);
create index if not exists idx_orders_original_order_id on public.orders(original_order_id);

-- Who edited, cancelled or exchanged against a bill, when, why, and what it looked like before.
create table if not exists public.order_edit_logs (
  id text primary key,
  order_id text not null,
  edited_by text,
  edited_at timestamp with time zone not null default now(),
  changes_summary text,
  previous_order jsonb,
  previous_items jsonb
);
create index if not exists idx_order_edit_logs_order_id on public.order_edit_logs(order_id);

alter table public.order_edit_logs enable row level security;
drop policy if exists "Authenticated access to order_edit_logs" on public.order_edit_logs;
create policy "Authenticated access to order_edit_logs" on public.order_edit_logs
  for all to authenticated
  using ((select private.is_staff())) with check ((select private.is_staff()));

-- Live updates for bill history (the table did not exist yet when section 4 ran the first time).
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') and not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'order_edit_logs'
  ) then
    alter publication supabase_realtime add table public.order_edit_logs;
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- 6. Check-in / check-out shifts and day close (database version 4)
-- ---------------------------------------------------------------------------
-- One row per cashier shift: opening cash at check-in; at check-out the counted cash, what the
-- drawer should have held, the difference, and the figures behind it (frozen at check-out).
create table if not exists public.cash_shifts (
  id text primary key,
  user_id text not null,
  user_name text,
  opened_at timestamp with time zone not null default now(),
  opening_cash numeric not null default 0,
  opening_note text,
  closed_at timestamp with time zone,
  closed_by text,
  counted_cash numeric,
  expected_cash numeric,
  difference numeric,
  summary jsonb,
  denominations jsonb,
  closing_note text,
  created_at timestamp with time zone not null default now()
);
create index if not exists idx_cash_shifts_user_id on public.cash_shifts(user_id);
create index if not exists idx_cash_shifts_opened_at on public.cash_shifts(opened_at);

-- Cash into or out of a shift's drawer other than a sale: by hand, udhaar paid back in cash, or an
-- older bill cancelled/edited.
create table if not exists public.cash_movements (
  id text primary key,
  shift_id text not null,
  type text not null check (type in ('in', 'out')),
  kind text not null default 'manual',
  amount numeric not null check (amount >= 0),
  reason text,
  order_id text,
  customer_transaction_id text,
  created_by text,
  created_at timestamp with time zone not null default now()
);
create index if not exists idx_cash_movements_shift_id on public.cash_movements(shift_id);

alter table public.cash_shifts enable row level security;
drop policy if exists "Authenticated access to cash_shifts" on public.cash_shifts;
create policy "Authenticated access to cash_shifts" on public.cash_shifts
  for all to authenticated
  using ((select private.is_staff())) with check ((select private.is_staff()));

alter table public.cash_movements enable row level security;
drop policy if exists "Authenticated access to cash_movements" on public.cash_movements;
create policy "Authenticated access to cash_movements" on public.cash_movements
  for all to authenticated
  using ((select private.is_staff())) with check ((select private.is_staff()));

-- Live updates, so a shift opened or closed on one PC shows on the others.
do $$
declare
  t text;
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    foreach t in array array['cash_shifts', 'cash_movements'] loop
      if not exists (
        select 1 from pg_publication_tables
        where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t
      ) then
        execute format('alter publication supabase_realtime add table public.%I', t);
      end if;
    end loop;
  end if;
end;
$$;

-- Table access for signed-in users, for the tables this file adds (newer Supabase projects don't
-- grant it by themselves; row level security above still decides which rows). Nothing for anon.
grant usage on schema public to authenticated;
grant select, insert, update, delete on all tables in schema public to authenticated;
grant usage, select on all sequences in schema public to authenticated;
grant usage on schema public to service_role;
grant all on all tables in schema public to service_role;
grant all on all sequences in schema public to service_role;

-- ---------------------------------------------------------------------------
-- 7. Supplier batches (database version 5)
-- ---------------------------------------------------------------------------
-- One row per delivery of a product: supplier, cost, expiry and how much is left. No foreign key
-- to products, so a queued upload for a product deleted meanwhile can't get stuck.
create table if not exists public.stock_batches (
  id text primary key,
  product_id text not null,
  supplier_id text,
  purchase_id text,
  invoice_number text,
  unit_cost numeric not null default 0,
  quantity_received numeric not null default 0,
  quantity_remaining numeric not null default 0,
  expiry_date date,
  received_at timestamp with time zone not null default now(),
  note text,
  created_at timestamp with time zone not null default now()
);
create index if not exists idx_stock_batches_product_id on public.stock_batches(product_id);
create index if not exists idx_stock_batches_supplier_id on public.stock_batches(supplier_id);

alter table public.stock_batches enable row level security;
drop policy if exists "Authenticated access to stock_batches" on public.stock_batches;
create policy "Authenticated access to stock_batches" on public.stock_batches
  for all to authenticated
  using ((select private.is_staff())) with check ((select private.is_staff()));

alter table public.stock_movements add column if not exists batch_id text;
-- Which batches each bill line took its units from.
alter table public.order_items add column if not exists batch_allocations jsonb;

-- Changes a product's stock and one batch of it, exactly once per id.
create or replace function public.apply_batch_movement(
  p_id text,
  p_product_id text,
  p_batch_id text,
  p_delta numeric,
  p_reason text default null,
  p_order_id text default null,
  p_created_at timestamp with time zone default now()
) returns void
language plpgsql
security invoker
set search_path = public
as $$
begin
  insert into public.stock_movements (id, product_id, batch_id, delta, reason, order_id, created_at)
  values (p_id, p_product_id, p_batch_id, p_delta, p_reason, p_order_id, coalesce(p_created_at, now()))
  on conflict (id) do nothing;

  if not found then
    return; -- already applied
  end if;

  update public.products
  set stock_quantity = stock_quantity + p_delta
  where id = p_product_id;

  update public.stock_batches
  set quantity_remaining = quantity_remaining + p_delta
  where id = p_batch_id;
end;
$$;

-- Stock already on the shelf becomes an opening batch (no supplier).
insert into public.stock_batches (id, product_id, unit_cost, quantity_received, quantity_remaining, expiry_date)
select 'open-' || p.id, p.id, p.cost_price, p.stock_quantity, p.stock_quantity, p.expiry_date
from public.products p
where p.stock_quantity > 0
  and not exists (select 1 from public.stock_batches b where b.product_id = p.id)
on conflict (id) do nothing;

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') and not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'stock_batches'
  ) then
    alter publication supabase_realtime add table public.stock_batches;
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- 8. Expiry exchanges (database version 6)
-- ---------------------------------------------------------------------------
-- Near-expiry stock sent back to a supplier for fresh stock. One row per exchange, its lines kept
-- in `items`. There is deliberately no trigger: an exchange never changes a supplier or customer
-- balance. The stock itself moves through stock_movements like any other change.
alter table public.stock_batches add column if not exists exchange_id text;
alter table public.stock_batches add column if not exists replaces_batch_id text;

create table if not exists public.supplier_exchanges (
  id text primary key,
  supplier_id text not null,
  invoice_number text not null,
  exchange_date date not null,
  note text,
  items jsonb not null default '[]'::jsonb,
  created_by text,
  created_at timestamp with time zone not null default now()
);
create index if not exists idx_supplier_exchanges_supplier_id on public.supplier_exchanges(supplier_id);

alter table public.supplier_exchanges enable row level security;
drop policy if exists "Authenticated access to supplier_exchanges" on public.supplier_exchanges;
create policy "Authenticated access to supplier_exchanges" on public.supplier_exchanges
  for all to authenticated
  using ((select private.is_staff())) with check ((select private.is_staff()));

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
     and not exists (
       select 1 from pg_publication_tables
       where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'supplier_exchanges'
     ) then
    alter publication supabase_realtime add table public.supplier_exchanges;
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- 10. Whole-rupee bill totals (version 7)
-- ---------------------------------------------------------------------------
-- A bill's total is rounded to a whole rupee; the difference is kept so the lines still add up.
-- The discount type/value remember how the bill discount was entered (so a percentage still
-- applies when the bill is edited). Old bills keep 0 / empty.
alter table public.orders add column if not exists rounding_amount numeric not null default 0;
alter table public.orders add column if not exists bill_discount_type text;
alter table public.orders add column if not exists bill_discount_value numeric;

-- ---------------------------------------------------------------------------
-- 11. Activity log (version 7)
-- ---------------------------------------------------------------------------
-- Who cancelled or edited a bill, changed or deleted a ledger entry, deleted records or changed a
-- price. Staff can add lines and read them; nobody can change or delete a line (there is no
-- update or delete rule, and the rights are taken away as well).
create table if not exists public.activity_log (
  id text primary key,
  at timestamp with time zone not null default now(),
  user_id text,
  user_name text,
  role text,
  action text not null,
  entity text,
  entity_id text,
  summary text,
  details jsonb,
  created_at timestamp with time zone not null default now()
);
create index if not exists idx_activity_log_at on public.activity_log(at desc);
create index if not exists idx_activity_log_user on public.activity_log(user_id);
create index if not exists idx_activity_log_action on public.activity_log(action);

alter table public.activity_log enable row level security;
drop policy if exists "Staff can read activity_log" on public.activity_log;
drop policy if exists "Staff can add to activity_log" on public.activity_log;
create policy "Staff can read activity_log" on public.activity_log
  for select to authenticated
  using ((select private.is_staff()));
create policy "Staff can add to activity_log" on public.activity_log
  for insert to authenticated
  with check ((select private.is_staff()));
revoke update, delete, truncate on public.activity_log from authenticated, anon;


-- ============================================================
-- 12. One SKU, one product, on every PC
-- ============================================================
-- Two PCs adding the same SKU at the same moment would otherwise both succeed. The database now
-- refuses the second; the app shows "SKU already used on another PC" with that change.
-- If two products already share a SKU the index is NOT created (a notice says so): rename one of
-- them, then run this section again.
do $$
begin
  if exists (select 1 from public.products group by lower(btrim(sku)) having count(*) > 1) then
    raise notice 'Two products share a SKU, so the unique SKU index was not created. Rename them and run section 12 again.';
  else
    create unique index if not exists products_sku_unique on public.products (lower(btrim(sku)));
  end if;
end $$;


-- ============================================================
-- 13. One call per sale (version 8)
-- ============================================================
-- A sale used to upload as several separate requests (bill, lines, one per stock change, the
-- customer's credit entry). This saves all of it in one transaction, so a sale is either completely
-- in the cloud or not at all, and it is safe to retry: every part is skipped if it is already there.
create or replace function public.pos_record_sale(p jsonb)
returns void
language plpgsql
security invoker
set search_path = public
as $$
declare
  o jsonb := p->'order';
  m jsonb;
  t jsonb := p->'ledger';
begin
  -- A customer deleted meanwhile: keep the sale, without the link.
  if o->>'customer_id' is not null
     and not exists (select 1 from public.customers c where c.id = o->>'customer_id') then
    o := jsonb_set(o, '{customer_id}', 'null'::jsonb);
  end if;

  insert into public.orders (
    id, created_at, cashier_id, cashier_name, subtotal, tax_amount, discount_amount, total_amount,
    card_fee_amount, card_fee_rate, rounding_amount, bill_discount_type, bill_discount_value,
    payment_method, status, amount_tendered, change_given, client_name, client_phone,
    transfer_type, transaction_id, customer_id, original_order_id, till_id, bill_no, payments
  )
  select r.id, r.created_at, r.cashier_id, r.cashier_name, r.subtotal, r.tax_amount, r.discount_amount,
         r.total_amount, coalesce(r.card_fee_amount, 0), coalesce(r.card_fee_rate, 0),
         coalesce(r.rounding_amount, 0), r.bill_discount_type, r.bill_discount_value,
         r.payment_method, r.status, r.amount_tendered, r.change_given, r.client_name, r.client_phone,
         r.transfer_type, r.transaction_id, r.customer_id, r.original_order_id, r.till_id, r.bill_no, r.payments
  from jsonb_populate_record(null::public.orders, o) r
  on conflict (id) do nothing;

  -- Lines of a product deleted meanwhile keep their own name/SKU, just not the link.
  insert into public.order_items (
    id, order_id, product_id, product_name, product_sku, quantity, unit_price_at_sale,
    unit_cost_at_sale, batch_allocations, discount_amount, pack_name, units_per_pack
  )
  select r.id, r.order_id,
         case when exists (select 1 from public.products pr where pr.id = r.product_id) then r.product_id end,
         r.product_name, r.product_sku, r.quantity, r.unit_price_at_sale, r.unit_cost_at_sale,
         r.batch_allocations, coalesce(r.discount_amount, 0), r.pack_name, r.units_per_pack
  from jsonb_populate_recordset(null::public.order_items, coalesce(p->'items', '[]'::jsonb)) r
  on conflict (id) do nothing;

  for m in select * from jsonb_array_elements(coalesce(p->'movements', '[]'::jsonb)) loop
    if m->>'batch_id' is not null then
      perform public.apply_batch_movement(
        m->>'id', m->>'product_id', m->>'batch_id', (m->>'delta')::numeric,
        m->>'reason', m->>'order_id', (m->>'created_at')::timestamp with time zone
      );
    else
      perform public.apply_stock_movement(
        m->>'id', m->>'product_id', (m->>'delta')::numeric,
        m->>'reason', m->>'order_id', (m->>'created_at')::timestamp with time zone
      );
    end if;
  end loop;

  -- The customer's credit entry (its trigger keeps the customer's balance right, once).
  if t is not null and jsonb_typeof(t) = 'object'
     and exists (select 1 from public.customers c where c.id = t->>'customer_id') then
    insert into public.customer_transactions (
      id, customer_id, order_id, type, amount, payment_method, card_fee_rate, card_fee_amount,
      total_charged, description, created_at
    )
    select r.id, r.customer_id, r.order_id, r.type, r.amount, r.payment_method, r.card_fee_rate,
           r.card_fee_amount, r.total_charged, r.description, r.created_at
    from jsonb_populate_record(null::public.customer_transactions, t) r
    on conflict (id) do nothing;
  end if;
end;
$$;


-- ============================================================
-- 14. Changes-only syncing (version 8)
-- ============================================================
-- Every synced table gets an "updated_at" that the database keeps up to date, and deleted rows are
-- remembered for a while. A PC then asks for "what changed since I last looked" instead of
-- downloading every table again: the cost no longer grows with years of sales.
create or replace function public.pos_server_time()
returns timestamp with time zone
language sql
stable
as $$ select clock_timestamp() $$;

create table if not exists public.deleted_rows (
  id bigint generated always as identity primary key,
  table_name text not null,
  row_id text not null,
  deleted_at timestamp with time zone not null default clock_timestamp()
);
create index if not exists idx_deleted_rows_deleted_at on public.deleted_rows(deleted_at);

alter table public.deleted_rows enable row level security;
drop policy if exists "Staff can read deleted_rows" on public.deleted_rows;
create policy "Staff can read deleted_rows" on public.deleted_rows
  for select to authenticated
  using ((select private.is_staff()));
-- Written only by the trigger below, never by the app.
revoke insert, update, delete, truncate on public.deleted_rows from authenticated, anon;

create or replace function public.pos_touch()
returns trigger
language plpgsql
as $$
begin
  new.updated_at := clock_timestamp();
  return new;
end;
$$;

create or replace function public.pos_remember_delete()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.deleted_rows (table_name, row_id) values (tg_table_name, old.id::text);
  return null;
end;
$$;

do $$
declare
  t text;
begin
  foreach t in array array[
    'categories', 'units', 'products', 'orders', 'order_items', 'order_edit_logs', 'customers',
    'customer_transactions', 'customer_reminders', 'suppliers', 'supplier_purchases',
    'supplier_payment_schedules', 'cash_shifts', 'cash_movements', 'stock_batches',
    'supplier_exchanges', 'store_settings'
  ] loop
    if to_regclass('public.' || t) is null then
      continue; -- a table this database does not have (yet)
    end if;
    execute format(
      'alter table public.%I add column if not exists updated_at timestamp with time zone not null default clock_timestamp()', t);
    execute format('create index if not exists %I on public.%I (updated_at, id)', 'idx_' || t || '_updated_at', t);
    execute format('drop trigger if exists pos_touch on public.%I', t);
    execute format(
      'create trigger pos_touch before insert or update on public.%I for each row execute function public.pos_touch()', t);
    if t <> 'store_settings' then
      execute format('drop trigger if exists pos_remember_delete on public.%I', t);
      execute format(
        'create trigger pos_remember_delete after delete on public.%I for each row execute function public.pos_remember_delete()', t);
    end if;
  end loop;
end;
$$;

-- Optional housekeeping: PCs that were switched off for more than 45 days load everything again,
-- so remembered deletions older than 90 days can go. Run now and then (or schedule it):
--   delete from public.deleted_rows where deleted_at < now() - interval '90 days';

-- ---------------------------------------------------------------------------
-- 15. Tills (version 9)
-- ============================================================
-- Each PC (till) has its own id, saved on its bills, shifts, cash entries and activity log lines, so
-- two tills can run at once under one login, and a shift only collects its own till's bills.
-- Older rows have no till and keep working.
alter table public.orders add column if not exists till_id text;
alter table public.orders add column if not exists bill_no text;
alter table public.cash_shifts add column if not exists till_id text;
alter table public.cash_shifts add column if not exists till_name text;
alter table public.cash_movements add column if not exists till_id text;
alter table public.activity_log add column if not exists till_id text;
-- Optional limit on how much udhaar one customer may owe (null = no limit).
alter table public.customers add column if not exists credit_limit numeric;

-- ---------------------------------------------------------------------------
-- 16. Split payments (version 10)
-- ---------------------------------------------------------------------------
-- A bill paid in several ways has payment_method 'split' and its parts here, e.g.
-- [{"method":"cash","amount":500},{"method":"card","amount":300}]. Other bills leave it empty.
alter table public.orders add column if not exists payments jsonb;

-- ---------------------------------------------------------------------------
-- 17. Pack sizes (version 11)
-- ---------------------------------------------------------------------------
-- A product can also be sold by the strip or box: products.packs holds
-- [{"id":"...","name":"Strip of 10","unitsPerPack":10,"price":90,"barcode":"..."}]. Stock stays in
-- single units. A bill line for a pack records the pack and how many units it holds; its quantity
-- counts packs.
alter table public.products add column if not exists packs jsonb;
alter table public.order_items add column if not exists pack_name text;
alter table public.order_items add column if not exists units_per_pack integer;

-- ---------------------------------------------------------------------------
-- 18. Decimal quantities (version 12)
-- ---------------------------------------------------------------------------
-- A product marked allow_decimal is sold, received and counted in fractions (weight, volume), to
-- 3 decimals. Stock, batch and movement quantities are already numeric; these three were whole numbers.
alter table public.products add column if not exists allow_decimal boolean not null default false;
alter table public.products alter column stock_quantity type numeric using stock_quantity::numeric;
alter table public.products alter column low_stock_threshold type numeric using low_stock_threshold::numeric;
alter table public.order_items alter column quantity type numeric using quantity::numeric;

-- ---------------------------------------------------------------------------
-- 19. The activity log records who really uploaded each line
-- ---------------------------------------------------------------------------
-- A line names the user who did the action (written on the PC, possibly offline). Any staff login
-- can insert lines, so the database also stamps the login that actually sent each one: it cannot
-- be set by the app or by anyone calling the API. Where the two differ, the line is not trusted.
alter table public.activity_log add column if not exists inserted_by uuid;
create or replace function public.activity_log_stamp()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.inserted_by := auth.uid();
  return new;
end;
$$;
drop trigger if exists activity_log_stamp on public.activity_log;
create trigger activity_log_stamp before insert on public.activity_log
  for each row execute function public.activity_log_stamp();

-- ---------------------------------------------------------------------------
-- 9. Tells the app which features this database is ready for
-- ---------------------------------------------------------------------------
-- 2 = several PCs (sections 1-4), 3 = returns/exchanges and bill history (section 5),
-- 4 = check-in/check-out shifts (section 6), 5 = supplier batches (section 7),
-- 6 = expiry exchanges (section 8), 7 = staff-only access (section 0), 8 = one-call sales and
-- changes-only syncing (sections 13-14), 9 = tills (section 15), 10 = split payments (section 16), 11 = pack sizes (section 17), 12 = decimal quantities (section 18).
create or replace function public.pos_schema_version()
returns integer
language sql
stable
as $$ select 12 $$;

notify pgrst, 'reload schema';
