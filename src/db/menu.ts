import type { MenuItem, Modifier } from '../domain/types';

export async function loadMenu(db: D1Database): Promise<{ menu: MenuItem[]; modifiers: Modifier[] }> {
  const [menu, modifiers] = await db.batch([
    db.prepare('SELECT * FROM menu_items ORDER BY sort_order, code'),
    db.prepare('SELECT * FROM modifiers ORDER BY sort_order, code'),
  ]);
  return { menu: menu.results as unknown as MenuItem[], modifiers: modifiers.results as unknown as Modifier[] };
}
