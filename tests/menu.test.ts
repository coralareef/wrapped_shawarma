import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import app from '../src/index';
import type { Env } from '../src/env';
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

  it('lists everything in the rice bowl', async () => {
    const r = await db.prepare("SELECT description, price_cents FROM menu_items WHERE code = 'SHAWARMA_OVER_RICE'").first();
    expect(r).toEqual({ description: 'Basmati rice topped with shaved shawarma, lettuce, pickles, garlic sauce and red sauce.', price_cents: 700 });
  });

  it('keeps retired drinks (switched off) so past orders and reports still resolve', async () => {
    const r = await db
      .prepare("SELECT code FROM menu_items WHERE code IN ('DRINK_SPRITE','DRINK_FANTA','DRINK_SUCI','DRINK_HEAVEN_EARTH') AND is_available = 0")
      .all();
    expect(r.results).toHaveLength(4);
  });

  it('hides retired drinks from customers, but still shows a normal item as sold out', async () => {
    const shop = async () => {
      const r = await app.request('https://shop.test/api/public/storefront', {}, { DB: db } as Env);
      return ((await r.json()) as { menu: { code: string; available: boolean }[] }).menu;
    };
    expect((await shop()).filter((m) => m.code.startsWith('DRINK_')).map((m) => m.code)).toEqual(['DRINK_COCA_COLA', 'DRINK_7UP', 'DRINK_SOYA']);
    await db.prepare("UPDATE menu_items SET is_available = 0 WHERE code = 'DRINK_7UP'").run();
    await db.prepare("UPDATE menu_items SET is_available = 1 WHERE code = 'DRINK_SPRITE'").run();
    const now = await shop();
    expect(now.find((m) => m.code === 'DRINK_7UP')).toMatchObject({ available: false });
    expect(now.find((m) => m.code === 'DRINK_SPRITE')).toMatchObject({ available: true });
    await db.prepare("UPDATE menu_items SET is_available = 1 WHERE code = 'DRINK_7UP'").run();
    await db.prepare("UPDATE menu_items SET is_available = 0 WHERE code = 'DRINK_SPRITE'").run();
  });
});
