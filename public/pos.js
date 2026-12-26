// Wrapped Till: counter sales, pickups and receipt printing on the tablet.
// Same order engine as the shop and dashboard (POST /api/admin/pos/sale).
import qrcode from './vendor/qrcode.js';
import {
  chime,
  connect,
  disconnect,
  loadSettings,
  onPrinterChange,
  printReceipts,
  printTestPage,
  reconnect,
  saveSettings,
  startStation,
  status as printerStatus,
  support,
  unlockSound,
} from './printer.js';

const root = document.getElementById('pos-root');
const cfg = JSON.parse(document.getElementById('pos-config').textContent);
const st = {
  runs: [],
  runId: null,
  menu: [],
  modifiers: [],
  cart: [],
  cat: 'ALL',
  tab: 'sell',
  customer: { name: '', phone: '' },
  regular: null, // what we know about the typed phone number
  saleRef: null,
  dash: null,
  q: '',
  station: null,
  stationState: { queue: [], standby: false, lastError: '', lastPoll: null },
  busy: false,
};

// ---------- helpers ----------
function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === false || v === null || v === undefined) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k === 'value' && (tag === 'input' || tag === 'select' || tag === 'textarea')) el.value = v;
    else if (k === 'checked' || k === 'disabled') el[k] = !!v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat(2)) if (kid !== null && kid !== undefined && kid !== false) el.append(kid.nodeType ? kid : String(kid));
  if (tag === 'select' && attrs && attrs.value !== undefined) el.value = attrs.value;
  return el;
}
const money = (c) => `B$${(c / 100).toFixed(2)}`;
async function api(method, url, body) {
  const r = await fetch(url, {
    method,
    headers: { 'X-Requested-With': 'wrapped-admin', 'X-Staff-Name': encodeURIComponent(localStorage.getItem('wrapped.staff') || ''), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
    cache: 'no-store',
  });
  if (r.status === 401) {
    location.href = '/admin/login';
    throw new Error('Logged out');
  }
  const json = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(json.message || `Error ${r.status}`);
  return json;
}
function toast(msg, err) {
  const t = h('div', { class: `toast${err ? ' err' : ''}`, role: 'status' }, msg);
  document.body.append(t);
  setTimeout(() => t.remove(), err ? 6000 : 2500);
}
async function guard(fn) {
  try {
    return await fn();
  } catch (e) {
    toast(e.message, true);
    return undefined;
  }
}
const bruneiToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Brunei' }).format(new Date());
const newRef = () => (crypto.randomUUID ? crypto.randomUUID().replace(/-/g, '') : `${Date.now()}${Math.random().toString(36).slice(2)}`);

// ---------- sheets ----------
let sheetBg = null;
function closeSheet() {
  sheetBg?.remove();
  sheetBg = null;
}
function openSheet(title, ...body) {
  closeSheet();
  sheetBg = h(
    'div',
    { class: 'sheet-bg', onclick: (e) => e.target === sheetBg && closeSheet() },
    h('div', { class: 'sheet', role: 'dialog', 'aria-label': title }, h('div', { class: 'sheet-head' }, h('h2', {}, title), h('button', { class: 'btn ghost sm', onclick: closeSheet, 'aria-label': 'Close' }, '✕')), ...body),
  );
  document.body.append(sheetBg);
  return sheetBg;
}

// ---------- data ----------
const SELLABLE = (r) => r.status === 'OPEN' || r.status === 'CLOSED';
async function loadRuns() {
  const { runs } = await api('GET', '/api/admin/runs');
  st.runs = runs.filter(SELLABLE);
  const saved = Number(localStorage.getItem('wrapped.pos.run'));
  if (!st.runs.some((r) => r.id === st.runId)) {
    const today = bruneiToday();
    st.runId =
      (st.runs.find((r) => r.event_date === today && r.id === saved) ||
        st.runs.find((r) => r.event_date === today) ||
        st.runs.find((r) => r.id === saved) ||
        st.runs.find((r) => r.status === 'OPEN') ||
        st.runs[0] ||
        {}).id || null;
  }
}
async function loadMenu() {
  const { menu, modifiers } = await api('GET', '/api/admin/menu');
  st.menu = menu;
  st.modifiers = modifiers;
}
async function loadDash() {
  if (!st.runId) return;
  st.dash = await api('GET', `/api/admin/runs/${st.runId}/dashboard`);
}
const run = () => st.runs.find((r) => r.id === st.runId) || null;
const item = (code) => st.menu.find((m) => m.code === code);
const mod = (code) => st.modifiers.find((m) => m.code === code);

// ---------- cart ----------
const PARTY = { CLASSIC: '10 Classic', MEATY: '10 Meaty', MIXED: 'Mixed 5 + 5' };
// On a Party Set an extra is charged for each of the 10 wraps.
const extraCents = (it, m) => (m?.price_delta_cents ?? 0) * (it?.category === 'PARTY_SET' ? it.wrap_units : 1);
const lineUnit = (l) => (l.gift ? 0 : (item(l.item_code)?.price_cents ?? 0) + l.modifiers.reduce((s, c) => s + extraCents(item(l.item_code), mod(c)), 0));
const lineDetail = (l) => [l.gift ? (l.gift === 'LOYALTY' ? 'FREE (loyalty)' : 'FREE') : '', l.party_config ? PARTY[l.party_config] : '', ...l.modifiers.map((c) => mod(c)?.label ?? c), l.comment ? `“${l.comment}”` : ''].filter(Boolean).join(' · ');
const cartTotal = () => st.cart.reduce((s, l) => s + lineUnit(l) * l.quantity, 0);
const cartWraps = () => st.cart.reduce((s, l) => s + (item(l.item_code)?.wrap_units ?? 0) * l.quantity, 0);
const sameLine = (a, b) => a.item_code === b.item_code && a.party_config === b.party_config && a.comment === b.comment && (a.gift || '') === (b.gift || '') && [...a.modifiers].sort().join() === [...b.modifiers].sort().join();

function addLine(line) {
  const existing = st.cart.find((l) => sameLine(l, line));
  if (existing) existing.quantity = Math.min(existing.quantity + line.quantity, 50);
  else st.cart.push({ key: newRef(), ...line });
  st.saleRef = null;
  render();
}
function tapItem(m) {
  unlockSound();
  if (m.category === 'PARTY_SET') {
    openSheet(
      `${m.name} — which wraps?`,
      h(
        'div',
        { class: 'choice-grid' },
        Object.entries(PARTY).map(([k, label]) =>
          h('button', { class: 'btn big', onclick: () => (closeSheet(), addLine({ item_code: m.code, quantity: 1, modifiers: [], party_config: k, comment: '' })) }, label),
        ),
      ),
    );
    return;
  }
  addLine({ item_code: m.code, quantity: 1, modifiers: [], party_config: null, comment: '' });
}

function editLine(line) {
  const m = item(line.item_code);
  const draft = { ...line, modifiers: [...line.modifiers] };
  const mods = st.modifiers.filter((x) => x.is_available && !(m.category === 'PARTY_SET' && x.price_delta_cents > 0 && !x.party_ok));
  const body = h('div', {});
  const paint = () => {
    body.replaceChildren(
      m.category === 'PARTY_SET'
        ? h('div', { class: 'chips' }, Object.entries(PARTY).map(([k, label]) => h('button', { class: `chip${draft.party_config === k ? ' on' : ''}`, onclick: () => ((draft.party_config = k), paint()) }, label)))
        : null,
      m.allow_modifiers
        ? h(
            'div',
            { class: 'chips' },
            mods.map((x) =>
              h(
                'button',
                {
                  class: `chip${draft.modifiers.includes(x.code) ? ' on' : ''}`,
                  onclick: () => {
                    if (draft.modifiers.includes(x.code)) draft.modifiers = draft.modifiers.filter((c) => c !== x.code);
                    else {
                      if (x.exclusive_group) draft.modifiers = draft.modifiers.filter((c) => mod(c)?.exclusive_group !== x.exclusive_group);
                      draft.modifiers.push(x.code);
                    }
                    paint();
                  },
                },
                x.label,
                x.price_delta_cents ? ` +${money(extraCents(m, x))}` : '',
              ),
            ),
          )
        : null,
      m.category !== 'PARTY_SET'
        ? h(
            'label',
            { class: 'toggle' },
            h('input', {
              type: 'checkbox',
              checked: !!draft.gift,
              onchange: (e) => {
                draft.gift = e.target.checked ? 'COMPLIMENTARY' : undefined;
                if (draft.gift) draft.modifiers = draft.modifiers.filter((c) => !mod(c)?.price_delta_cents);
                paint();
              },
            }),
            'Free item (B$0)',
          )
        : null,
      h('label', { class: 'field' }, 'Note for this item', h('input', { value: draft.comment, maxlength: 140, oninput: (e) => (draft.comment = e.target.value) })),
      h(
        'div',
        { class: 'row between', style: 'margin-top:1rem' },
        h('button', { class: 'btn danger', onclick: () => ((st.cart = st.cart.filter((l) => l.key !== line.key)), closeSheet(), render()) }, 'Remove'),
        h('button', { class: 'btn primary big', onclick: () => (Object.assign(line, draft), (st.saleRef = null), closeSheet(), render()) }, 'Done'),
      ),
    );
  };
  paint();
  openSheet(m.name, body);
}

// ---------- charge ----------
function cashOptions(total) {
  const opts = new Set([total]);
  for (const step of [100, 500, 1000]) opts.add(Math.ceil(total / step) * step);
  for (const note of [500, 1000, 2000, 5000, 10000]) if (note >= total) opts.add(note);
  return [...opts].filter((v) => v >= total).sort((a, b) => a - b).slice(0, 6);
}

function chargeCash() {
  const total = cartTotal();
  let tendered = total;
  const changeEl = h('div', { class: 'change' });
  const input = h('input', { type: 'number', inputmode: 'decimal', min: 0, step: '0.01', placeholder: 'Other amount', class: 'cash-input' });
  const confirmBtn = h('button', { class: 'btn ok big block', id: 'confirm-cash' }, '');
  const paint = () => {
    const ok = tendered >= total;
    changeEl.replaceChildren(ok ? h('span', {}, 'Change ', h('strong', {}, money(tendered - total))) : h('span', { class: 'error' }, `Short by ${money(total - tendered)}`));
    confirmBtn.disabled = !ok;
    confirmBtn.textContent = `Cash received ${money(tendered)} — complete sale`;
    quick.querySelectorAll('button').forEach((b) => b.classList.toggle('on', Number(b.dataset.v) === tendered));
  };
  const quick = h(
    'div',
    { class: 'cash-quick' },
    cashOptions(total).map((v) => h('button', { class: 'chip big-chip', 'data-v': v, onclick: () => ((tendered = v), (input.value = ''), paint()) }, v === total ? `Exact ${money(v)}` : money(v))),
  );
  input.addEventListener('input', () => {
    const v = Math.round(parseFloat(input.value || '0') * 100);
    tendered = Number.isFinite(v) ? v : 0;
    paint();
  });
  confirmBtn.addEventListener('click', () => completeSale({ payment_method: 'CASH', cash_tendered_cents: tendered }));
  openSheet(`Cash · ${money(total)}`, quick, input, changeEl, confirmBtn);
  paint();
}

function chargeTransfer() {
  const total = cartTotal();
  openSheet(
    `Transfer / QR · ${money(total)}`,
    h('p', {}, 'Check the money has arrived in your banking app, then complete the sale.'),
    h('button', { class: 'btn ok big block', id: 'confirm-transfer', onclick: () => completeSale({ payment_method: 'BANK_TRANSFER' }) }, `Transfer received ${money(total)} — complete sale`),
  );
}

async function completeSale(pay) {
  if (st.busy) return;
  st.busy = true;
  st.saleRef = st.saleRef || newRef();
  const btns = sheetBg ? [...sheetBg.querySelectorAll('button')] : [];
  btns.forEach((b) => (b.disabled = true));
  try {
    const res = await api('POST', '/api/admin/pos/sale', {
      run_id: st.runId,
      client_ref: st.saleRef,
      items: st.cart.map((l) => ({ item_code: l.item_code, quantity: l.quantity, modifiers: l.modifiers, party_config: l.party_config, comment: l.comment || null, gift: l.gift || null })),
      customer_name: st.customer.name || undefined,
      customer_phone: st.customer.phone || undefined,
      ...pay,
    });
    st.cart = [];
    st.customer = { name: '', phone: '' };
    st.regular = null;
    st.saleRef = null;
    showDone(res, pay.payment_method === 'CASH');
    if (loadSettings().autoCounter) {
      printReceipts([{ receipt: res.receipt, cash: pay.payment_method === 'CASH' }]).catch((e) => toast(`Receipt not printed: ${e.message}`, true));
    }
    loadRuns().then(render).catch(() => {});
  } catch (e) {
    toast(e.message, true);
    btns.forEach((b) => (b.disabled = false));
  } finally {
    st.busy = false;
  }
}

function qrCanvas(text, px = 220) {
  const qr = qrcode(0, 'M');
  qr.addData(text);
  qr.make();
  const n = qr.getModuleCount();
  const scale = Math.floor(px / (n + 4));
  const c = h('canvas', { width: (n + 4) * scale, height: (n + 4) * scale, class: 'qr', 'aria-label': 'QR code for the e-receipt' });
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.fillStyle = '#000';
  for (let r = 0; r < n; r++) for (let col = 0; col < n; col++) if (qr.isDark(r, col)) ctx.fillRect((col + 2) * scale, (r + 2) * scale, scale, scale);
  return c;
}

function showDone(res, cash) {
  const r = res.receipt;
  const bg = openSheet(
    `Sale complete ✓ ${r.order_no}`,
    h(
      'div',
      { class: 'done-grid' },
      h(
        'div',
        { class: 'done-left' },
        cash && r.change_cents != null
          ? h('div', { class: 'change big-change' }, 'Change ', h('strong', {}, money(r.change_cents)))
          : h('p', { class: 'change' }, `${money(r.total_cents)} · ${r.payment_label}`),
        h('button', { class: 'btn primary big block', id: 'new-sale', onclick: closeSheet }, 'New sale'),
        h('button', { class: 'btn big block', id: 'print-receipt', onclick: () => guard(() => printReceipts([{ receipt: r }])) }, '🧾 Print receipt'),
        res.whatsapp ? h('a', { class: 'btn big block wa-btn', href: res.whatsapp, target: '_blank', rel: 'noopener noreferrer' }, 'Send receipt on WhatsApp') : null,
      ),
      h('div', { class: 'done-qr' }, qrCanvas(r.url), h('p', { class: 'muted small' }, 'Customer scans for the e-receipt')),
    ),
  );
  bg.querySelector('.sheet').classList.add('done-sheet');
}

// ---------- rendering ----------
function printerChip() {
  const s = printerStatus();
  const needsConnect = (s.connection === 'bluetooth' || s.connection === 'usb') && !s.connected;
  return h(
    'button',
    {
      class: `printer-chip ${s.connected ? (s.auto ? 'ok' : 'tap') : 'off'}`,
      id: 'printer-chip',
      title: s.label,
      onclick: () => (needsConnect ? guard(connect).then(render) : ((st.tab = 'printer'), render())),
    },
    h('span', { class: 'dot' }),
    h('span', { class: 'chip-long' }, needsConnect ? 'Connect printer' : s.label),
    h('span', { class: 'chip-short' }, needsConnect ? 'Connect' : 'Printer'),
  );
}

function header() {
  const r = run();
  const q = st.stationState.queue.length;
  return h(
    'header',
    { class: 'pos-bar' },
    h('a', { href: '/admin', class: 'brand-link', title: 'Dashboard' }, h('img', { class: 'logo', src: '/brand/cat-wrap.png', alt: 'Wrapped' }), h('span', { class: 'pos-title' }, 'Till')),
    st.runs.length
      ? h(
          'select',
          {
            class: 'run-select',
            'aria-label': 'Run',
            value: st.runId,
            onchange: (e) => {
              st.runId = Number(e.target.value);
              localStorage.setItem('wrapped.pos.run', String(st.runId));
              st.dash = null;
              render();
              if (st.tab === 'pickups') guard(loadDash).then(render);
            },
          },
          st.runs.map((x) => h('option', { value: x.id }, `${x.name} · ${x.event_date_label}${x.status === 'CLOSED' ? ' (counter only)' : ''}`)),
        )
      : null,
    r ? h('span', { class: `left-pill${r.left < 15 ? ' low' : ''}` }, `${r.left} wraps left`) : null,
    h('span', { class: 'grow' }),
    printerChip(),
    h('nav', { class: 'pos-tabs' }, [
      ['sell', 'Sell'],
      ['pickups', 'Pickups'],
      ['queue', q ? `To print (${q})` : 'To print'],
      ['printer', 'Setup'],
    ].map(([k, label]) => h('button', { class: `${st.tab === k ? 'on' : ''}${k === 'queue' && q ? ' alert' : ''}`, id: `tab-${k}`, onclick: () => setTab(k) }, label))),
  );
}

function setTab(k) {
  st.tab = k;
  render();
  window.scrollTo(0, 0);
  if (k === 'pickups') guard(loadDash).then(render);
}

const CATS = [
  ['ALL', 'All'],
  ['SHAWARMA', 'Shawarma'],
  ['RICE_BOWL', 'Rice'],
  ['PARTY_SET', 'Party'],
  ['ADD_ON', 'Sauce'],
  ['DRINK', 'Drinks'],
];

function sellTab() {
  const r = run();
  if (!r) return noRun();
  const shown = st.menu.filter((m) => st.cat === 'ALL' || m.category === st.cat);
  const total = cartTotal();
  const wraps = cartWraps();
  const over = wraps > r.left;
  return h(
    'div',
    { class: 'pos-sell' },
    h(
      'section',
      { class: 'pos-menu' },
      h('div', { class: 'chips' }, CATS.map(([k, label]) => h('button', { class: `chip${st.cat === k ? ' on' : ''}`, onclick: () => ((st.cat = k), render()) }, label))),
      h(
        'div',
        { class: 'tile-grid' },
        shown.map((m) =>
          h(
            'button',
            { class: `menu-tile cat-${m.category.toLowerCase()}`, disabled: !m.is_available, 'data-code': m.code, onclick: () => tapItem(m) },
            h('span', { class: 'name' }, m.name),
            h('span', { class: 'price' }, m.is_available ? money(m.price_cents) : 'Sold out'),
            h('span', { class: 'qty-badge' }, (() => {
              const n = st.cart.filter((l) => l.item_code === m.code).reduce((s, l) => s + l.quantity, 0);
              return n ? String(n) : '';
            })()),
          ),
        ),
      ),
    ),
    h(
      'aside',
      { class: 'pos-cart' },
      h('h2', {}, 'Current sale'),
      st.cart.length === 0
        ? h('div', { class: 'empty' }, h('img', { src: '/brand/cat-peek.png', alt: '', class: 'empty-cat' }), h('p', { class: 'muted' }, 'Tap items to add them.'))
        : h(
            'ul',
            { class: 'cart-lines' },
            st.cart.map((l) =>
              h(
                'li',
                {},
                h(
                  'button',
                  { class: 'line-name', onclick: () => editLine(l) },
                  h('strong', {}, item(l.item_code)?.name ?? l.item_code),
                  h('span', { class: 'line-detail' }, lineDetail(l) || (item(l.item_code)?.allow_modifiers || item(l.item_code)?.category === 'PARTY_SET' ? 'Tap for options' : '')),
                ),
                h(
                  'div',
                  { class: 'stepper' },
                  h('button', { 'aria-label': 'Less', onclick: () => ((l.quantity -= 1), l.quantity < 1 && (st.cart = st.cart.filter((x) => x !== l)), (st.saleRef = null), render()) }, '−'),
                  h('span', {}, l.quantity),
                  h('button', { 'aria-label': 'More', onclick: () => ((l.quantity = Math.min(l.quantity + 1, 50)), (st.saleRef = null), render()) }, '+'),
                ),
                h('span', { class: 'line-total' }, money(lineUnit(l) * l.quantity)),
              ),
            ),
          ),
      h(
        'div',
        { class: 'cart-foot' },
        h('details', { class: 'cust', open: !!(st.customer.name || st.customer.phone) || undefined },
          h('summary', {}, 'Customer (optional, for WhatsApp receipt)'),
          h('input', { placeholder: 'Name', value: st.customer.name, maxlength: 60, oninput: (e) => (st.customer.name = e.target.value) }),
          h('input', { placeholder: 'WhatsApp number', inputmode: 'tel', value: st.customer.phone, maxlength: 30, oninput: (e) => (st.customer.phone = e.target.value), onchange: lookupRegular }),
          regularLine(),
        ),
        h('div', { class: 'row between cart-total' }, h('span', {}, `Total${wraps ? ` · ${wraps} wrap${wraps > 1 ? 's' : ''}` : ''}`), h('strong', { id: 'cart-total' }, money(total))),
        over ? h('p', { class: 'error' }, `Only ${r.left} wraps left in this run. Raise the run's capacity in the dashboard to sell more.`) : null,
        h(
          'div',
          { class: 'pay-btns' },
          h('button', { class: 'btn ok big', id: 'pay-cash', disabled: !st.cart.length || over, onclick: chargeCash }, '💵 Cash'),
          h('button', { class: 'btn dark big', id: 'pay-transfer', disabled: !st.cart.length || over, onclick: chargeTransfer }, '🏦 Transfer / QR'),
        ),
        st.cart.length ? h('button', { class: 'btn ghost sm', onclick: () => confirm('Clear this sale?') && ((st.cart = []), (st.saleRef = null), render()) }, 'Clear sale') : null,
      ),
    ),
  );
}

/** Recognise regulars by phone number while serving at the counter. */
async function lookupRegular() {
  st.regular = null;
  const phone = st.customer.phone.trim();
  if (phone) {
    const r = await guard(() => api('GET', `/api/admin/customers/lookup?phone=${encodeURIComponent(phone)}`));
    if (r && st.customer.phone.trim() === phone) {
      st.regular = r;
      if (r.customer && !st.customer.name) st.customer.name = r.customer.name;
    }
  }
  render();
}
function regularLine() {
  const c = st.regular && st.regular.customer;
  if (!st.regular) return null;
  if (!c) return h('p', { class: 'muted small' }, 'First time we see this number.');
  const claimed = st.cart.filter((l) => l.gift === 'LOYALTY').reduce((n, l) => n + l.quantity, 0);
  const left = c.rewards - claimed;
  return h(
    'div',
    { class: 'notice small', id: 'regular' },
    `${c.name}: came to ${c.stamps} run${c.stamps === 1 ? '' : 's'}, ${c.wraps} wraps${c.card && !c.rewards ? `. Card ${c.card.filled} of ${c.card.size}, ${c.to_next} more run${c.to_next === 1 ? '' : 's'} for a free garlic tub` : ''}. `,
    left > 0 ? h('button', { class: 'btn sm ok', id: 'use-reward', onclick: () => addLine({ item_code: 'GARLIC_SAUCE_TUB', quantity: 1, modifiers: [], party_config: null, comment: '', gift: 'LOYALTY' }) }, `Give free garlic tub (${left} to use)`) : null,
  );
}

function noRun() {
  const today = bruneiToday();
  const cap = h('input', { type: 'number', min: 1, max: 5000, value: 200, class: 'cap-input' });
  return h(
    'section',
    { class: 'card no-run' },
    h('img', { src: '/brand/cat-peek.png', alt: '', class: 'empty-cat' }),
    h('h2', {}, 'No run to sell from'),
    h('p', {}, 'Open a run in the dashboard, or start a counter-only day for walk-in sales (it will not appear on the online shop).'),
    h('label', { class: 'field' }, 'Wraps available today', cap),
    h(
      'button',
      {
        class: 'btn primary big',
        id: 'start-counter-day',
        onclick: () =>
          guard(async () => {
            await api('POST', '/api/admin/runs', { name: `Counter ${today}`, event_date: today, capacity_wraps: Number(cap.value) || 200, status: 'CLOSED' });
            st.runId = null;
            await loadRuns();
            render();
          }),
      },
      'Start counter-only day',
    ),
  );
}

const PAY_PILL = (o) => {
  if (o.order_status === 'CANCELLED') return ['Cancelled', 'muted'];
  if (o.payment_status === 'PAID') return ['Paid', 'ok'];
  if (o.payment_status === 'PROOF_RECEIVED') return [`Check transfer ${money(o.total_cents)}`, 'warn'];
  if (o.payment_method === 'CASH') return [`Cash due ${money(o.total_cents)}`, 'info'];
  return [`Unpaid ${money(o.total_cents)}`, 'alert'];
};

async function printOrder(id) {
  const { receipt } = await api('GET', `/api/admin/orders/${id}/receipt.json`);
  await printReceipts([{ receipt }]);
}

function pickupsTab() {
  if (!st.dash) return h('p', { class: 'muted center' }, 'Loading orders…');
  const q = st.q.trim().toLowerCase();
  const orders = st.dash.orders.filter((o) => !o.walk_in && o.order_status !== 'CANCELLED');
  const match = (o) =>
    !q || o.order_no.toLowerCase().includes(q) || o.customer_name.toLowerCase().includes(q) || (o.pickup_code || '').includes(q) || (o.customer_phone || '').includes(q.replace(/\D/g, '') || '~');
  const waiting = orders.filter((o) => o.order_status !== 'COLLECTED' && match(o));
  const done = orders.filter((o) => o.order_status === 'COLLECTED' && match(o));
  const act = (o, action, method) => () =>
    guard(async () => {
      await api('POST', `/api/admin/orders/${o.id}/actions/${action}`, { method: method || null });
      await loadDash();
      render();
      toast(`${o.pickup_code} ${o.customer_name} updated`);
    });
  const card = (o) => {
    const [label, tone] = PAY_PILL(o);
    const paid = o.payment_status === 'PAID';
    return h(
      'div',
      { class: 'pcard', 'data-order': o.order_no },
      h('div', { class: 'row between' }, h('span', {}, h('span', { class: 'sv-code' }, o.pickup_code), ' ', h('strong', { class: 'ono' }, o.customer_name)), h('span', { class: `pill ${tone}` }, label)),
      h('div', { class: 'small' }, `${o.slot_label} · ${o.order_no}`, o.collector_name ? ` · for ${o.collector_name}` : '', o.bag_count > 1 ? ` · ${o.bag_count} bags` : ''),
      o.name_clash ? h('span', { class: 'pill warn' }, `Same name: phone ends ${(o.customer_phone || '').slice(-4)}`) : null,
      h('div', { class: 'muted small' }, o.items),
      h(
        'div',
        { class: 'row wrap-row pc-actions' },
        o.order_status === 'COLLECTED'
          ? h('button', { class: 'btn sm', onclick: act(o, 'undo_collected') }, 'Undo collected')
          : paid
            ? h('button', { class: 'btn ok', onclick: act(o, 'mark_collected') }, '✓ Collected')
            : [
                h('button', { class: 'btn ok', 'data-act': 'cash', onclick: act(o, 'pay_and_collect', 'CASH') }, `💵 Took ${money(o.total_cents)} · Collected`),
                h('button', { class: 'btn', 'data-act': 'transfer', onclick: () => confirm(`Is ${money(o.total_cents)} from ${o.customer_name} in the bank app?`) && act(o, 'pay_and_collect', 'BANK_TRANSFER')() }, 'Transfer seen · Collected'),
              ],
        h('button', { class: 'btn sm', onclick: () => guard(() => printOrder(o.id)) }, '🧾 Print'),
      ),
    );
  };
  return h(
    'div',
    { class: 'pos-pickups' },
    h('div', { class: 'actions' }, h('a', { class: 'btn dark', href: `/admin/print?run=${st.runId}` }, '🖨 Print many receipts')),
    h('input', {
      class: 'search',
      placeholder: 'Search pickup code, name, order no. or phone',
      value: st.q,
      oninput: (e) => {
        st.q = e.target.value;
        const pos = e.target.selectionStart;
        render();
        const s = root.querySelector('.search');
        s.focus();
        s.setSelectionRange(pos, pos);
      },
    }),
    h('h3', {}, `Waiting (${waiting.length})`),
    waiting.length ? h('div', { class: 'pgrid' }, waiting.map(card)) : h('p', { class: 'muted' }, 'Nothing waiting.'),
    done.length ? [h('h3', {}, `Collected (${done.length})`), h('div', { class: 'pgrid' }, done.slice(0, 30).map(card))] : null,
  );
}

function queueTab() {
  const ss = st.stationState;
  const s = printerStatus();
  return h(
    'div',
    { class: 'pos-queue' },
    h(
      'p',
      { class: 'muted' },
      ss.standby
        ? 'Another Wrapped tab on this tablet is printing online orders. Close the other tab to print from here.'
        : s.auto
          ? 'New online orders print automatically.'
          : 'New online orders wait here: tap Print. (Connect a Bluetooth or USB printer to print them automatically.)',
      ss.lastPoll ? ` Last checked ${ss.lastPoll.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}.` : '',
    ),
    ss.lastError ? h('p', { class: 'error' }, ss.lastError) : null,
    ss.queue.length
      ? [
          h('button', { class: 'btn primary big', id: 'print-all', onclick: () => guard(() => st.station.printQueued()).then(render) }, `Print all (${ss.queue.length})`),
          h(
            'ul',
            { class: 'queue' },
            ss.queue.map((j) =>
              h(
                'li',
                {},
                h('div', {}, h('strong', {}, j.order_no), ' ', h('span', { class: 'pill info' }, j.kind === 'new_online_order' ? 'New online order' : 'Payment verified'), h('div', { class: 'muted small' }, `${j.receipt.customer_name} · ${j.receipt.when_label} · ${money(j.receipt.total_cents)}`)),
                h('div', { class: 'row' }, h('button', { class: 'btn sm', onclick: () => guard(() => st.station.printQueued([j.id])).then(render) }, 'Print'), h('button', { class: 'btn ghost sm', onclick: () => (st.station.dismiss(j.id), render()) }, 'Dismiss')),
              ),
            ),
          ),
        ]
      : h('div', { class: 'empty' }, h('img', { src: '/brand/cat-wrap.png', alt: '', class: 'empty-cat' }), h('p', { class: 'muted' }, 'All printed.')),
  );
}

function printerTab() {
  const s = loadSettings();
  const sup = support();
  const stat = printerStatus();
  const set = (patch) => (saveSettings(patch), render());
  const opt = (value, title, desc, ok = true) =>
    h(
      'label',
      { class: `conn-opt${s.connection === value ? ' on' : ''}${ok ? '' : ' unsupported'}` },
      h('input', { type: 'radio', name: 'conn', value, checked: s.connection === value, onchange: () => (disconnect(), set({ connection: value })) }),
      h('div', {}, h('strong', {}, title), h('div', { class: 'muted small' }, desc), ok ? null : h('div', { class: 'error small' }, 'Not available in this browser')),
    );
  const toggle = (key, label) => h('label', { class: 'toggle' }, h('input', { type: 'checkbox', checked: !!s[key], onchange: (e) => set({ [key]: e.target.checked }) }), label);
  return h(
    'div',
    { class: 'pos-printer' },
    installCard(),
    h('section', { class: 'card' },
      h('h2', {}, 'How is the printer connected?'),
      opt('bluetooth', 'Bluetooth printer (BLE)', 'Prints by itself — online orders print as they arrive. Most new 58/80 mm Bluetooth printers.', sup.bluetooth),
      opt('usb', 'USB cable', 'Easiest. Plug it into the tablet (USB-C OTG adapter), allow it once, and it connects by itself every time.', sup.usb),
      opt('rawbt', 'RawBT app (older Bluetooth printers)', 'Install “RawBT” from the Play Store and pair the printer there. Each print needs one tap.'),
      opt('browser', 'Android print dialog', 'Any printer Android can print to (Wi-Fi printers, printer apps). Each print needs one tap.'),
      h(
        'div',
        { class: 'row wrap-row', style: 'margin-top:.8rem' },
        h('span', { class: `pill ${stat.connected ? 'ok' : 'alert'}` }, stat.label),
        (s.connection === 'bluetooth' || s.connection === 'usb')
          ? stat.connected
            ? h('button', { class: 'btn sm', onclick: () => disconnect().then(render) }, 'Disconnect')
            : h('button', { class: 'btn primary', id: 'connect-printer', onclick: () => guard(connect).then(render) }, 'Connect printer')
          : null,
        h('button', { class: 'btn', id: 'test-print', onclick: () => guard(printTestPage) }, 'Test print'),
      ),
    ),
    h('section', { class: 'card' },
      h('h2', {}, 'Receipt'),
      h('div', { class: 'chips' }, [58, 80].map((w) => h('button', { class: `chip${s.paper === w ? ' on' : ''}`, onclick: () => set({ paper: w }) }, `${w} mm paper`))),
      toggle('logo', 'Print the Wrapped cat logo'),
      toggle('qr', 'Print a QR code to the order / e-receipt'),
      h('label', { class: 'field' }, 'Copies', h('select', { value: String(s.copies), onchange: (e) => set({ copies: Number(e.target.value) }) }, [1, 2, 3].map((n) => h('option', { value: String(n) }, String(n))))),
    ),
    h('section', { class: 'card' },
      h('h2', {}, 'Print automatically'),
      toggle('autoOnline', 'New online orders (as they come in)'),
      toggle('autoPaid', 'When I verify a transfer payment'),
      toggle('autoCounter', 'Counter sales (right after charging)'),
      toggle('chime', 'Play a sound for new online orders'),
      toggle('drawer', 'Open the cash drawer on cash sales (drawer plugged into the printer)'),
      s.connection === 'bluetooth' ? toggle('bleFast', 'Fast Bluetooth (turn off if receipts come out garbled)') : null,
      h('p', { class: 'muted small' }, 'Keep this Till open on the tablet during a run so online orders print. The screen stays on while it is open.'),
    ),
  );
}

let rendering = false;
function render() {
  if (rendering) return;
  rendering = true;
  try {
    const body = { sell: sellTab, pickups: pickupsTab, queue: queueTab, printer: printerTab }[st.tab]();
    root.replaceChildren(header(), h('main', { class: `pos-main tab-${st.tab}` }, body));
  } finally {
    rendering = false;
  }
}

// ---------- screen on ----------
let wakeLock = null;
async function keepAwake() {
  try {
    if ('wakeLock' in navigator && document.visibilityState === 'visible' && !wakeLock) {
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', () => (wakeLock = null));
    }
  } catch {
    /* not allowed (e.g. battery saver) */
  }
}

// ---------- install as an app ----------
let installPrompt = null;
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  installPrompt = e;
  render();
});
window.addEventListener('appinstalled', () => {
  installPrompt = null;
  toast('Installed — open “Wrapped” from your home screen.');
  render();
});
const isInstalled = () => window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;

function installCard() {
  return h(
    'section',
    { class: 'card' },
    h('h2', {}, 'This tablet / phone'),
    isInstalled()
      ? h('p', {}, '✓ Running as the installed Wrapped app.')
      : installPrompt
        ? [
            h('p', {}, 'Install the till as an app: its own icon, full screen, opens straight to the till.'),
            h('button', { class: 'btn primary big', id: 'install-app', onclick: async () => { installPrompt.prompt(); await installPrompt.userChoice.catch(() => null); installPrompt = null; render(); } }, '📲 Install Wrapped app'),
          ]
        : h('p', {}, 'To install: Chrome menu ⋮ → “Install app” (or “Add to Home screen”). It becomes a real app icon on this device.'),
    h('p', { class: 'muted small' }, 'Long-press the app icon for shortcuts to the Dashboard and the online shop.'),
  );
}

// ---------- start ----------
let lastStationSig = '';
(async () => {
  try {
    await Promise.all([loadRuns(), loadMenu()]);
  } catch (e) {
    root.replaceChildren(h('p', { class: 'error center' }, e.message));
    return;
  }
  render();
  onPrinterChange(() => render());
  reconnect();
  st.station = startStation({
    api,
    onChange: (state) => {
      st.stationState = state;
      // Re-render only when something visible changed (keeps typing in inputs undisturbed).
      const sig = `${state.queue.length}|${state.lastError}|${state.standby}`;
      if (sig !== lastStationSig || st.tab === 'queue') {
        lastStationSig = sig;
        render();
      }
    },
  });
  keepAwake();
  document.addEventListener('visibilitychange', () => {
    keepAwake();
    if (document.visibilityState === 'visible') loadRuns().then(render).catch(() => {});
  });
  document.addEventListener('pointerdown', unlockSound, { once: true });
  setInterval(() => {
    if (st.tab === 'pickups') loadDash().then(render).catch(() => {});
  }, 30000);
  window.__wrappedPos = { st, chime }; // for the browser test
})();
