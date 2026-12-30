-- ============================================================
-- APP KILL SWITCH  (Vendor remote on/off)
-- ============================================================
-- Purpose: let YOU (the vendor / Supabase project owner) switch the whole
-- system ON or OFF from your own PC, so a client who has not paid cannot keep
-- using it. Turning it OFF hides all data behind Row Level Security; turning it
-- back ON brings everything back exactly as it was. NOTHING is deleted.
--
-- HOW TO RUN (once):
--   1. Scroll to step 5 at the BOTTOM of this file and write your password
--      in place of CHANGE-ME.
--   2. Supabase Dashboard -> SQL Editor -> paste this whole file -> Run.
--   Run it AFTER SUPABASE_SETUP.sql and MULTI_PC_SETUP.sql.
--
-- HOW TO TURN THE SYSTEM OFF / ON (anytime):
--   EASIEST: in the app, on any screen, press Ctrl + Shift + F12
--   (or Ctrl + Shift + Alt + L), type your password, press "Turn OFF" / "Turn ON".
--
--   BACKUP (always works): Supabase Dashboard -> Table Editor -> app_control ->
--   edit the single row:
--     is_enabled = false  -> system OFF (no data, no logins work)
--     is_enabled = true   -> system ON  (everything works again)
--   (Or in SQL Editor:  update public.app_control set is_enabled = false;)
--
-- The client CANNOT change this switch: there is no write policy for it, and the
-- Supabase service key stays only with you. Even if the client edits the .exe,
-- the database itself refuses to return data while the switch is OFF.
-- ============================================================

-- ------------------------------------------------------------
-- 1. The switch table (exactly one row)
-- ------------------------------------------------------------
create table if not exists public.app_control (
  id integer primary key default 1,
  is_enabled boolean not null default true,
  message text not null default 'This system is currently deactivated. Please contact the vendor.',
  updated_at timestamp with time zone not null default timezone('utc'::text, now()),
  constraint app_control_single_row check (id = 1)
);

insert into public.app_control (id, is_enabled)
values (1, true)
on conflict (id) do nothing;

alter table public.app_control enable row level security;

-- Anyone connecting with the app (even before login) may READ the switch, so the
-- app can show a clean "deactivated" message. Nobody may change it from the app:
-- there is deliberately NO insert/update/delete policy. Only you, through the
-- Supabase dashboard (service role, which bypasses RLS), can flip it.
drop policy if exists "Anyone can read app_control" on public.app_control;
create policy "Anyone can read app_control" on public.app_control
  for select to anon, authenticated using (true);

-- The app reads this table with the anon key (login screen) and the signed-in key.
grant select on public.app_control to anon, authenticated;

-- ------------------------------------------------------------
-- 2. Helper the data policies use
-- ------------------------------------------------------------
-- Lives in the private schema (not exposed over the REST API). SECURITY DEFINER
-- so it can read the switch regardless of who is asking.
create schema if not exists private;
grant usage on schema private to authenticated;

create or replace function private.app_enabled()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce((select is_enabled from public.app_control where id = 1), true);
$$;

revoke execute on function private.app_enabled() from public, anon;
grant execute on function private.app_enabled() to authenticated;

-- ------------------------------------------------------------
-- 3. Lock every business-data table behind the switch (the real lock)
-- ------------------------------------------------------------
-- Each of these tables currently has exactly ONE policy named
-- "Authenticated access to <table>" (from SUPABASE_SETUP.sql / MULTI_PC_SETUP.sql).
-- We replace it with the same rule PLUS "and the system is enabled". Because each
-- table has only this one policy, there is no other way in while the switch is OFF.
do $$
declare
  t text;
  gated text[] := array[
    'categories','units','products','customers','customer_transactions',
    'customer_reminders','suppliers','supplier_purchases','supplier_payment_schedules',
    'orders','order_items','stock_movements','order_edit_logs','cash_shifts','cash_movements'
  ];
begin
  foreach t in array gated loop
    if to_regclass('public.' || t) is not null then
      execute format('alter table public.%I enable row level security', t);
      execute format('drop policy if exists %I on public.%I', 'Authenticated access to ' || t, t);
      execute format(
        'create policy %I on public.%I for all to authenticated '
        || 'using ((select auth.uid()) is not null and (select private.app_enabled())) '
        || 'with check ((select auth.uid()) is not null and (select private.app_enabled()))',
        'Authenticated access to ' || t, t
      );
    end if;
  end loop;
end $$;

-- store_settings has its own named policies (read for all signed-in users, writes
-- for admins only). Recreate them with the switch added.
drop policy if exists "Authenticated can read store_settings" on public.store_settings;
drop policy if exists "Admins can insert store_settings" on public.store_settings;
drop policy if exists "Admins can update store_settings" on public.store_settings;
drop policy if exists "Admins can delete store_settings" on public.store_settings;

create policy "Authenticated can read store_settings" on public.store_settings
  for select to authenticated
  using ((select auth.uid()) is not null and (select private.app_enabled()));
create policy "Admins can insert store_settings" on public.store_settings
  for insert to authenticated
  with check ((select private.is_admin()) and (select private.app_enabled()));
create policy "Admins can update store_settings" on public.store_settings
  for update to authenticated
  using ((select private.is_admin()) and (select private.app_enabled()))
  with check ((select private.is_admin()) and (select private.app_enabled()));
create policy "Admins can delete store_settings" on public.store_settings
  for delete to authenticated
  using ((select private.is_admin()) and (select private.app_enabled()));

-- NOTE: user_roles is intentionally NOT locked, so that when you switch the system
-- back ON, logins and roles still resolve cleanly. Roles reveal nothing sensitive
-- on their own, and no business data is reachable while the switch is OFF anyway.

-- ------------------------------------------------------------
-- 4. Turn the system ON / OFF from inside the app (with your password)
-- ------------------------------------------------------------
-- On any screen of the app press Ctrl + Shift + F12 (or Ctrl + Shift + Alt + L),
-- type your password, then press "Turn OFF" or "Turn ON". You can also change
-- your password there.
--
-- The password is checked here in the database. Only a scrambled (bcrypt) copy
-- is stored, and it is never inside the .exe. After 5 wrong tries the panel locks
-- for 15 minutes, so nobody can guess it by trying many times. The Supabase
-- dashboard (see the top of this file) always works as a backup.
create extension if not exists pgcrypto with schema extensions;

create table if not exists private.vendor_secret (
  id integer primary key default 1,
  password_hash text not null,
  constraint vendor_secret_single_row check (id = 1)
);

-- An earlier version of this file named the column passphrase_hash.
do $$
begin
  if exists (
    select 1 from information_schema.columns
    where table_schema = 'private' and table_name = 'vendor_secret' and column_name = 'passphrase_hash'
  ) then
    alter table private.vendor_secret rename column passphrase_hash to password_hash;
  end if;
end $$;

create table if not exists private.vendor_attempts (
  id bigserial primary key,
  attempted_at timestamp with time zone not null default now(),
  success boolean not null
);

-- Nobody reaches these tables from the app; only the functions below use them.
revoke all on private.vendor_secret from public, anon, authenticated;
revoke all on private.vendor_attempts from public, anon, authenticated;

-- Checks the password, with the 5-wrong-tries limit. Returns null when it is
-- correct, otherwise 'locked', 'not_configured' or 'wrong_password'.
create or replace function private.vendor_check_password(p_password text)
returns text
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_hash text;
  v_recent_failures integer;
begin
  delete from private.vendor_attempts where attempted_at < now() - interval '1 day';

  select count(*) into v_recent_failures
  from private.vendor_attempts
  where success = false and attempted_at > now() - interval '15 minutes';
  if v_recent_failures >= 5 then
    return 'locked';
  end if;

  select password_hash into v_hash from private.vendor_secret where id = 1;
  if v_hash is null then
    return 'not_configured';
  end if;

  if p_password is null or extensions.crypt(p_password, v_hash) <> v_hash then
    insert into private.vendor_attempts (success) values (false);
    return 'wrong_password';
  end if;

  insert into private.vendor_attempts (success) values (true);
  return null;
end;
$$;

revoke execute on function private.vendor_check_password(text) from public, anon, authenticated;

-- Turn the system ON / OFF (or, with p_enabled = null, only show its state).
-- Dropped first because an earlier version named the first parameter p_passphrase.
drop function if exists public.vendor_set_app_enabled(text, boolean, text);

create function public.vendor_set_app_enabled(
  p_password text,
  p_enabled boolean default null,  -- true = ON, false = OFF, null = only show the state
  p_message text default null      -- optional new text for the "system is off" screen
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_error text;
  v_row public.app_control%rowtype;
begin
  v_error := private.vendor_check_password(p_password);
  if v_error is not null then
    return jsonb_build_object('ok', false, 'error', v_error);
  end if;

  if p_enabled is not null then
    insert into public.app_control (id, is_enabled)
    values (1, p_enabled)
    on conflict (id) do update
      set is_enabled = excluded.is_enabled,
          message = coalesce(nullif(btrim(p_message), ''), public.app_control.message),
          updated_at = timezone('utc'::text, now());
  end if;

  select * into v_row from public.app_control where id = 1;
  return jsonb_build_object(
    'ok', true,
    'is_enabled', coalesce(v_row.is_enabled, true),
    'message', v_row.message,
    'updated_at', v_row.updated_at
  );
end;
$$;

revoke execute on function public.vendor_set_app_enabled(text, boolean, text) from public;
grant execute on function public.vendor_set_app_enabled(text, boolean, text) to anon, authenticated;

-- Change the password from the app (needs the current password).
create or replace function public.vendor_change_password(p_password text, p_new_password text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_error text;
begin
  v_error := private.vendor_check_password(p_password);
  if v_error is not null then
    return jsonb_build_object('ok', false, 'error', v_error);
  end if;

  if p_new_password is null or length(p_new_password) < 6 then
    return jsonb_build_object('ok', false, 'error', 'too_short');
  end if;

  update private.vendor_secret
  set password_hash = extensions.crypt(p_new_password, extensions.gen_salt('bf', 10))
  where id = 1;

  return jsonb_build_object('ok', true);
end;
$$;

revoke execute on function public.vendor_change_password(text, text) from public;
grant execute on function public.vendor_change_password(text, text) to anon, authenticated;

-- ------------------------------------------------------------
-- 5. YOUR PASSWORD   <<< WRITE IT BELOW BEFORE YOU PRESS RUN >>>
-- ------------------------------------------------------------
-- Replace CHANGE-ME on the marked line with your own password (at least 6
-- characters). Never give it to the client.
--   * Left as CHANGE-ME: no password is set (an existing one is kept as it is).
--   * Running this file again with a new password replaces the old one.
--   * After the first time you can also change it from the panel in the app.
do $$
declare
  v_password text := 'CHANGE-ME';   -- <<< YOUR PASSWORD HERE, between the quotes
begin
  if v_password = 'CHANGE-ME' then
    raise notice 'Password not changed (still CHANGE-ME).';
  elsif length(v_password) < 6 then
    raise exception 'The password must be at least 6 characters.';
  else
    insert into private.vendor_secret (id, password_hash)
    values (1, extensions.crypt(v_password, extensions.gen_salt('bf', 10)))
    on conflict (id) do update set password_hash = excluded.password_hash;
    delete from private.vendor_attempts;
    raise notice 'Password set.';
  end if;
end $$;

-- If the panel says it is locked after wrong tries and you need it right away,
-- run only this line:   delete from private.vendor_attempts;

-- Done. Test: in the app press Ctrl + Shift + F12, type your password, press
-- "Turn OFF" -> everyone is logged out and nobody can log in. Press "Turn ON"
-- -> everything works again with all data.
