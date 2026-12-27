# Decisions

Dated record of choices that change behaviour. Newest first within each date.

## 2026-12-26 — after Run 2 (minutes: `wrapped-run2-review.md`, how to use it: `run3-workflow.md`)

30. **The order is final at "Place order".** It always was saved then, but the page told people to send a WhatsApp, so a
    customer thought it had not gone through. WhatsApp is now optional and says so. A retry after a lost connection
    returns the same order.
31. **Customers see the pickup code, not the order number.** Codes are unique within a run. Messages start with the code.
    A name that is unique in the run is enough at the door; same first names are flagged "ask for code".
32. **Chicken has its own limit**, next to wraps. Extra Meat uses one more portion per wrap or bowl. Meaty does not.
    New runs start with chicken = wraps; runs that already existed have no chicken limit until the owner sets one.
    80 g is a working figure for wraps. Rice bowls were never weighed, so the totals say so.
33. **How they pay ≠ how they paid.** `paid_method` is stored when staff confirm. A screenshot or "I transferred" only
    gives CHECK TRANSFER. Food given before payment needs a reason and stays listed as owed.
34. **No cutting.** Online notes asking for it are stopped politely before ordering. Staff can still enter it by hand.
35. **Notes are read by a person.** Food with a free-text note stays out of the kitchen batches until staff confirm it,
    splitting the line if needed (5 → 4 + 1 no pickles). Price and paid extras cannot change there.
36. **Two orders from one person are never combined automatically.** Staff get a one-tap "Combine" only for the same
    phone, run, pickup time and payment state, before cooking. Otherwise both codes show "also has".
37. **Loyalty is off until the owner turns it on.** Counted from past paid and collected orders by phone number; Party
    Sets and free items don't count; staff give the free wrap, never the system.
38. **Staff name is a label** typed once per device for the history. It is not a login.
39. **Not built:** Sauce Banjir surcharge (no price was agreed; it has a price field in Menu, but any price would make it
    a paid extra and block it on Party Sets), sauce dose and raw-chicken conversion (nothing measured yet), automatic
    expiry (owner's decision of 2026-12-07 stands), changing a customer's private link, public queue TV, arrival scanner.

## 2026-12-27 — photos on the shop menu

- Pictures the owner approved: Classic, Meaty and Party Set are AI-made to match; the rice bowl is the owner's photo on a
  new background; the hand-held wrap and the garlic tub are real. The hand-held wrap and the spit show only while nobody
  can order, so they never push the menu down during a run.
- Wraps are pictured cut, but we don't cut wraps (34), so the item page says the wrap comes whole. The Party Set picture
  has fewer than 10 wraps, so its page says what you get.
- Sprite, Fanta, Suci Water and Heaven and Earth are hidden from customers instead of showing "Sold out". Switching one
  back on in the Menu tab shows it again. Items sold out for the day still say so.
- Files are in `public/menu/`, linked by item code in `public/shop.js`. The staff order page has no photos.

## 2026-12-27 — receipt printer for everything on run day

54. **Banjir stays B$1**, confirmed by the owner.
55. **Checklist, kitchen sheet and prep list also print on the receipt printer.** The server builds one list for both, so paper
    and slip always match. A4 stays as the second button.
56. **One printer connection per device.** The browser gives a printer to a single tab, so other Wrapped tabs hand their prints
    to the tab that has it (the Till). A USB cable also reconnects by itself after a restart; Bluetooth may ask once.

## 2026-12-26 — owner's answers after the demo (replaces parts of 42, 43, 45)

46. **Loyalty reward = a garlic tub, never a wrap.** Still 3 runs, first 2 circles crossed off, off until switched on.
47. **"Extra garlic" = a tub on the side.** The Extra Garlic option is off; the shop adds the Garlic Sauce Tub item instead,
    so the wrap itself stays normal and packing ticks the tub. Old orders keep their wording.
48. **Banjir stays +B$1 a wrap** (the owner went between $1 and $2; one tap in Menu changes it) and is allowed on Party Sets
    at B$1 for each of the 10 wraps. Extra Meat stays blocked there.
49. **Same name → compare phone numbers.** Screens and paper show the last 4 digits. The code still works.
50. **Paper checklist = code, name, order, paid or not, tick.** No bags, no notes column, food always shown.
51. **Marker code on every wrap:** C, M or R, then the first letters of each custom ("M ES SB"). The kitchen screen says what
    to write, the packing screen shows the same code. Works without a sticker printer.
52. **WhatsApp = code, time, order, money, address, order page, map.** The order page link comes first, so WhatsApp can use the
    house photo as its preview picture. No QR code: the customer is already on the phone. A QR belongs on the poster.
53. **Order page shows progress** (Saved → Paid → Ready → Collected).

## 2026-12-26 — after the owner saw the Run 3 plan (replaces parts of 30, 37 and 39)

40. **"Order saved", then send it on WhatsApp.** One button with the message already written. The order is still final at
    "Place order": an unsent message loses nothing, and the page says so.
41. **Our message = code, time, what they ordered**, plus money and map. Never the order number.
42. **Loyalty is a visit card**, still off until switched on. One circle per run they buy at, not per wrap, because the goal
    is coming back. 5 circles, first 2 already crossed off, so 3 real runs = a free Classic.
43. **Sauce Banjir +B$1** (0006). Old orders keep their price. Party Sets can't take it, like every paid extra (9).
44. **Options have a one-line meaning** (`modifiers.hint`), shown to customers and on the kitchen screen and sheet.
45. **"Same name" means two different people.** Two orders on one phone number say "Also has …: give together" instead.

## 2026-12-07 — owner answers, tablet till, receipt printing, new brand

**Owner answers:** WhatsApp **7500246 is correct**. Party Sets: **block paid extras** (kept). Unpaid transfer orders
**keep their wraps until the owner cancels** (no auto-expiry). **Everyone may pay cash on pickup.** The old bot is
**unused**, so deploying over the `wrapped-order` worker is fine. New colours #c92c10 red, #105387 blue, #fef2dc cream;
cat logos supplied; headings in Cooper BT bold.

14. **Till (`/admin/pos`) instead of Loyverse.** Counter sales are ordinary orders (`source = ADMIN`), recorded PAID and
    COLLECTED in one transaction (`createOrder` with `markPaid` + `collectNow`), so stock, money totals, CSV and the
    kitchen view include them with no double entry. They use one hidden **walk-in slot per run**
    (`run_slots.kind = 'WALK_IN'`, `is_active = 0`, unique index; huge slot capacity) and still count against the run's
    wrap limit, so the till can never oversell preorders. Cash tendered is stored (`orders.cash_tendered_cents`) and
    must be ≥ total. A **counter-only day** is a run created as `CLOSED` (till yes, online shop no).
15. **Order numbers stay unique across runs on the same date:** 2nd/3rd run gets a letter (`WR-20261220B-001`); if a
    date edit would ever cause a clash the insert retries as `WR-<date>-R<run id>-NNN`. (Before this, two runs on one
    date crashed on the second order.)
16. **Receipts are ESC/POS bytes built in the browser** (`public/escpos.js`, unit-tested): ASCII only, 32/48 columns,
    logo and QR printed as raster images (works on cheap printers without QR support). Transports in
    `public/printer.js`: Web Bluetooth (BLE) and WebUSB print silently; Bluetooth-Classic printers go through the free
    **RawBT** Android app (`rawbt:base64,` link, one tap — Chrome blocks app links without a tap); fallback is the
    printable HTML receipt + Android print dialog. No paid service, no native app, no build step.
17. **Auto-print feed:** `GET /api/admin/print-feed?after=<order_events.id>` returns new **online** orders and (optional)
    verified payments with a server-built receipt model. No cursor = start from now (a fresh tablet never prints the
    history). The cursor and the "to print" queue live in the tablet's localStorage; a Web Lock keeps one printing tab
    per tablet. Owner-entered and till orders are not in the feed (they print where they are made).
18. **Pickup codes on paper follow the screen rule:** printed only when the order is paid or cash; never for counter
    sales. Unpaid transfers print in reverse video ("UNPAID - transfer").
19. **Fonts:** superseded by entry 21.
20. **Home-screen app:** web manifest (cat icon, start URL `/admin/pos`); screen wake lock on the till.

## 2026-12-24 — print many receipts

28. **Bulk printing:** `/admin/print?run=` lists a run's preorders in pickup order with tick boxes; Bluetooth/USB sends
    one receipt at a time (can be stopped and resumed), RawBT gets at most 60 KB per tap, the print dialog gets one page
    per receipt. "Printed" marks live in the device's localStorage; nothing is written to orders.
29. **Pickup code on every version:** the print-dialog receipt was missing it. Unpaid transfers still print
    "Pickup code: after payment" (invariant 10). The owner's private note prints only when ticked.

## 2026-12-08 — drinks

27. **Drinks on offer:** Coca-Cola, 7-Up (replaces Sprite) and Soya Bean Milk, all B$1.00 (Soya price is a placeholder;
    the owner changes prices in the Menu tab). Fanta, Suci Water, Heaven and Earth and Sprite are switched off, not
    deleted, so past orders keep their names (migration 0004).

## 2026-12-07 — brand v2, receipts, till fit, installable app

21. **Fonts:** "Cooper BT" is a paid Bitstream licence, so the site self-hosts **Cooper\*** (indestructible type, SIL OFL —
    a faithful revival of Oswald Cooper's Cooper Old Style/Black) as "Wrapped Cooper", with `"Cooper BT"` first in the
    stack so a licensed copy is used if installed. **Bold (700)**: the Wrapped wordmark, page/section headings
    (Signature Shawarmas, Add-Ons & Sides, Drinks…). **Regular (400)**: item names. **Montserrat** (OFL): descriptions,
    body text and prices. Fraunces removed.
22. **Logo:** the roundel ("Brunei Shawarma Wrapped") is too small to read and was removed. The mascot cat running off
    with a wrap (`cat-wrap.png`) is the logo everywhere: header, app icon, favicon, receipts.
23. **Shop:** hero progress bar removed (the "X WRAPS LEFT!" badge stays). Section headings are red pills like the
    printed menu. A category with no available item is hidden, so switching every drink off hides "Drinks (Grab & Go)".
24. **Receipts:** "WRAPPED", the order number and TOTAL print in normal-size bold (no double-width/height). Only the
    pickup code stays large, so staff can read it at arm's length.
25. **Sale-complete sheet:** always fits the screen (two columns on landscape tablets, QR sized to the viewport height);
    the QR e-receipt is always visible instead of behind a button.
26. **"APK":** the till/dashboard is a PWA; Chrome's **Install app** builds a real Android app (WebAPK) with its own
    icon, full screen and shortcuts (Till, Dashboard, Online shop). The till's **Setup** tab has an **Install** button.
    A Play-Store APK (Trusted Web Activity via Bubblewrap) can wrap the same site after deploy if ever wanted; a native
    app would only add silent printing on Bluetooth-Classic printers, which RawBT already covers with one tap.

## 2026-12-07 — v1 build

**Inputs reconciled.** Two AI-generated briefs were supplied: a "master prompt" (audit-first, references files such as
`START-HERE.md`, `legacy/v1`, `docs/PRODUCT.md` that were *not* provided) and a Gemini harness zip (Cloud API bot on a
new SIM). The repository was empty. The owner then said: *"just use what is the most simplistic and best way to make an
order, dashboard, payment screenshot like Take App or Pasan. My number is 7500246 I think."* That instruction wins
where the briefs conflict. Old deployments (`wrapped-order` worker, `wrapped-production` D1) could not be inspected
from this environment (no Cloudflare access) — status unknown.

1. **Web shop + wa.me links, no WhatsApp bot (v1).** Take App's model: customers order on a mobile web page, then tap a
   link that opens WhatsApp to the business number with the order pre-typed. The owner sends status updates with
   pre-written one-tap wa.me messages. Why: works with the owner's existing WhatsApp number today; no Meta business
   verification, no number migration/Coexistence risk, no message templates, no per-conversation fees, nothing to
   break. Cost: messages to customers are one tap, not automatic.
   *Later option:* WhatsApp Cloud API on a separate new number for automatic notifications / chat ordering, reusing
   the same order engine. Needs Meta setup + a cost decision.
2. **Business WhatsApp = `6737500246`** (wrangler var `BUSINESS_WHATSAPP`). Owner wrote "I think"; **confirmed** by the owner later the same day.
   The other number on the new menu artwork (+673 8664607) is not used. Neither number is registered or changed anywhere.
3. **Payment screenshots stored in D1** (BLOB table `payment_proofs`), compressed in the browser to ≤1.9 MB JPEG, type
   checked by magic bytes, max 5 per order, viewable only by the admin. Avoids needing R2.
4. **Capacity is enforced by SQLite CHECK constraints** inside the order batch, not by app-side checks. A closed run
   in the same transaction is forced to fail the CHECK (adds capacity+1). Proven by concurrency tests (and by a
   mutation run: removing the CHECK makes 4 tests fail).
5. **Rice bowl uses 1 wrap unit** of capacity (it uses the same chicken/prep); Party Set 10; sauces/drinks 0.
6. **No cron.** A Run is a manual OPEN/CLOSED switch plus optional open/close times, evaluated on each request.
   "Sold out" is computed from remaining wraps, so cancelling an order reopens sales automatically.
7. **Pickup code + exact address hidden until paid** (or immediately for cash orders). Public page shows only
   "Rimba, Bandar Seri Begawan".
8. **Customer order page is `/o/<random token>`** (not the guessable order number). The page can be shared with the
   collector.
9. **Paid add-ons are refused on Party Sets** (Extra Meat +$2 per set or per wrap is unclear). Free options
   (No Pickles, spice level, Sauce Banjir) apply to all 10 wraps. Mixed = 5 Classic + 5 Meaty.
10. **Abuse limits:** max 3 open unpaid web orders per phone per Run; max 100 wraps per web order (bigger via owner);
    honeypot field; double-tap protection via `client_ref`.
11. **New D1 database name `wrapped-orders`**, so deploying can never alter the old `wrapped-production` data.
12. **Item edits = cancel + re-enter** (keeps the engine simple and capacity exact). Slot, bags, collector, names,
    notes are editable; slot moves shift wraps atomically.
13. **Live "X WRAPS LEFT!"** comes from the database only; the "50 wraps left" poster artwork is not stock data.

## Open questions for the owner

1. Which receipt printer model do you have (or plan to buy)? Decides Bluetooth (automatic) vs RawBT (one tap).
2. Paid extras on Party Sets stay blocked; if you ever want them, what price per set?

## Not done in v1 (from the briefs)

WhatsApp Cloud API bot and automatic notifications; Malay/English chat aliases; ingredient/stock recipes, low-stock
reminders, marketing drafts; per-Run product enable/disable (menu "Sold out" toggle is global); multi-user admin logins.
