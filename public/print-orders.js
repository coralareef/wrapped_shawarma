// "Print receipts" page: tick the orders you want and print them in pickup order.
// Works on any phone/tablet/laptop; uses the printer chosen on this device. Only reads orders, never changes them.
import { connect, loadSettings, onPrinterChange, printMany, reconnect, saveSettings, status, support } from './printer.js';

const root = document.getElementById('print-root');
const { run_id: runId } = JSON.parse(document.getElementById('print-config').textContent);
const PRINTED_KEY = `wrapped.printed.${runId}`; // per device: what was already sent to the printer from here

const st = { run: null, rows: [], ticked: new Set(), printed: new Set(), slot: 'all', q: '', notes: false, textOnly: false, busy: null, stop: false, message: '' };
try {
  st.printed = new Set(JSON.parse(localStorage.getItem(PRINTED_KEY) || '[]'));
} catch {
  /* start fresh */
}

function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === false || v === null || v === undefined) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k === 'checked' || k === 'disabled') el[k] = !!v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) if (kid !== null && kid !== undefined && kid !== false) el.append(kid.nodeType ? kid : String(kid));
  if (tag === 'select' && attrs && attrs.value !== undefined) el.value = attrs.value;
  return el;
}

const id = (row) => row.receipt.order_id;
const plural = (n) => `${n} receipt${n === 1 ? '' : 's'}`;

function shown() {
  const q = st.q.trim().toLowerCase();
  return st.rows.filter((r) => {
    if (st.slot !== 'all' && r.slot_id !== st.slot) return false;
    const x = r.receipt;
    return !q || [x.order_no, x.customer_name, x.phone.replace(/\D/g, ''), x.phone, x.pickup_code || ''].some((s) => s.toLowerCase().includes(q));
  });
}
/** Ticked AND visible, so a hidden order can never print by surprise. */
const chosen = () => shown().filter((r) => st.ticked.has(id(r)));

function markSent(row) {
  st.printed.add(id(row));
  st.ticked.delete(id(row));
  localStorage.setItem(PRINTED_KEY, JSON.stringify([...st.printed]));
}

async function run(fn) {
  st.message = '';
  try {
    await fn();
  } catch (e) {
    if (e.name !== 'NotFoundError') st.message = e.message; // NotFoundError = closed the Bluetooth picker
  }
  render();
}

async function print() {
  const rows = chosen();
  if (!rows.length || st.busy) return;
  const s = loadSettings();
  if (s.connection === 'browser') {
    const url = `/admin/runs/${runId}/receipts?ids=${rows.map(id).join(',')}&w=${s.paper}&autoprint=1${st.notes ? '&notes=1' : ''}`;
    if (!window.open(url, '_blank')) throw new Error('Pop-up blocked: allow pop-ups for this site to print.');
    rows.forEach(markSent);
    return;
  }
  st.busy = { done: 0, total: rows.length };
  st.stop = false;
  render();
  let lock = null;
  try {
    lock = await navigator.wakeLock?.request('screen').catch(() => null); // screen off would cut the printing short
    await printMany(
      rows.map((r) => ({ row: r, receipt: r.receipt, staffNote: st.notes ? r.admin_note : '', textOnly: st.textOnly })),
      {
        shouldStop: () => st.stop,
        onSent: (it) => {
          markSent(it.row);
          st.busy.done++;
          render();
        },
      },
    );
    const left = st.busy.total - st.busy.done;
    st.message = left ? `Sent ${st.busy.done}. ${left} still to print: tap Print again.` : `Sent ${plural(st.busy.done)} to the printer.`;
  } finally {
    st.busy = null;
    lock?.release?.();
  }
}

function printerCard() {
  const s = loadSettings();
  const stat = status();
  const sup = support();
  const needs = (s.connection === 'bluetooth' || s.connection === 'usb') && !stat.connected;
  const set = (patch) => (saveSettings(patch), render());
  return h(
    'section',
    { class: 'card' },
    h('h2', {}, 'Printer'),
    h(
      'div',
      { class: 'pr-set' },
      h(
        'label',
        {},
        'Print with',
        h(
          'select',
          { id: 'pr-connection', value: s.connection, onchange: (e) => set({ connection: e.target.value }) },
          h('option', { value: 'bluetooth' }, `Bluetooth printer${sup.bluetooth ? '' : ' (not in this browser)'}`),
          h('option', { value: 'usb' }, `USB cable${sup.usb ? '' : ' (not in this browser)'}`),
          h('option', { value: 'rawbt' }, 'RawBT app'),
          h('option', { value: 'browser' }, 'Print dialog'),
        ),
      ),
      h('label', {}, 'Paper', h('select', { value: String(s.paper), onchange: (e) => set({ paper: Number(e.target.value) }) }, h('option', { value: '58' }, '58 mm'), h('option', { value: '80' }, '80 mm'))),
    ),
    h(
      'div',
      { class: 'row wrap-row', style: 'margin-top:.7rem' },
      h('span', { class: `pill ${needs ? 'alert' : 'ok'}` }, stat.label),
      needs ? h('button', { class: 'btn primary sm', id: 'pr-connect', onclick: () => run(connect) }, 'Connect printer') : null,
    ),
    needs ? h('p', { class: 'muted small' }, 'A Bluetooth printer talks to one device at a time. If the tablet is connected to it, close the Till there first.') : null,
    s.connection === 'rawbt' ? h('p', { class: 'muted small' }, 'RawBT takes a few receipts per tap. Keep tapping Print until none are left.') : null,
  );
}

function rowEl(r) {
  const x = r.receipt;
  const was = st.printed.has(id(r));
  return h(
    'label',
    { class: `pr-row${was ? ' done' : ''}`, 'data-order': x.order_no },
    h('input', {
      type: 'checkbox',
      checked: st.ticked.has(id(r)),
      disabled: !!st.busy,
      onchange: (e) => (e.target.checked ? st.ticked.add(id(r)) : st.ticked.delete(id(r)), render()),
    }),
    h(
      'div',
      {},
      h('div', { class: 'row between' }, h('strong', {}, x.order_no), h('strong', {}, x.pickup_code ? `Code ${x.pickup_code}` : 'No code yet')),
      h('div', {}, h('strong', {}, x.customer_name), ` · ${r.slot_label}`),
      h('div', { class: 'muted small' }, x.lines.map((l) => `${l.qty}× ${l.name}${l.detail ? ` (${l.detail})` : ''}`).join(', ')),
      r.admin_note ? h('div', { class: 'small error' }, `Your note: ${r.admin_note}`) : null,
      h('div', { class: 'muted small' }, x.payment_label, x.status === 'COLLECTED' ? ' · Collected' : '', was ? ' · ✓ Printed' : ''),
    ),
  );
}

function render() {
  const list = shown();
  const pick = chosen();
  const slots = [...new Map(st.rows.map((r) => [r.slot_id, r.slot_label]))];
  const withNotes = st.rows.filter((r) => r.admin_note).length;
  const noCode = pick.filter((r) => !r.receipt.pickup_code).length;
  const tick = (rows) => () => {
    list.forEach((r) => st.ticked.delete(id(r)));
    rows.forEach((r) => st.ticked.add(id(r)));
    render();
  };
  const fresh = list.filter((r) => !st.printed.has(id(r)) && r.receipt.status !== 'COLLECTED');
  const searching = document.activeElement?.classList.contains('search') ? document.activeElement.selectionStart : null;
  root.replaceChildren(
    h('header', { class: 'atop' }, h('a', { href: '/admin' }, '← Dashboard'), h('strong', {}, 'Print receipts')),
    h(
      'main',
      { class: 'pr-page' },
      h('p', { class: 'muted' }, `${st.run.name} · ${st.run.event_date_label} · ${st.rows.length} orders`),
      printerCard(),
      h(
        'section',
        { class: 'card' },
        h('h2', {}, 'Which orders?'),
        h(
          'div',
          { class: 'chips' },
          [['all', 'All times'], ...slots].map(([k, label]) =>
            h('button', { class: `chip${st.slot === k ? ' on' : ''}`, onclick: () => ((st.slot = k), render()) }, `${label} ${st.rows.filter((r) => k === 'all' || r.slot_id === k).length}`),
          ),
        ),
        h('input', { class: 'search', type: 'search', placeholder: 'Search name, phone, order no, pickup code…', value: st.q, oninput: (e) => ((st.q = e.target.value), render()) }),
        h(
          'div',
          { class: 'row wrap-row' },
          h('button', { class: 'btn sm', disabled: !!st.busy, onclick: tick(fresh) }, `Tick not printed (${fresh.length})`),
          h('button', { class: 'btn sm', id: 'pr-all', disabled: !!st.busy, onclick: tick(list) }, `Tick all (${list.length})`),
          h('button', { class: 'btn sm', id: 'pr-none', disabled: !!st.busy, onclick: tick([]) }, 'Untick all'),
        ),
        h('label', { class: 'toggle' }, h('input', { type: 'checkbox', id: 'pr-text', checked: st.textOnly, onchange: (e) => ((st.textOnly = e.target.checked), render()) }), 'Leave out logo and QR (faster, less paper)'),
        withNotes ? h('label', { class: 'toggle' }, h('input', { type: 'checkbox', id: 'pr-notes', checked: st.notes, onchange: (e) => ((st.notes = e.target.checked), render()) }), `Print your private notes too (${withNotes} have one; customers would see them)`) : null,
        list.length ? list.map(rowEl) : h('p', { class: 'muted center' }, 'No orders here.'),
      ),
    ),
    h(
      'div',
      { class: 'pr-bar' },
      h(
        'div',
        {},
        st.message ? h('p', { class: 'small', id: 'pr-message', role: 'status', style: 'margin:0 0 .4rem' }, st.message) : null,
        noCode && !st.busy ? h('p', { class: 'small muted', style: 'margin:0 0 .4rem' }, `${noCode} unpaid: the code prints only after you mark the transfer as paid.`) : null,
        st.busy
          ? h('button', { class: 'btn big', id: 'pr-stop', onclick: () => ((st.stop = true), render()) }, st.stop ? 'Stopping after this one…' : `Printing ${Math.min(st.busy.done + 1, st.busy.total)} of ${st.busy.total} · tap to stop`)
          : h('button', { class: 'btn primary big', id: 'pr-print', disabled: !pick.length, onclick: () => run(print) }, `🖨 Print ${plural(pick.length)}`),
      ),
    ),
  );
  if (searching !== null) {
    const s = root.querySelector('.search');
    s.focus();
    s.setSelectionRange(searching, searching);
  }
}

(async () => {
  try {
    const r = await fetch(`/api/admin/runs/${runId}/receipts.json`, { headers: { 'X-Requested-With': 'wrapped-admin' }, cache: 'no-store' });
    if (r.status === 401) return void (location.href = '/admin/login');
    if (!r.ok) throw new Error(`Could not load the orders (error ${r.status}).`);
    const data = await r.json();
    st.run = data.run;
    st.rows = data.receipts;
    for (const x of st.rows) if (!st.printed.has(id(x)) && x.receipt.status !== 'COLLECTED') st.ticked.add(id(x));
    render();
    onPrinterChange(render);
    reconnect();
  } catch (e) {
    root.replaceChildren(h('p', { class: 'error center' }, `${e.message} Check your internet and reload.`));
  }
})();
