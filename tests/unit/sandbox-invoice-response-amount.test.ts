import { it, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import {
  SandboxInvoices,
  paymentFailure,
} from '../../apps/api/src/sandbox/invoices.js';
import type {
  SandboxInvoiceStore,
  InvoiceRecord,
} from '../../apps/api/src/sandbox/invoice-store.js';
import type { SandboxSettings } from '../../apps/api/src/sandbox/config.js';
import { parseUnits } from '../../apps/api/src/payments/amount.js';

it('issues and reconciles fixed-scale resource amounts without rounding or weakening product input and party binding', async () => {
  const settings = {
    origin: 'https://localhost:5444',
    starter: 'invoicing',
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
    apiKey: 'xkv_test_synthetic-only',
  };
  const requester = 'ah_A1b2C3d4E5f6G7h8J9k0L1';
  const payer = 'ah_B1c2D3e4F5g6H7j8K9m0N1';
  const asset = {
    id: randomUUID(),
    symbol: 'SYN',
    decimals: 6,
    chainId: randomUUID(),
    chainRef: '43113',
    contract: `0x${'1'.repeat(40)}`,
  };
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
  let response: Record<string, unknown>;
  let creates = 0;
  const context = {
    session: { accountHolderId: requester },
    binding: { settings: provider },
    resources: {
      self: {
        walletReadiness: async () => ({
          status: 'ready',
          wallets: [
            {
              id: 'wlt_A1b2C3d4E5f6G7h8J9k0L1',
              tenant_id: settings.tenantId,
              account_holder_id: requester,
              chain_id: asset.chainId,
              chain: { ref: '43113' },
              state: 'active',
              address: `0x${'2'.repeat(40)}`,
            },
          ],
          chains: [
            {
              wallet_id: 'wlt_A1b2C3d4E5f6G7h8J9k0L1',
              chain: { ref: '43113', name: 'Avalanche Fuji' },
              ready: true,
              monitoring_status: 'ready',
            },
          ],
        }),
      },
      paymentRequests: {
        create: async (body: { memo: string }) => {
          creates++;
          response = {
            id: 'pyr_C1d2E3f4G5h6J7k8L9m0N1',
            requester_id: requester,
            payer_id: payer,
            token_deployment_id: asset.id,
            memo: body.memo,
            amount: '1.000000000000000000',
            state: 'pending',
            spawned_txn_id: null,
          };
          return response;
        },
        retrieve: async () => response,
      },
    },
  } as unknown as Parameters<SandboxInvoices['issue']>[0];
  const draft = await invoices.create(
    context,
    {
      reference: 'INV-SYNTHETIC',
      description: 'Synthetic response scale regression',
      payerId: payer,
      tokenDeploymentId: asset.id,
      lines: [{ description: 'One unit', quantity: '1', lineTotal: '1' }],
    },
    randomUUID(),
  );
  const issued = await invoices.issue(context, draft.id, 1);
  expect(issued.phase).toBe('issued');
  expect(issued.units).toBe('1000000');
  expect((await invoices.read(context, draft.id)).request).toEqual(
    issued.request,
  );
  expect(creates).toBe(1);

  response!.amount = '1.000000000000000001';
  await expect(invoices.read(context, draft.id)).rejects.toThrow(
    'excess precision',
  );
  response!.amount = '1.000001000000000000';
  await expect(invoices.read(context, draft.id)).rejects.toThrow(
    'binding differs',
  );
  response!.amount = '1.000000000000000000';
  response!.payer_id = 'ah_D1e2F3g4H5j6K7m8N9p0Q1';
  await expect(invoices.read(context, draft.id)).rejects.toThrow(
    'binding differs',
  );
  expect(records.get(draft.id)?.request).toEqual(issued.request);
  expect(creates).toBe(1);
  response!.payer_id = payer;
  response!.state = 'future_request_state';
  await expect(invoices.read(context, draft.id)).rejects.toThrow();
  expect(records.get(draft.id)?.request).toEqual(issued.request);
  expect(creates).toBe(1);
  expect(() => parseUnits('1.0000000', 6)).toThrow('excess precision');
});

it('projects bounded payment failure detail only when XKOVA reports one (synthetic)', () => {
  expect(paymentFailure({})).toBeNull();
  expect(
    paymentFailure({ failure_reason_code: null, failure_reason_detail: ' ' }),
  ).toBeNull();
  expect(
    paymentFailure({
      failure_reason_code: 'simulation_reverted',
      failure_reason_detail: 'x'.repeat(900),
    }),
  ).toEqual({ code: 'simulation_reverted', detail: 'x'.repeat(500) });
});
