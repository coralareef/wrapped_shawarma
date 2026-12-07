import { priceCart, type CartLineInput } from '../domain/pricing';
import {
  DomainError,
  type CollectorType,
  type Order,
  type OrderItem,
  type PaymentMethod,
} from '../domain/types';
import { loadMenu } from './menu';
import { getRun, runAvailability } from './runs';

export const MAX_OPEN_UNPAID_ORDERS_PER_PHONE = 3;
export const MAX_PROOFS_PER_ORDER = 5;

export interface CreateOrderInput {
  run_id: number;
  slot_id: number;
  customer_name: string;
  customer_phone: string; // already normalised digits
  collector_type: CollectorType;
  collector_name?: string | null;
  collector_phone?: string | null;
  payment_method: PaymentMethod;
  customer_note?: string | null;
  items: CartLineInput[];
  client_ref?: string | null;
  bag_count?: number;
  /** Cash handed over at the till (for change on the receipt). */
  cash_tendered_cents?: number | null;
}

export interface CreateOrderOptions {
  source: 'WEB' | 'ADMIN';
  /** Admin only: record the order as already paid (e.g. cash taken, transfer seen). */
  markPaid?: boolean;
  /** Admin only (till sale): the customer takes the food now. Requires markPaid. */
  collectNow?: boolean;
  now?: Date;
}

function randomToken(bytes = 18): string {
  const buf = new Uint8Array(bytes);
  crypto.getRandomValues(buf);
  let s = '';
  for (const b of buf) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function randomPickupCode(): string {
  const buf = new Uint32Array(1);
  crypto.getRandomValues(buf);
  return String(buf[0] % 10000).padStart(4, '0');
}

const isCheckFailure = (e: unknown) => /CHECK constraint failed/i.test(String((e as Error)?.message ?? e));
const isOrderNoDuplicate = (e: unknown) => /UNIQUE constraint failed: orders\.order_no/i.test(String((e as Error)?.message ?? e));
const isClientRefDuplicate = (e: unknown) =>
  /UNIQUE constraint failed: orders\.client_ref/i.test(String((e as Error)?.message ?? e));

export async function getOrderByToken(db: D1Database, token: string): Promise<Order | null> {
  return db.prepare('SELECT * FROM orders WHERE public_token = ?').bind(token).first<Order>();
}

export async function getOrderById(db: D1Database, id: number): Promise<Order | null> {
  return db.prepare('SELECT * FROM orders WHERE id = ?').bind(id).first<Order>();
}

export async function getOrderItems(db: D1Database, orderId: number): Promise<OrderItem[]> {
  const r = await db.prepare('SELECT * FROM order_items WHERE order_id = ? ORDER BY sort_order, id').bind(orderId).all<OrderItem>();
  return r.results;
}

export async function logEvent(
  db: D1Database,
  orderId: number,
  actor: 'customer' | 'admin' | 'system',
  action: string,
  detail?: string | null,
) {
  await db
    .prepare('INSERT INTO order_events (order_id, actor, action, detail) VALUES (?, ?, ?, ?)')
    .bind(orderId, actor, action, detail ?? null)
    .run();
}

/**
 * Creates an order and reserves its wraps on the run and the pickup slot in a
 * single transaction. The CHECK constraints on runs/run_slots make overselling
 * impossible: if either would exceed capacity the whole batch is rolled back.
 */
export async function createOrder(
  db: D1Database,
  input: CreateOrderInput,
  opts: CreateOrderOptions,
): Promise<{ order: Order; duplicate: boolean }> {
  const now = opts.now ?? new Date();
  const isAdmin = opts.source === 'ADMIN';

  if (input.client_ref) {
    const existing = await db.prepare('SELECT * FROM orders WHERE client_ref = ?').bind(input.client_ref).first<Order>();
    if (existing) return { order: existing, duplicate: true };
  }

  const run = await getRun(db, input.run_id);
  if (!run) throw new DomainError('RUN_NOT_FOUND', 'That run no longer exists.', 404);
  if (isAdmin) {
    if (run.status !== 'OPEN' && run.status !== 'CLOSED') {
      throw new DomainError('RUN_NOT_ACCEPTING', `This run is ${run.status.toLowerCase()}; open or close it first to add orders.`, 409);
    }
  } else {
    const avail = runAvailability(run, now);
    if (avail.state === 'NOT_YET_OPEN') throw new DomainError('RUN_NOT_OPEN', 'Preorders for this run have not opened yet.', 409);
    if (avail.state === 'CLOSED') throw new DomainError('RUN_CLOSED', 'Preorders for this run are closed.', 409);
    if (avail.state === 'SOLD_OUT') throw new DomainError('SOLD_OUT', 'Sorry, this run is sold out!', 409);
  }

  const slot = await db
    .prepare('SELECT * FROM run_slots WHERE id = ? AND run_id = ?')
    .bind(input.slot_id, input.run_id)
    .first<{ id: number; label: string; capacity_wraps: number; booked_wraps: number; is_active: number }>();
  if (!slot) throw new DomainError('SLOT_NOT_FOUND', 'Please choose a pickup time.', 400);
  if (!slot.is_active && !isAdmin) throw new DomainError('SLOT_UNAVAILABLE', 'That pickup time is no longer available.', 409);

  const { menu, modifiers } = await loadMenu(db);
  const cart = priceCart(input.items, menu, modifiers);

  if (!isAdmin) {
    const open = await db
      .prepare(
        "SELECT COUNT(*) AS n FROM orders WHERE run_id = ? AND customer_phone = ? AND order_status IN ('PLACED','READY') AND payment_status = 'UNPAID'",
      )
      .bind(input.run_id, input.customer_phone)
      .first<{ n: number }>();
    if ((open?.n ?? 0) >= MAX_OPEN_UNPAID_ORDERS_PER_PHONE) {
      throw new DomainError(
        'TOO_MANY_UNPAID',
        'You already have unpaid orders for this run. Please pay for or cancel those first (message us on WhatsApp).',
        429,
      );
    }
  }

  // Friendly early messages (the database constraint below is the real guard).
  const runLeft = run.capacity_wraps - run.booked_wraps;
  if (cart.total_wraps > runLeft) {
    throw new DomainError('SOLD_OUT', runLeft > 0 ? `Only ${runLeft} wraps left in this run.` : 'Sorry, this run is sold out!', 409);
  }
  const slotLeft = slot.capacity_wraps - slot.booked_wraps;
  if (cart.total_wraps > slotLeft) {
    throw new DomainError('SLOT_FULL', `The ${slot.label} slot only has ${Math.max(slotLeft, 0)} wraps left. Please pick another time.`, 409);
  }

  const token = randomToken();
  const pickupCode = randomPickupCode();
  const nowIso = now.toISOString();
  const markPaid = isAdmin && !!opts.markPaid;
  const collectNow = markPaid && !!opts.collectNow;
  if (input.cash_tendered_cents != null && input.cash_tendered_cents < cart.total_cents) {
    throw new DomainError('CASH_SHORT', 'Cash given is less than the total.');
  }
  const allowClosed = isAdmin ? 1 : 0;
  const w = cart.total_wraps;

  // Order numbers: WR-<date>-NNN; a 2nd/3rd run on the same date gets a letter (WR-<date>B-NNN).
  // If a run's date was edited and a number would clash, the retry uses the run id (WR-<date>-R<id>-NNN).
  const buildStmts = (fallbackNo: boolean): D1PreparedStatement[] => [
    // A non-accepting run gets capacity+1 added, which violates the CHECK and aborts the batch.
    db
      .prepare(
        `UPDATE runs SET
           booked_wraps = booked_wraps + CASE WHEN status = 'OPEN' OR (?1 = 1 AND status = 'CLOSED') THEN ?2 ELSE capacity_wraps + 1 END,
           last_order_seq = last_order_seq + 1,
           updated_at = ?3
         WHERE id = ?4`,
      )
      .bind(allowClosed, w, nowIso, input.run_id),
    db
      .prepare(
        `UPDATE run_slots SET
           booked_wraps = booked_wraps + CASE WHEN is_active = 1 OR ?1 = 1 THEN ?2 ELSE capacity_wraps + 1 END
         WHERE id = ?3 AND run_id = ?4`,
      )
      .bind(allowClosed, w, input.slot_id, input.run_id),
    db
      .prepare(
        `INSERT INTO orders (
           order_no, public_token, client_ref, run_id, slot_id, source, customer_name, customer_phone,
           total_wraps, total_cents, payment_method, payment_status, paid_at, order_status,
           collector_type, collector_name, collector_phone, pickup_code, bag_count, customer_note,
           created_at, updated_at, collected_at, cash_tendered_cents)
         SELECT 'WR-' || replace(event_date, '-', '') ||
           CASE WHEN ?23 = 1 THEN '-R' || id
                WHEN (SELECT COUNT(*) FROM runs r2 WHERE r2.event_date = runs.event_date AND r2.id < runs.id) = 0 THEN ''
                ELSE char(65 + (SELECT COUNT(*) FROM runs r2 WHERE r2.event_date = runs.event_date AND r2.id < runs.id))
           END || '-' || printf('%03d', last_order_seq),
           ?1, ?2, id, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?20, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?18, ?21, ?22
         FROM runs WHERE id = ?19`,
      )
      .bind(
        token,
        input.client_ref ?? null,
        input.slot_id,
        opts.source,
        input.customer_name,
        input.customer_phone,
        w,
        cart.total_cents,
        input.payment_method,
        markPaid ? 'PAID' : 'UNPAID',
        markPaid ? nowIso : null,
        input.collector_type,
        input.collector_type === 'SELF' ? null : input.collector_name ?? null,
        input.collector_type === 'SELF' ? null : input.collector_phone ?? null,
        pickupCode,
        input.bag_count ?? 1,
        input.customer_note ?? null,
        nowIso,
        input.run_id,
        collectNow ? 'COLLECTED' : 'PLACED',
        collectNow ? nowIso : null,
        input.cash_tendered_cents ?? null,
        fallbackNo ? 1 : 0,
      ),
    ...cart.lines.map((l, i) =>
      db
        .prepare(
          `INSERT INTO order_items (order_id, item_code, item_name, category, quantity, unit_price_cents,
             wrap_units_each, party_config, modifiers_json, modifiers_label, comment, line_total_cents, sort_order)
           SELECT id, ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12 FROM orders WHERE public_token = ?13`,
        )
        .bind(
          l.item_code,
          l.item_name,
          l.category,
          l.quantity,
          l.unit_price_cents,
          l.wrap_units_each,
          l.party_config,
          JSON.stringify(l.modifiers),
          l.modifiers_label,
          l.comment,
          l.line_total_cents,
          i,
          token,
        ),
    ),
    db
      .prepare(
        `INSERT INTO order_events (order_id, actor, action, detail, created_at)
         SELECT id, ?1, 'created', ?2, ?3 FROM orders WHERE public_token = ?4`,
      )
      .bind(
        isAdmin ? 'admin' : 'customer',
        `${opts.source} order, ${w} wraps${markPaid ? ', recorded as paid' : ''}${collectNow ? ', collected at the counter' : ''}`,
        nowIso,
        token,
      ),
  ];

  try {
    try {
      await db.batch(buildStmts(false));
    } catch (e) {
      if (!isOrderNoDuplicate(e)) throw e;
      await db.batch(buildStmts(true));
    }
  } catch (e) {
    if (isClientRefDuplicate(e) && input.client_ref) {
      const existing = await db.prepare('SELECT * FROM orders WHERE client_ref = ?').bind(input.client_ref).first<Order>();
      if (existing) return { order: existing, duplicate: true };
    }
    if (isCheckFailure(e)) {
      const fresh = await getRun(db, input.run_id);
      const freshSlot = await db
        .prepare('SELECT capacity_wraps, booked_wraps, label FROM run_slots WHERE id = ?')
        .bind(input.slot_id)
        .first<{ capacity_wraps: number; booked_wraps: number; label: string }>();
      if (fresh && !(fresh.status === 'OPEN' || (isAdmin && fresh.status === 'CLOSED'))) {
        throw new DomainError('RUN_CLOSED', 'Preorders for this run are closed.', 409);
      }
      if (fresh && fresh.booked_wraps + w > fresh.capacity_wraps) {
        const left = fresh.capacity_wraps - fresh.booked_wraps;
        throw new DomainError('SOLD_OUT', left > 0 ? `Only ${left} wraps left in this run.` : 'Sorry, this run is sold out!', 409);
      }
      if (freshSlot) {
        const left = Math.max(freshSlot.capacity_wraps - freshSlot.booked_wraps, 0);
        throw new DomainError('SLOT_FULL', `The ${freshSlot.label} slot only has ${left} wraps left. Please pick another time.`, 409);
      }
      throw new DomainError('CAPACITY', 'Not enough capacity for this order.', 409);
    }
    throw e;
  }

  const order = await getOrderByToken(db, token);
  if (!order) throw new Error('Order insert did not persist');
  return { order, duplicate: false };
}

/** Pickup code and exact location are only revealed once payment is settled (or for cash orders). */
export function pickupReleased(o: Pick<Order, 'order_status' | 'payment_status' | 'payment_method'>): boolean {
  if (o.order_status === 'CANCELLED') return false;
  return o.payment_status === 'PAID' || o.payment_method === 'CASH';
}

const PROOF_OK_STATE = `order_status IN ('PLACED','READY') AND payment_method = 'BANK_TRANSFER' AND payment_status IN ('UNPAID','PROOF_RECEIVED')`;

/** Customer uploads a transfer screenshot. Sets PROOF_RECEIVED only; a human must verify. */
export async function addPaymentProof(
  db: D1Database,
  token: string,
  contentType: string,
  bytes: ArrayBuffer,
  now: Date = new Date(),
): Promise<Order> {
  const order = await getOrderByToken(db, token);
  if (!order) throw new DomainError('ORDER_NOT_FOUND', 'Order not found.', 404);
  if (order.payment_method !== 'BANK_TRANSFER') throw new DomainError('NOT_TRANSFER', 'This order is paid in cash at pickup.', 409);
  if (order.order_status === 'CANCELLED') throw new DomainError('CANCELLED', 'This order was cancelled.', 409);
  if (order.payment_status === 'PAID') throw new DomainError('ALREADY_PAID', 'Payment for this order is already verified.', 409);
  const count = await db.prepare('SELECT COUNT(*) AS n FROM payment_proofs WHERE order_id = ?').bind(order.id).first<{ n: number }>();
  if ((count?.n ?? 0) >= MAX_PROOFS_PER_ORDER) {
    throw new DomainError('TOO_MANY_PROOFS', 'Too many uploads for this order. Please send the screenshot to us on WhatsApp.', 429);
  }
  const nowIso = now.toISOString();
  const res = await db.batch([
    db
      .prepare(
        `INSERT INTO payment_proofs (order_id, content_type, byte_size, data, created_at)
         SELECT id, ?1, ?2, ?3, ?4 FROM orders WHERE public_token = ?5 AND ${PROOF_OK_STATE}`,
      )
      .bind(contentType, bytes.byteLength, bytes, nowIso, token),
    db
      .prepare(`UPDATE orders SET payment_status = 'PROOF_RECEIVED', updated_at = ?1 WHERE public_token = ?2 AND ${PROOF_OK_STATE}`)
      .bind(nowIso, token),
    db
      .prepare(
        `INSERT INTO order_events (order_id, actor, action, detail, created_at)
         SELECT id, 'customer', 'proof_uploaded', ?1, ?2 FROM orders WHERE public_token = ?3 AND payment_status = 'PROOF_RECEIVED'`,
      )
      .bind(`${contentType}, ${Math.round(bytes.byteLength / 1024)} KB`, nowIso, token),
  ]);
  if (res[1].meta.changes !== 1) throw new DomainError('PROOF_REJECTED', 'This order can no longer accept a payment screenshot.', 409);
  return (await getOrderByToken(db, token))!;
}

export type AdminAction =
  | 'mark_paid'
  | 'reject_proof'
  | 'mark_unpaid'
  | 'mark_ready'
  | 'undo_ready'
  | 'mark_collected'
  | 'undo_collected'
  | 'cancel'
  | 'mark_refunded';

export const ADMIN_ACTIONS: AdminAction[] = [
  'mark_paid',
  'reject_proof',
  'mark_unpaid',
  'mark_ready',
  'undo_ready',
  'mark_collected',
  'undo_collected',
  'cancel',
  'mark_refunded',
];

/**
 * Owner state transitions. Each is a single guarded UPDATE, so a stale or
 * double click can never move an order backwards or skip a rule.
 * Payment status and fulfilment status are separate columns.
 */
export async function applyAdminAction(
  db: D1Database,
  orderId: number,
  action: AdminAction,
  reason: string | null = null,
  now: Date = new Date(),
): Promise<Order> {
  const t = now.toISOString();
  const sql: Record<Exclude<AdminAction, 'cancel'>, { set: string; where: string; error: string }> = {
    mark_paid: {
      set: "payment_status = 'PAID', paid_at = ?1",
      where: "order_status IN ('PLACED','READY') AND payment_status IN ('UNPAID','PROOF_RECEIVED')",
      error: 'Only unpaid orders can be marked paid.',
    },
    reject_proof: {
      set: "payment_status = 'UNPAID'",
      where: "payment_status = 'PROOF_RECEIVED'",
      error: 'There is no screenshot waiting for review.',
    },
    mark_unpaid: {
      set: `payment_status = CASE WHEN EXISTS (SELECT 1 FROM payment_proofs p WHERE p.order_id = orders.id) THEN 'PROOF_RECEIVED' ELSE 'UNPAID' END, paid_at = NULL`,
      where: "payment_status = 'PAID' AND order_status IN ('PLACED','READY')",
      error: 'Only paid, uncollected orders can be set back to unpaid.',
    },
    mark_ready: {
      set: "order_status = 'READY', ready_at = ?1",
      where: "order_status = 'PLACED'",
      error: 'Only placed orders can be marked ready.',
    },
    undo_ready: {
      set: "order_status = 'PLACED', ready_at = NULL",
      where: "order_status = 'READY'",
      error: 'Order is not marked ready.',
    },
    mark_collected: {
      set: "order_status = 'COLLECTED', collected_at = ?1",
      where: "order_status IN ('PLACED','READY') AND payment_status = 'PAID'",
      error: 'Payment must be verified (or cash received) before collection.',
    },
    undo_collected: {
      set: "order_status = 'READY', collected_at = NULL",
      where: "order_status = 'COLLECTED'",
      error: 'Order is not marked collected.',
    },
    mark_refunded: {
      set: "payment_status = 'REFUNDED'",
      where: "order_status = 'CANCELLED' AND payment_status IN ('PAID','PROOF_RECEIVED')",
      error: 'Only cancelled orders that were paid can be marked refunded.',
    },
  };

  if (action === 'cancel') {
    // Cancel + release wraps exactly once (capacity_released flag), all in one transaction.
    const res = await db.batch([
      db
        .prepare(
          `UPDATE orders SET order_status = 'CANCELLED', cancelled_at = ?1, cancel_reason = ?2, updated_at = ?1
           WHERE id = ?3 AND order_status IN ('PLACED','READY')`,
        )
        .bind(t, reason, orderId),
      db
        .prepare(
          `UPDATE runs SET booked_wraps = booked_wraps - (SELECT total_wraps FROM orders WHERE id = ?1), updated_at = ?2
           WHERE id = (SELECT run_id FROM orders WHERE id = ?1)
             AND EXISTS (SELECT 1 FROM orders WHERE id = ?1 AND order_status = 'CANCELLED' AND capacity_released = 0)`,
        )
        .bind(orderId, t),
      db
        .prepare(
          `UPDATE run_slots SET booked_wraps = booked_wraps - (SELECT total_wraps FROM orders WHERE id = ?1)
           WHERE id = (SELECT slot_id FROM orders WHERE id = ?1)
             AND EXISTS (SELECT 1 FROM orders WHERE id = ?1 AND order_status = 'CANCELLED' AND capacity_released = 0)`,
        )
        .bind(orderId),
      db
        .prepare(`UPDATE orders SET capacity_released = 1 WHERE id = ?1 AND order_status = 'CANCELLED'`)
        .bind(orderId),
    ]);
    if (res[0].meta.changes !== 1) {
      throw new DomainError('BAD_TRANSITION', 'Only placed or ready orders can be cancelled.', 409);
    }
    await logEvent(db, orderId, 'admin', 'cancel', reason);
    return (await getOrderById(db, orderId))!;
  }

  const def = sql[action];
  if (!def) throw new DomainError('UNKNOWN_ACTION', 'Unknown action.');
  const res = await db
    .prepare(`UPDATE orders SET ${def.set}, updated_at = ?1 WHERE id = ?2 AND ${def.where}`)
    .bind(t, orderId)
    .run();
  if (res.meta.changes !== 1) {
    const exists = await getOrderById(db, orderId);
    if (!exists) throw new DomainError('ORDER_NOT_FOUND', 'Order not found.', 404);
    throw new DomainError('BAD_TRANSITION', def.error, 409);
  }
  await logEvent(db, orderId, 'admin', action, reason);
  return (await getOrderById(db, orderId))!;
}

export interface OrderPatch {
  slot_id?: number;
  bag_count?: number;
  admin_note?: string | null;
  customer_name?: string;
  customer_phone?: string;
  collector_type?: CollectorType;
  collector_name?: string | null;
  collector_phone?: string | null;
}

/** Owner edits details. Moving to another slot moves the wraps atomically. */
export async function updateOrderDetails(db: D1Database, orderId: number, patch: OrderPatch, now: Date = new Date()): Promise<Order> {
  const order = await getOrderById(db, orderId);
  if (!order) throw new DomainError('ORDER_NOT_FOUND', 'Order not found.', 404);
  const t = now.toISOString();
  const changes: string[] = [];

  if (patch.slot_id !== undefined && patch.slot_id !== order.slot_id) {
    if (order.order_status !== 'PLACED' && order.order_status !== 'READY') {
      throw new DomainError('BAD_TRANSITION', 'Only active orders can change pickup time.', 409);
    }
    const target = await db
      .prepare('SELECT id, label FROM run_slots WHERE id = ? AND run_id = ?')
      .bind(patch.slot_id, order.run_id)
      .first<{ id: number; label: string }>();
    if (!target) throw new DomainError('SLOT_NOT_FOUND', 'That slot is not part of this run.', 400);
    const guard = `EXISTS (SELECT 1 FROM orders WHERE id = ?1 AND slot_id = ?2 AND order_status IN ('PLACED','READY') AND capacity_released = 0)`;
    try {
      const res = await db.batch([
        db
          .prepare(`UPDATE run_slots SET booked_wraps = booked_wraps - ?3 WHERE id = ?2 AND ${guard}`)
          .bind(orderId, order.slot_id, order.total_wraps),
        db
          .prepare(`UPDATE run_slots SET booked_wraps = booked_wraps + ?3 WHERE id = ?4 AND ${guard}`)
          .bind(orderId, order.slot_id, order.total_wraps, patch.slot_id),
        db
          .prepare(`UPDATE orders SET slot_id = ?3, updated_at = ?4 WHERE id = ?1 AND slot_id = ?2 AND order_status IN ('PLACED','READY')`)
          .bind(orderId, order.slot_id, patch.slot_id, t),
      ]);
      if (res[2].meta.changes !== 1) throw new DomainError('CONFLICT', 'Order changed meanwhile; refresh and try again.', 409);
    } catch (e) {
      if (isCheckFailure(e)) throw new DomainError('SLOT_FULL', `${target.label} does not have room for ${order.total_wraps} more wraps.`, 409);
      throw e;
    }
    changes.push(`slot -> ${target.label}`);
  }

  const simple: [keyof OrderPatch, string][] = [
    ['bag_count', 'bag_count'],
    ['admin_note', 'admin_note'],
    ['customer_name', 'customer_name'],
    ['customer_phone', 'customer_phone'],
    ['collector_type', 'collector_type'],
    ['collector_name', 'collector_name'],
    ['collector_phone', 'collector_phone'],
  ];
  const sets: string[] = [];
  const vals: unknown[] = [];
  for (const [key, col] of simple) {
    if (patch[key] !== undefined && patch[key] !== order[key as keyof Order]) {
      sets.push(`${col} = ?`);
      vals.push(patch[key]);
      changes.push(key === 'admin_note' ? 'admin note' : `${key} -> ${String(patch[key])}`);
    }
  }
  if (sets.length) {
    await db
      .prepare(`UPDATE orders SET ${sets.join(', ')}, updated_at = ? WHERE id = ?`)
      .bind(...vals, t, orderId)
      .run();
  }
  if (changes.length) await logEvent(db, orderId, 'admin', 'edit', changes.join('; '));
  return (await getOrderById(db, orderId))!;
}

/** The run's hidden counter slot used by the till (created on first use; one per run). */
export async function getWalkInSlotId(db: D1Database, runId: number): Promise<number> {
  await db
    .prepare(
      `INSERT OR IGNORE INTO run_slots (run_id, label, start_time, end_time, capacity_wraps, is_active, sort_order, kind)
       VALUES (?, 'Walk-in (counter)', '00:00', '23:59', 100000, 0, 999, 'WALK_IN')`,
    )
    .bind(runId)
    .run();
  const row = await db
    .prepare("SELECT id FROM run_slots WHERE run_id = ? AND kind = 'WALK_IN'")
    .bind(runId)
    .first<{ id: number }>();
  if (!row) throw new DomainError('RUN_NOT_FOUND', 'Run not found.', 404);
  return row.id;
}
