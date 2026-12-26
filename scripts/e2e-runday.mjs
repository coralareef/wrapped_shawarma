/**
 * Browser rehearsal of a run day against a LOCAL worker: seeds made-up orders in a new run, then works through the
 * kitchen screen, packing, pickup on two devices, regulars and every printout.
 *   BASE_URL=http://127.0.0.1:8787 ADMIN_TOKEN=... node scripts/e2e-runday.mjs      (SHOTS_DIR=... for pictures)
 */
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const { chromium } = createRequire(import.meta.url)('playwright');
const BASE = process.env.BASE_URL || 'http://127.0.0.1:8787';
const TOKEN = process.env.ADMIN_TOKEN;
const SHOTS = process.env.SHOTS_DIR || null;
if (!TOKEN) throw new Error('Set ADMIN_TOKEN');
if (!/127\.0\.0\.1|localhost/.test(BASE)) throw new Error('This script creates orders: local only.');
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const step = (m) => console.log(`[runday] ${m}`);
const assert = (c, m) => {
  if (!c) throw new Error(`ASSERT: ${m}`);
};
const shot = async (p, name, fullPage = false) => SHOTS && (await p.waitForTimeout(350), p.screenshot({ path: join(SHOTS, `${name}.png`), fullPage }));

/** Wait until the last tap is saved and the screen accepts the next one. */
const calm = async (p) => (await p.waitForTimeout(100), await p.waitForFunction(() => !document.body.classList.contains('busy')), await p.waitForTimeout(750));

const api = async (method, path, body) => {
  const r = await fetch(BASE + path, { method, headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json();
  if (!r.ok) throw new Error(`${path}: ${j.message}`);
  return j;
};
const { run } = await api('POST', '/api/admin/runs', {
  name: 'Rehearsal Run', event_date: '2027-01-09', capacity_wraps: 200, status: 'CLOSED',
  slots: { first_start: '16:00', last_end: '18:00', interval_minutes: 60, capacity_wraps: 100 },
});
const { slots } = await api('GET', `/api/admin/runs/${run.id}/service`);
let n = 0;
const place = async (slot, customer_name, payment_method, items, over = {}) =>
  (await api('POST', '/api/admin/orders', { run_id: run.id, slot_id: slots[slot].id, customer_name, customer_phone: `81200${String(10 + ++n)}`, payment_method, items, ...over })).id;
const C = (quantity, modifiers = [], comment) => ({ item_code: 'CLASSIC_SHAWARMA', quantity, modifiers, comment });
const M = (quantity, modifiers = []) => ({ item_code: 'MEATY_SHAWARMA', quantity, modifiers });
await place(0, 'Aina Sample', 'CASH', [C(2), M(1, ['EXTRA_SPICY']), { item_code: 'DRINK_7UP', quantity: 1 }]);
await place(0, 'Aina Example', 'BANK_TRANSFER', [C(3, ['NO_SPICY'])], { mark_paid: true });
await place(0, 'Noted Customer', 'CASH', [C(5, [], '1 no pickles')]);
await place(0, 'Hj Party', 'BANK_TRANSFER', [{ item_code: 'PARTY_SHAWARMA', quantity: 1, party_config: 'MIXED', modifiers: ['SAUCE_BANJIR'] }, { item_code: 'GARLIC_SAUCE_TUB', quantity: 2 }], { bag_count: 2, collector_type: 'DRIVER', collector_name: 'Driver Dan', collector_phone: '8120099' });
await place(1, 'Twice Buyer', 'CASH', [M(2, ['EXTRA_MEAT'])], { customer_phone: '8121111' });
await place(1, 'Twice Buyer', 'CASH', [{ item_code: 'SHAWARMA_OVER_RICE', quantity: 1, modifiers: ['LESS_SPICY'] }], { customer_phone: '8121111' });

const browser = await chromium.launch();
try {
  const errors = [];
  const open = async (view, viewport, name, extra = {}) => {
    const ctx = await browser.newContext({ viewport, deviceScaleFactor: SHOTS ? 2 : 1, ...extra });
    const p = await ctx.newPage();
    p.setDefaultTimeout(12000);
    p.on('pageerror', (e) => errors.push(`${view}: ${e.message}`));
    p.on('dialog', (d) => d.accept(d.type() === 'prompt' ? 'Rehearsal reason' : undefined));
    await p.goto(`${BASE}/admin/login`);
    await p.fill('input[name=token]', TOKEN);
    await p.click('button[type=submit]');
    await p.waitForURL(/\/admin$/);
    await p.evaluate((v) => localStorage.setItem('wrapped.staff', v), name);
    await p.goto(`${BASE}/admin/service?run=${run.id}&view=${view}`);
    await p.waitForSelector('.sv-bar');
    return p;
  };
  const kitchen = await open('kitchen', { width: 1280, height: 800 }, 'Kitchen');
  const packing = await open('packing', { width: 820, height: 1180 }, 'Packer');
  const door = await open('checklist', { width: 390, height: 844 }, 'Pickup lead');
  const service = () => api('GET', `/api/admin/runs/${run.id}/service`);
  const wide = async (p) => p.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1);

  step('kitchen: a note must be read before that food is offered');
  assert((await kitchen.textContent('.k-check')).includes('Noted Customer'), 'note banner');
  await shot(kitchen, 'k1-kitchen');
  await kitchen.locator('.k-check button').click();
  await kitchen.getByRole('button', { name: 'Split off 1' }).click();
  await kitchen.locator('.split-part').nth(1).getByRole('button', { name: 'No Pickles' }).click();
  await shot(kitchen, 'k2-note');
  const ink = await kitchen.locator('.notes-sheet .said').first().evaluate((e) => getComputedStyle(e).color);
  assert(ink === 'rgb(26, 26, 26)', `note is dark on light, got ${ink}`);
  await kitchen.getByRole('button', { name: 'Save for the kitchen' }).click();
  await kitchen.waitForSelector('.k-check', { state: 'detached' });
  assert((await kitchen.textContent('.k-qty')) === '6' && (await kitchen.textContent('.k-kind')).trim() === 'CLASSIC', '2 + 4 plain Classic are one batch');

  step('kitchen: Done, Next, partial, undo; mouse, then keyboard only');
  for (let i = 0; i < 3; i++) await kitchen.getByRole('button', { name: /^\+1 made/ }).click(); // quick taps all count
  await kitchen.waitForSelector('.k-part:has-text("3 of 6")');
  await kitchen.waitForFunction(() => !document.body.classList.contains('busy'));
  for (const pause of [250, 0]) (await kitchen.getByRole('button', { name: /^DONE/ }).click(), await kitchen.waitForTimeout(pause)); // an impatient double tap
  await kitchen.waitForFunction(() => !document.body.classList.contains('busy') && !document.querySelector('.k-qty')?.textContent.startsWith('6'));
  await kitchen.waitForTimeout(500);
  let b = (await service()).batches;
  assert(b[0].made === 6 && b.filter((x) => x.made).length === 1, 'a double tap finishes one batch, not two');
  await kitchen.waitForTimeout(400);
  await kitchen.click('button:has-text("Undo last")');
  await kitchen.waitForSelector('.k-part:has-text("3 of 6")');
  await calm(kitchen);
  const first = await kitchen.textContent('.k-now');
  await kitchen.keyboard.press('ArrowRight');
  assert((await kitchen.textContent('.k-now')) !== first, 'Next moves on without marking anything');
  await shot(kitchen, 'k3-custom');
  for (let i = 0; i < 12 && (await kitchen.locator('.k-done').count()); i++) {
    await kitchen.keyboard.press('Enter');
    await kitchen.waitForTimeout(900);
  }
  assert((await service()).batches.every((x) => x.made === x.qty), 'everything made with the keyboard');

  step('packing: every item is ticked before Ready; other screens follow by themselves');
  await packing.reload();
  await packing.waitForSelector('.sv-card');
  assert(!(await wide(packing)), 'packing fits the tablet');
  const card = packing.locator('.sv-card', { hasText: 'Aina Sample' });
  assert(await card.getByRole('button', { name: /still to tick/ }).isDisabled(), 'not ready until ticked');
  for (let i = 0; i < 3; i++) {
    await card.locator('.sv-item:not(.on)').first().click();
    await packing.waitForFunction((k) => document.querySelectorAll('.sv-item.on').length === k, i + 1);
    await calm(packing);
  }
  await shot(packing, 'p1-packing');
  await card.getByRole('button', { name: /READY/ }).click();
  await card.waitFor({ state: 'detached' });
  await door.waitForSelector('.sv-card:has-text("Aina Sample") >> text=/ready/', { timeout: 12000 });

  step('pickup: same names flagged, cash and transfer recorded, double tap safe');
  assert(!(await wide(door)), 'pickup list fits a phone');
  await shot(door, 'c1-pickup');
  await door.fill('.search', 'aina');
  assert((await door.locator('.sv-pick').count()) === 2 && (await door.locator('text=Same name: ask for code').count()) === 2, 'both Ainas ask for the code');
  await door.locator('.sv-pick', { hasText: 'Aina Sample' }).getByRole('button', { name: 'Paid cash + collected' }).dblclick();
  await door.waitForSelector('.toast:has-text("collected")');
  let o = (await service()).orders.find((x) => x.name === 'Aina Sample');
  assert(o.status === 'COLLECTED' && o.paid_method === 'CASH', 'cash recorded');
  await calm(door);
  await door.locator('.toast button').click(); // Undo
  await door.waitForFunction(() => document.querySelector('.sv-pick:not(.gone)')?.textContent.includes('Aina Sample') || [...document.querySelectorAll('.sv-pick:not(.gone)')].some((e) => e.textContent.includes('Aina Sample')));
  o = (await service()).orders.find((x) => x.name === 'Aina Sample');
  assert(o.payment_status === 'UNPAID' && o.status === 'READY', 'undo puts money and food back');
  await calm(door);
  await door.fill('.search', 'driver dan');
  const party = door.locator('.sv-pick', { hasText: 'Hj Party' });
  await party.getByRole('button', { name: /Says they transferred/ }).click();
  await door.waitForSelector('.pill:has-text("Check transfer")');
  await calm(door);
  await party.getByRole('button', { name: 'Seen in bank + collected' }).click();
  await door.waitForSelector('.toast:has-text("transfer, collected")');
  await calm(door);
  await door.fill('.search', '');

  step('no internet: the screen says so and never pretends to save');
  await door.context().setOffline(true);
  await door.waitForSelector('.sv-live.off', { timeout: 12000 });
  await door.locator('.sv-pick', { hasText: 'Aina Example' }).getByRole('button', { name: 'Collected' }).click();
  await door.waitForSelector('.toast:has-text("NOT saved")');
  await door.context().setOffline(false);
  await door.waitForSelector('.sv-live:not(.off)', { timeout: 12000 });

  step('dashboard: combine two orders, free item, regulars, settings');
  const desk = await door.context().newPage();
  desk.on('pageerror', (e) => errors.push(`desk: ${e.message}`));
  desk.on('dialog', (d) => d.accept());
  await desk.setViewportSize({ width: 1200, height: 900 });
  await desk.goto(`${BASE}/admin`);
  await desk.selectOption('.atop select', String(run.id));
  await desk.waitForSelector('.ocard:has-text("Twice Buyer")');
  await shot(desk, 'd1-dashboard');
  await desk.locator('.ocard', { hasText: 'Twice Buyer' }).first().click();
  await desk.click('text=Combine into this order');
  await desk.waitForSelector('#same-person', { state: 'detached' });
  assert((await desk.locator('.sheet .lines li').count()) === 2, 'both items in one order');
  await desk.click('#gift-box summary');
  await desk.click('text=Add free (birthday');
  await desk.waitForSelector('.sheet .pill:has-text("Free")');
  assert(!/\bnull\b|undefined/.test(await desk.locator('.sheet').innerText()), 'no null/undefined in the order');
  await shot(desk, 'd2-order');
  await desk.keyboard.press('Escape');
  await desk.getByRole('button', { name: 'Regulars' }).click();
  await desk.waitForSelector('td:has-text("Twice Buyer")');
  await desk.locator('.tabs').getByRole('button', { name: 'Settings' }).click();
  await desk.fill('.card textarea >> nth=0', 'White gate, red roof');
  await desk.click('text=Save directions');
  await desk.waitForSelector('.toast:has-text("Saved")');
  await shot(desk, 'd3-settings', true);
  await desk.locator('.tabs').getByRole('button', { name: 'Kitchen' }).click();
  await desk.waitForSelector('#plan-tiles');
  await shot(desk, 'd4-kitchen-totals', true);
  await desk.locator('.tabs').getByRole('button', { name: 'Menu' }).click();
  await desk.waitForSelector('text=Cooked chicken each');

  step('paper: A4 pages');
  for (const [name, path] of [
    ['checklist', `/admin/runs/${run.id}/checklist`],
    ['checklist-items', `/admin/runs/${run.id}/checklist?items=1`],
    ['kitchen-sheet', `/admin/runs/${run.id}/kitchen`],
    ['stickers', `/admin/runs/${run.id}/stickers`],
    ['labels', `/admin/runs/${run.id}/labels`],
    ['prep', `/admin/prep-list?run=${run.id}`],
  ]) {
    await desk.goto(BASE + path);
    assert(!/\bnull\b|undefined|\[object/.test(await desk.locator('body').innerText()), `${name}: clean text`);
    const pdf = await desk.pdf({ format: 'A4', printBackground: false });
    if (name === 'checklist-items') assert((await desk.locator('body').innerText()).includes('4 CLASSIC, 1 CLASSIC · No Pickles'), 'the split is on the paper');
    // innerText leaves out hidden text, so in print mode it shows what really lands on the paper.
    await desk.emulateMedia({ media: 'print' });
    assert((await desk.locator('body').innerText()).trim().length > 60, `${name}: the printed page is not blank`);
    await desk.emulateMedia({ media: null });
    if (SHOTS) writeFileSync(join(SHOTS, `paper-${name}.pdf`), pdf);
  }
  assert(errors.length === 0, `browser errors: ${errors.join(' | ')}`);
  console.log('[runday] PASS');
} finally {
  await browser.close();
}
