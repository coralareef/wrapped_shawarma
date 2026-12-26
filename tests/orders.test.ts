import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { addPaymentProof, applyAdminAction, createOrder, getOrderItems, pickupReleased, updateOrderDetails } from '../src/db/orders';
import { getRun, getSlots } from '../src/db/runs';
import { baseOrder, createRun, createTestDb } from './helpers';

let db: D1Database;
let dispose: () => Promise<void>;

beforeAll(async () => {
  ({ db, dispose } = await createTestDb());
});
afterAll(async () => dispose());

beforeEach(async () => {
  await db.batch([
    db.prepare('DELETE FROM order_events'),
    db.prepare('DELETE FROM payment_proofs'),
    db.prepare('DELETE FROM order_items'),
    db.prepare('DELETE FROM orders'),
    db.prepare('DELETE FROM run_slots'),
    db.prepare('DELETE FROM runs'),
  ]);
});

const png = () => new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]).buffer;

describe('createOrder (real local D1)', () => {
  it('creates an order with server-side prices, order number and reserved wraps', async () => {
    const { runId, slotIds } = await createRun(db);
    const { order } = await createOrder(
      db,
      baseOrder(runId, slotIds[0], {
        items: [
          { item_code: 'CLASSIC_SHAWARMA', quantity: 2, modifiers: ['EXTRA_MEAT'] },
          { item_code: 'PARTY_SHAWARMA', quantity: 1, party_config: 'CLASSIC' },
          { item_code: 'DRINK_COCA_COLA', quantity: 2 },
        ],
      }),
      { source: 'WEB' },
    );
    expect(order.order_no).toBe('WR-20261220-001');
    expect(order.total_cents).toBe(2 * 700 + 4500 + 200);
    expect(order.total_wraps).toBe(12);
    expect(order.payment_status).toBe('UNPAID');
    expect(order.pickup_code).toMatch(/^\d{4}$/);
    expect(order.public_token.length).toBeGreaterThanOrEqual(20);
    expect((await getRun(db, runId))!.booked_wraps).toBe(12);
    expect((await getSlots(db, runId))[0].booked_wraps).toBe(12);
    expect(await getOrderItems(db, order.id)).toHaveLength(3);

    const second = await createOrder(db, baseOrder(runId, slotIds[1], { customer_phone: '6738000002' }), { source: 'WEB' });
    expect(second.order.order_no).toBe('WR-20261220-002');
  });

  it('is idempotent on client_ref (double-tap does not double-book)', async () => {
    const { runId, slotIds } = await createRun(db);
    const input = baseOrder(runId, slotIds[0], { client_ref: 'abc-123' });
    const a = await createOrder(db, input, { source: 'WEB' });
    const b = await createOrder(db, input, { source: 'WEB' });
    expect(b.duplicate).toBe(true);
    expect(b.order.id).toBe(a.order.id);
    expect((await getRun(db, runId))!.booked_wraps).toBe(1);
  });

  it('never oversells: 40 concurrent 1-wrap orders against 5 remaining wraps', async () => {
    const { runId, slotIds } = await createRun(db, { capacity: 200, slots: [300] });
    await db.prepare('UPDATE runs SET booked_wraps = 195 WHERE id = ?').bind(runId).run();
    const results = await Promise.allSettled(
      Array.from({ length: 40 }, (_, i) =>
        createOrder(db, baseOrder(runId, slotIds[0], { customer_phone: `67380${String(i).padStart(5, '0')}` }), { source: 'WEB' }),
      ),
    );
    const ok = results.filter((r) => r.status === 'fulfilled');
    expect(ok).toHaveLength(5);
    const run = (await getRun(db, runId))!;
    expect(run.booked_wraps).toBe(200);
    const count = await db.prepare('SELECT COUNT(*) AS n FROM orders WHERE run_id = ?').bind(runId).first<{ n: number }>();
    expect(count!.n).toBe(5);
  });

  it('199/200: a Party Set (10 wraps) is refused, a single wrap fits', async () => {
    const { runId, slotIds } = await createRun(db, { capacity: 200, slots: [300] });
    await db.prepare('UPDATE runs SET booked_wraps = 199 WHERE id = ?').bind(runId).run();
    await expect(
      createOrder(db, baseOrder(runId, slotIds[0], { items: [{ item_code: 'PARTY_SHAWARMA', quantity: 1, party_config: 'MEATY' }] }), {
        source: 'WEB',
      }),
    ).rejects.toThrow(/Only 1 wraps left/);
    await createOrder(db, baseOrder(runId, slotIds[0]), { source: 'WEB' });
    await expect(createOrder(db, baseOrder(runId, slotIds[0], { customer_phone: '6738000009' }), { source: 'WEB' })).rejects.toThrow(
      /sold out/,
    );
  });

  it('enforces slot capacity separately from run capacity', async () => {
    const { runId, slotIds } = await createRun(db, { capacity: 200, slots: [10, 50] });
    await createOrder(db, baseOrder(runId, slotIds[0], { items: [{ item_code: 'CLASSIC_SHAWARMA', quantity: 8 }] }), { source: 'WEB' });
    await expect(
      createOrder(db, baseOrder(runId, slotIds[0], { customer_phone: '6738000002', items: [{ item_code: 'CLASSIC_SHAWARMA', quantity: 3 }] }), {
        source: 'WEB',
      }),
    ).rejects.toThrow(/only has 2 wraps left/);
    // concurrent slot pressure
    const results = await Promise.allSettled(
      Array.from({ length: 10 }, (_, i) =>
        createOrder(db, baseOrder(runId, slotIds[0], { customer_phone: `6739${String(i).padStart(6, '0')}` }), { source: 'WEB' }),
      ),
    );
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(2);
    expect((await getSlots(db, runId))[0].booked_wraps).toBe(10);
  });

  it('refuses web orders for closed / not-yet-open runs and slots from another run', async () => {
    const closed = await createRun(db, { status: 'CLOSED' });
    await expect(createOrder(db, baseOrder(closed.runId, closed.slotIds[0]), { source: 'WEB' })).rejects.toThrow(/closed/);
    // admin can still add to a CLOSED run
    await expect(createOrder(db, baseOrder(closed.runId, closed.slotIds[0]), { source: 'ADMIN' })).resolves.toBeTruthy();

    const future = await createRun(db, { open_at: '2099-01-01T00:00:00+08:00' });
    await expect(createOrder(db, baseOrder(future.runId, future.slotIds[0]), { source: 'WEB' })).rejects.toThrow(/not opened/);
    const past = await createRun(db, { close_at: '2020-01-01T00:00:00+08:00' });
    await expect(createOrder(db, baseOrder(past.runId, past.slotIds[0]), { source: 'WEB' })).rejects.toThrow(/closed/);

    const other = await createRun(db);
    await expect(createOrder(db, baseOrder(other.runId, closed.slotIds[0]), { source: 'WEB' })).rejects.toThrow(/pickup time/);
  });

  it('a run closed between the check and the write is still refused (status guard inside the transaction)', async () => {
    const { runId, slotIds } = await createRun(db);
    const run = (await getRun(db, runId))!;
    // simulate the race: the route saw OPEN, the owner closes before the batch runs
    await db.prepare("UPDATE runs SET status = 'CLOSED' WHERE id = ?").bind(runId).run();
    const stmt = db
      .prepare(
        `UPDATE runs SET booked_wraps = booked_wraps + CASE WHEN status = 'OPEN' THEN 1 ELSE capacity_wraps + 1 END WHERE id = ?`,
      )
      .bind(run.id);
    await expect(db.batch([stmt])).rejects.toThrow(/CHECK constraint failed/);
  });

  it('limits open unpaid web orders per phone', async () => {
    const { runId, slotIds } = await createRun(db);
    for (let i = 0; i < 3; i++) await createOrder(db, baseOrder(runId, slotIds[0]), { source: 'WEB' });
    await expect(createOrder(db, baseOrder(runId, slotIds[0]), { source: 'WEB' })).rejects.toThrow(/unpaid orders/);
  });
});

describe('payment + fulfilment state machine', () => {
  it('proof -> PROOF_RECEIVED only; pickup code released only after owner marks paid', async () => {
    const { runId, slotIds } = await createRun(db);
    const { order } = await createOrder(db, baseOrder(runId, slotIds[0]), { source: 'WEB' });
    expect(pickupReleased(order)).toBe(false);

    const afterProof = await addPaymentProof(db, order.public_token, 'image/png', png());
    expect(afterProof.payment_status).toBe('PROOF_RECEIVED');
    expect(pickupReleased(afterProof)).toBe(false);

    await expect(applyAdminAction(db, order.id, 'mark_collected')).rejects.toThrow(/Payment must be verified/);
    const paid = await applyAdminAction(db, order.id, 'mark_paid');
    expect(paid.payment_status).toBe('PAID');
    expect(pickupReleased(paid)).toBe(true);
    await expect(applyAdminAction(db, order.id, 'mark_paid')).rejects.toThrow(/Only unpaid/);
    await expect(addPaymentProof(db, order.public_token, 'image/png', png())).rejects.toThrow(/already verified/);

    const ready = await applyAdminAction(db, order.id, 'mark_ready');
    expect(ready.order_status).toBe('READY');
    expect(ready.payment_status).toBe('PAID'); // separate columns
    const collected = await applyAdminAction(db, order.id, 'mark_collected');
    expect(collected.order_status).toBe('COLLECTED');
    await expect(applyAdminAction(db, order.id, 'cancel')).rejects.toThrow(/Only placed or ready/);
    const ev = await db.prepare('SELECT action FROM order_events WHERE order_id = ? ORDER BY id').bind(order.id).all<{ action: string }>();
    expect(ev.results.map((e) => e.action)).toEqual(['created', 'proof_uploaded', 'mark_paid', 'mark_ready', 'mark_collected']);
  });

  it('reject proof returns to UNPAID; cash orders get pickup details without proof and may still send a transfer', async () => {
    const { runId, slotIds } = await createRun(db);
    const { order } = await createOrder(db, baseOrder(runId, slotIds[0]), { source: 'WEB' });
    await addPaymentProof(db, order.public_token, 'image/png', png());
    const rejected = await applyAdminAction(db, order.id, 'reject_proof', 'wrong amount');
    expect(rejected.payment_status).toBe('UNPAID');

    const cash = await createOrder(db, baseOrder(runId, slotIds[0], { payment_method: 'CASH', customer_phone: '6738000002' }), {
      source: 'WEB',
    });
    expect(pickupReleased(cash.order)).toBe(true);
    // Chose cash, then transferred after all: staff must check the bank, and the code they already have stays valid.
    const switched = await addPaymentProof(db, cash.order.public_token, 'image/png', png());
    expect(switched.payment_status).toBe('PROOF_RECEIVED');
    expect(pickupReleased(switched)).toBe(true);
    expect((await applyAdminAction(db, cash.order.id, 'mark_paid')).paid_method).toBe('BANK_TRANSFER');
  });

  it('cancel releases wraps exactly once, even when clicked twice concurrently', async () => {
    const { runId, slotIds } = await createRun(db);
    const { order } = await createOrder(db, baseOrder(runId, slotIds[0], { items: [{ item_code: 'CLASSIC_SHAWARMA', quantity: 7 }] }), {
      source: 'WEB',
    });
    await createOrder(db, baseOrder(runId, slotIds[0], { customer_phone: '6738000002' }), { source: 'WEB' });
    expect((await getRun(db, runId))!.booked_wraps).toBe(8);
    const results = await Promise.allSettled([applyAdminAction(db, order.id, 'cancel'), applyAdminAction(db, order.id, 'cancel')]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect((await getRun(db, runId))!.booked_wraps).toBe(1);
    expect((await getSlots(db, runId))[0].booked_wraps).toBe(1);
    await expect(addPaymentProof(db, order.public_token, 'image/png', png())).rejects.toThrow(/cancelled/);
    await expect(applyAdminAction(db, order.id, 'mark_paid')).rejects.toThrow();
  });

  it('cancel then refund for paid orders', async () => {
    const { runId, slotIds } = await createRun(db);
    const { order } = await createOrder(db, baseOrder(runId, slotIds[0]), { source: 'ADMIN', markPaid: true });
    expect(order.payment_status).toBe('PAID');
    await applyAdminAction(db, order.id, 'cancel', 'customer asked');
    const refunded = await applyAdminAction(db, order.id, 'mark_refunded');
    expect(refunded.payment_status).toBe('REFUNDED');
  });

  it('moving pickup slot moves wraps atomically and respects slot capacity', async () => {
    const { runId, slotIds } = await createRun(db, { slots: [20, 5] });
    const { order } = await createOrder(db, baseOrder(runId, slotIds[0], { items: [{ item_code: 'CLASSIC_SHAWARMA', quantity: 4 }] }), {
      source: 'WEB',
    });
    const moved = await updateOrderDetails(db, order.id, { slot_id: slotIds[1], bag_count: 2 });
    expect(moved.slot_id).toBe(slotIds[1]);
    expect(moved.bag_count).toBe(2);
    let slots = await getSlots(db, runId);
    expect(slots.map((s) => s.booked_wraps)).toEqual([0, 4]);

    const big = await createOrder(
      db,
      baseOrder(runId, slotIds[0], { customer_phone: '6738000002', items: [{ item_code: 'CLASSIC_SHAWARMA', quantity: 6 }] }),
      { source: 'WEB' },
    );
    await expect(updateOrderDetails(db, big.order.id, { slot_id: slotIds[1] })).rejects.toThrow(/does not have room/);
    slots = await getSlots(db, runId);
    expect(slots.map((s) => s.booked_wraps)).toEqual([6, 4]);
  });
});

describe('order numbers across runs', () => {
  it('stay unique when several runs share a date, even after a date edit', async () => {
    const { db, dispose } = await createTestDb();
    try {
      const a = await createRun(db, { event_date: '2027-03-01' });
      const b = await createRun(db, { event_date: '2027-03-01' });
      const c = await createRun(db, { event_date: '2027-03-02' });
      const o1 = await createOrder(db, baseOrder(a.runId, a.slotIds[0]), { source: 'WEB' });
      const o2 = await createOrder(db, baseOrder(b.runId, b.slotIds[0], { customer_phone: '6738000002' }), { source: 'WEB' });
      expect(o1.order.order_no).toBe('WR-20270301-001');
      expect(o2.order.order_no).toBe('WR-20270301B-001');
      // Run C moves onto the same date: its next number would clash with nothing, but A's could; both still succeed.
      await db.prepare("UPDATE runs SET event_date = '2027-03-01' WHERE id = ?").bind(c.runId).run();
      await db.prepare("UPDATE runs SET event_date = '2027-03-05' WHERE id = ?").bind(a.runId).run();
      const o3 = await createOrder(db, baseOrder(b.runId, b.slotIds[0], { customer_phone: '6738000003' }), { source: 'WEB' });
      // B is now the first run on 03-01, so its plain number 002 is free; it gets WR-20270301-002.
      expect(o3.order.order_no).toBe('WR-20270301-002');
      await db.prepare("UPDATE runs SET event_date = '2027-03-01' WHERE id = ?").bind(a.runId).run();
      const o4 = await createOrder(db, baseOrder(a.runId, a.slotIds[0], { customer_phone: '6738000004' }), { source: 'WEB' });
      // A is first on 03-01 again; WR-20270301-002 is taken by B, so the fallback form is used.
      expect(o4.order.order_no).toBe(`WR-20270301-R${a.runId}-002`);
    } finally {
      await dispose();
    }
  });
});
