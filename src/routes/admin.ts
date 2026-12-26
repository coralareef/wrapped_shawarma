import { Hono } from 'hono';
import { deleteCookie, setCookie } from 'hono/cookie';
import { html, raw } from 'hono/html';
import { z } from 'zod';
import type { AppEnv, Env } from '../env';
import { loadMenu } from '../db/menu';
import {
  ADMIN_ACTIONS,
  applyAdminAction,
  createOrder,
  getOrderById,
  getOrderItems,
  getWalkInSlotId,
  mergeBlocker,
  pickupReleased,
  updateOrderDetails,
  type AdminAction,
} from '../db/orders';
import { customerByPhone } from '../db/customers';
import { getRun, getSlots, runOrdersAndItems } from '../db/runs';
import { loadSettings } from '../db/settings';
import { kitchenTotals, moneyTotals } from '../domain/kitchen';
import { ownerToCustomerText, waLink } from '../domain/messages';
import { clashingNames, makeParts, needsNoteCheck, planTotals } from '../domain/production';
import { displayPhone, normalizePhone } from '../domain/phone';
import { formatBnd } from '../domain/pricing';
import { buildReceiptModel, type ReceiptModel } from '../domain/receipt';
import { DomainError, type Order, type OrderItem, type Run, type Slot } from '../domain/types';
import { CAT_LOGO, formatDateTime, formatEventDate, jsonData, page } from '../views/layout';
import { ADMIN_COOKIE, adminConfigured, requireAdmin, safeEqual, sessionValue, staffName } from './auth';
import { errorResponse, imageResponse, modifierView, publicConfig, runView, slotView } from './public';
import { cartLineSchema, orderBodySchema, parseJson } from './schemas';

export const adminRoutes = new Hono<AppEnv>();

// ---------- Login ----------
function loginPage(error?: string, configured = true) {
  return page({
    title: 'Wrapped Admin — Log in',
    noindex: true,
    body: html`<main class="login">
  ${CAT_LOGO}
  <h1>Wrapped Admin</h1>
  ${configured
    ? html`<form method="post" action="/admin/login">
    <label>Password<input type="password" name="token" autocomplete="current-password" required autofocus></label>
    ${error ? html`<p class="error">${error}</p>` : ''}
    <button class="btn primary" type="submit">Log in</button>
  </form>`
    : html`<p class="error">The dashboard is locked: ADMIN_TOKEN is not set (or shorter than 12 characters). Set it with <code>npx wrangler secret put ADMIN_TOKEN</code>.</p>`}
</main>`,
  });
}

adminRoutes.get('/admin/login', (c) => c.html(loginPage(undefined, adminConfigured(c.env.ADMIN_TOKEN))));

adminRoutes.post('/admin/login', async (c) => {
  const token = c.env.ADMIN_TOKEN;
  if (!adminConfigured(token)) return c.html(loginPage(undefined, false), 503);
  const form = await c.req.parseBody();
  const given = typeof form.token === 'string' ? form.token : '';
  if (!(await safeEqual(given, token))) {
    await new Promise((r) => setTimeout(r, 400)); // slow down guessing
    return c.html(loginPage('Wrong password.'), 401);
  }
  setCookie(c, ADMIN_COOKIE, await sessionValue(token), {
    httpOnly: true,
    secure: true,
    sameSite: 'Strict',
    path: '/',
    maxAge: 60 * 60 * 24 * 30,
  });
  return c.redirect('/admin', 303);
});

adminRoutes.get('/admin/logout', (c) => {
  deleteCookie(c, ADMIN_COOKIE, { path: '/', secure: true, sameSite: 'Strict' });
  return c.redirect('/admin/login', 302);
});

adminRoutes.use('/admin/*', async (c, next) => {
  if (c.req.path === '/admin/login' || c.req.path === '/admin/logout') return next();
  return requireAdmin(c, next);
});
adminRoutes.use('/admin', requireAdmin);
adminRoutes.use('/api/admin/*', requireAdmin);

// ---------- Pages ----------
adminRoutes.get('/admin', (c) =>
  c.html(
    page({
      title: 'Wrapped Admin',
      noindex: true,
      bodyClass: 'admin',
      body: html`<div id="admin-root"><p class="muted center">Loading…</p></div>
${jsonData('admin-config', publicConfig(c.env))}`,
      scripts: ['/admin.js'],
      modules: ['/admin-print.js', '/notes.js'],
      manifest: true,
    }),
  ),
);

adminRoutes.get('/admin/new-order', async (c) => {
  const runId = Number(c.req.query('run'));
  const run = Number.isInteger(runId) ? await getRun(c.env.DB, runId) : null;
  if (!run) return c.redirect('/admin', 302);
  const { menu, modifiers } = await loadMenu(c.env.DB);
  const slots = (await getSlots(c.env.DB, run.id)).filter((s) => s.kind !== 'WALK_IN').map(slotView);
  return c.html(
    page({
      title: 'New order — Wrapped Admin',
      noindex: true,
      body: html`<div class="shop">
  <header class="brand-bar admin-bar"><a href="/admin" class="brand-link">← Dashboard</a><div class="brand-tag">Manual order · ${run.name}</div></header>
  <div id="shop-root"></div>
</div>
${jsonData('shop-data', {
  mode: 'admin',
  run: { ...runView(run), availability: 'OPEN' },
  slots,
  menu: menu.map((m) => ({
    code: m.code,
    name: m.name,
    category: m.category,
    description: m.description,
    price_cents: m.price_cents,
    wrap_units: m.wrap_units,
    allow_modifiers: !!m.allow_modifiers,
    available: true,
  })),
  modifiers: modifiers.filter((m) => m.is_available).map(modifierView),
  config: publicConfig(c.env),
  submit_url: '/api/admin/orders',
})}`,
      scripts: ['/shop.js'],
    }),
  );
});

// ---------- Runs ----------
const timeRe = /^([01]\d|2[0-3]):[0-5]\d$/;
const dateRe = /^\d{4}-\d{2}-\d{2}$/;

/** Accepts "YYYY-MM-DDTHH:MM" (Brunei local, from <input type=datetime-local>) or a full ISO string. */
function toIso(v: string | null | undefined): string | null {
  if (!v) return null;
  const s = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(v) ? `${v}:00+08:00` : v;
  if (Number.isNaN(Date.parse(s))) throw new DomainError('BAD_TIME', `Invalid date/time: ${v}`);
  return s;
}

function to12h(hhmm: string): string {
  const [h, m] = hhmm.split(':').map(Number);
  const suffix = h >= 12 ? 'PM' : 'AM';
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${String(m).padStart(2, '0')} ${suffix}`;
}

export function generateSlots(first: string, last: string, intervalMin: number) {
  const toMin = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
  const fmt = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
  const out: { start: string; end: string; label: string }[] = [];
  for (let m = toMin(first); m + intervalMin <= toMin(last) && out.length < 48; m += intervalMin) {
    const start = fmt(m);
    const end = fmt(m + intervalMin);
    out.push({ start, end, label: `${to12h(start)} - ${to12h(end)}` });
  }
  return out;
}

const runCreateSchema = z.object({
  name: z.string().trim().min(1).max(80),
  event_date: z.string().regex(dateRe),
  capacity_wraps: z.number().int().min(0).max(5000).default(200),
  /** Chicken in portions (Extra Meat uses 2). Left out = same as the wraps; null = no chicken limit. */
  capacity_portions: z.number().int().min(0).max(10000).nullable().optional(),
  orders_open_at: z.string().max(40).nullable().optional(),
  orders_close_at: z.string().max(40).nullable().optional(),
  /** CLOSED = counter-only day (till sales, not on the online shop). */
  status: z.enum(['DRAFT', 'OPEN', 'CLOSED']).default('DRAFT'),
  notes: z.string().max(500).nullable().optional(),
  slots: z
    .object({
      first_start: z.string().regex(timeRe),
      last_end: z.string().regex(timeRe),
      interval_minutes: z.number().int().min(15).max(240),
      capacity_wraps: z.number().int().min(0).max(5000),
    })
    .optional(),
});

const runPatchSchema = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  event_date: z.string().regex(dateRe).optional(),
  capacity_wraps: z.number().int().min(0).max(5000).optional(),
  capacity_portions: z.number().int().min(0).max(10000).nullable().optional(),
  orders_open_at: z.string().max(40).nullable().optional(),
  orders_close_at: z.string().max(40).nullable().optional(),
  status: z.enum(['DRAFT', 'OPEN', 'CLOSED', 'COMPLETED']).optional(),
  notes: z.string().max(500).nullable().optional(),
});

const isCheckFailure = (e: unknown) => /CHECK constraint failed/i.test(String((e as Error)?.message ?? e));

adminRoutes.get('/api/admin/runs', async (c) => {
  const r = await c.env.DB.prepare('SELECT * FROM runs ORDER BY event_date DESC, id DESC').all<Run>();
  return c.json({ runs: r.results.map((run) => runView(run)) });
});

adminRoutes.post('/api/admin/runs', async (c) => {
  try {
    const b = await parseJson(c, runCreateSchema);
    const openAt = toIso(b.orders_open_at);
    const closeAt = toIso(b.orders_close_at);
    const run = await c.env.DB.prepare(
      `INSERT INTO runs (name, event_date, orders_open_at, orders_close_at, status, capacity_wraps, notes, capacity_portions)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`,
    )
      .bind(b.name, b.event_date, openAt, closeAt, b.status, b.capacity_wraps, b.notes ?? null, b.capacity_portions === undefined ? b.capacity_wraps : b.capacity_portions)
      .first<Run>();
    if (b.slots) {
      const slots = generateSlots(b.slots.first_start, b.slots.last_end, b.slots.interval_minutes);
      if (slots.length) {
        await c.env.DB.batch(
          slots.map((s, i) =>
            c.env.DB.prepare(
              'INSERT INTO run_slots (run_id, label, start_time, end_time, capacity_wraps, sort_order) VALUES (?, ?, ?, ?, ?, ?)',
            ).bind(run!.id, s.label, s.start, s.end, b.slots!.capacity_wraps, i),
          ),
        );
      }
    }
    return c.json({ run: runView(run!) }, 201);
  } catch (e) {
    return errorResponse(c, e);
  }
});

adminRoutes.patch('/api/admin/runs/:id', async (c) => {
  try {
    const id = Number(c.req.param('id'));
    const b = await parseJson(c, runPatchSchema);
    const sets: string[] = [];
    const vals: unknown[] = [];
    const add = (col: string, v: unknown) => {
      sets.push(`${col} = ?`);
      vals.push(v);
    };
    if (b.name !== undefined) add('name', b.name);
    if (b.event_date !== undefined) add('event_date', b.event_date);
    if (b.capacity_wraps !== undefined) add('capacity_wraps', b.capacity_wraps);
    if (b.capacity_portions !== undefined) add('capacity_portions', b.capacity_portions);
    if (b.orders_open_at !== undefined) add('orders_open_at', toIso(b.orders_open_at));
    if (b.orders_close_at !== undefined) add('orders_close_at', toIso(b.orders_close_at));
    if (b.status !== undefined) add('status', b.status);
    if (b.notes !== undefined) add('notes', b.notes);
    if (!sets.length) throw new DomainError('NOTHING', 'Nothing to update.');
    try {
      const res = await c.env.DB.prepare(`UPDATE runs SET ${sets.join(', ')}, updated_at = ? WHERE id = ?`)
        .bind(...vals, new Date().toISOString(), id)
        .run();
      if (res.meta.changes !== 1) throw new DomainError('NOT_FOUND', 'Run not found.', 404);
    } catch (e) {
      if (isCheckFailure(e)) throw new DomainError('CAPACITY_BELOW_BOOKED', 'The limit cannot be lower than what is already booked.', 409);
      throw e;
    }
    return c.json({ run: runView((await getRun(c.env.DB, id))!) });
  } catch (e) {
    return errorResponse(c, e);
  }
});

const slotSchema = z.object({
  label: z.string().trim().min(1).max(40).optional(),
  start_time: z.string().regex(timeRe).optional(),
  end_time: z.string().regex(timeRe).optional(),
  capacity_wraps: z.number().int().min(0).max(5000).optional(),
  is_active: z.boolean().optional(),
});

adminRoutes.post('/api/admin/runs/:id/slots', async (c) => {
  try {
    const runId = Number(c.req.param('id'));
    const b = await parseJson(c, slotSchema.required({ start_time: true, end_time: true, capacity_wraps: true }));
    if (!(await getRun(c.env.DB, runId))) throw new DomainError('NOT_FOUND', 'Run not found.', 404);
    const label = b.label ?? `${to12h(b.start_time)} - ${to12h(b.end_time)}`;
    const slot = await c.env.DB.prepare(
      `INSERT INTO run_slots (run_id, label, start_time, end_time, capacity_wraps, sort_order)
       VALUES (?, ?, ?, ?, ?, (SELECT COALESCE(MAX(sort_order), 0) + 1 FROM run_slots WHERE run_id = ?)) RETURNING *`,
    )
      .bind(runId, label, b.start_time, b.end_time, b.capacity_wraps, runId)
      .first<Slot>();
    return c.json({ slot }, 201);
  } catch (e) {
    return errorResponse(c, e);
  }
});

adminRoutes.patch('/api/admin/slots/:id', async (c) => {
  try {
    const id = Number(c.req.param('id'));
    const b = await parseJson(c, slotSchema);
    const sets: string[] = [];
    const vals: unknown[] = [];
    if (b.label !== undefined) (sets.push('label = ?'), vals.push(b.label));
    if (b.start_time !== undefined) (sets.push('start_time = ?'), vals.push(b.start_time));
    if (b.end_time !== undefined) (sets.push('end_time = ?'), vals.push(b.end_time));
    if (b.capacity_wraps !== undefined) (sets.push('capacity_wraps = ?'), vals.push(b.capacity_wraps));
    if (b.is_active !== undefined) (sets.push('is_active = ?'), vals.push(b.is_active ? 1 : 0));
    if (!sets.length) throw new DomainError('NOTHING', 'Nothing to update.');
    try {
      const res = await c.env.DB.prepare(`UPDATE run_slots SET ${sets.join(', ')} WHERE id = ?`).bind(...vals, id).run();
      if (res.meta.changes !== 1) throw new DomainError('NOT_FOUND', 'Slot not found.', 404);
    } catch (e) {
      if (isCheckFailure(e)) throw new DomainError('CAPACITY_BELOW_BOOKED', 'Slot capacity cannot be lower than wraps already booked.', 409);
      throw e;
    }
    return c.json({ slot: await c.env.DB.prepare('SELECT * FROM run_slots WHERE id = ?').bind(id).first<Slot>() });
  } catch (e) {
    return errorResponse(c, e);
  }
});

adminRoutes.delete('/api/admin/slots/:id', async (c) => {
  const id = Number(c.req.param('id'));
  const res = await c.env.DB.prepare(
    'DELETE FROM run_slots WHERE id = ? AND booked_wraps = 0 AND NOT EXISTS (SELECT 1 FROM orders WHERE slot_id = ?)',
  )
    .bind(id, id)
    .run();
  if (res.meta.changes !== 1) {
    return c.json({ error: 'IN_USE', message: 'Slots with orders cannot be deleted. Turn it off instead.' }, 409);
  }
  return c.json({ ok: true });
});

// ---------- Dashboard & orders ----------
function shortItems(items: OrderItem[]): string {
  return items
    .map((i) => `${i.quantity}× ${i.item_name.replace(' Shawarma', '')}${i.party_config ? ` (${i.party_config.toLowerCase()})` : ''}`)
    .join(', ');
}

adminRoutes.get('/api/admin/runs/:id/dashboard', async (c) => {
  const runId = Number(c.req.param('id'));
  const run = await getRun(c.env.DB, runId);
  if (!run) return c.json({ error: 'NOT_FOUND', message: 'Run not found.' }, 404);
  const [{ orders: all, items }, slots, { menu }, proofCounts] = await Promise.all([
    runOrdersAndItems(c.env.DB, runId),
    getSlots(c.env.DB, runId),
    loadMenu(c.env.DB),
    c.env.DB.prepare(
      'SELECT p.order_id, COUNT(*) AS n FROM payment_proofs p JOIN orders o ON o.id = p.order_id WHERE o.run_id = ? GROUP BY p.order_id',
    )
      .bind(runId)
      .all<{ order_id: number; n: number }>(),
  ]);
  const orders = all.filter((o) => !o.merged_into); // a combined order lives on in the one it was added to
  const perPhone = new Map<string, number>();
  for (const o of orders) if (o.customer_phone && (o.order_status === 'PLACED' || o.order_status === 'READY')) perPhone.set(o.customer_phone, (perPhone.get(o.customer_phone) ?? 0) + 1);
  const itemsByOrder = new Map<number, OrderItem[]>();
  for (const i of items) itemsByOrder.set(i.order_id, [...(itemsByOrder.get(i.order_id) ?? []), i]);
  const proofs = new Map(proofCounts.results.map((p) => [p.order_id, p.n]));
  const slotLabel = new Map(slots.map((s) => [s.id, s.label]));
  const walkInSlots = new Set(slots.filter((s) => s.kind === 'WALK_IN').map((s) => s.id));
  const clash = clashingNames(orders.filter((o) => !walkInSlots.has(o.slot_id)));

  const slotBreakdown = slots.map((s) => {
    const os = orders.filter((o) => o.slot_id === s.id && o.order_status !== 'CANCELLED');
    return {
      ...slotView(s),
      capacity: s.capacity_wraps,
      booked: s.booked_wraps,
      start_time: s.start_time,
      end_time: s.end_time,
      orders: os.length,
      collected: os.filter((o) => o.order_status === 'COLLECTED').length,
    };
  });

  return c.json({
    run: { ...runView(run), notes: run.notes },
    slots: slotBreakdown,
    money: moneyTotals(orders),
    kitchen: kitchenTotals(orders, items),
    plan: planTotals(orders, items, menu),
    orders: orders.map((o) => ({
      id: o.id,
      order_no: o.order_no,
      customer_name: o.customer_name,
      customer_phone: o.customer_phone,
      slot_id: o.slot_id,
      slot_label: slotLabel.get(o.slot_id) ?? '',
      total_cents: o.total_cents,
      total_wraps: o.total_wraps,
      payment_method: o.payment_method,
      payment_status: o.payment_status,
      order_status: o.order_status,
      pickup_code: o.pickup_code,
      source: o.source,
      walk_in: walkInSlots.has(o.slot_id),
      bag_count: o.bag_count,
      collector_type: o.collector_type,
      collector_name: o.collector_name,
      paid_method: o.paid_method,
      name_clash: clash.has(o.id),
      same_person: (o.order_status === 'PLACED' || o.order_status === 'READY') && (perPhone.get(o.customer_phone) ?? 0) > 1,
      check_notes: o.order_status === 'PLACED' && !walkInSlots.has(o.slot_id) && (itemsByOrder.get(o.id) ?? []).some((i) => needsNoteCheck(o, i)),
      proofs: proofs.get(o.id) ?? 0,
      items: shortItems(itemsByOrder.get(o.id) ?? []),
      created_at: o.created_at,
      has_notes: !!(o.customer_note || o.admin_note || (itemsByOrder.get(o.id) ?? []).some((i) => i.comment)),
    })),
  });
});

export async function orderDetail(env: Env, origin: string, id: number) {
  const order = await getOrderById(env.DB, id);
  if (!order) throw new DomainError('NOT_FOUND', 'Order not found.', 404);
  const [items, slot, run, proofs, events, slots, settings, { modifiers, menu }, sameRun] = await Promise.all([
    getOrderItems(env.DB, id),
    env.DB.prepare('SELECT label FROM run_slots WHERE id = ?').bind(order.slot_id).first<{ label: string }>(),
    getRun(env.DB, order.run_id),
    env.DB.prepare('SELECT id, content_type, byte_size, created_at FROM payment_proofs WHERE order_id = ? ORDER BY id DESC').bind(id).all(),
    env.DB.prepare('SELECT actor, action, detail, created_at, staff FROM order_events WHERE order_id = ? ORDER BY id DESC').bind(id).all(),
    getSlots(env.DB, order.run_id),
    loadSettings(env.DB),
    loadMenu(env.DB),
    order.customer_phone
      ? env.DB.prepare("SELECT * FROM orders WHERE run_id = ? AND customer_phone = ? AND id <> ? AND order_status IN ('PLACED', 'READY') ORDER BY id")
          .bind(order.run_id, order.customer_phone, id)
          .all<Order>()
          .then((r) => r.results)
      : [],
  ]);
  const [customer, photo] = await Promise.all([
    customerByPhone(env.DB, order.customer_phone, settings.loyalty),
    env.DB.prepare("SELECT 1 FROM site_images WHERE key = 'entrance'").first().then((r) => !!r),
  ]);
  const walkIn = slots.some((s) => s.id === order.slot_id && s.kind === 'WALK_IN');
  const orderUrl = `${origin}/o/${order.public_token}`;
  const msg = ownerToCustomerText({
    order,
    items,
    slotLabel: slot?.label ?? '',
    eventDateLabel: formatEventDate(run?.event_date ?? ''),
    orderUrl,
    bankDetails: env.BANK_ACCOUNT_DETAILS,
    pickupLocation: env.PICKUP_LOCATION_TEXT,
    mapsUrl: env.PICKUP_MAPS_URL,
    instagram: env.INSTAGRAM_HANDLE,
    regular: customer,
    directions: settings.directions,
    hasPhoto: photo,
  });
  return {
    order: { ...order, public_token: undefined, slot_label: slot?.label ?? '', phone_display: order.customer_phone ? displayPhone(order.customer_phone) : '' },
    items,
    proofs: proofs.results,
    events: events.results,
    slots: slots.map((s) => ({ ...slotView(s), capacity: s.capacity_wraps })),
    // Other open orders with the same phone in this run: hand over together, or combine when that is safe.
    same_person: sameRun.map((o) => ({
      id: o.id,
      order_no: o.order_no,
      customer_name: o.customer_name,
      pickup_code: o.pickup_code,
      slot_label: slots.find((s) => s.id === o.slot_id)?.label ?? '',
      total_cents: o.total_cents,
      cant_merge: mergeBlocker(order, o),
    })),
    customer: customer ? { ...customer, loyalty_on: settings.loyalty.enabled } : null,
    gift_items: menu.filter((m) => m.category !== 'PARTY_SET' && m.is_available).map((m) => ({ code: m.code, name: m.name })),
    // What the kitchen will make, and whether a note still has to be read.
    kitchen: {
      check: order.order_status === 'PLACED' && !walkIn && items.some((i) => needsNoteCheck(order, i)),
      checked_at: order.notes_checked_at,
      lines: items.map((i) => ({ item_id: i.id, name: i.item_name, comment: i.comment, parts: makeParts(i) })).filter((l) => l.parts.length),
      modifiers: modifiers.map((m) => ({ code: m.code, label: m.label, group: m.exclusive_group, paid: m.price_delta_cents > 0 || (m.extra_portions ?? 0) > 0 })),
    },
    whatsapp: order.customer_phone && !order.merged_into ? { label: msg.label, url: waLink(order.customer_phone, msg.text), text: msg.text } : null,
    links: { tracker: orderUrl, receipt: `/admin/orders/${order.id}/receipt` },
    walk_in: walkIn,
  };
}

adminRoutes.get('/api/admin/orders/:id', async (c) => {
  try {
    return c.json(await orderDetail(c.env, new URL(c.req.url).origin, Number(c.req.param('id'))));
  } catch (e) {
    return errorResponse(c, e);
  }
});

adminRoutes.post('/api/admin/orders', async (c) => {
  try {
    const b = await parseJson(c, orderBodySchema);
    let phone = '';
    if (b.customer_phone) {
      const p = normalizePhone(b.customer_phone);
      if (!p) throw new DomainError('BAD_PHONE', 'Customer phone number looks wrong.');
      phone = p;
    }
    const collectorPhone = b.collector_type !== 'SELF' && b.collector_phone ? normalizePhone(b.collector_phone) : null;
    const { order } = await createOrder(
      c.env.DB,
      {
        run_id: b.run_id,
        slot_id: b.slot_id,
        customer_name: b.customer_name,
        customer_phone: phone,
        collector_type: b.collector_type,
        collector_name: b.collector_name ?? null,
        collector_phone: collectorPhone,
        payment_method: b.payment_method,
        customer_note: b.customer_note || null,
        items: b.items,
        client_ref: b.client_ref ?? null,
        bag_count: b.bag_count,
      },
      { source: 'ADMIN', markPaid: !!b.mark_paid, staff: staffName(c) },
    );
    return c.json({ order_no: order.order_no, id: order.id, url: `/admin#order-${order.id}` }, 201);
  } catch (e) {
    return errorResponse(c, e);
  }
});

const orderPatchSchema = z.object({
  slot_id: z.number().int().positive().optional(),
  bag_count: z.number().int().min(1).max(26).optional(),
  admin_note: z.string().trim().max(500).nullable().optional(),
  customer_name: z.string().trim().min(1).max(60).optional(),
  customer_phone: z.string().trim().max(30).optional(),
  collector_type: z.enum(['SELF', 'FRIEND', 'DRIVER']).optional(),
  collector_name: z.string().trim().max(60).nullable().optional(),
  collector_phone: z.string().trim().max(30).nullable().optional(),
});

adminRoutes.patch('/api/admin/orders/:id', async (c) => {
  try {
    const id = Number(c.req.param('id'));
    const b = await parseJson(c, orderPatchSchema);
    if (b.customer_phone !== undefined && b.customer_phone !== '') {
      const p = normalizePhone(b.customer_phone);
      if (!p) throw new DomainError('BAD_PHONE', 'Customer phone number looks wrong.');
      b.customer_phone = p;
    }
    if (b.collector_phone) {
      const p = normalizePhone(b.collector_phone);
      if (!p) throw new DomainError('BAD_PHONE', 'Collector phone number looks wrong.');
      b.collector_phone = p;
    }
    await updateOrderDetails(c.env.DB, id, b, new Date(), staffName(c));
    return c.json(await orderDetail(c.env, new URL(c.req.url).origin, id));
  } catch (e) {
    return errorResponse(c, e);
  }
});

adminRoutes.post('/api/admin/orders/:id/actions/:action', async (c) => {
  try {
    const id = Number(c.req.param('id'));
    const action = c.req.param('action') as AdminAction;
    if (!ADMIN_ACTIONS.includes(action)) throw new DomainError('UNKNOWN_ACTION', 'Unknown action.', 404);
    let reason: string | null = null;
    let method: 'CASH' | 'BANK_TRANSFER' | null = null;
    try {
      const body = (await c.req.json()) as { reason?: unknown; method?: unknown };
      if (body?.method === 'CASH' || body?.method === 'BANK_TRANSFER') method = body.method;
      if (typeof body?.reason === 'string') reason = body.reason.trim().slice(0, 300) || null;
    } catch {
      /* no body */
    }
    await applyAdminAction(c.env.DB, id, action, reason, new Date(), { method, staff: staffName(c) });
    return c.json(await orderDetail(c.env, new URL(c.req.url).origin, id));
  } catch (e) {
    return errorResponse(c, e);
  }
});

adminRoutes.get('/admin/proofs/:id', async (c) => {
  const row = await c.env.DB.prepare('SELECT content_type, data FROM payment_proofs WHERE id = ?')
    .bind(Number(c.req.param('id')))
    .first<{ content_type: string; data: ArrayBuffer | number[] }>();
  return row ? imageResponse(row) : c.notFound();
});

// ---------- Till (counter sales) & receipt printing ----------
async function receiptFor(env: Env, origin: string, order: Order) {
  const [items, slot, run] = await Promise.all([
    getOrderItems(env.DB, order.id),
    env.DB.prepare('SELECT label, kind FROM run_slots WHERE id = ?').bind(order.slot_id).first<{ label: string; kind: string }>(),
    getRun(env.DB, order.run_id),
  ]);
  return buildReceiptModel({
    order,
    items,
    walkIn: slot?.kind === 'WALK_IN',
    slotLabel: slot?.label ?? '',
    eventDateLabel: formatEventDate(run?.event_date ?? ''),
    url: `${origin}/o/${order.public_token}`,
    instagram: env.INSTAGRAM_HANDLE ?? 'shawarma.bn',
    pickupReleased: pickupReleased(order),
    money: formatBnd,
    createdLabel: formatDateTime(order.created_at),
  });
}

adminRoutes.get('/api/admin/orders/:id/receipt.json', async (c) => {
  const order = await getOrderById(c.env.DB, Number(c.req.param('id')));
  if (!order) return c.json({ error: 'NOT_FOUND', message: 'Order not found.' }, 404);
  return c.json({ receipt: await receiptFor(c.env, new URL(c.req.url).origin, order) });
});

const posSaleSchema = z.object({
  run_id: z.number().int().positive(),
  items: z.array(cartLineSchema).min(1, 'The cart is empty.').max(30),
  payment_method: z.enum(['CASH', 'BANK_TRANSFER']),
  cash_tendered_cents: z.number().int().min(0).max(1_000_000).nullable().optional(),
  customer_name: z.string().trim().max(60).optional(),
  customer_phone: z.string().trim().max(30).optional(),
  note: z.string().trim().max(300).optional(),
  client_ref: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/),
});

/** A sale at the counter: paid now, handed over now. Uses the run's hidden walk-in slot; wraps still count against the run. */
adminRoutes.post('/api/admin/pos/sale', async (c) => {
  try {
    const b = await parseJson(c, posSaleSchema);
    let phone = '';
    if (b.customer_phone) {
      const p = normalizePhone(b.customer_phone);
      if (!p) throw new DomainError('BAD_PHONE', 'Customer phone number looks wrong.');
      phone = p;
    }
    if (!(await getRun(c.env.DB, b.run_id))) throw new DomainError('RUN_NOT_FOUND', 'Run not found.', 404);
    const slotId = await getWalkInSlotId(c.env.DB, b.run_id);
    const { order, duplicate } = await createOrder(
      c.env.DB,
      {
        run_id: b.run_id,
        slot_id: slotId,
        customer_name: b.customer_name || 'Walk-in',
        customer_phone: phone,
        collector_type: 'SELF',
        payment_method: b.payment_method,
        customer_note: b.note || null,
        items: b.items,
        client_ref: b.client_ref,
        cash_tendered_cents: b.payment_method === 'CASH' ? b.cash_tendered_cents ?? null : null,
      },
      { source: 'ADMIN', markPaid: true, collectNow: true, staff: staffName(c) },
    );
    const origin = new URL(c.req.url).origin;
    const receipt = await receiptFor(c.env, origin, order);
    const whatsapp = order.customer_phone
      ? waLink(order.customer_phone, `Thank you for buying from Wrapped! 🌯 Your receipt (${order.order_no}): ${receipt.url}`)
      : null;
    return c.json({ order: { id: order.id, order_no: order.order_no }, receipt, whatsapp, duplicate }, duplicate ? 200 : 201);
  } catch (e) {
    return errorResponse(c, e);
  }
});

/**
 * Auto-print feed for the till: new online orders and verified payments after a cursor
 * (an order_events id). Without ?after it only returns the current cursor, so a freshly
 * opened tablet never prints the whole history.
 */
adminRoutes.get('/api/admin/print-feed', async (c) => {
  c.header('Cache-Control', 'no-store');
  const db = c.env.DB;
  const max = (await db.prepare('SELECT COALESCE(MAX(id), 0) AS m FROM order_events').first<{ m: number }>())!.m;
  const afterRaw = c.req.query('after');
  const after = afterRaw !== undefined && /^\d+$/.test(afterRaw) ? Number(afterRaw) : null;
  // No cursor yet, or a cursor from a database that was since reset: start from "now".
  if (after === null || after > max) return c.json({ cursor: max, jobs: [] });
  const LIMIT = 20;
  const rows = await db
    .prepare(
      `SELECT e.id AS event_id, e.action, e.order_id FROM order_events e JOIN orders o ON o.id = e.order_id
       WHERE e.id > ?1 AND e.id <= ?2 AND ((e.action = 'created' AND o.source = 'WEB') OR e.action = 'mark_paid')
       ORDER BY e.id LIMIT ${LIMIT}`,
    )
    .bind(after, max)
    .all<{ event_id: number; action: string; order_id: number }>();
  const origin = new URL(c.req.url).origin;
  const jobs = [];
  for (const r of rows.results) {
    const order = await getOrderById(db, r.order_id);
    if (!order) continue;
    jobs.push({
      event_id: r.event_id,
      kind: r.action === 'created' ? 'new_online_order' : 'payment_verified',
      order_id: order.id,
      order_no: order.order_no,
      receipt: await receiptFor(c.env, origin, order),
    });
  }
  const cursor = rows.results.length === LIMIT ? rows.results[rows.results.length - 1].event_id : max;
  return c.json({ cursor, jobs });
});

adminRoutes.get('/admin/pos', (c) =>
  c.html(
    page({
      title: 'Wrapped Till',
      noindex: true,
      bodyClass: 'pos',
      manifest: true,
      body: html`<div id="pos-root"><p class="muted center">Loading the till…</p></div>
${jsonData('pos-config', publicConfig(c.env))}`,
      modules: ['/pos.js'],
    }),
  ),
);

// ---------- Menu ----------
adminRoutes.get('/api/admin/menu', async (c) => c.json(await loadMenu(c.env.DB)));

adminRoutes.patch('/api/admin/menu/items/:code', async (c) => {
  try {
    const b = await parseJson(
      c,
      z.object({
        is_available: z.boolean().optional(),
        price_cents: z.number().int().min(0).max(100000).optional(),
        description: z.string().trim().max(300).optional(),
        cooked_grams: z.number().int().min(1).max(2000).nullable().optional(),
      }),
    );
    const sets: string[] = [];
    const vals: unknown[] = [];
    if (b.is_available !== undefined) (sets.push('is_available = ?'), vals.push(b.is_available ? 1 : 0));
    if (b.price_cents !== undefined) (sets.push('price_cents = ?'), vals.push(b.price_cents));
    if (b.description !== undefined) (sets.push('description = ?'), vals.push(b.description));
    if (b.cooked_grams !== undefined) (sets.push('cooked_grams = ?'), vals.push(b.cooked_grams));
    if (!sets.length) throw new DomainError('NOTHING', 'Nothing to update.');
    const res = await c.env.DB.prepare(`UPDATE menu_items SET ${sets.join(', ')} WHERE code = ?`).bind(...vals, c.req.param('code')).run();
    if (res.meta.changes !== 1) throw new DomainError('NOT_FOUND', 'Item not found.', 404);
    return c.json(await loadMenu(c.env.DB));
  } catch (e) {
    return errorResponse(c, e);
  }
});

adminRoutes.patch('/api/admin/menu/modifiers/:code', async (c) => {
  try {
    const b = await parseJson(
      c,
      z.object({ is_available: z.boolean().optional(), price_delta_cents: z.number().int().min(0).max(100000).optional(), hint: z.string().trim().max(80).nullable().optional() }),
    );
    const sets: string[] = [];
    const vals: unknown[] = [];
    if (b.is_available !== undefined) (sets.push('is_available = ?'), vals.push(b.is_available ? 1 : 0));
    if (b.price_delta_cents !== undefined) (sets.push('price_delta_cents = ?'), vals.push(b.price_delta_cents));
    if (b.hint !== undefined) (sets.push('hint = ?'), vals.push(b.hint || null));
    if (!sets.length) throw new DomainError('NOTHING', 'Nothing to update.');
    const res = await c.env.DB.prepare(`UPDATE modifiers SET ${sets.join(', ')} WHERE code = ?`).bind(...vals, c.req.param('code')).run();
    if (res.meta.changes !== 1) throw new DomainError('NOT_FOUND', 'Option not found.', 404);
    return c.json(await loadMenu(c.env.DB));
  } catch (e) {
    return errorResponse(c, e);
  }
});

// ---------- Exports ----------
function csvCell(v: unknown): string {
  let s = v === null || v === undefined ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`; // spreadsheet formula injection guard
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

adminRoutes.get('/api/admin/runs/:id/export.csv', async (c) => {
  const runId = Number(c.req.param('id'));
  const run = await getRun(c.env.DB, runId);
  if (!run) return c.notFound();
  const { orders, items } = await runOrdersAndItems(c.env.DB, runId);
  const slots = new Map((await getSlots(c.env.DB, runId)).map((s) => [s.id, s.label]));
  const header = [
    'order_no', 'created_at', 'source', 'customer_name', 'customer_phone', 'pickup_slot', 'collector_type', 'collector_name',
    'collector_phone', 'payment_method', 'payment_status', 'paid_at', 'order_status', 'order_total_bnd', 'order_wraps', 'bag_count',
    'item', 'party_config', 'options', 'item_note', 'qty', 'unit_price_bnd', 'line_total_bnd', 'customer_note', 'admin_note',
  ];
  const rows = [header.join(',')];
  const byOrder = new Map<number, OrderItem[]>();
  for (const i of items) byOrder.set(i.order_id, [...(byOrder.get(i.order_id) ?? []), i]);
  for (const o of [...orders].reverse()) {
    for (const i of byOrder.get(o.id) ?? []) {
      rows.push(
        [
          o.order_no, o.created_at, o.source, o.customer_name, o.customer_phone, slots.get(o.slot_id) ?? '', o.collector_type,
          o.collector_name, o.collector_phone, o.payment_method, o.payment_status, o.paid_at, o.order_status,
          (o.total_cents / 100).toFixed(2), o.total_wraps, o.bag_count, i.item_name, i.party_config, i.modifiers_label, i.comment,
          i.quantity, (i.unit_price_cents / 100).toFixed(2), (i.line_total_cents / 100).toFixed(2), o.customer_note, o.admin_note,
        ]
          .map(csvCell)
          .join(','),
      );
    }
  }
  const filename = `wrapped-${run.event_date}-run${run.id}.csv`;
  return new Response('﻿' + rows.join('\r\n'), {
    headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="${filename}"`, 'Cache-Control': 'no-store' },
  });
});

adminRoutes.get('/api/admin/backup.json', async (c) => {
  const db = c.env.DB;
  const tables = ['runs', 'run_slots', 'menu_items', 'modifiers', 'orders', 'order_items', 'order_events', 'kitchen_progress', 'settings'];
  const results = await db.batch(tables.map((t) => db.prepare(`SELECT * FROM ${t}`)));
  const proofs = await db.prepare('SELECT id, order_id, content_type, byte_size, created_at FROM payment_proofs').all();
  const out: Record<string, unknown> = { exported_at: new Date().toISOString(), note: 'Payment screenshots are not included.' };
  tables.forEach((t, i) => (out[t] = results[i].results));
  out.payment_proofs = proofs.results;
  return new Response(JSON.stringify(out, null, 1), {
    headers: {
      'Content-Type': 'application/json',
      'Content-Disposition': `attachment; filename="wrapped-backup-${new Date().toISOString().slice(0, 10)}.json"`,
      'Cache-Control': 'no-store',
    },
  });
});

// ---------- Printables ----------
function payTag(o: Order): string {
  if (o.order_status === 'CANCELLED') return 'CANCELLED';
  if (o.payment_status === 'PAID') return 'PAID';
  if (o.payment_status === 'PROOF_RECEIVED') return `CHECK TRANSFER ${formatBnd(o.total_cents)}`;
  if (o.payment_method === 'CASH') return `CASH DUE ${formatBnd(o.total_cents)}`;
  return `UNPAID ${formatBnd(o.total_cents)}`;
}

function itemsHtml(items: OrderItem[]) {
  return html`<ul class="p-items">${items.map(
    (i) => html`<li><span class="q">${i.quantity}×</span> ${i.item_name}${i.modifiers_label ? html`<b class="mods">${i.modifiers_label}</b>` : ''}${
      i.gift_reason ? html`<b class="mods">FREE</b>` : ''
    }${i.comment ? html`<i class="cmt">“${i.comment}”</i>` : ''}</li>`,
  )}</ul>`;
}

/** One receipt as HTML, for printing through the phone's / computer's own print dialog. */
function ticketHtml(r: ReceiptModel, staffNote = '') {
  const active = r.status !== 'CANCELLED' && r.status !== 'COLLECTED';
  return html`<div class="ticket">
  <div class="center"><img class="ticket-logo" src="/brand/receipt-logo.png" alt=""><br><strong class="big">WRAPPED</strong><br>@${r.instagram}</div>
  <hr>
  ${active && r.pickup_code ? html`<div class="center ticket-code">PICKUP CODE<strong>${r.pickup_code}</strong></div>` : ''}
  ${r.walk_in ? html`<div class="big">${r.order_no}</div>` : ''}
  <div>${r.walk_in ? 'Counter sale · ' : ''}${r.when_label}</div>
  <div>${r.customer_name}${r.phone ? ` · ${r.phone}` : ''}</div>
  ${r.collector ? html`<div>Collector: ${r.collector}</div>` : ''}
  <hr>
  <ul class="p-items">${r.lines.map(
    (l) => html`<li><div class="row between"><span><span class="q">${l.qty}×</span> ${l.name}</span><span>${formatBnd(l.total_cents)}</span></div>${
      l.detail ? html`<b class="mods">${l.detail}</b>` : ''
    }${l.comment ? html`<i class="cmt">“${l.comment}”</i>` : ''}</li>`,
  )}</ul>
  <hr>
  <div class="row between"><span>Total</span><strong>${formatBnd(r.total_cents)}</strong></div>
  ${r.cash_tendered_cents != null
    ? html`<div class="row between"><span>Cash</span><span>${formatBnd(r.cash_tendered_cents)}</span></div>
  <div class="row between"><span>Change</span><strong>${formatBnd(r.change_cents ?? 0)}</strong></div>`
    : ''}
  <div class="row between"><span>Payment</span><strong>${r.payment_label}</strong></div>
  ${r.walk_in ? '' : html`<div class="row between"><span>Bags</span><strong>${r.bags}</strong></div>`}
  ${active && !r.pickup_code && !r.walk_in ? html`<div>Pickup code: after payment</div>` : ''}
  ${staffNote ? html`<p><strong>STAFF NOTE: ${staffNote}</strong></p>` : ''}
  ${r.note ? html`<p>Note: ${r.note}</p>` : ''}
  <p class="center">Thank you! 🐈‍⬛${r.walk_in ? '' : html`<br><small>Ref ${r.order_no}</small>`}</p>
</div>`;
}

adminRoutes.get('/admin/orders/:id/receipt', async (c) => {
  const order = await getOrderById(c.env.DB, Number(c.req.param('id')));
  if (!order) return c.notFound();
  const receipt = await receiptFor(c.env, new URL(c.req.url).origin, order);
  return c.html(
    page({
      title: `Receipt ${order.order_no}`,
      noindex: true,
      bodyClass: `print receipt${c.req.query('w') === '58' ? ' w58' : ''}`,
      scripts: ['/print.js'],
      body: html`${ticketHtml(receipt)}
<button class="btn noprint" id="print-btn">Print</button>`,
    }),
  );
});

// ---------- Print many receipts ----------
/** Every preorder of a run that isn't cancelled (no counter sales), in pickup order. Read-only. */
async function runReceipts(env: Env, origin: string, run: Run) {
  const [{ orders, items }, slots] = await Promise.all([runOrdersAndItems(env.DB, run.id), getSlots(env.DB, run.id)]);
  const slotOf = new Map(slots.map((s, i) => [s.id, { label: s.label, kind: s.kind, pos: i }]));
  const byOrder = new Map<number, OrderItem[]>();
  for (const i of items) byOrder.set(i.order_id, [...(byOrder.get(i.order_id) ?? []), i]);
  return orders
    .filter((o) => o.order_status !== 'CANCELLED' && slotOf.get(o.slot_id)?.kind !== 'WALK_IN')
    .sort((a, b) => (slotOf.get(a.slot_id)?.pos ?? 0) - (slotOf.get(b.slot_id)?.pos ?? 0) || a.id - b.id)
    .map((o) => ({
      slot_id: o.slot_id,
      slot_label: slotOf.get(o.slot_id)?.label ?? '',
      admin_note: o.admin_note ?? '',
      receipt: buildReceiptModel({
        order: o,
        items: byOrder.get(o.id) ?? [],
        walkIn: false,
        slotLabel: slotOf.get(o.slot_id)?.label ?? '',
        eventDateLabel: formatEventDate(run.event_date),
        url: `${origin}/o/${o.public_token}`,
        instagram: env.INSTAGRAM_HANDLE ?? 'shawarma.bn',
        pickupReleased: pickupReleased(o),
        money: formatBnd,
        createdLabel: formatDateTime(o.created_at),
      }),
    }));
}

adminRoutes.get('/api/admin/runs/:id/receipts.json', async (c) => {
  const run = await getRun(c.env.DB, Number(c.req.param('id')));
  if (!run) return c.json({ error: 'NOT_FOUND', message: 'Run not found.' }, 404);
  c.header('Cache-Control', 'no-store');
  return c.json({ run: runView(run), receipts: await runReceipts(c.env, new URL(c.req.url).origin, run) });
});

adminRoutes.get('/admin/print', async (c) => {
  const run = await getRun(c.env.DB, Number(c.req.query('run')) || 0);
  if (!run) return c.redirect('/admin', 302);
  return c.html(
    page({
      title: `Print receipts — ${run.name}`,
      noindex: true,
      bodyClass: 'admin',
      body: html`<div id="print-root"><p class="muted center">Loading…</p></div>
${jsonData('print-config', { run_id: run.id })}`,
      modules: ['/print-orders.js'],
      manifest: true,
    }),
  );
});

/** Print-dialog version: ?ids=1,2,3 (all when left out), ?w=58, ?notes=1 to include the owner's private notes. */
adminRoutes.get('/admin/runs/:id/receipts', async (c) => {
  const run = await getRun(c.env.DB, Number(c.req.param('id')));
  if (!run) return c.notFound();
  const idsRaw = c.req.query('ids');
  const ids = idsRaw === undefined ? null : new Set(idsRaw.split(',').map(Number));
  const list = (await runReceipts(c.env, new URL(c.req.url).origin, run)).filter((x) => !ids || ids.has(x.receipt.order_id));
  const notes = c.req.query('notes') === '1';
  return c.html(
    page({
      title: `Receipts — ${run.name}`,
      noindex: true,
      bodyClass: `print receipt${c.req.query('w') === '58' ? ' w58' : ''}`,
      scripts: ['/print.js'],
      body: html`<div class="noprint label-bar"><a href="/admin/print?run=${run.id}">← Back</a> <strong>${list.length} receipts</strong> <button class="btn" id="print-btn">Print</button></div>
${list.map((x) => ticketHtml(x.receipt, notes ? x.admin_note : ''))}`,
    }),
  );
});

adminRoutes.get('/admin/runs/:id/labels', async (c) => {
  const runId = Number(c.req.param('id'));
  const run = await getRun(c.env.DB, runId);
  if (!run) return c.notFound();
  const { orders, items } = await runOrdersAndItems(c.env.DB, runId);
  const slots = await getSlots(c.env.DB, runId);
  const slotLabel = new Map(slots.map((s) => [s.id, s.label]));
  const slotOrder = new Map(slots.map((s, i) => [s.id, i]));
  const byOrder = new Map<number, OrderItem[]>();
  for (const i of items) byOrder.set(i.order_id, [...(byOrder.get(i.order_id) ?? []), i]);
  const slotFilter = c.req.query('slot') ? Number(c.req.query('slot')) : null;
  const walkIn = new Set(slots.filter((s) => s.kind === 'WALK_IN').map((s) => s.id));
  const active = orders
    .filter((o) => o.order_status !== 'CANCELLED' && !walkIn.has(o.slot_id) && (slotFilter === null || o.slot_id === slotFilter))
    .sort((a, b) => (slotOrder.get(a.slot_id) ?? 0) - (slotOrder.get(b.slot_id) ?? 0) || a.id - b.id);
  const labels = active.flatMap((o) =>
    Array.from({ length: o.bag_count }, (_, b) => ({ o, bag: o.bag_count > 1 ? ` / ${String.fromCharCode(65 + b)}` : '' })),
  );
  return c.html(
    page({
      title: `Labels — ${run.name}`,
      noindex: true,
      bodyClass: 'print labels',
      scripts: ['/print.js'],
      body: html`<div class="noprint label-bar"><a href="/admin">← Dashboard</a> <strong>${labels.length} labels</strong> <button class="btn" id="print-btn">Print</button></div>
<div class="label-grid">
${labels.map(
  ({ o, bag }) => html`<div class="bag-label">
  <div class="row between"><strong class="code">${o.pickup_code}${bag}</strong><span class="tag">${payTag(o)}</span></div>
  <div><strong class="big">${o.customer_name}</strong> · ${slotLabel.get(o.slot_id) ?? ''}</div>
  ${o.collector_type !== 'SELF' ? html`<div>Collector: ${o.collector_name ?? ''}</div>` : ''}
  ${itemsHtml(byOrder.get(o.id) ?? [])}
  ${o.customer_note ? html`<div>“${o.customer_note}”</div>` : ''}
  <div class="small">Ref ${o.order_no}</div>
</div>`,
)}
</div>
${labels.length === 0 ? html`<p class="center">No active orders.</p>` : raw('')}`,
    }),
  );
});

