import { Hono, type Context } from 'hono';
import { html, raw } from 'hono/html';
import type { AppEnv, Env } from '../env';
import { loadMenu } from '../db/menu';
import { addPaymentProof, createOrder, getOrderByToken, getOrderItems, pickupReleased } from '../db/orders';
import { customerByPhone } from '../db/customers';
import { getSlots, getStorefrontRun, runAvailability, wrapsLeft } from '../db/runs';
import { loadSettings } from '../db/settings';
import { customerToBusinessText, waLink } from '../domain/messages';
import { CUT_MESSAGE, CUT_PATTERNS, NO_CUT_PATTERN } from '../domain/notes';
import { normalizePhone, displayPhone } from '../domain/phone';
import { formatBnd } from '../domain/pricing';
import { DomainError, type Modifier, type Order, type Run, type Slot } from '../domain/types';
import { CAT_LOGO, formatDateTime, formatEventDate, jsonData, page } from '../views/layout';
import { orderBodySchema, zodMessage } from './schemas';

export const MAX_PROOF_BYTES = 1_900_000; // D1 max value size is 2 MB
const TOKEN_RE = /^[A-Za-z0-9_-]{20,40}$/;
/** Fixed messages for the no-JS upload form (never reflect URL text onto the page). */
const UPLOAD_ERRORS: Record<string, string> = {
  TOO_LARGE: 'That image is too large. Please upload a screenshot under 2 MB.',
  BAD_TYPE: 'Please upload a JPG, PNG or WebP screenshot.',
  NO_FILE: 'Please choose a screenshot to upload.',
  TOO_MANY_PROOFS: 'Too many uploads for this order. Please send the screenshot to us on WhatsApp.',
  FAILED: 'Upload failed. Please try again or send it to us on WhatsApp.',
};

export const publicRoutes = new Hono<AppEnv>();

export function sniffImageType(bytes: Uint8Array): string | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'image/png';
  if (
    bytes.length >= 12 &&
    String.fromCharCode(...bytes.slice(0, 4)) === 'RIFF' &&
    String.fromCharCode(...bytes.slice(8, 12)) === 'WEBP'
  )
    return 'image/webp';
  return null;
}

export function slotView(slot: Slot) {
  return {
    id: slot.id,
    label: slot.label,
    left: Math.max(slot.capacity_wraps - slot.booked_wraps, 0),
    active: !!slot.is_active,
    kind: slot.kind ?? 'PICKUP',
  };
}

export function runView(run: Run, now = new Date()) {
  return {
    id: run.id,
    name: run.name,
    event_date: run.event_date,
    event_date_label: formatEventDate(run.event_date),
    status: run.status,
    capacity: run.capacity_wraps,
    booked: run.booked_wraps,
    left: wrapsLeft(run),
    chicken: { capacity: run.capacity_portions, booked: run.booked_portions, left: run.capacity_portions === null ? null : Math.max(run.capacity_portions - run.booked_portions, 0) },
    opens_at: run.orders_open_at,
    opens_at_label: formatDateTime(run.orders_open_at),
    closes_at: run.orders_close_at,
    closes_at_label: formatDateTime(run.orders_close_at),
    availability: runAvailability(run, now).state,
  };
}

export const modifierView = (m: Modifier) => ({ code: m.code, label: m.label, price_delta_cents: m.price_delta_cents, group: m.exclusive_group, hint: m.hint ?? null, party_ok: !!m.party_ok });

async function storefrontData(env: Env) {
  const run = await getStorefrontRun(env.DB);
  const { menu, modifiers } = await loadMenu(env.DB);
  const slots = run ? (await getSlots(env.DB, run.id)).filter((s) => s.is_active && s.kind !== 'WALK_IN').map(slotView) : [];
  return {
    run: run ? { ...runView(run), chicken: undefined } : null,
    slots,
    menu: menu.filter((m) => m.is_available || !m.is_retired).map((m) => ({
      code: m.code,
      name: m.name,
      category: m.category,
      description: m.description,
      price_cents: m.price_cents,
      wrap_units: m.wrap_units,
      allow_modifiers: !!m.allow_modifiers,
      available: !!m.is_available,
    })),
    modifiers: modifiers
      .filter((m) => m.is_available)
      .map(modifierView),
  };
}

export function publicConfig(env: Env) {
  return {
    business_whatsapp: (env.BUSINESS_WHATSAPP ?? '').replace(/\D/g, ''),
    instagram: env.INSTAGRAM_HANDLE ?? 'shawarma.bn',
    pickup_area: env.PICKUP_AREA_TEXT ?? 'Rimba, Bandar Seri Begawan',
  };
}

export function errorResponse(c: Context, e: unknown) {
  if (e instanceof DomainError) return c.json({ error: e.code, message: e.message }, e.status);
  console.error('Unhandled error', e);
  return c.json({ error: 'SERVER_ERROR', message: 'Something went wrong. Please try again or message us on WhatsApp.' }, 500);
}

// ---------- Shop page ----------
publicRoutes.get('/', async (c) => {
  const data = await storefrontData(c.env);
  const config = publicConfig(c.env);
  return c.html(
    page({
      title: 'Wrapped — Order Shawarma | @shawarma.bn',
      ogImage: `${new URL(c.req.url).origin}/menu/share.jpg`,
      body: html`<div id="app" class="shop">
  <header class="brand-bar">
    ${CAT_LOGO}
    <div><div class="brand-name">Wrapped</div><div class="brand-tag">Shawarma, Rice Bowls &amp; Mischief.</div></div>
  </header>
  <noscript><p class="notice">Please enable JavaScript to order, or message us on WhatsApp.</p></noscript>
  <div id="shop-root"></div>
</div>
${jsonData('shop-data', { mode: 'shop', ...data, config, submit_url: '/api/public/orders', cut: { patterns: CUT_PATTERNS, except: NO_CUT_PATTERN, message: CUT_MESSAGE } })}`,
      scripts: ['/shop.js'],
    }),
  );
});

publicRoutes.get('/api/public/storefront', async (c) => {
  c.header('Cache-Control', 'no-store');
  return c.json({ ...(await storefrontData(c.env)), config: publicConfig(c.env) });
});

// ---------- Place order ----------
publicRoutes.post('/api/public/orders', async (c) => {
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    return c.json({ error: 'BAD_JSON', message: 'Invalid request.' }, 400);
  }
  const parsed = orderBodySchema.safeParse(body);
  if (!parsed.success) return c.json({ error: 'VALIDATION', message: zodMessage(parsed.error) }, 400);
  const b = parsed.data;
  if (b.website) return c.json({ error: 'VALIDATION', message: 'Invalid request.' }, 400);

  const phone = normalizePhone(b.customer_phone);
  if (!phone) return c.json({ error: 'BAD_PHONE', message: 'Please enter a valid WhatsApp number (e.g. 812 3456).' }, 400);
  let collectorPhone: string | null = null;
  if (b.collector_type !== 'SELF') {
    if (!b.collector_name) return c.json({ error: 'COLLECTOR', message: "Please enter the collector's name." }, 400);
    collectorPhone = normalizePhone(b.collector_phone);
    if (!collectorPhone) return c.json({ error: 'COLLECTOR', message: "Please enter the collector's phone number." }, 400);
  }

  try {
    const { order, duplicate } = await createOrder(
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
      },
      { source: 'WEB' },
    );
    return c.json({ order_no: order.order_no, url: `/o/${order.public_token}?new=1`, duplicate }, duplicate ? 200 : 201);
  } catch (e) {
    return errorResponse(c, e);
  }
});

// ---------- Customer order page ----------
function paymentLabel(o: Order): { text: string; tone: string } {
  if (o.order_status === 'CANCELLED') return { text: 'Cancelled', tone: 'muted' };
  if (o.payment_status === 'PAID') return { text: 'Paid ✓', tone: 'ok' };
  if (o.payment_status === 'REFUNDED') return { text: 'Refunded', tone: 'muted' };
  if (o.payment_status === 'PROOF_RECEIVED') return { text: 'Checking your payment', tone: 'warn' };
  if (o.payment_method === 'CASH') return { text: 'Cash on pickup', tone: 'info' };
  return { text: 'Awaiting bank transfer', tone: 'alert' };
}

function orderStatusLabel(o: Order): string {
  return { PLACED: 'Order placed', READY: 'Ready for pickup 🌯', COLLECTED: 'Collected — thank you!', CANCELLED: 'Cancelled' }[o.order_status];
}

/** Where the order is now, like the live tracking of the big chains. The page reloads by itself when it changes. */
function progress(o: Order) {
  const steps = [
    ['Saved', true],
    ...(o.payment_method === 'BANK_TRANSFER' || o.paid_method === 'BANK_TRANSFER' ? [o.payment_status === 'PAID' ? ['Paid', true] : [o.payment_status === 'PROOF_RECEIVED' ? 'Checking payment' : 'To pay', false]] : []),
    o.order_status === 'PLACED' ? ['Getting ready', false] : ['Ready', true],
    o.order_status === 'COLLECTED' ? ['Collected', true] : ['Collect', false],
  ] as [string, boolean][];
  const now = steps.findIndex(([, done]) => !done);
  return html`<ol class="track">${steps.map(([label, done], i) => html`<li class="${done ? 'done' : i === now ? 'now' : ''}">${label}</li>`)}</ol>`;
}

publicRoutes.get('/o/:token', async (c) => {
  const token = c.req.param('token');
  if (!TOKEN_RE.test(token)) return c.notFound();
  const order = await getOrderByToken(c.env.DB, token);
  if (!order) return c.notFound();
  if (order.merged_into) {
    // Staff combined this order with the same person's other one: open that.
    const kept = await c.env.DB.prepare('SELECT public_token FROM orders WHERE id = ?').bind(order.merged_into).first<{ public_token: string }>();
    if (kept) return c.redirect(`/o/${kept.public_token}`, 302);
  }
  const [items, slot, run, settings, photo] = await Promise.all([
    getOrderItems(c.env.DB, order.id),
    c.env.DB.prepare('SELECT label, kind FROM run_slots WHERE id = ?').bind(order.slot_id).first<{ label: string; kind: string }>(),
    c.env.DB.prepare('SELECT event_date, name FROM runs WHERE id = ?').bind(order.run_id).first<{ event_date: string; name: string }>(),
    loadSettings(c.env.DB),
    c.env.DB.prepare("SELECT updated_at FROM site_images WHERE key = 'entrance'").first<{ updated_at: string }>(),
  ]);
  const origin = new URL(c.req.url).origin;
  const orderUrl = `${origin}/o/${order.public_token}`;
  const cfg = publicConfig(c.env);
  const eventDateLabel = formatEventDate(run?.event_date ?? '');
  const walkIn = slot?.kind === 'WALK_IN';
  const released = pickupReleased(order) && !walkIn;
  const waToBusiness = cfg.business_whatsapp
    ? waLink(
        cfg.business_whatsapp,
        customerToBusinessText({ order, items, slotLabel: slot?.label ?? '', eventDateLabel, orderUrl, pickupCode: released ? order.pickup_code : null }),
      )
    : null;
  const pay = paymentLabel(order);
  const isNew = c.req.query('new') === '1';
  const uploadError = UPLOAD_ERRORS[c.req.query('upload_error') ?? ''] ?? null;
  const canUpload =
    (order.payment_status === 'UNPAID' || order.payment_status === 'PROOF_RECEIVED') && (order.order_status === 'PLACED' || order.order_status === 'READY');
  const needsTransfer = canUpload && order.payment_method === 'BANK_TRANSFER';
  const waiting = order.order_status === 'PLACED' || order.order_status === 'READY';
  // Stamps only on a settled order, so typing someone else's number at checkout reveals nothing.
  const regular =
    settings.loyalty.enabled && order.payment_status === 'PAID' && order.customer_phone ? await customerByPhone(c.env.DB, order.customer_phone, settings.loyalty) : null;

  const uploadForm = html`<div class="bank">${c.env.BANK_ACCOUNT_DETAILS ?? 'Message us on WhatsApp for our bank details.'}</div>
      <form id="proof-form" method="post" action="/o/${order.public_token}/proof" enctype="multipart/form-data">
        <label class="upload">
          <input type="file" name="file" accept="image/*" id="proof-input" required>
          <span>📎 ${order.payment_status === 'PROOF_RECEIVED' ? 'Upload a different screenshot' : 'Upload payment screenshot'}</span>
        </label>
        <img id="proof-preview" alt="" hidden>
        <button class="btn primary" type="submit" id="proof-submit">Send screenshot</button>
        <p class="error" id="proof-error" ${uploadError ? '' : raw('hidden')}>${uploadError ?? ''}</p>
      </form>`;

  c.header('Cache-Control', 'no-store');
  return c.html(
    page({
      title: released ? `Pickup code ${order.pickup_code} — Wrapped` : 'Your order — Wrapped',
      noindex: true,
      scripts: ['/order.js'],
      // WhatsApp shows this picture under the link. Same rule as the page: the house only once the pickup details are out.
      ogImage: released && waiting && photo ? `${orderUrl}/entrance` : `${origin}/brand/icon-512.png`,
      body: html`<div class="shop order-page">
  <header class="brand-bar"><a href="/" class="brand-link">${CAT_LOGO}<div><div class="brand-name">Wrapped</div><div class="brand-tag">@${cfg.instagram}</div></div></a></header>
  <main class="wrap">
    ${isNew && waiting
      ? html`<section class="card success" id="order-saved">
      <h2>✅ Order saved</h2>
      <p>${waToBusiness ? html`Now send it to us on WhatsApp${needsTransfer ? ', then pay below' : ''}.` : 'We have your order.'}</p>
      ${waToBusiness
        ? html`<a class="btn wa" id="wa-send" href="${waToBusiness}" target="_blank" rel="noopener noreferrer">Send my order on WhatsApp</a>
      <p class="muted small">The message is already written, just press Send. Forgot? No problem, we already have your order.</p>`
        : ''}
    </section>`
      : ''}

    ${released && waiting
      ? html`<section class="card pickup">
      <div class="muted small">Show this code when you collect</div>
      <div class="pickup-code">${order.pickup_code}</div>
      <p><strong>${order.customer_name}</strong> · ${eventDateLabel}, ${slot?.label ?? ''}</p>
      <p><strong>${c.env.PICKUP_LOCATION_TEXT ?? ''}</strong>${settings.directions ? html`<br>${settings.directions}` : ''}</p>
      ${photo ? html`<img class="entrance" src="/o/${order.public_token}/entrance?v=${encodeURIComponent(photo.updated_at)}" alt="The entrance to look for">` : ''}
      ${c.env.PICKUP_MAPS_URL ? html`<a class="btn ghost" href="${c.env.PICKUP_MAPS_URL}" target="_blank" rel="noopener noreferrer">📍 Open in Google Maps</a>` : ''}
      ${order.payment_method === 'CASH' && order.payment_status === 'UNPAID' ? html`<p class="notice">Please bring <strong>${formatBnd(order.total_cents)}</strong> in cash.</p>` : ''}
      <p class="muted small">Running late is okay. Please don’t come before your time: we make your food for it.</p>
    </section>`
      : ''}

    <section class="card">
      <div class="row between wrap-row"><h1 class="order-name">${order.customer_name}</h1>
      <span class="pill ${pay.tone}" id="pay-pill">${pay.text}</span></div>
      <p class="status-line"><strong>${walkIn && order.order_status === 'COLLECTED' ? 'Bought at the Wrapped counter — thank you!' : orderStatusLabel(order)}</strong></p>
      ${walkIn || order.order_status === 'CANCELLED' ? '' : progress(order)}
      <dl class="kv">
        ${walkIn
          ? html`<dt>Date</dt><dd>${formatDateTime(order.created_at)}</dd>`
          : html`<dt>Pickup</dt><dd>${eventDateLabel}, ${slot?.label ?? ''}</dd>`}
        ${order.collector_type !== 'SELF'
          ? html`<dt>Collector</dt><dd>${order.collector_name} (${order.collector_type === 'DRIVER' ? 'driver' : 'friend'})${
              order.collector_phone ? `, ${displayPhone(order.collector_phone)}` : ''
            }</dd>`
          : ''}
      </dl>
    </section>

    ${needsTransfer
      ? html`<section class="card pay">
      <h2>${order.payment_status === 'PROOF_RECEIVED' ? 'Payment screenshot received' : 'Pay by bank transfer'}</h2>
      ${order.payment_status === 'PROOF_RECEIVED'
        ? html`<p>Thanks! We're checking it. You'll get your pickup code here and on WhatsApp once it's verified. Uploaded the wrong one? Upload again below.</p>`
        : html`<p>Transfer <strong>${formatBnd(order.total_cents)}</strong> with your name, <strong>${order.customer_name}</strong>, as the reference.</p>`}
      ${uploadForm}
    </section>`
      : canUpload
        ? html`<details class="box" ${order.payment_status === 'PROOF_RECEIVED' || uploadError ? raw('open') : ''}>
      <summary>${order.payment_status === 'PROOF_RECEIVED' ? 'Screenshot received. We’re checking it' : 'Paying by transfer instead of cash?'}</summary>
      <p>Transfer <strong>${formatBnd(order.total_cents)}</strong>, then upload the screenshot here so we know it’s paid.</p>
      ${uploadForm}
    </details>`
        : ''}

    <section class="card">
      <h2>Your order</h2>
      <ul class="lines">
        ${items.map(
          (i) => html`<li><div><strong>${i.quantity}× ${i.item_name}</strong>${i.modifiers_label ? html`<div class="mods">${i.modifiers_label}</div>` : ''}${
            i.comment ? html`<div class="note">“${i.comment}”</div>` : ''
          }</div><div>${i.gift_reason ? 'Free 🎁' : formatBnd(i.line_total_cents)}</div></li>`,
        )}
      </ul>
      <div class="row between total"><span>Total</span><strong>${formatBnd(order.total_cents)}</strong></div>
      ${order.payment_status === 'PAID' && order.cash_tendered_cents != null
        ? html`<div class="row between"><span>Cash</span><span>${formatBnd(order.cash_tendered_cents)}</span></div>
      <div class="row between"><span>Change</span><span>${formatBnd(order.cash_tendered_cents - order.total_cents)}</span></div>`
        : ''}
      ${order.customer_note ? html`<p class="note">Note: ${order.customer_note}</p>` : ''}
    </section>

    ${regular?.card
      ? html`<section class="card" id="loyalty"><h2>${regular.rewards ? 'Your card is full! 🎁' : 'Your Wrapped card'}</h2>
      <div class="stamps">${Array.from({ length: regular.card.size }, (_, i) => {
        const last = i === regular.card!.size - 1;
        return html`<span class="stamp ${i < regular.card!.filled ? 'on' : ''}">${i < regular.card!.filled ? html`<img src="/brand/cat-wrap.png" alt="crossed off">` : last ? 'FREE' : String(i + 1)}</span>`;
      })}</div>
      <p>${regular.rewards
        ? html`<strong>Your next garlic tub is free.</strong> Tell us when you collect.`
        : html`<strong>${regular.to_next} more run${regular.to_next === 1 ? '' : 's'}</strong> and a garlic tub is on us.${waiting && regular.last_date !== run?.event_date ? (regular.to_next === 1 ? ' Collect this order and your card is full.' : ' Collect this order and we cross off the next one.') : ''}`}</p></section>`
      : ''}

    ${waToBusiness && !(isNew && waiting)
      ? html`<a class="btn ghost block" id="wa-optional" href="${waToBusiness}" target="_blank" rel="noopener noreferrer">Question? Message us on WhatsApp</a>`
      : ''}
    <p class="muted small center">Placed ${formatDateTime(order.created_at)}</p>
  </main>
</div>
${jsonData('order-data', { token: order.public_token, payment_status: order.payment_status, order_status: order.order_status })}`,
    }),
  );
});

/** The entrance photo shows a private house, so it follows the same rule as the pickup code. */
publicRoutes.get('/o/:token/entrance', async (c) => {
  const token = c.req.param('token');
  const order = TOKEN_RE.test(token) ? await getOrderByToken(c.env.DB, token) : null;
  if (!order || !pickupReleased(order)) return c.notFound();
  return imageResponse(await c.env.DB.prepare("SELECT content_type, data FROM site_images WHERE key = 'entrance'").first());
});

export function imageResponse(row: { content_type: string; data: ArrayBuffer | number[] } | null): Response {
  if (!row) return new Response('Not found', { status: 404 });
  const data = row.data instanceof ArrayBuffer ? row.data : new Uint8Array(row.data).buffer;
  return new Response(data, {
    headers: {
      'Content-Type': ['image/jpeg', 'image/png', 'image/webp'].includes(row.content_type) ? row.content_type : 'application/octet-stream',
      'Cache-Control': 'private, max-age=3600',
      'Content-Disposition': 'inline',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'",
    },
  });
}

publicRoutes.get('/api/public/orders/:token', async (c) => {
  const token = c.req.param('token');
  if (!TOKEN_RE.test(token)) return c.json({ error: 'NOT_FOUND' }, 404);
  const order = await getOrderByToken(c.env.DB, token);
  if (!order) return c.json({ error: 'NOT_FOUND' }, 404);
  c.header('Cache-Control', 'no-store');
  return c.json({
    order_no: order.order_no,
    payment_status: order.payment_status,
    order_status: order.order_status,
    pickup_code: pickupReleased(order) ? order.pickup_code : null,
  });
});

export async function readProof(c: Context<AppEnv>): Promise<{ bytes: ArrayBuffer; type: string }> {
  const ct = c.req.header('content-type') ?? '';
  const len = Number(c.req.header('content-length') ?? '0');
  if (len > MAX_PROOF_BYTES + 10_000) throw new DomainError('TOO_LARGE', 'That image is too large. Please upload a screenshot under 2 MB.', 413);
  let bytes: ArrayBuffer;
  if (ct.startsWith('multipart/form-data')) {
    const form = await c.req.formData();
    const file = form.get('file');
    if (!file || typeof file === 'string') throw new DomainError('NO_FILE', 'Please choose a screenshot to upload.');
    bytes = await (file as File).arrayBuffer();
  } else {
    bytes = await c.req.arrayBuffer();
  }
  if (bytes.byteLength === 0) throw new DomainError('NO_FILE', 'Please choose a screenshot to upload.');
  if (bytes.byteLength > MAX_PROOF_BYTES) throw new DomainError('TOO_LARGE', 'That image is too large. Please upload a screenshot under 2 MB.', 413);
  const type = sniffImageType(new Uint8Array(bytes));
  if (!type) throw new DomainError('BAD_TYPE', 'Please upload a JPG, PNG or WebP screenshot.', 415);
  return { bytes, type };
}

// JSON API (used by order.js after compressing the image in the browser)
publicRoutes.post('/api/public/orders/:token/proof', async (c) => {
  const token = c.req.param('token');
  if (!TOKEN_RE.test(token)) return c.json({ error: 'NOT_FOUND', message: 'Order not found.' }, 404);
  try {
    const { bytes, type } = await readProof(c);
    const order = await addPaymentProof(c.env.DB, token, type, bytes);
    return c.json({ ok: true, payment_status: order.payment_status });
  } catch (e) {
    return errorResponse(c, e);
  }
});

// Plain form fallback (no JavaScript)
publicRoutes.post('/o/:token/proof', async (c) => {
  const token = c.req.param('token');
  if (!TOKEN_RE.test(token)) return c.notFound();
  try {
    const { bytes, type } = await readProof(c);
    await addPaymentProof(c.env.DB, token, type, bytes);
    return c.redirect(`/o/${token}`, 303);
  } catch (e) {
    if (!(e instanceof DomainError)) console.error(e);
    const code = e instanceof DomainError && UPLOAD_ERRORS[e.code] ? e.code : 'FAILED';
    return c.redirect(`/o/${token}?upload_error=${code}`, 303);
  }
});
