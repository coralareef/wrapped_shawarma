# Wrapped — online ordering + owner dashboard

Take App / Pasan-style ordering for **Wrapped (@shawarma.bn)**, built for the Run model
(one pop-up pickup day, ~200 wraps, pickup time slots). Runs on Cloudflare (Workers + D1),
so it keeps working when your laptop is off. No monthly SaaS fee, no Meta/WhatsApp API setup.

## How it works

**Customer** (phone browser, from your Instagram bio / WhatsApp link):

1. Opens the shop → sees **"X WRAPS LEFT!"** (live), the menu and prices.
2. Adds items. Wraps can be customised (Extra Meat +$2, Extra Garlic +$1, No Pickles, spice level, Sauce Banjir, note).
   Party Sets: choose 10 Classic / 10 Meaty / Mixed.
3. Checkout: name, WhatsApp number, pickup time (only slots with room are selectable), who collects
   (me / friend / driver), payment (bank transfer or cash on pickup) → **Place order**.
4. Gets their own order page (secret link) with:
   - a green **"Send order to Wrapped on WhatsApp"** button (opens a chat to your number with the order pre-typed),
   - your bank details + **Upload payment screenshot**,
   - once you verify payment: their **4-digit pickup code** and the exact location / Google Maps pin.

**You** (`/admin`, phone or laptop):

- **Orders**: filter *To verify / Unpaid / To collect / Ready / Collected / Cancelled*, search by name, phone, order no. or code.
  Tap an order → see the screenshot → **✓ Verify paid** → tap **WhatsApp: Send payment confirmed** (message with
  pickup code + location is pre-written). Then **Mark ready**, **✓ Collected**. Cash orders: **✓ Cash + collected**.
  **Cancel** frees the wraps immediately. Every change is kept in the order's History.
- **+ Order**: enter Instagram/phone/walk-in orders with the same menu, capacity rules and order numbers.
- **Kitchen**: Classic/Meaty wraps (Party Sets split), rice bowls, sauces, drinks, special requests, per-slot counts;
  **Print bag labels** (split bags print `/ A`, `/ B`), **Export CSV**, **Full backup**.
- **Run & slots**: create a Run (date, total wraps, pickup slots), open/close preorders, optional automatic
  open/close times, change slot capacity, turn slots off.
- **Menu**: change prices, mark items "Sold out".

Payment status (Unpaid → Check payment → Paid) and order status (Placed → Ready → Collected) are tracked separately.
Nothing is auto-approved: only you can mark an order paid.

## Run it locally

```bash
npm install
cp .dev.vars.example .dev.vars        # set ADMIN_TOKEN (12+ chars) and test bank text
npm run db:init:local                 # creates tables + menu
npm run db:demo:local                 # optional: an open demo Run with 6 slots
npm run dev                           # http://127.0.0.1:8787  and  /admin
```

Checks:

```bash
npm run verify        # repo checks + typecheck + 53 tests (real local D1, incl. concurrency)
ADMIN_TOKEN=... node scripts/e2e.mjs   # full browser test against `npm run dev`
npm run smoke         # read-only checks against BASE_URL (safe on production)
```

## Go live (about 15 minutes)

1. `npx wrangler login` (your Cloudflare account).
2. `npx wrangler d1 create wrapped-orders` → paste the `database_id` into `wrangler.toml`.
   (This is a **new** database; the older `wrapped-production` from the earlier bot is left untouched.)
3. Check `BUSINESS_WHATSAPP` in `wrangler.toml` is your WhatsApp number (currently `6737500246`).
4. Set the two secrets (you'll be prompted for the values; they are never stored in Git):
   ```bash
   npx wrangler secret put ADMIN_TOKEN            # your dashboard password, long and random
   npx wrangler secret put BANK_ACCOUNT_DETAILS   # e.g. BIBD 00-000-00-0000000 (Perusahaan Wrapped)
   ```
5. `npm run deploy` (applies database migrations, then deploys).
   **Note:** the worker name is `wrapped-order`. If the old bot is still deployed under that name, this replaces it.
   Undo with `npx wrangler rollback`.
6. `BASE_URL=https://wrapped-order.<your-subdomain>.workers.dev npm run smoke` → all OK.
7. Open `/admin`, create a Run, **Open preorders**, place a test order from your own phone, then cancel it.
8. Put the shop link in your Instagram bio and WhatsApp Business greeting / away message.

Optional auto-deploy: add `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` as GitHub repository secrets;
every push to `main` then runs the tests and deploys (`.github/workflows/deploy.yml`).

## Backups and recovery

- **Export CSV** per Run and **Full backup** (JSON, without screenshots) from the Kitchen tab.
- Cloudflare D1 Time Travel can restore the database to any minute in the last 7 days (free plan) /
  30 days (paid): `npx wrangler d1 time-travel restore wrapped-orders --timestamp=<ISO time>`.
- Bad release: `npx wrangler rollback`.

## Known limitations

- WhatsApp messages are **one tap, not automatic**: the dashboard pre-writes each message, you press send in
  WhatsApp. Fully automatic messages need the WhatsApp Cloud API on a separate number (see `docs/DECISIONS.md`).
- Items on an existing order can't be edited; cancel it (frees wraps) and enter a new one with **+ Order**.
- Unpaid bank-transfer orders keep their wraps until you cancel them (no automatic expiry yet).
- One admin password shared by everyone who runs the dashboard.
- Screenshots are compressed in the browser and stored in the database (max ~1.9 MB each, 5 per order).
