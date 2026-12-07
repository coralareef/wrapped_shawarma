/* Wrapped shop: menu, customise, cart and checkout. Also used by the admin "New order" page. */
(() => {
  'use strict';
  const data = JSON.parse(document.getElementById('shop-data').textContent);
  const root = document.getElementById('shop-root');
  const isAdmin = data.mode === 'admin';
  const run = data.run;
  const CART_KEY = isAdmin ? `wrapped_admin_cart_${run && run.id}` : 'wrapped_cart_v1';
  const PROFILE_KEY = 'wrapped_profile_v1';
  const menuByCode = Object.fromEntries(data.menu.map((m) => [m.code, m]));
  const modByCode = Object.fromEntries(data.modifiers.map((m) => [m.code, m]));
  const CATS = [
    ['SHAWARMA', 'Signature Shawarma'],
    ['RICE_BOWL', 'Shawarma Over Rice'],
    ['PARTY_SET', 'Party Sets'],
    ['ADD_ON', 'Sauces'],
    ['DRINK', 'Drinks'],
  ];
  const PARTY = [
    ['CLASSIC', '10 Classic'],
    ['MEATY', '10 Meaty'],
    ['MIXED', 'Mixed (5 + 5)'],
  ];

  // ---------- helpers ----------
  function h(tag, attrs, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v === false || v === null || v === undefined) continue;
      if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else if (k === 'class') el.className = v;
      else if (k === 'html') throw new Error('no html');
      else el.setAttribute(k, v === true ? '' : v);
    }
    for (const kid of kids.flat()) if (kid !== null && kid !== undefined && kid !== false) el.append(kid.nodeType ? kid : String(kid));
    return el;
  }
  const money = (c) => `B$${(c / 100).toFixed(2)}`;
  const load = (k, d) => {
    try {
      return JSON.parse(localStorage.getItem(k)) ?? d;
    } catch {
      return d;
    }
  };
  const save = (k, v) => {
    try {
      localStorage.setItem(k, JSON.stringify(v));
    } catch {}
  };
  const uid = () => (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random().toString(16).slice(2)).replace(/[^A-Za-z0-9_-]/g, '');

  // ---------- cart ----------
  let cart = load(CART_KEY, []).filter((l) => menuByCode[l.item_code] && menuByCode[l.item_code].available);
  let slots = data.slots;
  const unitPrice = (l) => menuByCode[l.item_code].price_cents + (l.modifiers || []).reduce((s, c) => s + (modByCode[c]?.price_delta_cents || 0), 0);
  const lineWraps = (l) => menuByCode[l.item_code].wrap_units * l.quantity;
  const totals = () => ({
    cents: cart.reduce((s, l) => s + unitPrice(l) * l.quantity, 0),
    wraps: cart.reduce((s, l) => s + lineWraps(l), 0),
    count: cart.reduce((s, l) => s + l.quantity, 0),
  });
  const sameLine = (a, b) =>
    a.item_code === b.item_code &&
    (a.party_config || null) === (b.party_config || null) &&
    (a.comment || '') === (b.comment || '') &&
    [...(a.modifiers || [])].sort().join() === [...(b.modifiers || [])].sort().join();
  function addLine(line) {
    const existing = cart.find((l) => sameLine(l, line));
    if (existing) existing.quantity = Math.min(existing.quantity + line.quantity, 50);
    else cart.push({ ...line, id: uid() });
    commit();
  }
  function commit() {
    cart = cart.filter((l) => l.quantity > 0);
    save(CART_KEY, cart);
    render();
  }
  const lineLabel = (l) =>
    [l.party_config ? PARTY.find((p) => p[0] === l.party_config)[1] : null, ...(l.modifiers || []).map((c) => modByCode[c]?.label)]
      .filter(Boolean)
      .join(', ');

  const canOrder = isAdmin || (run && run.availability === 'OPEN');

  // ---------- rendering ----------
  function stepper(value, onChange, min = 0) {
    return h(
      'span',
      { class: 'stepper' },
      h('button', { type: 'button', 'aria-label': 'Less', onclick: () => onChange(Math.max(min, value - 1)) }, '−'),
      h('span', {}, value),
      h('button', { type: 'button', 'aria-label': 'More', onclick: () => onChange(Math.min(50, value + 1)) }, '+'),
    );
  }

  function hero() {
    const cfg = data.config;
    if (!run) {
      return h(
        'section',
        { class: 'hero' },
        h('img', { class: 'hero-cat', src: '/brand/cat-peek.png', alt: '' }),
        h('h1', {}, 'No preorders open right now'),
        h('p', { class: 'meta' }, `Follow @${cfg.instagram} for the next drop.`),
        cfg.business_whatsapp ? h('a', { class: 'btn wa', href: `https://wa.me/${cfg.business_whatsapp}`, target: '_blank', rel: 'noopener noreferrer' }, 'Message us on WhatsApp') : null,
      );
    }
    const pct = run.capacity ? Math.min(100, Math.round((run.booked / run.capacity) * 100)) : 100;
    let badge;
    if (run.availability === 'SOLD_OUT' || run.left === 0) badge = h('div', { class: 'badge-left soldout' }, 'SOLD OUT!');
    else if (run.availability === 'NOT_YET_OPEN') badge = h('div', { class: 'badge-left' }, `Opens ${run.opens_at_label}`);
    else badge = h('div', { class: 'badge-left', id: 'wraps-left' }, `${run.left} WRAPS LEFT!`);
    return h(
      'section',
      { class: 'hero' },
      h('img', { class: 'hero-cat', src: '/brand/cat-peek.png', alt: '' }),
      h('h1', {}, run.name),
      h('div', { class: 'meta' }, `Pickup ${run.event_date_label} · ${data.config.pickup_area}`),
      badge,
      h('div', { class: 'meter' }, h('span', { style: `width:${pct}%` })),
      run.closes_at_label && !isAdmin ? h('div', { class: 'meta small', style: 'margin-top:.5rem' }, `Preorders close ${run.closes_at_label}`) : null,
    );
  }

  function itemCard(item) {
    const inCart = cart.filter((l) => l.item_code === item.code).reduce((s, l) => s + l.quantity, 0);
    const simple = !item.allow_modifiers && item.category !== 'PARTY_SET';
    let side;
    if (!item.available) side = h('span', { class: 'tag' }, 'Sold out');
    else if (!canOrder) side = null;
    else if (simple) {
      const line = cart.find((l) => l.item_code === item.code);
      side = line
        ? stepper(line.quantity, (q) => {
            line.quantity = q;
            commit();
          })
        : h('button', { class: 'btn primary sm', type: 'button', onclick: () => addLine({ item_code: item.code, quantity: 1, modifiers: [] }) }, 'Add');
    } else {
      side = h('button', { class: 'btn primary sm', type: 'button', onclick: () => openCustomize(item) }, 'Add');
    }
    return h(
      'article',
      { class: `item${item.available ? '' : ' off'}` },
      h(
        'div',
        {},
        h('h3', {}, item.name),
        h('p', {}, item.description),
        h('span', { class: 'price' }, money(item.price_cents)),
        item.wrap_units > 1 ? h('span', { class: 'tag', style: 'margin-left:.4rem' }, `${item.wrap_units} wraps`) : null,
      ),
      h('div', { class: 'side' }, side, inCart && !simple ? h('span', { class: 'in-cart' }, `${inCart} in cart`) : null),
    );
  }

  function render() {
    const t = totals();
    const kids = [hero()];
    const present = CATS.filter(([c]) => data.menu.some((m) => m.category === c));
    kids.push(
      h(
        'nav',
        { class: 'cats' },
        present.map(([c, label]) =>
          h('a', { class: 'chip', href: `#cat-${c}`, onclick: (e) => (e.preventDefault(), document.getElementById(`cat-${c}`).scrollIntoView({ behavior: 'smooth' })) }, label),
        ),
      ),
    );
    if (!canOrder && run) {
      kids.push(h('p', { class: 'notice' }, run.availability === 'NOT_YET_OPEN' ? `Preorders open ${run.opens_at_label}. Here's the menu:` : "This run is sold out. Here's the menu for next time:"));
    }
    for (const [c, label] of present) {
      kids.push(h('h2', { class: 'section-title', id: `cat-${c}` }, label));
      for (const item of data.menu.filter((m) => m.category === c)) kids.push(itemCard(item));
    }
    if (!isAdmin) kids.push(h('p', { class: 'muted small center', style: 'margin-top:2rem' }, `@${data.config.instagram} · Pickup in ${data.config.pickup_area}`));
    if (t.count > 0 && canOrder) {
      kids.push(
        h(
          'div',
          { class: 'cartbar' },
          h(
            'button',
            { class: 'btn primary big', type: 'button', onclick: openCheckout },
            h('span', {}, `🛒 ${t.count} item${t.count > 1 ? 's' : ''}${t.wraps ? ` · ${t.wraps} wrap${t.wraps > 1 ? 's' : ''}` : ''}`),
            h('span', {}, `${money(t.cents)} →`),
          ),
        ),
      );
    }
    root.replaceChildren(...kids);
  }

  // ---------- sheet ----------
  let openSheet = null;
  function sheet(build) {
    closeSheet();
    const body = h('div', { class: 'sheet', role: 'dialog', 'aria-modal': 'true' });
    const bg = h('div', { class: 'sheet-bg', onclick: (e) => e.target === bg && closeSheet() }, body);
    document.body.append(bg);
    document.body.style.overflow = 'hidden';
    openSheet = { bg, body, rebuild: () => body.replaceChildren(...build().filter(Boolean)) };
    openSheet.rebuild();
    return openSheet;
  }
  function closeSheet() {
    if (!openSheet) return;
    openSheet.bg.remove();
    openSheet = null;
    document.body.style.overflow = '';
  }
  document.addEventListener('keydown', (e) => e.key === 'Escape' && closeSheet());
  const head = (title, sub) =>
    h('div', { class: 'sheet-head' }, h('div', {}, h('h2', {}, title), sub ? h('div', { class: 'muted small' }, sub) : null), h('button', { class: 'x', type: 'button', 'aria-label': 'Close', onclick: closeSheet }, '×'));

  function openCustomize(item) {
    const st = { quantity: 1, modifiers: [], party_config: item.category === 'PARTY_SET' ? null : undefined, comment: '' };
    const isParty = item.category === 'PARTY_SET';
    const mods = item.allow_modifiers ? data.modifiers.filter((m) => !(isParty && m.price_delta_cents > 0)) : [];
    const toggle = (m) => {
      if (st.modifiers.includes(m.code)) st.modifiers = st.modifiers.filter((c) => c !== m.code);
      else {
        // exclusive groups (e.g. spice level) behave like radio buttons
        if (m.group) st.modifiers = st.modifiers.filter((c) => modByCode[c]?.group !== m.group);
        st.modifiers.push(m.code);
      }
      s.rebuild();
    };
    const s = sheet(() => {
      const unit = item.price_cents + st.modifiers.reduce((a, c) => a + (modByCode[c]?.price_delta_cents || 0), 0);
      const ready = !isParty || st.party_config;
      return [
        head(item.name, item.description),
        isParty
          ? h(
              'div',
              { class: 'group' },
              h('span', { class: 'label' }, 'Choose your 10 wraps *'),
              h(
                'div',
                { class: 'options' },
                PARTY.map(([code, label]) =>
                  h(
                    'label',
                    { class: `option${st.party_config === code ? ' on' : ''}` },
                    h('span', {}, label),
                    h('input', { type: 'radio', name: 'party', checked: st.party_config === code, onchange: () => ((st.party_config = code), s.rebuild()) }),
                  ),
                ),
              ),
              h('div', { class: 'muted small', style: 'margin-top:.4rem' }, 'Includes 1 white sauce tub.'),
            )
          : null,
        mods.length
          ? h(
              'div',
              { class: 'group' },
              h('span', { class: 'label' }, isParty ? 'Options (applies to all 10 wraps)' : 'Make it yours'),
              h(
                'div',
                { class: 'chips' },
                mods.map((m) =>
                  h(
                    'button',
                    { type: 'button', class: `chip${st.modifiers.includes(m.code) ? ' on' : ''}`, 'aria-pressed': st.modifiers.includes(m.code) ? 'true' : 'false', onclick: () => toggle(m) },
                    m.label + (m.price_delta_cents ? ` +${money(m.price_delta_cents)}` : ''),
                  ),
                ),
              ),
              mods.some((m) => m.group) ? h('div', { class: 'muted small', style: 'margin-top:.4rem' }, 'Pick one spice level.') : null,
            )
          : null,
        item.allow_modifiers
          ? h(
              'label',
              { class: 'field' },
              'Note for this item (optional)',
              h('input', { type: 'text', maxlength: '140', value: st.comment, placeholder: 'e.g. cut in half', oninput: (e) => (st.comment = e.target.value) }),
            )
          : null,
        h(
          'div',
          { class: 'row between', style: 'margin-top:1rem' },
          stepper(st.quantity, (q) => ((st.quantity = q), s.rebuild()), 1),
          h(
            'button',
            {
              class: 'btn primary grow',
              type: 'button',
              disabled: !ready,
              onclick: () => {
                addLine({ item_code: item.code, quantity: st.quantity, modifiers: st.modifiers, party_config: st.party_config || null, comment: st.comment.trim() || null });
                closeSheet();
              },
            },
            ready ? `Add ${st.quantity} · ${money(unit * st.quantity)}` : 'Choose 10 Classic / Meaty / Mixed',
          ),
        ),
        st.modifiers.length && st.quantity > 1 ? h('p', { class: 'muted small' }, `These options apply to all ${st.quantity}. Want them different? Add them separately.`) : null,
      ];
    });
  }

  // ---------- checkout ----------
  async function refreshSlots() {
    if (isAdmin) return;
    try {
      const r = await fetch('/api/public/storefront', { headers: { Accept: 'application/json' } });
      if (!r.ok) return;
      const d = await r.json();
      if (d.run && run && d.run.id === run.id) {
        slots = d.slots;
        Object.assign(run, d.run);
      }
    } catch {}
  }

  function openCheckout() {
    const profile = isAdmin ? {} : load(PROFILE_KEY, {});
    const f = {
      customer_name: profile.name || '',
      customer_phone: profile.phone || '',
      slot_id: null,
      collector_type: 'SELF',
      collector_name: '',
      collector_phone: '',
      payment_method: 'BANK_TRANSFER',
      customer_note: '',
      bag_count: 1,
      mark_paid: false,
      error: '',
      busy: false,
      client_ref: uid(),
    };
    const s = sheet(() => {
      const t = totals();
      if (!cart.length) {
        return [head('Your cart'), h('p', { class: 'muted' }, 'Your cart is empty.')];
      }
      const slotOk = (sl) => sl.active !== false && sl.left >= t.wraps;
      if (f.slot_id && !slots.some((sl) => sl.id === f.slot_id && (isAdmin || slotOk(sl)))) f.slot_id = null;
      const bind = (key) => (e) => (f[key] = e.target.value);
      return [
        head('Your order', run ? `${run.name} · pickup ${run.event_date_label}` : ''),
        h(
          'ul',
          { class: 'lines' },
          cart.map((l) =>
            h(
              'li',
              {},
              h(
                'div',
                { class: 'grow' },
                h('strong', {}, menuByCode[l.item_code].name),
                lineLabel(l) ? h('div', { class: 'mods' }, lineLabel(l)) : null,
                l.comment ? h('div', { class: 'note' }, `“${l.comment}”`) : null,
                h('div', { class: 'small muted' }, money(unitPrice(l) * l.quantity)),
              ),
              stepper(l.quantity, (q) => {
                l.quantity = q;
                commit();
                s.rebuild();
              }),
            ),
          ),
        ),
        h('div', { class: 'row between total' }, h('span', {}, `Total${t.wraps ? ` · ${t.wraps} wraps` : ''}`), h('strong', {}, money(t.cents))),
        h(
          'label',
          { class: 'field' },
          isAdmin ? 'Customer name *' : 'Your name *',
          h('input', { type: 'text', maxlength: '60', autocomplete: 'name', value: f.customer_name, oninput: bind('customer_name') }),
        ),
        h(
          'label',
          { class: 'field' },
          isAdmin ? 'Customer WhatsApp (optional)' : 'WhatsApp number *',
          h('input', { type: 'tel', inputmode: 'tel', maxlength: '30', autocomplete: 'tel', placeholder: 'e.g. 812 3456', value: f.customer_phone, oninput: bind('customer_phone') }),
        ),
        h(
          'div',
          { class: 'group' },
          h('span', { class: 'label' }, 'Pickup time *'),
          slots.length
            ? h(
                'div',
                { class: 'options' },
                slots.map((sl) => {
                  const ok = isAdmin || slotOk(sl);
                  return h(
                    'label',
                    { class: `option${f.slot_id === sl.id ? ' on' : ''}${ok ? '' : ' disabled'}` },
                    h('span', {}, sl.label, h('div', { class: 'sub' }, sl.left === 0 ? 'Full' : `${sl.left} wraps left`)),
                    h('input', { type: 'radio', name: 'slot', disabled: !ok, checked: f.slot_id === sl.id, onchange: () => ((f.slot_id = sl.id), s.rebuild()) }),
                  );
                }),
              )
            : h('p', { class: 'muted' }, 'No pickup times available.'),
        ),
        h(
          'div',
          { class: 'group' },
          h('span', { class: 'label' }, 'Who is collecting?'),
          h(
            'div',
            { class: 'seg' },
            [
              ['SELF', isAdmin ? 'Customer' : 'Me'],
              ['FRIEND', 'Friend/family'],
              ['DRIVER', 'Driver/runner'],
            ].map(([v, label]) => h('button', { type: 'button', class: f.collector_type === v ? 'on' : '', onclick: () => ((f.collector_type = v), s.rebuild()) }, label)),
          ),
          f.collector_type !== 'SELF'
            ? h(
                'div',
                {},
                h('label', { class: 'field' }, "Collector's name *", h('input', { type: 'text', maxlength: '60', value: f.collector_name, oninput: bind('collector_name') })),
                h('label', { class: 'field' }, `Collector's phone${isAdmin ? '' : ' *'}`, h('input', { type: 'tel', maxlength: '30', value: f.collector_phone, oninput: bind('collector_phone') })),
              )
            : null,
        ),
        h(
          'div',
          { class: 'group' },
          h('span', { class: 'label' }, 'Payment'),
          h(
            'div',
            { class: 'options' },
            [
              ['BANK_TRANSFER', 'Bank transfer', 'Transfer, then upload your screenshot on the next page'],
              ['CASH', 'Cash on pickup', 'Pay when you collect'],
            ].map(([v, label, sub]) =>
              h(
                'label',
                { class: `option${f.payment_method === v ? ' on' : ''}` },
                h('span', {}, label, h('div', { class: 'sub' }, sub)),
                h('input', { type: 'radio', name: 'pay', checked: f.payment_method === v, onchange: () => ((f.payment_method = v), s.rebuild()) }),
              ),
            ),
          ),
        ),
        isAdmin
          ? h(
              'div',
              { class: 'group' },
              h('label', { class: 'option' }, h('span', {}, 'Already paid', h('div', { class: 'sub' }, 'Transfer seen / cash taken')), h('input', { type: 'checkbox', checked: f.mark_paid, onchange: (e) => (f.mark_paid = e.target.checked) })),
              h('label', { class: 'field' }, 'Bags', h('input', { type: 'number', min: '1', max: '26', value: f.bag_count, oninput: (e) => (f.bag_count = Number(e.target.value) || 1) })),
            )
          : null,
        h('label', { class: 'field' }, 'Note for Wrapped (optional)', h('textarea', { maxlength: '300', oninput: bind('customer_note') }, f.customer_note)),
        h('input', { class: 'hp', type: 'text', name: 'website', tabindex: '-1', autocomplete: 'off', 'aria-hidden': 'true' }),
        f.error ? h('p', { class: 'error', role: 'alert' }, f.error) : null,
        h('button', { class: 'btn primary big block', type: 'button', disabled: f.busy, onclick: submit }, f.busy ? 'Placing order…' : `Place order · ${money(t.cents)}`),
        !isAdmin ? h('p', { class: 'muted small center' }, 'You can send your order to us on WhatsApp on the next page.') : null,
      ];
    });

    async function submit() {
      f.error = '';
      if (!f.customer_name.trim()) f.error = 'Please enter a name.';
      else if (!isAdmin && !f.customer_phone.trim()) f.error = 'Please enter your WhatsApp number.';
      else if (!f.slot_id) f.error = 'Please choose a pickup time.';
      else if (f.collector_type !== 'SELF' && !f.collector_name.trim()) f.error = "Please enter the collector's name.";
      if (f.error) return s.rebuild();
      f.busy = true;
      s.rebuild();
      const body = {
        run_id: run.id,
        slot_id: f.slot_id,
        customer_name: f.customer_name.trim(),
        customer_phone: f.customer_phone.trim(),
        collector_type: f.collector_type,
        collector_name: f.collector_type === 'SELF' ? null : f.collector_name.trim(),
        collector_phone: f.collector_type === 'SELF' ? null : f.collector_phone.trim(),
        payment_method: f.payment_method,
        customer_note: f.customer_note.trim() || null,
        items: cart.map((l) => ({ item_code: l.item_code, quantity: l.quantity, modifiers: l.modifiers || [], party_config: l.party_config || null, comment: l.comment || null })),
        client_ref: f.client_ref,
        website: s.body.querySelector('input[name=website]')?.value || undefined,
        ...(isAdmin ? { bag_count: f.bag_count, mark_paid: f.mark_paid } : {}),
      };
      try {
        const r = await fetch(data.submit_url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...(isAdmin ? { 'X-Requested-With': 'wrapped-admin' } : {}) },
          body: JSON.stringify(body),
        });
        const res = await r.json().catch(() => ({}));
        if (!r.ok) {
          f.error = res.message || 'Could not place the order. Please try again.';
          f.busy = false;
          if (['SOLD_OUT', 'SLOT_FULL', 'CAPACITY'].includes(res.error)) await refreshSlots();
          return s.rebuild();
        }
        if (!isAdmin) save(PROFILE_KEY, { name: body.customer_name, phone: body.customer_phone });
        cart = [];
        save(CART_KEY, []);
        location.href = res.url;
      } catch {
        f.error = 'Network problem — please check your connection and try again.';
        f.busy = false;
        s.rebuild();
      }
    }
    refreshSlots().then(() => openSheet && openSheet.rebuild());
  }

  render();
  // Keep the "wraps left" counter live.
  if (!isAdmin && run) {
    setInterval(async () => {
      if (openSheet || document.hidden) return;
      const before = run.left;
      await refreshSlots();
      if (run.left !== before) render();
    }, 60000);
  }
})();
