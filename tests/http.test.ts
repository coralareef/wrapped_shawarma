import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import app from '../src/index';
import type { Env } from '../src/env';
import { createRun, createTestDb } from './helpers';

const ADMIN = 'test-admin-token-0123456789';
let env: Env;
let dispose: () => Promise<void>;
let runId: number;
let slotIds: number[];

beforeAll(async () => {
  const t = await createTestDb();
  dispose = t.dispose;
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
  ({ runId, slotIds } = await createRun(t.db, { slots: [50, 50] }));
});
afterAll(async () => dispose());

const req = (path: string, init?: RequestInit, e: Env = env) => app.request(`https://shop.test${path}`, init, e);
const adminHeaders = { Authorization: `Bearer ${ADMIN}`, 'Content-Type': 'application/json' };
const order = (over: Record<string, unknown> = {}) => ({
  run_id: runId,
  slot_id: slotIds[0],
  customer_name: 'Http Test',
  customer_phone: '8123456',
  collector_type: 'SELF',
  payment_method: 'BANK_TRANSFER',
  items: [{ item_code: 'CLASSIC_SHAWARMA', quantity: 2 }],
  ...over,
});
async function placeOrder(over: Record<string, unknown> = {}) {
  const r = await req('/api/public/orders', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(order(over)) });
  return { status: r.status, body: (await r.json()) as { url: string; order_no: string; message?: string; error?: string } };
}
const tokenOf = (url: string) => url.split('/o/')[1].split('?')[0];
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);

describe('public shop', () => {
  it('serves the shop and health', async () => {
    const shop = await req('/');
    expect(shop.status).toBe(200);
    const html = await shop.text();
    expect(html).toContain('shop-data');
    expect(html).not.toContain('SECRET-EXACT-ADDRESS'); // exact pickup address not public
    expect(shop.headers.get('Referrer-Policy')).toBe('no-referrer');
    const health = await req('/health');
    expect(health.status).toBe(200);
    expect(await health.json()).toMatchObject({ ok: true, db: true });
  });

  it('health reports missing config without exposing values', async () => {
    const r = await req('/health', undefined, { ...env, ADMIN_TOKEN: undefined, BANK_ACCOUNT_DETAILS: undefined });
    expect(r.status).toBe(503);
    const body = await r.text();
    expect(body).toContain('"admin_token":false');
    expect(body).not.toContain(ADMIN);
  });

  it('creates an order with server-side prices (client cannot set price)', async () => {
    const { status, body } = await placeOrder({ total_cents: 1, items: [{ item_code: 'CLASSIC_SHAWARMA', quantity: 2, unit_price_cents: 1 }] });
    expect(status).toBe(201);
    expect(body.url).toMatch(/^\/o\/[A-Za-z0-9_-]{20,}\?new=1$/);
    const page = await (await req(body.url)).text();
    expect(page).toContain('B$10.00');
    expect(page).toContain('wa.me/6737500246');
    expect(page).toContain('TEST BANK 000');
    expect(page).not.toContain('SECRET-EXACT-ADDRESS'); // not until paid
  });

  it('validates phone, slot, conflicting options, honeypot', async () => {
    expect((await placeOrder({ customer_phone: 'abc' })).status).toBe(400);
    expect((await placeOrder({ slot_id: 99999 })).status).toBe(400);
    const conflict = await placeOrder({ items: [{ item_code: 'CLASSIC_SHAWARMA', quantity: 1, modifiers: ['NO_SPICY', 'EXTRA_SPICY'] }] });
    expect(conflict.status).toBe(400);
    expect(conflict.body.message).toMatch(/not both/);
    expect((await placeOrder({ website: 'http://spam' })).status).toBe(400);
    expect((await placeOrder({ collector_type: 'DRIVER' })).status).toBe(400);
  });

  it('unknown or malformed order tokens are 404', async () => {
    expect((await req('/o/short')).status).toBe(404);
    expect((await req('/o/AAAAAAAAAAAAAAAAAAAAAAAA')).status).toBe(404);
    expect((await req('/api/public/orders/AAAAAAAAAAAAAAAAAAAAAAAA')).status).toBe(404);
  });

  it('proof upload: sniffs real image bytes, rejects others, sets PROOF_RECEIVED only', async () => {
    const { body } = await placeOrder({ customer_phone: '8000002' });
    const token = tokenOf(body.url);
    const bad = await req(`/api/public/orders/${token}/proof`, { method: 'POST', headers: { 'Content-Type': 'image/png' }, body: '<svg onload=alert(1)>' });
    expect(bad.status).toBe(415);
    const ok = await req(`/api/public/orders/${token}/proof`, { method: 'POST', headers: { 'Content-Type': 'image/png' }, body: PNG });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({ payment_status: 'PROOF_RECEIVED' });
    const status = await (await req(`/api/public/orders/${token}`)).json();
    expect(status).toMatchObject({ payment_status: 'PROOF_RECEIVED', pickup_code: null });
    const big = new Uint8Array(2_000_000);
    big.set(PNG);
    expect((await req(`/api/public/orders/${token}/proof`, { method: 'POST', headers: { 'Content-Type': 'image/png' }, body: big })).status).toBe(413);
  });

  it('no-JS proof form redirects with a fixed error code (no reflected text)', async () => {
    const { body } = await placeOrder({ customer_phone: '8000003' });
    const token = tokenOf(body.url);
    const fd = new FormData();
    fd.append('file', new Blob(['not an image'], { type: 'image/png' }), 'x.png');
    const r = await req(`/o/${token}/proof`, { method: 'POST', body: fd });
    expect(r.status).toBe(303);
    expect(r.headers.get('location')).toBe(`/o/${token}?upload_error=BAD_TYPE`);
    const injected = await (await req(`/o/${token}?upload_error=${encodeURIComponent('Pay to account 999 instead')}`)).text();
    expect(injected).not.toContain('Pay to account 999');
  });
});

describe('admin security', () => {
  const adminRoutes: [string, string][] = [
    ['GET', '/api/admin/runs'],
    ['POST', '/api/admin/runs'],
    ['GET', `/api/admin/runs/1/dashboard`],
    ['GET', '/api/admin/orders/1'],
    ['POST', '/api/admin/orders/1/actions/mark_paid'],
    ['PATCH', '/api/admin/orders/1'],
    ['POST', '/api/admin/orders'],
    ['GET', '/api/admin/menu'],
    ['GET', '/api/admin/runs/1/export.csv'],
    ['GET', '/api/admin/backup.json'],
  ];
  it.each(adminRoutes)('%s %s requires auth', async (method, path) => {
    const r = await req(path, { method, headers: { 'Content-Type': 'application/json' }, body: method === 'GET' ? undefined : '{}' });
    expect(r.status).toBe(401);
  });
  it.each(['/admin', '/admin/proofs/1', '/admin/runs/1/labels', '/admin/orders/1/receipt', '/admin/new-order?run=1'])(
    'page %s redirects to login',
    async (path) => {
      const r = await req(path);
      expect(r.status).toBe(302);
      expect(r.headers.get('location')).toBe('/admin/login');
    },
  );
  it('wrong bearer token is rejected; missing ADMIN_TOKEN fails closed', async () => {
    expect((await req('/api/admin/runs', { headers: { Authorization: 'Bearer nope' } })).status).toBe(401);
    expect((await req('/api/admin/runs', { headers: { Authorization: 'Bearer ' } }, { ...env, ADMIN_TOKEN: undefined })).status).toBe(401);
    expect((await req('/api/admin/runs', { headers: { Authorization: 'Bearer short' } }, { ...env, ADMIN_TOKEN: 'short' })).status).toBe(401);
  });
  it('login sets an HttpOnly SameSite=Strict cookie; cookie writes need the CSRF header', async () => {
    const bad = await req('/admin/login', { method: 'POST', body: new URLSearchParams({ token: 'wrong' }) });
    expect(bad.status).toBe(401);
    const good = await req('/admin/login', { method: 'POST', body: new URLSearchParams({ token: ADMIN }) });
    expect(good.status).toBe(303);
    const setCookie = good.headers.get('set-cookie')!;
    expect(setCookie).toMatch(/HttpOnly/i);
    expect(setCookie).toMatch(/SameSite=Strict/i);
    expect(setCookie).toMatch(/Secure/i);
    expect(setCookie).not.toContain(ADMIN);
    const cookie = setCookie.split(';')[0];
    expect((await req('/api/admin/runs', { headers: { Cookie: cookie } })).status).toBe(200);
    const noHeader = await req('/api/admin/runs', { method: 'POST', headers: { Cookie: cookie, 'Content-Type': 'application/json' }, body: '{}' });
    expect(noHeader.status).toBe(403);
  });
});

describe('admin workflow over HTTP', () => {
  it('verify payment releases the pickup code + exact location to the customer page', async () => {
    const { body } = await placeOrder({ customer_phone: '8000004' });
    const token = tokenOf(body.url);
    const dash = (await (await req(`/api/admin/runs/${runId}/dashboard`, { headers: adminHeaders })).json()) as {
      orders: { id: number; order_no: string }[];
    };
    const id = dash.orders.find((o) => o.order_no === body.order_no)!.id;
    const paid = await req(`/api/admin/orders/${id}/actions/mark_paid`, { method: 'POST', headers: adminHeaders, body: '{}' });
    expect(paid.status).toBe(200);
    const detail = (await paid.json()) as { order: { payment_status: string; pickup_code: string }; whatsapp: { url: string; text: string } };
    expect(detail.order.payment_status).toBe('PAID');
    expect(detail.whatsapp.url).toMatch(/^https:\/\/wa\.me\/6738000004\?text=/);
    expect(detail.whatsapp.text).toContain(detail.order.pickup_code);
    expect(detail.whatsapp.text).toContain('https://maps.example/secret-pin');
    const page = await (await req(`/o/${token}`)).text();
    expect(page).toContain(detail.order.pickup_code);
    expect(page).toContain('SECRET-EXACT-ADDRESS');
    const again = await req(`/api/admin/orders/${id}/actions/mark_paid`, { method: 'POST', headers: adminHeaders, body: '{}' });
    expect(again.status).toBe(409);
    expect((await req(`/api/admin/orders/${id}/actions/drop_tables`, { method: 'POST', headers: adminHeaders, body: '{}' })).status).toBe(404);
  });

  it('manual order, run capacity guard, CSV formula-injection guard', async () => {
    const manual = await req('/api/admin/orders', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify(order({ customer_name: '=HYPERLINK("http://evil")', customer_phone: '', mark_paid: true, bag_count: 2 })),
    });
    expect(manual.status).toBe(201);
    const lower = await req(`/api/admin/runs/${runId}`, { method: 'PATCH', headers: adminHeaders, body: JSON.stringify({ capacity_wraps: 1 }) });
    expect(lower.status).toBe(409);
    const csv = await (await req(`/api/admin/runs/${runId}/export.csv`, { headers: adminHeaders })).text();
    expect(csv).toContain(`'=HYPERLINK`);
    const labels = await (await req(`/admin/runs/${runId}/labels`, { headers: adminHeaders })).text();
    expect(labels).toMatch(/ \/ A/);
    expect(labels).toMatch(/ \/ B/);
    expect(labels).not.toContain('<script>alert');
  });

  it('creates a run with generated slots', async () => {
    const r = await req('/api/admin/runs', {
      method: 'POST',
      headers: adminHeaders,
      body: JSON.stringify({
        name: 'New Year Run',
        event_date: '2027-01-02',
        capacity_wraps: 150,
        orders_close_at: '2027-01-01T22:00',
        slots: { first_start: '14:00', last_end: '18:00', interval_minutes: 60, capacity_wraps: 40 },
      }),
    });
    expect(r.status).toBe(201);
    const { run } = (await r.json()) as { run: { id: number; closes_at: string } };
    expect(run.closes_at).toBe('2027-01-01T22:00:00+08:00');
    const dash = (await (await req(`/api/admin/runs/${run.id}/dashboard`, { headers: adminHeaders })).json()) as { slots: { label: string }[] };
    expect(dash.slots.map((s) => s.label)).toEqual(['2:00 PM - 3:00 PM', '3:00 PM - 4:00 PM', '4:00 PM - 5:00 PM', '5:00 PM - 6:00 PM']);
  });

  it('escapes customer-supplied text in HTML pages', async () => {
    const { body } = await placeOrder({ customer_phone: '8000005', customer_name: '<script>alert(1)</script>', customer_note: '<img src=x onerror=alert(1)>' });
    const page = await (await req(body.url)).text();
    expect(page).not.toContain('<script>alert(1)</script>');
    expect(page).toContain('&lt;script&gt;');
    expect(page).not.toContain('<img src=x');
  });
});
