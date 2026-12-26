import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import app from '../src/index';
import type { Env } from '../src/env';
import { buildReceipt } from '../public/escpos.js';
import { applyAdminAction, createOrder, getOrderById, updateOrderDetails } from '../src/db/orders';
import { createRun, createTestDb } from './helpers';

const ADMIN = 'print-many-test-token';
let db: D1Database;
let dispose: () => Promise<void>;
let env: Env;
beforeAll(async () => {
  const t = await createTestDb();
  db = t.db;
  dispose = t.dispose;
  env = { DB: db, ADMIN_TOKEN: ADMIN, INSTAGRAM_HANDLE: 'shawarma.bn' } as Env;
});
afterAll(async () => dispose());

const get = (path: string, auth = true) => app.request(`https://shop.test${path}`, { headers: auth ? { Authorization: `Bearer ${ADMIN}` } : {} }, env);
type Row = { slot_label: string; admin_note: string; receipt: Parameters<typeof buildReceipt>[0] & { order_id: number; order_no: string; pickup_code: string | null } };
const text = (b: Uint8Array) => Buffer.from(b).toString('latin1');

let n = 0;
async function place(runId: number, slotId: number, name: string, method: 'CASH' | 'BANK_TRANSFER') {
  const { order } = await createOrder(
    db,
    {
      run_id: runId,
      slot_id: slotId,
      customer_name: name,
      customer_phone: `673812${String(1000 + ++n)}`,
      collector_type: 'SELF',
      payment_method: method,
      customer_note: null,
      items: [{ item_code: 'MEATY_SHAWARMA', quantity: 1, modifiers: ['EXTRA_MEAT'], comment: 'sauce on the side' }],
    },
    { source: 'WEB' },
  );
  return order;
}

describe('print many receipts', () => {
  it('lists active preorders in pickup order, with codes only for paid or cash orders, and changes nothing', async () => {
    const { runId, slotIds } = await createRun(db, { capacity: 50, slots: [20, 20] });
    const late = await place(runId, slotIds[1], 'Late Cash', 'CASH');
    const unpaid = await place(runId, slotIds[0], 'Early Unpaid', 'BANK_TRANSFER');
    const paid = await place(runId, slotIds[0], 'Early Paid', 'BANK_TRANSFER');
    const gone = await place(runId, slotIds[0], 'Cancelled', 'CASH');
    await applyAdminAction(db, paid.id, 'mark_paid');
    await applyAdminAction(db, gone.id, 'cancel');
    await updateOrderDetails(db, late.id, { admin_note: 'Garlic sauce only' });
    await app.request(
      'https://shop.test/api/admin/pos/sale',
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${ADMIN}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ run_id: runId, payment_method: 'CASH', client_ref: 'print-many-walkin', items: [{ item_code: 'CLASSIC_SHAWARMA', quantity: 1 }] }),
      },
      env,
    );
    const snapshot = async () => JSON.stringify((await db.prepare('SELECT * FROM orders WHERE run_id = ? ORDER BY id').bind(runId).all()).results);
    const before = await snapshot();

    const r = await get(`/api/admin/runs/${runId}/receipts.json`);
    expect(r.status).toBe(200);
    const { receipts } = (await r.json()) as { receipts: Row[] };
    expect(receipts.map((x) => x.receipt.order_no)).toEqual([unpaid.order_no, paid.order_no, late.order_no]);
    expect(receipts.map((x) => x.receipt.pickup_code)).toEqual([null, paid.pickup_code, late.pickup_code]);
    expect(receipts[2].admin_note).toBe('Garlic sauce only');

    const paper = text(buildReceipt(receipts[2].receipt, { paper: 58, qr: false, staffNote: receipts[2].admin_note }));
    for (const s of ['PICKUP CODE', late.pickup_code, 'Late Cash', 'Meaty Shawarma', 'Extra Meat', '"sauce on the side"', 'CASH DUE B$7.00', 'STAFF NOTE: Garlic sauce only']) expect(paper).toContain(s);
    expect(text(buildReceipt(receipts[2].receipt, { paper: 58, qr: false }))).not.toContain('Garlic sauce only');
    const noCode = text(buildReceipt(receipts[0].receipt, { paper: 58, qr: false }));
    expect(noCode).toContain('Pickup code: after payment');
    expect(noCode).not.toContain((await getOrderById(db, unpaid.id))!.pickup_code);

    // Print-dialog page: only the ticked orders, code shown, private note only on request.
    const html = await (await get(`/admin/runs/${runId}/receipts?ids=${late.id},${unpaid.id}&w=58`)).text();
    expect(html).toContain(`PICKUP CODE<strong>${late.pickup_code}</strong>`);
    expect(html).toContain('Pickup code: after payment');
    expect(html).not.toContain(paid.order_no);
    expect(html).not.toContain('Garlic sauce only');
    expect(await (await get(`/admin/runs/${runId}/receipts?ids=${late.id}&notes=1`)).text()).toContain('Garlic sauce only');
    expect(await (await get(`/admin/orders/${late.id}/receipt`)).text()).toContain(late.pickup_code);

    expect(await snapshot()).toBe(before);
  });

  it('needs a login', async () => {
    const { runId } = await createRun(db, { capacity: 5 });
    expect((await get(`/api/admin/runs/${runId}/receipts.json`, false)).status).toBe(401);
    expect((await get(`/admin/runs/${runId}/receipts`, false)).status).toBe(302);
    expect((await get(`/admin/print?run=${runId}`, false)).status).toBe(302);
  });
});
