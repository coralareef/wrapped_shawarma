/* Wrapped shop: menu, customise, cart and checkout. Also used by the admin "New order" page. */
(() => {
  'use strict';
  const data = JSON.parse(document.getElementById('shop-data').textContent);
  const root = document.getElementById('shop-root');
  const isAdmin = data.mode === 'admin';
  const run = data.run;
  const CART_KEY = isAdmin ? `wrapped_admin_cart_${run && run.id}` : 'wrapped_cart_v1';
  const PROFILE_KEY = 'wrapped_profile_v1';
  const ORDERS_KEY = 'wrapped_orders_v1'; // links to orders placed on this phone
  const REF_KEY = `${CART_KEY}_ref`; // one id per order attempt, so sending twice never orders twice
  // Menu photos (public/menu/). Wraps are photographed cut open, but customers get them whole, so the item page says so.
  const WHOLE = 'Photo is for illustration. Your wrap comes whole, not cut.';
  const PHOTOS = isAdmin
    ? {}
    : {
        CLASSIC_SHAWARMA: { file: 'classic', wide: true, note: WHOLE },
        MEATY_SHAWARMA: { file: 'meaty', wide: true, note: WHOLE },
        SHAWARMA_OVER_RICE: { file: 'rice', wide: true },
        PARTY_SHAWARMA: { file: 'party', wide: true, note: 'Photo is for illustration. You get 10 whole wraps and 1 sauce tub.' },
        GARLIC_SAUCE_TUB: { file: 'sauce' },
      };
  const menuByCode = Object.fromEntries(data.menu.map((m) => [m.code, m]));
  const modByCode = Object.fromEntries(data.modifiers.map((m) => [m.code, m]));
  const CATS = [
    ['SHAWARMA', 'Signature Shawarmas'],
    ['RICE_BOWL', 'Shawarma Bowls'],
    ['PARTY_SET', 'Party Sets'],
    ['ADD_ON', 'Add-Ons & Sides'],
    ['DRINK', 'Drinks (Grab & Go)'],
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

  /** Same rule as the server: we no longer cut wraps, so say it before the customer orders. */
  const cutNote = (text) => {
    if (isAdmin || !data.cut || !text) return false;
    const t = text.replace(/[’‘]/g, "'");
    return !new RegExp(data.cut.except, 'i').test(t) && data.cut.patterns.some((p) => new RegExp(p, 'i').test(t));
  };

  // ---------- cart ----------
  // An option that has since been switched off is dropped from a saved cart, so checkout doesn't get stuck on it.
  const readCart = () =>
    load(CART_KEY, [])
      .filter((l) => menuByCode[l.item_code] && menuByCode[l.item_code].available)
      .map((l) => ({ ...l, modifiers: (l.modifiers || []).filter((c) => modByCode[c]) }));
  let cart = readCart();
  let slots = data.slots;
  // On a Party Set an extra is charged for each of the 10 wraps.
  const extraCents = (item, m) => (m?.price_delta_cents || 0) * (item.category === 'PARTY_SET' ? item.wrap_units : 1);
  const unitPrice = (l) => (l.gift ? 0 : menuByCode[l.item_code].price_cents + (l.modifiers || []).reduce((s, c) => s + extraCents(menuByCode[l.item_code], modByCode[c]), 0));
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
    !!a.gift === !!b.gift &&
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
    [l.gift ? 'FREE' : null, l.party_config ? PARTY.find((p) => p[0] === l.party_config)[1] : null, ...(l.modifiers || []).map((c) => modByCode[c]?.label)]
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
      const line = cart.find((l) => l.item_code === item.code && !l.gift);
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
      PHOTOS[item.code] ? h('img', { class: 'thumb', src: `/menu/${PHOTOS[item.code].file}.webp`, width: '88', height: '88', alt: '', loading: 'lazy' }) : null,
      h(
        'div',
        { class: 'grow' },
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
    const mine = isAdmin || !run ? [] : load(ORDERS_KEY, []).filter((o) => o.run_id === run.id);
    if (mine.length) {
      kids.push(
        h(
          'section',
          { class: 'card success', id: 'my-orders' },
          h('strong', {}, 'You already ordered for this pickup day'),
          mine.map((o) => h('div', { class: 'row between', style: 'margin-top:.5rem' }, h('span', {}, `${o.name} · ${o.slot}`), h('a', { class: 'btn sm', href: o.url }, 'Open my order'))),
          h('p', { class: 'muted small', style: 'margin:.5rem 0 0' }, 'Order again only if you want more food.'),
        ),
      );
    }
    // A category with nothing available today (e.g. no drinks this run) is hidden entirely.
    const present = CATS.filter(([c]) => data.menu.some((m) => m.category === c && (m.available || isAdmin)));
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
    if (!canOrder) {
      kids.push(
        h(
          'section',
          { class: 'photos' },
          h('img', { src: '/menu/hand.webp', width: '800', height: '1000', alt: 'A grilled shawarma wrap held in one hand, cut open to show the chicken' }),
          h('img', { src: '/menu/spit.webp', width: '800', height: '1000', alt: 'Chicken roasting on the spit' }),
        ),
      );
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
    const st = { quantity: 1, modifiers: [], party_config: item.category === 'PARTY_SET' ? null : undefined, comment: '', tubs: 0 };
    const tub = item.allow_modifiers && menuByCode.GARLIC_SAUCE_TUB?.available ? menuByCode.GARLIC_SAUCE_TUB : null;
    const isParty = item.category === 'PARTY_SET';
    const mods = item.allow_modifiers ? data.modifiers.filter((m) => !(isParty && m.price_delta_cents > 0 && !m.party_ok)) : [];
    const toggle = (m) => {
      if (st.modifiers.includes(m.code)) st.modifiers = st.modifiers.filter((c) => c !== m.code);
      else {
        // exclusive groups (e.g. spice level) behave like radio buttons
        if (m.group) st.modifiers = st.modifiers.filter((c) => modByCode[c]?.group !== m.group);
        st.modifiers.push(m.code);
      }
      s.rebuild();
    };
    const chip = (m) =>
      h(
        'button',
        { type: 'button', class: `chip${st.modifiers.includes(m.code) ? ' on' : ''}`, 'aria-pressed': st.modifiers.includes(m.code) ? 'true' : 'false', onclick: () => toggle(m) },
        m.label + (m.price_delta_cents ? ` +${money(extraCents(item, m))}` : ''),
      );
    const cutWarn = h('p', { class: 'notice', role: 'status', hidden: true }, data.cut ? data.cut.message : '');
    const s = sheet(() => {
      const unit = st.gift ? 0 : item.price_cents + st.modifiers.reduce((a, c) => a + extraCents(item, modByCode[c]), 0);
      const ready = !isParty || st.party_config;
      const normal = !st.modifiers.some((c) => modByCode[c]?.group);
      return [
        head(item.name, item.description),
        PHOTOS[item.code]?.wide
          ? h(
              'figure',
              { class: 'item-photo' },
              h('img', { src: `/menu/${PHOTOS[item.code].file}-wide.webp`, width: '1080', height: '720', alt: item.name }),
              PHOTOS[item.code].note ? h('figcaption', { class: 'muted small' }, PHOTOS[item.code].note) : null,
            )
          : null,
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
              // Options that need explaining get a line of their own.
              h(
                'div',
                { class: 'options' },
                mods.filter((m) => m.hint).map((m) =>
                  h(
                    'label',
                    { class: `option${st.modifiers.includes(m.code) ? ' on' : ''}` },
                    h('span', {}, h('strong', {}, m.label), m.price_delta_cents ? ` +${money(extraCents(item, m))}` : '', h('div', { class: 'sub' }, m.hint)),
                    h('input', { type: 'checkbox', checked: st.modifiers.includes(m.code), onchange: () => toggle(m) }),
                  ),
                ),
                tub && h('div', { class: `option tub-row${st.tubs ? ' on' : ''}` }, h('span', {}, h('strong', {}, 'Garlic tub'), ` +${money(tub.price_cents)} each`, h('div', { class: 'sub' }, 'Extra garlic sauce, in a tub on the side')), stepper(st.tubs, (q) => ((st.tubs = q), s.rebuild()))),
              ),
              h(
                'div',
                { class: 'chips', style: 'margin-top:.6rem' },
                mods.filter((m) => !m.hint && !m.group).map((m) => chip(m)),
              ),
              mods.some((m) => m.group) &&
                h(
                  'div',
                  { class: 'group', style: 'margin-top:.8rem' },
                  h('span', { class: 'label' }, 'How spicy?'),
                  h('div', { class: 'chips' }, h('button', { type: 'button', class: `chip${normal ? ' on' : ''}`, 'aria-pressed': String(normal), onclick: () => ((st.modifiers = st.modifiers.filter((c) => !modByCode[c].group)), s.rebuild()) }, 'Normal'), mods.filter((m) => m.group).map(chip)),
                ),
            )
          : null,
        item.allow_modifiers
          ? h(
              'label',
              { class: 'field' },
              'Note for this item (optional)',
              h('input', { type: 'text', maxlength: '140', value: st.comment, placeholder: 'e.g. no fries', oninput: (e) => ((st.comment = e.target.value), (cutWarn.hidden = !cutNote(st.comment))) }),
              cutWarn,
            )
          : null,
        isAdmin && !isParty
          ? h('label', { class: 'option' }, h('span', {}, 'Free item', h('div', { class: 'sub' }, 'Birthday, sorry or thank you: B$0, still made by the kitchen')), h('input', { type: 'checkbox', checked: st.gift, onchange: (e) => ((st.gift = e.target.checked), (st.modifiers = st.modifiers.filter((c) => !modByCode[c].price_delta_cents)), s.rebuild()) }))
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
                if (cutNote(st.comment)) return void (cutWarn.hidden = false);
                addLine({ item_code: item.code, quantity: st.quantity, modifiers: st.modifiers, party_config: st.party_config || null, comment: st.comment.trim() || null, ...(st.gift ? { gift: 'COMPLIMENTARY' } : {}) });
                if (tub && st.tubs) addLine({ item_code: tub.code, quantity: st.tubs, modifiers: [] });
                closeSheet();
              },
            },
            ready ? `Add ${st.quantity} · ${money(unit * st.quantity + (tub ? st.tubs * tub.price_cents : 0))}` : 'Choose 10 Classic / Meaty / Mixed',
          ),
        ),
        st.modifiers.length && st.quantity > 1 ? h('p', { class: 'muted small' }, `These options apply to all ${st.quantity}. Want one different? Add it separately, so the kitchen gets it right.`) : null,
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
                l.comment
                  ? h(
                      'label',
                      { class: 'small' },
                      'Note: ',
                      h('input', { type: 'text', class: 'line-note', maxlength: '140', 'aria-label': `Note for ${menuByCode[l.item_code].name}`, value: l.comment, onchange: (e) => ((l.comment = e.target.value.trim() || null), commit(), s.rebuild()) }),
                    )
                  : null,
                cutNote(l.comment) ? h('p', { class: 'error small' }, data.cut.message) : null,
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
        !isAdmin ? h('p', { class: 'muted small center' }, 'Your order is saved as soon as you tap this.') : null,
      ];
    });

    async function submit() {
      f.error = '';
      if (!f.customer_name.trim()) f.error = 'Please enter a name.';
      else if (!isAdmin && !f.customer_phone.trim()) f.error = 'Please enter your WhatsApp number.';
      else if (!f.slot_id) f.error = 'Please choose a pickup time.';
      else if (f.collector_type !== 'SELF' && !f.collector_name.trim()) f.error = "Please enter the collector's name.";
      else if (cutNote(f.customer_note) || cart.some((l) => cutNote(l.comment))) f.error = data.cut.message;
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
        items: cart.map((l) => ({ item_code: l.item_code, quantity: l.quantity, modifiers: l.modifiers || [], party_config: l.party_config || null, comment: l.comment || null, ...(l.gift ? { gift: l.gift } : {}) })),
        website: s.body.querySelector('input[name=website]')?.value || undefined,
        ...(isAdmin ? { bag_count: f.bag_count, mark_paid: f.mark_paid } : {}),
      };
      // Same order again (bad signal, page reloaded, second tab)? Send the same id, so the server returns the first one.
      const sig = JSON.stringify(body);
      const last = load(REF_KEY, null);
      body.client_ref = last && last.sig === sig && Date.now() - last.at < 30 * 60000 ? last.ref : uid();
      save(REF_KEY, { sig, ref: body.client_ref, at: Date.now() });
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
        if (!isAdmin) {
          save(PROFILE_KEY, { name: body.customer_name, phone: body.customer_phone });
          const url = String(res.url).split('?')[0];
          const slot = slots.find((x) => x.id === body.slot_id);
          save(ORDERS_KEY, [{ url, run_id: run.id, name: body.customer_name, slot: slot ? slot.label : '' }, ...load(ORDERS_KEY, []).filter((x) => x.url !== url)].slice(0, 10));
        }
        cart = [];
        save(CART_KEY, []);
        save(REF_KEY, null); // done: ordering the same food again later is a new order
        location.href = res.url;
      } catch {
        f.error = 'No connection. Tap “Place order” again: it won’t be ordered twice.';
        f.busy = false;
        s.rebuild();
      }
    }
    s.checkout = true;
    // Slow signal: the answer can arrive while they type their name. Redrawing then would close the keyboard,
    // so leave it; the next tap (they still have to pick a time) redraws with the fresh numbers.
    refreshSlots().then(() => openSheet === s && !document.activeElement?.closest('.sheet input[type=text], .sheet input[type=tel], .sheet textarea') && s.rebuild());
  }

  render();
  // Shop open in two tabs, or back from the order page: always show the same cart.
  const sync = () => {
    cart = readCart();
    render();
    if (openSheet && openSheet.checkout) openSheet.rebuild();
  };
  window.addEventListener('storage', (e) => (e.key === CART_KEY || e.key === ORDERS_KEY) && sync());
  window.addEventListener('pageshow', (e) => e.persisted && (closeSheet(), sync()));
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
