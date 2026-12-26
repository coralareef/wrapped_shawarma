import { DomainError, type MenuItem, type Modifier, type Order, type OrderItem } from './types';

/**
 * What the kitchen has to make. Orders are broken into parts (a Mixed Party Set is 5 Classic + 5 Meaty, a line
 * staff have split is 4 as ordered + 1 without pickles) and identical parts are batched per pickup time.
 */
export type Variant = 'CLASSIC' | 'MEATY' | 'RICE';
export const VARIANT_LABEL: Record<Variant, string> = { CLASSIC: 'CLASSIC', MEATY: 'MEATY', RICE: 'RICE BOWL' };

/** One entry of a staff-confirmed split (order_items.kitchen_plan_json). */
export interface PlanPart {
  variant: Variant;
  qty: number;
  modifiers: string[];
  note?: string;
}

export interface MakePart extends PlanPart {
  part: number;
  note: string;
}

/**
 * The marker code for a wrap: C, M or R, then the first letters of each custom.
 * Meaty, Extra Spicy, Sauce Banjir = "M ES SB". A "!" means there is a note to read.
 */
export function wrapMark(variant: Variant, labels: string[], note: boolean): string {
  const initials = (l: string) => l.split(/\s+/).map((w) => w[0] ?? '').join('').toUpperCase();
  return [variant[0], ...labels.map(initials), note ? '!' : ''].filter(Boolean).join(' ');
}

export function parseCodes(json: string): string[] {
  try {
    const v = JSON.parse(json) as unknown;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

/** Wraps and bowls in a line exactly as ordered. Sauces and drinks have none. */
export function orderedParts(item: Pick<OrderItem, 'item_code' | 'category' | 'quantity' | 'wrap_units_each' | 'party_config' | 'modifiers_json'>): MakePart[] {
  const modifiers = parseCodes(item.modifiers_json);
  const part = (variant: Variant, qty: number, n: number): MakePart => ({ part: n, variant, qty, modifiers, note: '' });
  const total = item.quantity * item.wrap_units_each;
  if (total === 0) return [];
  if (item.category === 'PARTY_SET') {
    if (item.party_config === 'CLASSIC') return [part('CLASSIC', total, 0)];
    if (item.party_config === 'MEATY') return [part('MEATY', total, 0)];
    return [part('CLASSIC', Math.ceil(total / 2), 0), part('MEATY', Math.floor(total / 2), 1)];
  }
  return [part(item.category === 'RICE_BOWL' ? 'RICE' : item.item_code === 'MEATY_SHAWARMA' ? 'MEATY' : 'CLASSIC', total, 0)];
}

export function makeParts(item: OrderItem): MakePart[] {
  if (item.kitchen_plan_json) {
    try {
      const plan = JSON.parse(item.kitchen_plan_json) as PlanPart[];
      if (Array.isArray(plan) && plan.length) return plan.map((p, i) => ({ ...p, note: p.note ?? '', part: i }));
    } catch {
      /* fall back to the line as ordered */
    }
  }
  return orderedParts(item);
}

/**
 * Checks a split typed by staff. It may only move free options around: the number of Classic / Meaty / bowls and
 * any paid extras must stay what the customer paid for, so price and chicken never change here.
 */
export function validatePlan(item: OrderItem, plan: PlanPart[], modifiers: Modifier[]): void {
  const count = (parts: PlanPart[]) => {
    const t: Record<string, number> = {};
    for (const p of parts) t[p.variant] = (t[p.variant] ?? 0) + p.qty;
    return t;
  };
  const want = count(orderedParts(item));
  const got = count(plan);
  for (const v of new Set([...Object.keys(want), ...Object.keys(got)])) {
    if ((want[v] ?? 0) !== (got[v] ?? 0)) {
      throw new DomainError('PLAN_COUNT', `The split must add up to ${want[v] ?? 0} ${VARIANT_LABEL[v as Variant]} (got ${got[v] ?? 0}).`);
    }
  }
  const byCode = new Map(modifiers.map((m) => [m.code, m]));
  const isPaid = (c: string) => (byCode.get(c)?.price_delta_cents ?? 0) > 0 || (byCode.get(c)?.extra_portions ?? 0) > 0;
  const ordered = parseCodes(item.modifiers_json);
  const paid = ordered.filter(isPaid).sort().join();
  for (const p of plan) {
    const groups = new Set<string>();
    for (const code of p.modifiers) {
      const m = byCode.get(code);
      if (!m) throw new DomainError('UNKNOWN_MODIFIER', `Unknown option: ${code}.`);
      if (m.exclusive_group) {
        if (groups.has(m.exclusive_group)) throw new DomainError('MODIFIER_CONFLICT', 'Choose only one spice level per group.');
        groups.add(m.exclusive_group);
      }
    }
    if (p.modifiers.filter(isPaid).sort().join() !== paid) {
      throw new DomainError('PLAN_PAID_OPTION', 'Paid extras can’t be added or removed here. Cancel and re-enter the order instead.');
    }
  }
}

/** A customer note nobody has read yet: the kitchen must not batch this line until staff say what it means. */
export function needsNoteCheck(order: Pick<Order, 'customer_note' | 'notes_checked_at'>, item: Pick<OrderItem, 'comment'>): boolean {
  return !order.notes_checked_at && !!(order.customer_note || item.comment);
}

export interface BatchOrder {
  order_id: number;
  item_id: number;
  part: number;
  code: string;
  name: string;
  qty: number;
  made: number;
}
export interface Batch {
  key: string;
  slot_id: number;
  variant: Variant;
  options: string[];
  /** What to write on the wrap with a marker, so packing can match it. */
  mark: string;
  note: string;
  /** Anything that is not a plain Classic / Meaty / bowl. */
  custom: boolean;
  /** Customer's words, when staff still have to check them. Never merged with other orders. */
  check: string | null;
  qty: number;
  made: number;
  orders: BatchOrder[];
}

type ProgressMap = Map<string, number>;
export const progressKey = (itemId: number, part: number) => `${itemId}:${part}`;

/**
 * Batches still relevant to the kitchen: orders that are placed (not ready, collected or cancelled), in pickup-time
 * order. Inside a time: plain batches first (biggest first), then custom ones, each labelled with its pickup time.
 */
export function buildBatches(
  orders: Order[],
  items: OrderItem[],
  slotOrder: Map<number, number>,
  modifiers: Modifier[],
  progress: ProgressMap,
): Batch[] {
  const label = new Map(modifiers.map((m) => [m.code, m]));
  const sortCodes = (codes: string[]) => [...codes].sort((a, b) => (label.get(a)?.sort_order ?? 0) - (label.get(b)?.sort_order ?? 0));
  const byId = new Map(orders.filter((o) => o.order_status === 'PLACED' && slotOrder.has(o.slot_id)).map((o) => [o.id, o]));
  const batches = new Map<string, Batch>();
  for (const item of [...items].sort((a, b) => a.order_id - b.order_id || a.sort_order - b.sort_order || a.id - b.id)) {
    const order = byId.get(item.order_id);
    if (!order) continue;
    const check = needsNoteCheck(order, item) ? [item.comment, order.customer_note].filter(Boolean).join(' / ') : null;
    for (const p of makeParts(item)) {
      const codes = sortCodes(p.modifiers);
      const key = check ? `check:${item.id}:${p.part}` : `${p.variant}|${codes.join('+')}|${p.note.trim().toLowerCase()}`;
      const id = `${order.slot_id}/${key}`;
      let b = batches.get(id);
      if (!b) {
        b = {
          key,
          slot_id: order.slot_id,
          variant: p.variant,
          options: codes.map((c) => label.get(c)?.label ?? c),
          mark: wrapMark(p.variant, codes.map((c) => label.get(c)?.label ?? c), !!check || !!p.note),
          note: p.note,
          custom: !!check || codes.length > 0 || !!p.note,
          check,
          qty: 0,
          made: 0,
          orders: [],
        };
        batches.set(id, b);
      }
      const made = Math.min(progress.get(progressKey(item.id, p.part)) ?? 0, p.qty);
      b.qty += p.qty;
      b.made += made;
      b.orders.push({ order_id: order.id, item_id: item.id, part: p.part, code: order.pickup_code, name: order.customer_name, qty: p.qty, made });
    }
  }
  const rank = (b: Batch) => (b.check ? 2 : b.custom ? 1 : 0);
  return [...batches.values()].sort(
    (a, b) => (slotOrder.get(a.slot_id) ?? 0) - (slotOrder.get(b.slot_id) ?? 0) || rank(a) - rank(b) || b.qty - a.qty || a.key.localeCompare(b.key),
  );
}

export interface PlanTotals {
  mains: number;
  /** One per wrap, rice bowl and garlic tub sold. */
  stickers: number;
  chicken_portions: number;
  cooked_grams: number;
  /** Item names counted at the wrap weight because their own portion was never weighed. */
  grams_assumed_for: string[];
  banjir_mains: number;
  /** Tubs sold, plus the one inside every Party Set. */
  garlic_tubs: number;
  gifts: number;
}

export const DEFAULT_PORTION_GRAMS = 80;

/** What to buy and prepare for the run's active orders. */
export function planTotals(orders: Pick<Order, 'id' | 'order_status'>[], items: OrderItem[], menu: MenuItem[]): PlanTotals {
  const active = new Set(orders.filter((o) => o.order_status !== 'CANCELLED').map((o) => o.id));
  const grams = new Map(menu.map((m) => [m.code, m.cooked_grams ?? null]));
  const assumed = new Set<string>();
  const t: PlanTotals = { mains: 0, stickers: 0, chicken_portions: 0, cooked_grams: 0, grams_assumed_for: [], banjir_mains: 0, garlic_tubs: 0, gifts: 0 };
  for (const i of items) {
    if (!active.has(i.order_id)) continue;
    const mains = i.quantity * i.wrap_units_each;
    const portions = i.quantity * i.portions_each;
    t.mains += mains;
    t.chicken_portions += portions;
    t.stickers += mains + (i.item_code === 'GARLIC_SAUCE_TUB' ? i.quantity : 0);
    if (i.gift_reason) t.gifts += i.quantity;
    if (portions > 0) {
      const g = grams.get(i.item_code) ?? null;
      if (g === null) assumed.add(i.item_name);
      t.cooked_grams += portions * (g ?? DEFAULT_PORTION_GRAMS);
    }
    const codes = parseCodes(i.modifiers_json);
    if (codes.includes('SAUCE_BANJIR')) t.banjir_mains += mains;
    if (i.item_code === 'GARLIC_SAUCE_TUB' || i.category === 'PARTY_SET') t.garlic_tubs += i.quantity;
  }
  t.grams_assumed_for = [...assumed];
  return t;
}

const TITLES = new Set(['pg', 'pgn', 'pengiran', 'dk', 'ak', 'awg', 'awang', 'dyg', 'dayang', 'hj', 'hjh', 'haji', 'hajah', 'dr', 'mr', 'mrs', 'ms']);

/** "Aina" and "Aina Rahman" can't be told apart by first name, so both must show their pickup code. */
export function clashingNames(orders: (Pick<Order, 'id' | 'customer_name' | 'collector_name' | 'collector_type' | 'order_status'> & { customer_phone?: string })[]): Set<number> {
  const first = (n: string | null) => {
    const words = (n ?? '').toLowerCase().replace(/\./g, ' ').trim().split(/\s+/);
    return words.find((w) => !TITLES.has(w)) ?? words[0] ?? '';
  };
  // Two orders on one phone number are one person: nothing to tell apart (staff see "Also has …" instead).
  const people = new Map<string, Set<string>>();
  const seen = new Map<string, Set<number>>();
  for (const o of orders) {
    if (o.order_status === 'CANCELLED') continue;
    for (const n of new Set([first(o.customer_name), o.collector_type === 'SELF' ? '' : first(o.collector_name)])) {
      if (!n) continue;
      seen.set(n, (seen.get(n) ?? new Set()).add(o.id));
      people.set(n, (people.get(n) ?? new Set()).add(o.customer_phone || `#${o.id}`));
    }
  }
  return new Set([...seen].filter(([n]) => people.get(n)!.size > 1).flatMap(([, ids]) => [...ids]));
}
