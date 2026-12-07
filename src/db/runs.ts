import type { Run, Slot } from '../domain/types';

export async function getRun(db: D1Database, id: number): Promise<Run | null> {
  return db.prepare('SELECT * FROM runs WHERE id = ?').bind(id).first<Run>();
}

export async function getSlots(db: D1Database, runId: number): Promise<Slot[]> {
  const r = await db.prepare('SELECT * FROM run_slots WHERE run_id = ? ORDER BY sort_order, start_time, id').bind(runId).all<Slot>();
  return r.results;
}

export type RunAvailability =
  | { state: 'OPEN' }
  | { state: 'NOT_YET_OPEN'; opens_at: string }
  | { state: 'CLOSED' }
  | { state: 'SOLD_OUT' };

/** Whether the public shop may take orders for this run right now. */
export function runAvailability(run: Run, now: Date = new Date()): RunAvailability {
  if (run.status !== 'OPEN') return { state: 'CLOSED' };
  if (run.orders_open_at && now.getTime() < Date.parse(run.orders_open_at)) {
    return { state: 'NOT_YET_OPEN', opens_at: run.orders_open_at };
  }
  if (run.orders_close_at && now.getTime() >= Date.parse(run.orders_close_at)) return { state: 'CLOSED' };
  if (run.booked_wraps >= run.capacity_wraps) return { state: 'SOLD_OUT' };
  return { state: 'OPEN' };
}

/**
 * The run the public shop shows: the soonest OPEN run that is taking orders,
 * otherwise the soonest OPEN run that hasn't opened yet / is sold out.
 */
export async function getStorefrontRun(db: D1Database, now: Date = new Date()): Promise<Run | null> {
  const r = await db.prepare("SELECT * FROM runs WHERE status = 'OPEN' ORDER BY event_date, id").all<Run>();
  const runs = r.results;
  const taking = runs.find((run) => runAvailability(run, now).state === 'OPEN');
  if (taking) return taking;
  const upcoming = runs.find((run) => {
    const s = runAvailability(run, now).state;
    return s === 'NOT_YET_OPEN' || s === 'SOLD_OUT';
  });
  return upcoming ?? null;
}
