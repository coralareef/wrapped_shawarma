/**
 * Browser end-to-end test against a running worker (default: local `npm run dev`).
 *   BASE_URL=http://127.0.0.1:8787 ADMIN_TOKEN=... node scripts/e2e.mjs
 * Needs an OPEN run with slots (locally: `npm run db:demo:local`).
 * Uses a synthetic "transfer screenshot" (no real bank data). Writes screenshots to SHOTS_DIR if set.
 */
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const BASE = process.env.BASE_URL || 'http://127.0.0.1:8787';
const TOKEN = process.env.ADMIN_TOKEN;
const SHOTS = process.env.SHOTS_DIR || null;
if (!TOKEN) throw new Error('Set ADMIN_TOKEN');
if (SHOTS) mkdirSync(SHOTS, { recursive: true });

const step = (m) => console.log(`[e2e] ${m}`);
const shot = async (page, name) => SHOTS && (await page.waitForTimeout(350), page.screenshot({ path: join(SHOTS, `${name}.png`), fullPage: true }));
function assert(cond, msg) {
  if (!cond) throw new Error(`ASSERT: ${msg}`);
}

const browser = await chromium.launch();
async function placeExtra() {
  const r = await fetch(`${BASE}/api/public/storefront`);
  const d = await r.json();
  const slot = d.slots.find((s) => s.left >= 1);
  const res = await fetch(`${BASE}/api/public/orders`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      run_id: d.run.id, slot_id: slot.id, customer_name: 'Cancel Me', customer_phone: '8' + String(Date.now()).slice(-6),
      collector_type: 'SELF', payment_method: 'BANK_TRANSFER', items: [{ item_code: 'CLASSIC_SHAWARMA', quantity: 1 }],
    }),
  });
  if (res.status !== 201) throw new Error('placeExtra failed ' + res.status + ' ' + (await res.text()));
}
try {
  const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1 });
  const page = await phone.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));

  // 1. Shop
  step('open shop');
  await page.goto(BASE + '/');
  await page.waitForSelector('.hero');
  const leftBefore = await page.textContent('#wraps-left');
  step(`badge: ${leftBefore}`);
  await shot(page, '01-shop');

  // 2. Classic with options
  step('add customised Classic x2');
  await page.locator('article.item', { hasText: 'Classic Shawarma' }).getByRole('button', { name: 'Add' }).click();
  await page.locator('.sheet .option', { hasText: 'Extra Meat' }).click();
  await page.getByRole('button', { name: /^No Spicy/ }).click();
  await page.getByRole('button', { name: /^Extra Spicy/ }).click(); // replaces No Spicy (one spice level)
  const pressed = await page.locator('.sheet .chip.on').allTextContents();
  assert(pressed.some((t) => t.startsWith('Extra Spicy')) && !pressed.some((t) => t.startsWith('No Spicy')), 'spice level is exclusive');
  await page.locator('.sheet input[type=text]').fill('cut in half');
  await page.locator('.sheet').getByRole('button', { name: /^Add 1/ }).click();
  assert(await page.locator('.sheet .notice', { hasText: 'don’t cut wraps' }).isVisible(), 'cutting is refused before ordering');
  await page.locator('.sheet input[type=text]').fill('1 without pickles');
  await page.locator('.sheet .row .stepper button[aria-label=More]').click();
  // Extra garlic is a tub on the side: its own line, never something inside the wrap.
  await page.locator('.sheet .tub-row button[aria-label=More]').click();
  assert((await page.locator('.sheet').getByRole('button', { name: /^Add 2/ }).textContent()).includes('B$15.00'), 'tub is in the price');
  await page.locator('.sheet .tub-row button[aria-label=Less]').click();
  assert(!/\bnull\b|undefined/.test(await page.locator('.sheet').innerText()), 'no null/undefined text in customise sheet');
  await shot(page, '02-customise');
  await page.locator('.sheet').getByRole('button', { name: /^Add 2/ }).click();

  // 3. Party set (mixed) + drink
  step('add Party Set (mixed) + 7-Up');
  await page.locator('article.item', { hasText: 'Party Set' }).getByRole('button', { name: 'Add' }).click();
  assert(await page.locator('.sheet button.btn.primary').isDisabled(), 'party set needs a config');
  await page.locator('.sheet label.option', { hasText: 'Mixed' }).click();
  await page.locator('.sheet').getByRole('button', { name: /^Add 1/ }).click();
  await page.locator('article.item', { hasText: '7-Up' }).getByRole('button', { name: 'Add' }).click();

  // 4. Checkout
  step('checkout');
  // Slow signal: the slot numbers arrive while the customer is typing their name.
  let release;
  const held = new Promise((r) => (release = r));
  await page.route('**/api/public/storefront', async (route) => (await held, route.continue()));
  await page.locator('.cartbar button').click();
  await page.waitForSelector('.sheet h2:text("Your order")');
  await page.getByLabel('Your name *').pressSequentially('E2E ');
  const answered = page.waitForResponse('**/api/public/storefront');
  release();
  await answered;
  await page.waitForTimeout(150);
  await page.keyboard.type('Tester');
  assert((await page.getByLabel('Your name *').inputValue()) === 'E2E Tester', 'typing is not interrupted when slot numbers refresh');
  await page.unroute('**/api/public/storefront');
  const totalText = await page.locator('.sheet .total strong').textContent();
  assert(totalText === 'B$60.00', `total should be B$60.00 (2x7 + 45 + 1), got ${totalText}`);
  await page.getByLabel('Your name *').fill('E2E Tester');
  await page.getByLabel('WhatsApp number *').fill('812 3456');
  const disabledSlots = await page.locator('.sheet label.option.disabled', { hasText: /\d:\d\d [AP]M - / }).count();
  step(`${disabledSlots} slot(s) too full for this order are disabled`);
  await page.locator('.sheet label.option:not(.disabled)', { hasText: /\d:\d\d [AP]M - / }).first().click();
  await shot(page, '03-checkout');
  // Bad signal: the order reaches us but the answer is lost. Tapping again must not order twice.
  let posts = 0;
  let orderNo = '';
  await page.route('**/api/public/orders', async (route) => {
    const res = await route.fetch();
    orderNo = (await res.json()).order_no;
    if (++posts === 1) return route.abort();
    return route.fulfill({ response: res });
  });
  await page.locator('.sheet').getByRole('button', { name: /Place order/ }).click();
  await page.waitForSelector('.sheet .error:has-text("No connection")');
  const firstNo = orderNo;
  errors.length = 0; // the aborted request logs a browser error on purpose
  await page.locator('.sheet').getByRole('button', { name: /Place order/ }).click();
  await page.waitForURL(/\/o\/[A-Za-z0-9_-]+\?new=1/);
  assert(posts === 2 && orderNo === firstNo, 'retry returns the same order');
  await page.unroute('**/api/public/orders');
  const orderUrl = page.url().replace('?new=1', '');
  assert((await page.textContent('#order-saved')).includes('Order saved'), 'customer is told the order is saved');
  step(`placed ${orderNo}`);
  assert(/^WR-\d{8}[A-Z]?-(R\d+-)?\d{3}$/.test(orderNo), 'order number format');
  assert((await page.locator('.pickup-code').count()) === 0, 'pickup code hidden before payment');
  const wa = await page.locator('#wa-send').getAttribute('href');
  assert(wa.startsWith('https://wa.me/6737500246?text='), 'WhatsApp link goes to the business number');
  assert(decodeURIComponent(wa).includes(orderUrl.split('/o/')[1]), 'WhatsApp text links to the order');
  await shot(page, '04-order-placed');

  // 5. Upload synthetic transfer screenshot
  step('upload payment screenshot');
  const fake = await browser.newPage({ viewport: { width: 400, height: 700 } });
  await fake.setContent(
    `<body style="font:20px sans-serif;padding:30px;background:#eef"><h2>TEST TRANSFER</h2><p>Amount B$60.00</p><p>Ref ${orderNo}</p><p>Not a real bank receipt</p></body>`,
  );
  const imgBuf = await fake.screenshot();
  await fake.close();
  await page.setInputFiles('#proof-input', { name: 'transfer.png', mimeType: 'image/png', buffer: imgBuf });
  await page.click('#proof-submit');
  await page.waitForSelector('text=Payment screenshot received');
  assert((await page.textContent('#pay-pill')).includes('Checking'), 'status shows checking');
  assert((await page.locator('.pickup-code').count()) === 0, 'still no pickup code after upload');
  await shot(page, '05-proof-received');

  // 6. Admin
  step('admin login');
  const desk = await browser.newContext({ viewport: { width: 1200, height: 900 } });
  const admin = await desk.newPage();
  admin.on('pageerror', (e) => errors.push('admin: ' + e.message));
  await admin.goto(BASE + '/admin');
  assert(admin.url().endsWith('/admin/login'), 'redirected to login');
  await admin.fill('input[name=token]', 'wrong-password-123');
  await admin.click('button[type=submit]');
  await admin.waitForSelector('text=Wrong password.');
  await admin.fill('input[name=token]', TOKEN);
  await admin.click('button[type=submit]');
  await admin.waitForSelector('.ocard');
  await shot(admin, '06-admin-dashboard');

  step('verify payment');
  await admin.getByRole('button', { name: /To verify/ }).click();
  await admin.locator('.ocard', { hasText: orderNo }).click();
  await admin.waitForSelector('.proofs img');
  const imgOk = await admin.locator('.proofs img').evaluate((img) => img.complete && img.naturalWidth > 0);
  assert(imgOk, 'proof image renders for admin');
  assert(!/\bnull\b|undefined/.test(await admin.locator('.sheet').innerText()), 'no null/undefined text in order detail');
  await shot(admin, '07-admin-order');
  await admin.click('#paid-transfer');
  await admin.waitForSelector('.sheet .pill.ok:text("Paid · transfer")');
  const waAdmin = await admin.locator('.sheet a.btn.wa').getAttribute('href');
  assert(waAdmin.startsWith('https://wa.me/6738123456?text='), 'owner WhatsApp link goes to customer');
  assert(decodeURIComponent(waAdmin).includes('Pickup code'), 'confirmation includes pickup code');

  step('customer sees pickup code');
  await page.goto(orderUrl);
  const code = (await page.textContent('.pickup-code')).trim();
  assert(/^\d{4}$/.test(code), 'pickup code shown after payment');
  await shot(page, '08-customer-paid');
  await page.goto(BASE + '/');
  assert(await page.locator('#my-orders a[href^="/o/"]').isVisible(), 'shop reminds them they already ordered');

  step('staff read the note and split 2 Classic into 1 normal + 1 without pickles');
  await admin.click('#read-note');
  await admin.locator('.notes-sheet').getByRole('button', { name: 'Split off 1' }).first().click();
  await admin.locator('.split-part').nth(1).getByRole('button', { name: 'No Pickles' }).click();
  await shot(admin, '08b-note-split');
  await admin.getByRole('button', { name: 'Save for the kitchen' }).click();
  await admin.waitForSelector('#read-note', { state: 'detached' });

  step('ready + collected');
  await admin.getByRole('button', { name: 'Mark ready' }).click();
  await admin.waitForSelector('.sheet .pill:text("Ready")');
  await admin.getByRole('button', { name: '✓ Collected' }).click();
  await admin.waitForSelector('.sheet .pill:text("Collected")');

  step('kitchen totals + labels + csv');
  await admin.keyboard.press('Escape');
  await admin.locator('.tabs').getByRole('button', { name: 'Kitchen' }).click();
  await admin.waitForSelector('text=Classic wraps');
  await shot(admin, '09-kitchen');
  const runId = await admin.evaluate(() => localStorage.getItem('wrapped_admin_run') || document.querySelector('.atop select')?.value);
  const csv = await admin.evaluate(async (u) => (await fetch(u)).text(), `${BASE}/api/admin/runs/${runId}/export.csv`);
  assert(csv.includes(orderNo) && csv.includes('Extra Meat'), 'csv includes order');
  await admin.goto(`${BASE}/admin/runs/${runId}/labels`);
  assert((await admin.content()).includes(orderNo), 'labels include order');
  await shot(admin, '10-labels');

  step('owner manual order (cash) via the New order page');
  admin.on('dialog', (d) => d.accept(d.type() === 'prompt' ? 'e2e cancel' : undefined));
  await admin.goto(`${BASE}/admin/new-order?run=${runId}`);
  await admin.locator('article.item', { hasText: 'Meaty Shawarma' }).getByRole('button', { name: 'Add' }).click();
  await admin.locator('.sheet').getByRole('button', { name: /^Add 1/ }).click();
  await admin.locator('.cartbar button').click();
  await admin.getByLabel('Customer name *').fill('Walk-in Cash');
  await admin.locator('.sheet label.option:not(.disabled)', { hasText: /\d:\d\d [AP]M - / }).first().click();
  await admin.locator('.sheet label.option', { hasText: 'Cash on pickup' }).click();
  await admin.locator('.sheet').getByRole('button', { name: /Place order/ }).click();
  await admin.waitForSelector('.sheet h2:text-matches("Walk-in Cash")');
  const before = await admin.textContent('.amain strong');
  await admin.getByRole('button', { name: /Cash B\$5\.00 \+ collected/ }).click();
  await admin.waitForSelector('.sheet .pill:text("Collected")');
  await admin.keyboard.press('Escape');

  step('cancel an order frees its wraps');
  await placeExtra();
  await admin.goto(`${BASE}/admin`);
  await admin.getByRole('button', { name: /^Unpaid \d/ }).click();
  await admin.locator('.ocard', { hasText: 'Cancel Me' }).first().click();
  const leftBefore2 = parseInt(await admin.textContent('.amain strong'), 10);
  await admin.getByRole('button', { name: 'Cancel order' }).click();
  await admin.waitForSelector('.sheet .pill:text("Cancelled")');
  await admin.waitForFunction((n) => parseInt(document.querySelector('.amain strong').textContent, 10) === n + 1, leftBefore2);
  void before;

  // ---------- Till on a tablet, with a (mock) Bluetooth receipt printer ----------
  step('till: log in on a tablet-sized screen');
  const tab = await browser.newContext({ viewport: { width: 900, height: 560 }, deviceScaleFactor: 1, hasTouch: true });
  const till = await tab.newPage();
  till.on('pageerror', (e) => errors.push('till: ' + e.message));
  till.on('console', (m) => m.type() === 'error' && errors.push('till: ' + m.text()));
  till.on('dialog', (d) => d.accept());
  await till.addInitScript(() => {
    // A fake BLE thermal printer: records every byte the till sends.
    window.__printed = [];
    window.__opened = [];
    window.__wrappedOpenUrl = (u) => window.__opened.push(u);
    const ch = {
      properties: { write: false, writeWithoutResponse: true },
      async writeValueWithoutResponse(v) {
        for (const b of v) window.__printed.push(b);
      },
    };
    const server = {
      async getPrimaryService(uuid) {
        if (uuid === '000018f0-0000-1000-8000-00805f9b34fb') return { getCharacteristics: async () => [ch] };
        throw new Error('NotFoundError');
      },
    };
    const device = { name: 'MockPrinter-58', gatt: { connect: async () => server, disconnect() {} }, addEventListener() {} };
    Object.defineProperty(navigator, 'bluetooth', { configurable: true, value: { requestDevice: async () => device, getDevices: async () => [] } });
  });
  const printedText = () => till.evaluate(() => String.fromCharCode(...window.__printed));
  await till.goto(BASE + '/admin/login');
  await till.fill('input[name=token]', TOKEN);
  await till.click('button[type=submit]');
  await till.goto(BASE + '/admin/pos');
  await till.waitForSelector('.menu-tile');

  step('till: connect printer + test print');
  await till.click('#printer-chip'); // "Connect printer"
  await till.waitForSelector('#printer-chip.ok');
  assert((await till.textContent('#printer-chip')).includes('MockPrinter-58'), 'printer chip shows the printer');
  await till.click('#tab-printer');
  await till.click('#test-print');
  await till.waitForFunction(() => String.fromCharCode(...window.__printed).includes('@shawarma.bn'), null, { timeout: 20000 });
  assert((await printedText()).includes('Printer test'), 'test page printed');
  await shot(till, '11-till-printer');
  await till.evaluate(() => (window.__printed.length = 0));

  step('till: ring up a counter sale');
  await till.click('#tab-sell');
  await till.click('.menu-tile[data-code=CLASSIC_SHAWARMA]');
  await till.click('.menu-tile[data-code=CLASSIC_SHAWARMA]');
  await till.click('.menu-tile[data-code=PARTY_SHAWARMA]');
  await till.getByRole('button', { name: 'Mixed 5 + 5' }).click();
  await till.click('.menu-tile[data-code=DRINK_COCA_COLA]');
  await till.locator('.line-name', { hasText: 'Classic Shawarma' }).click();
  await till.locator('.sheet .chip', { hasText: 'Extra Spicy' }).click();
  await till.locator('.sheet').getByRole('button', { name: 'Done' }).click();
  assert((await till.textContent('#cart-total')) === 'B$56.00', `till total B$56.00, got ${await till.textContent('#cart-total')}`);
  assert(!/\bnull\b|undefined/.test(await till.locator('.pos-cart').innerText()), 'no null/undefined in cart');
  await shot(till, '12-till-cart');
  await till.click('#pay-cash');
  await till.locator('.sheet .chip', { hasText: 'B$100.00' }).click();
  await shot(till, '13-till-cash');
  await till.click('#confirm-cash');
  await till.waitForSelector('.big-change');
  assert((await till.textContent('.big-change')).includes('B$44.00'), 'change B$44.00');
  const saleNo = (await till.textContent('.sheet h2')).match(/WR-[\w-]+/)[0];
  await till.waitForFunction((no) => { const t = String.fromCharCode(...window.__printed); return t.includes(no) && t.includes('See you next run'); }, saleNo, { timeout: 20000 });
  const saleBytes = await printedText();
  assert(saleBytes.includes('Change') && saleBytes.includes('B$44.00') && saleBytes.includes('Mixed: 5 Classic + 5 Meaty'), `receipt has change + party choice: ${saleBytes.replace(/[^\x20-\x7e\n]/g, '')}`);
  assert(!saleBytes.includes('PICKUP CODE'), 'counter receipt has no pickup code');
  const qrBox = await till.locator('.done-sheet canvas.qr').boundingBox();
  const vp = till.viewportSize();
  assert(qrBox && qrBox.y >= 0 && qrBox.y + qrBox.height <= vp.height, 'e-receipt QR fully on screen');
  await shot(till, '14-till-sale-done');
  await till.click('#new-sale');
  step(`till: sold ${saleNo}, receipt printed automatically`);

  step('till: new online order prints by itself');
  await till.evaluate(() => (window.__printed.length = 0));
  const st2 = await (await fetch(`${BASE}/api/public/storefront`)).json();
  const webRes = await fetch(`${BASE}/api/public/orders`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      run_id: st2.run.id, slot_id: st2.slots.find((x) => x.left >= 1).id, customer_name: 'Auto Print', customer_phone: '8' + String(Date.now()).slice(-6),
      collector_type: 'SELF', payment_method: 'CASH', items: [{ item_code: 'MEATY_SHAWARMA', quantity: 1, comment: 'extra napkins' }],
    }),
  });
  const webNo = (await webRes.json()).order_no;
  await till.waitForFunction((no) => { const t = String.fromCharCode(...window.__printed); return t.includes(no) && t.includes('See you next run'); }, webNo, { timeout: 30000 });
  const webBytes = await printedText();
  assert(webBytes.includes('NEW ONLINE ORDER') && webBytes.includes('"extra napkins"') && webBytes.includes('CASH DUE'), 'online order ticket content');
  step(`till: ${webNo} printed automatically`);

  step('till: pickups — take cash and hand over');
  await till.click('#tab-pickups');
  await till.fill('.search', 'Auto Print');
  await till.locator('.pcard', { hasText: webNo }).getByRole('button', { name: /Took B\$5\.00/ }).click();
  await till.waitForSelector(`.pcard[data-order="${webNo}"] .pill.ok`);
  await shot(till, '15-till-pickups');

  step('till: RawBT mode hands the receipt to the RawBT app');
  await till.click('#tab-printer');
  await till.locator('label.conn-opt', { hasText: 'RawBT' }).click();
  await till.click('#tab-pickups');
  await till.fill('.search', 'Auto Print');
  await till.locator('.pcard', { hasText: webNo }).getByRole('button', { name: /Print/ }).click();
  await till.waitForFunction(() => window.__opened.length > 0);
  const rawbt = await till.evaluate(() => window.__opened[0]);
  assert(rawbt.startsWith('rawbt:base64,'), 'rawbt url');
  assert(Buffer.from(rawbt.slice('rawbt:base64,'.length), 'base64').toString('latin1').includes(webNo), 'rawbt payload is the receipt');

  step('print receipts: tick orders and print them all, on a phone-sized screen');
  await till.setViewportSize({ width: 390, height: 760 });
  await till.evaluate(() => localStorage.setItem('wrapped.printer.settings', JSON.stringify({ connection: 'bluetooth' })));
  await till.goto(`${BASE}/admin`);
  await till.click('#print-receipts');
  await till.waitForSelector('.pr-row');
  await till.click('#pr-connect');
  await till.waitForSelector('.pill.ok');
  await till.click('#pr-none');
  assert(await till.locator('#pr-print').isDisabled(), 'nothing ticked, nothing to print');
  await till.locator('.pr-row:not(.done) input').nth(0).check();
  await till.locator('.pr-row:not(.done) input').nth(1).check();
  const picked = await till.locator('.pr-row:has(input:checked)').evaluateAll((els) => els.map((e) => e.dataset.order));
  await shot(till, '16-print-receipts');
  await till.click('#pr-print');
  await till.waitForSelector('#pr-message:has-text("Sent 2 receipts")', { timeout: 60000 });
  const many = await printedText();
  assert(picked.length === 2 && picked.every((no) => many.includes(`Ref ${no}`)), `both ticked receipts printed: ${picked}`);
  assert(many.split('WRAPPED').length === 3, 'only the ticked receipts printed');
  assert((await till.locator('.pr-row.done').count()) === 2, 'printed orders are marked');

  step('receipt printer: other pages print through the tab that has the printer, nothing to connect again');
  const other = await tab.newPage();
  other.on('pageerror', (e) => errors.push('other: ' + e.message));
  const printRun = new URL(till.url()).searchParams.get('run');
  for (const [path, title] of [[`/admin/runs/${printRun}/checklist`, 'PICKUP - '], [`/admin/runs/${printRun}/kitchen`, 'KITCHEN - '], [`/admin/prep-list?run=${printRun}`, 'PREP - ']]) {
    await till.evaluate(() => (window.__printed.length = 0));
    await other.goto(BASE + path);
    await other.click('#slip-btn');
    await other.waitForSelector('#slip-msg:has-text("Sent to the receipt printer")', { timeout: 30000 });
    assert((await printedText()).includes(title), `${title}came out of the receipt printer`);
  }
  const orderId = await other.evaluate(async (id) => (await (await fetch(`/api/admin/runs/${id}/receipts.json`, { headers: { 'X-Requested-With': 'wrapped-admin' } })).json()).receipts[0].receipt.order_id, printRun);
  await other.goto(`${BASE}/admin#order-${orderId}`);
  await till.evaluate(() => (window.__printed.length = 0));
  await other.click('#print-order');
  await till.waitForFunction(() => String.fromCharCode(...window.__printed).includes('See you next run'), null, { timeout: 30000 });
  await other.close();

  step('till: dashboard shows the counter sale');
  await admin.goto(`${BASE}/admin`);
  await admin.getByRole('button', { name: /^All/ }).click();
  await admin.locator('.ocard', { hasText: saleNo }).click();
  await admin.waitForSelector('.sheet :text("Counter sale")');
  await admin.keyboard.press('Escape');

  step('anonymous cannot see proofs or admin api');
  const anon = await browser.newContext();
  const r1 = await anon.request.get(`${BASE}/admin/proofs/1`, { maxRedirects: 0 });
  assert(r1.status() === 302, 'proof image requires login');
  const r2 = await anon.request.get(`${BASE}/api/admin/runs`);
  assert(r2.status() === 401, 'admin api requires login');

  assert(errors.length === 0, `browser errors: ${errors.join(' | ')}`);
  console.log(`[e2e] PASS — ${orderNo} ordered, proof uploaded, verified, collected.`);
} finally {
  await browser.close();
}
