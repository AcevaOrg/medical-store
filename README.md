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

Build and install the new version on every PC. If the sidebar says the database needs an update,
run `MULTI_PC_SETUP.sql` again. Until then, changes are kept on the PC and upload afterwards.

## Development

```bash
npm run dev            # web app at http://localhost:8080
npm run electron:dev   # desktop window on top of the dev server
npm run lint
```

Without `.env` the app runs in demo mode with data kept on this PC only
(`admin@pos.com` / `password`). Never hand a build like that to a customer.

`npm run icons` regenerates `build/icon.png` and `build/icon.ico` from `build/icon.svg`.
