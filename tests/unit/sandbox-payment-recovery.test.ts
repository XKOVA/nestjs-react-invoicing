import { describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { canContinueLivePayment } from '@starter/contracts';
import { SandboxInvoices } from '../../apps/api/src/sandbox/invoices.js';
import {
  financialContext,
  financialEnvironment,
} from '../../apps/api/src/sandbox/financial-context.js';
import type { SandboxSettings } from '../../apps/api/src/sandbox/config.js';
import type {
  InvoiceRecord,
  SandboxInvoiceStore,
} from '../../apps/api/src/sandbox/invoice-store.js';

function fixture() {
  const settings = {
    origin: 'https://localhost:5444',
    apiUrl: 'https://api.example.test',
    tenantId: randomUUID(),
    workspaceId: randomUUID(),
  } as SandboxSettings;
  const provider = {
    id: 'cognito',
    issuer: 'https://provider.example/',
    clientId: 'synthetic-client',
    providerNamespace: 'synthetic:cognito',
    applicationId: randomUUID(),
    applicationConfigVersion: 1,
    publishableKey: 'synthetic-public-selector',
    apiKeyId: 'synthetic-principal',
    apiKey: 'synthetic-only',
  };
  const asset = {
    id: randomUUID(),
    symbol: 'SYN',
    decimals: 6,
    chainId: randomUUID(),
    chainRef: '43113',
    contract: '0x' + '1'.repeat(40),
  };
  let record = {
    id: 'invoice-synthetic',
    reference: 'INV-SYN',
    description: 'Synthetic recovery',
    requesterId: 'requester',
    payerId: 'payer',
    tokenDeploymentId: asset.id,
    lines: [{ description: 'One unit', quantity: '1', lineTotal: '1' }],
    revision: 1,
    amount: '1',
    units: '1000000',
    asset,
    phase: 'issued',
    request: {
      id: 'request-synthetic',
      state: 'approved',
      paymentId: 'payment-synthetic',
    },
    payment: null,
    receivingWallet: { id: 'receiver-wallet', address: '0x' + '2'.repeat(40) },
    senderWalletId: 'sender-wallet',
    senderAddress: '0x' + '3'.repeat(40),
    updatedAt: new Date().toISOString(),
    environment: financialEnvironment(settings),
    requesterBinding: financialContext(settings, provider as never),
    payerBinding: financialContext(settings, provider as never),
    actionReplayUntil: {},
    actionKeys: {},
    memo: 'Synthetic memo',
    inputDigest: 'synthetic',
    issueKey: randomUUID(),
    expiresAt: Date.parse('9999-12-31T23:59:59.000Z'),
  } as InvoiceRecord;
  const payment = {
    id: 'payment-synthetic',
    tenant_id: settings.tenantId,
    from_account_holder_id: 'payer',
    to_account_holder_id: 'requester',
    token_deployment_id: asset.id,
    chain_id: asset.chainId,
    chain: { ref: asset.chainRef },
    from_wallet_id: 'sender-wallet',
    from_wallet_address: record.senderAddress,
    to_address: record.receivingWallet!.address,
    to_wallet_id: record.receivingWallet!.id,
    gross_amount: '1.000000000000000000',
    net_amount: '1.000000000000000000',
    fee_snapshot: [],
    status: 'pending_sign',
    tx_ref: null as string | null,
    finalized_at: null as string | null,
    signing_expires_at: new Date(Date.now() - 1000).toISOString(),
  };
  const store = {
    exclusive: async <T>(_id: string, work: () => Promise<T>) => work(),
    get: async () => structuredClone(record),
    replace: async (value: InvoiceRecord) => {
      record = structuredClone(value);
    },
  } as unknown as SandboxInvoiceStore;
  const recovery = vi.fn(async () => ({
    payment: { ...payment },
    state: payment.status === 'cancelled' ? 'cancelled' : 'approval_expired',
    can_continue: false,
    can_cancel: payment.status === 'pending_sign',
  }));
  const cancel = vi.fn(
    async (_id: string, options: { idempotencyKey: string }) => {
      expect(record.paymentCancellation?.key).toBe(options.idempotencyKey);
      expect(record.paymentCancellation?.pending).toBe(true);
      payment.status = 'cancelled';
      payment.finalized_at = new Date().toISOString();
      return recovery();
    },
  );
  const context = {
    session: { accountHolderId: 'payer' },
    binding: { settings: provider },
    resources: {
      paymentRequests: {
        retrieve: async () => ({
          id: record.request!.id,
          requester_id: 'requester',
          payer_id: 'payer',
          token_deployment_id: asset.id,
          memo: record.memo,
          amount: '1.000000000000000000',
          state: 'approved',
          spawned_txn_id: payment.id,
        }),
      },
      payments: {
        retrieve: async () => ({ ...payment }),
        recovery,
        cancelForMember: cancel,
      },
    },
  } as unknown as Parameters<SandboxInvoices['read']>[0];
  return {
    service: new SandboxInvoices(settings, store),
    context,
    payment,
    cancel,
    recovery,
    record: () => record,
  };
}

describe('normal member payment expiry and cancellation', () => {
  it('exposes the real expiry, disables signing and cancels only the same unsigned payment with durable intent', async () => {
    const f = fixture(),
      invoice = await f.service.recovery(f.context, 'invoice-synthetic');
    expect(invoice.payment?.recovery).toMatchObject({
      state: 'approval_expired',
      canContinue: false,
      canCancel: true,
    });
    expect(canContinueLivePayment(invoice.payment)).toBe(false);
    await expect(
      f.service.signingPayment(f.context, invoice.id),
    ).rejects.toThrow('not ready for signing');
    expect(f.cancel).not.toHaveBeenCalled();
    const result = await f.service.cancelPayment(f.context, invoice.id);
    expect(result.request).toEqual(invoice.request);
    expect(result.payment?.id).toBe(invoice.payment?.id);
    expect(result.payment?.status).toBe('cancelled');
    expect(result.payment?.recovery).toMatchObject({
      state: 'cancelled',
      canContinue: false,
      canCancel: false,
      cancellationPending: false,
    });
    expect(f.cancel).toHaveBeenCalledOnce();
    expect(JSON.stringify(result)).not.toContain('paymentCancellation');
    await f.service.cancelPayment(f.context, invoice.id);
    expect(f.cancel).toHaveBeenCalledOnce();
  });
  it('refuses a requester cancellation and a changed authoritative payment before dispatch', async () => {
    const f = fixture();
    const requesterContext = {
      ...f.context,
      session: { ...f.context.session, accountHolderId: 'requester' },
    };
    await expect(
      f.service.cancelPayment(requesterContext, 'invoice-synthetic'),
    ).rejects.toThrow('Only the named payer');
    expect(f.cancel).not.toHaveBeenCalled();
    f.payment.gross_amount = '2';
    await expect(
      f.service.cancelPayment(f.context, 'invoice-synthetic'),
    ).rejects.toThrow('differs');
    expect(f.cancel).not.toHaveBeenCalled();
  });
  it('retains ambiguous cancellation key and fences fresh signing until exact terminal reconciliation', async () => {
    const f = fixture();
    f.cancel.mockRejectedValueOnce(new TypeError('Synthetic response loss'));
    await expect(
      f.service.cancelPayment(f.context, 'invoice-synthetic'),
    ).rejects.toThrow('unresolved');
    const key = f.record().paymentCancellation!.key;
    expect(f.record().paymentCancellation!.pending).toBe(true);
    f.recovery.mockImplementation(async () => ({
      payment: { ...f.payment },
      state: 'awaiting_approval',
      can_continue: true,
      can_cancel: true,
    }));
    f.payment.signing_expires_at = new Date(Date.now() + 60000).toISOString();
    await expect(
      f.service.signingPayment(f.context, 'invoice-synthetic'),
    ).rejects.toThrow('not ready for signing');
    f.recovery.mockImplementation(async () => ({
      payment: { ...f.payment },
      state:
        f.payment.status === 'cancelled' ? 'cancelled' : 'approval_expired',
      can_continue: false,
      can_cancel: f.payment.status === 'pending_sign',
    }));
    await f.service.cancelPayment(f.context, 'invoice-synthetic');
    expect(f.record().paymentCancellation!.key).toBe(key);
    expect(f.cancel.mock.calls[1]![1].idempotencyKey).toBe(key);
  });
  it('presentation rejects stale/invalid deadlines even if the last recovery allowed continuation', async () => {
    const f = fixture(),
      invoice = await f.service.read(f.context, 'invoice-synthetic');
    const payment = {
      ...invoice.payment!,
      recovery: {
        ...invoice.payment!.recovery!,
        canContinue: true,
        cancellationPending: false,
        signingExpiresAt: '2030-01-01T00:00:00Z',
      },
    };
    expect(
      canContinueLivePayment(payment, Date.parse('2029-12-31T23:59:59Z')),
    ).toBe(true);
    expect(
      canContinueLivePayment(payment, Date.parse('2030-01-01T00:00:00Z')),
    ).toBe(false);
    expect(
      canContinueLivePayment({
        ...payment,
        recovery: { ...payment.recovery, signingExpiresAt: 'invalid' },
      }),
    ).toBe(false);
  });
});
