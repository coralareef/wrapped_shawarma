import type { LoyaltySettings } from './settings';

/**
 * Regulars are recognised by WhatsApp number (stored as digits, so 812 3456 and +673 812 3456 are one person).
 * Nothing is stored separately: stamps are counted from past orders, so cancelling or undoing always corrects them.
 *
 * Stamps   = runs at which they paid for and collected food (one per run, however much they bought, so the card
 *            rewards coming back). Drinks, sauce tubs and free items alone don't count.
 * Rewards  = floor(stamps / runs needed) minus loyalty items already given on orders that weren't cancelled.
 */
const EATEN = `o.order_status = 'COLLECTED' AND o.payment_status = 'PAID' AND i.gift_reason IS NULL AND i.wrap_units_each > 0`;
const STAMPS = `COUNT(DISTINCT CASE WHEN ${EATEN} THEN o.run_id END)`;
const WRAPS = `COALESCE(SUM(CASE WHEN ${EATEN} THEN i.quantity * i.wrap_units_each ELSE 0 END), 0)`;
const REDEEMED = `COALESCE(SUM(CASE WHEN o.order_status <> 'CANCELLED' AND i.gift_reason = 'LOYALTY' THEN i.quantity ELSE 0 END), 0)`;

/** SQL for "free items this phone may still claim". `phone` is a placeholder such as ?3; `runs` must be an integer. */
export function rewardsLeftSql(phone: string, runs: number): string {
  const n = Math.max(1, Math.trunc(runs));
  return `(SELECT ${STAMPS} / ${n} - ${REDEEMED} FROM orders o JOIN order_items i ON i.order_id = o.id
    WHERE o.customer_phone = ${phone} AND o.customer_phone <> '')`;
}

export interface CustomerSummary {
  phone: string;
  name: string;
  /** Pickup days on which they collected something. */
  visits: number;
  orders: number;
  spent_cents: number;
  last_date: string | null;
  /** Wraps and bowls paid for and collected. */
  wraps: number;
  stamps: number;
  redeemed: number;
  /** Free wraps they can claim now (0 when loyalty is off). */
  rewards: number;
  /** Runs still needed for the next free wrap (null when loyalty is off). */
  to_next: number | null;
  /** The card as the customer sees it (null when loyalty is off). */
  card: { filled: number; size: number } | null;
}

type Row = Omit<CustomerSummary, 'rewards' | 'to_next' | 'card'>;

function finish(r: Row, l: LoyaltySettings): CustomerSummary {
  if (!l.enabled) return { ...r, rewards: 0, to_next: null, card: null };
  const rewards = Math.max(0, Math.floor(r.stamps / l.runs) - r.redeemed);
  const size = l.head_start + l.runs;
  const on = r.stamps % l.runs;
  // A full card stays on show until the free wrap is given; then a new one starts, again with the first ones crossed off.
  return { ...r, rewards, to_next: rewards ? 0 : l.runs - on, card: { filled: rewards ? size : l.head_start + on, size } };
}

const SELECT = `
  WITH o AS (SELECT * FROM orders WHERE customer_phone <> '' AND merged_into IS NULL),
  s AS (SELECT o.customer_phone AS phone, ${STAMPS} AS stamps, ${WRAPS} AS wraps, ${REDEEMED} AS redeemed
        FROM o JOIN order_items i ON i.order_id = o.id GROUP BY o.customer_phone)
  SELECT o.customer_phone AS phone,
    (SELECT o2.customer_name FROM o o2 WHERE o2.customer_phone = o.customer_phone ORDER BY o2.id DESC LIMIT 1) AS name,
    COUNT(DISTINCT CASE WHEN o.order_status = 'COLLECTED' THEN o.run_id END) AS visits,
    SUM(o.order_status <> 'CANCELLED') AS orders,
    COALESCE(SUM(CASE WHEN o.payment_status = 'PAID' AND o.order_status <> 'CANCELLED' THEN o.total_cents ELSE 0 END), 0) AS spent_cents,
    MAX(CASE WHEN o.order_status = 'COLLECTED' THEN r.event_date END) AS last_date,
    COALESCE(s.stamps, 0) AS stamps, COALESCE(s.wraps, 0) AS wraps, COALESCE(s.redeemed, 0) AS redeemed
  FROM o JOIN runs r ON r.id = o.run_id LEFT JOIN s ON s.phone = o.customer_phone`;

export async function customerByPhone(db: D1Database, phone: string, l: LoyaltySettings): Promise<CustomerSummary | null> {
  if (!phone) return null;
  const row = await db.prepare(`${SELECT} WHERE o.customer_phone = ? GROUP BY o.customer_phone`).bind(phone).first<Row>();
  return row ? finish(row, l) : null;
}

export async function listCustomers(db: D1Database, l: LoyaltySettings, limit = 500): Promise<CustomerSummary[]> {
  const r = await db
    .prepare(`${SELECT} GROUP BY o.customer_phone HAVING orders > 0 ORDER BY visits DESC, spent_cents DESC LIMIT ?`)
    .bind(limit)
    .all<Row>();
  return r.results.map((x) => finish(x, l));
}
