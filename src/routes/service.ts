import { Hono, type Context } from 'hono';
import { html } from 'hono/html';
import { z } from 'zod';
import type { AppEnv } from '../env';
import { customerByPhone, listCustomers } from '../db/customers';
import { confirmNotes, loadBatches, loadProgress, readyIfPacked, recordMade, setPacked } from '../db/kitchen';
import { loadMenu } from '../db/menu';
import { addGift, mergeOrders } from '../db/orders';
import { getRun, getSlots, runOrdersAndItems } from '../db/runs';
import { loadSettings, saveSettings } from '../db/settings';
import { displayPhone, normalizePhone } from '../domain/phone';
import { formatBnd } from '../domain/pricing';
import { VARIANT_LABEL, clashingNames, makeParts, needsNoteCheck, planTotals, progressKey, type Batch } from '../domain/production';
import { DomainError, type Order, type OrderItem, type Run } from '../domain/types';
import { formatDateTime, formatEventDate, jsonData, page } from '../views/layout';
import { orderDetail } from './admin';
import { requireAdmin, staffName } from './auth';
import { errorResponse, imageResponse, readProof, runView } from './public';
import { parseJson } from './schemas';

/** Run-day tools: kitchen screen, packing, pickup checklist, their paper versions, regulars and settings. */
export const serviceRoutes = new Hono<AppEnv>();
serviceRoutes.use('/admin/*', requireAdmin);
serviceRoutes.use('/api/admin/*', requireAdmin);

const id = (c: Context) => Number(c.req.param('id'));

// ---------- Live data for the three run-day screens ----------
async function serviceData(db: D1Database, run: Run) {
  const [{ orders, items }, allSlots, batches, progress, { menu, modifiers }] = await Promise.all([
    runOrdersAndItems(db, run.id),
    getSlots(db, run.id),
    loadBatches(db, run.id),
    loadProgress(db, run.id),
    loadMenu(db),
  ]);
  const slots = allSlots.filter((s) => s.kind !== 'WALK_IN');
  const pos = new Map(slots.map((s, i) => [s.id, i]));
  const modLabel = new Map(modifiers.map((m) => [m.code, m.label]));
  const byOrder = new Map<number, OrderItem[]>();
  for (const i of items) byOrder.set(i.order_id, [...(byOrder.get(i.order_id) ?? []), i]);
  const mine = orders.filter((o) => o.order_status !== 'CANCELLED' && pos.has(o.slot_id));
  const clash = clashingNames(mine);
  const open = (o: Order) => o.order_status !== 'COLLECTED';
  const name = (o: Order) => o.customer_name.toLowerCase();
  return {
    slots: slots.map((s) => ({ id: s.id, label: s.label })),
    /** What each option means, by its label. */
    hints: Object.fromEntries(modifiers.filter((m) => m.hint).map((m) => [m.label, m.hint!])),
    batches,
    totals: planTotals(orders, items, menu),
    // Same order as the paper checklist: pickup time, then name.
    orders: mine
      .sort((a, b) => pos.get(a.slot_id)! - pos.get(b.slot_id)! || name(a).localeCompare(name(b)) || a.id - b.id)
      .map((o) => {
        const its = byOrder.get(o.id) ?? [];
        const parts = its.flatMap((i) => makeParts(i).map((p) => ({ qty: p.qty, made: progress.get(progressKey(i.id, p.part)) ?? 0 })));
        return {
          id: o.id,
          code: o.pickup_code,
          order_no: o.order_no,
          name: o.customer_name,
          phone: displayPhone(o.customer_phone),
          collector: o.collector_type === 'SELF' ? null : o.collector_name || (o.collector_type === 'DRIVER' ? 'Driver' : 'Friend'),
          slot_id: o.slot_id,
          status: o.order_status,
          payment_status: o.payment_status,
          payment_method: o.payment_method,
          paid_method: o.paid_method,
          total_cents: o.total_cents,
          bags: o.bag_count,
          note: o.customer_note,
          admin_note: o.admin_note,
          clash: clash.has(o.id),
          /** Codes of this person's other open orders: hand everything over together. */
          also: o.customer_phone && open(o) ? mine.filter((x) => x.id !== o.id && open(x) && x.customer_phone === o.customer_phone).map((x) => x.pickup_code) : [],
          check: o.order_status === 'PLACED' && its.some((i) => needsNoteCheck(o, i)),
          mains: parts.reduce((n, p) => n + p.qty, 0),
          made: parts.reduce((n, p) => n + Math.min(p.made, p.qty), 0),
          items: its.map((i) => ({
            id: i.id,
            qty: i.quantity,
            name: i.item_name,
            mods: i.modifiers_label,
            comment: i.comment,
            gift: !!i.gift_reason,
            packed: !!i.packed_at,
            split: i.kitchen_plan_json ? makeParts(i).map((p) => `${p.qty} ${VARIANT_LABEL[p.variant]}${[...p.modifiers.map((m) => modLabel.get(m) ?? m), p.note].filter(Boolean).map((x) => ` · ${x}`).join('')}`) : null,
          })),
        };
      }),
  };
}

serviceRoutes.get('/api/admin/runs/:id/service', async (c) => {
  const run = await getRun(c.env.DB, id(c));
  if (!run) return c.json({ error: 'NOT_FOUND', message: 'Run not found.' }, 404);
  return c.json({ run: runView(run), ...(await serviceData(c.env.DB, run)) });
});

serviceRoutes.get('/admin/service', async (c) => {
  const run = await getRun(c.env.DB, Number(c.req.query('run')) || 0);
  if (!run) return c.redirect('/admin', 302);
  return c.html(
    page({
      title: `Run day — ${run.name}`,
      noindex: true,
      bodyClass: 'service',
      manifest: true,
      body: html`<div id="service-root"><p class="center">Loading…</p></div>
${jsonData('service-config', { run_id: run.id })}`,
      modules: ['/service.js'],
    }),
  );
});

serviceRoutes.post('/api/admin/runs/:id/kitchen', async (c) => {
  try {
    const b = await parseJson(c, z.object({ slot_id: z.number().int(), key: z.string().min(1).max(600), delta: z.number().int() }));
    const recorded = await recordMade(c.env.DB, id(c), b.slot_id, b.key, b.delta);
    return c.json({ recorded, batches: await loadBatches(c.env.DB, id(c)) });
  } catch (e) {
    return errorResponse(c, e);
  }
});

const planPart = z.object({
  variant: z.enum(['CLASSIC', 'MEATY', 'RICE']),
  qty: z.number().int().min(1).max(500),
  modifiers: z.array(z.string().max(40)).max(10),
  note: z.string().trim().max(80).optional(),
});

serviceRoutes.post('/api/admin/orders/:id/notes', async (c) => {
  try {
    const b = await parseJson(
      c,
      z.object({ plans: z.array(z.object({ item_id: z.number().int(), parts: z.array(planPart).min(1).max(20) })).max(30).default([]) }),
    );
    await confirmNotes(c.env.DB, id(c), b.plans, staffName(c));
    return c.json(await orderDetail(c.env, new URL(c.req.url).origin, id(c)));
  } catch (e) {
    return errorResponse(c, e);
  }
});

serviceRoutes.post('/api/admin/orders/:id/packed', async (c) => {
  try {
    const b = await parseJson(c, z.object({ item_id: z.number().int(), packed: z.boolean() }));
    await setPacked(c.env.DB, id(c), b.item_id, b.packed);
    return c.json({ ok: true });
  } catch (e) {
    return errorResponse(c, e);
  }
});

serviceRoutes.post('/api/admin/orders/:id/ready', async (c) => {
  try {
    await readyIfPacked(c.env.DB, id(c), staffName(c));
    return c.json({ ok: true });
  } catch (e) {
    return errorResponse(c, e);
  }
});

serviceRoutes.post('/api/admin/orders/:id/gift', async (c) => {
  try {
    const b = await parseJson(c, z.object({ item_code: z.string().max(40), reason: z.enum(['COMPLIMENTARY', 'LOYALTY']) }));
    await addGift(c.env.DB, id(c), b.item_code, b.reason, staffName(c));
    return c.json(await orderDetail(c.env, new URL(c.req.url).origin, id(c)));
  } catch (e) {
    return errorResponse(c, e);
  }
});

serviceRoutes.post('/api/admin/orders/:id/merge', async (c) => {
  try {
    const b = await parseJson(c, z.object({ other_id: z.number().int() }));
    await mergeOrders(c.env.DB, id(c), b.other_id, staffName(c));
    return c.json(await orderDetail(c.env, new URL(c.req.url).origin, id(c)));
  } catch (e) {
    return errorResponse(c, e);
  }
});

// ---------- Regulars + settings ----------
serviceRoutes.get('/api/admin/customers', async (c) => {
  const { loyalty } = await loadSettings(c.env.DB);
  const customers = await listCustomers(c.env.DB, loyalty);
  return c.json({ loyalty, customers: customers.map((x) => ({ ...x, phone_display: displayPhone(x.phone) })) });
});

serviceRoutes.get('/api/admin/customers/lookup', async (c) => {
  const phone = normalizePhone(c.req.query('phone') ?? '');
  const { loyalty } = await loadSettings(c.env.DB);
  return c.json({ loyalty, customer: phone ? await customerByPhone(c.env.DB, phone, loyalty) : null });
});

const settingsView = async (db: D1Database) => ({
  settings: await loadSettings(db),
  entrance_photo: !!(await db.prepare("SELECT 1 FROM site_images WHERE key = 'entrance'").first()),
});

serviceRoutes.get('/api/admin/settings', async (c) => c.json(await settingsView(c.env.DB)));

serviceRoutes.patch('/api/admin/settings', async (c) => {
  try {
    const b = await parseJson(
      c,
      z.object({
        loyalty: z.object({ enabled: z.boolean(), runs: z.number().int().min(1).max(20), head_start: z.number().int().min(0).max(5) }).optional(),
        directions: z.string().trim().max(300).optional(),
        prep_list: z.string().trim().max(5000).optional(),
      }),
    );
    await saveSettings(c.env.DB, b);
    return c.json(await settingsView(c.env.DB));
  } catch (e) {
    return errorResponse(c, e);
  }
});

serviceRoutes.put('/api/admin/entrance-photo', async (c) => {
  try {
    const { bytes, type } = await readProof(c);
    await c.env.DB.prepare(
      `INSERT INTO site_images (key, content_type, byte_size, data, updated_at) VALUES ('entrance', ?1, ?2, ?3, ?4)
       ON CONFLICT(key) DO UPDATE SET content_type = excluded.content_type, byte_size = excluded.byte_size, data = excluded.data, updated_at = excluded.updated_at`,
    )
      .bind(type, bytes.byteLength, bytes, new Date().toISOString())
      .run();
    return c.json(await settingsView(c.env.DB));
  } catch (e) {
    return errorResponse(c, e);
  }
});

serviceRoutes.delete('/api/admin/entrance-photo', async (c) => {
  await c.env.DB.prepare("DELETE FROM site_images WHERE key = 'entrance'").run();
  return c.json(await settingsView(c.env.DB));
});

serviceRoutes.get('/admin/entrance-photo', async (c) =>
  imageResponse(await c.env.DB.prepare("SELECT content_type, data FROM site_images WHERE key = 'entrance'").first()),
);

// ---------- Paper ----------
const printedAt = () => formatDateTime(new Date().toISOString());
const box = html`<span class="tick"></span>`;

function printBar(back: string, info: string, extra: unknown = '') {
  return html`<div class="noprint label-bar"><a href="${back}">← Back</a> <strong>${info}</strong> ${extra} <button class="btn" id="print-btn">Print</button></div>`;
}

type ServiceOrder = Awaited<ReturnType<typeof serviceData>>['orders'][number];

function payCell(o: ServiceOrder) {
  if (o.payment_status === 'PAID') return html`<strong>PAID</strong>`;
  if (o.payment_status === 'PROOF_RECEIVED') return html`<strong class="due">CHECK TRANSFER</strong><br>${formatBnd(o.total_cents)}`;
  return html`<strong class="due">DUE ${formatBnd(o.total_cents)}</strong><br>${o.payment_method === 'CASH' ? 'cash' : 'transfer'}`;
}

const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;
/** Staff's confirmed split if there is one (5 Classic → 4 + 1 No Pickles), else the line as ordered with its note. */
const itemLine = (i: ServiceOrder['items'][number]) => `${i.qty}× ${i.name}${i.mods ? ` (${i.mods})` : ''}${i.gift ? ' FREE' : ''}${i.split ? `: ${i.split.join(', ')}` : i.comment ? ` “${i.comment}”` : ''}`;

/** The pickup table's paper: one line per bag to hand over, to tick with a pen. ?slot= one time only, ?items=1 adds the food. */
serviceRoutes.get('/admin/runs/:id/checklist', async (c) => {
  const run = await getRun(c.env.DB, id(c));
  if (!run) return c.notFound();
  const data = await serviceData(c.env.DB, run);
  const only = Number(c.req.query('slot')) || null;
  const withItems = c.req.query('items') === '1';
  const q = (o: { slot?: number | null; items?: boolean }) => {
    const s = 'slot' in o ? o.slot : only;
    const i = 'items' in o ? o.items : withItems;
    return `/admin/runs/${run.id}/checklist?${s ? `slot=${s}&` : ''}${i ? 'items=1' : ''}`;
  };
  const groups = data.slots.filter((s) => !only || s.id === only).map((s) => ({ ...s, orders: data.orders.filter((o) => o.slot_id === s.id) })).filter((g) => g.orders.length);
  const all = groups.flatMap((g) => g.orders);
  const due = (list: ServiceOrder[]) => list.filter((o) => o.payment_status !== 'PAID').reduce((n, o) => n + o.total_cents, 0);
  const sum = (list: ServiceOrder[]) => html`${plural(list.length, 'order')} · ${plural(list.reduce((n, o) => n + o.bags, 0), 'bag')}${due(list) ? html` · <strong>still to pay ${formatBnd(due(list))}</strong>` : ' · all paid'}`;
  return c.html(
    page({
      title: `Pickup checklist — ${run.name}`,
      noindex: true,
      bodyClass: 'print paper',
      scripts: ['/print.js'],
      body: html`${printBar(
        `/admin/service?run=${run.id}&view=checklist`,
        plural(all.length, 'order'),
        html`${[null, ...data.slots].map((s) => html`<a class="chip ${(s?.id ?? null) === only ? 'on' : ''}" href="${q({ slot: s?.id ?? null })}">${s?.label ?? 'All times'}</a>`)}
<a class="chip ${withItems ? 'on' : ''}" href="${q({ items: !withItems })}">Show food</a>`,
      )}
<table class="cl">
<thead>
<tr class="cl-title"><th colspan="7"><div class="row between"><span>PICKUP · ${run.name} · ${formatEventDate(run.event_date)}</span><small>Printed ${printedAt()}</small></div></th></tr>
<tr><th>Code</th><th>Name</th><th>Bags</th><th>To pay</th><th>Paid now by</th><th>Collected</th><th>Notes</th></tr>
</thead>
${groups.map(
  (g) => html`<tbody>
<tr class="cl-slot"><td colspan="7">${g.label} <small>${sum(g.orders)}</small></td></tr>
${g.orders.map(
  (o) => html`<tr class="${o.status === 'COLLECTED' ? 'gone' : ''}">
<td class="cl-code">${o.code}</td>
<td class="cl-name"><strong>${o.name}</strong>${o.collector ? html`<br>Collected by: ${o.collector}` : ''}${o.clash ? html`<br><b class="flag">TWO PEOPLE, SAME NAME: ask for code</b>` : ''}${
    o.also.length ? html`<br><b class="flag">Also has ${o.also.join(', ')}: give together</b>` : ''
  }${withItems ? html`<div class="cl-items">${o.items.map((i) => html`<div>${itemLine(i)}</div>`)}</div>` : ''}</td>
<td class="cl-n">${o.bags}</td>
<td>${payCell(o)}</td>
<td class="cl-pay">${o.payment_status === 'PAID' ? '—' : html`${box} Cash<br>${box} Transfer`}</td>
<td class="cl-n">${o.status === 'COLLECTED' ? '✓' : box}</td>
<td class="cl-write">${o.admin_note ?? ''}</td>
</tr>`,
)}
</tbody>`,
)}
${only
  ? ''
  : html`<tbody>
<tr class="cl-slot"><td colspan="7">Walk-ins <small>write here only if the till is not working, then key them in later</small></td></tr>
${Array.from({ length: 6 }, () => html`<tr class="blank"><td></td><td></td><td></td><td>B$</td><td class="cl-pay">${box} Cash<br>${box} Transfer</td><td class="cl-n">${box}</td><td></td></tr>`)}
</tbody>`}
</table>
${all.length === 0 ? html`<p class="center">No orders yet.</p>` : ''}`,
    }),
  );
});

const batchTitle = (b: Batch) => `${VARIANT_LABEL[b.variant]}${b.options.length ? ` · ${b.options.join(' · ')}` : ''}${b.note ? ` · “${b.note}”` : ''}`;

/** The kitchen's paper: what to make for each pickup time, same batches as the kitchen screen. */
serviceRoutes.get('/admin/runs/:id/kitchen', async (c) => {
  const run = await getRun(c.env.DB, id(c));
  if (!run) return c.notFound();
  const { slots, batches, totals, orders, hints } = await serviceData(c.env.DB, run);
  const used = Object.entries(hints).filter(([label]) => batches.some((b) => b.options.includes(label)));
  const groups = slots.map((s) => ({ ...s, batches: batches.filter((b) => b.slot_id === s.id), orders: orders.filter((o) => o.slot_id === s.id && o.status === 'PLACED') })).filter((g) => g.orders.length);
  return c.html(
    page({
      title: `Kitchen sheet — ${run.name}`,
      noindex: true,
      bodyClass: 'print paper',
      scripts: ['/print.js'],
      body: html`${printBar(`/admin/service?run=${run.id}&view=kitchen`, 'Kitchen sheet')}
<table class="cl kitchen-sheet">
<thead>
<tr class="cl-title"><th colspan="4"><div class="row between"><span>KITCHEN · ${run.name} · ${formatEventDate(run.event_date)}</span><small>Printed ${printedAt()}</small></div></th></tr>
<tr><th colspan="4" class="cl-sum">Whole run: ${totals.mains} wraps + bowls · ${totals.chicken_portions} chicken portions · ${totals.banjir_mains} Sauce Banjir · ${totals.stickers} stickers</th></tr>
${used.length ? html`<tr><th colspan="4" class="cl-key">${used.map(([label, hint]) => html`<div><b>${label}</b> = ${hint}</div>`)}</th></tr>` : ''}
</thead>
${groups.map((g) => {
  const other = new Map<string, number>();
  for (const o of g.orders) for (const i of o.items) if (!/Shawarma/i.test(i.name)) other.set(i.name, (other.get(i.name) ?? 0) + i.qty);
  return html`<tbody>
<tr class="cl-slot"><td colspan="4">${g.label} <small>${g.batches.reduce((n, b) => n + b.qty, 0)} to make</small></td></tr>
${g.batches.map(
  (b) => html`<tr class="${b.custom ? 'custom' : ''}">
<td class="cl-n">${box}</td>
<td class="cl-code">${b.qty}</td>
<td class="cl-name"><strong>${batchTitle(b)}</strong>${b.check ? html`<br><b class="flag">CHECK FIRST: “${b.check}”</b>` : ''}</td>
<td class="cl-for">${b.orders.map((o) => `${o.code}${b.orders.length > 1 || o.qty > 1 ? ` ×${o.qty}` : ''}`).join(', ')}</td>
</tr>`,
)}
${other.size ? html`<tr><td class="cl-n">${box}</td><td colspan="3">Also pack: ${[...other].map(([n, q]) => `${q}× ${n}`).join(', ')}</td></tr>` : ''}
</tbody>`;
})}
</table>
${groups.length === 0 ? html`<p class="center">Nothing waiting to be made.</p>` : ''}`,
    }),
  );
});

/** One sticker per wrap, bowl and garlic tub. Classic is white, Meaty is black, heat is written out. */
serviceRoutes.get('/admin/runs/:id/stickers', async (c) => {
  const run = await getRun(c.env.DB, id(c));
  if (!run) return c.notFound();
  const { orders, items } = await runOrdersAndItems(c.env.DB, run.id);
  const { modifiers } = await loadMenu(c.env.DB);
  const slots = (await getSlots(c.env.DB, run.id)).filter((s) => s.kind !== 'WALK_IN');
  const pos = new Map(slots.map((s, i) => [s.id, i]));
  const only = Number(c.req.query('slot')) || null;
  const label = new Map(modifiers.map((m) => [m.code, m.label]));
  const heat = new Set(modifiers.filter((m) => m.exclusive_group).map((m) => m.code));
  const list = orders
    .filter((o) => (o.order_status === 'PLACED' || o.order_status === 'READY') && pos.has(o.slot_id) && (!only || o.slot_id === only))
    .sort((a, b) => pos.get(a.slot_id)! - pos.get(b.slot_id)! || a.customer_name.localeCompare(b.customer_name) || a.id - b.id);
  const stickers = list.flatMap((o) =>
    items
      .filter((i) => i.order_id === o.id)
      .flatMap((i) => {
        const unread = needsNoteCheck(o, i);
        const parts = makeParts(i).flatMap((p) =>
          Array.from({ length: p.qty }, () => ({
            o,
            kind: VARIANT_LABEL[p.variant],
            heat: p.modifiers.filter((m) => heat.has(m)).map((m) => label.get(m) ?? m).join(' '),
            other: [...p.modifiers.filter((m) => !heat.has(m)).map((m) => label.get(m) ?? m), p.note, unread ? 'CHECK NOTE' : ''].filter(Boolean).join(', '),
          })),
        );
        const tubs = i.item_code === 'GARLIC_SAUCE_TUB' ? Array.from({ length: i.quantity }, () => ({ o, kind: 'GARLIC', heat: '', other: '' })) : [];
        return [...parts, ...tubs];
      }),
  );
  return c.html(
    page({
      title: `Stickers — ${run.name}`,
      noindex: true,
      bodyClass: 'print stickers',
      scripts: ['/print.js'],
      body: html`${printBar(
        '/admin',
        `${stickers.length} stickers`,
        html`${[null, ...slots].map((s) => html`<a class="chip ${(s?.id ?? null) === only ? 'on' : ''}" href="/admin/runs/${run.id}/stickers${s ? `?slot=${s.id}` : ''}">${s?.label ?? 'All times'}</a>`)}`,
      )}
<div class="sticker-grid">${stickers.map(
        (s) => html`<div class="sticker k-${s.kind === 'MEATY' ? 'meaty' : 'plain'}"><div class="kind">${s.kind}</div>${s.heat ? html`<div class="heat">${s.heat.toUpperCase()}</div>` : ''}<div class="who"><b>${s.o.pickup_code}</b> ${s.o.customer_name}</div>${
          s.other ? html`<div class="opt">${s.other}</div>` : ''
        }</div>`,
      )}</div>`,
    }),
  );
});

serviceRoutes.get('/admin/prep-list', async (c) => {
  const { prep_list } = await loadSettings(c.env.DB);
  const run = await getRun(c.env.DB, Number(c.req.query('run')) || 0);
  const lines = prep_list.split('\n').map((l) => l.trim()).filter(Boolean);
  return c.html(
    page({
      title: 'Prep checklist',
      noindex: true,
      bodyClass: 'print paper',
      scripts: ['/print.js'],
      body: html`${printBar('/admin', 'Prep checklist (edit it in Dashboard → Settings)')}
<div class="prep"><h1>PREP${run ? html` · ${run.name} · ${formatEventDate(run.event_date)}` : ''}</h1>
<div class="prep-cols">${lines.map((l) => (l.startsWith('#') ? html`<h2>${l.replace(/^#+\s*/, '')}</h2>` : html`<div class="prep-line">${box} <span>${l}</span></div>`))}</div></div>`,
    }),
  );
});
