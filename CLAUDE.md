# CLAUDE.md — Wrapped ordering system

Wrapped (@shawarma.bn) is a Brunei shawarma pop-up that sells in **Runs** (one pickup day, ~200 wraps,
hourly pickup slots). This repo is its self-hosted ordering shop + owner dashboard.

Read `docs/DECISIONS.md` before changing behaviour. Business facts: `context/business-profile.json`.

## Stack
Cloudflare Workers + D1 (SQLite) + Hono + Zod + TypeScript. Server-rendered HTML + vanilla JS in `public/`
(served as Workers static assets). No frontend build step, no LLM, no WhatsApp Cloud API in v1.

## Map
- `src/index.ts` — app, security headers, `/health` (readiness, never prints values)
- `src/domain/` — pure logic: `pricing.ts` (the one cart/price/validation function), `kitchen.ts` (prep + money totals),
  `messages.ts` (WhatsApp texts + wa.me links), `phone.ts`, `types.ts`,
  `notes.ts` (cut-in-half check, same rule as `public/shop.js`), `production.ts` (kitchen batches, stickers, chicken, name clashes)
- `src/db/orders.ts` — **the order engine**: `createOrder`, `addPaymentProof`, `applyAdminAction` (state machine),
  `updateOrderDetails`, `addGift`, `mergeOrders`. Web shop and admin both go through it.
- `src/db/kitchen.ts` (made / packed / notes read), `customers.ts` (regulars, counted from past orders), `settings.ts`
- `src/routes/public.ts` — `/` shop, `/o/:token` customer order page, `/api/public/*`
- `src/routes/admin.ts` + `auth.ts` — `/admin*`, `/api/admin/*`, receipts, labels, CSV, backup, proof images
- `src/routes/service.ts` — run day: `/admin/service` (kitchen, packing, pickup → `public/service.js`, `public/notes.js`), paper
  (`/admin/runs/:id/checklist|kitchen|stickers`, `/admin/prep-list`), regulars, settings, entrance photo
- `public/shop.js` (shop + admin manual order), `public/admin.js`, `public/order.js`, `public/app.css`
- Till + printing: `/admin/pos` → `public/pos.js` (ES module); `public/escpos.js` (receipt → ESC/POS bytes, pure,
  tested in `tests/escpos.test.ts`); `public/printer.js` (BLE / USB / RawBT / print-dialog + auto-print station; tabs share one connection over BroadcastChannel);
  `public/paper-print.js` (checklist / kitchen / prep list on receipt paper, `buildSlip`);
  `src/domain/receipt.ts` (server-built receipt model); `/api/admin/pos/sale`, `/api/admin/print-feed`;
  `/admin/print?run=` → `public/print-orders.js` (tick + print many receipts, read-only)
- `public/menu/` food photos, linked by item code in `PHOTOS` (`public/shop.js`); a new item without one just shows no photo
- `public/brand/` logos/icons, `public/fonts/` Cooper\* + Montserrat (OFL), `public/vendor/qrcode.js` (MIT), `public/manifest.webmanifest`
- `db/migrations/` — schema (0001), menu seed (0002), walk-in slot + cash tendered (0003), drinks update (0004), run 3: chicken,
  paid method, kitchen progress, gifts, settings (0005),
  Banjir price + option hints (0006), garlic = tub + Banjir on Party Sets (0007), rice bowl text (0008), old drinks hidden from customers (0009, `is_retired`), rice bowl no longer says basmati (0010). New changes = new numbered migration.
- `tests/` — Vitest on a real local D1 (Miniflare via `getPlatformProxy`); `scripts/e2e.mjs` + `scripts/e2e-runday.mjs` Playwright browser tests

## Invariants (tests cover these — keep them green)
1. **No oversell.** `runs`/`run_slots` have `CHECK (booked_wraps <= capacity_wraps)`. Order creation adds wraps to run
   + slot inside one `DB.batch` (transaction); overflow or a non-OPEN run aborts the whole batch. Never do
   read-then-write capacity checks as the guard.
2. Capacity units: Classic/Meaty/Rice = 1, Party Set = 10, sauce/drinks = 0. Chicken is a second, separate limit
   (`runs.booked_portions <= capacity_portions`, NULL = off): Extra Meat adds one portion per wrap. Both move in the same batch.
3. Prices are integer cents and always come from the DB, never from the client.
4. Spice options are an exclusive group (one of No/Less/Extra Spicy). Paid add-ons refused on Party Sets unless
   `modifiers.party_ok` (Banjir only), charged per wrap (× 10).
5. Screenshot upload only sets `PROOF_RECEIVED`. Only the owner sets `PAID`. Pickup code + exact location are shown
   only when `PAID` or the order is cash (the code alone never opens an order page). Payment status and order status are separate columns.
6. Every state change is a guarded single UPDATE (or batch) — check `meta.changes`; cancel releases wraps exactly once
   (`capacity_released`).
7. Customer order pages use an unguessable token (`/o/<token>`); `Referrer-Policy: no-referrer` everywhere.
8. Admin: `ADMIN_TOKEN` (min 12 chars) via Bearer or HttpOnly SameSite=Strict cookie; browser writes also need
   `X-Requested-With: wrapped-admin`. Missing token = locked (fail closed).
9. No secrets, real customer data or bank screenshots in Git or fixtures.
10. Till sales use the run's hidden walk-in slot (`kind = 'WALK_IN'`, never shown or bookable online) and still count
    against the run's wraps. Receipts never print a pickup code that the customer page would not show.
11. `payment_method` = what the customer chose; `paid_method` = how the money came (NULL on old orders = not recorded).
    Free items are zero-price lines with `gift_reason`, staff only; the loyalty reward is always a garlic tub (`LOYALTY_REWARD`). Orders are combined only by a staff tap (`mergeOrders`).
12. Pickup codes are unique within a run. Customers see the code, never the order number.

## Commands
- `npm run verify` — repo checks + typecheck + tests (run before every commit)
- `npm run dev` (after `npm run db:init:local`, optional `npm run db:demo:local`)
- `ADMIN_TOKEN=... node scripts/e2e.mjs` — browser E2E against the dev server
- `ADMIN_TOKEN=... node scripts/e2e-runday.mjs` — kitchen / packing / pickup / paper E2E (local only)
- `BASE_URL=... npm run smoke` — read-only production check
- `npm run deploy` — migrations + deploy (needs owner's Cloudflare login)

## Don'ts
- Don't modify, migrate or register the owner's WhatsApp numbers with Meta.
- Don't add native Node modules, React/build toolchains, paid SaaS or LLM calls to the order path.
- Don't deploy or touch production without the owner's go-ahead.
