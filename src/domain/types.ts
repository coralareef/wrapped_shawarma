export type Category = 'SHAWARMA' | 'RICE_BOWL' | 'PARTY_SET' | 'ADD_ON' | 'DRINK';
export type PartyConfig = 'CLASSIC' | 'MEATY' | 'MIXED';
export type PaymentMethod = 'BANK_TRANSFER' | 'CASH';
export type PaymentStatus = 'UNPAID' | 'PROOF_RECEIVED' | 'PAID' | 'REFUNDED';
export type OrderStatus = 'PLACED' | 'READY' | 'COLLECTED' | 'CANCELLED';
export type RunStatus = 'DRAFT' | 'OPEN' | 'CLOSED' | 'COMPLETED';
export type CollectorType = 'SELF' | 'FRIEND' | 'DRIVER';

export interface MenuItem {
  code: string;
  name: string;
  category: Category;
  description: string;
  price_cents: number;
  wrap_units: number;
  allow_modifiers: number;
  is_available: number;
  sort_order: number;
  /** No longer sold: hidden from customers while switched off. */
  is_retired?: number;
  /** Cooked chicken in one portion; null = never weighed. */
  cooked_grams?: number | null;
}

export type GiftReason = 'COMPLIMENTARY' | 'LOYALTY';

export interface Modifier {
  code: string;
  label: string;
  price_delta_cents: number;
  exclusive_group: string | null;
  is_available: number;
  sort_order: number;
  /** Extra chicken portions per wrap/bowl (Extra Meat = 1). */
  extra_portions?: number;
  /** One plain sentence: what this option means. */
  hint?: string | null;
  /** 1 = this paid option may go on a Party Set, at its price for each of the 10 wraps. */
  party_ok?: number;
}

export interface Run {
  id: number;
  name: string;
  event_date: string;
  orders_open_at: string | null;
  orders_close_at: string | null;
  status: RunStatus;
  capacity_wraps: number;
  booked_wraps: number;
  /** Chicken limit in portions (Extra Meat uses 2). null = not set. */
  capacity_portions: number | null;
  booked_portions: number;
  last_order_seq: number;
  notes: string | null;
  created_at: string;
  updated_at: string;
}

export interface Slot {
  id: number;
  run_id: number;
  label: string;
  start_time: string;
  end_time: string;
  capacity_wraps: number;
  booked_wraps: number;
  is_active: number;
  sort_order: number;
  kind: 'PICKUP' | 'WALK_IN';
}

export interface Order {
  id: number;
  order_no: string;
  public_token: string;
  client_ref: string | null;
  run_id: number;
  slot_id: number;
  source: 'WEB' | 'ADMIN';
  customer_name: string;
  customer_phone: string;
  total_wraps: number;
  total_cents: number;
  payment_method: PaymentMethod;
  payment_status: PaymentStatus;
  paid_at: string | null;
  order_status: OrderStatus;
  capacity_released: number;
  collector_type: CollectorType;
  collector_name: string | null;
  collector_phone: string | null;
  pickup_code: string;
  bag_count: number;
  customer_note: string | null;
  admin_note: string | null;
  cancel_reason: string | null;
  created_at: string;
  updated_at: string;
  ready_at: string | null;
  collected_at: string | null;
  cancelled_at: string | null;
  cash_tendered_cents: number | null;
  chicken_portions: number;
  /** How the money actually came in (payment_method is what was chosen at checkout). */
  paid_method: PaymentMethod | null;
  notes_checked_at: string | null;
  merged_into: number | null;
}

export interface OrderItem {
  id: number;
  order_id: number;
  item_code: string;
  item_name: string;
  category: Category;
  quantity: number;
  unit_price_cents: number;
  wrap_units_each: number;
  party_config: PartyConfig | null;
  modifiers_json: string;
  modifiers_label: string;
  comment: string | null;
  line_total_cents: number;
  sort_order: number;
  portions_each: number;
  gift_reason: GiftReason | null;
  kitchen_plan_json: string | null;
  packed_at: string | null;
}

/** A domain rule was broken; the message is safe to show to the customer/owner. */
export class DomainError extends Error {
  constructor(
    public code: string,
    message: string,
    public status: 400 | 403 | 404 | 409 | 413 | 415 | 429 = 400,
  ) {
    super(message);
  }
}
