import { displayPhone } from './phone';
import type { Order, OrderItem } from './types';

/**
 * Everything a printed or on-screen receipt needs, already decided on the server
 * (so the browser printer code never has to know the business rules).
 * The pickup code is only included when it may be released (paid or cash).
 */
export interface ReceiptModel {
  order_id: number;
  order_no: string;
  walk_in: boolean;
  heading: string;
  when_label: string;
  customer_name: string;
  phone: string;
  collector: string;
  lines: { qty: number; name: string; detail: string; comment: string; total_cents: number }[];
  total_cents: number;
  payment_label: string;
  paid: boolean;
  cash_tendered_cents: number | null;
  change_cents: number | null;
  bags: number;
  pickup_code: string | null;
  status: Order['order_status'];
  note: string;
  url: string;
  instagram: string;
  created_label: string;
}

export function paymentLabel(o: Pick<Order, 'order_status' | 'payment_status' | 'payment_method' | 'total_cents'> & { paid_method?: Order['paid_method'] }, money: (c: number) => string): string {
  if (o.order_status === 'CANCELLED') return 'CANCELLED';
  if (o.payment_status === 'REFUNDED') return 'REFUNDED';
  if (o.payment_status === 'PAID') return (o.paid_method ?? o.payment_method) === 'CASH' ? 'PAID - cash' : 'PAID - transfer';
  if (o.payment_status === 'PROOF_RECEIVED') return `CHECK TRANSFER ${money(o.total_cents)}`;
  if (o.payment_method === 'CASH') return `CASH DUE ${money(o.total_cents)}`;
  return 'UNPAID - transfer';
}

export function buildReceiptModel(args: {
  order: Order;
  items: OrderItem[];
  walkIn: boolean;
  slotLabel: string;
  eventDateLabel: string;
  url: string;
  instagram: string;
  pickupReleased: boolean;
  money: (c: number) => string;
  createdLabel: string;
}): ReceiptModel {
  const { order: o } = args;
  const paid = o.payment_status === 'PAID';
  const change = paid && o.cash_tendered_cents != null ? o.cash_tendered_cents - o.total_cents : null;
  return {
    order_id: o.id,
    order_no: o.order_no,
    walk_in: args.walkIn,
    heading: args.walkIn ? 'Counter sale' : o.source === 'WEB' ? 'Online preorder' : 'Preorder',
    when_label: args.walkIn ? args.createdLabel : `${args.eventDateLabel} - ${args.slotLabel}`,
    customer_name: o.customer_name,
    phone: o.customer_phone ? displayPhone(o.customer_phone) : '',
    collector: o.collector_type === 'SELF' ? '' : `${o.collector_name ?? ''} (${o.collector_type.toLowerCase()})`.trim(),
    lines: args.items.map((i) => ({
      qty: i.quantity,
      name: i.item_name,
      detail: [i.modifiers_label, i.gift_reason ? 'Free' : ''].filter(Boolean).join(', '), // modifiers_label already includes the Party Set choice
      comment: i.comment ?? '',
      total_cents: i.line_total_cents,
    })),
    total_cents: o.total_cents,
    payment_label: paymentLabel(o, args.money),
    paid,
    cash_tendered_cents: paid ? o.cash_tendered_cents : null,
    change_cents: change,
    bags: o.bag_count,
    pickup_code: args.pickupReleased && !args.walkIn ? o.pickup_code : null,
    status: o.order_status,
    note: o.customer_note ?? '',
    url: args.url,
    instagram: args.instagram,
    created_label: args.createdLabel,
  };
}
