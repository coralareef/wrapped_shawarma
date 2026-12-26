// Run-day screens: Kitchen (what to make next), Packing (tick each bag), Pickup (the live version of the paper list).
// Every device shows the same data and refreshes by itself every few seconds.
import { api, h, openNotes, staff } from './notes.js';

const root = document.getElementById('service-root');
const { run_id: runId } = JSON.parse(document.getElementById('service-config').textContent);
const params = new URLSearchParams(location.search);
const VIEWS = { kitchen: 'Kitchen', packing: 'Packing', checklist: 'Pickup' };
const VARIANT = { CLASSIC: 'CLASSIC', MEATY: 'MEATY', RICE: 'RICE BOWL' };
const st = {
  view: VIEWS[params.get('view')] ? params.get('view') : 'kitchen',
  data: null,
  slot: Number(params.get('slot')) || null,
  q: '',
  at: null, // chosen batch: "slot/key"
  skipped: new Set(),
  undo: [], // last kitchen taps on this device
  busy: false,
  quiet: 0,
  steps: 0, // +1 / −1 taps not saved yet
  ok: null, // time of the last good refresh
  offline: false,
  showGone: false,
  food: new Set(), // orders whose food list is open
};

const money = (c) => `B$${(c / 100).toFixed(2)}`;
const time = (d) => d.toLocaleTimeString('en-GB', { hour: 'numeric', minute: '2-digit', hour12: true, timeZone: 'Asia/Brunei' });
const slotLabel = (id) => st.data.slots.find((s) => s.id === id)?.label ?? '';

function toast(msg, err, action) {
  document.querySelectorAll('.toast').forEach((t) => t.remove());
  const t = h('div', { class: `toast${err ? ' err' : ''}`, role: 'status' }, msg, action && h('button', { class: 'btn sm', onclick: () => (t.remove(), action.run()) }, action.label));
  document.body.append(t);
  setTimeout(() => t.remove(), action ? 8000 : err ? 6000 : 2500);
}

let seq = 0;
async function load() {
  const mine = ++seq;
  try {
    const d = await api('GET', `/api/admin/runs/${runId}/service`);
    if (mine !== seq) return; // a newer answer is on its way
    const same = !st.offline && JSON.stringify(d) === JSON.stringify(st.data);
    st.data = d;
    st.ok = new Date();
    st.offline = false;
    // Nothing new: leave the buttons alone so they never move under a finger.
    if (same) return void (bar.querySelector('.sv-live').textContent = `Live ${time(st.ok)}`);
  } catch {
    if (mine !== seq) return;
    st.offline = true;
  }
  render();
}

/**
 * One change at a time. Taps while saving do nothing, and neither do taps in the moment after the list moves on:
 * the second half of a double tap must not land on the next batch or the next customer.
 */
async function act(fn, pause = 700) {
  if (st.busy || Date.now() < st.quiet) return;
  st.busy = true;
  document.body.classList.add('busy');
  try {
    await fn();
  } catch (e) {
    toast(e.refused ? e.message : 'No connection: NOT saved. Write it on the paper and try again.', true);
  }
  await load(); // still busy until the new list is on screen
  st.busy = false;
  st.quiet = Date.now() + pause;
  document.body.classList.remove('busy');
}

// ---------- Kitchen ----------
const bid = (b) => `${b.slot_id}/${b.key}`;
const waiting = () => st.data.batches.filter((b) => b.made < b.qty && (!st.slot || b.slot_id === st.slot));

function current() {
  const list = waiting().filter((b) => !b.check);
  return list.find((b) => bid(b) === st.at) ?? list.find((b) => !st.skipped.has(bid(b))) ?? list[0] ?? null;
}

async function made(b, delta, remember = true) {
  const r = await api('POST', `/api/admin/runs/${runId}/kitchen`, { slot_id: b.slot_id, key: b.key, delta });
  if (remember && r.recorded) st.undo.push({ slot_id: b.slot_id, key: b.key, n: r.recorded, name: title(b) });
  if (r.recorded < Math.abs(delta)) toast(`Another screen already recorded some of these. ${r.recorded} counted.`);
}
const title = (b) => [VARIANT[b.variant], ...b.options].join(' ');

function done() {
  const b = current();
  if (b) act(() => made(b, b.qty - b.made));
}
function next() {
  const list = waiting().filter((b) => !b.check);
  const b = current();
  if (!b || list.length < 2) return;
  st.skipped.add(bid(b));
  st.at = bid(list[(list.indexOf(b) + 1) % list.length]);
  render();
}
/** Quick +1 +1 +1 taps are added up and saved together, so none is lost while the first one is saving. */
async function step(d) {
  st.steps += d;
  if (st.busy) return;
  while (st.steps) {
    const b = current();
    const n = b ? Math.max(-b.made, Math.min(st.steps, b.qty - b.made)) : 0;
    st.steps = 0;
    if (n) await act(() => made(b, n, n > 0), n === b.qty - b.made ? 700 : 0);
  }
}
function undo() {
  const u = st.undo.pop();
  if (!u) return toast('Nothing to undo on this screen.');
  act(async () => {
    const r = await api('POST', `/api/admin/runs/${runId}/kitchen`, { slot_id: u.slot_id, key: u.key, delta: -u.n });
    toast(r.recorded ? `Put back ${r.recorded} ${u.name}.` : 'That order is already packed, so it can’t be undone here.', !r.recorded);
    st.at = `${u.slot_id}/${u.key}`;
  });
}

/** One look per kind of change: green/orange/red = heat, blue = banjir, black = leave something out, yellow = add. */
function optClass(o) {
  if (/spicy/i.test(o)) return /^no /i.test(o) ? ' heat-no' : /^less /i.test(o) ? ' heat-less' : ' heat-extra';
  return /banjir/i.test(o) ? ' banjir' : /^no /i.test(o) ? ' leave-out' : '';
}
function words(b) {
  return [
    ...b.options.map((o) => h('span', { class: `k-opt${optClass(o)}` }, o)),
    b.note && h('span', { class: 'k-opt note' }, `“${b.note}”`),
  ];
}

function kitchen() {
  const b = current();
  const all = waiting();
  const checks = st.data.orders.filter((o) => o.check && (!st.slot || o.slot_id === st.slot));
  const rest = all.filter((x) => x !== b && !x.check);
  const now = b && b.slot_id;
  return h(
    'div',
    { class: 'kitchen' },
    checks.length > 0 &&
      h(
        'div',
        { class: 'k-check' },
        h('strong', {}, `${checks.length} note${checks.length === 1 ? '' : 's'} to read first`),
        checks.map((o) => h('button', { class: 'btn', onclick: () => openNotes(o.id, load).catch((e) => toast(e.message, true)) }, `${o.code} ${o.name}`)),
      ),
    b
      ? h(
          'section',
          { class: `k-now v-${b.variant.toLowerCase()}` },
          h('div', { class: 'k-slot' }, `Pickup ${slotLabel(b.slot_id)}`),
          h('div', { class: 'k-big' }, h('span', { class: 'k-qty' }, String(b.qty - b.made)), h('span', { class: 'k-kind' }, VARIANT[b.variant])),
          h('div', { class: 'k-opts' }, b.custom ? words(b) : h('span', { class: 'k-plain' }, 'Normal, nothing special')),
          b.options.some((o) => st.data.hints[o]) && h('div', { class: 'k-hint' }, b.options.filter((o) => st.data.hints[o]).map((o) => h('div', {}, h('b', {}, o), ` = ${st.data.hints[o]}`))),
          h('div', { class: 'k-mark' }, 'Write on the wrap: ', h('b', {}, b.mark)),
          h('div', { class: 'k-codes' }, b.orders.filter((o) => o.made < o.qty).map((o) => `${o.code} ×${o.qty - o.made}`).join('   ')),
          b.made > 0 && h('div', { class: 'k-part' }, `${b.made} of ${b.qty} made`),
          h(
            'div',
            { class: 'k-btns' },
            h('button', { class: 'k-done', onclick: done }, 'DONE', h('small', {}, `all ${b.qty - b.made}`)),
            h('button', { class: 'k-next', onclick: next, disabled: rest.length === 0 }, 'NEXT', h('small', {}, 'come back later')),
          ),
          h(
            'div',
            { class: 'k-small' },
            h('button', { class: 'btn', onclick: () => step(1) }, '+1 made'),
            h('button', { class: 'btn', onclick: () => step(-1), disabled: b.made === 0 }, '−1'),
            h('button', { class: 'btn', onclick: undo, disabled: st.undo.length === 0 }, 'Undo last'),
          ),
        )
      : h('section', { class: 'k-now empty' }, h('div', { class: 'k-kind' }, checks.length ? 'Read the notes above' : 'All made'), h('p', {}, 'New orders appear here by themselves.')),
    h(
      'aside',
      { class: 'k-list' },
      st.data.slots
        .map((s) => ({ s, list: rest.filter((x) => x.slot_id === s.id) }))
        .filter((g) => g.list.length)
        .map(({ s, list }) => [
          h('h2', { class: s.id === now ? 'on' : '' }, s.label, ' ', h('small', {}, `${list.reduce((n, x) => n + x.qty - x.made, 0)} more`)),
          list.map((x) =>
            h(
              'button',
              { class: `k-row v-${x.variant.toLowerCase()}`, onclick: () => ((st.at = bid(x)), render()) },
              h('b', {}, String(x.qty - x.made)),
              h('span', {}, h('strong', {}, VARIANT[x.variant]), x.custom && h('span', { class: 'k-rowopts' }, words(x))),
            ),
          ),
        ]),
    ),
  );
}

document.addEventListener('keydown', (e) => {
  if (st.view !== 'kitchen' || !st.data || e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
  if (document.querySelector('.sheet-bg') || /INPUT|SELECT|TEXTAREA/.test(document.activeElement?.tagName ?? '')) return;
  const run = { Enter: done, ' ': done, PageDown: done, ArrowRight: next, PageUp: next, '+': () => step(1), ArrowUp: () => step(1), '-': () => step(-1), ArrowDown: () => step(-1), Backspace: undo }[e.key];
  if (!run) return;
  e.preventDefault(); // also stops Enter from pressing a focused button a second time
  run();
});

// ---------- Shared bits ----------
function shown(list) {
  const q = st.q.trim().toLowerCase();
  // While searching, look at every pickup time: people come early and late.
  return list.filter((o) => (q ? [o.code, o.name, o.collector || '', o.phone.replace(/\D/g, ''), o.order_no].some((s) => s.toLowerCase().includes(q)) : !st.slot || o.slot_id === st.slot));
}
function bySlot(list, draw) {
  return st.data.slots
    .map((s) => ({ s, list: list.filter((o) => o.slot_id === s.id) }))
    .filter((g) => g.list.length)
    .map(({ s, list: l }) => h('section', {}, h('h2', { class: 'sv-slot' }, s.label, ' ', h('small', {}, `${l.length} order${l.length === 1 ? '' : 's'}`)), l.map(draw)));
}
const flags = (o) => [
  o.clash && h('span', { class: 'pill warn' }, `Same name: phone ends ${o.phone_end}`),
  o.also.length > 0 && h('span', { class: 'pill info' }, `Also has ${o.also.join(', ')}: give together`),
];

// ---------- Packing ----------
function packing() {
  const list = shown(st.data.orders.filter((o) => o.status === 'PLACED'));
  const ready = shown(st.data.orders.filter((o) => o.status === 'READY'));
  const action = (o, name) => act(() => api('POST', `/api/admin/orders/${o.id}/actions/${name}`, {}));
  return h(
    'div',
    { class: 'sv-list' },
    bySlot(list, (o) => {
      const left = o.items.filter((i) => !i.packed).length;
      return h(
        'article',
        { class: 'sv-card' },
        h('div', { class: 'row between' }, h('div', {}, h('span', { class: 'sv-code' }, o.code), ' ', h('strong', { class: 'sv-name' }, o.name)), h('span', { class: `pill ${o.made >= o.mains ? 'ok' : 'muted'}` }, `${o.made}/${o.mains} made`)),
        h('div', { class: 'row wrap-row' }, flags(o), o.bags > 1 && h('span', { class: 'pill info' }, `${o.bags} bags`), o.collector && h('span', { class: 'small' }, `For: ${o.collector}`)),
        o.check
          ? h('button', { class: 'btn danger', onclick: () => openNotes(o.id, load).catch((e) => toast(e.message, true)) }, 'Read the customer’s note first')
          : o.note && h('p', { class: 'note' }, `“${o.note}”`),
        o.items.map((i) =>
          h(
            'button',
            {
              class: `sv-item${i.packed ? ' on' : ''}`,
              'aria-pressed': String(i.packed),
              onclick: () => act(() => api('POST', `/api/admin/orders/${o.id}/packed`, { item_id: i.id, packed: !i.packed })),
            },
            h('span', { class: 'sv-box' }, i.packed ? '✓' : ''),
            h(
              'span',
              {},
              h('strong', {}, `${i.qty} × ${i.name}`),
              i.gift && h('span', { class: 'pill ok' }, 'Free'),
              i.split ? i.split.map((s) => h('span', { class: 'sv-mods' }, s)) : i.mods && h('span', { class: 'sv-mods' }, i.mods),
              i.comment && h('span', { class: 'note' }, `“${i.comment}”`),
            ),
            i.marks.length > 0 && h('span', { class: 'sv-marks' }, i.marks.map((m) => h('span', {}, `${i.marks.length > 1 || m.qty > 1 ? `${m.qty}× ` : ''}`, h('b', {}, m.mark)))),
          ),
        ),
        h('button', { class: 'btn ok block big', disabled: left > 0 || o.check, onclick: () => act(async () => (await api('POST', `/api/admin/orders/${o.id}/ready`, {}), toast(`${o.code} ${o.name} is ready.`))) }, left ? `${left} still to tick` : 'Bag closed: READY'),
      );
    }),
    list.length === 0 && h('p', { class: 'center muted' }, st.q ? 'No order waiting to be packed matches.' : 'Nothing waiting to be packed.'),
    ready.length > 0 &&
      h(
        'details',
        { class: 'box' },
        h('summary', {}, `Ready on the table: ${ready.length}`),
        ready.map((o) => h('div', { class: 'row between sv-ready' }, h('span', {}, h('b', {}, o.code), ` ${o.name} · ${slotLabel(o.slot_id)}`), h('button', { class: 'btn sm', onclick: () => action(o, 'undo_ready') }, 'Not ready'))),
      ),
  );
}

// ---------- Pickup (same rows and order as the printed checklist) ----------
function pay(o) {
  if (o.payment_status === 'PAID') return h('span', { class: 'pill ok' }, `Paid${o.paid_method ? (o.paid_method === 'CASH' ? ' · cash' : ' · transfer') : ''}`);
  if (o.payment_status === 'PROOF_RECEIVED') return h('span', { class: 'pill warn' }, `Check transfer ${money(o.total_cents)}`);
  return h('span', { class: 'pill alert' }, `To pay ${money(o.total_cents)}`);
}

function checklist() {
  const post = (o, name, body = {}) => api('POST', `/api/admin/orders/${o.id}/actions/${name}`, body);
  const hand = (o, name, body) => {
    if (o.status === 'PLACED' && !confirm(`${o.code} ${o.name} is not marked packed yet.\nHand it over anyway?`)) return;
    act(async () => {
      await post(o, name, body);
      const paid = name === 'pay_and_collect';
      toast(`${o.code} ${o.name}: ${paid ? `${money(o.total_cents)} ${body.method === 'CASH' ? 'cash' : 'transfer'}, ` : ''}collected.`, false, {
        label: 'Undo',
        run: () =>
          act(async () => {
            await post(o, 'undo_collected');
            if (paid) await post(o, 'mark_unpaid');
            if (o.status === 'PLACED') await post(o, 'undo_ready');
          }),
      });
    });
  };
  const found = shown(st.data.orders);
  const open = found.filter((o) => o.status !== 'COLLECTED');
  const gone = found.filter((o) => o.status === 'COLLECTED');
  const row = (o) =>
    h(
      'article',
      { class: `sv-card sv-pick${o.status === 'COLLECTED' ? ' gone' : ''}` },
      h(
        'div',
        { class: 'row between' },
        h('div', {}, h('span', { class: 'sv-code' }, o.code), ' ', h('strong', { class: 'sv-name' }, o.name), o.collector && h('div', { class: 'small' }, `Collected by: ${o.collector}`)),
        h('div', { class: 'sv-right' }, pay(o), h('div', { class: 'small' }, o.status === 'PLACED' ? 'not packed yet' : o.status === 'READY' ? 'ready' : 'collected')),
      ),
      h('div', { class: 'row wrap-row' }, flags(o)),
      o.admin_note && h('p', { class: 'note' }, `Staff note: ${o.admin_note}`),
      h('ul', { class: 'sv-food' }, o.items.map((i) => h('li', {}, `${i.qty} × ${i.name}${i.mods ? ` (${i.mods})` : ''}${i.gift ? ' · free' : ''}`))),
      o.status === 'COLLECTED'
        ? o.payment_status !== 'PAID' &&
            h(
              'div',
              { class: 'sv-act' },
              h('button', { class: 'btn ok', onclick: () => act(() => post(o, 'mark_paid', { method: 'CASH' })) }, 'Now paid cash'),
              h('button', { class: 'btn ok', onclick: () => act(() => post(o, 'mark_paid', { method: 'BANK_TRANSFER' })) }, 'Now paid transfer'),
            )
        : o.payment_status === 'PAID'
          ? h('div', { class: 'sv-act' }, h('button', { class: 'btn ok big', onclick: () => hand(o, 'mark_collected', {}) }, 'Collected'))
          : [
              h(
                'div',
                { class: 'sv-act' },
                h('button', { class: 'btn ok big', onclick: () => hand(o, 'pay_and_collect', { method: 'CASH' }) }, 'Paid cash + collected'),
                h('button', { class: 'btn dark big', onclick: () => hand(o, 'pay_and_collect', { method: 'BANK_TRANSFER' }) }, o.payment_status === 'PROOF_RECEIVED' ? 'Seen in bank + collected' : 'Transfer seen + collected'),
              ),
              h(
                'div',
                { class: 'sv-act' },
                o.payment_status === 'UNPAID' && h('button', { class: 'btn sm', onclick: () => act(() => post(o, 'claim_transfer')) }, 'Says they transferred: check it'),
                h(
                  'button',
                  {
                    class: 'btn sm',
                    onclick: () => {
                      const reason = prompt(`Hand over ${o.code} ${o.name} WITHOUT payment (${money(o.total_cents)})?\nWrite who agreed and why:`);
                      if (reason && reason.trim()) hand(o, 'collect_unpaid', { reason: reason.trim() });
                    },
                  },
                  'Give now, pay later…',
                ),
              ),
            ],
      h('a', { class: 'small', href: `/admin#order-${o.id}` }, 'Open full order'),
    );
  const owed = open.filter((o) => o.payment_status !== 'PAID').reduce((n, o) => n + o.total_cents, 0);
  const pages = `/admin/runs/${runId}/checklist${st.slot ? `?slot=${st.slot}` : ''}`;
  return h(
    'div',
    { class: 'sv-list' },
    h('div', { class: 'row between wrap-row' }, h('strong', {}, `${open.length} to collect · ${money(owed)} to pay`), h('a', { class: 'btn sm', href: pages }, 'Print paper list')),
    bySlot(open, row),
    open.length === 0 && h('p', { class: 'center muted' }, st.q ? 'Nobody waiting matches. Check Collected below.' : 'Everyone has collected.'),
    gone.length > 0 &&
      h('details', { class: 'box', ...(st.showGone || st.q ? { open: true } : {}), ontoggle: (e) => (st.showGone = e.target.open) }, h('summary', {}, `Collected: ${gone.length}`), gone.map(row)),
  );
}

// ---------- Frame ----------
const body = h('main', {});
const bar = h('header', { class: 'sv-bar' });
const search = h('input', {
  class: 'search',
  type: 'search',
  placeholder: 'Name, phone or code',
  'aria-label': 'Search by name, phone, code or collector',
  oninput: (e) => ((st.q = e.target.value), draw()),
});
const tools = h('div', { class: 'sv-tools' });

function go(view) {
  st.view = view;
  history.replaceState(null, '', `?run=${runId}&view=${view}${st.slot ? `&slot=${st.slot}` : ''}`);
  render();
  scrollTo(0, 0);
}
function askName() {
  const v = prompt('Who is using this device? The name is saved with every tap.', staff.get());
  if (v !== null) staff.set(v);
  render();
}

function draw() {
  body.replaceChildren(st.view === 'kitchen' ? kitchen() : st.view === 'packing' ? packing() : checklist());
}
function render() {
  if (!st.data) {
    root.replaceChildren(h('p', { class: 'center error' }, 'Can’t load the run. Check the internet; trying again by itself…'));
    return;
  }
  document.body.className = `service view-${st.view}${st.busy ? ' busy' : ''}`;
  bar.replaceChildren(
    ...[
      h('a', { href: '/admin', class: 'sv-back' }, '←'),
      h('nav', {}, Object.entries(VIEWS).map(([v, l]) => h('button', { class: v === st.view ? 'on' : '', onclick: () => go(v) }, l))),
      h('button', { class: 'sv-staff', onclick: askName }, staff.get() || 'Your name?'),
      h('span', { class: `sv-live${st.offline ? ' off' : ''}`, role: 'status' }, st.offline ? `NO CONNECTION since ${st.ok ? time(st.ok) : 'start'}: use the paper` : `Live ${st.ok ? time(st.ok) : ''}`),
    ],
  );
  tools.replaceChildren(
    ...[{ id: null, label: 'All times' }, ...st.data.slots].map((s) =>
      h('button', { class: `chip${st.slot === s.id ? ' on' : ''}`, onclick: () => ((st.slot = s.id), (st.at = null), go(st.view)) }, s.label),
    ),
  );
  search.hidden = st.view === 'kitchen';
  if (!body.isConnected) root.replaceChildren(bar, tools, search, body);
  draw();
}

await load();
let polls = 0;
setInterval(() => {
  polls++;
  if (st.busy || document.querySelector('.sheet-bg') || (document.hidden && polls % 6)) return;
  load();
}, 5000);
document.addEventListener('visibilitychange', () => !document.hidden && load());
// Keep the kitchen monitor awake where the browser allows it.
const awake = () => navigator.wakeLock?.request('screen').catch(() => null);
awake();
document.addEventListener('visibilitychange', () => !document.hidden && awake());
