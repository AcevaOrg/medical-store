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
   A database first set up with the old general store version (it still shows categories like
   Groceries, Electronics or Clothing): also run `MEDICAL_STORE_DEFAULTS.sql` once to switch to the
   medical store categories and units.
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
npm run dist
```

One installer serves every client. On its first start the app asks for a **store code**; make one
per client with the project URL and its **public** anon key (never the service-role key):

```bash
node scripts/make-store-code.cjs https://<project>.supabase.co <anon-key>
```

Paste the printed `MSP1-...` code into the app once on each PC. It only says which database to use;
staff still sign in with their own accounts. (A PC that holds no shop data yet can change the code
from the login screen; one with data cannot, so its data is never sent to a different store.)
Alternatively, fill in `.env` (`cp .env.example .env`) and the address is built into the installer.

The installer and a portable version are written to `release/`:
`Medical Store POS-Setup-<version>.exe` and `Medical Store POS-Portable-<version>.exe`.

Demo mode (with well-known logins) exists only in development builds; an installer without a store
code or a built-in address asks for a store code and cannot start in demo mode.

### 5. On the store's PC

Install, sign in as the admin, and open **Settings** to enter the store name, address, phone, logo,
tax rate and receipt printer. These print on every receipt.

The app asks for the email and password every time it starts. Without internet, only the last person
who signed in on that PC while online can sign in (their password is checked against a salted hash
saved at that sign-in; the password itself is not stored). Signing out, a vendor block or a removed
role ends that. So sign every PC in once while online, with the person who will usually open it.

### Vendor on/off switch (optional)

To be able to turn a client's system off remotely (for example when a payment is overdue), write a
password at the bottom of `APP_KILL_SWITCH.sql` and run it in the SQL Editor. Then press
**Ctrl + Shift + F12** (or **Ctrl + Shift + Alt + L**) in the app, type the password and press
**Turn OFF** or **Turn ON**. While it is off everyone is signed out and nobody can sign in; the data
stays as it is. Never give the password to the client.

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

Version 9 adds tills and credit limits (run the SQL after every PC has the new app):

- **Tills.** Each PC has its own id and bill code (**Settings > This till**). Bills, shifts, cash
  entries and the activity log carry it, so two tills can run under one login and a shift only
  collects its own till's bills. Bills get running numbers per till (`T1-000123`).
- **Credit limit** per customer (`customers.credit_limit`), checked when a bill is put on credit.

Version 10 adds **split payment** (`orders.payments`): one bill paid partly by cash, card, transfer
and/or on credit. Only the cash part goes in the drawer, the credit part goes on the customer's
account, and each part shows in the shift summary and reports. A split bill cannot be edited (cancel
and re-enter it); cancelling it gives back the paid parts and takes the credit part off the account.

Version 11 adds **pack sizes** (`products.packs`, `order_items.pack_name/units_per_pack`): a product
can also be sold by the strip or box at its own price (set under the product's **Pack sizes**). Stock
stays counted in single units; selling a pack takes its units off the shelf, and a pack's own barcode
adds that pack. A bill with pack lines can be cancelled or returned (by pack), but not edited.

Version 12 adds **decimal quantities** (`products.allow_decimal`; stock, low-stock and bill-line
quantities become `numeric`): tick **Sold by weight or volume** on a product to sell, receive, write
off and return it in fractions (up to 3 decimals, e.g. 0.75 kg). Other products stay whole-unit only.
A product sold by weight cannot also have pack sizes, and CSV import still takes whole numbers only.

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
- [ ] The store code on every PC is the one made for this client's project, not a test project. Name each PC under **Settings > This till** and give each a different bill code (T1, T2, ...).

## Development

```bash
npm run dev            # web app at http://localhost:8080
npm run electron:dev   # desktop window on top of the dev server
npm run lint
```

Without `.env` (and no saved store code) the dev server runs in demo mode with data kept on this PC
only (`admin@pos.com` / `password`). A built app never does.

`npm run icons` regenerates `build/icon.png` and `build/icon.ico` from `build/icon.svg`.
