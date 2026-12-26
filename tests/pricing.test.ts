import { describe, expect, it } from 'vitest';
import { formatBnd, priceCart } from '../src/domain/pricing';
import { normalizePhone } from '../src/domain/phone';
import { kitchenTotals, moneyTotals } from '../src/domain/kitchen';
import type { MenuItem, Modifier, OrderItem } from '../src/domain/types';
import profile from '../context/business-profile.json';

const menu: MenuItem[] = profile.menu.map((m, i) => ({
  code: m.code,
  name: m.name,
  category: m.category as MenuItem['category'],
  description: m.description,
  price_cents: m.price_cents,
  wrap_units: m.wrap_units,
  allow_modifiers: m.allow_modifiers ? 1 : 0,
  is_available: 1,
  sort_order: i,
}));
const modifiers: Modifier[] = profile.modifiers.map((m, i) => ({
  code: m.code,
  label: m.label,
  price_delta_cents: m.price_delta_cents,
  exclusive_group: ['NO_SPICY', 'LESS_SPICY', 'EXTRA_SPICY'].includes(m.code) ? 'SPICE' : null,
  is_available: 'replaced_by' in m ? 0 : 1,
  party_ok: 'party_set_ok' in m ? 1 : 0,
  sort_order: i,
}));
const price = (lines: Parameters<typeof priceCart>[0]) => priceCart(lines, menu, modifiers);

describe('priceCart (integer cents)', () => {
  it('prices the core menu in cents', () => {
    const r = price([
      { item_code: 'CLASSIC_SHAWARMA', quantity: 2 },
      { item_code: 'MEATY_SHAWARMA', quantity: 1 },
      { item_code: 'SHAWARMA_OVER_RICE', quantity: 1 },
      { item_code: 'GARLIC_SAUCE_TUB', quantity: 3 },
      { item_code: 'DRINK_SPRITE', quantity: 2 },
    ]);
    expect(r.total_cents).toBe(2 * 500 + 500 + 700 + 3 * 100 + 2 * 100);
    expect(r.total_wraps).toBe(4); // rice bowl uses one unit of chicken/prep capacity
  });

  it('adds modifier deltas per unit', () => {
    const r = price([{ item_code: 'CLASSIC_SHAWARMA', quantity: 3, modifiers: ['EXTRA_MEAT', 'SAUCE_BANJIR', 'NO_PICKLES'] }]);
    expect(r.lines[0].unit_price_cents).toBe(500 + 200 + 100);
    expect(r.total_cents).toBe(3 * 800);
    expect(r.lines[0].modifiers_label).toBe('Extra Meat, No Pickles, Sauce Banjir');
  });

  it('Party Set = BND45 and 10 wraps each, with required configuration', () => {
    const r = price([{ item_code: 'PARTY_SHAWARMA', quantity: 2, party_config: 'MIXED', modifiers: ['NO_SPICY'] }]);
    expect(r.total_cents).toBe(9000);
    expect(r.total_wraps).toBe(20);
    expect(() => price([{ item_code: 'PARTY_SHAWARMA', quantity: 1 }])).toThrow(/Party Set/);
    expect(() => price([{ item_code: 'PARTY_SHAWARMA', quantity: 1, party_config: 'CLASSIC', modifiers: ['EXTRA_MEAT'] }])).toThrow(
      /Extra Meat is not available on Party Sets/,
    );
    // Banjir is allowed: B$1 for each of the 10 wraps.
    expect(price([{ item_code: 'PARTY_SHAWARMA', quantity: 2, party_config: 'MIXED', modifiers: ['SAUCE_BANJIR'] }]).total_cents).toBe(2 * (4500 + 1000));
    // Extra garlic is a tub now, not something inside the wrap.
    expect(() => price([{ item_code: 'CLASSIC_SHAWARMA', quantity: 1, modifiers: ['EXTRA_GARLIC'] }])).toThrow(/not available/);
  });

  it.each([
    ['NO_SPICY', 'EXTRA_SPICY'],
    ['LESS_SPICY', 'EXTRA_SPICY'],
    ['NO_SPICY', 'LESS_SPICY'],
  ])('rejects conflicting %s + %s', (a, b) => {
    expect(() => price([{ item_code: 'CLASSIC_SHAWARMA', quantity: 1, modifiers: [a, b] }])).toThrow(/not both/);
  });

  it('rejects modifiers on drinks/add-ons, unknown items, bad quantities, oversize orders', () => {
    expect(() => price([{ item_code: 'DRINK_FANTA', quantity: 1, modifiers: ['NO_SPICY'] }])).toThrow(/can't be customised/);
    expect(() => price([{ item_code: 'NOPE', quantity: 1 }])).toThrow(/Unknown/);
    expect(() => price([{ item_code: 'CLASSIC_SHAWARMA', quantity: 0 }])).toThrow(/Quantity/);
    expect(() => price([{ item_code: 'CLASSIC_SHAWARMA', quantity: 1.5 }])).toThrow(/Quantity/);
    expect(() => price([])).toThrow(/empty/);
    expect(() => price([{ item_code: 'PARTY_SHAWARMA', quantity: 11, party_config: 'CLASSIC' }])).toThrow(/limited/);
  });

  it('refuses unavailable items', () => {
    const off = menu.map((m) => (m.code === 'DRINK_FANTA' ? { ...m, is_available: 0 } : m));
    expect(() => priceCart([{ item_code: 'DRINK_FANTA', quantity: 1 }], off, modifiers)).toThrow(/not available/);
  });

  it('formats BND', () => {
    expect(formatBnd(4500)).toBe('B$45.00');
    expect(formatBnd(105)).toBe('B$1.05');
  });
});

describe('normalizePhone', () => {
  it('handles Brunei 7-digit and international formats', () => {
    expect(normalizePhone('812 3456')).toBe('6738123456');
    expect(normalizePhone('+673 812-3456')).toBe('6738123456');
    expect(normalizePhone('006738123456')).toBe('6738123456');
    expect(normalizePhone('60123456789')).toBe('60123456789');
    expect(normalizePhone('abc')).toBeNull();
    expect(normalizePhone('12345')).toBeNull();
  });
});

describe('kitchen + money totals', () => {
  const item = (o: Partial<OrderItem>): OrderItem => ({
    id: 0,
    order_id: 1,
    item_code: 'CLASSIC_SHAWARMA',
    item_name: 'Classic Shawarma',
    category: 'SHAWARMA',
    quantity: 1,
    unit_price_cents: 500,
    wrap_units_each: 1,
    party_config: null,
    modifiers_json: '[]',
    modifiers_label: '',
    comment: null,
    line_total_cents: 500,
    sort_order: 0,
    portions_each: 1,
    gift_reason: null,
    kitchen_plan_json: null,
    packed_at: null,
    ...o,
  });
  it('splits party sets into wraps and ignores cancelled orders', () => {
    const t = kitchenTotals(
      [
        { id: 1, order_status: 'PLACED' },
        { id: 2, order_status: 'CANCELLED' },
      ],
      [
        item({ quantity: 2, modifiers_json: '["NO_PICKLES"]', modifiers_label: 'No Pickles' }),
        item({ item_code: 'PARTY_SHAWARMA', item_name: 'Party Set', category: 'PARTY_SET', wrap_units_each: 10, party_config: 'MIXED' }),
        item({ item_code: 'SHAWARMA_OVER_RICE', item_name: 'Shawarma Over Rice', category: 'RICE_BOWL' }),
        item({ item_code: 'DRINK_SUCI', item_name: 'Suci Water', category: 'DRINK', wrap_units_each: 0, quantity: 3 }),
        item({ order_id: 2, quantity: 50 }),
      ],
    );
    expect(t.classic_wraps).toBe(2 + 5);
    expect(t.meaty_wraps).toBe(5);
    expect(t.rice_bowls).toBe(1);
    expect(t.party_sets.MIXED).toBe(1);
    expect(t.white_sauce_tubs_for_party_sets).toBe(1);
    expect(t.drinks['Suci Water']).toBe(3);
    expect(t.modifier_counts['Classic Shawarma · No Pickles']).toBe(2);
    expect(t.total_wraps).toBe(13);
  });
  it('keeps payment buckets separate', () => {
    const m = moneyTotals([
      { order_status: 'PLACED', payment_status: 'PAID', payment_method: 'BANK_TRANSFER', total_cents: 1000 },
      { order_status: 'PLACED', payment_status: 'PROOF_RECEIVED', payment_method: 'BANK_TRANSFER', total_cents: 500 },
      { order_status: 'PLACED', payment_status: 'UNPAID', payment_method: 'BANK_TRANSFER', total_cents: 700 },
      { order_status: 'PLACED', payment_status: 'UNPAID', payment_method: 'CASH', total_cents: 300 },
      { order_status: 'CANCELLED', payment_status: 'UNPAID', payment_method: 'CASH', total_cents: 9999 },
    ]);
    expect(m).toMatchObject({ orders: 4, gross_cents: 2500, paid_cents: 1000, proof_received_cents: 500, unpaid_transfer_cents: 700, cash_due_cents: 300 });
  });
});
