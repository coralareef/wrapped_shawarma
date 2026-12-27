import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const shop = readFileSync('public/shop.js', 'utf8');
const seeds = readdirSync('db/migrations').map((f) => readFileSync(`db/migrations/${f}`, 'utf8')).join('\n');
const photos = [...shop.matchAll(/^\s+([A-Z_]+): \{ file: '([a-z]+)'(, wide: true)?/gm)];

describe('menu photos', () => {
  it('belong to real menu items, exist, and stay small enough for phone data', () => {
    expect(photos.length).toBe(5);
    for (const [, code, file, wide] of photos) {
      expect(seeds).toContain(`'${code}'`);
      for (const f of [`${file}.webp`, ...(wide ? [`${file}-wide.webp`] : [])]) {
        expect(existsSync(`public/menu/${f}`), f).toBe(true);
        expect(statSync(`public/menu/${f}`).size, f).toBeLessThan(120_000);
      }
    }
  });
  it('the top pictures and the shared-link picture exist', () => {
    for (const f of ['hand.webp', 'spit.webp', 'share.jpg']) expect(existsSync(`public/menu/${f}`), f).toBe(true);
    expect(readFileSync('src/routes/public.ts', 'utf8')).toContain('/menu/share.jpg');
  });
});
