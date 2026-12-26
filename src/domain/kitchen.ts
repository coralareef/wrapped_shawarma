import type { Order, OrderItem } from './types';

export interface KitchenTotals {
  classic_wraps: number;
  meaty_wraps: number;
  rice_bowls: number;
  party_sets: { CLASSIC: number; MEATY: number; MIXED: number };
  white_sauce_tubs_for_party_sets: number;
  garlic_sauce_tubs: number;
  drinks: Record<string, number>;
  /** "Classic Shawarma · No Pickles" -> number of wraps/bowls needing it */
  modifier_counts: Record<string, number>;
  total_wraps: number;
}

export interface MoneyTotals {
  orders: number;
  gross_cents: number;
  paid_cents: number;
  proof_received_cents: number;
  unpaid_transfer_cents: number;
  cash_due_cents: number;
  refunded_cents: number;
  /** Paid money split by how it actually came in. "unknown" = paid before the app recorded this. */
  paid_cash_cents: number;
  paid_transfer_cents: number;
  paid_unknown_cents: number;
  /** Food handed over before payment (with a written reason): still owed. */
  owed_after_handover_cents: number;
}

/** Production totals for active (not cancelled) orders. Party Sets are split into wraps. */
export function kitchenTotals(orders: Pick<Order, 'id' | 'order_status'>[], items: OrderItem[]): KitchenTotals {
  const active = new Set(orders.filter((o) => o.order_status !== 'CANCELLED').map((o) => o.id));
  const t: KitchenTotals = {
    classic_wraps: 0,
    meaty_wraps: 0,
    rice_bowls: 0,
    party_sets: { CLASSIC: 0, MEATY: 0, MIXED: 0 },
    white_sauce_tubs_for_party_sets: 0,
    garlic_sauce_tubs: 0,
    drinks: {},
    modifier_counts: {},
    total_wraps: 0,
  };
  for (const it of items) {
    if (!active.has(it.order_id)) continue;
    const q = it.quantity;
    t.total_wraps += q * it.wrap_units_each;
    switch (it.item_code) {
      case 'CLASSIC_SHAWARMA':
        t.classic_wraps += q;
        break;
      case 'MEATY_SHAWARMA':
        t.meaty_wraps += q;
        break;
      case 'SHAWARMA_OVER_RICE':
        t.rice_bowls += q;
        break;
      case 'GARLIC_SAUCE_TUB':
        t.garlic_sauce_tubs += q;
        break;
      default:
        if (it.category === 'PARTY_SET') {
          const cfg = it.party_config ?? 'MIXED';
          t.party_sets[cfg] += q;
          t.white_sauce_tubs_for_party_sets += q;
          const wraps = q * it.wrap_units_each;
          if (cfg === 'CLASSIC') t.classic_wraps += wraps;
          else if (cfg === 'MEATY') t.meaty_wraps += wraps;
          else {
            t.classic_wraps += Math.ceil(wraps / 2);
            t.meaty_wraps += Math.floor(wraps / 2);
          }
        } else if (it.category === 'DRINK') {
          t.drinks[it.item_name] = (t.drinks[it.item_name] ?? 0) + q;
        }
    }
    let mods: string[] = [];
    try {
      mods = JSON.parse(it.modifiers_json) as string[];
    } catch {
      mods = [];
    }
    if (mods.length) {
      const units = it.category === 'PARTY_SET' ? q * it.wrap_units_each : q;
      const labels = it.modifiers_label.split(', ').filter((l) => !/^(10 Classic|10 Meaty|Mixed)/.test(l));
      for (const label of labels) {
        const key = `${it.item_name} · ${label}`;
        t.modifier_counts[key] = (t.modifier_counts[key] ?? 0) + units;
      }
    }
  }
  return t;
}

export function moneyTotals(
  orders: (Pick<Order, 'order_status' | 'payment_status' | 'payment_method' | 'total_cents'> & { paid_method?: Order['paid_method'] })[],
): MoneyTotals {
  const m: MoneyTotals = {
    orders: 0,
    gross_cents: 0,
    paid_cents: 0,
    proof_received_cents: 0,
    unpaid_transfer_cents: 0,
    cash_due_cents: 0,
    refunded_cents: 0,
    paid_cash_cents: 0,
    paid_transfer_cents: 0,
    paid_unknown_cents: 0,
    owed_after_handover_cents: 0,
  };
  for (const o of orders) {
    if (o.payment_status === 'REFUNDED') {
      m.refunded_cents += o.total_cents;
      continue;
    }
    if (o.order_status === 'CANCELLED') continue;
    m.orders += 1;
    m.gross_cents += o.total_cents;
    if (o.payment_status === 'PAID') {
      m.paid_cents += o.total_cents;
      if (o.paid_method === 'CASH') m.paid_cash_cents += o.total_cents;
      else if (o.paid_method === 'BANK_TRANSFER') m.paid_transfer_cents += o.total_cents;
      else m.paid_unknown_cents += o.total_cents;
      continue;
    }
    if (o.order_status === 'COLLECTED') m.owed_after_handover_cents += o.total_cents;
    if (o.payment_status === 'PROOF_RECEIVED') m.proof_received_cents += o.total_cents;
    else if (o.payment_method === 'CASH') m.cash_due_cents += o.total_cents;
    else m.unpaid_transfer_cents += o.total_cents;
  }
  return m;
}
