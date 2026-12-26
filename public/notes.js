// "What did the customer mean?" window, used by the kitchen screen and the dashboard.
// Staff read the note, then either make the line as ordered or split it, e.g. 5 Classic → 4 normal + 1 No Pickles.
const NAMES = { CLASSIC: 'Classic', MEATY: 'Meaty', RICE: 'Rice Bowl' };

export function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === false || v === null || v === undefined) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k === 'disabled' || k === 'value') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat(3)) if (kid !== null && kid !== undefined && kid !== false) el.append(kid.nodeType ? kid : String(kid));
  return el;
}

/** The name typed on this device, sent with every change so the order history shows who did it. */
export const staff = {
  get: () => localStorage.getItem('wrapped.staff') || '',
  set: (v) => localStorage.setItem('wrapped.staff', v.trim().slice(0, 30)),
};

export async function api(method, url, body) {
  const r = await fetch(url, {
    method,
    headers: {
      'X-Requested-With': 'wrapped-admin',
      'X-Staff-Name': encodeURIComponent(staff.get()),
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
    cache: 'no-store',
  });
  if (r.status === 401) {
    location.href = '/admin/login';
    throw new Error('Logged out');
  }
  const json = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(json.message || `Error ${r.status}`), { refused: true });
  return json;
}

export async function openNotes(orderId, onSaved) {
  const d = await api('GET', `/api/admin/orders/${orderId}`);
  const o = d.order;
  const lines = d.kitchen.lines.map((l) => ({ ...l, parts: l.parts.map((p) => ({ variant: p.variant, qty: p.qty, modifiers: [...p.modifiers], note: p.note || '' })) }));
  const mods = d.kitchen.modifiers;
  const bg = h('div', { class: 'sheet-bg', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Customer note' });
  const close = () => bg.remove();
  const err = h('p', { class: 'error', role: 'alert' });

  function part(line, p, i) {
    const setQty = (n) => {
      const rest = line.parts.find((x, j) => j !== i && x.variant === p.variant);
      if (!rest || n < 1 || rest.qty + p.qty - n < 1) return;
      rest.qty += p.qty - n;
      p.qty = n;
      draw();
    };
    const canMove = line.parts.some((x, j) => j !== i && x.variant === p.variant);
    return h(
      'div',
      { class: 'split-part' },
      h(
        'div',
        { class: 'row wrap-row' },
        canMove && h('button', { type: 'button', class: 'btn sm', 'aria-label': 'One less', onclick: () => setQty(p.qty - 1) }, '−'),
        h('strong', { class: 'split-qty' }, `${p.qty} × ${NAMES[p.variant]}`),
        canMove && h('button', { type: 'button', class: 'btn sm', 'aria-label': 'One more', onclick: () => setQty(p.qty + 1) }, '+'),
        h('span', { class: 'grow' }),
        p.qty > 1 &&
          h(
            'button',
            {
              type: 'button',
              class: 'btn sm dark',
              onclick: () => {
                p.qty -= 1;
                line.parts.splice(i + 1, 0, { ...p, qty: 1, modifiers: [...p.modifiers] });
                draw();
              },
            },
            'Split off 1',
          ),
        canMove &&
          h(
            'button',
            {
              type: 'button',
              class: 'btn sm',
              onclick: () => {
                line.parts.find((x, j) => j !== i && x.variant === p.variant).qty += p.qty;
                line.parts.splice(i, 1);
                draw();
              },
            },
            'Undo split',
          ),
      ),
      h(
        'div',
        { class: 'chips' },
        mods
          .filter((m) => !m.paid || p.modifiers.includes(m.code))
          .map((m) => {
            const on = p.modifiers.includes(m.code);
            return h(
              'button',
              {
                type: 'button',
                class: `chip${on ? ' on' : ''}`,
                disabled: m.paid,
                'aria-pressed': String(on),
                onclick: () => {
                  p.modifiers = on
                    ? p.modifiers.filter((c) => c !== m.code)
                    : [...p.modifiers.filter((c) => !m.group || mods.find((x) => x.code === c)?.group !== m.group), m.code];
                  draw();
                },
              },
              m.label,
            );
          }),
      ),
      h('input', { class: 'search', maxlength: 80, placeholder: 'Anything else for the kitchen (optional)', value: p.note, oninput: (e) => (p.note = e.target.value) }),
    );
  }

  async function save(asOrdered) {
    err.textContent = '';
    try {
      const plans = asOrdered ? [] : lines.map((l) => ({ item_id: l.item_id, parts: l.parts.map((p) => ({ ...p, note: p.note.trim() || undefined })) }));
      const fresh = await api('POST', `/api/admin/orders/${orderId}/notes`, { plans });
      close();
      if (onSaved) onSaved(fresh);
    } catch (e) {
      err.textContent = e.message;
    }
  }

  function draw() {
    bg.replaceChildren(
      h(
        'div',
        { class: 'sheet notes-sheet' },
        h('div', { class: 'sheet-head' }, h('h2', {}, `${o.pickup_code} · ${o.customer_name}`), h('button', { class: 'x', 'aria-label': 'Close', onclick: close }, '×')),
        o.customer_note && h('p', { class: 'said' }, `“${o.customer_note}”`),
        lines.map((l) =>
          h('section', { class: 'card' }, h('h3', {}, l.name), l.comment && h('p', { class: 'said' }, `“${l.comment}”`), l.parts.map((p, i) => part(l, p, i))),
        ),
        err,
        h(
          'div',
          { class: 'actions' },
          h('button', { class: 'btn primary', onclick: () => save(false) }, 'Save for the kitchen'),
          h('button', { class: 'btn', onclick: () => save(true) }, 'Nothing to change'),
        ),
        h('p', { class: 'muted small' }, 'This only tells the kitchen what to make. The price and the paid extras stay as the customer ordered.'),
      ),
    );
  }
  bg.addEventListener('click', (e) => e.target === bg && close());
  draw();
  document.body.append(bg);
}

window.WrappedNotes = { open: openNotes };
