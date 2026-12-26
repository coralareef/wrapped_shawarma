import { DomainError, type GiftReason, type MenuItem, type Modifier, type PartyConfig } from './types';

export const MAX_LINES_PER_ORDER = 30;
export const MAX_QTY_PER_LINE = 50;
export const MAX_WRAPS_PER_ORDER = 100;
export const MAX_COMMENT_LENGTH = 140;

/** What a full loyalty card earns. */
export const LOYALTY_REWARD = 'GARLIC_SAUCE_TUB';

export interface CartLineInput {
  item_code: string;
  quantity: number;
  modifiers?: string[];
  party_config?: PartyConfig | null;
  comment?: string | null;
  /** Staff only: a free item. Costs nothing but still uses wraps, chicken and a sticker. */
  gift?: GiftReason | null;
}

export interface PricedLine {
  item_code: string;
  item_name: string;
  category: MenuItem['category'];
  quantity: number;
  unit_price_cents: number;
  wrap_units_each: number;
  party_config: PartyConfig | null;
  modifiers: string[];
  modifiers_label: string;
  comment: string | null;
  line_total_cents: number;
  wraps: number;
  /** Chicken portions for one unit of this line. */
  portions_each: number;
  gift_reason: GiftReason | null;
}

export interface PricedCart {
  lines: PricedLine[];
  total_cents: number;
  total_wraps: number;
  total_portions: number;
}

export const PARTY_CONFIG_LABEL: Record<PartyConfig, string> = {
  CLASSIC: '10 Classic',
  MEATY: '10 Meaty',
  MIXED: 'Mixed: 5 Classic + 5 Meaty',
};

/**
 * Validates a cart against the live menu and prices it in integer cents.
 * This is the single order calculation used by the web shop, the admin manual
 * order form and the tests. Prices always come from the database, never the client.
 */
export function priceCart(
  input: CartLineInput[],
  menu: MenuItem[],
  modifiers: Modifier[],
  opts: { allowGifts?: boolean } = {},
): PricedCart {
  if (!Array.isArray(input) || input.length === 0) {
    throw new DomainError('EMPTY_CART', 'Your cart is empty.');
  }
  if (input.length > MAX_LINES_PER_ORDER) {
    throw new DomainError('TOO_MANY_LINES', `Please keep it to ${MAX_LINES_PER_ORDER} lines per order.`);
  }
  const menuByCode = new Map(menu.map((m) => [m.code, m]));
  const modByCode = new Map(modifiers.map((m) => [m.code, m]));

  const lines: PricedLine[] = input.map((raw) => {
    const item = menuByCode.get(raw.item_code);
    if (!item) throw new DomainError('UNKNOWN_ITEM', `Unknown menu item: ${String(raw.item_code)}.`);
    if (!item.is_available) throw new DomainError('ITEM_UNAVAILABLE', `${item.name} is not available right now.`);

    const qty = raw.quantity;
    if (!Number.isInteger(qty) || qty < 1 || qty > MAX_QTY_PER_LINE) {
      throw new DomainError('BAD_QUANTITY', `Quantity for ${item.name} must be between 1 and ${MAX_QTY_PER_LINE}.`);
    }

    const modCodes = [...new Set(raw.modifiers ?? [])];
    if (modCodes.length > 0 && !item.allow_modifiers) {
      throw new DomainError('MODIFIERS_NOT_ALLOWED', `${item.name} can't be customised.`);
    }
    const mods = modCodes.map((code) => {
      const mod = modByCode.get(code);
      if (!mod) throw new DomainError('UNKNOWN_MODIFIER', `Unknown option: ${code}.`);
      if (!mod.is_available) throw new DomainError('MODIFIER_UNAVAILABLE', `${mod.label} is not available right now.`);
      return mod;
    });
    const groups = new Map<string, string>();
    for (const mod of mods) {
      if (!mod.exclusive_group) continue;
      const other = groups.get(mod.exclusive_group);
      if (other) {
        throw new DomainError('MODIFIER_CONFLICT', `Choose either "${other}" or "${mod.label}", not both.`);
      }
      groups.set(mod.exclusive_group, mod.label);
    }
    // Paid add-ons go on a Party Set only where the owner said yes (Banjir), charged for each of its 10 wraps.
    if (item.category === 'PARTY_SET' && mods.some((m) => m.price_delta_cents > 0 && !m.party_ok)) {
      throw new DomainError('PARTY_SET_PAID_MODIFIER', `${mods.find((m) => m.price_delta_cents > 0 && !m.party_ok)!.label} is not available on Party Sets.`);
    }

    let partyConfig: PartyConfig | null = null;
    if (item.category === 'PARTY_SET') {
      if (raw.party_config !== 'CLASSIC' && raw.party_config !== 'MEATY' && raw.party_config !== 'MIXED') {
        throw new DomainError('PARTY_CONFIG_REQUIRED', 'Choose 10 Classic, 10 Meaty or Mixed for your Party Set.');
      }
      partyConfig = raw.party_config;
    } else if (raw.party_config) {
      throw new DomainError('PARTY_CONFIG_INVALID', `${item.name} is not a Party Set.`);
    }

    const gift = raw.gift ?? null;
    if (gift && !opts.allowGifts) throw new DomainError('GIFT_NOT_ALLOWED', 'Free items can only be added by Wrapped.');
    if (gift === 'LOYALTY' && item.code !== LOYALTY_REWARD) throw new DomainError('BAD_GIFT', 'The loyalty reward is a garlic tub.');

    const comment = (raw.comment ?? '').trim();
    if (comment.length > MAX_COMMENT_LENGTH) {
      throw new DomainError('COMMENT_TOO_LONG', `Notes must be ${MAX_COMMENT_LENGTH} characters or less.`);
    }

    // Keep modifiers in menu order so labels read consistently.
    mods.sort((a, b) => a.sort_order - b.sort_order);
    const perWrap = mods.reduce((sum, m) => sum + m.price_delta_cents, 0);
    const unit = gift ? 0 : item.price_cents + perWrap * (item.category === 'PARTY_SET' ? item.wrap_units : 1);
    return {
      item_code: item.code,
      item_name: item.name,
      category: item.category,
      quantity: qty,
      unit_price_cents: unit,
      wrap_units_each: item.wrap_units,
      party_config: partyConfig,
      modifiers: mods.map((m) => m.code),
      modifiers_label: [partyConfig ? PARTY_CONFIG_LABEL[partyConfig] : null, ...mods.map((m) => m.label)]
        .filter(Boolean)
        .join(', '),
      comment: comment || null,
      line_total_cents: unit * qty,
      wraps: item.wrap_units * qty,
      portions_each: item.wrap_units * (1 + mods.reduce((sum, m) => sum + (m.extra_portions ?? 0), 0)),
      gift_reason: gift,
    };
  });

  const total_cents = lines.reduce((s, l) => s + l.line_total_cents, 0);
  const total_wraps = lines.reduce((s, l) => s + l.wraps, 0);
  const total_portions = lines.reduce((s, l) => s + l.portions_each * l.quantity, 0);
  if (total_wraps > MAX_WRAPS_PER_ORDER) {
    throw new DomainError(
      'ORDER_TOO_LARGE',
      `Orders are limited to ${MAX_WRAPS_PER_ORDER} wraps online. Message us on WhatsApp for bigger orders.`,
    );
  }
  return { lines, total_cents, total_wraps, total_portions };
}

export function formatBnd(cents: number): string {
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(cents);
  return `${sign}B$${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, '0')}`;
}
