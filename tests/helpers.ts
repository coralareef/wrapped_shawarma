import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { getPlatformProxy } from 'wrangler';
import type { Env } from '../src/env';

type Proxy = Awaited<ReturnType<typeof getPlatformProxy<Env>>>;

/** A fresh, in-memory local D1 (real SQLite via Miniflare) with all migrations applied (or only those `pick` accepts). */
export async function createTestDb(pick: (file: string) => boolean = () => true): Promise<{ db: D1Database; dispose: () => Promise<void>; proxy: Proxy }> {
  const proxy = await getPlatformProxy<Env>({ configPath: 'wrangler.toml', persist: false });
  await applyMigrations(proxy.env.DB, pick);
  return { db: proxy.env.DB, proxy, dispose: () => proxy.dispose() };
}

export async function applyMigrations(db: D1Database, pick: (file: string) => boolean): Promise<void> {
  const dir = 'db/migrations';
  for (const file of readdirSync(dir).filter((f) => f.endsWith('.sql') && pick(f)).sort()) {
    const sql = readFileSync(join(dir, file), 'utf8')
      .split('\n')
      .filter((line) => !line.trim().startsWith('--'))
      .join('\n');
    const statements = sql
      .split(/;\s*\n/)
      .map((s) => s.trim().replace(/;$/, ''))
      .filter(Boolean);
    await db.batch(statements.map((s) => db.prepare(s)));
  }
}

export async function createRun(
  db: D1Database,
  opts: { capacity?: number; slots?: number[]; status?: string; event_date?: string; open_at?: string | null; close_at?: string | null } = {},
): Promise<{ runId: number; slotIds: number[] }> {
  const run = await db
    .prepare(
      `INSERT INTO runs (name, event_date, orders_open_at, orders_close_at, status, capacity_wraps)
       VALUES ('Test Run', ?, ?, ?, ?, ?) RETURNING id`,
    )
    .bind(opts.event_date ?? '2026-12-20', opts.open_at ?? null, opts.close_at ?? null, opts.status ?? 'OPEN', opts.capacity ?? 200)
    .first<{ id: number }>();
  const slotIds: number[] = [];
  for (const [i, cap] of (opts.slots ?? [100, 100]).entries()) {
    const s = await db
      .prepare(
        `INSERT INTO run_slots (run_id, label, start_time, end_time, capacity_wraps, sort_order)
         VALUES (?, ?, ?, ?, ?, ?) RETURNING id`,
      )
      .bind(run!.id, `Slot ${i + 1}`, `${14 + i}:00`, `${15 + i}:00`, cap, i)
      .first<{ id: number }>();
    slotIds.push(s!.id);
  }
  return { runId: run!.id, slotIds };
}

export const baseOrder = (runId: number, slotId: number, overrides: Record<string, unknown> = {}) => ({
  run_id: runId,
  slot_id: slotId,
  customer_name: 'Test Customer',
  customer_phone: '6738000001',
  collector_type: 'SELF' as const,
  payment_method: 'BANK_TRANSFER' as const,
  items: [{ item_code: 'CLASSIC_SHAWARMA', quantity: 1 }],
  ...overrides,
});
