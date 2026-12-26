# Run 3: how the day works

Four people, three screens and one sheet of paper. If the internet drops, the paper carries on.

| Who | Uses |
|---|---|
| Chicken + fries | Paper, and a timer |
| Assembly | **Kitchen** screen on the old monitor |
| Packing | **Packing** screen on a tablet, plus wrap stickers |
| Pickup + payments | **Pickup** screen on a phone, or the paper checklist |

All screens open from the dashboard: **Run day**. Type your name once on each device (top right).

## Before you open orders

1. **Run & slots:** create the Run. Set **wraps** and **chicken portions**. Cooked chicken in grams ÷ 80 = portions,
   so 16 kg is 200. Keep a few back for family and mistakes.
2. **Settings:** write one line of directions and add a photo of the entrance. Only customers who may see the address see them.
3. Place one test order from a phone, then cancel it.

## The day before

1. **Orders → Read notes.** Open each one. "5 Classic, 1 no pickles" → **Split off 1** → **No Pickles** → save.
2. **To verify:** check the bank, then **Transfer seen in bank**, then send the WhatsApp.
3. **Kitchen tab → print:** prep checklist, pickup checklist (2 copies), kitchen sheet, wrap stickers, bag labels.
   Print again if orders change. Each sheet shows its print time.

## During service

**Kitchen**

![Kitchen screen](run3-kitchen.png)

Make the number on the screen, then **DONE**. **NEXT** skips it for now without marking anything. **+1 made** is for part
of a batch, **Undo last** for a mistake. On a keypad: Enter is done, → is next, Backspace is undo.

**Write the code on the wrap.** As soon as a wrap is closed, write what the screen says with a marker:

| Write | Means |
|---|---|
| **C** / **M** / **R** | Classic / Meaty / Rice bowl |
| **NS** / **LS** / **ES** | No / Less / Extra Spicy |
| **SB** | Sauce Banjir |
| **EM** | Extra Meat |
| **NP** / **NV** | No Pickles / No Veggies |
| **!** | There is a note: read it on the screen |

So a Meaty, extra spicy, banjir is **M ES SB**. It is just the first letters. Normal ones only get C or M.

**Packing**

Pick a code, match the marker code on the wrap with the one on the screen, put each thing in the bag, tick it. **Bag closed: READY** only works when everything is ticked.

**Pickup**

![Pickup screen](run3-pickup.png)

1. "Your code, please?" A name is fine unless it says **Same name: phone ends 1234**. Then ask for
   their phone number (or code) and compare. Never combine those two: they are different people.
2. Then one button:

| They… | Tap |
|---|---|
| have paid | **Collected** |
| pay cash now | **Paid cash + collected** |
| transferred, and you see it in the bank | **Transfer seen + collected** |
| say they transferred, but you can't see it yet | **Says they transferred**, then check the bank |
| take the food and pay later | **Give now, pay later**, and write who agreed and why |

A screenshot is not money. Only the bank app is.

**Walk-ins:** use the Till as before. They use the same wraps and chicken.

## Paper checklist

![Pickup checklist](run3-checklist.png)

Tick Cash or Transfer, then Collected. Each line is the name, what they ordered, and paid or not.

**Copying paper back into the app** (when the internet returns, at a shift change, and at closing):

1. One person reads, one person taps. Go down the sheet, one pickup time at a time.
2. For each tick on paper that is still open on the phone, tap the same thing.
3. Already collected on the phone? Leave it. The app will not take the money twice.
4. Written walk-ins: key each one into the Till, then cross it out.
5. Differences: circle them and ask before changing anything.

## Closing

1. **To collect** should be empty. Late people keep their code.
2. **Collected, not paid** should be empty, or you know who owes.
3. Count the cash against **Received: cash** on the dashboard, and the bank against **transfer**.
4. **Full backup**, then write down leftovers and what ran out.

## Five-minute family rehearsal

Create a Run called "Practice" and leave it **closed**, so customers never see it.

| Minute | Do |
|---|---|
| 0 | **+ Order** twice: "Aina A", 2 Classic + 1 Meaty extra spicy, cash. "Aina B", 5 Classic with the note "1 no pickles", transfer. |
| 1 | Open Kitchen, Packing and Pickup on three devices. Print the pickup checklist. |
| 2 | Kitchen: read the note, split 4 + 1, press DONE until it is empty. |
| 3 | Packing: tick and close both bags. |
| 4 | Pickup: "I'm Aina" → ask for the code. A pays by transfer instead of cash. B says they transferred but it isn't there. |
| 5 | Turn the phone's internet off and tap Collected. It must say NOT saved. Use the paper, turn it on, copy back. |

Cancel the practice orders afterwards, so they don't count for anyone.

## Regulars

The **Regulars** tab lists customers by phone number, from all past orders. The Till shows it when you type a number.

Loyalty is **off**. To start: Settings → tick it. Each run they buy at and collect crosses off one circle on their card,
however much they buy. The card has 5 circles and the first 2 are already crossed off, so 3 runs earn a free garlic tub. Both
numbers can be changed. Past runs count. Customers see the card on their order page once they have paid. You give the free
tub from the order. A cancelled order gives the reward back.

## "Can I add something?"

**+ Order** with the same phone number and pickup time, then open one of the two and tap **Combine into this order**.

## For whoever updates the live site

- Do it when preorders are **closed**. First: `npx wrangler d1 export wrapped-orders --remote --output=backup.sql`.
- `npm run deploy` applies migrations `0005` to `0007`, then the new version. They add columns and tables, and set
  Sauce Banjir to B$1 and switch off the old Extra Garlic option for new orders.
  Old orders, prices and the CSV stay as they are.
- Runs that already exist have no chicken limit until you set one. The dashboard reminds you.
- To go back: `npx wrangler rollback`. **Leave the database alone**; the old version works with the extra columns.
- If the old version ran for a while and you return to the new one, recount the chicken once. Save this as
  `recount.sql`, then run `npx wrangler d1 execute wrapped-orders --remote --file=recount.sql`:

  ```sql
  UPDATE order_items SET portions_each = wrap_units_each * (CASE WHEN modifiers_json LIKE '%"EXTRA_MEAT"%' THEN 2 ELSE 1 END);
  UPDATE orders SET chicken_portions = COALESCE((SELECT SUM(i.quantity * i.portions_each) FROM order_items i WHERE i.order_id = orders.id), 0);
  UPDATE runs SET booked_portions = COALESCE((SELECT SUM(o.chicken_portions) FROM orders o WHERE o.run_id = runs.id AND o.capacity_released = 0), 0);
  ```
