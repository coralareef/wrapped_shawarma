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
  `messages.ts` (WhatsApp texts + wa.me links), `phone.ts`, `types.ts`
- `src/db/orders.ts` — **the order engine**: `createOrder`, `addPaymentProof`, `applyAdminAction` (state machine),
  `updateOrderDetails`. Web shop and admin both go through it.
- `src/routes/public.ts` — `/` shop, `/o/:token` customer order page, `/api/public/*`
- `src/routes/admin.ts` + `auth.ts` — `/admin*`, `/api/admin/*`, receipts, labels, CSV, backup, proof images
- `public/shop.js` (shop + admin manual order), `public/admin.js`, `public/order.js`, `public/app.css`
- Till + printing: `/admin/pos` → `public/pos.js` (ES module); `public/escpos.js` (receipt → ESC/POS bytes, pure,
  tested in `tests/escpos.test.ts`); `public/printer.js` (BLE / USB / RawBT / print-dialog + auto-print station);
  `src/domain/receipt.ts` (server-built receipt model); `/api/admin/pos/sale`, `/api/admin/print-feed`;
  `/admin/print?run=` → `public/print-orders.js` (tick + print many receipts, read-only)
- `public/brand/` logos/icons, `public/fonts/` Cooper\* + Montserrat (OFL), `public/vendor/qrcode.js` (MIT), `public/manifest.webmanifest`
- `db/migrations/` — schema (0001), menu seed (0002), walk-in slot + cash tendered (0003), drinks update (0004). New changes = new numbered migration.
- `tests/` — Vitest on a real local D1 (Miniflare via `getPlatformProxy`); `scripts/e2e.mjs` Playwright browser test

## Invariants (tests cover these — keep them green)
1. **No oversell.** `runs`/`run_slots` have `CHECK (booked_wraps <= capacity_wraps)`. Order creation adds wraps to run
   + slot inside one `DB.batch` (transaction); overflow or a non-OPEN run aborts the whole batch. Never do
   read-then-write capacity checks as the guard.
2. Capacity units: Classic/Meaty/Rice = 1, Party Set = 10, sauce/drinks = 0.
3. Prices are integer cents and always come from the DB, never from the client.
4. Spice options are an exclusive group (one of No/Less/Extra Spicy). Paid add-ons refused on Party Sets.
5. Screenshot upload only sets `PROOF_RECEIVED`. Only the owner sets `PAID`. Pickup code + exact location are shown
   only when `PAID` or the order is cash. Payment status and order status are separate columns.
6. Every state change is a guarded single UPDATE (or batch) — check `meta.changes`; cancel releases wraps exactly once
   (`capacity_released`).
7. Customer order pages use an unguessable token (`/o/<token>`); `Referrer-Policy: no-referrer` everywhere.
8. Admin: `ADMIN_TOKEN` (min 12 chars) via Bearer or HttpOnly SameSite=Strict cookie; browser writes also need
   `X-Requested-With: wrapped-admin`. Missing token = locked (fail closed).
9. No secrets, real customer data or bank screenshots in Git or fixtures.
10. Till sales use the run's hidden walk-in slot (`kind = 'WALK_IN'`, never shown or bookable online) and still count
    against the run's wraps. Receipts never print a pickup code that the customer page would not show.

## Commands
- `npm run verify` — repo checks + typecheck + tests (run before every commit)
- `npm run dev` (after `npm run db:init:local`, optional `npm run db:demo:local`)
- `ADMIN_TOKEN=... node scripts/e2e.mjs` — browser E2E against the dev server
- `BASE_URL=... npm run smoke` — read-only production check
- `npm run deploy` — migrations + deploy (needs owner's Cloudflare login)

## Don'ts
- Don't modify, migrate or register the owner's WhatsApp numbers with Meta.
- Don't add native Node modules, React/build toolchains, paid SaaS or LLM calls to the order path.
- Don't deploy or touch production without the owner's go-ahead.
