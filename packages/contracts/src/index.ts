import { z } from 'zod';
/** Synthetic identities only; this server-owned fixture mapping grants no live authority. */
export const actorProfiles = {
  merchant: {
    label: 'Atlas Studio',
    role: 'business',
    scope: 'atlas',
  },
  otherBusiness: {
    label: 'Other business',
    role: 'business',
    scope: 'other',
  },
  alice: {
    label: 'Alice',
    role: 'payer',
    scope: 'alice',
  },
  bob: {
    label: 'Bob',
    role: 'payer',
    scope: 'bob',
  },
} as const;
export const actorSchema = z.enum([
  'merchant',
  'otherBusiness',
  'alice',
  'bob',
]);
export type Actor = z.infer<typeof actorSchema>;
export const loginSchema = z.object({ actor: actorSchema }).strict();
export const amountSchema = z
  .string()
  .regex(/^(0|[1-9]\d{0,12})(\.\d{1,18})?$/);
export const scenarioSchema = z.enum(['confirmed', 'failed', 'unknown']);
export const sessionSchema = z.discriminatedUnion('signedIn', [
  z.object({ signedIn: z.literal(false) }),
  z.object({
    signedIn: z.literal(true),
    actor: actorSchema,
    displayName: z.string(),
    role: z.string(),
    csrf: z.string(),
    expiresAt: z.string(),
    mode: z.literal('preview'),
  }),
]);
export type Session = z.infer<typeof sessionSchema>;
export const errorSchema = z.object({
  code: z.string(),
  message: z.string(),
  requestId: z.string(),
});
export const okSchema = z.object({ ok: z.literal(true) });
export const intentSchema = z
  .object({ digest: z.string().regex(/^[a-f0-9]{64}$/) })
  .strict();
/** Fixed line totals include the displayed quantity; this starter has no tax or unit-price engine. */
export const draftSchema = z
  .object({
    reference: z.string().regex(/^[A-Z0-9][A-Z0-9-]{2,30}$/),
    description: z.string().trim().min(1).max(200),
    payer: z.enum(['alice', 'bob']),
    lines: z
      .array(
        z
          .object({
            description: z.string().trim().min(1).max(100),
            quantity: amountSchema,
            total: amountSchema,
          })
          .strict(),
      )
      .min(1)
      .max(10),
  })
  .strict();
export const editSchema = draftSchema.omit({ reference: true });
export const authorizeSchema = intentSchema
  .extend({
    scenario: z.enum(['confirmed', 'review', 'blocked', 'failed', 'unknown']),
  })
  .strict();
export const invoiceSchema = z.object({
  id: z.uuid(),
  reference: z.string(),
  description: z.string(),
  business: z.string(),
  payer: z.enum(['alice', 'bob']),
  revision: z.number(),
  lines: draftSchema.shape.lines,
  total: z.string(),
  fee: z.string(),
  asset: z.literal('DEMO_USDC'),
  network: z.literal('Preview network'),
  state: z.enum([
    'draft',
    'requested',
    'awaiting_payment',
    'paid',
    'declined',
    'cancelled',
  ]),
  paymentState: z.enum([
    'none',
    'pending_signing',
    'pending',
    'confirmed',
    'review',
    'blocked',
    'failed',
    'unknown',
  ]),
  requestId: z.string().nullable(),
  paymentId: z.string().nullable(),
  digest: z.string().nullable(),
  expiresAt: z.number().nullable(),
  receiptId: z.string().nullable(),
});
export type Invoice = z.infer<typeof invoiceSchema>;
export const receiptSchema = z.object({
  id: z.uuid(),
  invoiceId: z.uuid(),
  reference: z.string(),
  payer: z.string(),
  business: z.string(),
  amount: z.string(),
  asset: z.literal('DEMO_USDC'),
  network: z.literal('Preview network'),
  confirmedAt: z.string(),
  synthetic: z.literal(true),
});
export const snapshotSchema = z.object({
  actor: actorSchema,
  pending: z.boolean(),
  invoices: z.array(invoiceSchema),
  balance: z.string(),
  available: z.string(),
});
export type Snapshot = z.infer<typeof snapshotSchema>;

export * from './sandbox.js';
