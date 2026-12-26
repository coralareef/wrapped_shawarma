# Wrapped — online ordering + owner dashboard

**Running a pickup day?** Start with [docs/run3-workflow.md](docs/run3-workflow.md).

Take App / Pasan-style ordering for **Wrapped (@shawarma.bn)**, built for the Run model
(one pop-up pickup day, ~200 wraps, pickup time slots). Runs on Cloudflare (Workers + D1),
so it keeps working when your laptop is off. No monthly SaaS fee, no Meta/WhatsApp API setup.

## How it works

**Customer** (phone browser, from your Instagram bio / WhatsApp link):

1. Opens the shop → sees **"X WRAPS LEFT!"** (live), the menu and prices.
2. Adds items. Wraps can be customised (Extra Meat +$2, Sauce Banjir +$1, garlic tub +$1, No Pickles, spice level, note).
   Party Sets: choose 10 Classic / 10 Meaty / Mixed. Banjir on a set is +$10.
3. Checkout: name, WhatsApp number, pickup time (only slots with room are selectable), who collects
   (me / friend / driver), payment (bank transfer or cash on pickup) → **Place order**.
4. Gets their own order page (secret link) with:
   - "Order saved", with one button to send it to you on WhatsApp (already written). Not sent? You still have the order,
   - your bank details + **Upload payment screenshot**,
   - once you verify payment: their **4-digit pickup code** and the exact location / Google Maps pin,
     plus your directions and entrance photo if you add them in **Settings**.

**You** (`/admin`, phone or laptop):

- **Orders**: filter *To verify / Unpaid / To collect / Ready / Collected / Cancelled*, search by name, phone, order no. or code.
  Tap an order → see the screenshot → **Transfer seen in bank** → tap **WhatsApp: Send payment confirmed** (message with
  pickup code + location is pre-written). Then **Mark ready**, **✓ Collected**. Cash orders: **Cash B$X + collected**.
  Chose cash but transferred (or the other way round)? Tap how the money really came.
  **Cancel** frees the wraps immediately. Every change is kept in the order's History.
- **+ Order**: enter Instagram/phone/walk-in orders with the same menu, capacity rules and order numbers.
- **Run day**: live Kitchen, Packing and Pickup screens for the day itself.
- **Regulars**: customers by phone number. **Settings**: directions, entrance photo, loyalty, prep checklist.
- **Kitchen**: totals (chicken, stickers, Banjir), paper checklists and stickers, Classic/Meaty wraps (Party Sets split), rice bowls, sauces, drinks, special requests, per-slot counts;
  **Print bag labels** (split bags print `/ A`, `/ B`), **Export CSV**, **Full backup**.
- **Run & slots**: create a Run (date, total wraps, pickup slots), open/close preorders, optional automatic
  open/close times, change slot capacity, turn slots off.
- **Menu**: change prices, mark items "Sold out".
- **🧾 Till** (`/admin/pos`): the tablet till that replaces Loyverse — see below.

Payment status (Unpaid → Check payment → Paid) and order status (Placed → Ready → Collected) are tracked separately.
Nothing is auto-approved: only you can mark an order paid.

## Till on the tablet + receipt printer (replaces Loyverse)

![Till](docs/till.png)

`/admin/pos` is a till made for a tablet (e.g. Galaxy Tab A7 Lite / A9) at the stall. Counter sales go into the **same
orders, same 200-wrap limit and same reports** as online orders, so nothing is typed twice.

- **Sell**: tap items (Party Set asks Classic / Meaty / Mixed; tap a line for spice/extras/notes) → **💵 Cash** (quick
  note buttons, change shown) or **🏦 Transfer / QR** → sale is recorded as paid + collected, receipt prints, and you can
  show a **QR e-receipt** or send it by **WhatsApp** (if you typed the customer's number).
- **Pickups**: search by pickup code, name, order no. or phone → **💵 Took B$X · Collected** / **✓ Collected** / **🧾 Print**.
- **To print**: new online orders that are waiting for a tap (when the printer can't print by itself).
- **Setup**: install the app, printer connection, paper size (58/80 mm), logo, QR, copies, what prints automatically,
  **Test print**.
- Sales count against the selected Run's wraps. No Run today? The till offers **Start counter-only day** (a Run that
  never appears on the online shop). Walk-in sales never get bag labels and never show a pickup code.

**Receipts print automatically** for (a) every counter sale and (b) every new online order as it arrives (the till
checks every 10 seconds and plays a chime). Optional: also when you verify a transfer. Keep the Till open on the tablet
during a Run; the screen is kept awake.

![Receipt samples](docs/receipt-samples.png)

**Print many receipts at once:** dashboard **Orders → 🖨 Print receipts** (or Till → **Pickups**). Filter by pickup time,
tick orders, print. Each has the pickup code (unpaid transfers get it once you mark them paid). Works on a phone too.

**Lists on receipt paper:** the pickup checklist, kitchen sheet and prep list have a **🧾 Receipt printer** button, so no
A4 printer is needed on run day. (Wrap stickers and bag labels still need A4; writing the marker code replaces stickers.)

**Connect once:** keep the Till open and connect the printer there. The dashboard and the lists, opened in another tab on
the same tablet, print through it.

### Which printer setting to choose

| Your printer | Choose | Taps per receipt |
|---|---|---|
| Bluetooth thermal printer that shows up in Chrome's Bluetooth list (most newer "BLE" 58/80 mm printers) | **Bluetooth printer (BLE)** | none — fully automatic |
| Any ESC/POS printer with a USB cable (use a USB-C OTG adapter on the tablet) | **USB cable** | none — fully automatic |
| Older Bluetooth printer that only pairs in Android settings (Bluetooth "Classic") | **RawBT app** (free on Play Store, pair the printer inside RawBT) | one tap (Android rule) |
| Wi-Fi / office printer, or a printer with its own Android print-service app | **Android print dialog** | one tap + dialog |

Not sure? Try **Bluetooth printer (BLE)** first: tap **Connect printer**; if your printer is listed, pick it and press
**Test print**. If it is not listed, use **RawBT**. Receipts coming out garbled on Bluetooth → keep **Fast Bluetooth** off.

### Set up the tablet (once)

1. On the tablet open **Chrome** → your shop address + `/admin/pos` → log in with your dashboard password.
2. **Setup** tab → **📲 Install Wrapped app** (or Chrome menu **⋮ → Install app / Add to Home screen**). Chrome builds a
   real Android app (no Play Store, no APK file to download) with the cat icon. Open **Wrapped** from the home screen
   from now on: full screen, and long-press the icon for **Till / Dashboard / Online shop** shortcuts. Same on a phone.
3. Turn the printer on → **Setup** tab → choose the connection → **Connect printer** → **Test print**.
4. Choose 58 or 80 mm paper and what should print automatically. Done.

Each tablet/phone remembers its own printer settings. The dashboard's **🖨 Print receipt** button uses the same settings.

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
npm run verify        # repo checks + typecheck + tests (real local D1, incl. concurrency, receipt encoder)
ADMIN_TOKEN=... node scripts/e2e.mjs   # full browser test against `npm run dev` (incl. till + mock printer)
ADMIN_TOKEN=... node scripts/e2e-runday.mjs   # kitchen, packing, pickup and paper rehearsal (local only)
npm run smoke         # read-only checks against BASE_URL (safe on production)
```

## Go live from a Windows laptop (about 20 minutes)

You need: your Cloudflare login, your dashboard password idea, and your bank account text. Use **Command Prompt**
(not PowerShell, which may block `npm`). Nothing here touches your WhatsApp number.

1. Install **Node.js LTS** from https://nodejs.org (Next → Next → Finish). Close and reopen Command Prompt afterwards.
2. Download this code: on GitHub open the repository, switch to the branch with these changes (or `main` once merged),
   **Code → Download ZIP**, then right-click the ZIP → **Extract All** (e.g. to `C:\wrapped`).
3. In Command Prompt:
   ```bat
   cd C:\wrapped\wrapped_shawarma-<branch-name>
   npm install
   npx wrangler login
   ```
   A browser window opens → log in to Cloudflare → **Allow**.
4. Create the database:
   ```bat
   npx wrangler d1 create wrapped-orders
   ```
   Copy the `database_id = "..."` value it prints, open `wrangler.toml` in Notepad and replace
   `REPLACE_WITH_YOUR_D1_DATABASE_ID` with it. Save.
   (This is a **new** database; the old `wrapped-production` from the earlier bot is never touched.)
5. Set the two secrets (it asks you to type each value; they never go into the code):
   ```bat
   npx wrangler secret put ADMIN_TOKEN
   npx wrangler secret put BANK_ACCOUNT_DETAILS
   ```
   `ADMIN_TOKEN` = your dashboard password (12+ characters, write it down). `BANK_ACCOUNT_DETAILS` = what customers
   see, e.g. `BIBD 00-000-00-0000000 (Wrapped)`. If it asks to create the worker first, answer **Y**.
6. Deploy (answer **Y** when it asks to apply the migrations):
   ```bat
   npm run deploy
   ```
   It prints your address, e.g. `https://wrapped-order.<your-subdomain>.workers.dev`. The worker is called
   `wrapped-order`, so it replaces the old unused bot. Undo a bad release with `npx wrangler rollback`.
7. Check it:
   ```bat
   set BASE_URL=https://wrapped-order.<your-subdomain>.workers.dev
   npm run smoke
   ```
   Every line should say OK. (`<address>/health` in a browser should show `"ok":true`.)
8. Open `<address>/admin` → log in → create a Run → **Open preorders** → place a test order from your phone → cancel it.
9. Set up the tablet till (section above), then put the shop link in your Instagram bio and WhatsApp greeting.

Updating later: download the new ZIP, extract it, open Command Prompt in that folder and run `npm install`, then
`npm run update-live`. It logs in, finds the database, saves a backup, updates, and checks the shop (secrets and data stay).

Optional auto-deploy: add `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` as GitHub repository secrets;
every push to `main` then runs the tests and deploys (`.github/workflows/deploy.yml`).

## Backups and recovery

- Before an update or a busy day, on the laptop: `npx wrangler d1 export wrapped-orders --remote --output=backup.sql`
  (everything, including payment screenshots). It holds customer details: keep it private, never in Git.
- **Export CSV** per Run and **Full backup** (JSON, without screenshots) from the Kitchen tab.
- Cloudflare D1 Time Travel can restore the database to any minute in the last 7 days (free plan) /
  30 days (paid): `npx wrangler d1 time-travel restore wrapped-orders --timestamp=<ISO time>`.
- Bad release: `npx wrangler rollback`.

## Known limitations

- WhatsApp messages are **one tap, not automatic**: the dashboard pre-writes each message, you press send in
  WhatsApp. Fully automatic messages need the WhatsApp Cloud API on a separate number (see `docs/DECISIONS.md`).
- Items on an existing order can't be edited; cancel it (frees wraps) and enter a new one with **+ Order**.
- Unpaid bank-transfer orders keep their wraps until you cancel them (your choice; no automatic expiry).
- Online orders print automatically only while the Till is open on a tablet with a Bluetooth (BLE) or USB printer
  connected. RawBT and the print dialog need one tap per receipt (Android does not let web pages print silently).
- Card terminals are not connected; record card/QR payments with **Transfer / QR**.
- One admin password shared by everyone who runs the dashboard. The name on each device is only a label in the history.
- The run-day screens need internet. If it drops they say so and save nothing: use the paper checklist.
- Screenshots are compressed in the browser and stored in the database (max ~1.9 MB each, 5 per order).
