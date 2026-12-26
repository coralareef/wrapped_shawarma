/* Wrapped owner dashboard. Talks to /api/admin/* (same order engine as the shop). */
(() => {
  'use strict';
  const root = document.getElementById('admin-root');
  const cfg = JSON.parse(document.getElementById('admin-config').textContent);
  const st = { runs: [], runId: null, dash: null, tab: 'orders', filter: null, q: '', menu: null, customers: null, settings: null };

  // ---------- helpers ----------
  function h(tag, attrs, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v === false || v === null || v === undefined) continue;
      if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else if (k === 'class') el.className = v;
      else if (k === 'value' && (tag === 'input' || tag === 'select' || tag === 'textarea')) el.value = v;
      else el.setAttribute(k, v === true ? '' : v);
    }
    for (const kid of kids.flat(2)) if (kid !== null && kid !== undefined && kid !== false) el.append(kid.nodeType ? kid : String(kid));
    if (tag === 'select' && attrs && attrs.value !== undefined) el.value = attrs.value;
    return el;
  }
  const money = (c) => `B$${(c / 100).toFixed(2)}`;
  const when = (iso) =>
    iso ? new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true, timeZone: 'Asia/Brunei' }) : '';
  /** ISO -> "YYYY-MM-DDTHH:MM" in Brunei time for <input type=datetime-local> */
  const toLocalInput = (iso) => (iso ? new Date(Date.parse(iso) + 8 * 3600e3).toISOString().slice(0, 16) : '');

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
    document.querySelectorAll('.toast').forEach((x) => x.remove());
    const t = h('div', { class: `toast${err ? ' err' : ''}`, role: 'status' }, msg);
    document.body.append(t);
    setTimeout(() => t.remove(), err ? 5000 : 2500);
  }
  async function guard(fn) {
    try {
      return await fn();
    } catch (e) {
      toast(e.message, true);
    }
  }

  const PAY = {
    PAID: ['Paid', 'ok'],
    PROOF_RECEIVED: ['Check transfer', 'warn'],
    UNPAID: ['Unpaid', 'alert'],
    REFUNDED: ['Refunded', 'muted'],
  };
  function payPill(o) {
    if (o.payment_status === 'PAID' && o.paid_method) return h('span', { class: 'pill ok' }, o.paid_method === 'CASH' ? 'Paid · cash' : 'Paid · transfer');
    if (o.payment_method === 'CASH' && o.payment_status === 'UNPAID') return h('span', { class: 'pill info' }, 'Cash due');
    const [t, c] = PAY[o.payment_status];
    return h('span', { class: `pill ${c}` }, t);
  }
  const STATUS = { PLACED: ['Placed', ''], READY: ['Ready', 'info'], COLLECTED: ['Collected', 'ok'], CANCELLED: ['Cancelled', 'muted'] };
  const statusPill = (o) => h('span', { class: `pill ${STATUS[o.order_status][1]}` }, STATUS[o.order_status][0]);

  // ---------- data ----------
  async function loadRuns() {
    const { runs } = await api('GET', '/api/admin/runs');
    st.runs = runs;
    const saved = Number(localStorage.getItem('wrapped_admin_run'));
    if (!runs.some((r) => r.id === st.runId)) {
      st.runId = (runs.find((r) => r.id === saved) || runs.find((r) => r.status === 'OPEN') || runs[0] || {}).id || null;
    }
  }
  async function loadDash() {
    if (!st.runId) {
      st.dash = null;
      return;
    }
    st.dash = await api('GET', `/api/admin/runs/${st.runId}/dashboard`);
    if (st.filter === null) st.filter = st.dash.orders.some(isVerify) ? 'verify' : 'active';
  }
  async function refresh() {
    await loadRuns();
    await loadDash();
    render();
  }

  // ---------- filters ----------
  const isVerify = (o) => o.payment_status === 'PROOF_RECEIVED' && o.order_status !== 'CANCELLED';
  const FILTERS = [
    ['verify', 'To verify', isVerify],
    ['notes', 'Read notes', (o) => o.check_notes],
    ['unpaid', 'Unpaid', (o) => o.payment_method === 'BANK_TRANSFER' && o.payment_status === 'UNPAID' && o.order_status !== 'CANCELLED'],
    ['active', 'To collect', (o) => o.order_status === 'PLACED' || o.order_status === 'READY'],
    ['ready', 'Ready', (o) => o.order_status === 'READY'],
    ['owed', 'Collected, not paid', (o) => o.order_status === 'COLLECTED' && (o.payment_status === 'UNPAID' || o.payment_status === 'PROOF_RECEIVED')],
    ['collected', 'Collected', (o) => o.order_status === 'COLLECTED'],
    ['cancelled', 'Cancelled', (o) => o.order_status === 'CANCELLED'],
    ['all', 'All', () => true],
  ];

  // ---------- render ----------
  function render() {
    const top = h(
      'header',
      { class: 'atop' },
      h('a', { href: '/', target: '_blank', rel: 'noopener', title: 'Open shop' }, logo()),
      h('strong', {}, 'Wrapped'),
      st.runs.length
        ? h(
            'select',
            {
              'aria-label': 'Run',
              value: String(st.runId),
              onchange: (e) => {
                st.runId = Number(e.target.value);
                localStorage.setItem('wrapped_admin_run', st.runId);
                st.filter = null;
                guard(async () => (await loadDash(), render()));
              },
            },
            st.runs.map((r) => h('option', { value: String(r.id) }, `${r.event_date} · ${r.name} (${r.status.toLowerCase()})`)),
          )
        : null,
      h('span', { class: 'grow' }),
      h(
        'button',
        {
          class: 'btn sm',
          id: 'staff-name',
          onclick: () => {
            const v = prompt('Who is using this device? The name is saved with every change.', localStorage.getItem('wrapped.staff') || '');
            if (v !== null) localStorage.setItem('wrapped.staff', v.trim().slice(0, 30));
            render();
          },
        },
        localStorage.getItem('wrapped.staff') || 'Your name?',
      ),
      st.runId ? h('a', { href: `/admin/service?run=${st.runId}&view=checklist`, class: 'btn sm', id: 'open-service' }, 'Run day') : null,
      h('a', { href: '/admin/pos', class: 'btn sm', id: 'open-till' }, '🧾 Till'),
      st.runId ? h('a', { href: `/admin/new-order?run=${st.runId}`, class: 'btn sm primary' }, '+ Order') : null,
      h('a', { href: '/admin/logout' }, 'Log out'),
    );
    const main = h('main', { class: 'amain' });
    if (!st.runs.length) {
      main.append(h('div', { class: 'card' }, h('h2', {}, 'Welcome! Create your first Run'), h('p', { class: 'muted' }, 'A Run is one pop-up pickup day with a wrap limit (e.g. 200).'), newRunForm()));
    } else if (st.dash) {
      main.append(runCard(), tabs(), tabBody());
    }
    root.replaceChildren(top, main);
  }

  function logo() {
    return h('img', { src: '/brand/cat-wrap.png', alt: 'Wrapped', class: 'logo' });
  }

  function runCard() {
    const { run, money: m } = st.dash;
    const pct = run.capacity ? Math.round((run.booked / run.capacity) * 100) : 0;
    const setStatus = (status, confirmMsg) => () => {
      if (confirmMsg && !confirm(confirmMsg)) return;
      guard(async () => {
        await api('PATCH', `/api/admin/runs/${run.id}`, { status });
        toast(`Run is now ${status.toLowerCase()}`);
        await refresh();
      });
    };
    const statusButtons = {
      DRAFT: [h('button', { class: 'btn ok sm', onclick: setStatus('OPEN', 'Open preorders? The shop will start taking orders.') }, 'Open preorders')],
      OPEN: [h('button', { class: 'btn dark sm', onclick: setStatus('CLOSED', 'Close preorders? The shop will stop taking new orders.') }, 'Close preorders')],
      CLOSED: [
        h('button', { class: 'btn sm', onclick: setStatus('OPEN') }, 'Reopen'),
        h('button', { class: 'btn dark sm', onclick: setStatus('COMPLETED', 'Mark this run completed?') }, 'Mark completed'),
      ],
      COMPLETED: [h('button', { class: 'btn sm', onclick: setStatus('CLOSED') }, 'Reopen run')],
    }[run.status];
    const shopNote =
      run.status === 'OPEN'
        ? run.availability === 'OPEN'
          ? 'Shop is taking orders'
          : run.availability === 'NOT_YET_OPEN'
            ? `Shop opens ${run.opens_at_label}`
            : run.availability === 'SOLD_OUT'
              ? 'Sold out'
              : 'Order window has closed'
        : run.status === 'DRAFT'
          ? 'Not visible to customers yet'
          : 'Not taking web orders';
    return h(
      'section',
      { class: 'card' },
      h(
        'div',
        { class: 'row between wrap-row' },
        h('div', {}, h('h2', { style: 'margin:0' }, run.name), h('div', { class: 'muted small' }, `${run.event_date_label} · ${shopNote}${run.closes_at_label ? ` · closes ${run.closes_at_label}` : ''}`)),
        h('div', { class: 'row wrap-row' }, h('span', { class: `pill ${run.status === 'OPEN' ? 'ok' : 'muted'}` }, run.status), statusButtons),
      ),
      h(
        'div',
        { class: 'row between', style: 'margin-top:.8rem' },
        h('strong', { style: 'font-size:1.4rem' }, `${run.left} WRAPS LEFT`),
        h('span', { class: 'muted' }, `${run.booked} / ${run.capacity} booked`),
      ),
      run.chicken.capacity === null
        ? h('p', { class: 'notice small', id: 'chicken-unset' }, `Chicken limit is not set, so the shop could sell more meat than you have (${run.chicken.booked} portions sold so far). Set it in Run & slots.`)
        : h('div', { class: 'muted small', id: 'chicken-line' }, `Chicken: ${run.chicken.left} of ${run.chicken.capacity} portions left. Extra Meat uses 2.`),
      h('div', { class: 'meter', style: 'margin-top:.3rem' }, h('span', { style: `width:${Math.min(pct, 100)}%` })),
      h(
        'div',
        { class: 'tiles' },
        tile('Orders', m.orders),
        tile('Sales', money(m.gross_cents)),
        tile('Paid', money(m.paid_cents)),
        tile('To verify', money(m.proof_received_cents)),
        tile('Unpaid transfer', money(m.unpaid_transfer_cents)),
        tile('Cash due', money(m.cash_due_cents)),
      ),
      h(
        'p',
        { class: 'muted small', id: 'money-split' },
        `Received: ${money(m.paid_cash_cents)} cash · ${money(m.paid_transfer_cents)} transfer${m.paid_unknown_cents ? ` · ${money(m.paid_unknown_cents)} from before this was recorded` : ''}.`,
        m.owed_after_handover_cents ? h('strong', { class: 'error' }, ` ${money(m.owed_after_handover_cents)} handed over but not paid.`) : null,
      ),
    );
  }
  const tile = (k, v, big) => h('div', { class: `tile${big ? ' big' : ''}` }, h('div', { class: 'k' }, k), h('div', { class: 'v' }, v));

  function tabs() {
    const verify = st.dash.orders.filter(isVerify).length;
    return h(
      'nav',
      { class: 'tabs' },
      [
        ['orders', `Orders${verify ? ` (${verify} to verify)` : ''}`],
        ['kitchen', 'Kitchen'],
        ['run', 'Run & slots'],
        ['menu', 'Menu'],
        ['customers', 'Regulars'],
        ['settings', 'Settings'],
      ].map(([k, label]) => h('button', { class: st.tab === k ? 'on' : '', onclick: () => ((st.tab = k), render(), k === 'menu' && loadMenu(), k === 'customers' && loadCustomers(), k === 'settings' && loadSettings()) }, label)),
    );
  }
  function tabBody() {
    if (st.tab === 'kitchen') return kitchenTab();
    if (st.tab === 'run') return runTab();
    if (st.tab === 'menu') return menuTab();
    if (st.tab === 'customers') return customersTab();
    if (st.tab === 'settings') return settingsTab();
    return ordersTab();
  }

  // ---------- orders ----------
  function ordersTab() {
    const orders = st.dash.orders;
    const fdef = FILTERS.find((f) => f[0] === st.filter) || FILTERS[2];
    const q = st.q.trim().toLowerCase();
    const list = orders
      .filter(fdef[2])
      .filter((o) => !q || [o.order_no, o.customer_name, o.customer_phone, o.pickup_code, o.collector_name || ''].some((s) => String(s).toLowerCase().includes(q)));
    const listEl = h(
      'div',
      { class: 'olist' },
      list.length ? list.map(orderCard) : h('p', { class: 'muted center' }, 'No orders here.'),
    );
    return h(
      'section',
      {},
      h(
        'div',
        { class: 'actions' },
        h('a', { class: 'btn dark', id: 'print-receipts', href: `/admin/print?run=${st.dash.run.id}` }, '🖨 Print receipts'),
        h('a', { class: 'btn', href: '/api/admin/backup.json' }, '⬇ Full backup'),
      ),
      h(
        'div',
        { class: 'chips', style: 'margin-bottom:.5rem' },
        FILTERS.map(([k, label, fn]) => {
          const n = orders.filter(fn).length;
          return h('button', { class: `chip${fdef[0] === k ? ' on' : ''}`, onclick: () => ((st.filter = k), render()) }, `${label} ${n}`);
        }),
      ),
      h('input', {
        class: 'search',
        type: 'search',
        placeholder: 'Search pickup code, name, phone…',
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
      listEl,
    );
  }
  function orderCard(o) {
    return h(
      'button',
      { class: 'ocard', type: 'button', onclick: () => openOrder(o.id) },
      h('div', {}, h('span', { class: 'code' }, o.pickup_code), ' ', h('strong', {}, o.customer_name), o.collector_type !== 'SELF' ? h('span', { class: 'muted small' }, ` → ${o.collector_name || o.collector_type.toLowerCase()}`) : null),
      h('div', { class: 'pills' }, payPill(o), statusPill(o)),
      h(
        'div',
        { class: 'row wrap-row small' },
        h('span', { class: 'muted' }, `${o.slot_label} · ${o.order_no}`),
        o.check_notes ? h('span', { class: 'pill warn' }, 'Read note') : null,
        o.same_person ? h('span', { class: 'pill info' }, 'Has another order') : null,
        o.name_clash && !o.same_person ? h('span', { class: 'pill muted' }, 'Same name as another') : null,
      ),
      h('div', { class: 'small', style: 'text-align:right' }, h('strong', {}, money(o.total_cents)), ` · ${o.total_wraps}w`, o.proofs ? ' · 🧾' : '', o.has_notes && !o.check_notes ? ' · 📝' : '', o.bag_count > 1 ? ` · ${o.bag_count} bags` : ''),
      h('div', { class: 'its' }, o.items),
    );
  }

  // ---------- order detail ----------
  let modal = null;
  function closeModal() {
    if (!modal) return;
    modal.remove();
    modal = null;
    document.body.style.overflow = '';
    if (location.hash.startsWith('#order-')) history.replaceState(null, '', location.pathname);
  }
  document.addEventListener('keydown', (e) => e.key === 'Escape' && closeModal());

  async function openOrder(id) {
    const d = await guard(() => api('GET', `/api/admin/orders/${id}`));
    if (!d) return;
    history.replaceState(null, '', `#order-${id}`);
    showOrder(d);
  }

  function showOrder(d) {
    const o = d.order;
    const sheetEl = h('div', { class: 'sheet', role: 'dialog', 'aria-modal': 'true' });
    const bg = h('div', { class: 'sheet-bg', onclick: (e) => e.target === bg && closeModal() }, sheetEl);
    if (modal) modal.remove();
    modal = bg;
    document.body.append(bg);
    document.body.style.overflow = 'hidden';

    const act = (action, opts = {}) => async () => {
      let reason;
      if (opts.confirm && !confirm(opts.confirm)) return;
      if (opts.prompt) {
        reason = prompt(opts.prompt, '');
        if (reason === null) return;
      }
      const res = await guard(async () => {
        let r;
        for (const a of Array.isArray(action) ? action : [action]) r = await api('POST', `/api/admin/orders/${o.id}/actions/${a}`, { reason: reason || null, method: opts.method || null });
        return r;
      });
      if (res) {
        toast(opts.done || 'Updated');
        showOrder(res);
        guard(async () => (await loadDash(), renderKeepModal()));
      }
    };

    const reloadBehind = () => guard(async () => (await loadDash(), renderKeepModal()));
    const extra = (url, body, done) =>
      guard(async () => {
        const r = await api('POST', url, body);
        toast(done);
        showOrder(r);
        await reloadBehind();
      });
    function giftBox() {
      const item = h('select', { 'aria-label': 'Free item' }, d.gift_items.map((m) => h('option', { value: m.code }, m.name)));
      const give = (reason) => () => extra(`/api/admin/orders/${o.id}/gift`, { item_code: reason === 'LOYALTY' ? 'GARLIC_SAUCE_TUB' : item.value, reason }, 'Free item added: the kitchen will see it');
      return h(
        'details',
        { class: 'box', id: 'gift-box' },
        h('summary', {}, 'Staff only: add a free item'),
        h('div', { class: 'row wrap-row', style: 'margin-top:.5rem' }, item, h('button', { class: 'btn sm', onclick: give('COMPLIMENTARY') }, 'Add free (birthday, sorry, thank you)'), d.customer && d.customer.rewards > 0 ? h('button', { class: 'btn sm ok', onclick: give('LOYALTY') }, 'Card full: give free garlic tub') : null),
        h('p', { class: 'muted small' }, 'B$0.00 for the customer. It still uses a wrap and chicken, and goes on the kitchen screen and stickers.'),
      );
    }

    const active = o.order_status === 'PLACED' || o.order_status === 'READY';
    const payBtns = [];
    const unpaid = o.payment_status === 'UNPAID' || o.payment_status === 'PROOF_RECEIVED';
    const bankCheck = `Have you seen ${money(o.total_cents)} in the bank app?`;
    if ((active || o.order_status === 'COLLECTED') && unpaid) {
      payBtns.push(
        h('button', { class: 'btn ok', id: 'paid-transfer', onclick: act('mark_paid', { done: 'Paid by transfer', method: 'BANK_TRANSFER', confirm: o.payment_status === 'UNPAID' ? bankCheck : null }) }, 'Transfer seen in bank'),
        h('button', { class: 'btn ok', id: 'paid-cash', onclick: act('mark_paid', { done: 'Paid cash', method: 'CASH' }) }, 'Paid cash'),
      );
      if (o.payment_status === 'UNPAID') payBtns.push(h('button', { class: 'btn', onclick: act('claim_transfer', { done: 'On the “to verify” list' }) }, 'Says they transferred'));
    }
    if (o.payment_status === 'PROOF_RECEIVED') payBtns.push(h('button', { class: 'btn danger', onclick: act('reject_proof', { prompt: 'Reason (sent to nobody, kept in history):', done: 'Back to unpaid' }) }, 'Money not found'));
    if (o.payment_status === 'PAID' && active) payBtns.push(h('button', { class: 'btn sm', onclick: act('mark_unpaid', { confirm: 'Set back to unpaid?' }) }, 'Undo paid'));
    if (o.order_status === 'CANCELLED' && (o.payment_status === 'PAID' || o.payment_status === 'PROOF_RECEIVED'))
      payBtns.push(h('button', { class: 'btn', onclick: act('mark_refunded', { confirm: 'Mark as refunded (you already sent the money back)?' }) }, 'Mark refunded'));

    const fulBtns = [];
    if (o.order_status === 'PLACED') fulBtns.push(h('button', { class: 'btn', onclick: act('mark_ready', { done: 'Marked ready' }) }, 'Mark ready'));
    if (o.order_status === 'READY') fulBtns.push(h('button', { class: 'btn sm', onclick: act('undo_ready') }, 'Undo ready'));
    if (active && o.payment_status === 'PAID') fulBtns.push(h('button', { class: 'btn primary', onclick: act('mark_collected', { done: 'Collected ✓' }) }, '✓ Collected'));
    if (active && unpaid)
      fulBtns.push(
        h('button', { class: 'btn primary', id: 'cash-collected', onclick: act('pay_and_collect', { done: 'Cash received + collected', method: 'CASH' }) }, `Cash ${money(o.total_cents)} + collected`),
        h('button', { class: 'btn sm', onclick: act('collect_unpaid', { prompt: `Hand over WITHOUT payment (${money(o.total_cents)})? Write who agreed and why:`, done: 'Collected, still to pay' }) }, 'Give now, pay later…'),
      );
    if (o.order_status === 'COLLECTED') fulBtns.push(h('button', { class: 'btn sm', onclick: act('undo_collected', { confirm: 'Undo collected?' }) }, 'Undo collected'));
    if (active) fulBtns.push(h('button', { class: 'btn danger', onclick: act('cancel', { prompt: 'Cancel this order? It frees its wraps. Reason (optional):', done: 'Cancelled — wraps released' }) }, 'Cancel order'));

    const slotSel = h(
      'select',
      { value: String(o.slot_id) },
      d.slots.map((s) => h('option', { value: String(s.id) }, `${s.label} (${s.left} left)`)),
    );
    const f = {
      customer_name: h('input', { type: 'text', value: o.customer_name, maxlength: '60' }),
      customer_phone: h('input', { type: 'tel', value: o.customer_phone || '', maxlength: '30' }),
      collector_type: h('select', { value: o.collector_type }, ['SELF', 'FRIEND', 'DRIVER'].map((v) => h('option', { value: v }, v.toLowerCase()))),
      collector_name: h('input', { type: 'text', value: o.collector_name || '', maxlength: '60' }),
      collector_phone: h('input', { type: 'tel', value: o.collector_phone || '', maxlength: '30' }),
      bag_count: h('input', { type: 'number', min: '1', max: '26', value: String(o.bag_count) }),
      admin_note: h('textarea', { maxlength: '500' }, o.admin_note || ''),
    };
    const saveEdits = () =>
      guard(async () => {
        const body = {
          customer_name: f.customer_name.value.trim(),
          customer_phone: f.customer_phone.value.trim(),
          collector_type: f.collector_type.value,
          collector_name: f.collector_name.value.trim() || null,
          collector_phone: f.collector_phone.value.trim() || null,
          bag_count: Number(f.bag_count.value) || 1,
          admin_note: f.admin_note.value.trim() || null,
        };
        if (Number(slotSel.value) !== o.slot_id) body.slot_id = Number(slotSel.value);
        const res = await api('PATCH', `/api/admin/orders/${o.id}`, body);
        toast('Saved');
        showOrder(res);
        await loadDash();
        renderKeepModal();
      });
    const fld = (label, el) => h('label', { class: 'field' }, label, el);

    const add = (...kids) => sheetEl.append(...kids.filter((k) => k !== null && k !== undefined && k !== false));
    add(
      h(
        'div',
        { class: 'sheet-head' },
        h('div', {}, h('h2', {}, d.walk_in ? o.order_no : `${o.pickup_code} · ${o.customer_name}`), h('div', { class: 'row wrap-row' }, payPill(o), statusPill(o), h('span', { class: 'muted small' }, `${o.order_no} · ${o.source === 'ADMIN' ? 'manual' : 'web'} · ${when(o.created_at)}`))),
        h('button', { class: 'x', onclick: closeModal, 'aria-label': 'Close' }, '×'),
      ),
      h(
        'div',
        { class: 'grid2' },
        h(
          'div',
          {},
          h('div', { class: 'muted small' }, 'Customer'),
          h('strong', {}, o.customer_name),
          o.phone_display ? h('div', {}, o.phone_display) : null,
          o.collector_type !== 'SELF' ? h('div', { class: 'small' }, `Collector (${o.collector_type.toLowerCase()}): ${o.collector_name || ''} ${o.collector_phone ? '+' + o.collector_phone : ''}`) : null,
          d.walk_in
            ? h('div', { style: 'margin-top:.5rem' }, h('strong', {}, 'Counter sale'), ` · ${when(o.created_at)}`)
            : h('div', { style: 'margin-top:.5rem' }, h('span', { class: 'muted small' }, 'Pickup '), h('strong', {}, o.slot_label), o.bag_count > 1 ? ` · ${o.bag_count} bags` : ''),
        ),
        d.walk_in ? null : h('div', {}, h('div', { class: 'muted small' }, 'Pickup code (ask collector)'), h('div', { class: 'code-big' }, o.pickup_code)),
      ),
      d.customer && (d.customer.visits > 0 || d.customer.loyalty_on)
        ? h(
            'p',
            { class: 'small', id: 'regular-line' },
            `Collected on ${d.customer.visits} run${d.customer.visits === 1 ? '' : 's'} before · ${d.customer.wraps} wraps so far`,
            d.customer.loyalty_on ? (d.customer.rewards ? h('strong', {}, ` · ${d.customer.rewards} free garlic tub${d.customer.rewards === 1 ? '' : 's'} to give`) : ` · card ${d.customer.card.filled} of ${d.customer.card.size}, ${d.customer.to_next} more run${d.customer.to_next === 1 ? '' : 's'} for a free garlic tub`) : null,
          )
        : null,
      active && d.same_person.length
        ? h(
            'div',
            { class: 'notice', id: 'same-person' },
            h('strong', {}, 'Same phone number, more than one order'),
            d.same_person.map((x) =>
              h(
                'div',
                { class: 'row between wrap-row', style: 'margin-top:.4rem' },
                h('span', {}, h('b', {}, x.pickup_code), ` ${x.customer_name} · ${x.slot_label} · ${money(x.total_cents)}`),
                x.cant_merge
                  ? h('span', { class: 'small' }, `Hand over together. ${x.cant_merge}`)
                  : h(
                      'button',
                      {
                        class: 'btn sm dark',
                        onclick: () =>
                          confirm(`Put ${x.pickup_code} into this order? The customer then has one code: ${o.pickup_code}. Tell them, because ${x.pickup_code} stops working. This can’t be undone.`) &&
                          extra(`/api/admin/orders/${o.id}/merge`, { other_id: x.id }, `Combined into ${o.pickup_code}`),
                      },
                      'Combine into this order',
                    ),
              ),
            ),
          )
        : null,
      d.kitchen.check
        ? h(
            'button',
            { class: 'btn dark block', id: 'read-note', onclick: () => window.WrappedNotes.open(o.id, (r) => (toast('Kitchen updated'), showOrder(r), reloadBehind())).catch((e) => toast(e.message, true)) },
            'Read the note and tell the kitchen',
          )
        : null,
      h(
        'ul',
        { class: 'lines' },
        d.items.map((i) =>
          h(
            'li',
            {},
            h('div', {}, h('strong', {}, `${i.quantity}× ${i.item_name}`), i.modifiers_label ? h('div', { class: 'mods' }, i.modifiers_label) : null, i.gift_reason ? h('span', { class: 'pill ok' }, i.gift_reason === 'LOYALTY' ? 'Free: loyalty' : 'Free') : null, i.comment ? h('div', { class: 'note' }, `“${i.comment}”`) : null),
            h('div', {}, money(i.line_total_cents)),
          ),
        ),
      ),
      h('div', { class: 'row between total' }, h('span', {}, `Total · ${o.total_wraps} wraps · ${o.payment_method === 'CASH' ? 'cash' : 'transfer'}`), h('strong', {}, money(o.total_cents))),
      o.customer_note ? h('p', { class: 'notice' }, `Customer note: ${o.customer_note}`) : null,
      o.admin_note ? h('p', { class: 'note' }, `Your note: ${o.admin_note}`) : null,
      d.proofs.length
        ? h(
            'div',
            { class: 'group' },
            h('span', { class: 'label' }, `Payment screenshot${d.proofs.length > 1 ? 's' : ''} (newest first)`),
            h(
              'div',
              { class: 'proofs' },
              d.proofs.map((p) => h('a', { href: `/admin/proofs/${p.id}`, target: '_blank', rel: 'noopener', title: when(p.created_at) }, h('img', { src: `/admin/proofs/${p.id}`, alt: 'Payment screenshot', loading: 'lazy' }))),
            ),
            h('div', { class: 'muted small' }, `Check the amount ${money(o.total_cents)} and reference ${o.order_no} in your bank app before marking it paid.`),
          )
        : o.payment_method === 'BANK_TRANSFER' && o.payment_status === 'UNPAID' && o.order_status !== 'CANCELLED'
          ? h('p', { class: 'muted small' }, 'No screenshot yet.')
          : null,
      payBtns.length ? h('div', { class: 'actions' }, payBtns) : null,
      fulBtns.length ? h('div', { class: 'actions' }, fulBtns) : null,
      o.order_status === 'PLACED' ? giftBox(d) : null,
      d.whatsapp
        ? h(
            'div',
            { class: 'group' },
            h('a', { class: 'btn wa', href: d.whatsapp.url, target: '_blank', rel: 'noopener noreferrer', style: 'margin-bottom:0' }, `WhatsApp: ${d.whatsapp.label}`),
            h('div', { class: 'wa-preview' }, d.whatsapp.text),
          )
        : h('p', { class: 'muted small' }, o.merged_into ? 'Combined into another order.' : 'No customer phone number: add one below to message them.'),
      h(
        'div',
        { class: 'actions' },
        h(
          'button',
          {
            class: 'btn sm',
            id: 'print-order',
            onclick: async () => {
              // Uses the printer set up on this device (Till → Printer); falls back to the printable page.
              try {
                if (!window.WrappedPrinter) throw new Error('no printer module');
                await window.WrappedPrinter.printOrder(o.id);
              } catch (e) {
                if (e.message !== 'no printer module') toast(`${e.message} Opening the printable receipt instead.`, true);
                window.open(d.links.receipt, '_blank');
              }
            },
          },
          '🖨 Print receipt',
        ),
        h('a', { class: 'btn sm', href: d.links.tracker, target: '_blank', rel: 'noopener noreferrer' }, 'Customer page'),
        h(
          'button',
          {
            class: 'btn sm',
            onclick: async () => {
              await navigator.clipboard.writeText(d.links.tracker);
              toast('Customer link copied');
            },
          },
          'Copy customer link',
        ),
      ),
      h(
        'details',
        { class: 'box' },
        h('summary', {}, 'Edit details'),
        fld('Pickup time', slotSel),
        fld('Customer name', f.customer_name),
        fld('Customer WhatsApp', f.customer_phone),
        fld('Collector', f.collector_type),
        fld('Collector name', f.collector_name),
        fld('Collector phone', f.collector_phone),
        fld('Bags', f.bag_count),
        fld('Private note', f.admin_note),
        h('button', { class: 'btn primary', onclick: saveEdits }, 'Save changes'),
        h('p', { class: 'muted small' }, 'To change items: cancel this order and create a new one with “+ Order”.'),
      ),
      h(
        'details',
        { class: 'box' },
        h('summary', {}, 'History'),
        h(
          'ul',
          { class: 'events' },
          d.events.map((e) => h('li', {}, `${when(e.created_at)} · ${e.staff || e.actor} · ${e.action.replace(/_/g, ' ')}${e.detail ? ` — ${e.detail}` : ''}`)),
        ),
      ),
    );
  }
  function renderKeepModal() {
    const m = modal;
    render();
    if (m && !document.body.contains(m)) document.body.append(m);
  }

  // ---------- kitchen ----------
  function kitchenTab() {
    const k = st.dash.kitchen;
    const run = st.dash.run;
    const drinks = Object.entries(k.drinks);
    const mods = Object.entries(k.modifier_counts).sort((a, b) => b[1] - a[1]);
    const ps = k.party_sets;
    return h(
      'section',
      {},
      h(
        'div',
        { class: 'actions' },
        h('a', { class: 'btn dark', href: `/admin/service?run=${run.id}&view=kitchen` }, 'Kitchen screen'),
        h('a', { class: 'btn dark', href: `/admin/service?run=${run.id}&view=packing` }, 'Packing screen'),
        h('a', { class: 'btn dark', href: `/admin/service?run=${run.id}&view=checklist` }, 'Pickup screen'),
      ),
      h(
        'div',
        { class: 'actions', id: 'paper' },
        h('strong', {}, 'Print on receipt paper or A4:'),
        h('a', { class: 'btn', href: `/admin/runs/${run.id}/checklist` }, 'Pickup checklist'),
        h('a', { class: 'btn', href: `/admin/runs/${run.id}/kitchen` }, 'Kitchen sheet'),
        h('a', { class: 'btn', href: `/admin/prep-list?run=${run.id}` }, 'Prep checklist'),
        h('a', { class: 'btn', href: `/admin/print?run=${run.id}` }, '🖨 Receipts'),
        h('strong', {}, 'Needs an A4 printer:'),
        h('a', { class: 'btn', href: `/admin/runs/${run.id}/stickers` }, 'Wrap stickers'),
        h('a', { class: 'btn', href: `/admin/runs/${run.id}/labels`, target: '_blank' }, '🏷 Bag labels'),
        h('strong', {}, 'Files:'),
        h('a', { class: 'btn', href: `/api/admin/runs/${run.id}/export.csv` }, '⬇ Export CSV'),
        h('a', { class: 'btn', href: '/api/admin/backup.json' }, '⬇ Full backup'),
      ),
      h(
        'div',
        { class: 'tiles' },
        tile('Classic wraps', k.classic_wraps, true),
        tile('Meaty wraps', k.meaty_wraps, true),
        tile('Rice bowls', k.rice_bowls, true),
        tile('Total wrap units', k.total_wraps, true),
      ),
      h('p', { class: 'muted small' }, 'Classic/Meaty totals include wraps inside Party Sets. Cancelled orders are excluded.'),
      h(
        'div',
        { class: 'tiles', id: 'plan-tiles' },
        tile('Chicken portions', st.dash.plan.chicken_portions),
        tile('Cooked chicken', `${(st.dash.plan.cooked_grams / 1000).toFixed(2)} kg`),
        tile('Sauce Banjir', st.dash.plan.banjir_mains),
        tile('Garlic tubs', st.dash.plan.garlic_tubs),
        tile('Stickers', st.dash.plan.stickers),
        tile('Free items', st.dash.plan.gifts),
      ),
      h(
        'p',
        { class: 'muted small' },
        `Cooked weight uses the grams set in Menu (80 g a portion, Extra Meat = 2 portions).${st.dash.plan.grams_assumed_for.length ? ` ${st.dash.plan.grams_assumed_for.join(', ')} was never weighed, so it is counted at 80 g for now: weigh one and set it in Menu.` : ''} Buy more raw chicken than this, because it shrinks when cooked.`,
      ),
      h(
        'div',
        { class: 'grid2', style: 'margin-top:1rem' },
        h(
          'div',
          { class: 'card' },
          h('h3', {}, 'Party sets'),
          h('div', {}, `10 Classic: ${ps.CLASSIC} · 10 Meaty: ${ps.MEATY} · Mixed: ${ps.MIXED}`),
          h('h3', { style: 'margin-top:1rem' }, 'Sauce tubs'),
          h('div', {}, `Garlic sauce tubs (sold): ${k.garlic_sauce_tubs}`),
          h('div', {}, `White sauce tubs (in party sets): ${k.white_sauce_tubs_for_party_sets}`),
          h('h3', { style: 'margin-top:1rem' }, 'Drinks'),
          drinks.length ? drinks.map(([n, q]) => h('div', {}, `${n}: ${q}`)) : h('div', { class: 'muted' }, 'None'),
        ),
        h(
          'div',
          { class: 'card' },
          h('h3', {}, 'Special requests'),
          mods.length ? mods.map(([n, q]) => h('div', { class: 'row between' }, h('span', {}, n), h('strong', {}, q))) : h('div', { class: 'muted' }, 'None'),
        ),
      ),
      h('h3', { style: 'margin-top:1rem' }, 'By pickup slot'),
      h(
        'table',
        { class: 't' },
        h('thead', {}, h('tr', {}, h('th', {}, 'Slot'), h('th', {}, 'Orders'), h('th', {}, 'Wraps'), h('th', {}, 'Collected'), h('th', {}, ''))),
        h(
          'tbody',
          {},
          st.dash.slots.map((s) =>
            h(
              'tr',
              {},
              h('td', {}, s.label, s.active || s.kind === 'WALK_IN' ? '' : ' (off)'),
              h('td', {}, s.orders),
              h('td', {}, s.kind === 'WALK_IN' ? `${s.booked}` : `${s.booked} / ${s.capacity}`),
              h('td', {}, `${s.collected} / ${s.orders}`),
              h('td', {}, s.kind === 'WALK_IN' ? '' : h('a', { href: `/admin/runs/${run.id}/labels?slot=${s.id}`, target: '_blank' }, 'labels')),
            ),
          ),
        ),
      ),
    );
  }

  // ---------- run & slots ----------
  function runTab() {
    const run = st.dash.run;
    const inp = {
      name: h('input', { type: 'text', value: run.name, maxlength: '80' }),
      event_date: h('input', { type: 'date', value: run.event_date }),
      capacity_wraps: h('input', { type: 'number', min: '0', value: String(run.capacity) }),
      capacity_portions: h('input', { type: 'number', min: '0', placeholder: 'not set', value: run.chicken.capacity === null ? '' : String(run.chicken.capacity) }),
      orders_open_at: h('input', { type: 'datetime-local', value: toLocalInput(run.opens_at) }),
      orders_close_at: h('input', { type: 'datetime-local', value: toLocalInput(run.closes_at) }),
      notes: h('textarea', { maxlength: '500' }, run.notes || ''),
    };
    const saveRun = () =>
      guard(async () => {
        await api('PATCH', `/api/admin/runs/${run.id}`, {
          name: inp.name.value.trim(),
          event_date: inp.event_date.value,
          capacity_wraps: Number(inp.capacity_wraps.value),
          capacity_portions: inp.capacity_portions.value === '' ? null : Number(inp.capacity_portions.value),
          orders_open_at: inp.orders_open_at.value || null,
          orders_close_at: inp.orders_close_at.value || null,
          notes: inp.notes.value.trim() || null,
        });
        toast('Run saved');
        await refresh();
      });
    const slotRows = st.dash.slots.filter((s) => s.kind !== 'WALK_IN').map((s) => {
      const cap = h('input', { type: 'number', min: '0', value: String(s.capacity) });
      return h(
        'tr',
        {},
        h('td', {}, s.label),
        h('td', {}, `${s.booked} booked`),
        h('td', {}, cap, ' ', h('button', { class: 'btn sm', onclick: () => guard(async () => (await api('PATCH', `/api/admin/slots/${s.id}`, { capacity_wraps: Number(cap.value) }), toast('Saved'), await refresh())) }, 'Save')),
        h(
          'td',
          {},
          h('button', { class: 'btn sm', onclick: () => guard(async () => (await api('PATCH', `/api/admin/slots/${s.id}`, { is_active: !s.active }), await refresh())) }, s.active ? 'On ✓' : 'Off'),
          ' ',
          s.booked === 0 && s.orders === 0
            ? h('button', { class: 'btn sm danger', onclick: () => confirm('Delete slot?') && guard(async () => (await api('DELETE', `/api/admin/slots/${s.id}`), await refresh())) }, 'Delete')
            : null,
        ),
      );
    });
    const ns = { start: h('input', { type: 'time', value: '20:00' }), end: h('input', { type: 'time', value: '21:00' }), cap: h('input', { type: 'number', min: '0', value: '30' }) };
    const slotTotal = st.dash.slots.filter((s) => s.active && s.kind !== 'WALK_IN').reduce((a, s) => a + s.capacity, 0);
    return h(
      'section',
      { class: 'grid2' },
      h(
        'div',
        { class: 'card' },
        h('h3', {}, 'This run'),
        h('label', { class: 'field' }, 'Name', inp.name),
        h('label', { class: 'field' }, 'Pickup date', inp.event_date),
        h('label', { class: 'field' }, 'Total wraps (capacity)', inp.capacity_wraps),
        h('label', { class: 'field' }, `Chicken portions you can cook (${run.chicken.booked} sold; Extra Meat uses 2)`, inp.capacity_portions),
        h('label', { class: 'field' }, 'Preorders open at (optional, Brunei time)', inp.orders_open_at),
        h('label', { class: 'field' }, 'Preorders close at (optional)', inp.orders_close_at),
        h('label', { class: 'field' }, 'Private notes', inp.notes),
        h('button', { class: 'btn primary', onclick: saveRun }, 'Save run'),
        h('p', { class: 'muted small' }, 'Open/close times are automatic: while the run is OPEN, the shop only takes orders between these times.'),
      ),
      h(
        'div',
        { class: 'card' },
        h('h3', {}, 'Pickup slots'),
        h('p', { class: 'muted small' }, `Active slot capacity: ${slotTotal} wraps (run limit ${run.capacity}). Each slot also caps how many wraps you make for that hour.`),
        h('table', { class: 't' }, h('tbody', {}, slotRows)),
        h('h4', {}, 'Add slot'),
        h('div', { class: 'row wrap-row' }, ns.start, '–', ns.end, ns.cap, h('button', { class: 'btn sm', onclick: () => guard(async () => (await api('POST', `/api/admin/runs/${run.id}/slots`, { start_time: ns.start.value, end_time: ns.end.value, capacity_wraps: Number(ns.cap.value) }), toast('Slot added'), await refresh())) }, 'Add')),
      ),
      h('div', { class: 'card' }, h('h3', {}, 'Create a new run'), newRunForm()),
    );
  }

  function newRunForm() {
    const today = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);
    const i = {
      name: h('input', { type: 'text', placeholder: 'e.g. Saturday Run', maxlength: '80' }),
      event_date: h('input', { type: 'date', value: today }),
      capacity: h('input', { type: 'number', min: '0', value: '200' }),
      chicken: h('input', { type: 'number', min: '0', placeholder: 'same as wraps' }),
      open_at: h('input', { type: 'datetime-local' }),
      close_at: h('input', { type: 'datetime-local' }),
      first: h('input', { type: 'time', value: '14:00' }),
      last: h('input', { type: 'time', value: '20:00' }),
      interval: h('input', { type: 'number', min: '15', step: '15', value: '60' }),
      per_slot: h('input', { type: 'number', min: '0', value: '35' }),
      open_now: h('input', { type: 'checkbox' }),
    };
    const create = () =>
      guard(async () => {
        const { run } = await api('POST', '/api/admin/runs', {
          name: i.name.value.trim() || `Run ${i.event_date.value}`,
          event_date: i.event_date.value,
          capacity_wraps: Number(i.capacity.value),
          ...(i.chicken.value === '' ? {} : { capacity_portions: Number(i.chicken.value) }),
          orders_open_at: i.open_at.value || null,
          orders_close_at: i.close_at.value || null,
          status: i.open_now.checked ? 'OPEN' : 'DRAFT',
          slots: { first_start: i.first.value, last_end: i.last.value, interval_minutes: Number(i.interval.value), capacity_wraps: Number(i.per_slot.value) },
        });
        st.runId = run.id;
        localStorage.setItem('wrapped_admin_run', run.id);
        st.tab = 'orders';
        st.filter = null;
        toast('Run created');
        await refresh();
      });
    const fld = (label, el) => h('label', { class: 'field' }, label, el);
    return h(
      'div',
      {},
      fld('Name', i.name),
      fld('Pickup date', i.event_date),
      fld('Total wraps', i.capacity),
      fld('Chicken portions (Extra Meat uses 2)', i.chicken),
      fld('Preorders open at (optional)', i.open_at),
      fld('Preorders close at (optional)', i.close_at),
      h('div', { class: 'row wrap-row' }, fld('First pickup', i.first), fld('Last pickup ends', i.last), fld('Minutes per slot', i.interval), fld('Wraps per slot', i.per_slot)),
      h('label', { class: 'option' }, h('span', {}, 'Open preorders immediately'), i.open_now),
      h('button', { class: 'btn primary', style: 'margin-top:.7rem', onclick: create }, 'Create run'),
    );
  }

  // ---------- menu ----------
  async function loadMenu() {
    st.menu = await guard(() => api('GET', '/api/admin/menu'));
    if (st.tab === 'menu') render();
  }
  function menuTab() {
    if (!st.menu) return h('p', { class: 'muted' }, 'Loading menu…');
    const row = (kind, code, label, cents, avail, grams, hint) => {
      const hintIn = h('input', { type: 'text', maxlength: '80', class: 'hint-in', placeholder: 'What it means, in one line', value: hint || '' });
      const g = h('input', { type: 'number', min: '1', max: '2000', placeholder: 'not weighed', value: grams ? String(grams) : '' });
      const price = h('input', { type: 'number', min: '0', step: '0.5', value: (cents / 100).toFixed(2) });
      const patch = (body) =>
        guard(async () => {
          st.menu = await api('PATCH', `/api/admin/menu/${kind}/${code}`, body);
          toast('Menu updated');
          render();
        });
      return h(
        'tr',
        {},
        h('td', {}, label),
        h('td', {}, 'B$ ', price, ' ', h('button', { class: 'btn sm', onclick: () => patch(kind === 'items' ? { price_cents: Math.round(Number(price.value) * 100) } : { price_delta_cents: Math.round(Number(price.value) * 100) }) }, 'Save')),
        h('td', {}, h('button', { class: `btn sm ${avail ? 'ok' : 'danger'}`, onclick: () => patch({ is_available: !avail }) }, avail ? 'Available' : 'Sold out')),
        kind === 'items' ? h('td', {}, grams === undefined ? '' : [g, ' g ', h('button', { class: 'btn sm', onclick: () => patch({ cooked_grams: g.value === '' ? null : Number(g.value) }) }, 'Save')]) : h('td', {}, hintIn, ' ', h('button', { class: 'btn sm', onclick: () => patch({ hint: hintIn.value }) }, 'Save')),
      );
    };
    return h(
      'section',
      {},
      h('p', { class: 'muted small' }, 'Price changes apply to new orders only. Mark an item “Sold out” to hide it from ordering.'),
      h('table', { class: 't' }, h('thead', {}, h('tr', {}, h('th', {}, 'Item'), h('th', {}, 'Price'), h('th', {}, ''), h('th', {}, 'Cooked chicken each'))), h('tbody', {}, st.menu.menu.map((m) => row('items', m.code, m.name, m.price_cents, m.is_available, m.wrap_units ? m.cooked_grams : undefined)))),
      h('h3', { style: 'margin-top:1rem' }, 'Options'),
      h('table', { class: 't' }, h('thead', {}, h('tr', {}, h('th', {}, 'Option'), h('th', {}, 'Extra price'), h('th', {}, ''), h('th', {}, 'What it means (customers and kitchen see this)'))), h('tbody', {}, st.menu.modifiers.filter((m) => m.code !== 'EXTRA_GARLIC' /* replaced by the Garlic Sauce Tub item */).map((m) => row('modifiers', m.code, m.label, m.price_delta_cents, m.is_available, undefined, m.hint)))),
    );
  }

  // ---------- regulars ----------
  async function loadCustomers() {
    st.customers = await guard(() => api('GET', '/api/admin/customers'));
    if (st.tab === 'customers') render();
  }
  function customersTab() {
    if (!st.customers) return h('p', { class: 'muted' }, 'Loading…');
    const { loyalty: l, customers } = st.customers;
    return h(
      'section',
      {},
      h(
        'p',
        { class: 'muted small' },
        `Matched by WhatsApp number, most visits first. ${l.enabled ? `Loyalty is on: a free garlic tub after every ${l.runs} runs they buy at.` : 'Loyalty is off. Switch it on in Settings.'}`,
      ),
      h(
        'table',
        { class: 't' },
        h('thead', {}, h('tr', {}, ['Name', 'WhatsApp', 'Runs', 'Wraps', 'Spent', ...(l.enabled ? ['Card'] : [])].map((x) => h('th', {}, x)))),
        h('tbody', {}, customers.map((c) => h('tr', {}, h('td', {}, c.name), h('td', {}, c.phone_display), h('td', {}, c.visits), h('td', {}, c.wraps), h('td', {}, money(c.spent_cents)), l.enabled ? h('td', {}, c.rewards ? h('span', { class: 'pill ok' }, `${c.rewards} free to give`) : `${'●'.repeat(c.card.filled)}${'○'.repeat(c.card.size - c.card.filled)}`) : null))),
      ),
      customers.length ? null : h('p', { class: 'muted center' }, 'No customers yet.'),
    );
  }

  // ---------- settings ----------
  async function loadSettings() {
    st.settings = await guard(() => api('GET', '/api/admin/settings'));
    if (st.tab === 'settings') render();
  }
  function settingsTab() {
    if (!st.settings) return h('p', { class: 'muted' }, 'Loading…');
    const { settings: s, entrance_photo: photo } = st.settings;
    const save = (body) =>
      guard(async () => {
        st.settings = await api('PATCH', '/api/admin/settings', body);
        toast('Saved');
        render();
      });
    const directions = h('textarea', { maxlength: '300', placeholder: 'e.g. White gate opposite the surau. Park along the road.' }, s.directions);
    const on = h('input', { type: 'checkbox', checked: s.loyalty.enabled });
    const runs = h('input', { type: 'number', min: '1', max: '20', value: String(s.loyalty.runs) });
    const head = h('input', { type: 'number', min: '0', max: '5', value: String(s.loyalty.head_start) });
    const prep = h('textarea', { maxlength: '5000', rows: '18' }, s.prep_list);
    const file = h('input', { type: 'file', accept: 'image/*' });
    const upload = () =>
      guard(async () => {
        if (!file.files[0]) throw new Error('Choose a photo first.');
        const img = await createImageBitmap(file.files[0]);
        const k = Math.min(1, 1400 / Math.max(img.width, img.height));
        const cv = h('canvas', { width: Math.round(img.width * k), height: Math.round(img.height * k) });
        cv.getContext('2d').drawImage(img, 0, 0, cv.width, cv.height);
        // Redrawing the photo also removes the GPS position phones hide inside it.
        const blob = await new Promise((r) => cv.toBlob(r, 'image/jpeg', 0.82));
        const r = await fetch('/api/admin/entrance-photo', { method: 'PUT', headers: { 'X-Requested-With': 'wrapped-admin', 'Content-Type': 'image/jpeg' }, body: blob });
        const j = await r.json();
        if (!r.ok) throw new Error(j.message);
        st.settings = j;
        toast('Photo saved');
        render();
      });
    return h(
      'section',
      { class: 'grid2' },
      h(
        'div',
        { class: 'card' },
        h('h3', {}, 'Finding the house'),
        h('p', { class: 'muted small' }, 'Shown on the customer’s order page together with the map, only after payment is checked (or for cash orders).'),
        h('label', { class: 'field' }, 'Directions in one or two lines', directions),
        h('button', { class: 'btn primary', onclick: () => save({ directions: directions.value }) }, 'Save directions'),
        h('label', { class: 'field', style: 'margin-top:1rem' }, 'Photo of the entrance', file),
        photo ? h('img', { class: 'entrance', src: `/admin/entrance-photo?${Date.now()}`, alt: 'Entrance photo' }) : null,
        h('div', { class: 'actions' }, h('button', { class: 'btn', onclick: upload }, photo ? 'Replace photo' : 'Upload photo'), photo ? h('button', { class: 'btn danger', onclick: () => guard(async () => ((st.settings = await api('DELETE', '/api/admin/entrance-photo')), render())) }, 'Remove') : null),
      ),
      h(
        'div',
        { class: 'card' },
        h('h3', {}, 'Loyalty'),
        h('p', { class: 'muted small' }, 'One circle is crossed off for each run they buy at and collect. Counts by phone number, including past runs. Staff give the free garlic tub from the order; it is never automatic.'),
        h('label', { class: 'toggle' }, on, 'Give regulars a free garlic tub'),
        h('label', { class: 'field' }, 'Runs they must come to', runs),
        h('label', { class: 'field' }, 'Circles already crossed off (for show)', head),
        h('p', { class: 'muted small' }, `Customers see a card of ${s.loyalty.runs + s.loyalty.head_start} circles with ${s.loyalty.head_start} already done.`),
        h('button', { class: 'btn primary', onclick: () => save({ loyalty: { enabled: on.checked, runs: Number(runs.value), head_start: Number(head.value) } }) }, 'Save loyalty'),
      ),
      h(
        'div',
        { class: 'card' },
        h('h3', {}, 'Prep checklist'),
        h('p', { class: 'muted small' }, 'One line for each thing to tick. Start a line with # for a heading.'),
        prep,
        h('div', { class: 'actions' }, h('button', { class: 'btn primary', onclick: () => save({ prep_list: prep.value }) }, 'Save list'), h('a', { class: 'btn', href: `/admin/prep-list?run=${st.runId || ''}` }, 'Print')),
      ),
    );
  }

  // ---------- boot ----------
  guard(async () => {
    await refresh();
    const m = location.hash.match(/^#order-(\d+)$/);
    if (m) openOrder(Number(m[1]));
  });
  setInterval(() => {
    if (document.hidden || modal || !st.runId || (st.tab !== 'orders' && st.tab !== 'kitchen')) return;
    if (document.activeElement && document.activeElement.classList.contains('search')) return;
    guard(async () => (await loadDash(), render()));
  }, 30000);
  void cfg;
})();
