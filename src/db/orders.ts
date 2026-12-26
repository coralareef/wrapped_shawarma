import { priceCart, type CartLineInput } from '../domain/pricing';
import {
  DomainError,
  type CollectorType,
  type GiftReason,
  type Order,
  type OrderItem,
  type PaymentMethod,
} from '../domain/types';
import { rewardsLeftSql } from './customers';
import { loadMenu } from './menu';
import { getRun, runAvailability } from './runs';
import { loadSettings } from './settings';
import { CUT_MESSAGE, asksForCut } from '../domain/notes';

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
  /** Name typed on the staff device, for the history. */
  staff?: string | null;
  now?: Date;
}

function randomToken(bytes = 18): string {
  const buf = new Uint8Array(bytes);
  crypto.getRandomValues(buf);
  let s = '';
  for (const b of buf) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** Random candidates; the insert takes the first one not used in the run yet, so a code is unique per run. */
function pickupCodeCandidates(n = 60): string[] {
  const buf = new Uint32Array(n);
  crypto.getRandomValues(buf);
  return [...buf].map((v) => String(v % 10000).padStart(4, '0'));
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
  staff?: string | null,
) {
  await db
    .prepare('INSERT INTO order_events (order_id, actor, action, detail, staff) VALUES (?, ?, ?, ?, ?)')
    .bind(orderId, actor, action, detail ?? null, staff ?? null)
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
  const cart = priceCart(input.items, menu, modifiers, { allowGifts: isAdmin });
  if (!isAdmin && [input.customer_note, ...input.items.map((i) => i.comment)].some(asksForCut)) {
    throw new DomainError('CUT_REQUEST', CUT_MESSAGE);
  }
  const freeWraps = cart.lines.filter((l) => l.gift_reason === 'LOYALTY').reduce((n, l) => n + l.quantity, 0);
  const loyalty = freeWraps > 0 ? (await loadSettings(db)).loyalty : null;
  if (loyalty && !loyalty.enabled) throw new DomainError('LOYALTY_OFF', 'Loyalty rewards are switched off.', 409);
  // Checked again inside the transaction, so two devices can't both give away the last reward.
  const rewardOk = loyalty ? `${rewardsLeftSql('?6', loyalty.every)} >= ?7` : '?6 = ?6 AND ?7 = ?7';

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
  if (run.capacity_portions !== null && cart.total_portions > run.capacity_portions - run.booked_portions) {
    throw noChicken(run.capacity_portions - run.booked_portions, cart.total_portions);
  }
  const slotLeft = slot.capacity_wraps - slot.booked_wraps;
  if (cart.total_wraps > slotLeft) {
    throw new DomainError('SLOT_FULL', `The ${slot.label} slot only has ${Math.max(slotLeft, 0)} wraps left. Please pick another time.`, 409);
  }

  const token = randomToken();
  const codes = JSON.stringify(pickupCodeCandidates());
  const nowIso = now.toISOString();
  const markPaid = isAdmin && (!!opts.markPaid || cart.total_cents === 0); // nothing to pay on an all-free order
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
           booked_wraps = booked_wraps + CASE WHEN (status = 'OPEN' OR (?1 = 1 AND status = 'CLOSED')) AND ${rewardOk} THEN ?2 ELSE capacity_wraps + 1 END,
           booked_portions = booked_portions + ?5,
           last_order_seq = last_order_seq + 1,
           updated_at = ?3
         WHERE id = ?4`,
      )
      .bind(allowClosed, w, nowIso, input.run_id, cart.total_portions, input.customer_phone, freeWraps),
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
           created_at, updated_at, collected_at, cash_tendered_cents, chicken_portions, paid_method)
         SELECT 'WR-' || replace(event_date, '-', '') ||
           CASE WHEN ?23 = 1 THEN '-R' || id
                WHEN (SELECT COUNT(*) FROM runs r2 WHERE r2.event_date = runs.event_date AND r2.id < runs.id) = 0 THEN ''
                ELSE char(65 + (SELECT COUNT(*) FROM runs r2 WHERE r2.event_date = runs.event_date AND r2.id < runs.id))
           END || '-' || printf('%03d', last_order_seq),
           ?1, ?2, id, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?20, ?12, ?13, ?14,
           (SELECT c.value FROM json_each(?15) c WHERE c.value NOT IN (SELECT pickup_code FROM orders WHERE run_id = runs.id) LIMIT 1),
           ?16, ?17, ?18, ?18, ?21, ?22, ?24, ?25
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
        codes,
        input.bag_count ?? 1,
        input.customer_note ?? null,
        nowIso,
        input.run_id,
        collectNow ? 'COLLECTED' : 'PLACED',
        collectNow ? nowIso : null,
        input.cash_tendered_cents ?? null,
        fallbackNo ? 1 : 0,
        cart.total_portions,
        markPaid && cart.total_cents > 0 ? input.payment_method : null,
      ),
    ...cart.lines.map((l, i) =>
      db
        .prepare(
          `INSERT INTO order_items (order_id, item_code, item_name, category, quantity, unit_price_cents,
             wrap_units_each, party_config, modifiers_json, modifiers_label, comment, line_total_cents, sort_order,
             portions_each, gift_reason)
           SELECT id, ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?14, ?15 FROM orders WHERE public_token = ?13`,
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
          l.portions_each,
          l.gift_reason,
        ),
    ),
    db
      .prepare(
        `INSERT INTO order_events (order_id, actor, action, detail, created_at, staff)
         SELECT id, ?1, 'created', ?2, ?3, ?5 FROM orders WHERE public_token = ?4`,
      )
      .bind(
        isAdmin ? 'admin' : 'customer',
        `${opts.source} order, ${w} wraps${markPaid ? ', recorded as paid' : ''}${collectNow ? ', collected at the counter' : ''}`,
        nowIso,
        token,
        opts.staff ?? null,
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
      if (fresh && fresh.capacity_portions !== null && fresh.booked_portions + cart.total_portions > fresh.capacity_portions) {
        throw noChicken(fresh.capacity_portions - fresh.booked_portions, cart.total_portions);
      }
      if (freshSlot && freshSlot.booked_wraps + w > freshSlot.capacity_wraps) {
        const left = Math.max(freshSlot.capacity_wraps - freshSlot.booked_wraps, 0);
        throw new DomainError('SLOT_FULL', `The ${freshSlot.label} slot only has ${left} wraps left. Please pick another time.`, 409);
      }
      if (freeWraps > 0) throw new DomainError('NO_REWARD', 'This customer has no free wrap to claim.', 409);
      throw new DomainError('CAPACITY', 'Not enough capacity for this order.', 409);
    }
    throw e;
  }

  const order = await getOrderByToken(db, token);
  if (!order) throw new Error('Order insert did not persist');
  return { order, duplicate: false };
}

function noChicken(left: number, wanted: number): DomainError {
  return new DomainError(
    'NO_CHICKEN',
    left > 0
      ? `Only ${left} portions of chicken left and this order needs ${wanted} (Extra Meat uses one more each).`
      : 'Sorry, we’re out of chicken for this run!',
    409,
  );
}

/** Pickup code and exact location are only revealed once payment is settled (or for cash orders). */
export function pickupReleased(o: Pick<Order, 'order_status' | 'payment_status' | 'payment_method'>): boolean {
  if (o.order_status === 'CANCELLED') return false;
  return o.payment_status === 'PAID' || o.payment_method === 'CASH';
}

const PROOF_OK_STATE = `order_status IN ('PLACED','READY') AND payment_status IN ('UNPAID','PROOF_RECEIVED')`;

/**
 * Customer uploads a transfer screenshot. Sets PROOF_RECEIVED only; a human must verify.
 * Cash customers may do this too: in Run 2 several chose cash, then transferred before coming.
 */
export async function addPaymentProof(
  db: D1Database,
  token: string,
  contentType: string,
  bytes: ArrayBuffer,
  now: Date = new Date(),
): Promise<Order> {
  const order = await getOrderByToken(db, token);
  if (!order) throw new DomainError('ORDER_NOT_FOUND', 'Order not found.', 404);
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
  | 'pay_and_collect'
  | 'claim_transfer'
  | 'reject_proof'
  | 'mark_unpaid'
  | 'mark_ready'
  | 'undo_ready'
  | 'mark_collected'
  | 'collect_unpaid'
  | 'undo_collected'
  | 'cancel'
  | 'mark_refunded';

export const ADMIN_ACTIONS: AdminAction[] = [
  'mark_paid',
  'pay_and_collect',
  'claim_transfer',
  'reject_proof',
  'mark_unpaid',
  'mark_ready',
  'undo_ready',
  'mark_collected',
  'collect_unpaid',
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
  extra: { method?: PaymentMethod | null; staff?: string | null } = {},
): Promise<Order> {
  const t = now.toISOString();
  const staff = extra.staff ?? null;
  // How the money came in. Not told? A claimed or screenshotted payment is a transfer, otherwise what they chose.
  const method = extra.method ? `'${extra.method === 'CASH' ? 'CASH' : 'BANK_TRANSFER'}'` : "CASE WHEN payment_status = 'PROOF_RECEIVED' THEN 'BANK_TRANSFER' ELSE payment_method END";
  const sql: Record<Exclude<AdminAction, 'cancel'>, { set: string; where: string; error: string }> = {
    mark_paid: {
      set: `paid_method = ${method}, payment_status = 'PAID', paid_at = ?1`,
      // COLLECTED is included for food that was handed over first and paid for later.
      where: "order_status IN ('PLACED','READY','COLLECTED') AND payment_status IN ('UNPAID','PROOF_RECEIVED')",
      error: 'Only unpaid orders can be marked paid.',
    },
    /** One tap at the door: money and handover in a single update, so a double tap can't take payment twice. */
    pay_and_collect: {
      set: `paid_method = ${method}, payment_status = 'PAID', paid_at = ?1, order_status = 'COLLECTED', collected_at = ?1`,
      where: "order_status IN ('PLACED','READY') AND payment_status IN ('UNPAID','PROOF_RECEIVED')",
      error: 'This order is already paid or collected.',
    },
    /** The customer says they transferred. Still not paid: someone has to see it in the bank app. */
    claim_transfer: {
      set: "payment_status = 'PROOF_RECEIVED'",
      where: "order_status IN ('PLACED','READY','COLLECTED') AND payment_status = 'UNPAID'",
      error: 'Only unpaid orders can be set to “check transfer”.',
    },
    reject_proof: {
      set: "payment_status = 'UNPAID'",
      where: "payment_status = 'PROOF_RECEIVED'",
      error: 'There is no transfer waiting to be checked.',
    },
    mark_unpaid: {
      set: `payment_status = CASE WHEN EXISTS (SELECT 1 FROM payment_proofs p WHERE p.order_id = orders.id) THEN 'PROOF_RECEIVED' ELSE 'UNPAID' END, paid_at = NULL, paid_method = NULL`,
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
    /** The one exception to "pay first": needs a written reason and stays on the list of money owed. */
    collect_unpaid: {
      set: "order_status = 'COLLECTED', collected_at = ?1",
      where: "order_status IN ('PLACED','READY') AND payment_status IN ('UNPAID','PROOF_RECEIVED')",
      error: 'Only unpaid, uncollected orders can be handed over this way.',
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
          `UPDATE runs SET booked_wraps = booked_wraps - (SELECT total_wraps FROM orders WHERE id = ?1),
             booked_portions = booked_portions - (SELECT chicken_portions FROM orders WHERE id = ?1), updated_at = ?2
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
    await logEvent(db, orderId, 'admin', 'cancel', reason, staff);
    return (await getOrderById(db, orderId))!;
  }

  const def = sql[action];
  if (!def) throw new DomainError('UNKNOWN_ACTION', 'Unknown action.');
  if (action === 'collect_unpaid' && !reason) throw new DomainError('REASON_REQUIRED', 'Write who agreed and why before handing over unpaid food.');
  const res = await db
    .prepare(`UPDATE orders SET ${def.set}, updated_at = ?1 WHERE id = ?2 AND ${def.where}`)
    .bind(t, orderId)
    .run();
  if (res.meta.changes !== 1) {
    const exists = await getOrderById(db, orderId);
    if (!exists) throw new DomainError('ORDER_NOT_FOUND', 'Order not found.', 404);
    throw new DomainError('BAD_TRANSITION', def.error, 409);
  }
  const after = (await getOrderById(db, orderId))!;
  const how = after.paid_method === 'CASH' ? 'cash' : 'transfer';
  if (action === 'pay_and_collect') {
    await logEvent(db, orderId, 'admin', 'mark_paid', how, staff);
    await logEvent(db, orderId, 'admin', 'mark_collected', null, staff);
  } else {
    await logEvent(db, orderId, 'admin', action, action === 'mark_paid' ? [how, reason].filter(Boolean).join('; ') : reason, staff);
  }
  return after;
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
export async function updateOrderDetails(db: D1Database, orderId: number, patch: OrderPatch, now: Date = new Date(), staff: string | null = null): Promise<Order> {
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
  if (changes.length) await logEvent(db, orderId, 'admin', 'edit', changes.join('; '), staff);
  return (await getOrderById(db, orderId))!;
}

/**
 * Adds one free item to an order that is already in (birthday wrap, loyalty reward). It costs nothing but still
 * takes a wrap and chicken, and shows up on the kitchen screen, stickers and packing list like any other item.
 */
export async function addGift(
  db: D1Database,
  orderId: number,
  itemCode: string,
  reason: GiftReason,
  staff: string | null = null,
  now: Date = new Date(),
): Promise<Order> {
  const order = await getOrderById(db, orderId);
  if (!order) throw new DomainError('ORDER_NOT_FOUND', 'Order not found.', 404);
  const { menu, modifiers } = await loadMenu(db);
  if (menu.find((m) => m.code === itemCode)?.category === 'PARTY_SET') throw new DomainError('BAD_GIFT', 'Party Sets can’t be added as a free item.');
  const line = priceCart([{ item_code: itemCode, quantity: 1, gift: reason }], menu, modifiers, { allowGifts: true }).lines[0];
  const { loyalty } = await loadSettings(db);
  if (reason === 'LOYALTY' && !loyalty.enabled) throw new DomainError('LOYALTY_OFF', 'Loyalty rewards are switched off.', 409);
  const t = now.toISOString();
  const ok = `EXISTS (SELECT 1 FROM orders WHERE id = ?1 AND order_status = 'PLACED' AND capacity_released = 0)${
    reason === 'LOYALTY' ? ` AND ${rewardsLeftSql('(SELECT customer_phone FROM orders WHERE id = ?1)', loyalty.every)} >= 1` : ''
  }`;
  try {
    await db.batch([
      // Not allowed (collected meanwhile, reward already used)? capacity+1 breaks the CHECK and nothing is saved.
      db
        .prepare(
          `UPDATE runs SET booked_wraps = booked_wraps + CASE WHEN ${ok} THEN ?2 ELSE capacity_wraps + 1 END,
             booked_portions = booked_portions + ?3, updated_at = ?4 WHERE id = ?5`,
        )
        .bind(orderId, line.wraps, line.portions_each, t, order.run_id),
      db.prepare('UPDATE run_slots SET booked_wraps = booked_wraps + ?2 WHERE id = (SELECT slot_id FROM orders WHERE id = ?1)').bind(orderId, line.wraps),
      db
        .prepare(
          `INSERT INTO order_items (order_id, item_code, item_name, category, quantity, unit_price_cents, wrap_units_each,
             modifiers_json, modifiers_label, line_total_cents, sort_order, portions_each, gift_reason)
           VALUES (?1, ?2, ?3, ?4, 1, 0, ?5, '[]', '', 0, (SELECT COALESCE(MAX(sort_order), 0) + 1 FROM order_items WHERE order_id = ?1), ?6, ?7)`,
        )
        .bind(orderId, line.item_code, line.item_name, line.category, line.wrap_units_each, line.portions_each, reason),
      db
        .prepare('UPDATE orders SET total_wraps = total_wraps + ?2, chicken_portions = chicken_portions + ?3, updated_at = ?4 WHERE id = ?1')
        .bind(orderId, line.wraps, line.portions_each, t),
      db
        .prepare("INSERT INTO order_events (order_id, actor, action, detail, staff) VALUES (?1, 'admin', 'gift_added', ?2, ?3)")
        .bind(orderId, `${line.item_name} (${reason === 'LOYALTY' ? 'loyalty reward' : 'complimentary'})`, staff),
    ]);
  } catch (e) {
    if (!isCheckFailure(e)) throw e;
    const fresh = await getOrderById(db, orderId);
    if (fresh?.order_status !== 'PLACED') throw new DomainError('BAD_TRANSITION', 'Free items can only be added before the order is ready.', 409);
    if (reason === 'LOYALTY') {
      const left = await db.prepare(`SELECT ${rewardsLeftSql('?1', loyalty.every)} AS n`).bind(fresh.customer_phone).first<{ n: number }>();
      if ((left?.n ?? 0) < 1) throw new DomainError('NO_REWARD', 'This customer has no free wrap to claim.', 409);
    }
    throw new DomainError('CAPACITY', 'No room left for another wrap in this run or pickup time.', 409);
  }
  return (await getOrderById(db, orderId))!;
}

/** Why two orders can't become one, or null when they can. */
export function mergeBlocker(keep: Order, other: Order): string | null {
  if (keep.id === other.id || keep.run_id !== other.run_id) return 'These orders are not in the same run.';
  if (!keep.customer_phone || keep.customer_phone !== other.customer_phone) return 'The phone numbers are different.';
  if (keep.order_status !== 'PLACED' || other.order_status !== 'PLACED') return 'One of them is already ready, collected or cancelled.';
  if (keep.slot_id !== other.slot_id) return 'The pickup times are different. Move one first.';
  if (keep.payment_status !== other.payment_status) return 'One is paid and the other is not. Settle the payment first, or just hand them over together.';
  if (keep.payment_status !== 'PAID' && keep.payment_method !== other.payment_method) return 'One is cash and the other is transfer. Just hand them over together.';
  if (keep.payment_status === 'PAID' && keep.paid_method !== other.paid_method) return 'They were paid in different ways. Just hand them over together.';
  return null;
}

/**
 * Combines two orders of the same person: `other`'s items, screenshots and money move to `keep`, which keeps its
 * pickup code. The emptied order is closed and its customer link opens the combined order. Wraps and chicken stay
 * booked exactly once. The conditions are checked again inside the transaction; a double tap changes nothing.
 */
export async function mergeOrders(db: D1Database, keepId: number, otherId: number, staff: string | null = null, now: Date = new Date()): Promise<Order> {
  const [keep, other] = await Promise.all([getOrderById(db, keepId), getOrderById(db, otherId)]);
  if (!keep || !other) throw new DomainError('ORDER_NOT_FOUND', 'Order not found.', 404);
  const why = mergeBlocker(keep, other);
  if (why) throw new DomainError('CANT_MERGE', why, 409);
  const t = now.toISOString();
  const merged = '(SELECT merged_into FROM orders WHERE id = ?2) = ?1';
  const res = await db.batch([
    db
      .prepare(
        `UPDATE orders SET order_status = 'CANCELLED', cancelled_at = ?3, cancel_reason = 'Combined with another order',
           merged_into = ?1, capacity_released = 1, updated_at = ?3
         WHERE id = ?2 AND id <> ?1 AND order_status = 'PLACED' AND capacity_released = 0 AND EXISTS (
           SELECT 1 FROM orders a WHERE a.id = ?1 AND a.run_id = orders.run_id AND a.slot_id = orders.slot_id
             AND a.customer_phone <> '' AND a.customer_phone = orders.customer_phone AND a.order_status = 'PLACED'
             AND a.payment_status = orders.payment_status AND a.paid_method IS orders.paid_method
             AND (a.payment_status = 'PAID' OR a.payment_method = orders.payment_method))`,
      )
      .bind(keepId, otherId, t),
    db
      .prepare(
        `UPDATE orders SET
           total_cents = total_cents + b.c, total_wraps = total_wraps + b.w, chicken_portions = chicken_portions + b.p,
           bag_count = MIN(26, bag_count + b.bags),
           customer_note = NULLIF(TRIM(COALESCE(customer_note, '') || CASE WHEN customer_note <> '' AND b.note <> '' THEN ' / ' ELSE '' END || b.note), ''),
           admin_note = NULLIF(TRIM(COALESCE(admin_note, '') || CASE WHEN admin_note <> '' AND b.anote <> '' THEN ' / ' ELSE '' END || b.anote), ''),
           notes_checked_at = CASE WHEN b.unread THEN NULL ELSE notes_checked_at END,
           updated_at = ?3
         FROM (SELECT total_cents AS c, total_wraps AS w, chicken_portions AS p, bag_count AS bags, COALESCE(customer_note, '') AS note,
                 COALESCE(admin_note, '') AS anote,
                 notes_checked_at IS NULL AND (COALESCE(customer_note, '') <> '' OR EXISTS (SELECT 1 FROM order_items i WHERE i.order_id = ?2 AND i.comment IS NOT NULL)) AS unread
               FROM orders WHERE id = ?2) AS b
         WHERE orders.id = ?1 AND ${merged} AND b.w + b.c > 0`,
      )
      .bind(keepId, otherId, t),
    db.prepare(`UPDATE order_items SET order_id = ?1, sort_order = sort_order + 100 WHERE order_id = ?2 AND ${merged}`).bind(keepId, otherId),
    db.prepare(`UPDATE payment_proofs SET order_id = ?1 WHERE order_id = ?2 AND ${merged}`).bind(keepId, otherId),
    // Emptied, so sales, chicken and the CSV count the food and money once (on the kept order).
    db.prepare("UPDATE orders SET total_cents = 0, total_wraps = 0, chicken_portions = 0, payment_status = 'UNPAID', paid_method = NULL, paid_at = NULL WHERE id = ?2 AND merged_into = ?1").bind(keepId, otherId),
  ]);
  if (res[0].meta.changes !== 1) throw new DomainError('CONFLICT', 'One of the orders just changed. Refresh and try again.', 409);
  await logEvent(db, keepId, 'admin', 'combined', `${other.order_no} (code ${other.pickup_code}, ${other.total_cents / 100} BND) added to this order`, staff);
  await logEvent(db, otherId, 'admin', 'combined', `moved into ${keep.order_no} (code ${keep.pickup_code})`, staff);
  return (await getOrderById(db, keepId))!;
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
