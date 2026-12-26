import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import app from '../src/index';
import type { Env } from '../src/env';
import { confirmNotes, loadBatches, readyIfPacked, recordMade, setPacked } from '../src/db/kitchen';
import { customerByPhone } from '../src/db/customers';
import { loadMenu } from '../src/db/menu';
import { addGift, addPaymentProof, applyAdminAction, createOrder, getOrderById, getOrderItems, mergeBlocker, mergeOrders, updateOrderDetails } from '../src/db/orders';
import { getRun, getSlots, runOrdersAndItems } from '../src/db/runs';
import { saveSettings } from '../src/db/settings';
import { kitchenTotals } from '../src/domain/kitchen';
import { asksForCut } from '../src/domain/notes';
import { clashingNames, planTotals } from '../src/domain/production';
import { applyMigrations, baseOrder, createRun, createTestDb } from './helpers';

const ADMIN = 'run3-test-admin-token';
let db: D1Database;
let env: Env;
let dispose: () => Promise<void>;
beforeAll(async () => {
  const t = await createTestDb();
  db = t.db;
  dispose = t.dispose;
  env = { DB: db, ADMIN_TOKEN: ADMIN, INSTAGRAM_HANDLE: 'shawarma.bn', PICKUP_LOCATION_TEXT: 'SECRET-ADDRESS', PICKUP_MAPS_URL: 'https://maps.example/pin', BUSINESS_WHATSAPP: '6737500246' } as Env;
});
afterAll(async () => dispose());

const auth = { Authorization: `Bearer ${ADMIN}`, 'Content-Type': 'application/json' };
const call = async (method: string, path: string, body?: unknown, headers: Record<string, string> = auth) => {
  const r = await app.request(`https://shop.test${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }, env);
  const text = await r.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* a page */
  }
  return { status: r.status, text, json };
};
let seq = 0;
const phone = () => `67381${String(10000 + ++seq)}`;
type Line = { item_code: string; quantity: number; modifiers?: string[]; party_config?: 'CLASSIC' | 'MEATY' | 'MIXED'; comment?: string | null };
const classic = (quantity: number, modifiers: string[] = [], comment: string | null = null): Line => ({ item_code: 'CLASSIC_SHAWARMA', quantity, modifiers, comment });
const meaty = (quantity: number, modifiers: string[] = []): Line => ({ item_code: 'MEATY_SHAWARMA', quantity, modifiers });
const set = (party_config: 'CLASSIC' | 'MEATY' | 'MIXED', quantity = 1, modifiers: string[] = []): Line => ({ item_code: 'PARTY_SHAWARMA', quantity, party_config, modifiers });
const place = async (runId: number, slotId: number, items: Line[], over: Record<string, unknown> = {}, opts: Parameters<typeof createOrder>[2] = { source: 'WEB' }) =>
  (await createOrder(db, baseOrder(runId, slotId, { customer_phone: phone(), items, ...over }) as Parameters<typeof createOrder>[1], opts)).order;
const chicken = (runId: number, n: number | null) => db.prepare('UPDATE runs SET capacity_portions = ? WHERE id = ?').bind(n, runId).run();
const settled = <T>(r: PromiseSettledResult<T>[]) => r.filter((x) => x.status === 'fulfilled').length;

describe('Run 2 numbers', () => {
  // In Run 2 Sauce Banjir was free, also on Party Sets.
  const banjir = (cents: number) => db.prepare("UPDATE modifiers SET price_delta_cents = ? WHERE code = 'SAUCE_BANJIR'").bind(cents).run();
  beforeAll(async () => void (await banjir(0)));
  afterAll(async () => void (await banjir(100)));
  it('139 Classic, 52 Meaty, 9 bowls, 230 stickers, 213 portions, 17,040 g, 53 Banjir; a free Classic adds one of each', async () => {
    const { runId, slotIds } = await createRun(db, { capacity: 400, slots: [400] });
    const [s] = slotIds;
    // 79 Classic + 22 Meaty singles + 9 bowls. 12 wraps + 1 bowl have Extra Meat; 33 mains have Sauce Banjir.
    await place(runId, s, [classic(8, ['EXTRA_MEAT']), classic(33, ['SAUCE_BANJIR']), classic(38)]);
    await place(runId, s, [meaty(4, ['EXTRA_MEAT']), meaty(18)]);
    await place(runId, s, [{ item_code: 'SHAWARMA_OVER_RICE', quantity: 1, modifiers: ['EXTRA_MEAT'] }, { item_code: 'SHAWARMA_OVER_RICE', quantity: 8 }]);
    await place(runId, s, [set('CLASSIC', 2, ['SAUCE_BANJIR']), set('CLASSIC', 2), set('MEATY'), set('MIXED', 4)]);
    const last = await place(runId, s, [{ item_code: 'GARLIC_SAUCE_TUB', quantity: 30 }, { item_code: 'DRINK_7UP', quantity: 1 }]);
    const count = async () => {
      const { orders, items } = await runOrdersAndItems(db, runId);
      return { k: kitchenTotals(orders, items), p: planTotals(orders, items, (await loadMenu(db)).menu) };
    };
    const { k, p } = await count();
    expect([k.classic_wraps, k.meaty_wraps, k.rice_bowls]).toEqual([139, 52, 9]);
    expect(p).toMatchObject({ mains: 200, stickers: 230, chicken_portions: 213, cooked_grams: 17040, banjir_mains: 53, gifts: 0 });
    expect(p.grams_assumed_for).toEqual(['Shawarma Over Rice']); // nobody weighed a bowl, so say so
    const run = (await getRun(db, runId))!;
    expect([run.booked_wraps, run.booked_portions]).toEqual([200, 213]);

    await addGift(db, last.id, 'CLASSIC_SHAWARMA', 'COMPLIMENTARY');
    const after = (await count()).p;
    expect(after).toMatchObject({ mains: 201, stickers: 231, chicken_portions: 214, gifts: 1 });
    expect((await getOrderById(db, last.id))!.total_cents).toBe(last.total_cents); // free is free
  });

  it('the 18-main ticket: 26 portions, every option survives, refused when 25 are left, given back once on cancel', async () => {
    const { runId, slotIds } = await createRun(db, { capacity: 200, slots: [200] });
    const B = 'SAUCE_BANJIR';
    const items = [classic(2, ['EXTRA_MEAT', 'EXTRA_SPICY', B]), meaty(3, ['EXTRA_MEAT', 'NO_SPICY', B]), classic(3, ['EXTRA_MEAT', 'LESS_SPICY', B]), set('MIXED', 1, [B])];
    await chicken(runId, 25);
    await expect(place(runId, slotIds[0], items)).rejects.toMatchObject({ code: 'NO_CHICKEN' });
    expect((await getRun(db, runId))!.booked_wraps).toBe(0);
    await chicken(runId, 26);
    const o = await place(runId, slotIds[0], items);
    expect([o.total_wraps, o.chicken_portions]).toEqual([18, 26]);
    const { orders, items: rows } = await runOrdersAndItems(db, runId);
    expect(planTotals(orders, rows, (await loadMenu(db)).menu)).toMatchObject({ mains: 18, stickers: 18, chicken_portions: 26, banjir_mains: 18 });
    const batches = await loadBatches(db, runId);
    expect(batches.map((b) => [b.variant, b.qty, b.options.join('+')]).sort()).toEqual(
      [
        ['CLASSIC', 2, 'Extra Meat+Sauce Banjir+Extra Spicy'],
        ['CLASSIC', 3, 'Extra Meat+Sauce Banjir+Less Spicy'],
        ['CLASSIC', 5, 'Sauce Banjir'],
        ['MEATY', 3, 'Extra Meat+Sauce Banjir+No Spicy'],
        ['MEATY', 5, 'Sauce Banjir'],
      ].map((x) => [x[0], x[1], expect.any(String)]),
    );
    for (const heat of ['Extra Spicy', 'No Spicy', 'Less Spicy']) expect(batches.filter((b) => b.options.includes(heat))).toHaveLength(1);
    await Promise.allSettled([applyAdminAction(db, o.id, 'cancel'), applyAdminAction(db, o.id, 'cancel')]);
    expect(await getRun(db, runId)).toMatchObject({ booked_wraps: 0, booked_portions: 0 });
  });

  it('two people take the last chicken at the same moment: one wins', async () => {
    const { runId, slotIds } = await createRun(db, { capacity: 200, slots: [200] });
    await chicken(runId, 3);
    const r = await Promise.allSettled([place(runId, slotIds[0], [classic(1, ['EXTRA_MEAT'])]), place(runId, slotIds[0], [classic(1, ['EXTRA_MEAT'])])]);
    expect(settled(r)).toBe(1);
    expect((await getRun(db, runId))!.booked_portions).toBe(2);
  });
});

describe('kitchen screen', () => {
  it('batches identical food across orders, keeps different heat apart, and shows only what is still waiting', async () => {
    const { runId, slotIds } = await createRun(db, { slots: [100, 100] });
    const a = await place(runId, slotIds[0], [meaty(5, ['EXTRA_SPICY']), meaty(5)]);
    await place(runId, slotIds[0], [meaty(2)]);
    await place(runId, slotIds[1], [meaty(4)]);
    const cancelled = await place(runId, slotIds[0], [meaty(9)]);
    await applyAdminAction(db, cancelled.id, 'cancel');
    const list = (await loadBatches(db, runId)).map((b) => [b.slot_id, b.qty, b.options.join()]);
    expect(list).toEqual([
      [slotIds[0], 7, ''],
      [slotIds[0], 5, 'Extra Spicy'],
      [slotIds[1], 4, ''],
    ]);
    await applyAdminAction(db, a.id, 'mark_ready');
    expect((await loadBatches(db, runId)).map((b) => b.qty)).toEqual([2, 4]);
  });

  it('5 Classic with "1 no pickles" is blocked until read, then becomes 4 + 1 without changing the price', async () => {
    const { runId, slotIds } = await createRun(db);
    const o = await place(runId, slotIds[0], [classic(5, ['EXTRA_MEAT'], 'one without pickles please')]);
    const [item] = await getOrderItems(db, o.id);
    const [b] = await loadBatches(db, runId);
    expect(b.check).toBe('one without pickles please');
    await expect(recordMade(db, runId, slotIds[0], b.key, 5)).rejects.toMatchObject({ code: 'CHECK_NOTE' });
    const part = (qty: number, modifiers: string[]) => ({ variant: 'CLASSIC' as const, qty, modifiers });
    await expect(confirmNotes(db, o.id, [{ item_id: item.id, parts: [part(3, ['EXTRA_MEAT']), part(1, ['EXTRA_MEAT', 'NO_PICKLES'])] }])).rejects.toMatchObject({ code: 'PLAN_COUNT' });
    await expect(confirmNotes(db, o.id, [{ item_id: item.id, parts: [part(4, ['EXTRA_MEAT']), part(1, ['NO_PICKLES'])] }])).rejects.toMatchObject({ code: 'PLAN_PAID_OPTION' });
    await confirmNotes(db, o.id, [{ item_id: item.id, parts: [part(4, ['EXTRA_MEAT']), part(1, ['EXTRA_MEAT', 'NO_PICKLES'])] }], 'Pickup lead');
    expect((await loadBatches(db, runId)).map((x) => [x.qty, x.options.sort().join(), x.check])).toEqual([
      [4, 'Extra Meat', null],
      [1, 'Extra Meat,No Pickles', null],
    ]);
    const after = (await getOrderById(db, o.id))!;
    expect([after.total_cents, after.chicken_portions]).toEqual([o.total_cents, 10]);
    expect(await db.prepare("SELECT staff FROM order_events WHERE order_id = ? AND action = 'notes_checked'").bind(o.id).first('staff')).toBe('Pickup lead');
  });

  it('two screens tapping Done together never count more than ordered; undo works; packed orders are safe', async () => {
    const { runId, slotIds } = await createRun(db);
    const [s] = slotIds;
    const a = await place(runId, s, [classic(3)]);
    await place(runId, s, [classic(4)]);
    const key = (await loadBatches(db, runId))[0].key;
    const n = await Promise.all([recordMade(db, runId, s, key, 7), recordMade(db, runId, s, key, 7)]);
    expect(n[0] + n[1]).toBe(7);
    expect((await loadBatches(db, runId))[0]).toMatchObject({ qty: 7, made: 7 });
    expect(await recordMade(db, runId, s, key, -5)).toBe(5);
    expect((await loadBatches(db, runId))[0].made).toBe(2);
    expect(await recordMade(db, runId, s, key, -50)).toBe(2);
    // Packing: every line must be ticked first.
    const [item] = await getOrderItems(db, a.id);
    await expect(readyIfPacked(db, a.id)).rejects.toMatchObject({ code: 'NOT_PACKED' });
    await setPacked(db, a.id, item.id, true);
    const twice = await Promise.allSettled([readyIfPacked(db, a.id), readyIfPacked(db, a.id)]);
    expect(settled(twice)).toBe(1);
    expect((await getOrderById(db, a.id))!.order_status).toBe('READY');
  });
});

describe('payment at the table', () => {
  it('a double tap on "paid cash + collected" takes the money once and records how it was paid', async () => {
    const { runId, slotIds } = await createRun(db);
    const o = await place(runId, slotIds[0], [classic(1)]); // chose transfer online
    const r = await Promise.allSettled([1, 2].map(() => applyAdminAction(db, o.id, 'pay_and_collect', null, new Date(), { method: 'CASH', staff: 'Pickup lead' })));
    expect(settled(r)).toBe(1);
    expect(await getOrderById(db, o.id)).toMatchObject({ payment_method: 'BANK_TRANSFER', paid_method: 'CASH', payment_status: 'PAID', order_status: 'COLLECTED' });
    expect(await db.prepare("SELECT COUNT(*) AS n FROM order_events WHERE order_id = ? AND action = 'mark_paid'").bind(o.id).first('n')).toBe(1);
  });

  it('"says they transferred" is not paid; food given before payment needs a reason and stays owed', async () => {
    const { runId, slotIds } = await createRun(db);
    const o = await place(runId, slotIds[0], [classic(1)], { payment_method: 'CASH' });
    const claimed = await applyAdminAction(db, o.id, 'claim_transfer');
    expect(claimed.payment_status).toBe('PROOF_RECEIVED');
    await expect(applyAdminAction(db, o.id, 'mark_collected')).rejects.toMatchObject({ code: 'BAD_TRANSITION' });
    await expect(applyAdminAction(db, o.id, 'collect_unpaid')).rejects.toMatchObject({ code: 'REASON_REQUIRED' });
    await applyAdminAction(db, o.id, 'collect_unpaid', 'Owner said ok');
    const dash = (await call('GET', `/api/admin/runs/${runId}/dashboard`)).json;
    expect(dash.money.owed_after_handover_cents).toBe(500);
    expect((await applyAdminAction(db, o.id, 'mark_paid')).paid_method).toBe('BANK_TRANSFER');
    expect((await call('GET', `/api/admin/runs/${runId}/dashboard`)).json.money).toMatchObject({ owed_after_handover_cents: 0, paid_transfer_cents: 500 });
  });
});

describe('finding the right order', () => {
  it('pickup codes are never shared inside a run, even for orders placed together', async () => {
    const { runId, slotIds } = await createRun(db, { capacity: 500, slots: [500] });
    const list = await Promise.all(Array.from({ length: 60 }, () => place(runId, slotIds[0], [classic(1)])));
    expect(new Set(list.map((o) => o.pickup_code)).size).toBe(60);
  });

  it('marks people with the same first name, ignoring titles', () => {
    const o = (id: number, customer_name: string, collector_name: string | null = null) => ({ id, customer_name, collector_name, collector_type: collector_name ? ('FRIEND' as const) : ('SELF' as const), order_status: 'PLACED' as const });
    expect([...clashingNames([o(1, 'Hjh Aina'), o(2, 'Aina Rahman'), o(3, 'Hj Osman'), o(4, 'Siti', 'aina b'), o(5, 'Hj Bakar')])].sort()).toEqual([1, 2, 4]);
    // One person with two orders is not a mix-up; a second Zul on another phone is.
    const zul = [6, 7].map((id) => ({ ...o(id, 'Zul'), customer_phone: '+6738120012' }));
    expect(clashingNames(zul).size).toBe(0);
    expect(clashingNames([...zul, { ...o(8, 'Zul'), customer_phone: '+6738120013' }]).size).toBe(3);
  });
});

describe('two orders, one person', () => {
  it('combines them once: food, money, wraps and chicken are kept exactly', async () => {
    const { runId, slotIds } = await createRun(db);
    const p = phone();
    const a = await place(runId, slotIds[0], [classic(2)], { customer_phone: p });
    const b = await place(runId, slotIds[0], [meaty(1, ['EXTRA_MEAT'])], { customer_phone: p, customer_note: 'napkins' });
    await addPaymentProof(db, b.public_token, 'image/png', new Uint8Array([1]).buffer);
    await expect(mergeOrders(db, a.id, b.id)).rejects.toMatchObject({ code: 'CANT_MERGE' }); // one sent a screenshot
    await applyAdminAction(db, b.id, 'reject_proof');
    const before = (await getRun(db, runId))!;
    const r = await Promise.allSettled([mergeOrders(db, a.id, b.id), mergeOrders(db, a.id, b.id), mergeOrders(db, b.id, a.id)]);
    expect(settled(r)).toBe(1);
    const [keep, gone] = (await getOrderById(db, a.id))!.merged_into ? [b, a] : [a, b];
    const kept = (await getOrderById(db, keep.id))!;
    expect(kept).toMatchObject({ total_cents: a.total_cents + b.total_cents, total_wraps: 3, chicken_portions: 4, order_status: 'PLACED', customer_note: 'napkins' });
    expect(await getOrderItems(db, kept.id)).toHaveLength(2);
    expect(await getRun(db, runId)).toMatchObject({ booked_wraps: before.booked_wraps, booked_portions: before.booked_portions });
    // The old link opens the combined order.
    const old = await app.request(`https://shop.test/o/${gone.public_token}`, {}, env);
    expect([old.status, old.headers.get('location')]).toEqual([302, `/o/${kept.public_token}`]);
    await applyAdminAction(db, kept.id, 'cancel');
    expect(await getRun(db, runId)).toMatchObject({ booked_wraps: 0, booked_portions: 0 });
  });

  it('never combines different phones, times or payment states', async () => {
    const { runId, slotIds } = await createRun(db);
    const p = phone();
    const a = await place(runId, slotIds[0], [classic(1)], { customer_phone: p });
    const other = await place(runId, slotIds[0], [classic(1)]);
    const later = await place(runId, slotIds[1], [classic(1)], { customer_phone: p });
    expect(mergeBlocker(a, other)).toMatch(/phone/);
    expect(mergeBlocker(a, later)).toMatch(/times/);
    expect(mergeBlocker(a, { ...a, id: 99999, payment_status: 'PAID' })).toMatch(/paid/);
    // Different times: staff see both codes and hand over together.
    const s = (await call('GET', `/api/admin/runs/${runId}/service`)).json;
    expect(s.orders.find((o: { id: number }) => o.id === a.id).also).toEqual([later.pickup_code]);
  });
});

describe('regulars and free items', () => {
  it('counts by phone, off by default, and a reward can’t be used twice', async () => {
    const { runId, slotIds } = await createRun(db);
    const p = phone();
    const off = { enabled: false, runs: 2, head_start: 2 };
    const on = { enabled: true, runs: 2, head_start: 2 };
    const visit = async (items: Line[]) => {
      const r = await createRun(db);
      const o = await place(r.runId, r.slotIds[0], items, { customer_phone: p }, { source: 'ADMIN', markPaid: true });
      return { ...r, id: o.id };
    };
    const one = await visit([classic(3), set('MIXED')]);
    expect(await customerByPhone(db, p, on)).toMatchObject({ stamps: 0, card: { filled: 2, size: 4 }, to_next: 2 }); // counts once collected
    await applyAdminAction(db, one.id, 'mark_collected');
    const again = await place(one.runId, one.slotIds[0], [classic(1)], { customer_phone: p }, { source: 'ADMIN', markPaid: true });
    await applyAdminAction(db, again.id, 'mark_collected');
    expect(await customerByPhone(db, p, on)).toMatchObject({ stamps: 1, wraps: 14, rewards: 0, card: { filled: 3, size: 4 }, to_next: 1 }); // one per run
    await applyAdminAction(db, (await visit([{ item_code: 'DRINK_7UP', quantity: 1 }])).id, 'mark_collected');
    expect((await customerByPhone(db, p, on))!.stamps).toBe(1); // a drink alone doesn't count
    await applyAdminAction(db, (await visit([classic(1)])).id, 'mark_collected');
    expect(await customerByPhone(db, p, on)).toMatchObject({ stamps: 2, rewards: 1, card: { filled: 4, size: 4 }, to_next: 0 });
    expect(await customerByPhone(db, p, off)).toMatchObject({ rewards: 0, card: null });
    const [x, y] = [await place(runId, slotIds[0], [classic(1)], { customer_phone: p }), await place(runId, slotIds[1], [classic(1)], { customer_phone: p })];
    await expect(addGift(db, x.id, 'GARLIC_SAUCE_TUB', 'LOYALTY')).rejects.toMatchObject({ code: 'LOYALTY_OFF' });
    await saveSettings(db, { loyalty: on });
    await expect(addGift(db, x.id, 'CLASSIC_SHAWARMA', 'LOYALTY')).rejects.toMatchObject({ code: 'BAD_GIFT' }); // a tub, never a wrap
    const r = await Promise.allSettled([addGift(db, x.id, 'GARLIC_SAUCE_TUB', 'LOYALTY'), addGift(db, y.id, 'GARLIC_SAUCE_TUB', 'LOYALTY')]);
    expect(settled(r)).toBe(1);
    expect(await customerByPhone(db, p, on)).toMatchObject({ rewards: 0, card: { filled: 2, size: 4 } }); // a new card starts
    const used = r[0].status === 'fulfilled' ? x : y;
    await applyAdminAction(db, used.id, 'cancel'); // cancelled order gives the reward back
    expect((await customerByPhone(db, p, on))!.rewards).toBe(1);
    await saveSettings(db, { loyalty: off });
  });

  it('Banjir costs B$1 a wrap, B$10 a Party Set, and every message lists the food without the order number', async () => {
    const { runId, slotIds } = await createRun(db);
    const o = await place(runId, slotIds[0], [classic(2, ['SAUCE_BANJIR'])], { customer_name: 'Aina' });
    expect(o.total_cents).toBe(1200);
    expect((await place(runId, slotIds[0], [set('MIXED', 1, ['SAUCE_BANJIR'])])).total_cents).toBe(5500);
    await expect(place(runId, slotIds[0], [set('MIXED', 1, ['EXTRA_MEAT'])])).rejects.toMatchObject({ code: 'PARTY_SET_PAID_MODIFIER' });
    const steps = async () => (await call('GET', `/o/${o.public_token}`, undefined, {})).text.match(/<ol class="track">.*?<\/ol>/s)![0].replace(/<[^>]+>/g, ' ').trim().split(/\s{2,}/);
    expect(await steps()).toEqual(['Saved', 'To pay', 'Getting ready', 'Collect']);
    await applyAdminAction(db, o.id, 'mark_paid');
    expect(await steps()).toEqual(['Saved', 'Paid', 'Getting ready', 'Collect']);
    const text: string = (await call('GET', `/api/admin/orders/${o.id}`)).json.whatsapp.text;
    expect(text.split('\n')[0]).toBe(`*Pickup code ${o.pickup_code}* · Aina`);
    expect(text).toContain('2× Classic Shawarma (Sauce Banjir)');
    expect(text).not.toContain('WR-');
  });

  it('a customer can’t order free food through the shop', async () => {
    const { runId, slotIds } = await createRun(db);
    const r = await call('POST', '/api/public/orders', { ...baseOrder(runId, slotIds[0], { customer_phone: '8123999' }), items: [{ item_code: 'CLASSIC_SHAWARMA', quantity: 1, gift: 'COMPLIMENTARY' }] }, { 'Content-Type': 'application/json' });
    expect(r.status).toBe(400);
    expect((await getRun(db, runId))!.booked_wraps).toBe(0);
  });
});

describe('customer ordering', () => {
  it('the order is saved without WhatsApp, and sending it twice makes one order', async () => {
    const { runId, slotIds } = await createRun(db);
    const body = { ...baseOrder(runId, slotIds[0], { customer_phone: '8124001', payment_method: 'CASH' }), client_ref: 'same-order-ref-1' };
    const json = { 'Content-Type': 'application/json' };
    const [a, b] = await Promise.all([call('POST', '/api/public/orders', body, json), call('POST', '/api/public/orders', body, json)]);
    expect(a.json.url).toBe(b.json.url);
    expect((await getRun(db, runId))!.booked_wraps).toBe(1);
    const page = (await call('GET', a.json.url, undefined, {})).text;
    expect(page).toContain('Order saved');
    expect(page).toContain('we already have your order');
    const wa = decodeURIComponent(page.match(/id="wa-send" href="([^"]+)"/)![1]);
    expect(wa).toContain('1× Classic Shawarma');
    expect(wa).not.toContain('WR-');
    expect(page.indexOf('pickup-code')).toBeLessThan(page.indexOf('Placed')); // code first
    expect(page).not.toContain(a.json.order_no); // only one number for the customer to remember
  });

  it('asks customers not to request cutting, without catching innocent notes', async () => {
    for (const t of ['cut in half', 'Please cut the wraps', 'potong dua', 'half cut pls', 'not spicy, cut in half']) expect(asksForCut(t), t).toBe(true);
    for (const t of ['no need to cut', "don't cut it", 'short cut road', 'half spicy half normal', 'less sauce', 'inda payah potong dua']) expect(asksForCut(t), t).toBe(false);
    const { runId, slotIds } = await createRun(db);
    await expect(place(runId, slotIds[0], [classic(1, [], 'cut in half')])).rejects.toMatchObject({ code: 'CUT_REQUEST' });
    expect((await place(runId, slotIds[0], [classic(1, [], 'cut in half')], {}, { source: 'ADMIN' })).id).toBeGreaterThan(0); // staff may promise it
  });

  it('shows the house photo and directions only to customers who may know the address', async () => {
    const { runId, slotIds } = await createRun(db);
    const photo = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
    const put = await app.request('https://shop.test/api/admin/entrance-photo', { method: 'PUT', headers: { ...auth, 'Content-Type': 'image/jpeg' }, body: photo }, env);
    expect(put.status).toBe(200);
    await call('PATCH', '/api/admin/settings', { directions: 'White gate' });
    const o = await place(runId, slotIds[0], [classic(1)]);
    expect((await call('GET', `/o/${o.public_token}`, undefined, {})).text).not.toContain('White gate');
    expect((await call('GET', `/o/${o.public_token}/entrance`, undefined, {})).status).toBe(404);
    expect((await call('GET', `/o/${o.public_token}`, undefined, {})).text).not.toContain('/entrance');
    await applyAdminAction(db, o.id, 'mark_paid');
    expect((await call('GET', `/o/${o.public_token}`, undefined, {})).text).toContain('White gate');
    expect((await call('GET', `/o/${o.public_token}/entrance`, undefined, {})).status).toBe(200);
    // WhatsApp gets the house photo as the picture of the first link, and only now.
    expect((await call('GET', `/o/${o.public_token}`, undefined, {})).text).toContain(`og:image" content="https://shop.test/o/${o.public_token}/entrance"`);
    const text: string = (await call('GET', `/api/admin/orders/${o.id}`)).json.whatsapp.text;
    expect(text).toContain('White gate');
    expect(text.match(/https?:\S+/)![0]).toContain(`/o/${o.public_token}`);
    expect((await call('GET', '/o/not-a-real-token-at-all-000/entrance', undefined, {})).status).toBe(404);
  });
});

describe('paper matches the screen', () => {
  it('checklist, kitchen sheet and stickers list the same orders and amounts', async () => {
    const { runId, slotIds } = await createRun(db);
    const due = await place(runId, slotIds[0], [classic(2, ['EXTRA_SPICY']), { item_code: 'GARLIC_SAUCE_TUB', quantity: 1 }], { customer_name: 'Zul <b>', payment_method: 'CASH' });
    const paid = await place(runId, slotIds[1], [meaty(1)], { customer_name: 'Aina' }, { source: 'ADMIN', markPaid: true });
    const claim = await place(runId, slotIds[1], [classic(1)], { customer_name: 'Aina Two' });
    await applyAdminAction(db, claim.id, 'claim_transfer');
    const gone = await place(runId, slotIds[0], [classic(1)], { customer_name: 'Cancelled Person' });
    await applyAdminAction(db, gone.id, 'cancel');
    const live = (await call('GET', `/api/admin/runs/${runId}/service`)).json;
    const paper = (await call('GET', `/admin/runs/${runId}/checklist`)).text;
    const at = live.orders.map((o: { code: string }) => paper.indexOf(`cl-code">${o.code}`));
    expect(live.orders.map((o: { id: number }) => o.id)).toEqual([due.id, paid.id, claim.id]);
    expect(at.every((x: number, i: number) => x > 0 && (i === 0 || x > at[i - 1]))).toBe(true); // same people, same order
    for (const s of ['Zul &lt;b&gt;', 'CHECK TRANSFER', 'PAID ✓', `SAME NAME: phone ends ${paid.customer_phone.slice(-4)}`, 'Extra Spicy', 'Printed ']) expect(paper).toContain(s);
    expect(paper).toMatch(/NOT PAID B\$\d+\.\d\d/);
    // The receipt printer gets the same people in the same order.
    const slip = JSON.parse(paper.match(/id="slip">([\s\S]*?)<\/script>/)![1]);
    expect(slip.groups.flatMap((g: { rows: { head: string }[] }) => g.rows.map((r) => r.head.slice(0, 4)))).toEqual(live.orders.map((o: { code: string }) => o.code));
    expect(paper).not.toContain('Cancelled Person');
    expect(paper).not.toMatch(/\bbags?\b/i);
    expect((await call('GET', `/admin/runs/${runId}/checklist?slot=${slotIds[0]}`)).text).toContain('Extra Spicy');
    expect((await call('GET', `/admin/runs/${runId}/kitchen`)).text).toContain('CLASSIC · Extra Spicy');
    // The marker code is the same in the kitchen and at packing.
    expect(live.batches.find((b: { variant: string; options: string[] }) => b.options.includes('Extra Spicy')).mark).toBe('C ES');
    expect(live.orders[0].items[0].marks).toEqual([{ qty: 2, mark: 'C ES' }]);
    const stickers = (await call('GET', `/admin/runs/${runId}/stickers`)).text;
    expect(stickers.match(/class="sticker /g)).toHaveLength(5);
    expect(stickers.match(/k-meaty/g)).toHaveLength(1);
    expect(stickers.match(/EXTRA SPICY/g)).toHaveLength(2);
    expect((await call('GET', '/admin/prep-list')).text).toContain('Kitchen scale');
  });

  it('new pages and actions need the owner’s login, and browser writes need the header', async () => {
    const { runId, slotIds } = await createRun(db);
    const o = await place(runId, slotIds[0], [classic(1)]);
    for (const p of [`/admin/service?run=${runId}`, `/admin/runs/${runId}/checklist`, `/admin/runs/${runId}/kitchen`, `/admin/runs/${runId}/stickers`, '/admin/prep-list', '/admin/entrance-photo'])
      expect((await call('GET', p, undefined, {})).status, p).toBe(302);
    for (const p of [`/api/admin/runs/${runId}/service`, '/api/admin/customers', '/api/admin/customers/lookup?phone=8123456', '/api/admin/settings'])
      expect((await call('GET', p, undefined, {})).status, p).toBe(401);
    for (const [m, p] of [['POST', `/api/admin/runs/${runId}/kitchen`], ['POST', `/api/admin/orders/${o.id}/notes`], ['POST', `/api/admin/orders/${o.id}/packed`], ['POST', `/api/admin/orders/${o.id}/ready`], ['POST', `/api/admin/orders/${o.id}/gift`], ['POST', `/api/admin/orders/${o.id}/merge`], ['PATCH', '/api/admin/settings'], ['DELETE', '/api/admin/entrance-photo']] as const)
      expect((await call(m, p, {}, {})).status, p).toBe(401);
    const login = await app.request('https://shop.test/admin/login', { method: 'POST', body: new URLSearchParams({ token: ADMIN }) }, env);
    const cookie = login.headers.get('set-cookie')!.split(';')[0];
    expect((await call('POST', `/api/admin/orders/${o.id}/ready`, {}, { cookie })).status).toBe(403);
  });
});

describe('upgrading the live database', () => {
  it('keeps every old order, price and CSV line, and works out chicken for them', async () => {
    const t = await createTestDb((f) => f < '0005');
    try {
      const { runId, slotIds } = await createRun(t.db, { capacity: 60, slots: [60] });
      await t.db.batch([
        t.db.prepare(
          `INSERT INTO orders (id, order_no, public_token, run_id, slot_id, source, customer_name, customer_phone, total_wraps, total_cents, payment_method, payment_status, paid_at, order_status, collector_type, pickup_code)
           VALUES (1, 'WR-20261219-001', 'old-token-old-token-0001', ?1, ?2, 'WEB', 'Old Customer', '6738000001', 12, 5900, 'CASH', 'PAID', '2026-12-19T08:00:00Z', 'COLLECTED', 'SELF', '1234')`,
        ).bind(runId, slotIds[0]),
        t.db.prepare(`INSERT INTO order_items (order_id, item_code, item_name, category, quantity, unit_price_cents, wrap_units_each, party_config, modifiers_json, modifiers_label, line_total_cents, sort_order)
           VALUES (1, 'CLASSIC_SHAWARMA', 'Classic Shawarma', 'SHAWARMA', 2, 700, 1, NULL, '["EXTRA_MEAT"]', 'Extra Meat', 1400, 0),
                  (1, 'PARTY_SHAWARMA', 'Party Set', 'PARTY_SET', 1, 4500, 10, 'MIXED', '[]', 'Mixed: 5 Classic + 5 Meaty', 4500, 1)`),
        t.db.prepare('UPDATE runs SET booked_wraps = 12 WHERE id = ?').bind(runId),
        t.db.prepare('UPDATE run_slots SET booked_wraps = 12 WHERE id = ?').bind(slotIds[0]),
      ]);
      const oldCols = (await t.db.prepare('SELECT * FROM orders').all()).results[0] as Record<string, unknown>;
      await applyMigrations(t.db, (f) => f >= '0005');
      const o = (await t.db.prepare('SELECT * FROM orders').first()) as Record<string, unknown>;
      for (const [k, v] of Object.entries(oldCols)) expect(o[k], k).toEqual(v);
      expect(o).toMatchObject({ chicken_portions: 14, paid_method: null });
      expect(await getRun(t.db, runId)).toMatchObject({ booked_wraps: 12, booked_portions: 14, capacity_portions: null });
      const r = await app.request(`https://shop.test/api/admin/runs/${runId}/export.csv`, { headers: auth }, { ...env, DB: t.db });
      const csv = (await r.text()).replace(/^\uFEFF/, '').split('\r\n');
      expect(csv[0]).toBe(
        'order_no,created_at,source,customer_name,customer_phone,pickup_slot,collector_type,collector_name,collector_phone,payment_method,payment_status,paid_at,order_status,order_total_bnd,order_wraps,bag_count,item,party_config,options,item_note,qty,unit_price_bnd,line_total_bnd,customer_note,admin_note',
      );
      expect(csv).toHaveLength(3);
      expect(csv[1]).toContain('Classic Shawarma,,Extra Meat,,2,7.00,14.00');
      // Undoing an old sale's collection and cancelling gives back wraps and chicken exactly.
      await applyAdminAction(t.db, 1, 'undo_collected');
      await applyAdminAction(t.db, 1, 'cancel');
      expect(await getRun(t.db, runId)).toMatchObject({ booked_wraps: 0, booked_portions: 0 });
      expect((await getSlots(t.db, runId))[0].booked_wraps).toBe(0);
    } finally {
      await t.dispose();
    }
  });
});

it('moving an order to another time keeps the chicken count', async () => {
  const { runId, slotIds } = await createRun(db);
  const o = await place(runId, slotIds[0], [classic(2, ['EXTRA_MEAT'])]);
  await updateOrderDetails(db, o.id, { slot_id: slotIds[1] });
  expect(await getRun(db, runId)).toMatchObject({ booked_wraps: 2, booked_portions: 4 });
});
