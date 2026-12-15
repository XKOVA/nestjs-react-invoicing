import { describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { canContinueLivePayment } from '@starter/contracts';
import {
  RETIRED_CONNECTION_MESSAGE,
  SandboxInvoices,
} from '../../apps/api/src/sandbox/invoices.js';
import {
  financialContext,
  financialEnvironment,
} from '../../apps/api/src/sandbox/financial-context.js';
import type { SandboxSettings } from '../../apps/api/src/sandbox/config.js';
import type {
  InvoiceRecord,
  SandboxInvoiceStore,
} from '../../apps/api/src/sandbox/invoice-store.js';

/**
 * Regression for the Dec 14 2026 staging finding: XKOVA API keys expire and a member connection cannot be
 * moved to a new key, so replacing a key means a new connection. Invoices saved under the old connection
 * must stay listed (flagged retired, read-only, never re-pointed) instead of refusing the whole list.
 */
function fixture() {
  const settings = {
    origin: 'https://localhost:5444',
    apiUrl: 'https://api.example.test',
    tenantId: randomUUID(),
    workspaceId: randomUUID(),
  } as SandboxSettings;
  const provider = (suffix: string) => ({
    id: 'auth0',
    issuer: 'https://provider.example/',
    clientId: 'synthetic-client',
    providerNamespace: 'synthetic:auth0',
    applicationId: `application-${suffix}`,
    applicationConfigVersion: 1,
    publishableKey: `synthetic-public-selector-${suffix}`,
    apiKeyId: `principal-${suffix}`,
    apiKey: `synthetic-key-${suffix}`,
  });
  const retiredProvider = provider('expired'),
    currentProvider = provider('replacement');
  const asset = {
    id: randomUUID(),
    symbol: 'SYN',
    decimals: 6,
    chainId: randomUUID(),
    chainRef: '43113',
    contract: '0x' + '1'.repeat(40),
  };
  const base = (
    id: string,
    binding: ReturnType<typeof provider>,
    overrides: Partial<InvoiceRecord> = {},
  ) =>
    ({
      id,
      reference: `INV-${id}`,
      description: 'Synthetic rotation',
      requesterId: 'requester',
      payerId: 'payer',
      tokenDeploymentId: asset.id,
      lines: [{ description: 'One unit', quantity: '1', lineTotal: '1' }],
      revision: 1,
      amount: '1',
      units: '1000000',
      asset,
      phase: 'draft',
      request: null,
      payment: null,
      receivingWallet: null,
      updatedAt: new Date(0).toISOString(),
      environment: financialEnvironment(settings),
      requesterBinding: financialContext(settings, binding as never),
      actionReplayUntil: {},
      actionKeys: {},
      memo: `Invoice INV-${id} [${id}]`,
      inputDigest: 'synthetic',
      issueKey: randomUUID(),
      expiresAt: Date.parse('9999-12-31T23:59:59.000Z'),
      ...overrides,
    }) as InvoiceRecord;
  const receivingWallet = {
    id: 'receiver-wallet',
    address: '0x' + '2'.repeat(40),
  };
  const confirmedPayment = {
    id: 'payment-old',
    status: 'confirmed',
    senderWalletId: 'sender-wallet',
    senderAddress: '0x' + '3'.repeat(40),
    receiverAddress: receivingWallet.address,
    grossAmount: '1',
    netAmount: '1',
    fees: [],
    transaction: '0x' + 'a'.repeat(64),
    finalizedAt: new Date(0).toISOString(),
    failure: null,
  };
  const pendingPayment = {
    ...confirmedPayment,
    id: 'payment-pending',
    status: 'pending_sign',
    transaction: null,
    finalizedAt: null,
  };
  const records = new Map<string, InvoiceRecord>(
    [
      base('old-draft', retiredProvider),
      base('old-pending', retiredProvider, {
        phase: 'issued',
        receivingWallet,
        request: {
          id: 'request-old-pending',
          state: 'pending',
          paymentId: null,
        },
      }),
      base('old-confirmed', retiredProvider, {
        phase: 'issued',
        receivingWallet,
        request: {
          id: 'request-old-confirmed',
          state: 'approved',
          paymentId: confirmedPayment.id,
        },
        payment: confirmedPayment as InvoiceRecord['payment'],
        lastRecovery: {
          state: 'completed',
          canContinue: false,
          canCancel: false,
          cancellationPending: false,
          signingExpiresAt: null,
        },
      }),
      // The payer of this one already approved under the old connection; signing is still open.
      base('old-payer-signing', currentProvider, {
        requesterId: 'someone-else',
        payerId: 'requester',
        phase: 'issued',
        receivingWallet,
        payerBinding: financialContext(settings, retiredProvider as never),
        request: {
          id: 'request-old-payer',
          state: 'approved',
          paymentId: pendingPayment.id,
        },
        payment: pendingPayment as InvoiceRecord['payment'],
        lastRecovery: {
          state: 'awaiting_approval',
          canContinue: true,
          canCancel: true,
          cancellationPending: false,
          signingExpiresAt: new Date(Date.now() + 3_600_000).toISOString(),
        },
      }),
      base('current-draft', currentProvider),
      // Another environment: genuinely foreign, refused and withheld, never shown.
      base('foreign', currentProvider, {
        environment: {
          ...financialEnvironment(settings),
          workspaceId: randomUUID(),
        },
      }),
    ].map((record) => [record.id, record]),
  );
  const saved = structuredClone([...records.values()]);
  const store = {
    exclusive: async <T>(_id: string, work: () => Promise<T>) => work(),
    list: async () => structuredClone([...records.values()]),
    get: async (id: string) => structuredClone(records.get(id) ?? null),
    put: vi.fn(async (value: InvoiceRecord) => {
      records.set(value.id, structuredClone(value));
    }),
    replace: vi.fn(async (value: InvoiceRecord) => {
      records.set(value.id, structuredClone(value));
    }),
  } as unknown as SandboxInvoiceStore;
  const upstream = vi.fn(() => {
    throw new Error('No XKOVA call is allowed for a retired or foreign record');
  });
  const handler = { get: () => upstream };
  const context = (accountHolderId = 'requester') =>
    ({
      session: { accountHolderId },
      binding: { settings: currentProvider },
      resources: new Proxy({}, { get: () => new Proxy({}, handler) }),
    }) as unknown as Parameters<SandboxInvoices['read']>[0];
  return {
    service: new SandboxInvoices(settings, store),
    context,
    store,
    upstream,
    saved,
    records,
  };
}

describe('API key and member connection replacement', () => {
  it('still lists every invoice, flags old-connection records retired and withholds only the foreign one', async () => {
    const f = fixture();
    const { invoices, withheld } = await f.service.list(f.context());
    expect(withheld).toBe(1);
    expect(
      Object.fromEntries(invoices.map((i) => [i.id, i.connection])),
    ).toEqual({
      'old-draft': 'retired',
      'old-pending': 'retired',
      'old-confirmed': 'retired',
      'old-payer-signing': 'retired',
      'current-draft': 'current',
    });
    expect(invoices.map((i) => i.id)).not.toContain('foreign');
    // Saved state only: no XKOVA call with the replacement key, no write, nothing re-pointed or deleted.
    expect(f.upstream).not.toHaveBeenCalled();
    expect(f.store.replace).not.toHaveBeenCalled();
    expect([...f.records.values()]).toEqual(f.saved);
    const confirmed = invoices.find((i) => i.id === 'old-confirmed')!;
    expect(confirmed.payment?.status).toBe('confirmed');
    const signing = invoices.find((i) => i.id === 'old-payer-signing')!;
    expect(signing.payment?.recovery).toMatchObject({
      canContinue: false,
      canCancel: false,
    });
    expect(canContinueLivePayment(signing.payment)).toBe(false);
    for (const invoice of invoices)
      expect(JSON.stringify(invoice)).not.toMatch(
        /requesterBinding|payerBinding|apiKey|credentialFingerprint/,
      );
  });

  it('reads a retired invoice from saved state and refuses every action on it before any XKOVA call', async () => {
    const f = fixture(),
      requester = f.context(),
      detail = await f.service.read(requester, 'old-pending');
    expect(detail.connection).toBe('retired');
    expect(detail.request?.state).toBe('pending');
    const refusals = [
      f.service.edit(
        requester,
        'old-draft',
        {
          reference: 'INV-old-draft',
          description: 'changed',
          payerId: 'payer',
          tokenDeploymentId: detail.asset.id,
          lines: [{ description: 'One unit', quantity: '1', lineTotal: '1' }],
        },
        1,
      ),
      f.service.issue(requester, 'old-draft', 1),
      f.service.decide(requester, 'old-pending', 'cancel'),
      f.service.decide(requester, 'old-payer-signing', 'approve'),
      f.service.cancelPayment(requester, 'old-payer-signing'),
      f.service.recovery(requester, 'old-payer-signing'),
      f.service.signingPayment(requester, 'old-payer-signing'),
    ];
    for (const refusal of refusals)
      await expect(refusal).rejects.toThrow(RETIRED_CONNECTION_MESSAGE);
    expect(f.upstream).not.toHaveBeenCalled();
    expect(f.store.replace).not.toHaveBeenCalled();
    expect([...f.records.values()]).toEqual(f.saved);
  });

  it('keeps the refusal for the genuinely foreign record, scoped to that record', async () => {
    const f = fixture();
    await expect(f.service.read(f.context(), 'foreign')).rejects.toThrow(
      'another environment',
    );
    await expect(f.service.issue(f.context(), 'foreign', 1)).rejects.toThrow(
      'another environment',
    );
    // A record with no stored requester binding cannot be compared and stays fail-closed.
    const unbound = structuredClone(f.records.get('old-draft')!);
    delete (unbound as Partial<InvoiceRecord>).requesterBinding;
    f.records.set('old-draft', unbound);
    await expect(f.service.read(f.context(), 'old-draft')).rejects.toThrow(
      'another environment',
    );
    const { withheld } = await f.service.list(f.context());
    expect(withheld).toBe(2);
    expect(f.upstream).not.toHaveBeenCalled();
  });

  it('treats an old binding from another tenant as foreign, never as retired', async () => {
    const f = fixture();
    const record = structuredClone(f.records.get('old-draft')!);
    record.requesterBinding = {
      ...record.requesterBinding,
      tenantId: randomUUID(),
    };
    f.records.set('old-draft', record);
    const { invoices, withheld } = await f.service.list(f.context());
    expect(withheld).toBe(2);
    expect(invoices.map((i) => i.id)).not.toContain('old-draft');
  });
});
