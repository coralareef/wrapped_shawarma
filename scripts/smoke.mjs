/**
 * Read-only smoke test for a deployed (or local) worker. Creates no orders.
 *   BASE_URL=https://wrapped-order.<account>.workers.dev node scripts/smoke.mjs
 */
const BASE = (process.env.BASE_URL || 'http://127.0.0.1:8787').replace(/\/$/, '');
let failed = false;
async function check(name, fn) {
  try {
    await fn();
    console.log(`[OK]   ${name}`);
  } catch (e) {
    failed = true;
    console.log(`[FAIL] ${name}: ${e.message}`);
  }
}
const expect = (cond, msg) => {
  if (!cond) throw new Error(msg);
};

await check('/health is ready', async () => {
  const r = await fetch(`${BASE}/health`);
  const j = await r.json();
  expect(r.ok && j.ok, JSON.stringify(j));
});
await check('shop page renders', async () => {
  const r = await fetch(`${BASE}/`);
  expect(r.ok && (await r.text()).includes('shop-data'), `status ${r.status}`);
});
await check('static assets served', async () => {
  for (const f of ['/app.css', '/shop.js', '/order.js', '/admin.js']) expect((await fetch(BASE + f)).ok, f);
});
await check('storefront API', async () => {
  const j = await (await fetch(`${BASE}/api/public/storefront`)).json();
  expect(Array.isArray(j.menu) && j.menu.length > 0, 'menu empty');
  console.log(`       run: ${j.run ? `${j.run.name} (${j.run.availability}, ${j.run.left} left)` : 'none open'}`);
});
await check('admin is protected', async () => {
  const r = await fetch(`${BASE}/api/admin/runs`);
  expect(r.status === 401, `expected 401, got ${r.status}`);
  const p = await fetch(`${BASE}/admin`, { redirect: 'manual' });
  expect(p.status === 302, `expected redirect, got ${p.status}`);
});
await check('security headers', async () => {
  const r = await fetch(`${BASE}/`);
  expect(r.headers.get('referrer-policy') === 'no-referrer', 'referrer-policy');
  expect(!!r.headers.get('content-security-policy'), 'csp');
});

if (failed) process.exit(1);
console.log('Smoke test passed.');
