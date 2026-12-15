# Medical Store POS

Point of sale for medical stores: billing with barcode scanning, stock and expiry tracking,
customer and supplier ledgers, cashier shifts and reports. A Windows desktop app (Electron) built
with React and TypeScript, using Supabase for the database. It keeps working without internet and
uploads when the connection returns.

By Aceva Technology (PVT) LTD, +92 305 5552230.

## Setting up a new store

You need Node.js 20 or newer and a [Supabase](https://supabase.com) account.

### 1. Create the database

1. Create a new project in the Supabase dashboard.
2. Open **SQL Editor**, paste the whole of `SUPABASE_SETUP.sql` and click **Run**.
3. In a new query, run `MULTI_PC_SETUP.sql` the same way. It is safe to run again.
4. **Turn off public sign-up:** **Authentication > Sign In / Providers > Email**, switch off
   **Allow new users to sign up** (and keep **Confirm email** on). Staff are added by an admin
   from Settings. The database only accepts logins that have a role, but sign-up should be off as
   well so no stranger can create a login at all.

### 2. Deploy the staff accounts function

**Edge Functions > Deploy a new function**, name it `manage-users`, paste
`supabase/functions/manage-users/index.ts` and deploy. It lets an admin add staff from Settings.

### 3. Create the first admin

1. **Authentication > Users > Add user**: enter the email and password and confirm the user.
2. Run this in the SQL Editor, with that email and the person's name:

```sql
insert into public.user_roles (user_id, email, role, full_name)
select id, email, 'admin', 'Store Owner' from auth.users where email = 'owner@example.com';
```

Also turn on **Leaked password protection** under Authentication.

Every login needs a role to use the app. To see any login without one (they cannot read or save
anything), run:

```sql
select u.email, u.created_at from auth.users u
left join public.user_roles r on r.user_id = u.id where r.id is null;
```

Delete those logins under **Authentication > Users**, or give them a role.

### 4. Build the installer

```bash
npm install
cp .env.example .env   # then fill in the Project URL and anon key (Project Settings > API)
npm run dist
```

The installer and a portable version are written to `release/`:
`Medical Store POS-Setup-<version>.exe` and `Medical Store POS-Portable-<version>.exe`.

The build stops if `.env` is not filled in, because an app built without it runs in demo mode with
well-known logins.

### 5. On the store's PC

Install, sign in as the admin, and open **Settings** to enter the store name, address, phone, logo,
tax rate and receipt printer. These print on every receipt.

## Updating

Build and install the new version on every PC **first**, then run `MULTI_PC_SETUP.sql` again (the
sidebar says "Database update needed" until you do). Until then, changes are kept on the PC and
upload afterwards. Version 7 locks the database to staff: PCs still on an older app keep working
because they sign in as staff too, but check **Authentication > Users** first (query above) so
nobody legitimate is left without a role.

Version 8 adds two things, both optional for PCs that have not updated yet:

- **One-call sales.** A sale uploads as one database call (`pos_record_sale`) instead of several.
- **Changes-only syncing.** Every table gets an `updated_at` column and deletions are remembered
  (`deleted_rows`). A PC then downloads only what changed since it last looked, instead of every
  table again, so syncing stays quick as years of sales pile up. A PC that has never synced, was off
  for over 45 days, or just restored a backup downloads everything once. Now and then you can
  run `delete from public.deleted_rows where deleted_at < now() - interval '90 days';`.

Each PC keeps the last 90 days of bills in memory and the rest in its local database (reports,
Manage Bills search and per-product screens read older bills from there). Nothing is dropped from the
local database when bills leave memory.

### Backups

Every PC saves a compressed backup of its local data once a day (and before anything that replaces
it, such as restoring or forcing the cloud copy) in *Documents > Medical Store POS Backups*, keeping
the newest 14 of each kind. **Settings > Backups** (admin) makes one now, opens the folder, or puts a
backup back on that PC after a typed confirmation.

### Handover checklist

- [ ] Sign-up is off (**Authentication > Sign In / Providers > Email**).
- [ ] Leaked password protection is on.
- [ ] Both SQL files were run; the sidebar shows no "Database update needed".
- [ ] Every login has a role (query above returns no rows).
- [ ] The admin password is not the one used during setup.
- [ ] Backups work: **Settings > Backups > Back up now** creates a file in *Documents > Medical Store POS Backups*; show the owner how to copy that folder to a USB drive.
- [ ] After running `MULTI_PC_SETUP.sql`, no notice says the SKU index was skipped (if it did, rename the duplicate SKUs and run section 12 again).
- [ ] The installer was built from a `.env` pointing at the client's project, not a test project.

## Development

```bash
npm run dev            # web app at http://localhost:8080
npm run electron:dev   # desktop window on top of the dev server
npm run lint
```

Without `.env` the app runs in demo mode with data kept on this PC only
(`admin@pos.com` / `password`). Never hand a build like that to a customer.

`npm run icons` regenerates `build/icon.png` and `build/icon.ico` from `build/icon.svg`.
