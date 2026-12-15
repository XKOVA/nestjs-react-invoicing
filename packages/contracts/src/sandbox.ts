import { z } from 'zod';

/**
 * Member identity provider slots. `auth0` and `cognito` are the tested providers; `oidc` is one slot for any
 * other OpenID Connect provider that meets the same checks (see docs/providers/oidc.md). Not tested.
 */
export const memberProviderIdSchema = z.enum(['auth0', 'cognito', 'oidc']);
export type MemberProviderId = z.infer<typeof memberProviderIdSchema>;

export const liveId = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const money = z.string().regex(/^(0|[1-9]\d{0,18})(\.\d{1,18})?$/);
/** Invoice line amounts are fixed line totals including the displayed quantity, never floating-point unit prices. */
export const liveDraftInput = z
  .object({
    reference: z.string().trim().min(1).max(80),
    description: z.string().trim().min(1).max(300),
    payerId: liveId,
    tokenDeploymentId: z.uuid(),
    lines: z
      .array(
        z
          .object({
            description: z.string().trim().min(1).max(160),
            quantity: money,
            lineTotal: money,
          })
          .strict(),
      )
      .min(1)
      .max(20),
  })
  .strict();
export const liveAssetSchema = z
  .object({
    id: z.uuid(),
    symbol: z.string(),
    decimals: z.number().int().min(0).max(18),
    chainId: z.uuid(),
    chainRef: z.string(),
    contract: z.string(),
  })
  .strict();
export const livePaymentSchema = z
  .object({
    id: liveId,
    status: z.string(),
    senderWalletId: liveId,
    senderAddress: z.string().regex(/^0x[0-9a-f]{40}$/i),
    receiverAddress: z.string().regex(/^0x[0-9a-f]{40}$/i),
    grossAmount: money,
    netAmount: money,
    fees: z.array(
      z
        .object({ amount: money.nullable(), basis: z.string().nullable() })
        .strict(),
    ),
    transaction: z.string().nullable(),
    finalizedAt: z.string().nullable(),
    /**
     * XKOVA's stable failure code and its bounded explanatory detail, present only for a failed payment.
     * Optional so records saved before this field existed still parse.
     */
    failure: z
      .object({
        code: z.string().max(120).nullable(),
        detail: z.string().max(500).nullable(),
      })
      .strict()
      .nullable()
      .optional(),
    recovery: z
      .object({
        state: z.enum([
          'awaiting_approval',
          'approval_expired',
          'on_hold',
          'processing',
          'completed',
          'cancelled',
          'failed',
        ]),
        canContinue: z.boolean(),
        canCancel: z.boolean(),
        signingExpiresAt: z.iso.datetime({ offset: true }).nullable(),
        cancellationPending: z.boolean(),
      })
      .strict()
      .optional(),
  })
  .strict();
export const liveInvoiceSchema = liveDraftInput
  .extend({
    id: liveId,
    requesterId: liveId,
    revision: z.number().int().positive(),
    amount: money,
    units: z.string().regex(/^\d+$/),
    asset: liveAssetSchema,
    receivingWallet: z
      .object({ id: liveId, address: z.string().regex(/^0x[0-9a-f]{40}$/i) })
      .strict()
      .nullable(),
    phase: z.enum(['draft', 'issuing', 'issued', 'unknown']),
    request: z
      .object({
        id: liveId,
        state: z.enum([
          'pending',
          'approved',
          'declined',
          'expired',
          'cancelled',
        ]),
        paymentId: liveId.nullable(),
      })
      .strict()
      .nullable(),
    payment: livePaymentSchema.nullable(),
    updatedAt: z.string(),
    /**
     * `current`: saved under the member connection and API key this application uses now.
     * `retired`: saved under an earlier member connection or key of the same tenant, workspace and
     * account holder (for example after an expiring key was replaced). It is shown from saved state,
     * makes no XKOVA call and accepts no action. It is never re-pointed to the current connection.
     */
    connection: z.enum(['current', 'retired']),
  })
  .strict();
/** The member's invoice list. `withheld` counts saved records from another environment, never shown. */
export const liveInvoiceListSchema = z
  .object({
    invoices: z.array(liveInvoiceSchema),
    withheld: z.number().int().nonnegative(),
  })
  .strict();
export const liveSessionSchema = z.discriminatedUnion('signedIn', [
  z.object({ signedIn: z.literal(false) }).strict(),
  z
    .object({
      signedIn: z.literal(true),
      provider: memberProviderIdSchema,
      accountHolderId: liveId,
      expiresAt: z.string(),
      csrf: z.string(),
      authority: z.literal('member'),
    })
    .strict(),
]);
export const liveReadinessSchema = z
  .object({
    wallet: z
      .object({
        status: z.enum(['not_registered', 'provisioning', 'ready']),
        wallets: z.array(
          z
            .object({
              id: liveId,
              address: z.string(),
              chainId: z.string(),
              state: z.string(),
              monitoringStatus: z.string(),
            })
            .strict(),
        ),
        /** Per-chain readiness of each owned wallet; the aggregate `status` must not gate one chain. */
        chains: z.array(
          z
            .object({
              walletId: liveId,
              chainRef: z.string(),
              chainName: z.string(),
              ready: z.boolean(),
              monitoringStatus: z.string(),
            })
            .strict(),
        ),
      })
      .strict(),
    action: z
      .object({
        authorization_method: z.enum([
          'hosted_passkey',
          'external_oidc',
          'xkova_webauthn',
        ]),
        setup_status: z.enum([
          'passkey_required',
          'recovery_acknowledgement_required',
          'recovery_required',
          'ready',
          'externally_managed',
        ]),
        action_authorization_enabled: z.boolean(),
        requires_fresh_proof: z.literal(true),
        provider_status: z.literal('not_checked'),
      })
      .strict(),
  })
  .strict();
export type LiveDraftInput = z.infer<typeof liveDraftInput>;
export type LiveReadiness = z.infer<typeof liveReadinessSchema>;

/**
 * Presentation gate for an action on one chain (for example Avalanche Fuji, chain ref `43113`): true when
 * an owned wallet's entry for that chain is ready. Another chain's lag, or an aggregate `provisioning`,
 * does not block it. The BFF re-checks the same entry, and XKOVA re-checks the wallet when the action runs.
 */
export function isLiveChainReady(
  readiness: Pick<LiveReadiness, 'wallet'> | undefined,
  chainRef: string | undefined,
): boolean {
  return (
    !!readiness &&
    !!chainRef &&
    readiness.wallet.chains.some(
      (entry) => entry.chainRef === chainRef && entry.ready,
    )
  );
}
export type LiveAsset = z.infer<typeof liveAssetSchema>;
export type LiveInvoice = z.infer<typeof liveInvoiceSchema>;

/** Presentation and BFF preflight only; the member API independently enforces current authority and the original deadline. */
export function canContinueLivePayment(
  payment: LiveInvoice['payment'],
  now = Date.now(),
): boolean {
  const deadline = Date.parse(payment?.recovery?.signingExpiresAt ?? '');
  return (
    !!payment &&
    ['pending_sign', 'pending_confirm'].includes(payment.status) &&
    payment.recovery?.canContinue === true &&
    !payment.recovery.cancellationPending &&
    Number.isFinite(deadline) &&
    deadline > now
  );
}
