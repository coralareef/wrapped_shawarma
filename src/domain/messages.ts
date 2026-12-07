import { formatBnd } from './pricing';
import type { Order, OrderItem } from './types';

export interface MessageContext {
  order: Order;
  items: OrderItem[];
  slotLabel: string;
  eventDateLabel: string;
  orderUrl: string;
  bankDetails?: string;
  pickupLocation?: string;
  mapsUrl?: string;
  instagram?: string;
}

export function waLink(phoneDigits: string, text: string): string {
  return `https://wa.me/${phoneDigits.replace(/\D/g, '')}?text=${encodeURIComponent(text)}`;
}

export function itemLines(items: OrderItem[]): string {
  return items
    .map((i) => {
      const extra = [i.modifiers_label, i.comment ? `"${i.comment}"` : ''].filter(Boolean).join(' · ');
      return `• ${i.quantity}x ${i.item_name}${extra ? ` (${extra})` : ''}`;
    })
    .join('\n');
}

/** What the customer sends to the business right after ordering (Take App style). */
export function customerToBusinessText(ctx: MessageContext): string {
  const o = ctx.order;
  return [
    `Hi Wrapped! I just placed order ${o.order_no}.`,
    '',
    itemLines(ctx.items),
    '',
    `Total: ${formatBnd(o.total_cents)}`,
    `Pickup: ${ctx.eventDateLabel}, ${ctx.slotLabel}`,
    `Payment: ${o.payment_method === 'CASH' ? 'Cash on pickup' : 'Bank transfer'}`,
    `Name: ${o.customer_name}`,
    '',
    `Order page: ${ctx.orderUrl}`,
  ].join('\n');
}

/** The status update the owner sends to the customer for the order's current state. */
export function ownerToCustomerText(ctx: MessageContext): { label: string; text: string } {
  const o = ctx.order;
  const name = o.customer_name.split(' ')[0] || 'there';
  const pickup = `${ctx.eventDateLabel}, ${ctx.slotLabel}`;
  const where = [ctx.pickupLocation, ctx.mapsUrl].filter(Boolean).join('\n');

  if (o.order_status === 'CANCELLED') {
    return {
      label: 'Send cancellation',
      text: `Hi ${name}, your Wrapped order ${o.order_no} has been cancelled.${o.cancel_reason ? ` (${o.cancel_reason})` : ''}${
        o.payment_status === 'PAID' ? ' We will refund your transfer.' : ''
      }`,
    };
  }
  if (o.order_status === 'COLLECTED') {
    return {
      label: 'Send thank-you',
      text: `Thanks for picking up ${o.order_no}, ${name}! Enjoy 🌯🐈‍⬛${ctx.instagram ? ` Tag us @${ctx.instagram}` : ''}`,
    };
  }
  if (o.order_status === 'READY' && (o.payment_status === 'PAID' || o.payment_method === 'CASH')) {
    return {
      label: 'Send "ready for pickup"',
      text: [
        `Hi ${name}! Your Wrapped order ${o.order_no} is READY 🌯`,
        `Pickup code: ${o.pickup_code}`,
        o.payment_method === 'CASH' && o.payment_status !== 'PAID' ? `Please bring ${formatBnd(o.total_cents)} cash.` : '',
        where,
      ]
        .filter(Boolean)
        .join('\n'),
    };
  }
  if (o.payment_status === 'PAID' || o.payment_method === 'CASH') {
    return {
      label: o.payment_status === 'PAID' ? 'Send payment confirmed' : 'Send order confirmed',
      text: [
        o.payment_status === 'PAID'
          ? `Hi ${name}! Payment received for ${o.order_no} ✅`
          : `Hi ${name}! Your order ${o.order_no} is confirmed ✅ Please bring ${formatBnd(o.total_cents)} cash.`,
        `Pickup: ${pickup}`,
        `Pickup code: ${o.pickup_code}`,
        where,
        `Order page: ${ctx.orderUrl}`,
      ]
        .filter(Boolean)
        .join('\n'),
    };
  }
  // Bank transfer, not yet verified.
  return {
    label: o.payment_status === 'PROOF_RECEIVED' ? 'Send "checking payment"' : 'Send payment reminder',
    text:
      o.payment_status === 'PROOF_RECEIVED'
        ? `Hi ${name}, we got your payment screenshot for ${o.order_no}. We'll confirm shortly!`
        : [
            `Hi ${name}, thanks for ordering with Wrapped! 🌯`,
            `Order ${o.order_no} — total ${formatBnd(o.total_cents)}`,
            ctx.bankDetails ? `Please transfer to: ${ctx.bankDetails}` : 'Please complete your bank transfer.',
            `Then upload your screenshot here: ${ctx.orderUrl}`,
          ].join('\n'),
  };
}
