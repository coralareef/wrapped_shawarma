import { buildBatches, makeParts, orderedParts, progressKey, validatePlan, type Batch, type PlanPart } from '../domain/production';
import { DomainError, type Modifier, type Order, type OrderItem, type Slot } from '../domain/types';
import { getOrderById, getOrderItems, logEvent } from './orders';

export async function loadProgress(db: D1Database, runId: number): Promise<Map<string, number>> {
  const r = await db
    .prepare(
      `SELECT k.order_item_id, k.part, k.made FROM kitchen_progress k JOIN order_items i ON i.id = k.order_item_id
       JOIN orders o ON o.id = i.order_id WHERE o.run_id = ?`,
    )
    .bind(runId)
    .all<{ order_item_id: number; part: number; made: number }>();
  return new Map(r.results.map((x) => [progressKey(x.order_item_id, x.part), x.made]));
}

export async function loadBatches(db: D1Database, runId: number): Promise<Batch[]> {
  const [orders, items, slots, modifiers] = await db.batch([
    db.prepare("SELECT * FROM orders WHERE run_id = ? AND order_status = 'PLACED' ORDER BY id").bind(runId),
    db.prepare("SELECT i.* FROM order_items i JOIN orders o ON o.id = i.order_id WHERE o.run_id = ? AND o.order_status = 'PLACED'").bind(runId),
    db.prepare("SELECT * FROM run_slots WHERE run_id = ? AND kind <> 'WALK_IN' ORDER BY start_time, sort_order, id").bind(runId),
    db.prepare('SELECT * FROM modifiers ORDER BY sort_order, code'),
  ]);
  const slotOrder = new Map((slots.results as unknown as Slot[]).map((s, i) => [s.id, i]));
  return buildBatches(
    orders.results as unknown as Order[],
    items.results as unknown as OrderItem[],
    slotOrder,
    modifiers.results as unknown as Modifier[],
    await loadProgress(db, runId),
  );
}

/**
 * Records wraps made (delta > 0) or undone (delta < 0) for one batch. Taps from two stations both count: every
 * write is guarded per order line, and whatever another device filled first is handed to the next order in line.
 * Returns how many were actually recorded (never more than the batch needs, never below zero).
 */
export async function recordMade(db: D1Database, runId: number, slotId: number, key: string, delta: number, now: Date = new Date()): Promise<number> {
  if (!Number.isInteger(delta) || delta === 0 || Math.abs(delta) > 500) throw new DomainError('BAD_COUNT', 'Enter how many were made.');
  const sign = Math.sign(delta);
  let left = Math.abs(delta);
  for (let attempt = 0; attempt < 6 && left > 0; attempt++) {
    const batch = (await loadBatches(db, runId)).find((b) => b.slot_id === slotId && b.key === key);
    if (!batch) break;
    if (batch.check && sign > 0) throw new DomainError('CHECK_NOTE', 'Read the customer’s note first, then confirm what to make.', 409);
    const lines = sign > 0 ? batch.orders : [...batch.orders].reverse();
    const steps: { line: Batch['orders'][number]; n: number }[] = [];
    let todo = left;
    for (const line of lines) {
      const n = Math.min(todo, sign > 0 ? line.qty - line.made : line.made);
      if (n > 0) steps.push({ line, n });
      todo -= Math.max(n, 0);
    }
    if (!steps.length) break;
    const res = await db.batch(
      steps.map(({ line, n }) =>
        sign > 0
          ? db
              .prepare(
                `INSERT INTO kitchen_progress (order_item_id, part, made, updated_at)
                 SELECT ?1, ?2, ?3, ?5 FROM order_items i JOIN orders o ON o.id = i.order_id WHERE i.id = ?1 AND o.order_status = 'PLACED'
                 ON CONFLICT (order_item_id, part) DO UPDATE SET made = made + excluded.made, updated_at = excluded.updated_at
                 WHERE kitchen_progress.made + excluded.made <= ?4`,
              )
              .bind(line.item_id, line.part, n, line.qty, now.toISOString())
          : db
              .prepare('UPDATE kitchen_progress SET made = made - ?3, updated_at = ?4 WHERE order_item_id = ?1 AND part = ?2 AND made >= ?3')
              .bind(line.item_id, line.part, n, now.toISOString()),
      ),
    );
    steps.forEach((s, i) => {
      if (res[i].meta.changes === 1) left -= s.n;
    });
  }
  return Math.abs(delta) - left;
}

/**
 * Staff have read the order's notes. `plans` says how to make each line; a line left out is made as ordered.
 * Example: 5 Classic with "1 no pickles" becomes 4 as ordered + 1 No Pickles. Prices never change here.
 */
export async function confirmNotes(
  db: D1Database,
  orderId: number,
  plans: { item_id: number; parts: PlanPart[] }[],
  staff: string | null = null,
  now: Date = new Date(),
): Promise<void> {
  const order = await getOrderById(db, orderId);
  if (!order) throw new DomainError('ORDER_NOT_FOUND', 'Order not found.', 404);
  if (order.order_status !== 'PLACED') throw new DomainError('BAD_TRANSITION', 'This order is no longer waiting to be made.', 409);
  const items = await getOrderItems(db, orderId);
  const modifiers = (await db.prepare('SELECT * FROM modifiers').all<Modifier>()).results;
  const same = (a: PlanPart[], b: PlanPart[]) => {
    const flat = (parts: PlanPart[]) => JSON.stringify(parts.map((p) => [p.variant, p.qty, [...p.modifiers].sort(), (p.note ?? '').trim()]));
    return flat(a) === flat(b);
  };
  const writes: D1PreparedStatement[] = [];
  const summary: string[] = [];
  for (const { item_id, parts } of plans) {
    const item = items.find((i) => i.id === item_id);
    if (!item) throw new DomainError('BAD_ITEM', 'That line is not part of this order.');
    const clean = parts.map((p) => ({ variant: p.variant, qty: p.qty, modifiers: [...new Set(p.modifiers)], ...(p.note?.trim() ? { note: p.note.trim() } : {}) }));
    validatePlan(item, clean, modifiers);
    if (same(clean, makeParts(item))) continue;
    // Counts already tapped belong to the old split, so they can't be carried over silently.
    const made = await db.prepare('SELECT COALESCE(SUM(made), 0) AS n FROM kitchen_progress WHERE order_item_id = ?').bind(item.id).first<{ n: number }>();
    if (made!.n > 0) throw new DomainError('ALREADY_MADE', `${made!.n} of these are already marked made. Undo them on the kitchen screen first.`, 409);
    writes.push(
      db
        .prepare('UPDATE order_items SET kitchen_plan_json = ?2 WHERE id = ?1 AND NOT EXISTS (SELECT 1 FROM kitchen_progress WHERE order_item_id = ?1 AND made > 0)')
        .bind(item.id, same(clean, orderedParts(item)) ? null : JSON.stringify(clean)),
    );
    summary.push(`${item.item_name}: ${clean.map((p) => `${p.qty} ${[...p.modifiers, p.note ?? ''].filter(Boolean).join('+') || 'as normal'}`).join(' / ')}`);
  }
  await db.batch([...writes, db.prepare('UPDATE orders SET notes_checked_at = ?2, updated_at = ?2 WHERE id = ?1').bind(orderId, now.toISOString())]);
  await logEvent(db, orderId, 'admin', 'notes_checked', summary.join('; ') || 'make as ordered', staff);
}

export async function setPacked(db: D1Database, orderId: number, itemId: number, packed: boolean, now: Date = new Date()): Promise<void> {
  const r = await db
    .prepare(
      `UPDATE order_items SET packed_at = ?3 WHERE id = ?2 AND order_id = ?1
         AND EXISTS (SELECT 1 FROM orders WHERE id = ?1 AND order_status IN ('PLACED', 'READY'))`,
    )
    .bind(orderId, itemId, packed ? now.toISOString() : null)
    .run();
  if (r.meta.changes !== 1) throw new DomainError('CONFLICT', 'This order changed. Refresh and try again.', 409);
}

/** Packing station's "ready": refuses until every line is ticked, so a drink or sauce can't be forgotten. */
export async function readyIfPacked(db: D1Database, orderId: number, staff: string | null = null, now: Date = new Date()): Promise<void> {
  const r = await db
    .prepare(
      `UPDATE orders SET order_status = 'READY', ready_at = ?2, updated_at = ?2 WHERE id = ?1 AND order_status = 'PLACED'
         AND NOT EXISTS (SELECT 1 FROM order_items WHERE order_id = ?1 AND packed_at IS NULL)`,
    )
    .bind(orderId, now.toISOString())
    .run();
  if (r.meta.changes !== 1) {
    const o = await getOrderById(db, orderId);
    if (o?.order_status === 'PLACED') throw new DomainError('NOT_PACKED', 'Tick every item first.', 409);
    throw new DomainError('BAD_TRANSITION', 'This order is already ready, collected or cancelled.', 409);
  }
  await logEvent(db, orderId, 'admin', 'mark_ready', 'packed and checked', staff);
}
