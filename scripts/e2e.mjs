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
  await page.getByRole('button', { name: /Extra Meat/ }).click();
  await page.getByRole('button', { name: /^No Spicy/ }).click();
  await page.getByRole('button', { name: /^Extra Spicy/ }).click(); // replaces No Spicy (one spice level)
  const pressed = await page.locator('.sheet .chip.on').allTextContents();
  assert(pressed.some((t) => t.startsWith('Extra Spicy')) && !pressed.some((t) => t.startsWith('No Spicy')), 'spice level is exclusive');
  await page.locator('.sheet input[type=text]').fill('cut in half');
  await page.locator('.sheet .stepper button[aria-label=More]').click();
  assert(!/\bnull\b|undefined/.test(await page.locator('.sheet').innerText()), 'no null/undefined text in customise sheet');
  await shot(page, '02-customise');
  await page.locator('.sheet').getByRole('button', { name: /^Add 2/ }).click();

  // 3. Party set (mixed) + drink
  step('add Party Set (mixed) + Sprite');
  await page.locator('article.item', { hasText: 'Party Set' }).getByRole('button', { name: 'Add' }).click();
  assert(await page.locator('.sheet button.btn.primary').isDisabled(), 'party set needs a config');
  await page.locator('.sheet label.option', { hasText: 'Mixed' }).click();
  await page.locator('.sheet').getByRole('button', { name: /^Add 1/ }).click();
  await page.locator('article.item', { hasText: 'Sprite' }).getByRole('button', { name: 'Add' }).click();

  // 4. Checkout
  step('checkout');
  await page.locator('.cartbar button').click();
  await page.waitForSelector('.sheet h2:text("Your order")');
  const totalText = await page.locator('.sheet .total strong').textContent();
  assert(totalText === 'B$60.00', `total should be B$60.00 (2x7 + 45 + 1), got ${totalText}`);
  await page.getByLabel('Your name *').fill('E2E Tester');
  await page.getByLabel('WhatsApp number *').fill('812 3456');
  const disabledSlots = await page.locator('.sheet label.option.disabled', { hasText: /\d:\d\d [AP]M - / }).count();
  step(`${disabledSlots} slot(s) too full for this order are disabled`);
  await page.locator('.sheet label.option:not(.disabled)', { hasText: /\d:\d\d [AP]M - / }).first().click();
  await shot(page, '03-checkout');
  await page.locator('.sheet').getByRole('button', { name: /Place order/ }).click();
  await page.waitForURL(/\/o\/[A-Za-z0-9_-]+\?new=1/);
  const orderUrl = page.url().replace('?new=1', '');
  const orderNo = (await page.textContent('.order-no')).trim();
  step(`placed ${orderNo}`);
  assert(/^WR-\d{8}-\d{3}$/.test(orderNo), 'order number format');
  assert((await page.locator('.pickup-code').count()) === 0, 'pickup code hidden before payment');
  const wa = await page.locator('a.btn.wa').first().getAttribute('href');
  assert(wa.startsWith('https://wa.me/6737500246?text='), 'WhatsApp link goes to the business number');
  assert(decodeURIComponent(wa).includes(orderNo), 'WhatsApp text includes order no');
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
  await admin.getByRole('button', { name: '✓ Verify paid' }).click();
  await admin.waitForSelector('.sheet .pill.ok:text("Paid")');
  const waAdmin = await admin.locator('.sheet a.btn.wa').getAttribute('href');
  assert(waAdmin.startsWith('https://wa.me/6738123456?text='), 'owner WhatsApp link goes to customer');
  assert(decodeURIComponent(waAdmin).includes('Pickup code'), 'confirmation includes pickup code');

  step('customer sees pickup code');
  await page.goto(orderUrl);
  const code = (await page.textContent('.pickup-code')).trim();
  assert(/^\d{4}$/.test(code), 'pickup code shown after payment');
  await shot(page, '08-customer-paid');

  step('ready + collected');
  await admin.getByRole('button', { name: 'Mark ready' }).click();
  await admin.waitForSelector('.sheet .pill:text("Ready")');
  await admin.getByRole('button', { name: '✓ Collected' }).click();
  await admin.waitForSelector('.sheet .pill:text("Collected")');

  step('kitchen totals + labels + csv');
  await admin.keyboard.press('Escape');
  await admin.getByRole('button', { name: 'Kitchen' }).click();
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
  await admin.waitForSelector('.sheet h2:text-matches("WR-")');
  const before = await admin.textContent('.amain strong');
  await admin.getByRole('button', { name: /Cash B\$5\.00 \+ collected/ }).click();
  await admin.waitForSelector('.sheet .pill:text("Collected")');
  await admin.keyboard.press('Escape');

  step('cancel an order frees its wraps');
  await placeExtra();
  await admin.goto(`${BASE}/admin`);
  await admin.getByRole('button', { name: /^Unpaid/ }).click();
  await admin.locator('.ocard', { hasText: 'Cancel Me' }).first().click();
  const leftBefore2 = parseInt(await admin.textContent('.amain strong'), 10);
  await admin.getByRole('button', { name: 'Cancel order' }).click();
  await admin.waitForSelector('.sheet .pill:text("Cancelled")');
  await admin.waitForFunction((n) => parseInt(document.querySelector('.amain strong').textContent, 10) === n + 1, leftBefore2);
  void before;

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
