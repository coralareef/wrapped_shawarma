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
  directions?: string;
  /** The order page shows a photo of the entrance. */
  hasPhoto?: boolean;
  instagram?: string;
  /** Loyalty progress; null or no card when loyalty is off. */
  regular?: { rewards: number; to_next: number | null; card: { filled: number; size: number } | null } | null;
}

export function waLink(phoneDigits: string, text: string): string {
  return `https://wa.me/${phoneDigits.replace(/\D/g, '')}?text=${encodeURIComponent(text)}`;
}

const MAX_ITEM_LINES = 8;
/** What they ordered, one line each: "2× Classic Shawarma (Extra Spicy)". */
export function itemLines(items: OrderItem[]): string[] {
  const all = items.map((i) => `${i.quantity}× ${i.item_name}${i.modifiers_label ? ` (${i.modifiers_label})` : ''}${i.gift_reason ? ' FREE 🎁' : ''}`);
  return all.length > MAX_ITEM_LINES ? [...all.slice(0, MAX_ITEM_LINES - 1), `+ ${all.length - MAX_ITEM_LINES + 1} more`] : all;
}

/** "2 more runs for a free garlic tub". */
export function cardLine(r: MessageContext['regular']): string {
  if (!r?.card) return '';
  return r.rewards ? 'Card full: free garlic tub next time! 🎁' : `Card: ${r.card.filled} of ${r.card.size} crossed off. ${r.to_next} more run${r.to_next === 1 ? '' : 's'} for a free garlic tub!`;
}

/** What the customer sends to the business. The order is already saved, so nothing is lost if they never send it. */
export function customerToBusinessText(ctx: MessageContext & { pickupCode?: string | null }): string {
  const o = ctx.order;
  return [
    `Hi Wrapped! This is ${o.customer_name}${ctx.pickupCode ? `, pickup code ${ctx.pickupCode}` : ''}.`,
    `Pickup ${ctx.eventDateLabel}, ${ctx.slotLabel}`,
    ...itemLines(ctx.items),
    moneyLine(o),
    ctx.orderUrl,
  ].join('\n');
}

/** "B$12.00 paid ✅" / "B$12.00 to pay" / "B$12.00 · checking your transfer" */
function moneyLine(o: Order): string {
  const total = formatBnd(o.total_cents);
  if (o.payment_status === 'PAID') return `${total} paid ✅`;
  if (o.payment_status === 'PROOF_RECEIVED') return `${total} · checking your transfer`;
  return o.payment_method === 'CASH' ? `${total} cash to pay` : `${total} to pay`;
}

/**
 * The status update the owner sends to the customer for the order's current state.
 * Customers read only the first line, so the pickup code is always there once it may be shown.
 * The internal order number is never used: in Run 2 people quoted it instead of the code.
 */
export function ownerToCustomerText(ctx: MessageContext): { label: string; text: string } {
  const o = ctx.order;
  const name = o.customer_name.split(' ')[0] || 'there';
  const pickup = `${ctx.eventDateLabel}, ${ctx.slotLabel}`;

  if (o.order_status === 'CANCELLED') {
    return {
      label: 'Send cancellation',
      text: `Hi ${name}, your Wrapped order for ${ctx.eventDateLabel} is cancelled.${o.cancel_reason ? ` (${o.cancel_reason})` : ''}${
        o.payment_status === 'PAID' ? ' We’ll refund your payment.' : ''
      }`,
    };
  }
  if (o.order_status === 'COLLECTED') {
    return {
      label: 'Send thank-you',
      text: [`Thanks for coming, ${name}! Enjoy 🌯🐈‍⬛${ctx.instagram ? ` If you liked it, post it and tag us @${ctx.instagram}` : ''}`, o.payment_status === 'PAID' ? cardLine(ctx.regular) : ''].filter(Boolean).join('\n'),
    };
  }
  if (o.payment_status === 'PAID' || o.payment_method === 'CASH') {
    const ready = o.order_status === 'READY';
    return {
      label: ready ? 'Send "ready for pickup"' : 'Send pickup code',
      text: [
        `*Pickup code ${o.pickup_code}* · ${o.customer_name}`,
        ready ? 'Your order is READY 🌯' : pickup,
        ...itemLines(ctx.items),
        moneyLine(o),
        [ctx.pickupLocation, ctx.directions].some(Boolean) ? `🏠 ${[ctx.pickupLocation, ctx.directions].filter(Boolean).join('. ')}` : '',
        // First link on purpose: WhatsApp makes its preview picture from it, which is the photo of the house.
        `${ctx.hasPhoto ? 'House photo + your order' : 'Your order'}: ${ctx.orderUrl}`,
        ctx.mapsUrl ? `📍 Map: ${ctx.mapsUrl}` : '',
      ]
        .filter(Boolean)
        .join('\n'),
    };
  }
  // Bank transfer, not yet verified: no code yet.
  if (o.payment_status === 'PROOF_RECEIVED') {
    return { label: 'Send "checking payment"', text: `Hi ${name}, got your screenshot! We’ll send your pickup code once the transfer is in.` };
  }
  return {
    label: 'Send payment reminder',
    text: [
      `Hi ${name}! ${moneyLine(o)} for your Wrapped order (${pickup}).`,
      ctx.bankDetails ? `Transfer to: ${ctx.bankDetails}` : 'Please transfer to our bank account.',
      `Upload the screenshot here to get your pickup code: ${ctx.orderUrl}`,
    ].join('\n'),
  };
}
