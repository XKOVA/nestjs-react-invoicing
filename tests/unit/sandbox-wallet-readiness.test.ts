import { describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { ConflictException, type ArgumentsHost } from '@nestjs/common';
import { XKOVAApiError } from '@xkova/sdk';
import { isLiveChainReady } from '@starter/contracts';
import {
  isWalletMonitoringNotReady,
  isWalletReadyOnChain,
  projectChainReadiness,
} from '../../apps/api/src/sandbox/wallet-readiness.js';
import {
  SandboxErrors,
  WALLET_MONITORING_NOT_READY_MESSAGE,
} from '../../apps/api/src/sandbox/errors.js';
import { SandboxInvoices } from '../../apps/api/src/sandbox/invoices.js';
import type {
  InvoiceRecord,
  SandboxInvoiceStore,
} from '../../apps/api/src/sandbox/invoice-store.js';
import type { SandboxSettings } from '../../apps/api/src/sandbox/config.js';

const FUJI = '43113';
const OTHER = '84532';
const fujiWallet = 'wlt_A1b2C3d4E5f6G7h8J9k0L1';
const otherWallet = 'wlt_Z1y2X3w4V5u6T7s8R9q0P1';
const entry = (walletId: string, ref: string, ready: boolean) => ({
  wallet_id: walletId,
  chain: {
    ref,
    kind: 'evm' as const,
    name: ref === FUJI ? 'Avalanche Fuji' : 'Other Testnet',
    is_testnet: true,
    native_symbol: 'TEST',
  },
  ready,
  monitoring_status: ready ? ('ready' as const) : ('catching_up' as const),
});

describe('per-chain wallet readiness gate (synthetic; not live evidence)', () => {
  it('proceeds on a ready Fuji entry while another chain lags and the aggregate reads provisioning', () => {
    const readiness = {
      status: 'provisioning',
      chains: [entry(fujiWallet, FUJI, true), entry(otherWallet, OTHER, false)],
    };
    expect(isWalletReadyOnChain(readiness, fujiWallet, FUJI)).toBe(true);
    expect(isWalletReadyOnChain(readiness, otherWallet, OTHER)).toBe(false);
  });
  it('blocks when the exact chain entry is not ready, even if the aggregate reads ready', () => {
    const readiness = {
      status: 'ready',
      chains: [entry(fujiWallet, FUJI, false), entry(otherWallet, OTHER, true)],
    };
    expect(isWalletReadyOnChain(readiness, fujiWallet, FUJI)).toBe(false);
  });
  it('fails closed for a different wallet, a different chain or a missing chains array', () => {
    const readiness = { chains: [entry(fujiWallet, FUJI, true)] };
    expect(isWalletReadyOnChain(readiness, otherWallet, FUJI)).toBe(false);
    expect(isWalletReadyOnChain(readiness, fujiWallet, OTHER)).toBe(false);
    expect(
      isWalletReadyOnChain(
        {} as Parameters<typeof isWalletReadyOnChain>[0],
        fujiWallet,
        FUJI,
      ),
    ).toBe(false);
  });
  it('projects only owned wallets and the browser gate reads the action chain only', () => {
    const chains = projectChainReadiness(
      {
        chains: [
          entry(fujiWallet, FUJI, true),
          entry(otherWallet, OTHER, false),
          entry('wlt_Unowned00000000000000', FUJI, true),
        ],
      },
      new Set([fujiWallet, otherWallet]),
    );
    expect(chains).toEqual([
      {
        walletId: fujiWallet,
        chainRef: FUJI,
        chainName: 'Avalanche Fuji',
        ready: true,
        monitoringStatus: 'ready',
      },
      {
        walletId: otherWallet,
        chainRef: OTHER,
        chainName: 'Other Testnet',
        ready: false,
        monitoringStatus: 'catching_up',
      },
    ]);
    const readiness = { wallet: { chains } } as Parameters<
      typeof isLiveChainReady
    >[0];
    expect(isLiveChainReady(readiness, FUJI)).toBe(true);
    expect(isLiveChainReady(readiness, OTHER)).toBe(false);
    expect(isLiveChainReady(undefined, FUJI)).toBe(false);
    expect(isLiveChainReady(readiness, undefined)).toBe(false);
  });
});

function runFilter(error: unknown) {
  const result: {
    status?: number;
    body?: Record<string, unknown>;
    headers: Record<string, string>;
  } = { headers: {} };
  const response = {
    getHeader: (name: string) => result.headers[name],
    setHeader: (name: string, value: string) => {
      result.headers[name] = value;
    },
    status(code: number) {
      result.status = code;
      return this;
    },
    json(body: Record<string, unknown>) {
      result.body = body;
      return this;
    },
  };
  const request = {
    method: 'POST',
    baseUrl: '',
    path: '/api/live/invoices/x/issue',
    route: { path: '/api/live/invoices/:id/issue' },
    headers: {},
  };
  const host = {
    switchToHttp: () => ({
      getResponse: () => response,
      getRequest: () => request,
    }),
  } as unknown as ArgumentsHost;
  void new SandboxErrors(() => undefined).catch(error, host);
  return result;
}
const monitoringRefusal = (retryAfter?: string) =>
  new XKOVAApiError({
    code: 'wallet_monitoring_not_ready',
    message: 'private upstream detail',
    status: 503,
    correlationId: 'corr-1',
    details: {
      subject: 'fixture-wallet',
      monitoring_status: 'catching_up',
      retry_after_seconds: 5,
    },
    ...(retryAfter ? { retryAfter } : {}),
  });

describe('wallet_monitoring_not_ready refusal (synthetic; not live evidence)', () => {
  it('maps to a distinct 503 with the upstream Retry-After and a safe message', () => {
    expect(isWalletMonitoringNotReady(monitoringRefusal('7'))).toBe(true);
    const result = runFilter(monitoringRefusal('7'));
    expect(result.status).toBe(503);
    expect(result.headers['Retry-After']).toBe('7');
    expect(result.body).toMatchObject({
      code: 'WALLET_MONITORING_NOT_READY',
      message: WALLET_MONITORING_NOT_READY_MESSAGE,
    });
    expect(JSON.stringify(result.body)).not.toContain('private');
  });
  it('uses the published detail when the upstream header is missing or malformed', () => {
    expect(runFilter(monitoringRefusal()).headers['Retry-After']).toBe('5');
    expect(
      runFilter(monitoringRefusal('soon; drop table')).headers['Retry-After'],
    ).toBe('5');
  });
});

describe('invoice issuance uses the reviewed chain entry and never auto-retries (synthetic)', () => {
  const settings = {
    origin: 'https://localhost:5444',
    starter: 'invoicing',
    apiUrl: 'https://sandbox-api.xkova.com',
    tenantId: randomUUID(),
    workspaceId: randomUUID(),
  } as SandboxSettings;
  const provider = {
    id: 'auth0',
    issuer: 'https://provider.example/',
    clientId: 'synthetic-client',
    providerNamespace: 'synthetic:auth0',
    applicationId: randomUUID(),
    applicationConfigVersion: 1,
    publishableKey: 'synthetic-public-selector',
    apiKeyId: 'synthetic-principal',
    apiKey: 'xkv_test_synthetic-only',
  };
  const requester = 'ah_A1b2C3d4E5f6G7h8J9k0L1';
  const payer = 'ah_B1c2D3e4F5g6H7j8K9m0N1';
  const asset = {
    id: randomUUID(),
    symbol: 'SYN',
    decimals: 6,
    chainId: randomUUID(),
    chainRef: FUJI,
    contract: `0x${'1'.repeat(40)}`,
  };
  function setup(options: {
    aggregate: string;
    fujiReady: boolean;
    create?: () => Promise<never>;
  }) {
    const records = new Map<string, InvoiceRecord>();
    const store = {
      exclusive: async <T>(_id: string, work: () => Promise<T>) => work(),
      get: async (id: string) => structuredClone(records.get(id) ?? null),
      put: async (record: InvoiceRecord) => {
        records.set(record.id, structuredClone(record));
      },
      replace: async (record: InvoiceRecord) => {
        records.set(record.id, structuredClone(record));
      },
    } as unknown as SandboxInvoiceStore;
    const invoices = new SandboxInvoices(settings, store);
    invoices.assets = async () => [asset];
    const calls = { creates: 0 };
    let created: Record<string, unknown> | undefined;
    const context = {
      session: { accountHolderId: requester },
      binding: { settings: provider },
      resources: {
        self: {
          walletReadiness: async () => ({
            status: options.aggregate,
            wallets: [
              {
                id: fujiWallet,
                tenant_id: settings.tenantId,
                account_holder_id: requester,
                chain_id: asset.chainId,
                chain: { ref: FUJI },
                state: 'active',
                address: `0x${'2'.repeat(40)}`,
              },
            ],
            chains: [
              entry(fujiWallet, FUJI, options.fujiReady),
              entry(otherWallet, OTHER, false),
            ],
          }),
        },
        paymentRequests: {
          create: async (body: { memo: string }) => {
            calls.creates++;
            if (options.create) return options.create();
            created = {
              id: 'pyr_C1d2E3f4G5h6J7k8L9m0N1',
              requester_id: requester,
              payer_id: payer,
              token_deployment_id: asset.id,
              memo: body.memo,
              amount: '1',
              state: 'pending',
              spawned_txn_id: null,
            };
            return created;
          },
          retrieve: async () => created,
        },
      },
    } as unknown as Parameters<SandboxInvoices['issue']>[0];
    return { invoices, context, calls, records };
  }
  async function draft(
    invoices: SandboxInvoices,
    context: Parameters<SandboxInvoices['issue']>[0],
  ) {
    return invoices.create(
      context,
      {
        reference: 'INV-CHAIN',
        description: 'Per-chain readiness regression',
        payerId: payer,
        tokenDeploymentId: asset.id,
        lines: [{ description: 'One unit', quantity: '1', lineTotal: '1' }],
      },
      randomUUID(),
    );
  }

  it('issues on a ready Fuji entry although the aggregate reads provisioning and another chain lags', async () => {
    const { invoices, context, calls } = setup({
      aggregate: 'provisioning',
      fujiReady: true,
    });
    const saved = await draft(invoices, context);
    const issued = await invoices.issue(context, saved.id, 1);
    expect(issued.phase).toBe('issued');
    expect(calls.creates).toBe(1);
  });
  it('refuses before any mutation while the Fuji entry is not ready', async () => {
    const { invoices, context, calls } = setup({
      aggregate: 'ready',
      fujiReady: false,
    });
    const saved = await draft(invoices, context);
    await expect(invoices.issue(context, saved.id, 1)).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(calls.creates).toBe(0);
    expect((await invoices.read(context, saved.id)).phase).toBe('draft');
  });
  it('surfaces wallet_monitoring_not_ready once, keeps the draft and its retained key, and does not retry', async () => {
    const { invoices, context, calls, records } = setup({
      aggregate: 'ready',
      fujiReady: true,
      create: async () => {
        throw monitoringRefusal('5');
      },
    });
    const saved = await draft(invoices, context);
    const key = records.get(saved.id)!.issueKey;
    const failure = await invoices
      .issue(context, saved.id, 1)
      .catch((error: unknown) => error);
    expect(isWalletMonitoringNotReady(failure)).toBe(true);
    expect(calls.creates).toBe(1);
    const after = records.get(saved.id)!;
    expect(after.phase).toBe('draft');
    expect(after.issueKey).toBe(key);
    expect(after.request).toBeNull();
  });
});
