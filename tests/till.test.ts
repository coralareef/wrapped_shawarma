import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import app from '../src/index';
import type { Env } from '../src/env';
import { createRun, createTestDb } from './helpers';

const ADMIN = 'test-admin-token-0123456789';
let env: Env;
let db: D1Database;
let dispose: () => Promise<void>;

beforeAll(async () => {
  const t = await createTestDb();
  dispose = t.dispose;
  db = t.db;
  env = {
    DB: t.db,
    ADMIN_TOKEN: ADMIN,
    BANK_ACCOUNT_DETAILS: 'TEST BANK 000',
    BUSINESS_WHATSAPP: '6737500246',
    PICKUP_AREA_TEXT: 'Rimba',
    PICKUP_LOCATION_TEXT: 'SECRET-EXACT-ADDRESS',
    PICKUP_MAPS_URL: 'https://maps.example/secret-pin',
    INSTAGRAM_HANDLE: 'shawarma.bn',
  };
});
afterAll(async () => dispose());

const req = (path: string, init?: RequestInit) => app.request(`https://shop.test${path}`, init, env);
const H = { Authorization: `Bearer ${ADMIN}`, 'Content-Type': 'application/json' };
let refN = 0;
const ref = () => `till-test-ref-${++refN}-${Math.random().toString(36).slice(2, 8)}`;

type SaleResponse = {
  order: { id: number; order_no: string };
  receipt: {
    walk_in: boolean;
    paid: boolean;
    pickup_code: string | null;
    change_cents: number | null;
    cash_tendered_cents: number | null;
    total_cents: number;
    payment_label: string;
    url: string;
    lines: { qty: number; name: string; detail: string }[];
  };
  whatsapp: string | null;
  duplicate: boolean;
  error?: string;
  message?: string;
};

async function sale(body: Record<string, unknown>) {
  const r = await req('/api/admin/pos/sale', { method: 'POST', headers: H, body: JSON.stringify({ client_ref: ref(), ...body }) });
  return { status: r.status, body: (await r.json()) as SaleResponse };
}
const runRow = (id: number) => db.prepare('SELECT booked_wraps, capacity_wraps FROM runs WHERE id = ?').bind(id).first<{ booked_wraps: number }>();

describe('till (counter sales)', () => {
  it('a cash sale is paid + collected at once, with change, on a hidden walk-in slot', async () => {
    const { runId } = await createRun(db, { capacity: 50 });
    const { status, body } = await sale({
      run_id: runId,
      payment_method: 'CASH',
      cash_tendered_cents: 2000,
      customer_phone: '8123456',
      items: [
        { item_code: 'MEATY_SHAWARMA', quantity: 2, modifiers: ['EXTRA_SPICY'] },
        { item_code: 'GARLIC_SAUCE_TUB', quantity: 1 },
      ],
    });
    expect(status).toBe(201);
    const o = await db.prepare('SELECT * FROM orders WHERE id = ?').bind(body.order.id).first<Record<string, unknown>>();
    expect(o).toMatchObject({ payment_status: 'PAID', order_status: 'COLLECTED', payment_method: 'CASH', source: 'ADMIN', customer_name: 'Walk-in' });
    expect(o!.collected_at).toBeTruthy();
    expect(body.receipt.walk_in).toBe(true);
    expect(body.receipt.cash_tendered_cents).toBe(2000);
    expect(body.receipt.change_cents).toBe(2000 - body.receipt.total_cents);
    expect(body.receipt.pickup_code).toBeNull(); // nothing to pick up later
    expect(body.receipt.lines[0]).toMatchObject({ qty: 2, name: 'Meaty Shawarma' });
    expect(body.whatsapp).toMatch(/^https:\/\/wa\.me\/6738123456\?text=/);
    expect((await runRow(runId))!.booked_wraps).toBe(2); // counts against the run's wraps

    const slot = await db.prepare('SELECT * FROM run_slots WHERE id = ?').bind(o!.slot_id).first<Record<string, unknown>>();
    expect(slot).toMatchObject({ kind: 'WALK_IN', is_active: 0 });

    // The e-receipt page works and never shows the pickup address.
    const page = await (await req(new URL(body.receipt.url).pathname)).text();
    expect(page).toContain('Bought at the Wrapped counter');
    expect(page).toContain('Change');
    expect(page).not.toContain('SECRET-EXACT-ADDRESS');
  });

  it('refuses cash short of the total, and transfer sales ignore tendered cash', async () => {
    const { runId } = await createRun(db, { capacity: 50 });
    const short = await sale({ run_id: runId, payment_method: 'CASH', cash_tendered_cents: 100, items: [{ item_code: 'CLASSIC_SHAWARMA', quantity: 1 }] });
    expect(short.status).toBe(400);
    expect(short.body.error).toBe('CASH_SHORT');
    expect((await runRow(runId))!.booked_wraps).toBe(0);
    const transfer = await sale({ run_id: runId, payment_method: 'BANK_TRANSFER', cash_tendered_cents: 9999, items: [{ item_code: 'CLASSIC_SHAWARMA', quantity: 1 }] });
    expect(transfer.status).toBe(201);
    expect(transfer.body.receipt).toMatchObject({ cash_tendered_cents: null, change_cents: null, payment_label: 'PAID - transfer' });
  });

  it('a double-tapped sale (same client_ref) is recorded once', async () => {
    const { runId } = await createRun(db, { capacity: 50 });
    const body = { run_id: runId, payment_method: 'CASH', client_ref: ref(), items: [{ item_code: 'CLASSIC_SHAWARMA', quantity: 3 }] };
    const [a, b] = await Promise.all([sale(body), sale(body)]);
    expect(a.body.order.id).toBe(b.body.order.id);
    expect((await runRow(runId))!.booked_wraps).toBe(3);
  });

  it('cannot sell more wraps than the run has left (no oversell at the counter either)', async () => {
    const { runId } = await createRun(db, { capacity: 12 });
    const party = await sale({ run_id: runId, payment_method: 'CASH', items: [{ item_code: 'PARTY_SHAWARMA', quantity: 1, party_config: 'MIXED' }] });
    expect(party.status).toBe(201);
    const tooMany = await sale({ run_id: runId, payment_method: 'CASH', items: [{ item_code: 'CLASSIC_SHAWARMA', quantity: 3 }] });
    expect(tooMany.status).toBe(409);
    expect(tooMany.body.message).toMatch(/Only 2 wraps left/);
    // Many taps at once on the last 2 wraps: exactly 2 succeed.
    const results = await Promise.all(
      Array.from({ length: 6 }, () => sale({ run_id: runId, payment_method: 'CASH', items: [{ item_code: 'CLASSIC_SHAWARMA', quantity: 1 }] })),
    );
    expect(results.filter((r) => r.status === 201)).toHaveLength(2);
    expect((await runRow(runId))!.booked_wraps).toBe(12);
  });

  it('concurrent first sales create exactly one walk-in slot per run', async () => {
    const { runId } = await createRun(db, { capacity: 100 });
    await Promise.all(
      Array.from({ length: 5 }, () => sale({ run_id: runId, payment_method: 'CASH', items: [{ item_code: 'CLASSIC_SHAWARMA', quantity: 1 }] })),
    );
    const n = await db.prepare("SELECT COUNT(*) AS n FROM run_slots WHERE run_id = ? AND kind = 'WALK_IN'").bind(runId).first<{ n: number }>();
    expect(n!.n).toBe(1);
  });

  it('counter-only day: a CLOSED run sells at the till but not online; DRAFT runs refuse', async () => {
    const created = await req('/api/admin/runs', {
      method: 'POST',
      headers: H,
      body: JSON.stringify({ name: 'Market day', event_date: '2026-12-24', capacity_wraps: 80, status: 'CLOSED' }),
    });
    expect(created.status).toBe(201);
    const { run } = (await created.json()) as { run: { id: number } };
    expect((await sale({ run_id: run.id, payment_method: 'CASH', items: [{ item_code: 'CLASSIC_SHAWARMA', quantity: 1 }] })).status).toBe(201);
    const { runId: draft } = await createRun(db, { status: 'DRAFT' });
    expect((await sale({ run_id: draft, payment_method: 'CASH', items: [{ item_code: 'CLASSIC_SHAWARMA', quantity: 1 }] })).status).toBe(409);
  });

  it('the walk-in slot is never offered online and cannot be booked by the public', async () => {
    const { runId, slotIds } = await createRun(db, { capacity: 100 });
    const s = await sale({ run_id: runId, payment_method: 'CASH', items: [{ item_code: 'CLASSIC_SHAWARMA', quantity: 1 }] });
    const walkInSlot = (await db.prepare('SELECT slot_id FROM orders WHERE id = ?').bind(s.body.order.id).first<{ slot_id: number }>())!.slot_id;
    const store = (await (await req('/api/public/storefront')).json()) as { run: { id: number } | null; slots: { id: number }[] };
    if (store.run?.id === runId) {
      expect(store.slots.map((x) => x.id)).toEqual(slotIds);
    }
    const web = await req('/api/public/orders', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        run_id: runId,
        slot_id: walkInSlot,
        customer_name: 'Sneaky',
        customer_phone: '8111111',
        collector_type: 'SELF',
        payment_method: 'CASH',
        items: [{ item_code: 'CLASSIC_SHAWARMA', quantity: 1 }],
      }),
    });
    expect(web.status).toBe(409);
    // Counter sales don't get bag labels.
    const labels = await (await req(`/admin/runs/${runId}/labels`, { headers: H })).text();
    expect(labels).not.toContain(s.body.order.order_no);
  });
});

describe('auto-print feed', () => {
  type Feed = { cursor: number; jobs: { kind: string; order_no: string; receipt: { pickup_code: string | null; payment_label: string } }[] };
  const feed = async (after?: number) =>
    (await (await req(`/api/admin/print-feed${after === undefined ? '' : `?after=${after}`}`, { headers: H })).json()) as Feed;

  it('starts at "now", then returns new online orders and verified payments only', async () => {
    const { runId, slotIds } = await createRun(db, { capacity: 100, event_date: '2026-12-01' });
    const start = await feed();
    expect(start.jobs).toEqual([]);
    expect(start.cursor).toBeGreaterThan(0);
    expect((await feed(start.cursor)).jobs).toEqual([]);

    const web = await req('/api/public/orders', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        run_id: runId,
        slot_id: slotIds[0],
        customer_name: 'Feed Test',
        customer_phone: '8222222',
        collector_type: 'SELF',
        payment_method: 'BANK_TRANSFER',
        items: [{ item_code: 'CLASSIC_SHAWARMA', quantity: 1 }],
      }),
    });
    expect(web.status).toBe(201);
    const { order_no } = (await web.json()) as { order_no: string };
    // Manual (owner-entered) orders and till sales don't print through the feed.
    await req('/api/admin/orders', {
      method: 'POST',
      headers: H,
      body: JSON.stringify({
        run_id: runId,
        slot_id: slotIds[0],
        customer_name: 'Phone order',
        customer_phone: '',
        collector_type: 'SELF',
        payment_method: 'CASH',
        items: [{ item_code: 'CLASSIC_SHAWARMA', quantity: 1 }],
      }),
    });
    await sale({ run_id: runId, payment_method: 'CASH', items: [{ item_code: 'CLASSIC_SHAWARMA', quantity: 1 }] });

    const f1 = await feed(start.cursor);
    expect(f1.jobs.map((j) => [j.kind, j.order_no])).toEqual([['new_online_order', order_no]]);
    expect(f1.jobs[0].receipt.pickup_code).toBeNull(); // unpaid transfer: no code on paper either
    expect(f1.jobs[0].receipt.payment_label).toBe('UNPAID - transfer');
    expect((await feed(f1.cursor)).jobs).toEqual([]);

    const id = (await db.prepare('SELECT id FROM orders WHERE order_no = ?').bind(order_no).first<{ id: number }>())!.id;
    await req(`/api/admin/orders/${id}/actions/mark_paid`, { method: 'POST', headers: H, body: '{}' });
    const f2 = await feed(f1.cursor);
    expect(f2.jobs.map((j) => j.kind)).toEqual(['payment_verified']);
    expect(f2.jobs[0].receipt.pickup_code).toMatch(/^\d{4}$/);
  });

  it('a cursor from a reset database starts over from now', async () => {
    const f = await feed(99_999_999);
    expect(f.jobs).toEqual([]);
    expect(f.cursor).toBeLessThan(99_999_999);
  });

  it('receipt JSON for any order', async () => {
    const { runId } = await createRun(db, { capacity: 100 });
    const s = await sale({ run_id: runId, payment_method: 'CASH', items: [{ item_code: 'CLASSIC_SHAWARMA', quantity: 1 }] });
    const r = await req(`/api/admin/orders/${s.body.order.id}/receipt.json`, { headers: H });
    expect(r.status).toBe(200);
    expect(((await r.json()) as { receipt: { order_no: string } }).receipt.order_no).toBe(s.body.order.order_no);
    expect((await req('/api/admin/orders/999999/receipt.json', { headers: H })).status).toBe(404);
  });

  it.each([
    ['POST', '/api/admin/pos/sale'],
    ['GET', '/api/admin/print-feed'],
    ['GET', '/api/admin/orders/1/receipt.json'],
  ])('%s %s requires auth', async (method, path) => {
    const r = await req(path, { method, headers: { 'Content-Type': 'application/json' }, body: method === 'GET' ? undefined : '{}' });
    expect(r.status).toBe(401);
  });

  it('the till page needs login and links the home-screen manifest', async () => {
    const anon = await req('/admin/pos');
    expect(anon.status).toBe(302);
    const page = await (await req('/admin/pos', { headers: H })).text();
    expect(page).toContain('rel="manifest"');
    expect(page).toContain('type="module" src="/pos.js');
  });
});
