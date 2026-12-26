import { DomainError } from '../domain/types';

export interface LoyaltySettings {
  enabled: boolean;
  /** Runs a customer must buy at for one free Classic. */
  runs: number;
  /** Circles already crossed off on every new card. For show only: they never make the free wrap come sooner. */
  head_start: number;
}

export interface Settings {
  loyalty: LoyaltySettings;
  /** Short text customers see with the pickup address, e.g. "Red roof, white gate". */
  directions: string;
  /** One item per line, "# " starts a heading. Printed as the prep checklist. */
  prep_list: string;
}

export const DEFAULT_PREP_LIST = `# People (4 roles)
Chicken + fries timer:
Assembly:
Packing:
Pickup + payments:
Relief cover:
# Tools laid out
Sharp knife + sharpener
Scalpel
Tongs + measured scoops
Kitchen scale
Fries timer
Squeeze bottles / sauce dispenser
Trays (price stickers removed)
Pans
First aid kit
Tissues + kitchen roll
# Set up
Foil pre-cut
Bowls next to the rice
Carving station near the fridge
Big sign outside
Hot water bath away from walkways
Spit stands level and does not wobble
Power tested with everything switched on
# Stock counted
Plastic bags, right size
Stickers: Classic / Meaty / Spicy
Paper wrap
Gloves
Mayonnaise
Garlic tubs
Drinks
# Printed
Pickup checklist (2 copies)
Kitchen sheet
Bag labels + stickers`;

const DEFAULTS: Settings = { loyalty: { enabled: false, runs: 3, head_start: 2 }, directions: '', prep_list: DEFAULT_PREP_LIST };

export async function loadSettings(db: D1Database): Promise<Settings> {
  const rows = await db.prepare('SELECT key, value FROM settings').all<{ key: string; value: string }>();
  const out: Settings = { ...DEFAULTS };
  for (const { key, value } of rows.results) {
    try {
      if (key === 'loyalty') out.loyalty = { ...DEFAULTS.loyalty, ...(JSON.parse(value) as Partial<LoyaltySettings>) };
      else if (key === 'directions') out.directions = JSON.parse(value) as string;
      else if (key === 'prep_list') out.prep_list = JSON.parse(value) as string;
    } catch {
      /* unreadable value: keep the default */
    }
  }
  return out;
}

export async function saveSettings(db: D1Database, patch: Partial<Settings>, now = new Date()): Promise<Settings> {
  const entries = Object.entries(patch).filter(([, v]) => v !== undefined);
  if (!entries.length) throw new DomainError('NOTHING', 'Nothing to update.');
  await db.batch(
    entries.map(([key, value]) =>
      db
        .prepare(
          'INSERT INTO settings (key, value, updated_at) VALUES (?1, ?2, ?3) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at',
        )
        .bind(key, JSON.stringify(value), now.toISOString()),
    ),
  );
  return loadSettings(db);
}
