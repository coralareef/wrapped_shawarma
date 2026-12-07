# Decisions

Dated record of choices that change behaviour. Newest first within each date.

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
2. **Business WhatsApp = `6737500246`** (wrangler var `BUSINESS_WHATSAPP`). Owner wrote "I think" — **confirm before go-live.**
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

1. Is **+673 750 0246** the WhatsApp number customers should message?
2. Party Sets: should Extra Meat / Extra Garlic be allowed? At what price per set?
3. Should unpaid bank-transfer orders auto-cancel after some hours to free wraps?
4. Allow **Cash on pickup** for everyone, or only some customers / Runs?
5. Is the old `wrapped-order` worker still used by anything? (Deploying replaces it; rollback is available.)

## Not done in v1 (from the briefs)

WhatsApp Cloud API bot and automatic notifications; Malay/English chat aliases; ingredient/stock recipes, low-stock
reminders, marketing drafts; per-Run product enable/disable (menu "Sold out" toggle is global); multi-user admin logins.
