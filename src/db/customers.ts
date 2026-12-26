import type { LoyaltySettings } from './settings';

/**
 * Regulars are recognised by WhatsApp number (stored as digits, so 812 3456 and +673 812 3456 are one person).
 * Nothing is stored separately: stamps are counted from past orders, so cancelling or undoing always corrects them.
 *
 * Stamps   = full-price wraps and bowls on orders that were paid and collected. Party Sets are already
 *            discounted and free items were free, so neither counts.
 * Rewards  = floor(stamps / N) minus loyalty items already given on orders that weren't cancelled.
 */
const STAMPS = `COALESCE(SUM(CASE WHEN o.order_status = 'COLLECTED' AND o.payment_status = 'PAID' AND i.gift_reason IS NULL
  AND i.category IN ('SHAWARMA', 'RICE_BOWL') THEN i.quantity * i.wrap_units_each ELSE 0 END), 0)`;
const REDEEMED = `COALESCE(SUM(CASE WHEN o.order_status <> 'CANCELLED' AND i.gift_reason = 'LOYALTY' THEN i.quantity ELSE 0 END), 0)`;

/** SQL for "free items this phone may still claim". `phone` is a placeholder such as ?3; `every` must be an integer. */
export function rewardsLeftSql(phone: string, every: number): string {
  const n = Math.max(1, Math.trunc(every));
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
  stamps: number;
  redeemed: number;
  /** Free wraps they can claim now (0 when loyalty is off). */
  rewards: number;
  /** Stamps still needed for the next free wrap (null when loyalty is off). */
  to_next: number | null;
}

type Row = Omit<CustomerSummary, 'rewards' | 'to_next'>;

function finish(r: Row, l: LoyaltySettings): CustomerSummary {
  return {
    ...r,
    rewards: l.enabled ? Math.max(0, Math.floor(r.stamps / l.every) - r.redeemed) : 0,
    to_next: l.enabled ? l.every - (r.stamps % l.every) : null,
  };
}

const SELECT = `
  WITH o AS (SELECT * FROM orders WHERE customer_phone <> '' AND merged_into IS NULL),
  s AS (SELECT o.customer_phone AS phone, ${STAMPS} AS stamps, ${REDEEMED} AS redeemed
        FROM o JOIN order_items i ON i.order_id = o.id GROUP BY o.customer_phone)
  SELECT o.customer_phone AS phone,
    (SELECT o2.customer_name FROM o o2 WHERE o2.customer_phone = o.customer_phone ORDER BY o2.id DESC LIMIT 1) AS name,
    COUNT(DISTINCT CASE WHEN o.order_status = 'COLLECTED' THEN o.run_id END) AS visits,
    SUM(o.order_status <> 'CANCELLED') AS orders,
    COALESCE(SUM(CASE WHEN o.payment_status = 'PAID' AND o.order_status <> 'CANCELLED' THEN o.total_cents ELSE 0 END), 0) AS spent_cents,
    MAX(CASE WHEN o.order_status = 'COLLECTED' THEN r.event_date END) AS last_date,
    COALESCE(s.stamps, 0) AS stamps, COALESCE(s.redeemed, 0) AS redeemed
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
