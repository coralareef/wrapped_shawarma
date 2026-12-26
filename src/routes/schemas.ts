import { z } from 'zod';
import { DomainError } from '../domain/types';

const trimmed = (max: number) => z.string().trim().max(max);

export const cartLineSchema = z.object({
  item_code: z.string().max(40),
  quantity: z.number().int(),
  modifiers: z.array(z.string().max(40)).max(10).optional(),
  party_config: z.enum(['CLASSIC', 'MEATY', 'MIXED']).nullable().optional(),
  comment: trimmed(200).nullable().optional(),
  /** Free item. Refused for web orders by the order engine. */
  gift: z.enum(['COMPLIMENTARY', 'LOYALTY']).nullable().optional(),
});

export const orderBodySchema = z.object({
  run_id: z.number().int().positive(),
  slot_id: z.number().int().positive(),
  customer_name: trimmed(60).min(1, 'Please enter your name.'),
  customer_phone: trimmed(30),
  collector_type: z.enum(['SELF', 'FRIEND', 'DRIVER']).default('SELF'),
  collector_name: trimmed(60).nullable().optional(),
  collector_phone: trimmed(30).nullable().optional(),
  payment_method: z.enum(['BANK_TRANSFER', 'CASH']),
  customer_note: trimmed(300).nullable().optional(),
  items: z.array(cartLineSchema).min(1, 'Your cart is empty.').max(30),
  client_ref: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/).nullable().optional(),
  /** Honeypot: real people never fill this. */
  website: z.string().max(200).optional(),
  // admin-only fields (ignored on the public endpoint)
  bag_count: z.number().int().min(1).max(26).optional(),
  mark_paid: z.boolean().optional(),
});

export type OrderBody = z.infer<typeof orderBodySchema>;

export function zodMessage(err: z.ZodError): string {
  const issue = err.issues[0];
  if (!issue) return 'Invalid request.';
  if (issue.message && !issue.message.startsWith('Invalid') && !issue.message.startsWith('Too')) return issue.message;
  return `Invalid ${issue.path.join('.') || 'request'}.`;
}

export async function parseJson<T extends z.ZodTypeAny>(c: { req: { json: () => Promise<unknown> } }, schema: T): Promise<z.infer<T>> {
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    throw new DomainError('BAD_JSON', 'Invalid request body.');
  }
  const r = schema.safeParse(body);
  if (!r.success) throw new DomainError('VALIDATION', zodMessage(r.error));
  return r.data;
}
