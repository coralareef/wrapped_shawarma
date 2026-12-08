import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb } from './helpers';

let db: D1Database;
let dispose: () => Promise<void>;
beforeAll(async () => ({ db, dispose } = await createTestDb()));
afterAll(async () => dispose());

describe('menu after all migrations', () => {
  it('offers exactly Coca-Cola, 7-Up and Soya Bean Milk as drinks, in that order', async () => {
    const r = await db
      .prepare("SELECT name, price_cents, wrap_units FROM menu_items WHERE category = 'DRINK' AND is_available = 1 ORDER BY sort_order")
      .all<{ name: string; price_cents: number; wrap_units: number }>();
    expect(r.results.map((d) => d.name)).toEqual(['Coca-Cola', '7-Up', 'Soya Bean Milk']);
    expect(r.results.every((d) => d.wrap_units === 0)).toBe(true);
  });

  it('keeps retired drinks (switched off) so past orders and reports still resolve', async () => {
    const r = await db
      .prepare("SELECT code FROM menu_items WHERE code IN ('DRINK_SPRITE','DRINK_FANTA','DRINK_SUCI','DRINK_HEAVEN_EARTH') AND is_available = 0")
      .all();
    expect(r.results).toHaveLength(4);
  });
});
